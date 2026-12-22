// A review card that asks one of its lesson's own sound-input or picture exercises again
// (`review_items[].source: "exercise"`): which item a card asks, what the lesson checks refuse, how
// the sitting takes such a card, what the planner counts it as, and what the tutor is told.
import { describe, expect, it } from 'vitest';
import type { Grade } from '@pace/db';
import { AUDIO_TOPICS, demoAudioLesson } from '../../../ai/src/demoAudio';
import { demoLesson } from '../../../ai/src/demoContent';
import { fakeAudioResponse } from '../audio/fake';
import { isAudioExercise, type AudioExercise } from '../audio/schema';
import { currentCapabilities } from '../catalog';
import type { LessonExercise } from '../code/schema';
import { checkLesson, type LessonCheckContext } from '../lessons/checks';
import { pickReviewItem, reviewExercise, reviewItemsOf, TYPED_EVERY, typedTurn } from '../lessons/reviewItem';
import { lessonOutput, reviewItemSchema, type LessonOutput } from '../lessons/schema';
import type { DrawExercise, MediaExercise, UploadExercise } from '../media/schema';
import { firstSchedule } from '../scheduling/fsrs';
import { mediaBotAnswer, tapOn } from '../testing';
import { reviewAssistance, reviewLeakRules, reviewTutorContext } from '../tutor/reviewContext';
import { exerciseSecrets, expectedReviewMinutes, FORM_FLOOR_MINUTES, needsImageCall, questionInWords, reviewFormOf, reviewFormOfAnswer } from './exercise';
import { planReviews, type PlanCard } from './planner';
import { actReview, applyReviewGrade, initialReview, viewReview, type ReviewAction, type ReviewCardInfo, type ReviewContext, type ReviewState } from './session';

// ---- Two lessons as Demo mode writes them ----

const plan = (ids: string[]) => ids.map((node_id) => ({ node_id, sequencing: 'example_first' as const, primary_format: 'text' as const, ladder_start: null, feedback_condition: 'hint_ladder' as const }));
const SOUND_NODES = AUDIO_TOPICS.slice(0, 4).map((t, i) => ({ id: `n${i + 1}`, title: t.title, kind: 'concept' }));
const soundLesson = (): LessonOutput => lessonOutput.parse(demoAudioLesson({ lesson: { id: 'les1' }, nodes: SOUND_NODES, teaching_plan: plan(SOUND_NODES.map((n) => n.id)) }));
const PICTURE_NODES = [
  { id: 'n1', title: 'Reading a curve', kind: 'concept', probe: 'What does the turning point of a curve show?', practice: null },
  { id: 'n2', title: 'A bar chart', kind: 'fact', probe: 'What is a bar chart?', practice: null },
];
const pictureLesson = (): LessonOutput => lessonOutput.parse(demoLesson({ skill: { title: 'Drawing diagrams' }, lesson: { id: 'les1' }, nodes: PICTURE_NODES, teaching_plan: plan(['n1', 'n2']) }));
const context = (nodes: { id: string; kind: string }[]): LessonCheckContext => ({
  lessonKey: 'les1',
  nodes: nodes.map((n) => ({ key: n.id, kind: n.kind as 'concept' | 'fact', hasTemplate: false })),
  plan: plan(nodes.map((n) => n.id)),
  capabilities: currentCapabilities(),
});
const soundProblems = (change: (l: LessonOutput) => void): string => {
  const l = soundLesson();
  change(l);
  return checkLesson(l, context(SOUND_NODES)).join('\n');
};

const verifyIds = (l: LessonOutput, node: string): string[] => l.segments.flatMap((s) => (s.kind === 'verify' && s.node_id === node ? s.exercise_ids : []));
const practiceIds = (l: LessonOutput, node: string): string[] => l.segments.flatMap((s) => (s.kind === 'practice' && s.node_id === node ? s.exercise_ids : []));
const exerciseOf = (l: LessonOutput, id: string): LessonExercise => l.exercises.find((e) => e.id === id)!;
const sameFormItem = (l: LessonOutput, node: string) => l.review_items.find((r) => r.node_id === node && r.source === 'exercise')!;
const typedItem = (l: LessonOutput, node: string) => l.review_items.find((r) => r.node_id === node && r.source !== 'exercise')!;

describe('which review item a card asks', () => {
  it('leaves a lesson with no "exercise" item exactly as it was: the typed item, at every review', () => {
    const plain = lessonOutput.parse(demoLesson({ lesson: { id: 'les1' }, nodes: [{ id: 'n1', title: 'An idea', kind: 'concept', probe: 'Why?', practice: null }], teaching_plan: plan(['n1']) }));
    expect(plain.review_items.every((r) => r.source !== 'exercise')).toBe(true);
    const first = pickReviewItem(plain, 'n1');
    expect(first).toEqual({ id: plain.review_items[0]!.id, source: 'prompt' });
    for (let done = 0; done < 12; done++) expect(pickReviewItem(plain, 'n1', done)).toEqual(first);
    // A review item written before `exercise_id` existed still reads.
    expect(reviewItemSchema.safeParse({ id: 'r1', node_id: 'n1', source: 'prompt', prompt_md: 'Why?', rubric: [] }).success).toBe(true);
  });

  it('prefers a generated problem to a recall question, as before', () => {
    const l = soundLesson();
    l.review_items = [
      { id: 'ra', node_id: 'n1', source: 'prompt', prompt_md: 'Why?', rubric: [] },
      { id: 'rb', node_id: 'n1', source: 'variant_template', prompt_md: null, rubric: [] },
    ];
    for (let done = 0; done < 6; done++) expect(pickReviewItem(l, 'n1', done)).toEqual({ id: 'rb', source: 'variant_template' });
  });

  it('asks the sound or picture exercise in two reviews of every three, and the typed item in the third', () => {
    const l = soundLesson();
    const [same, typed] = [sameFormItem(l, 'n1'), typedItem(l, 'n1')];
    const asked = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((done) => pickReviewItem(l, 'n1', done)!.id);
    expect(asked).toEqual([same.id, same.id, typed.id, same.id, same.id, typed.id, same.id, same.id, typed.id]);
    expect(TYPED_EVERY).toBe(3);
    expect([0, 1, 2, 3, 4, 5].map(typedTurn)).toEqual([false, false, true, false, false, true]);
    // The first review is in the form the idea was checked in.
    expect(pickReviewItem(l, 'n1')).toEqual({ id: same.id, source: 'exercise' });
  });

  it('passes over an "exercise" item that names nothing that can be asked', () => {
    const l = soundLesson();
    const [same, typed] = [sameFormItem(l, 'n1'), typedItem(l, 'n1')];
    expect(reviewExercise(l, same)?.type).toBe('sing_pitch');
    same.exercise_id = 'nowhere';
    expect(reviewExercise(l, same)).toBeNull();
    expect(reviewItemsOf(l, 'n1')).toEqual({ typed, sameForm: null });
    expect(pickReviewItem(l, 'n1', 0)).toEqual({ id: typed.id, source: 'prompt' });
    // A typed exercise is not a form of its own either.
    same.exercise_id = l.exercises.find((e) => e.type === 'free_recall')!.id;
    expect(pickReviewItem(l, 'n1', 0)).toEqual({ id: typed.id, source: 'prompt' });
  });
});

describe('the lesson checks for a review item that asks an exercise again', () => {
  it('accepts the Demo sound lesson and the Demo picture lesson, each with such an item on every node', () => {
    const sound = soundLesson();
    expect(checkLesson(sound, context(SOUND_NODES))).toEqual([]);
    for (const n of SOUND_NODES) expect(isAudioExercise(reviewExercise(sound, sameFormItem(sound, n.id))!)).toBe(true);
    const pictures = pictureLesson();
    expect(checkLesson(pictures, context(PICTURE_NODES))).toEqual([]);
    expect(reviewExercise(pictures, sameFormItem(pictures, 'n1'))).toMatchObject({ type: 'draw_canvas', answer: { kind: 'sketch' } });
    expect(reviewExercise(pictures, sameFormItem(pictures, 'n2'))).toMatchObject({ type: 'upload_critique' });
  });

  it('refuses one that names no exercise, or one that is not there', () => {
    expect(soundProblems((l) => void (sameFormItem(l, 'n1').exercise_id = null))).toMatch(/exercise_id: an "exercise" review item names the exercise it asks again/);
    expect(soundProblems((l) => void delete sameFormItem(l, 'n1').exercise_id)).toMatch(/names the exercise it asks again/);
    expect(soundProblems((l) => void (sameFormItem(l, 'n1').exercise_id = 'e999'))).toMatch(/exercise_id: there is no exercise "e999"/);
  });

  it('refuses one that asks another node’s exercise', () => {
    expect(soundProblems((l) => void (sameFormItem(l, 'n1').exercise_id = verifyIds(l, 'n2')[0]!))).toMatch(/belongs to n2; a review item asks an exercise of its own node \(n1\)/);
  });

  it('refuses a typed exercise, a stand-in, and a practice item', () => {
    // The stand-in for the check is a typed question: it is asked only when the sensor is missing.
    const standIn = (l: LessonOutput) => (exerciseOf(l, verifyIds(l, 'n1')[0]!) as AudioExercise).alternative_id!;
    expect(soundProblems((l) => void (sameFormItem(l, 'n1').exercise_id = standIn(l)))).toMatch(/is a free_recall item; only a sound-input or picture exercise is asked again this way/);
    expect(soundProblems((l) => void (sameFormItem(l, 'n1').exercise_id = practiceIds(l, 'n1')[0]!))).toMatch(/is not one of n1's verify items; a review asks a check from memory, never a practice item/);
  });

  it('refuses one that carries a question or a rubric of its own', () => {
    expect(soundProblems((l) => void (sameFormItem(l, 'n1').prompt_md = 'Sing the note again.'))).toMatch(/takes its question and rubric from the exercise it names/);
    expect(soundProblems((l) => void (sameFormItem(l, 'n1').rubric = [{ id: 'c1', criterion: 'In tune', points: 1, core: true }]))).toMatch(/takes its question and rubric from the exercise it names/);
  });

  it('refuses two for one node, one with no typed item beside it, and an exercise named by a typed item', () => {
    expect(soundProblems((l) => void l.review_items.push({ ...sameFormItem(l, 'n1'), id: 'rz' }))).toMatch(/n1 has 2 "exercise" review items; one is enough/);
    expect(soundProblems((l) => void (l.review_items = l.review_items.filter((r) => r !== typedItem(l, 'n1'))))).toMatch(/n1 needs a typed review item \("prompt" or "variant_template"\) beside its "exercise" one/);
    expect(soundProblems((l) => void (typedItem(l, 'n1').exercise_id = verifyIds(l, 'n1')[0]!))).toMatch(/only an "exercise" review item names an exercise; set it to null/);
  });
});

// ---- The sitting ----

const lessonCard = (cardId: string, l: LessonOutput, node: string, over: Partial<ReviewCardInfo> = {}): ReviewCardInfo => {
  const item = sameFormItem(l, node);
  const exercise = reviewExercise(l, item)!;
  const alternative = isAudioExercise(exercise) && exercise.alternative_id ? exerciseOf(l, exercise.alternative_id) : null;
  return {
    cardId,
    skillId: 's1',
    skillTitle: 'A skill',
    nodeKey: node,
    nodeTitle: `Idea ${node}`,
    kind: 'concept',
    contentVersionId: 'v1',
    itemId: item.id,
    source: 'exercise',
    prompt_md: exercise.prompt_md,
    rubric: exercise.rubric,
    template: null,
    exercise,
    alternative,
    secrets: exerciseSecrets(exercise, alternative),
    reteach_md: `THE EXPLANATION of ${node}`,
    reteach_assets: [],
    memory_hook_md: `THE HOOK for ${node}`,
    ...over,
  };
};
let ids = 0;
const newId = () => `a${++ids}`;
function go(ctx: ReviewContext, state: ReviewState, action: ReviewAction) {
  const r = actReview(ctx, state, action, newId);
  if (!r.ok) throw new Error(r.error);
  return r;
}
const refusal = (ctx: ReviewContext, state: ReviewState, action: ReviewAction): string => {
  const r = actReview(ctx, state, action, newId);
  return r.ok ? '' : r.error;
};
const graded = (grade: Grade, ungradableReason: string | null = null) => ({ receiptId: `rc-${grade}`, result: { grade, feedbackLine: `feedback: ${grade}`, criteria: [], ungradableReason, nextDueAt: null, growthLine: null } });
const sent = (ctx: ReviewContext, state: ReviewState): string => JSON.stringify(viewReview(ctx, state));

const PHRASE = 'Practice makes progress';

describe('a review card that asks a sound question', () => {
  const sound = soundLesson();
  // The fourth idea is checked by saying the lesson's motto from memory.
  const speak = lessonCard('c1', sound, 'n4');
  const sing = lessonCard('c2', sound, 'n1');
  const ctx: ReviewContext = { cards: [speak, sing], seed: 'seed' };
  const start = (): ReviewState => initialReview(['c1', 'c2'], { c1: speak.itemId, c2: sing.itemId });

  it('is asked as its lesson asks it, with nothing of the answer', () => {
    const view = viewReview(ctx, start()).current!;
    expect(view).toMatchObject({ input: 'exercise', phase: 'answer', exercise: { id: speak.exercise!.id, type: 'speak_phrase', audio: { kind: 'speak_phrase', phrase: null, has_alternative: true } } });
    expect(view.prompt_md).toContain(speak.exercise!.prompt_md);
    expect(view.prompt_md).toContain('said from memory');
    expect(sent(ctx, start())).not.toContain(PHRASE);
    expect(sent(ctx, start())).not.toContain('THE EXPLANATION');
  });

  it('stores a measured answer under the exercise, asks how sure, and only then shows the answer', () => {
    const answered = go(ctx, start(), { type: 'respond', response: fakeAudioResponse(speak.exercise as AudioExercise) });
    expect(answered.attempt).toMatchObject({ itemId: speak.exercise!.id, nodeKey: 'n4', contentVersionId: 'v1', variant: null, response: { type: 'speak_phrase' }, result: { audio: { grade: 'recalled' } } });
    // Nothing is graded, and nothing says how it went, before the pick.
    expect(answered.grade).toBeUndefined();
    expect(viewReview(ctx, answered.state).current).toMatchObject({ phase: 'confidence', result: null });
    const picked = go(ctx, answered.state, { type: 'confidence', value: 70 });
    expect(picked.grade).toMatchObject({ kind: 'review', attemptNo: 1, code: null, exerciseId: speak.exercise!.id });
    const done = applyReviewGrade(ctx, picked.state, picked.grade!.entryId, graded('recalled'));
    const view = viewReview(ctx, done).current!;
    expect(view).toMatchObject({ phase: 'graded', canRetry: false, result: { grade: 'recalled', answer_md: PHRASE, askAgain: false } });
    expect(view.explanation_md).toContain('The motto is');
  });

  it('keeps the pitch readings out of the sitting’s own state', () => {
    const state = go(ctx, { ...start(), index: 1 }, { type: 'respond', response: fakeAudioResponse(sing.exercise as AudioExercise) });
    expect((state.attempt!.response as { frames: unknown[] }).frames.length).toBeGreaterThan(10);
    expect(state.state.entries[1]).toMatchObject({ answer: { type: 'sing_pitch', frames: [] } });
    expect(state.state.entries[1]!.response).toMatch(/^\[sung: \d+ pitch readings/);
  });

  it('records an answer that could not be measured at once, with no "how sure" pick, and keeps the answer on the server while it can be tried again', () => {
    const later = { ...fakeAudioResponse(speak.exercise as AudioExercise), transcript: '', postponed: { need: 'stt:en-US', reason: 'No speech recognizer on this device.' } };
    const answered = go(ctx, start(), { type: 'respond', response: later });
    expect(answered.grade).toMatchObject({ kind: 'review', exerciseId: speak.exercise!.id });
    expect(answered.state.entries[0]).toMatchObject({ confidence: null });
    const state = applyReviewGrade(ctx, answered.state, answered.grade!.entryId, graded('ungradable', 'No speech recognizer on this device.'));
    const view = viewReview(ctx, state).current!;
    expect(view).toMatchObject({ phase: 'graded', canRetry: true, explanation_md: null, reteach_md: null, memory_hook_md: null, result: { grade: 'ungradable', answer_md: null } });
    expect(sent(ctx, state)).not.toContain(PHRASE);
    expect(sent(ctx, state)).not.toContain('The motto is');

    // Trying again starts the question afresh; a measured answer then shows the answer.
    const again = go(ctx, state, { type: 'retry' });
    expect(viewReview(ctx, again.state).current).toMatchObject({ phase: 'answer', result: null, response: null });
    expect(again.state.entries[0]!.itemId).toBe(speak.itemId);
    const second = go(ctx, again.state, { type: 'respond', response: fakeAudioResponse(speak.exercise as AudioExercise, { wrong: true }) });
    expect(second.attempt!.attemptId).not.toBe(answered.attempt!.attemptId);
    const picked = go(ctx, second.state, { type: 'confidence', value: null });
    const done = applyReviewGrade(ctx, picked.state, picked.grade!.entryId, graded('lapsed'));
    expect(viewReview(ctx, done).current).toMatchObject({ canRetry: false, result: { answer_md: PHRASE }, reteach_md: 'THE EXPLANATION of n4' });
    // A graded answer that was measured can't be given again.
    expect(refusal(ctx, done, { type: 'retry' })).toBe('There is nothing to try again here.');
  });

  it('offers the typed stand-in before answering and after an answer that could not be measured, and grades it as that exercise', () => {
    const swapped = go(ctx, start(), { type: 'alternative' });
    const view = viewReview(ctx, swapped.state).current!;
    expect(view).toMatchObject({ input: 'exercise', alternative: true, phase: 'answer', exercise: { id: speak.alternative!.id, type: 'free_recall' } });
    expect(view.exercise!.audio).toBeUndefined();
    expect(view.prompt_md).toBe(speak.alternative!.prompt_md);
    expect(sent(ctx, swapped.state)).not.toContain(PHRASE);
    const answered = go(ctx, swapped.state, { type: 'respond', response: { type: 'free_recall', text: 'Practice makes progress, because saying it rebuilds it.' } });
    expect(answered.attempt).toMatchObject({ itemId: speak.alternative!.id, response: { type: 'free_recall' }, result: null });
    expect(answered.state.entries[0]!.response).toBe('Practice makes progress, because saying it rebuilds it.');
    const picked = go(ctx, answered.state, { type: 'confidence', value: 90 });
    expect(picked.grade).toMatchObject({ kind: 'review', code: null, exerciseId: speak.alternative!.id });
    // There is no second stand-in, and none once a measured answer is in.
    expect(refusal(ctx, swapped.state, { type: 'alternative' })).toBe('There is no other question for this one.');
    const measured = go(ctx, start(), { type: 'respond', response: fakeAudioResponse(speak.exercise as AudioExercise) });
    expect(refusal(ctx, measured.state, { type: 'alternative' })).toBe('This answer is already in.');
    // After "not measured" it is offered again.
    const later = go(ctx, start(), { type: 'respond', response: { ...fakeAudioResponse(speak.exercise as AudioExercise), postponed: { need: null, reason: '' } } });
    const unmeasured = applyReviewGrade(ctx, later.state, later.grade!.entryId, graded('ungradable'));
    expect(viewReview(ctx, go(ctx, unmeasured, { type: 'alternative' }).state).current).toMatchObject({ alternative: true, phase: 'answer' });
  });

  it('takes only the kind of answer the question asks for', () => {
    expect(refusal(ctx, start(), { type: 'answer', text: PHRASE })).toBe('That answer does not fit this question.');
    expect(refusal(ctx, start(), { type: 'respond', response: fakeAudioResponse(sing.exercise as AudioExercise) })).toBe('That answer does not fit this question.');
    expect(refusal(ctx, start(), { type: 'respond', response: { type: 'free_recall', text: PHRASE } })).toBe('That answer does not fit this question.');
    const typed: ReviewContext = { cards: [{ ...speak, source: 'prompt', exercise: null, alternative: null, prompt_md: 'Why does saying it help?' }], seed: 'seed' };
    expect(refusal(typed, initialReview(['c1']), { type: 'respond', response: fakeAudioResponse(speak.exercise as AudioExercise) })).toBe('That answer does not fit this question.');
    expect(refusal(typed, initialReview(['c1']), { type: 'retry' })).toBe('There is nothing to try again here.');
    expect(refusal(typed, initialReview(['c1']), { type: 'alternative' })).toBe('There is no other question for this one.');
  });

  it('is not asked again in the same sitting after a miss', () => {
    const answered = go(ctx, start(), { type: 'respond', response: fakeAudioResponse(speak.exercise as AudioExercise, { wrong: true }) });
    const picked = go(ctx, answered.state, { type: 'confidence', value: 50 });
    const done = applyReviewGrade(ctx, picked.state, picked.grade!.entryId, graded('lapsed'));
    expect(done.entries).toHaveLength(2);
    expect(viewReview(ctx, done).current!.result!.askAgain).toBe(false);
  });

  it('fixes what each card asks when the sitting is planned, and carries it to a second try', () => {
    const typed = card('c9');
    const mixed: ReviewContext = { cards: [typed, speak], seed: 'seed' };
    const state = initialReview(['c9', 'c1'], { c9: 'r9', c1: speak.itemId });
    expect(state.entries.map((e) => e.itemId)).toEqual(['r9', speak.itemId]);
    // A card the plan leaves out asks what the card itself names.
    expect(initialReview(['c9']).entries[0]!.itemId).toBeUndefined();
    const answered = go(mixed, state, { type: 'answer', text: 'something' });
    const picked = go(mixed, answered.state, { type: 'confidence', value: 70 });
    const done = applyReviewGrade(mixed, picked.state, picked.grade!.entryId, graded('lapsed'));
    expect(done.entries.map((e) => [e.id, e.itemId])).toEqual([['c9.1', 'r9'], ['c1.1', speak.itemId], ['c9.2', 'r9']]);
  });
});

const card = (cardId: string): ReviewCardInfo => ({
  cardId,
  skillId: 's1',
  skillTitle: 'A skill',
  nodeKey: `n${cardId.slice(1)}`,
  nodeTitle: `Idea ${cardId}`,
  kind: 'concept',
  contentVersionId: 'v1',
  itemId: `r${cardId.slice(1)}`,
  source: 'prompt',
  prompt_md: `Explain idea ${cardId} in your own words.`,
  rubric: [{ id: 'k1', criterion: 'States the central idea', points: 2, core: true }],
  template: null,
  reteach_md: null,
  reteach_assets: [],
  memory_hook_md: null,
});

describe('a review card that asks a picture question', () => {
  const pictures = pictureLesson();
  const sketch = lessonCard('c1', pictures, 'n1');
  const upload = lessonCard('c2', pictures, 'n2');
  // The same idea's other check: a place to mark, which code decides.
  const markExercise = pictures.exercises.find((e): e is DrawExercise => e.type === 'draw_canvas' && e.answer.kind === 'mark' && verifyIds(pictures, 'n1').includes(e.id))!;
  const mark = lessonCard('c3', pictures, 'n1', { exercise: markExercise, prompt_md: markExercise.prompt_md, rubric: markExercise.rubric, secrets: exerciseSecrets(markExercise, null) });
  const ctx: ReviewContext = { cards: [sketch, upload, mark], seed: 'seed' };
  const at = (index: number): ReviewState => ({ ...initialReview(['c1', 'c2', 'c3']), index });

  it('sends the surface to draw on and what is offered instead, never the model answer or where the marks go', () => {
    expect(viewReview(ctx, at(0)).current).toMatchObject({ input: 'exercise', exercise: { type: 'draw_canvas', media: { kind: 'draw', mode: 'sketch' } } });
    expect(viewReview(ctx, at(1)).current).toMatchObject({ exercise: { type: 'upload_critique', media: { kind: 'upload', deliverable: (upload.exercise as UploadExercise).deliverable } } });
    const marking = viewReview(ctx, at(2)).current!;
    expect(marking).toMatchObject({ exercise: { media: { kind: 'draw', mode: 'mark', marks_wanted: markExercise.answer.kind === 'mark' ? markExercise.answer.targets.length : 0 } }, media_reveal: null });
    for (const index of [0, 1, 2]) {
      const text = sent(ctx, at(index));
      expect(text).not.toContain('"targets"');
      expect(text).not.toContain((ctx.cards[index]!.exercise as MediaExercise).answer.model_answer_md);
    }
  });

  it('stores a drawing, asks how sure, and sends it to be judged as that exercise', () => {
    const drawing = mediaBotAnswer(sketch.exercise as MediaExercise);
    const answered = go(ctx, at(0), { type: 'respond', response: drawing });
    expect(answered.attempt).toMatchObject({ itemId: sketch.exercise!.id, response: drawing, result: { media: { mode: 'picture' } } });
    expect(answered.grade).toBeUndefined();
    expect(answered.state.entries[0]!.response).toBe('[A drawing: 2 strokes.]');
    const picked = go(ctx, answered.state, { type: 'confidence', value: 70 });
    expect(picked.grade).toMatchObject({ kind: 'review', code: null, exerciseId: sketch.exercise!.id });
    const done = applyReviewGrade(ctx, picked.state, picked.grade!.entryId, graded('partial'));
    const view = viewReview(ctx, done).current!;
    expect(view).toMatchObject({ canRetry: false, given: drawing, result: { answer_md: (sketch.exercise as MediaExercise).answer.model_answer_md }, reteach_md: 'THE EXPLANATION of n1' });
  });

  it('takes the answer in words where the exercise offers it, and refuses it where it does not', () => {
    const words = go(ctx, at(0), { type: 'respond', response: { type: 'draw_canvas', strokes: [], text: 'A triangle with a small square in the right-angled corner.' } });
    expect(words.attempt).toMatchObject({ itemId: sketch.exercise!.id, result: { media: { mode: 'words' } } });
    expect(words.state.entries[0]!.response).toBe('A triangle with a small square in the right-angled corner.');
    const none: ReviewContext = { cards: [{ ...sketch, exercise: { ...(sketch.exercise as DrawExercise), alternative: null } }], seed: 'seed' };
    expect(refusal(none, initialReview(['c1']), { type: 'respond', response: { type: 'draw_canvas', strokes: [], text: 'A triangle.' } })).toMatch(/can’t be answered in words/);
  });

  it('records a skip at once as not measured; the skip is final, so its answer is shown', () => {
    const skipped = go(ctx, at(0), { type: 'respond', response: { type: 'draw_canvas', strokes: [], skipped: true } });
    expect(skipped.grade).toMatchObject({ kind: 'review', exerciseId: sketch.exercise!.id });
    expect(skipped.state.entries[0]).toMatchObject({ confidence: null });
    const done = applyReviewGrade(ctx, skipped.state, skipped.grade!.entryId, graded('ungradable', 'You skipped this one.'));
    expect(viewReview(ctx, done).current).toMatchObject({ canRetry: false, result: { grade: 'ungradable', answer_md: (sketch.exercise as MediaExercise).answer.model_answer_md } });
    expect(refusal(ctx, done, { type: 'retry' })).toBe('There is nothing to try again here.');
  });

  it('keeps the answer and where the marks go on the server while a picture nobody could judge may be given again', () => {
    const answered = go(ctx, at(2), { type: 'respond', response: mediaBotAnswer(markExercise) });
    expect(answered.attempt).toMatchObject({ result: { media: { mode: 'marks' } } });
    const picked = go(ctx, answered.state, { type: 'confidence', value: 70 });
    const unjudged = applyReviewGrade(ctx, picked.state, picked.grade!.entryId, graded('ungradable', 'Your picture could not be read.'));
    expect(viewReview(ctx, unjudged).current).toMatchObject({ canRetry: true, media_reveal: null, explanation_md: null, result: { answer_md: null } });
    expect(sent(ctx, unjudged)).not.toContain(markExercise.answer.model_answer_md);
    // Measured, the marks are shown.
    const again = go(ctx, unjudged, { type: 'retry' });
    const second = go(ctx, again.state, { type: 'respond', response: { type: 'draw_canvas', strokes: markExercise.answer.kind === 'mark' ? markExercise.answer.targets.map((t) => tapOn(t.shape)) : [] } });
    const sure = go(ctx, second.state, { type: 'confidence', value: 90 });
    const done = applyReviewGrade(ctx, sure.state, sure.grade!.entryId, graded('recalled'));
    expect(viewReview(ctx, done).current).toMatchObject({ canRetry: false, media_reveal: { targets: markExercise.answer.kind === 'mark' ? markExercise.answer.targets : [] } });
  });

  it('drops a grade that arrives for an earlier answer once the question has been answered again', () => {
    // A drawing is handed in and two requests to grade it overlap (the page was reopened while it was being judged).
    const first = go(ctx, at(0), { type: 'respond', response: mediaBotAnswer(sketch.exercise as MediaExercise) });
    const picked = go(ctx, first.state, { type: 'confidence', value: 70 });
    const again = go(ctx, picked.state, { type: 'regrade' });
    expect(again.grade!.attemptId).toBe(picked.grade!.attemptId);
    // The first comes back "could not be judged"; the learner tries again.
    const unjudged = applyReviewGrade(ctx, again.state, picked.grade!.entryId, graded('ungradable', 'Your picture could not be read.'), picked.grade!.attemptId);
    const retried = go(ctx, unjudged, { type: 'retry' });
    // The second request for the old answer now comes back. It must not mark the fresh question as answered.
    const late = applyReviewGrade(ctx, retried.state, again.grade!.entryId, graded('ungradable', 'Your picture could not be read.'), again.grade!.attemptId);
    expect(late).toEqual(retried.state);
    expect(viewReview(ctx, late).current).toMatchObject({ phase: 'answer', result: null });
    // Nor may it land on the new answer, or stop that answer's own grade from being recorded.
    const second = go(ctx, late, { type: 'respond', response: mediaBotAnswer(sketch.exercise as MediaExercise) });
    const sure = go(ctx, second.state, { type: 'confidence', value: 90 });
    expect(sure.grade!.attemptId).not.toBe(picked.grade!.attemptId);
    const stale = applyReviewGrade(ctx, sure.state, again.grade!.entryId, graded('ungradable', 'Your picture could not be read.'), again.grade!.attemptId);
    expect(stale).toEqual(sure.state);
    const stray = applyReviewGrade(ctx, sure.state, again.grade!.entryId, { error: 'Grading did not finish.' }, again.grade!.attemptId);
    expect(stray).toEqual(sure.state);
    const done = applyReviewGrade(ctx, sure.state, sure.grade!.entryId, graded('recalled'), sure.grade!.attemptId);
    expect(viewReview(ctx, done).current).toMatchObject({ phase: 'graded', canRetry: false, result: { grade: 'recalled' } });
  });

  it('says before the learner draws when no AI call is left to judge a picture, and only for a picture that needs one', () => {
    const dry: ReviewContext = { ...ctx, noImageCall: true };
    expect(viewReview(dry, at(0)).current!.noImageCall).toBe(true);
    expect(viewReview(dry, at(1)).current!.noImageCall).toBe(true);
    // A place to mark is decided by code.
    expect(viewReview(dry, at(2)).current!.noImageCall).toBeUndefined();
    expect(viewReview(ctx, at(0)).current!.noImageCall).toBeUndefined();
    // Once an answer is in, the note has done its job.
    const answered = go(dry, at(0), { type: 'respond', response: mediaBotAnswer(sketch.exercise as MediaExercise) });
    expect(viewReview(dry, answered.state).current!.noImageCall).toBeUndefined();
  });
});

describe('what a card that asks an exercise is counted as', () => {
  const sound = soundLesson();
  const pictures = pictureLesson();
  const sing = reviewExercise(sound, sameFormItem(sound, 'n1'))!;
  const sketch = reviewExercise(pictures, sameFormItem(pictures, 'n1'))!;
  const upload = reviewExercise(pictures, sameFormItem(pictures, 'n2'))!;
  const mark = pictures.exercises.find((e) => e.type === 'draw_canvas' && e.answer.kind === 'mark')!;

  it('names its form, and whether judging it takes an AI call that is sent a picture', () => {
    expect([sing, mark, sketch, upload].map(reviewFormOf)).toEqual(['sound', 'mark', 'drawing', 'upload']);
    expect([sing, mark, sketch, upload].map(needsImageCall)).toEqual([false, false, true, true]);
  });

  it('is expected to take the exercise’s own estimate, never less than the floor for its form', () => {
    expect(expectedReviewMinutes({ ...sing, est_minutes: 1 })).toBe(FORM_FLOOR_MINUTES.sound);
    expect(expectedReviewMinutes({ ...mark, est_minutes: 0.2 })).toBe(FORM_FLOOR_MINUTES.mark);
    expect(expectedReviewMinutes({ ...sketch, est_minutes: 1 })).toBe(FORM_FLOOR_MINUTES.drawing);
    expect(expectedReviewMinutes({ ...upload, est_minutes: 2 })).toBe(FORM_FLOOR_MINUTES.upload);
    expect(expectedReviewMinutes({ ...upload, est_minutes: 12 })).toBe(12);
    expect(expectedReviewMinutes({ ...upload, est_minutes: 90 })).toBe(20);
    // Every one is longer than the longest a typed recall is counted as when it is well remembered (0.6).
    for (const floor of Object.values(FORM_FLOOR_MINUTES)) expect(floor).toBeGreaterThanOrEqual(1);
  });

  it('files a timed review under the form it was answered in', () => {
    expect(reviewFormOfAnswer('free_recall', null)).toBe('prompt');
    expect(reviewFormOfAnswer('worked_problem', null)).toBe('variant_template');
    expect(reviewFormOfAnswer('music_theory', null)).toBe('variant_template');
    expect(reviewFormOfAnswer('sing_pitch', null)).toBe('sound');
    expect(reviewFormOfAnswer('dictation', null)).toBe('sound');
    expect(reviewFormOfAnswer('draw_canvas', 'marks')).toBe('mark');
    expect(reviewFormOfAnswer('draw_canvas', 'picture')).toBe('drawing');
    expect(reviewFormOfAnswer('upload_critique', 'picture')).toBe('upload');
    expect(reviewFormOfAnswer(null, null)).toBeNull();
    // A picture question answered in words, or left blank, says nothing about how long the picture takes:
    // a few quick answers in words to a marking question must not become "how long a drawing takes".
    for (const mode of ['words', 'blank', 'skipped', null]) {
      expect(reviewFormOfAnswer('draw_canvas', mode)).toBeNull();
      expect(reviewFormOfAnswer('upload_critique', mode)).toBeNull();
    }
  });
});

describe('planning a sitting that holds sound and picture cards', () => {
  const NOW = Date.UTC(2026, 10, 2, 9);
  const DAY = 86_400_000;
  const due = (id: string, over: Partial<PlanCard> = {}): PlanCard => {
    const booked = firstSchedule(NOW - 4 * DAY, 'good');
    return { id, skillId: 's1', nodeKey: `n${id.slice(1)}`, card: booked.card, dueAt: booked.dueAt, ...over };
  };

  it('counts a card at its expected length until the learner’s own pace is known', () => {
    const typed = planReviews([due('c1')], NOW, { cap: 5, lastActiveAt: NOW });
    const drawing = planReviews([due('c1', { expectedMinutes: 3 })], NOW, { cap: 5, lastActiveAt: NOW });
    const measured = planReviews([due('c1', { expectedMinutes: 3, measuredMinutes: 2.2 })], NOW, { cap: 5, lastActiveAt: NOW });
    expect(typed.minutes).toBeLessThanOrEqual(2);
    expect(drawing.minutes).toBe(3);
    expect(measured.minutes).toBe(2.2);
    // Three typed cards and an upload: the plan's minutes are the sum of what each really takes.
    const mixed = planReviews([due('c1'), due('c2'), due('c3'), due('c4', { expectedMinutes: 5 })], NOW, { cap: 5, lastActiveAt: NOW });
    expect(mixed.minutes).toBeCloseTo(typed.minutes * 3 + 5, 5);
  });

  it('plans a picture card only while an AI call is left to judge it, and says when one was held back', () => {
    const cards = [due('c1'), due('c2', { imageCall: true, expectedMinutes: 3 }), due('c3', { imageCall: true, expectedMinutes: 3 })];
    const free = planReviews(cards, NOW, { cap: 5, lastActiveAt: NOW });
    expect(free.cardIds.sort()).toEqual(['c1', 'c2', 'c3']);
    expect(free.heldForCalls).toBe(false);
    const one = planReviews(cards, NOW, { cap: 5, lastActiveAt: NOW, imageCalls: 1 });
    expect(one.cardIds).toHaveLength(2);
    expect(one.cardIds).toContain('c1');
    expect(one).toMatchObject({ heldForCalls: true, more: false });
    const none = planReviews(cards, NOW, { cap: 5, lastActiveAt: NOW, imageCalls: 0 });
    expect(none).toMatchObject({ cardIds: ['c1'], heldForCalls: true, more: false });
    expect(none.minutes).toBeLessThanOrEqual(2);
    // A typed card is never held back by the picture allowance.
    expect(planReviews([due('c1'), due('c4')], NOW, { cap: 5, lastActiveAt: NOW, imageCalls: 0 })).toMatchObject({ heldForCalls: false });
  });
});

describe('what the tutor is told beside a sound or picture card', () => {
  const sound = soundLesson();
  const pictures = pictureLesson();
  const speak = lessonCard('c1', sound, 'n4');
  const sing = lessonCard('c2', sound, 'n1');
  const rhythm = lessonCard('c3', sound, 'n2');
  const sketch = lessonCard('c4', pictures, 'n1');
  const upload = lessonCard('c5', pictures, 'n2');
  const node = { key: 'n4', title: 'Saying a phrase', kind: 'concept' as const, claim: 'THE CLAIM about saying things aloud' };
  const input = (ctx: ReviewContext, state: ReviewState, cardInfo: ReviewCardInfo) => ({ item: viewReview(ctx, state).current!, card: cardInfo, variant: null, node, scope: { in_scope: [], out_of_scope: [] }, minutesElapsed: 1 });

  it('puts the question in words: how it is answered and what the page shows, never what is to be recalled', () => {
    expect(questionInWords(speak.exercise!)).toContain('said from memory');
    expect(questionInWords(speak.exercise!)).not.toContain(PHRASE);
    const singing = questionInWords(sing.exercise!);
    expect(singing).toContain('singing or humming into the microphone');
    expect(singing).not.toMatch(/\bC4\b/);
    // A rhythm is on the page to be read, so it is described.
    expect(questionInWords(rhythm.exercise!)).toMatch(/tapping or clapping the rhythm shown on the page[\s\S]*On the page: /);
    expect(questionInWords(sketch.exercise!)).toContain('drawing on a canvas');
    expect(questionInWords(upload.exercise!)).toContain((upload.exercise as UploadExercise).deliverable);
    const marking = pictures.exercises.find((e): e is DrawExercise => e.type === 'draw_canvas' && e.answer.kind === 'mark')!;
    expect(questionInWords(marking)).toMatch(/marking one place on a picture[\s\S]*The picture to draw on shows: /);
  });

  it('gives the tutor that question, the exercise’s type, and no key, while the card is unanswered', () => {
    const ctx: ReviewContext = { cards: [speak], seed: 'seed' };
    const told = reviewTutorContext(input(ctx, initialReview(['c1']), speak), null) as { exercise_state: Record<string, unknown> };
    expect(told.exercise_state).toMatchObject({ type: 'speak_phrase', assistance: 'after_grading', prompt_md: questionInWords(speak.exercise!) });
    const text = JSON.stringify(told);
    expect(text).not.toContain(PHRASE);
    expect(text).not.toContain('THE CLAIM');
    // The last line of defense knows what must not be said.
    const rules = reviewLeakRules(input(ctx, initialReview(['c1']), speak))!;
    expect(rules.keys).toContain(PHRASE);
    expect(rules.ideas).toContain((speak.exercise as LessonExercise).explanation_md);
    expect(reviewLeakRules(input({ cards: [sing], seed: 'seed' }, initialReview(['c2']), sing))!.keys).toContain('C4');
  });

  it('stays closed while an answer that could not be measured may be given again, and opens once one is measured', () => {
    const ctx: ReviewContext = { cards: [speak], seed: 'seed' };
    const later = go(ctx, initialReview(['c1']), { type: 'respond', response: { ...fakeAudioResponse(speak.exercise as AudioExercise), postponed: { need: null, reason: '' } } });
    const unmeasured = applyReviewGrade(ctx, later.state, later.grade!.entryId, graded('ungradable', 'Left for later.'));
    expect(reviewAssistance(viewReview(ctx, unmeasured).current!)).toBe('after_grading');
    const closed = JSON.stringify(reviewTutorContext(input(ctx, unmeasured, speak), null));
    expect(closed).not.toContain(PHRASE);
    expect(closed).not.toContain('THE CLAIM');
    expect(closed).not.toContain('THE EXPLANATION');
    expect(reviewLeakRules(input(ctx, unmeasured, speak))).not.toBeNull();

    const again = go(ctx, unmeasured, { type: 'retry' });
    const said = go(ctx, again.state, { type: 'respond', response: fakeAudioResponse(speak.exercise as AudioExercise) });
    const picked = go(ctx, said.state, { type: 'confidence', value: 70 });
    const done = applyReviewGrade(ctx, picked.state, picked.grade!.entryId, graded('recalled'));
    expect(reviewAssistance(viewReview(ctx, done).current!)).toBe('open');
    const open = reviewTutorContext(input(ctx, done, speak), null) as { exercise_state: Record<string, unknown> };
    expect(open.exercise_state).toMatchObject({ type: 'speak_phrase', answer_key_md: PHRASE, learner_answer: PHRASE, last_grade: 'recalled' });
    expect(reviewLeakRules(input(ctx, done, speak))).toBeNull();
  });

  it('is told a drawing or a sung answer in a few words, never the strokes, the picture or the readings', () => {
    const ctx: ReviewContext = { cards: [sketch, sing], seed: 'seed' };
    const drawn = go(ctx, initialReview(['c4', 'c2']), { type: 'respond', response: mediaBotAnswer(sketch.exercise as MediaExercise) });
    const picked = go(ctx, drawn.state, { type: 'confidence', value: 70 });
    const judged = applyReviewGrade(ctx, picked.state, picked.grade!.entryId, graded('recalled'));
    const about = JSON.stringify(reviewTutorContext(input(ctx, judged, sketch), null));
    expect(about).toContain('[A drawing: 2 strokes.]');
    expect(about).not.toContain('"strokes"');
    expect(about).not.toContain('"points"');

    const next = go(ctx, judged, { type: 'continue' });
    const sung = go(ctx, next.state, { type: 'respond', response: fakeAudioResponse(sing.exercise as AudioExercise) });
    const sure = go(ctx, sung.state, { type: 'confidence', value: 70 });
    const heard = applyReviewGrade(ctx, sure.state, sure.grade!.entryId, graded('recalled'));
    const told = JSON.stringify(reviewTutorContext(input(ctx, heard, sing), null));
    expect(told).toMatch(/\[sung: \d+ pitch readings over \d+ ms\]/);
    expect(told).not.toContain('"frames"');
  });
});
