import { describe, expect, it } from 'vitest';
import type { IntakeJson, TraitJson } from '@pace/db';
import { createRng, type Rng } from '../random';
import { checkBlocked, CHECK_RULES, type CheckFacts } from './checks';
import { assignArm, evaluate, EXPERIMENT_RULES, EXPERIMENTS, settle, type ExperimentId, type Observation } from './experiments';
import { EXPERIMENT_ORDER } from './experimentStore';
import { computeMetrics, recommendedChunkSize, spansAgree, type MetricsInput } from './metrics';
import { buildPart2, buildPart3 } from './plan';
import type { PairAnswer, Part2Responses, Part3Responses } from './score';
import { nextSpanTrial, type SpanAttempt, type SpanMode } from './spans';
import { traitsFromIntake, TRAIT_RULES, withAssessedCalibration, withAssessment, withBehavior, type BehaviorEvidence } from './traits';

const LEARNERS = 300;
const WEEKS = 12;
const DAYS = WEEKS * 7;
const DAY_MS = 86_400_000;
const SHUFFLES = 1000;
const FLOORS = [6, 10, 15, 20];
const BIASES = [-0.20, -0.08, 0, 0.08, 0.20];
const SKIPS = [0, 0.25, 0.5, 0.9];
const CHECK_FLOORS = [4, 6, 10];
const TAKE_CHECK = 0.75;
const intake: IntakeJson = {
  goals: 'Synthetic learning', drivers: [], goal_orientation: 'mastery', daily_minutes: 25,
  focus_minutes: 25, tone: 'neutral', format_items: {}, structure: 'balanced',
  big_picture_first: false, momentum_lines: false, accommodations: [],
};
const initial = traitsFromIntake(intake);
const flags = { pauses: 0, tabSwitches: 0, timeouts: 0, accommodations: [] };
const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, n));
const mean = (ns: number[]): number => ns.reduce((s, n) => s + n, 0) / ns.length;
const p90 = (ns: number[]): number => [...ns].sort((a, b) => a - b)[Math.ceil(ns.length * 0.9) - 1]!;
const pct = (n: number): string => `${(n * 100).toFixed(1)}%`;
const pair = (ns: number[], digits = 2): string => ns.length ? `${mean(ns).toFixed(digits)} / ${p90(ns).toFixed(digits)}` : 'n/a';
const table = (header: string, rows: string[]): void => console.log([header, header.replace(/[^|]+/g, ' --- '), ...rows].join('\n'));
interface Time { sessions: number; weeks: number }
const time = (day: number, sessions: number): Time => ({ sessions, weeks: (day + 1) / 7 });
interface Case { name: string; weekdays: number[]; activityChance: number; visualChance: number }
const CASES: Case[] = [
  { name: 'Regular', weekdays: [0, 1, 2, 3, 4], activityChance: 0.8, visualChance: 0.5 },
  { name: 'Sparse', weekdays: [0, 3], activityChance: 0.8, visualChance: 0.5 },
  { name: 'Reluctant / few visuals', weekdays: [0, 1, 2, 3, 4], activityChance: 0.03, visualChance: 0.15 },
];
interface Learner {
  seed: string; forward: number; backward: number; spatial: number; wordAbility: number;
  trueChunk: number; forgetting: number; bias: number; skip: number;
  effects: Record<ExperimentId, number>;
}
function learner(index: number, bias?: number): Learner {
  const seed = `profile-simulation-v1:${index}`;
  const rng = createRng(`${seed}:parameters`);
  const center = rng.int(3, 9);
  const forward = center;
  const backward = clamp(center - 1 + rng.int(-1, 1), 2, 8);
  const spatial = clamp(center - 1 + rng.int(-1, 1), 2, 8);
  const wordAbility = clamp((center - 3) / 6 + (rng.next() - 0.5) * 0.2, 0, 1);
  // A stipulated noise-free teaching target, on the production heuristic's scale, not an IQ norm.
  const trueChunk = Math.round(2 + 5 * ((forward - 3) / 6 + (backward - 2) / 6 + (spatial - 2) / 6 + wordAbility) / 4);
  return {
    seed, forward, backward, spatial, wordAbility, trueChunk, forgetting: 0.025 + rng.next() * 0.055,
    bias: bias ?? rng.pick(BIASES), skip: rng.pick(SKIPS),
    effects: { sequencing: rng.pick([0, 0.1, -0.1]), feedback: rng.pick([0, 0.1, -0.1]), format: rng.pick([0, 0.1, -0.1]) },
  };
}

function spanResponses(sequences: Record<number, number[][]>, ability: number, mode: SpanMode, rng: Rng): SpanAttempt[] {
  const attempts: SpanAttempt[] = [];
  for (let trial = nextSpanTrial(sequences, attempts, mode); trial; trial = nextSpanTrial(sequences, attempts, mode)) {
    const distance = trial.length - ability;
    const probability = distance < 0 ? 0.97 : distance === 0 ? 0.8 : distance === 1 ? 0.25 : 0.02;
    const right = rng.next() < probability;
    attempts.push({ length: trial.length, index: trial.index,
      response: right ? (mode === 'backward' ? [...trial.sequence].reverse() : [...trial.sequence]) : [],
      ms: rng.int(900, 1800), timedOut: false });
  }
  return attempts;
}

// Stochastic interpolation between actual picks preserves E[confidence] = E[score] + true bias.
function confidence(expected: number, bias: number, draw: number): PairAnswer['confidence'] {
  const target = expected + bias;
  if (target < 0.25 - 1e-12 || target > 0.9 + 1e-12) throw new Error('Model confidence would clip its true bias.');
  const picks = [25, 50, 70, 90] as const;
  for (let i = 1; i < picks.length; i++) {
    const lo = picks[i - 1]!, hi = picks[i]!;
    if (target <= hi / 100) return draw < (target * 100 - lo) / (hi - lo) ? hi : lo;
  }
  return 90;
}
function assessment(l: Learner, lapse = false): MetricsInput {
  const rng = createRng(`${l.seed}:assessment`);
  const plan = buildPart2(l.seed);
  const shift = lapse ? -3 : 0;
  const responses: Part2Responses = {
    wordTrials: plan.studyOrders.map((order, trial) => ({
      recalled: order.filter(() => rng.next() < clamp(l.wordAbility + trial * 0.12 + shift * 0.15, 0, 1)).map((i) => plan.words[i]!), ms: rng.int(12000, 24000),
    })),
    forward: spanResponses(plan.digitsForward, l.forward + shift, 'forward', rng),
    backward: spanResponses(plan.digitsBackward, l.backward + shift, 'backward', rng),
    spatial: spanResponses(plan.spatial, l.spatial + shift, 'forward', rng), flags,
  };
  const plan3 = buildPart3(l.seed, plan.words);
  const responses3: Part3Responses = {
    pairCycles: plan3.testOrders.map((order, cycle) => ({ answers: order.map((i) => {
      const expected = 0.50 + cycle * 0.15;
      return { pair: i, typed: rng.next() < expected ? plan3.pairs[i]!.word : '',
        confidence: rng.next() < l.skip ? null : confidence(expected, l.bias, rng.next()), ms: rng.int(900, 2500) };
    }) })),
    delayed: {
      words: plan.words.filter(() => rng.next() < l.wordAbility * Math.exp(-l.forgetting * 8 / 1440)),
      pairs: plan3.delayedPairOrder.map((i) => ({ pair: i, typed: rng.next() < 0.65 * Math.exp(-l.forgetting * 2 / 1440) ? plan3.pairs[i]!.word : '' })),
      wordDelayMs: 8 * 60000, pairDelayMs: 2 * 60000,
    }, reflection: { energy: 3, easy: '', fun: '' }, flags,
  };
  return { part2: { plan, responses }, part3: { plan: plan3, responses: responses3 } };
}

interface Answer { expected: number; outcome: number; pickDraw: number; skipDraw: number; firstReview: boolean; review: boolean }
interface Session { day: number; reviews: Answer[]; encodes: Answer[]; checkDraw: number }
interface Node {
  id: string; baseline: number; due: number; last: number; gap: number; reviews: number; tie: number;
  experiment: ExperimentId | null; observation: Observation | null; effect: number;
}
interface ExperimentResult { at: Time; named: boolean; nullEffect: boolean }
interface Course { sessions: Session[]; experiments: Partial<Record<ExperimentId, ExperimentResult>> }
const REFERENCE_STRATA = [
  { kind: 'fact', visual: false, recall: 0.55 }, { kind: 'concept', visual: true, recall: 0.65 },
  { kind: 'procedure', visual: false, recall: 0.75 }, { kind: 'procedure', visual: true, recall: 0.85 },
];
function course(l: Learner, c: Case, experiments = true, referenceNull = false): Course {
  const rng = createRng(`${l.seed}:course:${c.name}`);
  const nodes: Node[] = [];
  const sessions: Session[] = [];
  const results: Course['experiments'] = {};
  const observations: Record<ExperimentId, Observation[]> = { sequencing: [], feedback: [], format: [] };
  const assigned = new Map<string, number>();
  const answer = (expected: number, firstReview: boolean, binary = false): Answer => {
    const draw = rng.next();
    // 20% part-right, with recalled probability expected - .1: mean score is expected.
    return { expected, outcome: binary ? Number(draw < expected) : draw < expected - 0.1 ? 1 : draw < expected + 0.1 ? 0.5 : 0,
      pickDraw: rng.next(), skipDraw: rng.next(), firstReview, review: false };
  };
  for (let day = 0; day < DAYS; day++) {
    if (!c.weekdays.includes(day % 7)) continue;
    const session: Session = { day, reviews: [], encodes: [], checkDraw: rng.next() };
    const due = nodes.filter((n) => n.due <= day).sort((a, b) => a.due - b.due || a.tie - b.tie);
    for (const node of due) {
      const firstReview = node.reviews === 0;
      const expected = referenceNull && firstReview ? node.baseline : clamp(node.baseline * Math.exp(-l.forgetting * (day - node.last)), 0.50, 0.65) + node.effect;
      const a = { ...answer(expected, firstReview, referenceNull && firstReview), review: true };
      session.reviews.push(a);
      if (experiments && a.firstReview && node.experiment && node.observation && !results[node.experiment]) {
        const id = node.experiment;
        observations[id].push({ ...node.observation, outcome: a.outcome });
        const counts = EXPERIMENTS[id].arms.map((arm) => observations[id].filter((o) => o.arm === arm).length);
        if (counts.every((n) => n >= EXPERIMENT_RULES.minPerArm)) {
          const verdict = settle(evaluate(id, observations[id], `${l.seed}:${id}:test`, { shuffles: SHUFFLES }));
          if (!verdict.settled) throw new Error('First qualifying experiment must settle.');
          results[id] = { at: time(day, sessions.length + 1), named: verdict.value !== 'no_difference', nullEffect: l.effects[id] === 0 };
        }
      }
      node.reviews++;
      node.last = day;
      node.gap = node.reviews === 1 ? 4 : node.gap * 2;
      node.due = day + node.gap;
    }
    const active = experiments ? EXPERIMENT_ORDER.find((id) => !results[id]) ?? null : null;
    const count = rng.int(2, 4);
    for (let i = 0; i < count; i++) {
      const reference = referenceNull ? rng.pick(REFERENCE_STRATA) : null;
      const visual = reference ? reference.visual : rng.next() < c.visualChance;
      const kind = reference ? reference.kind : rng.pick(['fact', 'concept', 'procedure']);
      const stratum = `${kind}|${visual ? 'visual' : 'plain'}|math`;
      const id = active && (active !== 'format' || visual) ? active : null;
      const key = `${id}:${stratum}`;
      const before = assigned.get(key) ?? 0;
      const arm = id ? assignArm(id, l.seed, stratum, before) : null;
      if (id) assigned.set(key, before + 1);
      const effect = id ? l.effects[id] * (arm === EXPERIMENTS[id].arms[0] ? 0.5 : -0.5) : 0;
      const baseline = reference ? reference.recall : rng.pick([0.55, 0.60, 0.65, 0.70]);
      session.encodes.push(answer(baseline, false));
      const nodeId = `concept-${nodes.length}`;
      nodes.push({ id: nodeId, baseline, due: day + rng.int(1, 3), last: day, gap: 0, reviews: 0,
        tie: rng.next(), experiment: id, effect, observation: id && arm ? { nodeId, stratum, arm, outcome: null } : null });
    }
    sessions.push(session);
  }
  return { sessions, experiments: results };
}

const emptyEvidence = (): BehaviorEvidence => ({ rated: 0, bias: null, brier: null, encodedNodes: 0, firstTrySuccess: null, reviews: 0, unratedReviews: 0, usableReviews: 0, sittings: 0 });
function addAnswer(e: BehaviorEvidence, a: Answer, l: Learner, skip: number, forcePick = false): void {
  if (a.review) e.reviews++;
  else {
    e.firstTrySuccess = ((e.firstTrySuccess ?? 0) * e.encodedNodes + Number(a.outcome === 1)) / (e.encodedNodes + 1);
    e.encodedNodes++;
  }
  if (!forcePick && a.skipDraw < skip) { if (a.review) e.unratedReviews++; return; }
  const pick = confidence(a.expected, l.bias, a.pickDraw)! / 100;
  e.bias = ((e.bias ?? 0) * e.rated + pick - a.outcome) / (e.rated + 1);
  e.brier = ((e.brier ?? 0) * e.rated + (pick - a.outcome) ** 2) / (e.rated + 1);
  e.rated++;
}
function calibration(e: BehaviorEvidence, floor: number): TraitJson {
  // Counterfactual count adapter: production owns status and wording; means retain their actual n.
  const rounded = { ...e, bias: e.bias === null ? null : Math.round(e.bias * 1000) / 1000,
    brier: e.brier === null ? null : Math.round(e.brier * 1000) / 1000 };
  const rated = Math.floor(e.rated * TRAIT_RULES.calibration_min_items / floor);
  // Production also asks that the lean be clear of its standard error, which it works out from the count it is
  // given. Scale the mean square so that the standard error is the one the actual count would give.
  const spread = rounded.bias === null || rounded.brier === null ? null : Math.max(0, rounded.brier - rounded.bias ** 2);
  const brier = spread === null || e.rated === 0 ? rounded.brier : rounded.bias! ** 2 + (spread * rated) / e.rated;
  return withBehavior(initial, { ...rounded, brier, rated }).calibration;
}
function wrongSide(t: TraitJson, truth: number): boolean {
  return (t.plain_language.includes('surer than your results') && truth <= 0.1) ||
    (t.plain_language.includes('know more than you think') && truth >= -0.1);
}
interface CalibrationResult { at: Time | null; falseSettle: boolean; offers: number; taken: number; maxRolling: number }
function runCalibration(l: Learner, sessions: Session[], floor = 10, skip = l.skip, checkFloor: number | null = null): CalibrationResult {
  const e = emptyEvidence();
  const history: CheckFacts['history'] = [];
  let offers = 0, taken = 0, maxRolling = 0;
  for (const [index, session] of sessions.entries()) {
    const now = session.day * DAY_MS;
    // The session starts with its due reviews. A check reserves four of these, never extra answers.
    const facts: CheckFacts = {
      mode: 'standard', focusProfile: false, calibration: calibration(e, floor).status,
      // Change only the candidate gate; all cooldown/rate/status rules still run in checkBlocked.
      unrated: e.unratedReviews + CHECK_RULES.unratedMin - (checkFloor ?? CHECK_RULES.unratedMin),
      history: history.map((h) => ({ ...h, today: h.at === now })), now,
    };
    let force = 0;
    if (checkFloor !== null && session.reviews.length >= CHECK_RULES.items && checkBlocked(facts) === null) {
      offers++;
      const take = session.checkDraw < TAKE_CHECK;
      history.push({ traitId: 'calibration', outcome: take ? 'started' : 'skipped', at: now, today: true });
      if (take) { taken++; force = CHECK_RULES.items; }
      maxRolling = Math.max(maxRolling, history.filter((h) => h.outcome === 'started' && now - h.at < 7 * DAY_MS).length);
    }
    for (const [i, a] of [...session.reviews, ...session.encodes].entries()) {
      addAnswer(e, a, l, skip, i < force);
      if (calibration(e, floor).status === 'settled') return {
        at: time(session.day, index + 1), falseSettle: wrongSide(calibration(e, floor), l.bias), offers, taken, maxRolling,
      };
    }
  }
  return { at: null, falseSettle: false, offers, taken, maxRolling };
}

interface WholeResult { memory: Time | null; calibration: Time | null; experiments: Course['experiments']; memoryTaken: boolean; chunkWrong: boolean }
function whole(l: Learner, c: Case): WholeResult {
  const input = assessment(l);
  const run = course(l, c);
  const rng = createRng(`${l.seed}:attendance:${c.name}`);
  let metrics = computeMetrics({});
  let part2 = false, part3 = false;
  let memory: Time | null = null, settledCalibration: Time | null = null;
  const e = emptyEvidence();
  for (const [index, session] of run.sessions.entries()) {
    // Activities are offered before due practice, no earlier than sessions 2 and 3 respectively.
    if (!part2 && index >= 1 && rng.next() < c.activityChance) {
      part2 = true;
      metrics = computeMetrics({ part2: input.part2 });
      if (withAssessment(initial, metrics, intake).working_memory.status === 'settled') memory = time(session.day, index + 1);
    } else if (part2 && !part3 && index >= 2 && rng.next() < c.activityChance) {
      part3 = true;
      metrics = computeMetrics(input);
    }
    if (!settledCalibration && withBehavior(initial, withAssessedCalibration(e, metrics)).calibration.status === 'settled') settledCalibration = time(session.day, index + 1);
    for (const a of [...session.reviews, ...session.encodes]) {
      addAnswer(e, a, l, l.skip);
      if (!settledCalibration && withBehavior(initial, withAssessedCalibration(e, metrics)).calibration.status === 'settled') settledCalibration = time(session.day, index + 1);
    }
  }
  return { memory, calibration: settledCalibration, experiments: run.experiments, memoryTaken: part2,
    chunkWrong: memory !== null && Math.abs(recommendedChunkSize(metrics) - l.trueChunk) >= 2 };
}

describe('whole learner profile simulation', () => {
  it('reports 12-week settlement, threshold errors and check burden for fixed synthetic learners', () => {
    console.log(`Seed: profile-simulation-v1; ${LEARNERS} learners/case; ${WEEKS} weeks; ${SHUFFLES} shuffles/verdict; production thresholds unchanged.`);
    const wholeRows: string[] = [];
    const nullRows: string[] = [];
    const memoryRows: string[] = [];
    for (const c of CASES) {
      const results = Array.from({ length: LEARNERS }, (_, i) => whole(learner(i), c));
      const traits: [string, (r: WholeResult) => Time | null][] = [
        ['How much at once', (r) => r.memory], ['Calibration', (r) => r.calibration],
        ...EXPERIMENT_ORDER.map((id): [string, (r: WholeResult) => Time | null] => [id, (r) => r.experiments[id]?.at ?? null]),
      ];
      for (const [name, get] of traits) {
        const times = results.map(get).filter((t): t is Time => t !== null);
        wholeRows.push(`| ${c.name} | ${name} | ${pair(times.map((t) => t.sessions))} | ${pair(times.map((t) => t.weeks))} | ${pct(1 - times.length / LEARNERS)} |`);
        if (name === 'sequencing' || (name === 'feedback' && c.name !== 'Sparse')) expect(times.length, `${c.name}: ${name}`).toBe(LEARNERS);
        // Calibration settles when the lean is clear or absent; a learner near the margin can stay unclear for long.
        if (name === 'Calibration') expect(times.length / LEARNERS, `${c.name}: ${name}`).toBeGreaterThan(0.95);
        if (name === 'format') expect(times.length).toBe(c.name === 'Regular' ? LEARNERS : 0);
        if (name === 'sequencing') expect(mean(times.map((t) => t.sessions))).toBeLessThan(14);
      }
      const memorySettled = results.filter((r) => r.memory);
      const wrong = results.filter((r) => r.chunkWrong).length;
      memoryRows.push(`| ${c.name} | ${pct(results.filter((r) => r.memoryTaken).length / LEARNERS)} | ${pct(memorySettled.length / LEARNERS)} | ${pct(wrong / LEARNERS)} | ${pct(wrong / memorySettled.length)} |`);
      expect(wrong / memorySettled.length, `${c.name}: wrong chunk`).toBeLessThan(0.08);
      if (c.name !== 'Reluctant / few visuals') expect(memorySettled.length / LEARNERS).toBeGreaterThan(0.55);
      expect(memorySettled.length / LEARNERS).toBeLessThan(0.75);
    }
    table('| Case | Trait | Sessions mean / p90 | Weeks mean / p90 | Never in 12 weeks |', wholeRows);
    table('| Case | Activity taken | Chunk settled | Wrong chunk / all | Wrong chunk / settled |', memoryRows);

    // A common unflagged bad day can make all three spans agree on the same wrong answer.
    const noiseRows: string[] = [];
    for (const lapse of [false, true]) {
      const measured = Array.from({ length: LEARNERS }, (_, i) => {
        const l = learner(i);
        const metrics = computeMetrics(assessment(l, lapse));
        return { settled: spansAgree(metrics), wrong: Math.abs(recommendedChunkSize(metrics) - l.trueChunk) >= 2 };
      });
      const settled = measured.filter((m) => m.settled);
      const errors = settled.filter((m) => m.wrong).length;
      noiseRows.push(`| ${lapse ? 'Shared -3 span / -0.45 word lapse' : 'Independent trial noise'} | ${pct(settled.length / LEARNERS)} | ${pct(errors / LEARNERS)} | ${pct(errors / settled.length)} |`);
      if (lapse) expect(errors / settled.length).toBeGreaterThan(0.4);
      else expect(errors / settled.length).toBeLessThan(0.08);
    }
    table('| Memory noise | Settled | Wrong chunk / all | Wrong chunk / settled |', noiseRows);

    // A full-sized null cohort for each question; preserve serial activation and visual eligibility.
    const nullCourses = Array.from({ length: LEARNERS }, (_, i) => {
      const l = learner(i);
      return course({ ...l, effects: { sequencing: 0, feedback: 0, format: 0 } }, CASES[0]!, true, true);
    });
    for (const id of EXPERIMENT_ORDER) {
      const settled = nullCourses.map((r) => r.experiments[id]).filter((r): r is ExperimentResult => r !== undefined);
      const rate = settled.filter((r) => r.named).length / LEARNERS;
      nullRows.push(`| All-null regular (binary reference) | ${id} | ${settled.length} | ${pct(rate)} |`);
      expect(settled.length).toBe(LEARNERS);
      expect(rate, `${id}: null named arm`).toBeLessThan(0.08);
    }
    table('| Case | Question | Settled null learners | Named arm / settled null |', nullRows);

    const calibrationRows: string[] = [];
    const pooledErrors: number[] = [];
    const calibrationWeeks: number[] = [];
    const regularCourses = Array.from({ length: LEARNERS }, (_, i) => course(learner(i), CASES[0]!, false));
    for (const floor of FLOORS) {
      const errors: number[] = [];
      const times: Time[] = [];
      let unsettled = 0;
      for (const bias of BIASES) {
        const runs = regularCourses.map((c, i) => runCalibration(learner(i, bias), c.sessions, floor, 0.5));
        errors.push(runs.filter((r) => r.falseSettle).length / LEARNERS);
        times.push(...runs.map((r) => r.at).filter((t): t is Time => t !== null));
        unsettled += runs.filter((r) => r.at === null).length;
      }
      calibrationRows.push(`| ${floor} | ${pair(times.map((t) => t.sessions))} | ${pair(times.map((t) => t.weeks))} | ${errors.map(pct).join(' | ')} | ${pct(mean(errors))} | ${pct(unsettled / (LEARNERS * BIASES.length))} |`);
      expect(unsettled / (LEARNERS * BIASES.length), `calibration unsettled at ${floor}`).toBeLessThan(0.1);
      pooledErrors.push(mean(errors));
      calibrationWeeks.push(mean(times.map((t) => t.weeks)));
      expect(mean(errors), `calibration false wording at ${floor}`).toBeLessThan(0.15);
      if (floor === 10) {
        // The count-only rule this replaced gave 31.6% pooled and 47.0% of even learners (see the report).
        expect(mean(errors)).toBeLessThan(0.1);
        expect(errors[2]).toBeLessThan(0.1);
        // Learners who truly lean are almost never told the opposite.
        expect(Math.max(errors[0]!, errors[4]!)).toBeLessThan(0.02);
      }
    }
    table('| Rated floor | Sessions mean / p90 | Weeks mean / p90 | False at -0.20 | False at -0.08 | False at 0 | False at +0.08 | False at +0.20 | False pooled | Never in 12 weeks |', calibrationRows);

    const checkRows: string[] = [];
    for (const skip of SKIPS) {
      const without = regularCourses.map((c, i) => runCalibration(learner(i), c.sessions, 10, skip));
      for (const floor of CHECK_FLOORS) {
        const withChecks = regularCourses.map((c, i) => runCalibration(learner(i), c.sessions, 10, skip, floor));
        const saved = withChecks.map((r, i) => (without[i]!.at?.weeks ?? WEEKS) - (r.at?.weeks ?? WEEKS));
        checkRows.push(`| ${pct(skip)} | ${floor} | ${mean(withChecks.map((r) => r.offers / WEEKS)).toFixed(3)} | ${mean(withChecks.map((r) => r.taken / WEEKS)).toFixed(3)} | ${mean(saved).toFixed(3)} | ${pair(without.map((r) => (r.at?.weeks ?? WEEKS)))} | ${pair(withChecks.map((r) => (r.at?.weeks ?? WEEKS)))} |`);
        expect(withChecks.filter((r) => r.at !== null).length / LEARNERS).toBeGreaterThan(0.9);
        expect(mean(saved)).toBeGreaterThanOrEqual(0);
        expect(withChecks.every((r) => r.maxRolling <= CHECK_RULES.perWeek)).toBe(true);
        if (skip === 0) expect(withChecks.every((r) => r.offers === 0)).toBe(true);
        if (skip === 0.9 && floor === 6) {
          expect(mean(saved)).toBeGreaterThan(1.0);
          expect(mean(saved)).toBeLessThan(1.7);
          expect(mean(withChecks.map((r) => r.offers / WEEKS))).toBeLessThan(0.35);
        }
      }
    }
    table('| Skip pick | Unrated gate | Offers / week | Taken / week | Weeks saved | Weeks without checks mean / p90 | Weeks with checks mean / p90 |', checkRows);
  }, 55_000);
});
