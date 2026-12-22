// A character written from memory outside a lesson: in a review, in placement, in a level exam and
// in a transfer question. What each place accepts and refuses, what it sends before an answer is
// graded, what counts and what does not. Every expectation about a stroke is read from the installed
// stroke data: nothing here says how a character is written.
import { afterEach, describe, expect, it } from 'vitest';
import type { ExamPolicyJson } from '@pace/db';
import { demoLesson } from '../../../ai/src/demoContent';
import { currentCapabilities, EXERCISE_TYPES } from '../catalog';
import { storedExercise } from '../content/stored';
import { checkExamBuild, examToolResults, type ExamCheckContext } from '../exams/checks';
import {
  blankExamResponse,
  coursePerformance,
  draftHoldsAnswer,
  examAnswerForm,
  examAnswerRefusal,
  examGraderCalls,
  examItemSchema,
  examResponseSchema,
  isPerformanceItem,
  offeredPerformance,
  type ExamItem,
} from '../exams/performance';
import type { ExamBuildOutput } from '../exams/schema';
import { checkLesson, type LessonCheckContext } from '../lessons/checks';
import { pickReviewItem, reviewExercise } from '../lessons/reviewItem';
import { lessonOutput, type LessonOutput } from '../lessons/schema';
import { retryableAnswer } from '../lessons/session';
import { blankDoingResponse, checkPlacementItems, doingOf, placementExercise, placementItemsOutput, type PlacementItemsOutput } from '../placement/items';
import { NO_OFFER, placementOffer, type PlacementOffer } from '../placement/sound';
import { exerciseSecrets, expectedReviewMinutes, needsImageCall, questionInWords, reviewFormOf, reviewFormOfAnswer } from '../reviews/exercise';
import { planReviews, type PlanCard } from '../reviews/planner';
import { actReview, applyReviewGrade, initialReview, viewReview, type ReviewAction, type ReviewCardInfo, type ReviewContext, type ReviewState } from '../reviews/session';
import { firstSchedule } from '../scheduling/fsrs';
import { checkNodeTransferItem, checkTransferForm, TRANSFER_FORM_ID, TRANSFER_WRITTEN_ID, transferAnswerRefusal, transferFormExercise, transferFormSchema, type TransferForm } from '../transfer/form';
import { reviewAssistance, reviewLeakRules, reviewTutorContext } from '../tutor/reviewContext';
import { checkStrokeUnseen, STROKE_CHECK_EXAMPLE, strokeCatalog, strokeCatalogFor, type StrokePlace } from './checks';
import type { StrokeChar } from './data';
import { fakeStrokeResponse, writeChar } from './fake';
import { strokeDataForExercises, strokeDataReady, strokeNotMeasured } from './grade';
import { CHOSEN_WHOLE_LINE, judgeStrokeAnswer, SKIPPED_STROKES, UNGRADABLE_STROKES } from './judge';
import { isStrokeExercise, STROKE_TYPE, strokeAnswerText, strokeCandidates, strokeModeRefusal, type StrokeExercise, type StrokePick, type StrokeResponse } from './schema';
import { loadStrokeChar, useStrokeDataRoots } from './store';

afterEach(() => useStrokeDataRoots(null));

const plan = (ids: string[]) => ids.map((node_id) => ({ node_id, sequencing: 'example_first' as const, primary_format: 'text' as const, ladder_start: null, feedback_condition: 'hint_ladder' as const }));
const NODES = [
  { id: 'n1', title: 'A first character', kind: 'concept', probe: 'What does it mean?', practice: null },
  { id: 'n2', title: 'A second character', kind: 'fact', probe: 'What does it mean?', practice: null },
];
/** The Demo handwriting lesson, as Demo mode writes it when the builder is offered stroke order. */
const strokeLesson = (): LessonOutput =>
  lessonOutput.parse(demoLesson({ skill: { title: 'Chinese handwriting: stroke order' }, lesson: { id: 'les1' }, nodes: NODES, teaching_plan: plan(['n1', 'n2']), stroke_catalog: strokeCatalog(currentCapabilities().exercise_types) }));
const lessonContext = (): LessonCheckContext => ({ lessonKey: 'les1', nodes: NODES.map((n) => ({ key: n.id, kind: n.kind as 'concept' | 'fact', hasTemplate: false })), plan: plan(['n1', 'n2']), capabilities: currentCapabilities() });
const verifyIds = (l: LessonOutput, node: string): string[] => l.segments.flatMap((s) => (s.kind === 'verify' && s.node_id === node ? s.exercise_ids : []));
const checkOf = (l: LessonOutput, node: string): StrokeExercise => l.exercises.find((e): e is StrokeExercise => isStrokeExercise(e) && verifyIds(l, node).includes(e.id))!;
const charOf = (e: StrokeExercise): StrokeChar => loadStrokeChar(e.script, e.characters)!;
/** A character of the script that the installed data does not have, found by looking. */
function missingChar(): string {
  for (let cp = 0x9fa5; cp > 0x9f00; cp--) if (!loadStrokeChar('zh', String.fromCodePoint(cp))) return String.fromCodePoint(cp);
  throw new Error('every character in that range is in the data');
}
/** Everything about a character that must stay on the server before its answer is graded. */
const secretsOf = (e: StrokeExercise): string[] => [...charOf(e).strokes.map((s) => s.outline[0]!.slice(0, 24)), '"median"', '"outline"', strokeAnswerText(e, strokeDataForExercises([e])).slice(0, 30)];
const drawn = (c: StrokeChar, opts: Parameters<typeof writeChar>[1] = {}): StrokeResponse => ({ type: STROKE_TYPE, characters: [{ strokes: writeChar(c, opts) }] });
/** The choices that put every stroke in turn and the right way around, read back from the candidates with their key. */
function rightPicks(e: StrokeExercise, seed: string): StrokePick[] {
  const withKey = strokeCandidates(charOf(e), seed, e.id, 0, true);
  return [...withKey].sort((a, b) => a.index! - b.index!).map((c) => ({ key: c.key, way: c.forward! }));
}
const chosen = (picks: StrokePick[]): StrokeResponse => ({ type: STROKE_TYPE, characters: [{ strokes: [], picks }] });

// ---- Reviews ----

const SEED = 'sitting-1';
function sitting(e: StrokeExercise, opts: { data?: boolean } = {}): { ctx: ReviewContext; card: ReviewCardInfo } {
  const strokeData = opts.data === false ? { [`${e.script}:${e.characters}`]: null } : strokeDataForExercises([e]);
  const card: ReviewCardInfo = {
    cardId: 'c1',
    skillId: 's1',
    skillTitle: 'Chinese handwriting',
    nodeKey: 'n1',
    nodeTitle: 'A first character',
    kind: 'concept',
    contentVersionId: 'v1',
    itemId: 'r1x',
    source: 'exercise',
    prompt_md: e.prompt_md,
    rubric: [],
    template: null,
    exercise: e,
    alternative: null,
    secrets: exerciseSecrets(e, null, strokeData),
    reteach_md: 'The idea, explained again.',
    reteach_assets: [],
    memory_hook_md: null,
  };
  return { card, ctx: { cards: [card], seed: SEED, strokeData } };
}
let counter = 0;
const newId = () => `a${++counter}`;
function act(ctx: ReviewContext, state: ReviewState, action: ReviewAction) {
  const result = actReview(ctx, state, action, newId);
  if (!result.ok) throw new Error(result.error);
  return result;
}
const refusal = (ctx: ReviewContext, state: ReviewState, action: ReviewAction): string => {
  const result = actReview(ctx, state, action, newId);
  return result.ok ? '' : result.error;
};
const graded = (ctx: ReviewContext, state: ReviewState, attemptId: string, grade: 'recalled' | 'partial' | 'lapsed' | 'ungradable', reason: string | null = null): ReviewState =>
  applyReviewGrade(ctx, state, state.entries[0]!.id, { receiptId: 'rc1', result: { grade, feedbackLine: 'x', criteria: [], ungradableReason: reason, nextDueAt: null, growthLine: null } }, attemptId);

describe('a review card that asks for a character to be written again', () => {
  it('is what the Demo handwriting lesson gives every idea and term, and the lesson passes its checks', () => {
    const l = strokeLesson();
    expect(checkLesson(l, lessonContext())).toEqual([]);
    for (const node of ['n1', 'n2']) {
      const same = l.review_items.find((r) => r.node_id === node && r.source === 'exercise')!;
      const typed = l.review_items.find((r) => r.node_id === node && r.source === 'prompt')!;
      expect(reviewExercise(l, same)).toEqual(checkOf(l, node));
      // The pick rule: the character in two reviews of every three, starting with the first; the typed question in the third.
      expect([0, 1, 2, 3, 4, 5].map((done) => pickReviewItem(l, node, done)!.id)).toEqual([same.id, same.id, typed.id, same.id, same.id, typed.id]);
    }
  });

  it('is refused when it names a practice item, or a character the data lacks', () => {
    const practice = strokeLesson();
    const item = practice.review_items.find((r) => r.node_id === 'n1' && r.source === 'exercise')!;
    item.exercise_id = practice.exercises.find((e) => isStrokeExercise(e) && e.node_id === 'n1' && e.id !== item.exercise_id)!.id;
    expect(checkLesson(practice, lessonContext()).join('\n')).toContain('a review asks a check from memory, never a practice item');

    const missing = strokeLesson();
    const gone = missingChar();
    checkOf(missing, 'n1').characters = gone;
    expect(checkLesson(missing, lessonContext()).join('\n')).toContain(`has no usable record for "${gone}"`);
  });

  it('sends nothing of the character before it is graded, and is judged by code from the strokes', () => {
    const e = checkOf(strokeLesson(), 'n1');
    const { ctx } = sitting(e);
    const start = initialReview(['c1'], { c1: 'r1x' });
    const before = viewReview(ctx, start);
    expect(before.current).toMatchObject({ input: 'exercise', phase: 'answer' });
    expect(before.current!.exercise!.stroke).toMatchObject({ check: 'memory', choosing: false, available: true, guide: 'none', characters: [{ data: null, candidates: null }] });
    for (const secret of secretsOf(e)) expect(JSON.stringify(before)).not.toContain(secret);

    const answered = act(ctx, start, { type: 'respond', response: fakeStrokeResponse(e) });
    // Stored before any feedback, under the exercise that was asked, with what code found and the seed to read choices back with.
    expect(answered.attempt).toMatchObject({ itemId: e.id, contentVersionId: 'v1', result: { stroke: { grade: 'recalled', mode: 'draw' }, strokeSeed: SEED } });
    expect(answered.grade).toBeUndefined();
    const waiting = viewReview(ctx, answered.state);
    expect(waiting.current!.phase).toBe('confidence');
    for (const secret of secretsOf(e)) expect(JSON.stringify(waiting)).not.toContain(secret);
    // The answer in words is all a tutor or a receipt is ever given.
    expect(waiting.current!.response).toBe(`[Handwriting: ${charOf(e).strokes.length} ${charOf(e).strokes.length === 1 ? 'stroke' : 'strokes'} drawn.]`);

    const sure = act(ctx, answered.state, { type: 'confidence', value: 70 });
    expect(sure.grade).toMatchObject({ kind: 'review', exerciseId: e.id });
    const done = viewReview(ctx, graded(ctx, sure.state, answered.attempt!.attemptId, 'recalled'));
    expect(done.current!.phase).toBe('graded');
    // Only now: how the character is written, from the data.
    expect(done.current!.stroke_reveal!.characters[0]!.data.strokes).toHaveLength(charOf(e).strokes.length);
    expect(done.current!.result!.answer_md).toBe(strokeAnswerText(e, ctx.strokeData));
    expect(done.current!.canRetry).toBe(false);
  });

  it('offers the strokes to choose from only when asked, and then takes only choices', () => {
    const e = checkOf(strokeLesson(), 'n1');
    const { ctx } = sitting(e);
    const start = initialReview(['c1'], { c1: 'r1x' });
    // Choices sent before the list was ever asked for are not an answer this question gave.
    expect(refusal(ctx, start, { type: 'respond', response: chosen(rightPicks(e, SEED)) })).toBe('That answer does not fit this question.');

    const choosing = act(ctx, start, { type: 'alternative' });
    const view = viewReview(ctx, choosing.state);
    const candidates = view.current!.exercise!.stroke!.characters[0]!.candidates!;
    expect(candidates).toHaveLength(charOf(e).strokes.length);
    // The list says what kind of line each stroke is and where, never its place in the order or which way is right.
    for (const c of candidates) expect(c).not.toHaveProperty('index');
    for (const c of candidates) expect(c).not.toHaveProperty('forward');
    expect(view.current!.exercise!.stroke!.characters[0]!.data).toBeNull();
    expect(refusal(ctx, choosing.state, { type: 'alternative' })).toBe('You are already choosing the strokes.');
    // The shape has been shown, so a drawn answer is no longer taken.
    expect(refusal(ctx, choosing.state, { type: 'respond', response: fakeStrokeResponse(e) })).toBe('That answer does not fit this question.');

    const answered = act(ctx, choosing.state, { type: 'respond', response: chosen(rightPicks(e, SEED)) });
    expect(answered.attempt!.result).toMatchObject({ stroke: { grade: 'recalled', mode: 'choose' }, strokeSeed: SEED });
    // The same choices read with another sitting's seed are not the same strokes: the seed is what makes them readable.
    const elsewhere = judgeStrokeAnswer(e, ctx.strokeData, chosen(rightPicks(e, 'another-sitting')), { check: 'memory', seed: SEED });
    if (charOf(e).strokes.length > 1) expect(typeof elsewhere.score).toBe('number');
    expect(viewReview(ctx, answered.state).current!.response).toContain('answered by choosing each stroke in turn');
  });

  it('treats a skip as final and not counted, and stroke data that has gone as an answer that may be given again', () => {
    const e = checkOf(strokeLesson(), 'n1');
    const { ctx } = sitting(e);
    const start = initialReview(['c1'], { c1: 'r1x' });
    const skipped = act(ctx, start, { type: 'respond', response: { type: STROKE_TYPE, characters: [], skipped: true } });
    // Nothing measured: no "how sure" pick, and it is recorded at once.
    expect(skipped.state.entries[0]!.confidence).toBeNull();
    expect(skipped.grade).toMatchObject({ kind: 'review', exerciseId: e.id });
    expect(skipped.attempt!.result).toMatchObject({ stroke: { grade: 'ungradable', ungradableReason: SKIPPED_STROKES } });
    const after = graded(ctx, skipped.state, skipped.attempt!.attemptId, 'ungradable', SKIPPED_STROKES);
    const shown = viewReview(ctx, after).current!;
    expect(shown.canRetry).toBe(false);
    expect(shown.stroke_reveal).not.toBeNull();
    // A skip has shown the answer, so the question cannot be opened again by asking to choose the strokes.
    expect(refusal(ctx, after, { type: 'alternative' })).toBe('This answer is already in.');
    expect(refusal(ctx, after, { type: 'retry' })).toBe('There is nothing to try again here.');
    expect(retryableAnswer(e, 'ungradable', { type: STROKE_TYPE, characters: [], skipped: true })).toBe(false);

    // The data for the character is not on this computer: nothing can be checked, and nothing is shown.
    const bare = sitting(e, { data: false });
    expect(viewReview(bare.ctx, start).current!.exercise!.stroke!.available).toBe(false);
    const unread = act(bare.ctx, start, { type: 'respond', response: fakeStrokeResponse(e) });
    expect(unread.attempt!.result).toMatchObject({ stroke: { grade: 'ungradable', ungradableReason: UNGRADABLE_STROKES.noData } });
    const open = graded(bare.ctx, unread.state, unread.attempt!.attemptId, 'ungradable', UNGRADABLE_STROKES.noData);
    const again = viewReview(bare.ctx, open).current!;
    expect(again).toMatchObject({ canRetry: true, stroke_reveal: null, explanation_md: null });
    expect(again.result!.answer_md).toBeNull();
    expect(reviewAssistance(again)).toBe('after_grading');
    const retried = act(bare.ctx, open, { type: 'retry' });
    expect(retried.state.entries[0]).toMatchObject({ response: null, result: null, itemId: 'r1x' });
  });

  it('keeps a card answered by choosing once the list was shown: after a retry, and in a sitting that starts that way', () => {
    const e = checkOf(strokeLesson(), 'n1');
    const { ctx } = sitting(e);
    const choosing = act(ctx, initialReview(['c1'], { c1: 'r1x' }), { type: 'alternative' });
    // Choices for two characters where one is asked for can't be read: not measured, so it may be given again.
    const picks = rightPicks(e, SEED);
    const unread = act(ctx, choosing.state, { type: 'respond', response: { type: STROKE_TYPE, characters: [{ strokes: [], picks }, { strokes: [], picks }] } });
    expect(unread.attempt!.result).toMatchObject({ stroke: { grade: 'ungradable', ungradableReason: UNGRADABLE_STROKES.unreadable } });
    const open = graded(ctx, unread.state, unread.attempt!.attemptId, 'ungradable', UNGRADABLE_STROKES.unreadable);
    const retried = act(ctx, open, { type: 'retry' });
    // The square does not come back: the shape of the character has been seen.
    expect(retried.state.entries[0]).toMatchObject({ alt: true, response: null, result: null });
    expect(refusal(ctx, retried.state, { type: 'respond', response: fakeStrokeResponse(e) })).toBe('That answer does not fit this question.');
    // A new sitting for a card whose list was shown and left unanswered starts by choosing; any other card starts with the square.
    const carried = initialReview(['c1'], { c1: 'r1x' }, new Set(['c1']));
    expect(viewReview(ctx, carried).current!.exercise!.stroke!.choosing).toBe(true);
    expect(viewReview(ctx, initialReview(['c1'], { c1: 'r1x' })).current!.exercise!.stroke!.choosing).toBe(false);
  });

  it('counts the card at its real length, never holds it back for an AI call, and learns its pace only from drawn answers', () => {
    const one = checkOf(strokeLesson(), 'n1');
    expect(reviewFormOf(one)).toBe('stroke');
    expect(needsImageCall(one)).toBe(false);
    // A minute for one character, whatever smaller figure the lesson gives; half a minute more for each further character.
    expect(expectedReviewMinutes({ ...one, est_minutes: 0.5 })).toBe(1);
    expect(expectedReviewMinutes({ ...one, characters: one.characters.repeat(3), est_minutes: 0.5 })).toBe(2);
    expect(expectedReviewMinutes({ ...one, est_minutes: 4 })).toBe(4);
    expect(reviewFormOfAnswer(STROKE_TYPE, null, 'draw')).toBe('stroke');
    for (const mode of ['choose', 'blank', 'skipped', null]) expect(reviewFormOfAnswer(STROKE_TYPE, null, mode)).toBeNull();
    // Every other form reads as it did.
    expect(reviewFormOfAnswer('free_recall', null)).toBe('prompt');
    expect(reviewFormOfAnswer('draw_canvas', 'marks')).toBe('mark');

    const at = Date.UTC(2026, 10, 20);
    const due = (id: string, more: Partial<PlanCard>): PlanCard => ({ id, skillId: 's1', nodeKey: id, card: firstSchedule(at - 86_400_000 * 4, 'good').card, dueAt: at - 1000, ...more });
    const planned = planReviews([due('stroke', { expectedMinutes: expectedReviewMinutes(one), imageCall: needsImageCall(one) }), due('drawing', { expectedMinutes: 3, imageCall: true })], at, { cap: 20, lastActiveAt: at - 1000, imageCalls: 0 });
    // With no AI call left today the picture card waits; the character is asked all the same.
    expect(planned.cardIds).toEqual(['stroke']);
    expect(planned.heldForCalls).toBe(true);
  });

  it('tells the tutor the question in words and never the strokes, and nothing of the character before the card is graded', () => {
    const e = checkOf(strokeLesson(), 'n1');
    const { ctx, card } = sitting(e);
    const data = ctx.strokeData;
    const words = questionInWords(e);
    expect(words).toContain(e.prompt_md);
    expect(words).toContain('stroke by stroke');
    expect(words).not.toContain(e.characters);
    expect(card.secrets!.keys).toContain(e.characters);
    expect(card.secrets!.ideas).toContain(strokeAnswerText(e, data));

    const node = { key: 'n1', title: 'A first character', kind: 'concept' as const, claim: 'A claim.' };
    const scope = { in_scope: [], out_of_scope: [] };
    const start = initialReview(['c1'], { c1: 'r1x' });
    const answered = act(ctx, start, { type: 'respond', response: fakeStrokeResponse(e) });
    for (const state of [start, answered.state]) {
      const item = viewReview(ctx, state).current!;
      const told = JSON.stringify(reviewTutorContext({ item, card, variant: null, node, scope, minutesElapsed: 1 }, null));
      expect(told).toContain('stroke by stroke');
      for (const secret of [...secretsOf(e), e.characters, '"points"']) expect(told).not.toContain(secret);
      // A reply that names the character, or says how it is written, is held back as well.
      const rules = reviewLeakRules({ item, card, variant: null, node, scope, minutesElapsed: 1 })!;
      expect(rules.keys).toContain(e.characters);
      expect(rules.ideas).toContain(strokeAnswerText(e, data));
    }
    const sure = act(ctx, answered.state, { type: 'confidence', value: null });
    const item = viewReview(ctx, graded(ctx, sure.state, answered.attempt!.attemptId, 'recalled')).current!;
    const after = reviewTutorContext({ item, card, variant: null, node, scope, minutesElapsed: 1 }, null) as { exercise_state: { learner_answer: string; answer_key_md: string } };
    // Once graded: the answer in words, and the key in words from the stroke data. Never a point that was drawn.
    expect(after.exercise_state.learner_answer).toMatch(/^\[Handwriting: \d+ strokes? drawn\.\]$/);
    expect(after.exercise_state.answer_key_md).toBe(strokeAnswerText(e, data));
    expect(JSON.stringify(after)).not.toContain('"points"');
    expect(reviewLeakRules({ item, card, variant: null, node, scope, minutesElapsed: 1 })).toBeNull();
  });
});

// ---- Placement ----

const shared = { node_id: null, difficulty: 3, assets: [], accept: [], rubric: [], hints: [], explanation_md: 'x', distractor_feedback: [], misconception_tags: [], solicit_explanation: false, sources: [], est_minutes: 1 };
const typedItem = (id: string) => ({ ...shared, id, type: 'short_answer' as const, prompt_md: 'Type what this character means.', answer: { canonical: 'mouth' } });
const writing = (more: Record<string, unknown> = {}) => ({ ...shared, id: 'p1d', type: STROKE_TYPE, script: 'zh', characters: STROKE_CHECK_EXAMPLE.characters, guide: 'none', prompt_md: 'Write the character for "person" from memory.', ...more });
const batch = (doing: unknown): PlacementItemsOutput => placementItemsOutput.parse({ items: [{ id: 'p1', target_id: 'L1:terms', allow_idk: true, est_seconds: 40, exercise: typedItem('p1e'), doing }], uncertain_items: [], warnings: [] });
const WRITING_OFFER: PlacementOffer = { ...NO_OFFER, types: ['draw_canvas', STROKE_TYPE] };
const placementProblems = (doing: unknown, offer: PlacementOffer = WRITING_OFFER): string => checkPlacementItems(batch(doing), ['L1:terms'], offer).join('\n');

describe('a placement question answered by writing a character', () => {
  it('is offered when the build has stroke data and the course teaches handwriting, whatever the device', () => {
    // No device is known: nothing by sound, but a character needs only a pointer or the keyboard.
    expect(placementOffer({ buildTypes: EXERCISE_TYPES, addonsUsed: ['handwriting'], device: null }).types).toEqual(['draw_canvas', STROKE_TYPE]);
    // A course that does not teach handwriting is never offered it.
    expect(placementOffer({ buildTypes: EXERCISE_TYPES, addonsUsed: ['math_checker'], device: null }).types).toEqual(['draw_canvas']);
    // A build with no stroke data does not list the type, so it is not offered.
    expect(placementOffer({ buildTypes: EXERCISE_TYPES.filter((t) => t !== STROKE_TYPE), addonsUsed: ['handwriting'], device: null }).types).toEqual(['draw_canvas']);
    useStrokeDataRoots({});
    expect(placementOffer({ buildTypes: currentCapabilities().exercise_types, addonsUsed: ['handwriting'], device: null }).types).toEqual(['draw_canvas']);
  });

  it('is held to what a lesson check is held to, and read by the graders where a placement keeps it', () => {
    const out = batch(writing());
    expect(checkPlacementItems(out, ['L1:terms'], WRITING_OFFER)).toEqual([]);
    const item = out.items[0]!;
    expect(doingOf(item)).toMatchObject({ type: STROKE_TYPE, guide: 'none' });
    expect(doingOf(item)).not.toHaveProperty('answer');
    expect(placementExercise(item, 'p1d')?.type).toBe(STROKE_TYPE);
    expect(storedExercise({ items: out.items }, 'p1d')).toMatchObject({ type: STROKE_TYPE });
    // "I don't know": nothing written.
    expect(blankDoingResponse(doingOf(item)!)).toEqual({ type: STROKE_TYPE, characters: [] });
  });

  it('is refused when it was not offered, names a character the data lacks, shows an outline, or carries a rubric or a hint', () => {
    expect(placementProblems(writing(), { ...NO_OFFER, types: ['draw_canvas'] })).toContain(`"${STROKE_TYPE}" is not offered for this placement`);
    expect(placementProblems(writing(), NO_OFFER)).toContain('is not offered for this placement');
    const gone = missingChar();
    expect(placementProblems(writing({ characters: gone }))).toContain(`has no usable record for "${gone}"`);
    expect(placementProblems(writing({ characters: 'ren' }))).toContain('is not a Chinese character');
    expect(placementProblems(writing({ guide: 'outline' }))).toContain('written from memory on an empty square; use "none"');
    expect(placementProblems(writing({ rubric: [{ id: 'c1', criterion: 'Neat', points: 1, core: true }] }))).toContain('leave the rubric empty');
    expect(placementProblems(writing({ hints: [{ rung: 'H1', text_md: 'Count the lines.' }] }))).toContain('hints: must be empty');
    expect(placementProblems(writing({ id: 'p1e' }))).toContain('must differ from the id');
    // The question may not show the character it asks to be written from memory.
    expect(placementProblems(writing({ prompt_md: `Write ${STROKE_CHECK_EXAMPLE.characters} from memory.` }))).toContain('which is to be written from memory');
    useStrokeDataRoots({});
    expect(placementProblems(writing())).toContain('is not installed on this computer');
  });
});

// ---- A level exam ----

const policy: ExamPolicyJson = { id: 'level_exam_v1', min_overall: 0.8, min_component: 0.65, required_components: ['x1'], min_items_per_component: 1, max_total_minutes: 45, on_fail: 'review_then_retake', retake: 'new_items', capstone_min_score: 0.8 };
const examShared = (id: string, nodeId: string) => ({ id, node_id: nodeId, difficulty: 6, assets: [], accept: [], hints: [], explanation_md: `Explained ${id}.`, distractor_feedback: [], misconception_tags: [], solicit_explanation: false, sources: [], est_minutes: 2 });
const examStroke: StrokeExercise = { ...examShared('x1', 'n1'), type: STROKE_TYPE, script: 'zh', characters: STROKE_CHECK_EXAMPLE.characters, guide: 'none', rubric: [], prompt_md: 'Exam: write the character that means "person", from memory.' };
const examTyped: ExamItem = { ...examShared('x2', 'n2'), type: 'short_answer', prompt_md: 'Type the missing word.', answer: { canonical: 'Personalized' }, rubric: [] };
const TAUGHT = [
  { nodeKey: 'n1', exerciseTypes: ['free_recall', STROKE_TYPE] },
  { nodeKey: 'n2', exerciseTypes: ['short_answer'] },
];
const examContext = (over: Partial<ExamCheckContext> = {}): ExamCheckContext => {
  const performance = coursePerformance(TAUGHT, currentCapabilities().exercise_types);
  return {
    mode: 'level_exam',
    levelKey: 'L1',
    nodeKeys: ['n1', 'n2'],
    canDoIds: ['cd1'],
    components: [
      { id: 'k1', strand: 'ideas', node_ids: ['n1'] },
      { id: 'k2', strand: 'terms', node_ids: ['n2'] },
    ],
    policy,
    seenPrompts: [],
    capabilities: [...new Set(performance.map((o) => o.requires_capability))],
    performance,
    ...over,
  };
};
function exam(change: (items: ExamItem[]) => void = () => undefined): ExamBuildOutput {
  const items = structuredClone([examStroke, examTyped]) as ExamItem[];
  change(items);
  return {
    mode: 'level_exam',
    level_id: 'L1',
    level_exam: {
      learner_intro_md: 'A short check.',
      components: [
        { id: 'k1', strand: 'ideas', item_ids: ['x1'], requires_capability: 'handwriting' },
        { id: 'k2', strand: 'terms', item_ids: ['x2'], requires_capability: null },
      ],
      items,
      coverage: [{ can_do_id: 'cd1', item_ids: ['x1', 'x2'] }],
    },
    capstone: null,
    uncertain_items: [],
    warnings: [],
  };
}
const examProblems = (out: ExamBuildOutput, over: Partial<ExamCheckContext> = {}): string => checkExamBuild(out, examContext(over)).join('\n');
const stroke = (items: ExamItem[]): StrokeExercise => items[0] as StrokeExercise;

describe('a character to write in a level exam', () => {
  it('may be asked only for an idea taught that way, while this installation has stroke data', () => {
    expect(coursePerformance(TAUGHT)).toEqual([{ type: STROKE_TYPE, requires_capability: 'handwriting', node_ids: ['n1'] }]);
    expect(coursePerformance(TAUGHT, currentCapabilities().exercise_types)).toHaveLength(1);
    // No device has been seen: a character needs no sensor, so it is still offered to the builder.
    expect(offeredPerformance(coursePerformance(TAUGHT), null)).toHaveLength(1);
    expect(isPerformanceItem(examStroke)).toBe(true);
    expect(examItemSchema.safeParse(examStroke).success).toBe(true);
    expect(examProblems(exam())).toBe('');
    // What the reviewer is told code checked, only for such an exam.
    expect(examToolResults(examContext())).toHaveProperty('stroke_order');
    expect(examToolResults(examContext({ performance: [] }))).not.toHaveProperty('stroke_order');

    // Another idea, one not taught by writing: refused.
    expect(examProblems(exam((items) => void (items[0]!.node_id = 'n2')))).toContain(`n2 is not taught by ${STROKE_TYPE}`);
    // No stroke data: the type is not among what the exam may hold at all.
    useStrokeDataRoots({});
    expect(coursePerformance(TAUGHT, currentCapabilities().exercise_types)).toEqual([]);
    expect(strokeCatalogFor('exam', coursePerformance(TAUGHT, currentCapabilities().exercise_types).map((o) => o.type))).toEqual([]);
    expect(examProblems(exam())).toContain(`"${STROKE_TYPE}" can't be asked in this exam`);
  });

  it('is refused with a character the data lacks, an outline, a hint or a rubric', () => {
    const gone = missingChar();
    expect(examProblems(exam((items) => void (stroke(items).characters = gone)))).toContain(`has no usable record for "${gone}"`);
    expect(examProblems(exam((items) => void (stroke(items).guide = 'outline')))).toContain('use "none"');
    expect(examProblems(exam((items) => void (stroke(items).hints = [{ rung: 'H1', text_md: 'Count the lines.' }])))).toContain('an exam has no hints');
    expect(examProblems(exam((items) => void (stroke(items).rubric = [{ id: 'c1', criterion: 'Neat', points: 1, core: true }])))).toContain('leave the rubric empty');
    // Nothing of the character reaches the browser before the exam is graded: the question's own words may not show it.
    expect(examProblems(exam((items) => void (stroke(items).prompt_md = `Exam: write ${examStroke.characters} from memory.`)))).toContain('name the character by its meaning or its reading');
    // Nor may the exam's introduction, which every learner reads before the first question.
    const shownFirst = exam();
    shownFirst.level_exam!.learner_intro_md = `This exam asks you to write ${examStroke.characters} and to explain two ideas.`;
    expect(examProblems(shownFirst)).toContain('level_exam.learner_intro_md: the introduction shows');
    // A character written as two code points looks the same on the page, and is found all the same.
    const twoPoints: string[] = [];
    checkStrokeUnseen('x', { characters: '\u304c', prompt_md: 'Write \u304b\u3099 from memory.' }, twoPoints);
    expect(twoPoints.join(' ')).toContain('which is to be written from memory');
  });

  it('takes an answer written or, once the learner has asked, chosen: never a skip, and never the other of the two', () => {
    const c = charOf(examStroke);
    const written = drawn(c);
    const picked = chosen(rightPicks(examStroke, 'exam-1'));
    expect(examResponseSchema.safeParse(written).success).toBe(true);
    expect(examAnswerRefusal(examStroke, written)).toBeNull();
    expect(examAnswerRefusal(examStroke, written, true)).toBe('That answer does not fit this question.');
    expect(examAnswerRefusal(examStroke, picked)).toBe('That answer does not fit this question.');
    expect(examAnswerRefusal(examStroke, picked, true)).toBeNull();
    expect(strokeModeRefusal(picked, true)).toBeNull();
    expect(examAnswerRefusal(examStroke, { type: STROKE_TYPE, characters: [], skipped: true })).toContain('can’t be skipped');
    // "I don't know" is an answer, in either state, and code decides it: no AI call for any stroke answer.
    const blank = blankExamResponse(examStroke);
    expect(blank).toEqual({ type: STROKE_TYPE, characters: [] });
    expect(examAnswerRefusal(examStroke, blank)).toBeNull();
    expect(examAnswerRefusal(examStroke, blank, true)).toBeNull();
    for (const r of [written, picked, blank]) expect(examGraderCalls(examStroke, r, false)).toBe(0);
    // What was written so far is handed in when the time ends; an empty square is not an answer.
    expect(draftHoldsAnswer(examStroke, { type: STROKE_TYPE, characters: [{ strokes: writeChar(c).slice(0, 1) }] })).toBe(true);
    expect(draftHoldsAnswer(examStroke, picked)).toBe(true);
    expect(draftHoldsAnswer(examStroke, blank)).toBe(false);
    expect(draftHoldsAnswer(examStroke, { type: STROKE_TYPE, characters: [{ strokes: [] }] })).toBe(false);
    expect(examAnswerForm(examStroke, written)).toBe('strokes');
    expect(examAnswerForm(examStroke, picked)).toBe('chosen');
  });

  it('counts an answer chosen from the list only when every stroke is right, and judges a drawn one as a lesson does', () => {
    const c = charOf(examStroke);
    const data = strokeDataForExercises([examStroke]);
    const right = rightPicks(examStroke, 'exam-1');
    const whole = judgeStrokeAnswer(examStroke, data, chosen(right), { check: 'memory', seed: 'exam-1', chosenWhole: true });
    expect(whole).toMatchObject({ grade: 'recalled', score: 1 });
    // One stroke said to be drawn the wrong way around: part right in a lesson, a miss in an exam.
    const flipped = right.map((p, i) => (i === 0 ? { ...p, way: p.way === 'a' ? ('b' as const) : ('a' as const) } : p));
    const lesson = judgeStrokeAnswer(examStroke, data, chosen(flipped), { check: 'memory', seed: 'exam-1' });
    const inExam = judgeStrokeAnswer(examStroke, data, chosen(flipped), { check: 'memory', seed: 'exam-1', chosenWhole: true });
    expect(lesson.score).toBeGreaterThan(0);
    expect(lesson.line).not.toContain(CHOSEN_WHOLE_LINE);
    expect(inExam).toMatchObject({ grade: 'lapsed', score: 0 });
    expect(inExam.line).toContain(CHOSEN_WHOLE_LINE);
    // A drawn answer is not touched by the rule: the same grade with and without it.
    const long = c.strokes.findIndex((s) => Math.hypot(s.median.at(-1)![0] - s.median[0]![0], s.median.at(-1)![1] - s.median[0]![1]) >= 200);
    const backwards = drawn(c, { backwards: long });
    const a = judgeStrokeAnswer(examStroke, data, backwards, { check: 'memory', seed: 'exam-1' });
    const b = judgeStrokeAnswer(examStroke, data, backwards, { check: 'memory', seed: 'exam-1', chosenWhole: true });
    expect({ grade: b.grade, score: b.score, line: b.line }).toEqual({ grade: a.grade, score: a.score, line: a.line });
    expect(a.grade).not.toBe('recalled');
  });

  it('says at once when an answer could not be checked, and never whether it was right', () => {
    const c = charOf(examStroke);
    expect(strokeNotMeasured(examStroke, drawn(c), 'exam-1')).toBeNull();
    expect(strokeNotMeasured(examStroke, drawn(c, { order: [...c.strokes.keys()].reverse() }), 'exam-1')).toBeNull();
    expect(strokeNotMeasured(examStroke, { type: STROKE_TYPE, characters: [{ strokes: [] }, { strokes: [] }] }, 'exam-1')).toBe(UNGRADABLE_STROKES.unreadable);
    expect(strokeDataReady(examStroke)).toBe(true);
    useStrokeDataRoots({});
    expect(strokeDataReady(examStroke)).toBe(false);
    expect(strokeNotMeasured(examStroke, drawn(c), 'exam-1')).toBe(UNGRADABLE_STROKES.noData);
  });
});

// ---- A transfer question ----

const form = (more: Record<string, unknown> = {}): TransferForm => transferFormSchema.parse({ type: STROKE_TYPE, script: 'zh', characters: STROKE_CHECK_EXAMPLE.characters, prompt_md: 'A new setting: write the character that means "person".', ...more });
const transferNode = (types: string[] = ['free_recall', STROKE_TYPE]) => ({ id: 'n1', transfer_probe: 'Where else would this character help you?', exercise_types: types, rubric: [{ id: 'c1', criterion: 'Names a case', core: true }] });
const nodeProblems = (f: TransferForm, node = transferNode()): string => {
  const issues: string[] = [];
  checkNodeTransferItem('nodes.n1.transfer_item', node, f, issues);
  return issues.join('\n');
};

describe('a transfer question asked as a character to write', () => {
  it('is built by code from the characters the course map names, beside the written question', () => {
    const e = transferFormExercise({ nodeKey: 'n1', transferProbe: 'Where else would this character help you?', rubric: [{ id: 'c1', criterion: 'Names a case', core: true }] }, form());
    expect(e).toMatchObject({ id: TRANSFER_FORM_ID, node_id: 'n1', type: STROKE_TYPE, script: 'zh', guide: 'none', rubric: [], hints: [] });
    expect(e).not.toHaveProperty('answer');
    expect(nodeProblems(form())).toBe('');
    // The map names characters and nothing else: an answer written beside them is not kept.
    expect(transferFormSchema.parse({ type: STROKE_TYPE, script: 'zh', characters: STROKE_CHECK_EXAMPLE.characters, prompt_md: 'x', answer: { order: 'made up' } })).not.toHaveProperty('answer');
  });

  it('is refused for an idea not taught that way, without a written question, or with a character the data lacks', () => {
    expect(nodeProblems(form(), transferNode(['free_recall']))).toContain(`"${STROKE_TYPE}" is not one of this node's exercise_types`);
    expect(nodeProblems(form(), { ...transferNode(), transfer_probe: '' })).toContain('needs a transfer_probe beside it');
    const gone = missingChar();
    expect(nodeProblems(form({ characters: gone }))).toContain(`has no usable record for "${gone}"`);
    // Neither the question nor the written question beside it may show the character.
    expect(nodeProblems(form({ prompt_md: `A new setting: write ${STROKE_CHECK_EXAMPLE.characters}.` }))).toContain('which is to be written from memory');
    expect(nodeProblems(form(), { ...transferNode(), transfer_probe: `Where else would ${STROKE_CHECK_EXAMPLE.characters} help you?` })).toContain('the written question shows');
    const issues: string[] = [];
    checkTransferForm('x', { ...examStroke, id: TRANSFER_FORM_ID }, undefined, issues);
    expect(issues.join()).toContain('needs the written question beside it');
    useStrokeDataRoots({});
    expect(nodeProblems(form())).toContain('is not installed on this computer');
  });

  it('takes a written answer, and neither a skip nor choices: the written question is the other way through', () => {
    const e = transferFormExercise({ nodeKey: 'n1', transferProbe: 'Where?', rubric: [] }, form()) as StrokeExercise;
    expect(transferAnswerRefusal(e, drawn(charOf(e)))).toBeNull();
    expect(transferAnswerRefusal(e, { type: STROKE_TYPE, characters: [] })).toBeNull();
    expect(transferAnswerRefusal(e, { type: STROKE_TYPE, characters: [], skipped: true })).toContain('Not now');
    expect(transferAnswerRefusal(e, chosen(rightPicks(e, 'node-1')))).toBe('That answer does not fit this question.');
    expect(TRANSFER_WRITTEN_ID).toBe('t1');
  });
});

describe('what the writers of exams, placement questions and transfer questions are told', () => {
  it('names the installed scripts, gives no answer field, and says never to describe a stroke order', () => {
    for (const place of ['exam', 'placement', 'transfer'] as StrokePlace[]) {
      const [entry] = strokeCatalogFor(place, [STROKE_TYPE]);
      expect(entry!.scripts.map((s) => s.script)).toEqual(['zh', 'ja']);
      expect(entry!.fields.guide).toContain('"none"');
      expect(entry!.rules.join(' ')).toContain('Never describe a stroke order, a stroke count or a stroke direction');
      expect(entry!.examples[0]).not.toHaveProperty('answer');
      // Not offered the type, or no data: nothing is said about it.
      expect(strokeCatalogFor(place, ['free_recall'])).toEqual([]);
    }
    useStrokeDataRoots({});
    for (const place of ['exam', 'placement', 'transfer'] as StrokePlace[]) expect(strokeCatalogFor(place, [STROKE_TYPE])).toEqual([]);
  });
});
