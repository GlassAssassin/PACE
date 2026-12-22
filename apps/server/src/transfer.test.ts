import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { demoVerify } from '@pace/ai';
import { TRANSFER_MISS_LINE, type DashboardDto, type SkillDetailDto, type TransferOfferDto, type TransferPlayDto } from '@pace/core';
import { attempts, contentVersions, eq, generationJobs, nodes, receipts, reviewCards, reviewLogs } from '@pace/db';
import { DAY, FULL, makeBench, type Bench } from './examTesting';

let b: Bench;
beforeEach(async () => {
  b = await makeBench();
});
afterEach(() => b.close());

const dashboard = async (profile?: string): Promise<DashboardDto> => (await b.call('/api/dashboard', { profile })).json();
const offer = async (): Promise<TransferOfferDto['offer']> => (await (await b.call('/api/transfer/offer')).json()).offer;
const play = async (skillId: string, nodeKey: string): Promise<TransferPlayDto> => (await b.call(`/api/transfer/${skillId}/${nodeKey}`)).json();
const windows = (d: DashboardDto) => d.overall.windows.map((w) => ({ days: w.days, reached: w.reached, measured: w.measured, recalled: w.recalled, unmeasured: w.unmeasured, tooSoon: w.tooSoon }));
const transferReceipts = () => b.services.db.select().from(receipts).all().filter((r) => r.kind === 'transfer');
const cards = () => b.services.db.select().from(reviewCards).all();
const schedule = () => cards().map((c) => [c.nodeKey, c.dueAt, c.reviewsDone, c.fsrs.stability]);

/** Moves the clock to just after the last card comes due and reviews everything, until every memory is well settled. */
async function settle(): Promise<void> {
  for (let round = 0; round < 8; round++) {
    const settled = cards().every((c) => c.fsrs.stability > 21 && c.reviewsDone >= 3);
    if (settled) return;
    const last = Math.max(...cards().map((c) => c.dueAt));
    b.advance((last - b.services.now()) / DAY + 0.01);
    await b.reviewAll();
  }
  throw new Error('The memories never settled.');
}

describe('the retention and come-back dashboard', () => {
  it('shows nothing, and guesses nothing, before anything is learned', async () => {
    const d = await dashboard();
    expect(d).toMatchObject({ overall: { taught: 0, cameBack: 0 }, transfer: { tried: 0 }, skills: [] });
    expect(windows(d)).toEqual([7, 30, 90].map((days) => ({ days, reached: 0, measured: 0, recalled: 0, unmeasured: 0, tooSoon: 0 })));
    expect(d.graderNote).toMatch(/unvalidated/);
    expect((await b.call('/api/dashboard', { profile: null })).status).toBe(400);
  });

  it('counts recall at each checkpoint as time passes, and says "unmeasured" where no review fell', async () => {
    const skill = await b.course();
    // A course with nothing learned yet is not on the dashboard.
    expect((await dashboard()).skills).toEqual([]);
    await b.play(skill.id, skill.lessons[0]!.id);
    await b.play(skill.id, skill.lessons[1]!.id);
    let d = await dashboard();
    expect(d.overall).toMatchObject({ taught: 4, cameBack: 0 });
    expect(windows(d).map((w) => w.tooSoon)).toEqual([4, 4, 4]);

    // Day 3: the first reviews. They came back, but it is still too soon for the 7-day checkpoint.
    b.advance(3);
    await b.reviewAll();
    d = await dashboard();
    expect(d.overall).toMatchObject({ taught: 4, cameBack: 4 });
    expect(windows(d)[0]).toMatchObject({ reached: 0, tooSoon: 4 });

    // Day 5: the checkpoint is reached, and nothing has been reviewed inside its window yet.
    b.advance(2);
    expect(windows(await dashboard())[0]).toMatchObject({ reached: 4, measured: 0, unmeasured: 4, tooSoon: 0 });

    // Day 12: the second reviews fall inside the 7-day window.
    b.advance(7);
    expect(await b.reviewAll()).toBe(4);
    d = await dashboard();
    expect(windows(d)[0]).toMatchObject({ reached: 4, measured: 4, recalled: 4, unmeasured: 0 });
    expect(windows(d)[1]).toMatchObject({ reached: 0, tooSoon: 4 });

    // A long gap with no reviews: the later checkpoints are reached and stay unmeasured. Nothing is guessed.
    b.advance(200);
    d = await dashboard();
    expect(windows(d)).toEqual([
      { days: 7, reached: 4, measured: 4, recalled: 4, unmeasured: 0, tooSoon: 0 },
      { days: 30, reached: 4, measured: 0, recalled: 0, unmeasured: 4, tooSoon: 0 },
      { days: 90, reached: 4, measured: 0, recalled: 0, unmeasured: 4, tooSoon: 0 },
    ]);
    expect(d.skills).toHaveLength(1);
    expect(d.skills[0]).toMatchObject({ id: skill.id, report: { taught: 4, cameBack: 4 }, transfer: { tried: 0 } });
    // The page never carries how much is overdue.
    expect(JSON.stringify(d)).not.toMatch(/overdue|due/i);
  });

  it('counts a missed review as missed, and a re-ask after it not at all', async () => {
    const skill = await b.course();
    await b.play(skill.id, skill.lessons[0]!.id);
    b.advance(5);
    const res = await b.post('/api/reviews/start', { mode: 'standard', minutes: 60 });
    let dto = await res.json();
    const act = async (action: unknown) => (await b.post(`/api/reviews/${dto.id}/act`, { action })).json();
    // The first card is missed (one word), then everything after is answered in full, including the re-ask.
    dto = await act({ type: 'answer', text: 'no' });
    dto = await act({ type: 'confidence', value: 50 });
    for (let i = 0; i < 20 && !dto.view.completed; i++) {
      const phase = dto.view.current.phase;
      dto = await act(phase === 'answer' ? { type: 'answer', text: FULL } : phase === 'confidence' ? { type: 'confidence', value: 70 } : { type: 'continue' });
    }
    const kinds = b.services.db.select().from(receipts).all().map((r) => `${r.kind}:${r.grade}`).sort();
    expect(kinds).toContain('relearn:recalled');
    const d = await dashboard();
    expect(d.overall.windows[0]).toMatchObject({ reached: 2, measured: 2, recalled: 1, missed: 1, partly: 0 });
  });

  it('belongs to one profile, and drops a deleted skill without a trace', async () => {
    const skill = await b.course();
    await b.play(skill.id, skill.lessons[0]!.id);
    b.advance(5);
    await b.reviewAll();
    expect((await dashboard()).overall).toMatchObject({ taught: 2, cameBack: 2 });
    const other = await b.newProfile('Grace');
    expect((await dashboard(other)).overall).toMatchObject({ taught: 0, cameBack: 0 });
    expect((await dashboard(other)).skills).toEqual([]);
    expect((await b.call(`/api/skills/${skill.id}`, { method: 'DELETE' })).status).toBe(200);
    const d = await dashboard();
    expect(d).toMatchObject({ overall: { taught: 0, cameBack: 0 }, skills: [] });
    expect(windows(d).every((w) => w.reached === 0 && w.unmeasured === 0 && w.tooSoon === 0)).toBe(true);
  });
});

describe('transfer questions', () => {
  it('is not offered until the memory is settled, and costs nothing until then', async () => {
    const skill = await b.mastered();
    expect(await offer()).toBeNull();
    await b.services.jobs.idle();
    expect(b.services.db.select().from(contentVersions).all().filter((v) => v.kind === 'transfer')).toEqual([]);
    expect(await play(skill.id, 'n1')).toMatchObject({ phase: 'closed', exercise: null });
    expect((await b.post(`/api/transfer/${skill.id}/n1/answer`, { text: FULL })).status).toBe(409);
    // A node with no transfer question in the course map is never asked: n2 is a fact, n3 a method.
    await settle();
    expect(await play(skill.id, 'n2')).toMatchObject({ phase: 'closed' });
    expect((await b.call(`/api/transfer/${skill.id}/n99`)).status).toBe(404);
  });

  it('is checked independently before it is offered, then graded as its own kind of evidence', async () => {
    const skill = await b.mastered();
    await settle();
    const verify = b.mock.requests.filter((r) => r.taskId === 'content.verify').length;
    // The first look sends the question for its review; it is offered once that is back.
    expect(await offer()).toBeNull();
    await b.services.jobs.idle();
    const first = await offer();
    expect(first).toMatchObject({ skillId: skill.id, nodeKey: 'n1' });
    expect(b.mock.requests.filter((r) => r.taskId === 'content.verify').length - verify).toBe(1);
    const version = b.services.db.select().from(contentVersions).all().filter((v) => v.kind === 'transfer');
    expect(version.map((v) => [v.status, v.verification.review?.verdict])).toEqual([['published', 'pass']]);
    const reviewInput = JSON.parse(b.mock.requests.filter((r) => r.taskId === 'content.verify').at(-1)!.inputJson);
    expect(reviewInput).toMatchObject({ mode: 'review', content_kind: 'transfer_item', node: { id: 'n1' } });

    let dto = await play(skill.id, 'n1');
    expect(dto).toMatchObject({ phase: 'answer', result: null, error: null, exercise: { id: 't1', type: 'free_response' } });
    expect(dto.exercise!.prompt_md).toContain('where outside this course');
    for (const secret of ['rubric', 'model_answer_md', 'States the central idea correctly', 'Sample claim']) expect(JSON.stringify(dto), secret).not.toContain(secret);

    const before = { schedule: schedule(), logs: b.services.db.select().from(reviewLogs).all().length, states: b.services.db.select().from(nodes).where(eq(nodes.skillId, skill.id)).all().map((n) => [n.nodeKey, n.state]) };
    // The answer is stored first; nothing is graded and nothing is said until the "how sure" pick.
    const grades = b.mock.requests.filter((r) => r.taskId === 'answer.grade').length;
    dto = await (await b.post(`/api/transfer/${skill.id}/n1/answer`, { text: 'It helps a bit.' })).json();
    expect(dto).toMatchObject({ phase: 'confidence', result: null });
    expect(transferReceipts()).toHaveLength(0);
    expect(b.mock.requests.filter((r) => r.taskId === 'answer.grade').length).toBe(grades);
    expect(b.services.db.select().from(attempts).all().filter((a) => a.context === 'transfer')).toHaveLength(1);
    // A second answer to the same question is refused.
    expect((await b.post(`/api/transfer/${skill.id}/n1/answer`, { text: FULL })).status).toBe(409);

    dto = await (await b.post(`/api/transfer/${skill.id}/n1/confidence`, { value: 70 })).json();
    // A miss is framed honestly: the memory is there, the new setting is what's missing.
    expect(dto).toMatchObject({ phase: 'graded', result: { grade: 'partial', line: TRANSFER_MISS_LINE } });
    expect(dto.result!.criteria.map((c) => c.status)).toEqual(['met', 'missed']);
    expect((await b.post(`/api/transfer/${skill.id}/n1/confidence`, { value: 70 })).status).toBe(409);

    // Its own kind of receipt, with no rating: the schedule, the review log and mastery are untouched.
    expect(transferReceipts().map((r) => [r.nodeKey, r.kind, r.grade, r.rating, r.confidence])).toEqual([['n1', 'transfer', 'partial', null, 70]]);
    expect(schedule()).toEqual(before.schedule);
    expect(b.services.db.select().from(reviewLogs).all()).toHaveLength(before.logs);
    expect(b.services.db.select().from(nodes).where(eq(nodes.skillId, skill.id)).all().map((n) => [n.nodeKey, n.state])).toEqual(before.states);
    // It is counted on the dashboard as its own measure, and not as a review.
    const d = await dashboard();
    expect(d.transfer).toEqual({ tried: 1, used: 0, partly: 1, notYet: 0 });
    expect(d.skills[0]!.transfer.tried).toBe(1);
    expect(d.overall.cameBack).toBe(4);

    // Asked at most once in thirty days: the offer moves on to the other idea, then comes back round.
    expect((await b.post(`/api/transfer/${skill.id}/n1/answer`, { text: FULL })).status).toBe(409);
    expect(await offer()).toBeNull();
    await b.services.jobs.idle();
    expect(await offer()).toMatchObject({ nodeKey: 'n4' });
    dto = await (await b.post(`/api/transfer/${skill.id}/n4/answer`, { text: 'I would use it when comparing two discounts in a shop, because the idea is the same.' })).json();
    dto = await (await b.post(`/api/transfer/${skill.id}/n4/confidence`, { value: null })).json();
    expect(dto).toMatchObject({ phase: 'graded', result: { grade: 'recalled', line: 'You used it in a new setting.' } });
    expect(transferReceipts().find((r) => r.nodeKey === 'n4')).toMatchObject({ confidence: null, rating: null });
    expect(await offer()).toBeNull();
    b.advance(29);
    expect(await offer()).toBeNull();
    b.advance(1.1);
    expect(await offer()).toMatchObject({ nodeKey: 'n1' });
    expect(await play(skill.id, 'n1')).toMatchObject({ phase: 'answer', result: null });
  });

  it('keeps the answer when grading fails, and belongs to one profile', async () => {
    const skill = await b.mastered();
    await settle();
    await offer();
    await b.services.jobs.idle();
    const other = await b.newProfile('Grace');
    expect((await (await b.call('/api/transfer/offer', { profile: other })).json()).offer).toBeNull();
    expect((await b.call(`/api/transfer/${skill.id}/n1`, { profile: other })).status).toBe(404);
    expect((await b.post(`/api/transfer/${skill.id}/n1/answer`, { text: FULL }, other)).status).toBe(404);
    await b.post(`/api/transfer/${skill.id}/n1/answer`, { text: FULL });
    b.mock.mode = 'adapter_error';
    let dto: TransferPlayDto = await (await b.post(`/api/transfer/${skill.id}/n1/confidence`, { value: 90 })).json();
    expect(dto).toMatchObject({ phase: 'grading', result: null, error: expect.stringContaining('Your answer is saved') });
    expect(transferReceipts()).toHaveLength(0);
    // While its answer waits for a grade, the question stays the one on offer.
    expect(await offer()).toMatchObject({ nodeKey: 'n1' });
    b.mock.mode = 'valid';
    dto = await (await b.post(`/api/transfer/${skill.id}/n1/regrade`)).json();
    expect(dto).toMatchObject({ phase: 'graded', result: { grade: 'recalled' } });
    expect((await b.post(`/api/transfer/${skill.id}/n1/regrade`)).status).toBe(409);
  });

  it('records a "not now", and does not offer the same question again for thirty days', async () => {
    const skill = await b.mastered();
    await settle();
    expect(await offer()).toBeNull();
    await b.services.jobs.idle();
    expect(await offer()).toMatchObject({ nodeKey: 'n1' });
    const node = (key: string) => b.services.db.select().from(nodes).where(eq(nodes.skillId, skill.id)).all().find((n) => n.nodeKey === key)!;
    const before = { schedule: schedule(), states: b.services.db.select().from(nodes).where(eq(nodes.skillId, skill.id)).all().map((n) => [n.nodeKey, n.state]), grader: b.mock.requests.filter((r) => r.taskId === 'answer.grade').length };
    // Only the profile it belongs to can put it away, and only a question that is on offer.
    const other = await b.newProfile('Grace');
    expect((await b.post(`/api/transfer/${skill.id}/n1/skip`, {}, other)).status).toBe(404);
    expect((await b.post(`/api/transfer/${skill.id}/n2/skip`)).status).toBe(409);
    expect(node('n1').transferSkippedAt).toBeNull();
    expect(await offer()).toMatchObject({ nodeKey: 'n1' });

    const res = await b.post(`/api/transfer/${skill.id}/n1/skip`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(node('n1').transferSkippedAt).toBe(b.services.now());
    // A skip is not an attempt: no answer, no receipt, no grader call, nothing on the dashboard, and no change to reviews or mastery.
    expect(b.services.db.select().from(attempts).all().filter((a) => a.context === 'transfer')).toEqual([]);
    expect(transferReceipts()).toEqual([]);
    expect(b.mock.requests.filter((r) => r.taskId === 'answer.grade').length).toBe(before.grader);
    expect((await dashboard()).transfer).toEqual({ tried: 0, used: 0, partly: 0, notYet: 0 });
    expect(schedule()).toEqual(before.schedule);
    expect(b.services.db.select().from(nodes).where(eq(nodes.skillId, skill.id)).all().map((n) => [n.nodeKey, n.state])).toEqual(before.states);
    // The question is put away: it can't be answered now, or skipped twice.
    expect(await play(skill.id, 'n1')).toMatchObject({ phase: 'closed' });
    expect((await b.post(`/api/transfer/${skill.id}/n1/answer`, { text: FULL })).status).toBe(409);
    expect((await b.post(`/api/transfer/${skill.id}/n1/skip`)).status).toBe(409);

    // The offer moves on to the other idea. Skipped too, nothing is offered: not the next day, and not on day 29.
    expect(await offer()).toBeNull();
    await b.services.jobs.idle();
    expect(await offer()).toMatchObject({ nodeKey: 'n4' });
    expect((await b.post(`/api/transfer/${skill.id}/n4/skip`)).status).toBe(200);
    for (const days of [1, 10, 18]) {
      b.advance(days);
      expect(await offer()).toBeNull();
    }
    // Thirty days after the skip it comes round again, exactly as it would after an answer.
    b.advance(1.1);
    expect(await offer()).toMatchObject({ nodeKey: 'n1' });
    expect(await play(skill.id, 'n1')).toMatchObject({ phase: 'answer' });
    // An answer that is stored and waiting for its grade is never skipped.
    expect((await b.post(`/api/transfer/${skill.id}/n1/answer`, { text: FULL })).status).toBe(200);
    expect((await b.post(`/api/transfer/${skill.id}/n1/skip`)).status).toBe(409);
    expect(await offer()).toMatchObject({ nodeKey: 'n1' });
  });

  it('can be put away from the question’s own page, with the same effect as from Today’s card', async () => {
    const skill = await b.mastered();
    await settle();
    expect(await offer()).toBeNull();
    await b.services.jobs.idle();
    expect(await offer()).toMatchObject({ nodeKey: 'n1' });
    // The learner has followed the card to the question itself: it is on screen, waiting for an answer.
    const open = await play(skill.id, 'n1');
    expect(open).toMatchObject({ phase: 'answer', result: null, error: null });
    expect(open.exercise).not.toBeNull();
    const before = { schedule: schedule(), grader: b.mock.requests.filter((r) => r.taskId === 'answer.grade').length };
    // "Not now", pressed there. Whatever was typed and not sent is not part of it.
    expect((await b.post(`/api/transfer/${skill.id}/n1/skip`, { text: 'half an answer that was never sent' })).status).toBe(200);
    // The same as on Today: the idea rests for thirty days, and nothing else is recorded anywhere.
    expect(b.services.db.select().from(nodes).where(eq(nodes.skillId, skill.id)).all().find((n) => n.nodeKey === 'n1')!.transferSkippedAt).toBe(b.services.now());
    expect(b.services.db.select().from(attempts).all().filter((a) => a.context === 'transfer')).toEqual([]);
    expect(transferReceipts()).toEqual([]);
    expect(b.mock.requests.filter((r) => r.taskId === 'answer.grade').length).toBe(before.grader);
    expect(schedule()).toEqual(before.schedule);
    expect((await dashboard()).transfer).toEqual({ tried: 0, used: 0, partly: 0, notYet: 0 });
    // The page has no question to show any more, an answer sent from it now is refused, and Today's card is not about this idea.
    expect(await play(skill.id, 'n1')).toMatchObject({ phase: 'closed', result: null });
    expect((await b.post(`/api/transfer/${skill.id}/n1/answer`, { text: FULL })).status).toBe(409);
    await offer();
    await b.services.jobs.idle();
    expect(await offer()).toMatchObject({ nodeKey: 'n4' });
    b.advance(29);
    expect(await play(skill.id, 'n1')).toMatchObject({ phase: 'closed' });
    b.advance(1.1);
    expect(await play(skill.id, 'n1')).toMatchObject({ phase: 'answer' });
  });

  it('stops the check of a transfer question when its skill is deleted', async () => {
    const skill = await b.mastered();
    await settle();
    b.mock.delayMs = 40;
    expect(await offer()).toBeNull();
    await new Promise((r) => setTimeout(r, 15));
    const prepare = () => b.services.db.select().from(generationJobs).all().filter((j) => j.kind === 'transfer.prepare');
    expect(prepare().map((j) => j.status)).toEqual(['running']);
    expect((await b.call(`/api/skills/${skill.id}`, { method: 'DELETE' })).status).toBe(200);
    await b.services.jobs.idle();
    expect(prepare()).toEqual([]);
    expect(b.services.db.select().from(contentVersions).all().filter((v) => v.kind === 'transfer')).toEqual([]);
  });

  it('never asks a question its independent review rejects', async () => {
    b.close();
    b = await makeBench({
      fixtures: {
        'content.verify': (input) =>
          input.content_kind === 'transfer_item'
            ? { verdict: 'regenerate', mode: 'review', resolutions: [], issues: [], patches: [], regenerate_reason: 'The question cannot be answered from the idea.', checked_summary: '', warnings: [] }
            : demoVerify(input),
      },
    });
    const skill: SkillDetailDto = await b.mastered();
    await settle();
    for (let i = 0; i < 4; i++) {
      expect(await offer()).toBeNull();
      await b.services.jobs.idle();
    }
    const versions = b.services.db.select().from(contentVersions).all().filter((v) => v.kind === 'transfer');
    expect(versions.map((v) => v.status)).toEqual(['rejected', 'rejected']);
    // One review each, and no more: a rejected question is not sent again.
    expect(b.mock.requests.filter((r) => r.taskId === 'content.verify' && JSON.parse(r.inputJson).content_kind === 'transfer_item')).toHaveLength(2);
    expect(await play(skill.id, 'n1')).toMatchObject({ phase: 'closed' });
    expect((await b.post(`/api/transfer/${skill.id}/n1/answer`, { text: FULL })).status).toBe(409);
  });
});
