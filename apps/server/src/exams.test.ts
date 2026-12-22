import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { demoVerify } from '@pace/ai';
import { EXAM_NOT_VERIFIED, examBuildTask, normalizePrompt, type ExamBody, type ExamPauseDto, type ExamSittingDto, type LevelCheckDto, type SkillDetailDto, type TodayDto } from '@pace/core';
import { attempts, capstoneSubmissions, contentVersions, engineConfig, eq, examAttempts, exams, generationJobs, nodes, profiles, receipts, reviewCards, reviewLogs, skills } from '@pace/db';
import { LIMIT_MESSAGE } from './dto';
import { closeExpiredSittings, createExamSweep, EXAM_SWEEP_MS, requeueLostGrading } from './exams';
import { FULL, makeBench, percentOf, UNREADABLE, unreadableGrader, type Bench } from './examTesting';

let b: Bench;
beforeEach(async () => {
  b = await makeBench();
});
afterEach(() => b.close());

/** Things that must never reach the browser before an exam is graded. */
const SECRETS = ['model_answer_md', 'canonical', '"rubric"', 'explanation_md', 'A complete answer states the idea', 'Personalized', 'States the central idea correctly', 'final_answer_md', '"grade"'];
const checks = async (skillId: string, profile?: string): Promise<LevelCheckDto[]> => (await b.call(`/api/skills/${skillId}/exams`, { profile })).json();
const level1 = async (skillId: string): Promise<LevelCheckDto> => (await checks(skillId))[0]!;
const sitting = async (id: string): Promise<ExamSittingDto> => (await b.call(`/api/exams/${id}`)).json();
const examRow = () => b.services.db.select().from(exams).all().find((e) => e.mode === 'level_exam')!;
const examReceipts = () => b.services.db.select().from(receipts).all().filter((r) => r.kind === 'exam');
const calls = (taskId: string) => b.mock.requests.filter((r) => r.taskId === taskId).length;

/** Makes a sitting one from before a written exam could be sat only once: its stored policy does not hold the rule. */
const beforeOneSitting = (id: string): void => {
  const { one_sitting: _rule, ...policy } = b.services.db.select().from(examAttempts).where(eq(examAttempts.id, id)).get()!.policy;
  b.services.db.update(examAttempts).set({ policy }).where(eq(examAttempts.id, id)).run();
};

/** Has the first level's exam written and checked. */
async function written(skill: SkillDetailDto): Promise<LevelCheckDto> {
  const res = await b.post(`/api/skills/${skill.id}/levels/L1/exam/prepare`);
  expect(res.status).toBe(200);
  expect((await res.json())[0].exam.state).toBe('writing');
  await b.services.jobs.idle();
  return level1(skill.id);
}
async function start(skill: SkillDetailDto): Promise<ExamSittingDto> {
  const res = await b.post(`/api/skills/${skill.id}/levels/L1/exam/start`);
  expect(res.status).toBe(201);
  return res.json();
}
/** Answers the question on screen: in full, or with "I don't know" when `knows` says no for its number. */
async function answer(dto: ExamSittingDto, knows: (n: number) => boolean = () => true): Promise<ExamSittingDto> {
  const q = dto.question!;
  const e = q.exercise;
  const response = e.type === 'short_answer' ? { type: 'short_answer', text: 'Personalized' } : e.type === 'worked_problem' ? { type: 'worked_problem', text: 'ten percent first, then build up to it', final: percentOf(e.prompt_md) } : { type: e.type, text: FULL };
  const res = await b.post(`/api/exams/${dto.id}/answer`, knows(q.number) ? { itemId: e.id, response } : { itemId: e.id, idk: true });
  expect(res.status, JSON.stringify(q).slice(0, 160)).toBe(200);
  const next: ExamSittingDto = await res.json();
  // Nothing about the answer comes back, and no key is sent with the next question.
  for (const secret of SECRETS) expect(JSON.stringify(next), secret).not.toContain(secret);
  expect(next.result).toBeNull();
  return next;
}
/** Sits the whole exam and hands it in. */
async function sit(skill: SkillDetailDto, knows: (n: number) => boolean = () => true): Promise<ExamSittingDto> {
  let dto = await start(skill);
  while (dto.question) dto = await answer(dto, knows);
  const res = await b.post(`/api/exams/${dto.id}/submit`);
  expect(res.status).toBe(200);
  expect((await res.json()).status).toBe('grading');
  await b.services.jobs.idle();
  return sitting(dto.id);
}

describe('level exams', () => {
  it('is offered only once every idea is taught and most are mastered', async () => {
    const skill = await b.course();
    expect(await level1(skill.id)).toMatchObject({ levelKey: 'L1', readiness: { total: 4, taught: 0, mastered: 0, needed: 3, ready: false }, exam: { state: 'not_ready' }, capstone: { state: 'locked' }, achieved: false });
    await b.play(skill.id, skill.lessons[0]!.id);
    await b.play(skill.id, skill.lessons[1]!.id);
    expect((await level1(skill.id)).readiness).toMatchObject({ taught: 4, mastered: 0, ready: false });
    // Not ready means it can't be written, and nothing was spent trying.
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/exam/prepare`)).status).toBe(409);
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/exam/start`)).status).toBe(409);
    expect(calls('exam.build')).toBe(0);
    b.advance(3);
    await b.reviewAll();
    expect(await level1(skill.id)).toMatchObject({ readiness: { taught: 4, mastered: 4, ready: true }, exam: { state: 'offer' } });
    // A level that is only an outline has no exam.
    expect((await checks(skill.id)).map((l) => l.levelKey)).not.toContain('L3');
    expect((await b.post(`/api/skills/${skill.id}/levels/L3/exam/prepare`)).status).toBe(404);
  });

  it('is written, checked blind and reviewed, then taken and passed under its policy', async () => {
    const skill = await b.mastered();
    const before = { verify: calls('content.verify'), grade: calls('answer.grade') };
    const ready = await written(skill);
    expect(ready.exam).toMatchObject({ state: 'ready', questions: 4, sittings: 0, failure: null });
    expect(ready.policy).toEqual({ minOverall: 0.8, minComponent: 0.65, capstoneMin: 0.8 });

    // One call writes it, one answers every question without the keys, one reviews the whole exam.
    expect(calls('exam.build')).toBe(1);
    expect(calls('content.verify') - before.verify).toBe(2);
    const version = b.services.db.select().from(contentVersions).where(eq(contentVersions.ownerId, examRow().id)).all();
    expect(version.map((v) => [v.kind, v.status])).toEqual([['exam', 'published']]);
    expect(version[0]!.verification.review?.verdict).toBe('pass');
    expect(version[0]!.verification.solve?.comparison.map((x) => x.agreement).sort()).toEqual(['match', 'match', 'needs_judgment', 'needs_judgment']);
    const body = version[0]!.body as ExamBody;
    expect(body.exercises.map((e) => [e.node_id, e.type, e.hints.length])).toEqual([['n1', 'free_recall', 0], ['n2', 'short_answer', 0], ['n3', 'worked_problem', 0], ['n4', 'free_recall', 0]]);
    // The blind solver saw the questions and nothing else.
    const solve = JSON.parse(b.mock.requests.filter((r) => r.taskId === 'content.verify').at(-2)!.inputJson);
    expect(solve).toMatchObject({ mode: 'solve', content_kind: 'exam' });
    for (const secret of ['model_answer_md', 'canonical', 'rubric', 'explanation_md', 'final_answer_md']) expect(JSON.stringify(solve.solve_items)).not.toContain(secret);
    // Writing it again is refused while it waits to be taken.
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/exam/prepare`)).status).toBe(409);

    const due = b.services.db.select().from(reviewCards).all().map((c) => [c.nodeKey, c.dueAt, c.reviewsDone]);
    const logs = b.services.db.select().from(reviewLogs).all().length;
    let dto = await start(skill);
    expect(dto).toMatchObject({ status: 'open', total: 4, answered: 0, question: { number: 1 }, result: null, policy: { minOverall: 0.8, minComponent: 0.65 }, levelName: 'Foundations' });
    for (const secret of SECRETS) expect(JSON.stringify(dto), secret).not.toContain(secret);
    // Handing in is refused until every question has an answer.
    expect((await b.post(`/api/exams/${dto.id}/submit`)).status).toBe(409);
    while (dto.question) dto = await answer(dto);
    expect(dto).toMatchObject({ answered: 4, question: null, status: 'open' });
    // Every answer is stored, and nothing has been graded: no receipt, and no grader call.
    expect(b.services.db.select().from(attempts).all().filter((a) => a.context === 'exam')).toHaveLength(4);
    expect(examReceipts()).toHaveLength(0);
    expect(calls('answer.grade')).toBe(before.grade);

    expect((await b.post(`/api/exams/${dto.id}/submit`)).status).toBe(200);
    await b.services.jobs.idle();
    dto = await sitting(dto.id);
    expect(dto).toMatchObject({ status: 'graded', error: null, result: { outcome: 'passed', overall: 1, deferredReason: null, revisit: [], levelAchieved: false } });
    expect(dto.result!.components).toEqual([{ id: 'x1', label: 'Key ideas', weight: 1, score: 1, met: true, questions: 4, graded: 4, recalled: 4 }]);
    // Now, and only now, the keys and explanations are shown.
    expect(dto.result!.items.map((i) => [i.number, i.grade])).toEqual([[1, 'recalled'], [2, 'recalled'], [3, 'recalled'], [4, 'recalled']]);
    expect(dto.result!.items[1]).toMatchObject({ answer_md: 'Personalized', yourAnswer: 'Personalized' });
    expect(dto.result!.items[0]!.explanation_md).toContain('Demo mode');

    // Every grade is a receipt on the idea it tested. The typed answer was marked by code;
    // each open answer was read by two independent graders.
    const written4 = examReceipts();
    expect(written4.map((r) => [r.nodeKey, r.grade, r.graderIdentity === 'code']).sort()).toEqual([['n1', 'recalled', false], ['n2', 'recalled', true], ['n3', 'recalled', false], ['n4', 'recalled', false]]);
    expect(calls('answer.grade') - before.grade).toBe(6);
    const row = b.services.db.select().from(examAttempts).where(eq(examAttempts.id, dto.id)).get()!;
    expect(row).toMatchObject({ status: 'graded', passed: true, policy: { id: 'level_exam_v1', min_overall: 0.8, min_component: 0.65, retake: 'new_items' } });
    expect(row.componentScores).toHaveLength(1);
    // An exam never moves the review schedule.
    expect(b.services.db.select().from(reviewCards).all().map((c) => [c.nodeKey, c.dueAt, c.reviewsDone])).toEqual(due);
    expect(b.services.db.select().from(reviewLogs).all()).toHaveLength(logs);

    // Passing opens the capstone, and a passed exam is not written or taken again.
    expect(await level1(skill.id)).toMatchObject({ exam: { state: 'passed', attemptId: dto.id, sittings: 1 }, capstone: { state: 'offer' }, achieved: false });
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/exam/prepare`)).status).toBe(409);
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/exam/start`)).status).toBe(409);
  });

  it('puts a fail plainly, says what to go back over, and is retaken with new questions', async () => {
    const skill = await b.mastered();
    await written(skill);
    const first = await sit(skill, (n) => n === 2 || n === 3);
    // Two of four: an overall of 0.5 is under the 0.8 the policy asks for.
    expect(first).toMatchObject({ status: 'graded', result: { outcome: 'failed', overall: 0.5 } });
    expect(first.result!.components[0]).toMatchObject({ score: 0.5, met: false, recalled: 2 });
    expect(first.result!.revisit.map((r) => r.nodeKey)).toEqual(['n1', 'n4']);
    expect(first.result!.revisit[0]).toMatchObject({ title: expect.stringContaining('Sample idea'), lessonId: skill.lessons[0]!.id });
    expect(first.result!.items.map((i) => i.grade)).toEqual(['lapsed', 'recalled', 'recalled', 'lapsed']);
    // "I don't know" is marked by code and costs no grader call; it is still a receipt on its idea.
    expect(examReceipts().filter((r) => r.grade === 'lapsed').map((r) => [r.nodeKey, r.graderIdentity]).sort()).toEqual([['n1', 'code'], ['n4', 'code']]);
    // A missed exam question is not a missed review: nothing decays and nothing is rescheduled.
    expect(b.services.db.select().from(nodes).where(eq(nodes.skillId, skill.id)).all().filter((n) => n.state === 'mastered')).toHaveLength(4);
    expect(b.services.db.select().from(examAttempts).get()).toMatchObject({ passed: false });

    // The same exam can't be sat twice. A retake is a new exam, written and checked like the first.
    const failed = await level1(skill.id);
    expect(failed).toMatchObject({ exam: { state: 'failed', sittings: 1 }, capstone: { state: 'locked' } });
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/exam/start`)).status).toBe(409);
    const builds = calls('exam.build');
    const again = await written(skill);
    expect(again.exam).toMatchObject({ state: 'ready', questions: 4 });
    expect(calls('exam.build')).toBe(builds + 1);
    const versions = b.services.db.select().from(contentVersions).where(eq(contentVersions.ownerId, examRow().id)).all().sort((x, y) => x.version - y.version);
    expect(versions.map((v) => v.status)).toEqual(['superseded', 'published']);
    const [old, fresh] = versions.map((v) => (v.body as ExamBody).exercises.map((e) => normalizePrompt(e.prompt_md)));
    expect(fresh!.filter((p) => old!.includes(p))).toEqual([]);
    // The builder was told what the learner has already met, including the first exam's questions.
    const input = JSON.parse(b.mock.requests.filter((r) => r.taskId === 'exam.build').at(-1)!.inputJson);
    expect(input).toMatchObject({ mode: 'level_exam', sitting_no: 2 });
    expect(input.practice_digest.some((p: string) => p.startsWith('Demo exam 1'))).toBe(true);

    const second = await sit(skill);
    expect(second).toMatchObject({ status: 'graded', result: { outcome: 'passed', overall: 1 } });
    expect(second.id).not.toBe(first.id);
    expect(await level1(skill.id)).toMatchObject({ exam: { state: 'passed', sittings: 2 }, capstone: { state: 'offer' } });
    // The first sitting's result is still there to look at.
    expect(await sitting(first.id)).toMatchObject({ status: 'graded', result: { outcome: 'failed' } });
  });

  it('keeps a sitting to the profile it belongs to', async () => {
    const skill = await b.mastered();
    await written(skill);
    const dto = await start(skill);
    const other = await b.newProfile('Grace');
    expect((await b.call(`/api/skills/${skill.id}/exams`, { profile: other })).status).toBe(404);
    expect((await b.call(`/api/exams/${dto.id}`, { profile: other })).status).toBe(404);
    expect((await b.post(`/api/exams/${dto.id}/answer`, { itemId: dto.question!.exercise.id, idk: true }, other)).status).toBe(404);
    expect((await b.post(`/api/exams/${dto.id}/submit`, {}, other)).status).toBe(404);
    expect((await b.post(`/api/exams/${dto.id}/abandon`, {}, other)).status).toBe(404);
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/exam/prepare`, {}, other)).status).toBe(404);
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/exam/start`, {}, other)).status).toBe(404);
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/capstone/submit`, { text: FULL }, other)).status).toBe(404);
    // Nothing the other profile tried left a mark.
    expect(await sitting(dto.id)).toMatchObject({ status: 'open', answered: 0 });
    expect(b.services.db.select().from(attempts).all().filter((a) => a.context === 'exam')).toHaveLength(0);
  });

  it('refuses a repeated, late or misdirected answer, and a second hand-in', async () => {
    const skill = await b.mastered();
    await written(skill);
    let dto = await start(skill);
    const firstItem = dto.question!.exercise.id;
    // Starting again returns the sitting under way instead of a second one.
    expect((await (await b.post(`/api/skills/${skill.id}/levels/L1/exam/start`)).json()).id).toBe(dto.id);
    expect((await b.post(`/api/exams/${dto.id}/answer`, { itemId: 'x9', idk: true })).status).toBe(409);
    expect((await b.post(`/api/exams/${dto.id}/answer`, { itemId: firstItem, response: { type: 'short_answer', text: 'wrong kind' } })).status).toBe(400);
    expect((await b.post(`/api/exams/${dto.id}/answer`, { itemId: firstItem })).status).toBe(400);
    dto = await answer(dto);
    // The same question again: refused, and the first answer stands.
    expect((await b.post(`/api/exams/${dto.id}/answer`, { itemId: firstItem, idk: true })).status).toBe(409);
    expect((await sitting(dto.id)).answered).toBe(1);
    while (dto.question) dto = await answer(dto);
    expect((await b.post(`/api/exams/${dto.id}/answer`, { itemId: firstItem, idk: true })).status).toBe(409);
    expect((await b.post(`/api/exams/${dto.id}/regrade`)).status).toBe(409);

    const [one, two] = await Promise.all([b.post(`/api/exams/${dto.id}/submit`), b.post(`/api/exams/${dto.id}/submit`)]);
    expect([one.status, two.status].sort()).toEqual([200, 409]);
    expect((await b.post(`/api/exams/${dto.id}/answer`, { itemId: firstItem, idk: true })).status).toBe(409);
    expect((await b.post(`/api/exams/${dto.id}/abandon`)).status).toBe(409);
    await b.services.jobs.idle();
    const graded = await sitting(dto.id);
    expect(graded).toMatchObject({ status: 'graded', result: { outcome: 'passed' } });
    expect(examReceipts()).toHaveLength(4);

    // Grading the same sitting again changes nothing: no new receipt, no new call, the same result.
    const gradeCalls = calls('answer.grade');
    b.services.jobs.enqueue({ kind: 'exam.grade', profileId: b.profileId, ref: { kind: 'exam', id: examRow().id }, params: { attemptId: dto.id }, priority: 0, reservedCalls: 1 });
    await b.services.jobs.idle();
    expect(examReceipts()).toHaveLength(4);
    expect(calls('answer.grade')).toBe(gradeCalls);
    expect(await sitting(dto.id)).toEqual(graded);
    expect((await b.post(`/api/exams/${dto.id}/submit`)).status).toBe(409);
    expect((await b.post(`/api/exams/${dto.id}/regrade`)).status).toBe(409);
  });

  it('drops an exam that was written for a request that has since been replaced', async () => {
    const skill = await b.mastered();
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/exam/prepare`)).status).toBe(200);
    // While it is being written, a second request is refused rather than run beside the first.
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/exam/prepare`)).status).toBe(409);
    await b.services.jobs.idle();
    const exam = examRow();
    const stored = () => b.services.db.select().from(contentVersions).where(eq(contentVersions.ownerId, exam.id)).all().length;
    expect(stored()).toBe(1);
    // A result that arrives after the exam has moved on to a newer run is stale, and is not stored.
    b.services.db.update(exams).set({ status: 'generating', run: 2 }).where(eq(exams.id, exam.id)).run();
    b.mock.delayMs = 20;
    const running = b.services.tasks.run(examBuildTask, { profileId: b.profileId, ref: { kind: 'exam', id: exam.id } });
    await new Promise((r) => setTimeout(r, 5));
    b.services.db.update(exams).set({ run: 3 }).where(eq(exams.id, exam.id)).run();
    expect((await running).status).toBe('stale');
    expect(stored()).toBe(1);
  });

  it('leaves a sitting that is given up without a trace on any idea, and closes its written exam', async () => {
    const skill = await b.mastered();
    await written(skill);
    let dto = await start(skill);
    dto = await answer(dto);
    const res = await b.post(`/api/exams/${dto.id}/abandon`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'abandoned', question: null, result: null, oneSitting: true });
    expect(examReceipts()).toHaveLength(0);
    expect((await b.post(`/api/exams/${dto.id}/answer`, { itemId: 'x2', idk: true })).status).toBe(409);
    expect((await b.post(`/api/exams/${dto.id}/submit`)).status).toBe(409);
    // It was the one sitting that written exam gets: the exam cannot be started again, and a new one can be written.
    expect((await level1(skill.id)).exam).toMatchObject({ state: 'left', sittings: 0, attemptId: dto.id });
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/exam/start`)).status).toBe(409);
    await written(skill);
    expect((await sit(skill)).result).toMatchObject({ outcome: 'passed' });
  });

  it('still lets a sitting from before that rule be left with its exam waiting, as it always could', async () => {
    const skill = await b.mastered();
    await written(skill);
    let dto = await start(skill);
    dto = await answer(dto);
    beforeOneSitting(dto.id);
    expect(await sitting(dto.id)).toMatchObject({ status: 'open', oneSitting: false });
    expect(await (await b.post(`/api/exams/${dto.id}/abandon`)).json()).toMatchObject({ status: 'abandoned', oneSitting: false });
    expect(examReceipts()).toHaveLength(0);
    // The written exam was never graded, so it can still be sat.
    expect((await level1(skill.id)).exam).toMatchObject({ state: 'ready', sittings: 0 });
    expect((await sit(skill)).result).toMatchObject({ outcome: 'passed' });
  });

  it('keeps the answers when grading fails, and grades them when asked again', async () => {
    const skill = await b.mastered();
    await written(skill);
    let dto = await start(skill);
    while (dto.question) dto = await answer(dto);
    b.mock.mode = 'adapter_error';
    await b.post(`/api/exams/${dto.id}/submit`);
    await b.services.jobs.idle();
    dto = await sitting(dto.id);
    expect(dto).toMatchObject({ status: 'grading', result: null, error: expect.stringContaining('Your answers are saved') });
    for (const secret of SECRETS) expect(JSON.stringify(dto), secret).not.toContain(secret);
    expect((await level1(skill.id)).exam.state).toBe('grading');
    b.mock.mode = 'valid';
    expect((await b.post(`/api/exams/${dto.id}/regrade`)).status).toBe(200);
    await b.services.jobs.idle();
    expect(await sitting(dto.id)).toMatchObject({ status: 'graded', error: null, result: { outcome: 'passed' } });
    expect(examReceipts()).toHaveLength(4);
  });

  it('does not publish an exam whose independent review fails twice', async () => {
    b.close();
    // A reviewer that always asks for the exam to be written again.
    b = await makeBench({
      fixtures: {
        'content.verify': (input) =>
          input.mode === 'review' && input.content_kind === 'exam'
            ? { verdict: 'regenerate', mode: 'review', resolutions: [], issues: [], patches: [], regenerate_reason: 'The questions repeat the lessons.', checked_summary: '', warnings: [] }
            : demoVerify(input),
      },
    });
    const skill = await b.mastered();
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/exam/prepare`)).status).toBe(200);
    await b.services.jobs.idle();
    // Written twice, rejected twice, never published: there is nothing to sit.
    expect(calls('exam.build')).toBe(2);
    const versions = b.services.db.select().from(contentVersions).where(eq(contentVersions.ownerId, examRow().id)).all();
    expect(versions.map((v) => v.status)).toEqual(['rejected', 'rejected']);
    // The second attempt was told what the reviewer found.
    expect(JSON.parse(b.mock.requests.filter((r) => r.taskId === 'exam.build').at(-1)!.inputJson).verifier_feedback).toBe('The questions repeat the lessons.');
    const check = await level1(skill.id);
    // The learner is told in fixed words; the reviewer's own text stays in the record.
    expect(check.exam).toMatchObject({ state: 'stopped', failure: EXAM_NOT_VERIFIED, questions: null });
    expect(JSON.stringify(check)).not.toContain('repeat the lessons');
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/exam/start`)).status).toBe(409);
    // Trying again starts a new run.
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/exam/prepare`)).status).toBe(200);
    await b.services.jobs.idle();
    expect(calls('exam.build')).toBe(4);
  });

  it('applies a reviewer\'s correction as a new version, and reviews that version once more', async () => {
    b.close();
    let reviews = 0;
    b = await makeBench({
      fixtures: {
        'content.verify': (input) => {
          if (input.mode !== 'review' || input.content_kind !== 'exam') return demoVerify(input);
          reviews++;
          // The first review corrects one key; the review of the corrected version passes it.
          if (input.patched_version) return demoVerify(input);
          return {
            verdict: 'fix',
            mode: 'review',
            resolutions: [],
            issues: [{ id: 'i1', target: 'exercise', target_id: 'x2', severity: 'major', type: 'wrong_answer_key', explanation: 'A common spelling is not accepted.', suggested_fix: 'Accept it.' }],
            patches: [{ issue_id: 'i1', target: 'exercise', id: 'x2', field: 'accept', value_json: JSON.stringify(['personalised', 'personalized!']) }],
            regenerate_reason: null,
            checked_summary: 'One key corrected.',
            warnings: [],
          };
        },
      },
    });
    const skill = await b.mastered();
    const ready = await written(skill);
    expect(ready.exam.state).toBe('ready');
    expect(reviews).toBe(2);
    const versions = b.services.db.select().from(contentVersions).where(eq(contentVersions.ownerId, examRow().id)).all().sort((x, y) => x.version - y.version);
    expect(versions.map((v) => [v.status, !!v.verification.patchedFrom])).toEqual([['superseded', false], ['published', true]]);
    expect((versions[1]!.body as ExamBody).exercises.find((e) => e.id === 'x2')!.accept).toEqual(['personalised', 'personalized!']);
    // One build only: a correction is not a rewrite.
    expect(calls('exam.build')).toBe(1);
    expect((await sit(skill)).result).toMatchObject({ outcome: 'passed' });
  });
});

describe('capstones', () => {
  it('opens after the exam, is graded by its rubric, and completes the level', async () => {
    const skill = await b.mastered();
    await written(skill);
    // Locked until the exam is passed.
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/capstone/prepare`)).status).toBe(409);
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/capstone/submit`, { text: FULL })).status).toBe(409);
    await sit(skill);
    const verify = calls('content.verify');
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/capstone/prepare`)).status).toBe(200);
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/capstone/prepare`)).status).toBe(409);
    await b.services.jobs.idle();
    let check = await level1(skill.id);
    expect(check.capstone).toMatchObject({ state: 'ready', result: null, brief: { title: 'A small sample project', estMinutes: 20 } });
    expect(check.capstone.brief!.criteria.map((c) => [c.points, c.core])).toEqual([[4, true], [2, false], [2, false]]);
    // The brief has nothing for a blind solver to answer, so it gets the review only.
    expect(calls('content.verify') - verify).toBe(1);
    const brief = b.services.db.select().from(contentVersions).all().find((v) => v.kind === 'capstone')!;
    expect(brief).toMatchObject({ status: 'published', verification: { solve: { resolutions: [] }, review: { verdict: 'pass' } } });

    // Too thin: the core idea is there, the rest is not. Half the points is under the 0.8 it needs.
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/capstone/submit`, { text: '' })).status).toBe(400);
    const states = () => b.services.db.select().from(nodes).where(eq(nodes.skillId, skill.id)).all().map((n) => [n.nodeKey, n.state]);
    const before = states();
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/capstone/submit`, { text: 'A short note.' })).status).toBe(200);
    await b.services.jobs.idle();
    check = await level1(skill.id);
    expect(check.capstone).toMatchObject({ state: 'not_yet', result: { passed: false, points: 4, outOf: 8, text: 'A short note.' } });
    expect(check.capstone.result!.criteria.map((c) => c.status)).toEqual(['met', 'missed', 'missed']);
    expect(check.achieved).toBe(false);
    // The capstone's receipt belongs to the capstone, not to any one idea.
    expect(examReceipts().filter((r) => r.nodeKey === 'capstone:L1')).toHaveLength(1);
    expect(states()).toEqual(before);

    // Handed in again, in full.
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/capstone/submit`, { text: 'I checked a real discount in a shop, worked it through step by step, and explained why the method fits.' })).status).toBe(200);
    await b.services.jobs.idle();
    check = await level1(skill.id);
    expect(check).toMatchObject({ capstone: { state: 'passed', result: { passed: true, points: 8, outOf: 8 } }, exam: { state: 'passed' }, achieved: true });
    expect(b.services.db.select().from(capstoneSubmissions).all().map((s) => [s.status, s.passed]).sort()).toEqual([['graded', false], ['graded', true]]);
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/capstone/submit`, { text: FULL })).status).toBe(409);
    // The exam's own result now says the level is complete.
    const examSitting = await sitting((await level1(skill.id)).exam.attemptId!);
    expect(examSitting.result!.levelAchieved).toBe(true);
  });
});

const MIN = 60_000;
/** The demo exam's four questions are planned at 3, 1, 3 and 3 minutes: 10 planned, 15 allowed, 23 with extra time. */
const ALLOWED = 15 * MIN;
const GRACE = 15_000;
/** A sitting may be paused twice, for ten minutes in all (fifteen with extra time). */
const PAUSE = 10 * MIN;
/** The pause part of a sitting's clock before any pause has been taken. */
const FRESH: ExamPauseDto = { paused: false, canPause: true, times: 2, used: 0, minutes: 10, leftMs: PAUSE, pausedMs: 0 };
const row = (id: string) => b.services.db.select().from(examAttempts).where(eq(examAttempts.id, id)).get()!;
const examAnswers = () => b.services.db.select().from(attempts).all().filter((a) => a.context === 'exam');
const jobs = (kind: string) => b.services.db.select().from(generationJobs).all().filter((j) => j.kind === kind);
const today = async (mode = 'standard', profile?: string): Promise<TodayDto> => (await b.call(`/api/today?mode=${mode}&minutes=30`, { profile })).json();
const extraTime = (on: boolean) => {
  const me = b.services.db.select().from(profiles).where(eq(profiles.id, b.profileId)).get()!;
  b.services.db.update(profiles).set({ settings: { ...me.settings, extendedTime: on } }).where(eq(profiles.id, b.profileId)).run();
};

describe('timed sittings', () => {
  it('holds the clock on the server: the learner is told how long beforehand, and every window sees the same time left', async () => {
    const skill = await b.mastered();
    const ready = await written(skill);
    expect(ready.exam).toMatchObject({ state: 'ready', questions: 4, timeAllowedMinutes: 15, extendedTime: false });
    // A start and a deadline sent by the browser are not read: there is nowhere for them to go.
    const res = await b.post(`/api/skills/${skill.id}/levels/L1/exam/start`, { startedAt: 1, deadlineAt: 9_999_999_999_999, timing: { allowed_minutes: 600 } });
    expect(res.status).toBe(201);
    let dto: ExamSittingDto = await res.json();
    const startedAt = b.services.now();
    expect(dto).toMatchObject({ clock: { allowedMinutes: 15, extendedTime: false, remainingMs: ALLOWED, pause: FRESH }, endedBy: null, draft: null });
    expect(row(dto.id)).toMatchObject({ startedAt, deadlineAt: startedAt + ALLOWED, timing: { planned_minutes: 10, standard_minutes: 15, allowed_minutes: 15, extended_time: false, grace_ms: GRACE } });
    // The browser is given time left, never a time of day to compare with its own clock.
    expect(JSON.stringify(dto)).not.toContain(String(startedAt + ALLOWED));
    expect((await level1(skill.id)).exam).toMatchObject({ state: 'open', timeAllowedMinutes: null });

    // Four and a half minutes on, a reload and a second tab are told the same thing.
    b.tick(4.5 * MIN);
    const [one, two] = [await sitting(dto.id), await sitting(dto.id)];
    expect(one.clock).toEqual({ allowedMinutes: 15, extendedTime: false, remainingMs: 10.5 * MIN, pause: FRESH });
    expect(two.clock).toEqual(one.clock);
    // "Start" from another window opens the same sitting on the same clock, not a new one.
    const again = await b.post(`/api/skills/${skill.id}/levels/L1/exam/start`);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ id: dto.id, clock: { remainingMs: 10.5 * MIN } });
    expect(b.services.db.select().from(examAttempts).all()).toHaveLength(1);

    // Answering never moves the deadline, and each response brings the server's own figure.
    b.tick(30_000);
    dto = await answer(one);
    expect(dto.clock!.remainingMs).toBe(10 * MIN);
    expect(row(dto.id).deadlineAt).toBe(startedAt + ALLOWED);
    // Extra time switched on part-way does not change a sitting that has started.
    extraTime(true);
    expect((await sitting(dto.id)).clock).toEqual({ allowedMinutes: 15, extendedTime: false, remainingMs: 10 * MIN, pause: FRESH });
    // Before the time is up, the clock cannot be used to hand in an unfinished exam.
    expect((await b.post(`/api/exams/${dto.id}/timeup`)).status).toBe(409);
    expect((await b.post(`/api/exams/${dto.id}/submit`)).status).toBe(409);
    expect(row(dto.id).status).toBe('open');

    while (dto.question) dto = await answer(dto);
    expect((await b.post(`/api/exams/${dto.id}/submit`)).status).toBe(200);
    await b.services.jobs.idle();
    const graded = await sitting(dto.id);
    expect(graded).toMatchObject({ status: 'graded', endedBy: 'learner', clock: { allowedMinutes: 15, remainingMs: 0 }, result: { outcome: 'passed', timedOut: false, unanswered: 0 } });
    expect(graded.result!.items.every((i) => !i.unanswered)).toBe(true);
  });

  it('gives extra time to a learner who has asked for it, fixed when the sitting starts', async () => {
    const skill = await b.mastered();
    extraTime(true);
    expect((await written(skill)).exam).toMatchObject({ state: 'ready', timeAllowedMinutes: 23, extendedTime: true });
    let dto = await start(skill);
    expect(dto.clock).toEqual({ allowedMinutes: 23, extendedTime: true, remainingMs: 23 * MIN, pause: { ...FRESH, minutes: 15, leftMs: 15 * MIN } });
    expect(row(dto.id)).toMatchObject({ deadlineAt: b.services.now() + 23 * MIN, timing: { standard_minutes: 15, allowed_minutes: 23, extended_time: true } });
    // Past the standard time, and still open: an answer is taken.
    b.tick(ALLOWED + GRACE + 1);
    dto = await answer(dto);
    expect(dto).toMatchObject({ status: 'open', answered: 1 });
    // Switching it off part-way takes nothing away either.
    extraTime(false);
    expect((await sitting(dto.id)).clock).toMatchObject({ allowedMinutes: 23, extendedTime: true });
    expect((await answer(dto)).status).toBe('open');
  });

  it('takes an answer up to the end of the grace, refuses one after it, and grades what was already stored', async () => {
    const skill = await b.mastered();
    await written(skill);
    let dto = await start(skill);
    dto = await answer(dto);
    dto = await answer(dto);
    const grader = calls('answer.grade');
    // The very end of the grace: the deadline has passed, the time left reads zero, and an answer is still taken.
    b.tick(ALLOWED + GRACE);
    dto = await answer(dto);
    expect(dto).toMatchObject({ status: 'open', answered: 3, clock: { remainingMs: 0 } });
    const last = dto.question!.exercise;
    // One millisecond later it is refused, whatever it says, and the sitting is handed in as it stood.
    b.tick(1);
    const late = await b.post(`/api/exams/${dto.id}/answer`, { itemId: last.id, response: { type: last.type, text: FULL } });
    expect(late.status).toBe(409);
    expect((await late.json()).error).toContain('The time for this exam is up');
    expect(row(dto.id)).toMatchObject({ status: 'grading', endedBy: 'time', draft: null });
    // The late answer was not stored anywhere; the three before it were.
    expect(examAnswers()).toHaveLength(3);
    expect(jobs('exam.grade')).toHaveLength(1);
    for (const path of ['answer', 'draft']) expect((await b.post(`/api/exams/${dto.id}/${path}`, { itemId: last.id, response: { type: last.type, text: FULL } })).status).toBe(409);
    expect((await b.post(`/api/exams/${dto.id}/abandon`)).status).toBe(409);

    await b.services.jobs.idle();
    const graded = await sitting(dto.id);
    // Three of four right and one unanswered: 0.75 is under the 0.8 a pass needs.
    expect(graded).toMatchObject({ status: 'graded', endedBy: 'time', result: { outcome: 'failed', overall: 0.75, timedOut: true, unanswered: 1 } });
    expect(graded.result!.items.map((i) => [i.grade, i.unanswered])).toEqual([['recalled', false], ['recalled', false], ['recalled', false], [null, true]]);
    expect(graded.result!.components[0]).toMatchObject({ questions: 4, graded: 4, recalled: 3, met: true });
    // The unanswered question has no receipt: it says nothing about its idea, and is not something to go back over.
    expect(examReceipts().map((r) => r.nodeKey).sort()).toEqual(['n1', 'n2', 'n3']);
    expect(graded.result!.revisit).toEqual([]);
    expect(calls('answer.grade') - grader).toBe(4);
    expect(b.services.db.select().from(nodes).where(eq(nodes.skillId, skill.id)).all().filter((n) => n.state === 'mastered')).toHaveLength(4);
    // A sitting the clock handed in is used up like any other: the next one is a new exam.
    expect((await level1(skill.id)).exam).toMatchObject({ state: 'failed', sittings: 1 });
  });

  it('saves what is being typed, gives it back after a reload, and hands it in as the answer when the time ends', async () => {
    const skill = await b.mastered();
    await written(skill);
    let dto = await start(skill);
    dto = await answer(dto);
    const second = dto.question!.exercise;
    expect(second.type).toBe('short_answer');
    // A draft is for the question on screen, and has the shape of an answer to it.
    expect((await b.post(`/api/exams/${dto.id}/draft`, { itemId: 'x1', response: { type: 'free_recall', text: 'again' } })).status).toBe(409);
    expect((await b.post(`/api/exams/${dto.id}/draft`, { itemId: second.id, response: { type: 'free_recall', text: 'wrong kind' } })).status).toBe(400);
    expect((await b.post(`/api/exams/${dto.id}/draft`, { itemId: second.id })).status).toBe(400);
    const saved = await b.post(`/api/exams/${dto.id}/draft`, { itemId: second.id, response: { type: 'short_answer', text: 'person' } });
    // Nothing comes back but the time left.
    expect(await saved.json()).toEqual({ saved: true, remainingMs: ALLOWED });
    // It is not an answer: nothing is stored to be graded, and the question is still open.
    expect(examAnswers()).toHaveLength(1);
    // A reload, or another tab, gets it back.
    expect((await sitting(dto.id)).draft).toEqual({ itemId: second.id, response: { type: 'short_answer', text: 'person' } });

    // The deadline arrives. The last save, sent as the countdown ends, is still taken inside the grace.
    b.tick(ALLOWED + 5_000);
    const flushed = await b.post(`/api/exams/${dto.id}/draft`, { itemId: second.id, response: { type: 'short_answer', text: 'personalised' } });
    expect(await flushed.json()).toEqual({ saved: true, remainingMs: 0 });
    const handed = await b.post(`/api/exams/${dto.id}/timeup`);
    expect(handed.status).toBe(200);
    expect(await handed.json()).toMatchObject({ status: 'grading', endedBy: 'time', answered: 2, question: null, draft: null });
    // The words typed are now the second question's answer, stored when they were saved.
    expect(examAnswers().map((a) => [a.itemId, (a.response as { text: string }).text.slice(0, 12), a.submittedAt]).at(-1)).toEqual([second.id, 'personalised', b.services.now()]);
    expect(row(dto.id).draft).toBeNull();
    // Asking again changes nothing.
    expect((await b.post(`/api/exams/${dto.id}/timeup`)).status).toBe(200);
    expect(examAnswers()).toHaveLength(2);

    await b.services.jobs.idle();
    const graded = await sitting(dto.id);
    expect(graded).toMatchObject({ status: 'graded', result: { outcome: 'failed', overall: 0.5, timedOut: true, unanswered: 2 } });
    expect(graded.result!.items.map((i) => [i.grade, i.unanswered, i.yourAnswer.slice(0, 12)])).toEqual([['recalled', false, FULL.slice(0, 12)], ['recalled', false, 'personalised'], [null, true, ''], [null, true, '']]);
    expect(examReceipts().map((r) => r.nodeKey).sort()).toEqual(['n1', 'n2']);
  });

  it('takes the last words with the time-up request itself inside the grace, and does not read them after it', async () => {
    const skill = await b.mastered();
    const typed = (text: string) => ({ type: 'short_answer', text });
    const lastAnswer = () => (examAnswers().at(-1)!.response as { text: string }).text;
    /** A new sitting with its first question answered and "pers" saved as the draft of the second. */
    const upToDraft = async (): Promise<{ id: string; item: string }> => {
      await written(skill);
      const dto = await answer(await start(skill));
      const item = dto.question!.exercise.id;
      expect((await b.post(`/api/exams/${dto.id}/draft`, { itemId: item, response: typed('pers') })).status).toBe(200);
      return { id: dto.id, item };
    };

    // While there is time, the request is refused and the words it carries are not stored.
    let s1 = await upToDraft();
    expect((await b.post(`/api/exams/${s1.id}/timeup`, { itemId: s1.item, response: typed('personalised') })).status).toBe(409);
    expect(row(s1.id)).toMatchObject({ status: 'open', draft: { response: { text: 'pers' } } });
    // Three seconds after the deadline: the words sent with the request are the answer, not the older save.
    b.tick(ALLOWED + 3_000);
    const res = await b.post(`/api/exams/${s1.id}/timeup`, { itemId: s1.item, response: typed('personalised') });
    expect(await res.json()).toMatchObject({ status: 'grading', endedBy: 'time', answered: 2 });
    expect(lastAnswer()).toBe('personalised');
    // A save that was still on its way and lands afterwards changes nothing.
    expect((await b.post(`/api/exams/${s1.id}/draft`, { itemId: s1.item, response: typed('an older save') })).status).toBe(409);
    await b.services.jobs.idle();
    expect((await sitting(s1.id)).result!.items[1]).toMatchObject({ grade: 'recalled', yourAnswer: 'personalised' });

    // After the grace the sitting is closed before the request is read: the last save stands.
    s1 = await upToDraft();
    b.tick(ALLOWED + GRACE + 1);
    expect((await b.post(`/api/exams/${s1.id}/timeup`, { itemId: s1.item, response: typed('personalised') })).status).toBe(200);
    expect(lastAnswer()).toBe('pers');
    await b.services.jobs.idle();

    // Words for another question, or of the wrong kind, are not used: the saved draft is handed in.
    s1 = await upToDraft();
    b.tick(ALLOWED);
    expect((await b.post(`/api/exams/${s1.id}/timeup`, { itemId: s1.item, response: { type: 'free_recall', text: 'the wrong kind of answer for this question' } })).status).toBe(200);
    expect(lastAnswer()).toBe('pers');
    expect(row(s1.id)).toMatchObject({ status: 'grading', draft: null });
    expect(examAnswers()).toHaveLength(6);
  });

  it('hands a sitting in exactly once when several requests arrive together after the time is up', async () => {
    const skill = await b.mastered();
    await written(skill);
    let dto = await start(skill);
    dto = await answer(dto);
    const second = dto.question!.exercise;
    await b.post(`/api/exams/${dto.id}/draft`, { itemId: second.id, response: { type: 'short_answer', text: 'personalised' } });
    b.tick(ALLOWED + GRACE + 1);
    const id = dto.id;
    const all = await Promise.all([
      b.post(`/api/exams/${id}/timeup`),
      b.post(`/api/exams/${id}/answer`, { itemId: second.id, idk: true }),
      b.post(`/api/exams/${id}/timeup`),
      b.post(`/api/exams/${id}/draft`, { itemId: second.id, response: { type: 'short_answer', text: 'too late' } }),
      b.post(`/api/exams/${id}/submit`),
      b.call(`/api/exams/${id}`),
      b.call('/api/today?mode=standard&minutes=30'),
      b.call(`/api/skills/${skill.id}/exams`),
      b.post(`/api/exams/${id}/abandon`),
    ]);
    expect(all.map((r) => r.status)).toEqual([200, 409, 200, 409, 409, 200, 200, 200, 409]);
    // One hand-in: one grading job, the draft turned into an answer once, and nothing taken after the deadline.
    expect(jobs('exam.grade')).toHaveLength(1);
    expect(examAnswers().map((a) => (a.response as { text: string }).text.slice(0, 12))).toEqual([FULL.slice(0, 12), 'personalised']);
    expect(row(id)).toMatchObject({ status: 'grading', endedBy: 'time' });
    await b.services.jobs.idle();
    expect(examReceipts()).toHaveLength(2);
    expect(await sitting(id)).toMatchObject({ status: 'graded', result: { timedOut: true, unanswered: 2 } });
    expect(jobs('exam.grade')).toHaveLength(1);

    // The same at the deadline itself, inside the grace, with two windows asking at once.
    await written(skill);
    dto = await answer(await start(skill));
    b.tick(ALLOWED);
    const pair = await Promise.all([b.post(`/api/exams/${dto.id}/timeup`), b.post(`/api/exams/${dto.id}/timeup`)]);
    expect(pair.map((r) => r.status)).toEqual([200, 200]);
    expect(jobs('exam.grade')).toHaveLength(2);
    expect(examAnswers()).toHaveLength(3);
  });

  it('closes a sitting with nothing graded when the time ends before anything was answered or typed', async () => {
    const skill = await b.mastered();
    await written(skill);
    const dto = await start(skill);
    // An empty draft is nothing typed.
    await b.post(`/api/exams/${dto.id}/draft`, { itemId: dto.question!.exercise.id, response: { type: 'free_recall', text: '   ' } });
    b.tick(ALLOWED + GRACE + 1);
    expect(await sitting(dto.id)).toMatchObject({ status: 'abandoned', endedBy: 'time', question: null, result: null });
    expect(jobs('exam.grade')).toHaveLength(0);
    expect(examAnswers()).toHaveLength(0);
    expect(examReceipts()).toHaveLength(0);
    // That was the written exam's one sitting: it has no result, the exam cannot be started again, and a new one can be written.
    expect((await level1(skill.id)).exam).toMatchObject({ state: 'left', sittings: 0, attemptId: dto.id, timeAllowedMinutes: null });
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/exam/start`)).status).toBe(409);
    expect((await written(skill)).exam).toMatchObject({ state: 'ready', timeAllowedMinutes: 15 });
    const fresh = await start(skill);
    expect(fresh.id).not.toBe(dto.id);
    expect(fresh.clock!.remainingMs).toBe(ALLOWED);
  });

  it('still opens, answers and grades a sitting from before exams were timed', async () => {
    const skill = await b.mastered();
    await written(skill);
    let dto = await start(skill);
    // What such a row looks like after the migration: every new column empty.
    b.services.db.update(examAttempts).set({ startedAt: null, deadlineAt: null, timing: null, draft: null, endedBy: null, resultUnread: null }).where(eq(examAttempts.id, dto.id)).run();
    dto = await sitting(dto.id);
    expect(dto).toMatchObject({ status: 'open', clock: null, endedBy: null, draft: null });
    // No deadline means no clock: a month later it is still open, and nothing hands it in.
    b.advance(30);
    expect(await sitting(dto.id)).toMatchObject({ status: 'open', clock: null });
    expect((await b.post(`/api/exams/${dto.id}/timeup`)).status).toBe(409);
    expect((await today()).exams).toMatchObject([{ kind: 'open', attemptId: dto.id, minutesLeft: null }]);
    dto = await answer(dto);
    // What is typed is still saved for a reload; with no clock it is never handed in by itself.
    const next = dto.question!.exercise;
    expect(await (await b.post(`/api/exams/${dto.id}/draft`, { itemId: next.id, response: { type: 'short_answer', text: 'pers' } })).json()).toEqual({ saved: true, remainingMs: null });
    while (dto.question) dto = await answer(dto);
    expect((await b.post(`/api/exams/${dto.id}/submit`)).status).toBe(200);
    await b.services.jobs.idle();
    expect(await sitting(dto.id)).toMatchObject({ status: 'graded', clock: null, endedBy: 'learner', result: { outcome: 'passed', timedOut: false, unanswered: 0 } });
    // An older sitting that was already graded is never announced as a new result. It was a pass, so what is next is the project.
    b.services.db.update(examAttempts).set({ resultUnread: null }).where(eq(examAttempts.id, dto.id)).run();
    expect((await today()).exams).toMatchObject([{ subject: 'project', kind: 'offer', attemptId: null }]);
  });
});

describe('exams on Today', () => {
  it('says one calm line for each state an exam can be in, and nothing about a score', async () => {
    const skill = await b.course();
    const lines = async (mode = 'standard') => (await today(mode)).exams;
    const never = async () => {
      const text = JSON.stringify(await lines());
      for (const word of ['passed', 'failed', 'overall', 'score', 'overdue', 'outcome']) expect(text, word).not.toContain(word);
    };
    expect(await lines()).toEqual([]);
    await b.play(skill.id, skill.lessons[0]!.id);
    await b.play(skill.id, skill.lessons[1]!.id);
    // Taught but not yet mastered: nothing to offer.
    expect(await lines()).toEqual([]);
    b.advance(3);
    await b.reviewAll();

    // The level qualifies. Today offers the exam; it is not written until asked for.
    const base = { subject: 'exam', skillId: skill.id, skillTitle: skill.title, levelKey: 'L1', levelName: 'Foundations', paused: false };
    expect(await lines()).toEqual([{ ...base, kind: 'offer', attemptId: null, questions: null, timeAllowedMinutes: null, minutesLeft: null }]);
    expect(await lines('deep')).toMatchObject([{ kind: 'offer' }]);
    // Quick mode is reviews only.
    expect(await lines('quick')).toEqual([]);
    expect(calls('exam.build')).toBe(0);
    expect(jobs('exam.generate')).toHaveLength(0);
    await never();

    // Being written.
    b.mock.delayMs = 25;
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/exam/prepare`)).status).toBe(200);
    expect(await lines()).toEqual([{ ...base, kind: 'writing', attemptId: null, questions: null, timeAllowedMinutes: null, minutesLeft: null }]);
    await b.services.jobs.idle();
    b.mock.delayMs = 0;

    // Written and waiting: how many questions and how long, said before the start.
    expect(await lines()).toEqual([{ ...base, kind: 'ready', attemptId: null, questions: 4, timeAllowedMinutes: 15, minutesLeft: null }]);
    expect(await lines('quick')).toEqual([]);

    // Under way: whole minutes left, cut not rounded. This one is shown in Quick mode too, because its clock is running.
    let dto = await start(skill);
    expect(await lines()).toEqual([{ ...base, kind: 'open', attemptId: dto.id, questions: null, timeAllowedMinutes: null, minutesLeft: 15 }]);
    b.tick(4.5 * MIN);
    expect(await lines()).toMatchObject([{ kind: 'open', minutesLeft: 10 }]);
    expect(await lines('quick')).toMatchObject([{ kind: 'open', attemptId: dto.id, minutesLeft: 10 }]);
    await never();

    // Handed in and being graded.
    while (dto.question) dto = await answer(dto, (n) => n > 2);
    b.mock.delayMs = 25;
    expect((await b.post(`/api/exams/${dto.id}/submit`)).status).toBe(200);
    expect(await lines()).toEqual([{ ...base, kind: 'grading', attemptId: dto.id, questions: null, timeAllowedMinutes: null, minutesLeft: null }]);
    await b.services.jobs.idle();
    b.mock.delayMs = 0;

    // A result to read. Today says only that it is ready, never how it went.
    expect(await lines()).toEqual([{ ...base, kind: 'result', attemptId: dto.id, questions: null, timeAllowedMinutes: null, minutesLeft: null }]);
    expect(await lines('quick')).toEqual([]);
    await never();
    // The skill's own page does not count as reading it; opening the sitting does.
    await level1(skill.id);
    expect(await lines()).toMatchObject([{ kind: 'result' }]);
    expect(await sitting(dto.id)).toMatchObject({ status: 'graded', result: { outcome: 'failed' } });
    // Once read, the result is not mentioned again. What Today says next is that a new exam can be written: once, and with no word about how the last one went.
    expect(await lines()).toEqual([{ ...base, kind: 'retake', attemptId: dto.id, questions: null, timeAllowedMinutes: null, minutesLeft: null }]);
    expect(await lines('quick')).toEqual([]);
    await never();
    expect((await level1(skill.id)).exam.state).toBe('failed');

    // A retake goes through the same lines.
    await written(skill);
    expect(await lines()).toMatchObject([{ kind: 'ready', questions: 4 }]);
    let retake = await start(skill);
    while (retake.question) retake = await answer(retake);
    await b.post(`/api/exams/${retake.id}/submit`);
    await b.services.jobs.idle();
    expect(await lines()).toMatchObject([{ kind: 'result', attemptId: retake.id }]);
    expect(await sitting(retake.id)).toMatchObject({ result: { outcome: 'passed' } });
    // A pass that has been read leaves nothing more to say about the exam: the level's project is what is next.
    expect(await lines()).toEqual([{ ...base, subject: 'project', kind: 'offer', attemptId: null, questions: null, timeAllowedMinutes: null, minutesLeft: null }]);
    // An older result that was never opened is not brought up again once a later sitting has been read.
    b.services.db.update(examAttempts).set({ resultUnread: true }).where(eq(examAttempts.id, dto.id)).run();
    expect(await lines()).toMatchObject([{ subject: 'project', kind: 'offer' }]);
  });

  it('never shows an exam that belongs to another profile, and leaves out a skill that is paused', async () => {
    const skill = await b.mastered();
    const other = await b.newProfile('Grace');
    const theirs = async () => {
      const dto = await today('standard', other);
      expect(dto.exams).toEqual([]);
      expect(JSON.stringify(dto)).not.toContain(skill.title);
    };
    await theirs();
    await written(skill);
    await theirs();
    const dto = await start(skill);
    await theirs();
    // Another profile reading Today does not hand in, or even touch, a sitting that is not theirs.
    b.tick(ALLOWED + GRACE + 1);
    await theirs();
    expect(row(dto.id).status).toBe('open');
    expect((await b.call(`/api/exams/${dto.id}`, { profile: other })).status).toBe(404);
    for (const path of ['draft', 'timeup']) expect((await b.post(`/api/exams/${dto.id}/${path}`, { itemId: 'x1', response: { type: 'free_recall', text: FULL } }, other)).status).toBe(404);
    expect(row(dto.id)).toMatchObject({ status: 'open', draft: null });
    // Its owner's Today closes it: nothing was answered, so nothing is graded. That exam is used up, and a new one is offered.
    expect((await today()).exams).toMatchObject([{ kind: 'retake', attemptId: dto.id }]);
    expect(row(dto.id)).toMatchObject({ status: 'abandoned', endedBy: 'time' });
    await theirs();

    // A paused skill offers nothing on Today.
    b.services.db.update(skills).set({ status: 'paused' }).where(eq(skills.id, skill.id)).run();
    expect((await today()).exams).toEqual([]);
  });

  it('hands in a sitting whose time ran out while the app was closed, the next time Today is opened', async () => {
    const skill = await b.mastered();
    await written(skill);
    let dto = await start(skill);
    dto = await answer(dto);
    b.advance(2);
    b.mock.delayMs = 25;
    expect((await today()).exams).toMatchObject([{ kind: 'grading', attemptId: dto.id }]);
    expect(row(dto.id)).toMatchObject({ status: 'grading', endedBy: 'time' });
    expect(jobs('exam.grade')).toHaveLength(1);
    await b.services.jobs.idle();
    expect((await today()).exams).toMatchObject([{ kind: 'result', attemptId: dto.id }]);
    expect(jobs('exam.grade')).toHaveLength(1);
  });
});

describe('deleting a skill', () => {
  it('stops the job that is writing its exam, and removes it', async () => {
    const skill = await b.mastered();
    b.mock.delayMs = 40;
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/exam/prepare`)).status).toBe(200);
    await new Promise((r) => setTimeout(r, 15));
    expect(jobs('exam.generate').map((j) => j.status)).toEqual(['running']);
    const verify = calls('content.verify');
    expect((await b.call(`/api/skills/${skill.id}`, { method: 'DELETE' })).status).toBe(200);
    await b.services.jobs.idle();
    // The job is gone from the list, the exam with it, and no further step was sent to the engine.
    expect(jobs('exam.generate')).toEqual([]);
    expect(b.services.db.select().from(exams).all()).toEqual([]);
    expect(calls('exam.build')).toBe(1);
    expect(calls('content.verify')).toBe(verify);
    expect(b.services.db.select().from(contentVersions).all().filter((v) => v.kind === 'exam')).toEqual([]);
  });

  it('stops the job that is grading its exam, and one that is waiting its turn', async () => {
    const skill = await b.mastered();
    await written(skill);
    let dto = await start(skill);
    while (dto.question) dto = await answer(dto);
    const grader = calls('answer.grade');
    b.mock.delayMs = 40;
    expect((await b.post(`/api/exams/${dto.id}/submit`)).status).toBe(200);
    await new Promise((r) => setTimeout(r, 15));
    expect(jobs('exam.grade').map((j) => j.status)).toEqual(['running']);
    // A second job for the same exam that has not started yet.
    b.services.jobs.enqueue({ kind: 'exam.grade', profileId: b.profileId, ref: { kind: 'exam', id: examRow().id }, params: { attemptId: dto.id }, priority: 5, reservedCalls: 1 });
    expect((await b.call(`/api/skills/${skill.id}`, { method: 'DELETE' })).status).toBe(200);
    await b.services.jobs.idle();
    expect(jobs('exam.grade')).toEqual([]);
    expect(b.services.db.select().from(examAttempts).all()).toEqual([]);
    expect(examReceipts()).toEqual([]);
    // Six grader calls would have graded the three answers in words; the job was stopped before that.
    expect(calls('answer.grade') - grader).toBeLessThan(6);
  });
});

describe('a deferred result', () => {
  beforeEach(async () => {
    b.close();
    b = await makeBench({ fixtures: { 'answer.grade': unreadableGrader } });
  });

  /** Sits the exam: the first answer cannot be read by the grader; `knows` says which of the others are answered. */
  async function sitUnreadable(skill: SkillDetailDto, knows: (n: number) => boolean = () => true): Promise<ExamSittingDto> {
    let dto = await start(skill);
    const first = dto.question!.exercise;
    expect(first.type).toBe('free_recall');
    dto = await (await b.post(`/api/exams/${dto.id}/answer`, { itemId: first.id, response: { type: 'free_recall', text: `${UNREADABLE} ${FULL}` } })).json();
    while (dto.question) dto = await answer(dto, knows);
    expect((await b.post(`/api/exams/${dto.id}/submit`)).status).toBe(200);
    await b.services.jobs.idle();
    return sitting(dto.id);
  }

  it('is neither a pass nor a fail when an answer could not be graded and the rest would pass', async () => {
    const skill = await b.mastered();
    await written(skill);
    const before = { grader: calls('answer.grade'), cards: b.services.db.select().from(reviewCards).all().map((c) => [c.nodeKey, c.dueAt, c.reviewsDone]) };
    const dto = await sitUnreadable(skill);
    expect(dto).toMatchObject({ status: 'graded', error: null, result: { outcome: 'deferred', overall: 1, timedOut: false, unanswered: 0, levelAchieved: false, revisit: [] } });
    expect(dto.result!.deferredReason).toContain('1 of your 4 answers could not be graded');
    expect(dto.result!.deferredReason).toContain('Nothing counts against you');
    expect(dto.result!.components[0]).toMatchObject({ questions: 4, graded: 3, recalled: 3, score: 1, met: true });
    expect(dto.result!.items.map((i) => i.grade)).toEqual(['ungradable', 'recalled', 'recalled', 'recalled']);
    // Stored as "no result": neither true nor false.
    expect(row(dto.id)).toMatchObject({ status: 'graded', passed: null, result: { outcome: 'deferred' } });
    // The unreadable answer was read once (a second reading could not change it); the other two answers in words twice each.
    expect(calls('answer.grade') - before.grader).toBe(5);
    const receipt = examReceipts().find((r) => r.nodeKey === 'n1')!;
    expect(receipt).toMatchObject({ grade: 'ungradable', rating: null, ungradableReason: 'The answer could not be read.' });
    // It counts against nothing: mastery and the review schedule are as they were.
    expect(b.services.db.select().from(nodes).where(eq(nodes.skillId, skill.id)).all().filter((n) => n.state === 'mastered')).toHaveLength(4);
    expect(b.services.db.select().from(reviewCards).all().map((c) => [c.nodeKey, c.dueAt, c.reviewsDone])).toEqual(before.cards);

    // The level is not passed and the project stays locked; the learner is offered a new exam, with new questions.
    expect(await level1(skill.id)).toMatchObject({ exam: { state: 'deferred', sittings: 1, attemptId: dto.id }, capstone: { state: 'locked' }, achieved: false });
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/exam/start`)).status).toBe(409);
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/capstone/prepare`)).status).toBe(409);
    // The result was opened above, so Today says nothing more about it; a sitting that could not be judged is followed by the offer of a new exam, like a fail.
    expect((await today()).exams).toMatchObject([{ subject: 'exam', kind: 'retake', attemptId: dto.id }]);
    expect((await written(skill)).exam).toMatchObject({ state: 'ready', questions: 4 });
    expect((await sit(skill)).result).toMatchObject({ outcome: 'passed' });
    expect(await level1(skill.id)).toMatchObject({ exam: { state: 'passed', sittings: 2 }, capstone: { state: 'offer' } });
  });

  it('is a plain fail when what could be graded already falls short, even with the unreadable answer counted as right', async () => {
    const skill = await b.mastered();
    await written(skill);
    // The first cannot be read; the second and third are "I don't know"; the fourth is right. At best 2 of 4.
    const dto = await sitUnreadable(skill, (n) => n === 4);
    expect(dto).toMatchObject({ status: 'graded', result: { outcome: 'failed', deferredReason: null } });
    expect(dto.result!.items.map((i) => i.grade)).toEqual(['ungradable', 'lapsed', 'lapsed', 'recalled']);
    expect(dto.result!.revisit.map((r) => r.nodeKey)).toEqual(['n2', 'n3']);
    expect(row(dto.id).passed).toBe(false);
    expect((await level1(skill.id)).exam.state).toBe('failed');
  });
});

/** A new sitting with its first question answered and "personalised" typed, and saved, for the second. */
async function underWay(skill: SkillDetailDto): Promise<{ id: string; item: string; startedAt: number }> {
  await written(skill);
  const dto = await answer(await start(skill));
  const item = dto.question!.exercise.id;
  expect((await b.post(`/api/exams/${dto.id}/draft`, { itemId: item, response: { type: 'short_answer', text: 'personalised' } })).status).toBe(200);
  return { id: dto.id, item, startedAt: b.services.now() };
}
/** What a graded sitting holds, without anything that names the sitting or its questions. */
const outcomeOf = (id: string) => {
  const r = row(id);
  return {
    status: r.status,
    endedBy: r.endedBy,
    passed: r.passed,
    answers: r.answers.map((a) => [a.idk, !!a.receiptId]),
    outcome: r.result?.outcome,
    overall: r.result?.overall,
    items: r.result?.items.map((i) => [i.grade, i.score, i.unanswered ?? false]),
    components: r.componentScores?.map((c) => [c.score, c.items, c.graded, c.recalled, c.met]),
  };
};
const sweep = () => closeExpiredSittings(b.services);

describe('the hand-in sweep', () => {
  it('hands in a sitting whose time ran out with nobody looking, exactly as the time-up request would, and starts its grading', async () => {
    const skill = await b.mastered();
    const s1 = await underWay(skill);
    // While there is time, and through the grace after it, the sweep leaves the sitting alone.
    expect(sweep()).toBe(0);
    b.tick(ALLOWED + GRACE);
    expect(sweep()).toBe(0);
    expect(row(s1.id)).toMatchObject({ status: 'open', endedBy: null, draft: { response: { text: 'personalised' } } });
    expect(jobs('exam.grade')).toHaveLength(0);
    // One millisecond later it is handed in. No request was made: nothing read this profile's exams.
    b.tick(1);
    expect(sweep()).toBe(1);
    expect(row(s1.id)).toMatchObject({ status: 'grading', endedBy: 'time', draft: null, submittedAt: b.services.now() });
    // The stored answer stands, and what was typed for the question on screen became its answer.
    expect(examAnswers().map((a) => (a.response as { text: string }).text.slice(0, 12))).toEqual([FULL.slice(0, 12), 'personalised']);
    expect(jobs('exam.grade')).toHaveLength(1);
    // Looking again changes nothing.
    expect(sweep()).toBe(0);
    expect(jobs('exam.grade')).toHaveLength(1);
    await b.services.jobs.idle();
    expect(jobs('exam.grade').map((j) => j.status)).toEqual(['succeeded']);
    expect(row(s1.id)).toMatchObject({ status: 'graded', passed: false, resultUnread: true, result: { outcome: 'failed', overall: 0.5 } });
    expect(examReceipts().map((r) => r.nodeKey).sort()).toEqual(['n1', 'n2']);
    // The first thing the learner hears of it is that a result is ready.
    expect((await today()).exams).toMatchObject([{ kind: 'result', attemptId: s1.id }]);

    // The same sitting, handed in by the time-up request at the deadline itself: the same answers and the same result.
    const s2 = await underWay(skill);
    b.tick(ALLOWED);
    expect((await b.post(`/api/exams/${s2.id}/timeup`)).status).toBe(200);
    await b.services.jobs.idle();
    expect(outcomeOf(s1.id)).toEqual(outcomeOf(s2.id));
    expect(outcomeOf(s1.id)).toMatchObject({ status: 'graded', endedBy: 'time', items: [['recalled', 1, false], ['recalled', 1, false], ['lapsed', 0, true], ['lapsed', 0, true]] });

    // A sitting with nothing answered and nothing typed is closed with nothing graded, as on any other path.
    await written(skill);
    const empty = await start(skill);
    b.tick(ALLOWED + GRACE + 1);
    expect(sweep()).toBe(1);
    expect(row(empty.id)).toMatchObject({ status: 'abandoned', endedBy: 'time' });
    expect(jobs('exam.grade')).toHaveLength(2);
  });

  it('hands in for every profile, and leaves alone a sitting with no clock', async () => {
    const skill = await b.mastered();
    const mine = await underWay(skill);
    // A sitting from before exams were timed has no deadline: nothing ever hands it in.
    b.services.db.update(examAttempts).set({ startedAt: null, deadlineAt: null, timing: null }).where(eq(examAttempts.id, mine.id)).run();
    b.advance(30);
    expect(sweep()).toBe(0);
    expect(row(mine.id).status).toBe('open');
    // With its clock back, it is handed in although the window in use belongs to someone else.
    b.services.db.update(examAttempts).set({ startedAt: mine.startedAt, deadlineAt: mine.startedAt + ALLOWED, timing: { planned_minutes: 10, standard_minutes: 15, allowed_minutes: 15, extended_time: false, grace_ms: GRACE } }).where(eq(examAttempts.id, mine.id)).run();
    const other = await b.newProfile('Grace');
    expect((await today('standard', other)).exams).toEqual([]);
    expect(row(mine.id).status).toBe('open');
    expect(sweep()).toBe(1);
    expect(row(mine.id)).toMatchObject({ status: 'grading', endedBy: 'time', profileId: b.profileId });
    expect(jobs('exam.grade').map((j) => j.profileId)).toEqual([b.profileId]);
  });

  it('is safe beside requests that hand the same sitting in at the same moment: one hand-in, one grading job', async () => {
    const skill = await b.mastered();
    const typed = (item: string, text: string) => ({ itemId: item, response: { type: 'short_answer', text } });

    // After the grace. Three requests have been sent and are still being read when the sweep runs; it runs again while they are answered.
    const s1 = await underWay(skill);
    b.tick(ALLOWED + GRACE + 1);
    const sent = [
      b.post(`/api/exams/${s1.id}/timeup`, typed(s1.item, 'too late to count')),
      b.post(`/api/exams/${s1.id}/submit`),
      b.post(`/api/exams/${s1.id}/answer`, { itemId: s1.item, idk: true }),
    ];
    const first = sweep();
    const later = Promise.resolve().then(sweep);
    const all = await Promise.all([...sent, b.call('/api/today?mode=standard&minutes=30')]);
    expect(all.map((r) => r.status)).toEqual([200, 409, 409, 200]);
    // The sweep got there first; every request, and the next sweep, found it done.
    expect([first, await later]).toEqual([1, 0]);
    expect(jobs('exam.grade')).toHaveLength(1);
    expect(examAnswers().map((a) => (a.response as { text: string }).text.slice(0, 12))).toEqual([FULL.slice(0, 12), 'personalised']);
    expect(row(s1.id)).toMatchObject({ status: 'grading', endedBy: 'time' });
    await b.services.jobs.idle();
    expect(examReceipts()).toHaveLength(2);
    expect(jobs('exam.grade')).toHaveLength(1);

    // Inside the grace the sweep stands back, and the time-up request (with the last words) hands in. The sweep after it finds nothing to do.
    const s2 = await underWay(skill);
    b.tick(ALLOWED + 3_000);
    const asked = b.post(`/api/exams/${s2.id}/timeup`, typed(s2.item, 'personalized'));
    expect(sweep()).toBe(0);
    expect((await asked).status).toBe(200);
    b.tick(GRACE);
    expect([sweep(), sweep()]).toEqual([0, 0]);
    expect(jobs('exam.grade')).toHaveLength(2);
    expect((examAnswers().at(-1)!.response as { text: string }).text).toBe('personalized');
    await b.services.jobs.idle();

    // Reads and sweeps in one go, after the grace. Whichever of them gets there first hands in; the rest find it done.
    const s3 = await underWay(skill);
    b.tick(ALLOWED + GRACE + 1);
    const burst = [b.post(`/api/exams/${s3.id}/timeup`), b.call(`/api/exams/${s3.id}`), b.call(`/api/skills/${skill.id}/exams`)];
    const counts = [sweep(), sweep()];
    expect((await Promise.all(burst)).map((r) => r.status)).toEqual([200, 200, 200]);
    expect(counts[0]! + counts[1]!).toBeLessThanOrEqual(1);
    expect(row(s3.id)).toMatchObject({ status: 'grading', endedBy: 'time' });
    expect(jobs('exam.grade')).toHaveLength(3);
    expect(examAnswers()).toHaveLength(6);
  });

  it('queues the grading behind a plan-limit pause and the daily cap, like any other background work', async () => {
    const skill = await b.mastered();
    const s1 = await underWay(skill);
    const grader = calls('answer.grade');
    // A plan limit is in force. The hand-in needs no AI, so it happens at once; the grading waits.
    b.services.engine.pausedUntil = Date.now() + 3_600_000;
    b.tick(ALLOWED + GRACE + 1);
    expect(sweep()).toBe(1);
    expect(row(s1.id)).toMatchObject({ status: 'grading', endedBy: 'time' });
    await b.services.jobs.idle();
    expect(jobs('exam.grade').map((j) => [j.status, j.error])).toEqual([['paused', LIMIT_MESSAGE]]);
    expect(calls('answer.grade')).toBe(grader);
    expect(await sitting(s1.id)).toMatchObject({ status: 'grading', error: null, job: { status: 'paused' } });

    // The limit lifts, but today's cap on AI calls is used up: the job is put back and waits again, with nothing sent.
    b.services.engine.pausedUntil = null;
    b.services.db.update(engineConfig).set({ dailyCallCap: 1 }).where(eq(engineConfig.id, 'default')).run();
    b.services.jobs.resumePaused();
    await b.services.jobs.idle();
    expect(jobs('exam.grade').map((j) => j.status)).toEqual(['paused']);
    expect(jobs('exam.grade')[0]!.error).toContain('Daily cap');
    expect(calls('answer.grade')).toBe(grader);
    expect(row(s1.id).status).toBe('grading');

    // With allowance again it is graded: the one answer in words by two graders, the typed one by code.
    b.services.db.update(engineConfig).set({ dailyCallCap: 5000 }).where(eq(engineConfig.id, 'default')).run();
    b.services.jobs.resumePaused();
    await b.services.jobs.idle();
    expect(jobs('exam.grade').map((j) => j.status)).toEqual(['succeeded']);
    expect(calls('answer.grade') - grader).toBe(2);
    expect(row(s1.id)).toMatchObject({ status: 'graded', result: { outcome: 'failed', overall: 0.5 } });
  });

  it('runs on a timer of its own: once at start-up, then on every tick, by the app’s clock and with no real waiting', async () => {
    const skill = await b.mastered();
    const s1 = await underWay(skill);
    // Only the interval is replaced; everything else runs in real time.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      b.services.examSweep.start();
      expect(vi.getTimerCount()).toBe(1);
      // Starting it twice does not make a second timer.
      b.services.examSweep.start();
      expect(vi.getTimerCount()).toBe(1);
      // The look at start-up and a tick find nothing late.
      vi.advanceTimersByTime(EXAM_SWEEP_MS);
      expect(row(s1.id).status).toBe('open');
      // The app's clock passes the deadline and the grace. Nothing happens until the timer ticks.
      b.tick(ALLOWED + GRACE + 1);
      vi.advanceTimersByTime(EXAM_SWEEP_MS - 1);
      expect(row(s1.id).status).toBe('open');
      vi.advanceTimersByTime(1);
      expect(row(s1.id)).toMatchObject({ status: 'grading', endedBy: 'time' });
      expect(jobs('exam.grade')).toHaveLength(1);
      await b.services.jobs.idle();
      // More ticks change nothing.
      vi.advanceTimersByTime(EXAM_SWEEP_MS * 3);
      expect(jobs('exam.grade')).toHaveLength(1);

      // The app was closed while a sitting ran out: the look made at start-up hands it in, before any tick.
      b.services.examSweep.stop();
      expect(vi.getTimerCount()).toBe(0);
      const s2 = await underWay(skill);
      b.advance(2);
      expect(row(s2.id).status).toBe('open');
      b.services.examSweep.start();
      expect(row(s2.id)).toMatchObject({ status: 'grading', endedBy: 'time' });
      expect(jobs('exam.grade')).toHaveLength(2);
      await b.services.jobs.idle();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not keep the process alive, is stopped when the services close, and survives a look that fails', async () => {
    const made = vi.spyOn(globalThis, 'setInterval');
    const cleared = vi.spyOn(globalThis, 'clearInterval');
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const timer = createExamSweep(b.services, 60_000);
      timer.start();
      const handle = made.mock.results.at(-1)!.value as NodeJS.Timeout;
      expect(handle.hasRef()).toBe(false);
      timer.stop();
      expect(cleared.mock.calls.map((c) => c[0])).toContain(handle);

      // The services' own sweep: closing them clears that very timer, before the database goes away.
      const other = await makeBench();
      other.services.examSweep.start();
      const own = made.mock.results.at(-1)!.value as NodeJS.Timeout;
      expect(own).not.toBe(handle);
      expect(cleared.mock.calls.map((c) => c[0])).not.toContain(own);
      other.close();
      expect(cleared.mock.calls.map((c) => c[0])).toContain(own);

      // A look that throws is reported in fixed words, both of its steps, and does not escape the timer.
      const broken = createExamSweep({ ...b.services, now: () => { throw new Error('a learner said: secret words'); }, db: { ...b.services.db, select: () => { throw new Error('more secret words'); } } as never }, 60_000);
      expect(() => broken.start()).not.toThrow();
      broken.stop();
      expect(quiet.mock.calls).toEqual([['Exam sweep failed: Error'], ['Exam sweep failed: Error']]);
    } finally {
      made.mockRestore();
      cleared.mockRestore();
      quiet.mockRestore();
    }
  });

  it('queues the grading of a handed-in sitting whose job was never queued, and of no other', async () => {
    const skill = await b.mastered();
    const s1 = await underWay(skill);
    b.tick(ALLOWED + GRACE + 1);
    // The hand-in is stored, and then queuing its grading fails (the disk is full, say).
    const failing = vi.spyOn(b.services.jobs, 'enqueue').mockImplementationOnce(() => {
      throw new Error('disk full');
    });
    expect(() => sweep()).toThrow('disk full');
    expect(row(s1.id)).toMatchObject({ status: 'grading', endedBy: 'time', error: null });
    expect(jobs('exam.grade')).toHaveLength(0);
    // Looking for open sittings again finds nothing: left like this it would wait for a grade that nothing was going to give.
    expect(sweep()).toBe(0);
    expect(jobs('exam.grade')).toHaveLength(0);
    // The sweep's second step finds it and queues the grading, once.
    expect(requeueLostGrading(b.services)).toBe(1);
    expect(jobs('exam.grade')).toHaveLength(1);
    expect(requeueLostGrading(b.services)).toBe(0);
    await b.services.jobs.idle();
    expect(row(s1.id)).toMatchObject({ status: 'graded', result: { outcome: 'failed', overall: 0.5 } });
    expect(requeueLostGrading(b.services)).toBe(0);
    failing.mockRestore();

    // The timer does both steps in one look: the hand-in whose queuing fails is logged in fixed words, and picked up straight after.
    const s2 = await underWay(skill);
    b.tick(ALLOWED + GRACE + 1);
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const once = vi.spyOn(b.services.jobs, 'enqueue').mockImplementationOnce(() => {
      throw new Error('disk full');
    });
    const timer = createExamSweep(b.services, 60_000);
    timer.start();
    timer.stop();
    expect(quiet.mock.calls).toEqual([['Exam sweep failed: Error']]);
    quiet.mockRestore();
    once.mockRestore();
    expect(jobs('exam.grade')).toHaveLength(2);
    await b.services.jobs.idle();
    expect(row(s2.id).status).toBe('graded');

    // A sitting that has a job on record is never queued a second time by the sweep, whatever became of that job;
    // nor is one whose grading stopped with a reason: the learner is shown it, and asks for the grading again.
    b.services.db.update(examAttempts).set({ status: 'grading', error: null }).where(eq(examAttempts.id, s2.id)).run();
    expect(requeueLostGrading(b.services)).toBe(0);
    b.services.db.delete(generationJobs).where(eq(generationJobs.kind, 'exam.grade')).run();
    b.services.db.update(examAttempts).set({ error: 'Grading was stopped. Your answers are saved.' }).where(eq(examAttempts.id, s2.id)).run();
    expect(requeueLostGrading(b.services)).toBe(0);
    expect(jobs('exam.grade')).toHaveLength(0);
  });
});

describe('pausing a timed sitting', () => {
  const pause = (id: string, typed?: unknown) => b.post(`/api/exams/${id}/pause`, typed ?? {});
  const resume = (id: string) => b.post(`/api/exams/${id}/resume`);
  const CLOCK = { allowedMinutes: 15, extendedTime: false };

  it('stops the clock and hides the question, saves what was typed first, and starts again with the time that was left', async () => {
    const skill = await b.mastered();
    // Said before the start: how many pauses, and how long in all.
    expect((await written(skill)).exam).toMatchObject({ state: 'ready', timeAllowedMinutes: 15, pause: { times: 2, minutes: 10 } });
    let dto = await start(skill);
    const startedAt = b.services.now();
    // The limits are in the policy beside the time rules, and fixed on the sitting when it starts.
    expect(row(dto.id)).toMatchObject({ pausedAt: null, pauseCount: 0, pausedMs: 0, policy: { max_total_minutes: 45, max_pauses: 2, max_pause_minutes: 10 }, timing: { allowed_minutes: 15, max_pauses: 2, pause_minutes: 10 } });
    expect(dto.clock!.pause).toEqual(FRESH);
    dto = await answer(dto);
    const second = dto.question!.exercise;
    b.tick(4 * MIN);
    expect((await b.post(`/api/exams/${dto.id}/draft`, { itemId: second.id, response: { type: 'short_answer', text: 'pers' } })).status).toBe(200);

    // The pause request carries the words as they are at that instant. They are saved in the same step, before the question is hidden.
    const res = await pause(dto.id, { itemId: second.id, response: { type: 'short_answer', text: 'personalised' } });
    expect(res.status).toBe(200);
    let paused: ExamSittingDto = await res.json();
    expect(paused).toMatchObject({ status: 'open', answered: 1, total: 4, question: null, draft: null, result: null });
    expect(paused.clock).toEqual({ ...CLOCK, remainingMs: 11 * MIN, pause: { paused: true, canPause: false, times: 2, used: 1, minutes: 10, leftMs: PAUSE, pausedMs: 0 } });
    // The question is not sent at all while paused: not its wording, and no key.
    expect(JSON.stringify(paused)).not.toContain(second.prompt_md);
    for (const secret of SECRETS) expect(JSON.stringify(paused), secret).not.toContain(secret);
    expect(row(dto.id)).toMatchObject({ status: 'open', pausedAt: b.services.now(), pauseCount: 1, pausedMs: 0, deadlineAt: startedAt + ALLOWED, draft: { itemId: second.id, response: { text: 'personalised' }, savedAt: b.services.now() } });

    // While it is paused nothing is taken: not an answer, not an older save still on its way, not a hand-in, and the clock cannot hand it in.
    const stale = { itemId: second.id, response: { type: 'short_answer', text: 'an older save' } };
    for (const [path, body] of [['answer', stale], ['draft', stale], ['submit', {}], ['timeup', stale]] as const) {
      const r = await b.post(`/api/exams/${dto.id}/${path}`, body);
      expect(r.status, path).toBe(409);
      expect((await r.json()).error, path).toContain('paused');
    }
    expect(row(dto.id)).toMatchObject({ status: 'open', draft: { response: { text: 'personalised' } } });
    expect(examAnswers()).toHaveLength(1);

    // Three minutes on, the exam's clock has not moved; the pause time has. Asking to pause again changes nothing and is not counted twice.
    b.tick(3 * MIN);
    expect((await pause(dto.id)).status).toBe(200);
    expect(row(dto.id)).toMatchObject({ pauseCount: 1, pausedAt: b.services.now() - 3 * MIN });
    paused = await sitting(dto.id);
    expect(paused.question).toBeNull();
    expect(paused.clock).toEqual({ ...CLOCK, remainingMs: 11 * MIN, pause: { paused: true, canPause: false, times: 2, used: 1, minutes: 10, leftMs: 7 * MIN, pausedMs: 3 * MIN } });
    // Today and the course page agree: under way, paused, eleven minutes on its clock.
    expect((await today()).exams).toMatchObject([{ subject: 'exam', kind: 'open', attemptId: dto.id, minutesLeft: 11, paused: true }]);
    expect((await today('quick')).exams).toMatchObject([{ kind: 'open', paused: true }]);
    expect((await level1(skill.id)).exam).toMatchObject({ state: 'open', attemptId: dto.id });
    // "Start" from another window opens the same sitting, still paused.
    expect(await (await b.post(`/api/skills/${skill.id}/levels/L1/exam/start`)).json()).toMatchObject({ id: dto.id, question: null, clock: { pause: { paused: true } } });

    // Carrying on: the question and the words come back, and the time left is what it was. The deadline moved on by exactly the pause.
    const back: ExamSittingDto = await (await resume(dto.id)).json();
    expect(back).toMatchObject({ status: 'open', answered: 1, question: { number: 2 }, draft: { itemId: second.id, response: { type: 'short_answer', text: 'personalised' } } });
    expect(back.clock).toEqual({ ...CLOCK, remainingMs: 11 * MIN, pause: { paused: false, canPause: true, times: 2, used: 1, minutes: 10, leftMs: 7 * MIN, pausedMs: 3 * MIN } });
    expect(row(dto.id)).toMatchObject({ pausedAt: null, pauseCount: 1, pausedMs: 3 * MIN, deadlineAt: startedAt + ALLOWED + 3 * MIN, startedAt });
    expect((await today()).exams).toMatchObject([{ kind: 'open', minutesLeft: 11, paused: false }]);
    // Asking twice changes nothing.
    expect((await resume(dto.id)).status).toBe(200);
    expect(row(dto.id)).toMatchObject({ pausedMs: 3 * MIN, deadlineAt: startedAt + ALLOWED + 3 * MIN });
    // The clock is running again.
    b.tick(MIN);
    dto = await sitting(dto.id);
    expect(dto.clock!.remainingMs).toBe(10 * MIN);

    while (dto.question) dto = await answer(dto);
    expect((await b.post(`/api/exams/${dto.id}/submit`)).status).toBe(200);
    await b.services.jobs.idle();
    const graded = await sitting(dto.id);
    // The record of the pause stays on the sitting: how often, and how long.
    expect(graded).toMatchObject({ status: 'graded', endedBy: 'learner', result: { outcome: 'passed', timedOut: false, unanswered: 0 } });
    expect(graded.clock).toEqual({ ...CLOCK, remainingMs: 0, pause: { paused: false, canPause: false, times: 2, used: 1, minutes: 10, leftMs: 0, pausedMs: 3 * MIN } });
    expect(row(dto.id)).toMatchObject({ pauseCount: 1, pausedMs: 3 * MIN, pausedAt: null });
  });

  it('keeps a sitting open past its first deadline while it is paused, and the server, the sweep and Today agree about it', async () => {
    const skill = await b.mastered();
    await written(skill);
    let dto = await answer(await start(skill));
    const startedAt = b.services.now();
    b.tick(14 * MIN);
    expect((await pause(dto.id)).status).toBe(200);
    // Five minutes later the first deadline and its grace are long past. The clock has stood still at one minute.
    b.tick(5 * MIN);
    expect(sweep()).toBe(0);
    expect(row(dto.id)).toMatchObject({ status: 'open', pausedAt: startedAt + 14 * MIN, deadlineAt: startedAt + ALLOWED });
    expect((await sitting(dto.id)).clock).toMatchObject({ remainingMs: MIN, pause: { paused: true, leftMs: 5 * MIN, pausedMs: 5 * MIN } });
    expect((await today()).exams).toMatchObject([{ kind: 'open', minutesLeft: 1, paused: true }]);
    // Everything that could hand it in asks at once: none does.
    const all = await Promise.all([b.post(`/api/exams/${dto.id}/timeup`), b.post(`/api/exams/${dto.id}/submit`), b.call(`/api/exams/${dto.id}`), b.call('/api/today?mode=standard&minutes=30'), b.call(`/api/skills/${skill.id}/exams`), Promise.resolve().then(sweep)]);
    expect(all.map((r) => (typeof r === 'number' ? r : r.status))).toEqual([409, 409, 200, 200, 200, 0]);
    expect(row(dto.id).status).toBe('open');
    expect(jobs('exam.grade')).toHaveLength(0);

    // Carrying on gives back the one minute, counted from now.
    dto = await (await resume(dto.id)).json();
    expect(dto).toMatchObject({ status: 'open', question: { number: 2 }, clock: { remainingMs: MIN } });
    expect(row(dto.id)).toMatchObject({ deadlineAt: startedAt + 20 * MIN, pausedMs: 5 * MIN });
    // An answer is taken up to the end of the grace after the new deadline, and the sweep hands in one millisecond later.
    b.tick(MIN + GRACE);
    expect(sweep()).toBe(0);
    dto = await answer(dto);
    expect(dto.status).toBe('open');
    b.tick(1);
    expect(sweep()).toBe(1);
    expect(row(dto.id)).toMatchObject({ status: 'grading', endedBy: 'time', pausedMs: 5 * MIN });
  });

  it('gives a learner with extra time half as much pause again, and moves the longer deadline by the pause', async () => {
    const skill = await b.mastered();
    extraTime(true);
    expect((await written(skill)).exam).toMatchObject({ timeAllowedMinutes: 23, extendedTime: true, pause: { times: 2, minutes: 15 } });
    let dto = await start(skill);
    const startedAt = b.services.now();
    const extra = { allowedMinutes: 23, extendedTime: true };
    expect(dto.clock).toEqual({ ...extra, remainingMs: 23 * MIN, pause: { ...FRESH, minutes: 15, leftMs: 15 * MIN } });
    // Twenty minutes in (past the standard fifteen), a pause of twelve minutes. Switching the accommodation off meanwhile takes nothing away.
    b.tick(20 * MIN);
    expect((await pause(dto.id)).status).toBe(200);
    extraTime(false);
    b.tick(12 * MIN);
    dto = await (await resume(dto.id)).json();
    expect(dto.clock).toEqual({ ...extra, remainingMs: 3 * MIN, pause: { paused: false, canPause: true, times: 2, used: 1, minutes: 15, leftMs: 3 * MIN, pausedMs: 12 * MIN } });
    expect(row(dto.id)).toMatchObject({ deadlineAt: startedAt + 35 * MIN, pausedMs: 12 * MIN, timing: { allowed_minutes: 23, pause_minutes: 15 } });

    // The second pause has only what is left of the fifteen minutes: three. One millisecond short of that it still holds.
    b.tick(MIN);
    expect((await pause(dto.id)).status).toBe(200);
    b.tick(3 * MIN - 1);
    expect((await sitting(dto.id)).clock).toMatchObject({ remainingMs: 2 * MIN, pause: { paused: true, used: 2, leftMs: 1 } });
    // Then the clock starts again by itself.
    b.tick(1);
    dto = await sitting(dto.id);
    expect(dto.question).toMatchObject({ number: 1 });
    expect(dto.clock).toEqual({ ...extra, remainingMs: 2 * MIN, pause: { paused: false, canPause: false, times: 2, used: 2, minutes: 15, leftMs: 0, pausedMs: 15 * MIN } });
    expect(row(dto.id)).toMatchObject({ deadlineAt: startedAt + 38 * MIN, pausedAt: null, pausedMs: 15 * MIN, pauseCount: 2 });
    // Both pauses are used: a third is refused, and nothing changes.
    const third = await pause(dto.id);
    expect(third.status).toBe(409);
    expect((await third.json()).error).toContain('pauses are used up');
    expect(row(dto.id)).toMatchObject({ pausedAt: null, pauseCount: 2 });
    // The sitting ends where the moved deadline says.
    b.tick(2 * MIN + GRACE);
    expect(sweep()).toBe(0);
    b.tick(1);
    expect(sweep()).toBe(1);
  });

  it('starts the clock again by itself when a pause runs past its limit, from the limit and not from when somebody looked', async () => {
    const skill = await b.mastered();
    await written(skill);
    let dto = await answer(await start(skill));
    const startedAt = b.services.now();
    b.tick(5 * MIN);
    expect((await pause(dto.id)).status).toBe(200);
    // One millisecond short of the ten minutes it is still paused.
    b.tick(PAUSE - 1);
    expect(await sitting(dto.id)).toMatchObject({ question: null, clock: { remainingMs: 10 * MIN, pause: { paused: true, leftMs: 1 } } });
    // Nobody carries on. Four minutes after the limit, the clock has been running for those four minutes.
    b.tick(1 + 4 * MIN);
    dto = await sitting(dto.id);
    expect(dto).toMatchObject({ status: 'open', question: { number: 2 } });
    expect(dto.clock).toEqual({ ...CLOCK, remainingMs: 6 * MIN, pause: { paused: false, canPause: false, times: 2, used: 1, minutes: 10, leftMs: 0, pausedMs: PAUSE } });
    expect(row(dto.id)).toMatchObject({ pausedAt: null, pauseCount: 1, pausedMs: PAUSE, deadlineAt: startedAt + ALLOWED + PAUSE });
    // "Carry on" from a page that still shows the pause changes nothing: no time is added twice.
    expect((await resume(dto.id)).status).toBe(200);
    expect(row(dto.id)).toMatchObject({ pausedMs: PAUSE, deadlineAt: startedAt + ALLOWED + PAUSE });
    expect((await today()).exams).toMatchObject([{ kind: 'open', minutesLeft: 6, paused: false }]);
    // Answers are taken again.
    dto = await answer(dto);
    expect(dto).toMatchObject({ status: 'open', answered: 2 });
    // One pause is left by count, but the pause time is used up.
    const again = await pause(dto.id);
    expect(again.status).toBe(409);
    expect((await again.json()).error).toContain('pause time is used up');
    expect(row(dto.id)).toMatchObject({ pauseCount: 1, pausedAt: null });
  });

  it('is left alone by the sweep while it is paused, and handed in by it once the pause and the clock after it have both run out', async () => {
    const skill = await b.mastered();
    await written(skill);
    let dto = await answer(await start(skill));
    let startedAt = b.services.now();
    b.tick(5 * MIN);
    expect((await pause(dto.id)).status).toBe(200);
    // Nine minutes into the pause the sweep finds a clock standing still, and touches nothing.
    b.tick(9 * MIN);
    expect(sweep()).toBe(0);
    expect(row(dto.id)).toMatchObject({ status: 'open', pausedAt: startedAt + 5 * MIN, pausedMs: 0, deadlineAt: startedAt + ALLOWED });
    // The pause ran out at the fifteenth minute. At the twentieth the sweep ends it where the limit fell, and there is still time: no hand-in.
    b.tick(6 * MIN);
    expect(sweep()).toBe(0);
    expect(row(dto.id)).toMatchObject({ status: 'open', pausedAt: null, pauseCount: 1, pausedMs: PAUSE, deadlineAt: startedAt + ALLOWED + PAUSE });
    // The moved deadline is the twenty-fifth minute. Through its grace nothing; one millisecond later the sweep hands in.
    b.tick(5 * MIN + GRACE);
    expect(sweep()).toBe(0);
    b.tick(1);
    expect(sweep()).toBe(1);
    expect(row(dto.id)).toMatchObject({ status: 'grading', endedBy: 'time', pausedAt: null, pausedMs: PAUSE });
    await b.services.jobs.idle();
    expect(row(dto.id)).toMatchObject({ status: 'graded', result: { outcome: 'failed' } });

    // Paused, then the app closed for two days: one look ends the pause at its limit and hands the sitting in, as if it had been watched throughout.
    await written(skill);
    dto = await answer(await start(skill));
    startedAt = b.services.now();
    b.tick(5 * MIN);
    expect((await pause(dto.id)).status).toBe(200);
    b.advance(2);
    expect(sweep()).toBe(1);
    expect(row(dto.id)).toMatchObject({ status: 'grading', endedBy: 'time', pausedAt: null, pauseCount: 1, pausedMs: PAUSE, deadlineAt: startedAt + ALLOWED + PAUSE });
    expect(jobs('exam.grade')).toHaveLength(2);
  });

  it('refuses a pause that is not there to be had, and keeps pausing to the profile the sitting belongs to', async () => {
    const skill = await b.mastered();
    await written(skill);
    let dto = await start(skill);
    const refused = async (words: string) => {
      const r = await pause(dto.id);
      expect(r.status, words).toBe(409);
      expect((await r.json()).error, words).toContain(words);
    };
    // Another profile can neither pause nor carry on with it.
    const other = await b.newProfile('Grace');
    expect((await b.post(`/api/exams/${dto.id}/pause`, {}, other)).status).toBe(404);
    expect((await b.post(`/api/exams/${dto.id}/resume`, {}, other)).status).toBe(404);
    expect(row(dto.id)).toMatchObject({ pausedAt: null, pauseCount: 0 });

    // A timed sitting started before pauses existed has none: its stored timing does not mention them.
    b.services.db.update(examAttempts).set({ timing: { planned_minutes: 10, standard_minutes: 15, allowed_minutes: 15, extended_time: false, grace_ms: GRACE } }).where(eq(examAttempts.id, dto.id)).run();
    expect((await sitting(dto.id)).clock!.pause).toEqual({ paused: false, canPause: false, times: 0, used: 0, minutes: 0, leftMs: 0, pausedMs: 0 });
    await refused('can’t be paused');
    // A sitting with no clock needs no pause.
    b.services.db.update(examAttempts).set({ startedAt: null, deadlineAt: null, timing: null }).where(eq(examAttempts.id, dto.id)).run();
    await refused('no clock');
    expect((await resume(dto.id)).status).toBe(200);
    expect(row(dto.id)).toMatchObject({ status: 'open', pausedAt: null, pauseCount: 0, deadlineAt: null });
    // (A sitting that old could be left with its exam still waiting.)
    beforeOneSitting(dto.id);
    expect((await b.post(`/api/exams/${dto.id}/abandon`)).status).toBe(200);

    // Once the time is up there is nothing left to pause: not in the grace, and not after it.
    dto = await start(skill);
    b.tick(ALLOWED);
    await refused('The time is up');
    expect(row(dto.id)).toMatchObject({ status: 'open', pausedAt: null, pauseCount: 0 });
    b.tick(GRACE + 1);
    await refused('The time for this exam is up');
    expect(row(dto.id)).toMatchObject({ status: 'abandoned', endedBy: 'time', pauseCount: 0 });
    expect((await resume(dto.id)).status).toBe(409);
  });

  it('does not keep a save from before a pause that arrives after the sitting has been carried on with', async () => {
    const skill = await b.mastered();
    await written(skill);
    const dto = await answer(await start(skill));
    const item = dto.question!.exercise.id;
    /** A save as the page sends it: the words, and how many pauses that page knew of. */
    const save = (text: string, pauses?: number) => b.post(`/api/exams/${dto.id}/draft`, { itemId: item, response: { type: 'short_answer', text }, ...(pauses === undefined ? {} : { pauses }) });
    expect((await save('pers', 0)).status).toBe(200);
    // Paused with newer words, and carried on with.
    expect((await pause(dto.id, { itemId: item, response: { type: 'short_answer', text: 'personalised' } })).status).toBe(200);
    expect((await resume(dto.id)).status).toBe(200);
    expect(row(dto.id)).toMatchObject({ pauseCount: 1, pausedAt: null, draft: { response: { text: 'personalised' } } });
    // A save the page sent before the pause, held up on its way, lands only now. It is older than what the pause saved, and is not kept.
    const late = await save('an older save', 0);
    expect(late.status).toBe(409);
    expect((await late.json()).error).toContain('from before the pause');
    expect(row(dto.id).draft).toMatchObject({ response: { text: 'personalised' } });
    // What the page types now, knowing of the pause, is saved as usual.
    expect(await (await save('personalised, and more', 1)).json()).toMatchObject({ saved: true });
    expect(row(dto.id).draft).toMatchObject({ response: { text: 'personalised, and more' } });
    // A page that says nothing of pauses is treated as before; a count that is not a count is refused.
    expect((await save('personalised', undefined)).status).toBe(200);
    expect((await save('x', -1)).status).toBe(400);
    expect((await save('x', 1.5)).status).toBe(400);
    expect(row(dto.id).draft).toMatchObject({ response: { text: 'personalised' } });
    // The same after a second pause: only a save that knows of both is kept.
    expect((await pause(dto.id, { itemId: item, response: { type: 'short_answer', text: 'personalized' } })).status).toBe(200);
    expect((await resume(dto.id)).status).toBe(200);
    expect((await save('from between the pauses', 1)).status).toBe(409);
    expect((await save('personalized.', 2)).status).toBe(200);
    expect(row(dto.id).draft).toMatchObject({ response: { text: 'personalized.' } });
  });

  it('counts a pause once when several windows ask together, and ends it when the sitting is left', async () => {
    const skill = await b.mastered();
    await written(skill);
    const dto = await answer(await start(skill));
    b.tick(2 * MIN);
    const three = await Promise.all([pause(dto.id), pause(dto.id), pause(dto.id)]);
    expect(three.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(row(dto.id)).toMatchObject({ pauseCount: 1, pausedAt: b.services.now() });
    // Two windows carry on at once, a minute and a half later: the deadline moves once.
    b.tick(90_000);
    const startedAt = row(dto.id).startedAt!;
    const two = await Promise.all([resume(dto.id), resume(dto.id)]);
    expect(two.map((r) => r.status)).toEqual([200, 200]);
    expect(row(dto.id)).toMatchObject({ pausedAt: null, pausedMs: 90_000, deadlineAt: startedAt + ALLOWED + 90_000 });
    // Paused again and then left: the pause ends there, so the record of it is complete.
    expect((await pause(dto.id)).status).toBe(200);
    b.tick(30_000);
    expect((await b.post(`/api/exams/${dto.id}/abandon`)).status).toBe(200);
    expect(row(dto.id)).toMatchObject({ status: 'abandoned', endedBy: 'learner', pausedAt: null, pauseCount: 2, pausedMs: 120_000 });
    for (const path of ['pause', 'resume']) expect((await b.post(`/api/exams/${dto.id}/${path}`)).status, path).toBe(409);
    // That exam is closed. A newly written one has its full time and both pauses.
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/exam/start`)).status).toBe(409);
    await written(skill);
    expect((await start(skill)).clock).toEqual({ allowedMinutes: 15, extendedTime: false, remainingMs: ALLOWED, pause: FRESH });
  });
});

describe('the project and the retake on Today', () => {
  const lines = async (mode = 'standard', profile?: string) => (await today(mode, profile)).exams;
  const never = async () => {
    const text = JSON.stringify(await lines());
    for (const word of ['passed', 'failed', 'overall', 'score', 'points', 'overdue', 'outcome', 'not_yet']) expect(text, word).not.toContain(word);
  };
  const project = (skill: SkillDetailDto, kind: string) => ({ subject: 'project', kind, skillId: skill.id, skillTitle: skill.title, levelKey: 'L1', levelName: 'Foundations', attemptId: null, questions: null, timeAllowedMinutes: null, minutesLeft: null, paused: false });

  it('follows the project once the exam is passed: to be written, being written, ready, being graded, a result, in progress, and then nothing', async () => {
    const skill = await b.mastered();
    await written(skill);
    const passed = await sit(skill);
    expect(passed.result).toMatchObject({ outcome: 'passed' });
    // `sit` opened the result. One line per level, and now it is about the project.
    expect(await lines()).toEqual([project(skill, 'offer')]);
    expect(await lines('deep')).toEqual([project(skill, 'offer')]);
    // Quick mode is reviews only, and another profile sees nothing of it.
    expect(await lines('quick')).toEqual([]);
    expect(await lines('standard', await b.newProfile('Grace'))).toEqual([]);
    expect(calls('exam.build')).toBe(1);
    await never();

    // Its brief being written, then written and waiting.
    b.mock.delayMs = 25;
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/capstone/prepare`)).status).toBe(200);
    expect(await lines()).toEqual([project(skill, 'writing')]);
    await b.services.jobs.idle();
    expect(await lines()).toEqual([project(skill, 'ready')]);

    // Handed in and being read.
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/capstone/submit`, { text: 'A short note.' })).status).toBe(200);
    expect(await lines()).toEqual([project(skill, 'grading')]);
    await b.services.jobs.idle();
    b.mock.delayMs = 0;

    // A result to see. Today says only that it is ready, however often Today is opened.
    expect(await lines()).toEqual([project(skill, 'result')]);
    expect(await lines()).toEqual([project(skill, 'result')]);
    expect(await lines('quick')).toEqual([]);
    await never();
    expect(b.services.db.select().from(capstoneSubmissions).all().map((s) => [s.status, s.passed, s.resultUnread])).toEqual([['graded', false, true]]);
    // The course page is where a project's result is shown: reading it there is seeing it.
    expect((await level1(skill.id)).capstone).toMatchObject({ state: 'not_yet', result: { passed: false } });
    expect(b.services.db.select().from(capstoneSubmissions).all().map((s) => s.resultUnread)).toEqual([false]);
    // It was "not yet", so the project is still open: in progress, to be handed in again whenever the learner likes.
    expect(await lines()).toEqual([project(skill, 'open')]);
    await never();

    // Handed in again in full, graded, and seen: the level is done and Today has nothing more to say about it.
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/capstone/submit`, { text: 'I checked a real discount in a shop, worked it through step by step, and explained why the method fits.' })).status).toBe(200);
    await b.services.jobs.idle();
    expect(await lines()).toEqual([project(skill, 'result')]);
    expect(await level1(skill.id)).toMatchObject({ capstone: { state: 'passed' }, achieved: true });
    expect(await lines()).toEqual([]);
    expect(await lines('deep')).toEqual([]);
  });

  it('says so when the project’s brief could not be written, and leaves out a skill that is paused', async () => {
    b.close();
    // A reviewer that always asks for the project brief to be written again, so it is never published.
    b = await makeBench({
      fixtures: {
        'content.verify': (input) =>
          input.mode === 'review' && input.content_kind === 'capstone'
            ? { verdict: 'regenerate', mode: 'review', resolutions: [], issues: [], patches: [], regenerate_reason: 'The brief asks for something the level did not teach.', checked_summary: '', warnings: [] }
            : demoVerify(input),
      },
    });
    const skill = await b.mastered();
    await written(skill);
    await sit(skill);
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/capstone/prepare`)).status).toBe(200);
    await b.services.jobs.idle();
    expect((await level1(skill.id)).capstone.state).toBe('stopped');
    expect(await lines()).toEqual([project(skill, 'stopped')]);
    b.services.db.update(skills).set({ status: 'paused' }).where(eq(skills.id, skill.id)).run();
    expect(await lines()).toEqual([]);
  });

  it('offers a new exam once after a result that was not a pass, and not again after "not now"', async () => {
    const skill = await b.mastered();
    await written(skill);
    // Sat and handed in, with two of four right. Nothing has opened the result yet.
    let dto = await start(skill);
    while (dto.question) dto = await answer(dto, (n) => n > 2);
    expect((await b.post(`/api/exams/${dto.id}/submit`)).status).toBe(200);
    await b.services.jobs.idle();
    const first = dto.id;
    // Until the result has been opened, Today says only that it is ready: no offer is made on top of it.
    expect(await lines()).toMatchObject([{ subject: 'exam', kind: 'result', attemptId: first }]);
    expect(row(first)).toMatchObject({ passed: false, resultUnread: true, retakeOfferClosedAt: null });
    expect(await sitting(first)).toMatchObject({ result: { outcome: 'failed' } });

    // Opened. Today now offers a new exam, in words that say nothing of how the last one went.
    const offer = { subject: 'exam', kind: 'retake', skillId: skill.id, skillTitle: skill.title, levelKey: 'L1', levelName: 'Foundations', attemptId: first, questions: null, timeAllowedMinutes: null, minutesLeft: null, paused: false };
    expect(await lines()).toEqual([offer]);
    expect(await lines('deep')).toEqual([offer]);
    expect(await lines('quick')).toEqual([]);
    await never();
    // Making the offer writes nothing: no exam is built until the learner asks.
    expect(calls('exam.build')).toBe(1);
    expect(jobs('exam.generate')).toHaveLength(1);

    // Only the profile it belongs to can put it away.
    const other = await b.newProfile('Grace');
    expect((await b.post(`/api/exams/${first}/retake/later`, {}, other)).status).toBe(404);
    expect(await lines('standard', other)).toEqual([]);
    expect(await lines()).toEqual([offer]);
    // "Not now": the offer is gone for good, however often Today is opened and however much time passes.
    const later = await b.post(`/api/exams/${first}/retake/later`);
    expect(later.status).toBe(200);
    expect(await later.json()).toEqual({ ok: true });
    expect(row(first).retakeOfferClosedAt).toBe(b.services.now());
    expect(await lines()).toEqual([]);
    b.advance(40);
    expect(await lines()).toEqual([]);
    // Saying it twice changes nothing.
    expect((await b.post(`/api/exams/${first}/retake/later`)).status).toBe(200);
    expect(row(first).retakeOfferClosedAt).toBe(b.services.now() - 40 * 86_400_000);
    // The course page still offers the new exam: Today was only not pressing.
    expect((await level1(skill.id)).exam).toMatchObject({ state: 'failed', attemptId: first });

    // A second sitting that is not a pass is a new result, with one offer of its own. Asking for the exam ends the offer.
    await written(skill);
    expect(await lines()).toMatchObject([{ kind: 'ready' }]);
    dto = await start(skill);
    while (dto.question) dto = await answer(dto, (n) => n > 2);
    await b.post(`/api/exams/${dto.id}/submit`);
    await b.services.jobs.idle();
    await sitting(dto.id);
    expect(await lines()).toEqual([{ ...offer, attemptId: dto.id }]);
    b.mock.delayMs = 25;
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/exam/prepare`)).status).toBe(200);
    expect(await lines()).toMatchObject([{ kind: 'writing' }]);
    await b.services.jobs.idle();
    b.mock.delayMs = 0;
    expect(await lines()).toMatchObject([{ kind: 'ready' }]);

    // There is nothing to put away after a pass, and nothing to offer.
    const third = await sit(skill);
    expect(third.result).toMatchObject({ outcome: 'passed' });
    expect((await b.post(`/api/exams/${third.id}/retake/later`)).status).toBe(409);
    expect(row(third.id).retakeOfferClosedAt).toBeNull();
    expect(await lines()).toMatchObject([{ subject: 'project', kind: 'offer' }]);
  });

  it('does not offer a retake for a result from before results were announced, or while a sitting is under way', async () => {
    const skill = await b.mastered();
    await written(skill);
    const failed = await sit(skill, (n) => n > 2);
    // As a sitting graded before this was built looks: it was never marked read or unread.
    b.services.db.update(examAttempts).set({ resultUnread: null }).where(eq(examAttempts.id, failed.id)).run();
    expect(await lines()).toEqual([]);
    b.services.db.update(examAttempts).set({ resultUnread: false }).where(eq(examAttempts.id, failed.id)).run();
    expect(await lines()).toMatchObject([{ kind: 'retake', attemptId: failed.id }]);
    // Once the new exam is being sat, the line is about that sitting.
    await written(skill);
    const dto = await start(skill);
    expect(await lines()).toMatchObject([{ kind: 'open', attemptId: dto.id }]);
  });
});
