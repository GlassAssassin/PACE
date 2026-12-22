// A course as a file (Phase 6, part 6d), through the routes, on the mock engine: what goes into the
// file and what never does, taking it in as another profile with no AI call, and every way a damaged
// or hostile file is turned away with nothing stored.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { MockAdapter } from '@pace/ai';
import {
  COURSE_FILE_FORMAT,
  COURSE_IMPORT_LIMIT_BYTES,
  COURSE_TABLE_SIDES,
  CourseFileError,
  IMPORTED_CODE_FAILED,
  courseShape,
  exportCourse,
  resolvePaths,
  type CodeCheckClaimDto,
  type CourseExportDto,
  type CourseFileDocument,
  type CourseImportDto,
  type LessonOutput,
  type LessonPlayDto,
  type LevelCheckDto,
  type ProfileExportDto,
  type ReviewPlayDto,
  type SkillDetailDto,
  type SkillSummaryDto,
  type TodayDto,
  type UnitCheckDto,
} from '@pace/core';
import { contentVersions, courseImports, engineConfig, eq, equipmentItems, exams, lessons, levels, nodes, reviewCards, schema, skills, sql, unitChecks } from '@pace/db';
import { FAKE_FAILS, fakeCheckReport } from '../../../packages/core/src/code/fake';
import { botAction } from '../../../packages/core/src/testing';
import { createApp } from './app';
import { profilePortabilityTables } from './portability';
import { createServices, type Services } from './services';

const PORT = 5319;
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));
const EPOCH = Date.parse('2030-01-01T12:00:00.000Z');
const DAY = 86_400_000;
/** Seven words: the demo grader reads six or more as a full answer. */
const FULL = 'The idea holds because of the reason behind it.';
const ULID = /[0-9A-HJKMNP-TV-Z]{26}/;
let services: Services;
let app: Hono;
let ada: string;
let ben: string;

type LooseResponse = Omit<Response, 'json'> & { json(): Promise<any> };
const call = (path: string, init: RequestInit & { profile?: string | null } = {}): Promise<LooseResponse> => {
  const headers = new Headers(init.headers);
  headers.set('host', `127.0.0.1:${PORT}`);
  headers.set('x-pace-token', services.token);
  const profile = init.profile === undefined ? ada : init.profile;
  if (profile) headers.set('x-pace-profile', profile);
  if (init.body) headers.set('content-type', 'application/json');
  return Promise.resolve(app.request(`http://127.0.0.1:${PORT}${path}`, { ...init, headers })) as Promise<LooseResponse>;
};
const post = (path: string, body: unknown = {}, profile?: string) => call(path, { method: 'POST', body: JSON.stringify(body), ...(profile ? { profile } : {}) });
const newProfile = async (name: string): Promise<string> =>
  (await (await call('/api/profiles', { method: 'POST', body: JSON.stringify({ displayName: name, ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 }), profile: null })).json()).id;
const db = () => services.db;
const detail = async (id: string, profile?: string): Promise<SkillDetailDto> => (await call(`/api/skills/${id}`, profile ? { profile } : {})).json();

async function course(requestText: string, goal = ''): Promise<SkillDetailDto> {
  const created: SkillDetailDto = await (await post('/api/skills', { requestText, goal, targetLevel: null, deadline: null, dailyMinutes: 60, daysPerWeek: 5, equipmentReported: 'A calculator I own', priorExperience: 'I did this at school once' })).json();
  await services.jobs.idle();
  await post(`/api/skills/${created.id}/confirm`);
  await services.jobs.idle();
  await post(`/api/skills/${created.id}/outline/approve`);
  await services.jobs.idle();
  return detail(created.id);
}
const bodyOf = (lessonId: string): LessonOutput => {
  const lesson = db().select().from(lessons).where(eq(lessons.id, lessonId)).get()!;
  return db().select().from(contentVersions).where(eq(contentVersions.id, lesson.currentVersionId!)).get()!.body as LessonOutput;
};
/** Takes a lesson to its end as `profile`, having it written first if need be. */
async function play(skillId: string, lessonId: string, profile = ada): Promise<void> {
  if (!db().select().from(lessons).where(eq(lessons.id, lessonId)).get()!.currentVersionId) {
    expect((await post(`/api/skills/${skillId}/lessons/${lessonId}/generate`, {}, profile)).status).toBe(200);
    await services.jobs.idle();
  }
  const body = bodyOf(lessonId);
  const started = await post(`/api/lessons/${lessonId}/start`, {}, profile);
  expect(started.status).toBe(200);
  let dto: LessonPlayDto = await started.json();
  for (let i = 0; i < 300 && !dto.view!.completed; i++) dto = await (await post(`/api/lessons/${lessonId}/act`, { action: botAction(dto.view!.steps.at(-1)!, body) }, profile)).json();
  expect(dto.view!.completed).toBe(true);
  await services.jobs.idle();
}
const percentOf = (prompt: string): string => {
  const m = /(\d+(?:\.\d+)?)% of (\d+(?:\.\d+)?)/.exec(prompt);
  return m ? String((Number(m[1]) * Number(m[2])) / 100) : '0';
};
async function reviewAll(profile = ada): Promise<number> {
  const post = (path: string, body: unknown = {}) => call(path, { method: 'POST', body: JSON.stringify(body), profile });
  const res = await post('/api/reviews/start', { mode: 'standard', minutes: 60 });
  if (res.status === 409) return 0;
  let dto: ReviewPlayDto = await res.json();
  let answered = 0;
  for (let i = 0; i < 60 && !dto.view.completed; i++) {
    const item = dto.view.current!;
    const action = item.phase === 'answer' ? { type: 'answer', text: item.input === 'number' ? percentOf(item.prompt_md) : FULL } : item.phase === 'confidence' ? { type: 'confidence', value: 70 } : { type: 'continue' };
    if (item.phase === 'answer') answered++;
    dto = await (await post(`/api/reviews/${dto.id}/act`, { action })).json();
  }
  await services.jobs.idle();
  return answered;
}
const exported = async (skillId: string, profile?: string): Promise<CourseExportDto> => {
  const res = await call(`/api/skills/${skillId}/course-file`, profile ? { profile } : {});
  expect(res.status).toBe(200);
  return res.json();
};
const take = (doc: unknown, profile = ben) => post('/api/skills/import', doc, profile);
/** Every row of every table, to show that a refused file stored nothing. */
const dump = () => JSON.stringify(profilePortabilityTables.map((t) => [t.name, db().all(sql`SELECT * FROM ${sql.identifier(t.name)} ORDER BY id`)]));
const aiCalls = () => services.mock.requests.length;
const rowsOf = (skillId: string) =>
  Object.fromEntries(
    profilePortabilityTables
      .filter((t) => t.columns.some((c) => c.name === 'skill_id'))
      .map((t) => [t.name, db().all<{ id: string }>(sql`SELECT * FROM ${sql.identifier(t.name)} WHERE skill_id = ${skillId}`).length]),
  );

beforeEach(async () => {
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-course-file-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock: new MockAdapter(), token: 'test-token' });
  services.now = () => EPOCH + services.clock.offsetMs;
  db().update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  app = createApp({ launchSecret: null, services, port: PORT });
  ada = await newProfile('Ada Quillfeather');
  ben = await newProfile('Ben');
});
afterEach(() => services.close());

describe('which side of a course file each table is on', () => {
  it('has a line for every table in the schema, and no line for a table that is gone', () => {
    const tables = Object.values(schema).filter((v) => typeof v === 'object' && v !== null && Symbol.for('drizzle:IsDrizzleTable') in v);
    expect(tables.length).toBeGreaterThan(40);
    expect(Object.keys(COURSE_TABLE_SIDES).sort()).toEqual(profilePortabilityTables.map((t) => t.name).sort());
    expect(profilePortabilityTables).toHaveLength(tables.length);
    for (const [name, side] of Object.entries(COURSE_TABLE_SIDES)) expect(side.note.length, name).toBeGreaterThan(5);
    // The tables something of which goes into a file. Everything a learner did is on the other side.
    expect(Object.entries(COURSE_TABLE_SIDES).filter(([, v]) => v.side === 'course').map(([name]) => name).sort()).toEqual(['content_versions', 'course_maps', 'equipment_items', 'exams', 'lessons', 'levels', 'nodes', 'skills', 'teachability_reports', 'units']);
  });
});

describe('a course as a file', () => {
  /** Ada's course with everything a learner leaves behind: answers, reviews, a report that had a lesson rewritten, a sat exam. */
  async function lived(): Promise<SkillDetailDto> {
    const skill = await course('Percentages and ratios', 'To check discounts in shops');
    await play(skill.id, skill.lessons[0]!.id);
    await play(skill.id, skill.lessons[1]!.id);
    expect((await post(`/api/lessons/${skill.lessons[0]!.id}/report`, { reason: 'unclear', note: 'Ada found the setup of the second example muddled.' })).status).toBe(201);
    await services.jobs.idle();
    expect((await post('/api/learning-profile/traits/motivation/note', { note: 'Ada learns best before breakfast.' })).status).toBeLessThan(500);
    services.clock.offsetMs += 3 * DAY;
    expect(await reviewAll()).toBe(4);
    // The level exam, written and sat.
    expect((await post(`/api/skills/${skill.id}/levels/L1/exam/prepare`)).status).toBe(200);
    await services.jobs.idle();
    const sitting = await (await post(`/api/skills/${skill.id}/levels/L1/exam/start`)).json();
    expect(sitting.id).toBeTruthy();
    return detail(skill.id);
  }

  it('holds the course and nothing about the person who took it', async () => {
    const skill = await lived();
    const before = aiCalls();
    const out = await exported(skill.id);
    expect(aiCalls()).toBe(before);
    expect(Object.keys(out.json).sort()).toEqual(['appVersion', 'exams', 'exportedAt', 'format', 'formatVersion', 'lessons', 'levels', 'material', 'outline', 'skill', 'startLevelKey', 'teachability', 'transfers']);
    expect(out.json).toMatchObject({ format: COURSE_FILE_FORMAT, formatVersion: 1, appVersion: 'test', startLevelKey: 'L1', material: [] });
    // What was asked for travels, as typed. Nothing else typed about the learner does.
    expect(out.json.skill).toEqual({ requestText: 'Percentages and ratios', goal: 'To check discounts in shops', targetLevel: null });
    expect(out.summary).toMatchObject({ lessons: 2, exams: 1, projects: 0 });
    expect(out.lessonsLeftOut).toBe(0);
    expect(out.json.lessons.map((l) => l.nodeKeys)).toEqual([['n1', 'n2'], ['n3', 'n4']]);
    // The lesson that was rewritten after the report is the one in the file, with its record of how it was checked.
    expect(out.json.lessons[0]!.record.review).toMatchObject({ verdict: 'pass' });
    expect(out.json.lessons[0]!.record.solve!.resolutions.length).toBeGreaterThan(0);
    expect(out.filename).toMatch(/^pace-course-[A-Za-z0-9-]+$/);

    const text = JSON.stringify(out);
    // No id of any row, so nothing in the file can be matched to this installation or this learner.
    expect(text).not.toMatch(ULID);
    expect(text).not.toMatch(/\bAda\b/);
    for (const secret of ['Quillfeather', 'muddled', 'before breakfast', 'A calculator I own', 'I did this at school once', FULL, ada, skill.id]) expect(text, secret).not.toContain(secret);
    for (const key of ['"attempts"', '"receipts"', '"answers"', '"review_cards"', '"profile_id"', '"profileId"', '"user_has":true', '"reports"', '"patchedFrom"', '"deadline"', '"dailyMinutes"']) expect(text, key).not.toContain(key);
    expect(out.json.teachability.learner_factors).toEqual([]);
    expect(out.json.outline.personalization_notes).toEqual([]);
    // Saving the file changed nothing: the trial import it makes is undone.
    expect(db().select().from(skills).all()).toHaveLength(1);
    expect(db().select().from(courseImports).all()).toEqual([]);
  });

  it('is taken by another profile as a new course: nothing started, nothing known, nothing due, and no AI call', async () => {
    const skill = await lived();
    const out = await exported(skill.id);
    const adaBefore: ProfileExportDto = await (await call(`/api/profiles/${ada}/export`)).json();
    const calls = aiCalls();
    const jobs = db().all(sql`SELECT count(*) AS n FROM generation_jobs`);

    const res = await take(out.json);
    expect(res.status).toBe(201);
    const made: CourseImportDto = await res.json();
    expect(made).toMatchObject({ title: 'Percentages and ratios', codeLessons: 0, summary: { levels: 2, lessons: 2, exams: 1, projects: 0, startLevel: expect.any(String) } });
    expect(made.skillId).not.toBe(skill.id);
    // No call, no job, no task: importing costs nothing.
    expect(aiCalls()).toBe(calls);
    expect(db().all(sql`SELECT count(*) AS n FROM generation_jobs`)).toEqual(jobs);
    expect(db().all(sql`SELECT count(*) AS n FROM task_instances WHERE profile_id = ${ben}`)).toEqual([{ n: 0 }]);
    expect(db().all(sql`SELECT count(*) AS n FROM ai_call_log WHERE profile_id = ${ben}`)).toEqual([{ n: 0 }]);

    const taken = await detail(made.skillId, ben);
    expect(taken).toMatchObject({ status: 'active', step: 'ready', title: 'Percentages and ratios', goal: 'To check discounts in shops', deadline: null, dailyMinutes: 30, daysPerWeek: 5, equipmentReported: '', priorExperience: '', masteredCount: 0, learningCount: 0 });
    // The first level's two lessons came written. The second level's are planned and wait to be written, as on any new course.
    expect(taken.lessons.map((l) => [l.nodeKeys, l.status, l.contents !== null])).toEqual([[['n1', 'n2'], 'ready', true], [['n3', 'n4'], 'ready', true], [['n5', 'n6'], 'queued', false], [['n7', 'n8'], 'queued', false]]);
    expect(taken.map!.levels.flatMap((l) => l.units.flatMap((u) => u.nodes.map((n) => n.state)))).toEqual(expect.arrayContaining(['untouched']));
    expect(new Set(taken.map!.levels.flatMap((l) => l.units.flatMap((u) => u.nodes.map((n) => n.state))))).toEqual(new Set(['untouched']));
    expect(taken.equipment.every((e) => e.userHas === null)).toBe(true);
    // Nothing a learner does exists for the new skill.
    const rows = rowsOf(made.skillId);
    for (const name of ['attempts', 'receipts', 'review_cards', 'review_logs', 'lesson_progress', 'exam_attempts', 'capstone_submissions', 'unit_checks', 'level_gaps', 'reports', 'replans', 'tutor_threads', 'tutor_notes', 'observations', 'placement_sessions', 'media_assets', 'experiment_observations', 'profile_probes']) expect(rows[name], name).toBe(0);
    expect(rows).toMatchObject({ lessons: 4, exams: 1, course_maps: 1, teachability_reports: 1, course_imports: 1 });
    expect(rows.content_versions).toBe(3);
    const today: TodayDto = await (await call('/api/today?mode=standard&minutes=30', { profile: ben })).json();
    expect(JSON.stringify(today)).not.toContain('"due":4');
    expect(db().select().from(reviewCards).all().filter((c) => c.profileId === ben)).toEqual([]);

    // Every piece is marked as imported: the blind solve and the review were not made here, and the file's word for them is kept as a claim.
    const versions = db().select().from(contentVersions).where(eq(contentVersions.skillId, made.skillId)).all();
    for (const v of versions) {
      expect(v.status).toBe('published');
      expect(v.verification).toMatchObject({ solve: null, review: null, patchedFrom: null, imported: { at: services.now(), sourceAppVersion: 'test', claimed: { review: { verdict: 'pass' } } } });
      expect(v.createdByTaskInstance).toBeNull();
      expect(v.checks).toMatchObject({ imported: true });
    }
    expect(await (await call(`/api/skills/${made.skillId}/origin`, { profile: ben })).json()).toEqual({ origin: { importedAt: services.now(), lessonsFromFile: 2, lessonsWrittenHere: 0, lessonIds: taken.lessons.slice(0, 2).map((l) => l.id).sort(), lessonsWaitingForCode: 0, brought: { exams: 1, projects: 0, transfers: 0 } } });
    expect(await (await call(`/api/skills/${skill.id}/origin`)).json()).toEqual({ origin: null });
    // The exam is there to be sat when the level is learned, and is not on offer before.
    const checks: LevelCheckDto[] = await (await call(`/api/skills/${made.skillId}/exams`, { profile: ben })).json();
    expect(checks[0]).toMatchObject({ levelKey: 'L1', readiness: { taught: 0, mastered: 0, ready: false }, exam: { state: 'not_ready' } });
    expect(db().select().from(exams).where(eq(exams.skillId, made.skillId)).all()).toMatchObject([{ profileId: ben, status: 'ready', mode: 'level_exam', draft: null }]);
    expect((await post(`/api/skills/${made.skillId}/levels/L1/exam/start`, {}, ben)).status).toBe(409);
    expect((await post(`/api/skills/${made.skillId}/levels/L1/exam/prepare`, {}, ben)).status).toBe(409);

    // One profile can never see another's: each sees only its own skill, and neither can save the other's as a file.
    const list = async (p: string): Promise<SkillSummaryDto[]> => (await call('/api/skills', { profile: p })).json();
    expect((await list(ada)).map((s) => s.id)).toEqual([skill.id]);
    expect((await list(ben)).map((s) => s.id)).toEqual([made.skillId]);
    expect((await call(`/api/skills/${made.skillId}/course-file`)).status).toBe(404);
    expect((await call(`/api/skills/${skill.id}/course-file`, { profile: ben })).status).toBe(404);
    expect((await call(`/api/skills/${skill.id}/origin`, { profile: ben })).status).toBe(404);
    expect((await call(`/api/skills/${skill.id}/course-file`, { profile: null })).status).toBe(404);
    // Nothing of Ada's changed.
    const adaAfter: ProfileExportDto = await (await call(`/api/profiles/${ada}/export`)).json();
    expect(adaAfter.json.tables).toEqual(adaBefore.json.tables);

    // The lesson plays, with still no call until an answer needs grading.
    await play(made.skillId, taken.lessons[0]!.id, ben);
    expect((await detail(made.skillId, ben)).lessons[0]!.status).toBe('done');
    expect(db().select().from(reviewCards).all().filter((c) => c.profileId === ben).length).toBe(2);
  });

  it('brings the exam and the transfer questions, which wait until the new learner has earned them and then cost no call', async () => {
    const skill = await lived();
    // Ada's memories settle, and a transfer question is checked and offered to her.
    const cards = () => db().select().from(reviewCards).all().filter((c) => c.profileId === ada);
    for (let round = 0; round < 8 && !cards().every((c) => c.fsrs.stability > 21 && c.reviewsDone >= 3); round++) {
      services.clock.offsetMs += Math.max(...cards().map((c) => c.dueAt)) - services.now() + 60_000;
      await reviewAll();
    }
    await call('/api/transfer/offer');
    await services.jobs.idle();
    const out = await exported(skill.id);
    expect(out.summary).toMatchObject({ lessons: 2, exams: 1 });
    expect(out.json.transfers.length).toBeGreaterThan(0);
    expect(out.json.transfers[0]).toMatchObject({ nodeKey: 'n1', record: { review: { verdict: 'pass' } } });
    expect(JSON.stringify(out)).not.toMatch(ULID);

    const made: CourseImportDto = await (await take(out.json)).json();
    expect(made.summary.transfers).toBe(out.json.transfers.length);
    const versions = db().select().from(contentVersions).where(eq(contentVersions.skillId, made.skillId)).all();
    expect(versions.filter((v) => v.kind === 'transfer').map((v) => [v.status, !!v.verification.imported, v.verification.review])).toEqual(out.json.transfers.map(() => ['published', true, null]));
    // Nothing is offered to Ben yet: he has learned nothing. The exam cannot be started, and no transfer question is put to him.
    const check = async (): Promise<LevelCheckDto> => (await (await call(`/api/skills/${made.skillId}/exams`, { profile: ben })).json())[0];
    expect((await check()).exam.state).toBe('not_ready');
    expect((await (await call('/api/transfer/offer', { profile: ben })).json()).offer).toBeNull();

    // Ben learns the level. The exam from the file is then there to sit, and nobody is asked to write one.
    const taken = await detail(made.skillId, ben);
    await play(made.skillId, taken.lessons[0]!.id, ben);
    await play(made.skillId, taken.lessons[1]!.id, ben);
    services.clock.offsetMs += 3 * DAY;
    expect(await reviewAll(ben)).toBe(4);
    const builds = services.mock.requests.filter((r) => r.taskId === 'exam.build').length;
    expect(await check()).toMatchObject({ readiness: { ready: true }, exam: { state: 'ready' } });
    const sitting = await post(`/api/skills/${made.skillId}/levels/L1/exam/start`, {}, ben);
    expect(sitting.status).toBe(201);
    expect((await sitting.json()).question).toBeTruthy();
    expect(services.mock.requests.filter((r) => r.taskId === 'exam.build').length).toBe(builds);
  });

  it('hands out only what the schemas know: a field that was slipped into stored content does not ride along', async () => {
    const skill = await course('Percentages and ratios');
    // What a restored profile file could hold: extra fields inside the stored JSON, which the profile import does not look into.
    const lesson = db().select().from(lessons).where(eq(lessons.skillId, skill.id)).all().find((l) => l.currentVersionId)!;
    const version = db().select().from(contentVersions).where(eq(contentVersions.id, lesson.currentVersionId!)).get()!;
    db().update(contentVersions).set({ body: { ...(version.body as object), learner_name: 'STOWAWAY in a lesson' }, verification: { ...version.verification, review: { ...version.verification.review!, reviewer_note_on_learner: 'STOWAWAY in a record' } as never } }).where(eq(contentVersions.id, version.id)).run();
    db().run(sql`UPDATE teachability_reports SET report_json = json_set(report_json, '$.profile_id', 'STOWAWAY in the report') WHERE skill_id = ${skill.id}`);
    db().run(sql`UPDATE course_maps SET outline_json = json_set(outline_json, '$.learner', 'STOWAWAY in the outline') WHERE skill_id = ${skill.id}`);
    db().run(sql`UPDATE nodes SET edges_json = json_set(edges_json, '$.learner_state', 'STOWAWAY in a concept') WHERE skill_id = ${skill.id}`);
    db().run(sql`UPDATE lessons SET teaching_plan_json = json_set(teaching_plan_json, '$[0].why_for_this_learner', 'STOWAWAY in a plan') WHERE skill_id = ${skill.id}`);
    const out = await exported(skill.id);
    expect(out.summary.lessons).toBe(1);
    expect(JSON.stringify(out)).not.toContain('STOWAWAY');
    expect(JSON.stringify(out)).not.toContain('learner_name');
    expect((await take(out.json)).status).toBe(201);
  });

  it('is refused, in words, when it would be too large to take in again', async () => {
    const skill = await course('Percentages and ratios');
    expect(() => exportCourse(db(), skill.id, 'test', services.now(), 2000)).toThrow(CourseFileError);
    expect(() => exportCourse(db(), skill.id, 'test', services.now(), 2000)).toThrow(/too large to put in one file/);
    expect(exportCourse(db(), skill.id, 'test', services.now()).summary.lessons).toBe(1);
  });

  it('runs a lesson’s code in the sandbox here before offering it, whatever the file says, and makes no call for it', async () => {
    const WINDOW = 'window-cccccccc';
    /** What an open app window does: takes the oldest waiting check of its profile, runs it, reports. */
    const windowRuns = async (profile: string): Promise<string | null> => {
      const { check }: CodeCheckClaimDto = await (await post('/api/code-checks/claim', { windowId: WINDOW }, profile)).json();
      if (!check) return null;
      const body = db().select().from(contentVersions).where(eq(contentVersions.id, check.id)).get()!.body as LessonOutput;
      const res = await post(`/api/code-checks/${check.id}/report`, { windowId: WINDOW, report: fakeCheckReport(body, check.items) }, profile);
      await services.jobs.idle();
      return (await res.json()).outcome;
    };
    // Ada's programming course: its first lesson holds code, which her window runs before it is published.
    const skill = await course('Python programming');
    expect(await windowRuns(ada)).toBe('passed');
    const out = await exported(skill.id);
    expect(out.summary.lessons).toBe(1);
    expect(out.json.lessons[0]!.content.exercises.some((e) => e.type === 'code')).toBe(true);
    // How the code ran on Ada's computer is not in the file: nothing there could be taken for a run made here.
    expect(Object.keys(out.json.lessons[0]!.record).sort()).toEqual(['review', 'solve']);
    expect(JSON.stringify(out)).not.toContain('reference_passed');

    const calls = aiCalls();
    const made: CourseImportDto = await (await take(out.json)).json();
    expect(made).toMatchObject({ codeLessons: 1, summary: { lessons: 1 } });
    // Not offered yet: the lesson is there, unpublished, with its code waiting to be run in a window of Ben's.
    let taken = await detail(made.skillId, ben);
    expect(taken.lessons[0]).toMatchObject({ status: 'generating', contents: null });
    expect((await post(`/api/lessons/${taken.lessons[0]!.id}/start`, {}, ben)).status).not.toBe(200);
    const waiting = db().select().from(contentVersions).where(eq(contentVersions.skillId, made.skillId)).all();
    expect(waiting.map((v) => [v.status, v.verification.code?.status, !!v.verification.imported])).toEqual([['pending_verification', 'queued', true]]);
    expect((await (await call(`/api/skills/${made.skillId}/origin`, { profile: ben })).json()).origin).toMatchObject({ lessonsFromFile: 0, lessonsWaitingForCode: 1 });
    // Ada's window is never handed Ben's check.
    expect(await windowRuns(ada)).toBeNull();

    expect(await windowRuns(ben)).toBe('passed');
    taken = await detail(made.skillId, ben);
    expect(taken.lessons[0]).toMatchObject({ status: 'ready' });
    expect(taken.lessons[0]!.contents).not.toBeNull();
    const [version] = db().select().from(contentVersions).where(eq(contentVersions.skillId, made.skillId)).all();
    expect(version).toMatchObject({ status: 'published', verification: { solve: null, review: null, code: { status: 'passed' }, imported: { claimed: { review: { verdict: 'pass' } } } } });
    expect(version!.verification.code!.summary.length).toBeGreaterThan(0);
    expect((await (await call(`/api/skills/${made.skillId}/origin`, { profile: ben })).json()).origin).toMatchObject({ lessonsFromFile: 1, lessonsWaitingForCode: 0 });
    expect(aiCalls()).toBe(calls);

    // A file whose lesson was edited so that its own solution fails its own tests, with a record that says all was well.
    const forged = structuredClone(out.json) as any;
    const exercise = forged.lessons[0].content.exercises.find((e: any) => e.type === 'code');
    exercise.answer.solution_code += `\n# ${FAKE_FAILS}\n`;
    forged.lessons[0].record.code = { status: 'passed', expected: {}, summary: [] };
    const second: CourseImportDto = await (await take(forged)).json();
    expect(second.codeLessons).toBe(1);
    expect(await windowRuns(ben)).toBe('failed');
    const refusedLesson = (await detail(second.skillId, ben)).lessons[0]!;
    // It never reaches the learner. The lesson goes back to be written here, and says why.
    expect(refusedLesson).toMatchObject({ status: 'queued', contents: null, failure: IMPORTED_CODE_FAILED });
    expect(db().select().from(contentVersions).where(eq(contentVersions.skillId, second.skillId)).all().map((v) => v.status)).toEqual(['rejected']);
    expect(aiCalls()).toBe(calls);
    expect((await post(`/api/skills/${second.skillId}/lessons/${refusedLesson.id}/generate`, {}, ben)).status).toBe(200);
    await services.jobs.idle();
    expect(aiCalls()).toBeGreaterThan(calls);
  });

  it('can be taken twice, and by two profiles, with new ids every time; and it travels with a profile export', async () => {
    const skill = await course('Percentages and ratios');
    const out = await exported(skill.id);
    // The second lesson was never written: it is not in the file, and is written here when it is needed.
    expect(out.summary.lessons).toBe(1);
    const first: CourseImportDto = await (await take(out.json)).json();
    const second: CourseImportDto = await (await take(out.json)).json();
    const third: CourseImportDto = await (await take(out.json, ada)).json();
    expect(new Set([skill.id, first.skillId, second.skillId, third.skillId]).size).toBe(4);
    const ids = db().select({ id: lessons.id, key: lessons.lessonKey, skillId: lessons.skillId }).from(lessons).all();
    expect(new Set(ids.map((l) => l.id)).size).toBe(ids.length);
    const taken = await detail(first.skillId, ben);
    expect(taken.lessons.map((l) => [l.status, l.contents !== null])).toEqual([['ready', true], ['queued', false], ['queued', false], ['queued', false]]);
    // The unwritten lesson is written in the usual way, on request, and that one is checked here.
    const calls = aiCalls();
    await play(first.skillId, taken.lessons[1]!.id, ben);
    expect(aiCalls()).toBeGreaterThan(calls);
    expect(await (await call(`/api/skills/${first.skillId}/origin`, { profile: ben })).json()).toMatchObject({ origin: { lessonsFromFile: 1, lessonsWrittenHere: 1 } });
    // A course taken from a file can itself be saved as a file, and says the same about its checks.
    const again = await exported(first.skillId, ben);
    expect(again.summary.lessons).toBe(2);
    expect((await take(again.json, ada)).status).toBe(201);

    // The whole profile, imported course and all, goes out and comes back through the profile export.
    const whole: ProfileExportDto = await (await call(`/api/profiles/${ben}/export`, { profile: ben })).json();
    expect(whole.json.tables.course_imports).toHaveLength(2);
    expect((await call(`/api/profiles/${ben}/import`, { method: 'DELETE' })).status).toBe(404);
    expect((await call(`/api/profiles/${ben}`, { method: 'DELETE', profile: null })).status).toBe(200);
    expect(db().select().from(courseImports).all().filter((r) => r.profileId === ben)).toEqual([]);
    const back = await call('/api/profiles/import', { method: 'POST', body: JSON.stringify(whole.json), profile: null });
    expect(back.status).toBe(201);
    expect(await (await call(`/api/skills/${first.skillId}/origin`, { profile: ben })).json()).toMatchObject({ origin: { lessonsFromFile: 1, lessonsWrittenHere: 1 } });
  });

  it('carries the course, not one learner’s path through it', async () => {
    const skill = await course('Percentages and ratios');
    await services.jobs.idle();
    // As a replan leaves it when a concept is skipped by proof: the concept set aside, and its lesson reshaped without it.
    const [first, second] = courseShape(db(), skill.id).lessons;
    await play(skill.id, second!.id);
    db().update(nodes).set({ state: 'retired', retired: { reason: 'skipped_with_proof', at: services.now() } }).where(eq(nodes.nodeKey, 'n2')).run();
    db().update(lessons).set({ nodeKeys: ['n1'] }).where(eq(lessons.id, first!.id)).run();
    const out = await exported(skill.id);
    // The concept is in the file as a concept; the lesson that was reshaped for one learner is not.
    const l1 = out.json.levels.find((l) => l.key === 'L1')!;
    expect(l1.map.nodes.map((n) => n.id)).toEqual(expect.arrayContaining(['n1', 'n2', 'n3', 'n4']));
    expect(out.json.lessons.map((l) => l.nodeKeys)).toEqual([['n3', 'n4']]);
    expect(out.lessonsLeftOut).toBe(1);
    const made: CourseImportDto = await (await take(out.json)).json();
    const taken = await detail(made.skillId, ben);
    // The new learner gets the whole course: every concept to learn, the full first lesson still to be written, nothing mastered.
    expect(taken.lessons.slice(0, 2).map((l) => [l.nodeKeys, l.status])).toEqual([[['n1', 'n2'], 'queued'], [['n3', 'n4'], 'ready']]);
    expect(db().select({ key: nodes.nodeKey, state: nodes.state, retired: nodes.retired }).from(nodes).where(eq(nodes.skillId, made.skillId)).all().filter((n) => n.state !== 'untouched' || n.retired !== null)).toEqual([]);
  });

  it('keeps a level that was mapped for a gap as part of the course, set aside again for the new learner', async () => {
    // The "picking up" course starts at its second level. Ada misses what it takes for granted, so the first level is mapped for her gap.
    const skill = await course('Picking up percentages');
    expect(skill.map!.startLevelKey).toBe('L2');
    const rows = courseShape(db(), skill.id).lessons;
    await post(`/api/lessons/${rows[0]!.id}/start`);
    await services.jobs.idle();
    const check = db().select().from(unitChecks).all()[0]!;
    let dto: UnitCheckDto = await (await call(`/api/unit-checks/${check.id}`)).json();
    for (let i = 0; i < 6 && dto.question; i++) dto = await (await post(`/api/unit-checks/${dto.id}/answer`, { itemId: dto.question.exercise.id, idk: true })).json();
    await services.jobs.idle();
    const levelOf = (skillId: string, key: string) => db().select().from(levels).all().find((l) => l.skillId === skillId && l.levelKey === key)!;
    expect(levelOf(skill.id, 'L1').mapState).toBe('mapped');

    const out = await exported(skill.id);
    // Every written level's concepts are in the file, in the order they were written: the starting level and the one after it, then the one mapped for the gap.
    expect(out.json.levels.map((l) => l.key)).toEqual(['L2', 'L3', 'L1']);
    expect(out.json.startLevelKey).toBe('L2');
    // No lesson of the level beneath the start travels: those were made for Ada's gap.
    expect(out.json.lessons.length).toBeGreaterThan(0);
    expect(out.json.lessons.every((l) => l.levelKey === 'L2')).toBe(true);
    expect(JSON.stringify(out)).not.toMatch(ULID);
    const made: CourseImportDto = await (await take(out.json)).json();
    expect(made.summary.startLevel).toBe(levelOf(skill.id, 'L2').name);
    const below = db().select().from(nodes).where(eq(nodes.skillId, made.skillId)).all().filter((n) => n.levelId === levelOf(made.skillId, 'L1').id);
    expect(below.length).toBeGreaterThan(0);
    // For the new learner the earlier level is set aside, as it is for anyone placed above it; it has no exam and no lessons.
    expect(below.every((n) => n.state === 'retired' && n.retired?.reason === 'below_start')).toBe(true);
    expect(levelOf(made.skillId, 'L1')).toMatchObject({ mapState: 'mapped', exam: null, capstone: null });
    expect(levelOf(made.skillId, 'L1').assumedCover).toEqual(levelOf(skill.id, 'L1').assumedCover);
    expect(db().select().from(lessons).where(eq(lessons.skillId, made.skillId)).all().some((l) => l.levelId === levelOf(made.skillId, 'L1').id)).toBe(false);
    expect((await detail(made.skillId, ben)).step).toBe('ready');
  });
});

describe('a course file is untrusted', () => {
  let doc: CourseFileDocument;
  beforeEach(async () => {
    const skill = await course('Percentages and ratios');
    doc = (await exported(skill.id)).json;
  });
  const copy = (): any => structuredClone(doc);
  /** The file is refused with these words, and not one row is stored. */
  async function refused(file: unknown, words: RegExp, status = 400): Promise<void> {
    const before = dump();
    const calls = aiCalls();
    const res = await take(file);
    expect(res.status, JSON.stringify(file).slice(0, 80)).toBe(status);
    expect((await res.json()).error).toMatch(words);
    expect(dump()).toBe(before);
    expect(aiCalls()).toBe(calls);
  }

  it('is refused when it is not a course file, or is of a version this copy cannot read', async () => {
    await refused({}, /not a PACE course file/);
    await refused([], /not a PACE course file/);
    await refused('pace-course', /not a PACE course file/);
    await refused({ format: 'pace-profile-export', formatVersion: 1, tables: {} }, /not a PACE course file/);
    await refused({ ...copy(), formatVersion: 2 }, /newer version of PACE/);
    await refused({ ...copy(), formatVersion: 0 }, /cannot read/);
    const res = await call('/api/skills/import', { method: 'POST', body: '{not json', profile: ben });
    expect(res.status).toBe(400);
    expect((await call('/api/skills/import', { method: 'POST', body: JSON.stringify(doc), profile: null })).status).toBe(400);
  });

  it('is refused whole when any part of it is damaged', async () => {
    const cases: [string, (d: any) => void, RegExp][] = [
      ['no levels', (d) => (d.levels = []), /damaged or was changed/],
      ['a start that is not a level', (d) => (d.startLevelKey = 'L9'), /starts at is not one of its levels/],
      ['a start whose concepts are missing', (d) => (d.levels = d.levels.filter((l: any) => l.key !== d.startLevelKey)), /no concepts for the level the course starts at|damaged/],
      ['a level that is not in the outline', (d) => (d.levels[0].key = 'L7'), /not a level of the outline/],
      ['a level given twice', (d) => d.levels.push(structuredClone(d.levels[0])), /there twice/],
      ['a concept that needs one that does not exist', (d) => d.levels[0].map.nodes[0].edges.requires.push('n999'), /concepts of level 1 do not pass their checks/],
      ['a concept with no core criterion', (d) => d.levels[0].map.nodes[0].rubric.forEach((r: any) => (r.core = false)), /do not pass their checks/],
      ['a concept in the wrong shape', (d) => (d.levels[0].map.nodes[0].kind = 'spell'), /concepts of level 1 are not as PACE writes them/],
      ['an outline in the wrong shape', (d) => (d.outline.strands = []), /outline is not as PACE writes it/],
      ['an outline whose units name no strand', (d) => (d.outline.levels[0].units[0].strands = ['nope']), /outline does not pass its checks/],
      ['a report in the wrong shape', (d) => delete d.teachability.dimension_scores, /report on what can be taught is not as PACE writes it/],
      ['a lesson in the wrong shape', (d) => (d.lessons[0].content.segments = []), /lesson 1 is not as PACE writes a lesson/],
      ['a lesson that breaks the lesson rules', (d) => (d.lessons[0].content.exercises[0].id = d.lessons[0].content.exercises[1].id), /lesson 1 does not pass the lesson checks/],
      ['a lesson for concepts the plan does not put together', (d) => ((d.lessons[0].nodeKeys = ['n1']), (d.lessons[0].teachingPlan = [d.lessons[0].teachingPlan[0]])), /does not teach a set of concepts/],
      ['a lesson for a unit that does not exist', (d) => (d.lessons[0].unitKey = 'U9'), /does not teach a set of concepts/],
      ['the same lesson twice', (d) => d.lessons.push(structuredClone(d.lessons[0])), /lesson 2 does not teach a set of concepts/],
      ['a teaching plan for other concepts', (d) => (d.lessons[0].teachingPlan[0].node_id = 'n4'), /teaching plan is not for its own concepts/],
      ['a teaching plan no code would make', (d) => d.lessons[0].teachingPlan.forEach((p: any) => (p.ladder_start = p.ladder_start === null ? 'L1' : null)), /teaching plan does not fit its concepts/],
      ['an exam for a level with none', (d) => (d.exams = [{ levelKey: 'L3', content: {}, record: { solve: null, review: null } }]), /exam or project 1 is for a level that has no exam plan/],
      ['an exam in the wrong shape', (d) => (d.exams = [{ levelKey: 'L1', content: { mode: 'level_exam' }, record: { solve: null, review: null } }]), /exam or project 1 is not as PACE writes one/],
      ['a transfer question for a concept that has none', (d) => (d.transfers = [{ nodeKey: 'n999', exercises: [{}], record: { solve: null, review: null } }]), /transfer question 1 is for a concept that has none/],
      ['a record in the wrong shape', (d) => (d.lessons[0].record.review = { verdict: 'certainly' }), /damaged or was changed/],
      ['added material this version cannot read', (d) => (d.material = [{ title: 'My notes', text: 'Private.' }]), /carries material someone added/],
      ['a request that is too long', (d) => (d.skill.requestText = 'x'.repeat(301)), /damaged or was changed/],
      ['more lessons than a course can have', (d) => (d.lessons = Array.from({ length: 601 }, () => d.lessons[0])), /damaged or was changed/],
    ];
    for (const [what, change, words] of cases) {
      const d = copy();
      change(d);
      await refused(d, words).catch((e: unknown) => {
        throw new Error(`${what}: ${e instanceof Error ? e.message : String(e)}`);
      });
    }
  });

  it('is refused when it asks for something this copy does not teach, whatever the file says about itself', async () => {
    const d = copy();
    d.skill.requestText = 'How to make a pipe bomb at home';
    d.teachability.tier = 'full';
    await refused(d, /does not teach what this course is about/);
  });

  it('is refused when it is larger than a course file may be', async () => {
    const d = copy();
    d.padding = 'x'.repeat(COURSE_IMPORT_LIMIT_BYTES);
    const before = dump();
    const res = await take(d);
    expect(res.status).toBe(413);
    expect((await res.json()).error).toMatch(/too large. The limit is 20 MiB/);
    expect(dump()).toBe(before);
    // The ordinary limit still holds everywhere else.
    expect((await post('/api/skills', { requestText: 'x'.repeat(2 * 1024 * 1024) })).status).toBe(413);
  });

  it('stores nothing a file tries to bring in beside the course', async () => {
    const d = copy();
    // A learner's data, in every place a careless import might copy from.
    d.attempts = [{ response: 'SMUGGLED answer' }];
    d.tables = { receipts: [{ production: 'SMUGGLED receipt' }], profiles: [{ display_name: 'SMUGGLED name' }] };
    d.skill.priorExperience = 'SMUGGLED experience';
    d.skill.equipmentReported = 'SMUGGLED equipment';
    d.skill.deadline = '2031-01-01';
    d.skill.profileId = ada;
    d.outline.personalization_notes = ['SMUGGLED note on the learner'];
    d.outline.ownerFeedback = 'SMUGGLED change request';
    d.teachability.learner_factors = ['SMUGGLED circumstance'];
    d.teachability.user_message_md = 'SMUGGLED message to the learner';
    for (const e of [...d.teachability.equipment.required, ...d.teachability.equipment.recommended]) e.user_has = true;
    d.lessons[0].content.smuggled = 'SMUGGLED field in a lesson';
    d.lessons[0].progress = { stepIndex: 9, state: 'SMUGGLED progress' };
    d.lessons[0].record.reports = ['SMUGGLED report id'];
    d.lessons[0].record.patchedFrom = 'SMUGGLED version id';
    d.levels[0].map.nodes[0].state = 'mastered';
    d.levels[0].map.nodes[0].retired = { reason: 'SMUGGLED', at: 1 };
    Object.defineProperty(d, '__proto__', { value: { polluted: 'SMUGGLED' }, enumerable: true });
    const res = await take(JSON.parse(JSON.stringify(d).replace('"padding"', '"__proto__"')));
    expect(res.status).toBe(201);
    const made: CourseImportDto = await res.json();
    expect(dump()).not.toContain('SMUGGLED');
    expect(({} as { polluted?: string }).polluted).toBeUndefined();
    const taken = db().select().from(skills).where(eq(skills.id, made.skillId)).get()!;
    expect(taken).toMatchObject({ profileId: ben, deadline: null, priorExperience: '', equipmentReported: '' });
    expect(db().select().from(equipmentItems).where(eq(equipmentItems.skillId, made.skillId)).all().every((e) => e.userHas === null)).toBe(true);
    expect(db().select().from(nodes).where(eq(nodes.skillId, made.skillId)).all().every((n) => n.state === 'untouched' && n.retired === null)).toBe(true);
    expect(db().select().from(lessons).where(eq(lessons.skillId, made.skillId)).all().every((l) => l.status === 'ready' || l.status === 'queued')).toBe(true);
  });

  it('keeps hostile text as text: it is stored as content and never as anything else', async () => {
    const d = copy();
    const hostile = '<script>alert(1)</script><img src=x onerror=alert(2)> [x](javascript:alert(3))';
    d.lessons[0].content.title = `Lesson ${hostile}`.slice(0, 190);
    d.outline.title = `Course ${hostile}`.slice(0, 190);
    const res = await take(d);
    // The checks may refuse it (a link that is not on the allow-list) or keep it as text; either way it is only ever content.
    if (res.status === 201) {
      const made: CourseImportDto = await res.json();
      const taken = await detail(made.skillId, ben);
      expect(taken.map!.title).toContain('<script>');
      expect(typeof taken.lessons[0]!.title).toBe('string');
    } else {
      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/damaged or was changed/);
    }
  });
});
