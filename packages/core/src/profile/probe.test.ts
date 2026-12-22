// The rules of a written "Need more information" check: when one is wanted, which two concepts it uses, what the
// model may write for it, and how its results stand in the experiment's test.
import { describe, expect, it } from 'vitest';
import type { ProbeDesignJson } from '@pace/db';
import { evaluate, type Observation } from './experiments';
import { bothHelpsMet, checkProbe, choosePair, designFor, outcomeOf, probeAsLesson, probeBlocked, probeOutput, probeStratum, probeWanted, PROBE_RULES, type PairCandidate, type ProbeOutput } from './probe';
import { applyProbePatches, checkProbeReview } from './probeTasks';

const DAY = 86_400_000;
const NOW = Date.parse('2030-03-01T12:00:00.000Z');
const design: ProbeDesignJson = {
  kind: 'feedback_pair',
  experiment: 'feedback',
  arms: [
    { arm_id: 'a1', node_id: 'n1', condition: 'hint_ladder' },
    { arm_id: 'a2', node_id: 'n2', condition: 'worked_solution' },
  ],
};
const shared = (node: string) => ({ node_id: node, difficulty: 4, assets: [], accept: [], distractor_feedback: [], misconception_tags: [], solicit_explanation: false, sources: [], est_minutes: 0.5 });
const hints = ['Think about what a percentage is of.', 'Write the percentage as a fraction of 100.', 'Multiply that fraction by the whole.', 'It is 30.'].map((text_md, i) => ({ rung: `H${i + 1}`, text_md }));
const SOLUTION = 'Twenty percent is twenty out of every hundred. Write it as 20/100, multiply by 150, and the result is thirty.';
/** A check that passes every rule; each test spoils one thing. */
function good(): ProbeOutput {
  return probeOutput.parse({
    learner_intro_md: 'Need more information: two quick practice problems on percentages, about a minute each. They count as practice too.',
    segments: design.arms.map((arm, i) => ({ ...arm, exercise_ids: [`p${i + 1}`, `c${i + 1}`], est_seconds: 80 })),
    exercises: design.arms.flatMap((arm, i) => [
      { ...shared(arm.node_id), id: `p${i + 1}`, type: 'short_answer', prompt_md: 'What is 20% of 150?', answer: { canonical: '30' }, rubric: [], hints, explanation_md: SOLUTION },
      {
        ...shared(arm.node_id),
        id: `c${i + 1}`,
        type: 'free_recall',
        prompt_md: 'From memory: say how you find a percentage of an amount.',
        answer: { model_answer_md: 'Write it as a fraction of one hundred and multiply.' },
        rubric: [{ id: 'r1', criterion: 'Turns the percentage into a fraction of one hundred', points: 1, core: true }],
        hints: [],
        explanation_md: '',
      },
    ]),
  });
}
const spoil = (change: (out: any) => void): string[] => {
  const out = good();
  change(out);
  return checkProbe(out, design);
};

describe('when a written check is wanted', () => {
  const studying = NOW - 30 * DAY;
  it('is not wanted once the question is settled, or before the learner has learned anything', () => {
    expect(probeWanted({ settled: true, studyingSince: studying, recentOutcomes: 0 }, NOW)).toBe(false);
    expect(probeWanted({ settled: false, studyingSince: null, recentOutcomes: 0 }, NOW)).toBe(false);
  });
  it('is not wanted in the first two weeks of study: slow can only be seen over a real stretch of it', () => {
    expect(probeWanted({ settled: false, studyingSince: NOW - (PROBE_RULES.slowDays - 1) * DAY, recentOutcomes: 0 }, NOW)).toBe(false);
    expect(probeWanted({ settled: false, studyingSince: NOW - PROBE_RULES.slowDays * DAY, recentOutcomes: 0 }, NOW)).toBe(true);
  });
  it('is wanted only while lessons are slow at settling things: fewer than four results in two weeks', () => {
    expect(probeWanted({ settled: false, studyingSince: studying, recentOutcomes: PROBE_RULES.slowOutcomes - 1 }, NOW)).toBe(true);
    expect(probeWanted({ settled: false, studyingSince: studying, recentOutcomes: PROBE_RULES.slowOutcomes }, NOW)).toBe(false);
  });

  const facts = { hasProfile: true, mode: 'standard' as const, focusProfile: false, history: [], now: NOW };
  it('is offered in a Standard or Deep session to a learner with a profile', () => {
    expect(probeBlocked(facts)).toBeNull();
    expect(probeBlocked({ ...facts, mode: 'deep' })).toBeNull();
  });
  it('is never offered in a Quick session, with the Focus profile, or before the learner has a profile', () => {
    expect(probeBlocked({ ...facts, mode: 'quick' })).toBe('quick_session');
    expect(probeBlocked({ ...facts, focusProfile: true })).toBe('focus_profile');
    expect(probeBlocked({ ...facts, hasProfile: false })).toBe('no_profile');
  });
  it('shares its limits with the other kind of check: one a day, three a week', () => {
    const started = (daysAgo: number, today = false) => ({ traitId: 'calibration' as const, outcome: 'started' as const, at: NOW - daysAgo * DAY, today });
    expect(probeBlocked({ ...facts, history: [started(0, true)] })).toBe('one_a_day');
    expect(probeBlocked({ ...facts, history: [started(1), started(2), started(3)] })).toBe('three_a_week');
    expect(probeBlocked({ ...facts, history: [started(1), started(2), started(8)] })).toBeNull();
  });
  it('is not offered again for a week after it was skipped, whatever was skipped of the other kind', () => {
    const skipped = (traitId: 'feedback_style' | 'calibration', daysAgo: number) => ({ traitId, outcome: 'skipped' as const, at: NOW - daysAgo * DAY, today: false });
    expect(probeBlocked({ ...facts, history: [skipped('feedback_style', 6)] })).toBe('skipped');
    expect(probeBlocked({ ...facts, history: [skipped('feedback_style', 8)] })).toBeNull();
    expect(probeBlocked({ ...facts, history: [skipped('calibration', 2)] })).toBeNull();
  });
});

describe('the two concepts a check practices', () => {
  const node = (nodeKey: string, over: Partial<PairCandidate> = {}): PairCandidate => ({ nodeKey, kind: 'concept', levelId: 'L1', estMinutes: 6, learnedAt: NOW - 5 * DAY, order: Number(nodeKey.slice(1)), reviewed: true, shaky: false, live: true, ...over });

  it('are of one kind and one level, and as close in size as any two are', () => {
    const pair = choosePair([node('n1', { estMinutes: 4 }), node('n2', { estMinutes: 9 }), node('n3', { estMinutes: 5 }), node('n4', { levelId: 'L2', estMinutes: 4 })], new Set(), NOW);
    expect(pair?.map((p) => p.nodeKey)).toEqual(['n1', 'n3']);
  });
  it('are procedures when two procedures match, since those have a solution to work through', () => {
    const pair = choosePair([node('n1'), node('n2'), node('n3', { kind: 'procedure', estMinutes: 8 }), node('n4', { kind: 'procedure', estMinutes: 12 })], new Set(), NOW);
    expect(pair?.map((p) => p.nodeKey)).toEqual(['n3', 'n4']);
  });
  it('are never facts, never learned less than a day ago, and never used by a check before', () => {
    expect(choosePair([node('n1', { kind: 'fact' }), node('n2', { kind: 'fact' })], new Set(), NOW)).toBeNull();
    expect(choosePair([node('n1'), node('n2', { learnedAt: NOW - DAY / 2 })], new Set(), NOW)).toBeNull();
    expect(choosePair([node('n1'), node('n2'), node('n3')], new Set(['n2']), NOW)?.map((p) => p.nodeKey)).toEqual(['n1', 'n3']);
  });
  it('have each had a review already, so a check never comes just before the review that lessons settle their own questions from', () => {
    expect(choosePair([node('n1'), node('n2', { reviewed: false })], new Set(), NOW)).toBeNull();
    expect(choosePair([node('n1'), node('n2', { reviewed: false }), node('n3')], new Set(), NOW)?.map((p) => p.nodeKey)).toEqual(['n1', 'n3']);
  });
  it('are still in the course', () => {
    expect(choosePair([node('n1'), node('n2', { live: false })], new Set(), NOW)).toBeNull();
  });
  it('are the shakiest that match: a problem on a concept that slipped at its last review is one the learner may miss', () => {
    const all = [node('n1', { estMinutes: 5 }), node('n2', { estMinutes: 5 }), node('n3', { estMinutes: 9, shaky: true }), node('n4', { estMinutes: 3, shaky: true }), node('n5', { kind: 'procedure' }), node('n6', { kind: 'procedure' })];
    expect(choosePair(all, new Set(), NOW)?.map((p) => p.nodeKey)).toEqual(['n3', 'n4']);
    // One shaky concept is better than none, even against two procedures.
    expect(choosePair(all.filter((n) => n.nodeKey !== 'n4'), new Set(), NOW)?.map((p) => p.nodeKey)).toContain('n3');
  });
  it('are not found where no two concepts match', () => {
    expect(choosePair([node('n1'), node('n2', { kind: 'procedure' }), node('n3', { levelId: 'L2' })], new Set(), NOW)).toBeNull();
    expect(choosePair([], new Set(), NOW)).toBeNull();
  });
  it('are the same two whatever order the candidates come in', () => {
    const all = [node('n1', { estMinutes: 4 }), node('n2', { estMinutes: 4 }), node('n3', { estMinutes: 4, learnedAt: NOW - 9 * DAY }), node('n4', { estMinutes: 4, learnedAt: NOW - 9 * DAY })];
    const forward = choosePair(all, new Set(), NOW)!.map((p) => p.nodeKey);
    expect(choosePair([...all].reverse(), new Set(), NOW)!.map((p) => p.nodeKey)).toEqual(forward);
    // Equal in size: the two learned longest ago are the ones practiced.
    expect(forward).toEqual(['n3', 'n4']);
  });

  it('get one kind of help each, decided by a seeded coin that is fair across checks', () => {
    let hintsFirst = 0;
    for (let i = 0; i < 400; i++) {
      const d = designFor(['n1', 'n2'], `probe${i}`);
      expect(new Set(d.arms.map((a) => a.condition))).toEqual(new Set(['hint_ladder', 'worked_solution']));
      expect(d.arms.map((a) => a.node_id)).toEqual(['n1', 'n2']);
      if (d.arms[0]!.condition === 'hint_ladder') hintsFirst++;
    }
    expect(hintsFirst).toBeGreaterThan(150);
    expect(hintsFirst).toBeLessThan(250);
    // The same check always gets the same toss.
    expect(designFor(['n1', 'n2'], 'probe7')).toEqual(designFor(['n1', 'n2'], 'probe7'));
  });
});

describe('what the model may write for a check', () => {
  it('accepts a check that follows its design', () => {
    expect(checkProbe(good(), design)).toEqual([]);
    const linked = good();
    linked.learner_intro_md += ' See https:/evil.example/x';
    expect(checkProbe(linked, design)).toEqual(['links: only allowlisted sites may be linked; remove https:/evil.example/x']);
  });
  it('refuses an introduction that does not start as it must, or that says what is looked at, and names the word', () => {
    expect(spoil((o) => (o.learner_intro_md = 'A quick check.')).join(' ')).toMatch(/must start with/);
    expect(spoil((o) => (o.learner_intro_md = 'Need more information: this tries hints against a worked solution.')).join(' ')).toMatch(/leave out "worked solution"/);
    expect(spoil((o) => (o.learner_intro_md = 'Need more information: a small experiment, two minutes.')).join(' ')).toMatch(/leave out "experiment"/);
  });
  it('lets an introduction name its subject, whatever the subject is called', () => {
    for (const subject of ['comparing fractions', 'loop conditions', 'inherited traits', 'arms and armor']) {
      expect(spoil((o) => (o.learner_intro_md = `Need more information: two quick practice problems on ${subject}. They count as practice too.`))).toEqual([]);
    }
  });
  it('refuses a segment that does not copy its arm, or a missing one', () => {
    expect(spoil((o) => (o.segments[1].condition = 'hint_ladder')).join(' ')).toMatch(/segments\.1: must copy the design's arm exactly/);
    expect(spoil((o) => (o.segments[0].node_id = 'n2')).join(' ')).toMatch(/segments\.0: must copy/);
    expect(spoil((o) => o.segments.pop()).join(' ')).toMatch(/expected 2/);
  });
  it('refuses an arm without exactly a practice problem and a question from memory', () => {
    expect(spoil((o) => o.segments[0].exercise_ids.pop()).join(' ')).toMatch(/exactly two/);
    expect(spoil((o) => (o.exercises[0].type = 'free_recall') && (o.exercises[0].answer = { model_answer_md: 'x' })).join(' ')).toMatch(/practice problem must be one of short_answer, mcq/);
    expect(spoil((o) => (o.exercises[1].hints = hints)).join(' ')).toMatch(/a question from memory has none/);
    expect(spoil((o) => (o.exercises[1].rubric = [])).join(' ')).toMatch(/needs a rubric/);
  });
  it('refuses a practice problem that lacks either kind of help, so the content never says which arm it is', () => {
    expect(spoil((o) => (o.exercises[0].hints = hints.slice(0, 2))).join(' ')).toMatch(/exactly four rungs/);
    expect(spoil((o) => (o.exercises[2].explanation_md = 'See above.')).join(' ')).toMatch(/needs the worked solution/);
  });
  it('refuses a hint that gives the answer away before the last one', () => {
    expect(spoil((o) => (o.exercises[0].hints = hints.map((h, i) => (i === 1 ? { ...h, text_md: 'The answer is 30.' } : h)))).join(' ')).toMatch(/hints\.1: gives the answer away/);
  });
  it('refuses two arms that are not matched', () => {
    expect(spoil((o) => (o.exercises[2].difficulty = 7)).join(' ')).toMatch(/practice problems must have the same difficulty/);
    expect(spoil((o) => (o.exercises[3].difficulty = 7)).join(' ')).toMatch(/questions from memory must have the same difficulty/);
  });
  it('refuses an exercise on the wrong concept, one used twice, and one used nowhere', () => {
    expect(spoil((o) => (o.exercises[0].node_id = 'n2')).join(' ')).toMatch(/exercises\.p1\.node_id/);
    expect(spoil((o) => (o.segments[1].exercise_ids = ['p1', 'c2'])).join(' ')).toMatch(/used twice|in no segment/);
    expect(spoil((o) => o.exercises.push({ ...o.exercises[0], id: 'p9' })).join(' ')).toMatch(/p9 are in no segment/);
  });
  it('refuses a check longer than three minutes', () => {
    expect(spoil((o) => (o.segments[0].est_seconds = 120)).join(' ')).toMatch(/must fit in 180/);
  });

  it('becomes a short lesson with no teaching in it: per concept the practice problem, met cold, and the question from memory', () => {
    const body = probeAsLesson(good(), design);
    expect(body.segments.map((s) => `${s.node_id}:${s.kind}`)).toEqual(['n1:practice', 'n1:verify', 'n2:practice', 'n2:verify']);
    expect(body.probe.practice).toEqual({ a1: 'p1', a2: 'p2' });
    expect(body.probe.checks).toEqual({ a1: 'c1', a2: 'c2' });
    expect(body.probe.intro_md.startsWith('Need more information:')).toBe(true);
    // Nothing in what is stored for the player says which help an arm gets.
    expect(JSON.stringify(body)).not.toMatch(/hint_ladder|worked_solution/);
  });

  it('refuses two questions from memory whose rubrics are not the same size', () => {
    const second = { id: 'r2', criterion: 'Multiplies by the amount', points: 1, core: false };
    expect(spoil((o) => o.exercises[1].rubric.push(second)).join(' ')).toMatch(/rubrics of the same size/);
    expect(spoil((o) => (o.exercises[3].rubric[0].points = 3)).join(' ')).toMatch(/rubrics of the same size/);
    expect(spoil((o) => o.exercises[1].rubric.push(second) && o.exercises[3].rubric.push(second))).toEqual([]);
  });

  const review = { mode: 'review' as const, verdict: 'pass' as const, resolutions: [], issues: [], patches: [], regenerate_reason: null, checked_summary: '', warnings: [] };
  const major = { id: 'i1', target: 'exercise' as const, target_id: 'c1', severity: 'major' as const, type: 'other' as const, explanation: 'The rubric asks for more than the question does.', suggested_fix: '' };
  const rubric = (criterion: string) => JSON.stringify([{ id: 'r1', criterion, points: 1, core: true }]);
  const fix = (patches: { id: string; field: string; value_json: string }[]) => ({ ...review, verdict: 'fix' as const, issues: [major], patches: patches.map((x) => ({ issue_id: 'i1', target: 'exercise' as const, ...x })) });

  it('is passed, corrected or written again by its review', () => {
    const body = probeAsLesson(good(), design);
    expect(checkProbeReview(review, body, design)).toEqual([]);
    expect(checkProbeReview({ ...review, issues: [major] }, body, design).join(' ')).toMatch(/use "fix" with patches, or "regenerate"/);
    expect(checkProbeReview({ ...review, verdict: 'regenerate' }, body, design).join(' ')).toMatch(/say why/);
    expect(checkProbeReview({ ...review, verdict: 'regenerate', regenerate_reason: 'The key of p1 is wrong.', issues: [major] }, body, design)).toEqual([]);
    expect(checkProbeReview({ ...review, verdict: null }, body, design).join(' ')).toMatch(/needs pass, fix or regenerate/);
    // A correction: one whole field of one exercise.
    expect(checkProbeReview(fix([{ id: 'c1', field: 'rubric', value_json: rubric('Says to write the percentage as a fraction of one hundred') }]), body, design)).toEqual([]);
    expect(checkProbeReview({ ...fix([]), patches: [] }, body, design).join(' ')).toMatch(/needs patches/);
  });

  it('takes a correction only when the corrected check would pass every rule the first writing had to pass', () => {
    const body = probeAsLesson(good(), design);
    const apply = (patches: { id: string; field: string; value_json: string }[]) => applyProbePatches(body, design, fix(patches).patches);
    const done = apply([{ id: 'c1', field: 'rubric', value_json: rubric('Says to write the percentage as a fraction of one hundred') }]);
    expect(done.problems).toEqual([]);
    expect(done.body!.exercises.find((e) => e.id === 'c1')!.rubric[0]!.criterion).toBe('Says to write the percentage as a fraction of one hundred');
    // What is stored for the player is untouched apart from that one field, and the original is not changed.
    expect(done.body!.probe).toEqual(body.probe);
    expect(body.exercises.find((e) => e.id === 'c1')!.rubric[0]!.criterion).toBe('Turns the percentage into a fraction of one hundred');

    // A rubric made bigger on one side only leaves the pair unmatched: refused.
    const lopsided = JSON.stringify([{ id: 'r1', criterion: 'A', points: 1, core: true }, { id: 'r2', criterion: 'B', points: 1, core: false }]);
    expect(apply([{ id: 'c1', field: 'rubric', value_json: lopsided }]).problems.join(' ')).toMatch(/after corrections, exercises: the two questions from memory must have rubrics of the same size/);
    // A hint that now gives the answer away, a field that cannot be changed, an exercise that is not there, a value that is not JSON.
    const leaky = JSON.stringify(hints.map((h, i) => (i === 0 ? { ...h, text_md: 'The answer is 30.' } : h)));
    expect(apply([{ id: 'p1', field: 'hints', value_json: leaky }]).problems.join(' ')).toMatch(/gives the answer away/);
    expect(apply([{ id: 'p1', field: 'type', value_json: '"free_recall"' }]).problems.join(' ')).toMatch(/not a field of exercise p1 that can be replaced/);
    expect(apply([{ id: 'p9', field: 'rubric', value_json: '[]' }]).problems.join(' ')).toMatch(/there is no exercise "p9"/);
    expect(apply([{ id: 'c1', field: 'rubric', value_json: '[{' }]).problems.join(' ')).toMatch(/not valid JSON/);
    expect(apply([{ id: 'c1', field: 'rubric', value_json: '"none"' }]).problems.join(' ')).toMatch(/after corrections, exercises\.c1\.rubric/);
    // Nothing but an exercise can be corrected.
    expect(applyProbePatches(body, design, [{ issue_id: 'i1', target: 'segment', id: 'a1p', field: 'exercise_ids', value_json: '[]' }]).problems.join(' ')).toMatch(/only a whole field of an exercise/);
  });
});

describe('what a check finds', () => {
  it('counts only when both practice problems were missed at the first try: the help is met after a miss and at no other time', () => {
    const body = probeAsLesson(good(), design);
    const missed = { attempts: [{ correct: false }, { correct: true }] };
    const right = { attempts: [{ correct: true }] };
    expect(bothHelpsMet(body, design, { 'a1p.p1': missed, 'a2p.p2': missed })).toBe(true);
    expect(bothHelpsMet(body, design, { 'a1p.p1': missed, 'a2p.p2': right })).toBe(false);
    expect(bothHelpsMet(body, design, { 'a1p.p1': right, 'a2p.p2': right })).toBe(false);
    // Asked to be told before trying, or never reached: no help was met there.
    expect(bothHelpsMet(body, design, { 'a1p.p1': missed, 'a2p.p2': { attempts: [], told: true } })).toBe(false);
    expect(bothHelpsMet(body, design, { 'a1p.p1': missed })).toBe(false);
    // A skipped question is not a miss.
    expect(bothHelpsMet(body, design, { 'a1p.p1': missed, 'a2p.p2': { attempts: [{ correct: false, skipped: true }] } })).toBe(false);
  });
  it('counts a full answer as 1, a partial one as a half, a miss as 0, and an unreadable one not at all', () => {
    expect([outcomeOf('recalled'), outcomeOf('partial'), outcomeOf('lapsed'), outcomeOf('ungradable')]).toEqual([1, 0.5, 0, null]);
  });

  const pairs = (n: number, hint: (i: number) => number, worked: (i: number) => number): Observation[] =>
    Array.from({ length: n }, (_, i) => [
      { nodeId: `${probeStratum(`p${i}`)}:a1`, stratum: probeStratum(`p${i}`), arm: 'hint_ladder', outcome: hint(i) },
      { nodeId: `${probeStratum(`p${i}`)}:a2`, stratum: probeStratum(`p${i}`), arm: 'worked_solution', outcome: worked(i) },
    ]).flat();

  it('settles the question from checks alone once each kind of help has fifteen results, when one is clearly better', () => {
    expect(evaluate('feedback', pairs(14, () => 0, () => 1), 'seed').status).toBe('collecting');
    const readout = evaluate('feedback', pairs(15, () => 0, () => 1), 'seed');
    expect(readout.status).toBe('suggestive_difference');
    expect(readout.status === 'suggestive_difference' && readout.betterArm).toBe('worked_solution');
  });
  it('cannot tell when the two kinds of help do the same within each check', () => {
    expect(evaluate('feedback', pairs(15, (i) => (i % 2 ? 1 : 0), (i) => (i % 2 ? 1 : 0)), 'seed').status).toBe('cannot_tell');
  });
  it('is compared inside each check only: a learner who does better on some days than others is not mistaken for a difference', () => {
    // Under "no difference", which arm did better in a check is a coin toss. Over many learners the test must not
    // call a difference more often than its own 1 in 20.
    let called = 0;
    const runs = 200;
    for (let run = 0; run < runs; run++) {
      let state = run * 7919 + 13;
      const next = () => ((state = (state * 1103515245 + 12345) % 2147483648) / 2147483648);
      // A good day lifts both answers of a check and a bad day sinks both; now and then one of the two goes the other way.
      const days = Array.from({ length: 15 }, () => (next() < 0.5 ? 1 : 0));
      const hint = days.map((day) => (next() < 0.2 ? 1 - day : day));
      const worked = days.map((day) => (next() < 0.2 ? 1 - day : day));
      const readout = evaluate('feedback', pairs(15, (i) => hint[i]!, (i) => worked[i]!), `seed${run}`, { shuffles: 400 });
      if (readout.status === 'suggestive_difference') called++;
    }
    expect(called / runs).toBeLessThan(0.1);
  });
  it('stands beside what lessons found: both kinds of result count toward the fifteen', () => {
    const lessons: Observation[] = Array.from({ length: 20 }, (_, i) => ({ nodeId: `s:n${i}`, stratum: 'concept|plain|general', arm: i % 2 ? 'hint_ladder' : 'worked_solution', outcome: 1 }));
    expect(evaluate('feedback', lessons, 'seed').status).toBe('collecting');
    expect(evaluate('feedback', [...lessons, ...pairs(5, () => 1, () => 1)], 'seed').status).toBe('cannot_tell');
  });
});
