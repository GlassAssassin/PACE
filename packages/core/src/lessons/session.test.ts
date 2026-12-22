import { describe, expect, it } from 'vitest';
import { demoLesson } from '../../../ai/src/demoContent';
import type { TeachingPlanEntryJson } from '@pace/db';
import { botAction } from '../testing';
import { lessonOutput, type LessonOutput } from './schema';
import {
  act,
  applyPracticeGrade,
  applyVerifyGrade,
  buildSteps,
  dropPendingGrade,
  initialProgress,
  publicExercise,
  viewLesson,
  type ActResult,
  type LessonAction,
  type ProgressState,
  type SessionContext,
  type StepView,
} from './session';

const NODES = [
  { id: 'n1', title: 'What a percentage is', kind: 'concept', probe: 'What does percent mean?', practice: null },
  { id: 'n2', title: 'The percent sign', kind: 'fact', probe: 'What is the sign for percent?', practice: null },
  { id: 'n3', title: 'Find a percentage of a number', kind: 'procedure', probe: 'What is 20% of 150?', practice: { variant_template: null } },
];
const PLAN: TeachingPlanEntryJson[] = NODES.map((n) => ({ node_id: n.id, sequencing: 'example_first', primary_format: 'text', ladder_start: n.kind === 'procedure' ? 'L1' : null, feedback_condition: 'hint_ladder' }));
const body: LessonOutput = lessonOutput.parse(demoLesson({ lesson: { id: 'les1' }, nodes: NODES, teaching_plan: PLAN }));
const context = (plan = PLAN): SessionContext => ({
  lesson: body,
  nodes: NODES.map((n) => ({ key: n.id, title: n.title, kind: n.kind as 'concept', template: body.variant_templates.find((t) => t.node_id === n.id)?.template ?? null })),
  plan,
  seed: 'seed-1',
});

/** A tiny harness: applies actions and keeps the progress, numbering stored answers a1, a2, … */
function session(ctx = context()) {
  let progress: ProgressState = initialProgress();
  let n = 0;
  const api = {
    get progress() {
      return progress;
    },
    set progress(p: ProgressState) {
      progress = p;
    },
    last: undefined as ActResult | undefined,
    view: () => viewLesson(ctx, progress),
    current: (): StepView => viewLesson(ctx, progress).steps.at(-1)!,
    do(action: LessonAction): ActResult {
      const result = act(ctx, progress, action, () => `a${++n}`);
      if (result.ok) progress = result.progress;
      api.last = result;
      return result;
    },
    /** Plays forward with the scripted learner until `stop` says so. Grades arrive as the demo grader would give them. */
    playUntil(stop: (view: StepView) => boolean, max = 200) {
      for (let i = 0; i < max && !progress.completed && !stop(api.current()); i++) {
        const result = api.do(botAction(api.current(), body));
        if (!result.ok) throw new Error(`${api.current().type}: ${result.error}`);
        if (result.grade?.kind === 'practice') progress = applyPracticeGrade(progress, result.grade.stepId, result.grade.attemptId, { grade: 'recalled', score: 1, feedbackLine: 'Good.' });
        if (result.grade?.kind === 'encode') {
          progress = applyVerifyGrade(progress, result.grade.stepId, { receiptId: 'r1', result: { grade: 'recalled', feedbackLine: 'Complete.', criteria: [], ungradableReason: null } });
        }
      }
    },
  };
  return api;
}
const error = (r: ActResult) => (r.ok ? null : r.error);
const SECRETS = ['Demo mode: with the real AI engine', 'A complete answer states the idea', 'States the central idea correctly', 'That mixes up cause and effect', 'personalised'];

describe('buildSteps', () => {
  it('turns the lesson into steps, folding each hint ladder into its prediction', () => {
    const steps = buildSteps(body);
    expect(steps.filter((s) => s.nodeKey === 'n1').map((s) => s.type)).toEqual(['read', 'predict', 'explain', 'self_explain', 'read', 'exercise', 'verify', 'read']);
    expect(steps.filter((s) => s.nodeKey === 'n2').map((s) => s.type)).toEqual(['read', 'predict', 'explain', 'exercise', 'verify', 'read']);
    expect(steps.filter((s) => s.nodeKey === 'n3').map((s) => s.type)).toEqual(['read', 'predict', 'ladder', 'exercise', 'verify', 'read']);
    expect(new Set(steps.map((s) => s.id)).size).toBe(steps.length);
  });
});

describe('attempt first', () => {
  it('shows only the steps taken so far, and nothing of the explanation before the prediction', () => {
    const s = session();
    expect(s.view().steps.map((v) => v.type)).toEqual(['read']);
    s.do({ type: 'continue' });
    expect(s.view().steps.map((v) => v.type)).toEqual(['read', 'predict']);
    expect(JSON.stringify(s.view())).not.toContain('this is where the idea is explained');
    // The explanation can't be reached without committing to something.
    expect(error(s.do({ type: 'continue' }))).toContain('Have a go first');
    expect(error(s.do({ type: 'commit', text: '   ' }))).toContain('Write a guess');
    expect(s.do({ type: 'commit', noIdea: true }).ok).toBe(true);
    expect(s.current()).toMatchObject({ type: 'predict', attempts: [{ text: '', noIdea: true }], canContinue: true });
    s.do({ type: 'continue' });
    expect(s.current()).toMatchObject({ type: 'explain', content_md: expect.stringContaining('this is where the idea is explained') });
  });

  it('gives a struggle hint only after an attempt, one at a time, up to the budget', () => {
    const s = session();
    s.do({ type: 'continue' });
    expect(error(s.do({ type: 'hint' }))).toContain('No more hints');
    s.do({ type: 'commit', text: 'first guess' });
    expect(s.current()).toMatchObject({ canHint: true, hints: [] });
    s.do({ type: 'hint' });
    expect(s.current()).toMatchObject({ hints: [{ rung: 'H1' }], canHint: false });
    // Another attempt has to follow the hint before the next one.
    expect(error(s.do({ type: 'hint' }))).toContain('No more hints');
    s.do({ type: 'commit', text: 'second guess' });
    s.do({ type: 'hint' });
    s.do({ type: 'commit', text: 'third guess' });
    expect(s.current()).toMatchObject({ hints: [{ rung: 'H1' }, { rung: 'H2' }], canHint: false });
    expect((s.current() as Extract<StepView, { type: 'predict' }>).attempts).toHaveLength(3);
    expect(error(s.do({ type: 'commit', text: 'fourth' }))).toContain('already answered');
  });

  it('a fact has no hint ladder on its prediction', () => {
    const s = session();
    s.playUntil((v) => v.type === 'predict' && v.nodeKey === 'n2');
    s.do({ type: 'commit', text: 'a guess' });
    expect(s.current()).toMatchObject({ canHint: false, canContinue: true });
  });
});

describe('explanations', () => {
  it('switches to another format and back, and notes each switch', () => {
    const s = session();
    s.playUntil((v) => v.type === 'explain');
    expect(s.current()).toMatchObject({ format: 'text', showing: 0, alternatives: 1 });
    const switched = s.do({ type: 'explain_differently' });
    expect(switched.ok && switched.observation).toEqual({ nodeKey: 'n1', kind: 'explain_differently', showing: 1 });
    expect(s.current()).toMatchObject({ format: 'visual', showing: 1, assets: [{ kind: 'mermaid' }] });
    s.do({ type: 'explain_differently' });
    expect(s.current()).toMatchObject({ format: 'text', showing: 0 });
  });

  it('shows the model answer of a self-explanation only after the learner has written theirs', () => {
    const s = session();
    s.playUntil((v) => v.type === 'self_explain');
    expect(s.current()).toMatchObject({ text: null, model_answer_md: null });
    expect(error(s.do({ type: 'continue' }))).toContain('Write your explanation first');
    s.do({ type: 'commit', text: 'because it follows' });
    expect(s.current()).toMatchObject({ text: 'because it follows', model_answer_md: expect.stringContaining('follows from what came before') });
    expect(error(s.do({ type: 'commit', text: 'again' }))).toContain('already answered');
  });
});

describe('practice', () => {
  const atPractice = (node = 'n1', plan = PLAN) => {
    const s = session(context(plan));
    s.playUntil((v) => v.type === 'exercise' && v.nodeKey === node);
    return s;
  };
  const view = (s: ReturnType<typeof session>) => s.current() as Extract<StepView, { type: 'exercise' }>;

  it('never sends the key, the explanation or unrevealed hints with the question', () => {
    const s = atPractice();
    const sent = JSON.stringify(s.current());
    for (const secret of SECRETS) expect(sent, secret).not.toContain(secret);
    expect(sent).not.toContain('Read the question again');
    expect(view(s)).toMatchObject({ hints: [], canHint: true, explanation_md: null, answer_md: null, canContinue: false });
    expect(Object.keys(view(s).exercise).sort()).toEqual(['assets', 'id', 'options', 'prompt_md', 'type']);
  });

  it('shuffles the options the same way every time for one learner', () => {
    const e = body.exercises.find((x) => x.type === 'mcq')!;
    const order = (seed: string) => publicExercise(e, seed).options!.map((o) => o.id).join('');
    expect(order('seed-1')).toBe(order('seed-1'));
    expect(new Set(['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8'].map(order)).size).toBeGreaterThan(1);
  });

  it('reveals hints one at a time on request', () => {
    const s = atPractice();
    for (let i = 1; i <= 4; i++) {
      s.do({ type: 'hint' });
      expect(view(s).hints.map((h) => h.rung)).toEqual(['H1', 'H2', 'H3', 'H4'].slice(0, i));
    }
    expect(view(s).canHint).toBe(false);
    expect(error(s.do({ type: 'hint' }))).toContain('no more hints');
  });

  it('a wrong answer gets the feedback for that option, a retry, and no key', () => {
    const s = atPractice();
    const wrong = s.do({ type: 'answer', response: { type: 'mcq', option_ids: ['b'] } });
    expect(wrong.ok && wrong.attempt).toMatchObject({ attemptId: 'a1', context: 'practice', nodeKey: 'n1', hintsUsed: 0, told: false });
    expect(wrong.ok && wrong.grade).toBeUndefined();
    expect(view(s).attempts[0]).toMatchObject({ correct: false, score: 0, feedback: [{ option_id: 'b', feedback_md: 'That mixes up cause and effect.' }] });
    expect(view(s)).toMatchObject({ explanation_md: null, answer_md: null, canContinue: true, canHint: true });

    s.do({ type: 'hint' });
    const right = s.do({ type: 'answer', response: { type: 'mcq', option_ids: ['a'] } });
    expect(right.ok && right.attempt).toMatchObject({ attemptId: 'a2', hintsUsed: 1 });
    expect(view(s)).toMatchObject({ explanation_md: expect.stringContaining('Demo mode'), answer_md: 'The first statement', canHint: false });
  });

  it('refuses a blank answer and an answer of the wrong shape', () => {
    const s = atPractice();
    expect(error(s.do({ type: 'answer', response: { type: 'mcq', option_ids: [] } }))).toContain('Give an answer first');
    expect(error(s.do({ type: 'answer', response: { type: 'short_answer', text: 'a' } }))).toContain('does not fit this question');
    expect(error(s.do({ type: 'continue' }))).toContain('Try the question first');
  });

  it('"just tell me" shows the answer and marks later answers as told', () => {
    const s = atPractice();
    s.do({ type: 'tell' });
    expect(view(s)).toMatchObject({ told: true, answer_md: 'The first statement', explanation_md: expect.any(String), canContinue: true, canHint: false });
    const after = s.do({ type: 'answer', response: { type: 'mcq', option_ids: ['a'] } });
    expect(after.ok && after.attempt).toMatchObject({ told: true });
    expect(error(s.do({ type: 'tell' }))).toContain('already shown');
  });

  it('under the worked-solution style, one miss reveals the solution', () => {
    const s = atPractice('n1', PLAN.map((p) => ({ ...p, feedback_condition: 'worked_solution' })));
    s.do({ type: 'answer', response: { type: 'mcq', option_ids: ['c'] } });
    expect(view(s)).toMatchObject({ explanation_md: expect.any(String), answer_md: 'The first statement' });
  });

  it('flags a near miss in a typed answer', () => {
    const s = atPractice('n2');
    s.do({ type: 'answer', response: { type: 'short_answer', text: 'Personalzed' } });
    expect(view(s).attempts[0]).toMatchObject({ correct: true, close: true });
  });

  it('checks a worked problem’s number in code', () => {
    const s = atPractice('n3');
    const wrong = s.do({ type: 'answer', response: { type: 'worked_problem', text: 'I guessed', final: '31' } });
    expect(wrong.ok && wrong.attempt?.result).toEqual({ numeric: { parsed: 31, correct: false, key: 30 } });
    expect(wrong.ok && wrong.grade).toBeUndefined();
    s.do({ type: 'answer', response: { type: 'worked_problem', text: 'ten percent is 20, five percent is 10', final: '30.0' } });
    expect(view(s).attempts.map((a) => a.correct)).toEqual([false, true]);
  });

  it('sends an open answer to the grader and waits for it', () => {
    const open: LessonOutput = { ...body, exercises: body.exercises.map((e) => (e.type === 'mcq' ? ({ ...e, type: 'free_response', answer: { model_answer_md: 'The idea.' }, rubric: [{ id: 'c1', criterion: 'Idea', points: 1, core: true }], options: undefined } as never) : e)) };
    const s = session({ ...context(), lesson: open });
    s.playUntil((v) => v.type === 'exercise');
    const r = s.do({ type: 'answer', response: { type: 'free_response', text: 'my answer' } });
    expect(r.ok && r.grade).toEqual({ stepId: s.current().id, attemptId: 'a1', kind: 'practice' });
    expect(view(s)).toMatchObject({ awaitingGrade: true, canContinue: false });
    expect(error(s.do({ type: 'answer', response: { type: 'free_response', text: 'another' } }))).toContain('still being checked');
    expect(error(s.do({ type: 'continue' }))).toContain('still being checked');

    s.progress = applyPracticeGrade(s.progress, s.current().id, 'a1', { grade: 'partial', score: 0.5, feedbackLine: 'Add the reason: it follows from the idea.' });
    // The grader has seen the key, so its sentence is held back until the answer may be shown.
    expect(view(s).attempts[0]).toMatchObject({ correct: false, grade: 'partial', feedbackLine: null });
    expect(view(s)).toMatchObject({ awaitingGrade: false, canContinue: true, answer_md: null });
    expect(JSON.stringify(s.current())).not.toContain('Add the reason');
    s.do({ type: 'tell' });
    expect(view(s).attempts[0]).toMatchObject({ feedbackLine: 'Add the reason: it follows from the idea.' });
    expect(view(s).answer_md).toBe('The idea.');

    // If the grader can't be reached, the learner is not stuck.
    const t = session({ ...context(), lesson: open });
    t.playUntil((v) => v.type === 'exercise');
    t.do({ type: 'answer', response: { type: 'free_response', text: 'my answer' } });
    t.progress = dropPendingGrade(t.progress, t.current().id, 'a1');
    expect(t.current()).toMatchObject({ awaitingGrade: false, canContinue: true });
  });
});

describe('the worked-example ladder', () => {
  const atLadder = () => {
    const s = session();
    s.playUntil((v) => v.type === 'ladder');
    return s;
  };
  const view = (s: ReturnType<typeof session>) => s.current() as Extract<StepView, { type: 'ladder' }>;
  const solve = (stem: string) => {
    const m = /(\d+)% of (\d+)/.exec(stem)!;
    return String((Number(m[1]) * Number(m[2])) / 100);
  };

  it('reveals the worked example one step at a time, each after a guess', () => {
    const s = atLadder();
    expect(view(s)).toMatchObject({ rung: 'L1', problem: null, canContinue: false });
    expect(view(s).worked!.steps.map((x) => x.step_md)).toEqual([null, null]);
    expect(view(s).worked!.final_answer_md).toBeNull();
    expect(error(s.do({ type: 'ladder_answer', text: '30' }))).toContain('Step through the worked example first');

    s.do({ type: 'ladder_step', text: 'divide by ten?' });
    expect(view(s).worked!.steps.map((x) => x.step_md)).toEqual(['Find one tenth: 150 divided by 10.', null]);
    s.do({ type: 'ladder_step' });
    // With the example complete, the learner moves up a rung and gets a fresh problem.
    expect(view(s)).toMatchObject({ rung: 'L2', guesses: ['divide by ten?', ''], problem: { no: 1, stem: expect.stringMatching(/^What is \d+% of \d+\?$/) } });
    expect(view(s).worked).toMatchObject({ final_answer_md: '30' });
    expect(error(s.do({ type: 'ladder_step' }))).toContain('no further step');
  });

  it('climbs a rung on a clean solve, fades the key step, and finishes after a cold solve', () => {
    const s = atLadder();
    s.do({ type: 'ladder_step' });
    s.do({ type: 'ladder_step' });
    const first = s.do({ type: 'ladder_answer', text: solve(view(s).problem!.stem) });
    expect(first.ok && first.attempt).toMatchObject({ context: 'ladder', result: { correct: true, rung: 'L2' }, variant: { prng: 'mulberry32-v1' } });
    expect(view(s)).toMatchObject({ rung: 'L3', problem: { no: 2 } });
    // L3 hides the step that carries the idea; the learner supplies it.
    expect(view(s).worked!.steps.map((x) => [x.step_md === null, x.yours])).toEqual([
      [false, false],
      [true, true],
    ]);
    s.do({ type: 'ladder_answer', text: solve(view(s).problem!.stem) });
    expect(view(s)).toMatchObject({ rung: 'L4', worked: null, problem: { no: 3 } });
    s.do({ type: 'ladder_answer', text: solve(view(s).problem!.stem) });
    expect(view(s)).toMatchObject({ canContinue: true, problem: null });
    expect(view(s).results.map((r) => [r.rung, r.correct])).toEqual([
      ['L2', true],
      ['L3', true],
      ['L4', true],
    ]);
    expect(error(s.do({ type: 'ladder_answer', text: '1' }))).toContain('finished');
  });

  it('drops a rung after a miss, shows the right answer, and stops after six problems', () => {
    const s = atLadder();
    s.do({ type: 'ladder_step' });
    s.do({ type: 'ladder_step' });
    s.do({ type: 'ladder_answer', text: solve(view(s).problem!.stem) });
    const stem = view(s).problem!.stem;
    s.do({ type: 'ladder_answer', text: '0.5' });
    expect(view(s)).toMatchObject({ rung: 'L2', problem: { no: 3 } });
    expect(view(s).results[1]).toEqual({ no: 2, rung: 'L3', given: '0.5', correct: false, answer: solve(stem) });
    for (let i = 0; i < 10 && !view(s).canContinue; i++) s.do({ type: 'ladder_answer', text: '0.5' });
    expect(view(s).results).toHaveLength(6);
    expect(view(s).canContinue).toBe(true);
    expect(error(s.do({ type: 'continue' }))).toBeNull();
  });

  it('gives every learner different problems, and the same learner the same ones', () => {
    const stems = (seed: string) => {
      const s = session({ ...context(), seed });
      s.playUntil((v) => v.type === 'ladder');
      s.do({ type: 'ladder_step' });
      s.do({ type: 'ladder_step' });
      return view(s).problem!.stem;
    };
    expect(stems('alice')).toBe(stems('alice'));
    expect(new Set(['a', 'b', 'c', 'd', 'e', 'f'].map(stems)).size).toBeGreaterThan(1);
  });
});

describe('verify items', () => {
  const atVerify = (node = 'n1') => {
    const s = session();
    s.playUntil((v) => v.type === 'verify' && v.nodeKey === node);
    return s;
  };
  const view = (s: ReturnType<typeof session>) => s.current() as Extract<StepView, { type: 'verify' }>;

  it('are protected: no hints, no "just tell me", no key and no explanation before grading', () => {
    const s = atVerify();
    expect(view(s)).toMatchObject({ phase: 'answer', assistance: 'after_grading', explanation_md: null, answer_md: null, result: null });
    const sent = JSON.stringify(s.current());
    for (const secret of SECRETS) expect(sent, secret).not.toContain(secret);
    expect(error(s.do({ type: 'hint' }))).toContain('not possible');
    expect(error(s.do({ type: 'tell' }))).toContain('not possible');
    expect(error(s.do({ type: 'continue' }))).toContain('Answer the question first');
  });

  it('stores the answer first, then asks for confidence, then grades', () => {
    const s = atVerify();
    const answered = s.do({ type: 'answer', response: { type: 'free_recall', text: 'It means out of every hundred.' } });
    expect(answered.ok && answered.attempt).toMatchObject({ context: 'verify', confidence: null, hintsUsed: 0 });
    expect(answered.ok && answered.grade).toBeUndefined();
    // Nothing on screen signals right or wrong until the pick is made.
    expect(view(s)).toMatchObject({ phase: 'confidence', result: null, explanation_md: null, answer_md: null });
    expect(error(s.do({ type: 'answer', response: { type: 'free_recall', text: 'changed my mind' } }))).toContain('already in');
    expect(error(s.do({ type: 'confidence', value: 80 }))).toContain('Pick one of the four');

    const picked = s.do({ type: 'confidence', value: 90 });
    expect(picked.ok && picked.confidenceFor).toEqual({ attemptId: 'a2', confidence: 90 });
    expect(picked.ok && picked.grade).toEqual({ stepId: s.current().id, attemptId: 'a2', kind: 'encode' });
    expect(view(s)).toMatchObject({ phase: 'grading', confidence: 90 });
    expect(error(s.do({ type: 'confidence', value: 50 }))).toContain('already said');

    s.progress = applyVerifyGrade(s.progress, s.current().id, { receiptId: 'r9', result: { grade: 'partial', feedbackLine: 'Add why.', criteria: [{ criterion: 'States the idea', status: 'met' }], ungradableReason: null } });
    expect(view(s)).toMatchObject({ phase: 'graded', assistance: 'open', result: { grade: 'partial' }, explanation_md: expect.any(String), answer_md: expect.stringContaining('A complete answer') });
    expect(error(s.do({ type: 'continue' }))).toBeNull();
  });

  it('accepts "I don’t know" as an answer, and a skipped confidence pick as null', () => {
    const s = atVerify();
    expect(s.do({ type: 'answer', response: { type: 'free_recall', text: '' } }).ok).toBe(true);
    const skipped = s.do({ type: 'confidence', value: null });
    expect(skipped.ok && skipped.confidenceFor).toEqual({ attemptId: 'a2', confidence: null });
    expect(view(s)).toMatchObject({ phase: 'grading', confidence: null });
  });

  it('lets the learner ask again when grading could not finish', () => {
    const s = atVerify();
    s.do({ type: 'answer', response: { type: 'free_recall', text: 'An answer.' } });
    expect(error(s.do({ type: 'regrade' }))).toContain('nothing to grade yet');
    s.do({ type: 'confidence', value: 70 });
    s.progress = applyVerifyGrade(s.progress, s.current().id, { error: 'Grading did not finish.' });
    expect(view(s)).toMatchObject({ phase: 'grading', gradingError: 'Grading did not finish.' });
    const again = s.do({ type: 'regrade' });
    expect(again.ok && again.grade).toMatchObject({ attemptId: 'a2', kind: 'encode' });
    expect(view(s).gradingError).toBeNull();
  });

  it('drops a grade that arrives for an answer the step no longer holds', () => {
    const s = atVerify();
    s.do({ type: 'answer', response: { type: 'free_recall', text: 'An answer.' } });
    s.do({ type: 'confidence', value: 70 });
    const graded = { receiptId: 'r1', result: { grade: 'recalled' as const, feedbackLine: 'Right.', criteria: [], ungradableReason: null } };
    // A grade, or a failure to grade, for some earlier answer changes nothing: the step still waits for its own.
    const before = s.progress;
    expect(applyVerifyGrade(s.progress, s.current().id, graded, 'an-earlier-answer')).toBe(before);
    expect(applyVerifyGrade(s.progress, s.current().id, { error: 'Grading did not finish.' }, 'an-earlier-answer')).toBe(before);
    expect(view(s)).toMatchObject({ phase: 'grading', gradingError: null });
    // The grade for the answer the step holds is applied.
    s.progress = applyVerifyGrade(s.progress, s.current().id, graded, 'a2');
    expect(view(s)).toMatchObject({ phase: 'graded', result: { grade: 'recalled' } });
  });

  it('checks a procedure on the instance its rubric was written for, with the number checked in code', () => {
    const s = atVerify('n3');
    // The item is used as written: a generated problem would be graded against a rubric about another one.
    expect(view(s).exercise.prompt_md).toBe('What is 35% of 80? Show each step.');
    const answered = s.do({ type: 'answer', response: { type: 'worked_problem', text: 'ten percent is 8, so thirty-five is 28', final: '28' } });
    expect(answered.ok && answered.attempt).toMatchObject({ variant: null, result: { numeric: { parsed: 28, correct: true, key: 28 } } });
    expect(view(s).answer_md).toBeNull();
    s.do({ type: 'confidence', value: 70 });
    s.progress = applyVerifyGrade(s.progress, s.current().id, { receiptId: 'r1', result: { grade: 'recalled', feedbackLine: 'Right.', criteria: [], ungradableReason: null } });
    expect(view(s).answer_md).toBe('28');
  });
});

describe('a whole lesson', () => {
  it('can be played from the first step to the last without the view ever carrying a secret early', () => {
    const s = session();
    const seen: string[] = [];
    for (let i = 0; i < 200 && !s.progress.completed; i++) {
      const current = s.current();
      seen.push(current.type);
      // Until an item is answered correctly, told or graded, its view holds no key or explanation.
      if ((current.type === 'exercise' && !current.attempts.some((a) => a.correct) && !current.told) || (current.type === 'verify' && current.phase !== 'graded')) {
        const sent = JSON.stringify(current);
        for (const secret of SECRETS) expect(sent, `${current.id}: ${secret}`).not.toContain(secret);
      }
      s.playUntil(() => false, 1);
    }
    expect(s.progress.completed).toBe(true);
    expect(s.view()).toMatchObject({ completed: true, position: buildSteps(body).length, total: buildSteps(body).length });
    expect(seen).toContain('ladder');
    expect(error(s.do({ type: 'continue' }))).toContain('finished');
  });
});
