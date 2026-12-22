import { createRng } from '../random';

/** One graded first-attempt answer: epoch milliseconds and its outcome. */
export interface TimedAnswer { at: number; outcome: 0 | 0.5 | 1 }

export interface SessionRules {
  /** A strictly longer gap starts a new sitting. */
  gapMinutes: number;
  minAnswers: number;
  minSittings: number;
  cuts: readonly number[];
  minSittingsPerCut: number;
  minAnswersPerSide: number;
  minDrop: number;
  /** Error budget for all cuts and the entire sequence of scheduled looks. */
  alpha: number;
  shuffles: number;
}

export const SESSION_RULES: SessionRules = {
  gapMinutes: 20, minAnswers: 4, minSittings: 10,
  cuts: [10, 15, 20, 25, 30, 35], minSittingsPerCut: 6, minAnswersPerSide: 2,
  minDrop: 0.10, alpha: 0.05, shuffles: 10_000,
};

export interface Sitting {
  startedAt: number;
  minutes: number;
  answers: { minute: number; outcome: number }[];
}

export type SessionShapeReadout =
  | { status: 'collecting'; sittings: number; needed: number; typicalMinutes: number | null }
  | { status: 'no_fade'; sittings: number; typicalMinutes: number }
  | { status: 'fade'; sittings: number; typicalMinutes: number; fadeAfterMinutes: number; before: number; after: number; comparedSittings: number; pValue: number };

function rulesFrom(overrides: Partial<SessionRules>): SessionRules {
  const rules = { ...SESSION_RULES, ...overrides };
  for (const key of ['minAnswers', 'minSittings', 'minSittingsPerCut', 'minAnswersPerSide', 'shuffles'] as const) {
    if (!Number.isSafeInteger(rules[key]) || rules[key] < 1) throw new RangeError(`${key} must be a positive safe integer.`);
  }
  if (!Number.isFinite(rules.gapMinutes) || rules.gapMinutes <= 0) throw new RangeError('gapMinutes must be positive and finite.');
  if (!Number.isFinite(rules.minDrop) || rules.minDrop < 0 || rules.minDrop > 1) throw new RangeError('minDrop must be from 0 to 1.');
  if (!Number.isFinite(rules.alpha) || rules.alpha <= 0 || rules.alpha >= 1) throw new RangeError('alpha must be between 0 and 1.');
  if (rules.cuts.some((cut) => !Number.isFinite(cut) || cut <= 0)) throw new RangeError('Cuts must be positive finite minutes.');
  return { ...rules, cuts: [...new Set(rules.cuts)].sort((a, b) => a - b) };
}

function elapsedMinutes(at: number, start: number): number {
  const elapsed = at - start;
  return Number.isFinite(elapsed) ? elapsed / 60_000 : at / 60_000 - start / 60_000;
}

function split(answers: readonly TimedAnswer[], rules: SessionRules): Sitting[] {
  for (const answer of answers) {
    if (!Number.isFinite(answer.at) || ![0, 0.5, 1].includes(answer.outcome)) {
      throw new RangeError('Answers need finite times and outcomes of 0, 0.5 or 1.');
    }
  }
  const sorted = [...answers].sort((a, b) => a.at - b.at);
  const sittings: Sitting[] = [];
  let sitting: Sitting | undefined;
  let previous = 0;
  for (const answer of sorted) {
    const gap = elapsedMinutes(answer.at, previous);
    if (!sitting || gap > rules.gapMinutes) {
      sitting = { startedAt: answer.at, minutes: 0, answers: [] };
      sittings.push(sitting);
    }
    const minute = elapsedMinutes(answer.at, sitting.startedAt);
    sitting.minutes = minute;
    sitting.answers.push({ minute, outcome: answer.outcome });
    previous = answer.at;
  }
  return sittings.filter((row) => row.answers.length >= rules.minAnswers);
}

/** Sort without mutating the input; return only counted sittings, oldest first. */
export function sittingsFrom(answers: readonly TimedAnswer[], overrides: Partial<SessionRules> = {}): Sitting[] {
  return split(answers, rulesFrom(overrides));
}

/** The caller retains its last verdict between these scheduled looks. */
export function isLook(sittings: number, overrides: Partial<SessionRules> = {}): boolean {
  const { minSittings } = rulesFrom(overrides);
  if (!Number.isSafeInteger(sittings) || sittings < minSittings) return false;
  let multiple = sittings / minSittings;
  while (multiple > 1 && multiple % 2 === 0) multiple /= 2;
  return multiple === 1;
}

interface Comparison {
  cut: number;
  before: number;
  after: number;
  count: number;
  statistic: number;
  weights: Float64Array;
}

function comparisons(sittings: Sitting[], rules: SessionRules): Comparison[] {
  const tested: Comparison[] = [];
  for (const cut of rules.cuts) {
    const differences = new Float64Array(sittings.length);
    let before = 0;
    let after = 0;
    let count = 0;
    let squares = 0;
    for (let i = 0; i < sittings.length; i++) {
      let early = 0;
      let late = 0;
      let earlyCount = 0;
      let lateCount = 0;
      for (const answer of sittings[i]!.answers) {
        if (answer.minute < cut) { early += answer.outcome; earlyCount++; }
        else { late += answer.outcome; lateCount++; }
      }
      if (earlyCount < rules.minAnswersPerSide || lateCount < rules.minAnswersPerSide) continue;
      const earlyMean = early / earlyCount;
      const lateMean = late / lateCount;
      const drop = earlyMean - lateMean;
      // Each sitting has equal weight, however many answers it contains.
      differences[i] = drop;
      squares += drop * drop;
      before += earlyMean;
      after += lateMean;
      count++;
    }
    if (count < rules.minSittingsPerCut) continue;
    const norm = Math.sqrt(squares);
    let statistic = 0;
    for (let i = 0; i < differences.length; i++) {
      differences[i] = norm === 0 ? 0 : differences[i]! / norm;
      statistic += differences[i]!;
    }
    tested.push({ cut, before: before / count, after: after / count, count, statistic, weights: differences });
  }
  return tested;
}

/**
 * Joint, one-sided sign randomization. One sign per sitting is shared across cuts,
 * preserving their dependence even when their sets of eligible sittings differ.
 * sum(drop)/sqrt(sum(drop^2)) puts cuts on comparable scales; its denominator
 * is invariant under sign flips. Validity assumes jointly sign-symmetric sitting
 * differences under the null, not merely equal expected accuracy.
 */
function randomizationP(tested: Comparison[], sittings: number, seed: string, shuffles: number): number[] {
  const rng = createRng(seed);
  const signs = new Float64Array(sittings);
  const extremes = new Uint32Array(tested.length);
  for (let shuffle = 0; shuffle < shuffles; shuffle++) {
    for (let i = 0; i < sittings; i++) signs[i] = rng.next() < 0.5 ? -1 : 1;
    let maximum = -Infinity;
    for (const test of tested) {
      let statistic = 0;
      for (let i = 0; i < sittings; i++) statistic += signs[i]! * test.weights[i]!;
      maximum = Math.max(maximum, statistic);
    }
    for (let i = 0; i < tested.length; i++) {
      if (maximum + 1e-12 >= tested[i]!.statistic) extremes[i] = extremes[i]! + 1;
    }
  }
  return Array.from(extremes, (extreme) => (extreme + 1) / (shuffles + 1));
}

/**
 * Deterministic for the same answers, seed and rules. After the collection floor,
 * call only at isLook(count): spending at look k (zero-based) is alpha/2^(k+1).
 * Those allowances sum to alpha over all future doublings. Off-schedule calls do
 * not gain a fresh allowance and are not covered as additional looks.
 */
export function readSessionShape(
  answers: readonly TimedAnswer[], seed: string, overrides: Partial<SessionRules> = {},
): SessionShapeReadout {
  const rules = rulesFrom(overrides);
  const sittings = split(answers, rules);
  const lengths = sittings.map((row) => row.minutes).sort((a, b) => a - b);
  const n = sittings.length;
  const typicalMinutes = n === 0 ? null : Math.round((lengths[Math.floor((n - 1) / 2)]! + lengths[Math.floor(n / 2)]!) / 2);
  if (n < rules.minSittings) return { status: 'collecting', sittings: n, needed: rules.minSittings - n, typicalMinutes };
  const base = { sittings: n, typicalMinutes: typicalMinutes! };
  const tested = comparisons(sittings, rules);
  if (!tested.some((test) => test.before - test.after + 1e-12 >= rules.minDrop && test.statistic > 0)) {
    return { ...base, status: 'no_fade' };
  }
  const look = Math.floor(Math.log2(n / rules.minSittings));
  const allowance = rules.alpha / 2 ** (look + 1);
  const pValues = randomizationP(tested, n, JSON.stringify(['session-shape-v1', seed, n]), rules.shuffles);
  // Of the cuts that pass, the one where answers fall the most is the best single guess at where the
  // fade begins: a cut well before it still passes (everything after it is dragged down), but by less.
  // On a tie the earlier cut stands.
  let best = -1;
  for (let i = 0; i < tested.length; i++) {
    const test = tested[i]!;
    if (test.before - test.after + 1e-12 < rules.minDrop || pValues[i]! > allowance) continue;
    const lead = best < 0 ? Infinity : test.before - test.after - (tested[best]!.before - tested[best]!.after);
    if (best < 0 || lead > 1e-12 || (Math.abs(lead) <= 1e-12 && test.cut < tested[best]!.cut)) best = i;
  }
  if (best >= 0) {
    const test = tested[best]!;
    return {
      ...base, status: 'fade', fadeAfterMinutes: test.cut, before: test.before, after: test.after,
      comparedSittings: test.count, pValue: pValues[best]!,
    };
  }
  return { ...base, status: 'no_fade' };
}

/** A proposal only; the caller must obtain the learner's choice before applying it. */
export function proposedSessionMinutes(readout: SessionShapeReadout, currentMinutes: number): number | null {
  if (readout.status !== 'fade' || readout.fadeAfterMinutes < 5 || !Number.isFinite(currentMinutes)) return null;
  const proposed = Math.round(readout.fadeAfterMinutes);
  return Number.isFinite(proposed) && proposed >= 5 && proposed < currentMinutes ? proposed : null;
}

/** Plain learner wording, without scores, statistical jargon or comparisons. */
export function sessionShapeLine(readout: SessionShapeReadout): string {
  if (readout.status === 'collecting') {
    return `Sessions are planned from what you said about your time. After ${readout.needed} more study ${readout.needed === 1 ? 'session' : 'sessions'} the app can tell whether that length suits you.`;
  }
  if (readout.status === 'no_fade') {
    return 'Your answers have not shown a clear fall near the end of your sessions, so their length stays as it is.';
  }
  return `In your sessions so far, answers after about ${readout.fadeAfterMinutes} minutes were right less often than the ones before.`;
}
