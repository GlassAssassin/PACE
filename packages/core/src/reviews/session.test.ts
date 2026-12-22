import { describe, expect, it } from 'vitest';
import type { Grade } from '@pace/db';
import { variantTemplateSchema } from '../variants/template';
import { actReview, applyReviewGrade, initialReview, viewReview, type ReviewAction, type ReviewCardInfo, type ReviewContext, type ReviewState } from './session';

const TEMPLATE = variantTemplateSchema.parse({
  params: [
    { name: 'p', type: 'int', min: 5, max: 95, step: 5, options: null },
    { name: 'n', type: 'int', min: 20, max: 400, step: 20, options: null },
  ],
  constraints: ['p != 50'],
  stem: 'What is {p}% of {n}?',
  answer: { kind: 'math_expr', expr: 'n * p / 100', call: null, language: null, solution_code: null, tests: null },
  check_md: 'Divide your result by the number and multiply by 100.',
});

const card = (cardId: string, over: Partial<ReviewCardInfo> = {}): ReviewCardInfo => ({
  cardId,
  skillId: 's1',
  skillTitle: 'Percentages',
  nodeKey: `n${cardId.slice(1)}`,
  nodeTitle: `Idea ${cardId}`,
  kind: 'concept',
  contentVersionId: 'v1',
  itemId: `r${cardId.slice(1)}`,
  source: 'prompt',
  prompt_md: `Explain idea ${cardId} in your own words.`,
  rubric: [
    { id: 'k1', criterion: 'States the central idea', points: 2, core: true },
    { id: 'k2', criterion: 'Gives the reason it holds', points: 1, core: false },
  ],
  template: null,
  reteach_md: `THE EXPLANATION of ${cardId}`,
  reteach_assets: [{ kind: 'svg', content: `<svg>THE PICTURE of ${cardId}</svg>`, alt_text: 'A picture', language: null }],
  memory_hook_md: `THE HOOK for ${cardId}`,
  ...over,
});
const procedure = (cardId: string): ReviewCardInfo => card(cardId, { kind: 'procedure', source: 'variant_template', prompt_md: null, rubric: [], template: TEMPLATE });

let ids = 0;
const newId = () => `a${++ids}`;
/** Applies an action that must be allowed. */
function go(ctx: ReviewContext, state: ReviewState, action: ReviewAction) {
  const r = actReview(ctx, state, action, newId);
  if (!r.ok) throw new Error(r.error);
  return r;
}
const graded = (grade: Grade, extra: { nextDueAt?: number | null; growthLine?: string | null } = {}) => ({
  receiptId: `rc-${grade}`,
  result: { grade, feedbackLine: `feedback: ${grade}`, criteria: [], ungradableReason: null, nextDueAt: extra.nextDueAt ?? null, growthLine: extra.growthLine ?? null },
});
/** Answers the current item, picks a confidence where one is asked, and applies a grade. */
function answerAndGrade(ctx: ReviewContext, state: ReviewState, grade: Grade, text = 'my answer in my own words'): ReviewState {
  let r = go(ctx, state, { type: 'answer', text });
  if (!r.grade) r = go(ctx, r.state, { type: 'confidence', value: 70 });
  return applyReviewGrade(ctx, r.state, r.grade!.entryId, graded(grade));
}

describe('a review item', () => {
  const ctx: ReviewContext = { cards: [card('c1'), card('c2')], seed: 'seed' };

  it('takes the answer, then the confidence, and shows nothing about right or wrong until it is graded', () => {
    let state = initialReview(['c1', 'c2']);
    expect(viewReview(ctx, state)).toMatchObject({ position: 0, total: 2, completed: false, current: { id: 'c1.1', phase: 'answer', input: 'text', prompt_md: 'Explain idea c1 in your own words.', result: null } });

    const answered = go(ctx, state, { type: 'answer', text: '  it holds because of the reason  ' });
    // The answer is stored first, as the learner wrote it, and nothing is graded yet.
    expect(answered.attempt).toMatchObject({ cardId: 'c1', itemId: 'r1', nodeKey: 'n1', skillId: 's1', response: { type: 'free_recall', text: 'it holds because of the reason' }, variant: null });
    expect(answered.grade).toBeUndefined();
    state = answered.state;
    const waiting = viewReview(ctx, state).current!;
    expect(waiting).toMatchObject({ phase: 'confidence', result: null, reteach_md: null, memory_hook_md: null });
    expect(JSON.stringify(waiting)).not.toContain('THE EXPLANATION');
    expect(JSON.stringify(waiting)).not.toContain('THE PICTURE');

    const picked = go(ctx, state, { type: 'confidence', value: 90 });
    expect(picked.confidenceFor).toEqual({ attemptId: answered.attempt!.attemptId, confidence: 90 });
    expect(picked.grade).toEqual({ entryId: 'c1.1', attemptId: answered.attempt!.attemptId, kind: 'review', attemptNo: 1, code: null });
    expect(viewReview(ctx, picked.state).current).toMatchObject({ phase: 'grading', confidence: 90, result: null });

    state = applyReviewGrade(ctx, picked.state, 'c1.1', graded('recalled', { nextDueAt: 123, growthLine: 'That now holds for about a week.' }));
    const done = viewReview(ctx, state).current!;
    expect(done).toMatchObject({ phase: 'graded', result: { grade: 'recalled', nextDueAt: 123, askAgain: false, answer_md: null }, reteach_md: null });

    state = go(ctx, state, { type: 'continue' }).state;
    expect(viewReview(ctx, state)).toMatchObject({ position: 1, current: { id: 'c2.1', phase: 'answer' } });
  });

  it('refuses what is out of turn', () => {
    const state = initialReview(['c1', 'c2']);
    const refused = (s: ReviewState, a: ReviewAction) => {
      const r = actReview(ctx, s, a, newId);
      return r.ok ? null : r.error;
    };
    expect(refused(state, { type: 'continue' })).toMatch(/Answer the question first/);
    expect(refused(state, { type: 'confidence', value: 70 })).toMatch(/Answer the question first/);
    expect(refused(state, { type: 'regrade' })).toMatch(/nothing to grade/);
    const answered = go(ctx, state, { type: 'answer', text: 'x' }).state;
    expect(refused(answered, { type: 'answer', text: 'second thoughts' })).toMatch(/already in/);
    expect(refused(answered, { type: 'confidence', value: 60 })).toMatch(/four choices/);
    expect(refused(answered, { type: 'continue' })).toMatch(/Answer the question first/);
    const picked = go(ctx, answered, { type: 'confidence', value: null }).state;
    expect(refused(picked, { type: 'confidence', value: 70 })).toMatch(/already said/);
    const done = applyReviewGrade(ctx, picked, 'c1.1', graded('recalled'));
    expect(refused(done, { type: 'answer', text: 'again' })).toMatch(/graded/);
    expect(refused(done, { type: 'regrade' })).toMatch(/graded/);
    expect(refused({ ...done, completed: true }, { type: 'continue' })).toMatch(/finished/);
  });

  it('keeps the answer when grading could not finish, and grades it on request', () => {
    const picked = go(ctx, go(ctx, initialReview(['c1']), { type: 'answer', text: 'my answer' }).state, { type: 'confidence', value: 50 });
    const failed = applyReviewGrade(ctx, picked.state, 'c1.1', { error: 'Grading did not finish.' });
    expect(viewReview(ctx, failed).current).toMatchObject({ phase: 'grading', gradingError: 'Grading did not finish.', response: 'my answer', result: null });
    const again = go(ctx, failed, { type: 'regrade' });
    expect(again.grade).toMatchObject({ entryId: 'c1.1', attemptId: picked.grade!.attemptId, kind: 'review' });
    expect(viewReview(ctx, again.state).current!.gradingError).toBeNull();
    // A late second result for an entry already graded changes nothing.
    const done = applyReviewGrade(ctx, again.state, 'c1.1', graded('recalled'));
    expect(applyReviewGrade(ctx, done, 'c1.1', graded('lapsed'))).toBe(done);
  });

  it('accepts "I don\'t know" as an answer', () => {
    const r = go(ctx, initialReview(['c1']), { type: 'answer', text: '   ' });
    expect(r.attempt!.response).toEqual({ type: 'free_recall', text: '' });
    expect(viewReview(ctx, r.state).current!.phase).toBe('confidence');
  });
});

describe('asking again after a miss', () => {
  const ctx: ReviewContext = { cards: [card('c1'), card('c2'), card('c3')], seed: 'seed' };

  it('shows the explanation again, puts another item in between, and stops at the first full recall', () => {
    let state = answerAndGrade(ctx, initialReview(['c1', 'c2', 'c3']), 'lapsed');
    expect(state.entries.map((e) => e.id)).toEqual(['c1.1', 'c2.1', 'c1.2', 'c3.1']);
    expect(viewReview(ctx, state)).toMatchObject({ total: 4, current: { result: { grade: 'lapsed', askAgain: true }, reteach_md: 'THE EXPLANATION of c1', reteach_assets: [{ kind: 'svg' }], memory_hook_md: 'THE HOOK for c1' } });

    state = go(ctx, state, { type: 'continue' }).state;
    state = answerAndGrade(ctx, state, 'recalled');
    state = go(ctx, state, { type: 'continue' }).state;

    // The re-ask: no "how sure" pick, and it is graded as relearning, never as a review.
    expect(viewReview(ctx, state).current).toMatchObject({ id: 'c1.2', attemptNo: 2, phase: 'answer', prompt_md: 'Explain idea c1 in your own words.' });
    const second = go(ctx, state, { type: 'answer', text: 'now I remember the idea and the reason' });
    expect(second.grade).toMatchObject({ entryId: 'c1.2', kind: 'relearn', attemptNo: 2 });
    expect(viewReview(ctx, second.state).current!.phase).toBe('grading');
    const refused = actReview(ctx, second.state, { type: 'confidence', value: 70 }, newId);
    expect(refused.ok).toBe(false);

    state = applyReviewGrade(ctx, second.state, 'c1.2', graded('recalled'));
    expect(state.entries.map((e) => e.id)).toEqual(['c1.1', 'c2.1', 'c1.2', 'c3.1']);
    expect(viewReview(ctx, state).current).toMatchObject({ result: { askAgain: false }, reteach_md: null, reteach_assets: [] });
  });

  it('asks at most three times in all', () => {
    let state = answerAndGrade(ctx, initialReview(['c1', 'c2', 'c3']), 'lapsed');
    state = go(ctx, state, { type: 'continue' }).state; // c2
    state = go(ctx, answerAndGrade(ctx, state, 'recalled'), { type: 'continue' }).state; // c1.2
    state = answerAndGrade(ctx, state, 'partial'); // not yet a full recall
    expect(state.entries.map((e) => e.id)).toEqual(['c1.1', 'c2.1', 'c1.2', 'c3.1', 'c1.3']);
    state = go(ctx, state, { type: 'continue' }).state; // c3
    state = go(ctx, answerAndGrade(ctx, state, 'recalled'), { type: 'continue' }).state; // c1.3
    expect(viewReview(ctx, state).current).toMatchObject({ id: 'c1.3', attemptNo: 3 });
    state = answerAndGrade(ctx, state, 'lapsed');
    // Three attempts were made; the sitting does not trap the learner on it.
    expect(state.entries).toHaveLength(5);
    expect(viewReview(ctx, state).current!.result).toMatchObject({ grade: 'lapsed', askAgain: false });
    const end = go(ctx, state, { type: 'continue' }).state;
    expect(viewReview(ctx, end)).toMatchObject({ completed: true, current: null, summary: { reviewed: 3, recalled: 2, partial: 0, missed: 1 } });
  });

  it('does not start the loop for a part-right first answer or one that could not be graded', () => {
    for (const grade of ['partial', 'ungradable', 'recalled'] as const) {
      const state = answerAndGrade(ctx, initialReview(['c1', 'c2']), grade);
      expect(state.entries.map((e) => e.id), grade).toEqual(['c1.1', 'c2.1']);
    }
    // A part-right answer still gets the explanation again.
    expect(viewReview(ctx, answerAndGrade(ctx, initialReview(['c1']), 'partial')).current!.reteach_md).toBe('THE EXPLANATION of c1');
  });

  it('asks again straight after when it was the last item', () => {
    const state = answerAndGrade({ ...ctx, cards: [card('c1')] }, initialReview(['c1']), 'lapsed');
    expect(state.entries.map((e) => e.id)).toEqual(['c1.1', 'c1.2']);
  });
});

describe('a generated problem', () => {
  const ctx: ReviewContext = { cards: [procedure('c1'), card('c2')], seed: 'seed-A' };
  const solve = (stem: string): number => {
    const m = /(\d+)% of (\d+)/.exec(stem)!;
    return (Number(m[1]) * Number(m[2])) / 100;
  };

  it('is a fresh problem checked by number, with the answer kept back until it is graded', () => {
    const state = initialReview(['c1', 'c2']);
    const shown = viewReview(ctx, state).current!;
    expect(shown).toMatchObject({ input: 'number', phase: 'answer' });
    expect(shown.prompt_md).toMatch(/^What is \d+% of \d+\?$/);
    // The same sitting shows the same problem; another sitting shows another.
    expect(viewReview(ctx, state).current!.prompt_md).toBe(shown.prompt_md);
    const others = ['seed-B', 'seed-C', 'seed-D'].map((seed) => viewReview({ ...ctx, seed }, state).current!.prompt_md);
    expect(others.some((stem) => stem !== shown.prompt_md)).toBe(true);

    const key = solve(shown.prompt_md);
    const answered = go(ctx, state, { type: 'answer', text: String(key) });
    expect(answered.attempt).toMatchObject({ response: { type: 'worked_problem', final: String(key) }, variant: { stem: shown.prompt_md }, result: { numeric: { correct: true, key } } });
    const before = JSON.stringify(viewReview(ctx, answered.state));
    expect(before).not.toContain('Divide your result');
    expect(before).not.toContain('"code"');

    const picked = go(ctx, answered.state, { type: 'confidence', value: 70 });
    expect(picked.grade).toMatchObject({ kind: 'review', code: { correct: true, answer: key } });
    const done = applyReviewGrade(ctx, picked.state, 'c1.1', graded('recalled'));
    expect(viewReview(ctx, done).current!.result).toMatchObject({ grade: 'recalled', answer_md: String(key), check_md: 'Divide your result by the number and multiply by 100.' });
  });

  it('marks a wrong or missing number as a miss, and never asks a procedure again in the same sitting', () => {
    const state = initialReview(['c1', 'c2']);
    for (const text of ['1', '', 'no idea']) {
      const picked = go(ctx, go(ctx, state, { type: 'answer', text }).state, { type: 'confidence', value: 25 });
      expect(picked.grade!.code, text).toMatchObject({ correct: false });
      const done = applyReviewGrade(ctx, picked.state, 'c1.1', graded('lapsed'));
      expect(done.entries.map((e) => e.id)).toEqual(['c1.1', 'c2.1']);
      expect(viewReview(ctx, done).current!.result).toMatchObject({ askAgain: false });
    }
  });
});

describe('the end of a sitting', () => {
  it('summarizes first answers only and carries the milestone lines', () => {
    const ctx: ReviewContext = { cards: [card('c1'), card('c2')], seed: 'seed' };
    let r = go(ctx, go(ctx, initialReview(['c1', 'c2']), { type: 'answer', text: 'a full answer here' }).state, { type: 'confidence', value: 70 });
    let state = applyReviewGrade(ctx, r.state, 'c1.1', graded('recalled', { growthLine: 'That now holds for about a week.' }));
    state = go(ctx, state, { type: 'continue' }).state;
    r = go(ctx, go(ctx, state, { type: 'answer', text: 'half' }).state, { type: 'confidence', value: 50 });
    state = go(ctx, applyReviewGrade(ctx, r.state, 'c2.1', graded('partial')), { type: 'continue' }).state;
    expect(viewReview(ctx, state)).toEqual({
      position: 2,
      total: 2,
      completed: true,
      current: null,
      summary: { reviewed: 2, recalled: 1, partial: 1, missed: 0, growthLines: ['That now holds for about a week.'] },
    });
  });

  it('is finished from the start when there is nothing to review', () => {
    expect(viewReview({ cards: [], seed: 's' }, initialReview([]))).toMatchObject({ completed: true, current: null, summary: { reviewed: 0 } });
  });
});
