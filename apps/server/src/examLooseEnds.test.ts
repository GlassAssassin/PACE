// Three loose ends of a level exam, through the real routes:
//
//   - the grading job holds exactly the AI calls it makes, whatever the answers are;
//   - a sitting that code grades by itself is graded at once, with the day's calls used up;
//   - a written exam is sat once: leaving the page comes back to the same sitting, and a sitting
//     that is given up uses the exam.
//
// Sound, picture and stroke-order answers have their own benches: `examMedia.test.ts` and
// `strokeExams.test.ts` hold the same count for those mixes.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { demoGrade, type MockFixture } from '@pace/ai';
import type { ExamBody, ExamSittingDto, LevelCheckDto, SkillDetailDto, TodayDto } from '@pace/core';
import { attempts, contentVersions, engineConfig, eq, examAttempts, exams, generationJobs, nodes, profiles, receipts, reviewCards, taskInstances } from '@pace/db';
import { LIMIT_MESSAGE } from './dto';
import { closeExpiredSittings } from './exams';
import { FULL, makeBench, percentOf, UNREADABLE, unreadableGrader, type Bench } from './examTesting';

let b: Bench;
beforeEach(async () => {
  b = await makeBench();
});
afterEach(() => b.close());

const MIN = 60_000;
/** The demo exam's four questions are planned at 3, 1, 3 and 3 minutes: 10 planned, 15 allowed, 23 with extra time. */
const ALLOWED = 15 * MIN;
const GRACE = 15_000;
const db = () => b.services.db;
const level1 = async (skillId: string): Promise<LevelCheckDto> => (await (await b.call(`/api/skills/${skillId}/exams`)).json())[0];
const sitting = async (id: string): Promise<ExamSittingDto> => (await b.call(`/api/exams/${id}`)).json();
const row = (id: string) => db().select().from(examAttempts).where(eq(examAttempts.id, id)).get()!;
const gradeJobs = () => db().select().from(generationJobs).all().filter((j) => j.kind === 'exam.grade');
const graderCalls = () => b.mock.requests.filter((r) => r.taskId === 'answer.grade').length;
const examReceipts = () => db().select().from(receipts).all().filter((r) => r.kind === 'exam');
const today = async (): Promise<TodayDto> => (await b.call('/api/today?mode=standard&minutes=30')).json();
const setCap = (calls: number, tokens = 10_000_000) => db().update(engineConfig).set({ dailyCallCap: calls, dailyOutputTokenCap: tokens }).where(eq(engineConfig.id, 'default')).run();
const usedToday = () => b.services.budget.usageToday().calls;
const questions = (): ExamBody['exercises'] => {
  const exam = db().select().from(exams).all().find((e) => e.mode === 'level_exam')!;
  return (db().select().from(contentVersions).where(eq(contentVersions.id, exam.currentVersionId!)).get()!.body as ExamBody).exercises;
};

async function written(skill: SkillDetailDto): Promise<LevelCheckDto> {
  expect((await b.post(`/api/skills/${skill.id}/levels/L1/exam/prepare`)).status).toBe(200);
  await b.services.jobs.idle();
  return level1(skill.id);
}
async function start(skill: SkillDetailDto): Promise<ExamSittingDto> {
  const res = await b.post(`/api/skills/${skill.id}/levels/L1/exam/start`);
  expect(res.status).toBe(201);
  return res.json();
}
type How = 'full' | 'idk' | 'blank';
/** Answers the question on screen: in full, with "I don't know", or (for a question in words) with an answer that has nothing in it. */
async function answer(dto: ExamSittingDto, how: How = 'full'): Promise<ExamSittingDto> {
  const e = dto.question!.exercise;
  const full = e.type === 'short_answer' ? { type: 'short_answer', text: 'Personalized' } : e.type === 'worked_problem' ? { type: 'worked_problem', text: 'ten percent first, then build up to it', final: percentOf(e.prompt_md) } : { type: e.type, text: FULL };
  const res = await b.post(`/api/exams/${dto.id}/answer`, how === 'idk' ? { itemId: e.id, idk: true } : { itemId: e.id, response: full });
  expect(res.status).toBe(200);
  return res.json();
}
/** Answers every question as `how` says for its number and its type, and hands the sitting in. Grading is not waited for. */
async function handedIn(skill: SkillDetailDto, how: (n: number, type: string) => How): Promise<ExamSittingDto> {
  let dto = await start(skill);
  while (dto.question) dto = await answer(dto, how(dto.question.number, dto.question.exercise.type));
  const res = await b.post(`/api/exams/${dto.id}/submit`);
  expect(res.status).toBe(200);
  return res.json();
}
/** True for a question that code grades by itself: a typed word. */
const byCode = (type: string): boolean => type === 'short_answer';

describe('the calls a sitting’s grading holds', () => {
  const MIXES: [string, (n: number, type: string) => How][] = [
    ['every question answered in full', () => 'full'],
    ['only the first question answered, the rest "I don’t know"', (n) => (n === 1 ? 'full' : 'idk')],
    ['the questions in words answered, the typed one not known', (_n, type) => (byCode(type) ? 'idk' : 'full')],
    ['only the typed question answered', (_n, type) => (byCode(type) ? 'full' : 'idk')],
    ['nothing known at all', () => 'idk'],
  ];

  it.each(MIXES)('are exactly the calls it makes: %s', async (_name, how) => {
    const skill = await b.mastered();
    await written(skill);
    const before = graderCalls();
    const dto = await handedIn(skill, how);
    await b.services.jobs.idle();
    const made = graderCalls() - before;
    // Two readings for each answer in words that holds something, and none for anything else.
    const inWords = questions().filter((e, i) => !byCode(e.type) && how(i + 1, e.type) === 'full').length;
    expect(made).toBe(2 * inWords);
    expect(gradeJobs().map((j) => [j.status, j.reservedCalls, j.usedCalls])).toEqual([['succeeded', made, made]]);
    expect((await sitting(dto.id)).status).toBe('graded');
    // Every reading was made inside the job's own reservation.
    const readings = db().select().from(taskInstances).all().filter((t) => t.taskId === 'answer.grade' && t.idempotencyKey.includes(':exam:'));
    expect(readings).toHaveLength(made);
    expect(readings.every((t) => t.jobId === gradeJobs()[0]!.id)).toBe(true);
  });

  it('are enough by themselves: with exactly that many calls left today it is graded, and with one fewer it waits and sends nothing', async () => {
    const skill = await b.mastered();
    await written(skill);
    const before = graderCalls();
    // Three answers in words: six readings. Five calls are left today.
    setCap(usedToday() + 5);
    const dto = await handedIn(skill, () => 'full');
    await b.services.jobs.idle();
    expect(gradeJobs().map((j) => [j.status, j.reservedCalls, j.usedCalls])).toEqual([['paused', 6, 0]]);
    expect(gradeJobs()[0]!.error).toContain('Daily cap');
    expect(graderCalls()).toBe(before);
    expect(await sitting(dto.id)).toMatchObject({ status: 'grading', error: null, job: { status: 'paused' } });

    // Exactly the six it holds: it is graded to the end. It never asks for a call on top of its own (that used to stop it here).
    setCap(usedToday() + 6);
    b.services.jobs.resumePaused();
    await b.services.jobs.idle();
    expect(gradeJobs().map((j) => [j.status, j.reservedCalls, j.usedCalls])).toEqual([['succeeded', 6, 6]]);
    expect(graderCalls() - before).toBe(6);
    expect(await sitting(dto.id)).toMatchObject({ status: 'graded', result: { outcome: 'passed' } });
    // The day's allowance is now used to the last call, and not past it.
    expect(b.services.budget.check(1).ok).toBe(false);
  });
});

describe('a grading job that is stopped part-way', () => {
  it('counts a reading that is already in, and carries on holding only the calls that are left', async () => {
    b.close();
    // The day's limit on output is reached during the very first reading. A call that is held is still refused by that limit.
    let readings = 0;
    let armed = false;
    const grader: MockFixture = (input) => {
      if (armed) {
        readings++;
        if (readings === 1) setCap(5000, 1);
      }
      return demoGrade(input);
    };
    b = await makeBench({ fixtures: { 'answer.grade': grader } });
    const skill = await b.mastered();
    await written(skill);
    armed = true;
    const dto = await handedIn(skill, () => 'full');
    await b.services.jobs.idle();
    // One reading of the first answer is in; its second was refused. Nothing is graded yet, and the reading is counted as made.
    expect(readings).toBe(1);
    expect(gradeJobs().map((j) => [j.status, j.reservedCalls, j.usedCalls])).toEqual([['paused', 6, 1]]);
    expect(examReceipts()).toHaveLength(0);
    expect(row(dto.id).status).toBe('grading');

    // Five readings are left, and five calls are left today: enough. The reading that is in is not made again.
    setCap(usedToday() + 5);
    b.services.jobs.resumePaused();
    await b.services.jobs.idle();
    expect(readings).toBe(6);
    expect(gradeJobs().map((j) => [j.status, j.reservedCalls, j.usedCalls])).toEqual([['succeeded', 6, 6]]);
    expect(await sitting(dto.id)).toMatchObject({ status: 'graded', result: { outcome: 'passed' } });
  });

  it('does not make the second reading of an answer the first could not read: the call it held for that goes unused', async () => {
    b.close();
    b = await makeBench({ fixtures: { 'answer.grade': unreadableGrader } });
    const skill = await b.mastered();
    await written(skill);
    const before = graderCalls();
    let dto = await start(skill);
    // The first answer is one the grader says it cannot read; the others are answered in full.
    const first = dto.question!.exercise;
    dto = await (await b.post(`/api/exams/${dto.id}/answer`, { itemId: first.id, response: { type: first.type, text: `${FULL} ${UNREADABLE}` } })).json();
    while (dto.question) dto = await answer(dto);
    expect((await b.post(`/api/exams/${dto.id}/submit`)).status).toBe(200);
    await b.services.jobs.idle();
    // Six were held, which is all that could be known beforehand. Five were made: an unreadable first reading settles its answer.
    expect(graderCalls() - before).toBe(5);
    expect(gradeJobs().map((j) => [j.status, j.reservedCalls, j.usedCalls])).toEqual([['succeeded', 6, 6]]);
    expect(await sitting(dto.id)).toMatchObject({ status: 'graded', result: { outcome: 'deferred' } });
    // The call that was held and not made is free again for other work.
    setCap(usedToday() + 1);
    expect(b.services.budget.check(1).ok).toBe(true);
  });

  it('asks for only what is left when the learner has it graded again', async () => {
    const skill = await b.mastered();
    await written(skill);
    const dto = await handedIn(skill, () => 'full');
    await b.services.jobs.idle();
    expect(gradeJobs().map((j) => j.status)).toEqual(['succeeded']);
    // A graded sitting takes no second grading.
    expect((await b.post(`/api/exams/${dto.id}/regrade`)).status).toBe(409);
    // The sitting is put back as one whose grading stopped before its third answer had its second reading.
    db().update(examAttempts).set({ status: 'grading', error: 'Grading didn’t finish.', answers: row(dto.id).answers.map((a, i) => (i === 2 ? { ...a, receiptId: null } : a)) }).where(eq(examAttempts.id, dto.id)).run();
    db().delete(receipts).where(eq(receipts.attemptId, row(dto.id).answers[2]!.attemptId)).run();
    db().delete(taskInstances).where(eq(taskInstances.idempotencyKey, `grade:${row(dto.id).answers[2]!.attemptId}:exam:2`)).run();
    expect((await b.post(`/api/exams/${dto.id}/regrade`)).status).toBe(200);
    await b.services.jobs.idle();
    // One answer was left, with its first reading still on record: one call.
    expect(gradeJobs().map((j) => [j.status, j.reservedCalls, j.usedCalls])).toEqual([
      ['succeeded', 6, 6],
      ['succeeded', 1, 1],
    ]);
    expect((await sitting(dto.id)).status).toBe('graded');
  });
});

describe('a sitting that code grades by itself', () => {
  it('is graded at once with the day’s calls used up, and while a plan limit is in force', async () => {
    const skill = await b.mastered();
    await written(skill);
    const before = graderCalls();
    // No AI call is left today, and a plan limit pauses all AI work as well.
    setCap(1);
    b.services.engine.pausedUntil = Date.now() + 3_600_000;
    expect(b.services.budget.check(1).ok).toBe(false);
    // The typed question is answered (code compares it); everything else is "I don't know" (code records it).
    const dto = await handedIn(skill, (_n, type) => (byCode(type) ? 'full' : 'idk'));
    await b.services.jobs.idle();
    expect(gradeJobs().map((j) => [j.status, j.reservedCalls, j.error])).toEqual([['succeeded', 0, null]]);
    expect(graderCalls()).toBe(before);
    // Today says a result is ready, not that something is waiting.
    expect((await today()).exams).toMatchObject([{ subject: 'exam', kind: 'result', attemptId: dto.id }]);
    const graded = await sitting(dto.id);
    expect(graded).toMatchObject({ status: 'graded', error: null, result: { outcome: 'failed' } });
    expect(graded.result!.items.map((i) => i.grade).sort()).toEqual(['lapsed', 'lapsed', 'lapsed', 'recalled']);
    expect(examReceipts().every((r) => r.graderIdentity === 'code')).toBe(true);
  });

  it('is graded at once when the clock hands it in with nobody looking', async () => {
    const skill = await b.mastered();
    await written(skill);
    const before = graderCalls();
    let dto = await start(skill);
    // "I don't know" up to the typed question, which is answered; then the time runs out.
    while (dto.question && !byCode(dto.question.exercise.type)) dto = await answer(dto, 'idk');
    dto = await answer(dto, 'full');
    setCap(1);
    b.tick(ALLOWED + GRACE + 1);
    expect(closeExpiredSittings(b.services)).toBe(1);
    await b.services.jobs.idle();
    expect(gradeJobs().map((j) => [j.status, j.reservedCalls])).toEqual([['succeeded', 0]]);
    expect(graderCalls()).toBe(before);
    expect(row(dto.id)).toMatchObject({ status: 'graded', endedBy: 'time' });
  });

  it('still waits, as it should, when one answer does need a grader', async () => {
    const skill = await b.mastered();
    await written(skill);
    const before = graderCalls();
    b.services.engine.pausedUntil = Date.now() + 3_600_000;
    const dto = await handedIn(skill, (n) => (n === 1 ? 'full' : 'idk'));
    await b.services.jobs.idle();
    expect(gradeJobs().map((j) => [j.status, j.reservedCalls, j.error])).toEqual([['paused', 2, LIMIT_MESSAGE]]);
    expect(graderCalls()).toBe(before);
    expect(row(dto.id).status).toBe('grading');
    b.services.engine.pausedUntil = null;
    b.services.jobs.resumePaused();
    await b.services.jobs.idle();
    expect(graderCalls() - before).toBe(2);
    expect(row(dto.id).status).toBe('graded');
  });
});

describe('one sitting for each written exam', () => {
  const pause = (id: string) => b.post(`/api/exams/${id}/pause`, {});
  const resume = (id: string) => b.post(`/api/exams/${id}/resume`);
  /** Asks to start the exam again, as the course page, Today or a second window would. */
  const again = (skill: SkillDetailDto) => b.post(`/api/skills/${skill.id}/levels/L1/exam/start`);
  const extraTime = (on: boolean) => {
    const me = db().select().from(profiles).where(eq(profiles.id, b.profileId)).get()!;
    db().update(profiles).set({ settings: { ...me.settings, extendedTime: on } }).where(eq(profiles.id, b.profileId)).run();
  };

  it('comes back to the same sitting after the page is left, with its clock still running and the pause it has had', async () => {
    const skill = await b.mastered();
    expect((await written(skill)).exam).toMatchObject({ state: 'ready', timeAllowedMinutes: 15 });
    let dto = await start(skill);
    const startedAt = row(dto.id).startedAt!;
    dto = await answer(dto);
    b.tick(2 * MIN);
    expect((await pause(dto.id)).status).toBe(200);
    b.tick(1 * MIN);
    expect((await resume(dto.id)).status).toBe(200);
    const second = (await sitting(dto.id)).question!.exercise.id;
    expect((await b.post(`/api/exams/${dto.id}/draft`, { itemId: second, response: { type: 'short_answer', text: 'person' }, pauses: 1 })).status).toBe(200);

    // The page is closed. Nothing is sent, and three more minutes pass.
    b.tick(3 * MIN);
    // The course page and Today both lead back to it, and neither offers a fresh start.
    expect((await level1(skill.id)).exam).toMatchObject({ state: 'open', attemptId: dto.id, timeAllowedMinutes: null });
    expect((await today()).exams).toMatchObject([{ kind: 'open', attemptId: dto.id, minutesLeft: 10, paused: false }]);
    // Asking to start the exam gives back that sitting: not a new one (200, not 201), not a new clock, not new pauses.
    const res = await again(skill);
    expect(res.status).toBe(200);
    const back: ExamSittingDto = await res.json();
    expect(back).toMatchObject({ id: dto.id, status: 'open', answered: 1, oneSitting: true, question: { number: 2 }, draft: { itemId: second, response: { type: 'short_answer', text: 'person' } } });
    // Five minutes of exam time are gone (the paused minute is not one of them), and one of the two pauses is used.
    expect(back.clock).toMatchObject({ allowedMinutes: 15, remainingMs: ALLOWED - 5 * MIN, pause: { used: 1, times: 2, pausedMs: MIN, leftMs: 9 * MIN, paused: false } });
    expect(row(dto.id)).toMatchObject({ startedAt, deadlineAt: startedAt + ALLOWED + MIN, pauseCount: 1, pausedMs: MIN });
    expect(db().select().from(examAttempts).all()).toHaveLength(1);

    // Left again and come back to, twice more: still the one sitting, with less time each time.
    b.tick(4 * MIN);
    expect(await (await again(skill)).json()).toMatchObject({ id: dto.id, clock: { remainingMs: ALLOWED - 9 * MIN, pause: { used: 1 } } });
    expect(await (await again(skill)).json()).toMatchObject({ id: dto.id, clock: { remainingMs: ALLOWED - 9 * MIN } });
    expect(db().select().from(examAttempts).all()).toHaveLength(1);
    // And it can be finished.
    dto = await sitting(dto.id);
    while (dto.question) dto = await answer(dto);
    expect((await b.post(`/api/exams/${dto.id}/submit`)).status).toBe(200);
    await b.services.jobs.idle();
    expect(await sitting(dto.id)).toMatchObject({ status: 'graded', result: { outcome: 'passed' } });
  });

  it('finds the sitting handed in when the clock ran out while the learner was away: there is no second go', async () => {
    const skill = await b.mastered();
    await written(skill);
    let dto = await start(skill);
    dto = await answer(dto);
    // Away for an hour. The server's own timer hands the sitting in as it stood.
    b.tick(60 * MIN);
    expect(closeExpiredSittings(b.services)).toBe(1);
    expect(row(dto.id)).toMatchObject({ status: 'grading', endedBy: 'time' });
    // Coming back, the exam cannot be started: the sitting is being graded, and then it has its result.
    const res = await again(skill);
    expect(res.status).toBe(409);
    expect(db().select().from(examAttempts).all()).toHaveLength(1);
    await b.services.jobs.idle();
    expect((await level1(skill.id)).exam).toMatchObject({ state: 'failed', attemptId: dto.id, sittings: 1 });
    expect((await again(skill)).status).toBe(409);
    expect(await sitting(dto.id)).toMatchObject({ status: 'graded', endedBy: 'time', result: { outcome: 'failed', timedOut: true, unanswered: 3 } });
    // After a result the rule is what it always was: a new exam, with new questions, can be written and sat.
    const first = questions().map((e) => e.prompt_md);
    expect((await written(skill)).exam.state).toBe('ready');
    expect(questions().map((e) => e.prompt_md).some((p) => first.includes(p))).toBe(false);
    expect((await start(skill)).clock!.remainingMs).toBe(ALLOWED);
  });

  it('finds an untouched sitting closed when the clock ran out while away, and that exam used up', async () => {
    const skill = await b.mastered();
    await written(skill);
    const dto = await start(skill);
    b.tick(60 * MIN);
    // Nothing was answered or typed, so nothing is graded. It was still that exam's one sitting.
    expect((await level1(skill.id)).exam).toMatchObject({ state: 'left', attemptId: dto.id, sittings: 0 });
    expect(row(dto.id)).toMatchObject({ status: 'abandoned', endedBy: 'time' });
    expect(gradeJobs()).toHaveLength(0);
    expect(examReceipts()).toHaveLength(0);
    expect((await again(skill)).status).toBe(409);
    expect(await sitting(dto.id)).toMatchObject({ status: 'abandoned', endedBy: 'time', oneSitting: true, result: null });
  });

  it('comes back to an extended-time sitting on its longer clock, whatever the accommodation is set to by then', async () => {
    const skill = await b.mastered();
    await written(skill);
    extraTime(true);
    expect((await level1(skill.id)).exam).toMatchObject({ timeAllowedMinutes: 23, extendedTime: true });
    let dto = await start(skill);
    expect(dto.clock).toMatchObject({ allowedMinutes: 23, extendedTime: true, remainingMs: 23 * MIN, pause: { minutes: 15 } });
    dto = await answer(dto);
    // Sixteen minutes on: past where a standard sitting would have ended. The page was closed all that time.
    b.tick(16 * MIN);
    expect(closeExpiredSittings(b.services)).toBe(0);
    let back: ExamSittingDto = await (await again(skill)).json();
    expect(back).toMatchObject({ id: dto.id, status: 'open', answered: 1, clock: { allowedMinutes: 23, extendedTime: true, remainingMs: 7 * MIN } });
    // The accommodation is switched off meanwhile: the sitting keeps the time it started with.
    extraTime(false);
    expect((await pause(dto.id)).status).toBe(200);
    b.tick(12 * MIN);
    expect((await resume(dto.id)).status).toBe(200);
    b.tick(2 * MIN);
    back = await (await again(skill)).json();
    expect(back).toMatchObject({ id: dto.id, clock: { allowedMinutes: 23, extendedTime: true, remainingMs: 5 * MIN, pause: { used: 1, pausedMs: 12 * MIN, leftMs: 3 * MIN } } });
    expect(db().select().from(examAttempts).all()).toHaveLength(1);
    // Its own deadline, with its grace, is the one that is kept.
    b.tick(5 * MIN + GRACE + 1);
    expect(closeExpiredSittings(b.services)).toBe(1);
    expect(row(dto.id)).toMatchObject({ status: 'grading', endedBy: 'time' });
  });

  it('uses the written exam when a sitting is given up: no result, nothing against any idea, and a new exam for another try', async () => {
    const skill = await b.mastered();
    await written(skill);
    const first = questions().map((e) => e.prompt_md);
    const mastery = () => db().select({ key: nodes.nodeKey, state: nodes.state }).from(nodes).where(eq(nodes.skillId, skill.id)).all();
    const cards = () => db().select().from(reviewCards).all();
    const [masteryBefore, cardsBefore] = [mastery(), cards()];
    let dto = await start(skill);
    dto = await answer(dto);
    dto = await answer(dto, 'idk');
    // Given up while paused: the pause ends there, and the sitting is closed for good.
    expect((await pause(dto.id)).status).toBe(200);
    b.tick(MIN);
    const res = await b.post(`/api/exams/${dto.id}/abandon`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'abandoned', endedBy: 'learner', oneSitting: true, question: null, result: null, clock: { remainingMs: 0, pause: { used: 1, pausedMs: MIN } } });
    await b.services.jobs.idle();
    // Nothing is graded and nothing is recorded: no job, no receipt, no change to any idea or its review card. The two stored answers are just kept.
    expect(gradeJobs()).toHaveLength(0);
    expect(examReceipts()).toHaveLength(0);
    expect(db().select().from(attempts).all().filter((a) => a.context === 'exam')).toHaveLength(2);
    expect(mastery()).toEqual(masteryBefore);
    expect(cards()).toEqual(cardsBefore);
    // It is not a result (no sitting is counted, the project stays locked) and it cannot be undone or gone back into.
    expect(await level1(skill.id)).toMatchObject({ exam: { state: 'left', attemptId: dto.id, sittings: 0, questions: null }, capstone: { state: 'locked' } });
    // (The time-up request only ever says where the sitting stands: it changes nothing here.)
    expect(await (await b.post(`/api/exams/${dto.id}/timeup`, {})).json()).toMatchObject({ status: 'abandoned', result: null });
    for (const path of ['answer', 'pause', 'resume', 'submit', 'abandon']) expect((await b.post(`/api/exams/${dto.id}/${path}`, { itemId: 'x3', idk: true })).status, path).toBe(409);
    expect((await b.post(`/api/exams/${dto.id}/draft`, { itemId: 'x3', response: { type: 'free_recall', text: 'more' } })).status).toBe(409);
    expect((await again(skill)).status).toBe(409);
    expect(db().select().from(examAttempts).all()).toHaveLength(1);

    // Today offers a new exam once, in the words it uses after any sitting that was not a pass, and "not now" puts that away.
    expect((await today()).exams).toMatchObject([{ subject: 'exam', kind: 'retake', attemptId: dto.id }]);
    expect((await b.post(`/api/exams/${dto.id}/retake/later`)).status).toBe(200);
    expect((await today()).exams).toEqual([]);
    expect((await level1(skill.id)).exam.state).toBe('left');

    // Another try is a newly written exam: new questions, the full time and both pauses.
    expect((await written(skill)).exam).toMatchObject({ state: 'ready', questions: 4, timeAllowedMinutes: 15 });
    expect(questions().map((e) => e.prompt_md).some((p) => first.includes(p))).toBe(false);
    const fresh = await start(skill);
    expect(fresh.id).not.toBe(dto.id);
    expect(fresh.clock).toMatchObject({ remainingMs: ALLOWED, pause: { used: 0, leftMs: 10 * MIN } });
  });

  it('keeps another profile out of a sitting it tries to come back to or give up', async () => {
    const skill = await b.mastered();
    await written(skill);
    const dto = await start(skill);
    const other = await b.newProfile('Grace');
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/exam/start`, {}, other)).status).toBe(404);
    expect((await b.post(`/api/exams/${dto.id}/abandon`, {}, other)).status).toBe(404);
    expect(row(dto.id).status).toBe('open');
  });
});
