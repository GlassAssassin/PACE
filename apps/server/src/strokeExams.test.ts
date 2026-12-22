// A character written from memory in a level exam and in a transfer question, through the real
// routes on the Demo handwriting course: what the builder is offered, exam conditions (nothing of
// the character sent, no skip, no second try), the way through for a learner who cannot draw, a
// pause and the end of the time in the middle of writing, an answer nobody could check, and who
// grades (code, with no AI call). Every expectation about a stroke is read from the stroke data.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CHOSEN_WHOLE_LINE,
  EXAM_GRACE_MS,
  fakeStrokeResponse,
  isStrokeExercise,
  strokeAnswerText,
  strokeDataForExercises,
  TRANSFER_FORM_ID,
  UNGRADABLE_STROKES,
  useStrokeDataRoots,
  writeChar,
  type ExamBody,
  type ExamSittingDto,
  type LevelCheckDto,
  type SkillDetailDto,
  type StrokeExercise,
  type TransferBody,
  type TransferOfferDto,
  type TransferPlayDto,
} from '@pace/core';
import { attempts, contentVersions, engineConfig, eq, examAttempts, exams, generationJobs, nodes, receipts, reviewLogs } from '@pace/db';
import { closeExpiredSittings } from './exams';
import { charOf, chosen, DAY, drawn, FULL, longStroke, makeStrokeBench, percentOf, rightPicks, secretsOf, type StrokeBench } from './strokeTesting';

let b: StrokeBench;
beforeEach(async () => {
  b = await makeStrokeBench();
});
afterEach(() => {
  useStrokeDataRoots(null);
  b.close();
});

const db = () => b.services.db;
const requests = (taskId: string) => b.mock.requests.filter((r) => r.taskId === taskId);
const level1 = async (skillId: string): Promise<LevelCheckDto> => (await (await b.call(`/api/skills/${skillId}/exams`)).json())[0];
const sitting = async (id: string): Promise<ExamSittingDto> => (await b.call(`/api/exams/${id}`)).json();
const examRow = () => db().select().from(exams).all().find((e) => e.mode === 'level_exam')!;
const examBody = (): ExamBody => db().select().from(contentVersions).where(eq(contentVersions.id, examRow().currentVersionId!)).get()!.body as ExamBody;
const row = (id: string) => db().select().from(examAttempts).where(eq(examAttempts.id, id)).get()!;
const examReceipts = () => db().select().from(receipts).all().filter((r) => r.kind === 'exam');
const stateOf = (skillId: string, nodeKey: string) => db().select().from(nodes).where(eq(nodes.skillId, skillId)).all().find((n) => n.nodeKey === nodeKey)!.state;
/** The exam's character to write: its first question in the Demo handwriting course. */
const strokeItem = (): StrokeExercise => examBody().exercises.find(isStrokeExercise)!;

async function written(skill: SkillDetailDto): Promise<LevelCheckDto> {
  expect((await b.post(`/api/skills/${skill.id}/levels/L1/exam/prepare`)).status).toBe(200);
  await b.services.jobs.idle();
  return level1(skill.id);
}
/** The Demo handwriting course with its first level mastered, its exam written, and a sitting started. */
async function ready(): Promise<{ skill: SkillDetailDto; dto: ExamSittingDto; e: StrokeExercise }> {
  const skill = await b.mastered();
  expect((await written(skill)).exam.state).toBe('ready');
  b.sent.length = 0;
  const res = await b.post(`/api/skills/${skill.id}/levels/L1/exam/start`);
  expect(res.status).toBe(201);
  return { skill, dto: await res.json(), e: strokeItem() };
}
const send = (dto: ExamSittingDto, body: Record<string, unknown>) => b.post(`/api/exams/${dto.id}/answer`, { itemId: dto.question!.exercise.id, ...body });
async function sent(dto: ExamSittingDto, body: Record<string, unknown>): Promise<ExamSittingDto> {
  const res = await send(dto, body);
  expect(res.status, JSON.stringify(body).slice(0, 120)).toBe(200);
  const next: ExamSittingDto = await res.json();
  expect(next.result).toBeNull();
  return next;
}
/** A right answer to a typed Demo exam question. */
function typed(dto: ExamSittingDto): Record<string, unknown> {
  const q = dto.question!.exercise;
  if (q.type === 'short_answer') return { response: { type: 'short_answer', text: 'Personalized' } };
  if (q.type === 'worked_problem') return { response: { type: 'worked_problem', text: 'ten percent first, then build up to it', final: percentOf(q.prompt_md) } };
  return { response: { type: q.type, text: FULL } };
}
/** Answers every typed question that is left rightly, hands the exam in and waits for its grades. */
async function finish(dto: ExamSittingDto): Promise<ExamSittingDto> {
  while (dto.question) dto = await sent(dto, typed(dto));
  expect((await b.post(`/api/exams/${dto.id}/submit`)).status).toBe(200);
  await b.services.jobs.idle();
  return sitting(dto.id);
}
const leaked = (e: StrokeExercise, extra: string[] = []): string[] => [...secretsOf(e), ...extra].filter((secret) => b.sent.some((body) => body.includes(secret)));

describe('a character to write in a level exam', () => {
  it('is offered to the builder for the ideas taught that way, verified without a blind solve of it, and announced before the start', async () => {
    const skill = await b.mastered();
    const check = await written(skill);
    expect(check.exam).toMatchObject({ state: 'ready', performance: { sound: 0, picture: 0, writing: 1 } });
    const input = JSON.parse(requests('exam.build').at(-1)!.inputJson);
    expect(input.capabilities.performance).toEqual([{ type: 'handwriting_stroke', requires_capability: 'handwriting', node_ids: ['n1', 'n2', 'n4'] }]);
    expect(input.exercise_catalog).toContain('handwriting_stroke');
    expect(input.stroke_catalog).toHaveLength(1);
    expect(input.stroke_catalog[0].examples[0]).not.toHaveProperty('answer');
    expect(input.stroke_catalog[0].rules.join(' ')).toContain('Never describe a stroke order');

    const e = strokeItem();
    expect(e).toMatchObject({ node_id: 'n1', guide: 'none', rubric: [], hints: [], accept: [] });
    expect(e).not.toHaveProperty('answer');
    expect(e).not.toHaveProperty('alternative_id');
    expect(e.prompt_md).not.toContain(e.characters);
    // It is one of the exam's four questions, in a part that names what it needs.
    expect(examBody().components.find((c) => c.item_ids.includes(e.id))).toMatchObject({ requires_capability: 'handwriting' });
    // The blind solver was given the written questions only: a character has no key to compare.
    const verify = requests('content.verify').map((r) => JSON.parse(r.inputJson)).filter((x) => x.content_kind === 'exam');
    const solve = verify.find((x) => x.mode === 'solve')!;
    expect(solve.solve_items.map((s: { item_id: string }) => s.item_id)).not.toContain(e.id);
    expect(solve.solve_items).toHaveLength(examBody().exercises.length - 1);
    // The reviewer is told what code checked about it, and what is left to judge.
    const review = verify.find((x) => x.mode === 'review')!;
    expect(review.tool_results.stroke_order).toContain('Not checked by code');
  });

  it('is sat under exam conditions: nothing of the character is sent, no skip, no second try, and code grades it with no AI call', async () => {
    const { skill, dto: first, e } = await ready();
    expect(first.question).toMatchObject({ number: 1, standIn: false, canStandIn: false, exercise: { id: e.id, type: 'handwriting_stroke', stroke: { check: 'memory', choosing: false, available: true, guide: 'none', characters: [{ data: null, candidates: null }] } } });
    // No skip in an exam, and choices are not an answer until the list has been asked for.
    expect((await send(first, { response: { type: 'handwriting_stroke', characters: [], skipped: true } })).status).toBe(400);
    expect((await send(first, { response: chosen(rightPicks(e, first.id)) })).status).toBe(400);

    let dto = await sent(first, { response: fakeStrokeResponse(e) });
    expect(dto.question).toMatchObject({ number: 2 });
    // A measured answer is in: the question is closed, and a second answer to it is refused.
    expect((await b.post(`/api/exams/${dto.id}/answer`, { itemId: e.id, response: fakeStrokeResponse(e) })).status).toBe(409);
    expect((await b.post(`/api/exams/${dto.id}/stand-in`, { itemId: e.id })).status).toBe(409);
    while (dto.question) dto = await sent(dto, typed(dto));
    // Up to the hand-in nothing of the character has left the server.
    expect(leaked(e)).toEqual([]);

    const grading = requests('answer.grade').length;
    dto = await finish(dto);
    expect(dto).toMatchObject({ status: 'graded', result: { outcome: 'passed' } });
    // The character was graded by code from the stored strokes. The only AI calls were for the answers in words.
    const receipt = examReceipts().find((r) => r.itemId === e.id)!;
    expect(receipt).toMatchObject({ nodeKey: 'n1', grade: 'recalled', graderIdentity: 'code' });
    for (const r of requests('answer.grade').slice(grading)) expect(r.inputJson).not.toContain(e.prompt_md.slice(0, 40));
    // The grading job held exactly those calls: none for the character.
    const made = requests('answer.grade').length - grading;
    expect(db().select().from(generationJobs).all().filter((j) => j.kind === 'exam.grade').map((j) => [j.status, j.reservedCalls, j.usedCalls])).toEqual([['succeeded', made, made]]);
    expect(db().select().from(attempts).where(eq(attempts.id, receipt.attemptId)).get()).toMatchObject({ context: 'exam', itemId: e.id, result: { strokeSeed: dto.id } });
    // The result shows what was written, and only now how the character is written.
    const shown = dto.result!.items[0]!;
    expect(shown).toMatchObject({ form: 'strokes', grade: 'recalled', standIn: false, yourAnswer: '', given: { type: 'handwriting_stroke' }, answer_md: strokeAnswerText(e, strokeDataForExercises([e])) });
    expect(shown.strokeReveal!.characters[0]!.data.strokes).toHaveLength(charOf(e).strokes.length);
    expect(dto.result!.items[1]).not.toHaveProperty('strokeReveal');
    expect(stateOf(skill.id, 'n1')).toBe('mastered');
  });

  it('is graded at once, with the day’s AI calls used up, when the character is the only thing answered', async () => {
    const { dto: first, e } = await ready();
    let dto = await sent(first, { response: fakeStrokeResponse(e) });
    while (dto.question) dto = await sent(dto, { idk: true });
    const grading = requests('answer.grade').length;
    db().update(engineConfig).set({ dailyCallCap: 1 }).where(eq(engineConfig.id, 'default')).run();
    expect(b.services.budget.check(1).ok).toBe(false);
    expect((await b.post(`/api/exams/${dto.id}/submit`)).status).toBe(200);
    await b.services.jobs.idle();
    // Code checks the strokes and records each "I don't know": no call is held, so nothing waits for tomorrow.
    expect(db().select().from(generationJobs).all().filter((j) => j.kind === 'exam.grade').map((j) => [j.status, j.reservedCalls, j.usedCalls])).toEqual([['succeeded', 0, 0]]);
    expect(requests('answer.grade')).toHaveLength(grading);
    expect((await sitting(dto.id)).result!.items.map((i) => i.grade)).toEqual(['recalled', 'lapsed', 'lapsed', 'lapsed']);
  });

  it('keeps what was written through a pause, and hands in the strokes made so far when the time ends', async () => {
    const { dto: first, e } = await ready();
    const c = charOf(e);
    const soFar = drawn(writeChar(c).slice(0, 1));
    // Saved as the learner goes. A draft made of choices is not kept: the list was never asked for.
    expect((await b.post(`/api/exams/${first.id}/draft`, { itemId: e.id, response: chosen(rightPicks(e, first.id)) })).status).toBe(400);
    expect((await b.post(`/api/exams/${first.id}/draft`, { itemId: e.id, response: soFar })).status).toBe(200);

    // A pause carries what is on the square at that instant, and takes the question off the page.
    const paused: ExamSittingDto = await (await b.post(`/api/exams/${first.id}/pause`, { itemId: e.id, response: soFar })).json();
    expect(paused).toMatchObject({ status: 'open', question: null, draft: null, clock: { pause: { paused: true } } });
    expect(JSON.stringify(paused)).not.toContain('"points"');
    expect((await send(first, { response: fakeStrokeResponse(e) })).status).toBe(409);
    expect((await b.post(`/api/exams/${first.id}/stand-in`, { itemId: e.id })).status).toBe(409);
    b.tick(90_000);
    const resumed: ExamSittingDto = await (await b.post(`/api/exams/${first.id}/resume`)).json();
    expect(resumed.clock!.remainingMs).toBe(first.clock!.remainingMs);
    // The stroke is back on the square, as the learner's own drawing: nothing of the character itself.
    expect(resumed).toMatchObject({ question: { number: 1, exercise: { id: e.id } }, draft: { itemId: e.id, response: { type: 'handwriting_stroke' } } });
    expect((resumed.draft!.response as { characters: { strokes: unknown[] }[] }).characters[0]!.strokes).toHaveLength(1);
    expect(leaked(e)).toEqual([]);

    // The time runs out with nobody looking: what was written by then is the answer, graded by code as it stands.
    b.tick(resumed.clock!.remainingMs + EXAM_GRACE_MS + 1);
    expect(closeExpiredSittings(b.services)).toBe(1);
    expect(row(first.id)).toMatchObject({ status: 'grading', endedBy: 'time', draft: null });
    await b.services.jobs.idle();
    const dto = await sitting(first.id);
    expect(dto).toMatchObject({ status: 'graded', endedBy: 'time', result: { timedOut: true, unanswered: 3 } });
    const receipt = examReceipts().find((r) => r.itemId === e.id)!;
    expect(receipt.graderIdentity).toBe('code');
    // One stroke of a character that has more is not the whole character.
    if (c.strokes.length > 1) expect(receipt.grade).not.toBe('recalled');
    expect(dto.result!.items[0]).toMatchObject({ form: 'strokes', unanswered: false, grade: receipt.grade });
    expect(dto.result!.items.slice(1).map((i) => i.unanswered)).toEqual([true, true, true]);
  });

  it('shows how the character is written, once the exam is graded, for a question the clock cut off', async () => {
    const { dto: first, e } = await ready();
    // The first question is answered "I don't know" out of order of this test's interest; the clock then ends the sitting.
    await sent(first, { idk: true });
    b.tick(first.clock!.remainingMs + EXAM_GRACE_MS + 1);
    expect(closeExpiredSittings(b.services)).toBe(1);
    await b.services.jobs.idle();
    const dto = await sitting(first.id);
    expect(dto.status).toBe('graded');
    // "I don't know" is a miss decided by code, and the result still says how the character is written.
    expect(dto.result!.items[0]).toMatchObject({ grade: 'lapsed', given: null, unanswered: false });
    expect(dto.result!.items[0]!.strokeReveal!.characters[0]!.data.strokes).toHaveLength(charOf(e).strokes.length);
    expect(examReceipts().find((r) => r.itemId === e.id)).toMatchObject({ graderIdentity: 'code', grade: 'lapsed' });
  });

  it('lets a learner who cannot draw choose each stroke instead, for good, and counts it like the drawn answer when every stroke is right', async () => {
    const { dto: first, e } = await ready();
    b.sent.length = 0;
    let dto: ExamSittingDto = await (await b.post(`/api/exams/${first.id}/stand-in`, { itemId: e.id })).json();
    expect(dto.question).toMatchObject({ number: 1, standIn: false, exercise: { id: e.id, stroke: { choosing: true, check: 'memory' } } });
    const candidates = dto.question!.exercise.stroke!.characters[0]!.candidates!;
    expect(candidates).toHaveLength(charOf(e).strokes.length);
    // The list shows each stroke. It never says which comes first, which way one is drawn, or where its center line runs.
    expect(leaked(e, ['"index"', '"forward"']).filter((s) => s !== e.characters && !charOf(e).strokes.some((x) => x.outline[0]!.startsWith(s)))).toEqual([]);
    for (const body of b.sent) for (const secret of ['"index"', '"forward"', '"median"']) expect(body, secret).not.toContain(secret);
    // Asking twice changes nothing. From now on the question is answered by choosing: drawing is not taken, nor saved.
    expect(((await (await b.post(`/api/exams/${first.id}/stand-in`, { itemId: e.id })).json()) as ExamSittingDto).question!.exercise.stroke!.choosing).toBe(true);
    expect((await send(dto, { response: fakeStrokeResponse(e) })).status).toBe(400);
    expect((await b.post(`/api/exams/${first.id}/draft`, { itemId: e.id, response: fakeStrokeResponse(e) })).status).toBe(400);
    const picks = rightPicks(e, first.id);
    expect((await b.post(`/api/exams/${first.id}/draft`, { itemId: e.id, response: chosen(picks.slice(0, 1)) })).status).toBe(200);

    dto = await sent(dto, { response: chosen(picks) });
    dto = await finish(dto);
    expect(dto).toMatchObject({ status: 'graded', result: { outcome: 'passed' } });
    expect(dto.result!.items[0]).toMatchObject({ form: 'chosen', grade: 'recalled' });
    expect(examReceipts().find((r) => r.itemId === e.id)).toMatchObject({ grade: 'recalled', graderIdentity: 'code', score: 1 });
  });

  it('keeps a question answered by choosing once its strokes were shown, even after the sitting is left and the exam started again', async () => {
    const { skill, dto: first, e } = await ready();
    await b.post(`/api/exams/${first.id}/stand-in`, { itemId: e.id });
    // A sitting from before a written exam could be sat only once. It is left: nothing is graded, and the same written exam can be sat again.
    const { one_sitting: _rule, ...policy } = row(first.id).policy;
    b.services.db.update(examAttempts).set({ policy }).where(eq(examAttempts.id, first.id)).run();
    expect((await b.post(`/api/exams/${first.id}/abandon`)).status).toBe(200);
    expect((await level1(skill.id)).exam.state).toBe('ready');
    const res = await b.post(`/api/skills/${skill.id}/levels/L1/exam/start`);
    expect(res.status).toBe(201);
    const again: ExamSittingDto = await res.json();
    expect(again.id).not.toBe(first.id);
    // The shape of the character has been seen, so the question is still answered by choosing, and drawing is not taken.
    expect(again.question).toMatchObject({ number: 1, exercise: { id: e.id, stroke: { choosing: true } } });
    expect((await send(again, { response: fakeStrokeResponse(e) })).status).toBe(400);
    expect((await b.post(`/api/exams/${again.id}/draft`, { itemId: e.id, response: fakeStrokeResponse(e) })).status).toBe(400);
    // The list is shuffled afresh for the new sitting, and the right choices are read back with its own seed.
    const dto = await finish(await sent(again, { response: chosen(rightPicks(e, again.id)) }));
    expect(dto.result!.items[0]).toMatchObject({ form: 'chosen', grade: 'recalled' });
    // An exam in which nobody asked for the list starts with the square, as always.
    expect(row(first.id).standIns).toEqual([e.id]);
  });

  it('counts a chosen answer with one stroke wrong as a miss, because the list shows the shape of the character', async () => {
    const { dto: first, e } = await ready();
    let dto: ExamSittingDto = await (await b.post(`/api/exams/${first.id}/stand-in`, { itemId: e.id })).json();
    const flip = Math.max(0, longStroke(charOf(e)));
    const picks = rightPicks(e, first.id).map((p, i) => (i === flip ? { ...p, way: p.way === 'a' ? ('b' as const) : ('a' as const) } : p));
    dto = await sent(dto, { response: chosen(picks) });
    dto = await finish(dto);
    const receipt = examReceipts().find((r) => r.itemId === e.id)!;
    expect(receipt).toMatchObject({ grade: 'lapsed', score: 0, graderIdentity: 'code' });
    expect(receipt.feedbackLine).toContain(CHOSEN_WHOLE_LINE);
    expect(dto.result!.items[0]).toMatchObject({ form: 'chosen', grade: 'lapsed' });
  });

  it('never counts a character it could not check: not as a miss, and not as a pass', async () => {
    const { skill, dto: first, e } = await ready();
    // The stroke data goes missing after the exam was written. The page is told, before anything is drawn.
    useStrokeDataRoots({});
    const seen = await sitting(first.id);
    expect(seen.question!.exercise.stroke!.available).toBe(false);
    // The strokes can't be shown as a list either.
    expect((await b.post(`/api/exams/${first.id}/stand-in`, { itemId: e.id })).status).toBe(409);
    // Going on records the question as not measured at once: there is nothing to make again.
    let dto = await sent(seen, { response: { type: 'handwriting_stroke', characters: [] } });
    expect(dto.question).toMatchObject({ number: 2 });
    expect(row(first.id).answers[0]).toMatchObject({ itemId: e.id, idk: false, notMeasured: UNGRADABLE_STROKES.noData });
    useStrokeDataRoots(null);
    dto = await finish(dto);
    // Every other answer was right, yet the sitting is neither passed nor failed: one question was not measured.
    expect(dto).toMatchObject({ status: 'graded', result: { outcome: 'deferred', revisit: [] } });
    expect(row(first.id).passed).not.toBe(true);
    const receipt = examReceipts().find((r) => r.itemId === e.id)!;
    expect(receipt).toMatchObject({ grade: 'ungradable', rating: null, graderIdentity: 'code' });
    expect(dto.result!.items[0]).toMatchObject({ grade: 'ungradable' });
    expect(stateOf(skill.id, 'n1')).toBe('mastered');
    // A new exam can be written for another try.
    expect((await level1(skill.id)).exam.state).toBe('deferred');
  });

  it('is not offered to the builder when no stroke data is installed: the exam is then written questions only', async () => {
    const skill = await b.mastered();
    useStrokeDataRoots({});
    const check = await written(skill);
    expect(check.exam).toMatchObject({ state: 'ready', performance: null });
    const input = JSON.parse(requests('exam.build').at(-1)!.inputJson);
    expect(input.capabilities.performance).toEqual([]);
    expect(input).not.toHaveProperty('stroke_catalog');
    expect(input.exercise_catalog).not.toContain('handwriting_stroke');
    expect(examBody().exercises.some(isStrokeExercise)).toBe(false);
  });
});

// ---- Transfer ----

const offer = async (): Promise<TransferOfferDto['offer']> => (await (await b.call('/api/transfer/offer')).json()).offer;
const play = async (skillId: string, nodeKey: string): Promise<TransferPlayDto> => (await b.call(`/api/transfer/${skillId}/${nodeKey}`)).json();
const transferReceipts = () => db().select().from(receipts).all().filter((r) => r.kind === 'transfer');
const schedule = () => b.cards().map((c) => [c.nodeKey, c.dueAt, c.reviewsDone, c.fsrs.stability]);
const versions = (nodeKey: string) => {
  const node = db().select().from(nodes).all().find((n) => n.nodeKey === nodeKey)!;
  return db().select().from(contentVersions).where(eq(contentVersions.ownerId, node.id)).all().sort((x, y) => x.version - y.version);
};
const form = (nodeKey: string): StrokeExercise => (versions(nodeKey).at(-1)!.body as TransferBody).exercises.find((x) => x.id === TRANSFER_FORM_ID) as StrokeExercise;
/** The Demo handwriting course with every memory well settled, as the transfer rule needs. Its ideas have a character as their transfer question. */
async function settled(): Promise<SkillDetailDto> {
  const skill = await b.mastered();
  for (let round = 0; round < 10; round++) {
    const reviewed = db().select().from(receipts).all().filter((r) => r.kind === 'review' && r.attemptNo === 1 && r.grade === 'recalled');
    if (b.cards().every((c) => c.fsrs.stability > 21 && reviewed.filter((r) => r.nodeKey === c.nodeKey).length >= 3)) return skill;
    b.advance((Math.max(...b.cards().map((c) => c.dueAt)) - b.services.now()) / DAY + 0.01);
    await b.reviewAll();
  }
  throw new Error('The memories never settled.');
}
/** Has the question on offer checked, and returns the screen for it. */
async function asked(skill: SkillDetailDto, nodeKey: string): Promise<TransferPlayDto> {
  for (let i = 0; i < 6 && (await offer())?.nodeKey !== nodeKey; i++) await b.services.jobs.idle();
  expect(await offer()).toMatchObject({ nodeKey });
  return play(skill.id, nodeKey);
}
async function answer(skill: SkillDetailDto, nodeKey: string, body: unknown, status = 200): Promise<TransferPlayDto> {
  const res = await b.post(`/api/transfer/${skill.id}/${nodeKey}/answer`, body);
  expect(res.status, JSON.stringify(body).slice(0, 120)).toBe(status);
  return res.json();
}
const sure = async (skill: SkillDetailDto, nodeKey: string): Promise<TransferPlayDto> => (await b.post(`/api/transfer/${skill.id}/${nodeKey}/confidence`, { value: 70 })).json();

describe('a transfer question asked as a character to write', () => {
  it('is offered in that form with the written question beside it, graded by code, and kept as its own kind of result', async () => {
    const skill = await settled();
    b.sent.length = 0;
    let dto = await asked(skill, 'n1');
    // Checked before it is offered: one review of the question in both its forms, told what code checked.
    expect(versions('n1').map((v) => [v.status, (v.body as TransferBody).exercises.map((x) => x.id)])).toEqual([['published', ['t1', 'tf1']]]);
    const review = JSON.parse(requests('content.verify').at(-1)!.inputJson);
    expect(review).toMatchObject({ content_kind: 'transfer_item', tool_results: { stroke_order: expect.stringContaining('Not checked by code') } });
    const e = form('n1');
    expect(e).toMatchObject({ type: 'handwriting_stroke', guide: 'none', rubric: [], hints: [], node_id: 'n1' });
    expect(e).not.toHaveProperty('answer');

    expect(dto).toMatchObject({ phase: 'answer', exercise: { id: 'tf1', type: 'handwriting_stroke', stroke: { check: 'memory', choosing: false, available: true, characters: [{ data: null, candidates: null }] } }, written: { id: 't1', type: 'free_response' }, notMeasured: null, given: null, result: null });
    const before = { schedule: schedule(), logs: db().select().from(reviewLogs).all().length, grades: requests('answer.grade').length };
    // No skip inside an answer ("Not now" is how the question is put off), and no choices: the list is never offered here.
    await answer(skill, 'n1', { itemId: 'tf1', response: { type: 'handwriting_stroke', characters: [], skipped: true } }, 400);
    await answer(skill, 'n1', { itemId: 'tf1', response: chosen(rightPicks(e, 'anything')) }, 400);
    dto = await answer(skill, 'n1', { itemId: 'tf1', response: fakeStrokeResponse(e) });
    expect(dto).toMatchObject({ phase: 'confidence', result: null, exercise: { id: 'tf1' }, given: { type: 'handwriting_stroke' } });
    expect(dto).not.toHaveProperty('strokeReveal');
    // Nothing of the character has left the server so far.
    for (const body of b.sent) for (const secret of [...secretsOf(e), '"candidates":[']) expect(body, secret).not.toContain(secret);
    dto = await sure(skill, 'n1');
    expect(dto).toMatchObject({ phase: 'graded', answeredWritten: false, result: { grade: 'recalled', line: 'You used it in a new setting.' } });
    // A transfer question never shows its answer, in this form as in the others: the same question comes round again.
    expect(dto).not.toHaveProperty('strokeReveal');
    for (const body of b.sent) for (const secret of [...secretsOf(e), '"candidates":[']) expect(body, secret).not.toContain(secret);
    // Code graded it: no AI call. Its own kind of receipt with no rating; the schedule and the review log are untouched.
    expect(requests('answer.grade').length).toBe(before.grades);
    expect(transferReceipts().map((r) => [r.nodeKey, r.itemId, r.grade, r.rating, r.graderIdentity])).toEqual([['n1', 'tf1', 'recalled', null, 'code']]);
    expect(schedule()).toEqual(before.schedule);
    expect(db().select().from(reviewLogs).all()).toHaveLength(before.logs);
  });

  it('records nothing for writing it could not check, and can be answered through the written question instead', async () => {
    const skill = await settled();
    await asked(skill, 'n1');
    const e = form('n1');
    const before = schedule();
    // The answer is stored, and then the stroke data goes missing before it is graded.
    const hand = fakeStrokeResponse(e);
    const secrets = secretsOf(e);
    await answer(skill, 'n1', { itemId: 'tf1', response: hand });
    useStrokeDataRoots({});
    b.sent.length = 0;
    let dto = await sure(skill, 'n1');
    // Not measured: nothing recorded for or against, the question is still open, and nothing about the answer is shown.
    expect(dto).toMatchObject({ phase: 'answer', result: null, given: null, notMeasured: UNGRADABLE_STROKES.noData });
    expect(dto).not.toHaveProperty('strokeReveal');
    // Without the data the form is not offered: the written question is asked by itself.
    expect(dto).toMatchObject({ exercise: { id: 't1', type: 'free_response' }, written: null });
    expect(transferReceipts().map((r) => [r.itemId, r.grade, r.rating])).toEqual([['tf1', 'ungradable', null]]);
    expect(await offer()).toMatchObject({ nodeKey: 'n1' });
    expect(schedule()).toEqual(before);
    await answer(skill, 'n1', { itemId: 'tf1', response: hand }, 409);
    for (const body of b.sent) for (const secret of secrets) expect(body, secret).not.toContain(secret);

    // The data is back: the character is offered again, with the written question beside it. This learner answers in writing.
    useStrokeDataRoots(null);
    expect(await play(skill.id, 'n1')).toMatchObject({ phase: 'answer', exercise: { id: 'tf1' }, written: { id: 't1' }, notMeasured: UNGRADABLE_STROKES.noData });
    const grades = requests('answer.grade').length;
    await answer(skill, 'n1', { itemId: 't1', response: { type: 'free_response', text: FULL } });
    dto = await sure(skill, 'n1');
    expect(dto).toMatchObject({ phase: 'graded', answeredWritten: true, exercise: { id: 't1' }, given: null });
    expect(dto).not.toHaveProperty('strokeReveal');
    expect(requests('answer.grade').length).toBeGreaterThan(grades);
    expect(transferReceipts().map((r) => r.itemId)).toEqual(['tf1', 't1']);
  });

  it('keeps "Not now" working, and is asked in writing only when no stroke data is installed', async () => {
    const skill = await settled();
    await asked(skill, 'n1');
    expect((await b.post(`/api/transfer/${skill.id}/n1/skip`)).status).toBe(200);
    expect((await play(skill.id, 'n1')).phase).toBe('closed');
    expect(transferReceipts()).toHaveLength(0);

    // The next idea's question is built with no stroke data on this computer: code can't accept the form, so it is left out.
    useStrokeDataRoots({});
    const dto = await asked(skill, 'n4');
    expect(dto).toMatchObject({ phase: 'answer', exercise: { id: 't1', type: 'free_response' }, written: null });
    expect(versions('n4').map((v) => (v.body as TransferBody).exercises.map((x) => x.id))).toEqual([['t1']]);
  });
});
