// A character written from memory in a review and in placement, through the real routes on the Demo
// handwriting course: which cards ask it, what the browser is sent before an answer is graded, who
// grades it (code, with no AI call), what a skip and missing stroke data mean, and what the tutor
// beside the card is told. Every expectation about a stroke is read from the installed stroke data.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  doingOf,
  fakeStrokeResponse,
  isStrokeExercise,
  placementItems,
  SKIPPED_STROKES,
  strokeAnswerText,
  strokeDataForExercises,
  UNGRADABLE_STROKES,
  useStrokeDataRoots,
  writeChar,
  type LessonOutput,
  type LessonPlayDto,
  type PlacementDto,
  type ReviewPlayDto,
  type SkillDetailDto,
  type StrokeExercise,
  type TodayDto,
} from '@pace/core';
import { and, attempts, engineConfig, eq, nodes, placementSessions, receipts, reviewCards, reviewLogs } from '@pace/db';
import { botAction } from '../../../packages/core/src/testing';
import { charOf, chosen, DAY, drawn, FULL, longStroke, makeStrokeBench, rightPicks, secretsOf, type CardRow, type StrokeBench } from './strokeTesting';

let b: StrokeBench;
beforeEach(async () => {
  b = await makeStrokeBench();
});
afterEach(() => {
  useStrokeDataRoots(null);
  b.close();
});

const db = () => b.services.db;
const item = (dto: ReviewPlayDto) => dto.view.current!;
const today = async (): Promise<TodayDto> => (await b.call('/api/today?mode=deep&minutes=60')).json();
const reviewReceipts = (card: CardRow) => db().select().from(receipts).where(and(eq(receipts.skillId, card.skillId), eq(receipts.nodeKey, card.nodeKey), eq(receipts.kind, 'review'))).all();
const logsOf = (card: CardRow) => db().select().from(reviewLogs).where(eq(reviewLogs.cardId, card.id)).all();
const stateOf = (card: CardRow) => db().select().from(nodes).where(and(eq(nodes.skillId, card.skillId), eq(nodes.nodeKey, card.nodeKey))).get()!.state;
const cardById = (id: string): CardRow => db().select().from(reviewCards).where(eq(reviewCards.id, id)).get()!;
/** Leaves only the card of one idea, so a sitting holds just the question under test. */
function keepOnly(nodeKey: string): CardRow {
  for (const c of b.cards()) if (c.nodeKey !== nodeKey) db().delete(reviewCards).where(eq(reviewCards.id, c.id)).run();
  return b.cards()[0]!;
}
/** The first lesson of the Demo handwriting course, taken: two ideas, each checked by a character written from memory. */
async function learned(): Promise<{ skill: SkillDetailDto; body: LessonOutput; check: StrokeExercise; card: CardRow }> {
  const skill = await b.course();
  const body = await b.take(skill.id, skill.lessons[0]!.id);
  const verify = body.segments.flatMap((s) => (s.kind === 'verify' && s.node_id === 'n1' ? s.exercise_ids : []));
  const check = body.exercises.find((e): e is StrokeExercise => isStrokeExercise(e) && verify.includes(e.id))!;
  b.advance(3);
  return { skill, body, check, card: keepOnly('n1') };
}
/** Finishes the sitting on screen and moves the clock to when the card is next due. */
async function next(dto: ReviewPlayDto, card: CardRow): Promise<void> {
  dto = await b.acted(dto.id, { type: 'continue' });
  expect(dto.view.completed).toBe(true);
  b.advance(Math.max(0, (cardById(card.id).dueAt - b.services.now()) / DAY) + 0.01);
}

describe('a review card that asks for a character', () => {
  it('asks it in two reviews of three, sends nothing of it early, and is graded by code with no AI call', async () => {
    const { check, card } = await learned();
    // Planned at its own length: the lesson's estimate for the check, never below a minute.
    expect((await today()).reviews).toMatchObject({ count: 1, minutes: Math.max(1, Math.ceil(check.est_minutes)), heldForCalls: false });
    const asked: string[] = [];
    for (let round = 0; round < 4; round++) {
      b.sent.length = 0;
      let dto = await b.startReview();
      const form = item(dto).exercise?.stroke ? 'stroke' : item(dto).input;
      asked.push(form);
      if (form !== 'stroke') {
        await next(await b.answer(dto), card);
        continue;
      }
      expect(item(dto)).toMatchObject({ input: 'exercise', phase: 'answer', exercise: { id: check.id, type: 'handwriting_stroke', stroke: { check: 'memory', choosing: false, available: true, guide: 'none', count: 1, characters: [{ data: null, candidates: null }] } } });
      const before = { calls: b.calls(), requests: b.mock.requests.length, due: cardById(card.id).dueAt, logs: logsOf(card).length };
      dto = await b.acted(dto.id, { type: 'respond', response: fakeStrokeResponse(check) }, 31_000);
      expect(item(dto)).toMatchObject({ phase: 'confidence', result: null });
      // Up to here nothing of the character has left the server: not at the start, not with the answer stored.
      for (const body of b.sent) for (const secret of secretsOf(check)) expect(body, secret).not.toContain(secret);
      dto = await b.acted(dto.id, { type: 'confidence', value: 90 });
      expect(item(dto)).toMatchObject({ phase: 'graded', result: { grade: 'recalled', answer_md: strokeAnswerText(check, strokeDataForExercises([check])) } });
      // Now the character is shown as its data has it.
      expect(item(dto).stroke_reveal!.characters[0]!.data.strokes).toHaveLength(charOf(check).strokes.length);
      // Code decided it: not one AI call, of any kind.
      expect(b.calls()).toBe(before.calls);
      expect(b.mock.requests.length).toBe(before.requests);
      // A review receipt on the idea, filed under the exercise, which moved the card and logged the time taken.
      const receipt = reviewReceipts(card).at(-1)!;
      expect(receipt).toMatchObject({ kind: 'review', graderIdentity: 'code', itemId: check.id, grade: 'recalled' });
      expect(receipt.rating).not.toBeNull();
      expect(receipt.production).toMatch(/^\[Handwriting: \d+ strokes? drawn\.\]$/);
      expect(cardById(card.id).dueAt).toBeGreaterThan(before.due);
      expect(logsOf(card)).toHaveLength(before.logs + 1);
      expect(logsOf(card).at(-1)!.measuredMs).toBe(31_000);
      await next(dto, card);
    }
    expect(asked).toEqual(['stroke', 'stroke', 'text', 'stroke']);
  });

  it('leaves the card alone after a skip, and asks the typed question at the next sitting', async () => {
    const { check, card } = await learned();
    const before = { card: JSON.stringify(cardById(card.id)), state: stateOf(card), calls: b.calls() };
    let dto = await b.startReview();
    dto = await b.acted(dto.id, { type: 'respond', response: { type: 'handwriting_stroke', characters: [], skipped: true } });
    // No "how sure" pick: there is nothing to be sure of. The skip is final and shows how the character is written.
    expect(item(dto)).toMatchObject({ phase: 'graded', canRetry: false, result: { grade: 'ungradable', ungradableReason: SKIPPED_STROKES, nextDueAt: null } });
    expect(item(dto).stroke_reveal).not.toBeNull();
    expect((await b.act(dto.id, { type: 'retry' })).status).toBe(409);
    expect((await b.act(dto.id, { type: 'alternative' })).status).toBe(409);
    // Not measured: a receipt with no rating, no review log, the card row and the idea's state exactly as they were.
    expect(reviewReceipts(card).map((r) => [r.itemId, r.grade, r.rating, r.graderIdentity])).toEqual([[check.id, 'ungradable', null, 'code']]);
    expect(JSON.stringify(cardById(card.id))).toBe(before.card);
    expect(logsOf(card)).toHaveLength(0);
    expect(stateOf(card)).toBe(before.state);
    expect(b.calls()).toBe(before.calls);
    // The card is still due. This time it asks its typed question, so nobody is stuck behind a question they can't answer.
    dto = await b.acted(dto.id, { type: 'continue' });
    expect(dto.view.completed).toBe(true);
    dto = await b.startReview();
    expect(item(dto)).toMatchObject({ input: 'text', phase: 'answer' });
    expect(item(dto).exercise).toBeUndefined();
    dto = await b.answer(dto);
    expect(cardById(card.id).reviewsDone).toBe(1);
  });

  it('lets a learner who cannot draw choose each stroke, and works the result out itself from what was sent', async () => {
    const { check, card } = await learned();
    const c = charOf(check);
    let dto = await b.startReview();
    // Choices are not an answer until the list has been asked for: it was never sent.
    expect((await b.act(dto.id, { type: 'respond', response: chosen(rightPicks(check, dto.id)) })).status).toBe(409);
    b.sent.length = 0;
    dto = await b.acted(dto.id, { type: 'alternative' });
    const candidates = item(dto).exercise!.stroke!.characters[0]!.candidates!;
    expect(item(dto).exercise!.stroke).toMatchObject({ choosing: true, check: 'memory' });
    expect(candidates).toHaveLength(c.strokes.length);
    // The list shows each stroke's shape. It never says which comes first or which way one is drawn.
    for (const body of b.sent) for (const secret of ['"index"', '"forward"', '"median"']) expect(body, secret).not.toContain(secret);
    // The shape has been shown, so a drawn answer is no longer taken.
    expect((await b.act(dto.id, { type: 'respond', response: fakeStrokeResponse(check) })).status).toBe(409);

    // One stroke is said to be drawn the wrong way around. The browser also claims the answer is right: that is not kept.
    const picks = rightPicks(check, dto.id).map((p, i) => (i === longStroke(c) ? { ...p, way: p.way === 'a' ? ('b' as const) : ('a' as const) } : p));
    const claimed = { ...chosen(picks), verdict: 'recalled', correct: true, characters: [{ strokes: [], picks, findings: picks.map(() => 'right') }] };
    const calls = b.calls();
    dto = await b.acted(dto.id, { type: 'respond', response: claimed as never });
    dto = await b.acted(dto.id, { type: 'confidence', value: 50 });
    expect(item(dto).phase).toBe('graded');
    expect(item(dto).result!.grade).not.toBe('recalled');
    expect(b.calls()).toBe(calls);
    const stored = db().select().from(attempts).where(eq(attempts.itemId, check.id)).all().find((a) => a.context === 'review')!;
    expect(JSON.stringify(stored.response)).not.toContain('verdict');
    expect(JSON.stringify(stored.response)).not.toContain('findings');
    // The seed the list was shuffled with is kept beside the answer, so the grader reads the same strokes back.
    expect(stored.result).toMatchObject({ strokeSeed: dto.id, stroke: { mode: 'choose' } });
    const receipt = reviewReceipts(card).at(-1)!;
    expect(receipt).toMatchObject({ graderIdentity: 'code', grade: item(dto).result!.grade });
    expect(receipt.production).toContain('answered by choosing each stroke in turn');
    expect(receipt.rubricNotes).toContain('from the strokes the learner chose in turn');
  });

  it('keeps a card answered by choosing once its strokes were shown, even after the sitting is ended and a new one started', async () => {
    const { check, card } = await learned();
    let dto = await b.startReview();
    dto = await b.acted(dto.id, { type: 'alternative' });
    expect(item(dto).exercise!.stroke!.choosing).toBe(true);
    // The sitting is ended with the list on screen and no answer given. The card is still due.
    expect((await b.post(`/api/reviews/${dto.id}/end`)).status).toBe(200);
    expect(cardById(card.id).reviewsDone).toBe(0);
    const again = await b.startReview();
    expect(again.id).not.toBe(dto.id);
    // The shape has been seen: the new sitting starts with the list, and a drawn answer is not taken.
    expect(item(again)).toMatchObject({ phase: 'answer', exercise: { id: check.id, stroke: { choosing: true } } });
    expect((await b.act(again.id, { type: 'respond', response: fakeStrokeResponse(check) })).status).toBe(409);
    // The list is shuffled afresh, and the right choices are read back with the new sitting's seed.
    let done = await b.acted(again.id, { type: 'respond', response: chosen(rightPicks(check, again.id)) });
    done = await b.acted(done.id, { type: 'confidence', value: 70 });
    expect(item(done).result).toMatchObject({ grade: 'recalled' });
    // Answered: the next time the card comes round it starts with the square again.
    await next(done, card);
    const later = await b.startReview();
    expect(item(later).exercise?.stroke?.choosing).toBe(false);
  });

  it('finds a stroke drawn the wrong way around whatever the browser says about it', async () => {
    const { check, card } = await learned();
    const c = charOf(check);
    let dto = await b.startReview();
    const response = { ...drawn(writeChar(c, { backwards: longStroke(c) })), grade: 'recalled', score: 1 };
    dto = await b.acted(dto.id, { type: 'respond', response: response as never });
    dto = await b.acted(dto.id, { type: 'confidence', value: 90 });
    expect(item(dto).result!.grade).not.toBe('recalled');
    expect(item(dto).stroke_reveal!.detail.join(' ')).toContain('drawn the wrong way around');
    const stored = db().select().from(attempts).where(eq(attempts.itemId, check.id)).all().find((a) => a.context === 'review')!;
    expect(stored.response).not.toHaveProperty('grade');
    expect(reviewReceipts(card).at(-1)).toMatchObject({ graderIdentity: 'code', grade: item(dto).result!.grade });
  });

  it('is never held back by the daily limit on AI calls', async () => {
    const { card } = await learned();
    const used = b.services.budget.usageToday().calls;
    db().update(engineConfig).set({ dailyCallCap: used }).where(eq(engineConfig.id, 'default')).run();
    expect(b.services.budget.check(1).ok).toBe(false);
    expect((await today()).reviews).toMatchObject({ count: 1, heldForCalls: false });
    let dto = await b.startReview();
    expect(item(dto).noImageCall).toBeUndefined();
    dto = await b.answer(dto);
    expect(item(dto).result).toMatchObject({ grade: 'recalled' });
    expect(cardById(card.id).reviewsDone).toBe(1);
  });

  it('asks the typed question when the stroke data is not installed, and never counts an answer it could not check', async () => {
    const { check, card } = await learned();
    // No stroke data when the sitting is planned: the form is not offered at all.
    useStrokeDataRoots({});
    let dto = await b.startReview();
    expect(item(dto).input).toBe('text');
    expect(item(dto).exercise).toBeUndefined();
    await b.acted(dto.id, { type: 'answer', text: FULL });
    await b.acted(dto.id, { type: 'confidence', value: 70 });
    await next(await (await b.call(`/api/reviews/${dto.id}`)).json(), card);

    // The data goes missing after a sitting has fixed the question: nothing can be checked, and nothing is shown.
    useStrokeDataRoots(null);
    const written = fakeStrokeResponse(check);
    dto = await b.startReview();
    expect(item(dto).exercise?.stroke?.available).toBe(true);
    useStrokeDataRoots({});
    dto = await (await b.call(`/api/reviews/${dto.id}`)).json();
    expect(item(dto).exercise!.stroke!.available).toBe(false);
    const row = JSON.stringify(cardById(card.id));
    b.sent.length = 0;
    dto = await b.acted(dto.id, { type: 'respond', response: written });
    expect(item(dto)).toMatchObject({ phase: 'graded', canRetry: true, stroke_reveal: null, explanation_md: null, result: { grade: 'ungradable', ungradableReason: UNGRADABLE_STROKES.noData, answer_md: null } });
    expect(JSON.stringify(cardById(card.id))).toBe(row);
    // The data is back: the same question is answered again and counts.
    useStrokeDataRoots(null);
    dto = await b.acted(dto.id, { type: 'retry' });
    for (const body of b.sent) for (const secret of secretsOf(check)) expect(body, secret).not.toContain(secret);
    dto = await b.answer(dto);
    expect(item(dto).result).toMatchObject({ grade: 'recalled' });
    expect(reviewReceipts(card).map((r) => r.grade)).toEqual(['recalled', 'ungradable', 'recalled']);
  });

  it('tells the tutor the question in words, never the strokes, and nothing of the character before the card is graded', async () => {
    const { check } = await learned();
    let dto = await b.startReview();
    const tell = async (text: string): Promise<any> => {
      const res = await b.post(`/api/reviews/${dto.id}/tutor`, { text });
      expect(res.status).toBe(200);
      await res.text();
      return JSON.parse(b.mock.chatMessages.at(-1)!);
    };
    const told = (): string => b.mock.chatMessages.join('\n');
    const closed = await tell('Which stroke comes first?');
    expect(closed.exercise_state).toMatchObject({ type: 'handwriting_stroke', assistance: 'after_grading' });
    expect(closed.exercise_state.prompt_md).toContain(check.prompt_md);
    expect(closed.exercise_state.prompt_md).toContain('stroke by stroke');
    for (const secret of [...secretsOf(check), '"points"']) expect(told(), secret).not.toContain(secret);

    // Answered and waiting for the "how sure" pick: still closed, still nothing.
    dto = await b.acted(dto.id, { type: 'respond', response: fakeStrokeResponse(check) });
    expect((await tell('Was that right?')).exercise_state.assistance).toBe('after_grading');
    for (const secret of [...secretsOf(check), '"points"']) expect(told(), secret).not.toContain(secret);

    // Graded: the tutor may explain. It is told the answer in words and the key in words from the stroke data, never a point that was drawn.
    dto = await b.acted(dto.id, { type: 'confidence', value: 70 });
    const open = await tell('Why that order?');
    expect(open.exercise_state).toMatchObject({ assistance: 'open', last_grade: 'recalled', answer_key_md: strokeAnswerText(check, strokeDataForExercises([check])) });
    expect(open.exercise_state.learner_answer).toMatch(/^\[Handwriting: \d+ strokes? drawn\.\]$/);
    expect(b.mock.chatMessages.at(-1)).not.toContain('"points"');
  });
});

// ---- Placement ----

const placement = async (id: string): Promise<PlacementDto> => (await b.call(`/api/skills/${id}/placement`)).json();
const session = (skillId: string) => db().select().from(placementSessions).where(eq(placementSessions.skillId, skillId)).get()!;
const stored = (skillId: string) => placementItems(db(), session(skillId));
const doingFor = (skillId: string, exerciseId: string): StrokeExercise => stored(skillId).map(doingOf).find((d) => d?.id === exerciseId) as StrokeExercise;
const itemsInputs = () => b.mock.requests.filter((r) => r.taskId === 'placement.items').map((r) => JSON.parse(r.inputJson));
/** The Demo handwriting course at its placement, with the checklist handed in and the questions written. No device is named. */
async function placing(title?: string): Promise<{ skill: SkillDetailDto; p: PlacementDto }> {
  const skill = await b.course({ placement: true, title });
  const first = await placement(skill.id);
  const ratings = Object.fromEntries(first.checklist.filter((l) => l.levelKey === 'L1').flatMap((l) => l.statements.map((s) => [s.id, 'yes'])));
  expect((await b.post(`/api/skills/${skill.id}/placement/ratings`, { ratings })).status).toBe(200);
  await b.services.jobs.idle();
  return { skill, p: await placement(skill.id) };
}
const writing = (p: PlacementDto): boolean => !!p.question?.exercise.stroke;
async function give(id: string, p: PlacementDto, body: Record<string, unknown>, status = 200): Promise<PlacementDto> {
  const res = await b.post(`/api/skills/${id}/placement/answer`, { itemId: p.question!.exercise.id, ...body });
  expect(res.status, JSON.stringify(p.question).slice(0, 200)).toBe(status);
  return status === 200 ? res.json() : p;
}
/** A right answer to a typed Demo placement question. */
const typedRight = (p: PlacementDto): Record<string, unknown> => ({ response: p.question!.exercise.type === 'short_answer' ? { type: 'short_answer', text: 'ready' } : { type: 'free_recall', text: FULL } });
/** Answers typed questions rightly until a character is asked for (or the walk ends). */
async function untilWriting(id: string, p: PlacementDto): Promise<PlacementDto> {
  for (let i = 0; i < 20 && p.status === 'walking' && p.question && !writing(p); i++) p = await give(id, p, typedRight(p));
  expect(writing(p), 'a question answered by writing a character').toBe(true);
  return p;
}
/** Walks to the end. `how` answers each question that asks for a character; every typed question is answered rightly. */
async function walk(id: string, p: PlacementDto, how: (e: StrokeExercise) => Record<string, unknown>): Promise<PlacementDto> {
  for (let i = 0; i < 60 && p.status === 'walking' && p.question; i++) p = await give(id, p, writing(p) ? how(doingFor(id, p.question.exercise.id)) : typedRight(p));
  await b.services.jobs.idle();
  return placement(id);
}
const SKIP = { response: { type: 'handwriting_stroke', characters: [], skipped: true } };

describe('the Demo course and a lesson, where this part touched them', () => {
  it('maps a Demo course whose name mentions both music and handwriting: it is taught as music, with no characters', async () => {
    const skill = await b.course({ title: 'Music calligraphy' });
    expect(skill.lessons.length).toBeGreaterThan(0);
    const rows = db().select().from(nodes).where(eq(nodes.skillId, skill.id)).all();
    expect(rows.length).toBeGreaterThan(0);
    for (const n of rows) {
      expect(n.exerciseTypes ?? []).not.toContain('handwriting_stroke');
      expect((n.transferItem as { type?: string } | null)?.type).not.toBe('handwriting_stroke');
    }
  });

  it('keeps a lesson check answered by choosing after an answer that could not be read is tried again', async () => {
    const skill = await b.course();
    const lessonId = skill.lessons[0]!.id;
    const body = b.bodyOf(lessonId);
    let dto: LessonPlayDto = await (await b.post(`/api/lessons/${lessonId}/start`)).json();
    const step = () => dto.view!.steps.at(-1)!;
    const onCheck = () => step().type === 'verify' && !!(step() as { exercise: { stroke?: unknown } }).exercise.stroke;
    for (let i = 0; i < 400 && !onCheck(); i++) dto = await (await b.post(`/api/lessons/${lessonId}/act`, { action: botAction(step(), body) })).json();
    expect(onCheck()).toBe(true);
    const act = async (action: Record<string, unknown>): Promise<LessonPlayDto> => {
      const res = await b.post(`/api/lessons/${lessonId}/act`, { action });
      expect(res.status, JSON.stringify(action).slice(0, 80)).toBe(200);
      return res.json();
    };
    dto = await act({ type: 'alternative' });
    // Choices for more characters than the question asks for can't be read: not measured, and it may be tried again.
    dto = await act({ type: 'answer', response: { type: 'handwriting_stroke', characters: [{ strokes: [], picks: [{ key: 's1', way: 'a' }] }, { strokes: [], picks: [{ key: 's1', way: 'a' }] }] } });
    expect(step()).toMatchObject({ phase: 'graded', canRetry: true, result: { grade: 'ungradable' } });
    dto = await act({ type: 'retry' });
    // The list has been shown, so the square does not come back.
    expect((step() as { exercise: { stroke: { choosing: boolean } } }).exercise.stroke.choosing).toBe(true);
    const exercise = body.exercises.find((x) => x.id === (step() as { exercise: { id: string } }).exercise.id) as StrokeExercise;
    expect((await b.post(`/api/lessons/${lessonId}/act`, { action: { type: 'answer', response: fakeStrokeResponse(exercise) } })).status).toBe(409);
  });
});

describe('a placement question answered by writing a character', () => {
  it('is offered to the writer for a handwriting course whatever the device, and stored only on the strand about writing', async () => {
    const { skill } = await placing();
    for (const input of itemsInputs()) {
      // No device was named: nothing by sound, but a character needs only a pointer or the keyboard.
      expect(input.doing_catalog.types).toEqual(['draw_canvas', 'handwriting_stroke']);
      expect(input.doing_catalog.stroke_catalog).toHaveLength(1);
      expect(input.doing_catalog.stroke_catalog[0].scripts.map((s: { script: string }) => s.script)).toEqual(['zh', 'ja']);
      expect(input.doing_catalog.stroke_catalog[0].examples[0]).not.toHaveProperty('answer');
    }
    const items = stored(skill.id);
    expect(items.filter((i) => i.doing).map((i) => i.target_id.split(':')[1])).toEqual(items.filter((i) => i.doing).map(() => 'terms'));
    expect(items.some((i) => i.doing)).toBe(true);
    for (const i of items.filter((x) => x.doing)) {
      expect(i.doing).toMatchObject({ type: 'handwriting_stroke', guide: 'none', rubric: [], hints: [] });
      expect(i.doing).not.toHaveProperty('answer');
      expect(charOf(i.doing as StrokeExercise)).not.toBeNull();
    }
    // The blind key check was asked only the typed questions: a character has no key to check.
    for (const r of b.mock.requests.filter((x) => x.taskId === 'content.verify')) {
      const solve = JSON.parse(r.inputJson);
      for (const s of solve.solve_items) expect(s.type).not.toBe('handwriting_stroke');
      expect(solve.solve_items.map((s: { item_id: string }) => s.item_id).every((id: string) => !items.some((i) => i.doing?.id === id))).toBe(true);
    }
  });

  it('takes a written answer as evidence, graded by code with no AI call and nothing of the character sent', async () => {
    const { skill, p: first } = await placing();
    b.sent.length = 0;
    let p = await untilWriting(skill.id, first);
    const e = doingFor(skill.id, p.question!.exercise.id);
    expect(p.question!.exercise).toMatchObject({ type: 'handwriting_stroke', stroke: { check: 'memory', choosing: false, available: true, guide: 'none', characters: [{ data: null, candidates: null }] } });
    expect(p.question!.standsInFor).toBeNull();
    const number = p.question!.number;
    // The strokes are never offered as a list in placement, so choices are not an answer here.
    await give(skill.id, p, { response: chosen(rightPicks(e, session(skill.id).id)) }, 400);
    const requests = b.mock.requests.length;
    p = await give(skill.id, p, { response: fakeStrokeResponse(e) });
    expect(b.mock.requests.length).toBe(requests);
    const answer = session(skill.id).answers.at(-1)!;
    expect(answer).toMatchObject({ itemId: e.id, outcome: 'shown' });
    expect(db().select().from(receipts).where(eq(receipts.id, answer.receiptId!)).get()).toMatchObject({ kind: 'pretest', graderIdentity: 'code', grade: 'recalled', itemId: e.id });
    // The walk moved on, and nothing of the character went to the browser at any point.
    expect(p.question?.number ?? number + 1).toBe(number + 1);
    for (const body of b.sent) for (const secret of [...secretsOf(e), '"candidates":[']) expect(body, secret).not.toContain(secret);
    // Nothing else comes of a placement answer: no idea is started and no review is booked.
    expect(b.cards()).toHaveLength(0);
  });

  it('treats a skip as no evidence: the same cell is then asked in writing, and the level is the same either way', async () => {
    const { skill, p: first } = await placing();
    let p = await untilWriting(skill.id, first);
    const e = doingFor(skill.id, p.question!.exercise.id);
    const { number, strandLabel, levelName } = p.question!;
    p = await give(skill.id, p, SKIP);
    expect(session(skill.id).answers.at(-1)).toMatchObject({ itemId: e.id, outcome: 'unmeasured' });
    // Same cell, same question number, now in writing, with the reason and nothing about how an answer did.
    expect(p.question).toMatchObject({ number, strandLabel, levelName, standsInFor: { form: 'writing', reason: SKIPPED_STROKES } });
    expect(p.question!.exercise.stroke).toBeUndefined();
    // A late answer to the character is refused.
    expect((await b.post(`/api/skills/${skill.id}/placement/answer`, { itemId: e.id, response: fakeStrokeResponse(e) })).status).toBe(409);
    const skipped = await walk(skill.id, p, () => SKIP);
    expect(skipped.status).toBe('done');

    // Another learner writes every character. Both are placed the same: a character not written never lowers a level.
    b.close();
    b = await makeStrokeBench();
    const again = await placing();
    const wrote = await walk(again.skill.id, again.p, (x) => ({ response: fakeStrokeResponse(x) }));
    expect(wrote.result!.startLevelKey).toBe(skipped.result!.startLevelKey);
    expect(wrote.result!.strands).toEqual(skipped.result!.strands);
  });

  it('counts "I don’t know" as a miss and stroke data that has gone as nothing at all', async () => {
    const { skill, p: first } = await placing();
    let p = await untilWriting(skill.id, first);
    const e = doingFor(skill.id, p.question!.exercise.id);
    // The data goes missing after the question was written: the answer can't be checked, so it is no evidence.
    const written = fakeStrokeResponse(e);
    useStrokeDataRoots({});
    expect((await placement(skill.id)).question!.exercise.stroke!.available).toBe(false);
    p = await give(skill.id, p, { response: written });
    expect(session(skill.id).answers.at(-1)).toMatchObject({ itemId: e.id, outcome: 'unmeasured' });
    expect(p.question).toMatchObject({ standsInFor: { form: 'writing', reason: UNGRADABLE_STROKES.noData } });
    useStrokeDataRoots(null);

    // Another learner, the same question: "I don't know" is an answer, a miss, and decided by code.
    b.close();
    b = await makeStrokeBench();
    const again = await placing();
    p = await untilWriting(again.skill.id, again.p);
    const asked = doingFor(again.skill.id, p.question!.exercise.id);
    const grading = () => b.mock.requests.filter((r) => r.taskId.startsWith('answer.')).length;
    const before = grading();
    await give(again.skill.id, p, { idk: true });
    const answer = session(again.skill.id).answers.at(-1)!;
    expect(answer).toMatchObject({ itemId: asked.id, outcome: 'idk' });
    expect(db().select().from(receipts).where(eq(receipts.id, answer.receiptId!)).get()).toMatchObject({ kind: 'pretest', graderIdentity: 'code', grade: 'lapsed' });
    expect(grading()).toBe(before);
  });

  it('is not offered when no stroke data is installed, or for a course that does not teach handwriting', async () => {
    useStrokeDataRoots({});
    const bare = await placing();
    for (const input of itemsInputs()) expect(input.doing_catalog?.types ?? []).not.toContain('handwriting_stroke');
    expect(stored(bare.skill.id).every((i) => !i.doing)).toBe(true);
    useStrokeDataRoots(null);

    b.close();
    b = await makeStrokeBench();
    const plain = await placing('Percentages and ratios');
    for (const input of itemsInputs()) {
      expect(input.doing_catalog.types).toEqual(['draw_canvas']);
      expect(input.doing_catalog).not.toHaveProperty('stroke_catalog');
    }
    expect(stored(plain.skill.id).every((i) => !i.doing)).toBe(true);
  });
});
