// A transfer question in the form its idea is taught in, through the real routes: the sound or
// picture question beside the written one, who grades each, an answer that could not be measured,
// "Not now", an upload, and what happens when the reviewer turns the form down.
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { demoVerify, type MockFixture } from '@pace/ai';
import { TRANSFER_FORM_ID, type AudioExercise, type DashboardDto, type MediaExercise, type MediaUploadDto, type SkillDetailDto, type TransferBody, type TransferOfferDto, type TransferPlayDto } from '@pace/core';
import { and, attempts, contentVersions, engineConfig, eq, mediaAssets, nodes, receipts, reviewCards, reviewLogs } from '@pace/db';
import { fakeAudioResponse } from '../../../packages/core/src/audio/fake';
import { mediaBotAnswer } from '../../../packages/core/src/testing';
import { DAY, FULL, makeBench, type Bench, type LooseResponse } from './examTesting';

let b: Bench;
beforeEach(async () => {
  b = await makeBench();
  b.services.db.update(engineConfig).set({ dailyCallCap: 5000 }).where(eq(engineConfig.id, 'default')).run();
});
afterEach(() => b.close());

const db = () => b.services.db;
const calls = (taskId: string) => b.mock.requests.filter((r) => r.taskId === taskId).length;
const offer = async (): Promise<TransferOfferDto['offer']> => (await (await b.call('/api/transfer/offer')).json()).offer;
const play = async (skillId: string, nodeKey: string): Promise<TransferPlayDto> => (await b.call(`/api/transfer/${skillId}/${nodeKey}`)).json();
const transferReceipts = () => db().select().from(receipts).all().filter((r) => r.kind === 'transfer');
const cards = () => db().select().from(reviewCards).all();
const schedule = () => cards().map((c) => [c.nodeKey, c.dueAt, c.reviewsDone, c.fsrs.stability]);
const versions = (nodeKey: string) => {
  const node = db().select().from(nodes).all().find((n) => n.nodeKey === nodeKey)!;
  return db().select().from(contentVersions).where(eq(contentVersions.ownerId, node.id)).all().sort((x, y) => x.version - y.version);
};
const form = <T>(nodeKey: string): T => (versions(nodeKey).at(-1)!.body as TransferBody).exercises.find((e) => e.id === TRANSFER_FORM_ID) as T;
const png = (): Promise<Buffer> => sharp({ create: { width: 320, height: 240, channels: 3, background: '#99bb77' } }).png().toBuffer();
const upload = (skillId: string, nodeKey: string, bytes: Uint8Array, profile?: string): Promise<LooseResponse> => b.call(`/api/transfer/${skillId}/${nodeKey}/uploads?item=${TRANSFER_FORM_ID}`, { method: 'POST', body: bytes as unknown as RequestInit['body'], profile });
const SECRETS = ['"rubric"', 'model_answer_md', 'States the central idea correctly', 'Sample claim', 'KEY-', '"alternative_id"', 'explanation_md'];

const TAP = { type: 'rhythm_tap', prompt_md: 'A knock you have not practiced. Tap it with the count.', answer: { pattern: ['e', 'e', 'q', 'q'], tempo: 90, tolerance_ms: 90, count_in_beats: 4 }, accept: [], explanation_md: '', est_minutes: 2 };
const SKETCH = { type: 'draw_canvas', prompt_md: 'Draw one everyday case of the idea and mark where it applies.', canvas: { height: 600, background_svg: null, background_alt: null }, answer: { kind: 'sketch', model_answer_md: 'KEY-SKETCH an everyday case, marked' }, accept: [], explanation_md: '', est_minutes: 3 };
const PHOTO = { type: 'upload_critique', prompt_md: 'Do it on paper and upload a photo of the result.', deliverable: 'A photo of your page', answer: { model_answer_md: 'KEY-PHOTO a page showing the idea used' }, accept: [], explanation_md: '', est_minutes: 5 };

/** Moves the clock on and reviews everything until every memory is well settled, as the transfer rule needs. */
async function settle(): Promise<void> {
  for (let round = 0; round < 8; round++) {
    if (cards().every((c) => c.fsrs.stability > 21 && c.reviewsDone >= 3)) return;
    b.advance((Math.max(...cards().map((c) => c.dueAt)) - b.services.now()) / DAY + 0.01);
    await b.reviewAll();
  }
  throw new Error('The memories never settled.');
}
/** A settled course whose first idea is taught by a sound exercise and whose fourth by a picture, with the course map's transfer question for each. */
async function settled(items: Record<string, { item: unknown; types: string[] }>): Promise<SkillDetailDto> {
  const skill = await b.mastered();
  await settle();
  for (const [key, { item, types }] of Object.entries(items)) db().update(nodes).set({ transferItem: item, exerciseTypes: types }).where(and(eq(nodes.skillId, skill.id), eq(nodes.nodeKey, key))).run();
  return skill;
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

describe('a transfer question asked by sound', () => {
  const taught = { n1: { item: TAP, types: ['rhythm_tap', 'free_recall'] } };

  it('is offered in that form with the written question beside it, graded by code from what was measured, and kept as its own kind of result', async () => {
    const skill = await settled(taught);
    let dto = await asked(skill, 'n1');
    // Checked before it is offered: one review of the question in both its forms.
    expect(versions('n1').map((v) => [v.status, (v.body as TransferBody).exercises.map((e) => e.id)])).toEqual([['published', ['t1', 'tf1']]]);
    const review = JSON.parse(b.mock.requests.filter((r) => r.taskId === 'content.verify').at(-1)!.inputJson);
    expect(review).toMatchObject({ content_kind: 'transfer_item', tool_results: { form: expect.stringContaining('stands beside the written question'), sound_input: expect.any(String) } });
    expect(review.content.exercises.map((e: { id: string }) => e.id)).toEqual(['t1', 'tf1']);

    expect(dto).toMatchObject({ phase: 'answer', exercise: { id: 'tf1', type: 'rhythm_tap', audio: { kind: 'rhythm_tap', has_alternative: true } }, written: { id: 't1', type: 'free_response' }, notMeasured: null, given: null, answeredWritten: false, result: null });
    for (const secret of SECRETS) expect(JSON.stringify(dto), secret).not.toContain(secret);
    const before = { schedule: schedule(), logs: db().select().from(reviewLogs).all().length, grades: calls('answer.grade') };

    // No "later" inside an answer; then the rhythm, tapped as written.
    const tap = fakeAudioResponse(form<AudioExercise>('n1'));
    await answer(skill, 'n1', { itemId: 'tf1', response: { ...tap, postponed: { need: null, reason: '' } } }, 400);
    await answer(skill, 'n1', { itemId: 'tf1', response: { type: 'free_response', text: FULL } }, 400);
    dto = await answer(skill, 'n1', { itemId: 'tf1', response: tap });
    expect(dto).toMatchObject({ phase: 'confidence', result: null, exercise: { id: 'tf1' }, given: { type: 'rhythm_tap' } });
    expect(transferReceipts()).toHaveLength(0);
    dto = await sure(skill, 'n1');
    expect(dto).toMatchObject({ phase: 'graded', exercise: { id: 'tf1' }, answeredWritten: false, result: { grade: 'recalled', line: 'You used it in a new setting.' } });
    for (const secret of SECRETS) expect(JSON.stringify(dto), secret).not.toContain(secret);
    // Code graded it: no AI call. Its own kind of receipt with no rating; the schedule and the review log are untouched.
    expect(calls('answer.grade')).toBe(before.grades);
    expect(transferReceipts().map((r) => [r.nodeKey, r.itemId, r.grade, r.rating, r.graderIdentity])).toEqual([['n1', 'tf1', 'recalled', null, 'code']]);
    expect(schedule()).toEqual(before.schedule);
    expect(db().select().from(reviewLogs).all()).toHaveLength(before.logs);
    const dash: DashboardDto = await (await b.call('/api/dashboard')).json();
    expect(dash.transfer).toEqual({ tried: 1, used: 1, partly: 0, notYet: 0 });
    // Asked at most once in thirty days, as ever. An idea with no such form is asked in writing, as before.
    expect((await play(skill.id, 'n1')).phase).toBe('graded');
    expect(await asked(skill, 'n4')).toMatchObject({ phase: 'answer', exercise: { id: 't1', type: 'free_response' }, written: null, notMeasured: null, noImageCall: false });
  });

  it('records nothing for an answer that could not be measured: the question stays open, shows no answer, and can be tried again or put away', async () => {
    const skill = await settled(taught);
    await asked(skill, 'n1');
    const before = schedule();
    // A take from a device whose delay was never measured can't be timed fairly.
    await answer(skill, 'n1', { itemId: 'tf1', response: fakeAudioResponse(form<AudioExercise>('n1'), { latencyMs: null }) });
    let dto = await sure(skill, 'n1');
    expect(dto).toMatchObject({ phase: 'answer', exercise: { id: 'tf1' }, written: { id: 't1' }, result: null, given: null });
    expect(dto.notMeasured).toEqual(expect.stringContaining('sound'));
    for (const secret of SECRETS) expect(JSON.stringify(dto), secret).not.toContain(secret);
    // It is on record as not measured, with no rating; it is not a try, and the question is still the one on offer.
    expect(transferReceipts().map((r) => [r.itemId, r.grade, r.rating])).toEqual([['tf1', 'ungradable', null]]);
    expect(((await (await b.call('/api/dashboard')).json()) as DashboardDto).transfer.tried).toBe(0);
    expect(await offer()).toMatchObject({ nodeKey: 'n1' });
    expect(schedule()).toEqual(before);

    // Tried again and measured, it is graded like any other; then the thirty days begin.
    await answer(skill, 'n1', { itemId: 'tf1', response: fakeAudioResponse(form<AudioExercise>('n1'), { wrong: true }) });
    dto = await sure(skill, 'n1');
    expect(dto).toMatchObject({ phase: 'graded', notMeasured: null, result: { grade: 'lapsed' } });
    expect((await answer(skill, 'n1', { itemId: 'tf1', response: fakeAudioResponse(form<AudioExercise>('n1')) }, 409)).phase).toBeUndefined();
    expect(((await (await b.call('/api/dashboard')).json()) as DashboardDto).transfer).toMatchObject({ tried: 1, notYet: 1 });
  });

  it('keeps "Not now" working, also after a try that could not be measured', async () => {
    const skill = await settled(taught);
    await asked(skill, 'n1');
    await answer(skill, 'n1', { itemId: 'tf1', response: fakeAudioResponse(form<AudioExercise>('n1'), { latencyMs: null }) });
    // While the answer waits for "how sure", it can't be skipped; once it is known to be unmeasured, it can.
    expect((await b.post(`/api/transfer/${skill.id}/n1/skip`)).status).toBe(409);
    expect((await sure(skill, 'n1')).phase).toBe('answer');
    expect((await b.post(`/api/transfer/${skill.id}/n1/skip`)).status).toBe(200);
    expect((await offer())?.nodeKey).not.toBe('n1');
    expect((await play(skill.id, 'n1')).phase).not.toBe('answer');
    expect(await answer(skill, 'n1', { itemId: 'tf1', response: fakeAudioResponse(form<AudioExercise>('n1')) }, 409)).toMatchObject({ error: expect.any(String) });
    b.advance(30.1);
    expect((await play(skill.id, 'n1')).phase).toBe('answer');
  });

  it('takes the written question instead, graded by the blind grader as it always was', async () => {
    const skill = await settled(taught);
    await asked(skill, 'n1');
    const grades = calls('answer.grade');
    let dto = await answer(skill, 'n1', { itemId: 't1', response: { type: 'free_response', text: 'I would use it when sharing a bill between two people, because the halving is the same.' } });
    expect(dto).toMatchObject({ phase: 'confidence', exercise: { id: 't1' }, answeredWritten: true, given: null });
    dto = await sure(skill, 'n1');
    expect(dto).toMatchObject({ phase: 'graded', exercise: { id: 't1' }, answeredWritten: true, result: { grade: 'recalled' } });
    expect(calls('answer.grade')).toBe(grades + 1);
    expect(transferReceipts().map((r) => [r.itemId, r.grade])).toEqual([['t1', 'recalled']]);
    expect(db().select().from(attempts).all().filter((a) => a.context === 'transfer').map((a) => a.itemId)).toEqual(['t1']);
  });
});

describe('a transfer question asked with a picture', () => {
  it('judges a drawing as an image, and the same question answered in words by the blind grader', async () => {
    const skill = await settled({ n1: { item: SKETCH, types: ['draw_canvas', 'free_recall'] }, n4: { item: SKETCH, types: ['draw_canvas', 'free_recall'] } });
    let dto = await asked(skill, 'n1');
    expect(dto).toMatchObject({ phase: 'answer', exercise: { id: 'tf1', type: 'draw_canvas', media: { kind: 'draw', mode: 'sketch' } }, written: { id: 't1' } });
    // The way through without a pen is the written question itself, as the question in words.
    expect(dto.exercise!.media!.alternative_md).toContain('where outside this course');
    for (const secret of SECRETS) expect(JSON.stringify(dto), secret).not.toContain(secret);
    const before = { text: calls('answer.grade'), image: calls('answer.grade_image') };
    await answer(skill, 'n1', { itemId: 'tf1', response: { type: 'draw_canvas', strokes: [], skipped: true } }, 400);
    await answer(skill, 'n1', { itemId: 'tf1', response: mediaBotAnswer(form<MediaExercise>('n1')) });
    dto = await sure(skill, 'n1');
    expect(dto).toMatchObject({ phase: 'graded', given: { type: 'draw_canvas' }, result: { grade: 'recalled' } });
    expect(dto.result!.criteria.map((c) => c.criterion)).toEqual(['States the central idea correctly', 'Gives the reason it holds']);
    expect([calls('answer.grade') - before.text, calls('answer.grade_image') - before.image]).toEqual([0, 1]);
    expect(transferReceipts().map((r) => [r.nodeKey, r.itemId, r.grade, r.rating])).toEqual([['n1', 'tf1', 'recalled', null]]);

    // The other idea, in words: no picture is looked at.
    await asked(skill, 'n4');
    await answer(skill, 'n4', { itemId: 'tf1', response: { type: 'draw_canvas', strokes: [], text: 'A shop discount works the same way, because the idea is the same.' } });
    dto = await sure(skill, 'n4');
    expect(dto).toMatchObject({ phase: 'graded', result: { grade: 'recalled' } });
    expect([calls('answer.grade') - before.text, calls('answer.grade_image') - before.image]).toEqual([1, 1]);
  });

  it('says so when no call is left to judge a picture, and grades the saved answer when calls come back', async () => {
    const skill = await settled({ n1: { item: SKETCH, types: ['draw_canvas'] } });
    await asked(skill, 'n1');
    db().update(engineConfig).set({ dailyCallCap: 1 }).where(eq(engineConfig.id, 'default')).run();
    expect(await play(skill.id, 'n1')).toMatchObject({ phase: 'answer', noImageCall: true });
    await answer(skill, 'n1', { itemId: 'tf1', response: mediaBotAnswer(form<MediaExercise>('n1')) });
    let dto = await sure(skill, 'n1');
    expect(dto).toMatchObject({ phase: 'grading', result: null, error: expect.stringContaining('limit on AI calls') });
    expect(transferReceipts()).toHaveLength(0);
    db().update(engineConfig).set({ dailyCallCap: 5000 }).where(eq(engineConfig.id, 'default')).run();
    dto = await (await b.post(`/api/transfer/${skill.id}/n1/regrade`)).json();
    expect(dto).toMatchObject({ phase: 'graded', result: { grade: 'recalled' } });
  });

  it('keeps an uploaded picture with the question it answers, and only while that question is on offer', async () => {
    const skill = await settled({ n1: { item: PHOTO, types: ['upload_critique'] } });
    // Not on offer yet (it has not been checked), and never to another profile.
    expect((await upload(skill.id, 'n1', await png())).status).toBe(400);
    await asked(skill, 'n1');
    expect((await upload(skill.id, 'n1', await png(), await b.newProfile('Bo'))).status).toBe(404);
    expect((await upload(skill.id, 'n4', await png())).status).toBe(400);
    const picture: MediaUploadDto = await (await upload(skill.id, 'n1', await png())).json();
    const node = db().select().from(nodes).all().find((n) => n.skillId === skill.id && n.nodeKey === 'n1')!;
    expect(db().select().from(mediaAssets).all()).toMatchObject([{ id: picture.id, kind: 'upload', scope: `transfer:${node.id}`, itemId: 'tf1', lessonId: null, attemptId: null }]);
    // An answer may name only that picture.
    await answer(skill, 'n1', { itemId: 'tf1', response: { type: 'upload_critique', image_id: '01HZXW3K8Q9V7T2M4N6P8R0S1T' } }, 400);
    const images = calls('answer.grade_image');
    await answer(skill, 'n1', { itemId: 'tf1', response: { type: 'upload_critique', image_id: picture.id } });
    const dto = await sure(skill, 'n1');
    expect(dto).toMatchObject({ phase: 'graded', given: { type: 'upload_critique', image_id: picture.id }, result: { grade: 'recalled' } });
    expect(calls('answer.grade_image')).toBe(images + 1);
    expect(db().select().from(mediaAssets).all().map((p) => p.attemptId)).toEqual([db().select().from(attempts).all().find((a) => a.context === 'transfer')!.id]);
    // Answered: the question is closed, and so is its upload.
    expect((await upload(skill.id, 'n1', await png())).status).toBe(400);
  });
});

describe('a sound or picture form that does not pass its checks', () => {
  it('is left out when code can’t accept it, and the written question is asked as before', async () => {
    // A phrase that is in its own prompt is refused by the lesson's own check for a phrase said from memory.
    const bad = { type: 'speak_phrase', prompt_md: 'Say: practice makes progress.', answer: { phrase: 'Practice makes progress', language: 'en-US', shown: false }, accept: [], explanation_md: '', est_minutes: 2 };
    const skill = await settled({ n1: { item: bad, types: ['speak_phrase'] } });
    const dto = await asked(skill, 'n1');
    expect(versions('n1').map((v) => [v.status, (v.body as TransferBody).exercises.map((e) => e.id)])).toEqual([['published', ['t1']]]);
    expect(dto).toMatchObject({ phase: 'answer', exercise: { id: 't1' }, written: null });
  });

  it('is dropped when the reviewer turns it down, and the written question is reviewed and asked by itself', async () => {
    b.close();
    // A reviewer that rejects any transfer question that comes with a sound or picture form.
    const strict: MockFixture = (input) =>
      input?.content_kind === 'transfer_item' && input.content.exercises.length === 2
        ? { ...(demoVerify(input) as object), verdict: 'regenerate', regenerate_reason: 'The sound question asks for something else than the written one.' }
        : demoVerify(input);
    b = await makeBench({ fixtures: { 'content.verify': strict } });
    const skill = await settled({ n1: { item: TAP, types: ['rhythm_tap'] } });
    const dto = await asked(skill, 'n1');
    expect(versions('n1').map((v) => [v.status, (v.body as TransferBody).exercises.map((e) => e.id)])).toEqual([['rejected', ['t1', 'tf1']], ['published', ['t1']]]);
    expect(dto).toMatchObject({ phase: 'answer', exercise: { id: 't1', type: 'free_response' }, written: null });
    // The form can't be answered: it is not part of what was published.
    await answer(skill, 'n1', { itemId: 'tf1', response: fakeAudioResponse({ ...(TAP as object), id: 'tf1' } as AudioExercise) }, 409);
    expect((await answer(skill, 'n1', { text: FULL })).phase).toBe('confidence');
  });
});
