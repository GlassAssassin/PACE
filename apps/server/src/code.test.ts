// Code exercises through the real routes (spec/10 §10.5; DECISIONS D12, §2.13).
//
//   - A lesson that holds code is not published until an app window has run its code in the sandbox
//     and reported back. With no window, it waits. A lesson whose own solution fails its own tests
//     never reaches a learner.
//   - A code answer is graded by its tests, by code, and gets a receipt like any other answer.
//     When the sandbox could not decide, the receipt is `ungradable`: never a pass, never a fail.
//   - The sandbox's own server serves files under the full policy and nothing else.
//
// No code is run here: a stand-in (`packages/core/src/code/fake.ts`) reports the way the sandbox
// would. The sandbox itself is tested in a real browser (e2e/phase4-sandbox.spec.ts).
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { MockAdapter } from '@pace/ai';
import {
  CODE_CHECK_LEASE_MS,
  CODE_CHECK_WAITING,
  LESSON_NOT_VERIFIED,
  isRunnable,
  resolvePaths,
  type CodeCheckClaimDto,
  type LessonAction,
  type LessonOutput,
  type LessonPlayDto,
  type RunnableExercise,
  type SkillDetailDto,
  type SkillInput,
  type StepView,
} from '@pace/core';
import { and, attempts, contentVersions, desc, engineConfig, eq, generationJobs, lessons, nodes, receipts, reviewCards } from '@pace/db';
import { demoLesson } from '../../../packages/ai/src/demoContent';
import { FAKE_FAILS, FAKE_SURVIVES, fakeCheckReport, fakeRun } from '../../../packages/core/src/code/fake';
import { botAction } from '../../../packages/core/src/testing';
import { createApp } from './app';
import { createSandboxApp, sandboxCsp, sandboxOrigin } from './sandbox';
import { createServices, type Services } from './services';

const PORT = 5317;
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));
let services: Services;
let mock: MockAdapter;
let app: Hono;
let profileId: string;

type LooseResponse = Omit<Response, 'json'> & { json(): Promise<any> };
const call = (path: string, init: RequestInit = {}, as: string = profileId): Promise<LooseResponse> => {
  const headers = new Headers(init.headers);
  headers.set('host', `127.0.0.1:${PORT}`);
  headers.set('x-pace-token', services.token);
  if (as) headers.set('x-pace-profile', as);
  if (init.body) headers.set('content-type', 'application/json');
  return Promise.resolve(app.request(`http://127.0.0.1:${PORT}${path}`, { ...init, headers })) as Promise<LooseResponse>;
};
const post = (path: string, body: unknown = {}, as?: string) => call(path, { method: 'POST', body: JSON.stringify(body) }, as);
const settled = async (id: string): Promise<SkillDetailDto> => {
  await services.jobs.idle();
  return (await call(`/api/skills/${id}`)).json();
};
/** A Demo course about programming: its lessons hold code. It stops where the first lesson waits for its code check. */
async function course(): Promise<SkillDetailDto> {
  const input: SkillInput = { requestText: 'Python programming', goal: '', targetLevel: null, deadline: null, dailyMinutes: 30, daysPerWeek: 5, equipmentReported: '', priorExperience: '' };
  const created: SkillDetailDto = await (await post('/api/skills', input)).json();
  await settled(created.id);
  await post(`/api/skills/${created.id}/confirm`);
  await settled(created.id);
  await post(`/api/skills/${created.id}/outline/approve`);
  return settled(created.id);
}
const WINDOW_A = 'window-aaaaaaaa';
const WINDOW_B = 'window-bbbbbbbb';
const claim = async (windowId = WINDOW_A, as?: string): Promise<CodeCheckClaimDto> => (await post('/api/code-checks/claim', { windowId }, as)).json();
const versionsOf = (lessonId: string) => services.db.select().from(contentVersions).where(eq(contentVersions.ownerId, lessonId)).orderBy(desc(contentVersions.version)).all();
const lessonRow = (lessonId: string) => services.db.select().from(lessons).where(eq(lessons.id, lessonId)).get()!;
const jobOf = (lessonId: string) => services.db.select().from(generationJobs).where(and(eq(generationJobs.refKind, 'lesson'), eq(generationJobs.refId, lessonId))).orderBy(desc(generationJobs.createdAt)).get()!;
/** What an app window does: take the waiting check, "run" it, and report. Returns the server's outcome. */
async function windowChecks(windowId = WINDOW_A): Promise<string | null> {
  const { check } = await claim(windowId);
  if (!check) return null;
  const body = services.db.select().from(contentVersions).where(eq(contentVersions.id, check.id)).get()!.body as LessonOutput;
  const res = await post(`/api/code-checks/${check.id}/report`, { windowId, report: fakeCheckReport(body, check.items) });
  expect(res.status).toBe(200);
  await services.jobs.idle();
  return (await res.json()).outcome;
}
/** A course whose first lesson has been checked by a window and published. */
async function readyCourse(): Promise<{ skill: SkillDetailDto; lessonId: string; body: LessonOutput }> {
  const waiting = await course();
  expect(await windowChecks()).toBe('passed');
  const skill = await settled(waiting.id);
  const lessonId = skill.lessons[0]!.id;
  expect(skill.lessons[0]).toMatchObject({ status: 'ready' });
  return { skill, lessonId, body: versionsOf(lessonId)[0]!.body as LessonOutput };
}
const act = (lessonId: string, action: LessonAction): Promise<LooseResponse> => post(`/api/lessons/${lessonId}/act`, { action });
const current = (dto: LessonPlayDto): StepView => dto.view!.steps.at(-1)!;
/** Plays with the scripted learner until `stop` says so or the lesson ends. */
async function play(lessonId: string, body: LessonOutput, dto: LessonPlayDto, stop: (v: StepView) => boolean): Promise<LessonPlayDto> {
  for (let i = 0; i < 400 && !dto.view!.completed && !stop(current(dto)); i++) {
    const res = await act(lessonId, botAction(current(dto), body));
    if (res.status !== 200) throw new Error(`${current(dto).type}: ${(await res.json()).error}`);
    dto = await res.json();
  }
  return dto;
}
const solutionOf = (e: RunnableExercise): string => (e.type === 'sql' ? e.answer.solution_sql : e.answer.solution_code);
const exerciseOf = (body: LessonOutput, id: string): RunnableExercise => body.exercises.filter(isRunnable).find((e) => e.id === id)!;

function start(adapter = new MockAdapter()): void {
  mock = adapter;
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-code-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
  services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  app = createApp({ launchSecret: null, services, port: PORT, sandboxOrigin: sandboxOrigin(5318) });
}
const newProfile = async (name: string): Promise<string> => (await (await post('/api/profiles', { displayName: name, ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 }, '')).json()).id;

beforeEach(async () => {
  start();
  profileId = await newProfile('Ada');
});
afterEach(() => services.close());

describe('the verification queue for generated code', () => {
  it('with no app window open, a lesson that holds code waits and is not published', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    // The lesson was written and passed code's own checks, but it has not been solved, reviewed or published.
    const [version] = versionsOf(lessonId);
    expect(versionsOf(lessonId)).toHaveLength(1);
    expect(version).toMatchObject({ status: 'pending_verification' });
    expect(version!.verification).toMatchObject({ solve: null, review: null, code: { status: 'queued', claims: 0, claimedBy: null } });
    expect(lessonRow(lessonId)).toMatchObject({ status: 'generating', currentVersionId: null });
    // The job is paused, not failed, and says what it is waiting for.
    expect(jobOf(lessonId)).toMatchObject({ status: 'paused', error: CODE_CHECK_WAITING });
    expect(skill.lessons[0]!.job).toMatchObject({ status: 'paused', error: CODE_CHECK_WAITING });
    // No AI call was spent on solving or reviewing a lesson whose code has not been run.
    expect(mock.requests.filter((r) => r.taskId === 'content.verify')).toHaveLength(0);
    // And a learner cannot start it.
    expect((await post(`/api/lessons/${lessonId}/start`)).status).toBe(409);
    expect((await (await call(`/api/lessons/${lessonId}`)).json()).view).toBeNull();

    // Nothing changes however long it waits, or however often the queue is woken for other reasons.
    services.clock.offsetMs += 3 * 86_400_000;
    services.jobs.resumePaused();
    await services.jobs.idle();
    expect(versionsOf(lessonId)[0]).toMatchObject({ status: 'pending_verification' });
    expect(jobOf(lessonId)).toMatchObject({ status: 'paused', error: CODE_CHECK_WAITING });
    expect(mock.requests.filter((r) => r.taskId === 'content.verify')).toHaveLength(0);
  });

  it('a window runs the lesson\'s code and reports; a passing lesson goes on to its solve and review, and is published', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    const { check, waiting } = await claim();
    expect(waiting).toBe(1);
    expect(check).not.toBeNull();
    const body = versionsOf(lessonId)[0]!.body as LessonOutput;
    const exercises = body.exercises.filter(isRunnable);
    expect(exercises.length).toBeGreaterThanOrEqual(3);
    // The window is handed every code exercise's solution, starter and broken solutions to run.
    expect(check!.items.map((i) => i.exerciseId)).toEqual(exercises.map((e) => e.id));
    expect(check!.items[0]!.runs.map((r) => r.role)).toEqual(['reference', 'starter', 'mutant', 'mutant']);
    expect(versionsOf(lessonId)[0]!.verification.code).toMatchObject({ claims: 1, claimedBy: WINDOW_A });

    const res = await post(`/api/code-checks/${check!.id}/report`, { windowId: WINDOW_A, report: fakeCheckReport(body, check!.items) });
    expect(await res.json()).toEqual({ outcome: 'passed' });
    const done = await settled(skill.id);
    expect(done.lessons[0]).toMatchObject({ status: 'ready' });
    const [version] = versionsOf(lessonId);
    expect(version).toMatchObject({ status: 'published' });
    expect(version!.verification.code).toMatchObject({ status: 'passed', claimedBy: null, leaseUntil: null, reasons: [] });
    expect(version!.verification.code!.summary).toHaveLength(exercises.length);
    // Only now was it solved blind and reviewed, and the reviewer was told how the code ran.
    const verify = mock.requests.filter((r) => r.taskId === 'content.verify').map((r) => JSON.parse(r.inputJson));
    expect(verify.map((v) => v.mode)).toEqual(['solve', 'review']);
    expect(verify[0].solve_items.map((i: { type: string }) => i.type)).not.toContain('code');
    expect(verify[1].tool_results.code_sandbox).toEqual(version!.verification.code!.summary);
    expect(verify[1].tool_results.code_sandbox[0]).toMatchObject({ reference_passed: 3, tests: 3, starter_fails: true, mutants: 2, mutants_caught: 2 });
    // Nothing is left in the queue.
    expect(await claim()).toEqual({ check: null, waiting: 0 });
  });

  it('a lesson whose own solution fails its own tests never reaches a learner', async () => {
    // A builder whose Python solution is wrong, every time it is asked.
    const broken = (input: unknown): unknown => {
      const lesson = demoLesson(input) as LessonOutput;
      const python = lesson.exercises.filter(isRunnable).find((e) => e.type === 'code' && e.language === 'python')!;
      if (python.type === 'code') python.answer.solution_code += `# ${FAKE_FAILS}\n`;
      return lesson;
    };
    services.close();
    start(new MockAdapter({ fixtures: { 'lesson.build': broken } }));
    profileId = await newProfile('Ada');

    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    expect(await windowChecks()).toBe('failed');
    // The version is rejected with code's own reasons, and was never solved or reviewed.
    const first = versionsOf(lessonId).at(-1)!;
    expect(first).toMatchObject({ status: 'rejected' });
    expect(first.verification).toMatchObject({ solve: null, review: null, code: { status: 'failed' } });
    expect(first.verification.rejected).toMatch(/did not pass its check in the sandbox: exercises\.\w+: its own solution fails its own test "t1"/);

    // The lesson is written once more, and the builder is told what failed.
    expect(versionsOf(lessonId)).toHaveLength(2);
    const builds = mock.requests.filter((r) => r.taskId === 'lesson.build').map((r) => JSON.parse(r.inputJson));
    expect(builds).toHaveLength(2);
    expect(builds[1].verifier_feedback).toMatch(/its own solution fails its own test "t1"/);
    expect(versionsOf(lessonId)[0]).toMatchObject({ status: 'pending_verification' });

    // The second writing fails the same way: the job fails visibly and nothing is published.
    expect(await windowChecks()).toBe('failed');
    const done = await settled(skill.id);
    expect(versionsOf(lessonId).map((v) => v.status)).toEqual(['rejected', 'rejected']);
    expect(lessonRow(lessonId)).toMatchObject({ status: 'queued', currentVersionId: null, failure: LESSON_NOT_VERIFIED });
    expect(jobOf(lessonId)).toMatchObject({ status: 'failed', error: LESSON_NOT_VERIFIED });
    expect(done.lessons[0]!.status).not.toBe('ready');
    expect((await post(`/api/lessons/${lessonId}/start`)).status).toBe(409);
    expect(mock.requests.filter((r) => r.taskId === 'content.verify')).toHaveLength(0);
    expect(services.db.select().from(contentVersions).where(eq(contentVersions.status, 'published')).all()).toHaveLength(0);
    expect(await claim()).toEqual({ check: null, waiting: 0 });
  });

  it('a lesson whose tests let a broken solution through is refused too (the mutation check)', async () => {
    const weak = (input: unknown): unknown => {
      const lesson = demoLesson(input) as LessonOutput;
      lesson.exercises.filter(isRunnable)[0]!.answer.mutants[0]!.code += ` # ${FAKE_SURVIVES}`;
      return lesson;
    };
    services.close();
    start(new MockAdapter({ fixtures: { 'lesson.build': weak } }));
    profileId = await newProfile('Ada');
    const skill = await course();
    expect(await windowChecks()).toBe('failed');
    expect(versionsOf(skill.lessons[0]!.id).at(-1)!.verification.rejected).toMatch(/the broken solution "m1" passes every test/);
  });

  it('a check is held on a lease: another window waits, a closed window\'s check comes back, and a late report is refused', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    const body = versionsOf(lessonId)[0]!.body as LessonOutput;
    const first = (await claim(WINDOW_A)).check!;
    // While A holds it, B gets nothing; A asking again gets the same check.
    expect((await claim(WINDOW_B)).check).toBeNull();
    expect((await claim(WINDOW_A)).check!.id).toBe(first.id);
    // A renews while it works, which keeps B out past the first lease.
    services.clock.offsetMs += CODE_CHECK_LEASE_MS - 5000;
    expect(await (await post(`/api/code-checks/${first.id}/renew`, { windowId: WINDOW_A })).json()).toEqual({ ok: true });
    services.clock.offsetMs += 10_000;
    expect((await claim(WINDOW_B)).check).toBeNull();
    // B cannot renew, release or report a check it does not hold.
    expect(await (await post(`/api/code-checks/${first.id}/renew`, { windowId: WINDOW_B })).json()).toEqual({ ok: false });
    expect(await (await post(`/api/code-checks/${first.id}/release`, { windowId: WINDOW_B })).json()).toEqual({ ok: false });
    expect((await post(`/api/code-checks/${first.id}/report`, { windowId: WINDOW_B, report: fakeCheckReport(body, first.items) })).status).toBe(409);

    // A's window closes: no more renewals. Once the lease runs out, the check is back in the queue.
    services.clock.offsetMs += CODE_CHECK_LEASE_MS + 1000;
    // A lease that has run out cannot be extended.
    expect(await (await post(`/api/code-checks/${first.id}/renew`, { windowId: WINDOW_A })).json()).toEqual({ ok: false });
    const second = (await claim(WINDOW_B)).check!;
    expect(second.id).toBe(first.id);
    // A's report, arriving late, is refused, and decides nothing.
    expect((await post(`/api/code-checks/${first.id}/report`, { windowId: WINDOW_A, report: fakeCheckReport(body, first.items) })).status).toBe(409);
    expect(versionsOf(lessonId)[0]).toMatchObject({ status: 'pending_verification' });
    // B's report is the one that counts.
    expect(await (await post(`/api/code-checks/${second.id}/report`, { windowId: WINDOW_B, report: fakeCheckReport(body, second.items) })).json()).toEqual({ outcome: 'passed' });
    expect((await settled(skill.id)).lessons[0]).toMatchObject({ status: 'ready' });
    // A report on a check that is already settled is refused.
    expect((await post(`/api/code-checks/${second.id}/report`, { windowId: WINDOW_B, report: fakeCheckReport(body, second.items) })).status).toBe(409);
  });

  it('a window whose sandbox will not start gives the check back, and that does not count against the lesson', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    const body = versionsOf(lessonId)[0]!.body as LessonOutput;
    for (let i = 0; i < 5; i++) {
      const { check } = await claim(WINDOW_A);
      expect(await (await post(`/api/code-checks/${check!.id}/release`, { windowId: WINDOW_A })).json()).toEqual({ ok: true });
    }
    expect(versionsOf(lessonId)[0]!.verification.code).toMatchObject({ status: 'queued', claims: 0, claimedBy: null });
    // The same when a report says the runner never started: nothing is decided and nothing is held against the lesson.
    for (let i = 0; i < 5; i++) {
      const { check } = await claim(WINDOW_A);
      const res = await post(`/api/code-checks/${check!.id}/report`, { windowId: WINDOW_A, report: fakeCheckReport(body, check!.items, { status: 'unavailable' }) });
      expect(await res.json()).toEqual({ outcome: 'undecided' });
    }
    expect(versionsOf(lessonId)[0]).toMatchObject({ status: 'pending_verification' });
    expect(versionsOf(lessonId)[0]!.verification.code).toMatchObject({ status: 'queued', claims: 0 });
    expect(await windowChecks(WINDOW_B)).toBe('passed');
  });

  it('a check that keeps being taken and never answered is given up, and the lesson is refused rather than left to hang', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    const firstVersion = versionsOf(lessonId)[0]!.id;
    for (let i = 0; i < 3; i++) {
      expect((await claim(`window-${i}${i}${i}${i}${i}${i}${i}${i}`)).check!.id).toBe(firstVersion);
      services.clock.offsetMs += CODE_CHECK_LEASE_MS + 1000;
    }
    // The fourth window is not handed code that has brought three runners down. The version is rejected instead.
    const fourth = await claim(WINDOW_B);
    await services.jobs.idle();
    expect(services.db.select().from(contentVersions).where(eq(contentVersions.id, firstVersion)).get()).toMatchObject({ status: 'rejected' });
    expect(services.db.select().from(contentVersions).where(eq(contentVersions.id, firstVersion)).get()!.verification.rejected).toMatch(/could not be run to the end in the app window \(tried 3 times\)/);
    expect(fourth.check?.id).not.toBe(firstVersion);
    // The lesson is written again, and that writing waits for its own check.
    expect(versionsOf(lessonId)).toHaveLength(2);
    expect(versionsOf(lessonId)[0]).toMatchObject({ status: 'pending_verification' });
    // A report that says the runner crashed counts against the lesson in the same way.
    const body = versionsOf(lessonId)[0]!.body as LessonOutput;
    const { check } = await claim(WINDOW_A);
    expect(await (await post(`/api/code-checks/${check!.id}/report`, { windowId: WINDOW_A, report: fakeCheckReport(body, check!.items, { status: 'crashed' }) })).json()).toEqual({ outcome: 'undecided' });
    expect(versionsOf(lessonId)[0]!.verification.code).toMatchObject({ status: 'queued', claims: 1, claimedBy: null });
  });

  it('a window only takes checks of its own profile, and only well-formed reports are read', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    const versionId = versionsOf(lessonId)[0]!.id;
    const body = versionsOf(lessonId)[0]!.body as LessonOutput;
    const other = await newProfile('Grace');
    expect(await claim(WINDOW_B, other)).toEqual({ check: null, waiting: 0 });
    const { check } = await claim(WINDOW_A);
    const report = fakeCheckReport(body, check!.items);
    // Another profile's window cannot report, renew or release it.
    expect((await post(`/api/code-checks/${versionId}/report`, { windowId: WINDOW_A, report }, other)).status).toBe(404);
    expect((await post(`/api/code-checks/${versionId}/renew`, { windowId: WINDOW_A }, other)).status).toBe(404);
    expect((await post(`/api/code-checks/${versionId}/release`, { windowId: WINDOW_A }, other)).status).toBe(404);
    expect((await post('/api/code-checks/no-such-version/report', { windowId: WINDOW_A, report })).status).toBe(404);
    // A report is data, checked against its schema. It cannot carry a verdict of its own.
    expect((await post(`/api/code-checks/${versionId}/report`, { windowId: WINDOW_A, report: { ...report, outcome: 'passed' } })).status).toBe(400);
    expect((await post(`/api/code-checks/${versionId}/report`, { windowId: WINDOW_A, report: { items: [{ ...report.items[0], verified: true }] } })).status).toBe(400);
    expect((await post(`/api/code-checks/${versionId}/report`, { windowId: 'x', report })).status).toBe(400);
    expect((await post('/api/code-checks/claim', { windowId: '../../etc' })).status).toBe(400);
    expect((await post('/api/code-checks/claim', { windowId: WINDOW_A }, '')).status).toBe(400);
    // Without the session token there is no queue at all.
    expect((await app.request(`http://127.0.0.1:${PORT}/api/code-checks/claim`, { method: 'POST', headers: { host: `127.0.0.1:${PORT}`, 'content-type': 'application/json' }, body: JSON.stringify({ windowId: WINDOW_A }) })).status).toBe(401);
    expect(versionsOf(lessonId)[0]).toMatchObject({ status: 'pending_verification' });
  });

  it('a version overtaken by a newer writing of the lesson is not run', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    const versionId = versionsOf(lessonId)[0]!.id;
    services.db.update(lessons).set({ run: lessonRow(lessonId).run + 1 }).where(eq(lessons.id, lessonId)).run();
    expect((await claim()).check).toBeNull();
    expect(services.db.select().from(contentVersions).where(eq(contentVersions.id, versionId)).get()).toMatchObject({ status: 'rejected' });
  });
});

describe('a code exercise in a lesson', () => {
  it('never sends the solution or the broken solutions before the reveal, and gives SQL its expected rows', async () => {
    const { lessonId, body } = await readyCourse();
    let dto: LessonPlayDto = await (await post(`/api/lessons/${lessonId}/start`)).json();
    dto = await play(lessonId, body, dto, (v) => v.type === 'exercise' && !!v.exercise.code);
    const step = current(dto);
    if (step.type !== 'exercise' || !step.exercise.code) throw new Error('expected a code exercise');
    const e = exerciseOf(body, step.exercise.id);
    expect(step.exercise.code).toMatchObject({ language: 'python', starter_code: e.starter_code });
    expect(step.exercise.code.tests).toEqual(e.tests.map((t) => ({ id: t.id, name: t.name, hidden: t.hidden })));
    expect(step).toMatchObject({ answer_md: null, explanation_md: null, canHint: true });
    const sent = JSON.stringify(dto);
    for (const x of body.exercises.filter(isRunnable)) {
      expect(sent).not.toContain(JSON.stringify(solutionOf(x)).slice(1, -1));
      for (const m of x.answer.mutants) expect(sent).not.toContain(JSON.stringify(m.code).slice(1, -1));
    }

    // The SQL item, when it comes, carries the rows its reference solution returned in the sandbox check.
    const expected = versionsOf(lessonId)[0]!.verification.code!.expected;
    const query = body.exercises.filter(isRunnable).find((x) => x.type === 'sql')!;
    expect(Object.keys(expected)).toEqual([query.id]);
    dto = await play(lessonId, body, dto, (v) => v.type === 'exercise' && v.exercise.type === 'sql');
    const sqlStep = current(dto);
    if (sqlStep.type !== 'exercise' || !sqlStep.exercise.code) throw new Error('expected the SQL exercise');
    expect(sqlStep.exercise.code.plan.sql).toMatchObject({ ordered: true });
    expect(sqlStep.exercise.code.plan.tests.map((t) => (t.kind === 'rows' ? t.expect : 'x'))).toEqual(query.tests.map((t) => expected[query.id]![t.id]));
  });

  it('practice: a failed check, then a passing one; graded by the tests for feedback, with no receipt', async () => {
    const { lessonId, body } = await readyCourse();
    let dto: LessonPlayDto = await (await post(`/api/lessons/${lessonId}/start`)).json();
    dto = await play(lessonId, body, dto, (v) => v.type === 'exercise' && !!v.exercise.code);
    const e = exerciseOf(body, (current(dto) as Extract<StepView, { type: 'exercise' }>).exercise.id);
    if (e.type !== 'code') throw new Error('expected a code exercise');
    const answer = (code: string, run = fakeRun(e, code)) => act(lessonId, { type: 'answer', response: { type: 'code', code, run } });

    // Nothing of the learner's own: refused, and nothing stored.
    expect((await answer(e.starter_code)).status).toBe(409);
    expect((await answer('   ')).status).toBe(409);
    // An answer of the wrong kind for this item.
    expect((await act(lessonId, { type: 'answer', response: { type: 'free_recall', text: 'the code' } })).status).toBe(409);

    dto = await (await answer(e.answer.mutants[0]!.code)).json();
    let step = current(dto) as Extract<StepView, { type: 'exercise' }>;
    expect(step.attempts).toHaveLength(1);
    expect(step.attempts[0]).toMatchObject({ correct: false, grade: 'partial', score: 2 / 3 });
    expect(step).toMatchObject({ answer_md: null, canContinue: true, canHint: true });

    // A run the sandbox could not make is not a miss: it reveals nothing and counts for nothing.
    dto = await (await answer('def total(prices):\n    return 0\n', fakeRun(e, 'x', { status: 'unavailable' }))).json();
    step = current(dto) as Extract<StepView, { type: 'exercise' }>;
    expect(step.attempts[1]).toMatchObject({ correct: false, grade: 'ungradable', feedbackLine: null });
    expect(step.answer_md).toBeNull();

    dto = await (await answer(e.answer.solution_code)).json();
    step = current(dto) as Extract<StepView, { type: 'exercise' }>;
    expect(step.attempts[2]).toMatchObject({ correct: true, grade: 'recalled', score: 1, feedbackLine: 'All 3 tests passed.' });
    // Now the solution and its explanation are shown.
    expect(step.answer_md).toContain(e.answer.solution_code.trim());
    expect(step.explanation_md).toBe(e.explanation_md);

    // Every check was stored as an answer; practice writes no receipt.
    const stored = services.db.select().from(attempts).where(and(eq(attempts.lessonId, lessonId), eq(attempts.itemId, e.id))).all();
    expect(stored).toHaveLength(3);
    expect(stored.map((a) => a.context)).toEqual(['practice', 'practice', 'practice']);
    expect((stored[2]!.response as { code: string }).code).toBe(e.answer.solution_code);
    expect(services.db.select().from(receipts).all()).toHaveLength(0);
    // No AI call graded any of it.
    expect(mock.requests.filter((r) => r.taskId === 'answer.grade')).toHaveLength(0);
  });

  it('a check from memory: the code is stored, then the "how sure" pick, then a receipt graded by the tests', async () => {
    const { skill, lessonId, body } = await readyCourse();
    let dto: LessonPlayDto = await (await post(`/api/lessons/${lessonId}/start`)).json();
    dto = await play(lessonId, body, dto, (v) => v.type === 'verify');
    const step = current(dto) as Extract<StepView, { type: 'verify' }>;
    const e = exerciseOf(body, step.exercise.id);
    if (e.type !== 'code') throw new Error('expected a code exercise');
    expect(e.language).toBe('javascript');
    expect(step).toMatchObject({ phase: 'answer', assistance: 'after_grading', answer_md: null, canRetry: false });

    dto = await (await act(lessonId, { type: 'answer', response: { type: 'code', code: e.answer.solution_code, run: fakeRun(e, e.answer.solution_code) } })).json();
    // Stored, and nothing graded yet: the pick comes before any feedback.
    expect(current(dto)).toMatchObject({ type: 'verify', phase: 'confidence', result: null, answer_md: null });
    expect(services.db.select().from(receipts).all()).toHaveLength(0);
    dto = await (await act(lessonId, { type: 'confidence', value: 90 })).json();
    const graded = current(dto) as Extract<StepView, { type: 'verify' }>;
    expect(graded).toMatchObject({ phase: 'graded', assistance: 'open', canRetry: false, result: { grade: 'recalled', feedbackLine: 'All 3 tests passed.', ungradableReason: null } });
    expect(graded.answer_md).toContain(e.answer.solution_code.trim());

    const [receipt] = services.db.select().from(receipts).all();
    expect(services.db.select().from(receipts).all()).toHaveLength(1);
    expect(receipt).toMatchObject({ kind: 'encode', grade: 'recalled', modelGrade: 'recalled', score: 1, rating: 'easy', confidence: 90, graderIdentity: 'code', itemId: e.id, nodeKey: e.node_id, production: e.answer.solution_code, ungradableReason: null });
    expect(receipt!.rubricNotes).toBe('Checked by running the tests in the sandbox: 3 of 3 passed.');
    // The receipt did what any receipt does: the method is under way and booked for review.
    const node = services.db.select().from(nodes).where(and(eq(nodes.skillId, skill.id), eq(nodes.nodeKey, e.node_id!))).get()!;
    expect(node.state).not.toBe('untouched');
    expect(services.db.select().from(reviewCards).where(and(eq(reviewCards.skillId, skill.id), eq(reviewCards.nodeKey, e.node_id!))).all()).toHaveLength(1);
    expect(mock.requests.filter((r) => r.taskId === 'answer.grade')).toHaveLength(0);
    // Grading again writes nothing new.
    expect((await act(lessonId, { type: 'regrade' })).status).toBe(409);
    expect(services.db.select().from(receipts).all()).toHaveLength(1);
  });

  it('a check from memory that fails its tests is a lapsed or partial receipt, and "I don\'t know" is lapsed without a run', async () => {
    for (const [code, grade, rating] of [
      ['partial', 'partial', 'hard'],
      ['blank', 'lapsed', 'again'],
    ] as const) {
      services.close();
      start();
      profileId = await newProfile('Ada');
      const { lessonId, body } = await readyCourse();
      let dto: LessonPlayDto = await (await post(`/api/lessons/${lessonId}/start`)).json();
      dto = await play(lessonId, body, dto, (v) => v.type === 'verify');
      const e = exerciseOf(body, (current(dto) as Extract<StepView, { type: 'verify' }>).exercise.id);
      if (e.type !== 'code') throw new Error('expected a code exercise');
      const text = code === 'blank' ? '' : e.answer.mutants[0]!.code;
      await act(lessonId, { type: 'answer', response: { type: 'code', code: text, run: code === 'blank' ? null : fakeRun(e, text) } });
      dto = await (await act(lessonId, { type: 'confidence', value: 50 })).json();
      expect(current(dto)).toMatchObject({ type: 'verify', phase: 'graded', canRetry: false, result: { grade, ungradableReason: null } });
      expect(services.db.select().from(receipts).all()).toMatchObject([{ kind: 'encode', grade, rating, graderIdentity: 'code' }]);
    }
  });

  it('when the sandbox could not decide, the receipt is ungradable: it lowers nothing, books nothing, and the learner may try again', async () => {
    const { skill, lessonId, body } = await readyCourse();
    let dto: LessonPlayDto = await (await post(`/api/lessons/${lessonId}/start`)).json();
    dto = await play(lessonId, body, dto, (v) => v.type === 'verify');
    const e = exerciseOf(body, (current(dto) as Extract<StepView, { type: 'verify' }>).exercise.id);
    if (e.type !== 'code') throw new Error('expected a code exercise');
    const submit = async (run: ReturnType<typeof fakeRun>): Promise<LessonPlayDto> => {
      await act(lessonId, { type: 'answer', response: { type: 'code', code: e.answer.solution_code, run } });
      return (await act(lessonId, { type: 'confidence', value: 70 })).json();
    };
    const nodeState = () => services.db.select().from(nodes).where(and(eq(nodes.skillId, skill.id), eq(nodes.nodeKey, e.node_id!))).get()!.state;
    const before = nodeState();

    // The code was right, but the runner never started. That is not a pass. It is not a fail either.
    dto = await submit(fakeRun(e, e.answer.solution_code, { status: 'unavailable' }));
    let step = current(dto) as Extract<StepView, { type: 'verify' }>;
    expect(step).toMatchObject({ phase: 'graded', canRetry: true, result: { grade: 'ungradable', ungradableReason: 'The code runner did not start on this device, so your code could not be checked.' } });
    // It can be tried again, so the solution stays on the server: a runner that fails must not be a way to read it first.
    expect(step).toMatchObject({ assistance: 'after_grading', answer_md: null, explanation_md: null });
    let rows = services.db.select().from(receipts).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ grade: 'ungradable', rating: null, score: 0, graderIdentity: 'code' });
    expect(rows[0]!.ungradableReason).toMatch(/did not start/);
    expect(nodeState()).toBe(before);
    expect(services.db.select().from(reviewCards).where(eq(reviewCards.skillId, skill.id)).all()).toHaveLength(0);

    // Trying again is allowed only here, and it is a new answer with a receipt of its own.
    expect((await act(lessonId, { type: 'retry' })).status).toBe(200);
    dto = await submit(fakeRun(e, e.answer.solution_code, { status: 'crashed' }));
    expect(current(dto)).toMatchObject({ canRetry: true, result: { grade: 'ungradable' } });
    await act(lessonId, { type: 'retry' });
    dto = await submit(fakeRun(e, e.answer.solution_code));
    step = current(dto) as Extract<StepView, { type: 'verify' }>;
    expect(step).toMatchObject({ phase: 'graded', canRetry: false, result: { grade: 'recalled' } });
    rows = services.db.select().from(receipts).orderBy(receipts.createdAt, receipts.id).all();
    expect(rows.map((r) => r.grade).sort()).toEqual(['recalled', 'ungradable', 'ungradable']);
    expect(new Set(rows.map((r) => r.attemptId)).size).toBe(3);
    expect(services.db.select().from(reviewCards).where(eq(reviewCards.skillId, skill.id)).all()).toHaveLength(1);
    // A graded answer cannot be tried again.
    expect((await act(lessonId, { type: 'retry' })).status).toBe(409);
  });

  // Phase 6, Part 6b: a paired device (a phone) has no code runner, so a code question met there is left for the computer.
  it('left for the computer: nothing is measured in practice or from memory, nothing is given away, and it can still be done', async () => {
    const { skill, lessonId, body } = await readyCourse();
    const LEFT = 'Code is run at the computer, so this one was left for there. Nothing was checked, and it does not count against you.';
    let dto: LessonPlayDto = await (await post(`/api/lessons/${lessonId}/start`)).json();
    dto = await play(lessonId, body, dto, (v) => v.type === 'exercise' && !!v.exercise.code);
    const practised = exerciseOf(body, (current(dto) as Extract<StepView, { type: 'exercise' }>).exercise.id);

    // Practice. No code is asked for: this is not an answer, and the blank-code refusal does not apply.
    let res = await act(lessonId, { type: 'answer', response: { type: practised.type, code: '', run: null, postponed: true } });
    expect(res.status).toBe(200);
    dto = await res.json();
    const practice = current(dto) as Extract<StepView, { type: 'exercise' }>;
    expect(practice.attempts.at(-1)).toMatchObject({ correct: false, grade: 'ungradable', note: LEFT });
    expect(practice.attempts.at(-1)!.skipped).toBeUndefined();
    // It may be passed over, and the worked answer stays on the server: leaving it is not a way to read it.
    expect(practice).toMatchObject({ canContinue: true, answer_md: null, explanation_md: null });
    expect(services.db.select().from(receipts).all()).toHaveLength(0);
    // The step is still open: at the computer the same question takes a real answer.
    res = await act(lessonId, { type: 'answer', response: { type: practised.type, code: solutionOf(practised), run: fakeRun(practised, solutionOf(practised)) } });
    expect(((await res.json()) as LessonPlayDto).view!.steps.at(-1)).toMatchObject({ attempts: [{ grade: 'ungradable' }, { correct: true }] });

    // From memory. It is graded at once as not measured: there is no "how sure" pick, because nothing was answered.
    dto = await play(lessonId, body, await (await call(`/api/lessons/${lessonId}`)).json(), (v) => v.type === 'verify');
    const checked = exerciseOf(body, (current(dto) as Extract<StepView, { type: 'verify' }>).exercise.id);
    const nodeState = () => services.db.select().from(nodes).where(and(eq(nodes.skillId, skill.id), eq(nodes.nodeKey, checked.node_id!))).get()!.state;
    const before = nodeState();
    const cardsBefore = services.db.select().from(reviewCards).where(eq(reviewCards.skillId, skill.id)).all().length;
    res = await act(lessonId, { type: 'answer', response: { type: checked.type, code: '', run: null, postponed: true } });
    expect(res.status).toBe(200);
    const step = current(await res.json()) as Extract<StepView, { type: 'verify' }>;
    expect(step).toMatchObject({ phase: 'graded', canRetry: true, result: { grade: 'ungradable', ungradableReason: LEFT } });
    expect(step).toMatchObject({ assistance: 'after_grading', answer_md: null, explanation_md: null });
    const rows = services.db.select().from(receipts).all();
    expect(rows).toHaveLength(1);
    // Unlike "I don't know", which is a blank answer and a counted miss, this lowers nothing and books nothing.
    expect(rows[0]).toMatchObject({ grade: 'ungradable', rating: null, score: 0, graderIdentity: 'code', ungradableReason: LEFT });
    expect(nodeState()).toBe(before);
    expect(services.db.select().from(reviewCards).where(eq(reviewCards.skillId, skill.id)).all()).toHaveLength(cardsBefore);
    // At the computer it can be tried again, for a receipt of its own. On the phone it can be passed over: the lesson goes on.
    expect((await act(lessonId, { type: 'retry' })).status).toBe(200);
    expect((await act(lessonId, { type: 'answer', response: { type: checked.type, code: '', run: null, postponed: true } })).status).toBe(200);
    expect((await act(lessonId, { type: 'continue' })).status).toBe(200);
    expect(services.db.select().from(receipts).all().map((r) => r.grade)).toEqual(['ungradable', 'ungradable']);
  });

  it('a whole lesson with code can be taken to the end by the scripted learner', async () => {
    const { skill, lessonId, body } = await readyCourse();
    let dto: LessonPlayDto = await (await post(`/api/lessons/${lessonId}/start`)).json();
    dto = await play(lessonId, body, dto, () => false);
    expect(dto.view!.completed).toBe(true);
    const done = services.db.select().from(receipts).where(eq(receipts.skillId, skill.id)).all();
    expect(done.filter((r) => r.graderIdentity === 'code')).toHaveLength(1);
    expect(done.every((r) => r.kind === 'encode')).toBe(true);
  });
});

describe('the sandbox origin', () => {
  const APP_ORIGINS = [`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`];
  const root = mkdtempSync(join(tmpdir(), 'pace-sandbox-'));
  mkdirSync(join(root, 'assets'));
  mkdirSync(join(root, 'pyodide', '1.0'), { recursive: true });
  writeFileSync(join(root, 'runner.html'), '<meta name="pace-app-origins" content="__PACE_APP_ORIGINS__"><script type="module" src="/assets/runner.js"></script>');
  writeFileSync(join(root, 'assets', 'runner.js'), 'export {};');
  writeFileSync(join(root, 'assets', 'worker.js'), 'export {};');
  writeFileSync(join(root, 'pyodide', '1.0', 'pyodide.asm.wasm'), 'wasm');
  writeFileSync(join(root, 'secret.env'), 'KEY=1');
  const sandbox = createSandboxApp({ root, port: 5318, appOrigins: APP_ORIGINS });
  const get = (path: string, init: RequestInit = {}) => sandbox.request(`http://127.0.0.1:5318${path}`, { ...init, headers: { host: '127.0.0.1:5318', ...(init.headers as Record<string, string> | undefined) } });
  const POLICY = `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; form-action 'none'; frame-ancestors http://127.0.0.1:${PORT} http://localhost:${PORT}; base-uri 'none'`;

  it('serves the runner and its files with the full policy of spec/10 §10.5 on every response', async () => {
    expect(sandboxCsp(APP_ORIGINS)).toBe(POLICY);
    for (const path of ['/runner.html', '/assets/runner.js', '/assets/worker.js', '/pyodide/1.0/pyodide.asm.wasm', '/nothing-here', '/api/session']) {
      const res = await get(path);
      expect(res.headers.get('content-security-policy'), path).toBe(POLICY);
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
      // Never CORS, never a cookie.
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
      expect(res.headers.get('set-cookie')).toBeNull();
    }
    const page = await get('/runner.html');
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
    expect(page.headers.get('cache-control')).toBe('no-store');
    // The runner page is told which origins it may take messages from.
    expect(await page.text()).toContain(`content="http://127.0.0.1:${PORT} http://localhost:${PORT}"`);
    expect((await get('/assets/runner.js')).headers.get('content-type')).toContain('text/javascript');
    expect((await get('/pyodide/1.0/pyodide.asm.wasm')).headers.get('content-type')).toBe('application/wasm');
    expect((await get('/pyodide/1.0/pyodide.asm.wasm')).headers.get('cache-control')).toContain('immutable');
  });

  it('has no API, takes no writes, lists nothing, and serves nothing outside its folder', async () => {
    for (const path of ['/', '/api/session', '/api/ping', '/api/code-checks/claim', '/health', '/assets', '/assets/', '/secret.env', '/..%2f..%2fpackage.json', '/assets/..%2f..%2f..%2fpackage.json', '/%2e%2e/%2e%2e/package.json', '/assets/../../package.json']) {
      expect((await get(path)).status, path).toBe(404);
    }
    expect((await get('/%')).status).toBe(400);
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const res = await get('/runner.html', { method, body: method === 'OPTIONS' ? undefined : 'x' });
      expect(res.status, method).toBe(405);
      expect(res.headers.get('allow')).toBe('GET, HEAD');
    }
    // Reached under any other name for this machine, it refuses (DNS rebinding).
    for (const host of ['localhost:5318', 'evil.test', '127.0.0.1:5317', '127.0.0.1']) expect((await get('/runner.html', { headers: { host } })).status, host).toBe(403);
  });

  it('the app allows the sandbox in a frame and nothing else, tells the window where it is, and refuses its origin', async () => {
    const session = await (await call('/api/session')).json();
    expect(session.sandboxOrigin).toBe('http://127.0.0.1:5318');
    // The sandbox's origin is not the app's: the app's server refuses it, and grants it no CORS.
    for (const path of ['/api/session', '/api/ping', '/api/code-checks/claim']) {
      const res = await call(path, { method: path.endsWith('claim') ? 'POST' : 'GET', headers: { origin: 'http://127.0.0.1:5318' } });
      expect(res.status, path).toBe(403);
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
    }
    const web = mkdtempSync(join(tmpdir(), 'pace-web-'));
    writeFileSync(join(web, 'index.html'), '<!doctype html>');
    const page = (origin: string | null) => createApp({ launchSecret: null, services, port: PORT, webDist: web, sandboxOrigin: origin }).request(`http://127.0.0.1:${PORT}/`, { headers: { host: `127.0.0.1:${PORT}` } });
    expect((await page('http://127.0.0.1:5318')).headers.get('content-security-policy')).toContain("frame-src http://127.0.0.1:5318; object-src 'none'");
    // With no sandbox being served, the app allows no frame at all.
    expect((await page(null)).headers.get('content-security-policy')).toContain("frame-src 'none'; object-src 'none'");
    // And no page anywhere, another local server included, may hold the app in a frame.
    const framed = await page(null);
    expect(framed.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(framed.headers.get('x-frame-options')).toBe('DENY');
  });
});
