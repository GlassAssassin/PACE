// "Procedures, extended" (Phase 3): the erroneous example and the "which method fits?" set, on their
// own and inside a lesson's ladder, and step entry on the cold solve. Template step rules are in
// `variants/steps.test.ts`.
import { describe, expect, it } from 'vitest';
import type { TeachingPlanEntryJson } from '@pace/db';
import { demoLesson, demoVerify } from '../../../ai/src/demoContent';
import { SHARE_TEMPLATE, SHARE_TITLE } from '../../../ai/src/demoProcedures';
import { currentCapabilities } from '../catalog';
import { compareKeys, lessonSolveItems } from '../content/verify';
import { checkLesson, lessonToolResults, type LessonCheckContext } from '../lessons/checks';
import { lessonOutput, type LessonOutput, type Segment } from '../lessons/schema';
import { act, applyPracticeGrade, applyVerifyGrade, buildSteps, dropPendingGrade, initialProgress, viewLesson, type ActResult, type LessonAction, type ProgressState, type SessionContext, type StepView } from '../lessons/session';
import { botAction } from '../testing';
import type { VariantTemplate } from '../variants/template';
import { actErroneous, compareErroneous, erroneousDone, hintNamesStep, isErroneous, newErroneous, viewErroneous, type ErroneousExample, type ErroneousState } from './erroneous';
import { actMixed, buildMixedSet, mixedDone, viewMixed, type ConfusableSibling } from './mixed';

const NODES = [
  { id: 'n3', title: 'Sample method 3: find a percentage of a number', kind: 'procedure', probe: 'What is 20% of 150?', practice: { variant_template: null, discriminates_from: [], error_bank: [{ error: 'Dividing by the percentage instead of by 100', misconception: 'Treats the percentage as the divisor' }] } },
  { id: 'n4', title: `Sample method 4: ${SHARE_TITLE}`, kind: 'procedure', probe: 'What percentage of 50 is 20?', practice: { variant_template: SHARE_TEMPLATE, discriminates_from: ['n3'], error_bank: [{ error: 'Dividing the whole by the part', misconception: 'Puts the larger number on top' }] } },
];
const PLAN: TeachingPlanEntryJson[] = NODES.map((n) => ({ node_id: n.id, sequencing: 'example_first', primary_format: 'text', ladder_start: 'L1', feedback_condition: 'hint_ladder' }));
/** The sample lesson of a skill about methods: both methods, each with an erroneous example. */
const methods = (): LessonOutput => lessonOutput.parse(demoLesson({ skill: { title: 'Percentage methods' }, lesson: { id: 'les1' }, nodes: NODES, teaching_plan: PLAN }));
/** The plain sample lesson for the same two nodes: no erroneous example. */
const plainLesson = (): LessonOutput => lessonOutput.parse(demoLesson({ skill: { title: 'Percentages' }, lesson: { id: 'les1' }, nodes: NODES, teaching_plan: PLAN }));

const checkContext = (overrides: Partial<LessonCheckContext> = {}): LessonCheckContext => ({
  lessonKey: 'les1',
  nodes: [
    { key: 'n3', kind: 'procedure', hasTemplate: false, errorBank: 1 },
    { key: 'n4', kind: 'procedure', hasTemplate: true, errorBank: 1 },
  ],
  plan: PLAN.map((p) => ({ ...p, ladder_start: 'L1' as const })),
  capabilities: currentCapabilities(),
  ...overrides,
});
const spotOf = (l: LessonOutput, node: string): ErroneousExample => l.exercises.find((e): e is ErroneousExample => isErroneous(e) && e.node_id === node)!;
const problems = (change: (l: LessonOutput) => void, ctx = checkContext()): string => {
  const l = methods();
  change(l);
  return checkLesson(l, ctx).join('\n');
};
const segment = <K extends Segment['kind']>(l: LessonOutput, node: string, kind: K) => l.segments.find((s) => s.node_id === node && s.kind === kind) as Extract<Segment, { kind: K }>;

describe('the checks on an erroneous example', () => {
  it('pass the sample lesson, and tell the reviewer what was checked', () => {
    expect(checkLesson(methods(), checkContext())).toEqual([]);
    expect(lessonToolResults(methods(), checkContext()).erroneous_examples).toContain('exactly one marked wrong');
    expect(methods().exercises.filter(isErroneous).map((e) => [e.node_id, e.answer.fix_value])).toEqual([['n3', 1.2], ['n4', null]]);
  });

  it('refuse one with no wrong step, and one with two', () => {
    expect(problems((l) => { for (const s of spotOf(l, 'n3').steps) s.wrong = false; })).toContain('exactly one step must be wrong, found 0');
    expect(problems((l) => { spotOf(l, 'n3').steps[0]!.wrong = true; })).toContain('exactly one step must be wrong, found 2');
  });

  it('take three to eight steps', () => {
    const short = methods();
    spotOf(short, 'n3').steps.splice(2);
    expect(lessonOutput.safeParse(short).success).toBe(false);
    const long = methods();
    const spot = spotOf(long, 'n3');
    spot.steps = Array.from({ length: 9 }, (_, i) => ({ id: `x${i + 1}`, step_md: `Line ${i + 1}.`, wrong: i === 1 }));
    expect(lessonOutput.safeParse(long).success).toBe(false);
    spot.steps.pop();
    expect(lessonOutput.safeParse(long).success).toBe(true);
  });

  it('need the node to be a procedure with an error bank, and name one of its entries', () => {
    const noBank = checkContext({ nodes: [{ key: 'n3', kind: 'procedure', hasTemplate: false, errorBank: 0 }, { key: 'n4', kind: 'procedure', hasTemplate: true, errorBank: 1 }] });
    expect(problems(() => {}, noBank)).toContain('the node has no error_bank, so it gets no erroneous example');
    expect(problems((l) => { spotOf(l, 'n3').answer.error_no = 2; })).toContain("answer.error_no: the node's error_bank has 1 entry");
    const concept = checkContext({ nodes: [{ key: 'n3', kind: 'concept', hasTemplate: false, errorBank: 1 }, { key: 'n4', kind: 'procedure', hasTemplate: true, errorBank: 1 }] });
    expect(problems(() => {}, concept)).toContain('an erroneous example belongs to a procedure node');
  });

  it('keep it in the ladder: at most one per node, never a verify item, never a practice segment without a ladder', () => {
    expect(
      problems((l) => {
        const extra = { ...structuredClone(spotOf(l, 'n3')), id: 'e99' };
        l.exercises.push(extra);
        segment(l, 'n3', 'practice').exercise_ids.push('e99');
      }),
    ).toContain('at most one erroneous example per procedure, found 2 for n3');
    expect(
      problems((l) => {
        const spot = spotOf(l, 'n3');
        segment(l, 'n3', 'practice').exercise_ids = segment(l, 'n3', 'practice').exercise_ids.filter((id) => id !== spot.id);
        segment(l, 'n3', 'verify').exercise_ids.push(spot.id);
        spot.hints = [];
      }),
    ).toContain('a verify item must be worked_problem or free_recall or code or sql, never a menu');
    expect(
      problems((l) => {
        const spot = spotOf(l, 'n3');
        const practice = segment(l, 'n3', 'practice');
        practice.exercise_ids = practice.exercise_ids.filter((id) => id !== spot.id);
        const at = l.segments.indexOf(practice);
        l.segments.splice(at + 1, 0, { id: 's99', node_id: 'n3', kind: 'practice', est_minutes: 1, exercise_ids: [spot.id], ladder: null });
      }),
    ).toContain('an erroneous example goes in the practice segment that has the ladder');
  });

  it('refuse a hint that points at the wrong step or states the right value', () => {
    expect(problems((l) => { spotOf(l, 'n3').hints[2]!.text_md = 'Look hard at step 2.'; })).toContain('hints.H3: the hint points at the wrong step');
    expect(problems((l) => { spotOf(l, 'n3').hints[1]!.text_md = 'The second step is the place to look.'; })).toContain('hints.H2: the hint points at the wrong step');
    expect(problems((l) => { spotOf(l, 'n3').hints[3]!.text_md = 'One percent of 120 is 1.2, so compare.'; })).toContain('hints.H4: the hint contains the answer ("1.2")');
    expect(hintNamesStep('Check x2 again.', 2, 'x2')).toBe(true);
    expect(hintNamesStep('Step 12 is long.', 1, 'x1')).toBe(false);
    expect(hintNamesStep('Take the first step yourself.', 2, 'x2')).toBe(false);
  });

  it('refuse a wrong step that already shows the right value, a fix that changes nothing, and a missing reason', () => {
    expect(problems((l) => { spotOf(l, 'n3').steps[1]!.step_md = 'Find one percent of 120: that is 1.2.'; })).toContain('the wrong step already states the right value (1.2)');
    expect(problems((l) => { const s = spotOf(l, 'n3'); s.answer.fix_md = s.steps[1]!.step_md; })).toContain('the fix is the same as the wrong step');
    expect(problems((l) => { spotOf(l, 'n3').explanation_md = ' '; })).toContain('explanation_md: say why the wrong step is wrong');
  });

  it('need a rubric with one core criterion when the fix is given in words', () => {
    expect(problems((l) => { spotOf(l, 'n4').rubric = []; })).toContain('rubric: an open item needs a rubric');
    expect(problems((l) => { spotOf(l, 'n3').rubric = []; })).toBe('');
  });

  it('refuse step ids used twice', () => {
    expect(problems((l) => { spotOf(l, 'n3').steps[2]!.id = 'x1'; })).toContain('steps: the id "x1" is used twice');
  });
});

describe('the blind solve of an erroneous example', () => {
  const KEYS = ['"wrong"', 'fix_md', 'fix_value', '120 ÷ 100', '10 ÷ 40', 'One percent is one hundredth', 'The part goes on top', 'error_no', 'Read each line and ask'];

  it('sends the solver the problem and the steps, and nothing that says which is wrong', () => {
    const items = lessonSolveItems(methods()).filter((i) => i.type === 'erroneous_example');
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ prompt_md: 'What is 30% of 120?', steps: [{ id: 'x1' }, { id: 'x2', text_md: 'Find one percent of 120: 120 ÷ 30 = 4.' }, { id: 'x3' }, { id: 'x4' }] });
    expect(Object.keys(items[0]!).sort()).toEqual(['answer_format', 'assets', 'item_id', 'prompt_md', 'steps', 'type']);
    for (const key of KEYS) expect(JSON.stringify(items), key).not.toContain(key);
  });

  it('compares the step the solver found with the key', () => {
    const [numeric, words] = [spotOf(methods(), 'n3'), spotOf(methods(), 'n4')];
    expect(compareErroneous(numeric, 'x2\n1.2')).toBe('match');
    expect(compareErroneous(numeric, '**x2**\nIt should give 1.2.')).toBe('match');
    // A different wrong step is a key mismatch like any other.
    expect(compareErroneous(numeric, 'x3\n1.2')).toBe('mismatch');
    expect(compareErroneous(numeric, 'x2\n4')).toBe('mismatch');
    expect(compareErroneous(numeric, 'x2')).toBe('needs_judgment');
    // The number is read whole: ".25" is a quarter, not 25, and "1e3" is a thousand, not 1.
    const quarter = { ...numeric, answer: { ...numeric.answer, fix_value: 0.25 } };
    expect(compareErroneous(quarter, 'x2\n.25')).toBe('match');
    expect(compareErroneous(quarter, 'x2\n25%')).toBe('match');
    expect(compareErroneous(quarter, 'x2\nAnswer: 1/4')).toBe('match');
    expect(compareErroneous({ ...numeric, answer: { ...numeric.answer, fix_value: 25 } }, 'x2\n.25')).toBe('mismatch');
    expect(compareErroneous({ ...numeric, answer: { ...numeric.answer, fix_value: 1000 } }, 'x2\n1e3')).toBe('match');
    expect(compareErroneous({ ...numeric, answer: { ...numeric.answer, fix_value: 1200 } }, 'x2\nIt gives 1,200 in all.')).toBe('match');
    // A line with more than one number is not guessed at.
    expect(compareErroneous(numeric, 'x2\n120 ÷ 100 = 1.2')).toBe('needs_judgment');
    expect(compareErroneous(numeric, 'x2\nStep 2 should give 1.2')).toBe('needs_judgment');
    expect(compareErroneous(numeric, 'The second line is wrong.')).toBe('needs_judgment');
    expect(compareErroneous(numeric, 'x2 or x3\n1.2')).toBe('needs_judgment');
    expect(compareErroneous(words, 'x2\nDivide the part by the whole.')).toBe('match');
    expect(compareErroneous(words, 'x4\nIt should say 25%.')).toBe('mismatch');
  });

  it('is solved by the demo verifier from the steps alone, and agrees with the key', () => {
    const lesson = methods();
    const solved = demoVerify({ mode: 'solve', solve_items: lessonSolveItems(lesson) }) as { resolutions: { item_id: string; my_answer_md: string }[] };
    const ids = lesson.exercises.filter(isErroneous).map((e) => e.id);
    const comparison = compareKeys(lesson, solved.resolutions).filter((c) => ids.includes(c.item_id));
    expect(comparison).toEqual(ids.map((item_id) => ({ item_id, agreement: 'match' })));
    // A lesson whose marked step is not the wrong one is caught: the solver names another.
    const swapped = methods();
    const spot = spotOf(swapped, 'n3');
    spot.steps[1]!.wrong = false;
    spot.steps[2]!.wrong = true;
    expect(compareKeys(swapped, solved.resolutions).find((c) => c.item_id === spot.id)).toEqual({ item_id: spot.id, agreement: 'mismatch' });
  });
});

describe('taking an erroneous example', () => {
  const e = (): ErroneousExample => spotOf(methods(), 'n3');
  const words = (): ErroneousExample => spotOf(methods(), 'n4');
  let n = 0;
  const id = () => `a${++n}`;
  const run = (ex: ErroneousExample, actions: Parameters<typeof actErroneous>[3][], worked = false): ErroneousState => {
    let state = newErroneous();
    for (const action of actions) {
      const r = actErroneous(ex, state, worked, action, id);
      if (!r.ok) throw new Error(r.error);
      state = r.state;
    }
    return state;
  };
  const PROTECTED = ['"wrong"', '120 ÷ 100', '1.2', 'One percent is one hundredth'];

  it('shows the steps without saying which is wrong, and keeps the fix back', () => {
    const view = viewErroneous(e(), newErroneous(), false, true);
    expect(view).toMatchObject({ phase: 'find', wrongStepId: null, wrongStepNo: null, fixKind: null, fix_md: null, explanation_md: null, canHint: true, picks: [] });
    expect(view.steps.map((s) => Object.keys(s).sort())).toEqual(Array(4).fill(['id', 'no', 'step_md']));
    for (const secret of PROTECTED) expect(JSON.stringify(view), secret).not.toContain(secret);
  });

  it('marks a wrong pick without giving the step away, then accepts the right one', () => {
    const missed = run(e(), [{ type: 'erroneous_pick', stepId: 'x3' }]);
    const view = viewErroneous(e(), missed, false, true);
    expect(view).toMatchObject({ phase: 'find', picks: [{ stepId: 'x3', no: 3, correct: false }], wrongStepId: null, fix_md: null });
    for (const secret of PROTECTED) expect(JSON.stringify(view), secret).not.toContain(secret);
    expect(actErroneous(e(), missed, false, { type: 'erroneous_pick', stepId: 'x3' }, id)).toEqual({ ok: false, error: 'You have already tried that step.' });
    expect(actErroneous(e(), missed, false, { type: 'erroneous_pick', stepId: 'zz' }, id)).toEqual({ ok: false, error: 'That is not one of the steps.' });
    expect(actErroneous(e(), missed, false, { type: 'erroneous_fix', text: '1.2' }, id)).toEqual({ ok: false, error: 'Find the wrong step first.' });

    const found = viewErroneous(e(), run(e(), [{ type: 'erroneous_pick', stepId: 'x3' }, { type: 'erroneous_pick', stepId: 'x2' }]), false, true);
    expect(found).toMatchObject({ phase: 'fix', wrongStepId: 'x2', wrongStepNo: 2, fixKind: 'number', fix_md: null, explanation_md: null, canHint: false });
    // The step is known now; what it should have been is still the learner's to give.
    expect(JSON.stringify(found)).not.toContain('120 ÷ 100');
  });

  it('checks a numeric fix in code, and shows the fix and the reason once it is right', () => {
    const picked = run(e(), [{ type: 'erroneous_pick', stepId: 'x2' }]);
    const wrong = actErroneous(e(), picked, false, { type: 'erroneous_fix', text: '4' }, id);
    expect(wrong).toMatchObject({ ok: true, attempt: { response: { type: 'free_response', text: '4' }, result: { erroneous: { part: 'fix', correct: false, key: 1.2 } } } });
    expect(wrong.ok && wrong.toGrade).toBeUndefined();
    expect(viewErroneous(e(), wrong.ok ? wrong.state : picked, false, true)).toMatchObject({ phase: 'fix', fix_md: null, attempts: [{ text: '4', correct: false }] });
    expect(actErroneous(e(), picked, false, { type: 'erroneous_fix', text: 'about one' }, id)).toEqual({ ok: false, error: 'Give a number here.' });
    expect(actErroneous(e(), picked, false, { type: 'erroneous_fix', text: '  ' }, id)).toMatchObject({ ok: false });

    const done = run(e(), [{ type: 'erroneous_pick', stepId: 'x2' }, { type: 'erroneous_fix', text: '4' }, { type: 'erroneous_fix', text: '1.20' }]);
    expect(erroneousDone(e(), done, false)).toBe(true);
    expect(viewErroneous(e(), done, false, true)).toMatchObject({ phase: 'done', fix_md: 'Find one percent of 120: 120 ÷ 100 = 1.2.', explanation_md: expect.stringContaining('One percent is one hundredth'), attempts: [{ correct: false }, { correct: true }] });
    expect(actErroneous(e(), done, false, { type: 'tell' }, id)).toMatchObject({ ok: false });
  });

  it('gives hints only while the step is still to be found, and tells everything on "just tell me"', () => {
    const hinted = run(e(), [{ type: 'hint' }, { type: 'hint' }]);
    expect(viewErroneous(e(), hinted, false, true).hints.map((h) => h.rung)).toEqual(['H1', 'H2']);
    expect(actErroneous(e(), run(e(), [{ type: 'erroneous_pick', stepId: 'x2' }]), false, { type: 'hint' }, id)).toMatchObject({ ok: false });
    expect(actErroneous(e(), run(e(), [{ type: 'hint' }, { type: 'hint' }, { type: 'hint' }, { type: 'hint' }]), false, { type: 'hint' }, id)).toMatchObject({ ok: false });
    const told = viewErroneous(e(), run(e(), [{ type: 'tell' }]), false, true);
    expect(told).toMatchObject({ phase: 'done', told: true, wrongStepId: 'x2', fix_md: expect.stringContaining('1.2'), explanation_md: expect.any(String) });
  });

  it('answers one miss with the solution when the plan says worked solutions', () => {
    const step = viewErroneous(e(), run(e(), [{ type: 'erroneous_pick', stepId: 'x1' }], true), true, true);
    expect(step).toMatchObject({ phase: 'fix', wrongStepId: 'x2', fix_md: null });
    const fix = viewErroneous(e(), run(e(), [{ type: 'erroneous_pick', stepId: 'x1' }, { type: 'erroneous_fix', text: '4' }], true), true, true);
    expect(fix).toMatchObject({ phase: 'done', fix_md: expect.stringContaining('1.2') });
  });

  it('sends a fix given in words to the blind grader, and keeps its sentence back until the fix is right', () => {
    const picked = run(words(), [{ type: 'erroneous_pick', stepId: 'x2' }]);
    expect(viewErroneous(words(), picked, false, true)).toMatchObject({ phase: 'fix', fixKind: 'text' });
    const sent = actErroneous(words(), picked, false, { type: 'erroneous_fix', text: 'Divide the part by the whole.' }, () => 'att1');
    expect(sent).toMatchObject({ ok: true, toGrade: true, attempt: { attemptId: 'att1', response: { type: 'free_response', text: 'Divide the part by the whole.' }, result: null } });
    const waiting = sent.ok ? sent.state : picked;
    expect(viewErroneous(words(), waiting, false, true)).toMatchObject({ awaitingGrade: true, attempts: [{ correct: null }] });
    expect(actErroneous(words(), waiting, false, { type: 'erroneous_fix', text: 'Another go.' }, id)).toEqual({ ok: false, error: 'Your last answer is still being checked.' });
    // Being told still works, so a check that never arrives (the app closed mid-way, say) cannot hold the lesson up.
    const told = actErroneous(words(), waiting, false, { type: 'tell' }, id);
    expect(told.ok && viewErroneous(words(), told.state, false, true)).toMatchObject({ phase: 'done', awaitingGrade: false, fix_md: expect.any(String) });
  });
});

// ---- Inside a lesson ----

const sessionContext = (lesson: LessonOutput, opts: { taught?: boolean; siblingTemplate?: VariantTemplate | null; plan?: TeachingPlanEntryJson[] } = {}): SessionContext => ({
  lesson,
  nodes: NODES.map((n) => ({
    key: n.id,
    title: n.title,
    kind: 'procedure' as const,
    template: (n.practice.variant_template as VariantTemplate | null) ?? lesson.variant_templates.find((t) => t.node_id === n.id)?.template ?? null,
    ...(n.id === 'n4'
      ? { confusable: [{ key: 'n3', title: NODES[0]!.title, template: opts.siblingTemplate === undefined ? (lesson.variant_templates.find((t) => t.node_id === 'n3')?.template ?? null) : opts.siblingTemplate, taught: opts.taught ?? true }] }
      : {}),
  })),
  plan: opts.plan ?? PLAN,
  seed: 'seed-1',
});

function session(lesson: LessonOutput, ctx = sessionContext(lesson)) {
  let progress: ProgressState = initialProgress();
  let n = 0;
  const records: NonNullable<Extract<ActResult, { ok: true }>['attempt']>[] = [];
  const grades: NonNullable<Extract<ActResult, { ok: true }>['grade']>[] = [];
  const api = {
    records,
    grades,
    get progress() {
      return progress;
    },
    set progress(p: ProgressState) {
      progress = p;
    },
    current: (): StepView => viewLesson(ctx, progress).steps.at(-1)!,
    ladder: (): Extract<StepView, { type: 'ladder' }> => {
      const view = api.current();
      if (view.type !== 'ladder') throw new Error(`on a ${view.type} step, not a ladder`);
      return view;
    },
    do(action: LessonAction): ActResult {
      const result = act(ctx, progress, action, () => `a${++n}`);
      if (result.ok) {
        progress = result.progress;
        if (result.attempt) records.push(result.attempt);
        if (result.grade) grades.push(result.grade);
      }
      return result;
    },
    /** Plays with the scripted learner until `stop` says so; grades arrive as full credit. */
    playUntil(stop: (view: StepView) => boolean, opts: { wrongFirst?: boolean } = {}) {
      for (let i = 0; i < 300 && !progress.completed && !stop(api.current()); i++) {
        const result = api.do(botAction(api.current(), lesson, opts));
        if (!result.ok) throw new Error(`${api.current().type}: ${result.error}`);
        if (result.grade?.kind === 'practice') progress = applyPracticeGrade(progress, result.grade.stepId, result.grade.attemptId, { grade: 'recalled', score: 1, feedbackLine: 'Good.' });
        if (result.grade?.kind === 'encode') progress = applyVerifyGrade(progress, result.grade.stepId, { receiptId: 'r1', result: { grade: 'recalled', feedbackLine: 'Complete.', criteria: [], ungradableReason: null } });
      }
    },
  };
  return api;
}
const error = (r: ActResult) => (r.ok ? null : r.error);
const onLadder = (node: string) => (v: StepView) => v.type === 'ladder' && v.nodeKey === node;
const percent = (stem: string): number => {
  const share = /What percentage of (\d+) is (\d+)/.exec(stem);
  if (share) return (Number(share[2]) / Number(share[1])) * 100;
  const m = /(\d+)% of (\d+)/.exec(stem)!;
  return (Number(m[1]) * Number(m[2])) / 100;
};

describe('the erroneous example in a lesson', () => {
  it('is never a step of its own', () => {
    const lesson = methods();
    const ids = lesson.exercises.filter(isErroneous).map((e) => e.id);
    expect(buildSteps(lesson).filter((s) => 'exerciseId' in s && ids.includes(s.exerciseId))).toEqual([]);
    expect(buildSteps(lesson)).toHaveLength(buildSteps(plainLesson()).length);
  });

  it('comes after the worked example and holds the problems back until it is done', () => {
    const s = session(methods());
    s.playUntil(onLadder('n3'));
    // While the worked example is being stepped through, nothing of the erroneous example is sent.
    expect(s.ladder()).toMatchObject({ rung: 'L1', problem: null });
    expect(s.ladder()).not.toHaveProperty('erroneous');
    s.do({ type: 'ladder_step', text: 'find a tenth' });
    expect(s.ladder()).not.toHaveProperty('erroneous');
    s.do({ type: 'ladder_step', text: 'double it' });

    const gate = s.ladder();
    expect(gate).toMatchObject({ rung: 'L2', problem: null, canContinue: false, erroneous: { phase: 'find', prompt_md: 'What is 30% of 120?', wrongStepId: null, fix_md: null } });
    expect(gate.worked?.final_answer_md).toBe('30');
    for (const secret of ['"wrong"', '120 ÷ 100', 'One percent is one hundredth']) expect(JSON.stringify(gate), secret).not.toContain(secret);
    expect(error(s.do({ type: 'ladder_answer', text: '12' }))).toBe('Find the wrong step in the example first, or ask to be told.');
    expect(error(s.do({ type: 'continue' }))).toBe('Finish the practice problems first.');

    expect(s.do({ type: 'erroneous_pick', stepId: 'x4' })).toMatchObject({ ok: true, attempt: { context: 'practice', itemId: spotOf(methods(), 'n3').id, nodeKey: 'n3', response: { type: 'erroneous_pick', step_id: 'x4' }, result: { erroneous: { part: 'find', correct: false } } } });
    expect(s.do({ type: 'hint' }).ok).toBe(true);
    expect(s.ladder().erroneous).toMatchObject({ phase: 'find', hints: [{ rung: 'H1' }], picks: [{ no: 4, correct: false }] });
    s.do({ type: 'erroneous_pick', stepId: 'x2' });
    expect(s.ladder()).toMatchObject({ problem: null, erroneous: { phase: 'fix', wrongStepNo: 2, fixKind: 'number' } });
    const fixed = s.do({ type: 'erroneous_fix', text: '1.2' });
    expect(fixed).toMatchObject({ ok: true, attempt: { context: 'practice', hintsUsed: 1, told: false } });
    // Code checked the number: nothing goes to the grader, and nothing is graded for a receipt.
    expect(s.grades).toEqual([]);

    const after = s.ladder();
    expect(after).toMatchObject({ rung: 'L2', erroneous: { phase: 'done', fix_md: expect.stringContaining('1.2') }, problem: { no: 1, stem: expect.stringMatching(/^What is \d+% of \d+\?$/) } });
    expect(error(s.do({ type: 'erroneous_pick', stepId: 'x1' }))).toBe('That is not possible on this step.');
  });

  it('is put away on the faded and cold rungs, like the worked example, and comes back when the practice ends', () => {
    const s = session(methods());
    s.playUntil((v) => onLadder('n3')(v) && v.type === 'ladder' && v.rung === 'L3' && v.problem !== null);
    expect(s.ladder()).not.toHaveProperty('erroneous');
    s.playUntil((v) => onLadder('n3')(v) && v.type === 'ladder' && v.rung === 'L4' && v.problem !== null);
    expect(s.ladder()).toMatchObject({ worked: null });
    expect(s.ladder()).not.toHaveProperty('erroneous');
    expect(JSON.stringify(s.ladder())).not.toContain('120 ÷ 100');
    s.playUntil((v) => onLadder('n3')(v) && v.type === 'ladder' && v.canContinue);
    expect(s.ladder()).toMatchObject({ erroneous: { phase: 'done' } });
  });

  it('can be told, which finishes it and opens the problems', () => {
    const s = session(methods());
    s.playUntil((v) => onLadder('n3')(v) && v.type === 'ladder' && v.erroneous !== undefined);
    s.do({ type: 'tell' });
    expect(s.ladder()).toMatchObject({ erroneous: { phase: 'done', told: true, wrongStepId: 'x2' }, problem: { no: 1 } });
  });

  it('sends a fix in words to the grader as practice, and takes its result back into the ladder', () => {
    const s = session(methods());
    s.playUntil((v) => onLadder('n4')(v) && v.type === 'ladder' && v.erroneous !== undefined);
    s.do({ type: 'erroneous_pick', stepId: 'x2' });
    const sent = s.do({ type: 'erroneous_fix', text: 'Divide the part by the whole, so ten over forty.' });
    expect(sent).toMatchObject({ ok: true, grade: { kind: 'practice', stepId: s.ladder().id }, attempt: { context: 'practice', itemId: spotOf(methods(), 'n4').id, response: { type: 'free_response' } } });
    const grade = s.grades.at(-1)!;
    expect(s.ladder()).toMatchObject({ problem: null, erroneous: { awaitingGrade: true } });

    // A grade that could not be had: the learner may try again, and nothing is marked right.
    const dropped = dropPendingGrade(s.progress, grade.stepId, grade.attemptId);
    expect(viewLesson(sessionContext(methods()), dropped).steps.at(-1)).toMatchObject({ erroneous: { phase: 'fix', awaitingGrade: false, attempts: [{ correct: false, feedbackLine: null }] } });

    // A part-right answer keeps the grader's sentence back; a full one finishes the example.
    const partial = applyPracticeGrade(s.progress, grade.stepId, grade.attemptId, { grade: 'partial', score: 0.6, feedbackLine: 'Say which number goes on top.' });
    expect(viewLesson(sessionContext(methods()), partial).steps.at(-1)).toMatchObject({ erroneous: { phase: 'fix', attempts: [{ correct: false, grade: 'partial', feedbackLine: null }] } });
    s.progress = applyPracticeGrade(s.progress, grade.stepId, grade.attemptId, { grade: 'recalled', score: 1, feedbackLine: 'That is it.' });
    expect(s.ladder()).toMatchObject({ erroneous: { phase: 'done', attempts: [{ correct: true, feedbackLine: 'That is it.' }], fix_md: 'Divide the part by the whole: 10 ÷ 40 = 0.25.' }, problem: { no: 1 } });
  });

  it('is left out of a lesson that has none: the problems follow the worked example at once, as before', () => {
    const s = session(plainLesson());
    s.playUntil(onLadder('n3'));
    s.do({ type: 'ladder_step', text: 'a' });
    s.do({ type: 'ladder_step', text: 'b' });
    expect(s.ladder()).toMatchObject({ rung: 'L2', problem: { no: 1 } });
    expect(s.ladder()).not.toHaveProperty('erroneous');
    expect(s.ladder()).not.toHaveProperty('mixed');
  });
});

describe('entering steps on the cold solve', () => {
  const toColdSolve = (s: ReturnType<typeof session>) => {
    s.playUntil((v) => onLadder('n3')(v) && v.type === 'ladder' && v.rung === 'L4' && v.problem !== null);
    return s.ladder().problem!;
  };

  it('offers the steps by name on the cold solve only, never with their values', () => {
    const s = session(plainLesson());
    s.playUntil((v) => onLadder('n3')(v) && v.type === 'ladder' && v.problem !== null);
    expect(s.ladder()).toMatchObject({ rung: 'L2' });
    expect(s.ladder().problem).not.toHaveProperty('steps');
    const problem = toColdSolve(s);
    expect(problem.steps).toEqual([{ name: 'tenth', label: 'Ten percent of the number' }, { name: 'twentieth', label: 'Five percent of the number' }]);
  });

  it('names the first wrong step, and says so when the answer is right all the same', () => {
    const s = session(plainLesson());
    const problem = toColdSolve(s);
    const n = Number(/of (\d+)/.exec(problem.stem)![1]);
    const result = s.do({ type: 'ladder_answer', text: String(percent(problem.stem)), steps: [{ name: 'tenth', text: String(n / 10) }, { name: 'twentieth', text: String(n / 20 + 1) }] });
    expect(result.ok).toBe(true);
    const last = s.ladder().results.at(-1)!;
    expect(last).toMatchObject({ rung: 'L4', correct: true, stepNote: `The answer is right; step 2 was not. Step 2 (Five percent of the number) should be ${n / 20}.`, steps: [{ no: 1, correct: true }, { no: 2, correct: false }] });
    // The final answer alone decided it: the cold solve was right, so the ladder is finished.
    expect(s.ladder().canContinue).toBe(true);
    expect(s.records.at(-1)).toMatchObject({ context: 'ladder', response: { steps: [{ name: 'tenth' }, { name: 'twentieth' }] }, result: { correct: true, steps: { firstWrong: { no: 2 } } } });
    expect(s.grades).toEqual([]);
  });

  it('marks a wrong answer wrong however right the steps were', () => {
    const s = session(plainLesson());
    const problem = toColdSolve(s);
    const n = Number(/of (\d+)/.exec(problem.stem)![1]);
    s.do({ type: 'ladder_answer', text: '1', steps: [{ name: 'tenth', text: String(n / 10) }, { name: 'twentieth', text: String(n / 20) }] });
    expect(s.ladder().results.at(-1)).toMatchObject({ correct: false, stepNote: 'Every step is right, so the slip came after the last one.' });
    expect(s.ladder()).toMatchObject({ rung: 'L3', canContinue: false });
  });

  it('says nothing about steps when none were entered, exactly as before', () => {
    const s = session(plainLesson());
    const problem = toColdSolve(s);
    s.do({ type: 'ladder_answer', text: String(percent(problem.stem)) });
    const last = s.ladder().results.at(-1)!;
    expect(last).toEqual({ no: problem.no, rung: 'L4', given: String(percent(problem.stem)), correct: true, answer: String(percent(problem.stem)) });
    expect(s.records.at(-1)).toMatchObject({ response: { text: String(percent(problem.stem)) }, result: { correct: true, rung: 'L4', key: expect.any(Number) } });
    expect(s.records.at(-1)!.result).not.toHaveProperty('steps');
  });
});

describe('the mixed set', () => {
  const own = { key: 'n4', title: 'Share', template: SHARE_TEMPLATE as VariantTemplate };
  const percentTemplate = plainLesson().variant_templates[0]!.template!;
  const sibling = (key: string, overrides: Partial<ConfusableSibling> = {}): ConfusableSibling => ({ key, title: `Method ${key}`, template: percentTemplate, taught: true, ...overrides });
  const counts = (set: NonNullable<ReturnType<typeof buildMixedSet>>): Record<string, number> => Object.fromEntries(set.methods.map((m) => [m.key, set.problems.filter((p) => p.methodKey === m.key).length]));

  it('is the same for the same seed, and different for another', () => {
    const a = buildMixedSet(own, [sibling('n3')], 'seed-1');
    expect(a).toEqual(buildMixedSet(own, [sibling('n3')], 'seed-1'));
    expect(JSON.stringify(a)).not.toBe(JSON.stringify(buildMixedSet(own, [sibling('n3')], 'seed-2')));
    expect(a).toMatchObject({ index: 0, pick: null, results: [] });
  });

  it('holds four to six problems, balanced between the methods and numbered in a shuffled order', () => {
    expect(counts(buildMixedSet(own, [sibling('n3')], 's')!)).toEqual({ n4: 2, n3: 2 });
    expect(counts(buildMixedSet(own, [sibling('n3'), sibling('n5')], 's')!)).toEqual({ n4: 2, n3: 2, n5: 2 });
    expect(counts(buildMixedSet(own, [sibling('n3'), sibling('n5'), sibling('n6')], 's')!)).toEqual({ n4: 1, n3: 1, n5: 1, n6: 1 });
    const six = buildMixedSet(own, ['n3', 'n5', 'n6', 'n7', 'n8'].map((k) => sibling(k)), 's')!;
    expect(six.problems).toHaveLength(6);
    // More siblings than fit: the first five are used.
    const capped = buildMixedSet(own, ['n3', 'n5', 'n6', 'n7', 'n8', 'n9', 'n10'].map((k) => sibling(k)), 's')!;
    expect(capped.methods.map((m) => m.key).sort()).toEqual(['n3', 'n4', 'n5', 'n6', 'n7', 'n8']);
    expect(capped.problems.map((p) => p.no)).toEqual([1, 2, 3, 4, 5, 6]);
    // Some seed mixes the two methods: the order is not "all of one, then all of the other" every time.
    const orders = Array.from({ length: 12 }, (_, i) => buildMixedSet(own, [sibling('n3')], `s${i}`)!.problems.map((p) => p.methodKey).join(''));
    expect(new Set(orders).size).toBeGreaterThan(1);
    // Two problems from one template are two different problems.
    for (const set of [buildMixedSet(own, [sibling('n3')], 'a')!, buildMixedSet(own, [sibling('n3')], 'b')!]) expect(new Set(set.problems.map((p) => p.stem)).size).toBe(4);
  });

  it('is left out when a sibling is untaught or has no usable template, or there are no siblings', () => {
    expect(buildMixedSet(own, undefined, 's')).toBeNull();
    expect(buildMixedSet(own, [], 's')).toBeNull();
    expect(buildMixedSet(own, [sibling('n3', { taught: false })], 's')).toBeNull();
    expect(buildMixedSet(own, [sibling('n3', { template: null })], 's')).toBeNull();
    // One sibling out of two is enough to leave it out.
    expect(buildMixedSet(own, [sibling('n3'), sibling('n5', { taught: false })], 's')).toBeNull();
    const music = { ...percentTemplate, steps: null, answer: { kind: 'music_theory' as const, expr: null, call: "interval_between('C', 'G')", language: null, solution_code: null, tests: null } };
    expect(buildMixedSet(own, [sibling('n3', { template: music })], 's')).toBeNull();
    expect(buildMixedSet({ ...own, template: null as unknown as VariantTemplate }, [sibling('n3')], 's')).toBeNull();
    expect(buildMixedSet(own, [sibling('n4')], 's')).toBeNull();
  });

  it('asks for the method first, then the answer, and never sends which method fits before the pick', () => {
    let state = buildMixedSet(own, [sibling('n3')], 'seed-1')!;
    const first = state.problems[0]!;
    const view = viewMixed(state);
    expect(view).toMatchObject({ total: 4, problem: { no: 1, stem: first.stem, picked: null }, results: [] });
    expect(Object.keys(view.problem!).sort()).toEqual(['no', 'picked', 'stem']);
    expect(JSON.stringify(view)).not.toContain('methodKey');
    expect(actMixed(state, { type: 'method_answer', text: '5' })).toEqual({ ok: false, error: 'Pick the method first.' });
    expect(actMixed(state, { type: 'method_pick', key: 'n99' })).toMatchObject({ ok: false });

    // A wrong pick is marked, the method that fits is named, and the problem is still solved.
    const other = first.methodKey === 'n4' ? 'n3' : 'n4';
    const picked = actMixed(state, { type: 'method_pick', key: other });
    state = picked.ok ? picked.state : state;
    expect(viewMixed(state).problem).toMatchObject({ picked: { key: other, right: false, method: first.methodKey === 'n4' ? 'Share' : 'Method n3' } });
    expect(actMixed(state, { type: 'method_pick', key: 'n4' })).toMatchObject({ ok: false });
    expect(actMixed(state, { type: 'method_answer', text: ' ' })).toMatchObject({ ok: false });
    const solved = actMixed(state, { type: 'method_answer', text: String(first.answer) });
    expect(solved).toMatchObject({ ok: true, attempt: { no: 1, result: { mixed: { method: first.methodKey, picked: other, pickedRight: false, correct: true } } } });
    state = solved.ok ? solved.state : state;
    expect(viewMixed(state)).toMatchObject({ problem: { no: 2, picked: null }, results: [{ no: 1, pickedRight: false, correct: true, given: String(first.answer) }] });

    for (const p of state.problems.slice(1)) {
      const a = actMixed(state, { type: 'method_pick', key: p.methodKey });
      const b = a.ok ? actMixed(a.state, { type: 'method_answer', text: '0.001' }) : a;
      state = b.ok ? b.state : state;
    }
    expect(mixedDone(state)).toBe(true);
    expect(viewMixed(state)).toMatchObject({ problem: null, results: [{ no: 1 }, { no: 2, pickedRight: true, correct: false }, { no: 3 }, { no: 4 }] });
    expect(actMixed(state, { type: 'method_pick', key: 'n4' })).toMatchObject({ ok: false });
  });
});

describe('"which method fits?" in a lesson', () => {
  const solved = (v: StepView) => onLadder('n4')(v) && v.type === 'ladder' && v.mixed !== undefined;

  it('ends the ladder of the newer method once its sibling has been taught', () => {
    const s = session(methods());
    s.playUntil(solved);
    const view = s.ladder();
    expect(view).toMatchObject({ canContinue: false, problem: null, worked: null, mixed: { total: 4, problem: { no: 1, picked: null }, results: [] } });
    expect(view.mixed!.methods.map((m) => m.key).sort()).toEqual(['n3', 'n4']);
    expect(view.results.at(-1)).toMatchObject({ rung: 'L4', correct: true });
    expect(error(s.do({ type: 'continue' }))).toBe('Finish the practice problems first.');
    expect(error(s.do({ type: 'ladder_answer', text: '1' }))).toBe('Pick the method that fits, then solve the problem.');

    const before = s.records.length;
    s.playUntil((v) => v.type !== 'ladder' || v.canContinue, { wrongFirst: true });
    const done = s.ladder();
    expect(done).toMatchObject({ canContinue: true, mixed: { problem: null, results: [{ no: 1, pickedRight: false, correct: true }, { pickedRight: true, correct: true }, { pickedRight: true, correct: true }, { pickedRight: true, correct: true }] } });
    // One stored answer per problem, as ladder practice. Nothing is graded for a receipt and no grader is asked.
    const stored = s.records.slice(before);
    expect(stored.map((r) => [r.context, r.itemId, r.nodeKey])).toEqual([1, 2, 3, 4].map((no) => ['ladder', `${done.id}#mix${no}`, 'n4']));
    expect(stored.every((r) => r.variant !== null)).toBe(true);
    expect(s.grades.filter((g) => g.stepId === done.id && g.kind !== 'practice')).toEqual([]);
    expect(s.do({ type: 'continue' }).ok).toBe(true);
  });

  it('puts the worked example and the erroneous example away while it is open, even when the ladder ended on a lower rung', () => {
    const s = session(methods());
    s.playUntil((v) => onLadder('n4')(v) && v.type === 'ladder' && v.rung === 'L2' && v.problem !== null);
    // Six misses in a row: the ladder stops at its cap without ever leaving the completion rung.
    for (let i = 0; i < 6; i++) s.do({ type: 'ladder_answer', text: '0.001' });
    expect(s.ladder()).toMatchObject({ rung: 'L2', worked: null, problem: null, canContinue: false, mixed: { total: 4 } });
    expect(s.ladder()).not.toHaveProperty('erroneous');
    s.playUntil((v) => v.type !== 'ladder' || v.canContinue);
    expect(s.ladder()).toMatchObject({ canContinue: true, worked: { final_answer_md: '40' }, erroneous: { phase: 'done' } });
  });

  it('is the same set after a reload, because it is kept with the lesson progress', () => {
    const s = session(methods());
    s.playUntil(solved);
    const again = viewLesson(sessionContext(methods(), { taught: false }), JSON.parse(JSON.stringify(s.progress)) as ProgressState).steps.at(-1);
    expect(again).toMatchObject({ mixed: s.ladder().mixed });
  });

  it('is left out when the sibling has not been taught, or has no template: the ladder ends with the cold solve', () => {
    for (const ctx of [sessionContext(methods(), { taught: false }), sessionContext(methods(), { siblingTemplate: null })]) {
      const s = session(methods(), ctx);
      s.playUntil((v) => onLadder('n4')(v) && v.type === 'ladder' && v.canContinue);
      expect(s.ladder()).not.toHaveProperty('mixed');
      expect(s.ladder().results.at(-1)).toMatchObject({ rung: 'L4', correct: true });
    }
  });

  it('is not given to a method with no siblings', () => {
    const s = session(methods());
    s.playUntil((v) => onLadder('n3')(v) && v.type === 'ladder' && v.canContinue);
    expect(s.ladder()).not.toHaveProperty('mixed');
  });
});
