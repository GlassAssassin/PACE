import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { MockAdapter } from '@pace/ai';
import { FORMAT_ITEMS, PROFILE_EXPORT_SCHEMA, PROFILE_IMPORT_LIMIT_BYTES, PROFILE_TABLE_CLASSIFICATION, resolvePaths, type LessonOutput, type LessonPlayDto, type ProfileExportDocument, type ProfileExportDto, type ReviewPlayDto, type SkillDetailDto } from '@pace/core';
import { contentVersions, engineConfig, eq, exams, generationJobs, lessons, levels, migrationTags, newId, nodes, schema, sql, upgradeRows } from '@pace/db';
import { botAction } from '../../../packages/core/src/testing';
import { createApp } from './app';
import { profilePortabilityTables } from './portability';
import { createServices, type Services } from './services';

const PORT = 5317;
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));
let services: Services;
let app: Hono;
let profileId: string;
type LooseResponse = Omit<Response, 'json'> & { json(): Promise<any> };
const call = (path: string, init: RequestInit = {}): Promise<LooseResponse> => {
  const headers = new Headers(init.headers);
  headers.set('host', `127.0.0.1:${PORT}`);
  if (!headers.has('x-pace-token')) headers.set('x-pace-token', services.token);
  if (profileId && !headers.has('x-pace-profile')) headers.set('x-pace-profile', profileId);
  if (init.body) headers.set('content-type', 'application/json');
  return Promise.resolve(app.request(`http://127.0.0.1:${PORT}${path}`, { ...init, headers })) as Promise<LooseResponse>;
};
const post = (path: string, body: unknown = {}) => call(path, { method: 'POST', body: JSON.stringify(body) });
const createProfile = async (displayName: string): Promise<string> => (await (await post('/api/profiles', { displayName, ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 })).json()).id;
const dump = () => Object.fromEntries(profilePortabilityTables.map((t) => [t.name, services.db.all(sql`SELECT * FROM ${sql.identifier(t.name)} ORDER BY id`)]));
const exported = async (): Promise<ProfileExportDto> => {
  const res = await call(`/api/profiles/${profileId}/export`);
  expect(res.status).toBe(200);
  return res.json();
};
async function course(): Promise<SkillDetailDto> {
  const created = await (await post('/api/skills', { requestText: 'Percentages and ratios', goal: '', targetLevel: null, deadline: null, dailyMinutes: 60, daysPerWeek: 5, equipmentReported: '', priorExperience: '' })).json();
  await services.jobs.idle();
  await post(`/api/skills/${created.id}/confirm`);
  await services.jobs.idle();
  await post(`/api/skills/${created.id}/outline/approve`);
  await services.jobs.idle();
  return (await call(`/api/skills/${created.id}`)).json();
}
async function richProfile(): Promise<SkillDetailDto> {
  const intake = { goals: 'A trip.', drivers: ['trip'], goal_orientation: 'mixed', daily_minutes: 30, focus_minutes: 25, tone: 'encouraging', format_items: Object.fromEntries(FORMAT_ITEMS.map((i) => [i.id, 3])), structure: 'balanced', big_picture_first: true, momentum_lines: true, accommodations: [] };
  expect((await post('/api/learning-profile/intake', { intake })).status).toBe(201);
  await services.jobs.idle();
  expect((await post('/api/learning-profile/traits/motivation/note', { note: 'I like to learn by trying.' })).status).toBe(201);
  const memory = await (await post('/api/learning-profile/activities/memory/start')).json();
  expect((await post(`/api/learning-profile/activities/${memory.id}/marks/words_done`)).status).toBe(200);
  expect((await post(`/api/learning-profile/activities/${memory.id}/finish`, { responses: { wordTrials: [{ recalled: memory.plan.words.slice(0, 5), ms: 1000 }], forward: [], backward: [], spatial: 'not_measured', flags: { pauses: 0, tabSwitches: 0, timeouts: 0 } } })).status).toBe(200);
  await services.jobs.idle();
  const pairs = await (await post('/api/learning-profile/activities/pairs/start')).json();
  expect((await post(`/api/learning-profile/activities/${pairs.id}/marks/pairs_done`)).status).toBe(200);
  expect((await post(`/api/learning-profile/activities/${pairs.id}/marks/pairs_recall`)).status).toBe(200);
  expect((await post(`/api/learning-profile/activities/${pairs.id}/finish`, { responses: { pairCycles: [{ answers: [{ pair: 0, typed: pairs.plan.pairs[0].word, confidence: 70, ms: 1000 }] }], delayed: null, reflection: { energy: 3, easy: 'The words.', fun: 'Trying the patterns.' }, flags: { pauses: 0, tabSwitches: 0, timeouts: 0 } } })).status).toBe(200);
  await services.jobs.idle();
  const skill = await course();
  const lessonId = skill.lessons[0]!.id;
  const lesson = services.db.select().from(lessons).where(eq(lessons.id, lessonId)).get()!;
  const body = services.db.select().from(contentVersions).where(eq(contentVersions.id, lesson.currentVersionId!)).get()!.body as LessonOutput;
  let dto: LessonPlayDto = await (await post(`/api/lessons/${lessonId}/start`)).json();
  const turn = await post(`/api/lessons/${lessonId}/tutor`, { button: 'explain_differently' });
  expect(turn.status).toBe(200);
  await turn.text();
  for (let i = 0; i < 300 && !dto.view!.completed; i++) dto = await (await post(`/api/lessons/${lessonId}/act`, { action: botAction(dto.view!.steps.at(-1)!, body) })).json();
  expect(dto.view!.completed).toBe(true);
  expect((await post(`/api/lessons/${lessonId}/report`, { reason: 'unclear', note: 'Please explain the setup more clearly.' })).status).toBe(201);
  await services.jobs.idle();
  services.clock.offsetMs += 4 * 86_400_000;
  let sitting: ReviewPlayDto = await (await post('/api/reviews/start', { mode: 'standard', minutes: 20 })).json();
  for (let i = 0; i < 40 && sitting.view.current; i++) {
    const phase = sitting.view.current.phase;
    const action = phase === 'answer' ? { type: 'answer', text: 'The idea holds because of the reason behind it.' } : phase === 'confidence' ? { type: 'confidence', value: 70 } : { type: 'continue' };
    sitting = await (await post(`/api/reviews/${sitting.id}/act`, { action })).json();
  }
  await services.jobs.idle();
  return skill;
}

beforeEach(async () => {
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-portability-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock: new MockAdapter(), token: 'secret-session-token' });
  services.now = () => Date.parse('2030-01-01T12:00:00Z') + services.clock.offsetMs;
  services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  app = createApp({ launchSecret: null, services, port: PORT });
  profileId = '';
  profileId = await createProfile('Ada');
});
afterEach(() => services.close());

describe('profile portability', () => {
  it('classifies every table in the schema, with no stale classifications', () => {
    const tables = Object.values(schema).filter((v) => typeof v === 'object' && v !== null && Symbol.for('drizzle:IsDrizzleTable') in v);
    expect(profilePortabilityTables).toHaveLength(tables.length);
    expect(profilePortabilityTables.map((t) => t.name).sort()).toEqual(Object.keys(PROFILE_TABLE_CLASSIFICATION).sort());
    // Four tables belong to the installation, not to a profile: the engine's settings, what this computer's browser can do (Phase 5),
    // and whether the owner's other devices may reach it and which of them are paired (Phase 6, Part 6b).
    expect(Object.entries(PROFILE_TABLE_CLASSIFICATION).filter(([, v]) => v === 'global').map(([name]) => name).sort()).toEqual(['devices', 'engine_config', 'paired_devices', 'remote_access']);
  });

  it('exports whole rows from every populated profile table, omits credentials and log bodies, and writes a Passport', async () => {
    await richProfile();
    const out = await exported();
    expect(out.json).toMatchObject({ format: 'pace-profile-export', formatVersion: 1, schema: PROFILE_EXPORT_SCHEMA, appVersion: 'test', profileId });
    const source = dump();
    for (const [name, classification] of Object.entries(PROFILE_TABLE_CLASSIFICATION)) {
      if (classification !== 'profile') { expect(out.json.tables).not.toHaveProperty(name); continue; }
      const expected = structuredClone(source[name]) as Record<string, unknown>[];
      if (name === 'ai_call_log') for (const row of expected) { row.request_ref = null; row.response_ref = null; }
      expect(out.json.tables[name], name).toEqual(expected);
    }
    for (const name of ['skills', 'lessons', 'attempts', 'receipts', 'review_cards', 'review_logs', 'learner_profiles', 'assessments', 'experiments', 'experiment_observations', 'trait_notes', 'task_instances', 'generation_jobs', 'ai_call_log']) expect(out.json.tables[name]!.length, name).toBeGreaterThan(0);
    expect(JSON.stringify(out)).not.toContain(services.token);
    expect(out.passportMd).toContain('Name: Ada');
    expect(out.passportMd).toContain('Percentages and ratios');
    expect(out.passportMd).toContain('ideas mastered');
    expect(out.passportMd).toContain('Your playbook');
    expect(out.passportMd).toContain('30 days');
    expect(out.passportMd).not.toMatch(/\bscore\b|\d+%|percent correct/i);
    const log = (source.ai_call_log as Record<string, unknown>[])[0]!;
    expect(log.request_ref).not.toBeNull();
  });

  /** A file's tables as an import stores them: every row as it was, but for the reply to a "That's not right" note, which the app writes afresh. */
  const asImported = (tables: Record<string, Record<string, unknown>[]>) => ({ ...tables, trait_notes: tables.trait_notes!.map((row) => ({ ...row, reply_json: null })) });
  /** "How you learn" without the replies to notes: an import drops them, and the next look writes them again. */
  const withoutReplies = (dto: any) => ({ ...dto, replyUnderWay: false, traits: dto.traits.map((t: any) => ({ ...t, note: t.note && { ...t.note, reply: null } })) });

  it('exports, deletes, and atomically restores every row and the same pages without touching another profile', async () => {
    await richProfile();
    const firstId = profileId;
    profileId = await createProfile('Grace');
    await course();
    await services.jobs.idle();
    const otherBefore = (await exported()).json.tables;
    profileId = firstId;
    // Page reads may update the profile; take them before the snapshot.
    const how = await (await call('/api/learning-profile')).json();
    const today = await (await call('/api/today?mode=standard&minutes=30')).json();
    await services.jobs.idle();
    const before = (await exported()).json;
    expect((await call(`/api/profiles/${profileId}`, { method: 'DELETE' })).status).toBe(200);
    const res = await post('/api/profiles/import', before);
    expect(res.status).toBe(201);
    expect((await res.json()).id).toBe(firstId);
    expect(before.tables.trait_notes![0]!.reply_json).toContain('"state":"written"');
    expect((await exported()).json.tables).toEqual(asImported(before.tables));
    const back = await (await call('/api/learning-profile')).json();
    expect(withoutReplies(back)).toEqual(withoutReplies(how));
    // The reply to the note is written again by the app, from the same facts, and worded again through the checks.
    const reply = (dto: any) => dto.traits.find((t: any) => t.id === 'motivation').note.reply;
    expect(reply(back)).toMatchObject({ lines: reply(how).lines, engine: null });
    await services.jobs.idle();
    expect(reply(await (await call('/api/learning-profile')).json())).toMatchObject({ lines: reply(how).lines, engine: reply(how).engine });
    expect(await (await call('/api/today?mode=standard&minutes=30')).json()).toEqual(today);
    const all = dump();
    const repeat = await post('/api/profiles/import', before);
    expect(repeat.status).toBe(400);
    expect((await repeat.json()).error).toBe('This profile is already on this computer. Delete it first if you want to restore it from the file.');
    expect(dump()).toEqual(all);
    profileId = (otherBefore.profiles![0]!.id as string);
    expect((await exported()).json.tables).toEqual(otherBefore);
  });

  it('carries exams, transfer questions and work that was waiting, and still refuses a version that belongs to nobody', async () => {
    const skill = await richProfile();
    const now = services.now();
    const base = () => ({ id: newId(), createdAt: now, updatedAt: now });
    const level = services.db.select().from(levels).all().find((l) => l.skillId === skill.id) ?? services.db.select().from(levels).get()!;
    const node = services.db.select().from(nodes).where(eq(nodes.skillId, skill.id)).get()!;
    const lessonId = skill.lessons[0]!.id;
    // An exam with a version of its own, a transfer question owned by its concept, and two jobs still waiting.
    const exam = { ...base(), profileId, skillId: skill.id, levelId: level.id, mode: 'level_exam' as const, status: 'ready' as const, currentVersionId: null as string | null, failure: null, run: 1 };
    const version = (kind: 'exam' | 'transfer', ownerId: string) => ({ ...base(), skillId: skill.id, kind, ownerId, version: 1, status: 'published' as const, body: { title: 'x' }, checks: {}, verification: { run: 1, generation: 0, patchedFrom: null, solve: null, review: null, rejected: null }, createdByTaskInstance: null });
    const examVersion = version('exam', exam.id);
    exam.currentVersionId = examVersion.id;
    services.db.insert(exams).values(exam).run();
    services.db.insert(contentVersions).values(examVersion as never).run();
    services.db.insert(contentVersions).values(version('transfer', node.id) as never).run();
    const job = (kind: string, refKind: string, refId: string) => ({ ...base(), profileId, kind, refKind, refId, params: {}, priority: 2, stage: 'Paused', progress: 0, status: 'paused' as const, reservedCalls: 6, usedCalls: 0, error: null, cancelRequested: false });
    services.db.insert(generationJobs).values(job('exam.generate', 'exam', exam.id)).run();
    services.db.insert(generationJobs).values(job('lesson.rewrite', 'lesson_rewrite', lessonId)).run();

    const before = (await exported()).json;
    expect(before.tables.exams).toHaveLength(1);
    expect(before.tables.content_versions!.filter((v) => v.kind === 'exam' || v.kind === 'transfer')).toHaveLength(2);
    expect((await call(`/api/profiles/${profileId}`, { method: 'DELETE' })).status).toBe(200);
    expect((await post('/api/profiles/import', before)).status).toBe(201);
    expect((await exported()).json.tables).toEqual(asImported(before.tables));

    // A version whose owner is not in the file, or whose kind the app does not know, is refused whole.
    expect((await call(`/api/profiles/${profileId}`, { method: 'DELETE' })).status).toBe(200);
    const all = dump();
    for (const change of [{ owner_id: 'someone-elses-exam' }, { kind: 'mystery' }]) {
      const forged: ProfileExportDocument = structuredClone(before);
      Object.assign(forged.tables.content_versions!.find((v) => v.kind === 'exam')!, change);
      expect((await post('/api/profiles/import', forged)).status).toBe(400);
      expect(dump()).toEqual(all);
    }
  });

  it('refuses another profile export and requires a session and selected profile', async () => {
    const other = await createProfile('Grace');
    expect((await call(`/api/profiles/${other}/export`)).status).toBe(403);
    expect((await call(`/api/profiles/${profileId}/export`, { headers: { 'x-pace-profile': '' } })).status).toBe(403);
    expect((await call(`/api/profiles/${profileId}/export`, { headers: { 'x-pace-token': 'wrong' } })).status).toBe(401);
    expect((await post('/api/profiles/import', null)).status).toBe(400);
  });

  it('refuses invalid files without changing any table', async () => {
    await course();
    const original = (await exported()).json;
    await call(`/api/profiles/${profileId}`, { method: 'DELETE' });
    const mutations: Array<[string, (doc: any) => unknown, RegExp]> = [
      ['wrong format', (d) => ({ ...d, format: 'another-app' }), /not a PACE/],
      ['unknown version', (d) => ({ ...d, formatVersion: 2 }), /format version/],
      // A file that names an older version is taken at its word, and this one does not fit the version it names.
      ['older schema, newer rows', (d) => ({ ...d, schema: '0000_magenta_valeria_richards' }), /older version of PACE.*did not have.*Nothing was imported/],
      ['newer schema', (d) => ({ ...d, schema: '9999_future' }), /file is newer.*same version/],
      ['unknown schema', (d) => ({ ...d, schema: 'unrelated' }), /order is unknown.*same version/],
      ['global table', (d) => ({ ...d, tables: { ...d.tables, engine_config: [] } }), /not profile data/],
      ['unknown table', (d) => ({ ...d, tables: { ...d.tables, surprise: [] } }), /not profile data/],
      ['unknown column', (d) => { d.tables.profiles[0].surprise = 'no'; return d; }, /Unknown column/],
      ['other profile id', (d) => { d.tables.skills[0].profile_id = 'someone-else'; return d; }, /Every row must belong/],
      ['foreign key outside file', (d) => { d.tables.levels[0].map_id = 'missing'; return d; }, /foreign key/],
      ['undeclared current version', (d) => { d.tables.lessons[0].current_version_id = 'someone-elses-content'; return d; }, /reference.*outside this file/],
      ['undeclared content owner', (d) => { d.tables.content_versions[0].owner_id = 'someone-elses-lesson'; return d; }, /owner.*outside this file/],
      ['queued foreign work', (d) => { d.tables.generation_jobs[0].status = 'queued'; d.tables.generation_jobs[0].ref_id = 'someone-elses-skill'; return d; }, /work reference.*outside this file/],
      ['foreign root', (d) => { d.tables.profiles[0].id = 'someone-else'; return d; }, /only its own profile/],
      ['missing table', (d) => { delete d.tables.nodes; return d; }, /row list/],
      ['missing value', (d) => { delete d.tables.skills[0].title; return d; }, /Missing value/],
      ['wrong storage type', (d) => { d.tables.profiles[0].created_at = 'yesterday'; return d; }, /Invalid value/],
      ['invalid json column', (d) => { d.tables.profiles[0].settings_json = '{'; return d; }, /Invalid JSON/],
      ['a profile id that is a path', (d) => { const text = JSON.stringify(d).replaceAll(d.profileId, 'x/../../victim/planted'); return JSON.parse(text); }, /invalid profile id/],
      ['a row id that is a path', (d) => { d.tables.equipment_items[0].id = '../../planted'; return d; }, /invalid row id/],
      ['repeated id', (d) => { d.tables.skills.push(d.tables.skills[0]); return d; }, /repeated row id/],
      ['body file reference', (d) => { d.tables.ai_call_log[0].request_ref = '../secret'; return d; }, /must be null/],
    ];
    for (const [label, mutate, message] of mutations) {
      const before = dump();
      const res = await post('/api/profiles/import', mutate(structuredClone(original)));
      expect(res.status, label).toBe(400);
      expect((await res.json()).error, label).toMatch(message);
      expect(dump(), label).toEqual(before);
    }
    const before = dump();
    expect((await call('/api/profiles/import', { method: 'POST', body: '{' })).status).toBe(400);
    expect(dump()).toEqual(before);
  });

  it('takes a file with very many linked rows in a time that grows with the file, not with its square', async () => {
    const skill = await course();
    const doc = (await exported()).json;
    await call(`/api/profiles/${profileId}`, { method: 'DELETE' });
    const now = services.now();
    const link = (scope: string, i: number) => ({ id: newId(), created_at: now, updated_at: now, scope_kind: 'skill', scope_id: scope, model_key: `x${i}`, entity_id: skill.id });
    const like = doc.tables.id_map![0]!;
    // Each row but the last hangs on the one after it, the worst order there is.
    const rows = Array.from({ length: 20_000 }, (_, i) => ({ ...like, ...link(skill.id, i) }));
    rows.forEach((row, i) => { if (rows[i + 1]) row.scope_id = rows[i + 1]!.id; });
    doc.tables.id_map!.push(...rows);
    const started = Date.now();
    const res = await post('/api/profiles/import', doc);
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(201);
    expect((await exported()).json.tables.id_map).toHaveLength(doc.tables.id_map!.length);
    expect(Date.now() - started).toBeLessThan(12_000);
  });

  it('puts imported work in the queue like any other, whatever the file says of the calls it needs', async () => {
    const skill = await course();
    const now = services.now();
    const job = (kind: string, refKind: string, refId: string, status: 'queued' | 'paused') => ({ id: newId(), createdAt: now, updatedAt: now, profileId, kind, refKind, refId, params: {}, priority: 2, stage: 'Queued', progress: 0, status, reservedCalls: 0, usedCalls: 0, error: null, cancelRequested: false });
    services.db.insert(generationJobs).values([job('engine.check', 'engine', 'default', 'queued'), job('course.levels', 'skill', skill.id, 'paused')]).run();
    const doc = (await exported()).json;
    await call(`/api/profiles/${profileId}`, { method: 'DELETE' });
    expect((await post('/api/profiles/import', doc)).status).toBe(201);
    const got = services.db.select().from(generationJobs).all().filter((j) => j.stage === 'Queued' && j.usedCalls === 0);
    expect(got.map((j) => [j.kind, j.status, j.reservedCalls]).sort()).toEqual([['course.levels', 'paused', 1], ['engine.check', 'cancelled', 1]]);
  });

  it('refuses any existing row id, even when the profile id is new', async () => {
    await course();
    const doc = (await exported()).json;
    const oldId = profileId;
    const other = await createProfile('Grace');
    const incoming = structuredClone(doc);
    incoming.profileId = other;
    incoming.tables.profiles![0]!.id = other;
    // Remove the new profile to isolate the collision with a descendant row.
    await call(`/api/profiles/${other}`, { method: 'DELETE' });
    for (const rows of Object.values(incoming.tables)) for (const row of rows) if (row.profile_id === oldId) row.profile_id = other;
    const before = dump();
    const res = await post('/api/profiles/import', incoming);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/already on this computer/);
    expect(dump()).toEqual(before);
  });

  it('rolls back earlier inserts if a later row violates a unique constraint', async () => {
    await course();
    const doc: ProfileExportDocument = (await exported()).json;
    await call(`/api/profiles/${profileId}`, { method: 'DELETE' });
    const first = doc.tables.equipment_items![0]!;
    // Different IDs, same unique course-map (skill_id, version).
    expect(first).toBeDefined();
    doc.tables.course_maps!.push({ ...doc.tables.course_maps![0]!, id: 'another-map-id' });
    const before = dump();
    const res = await post('/api/profiles/import', doc);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Nothing was imported/);
    expect(dump()).toEqual(before);
  });

  it('can restore a profile after one of its skills was deleted, including finished task history', async () => {
    const skill = await course();
    expect((await call(`/api/skills/${skill.id}`, { method: 'DELETE' })).status).toBe(200);
    const doc = (await exported()).json;
    expect(doc.tables.skills).toEqual([]);
    expect(doc.tables.task_instances!.length).toBeGreaterThan(0);
    await call(`/api/profiles/${profileId}`, { method: 'DELETE' });
    const res = await post('/api/profiles/import', doc);
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(201);
    expect((await exported()).json.tables).toEqual(doc.tables);
  });

  it('has a separate 50 MiB import limit and enforces actual bytes without Content-Length', async () => {
    const doc = (await exported()).json;
    await call(`/api/profiles/${profileId}`, { method: 'DELETE' });
    // Valid import larger than the ordinary 1 MiB limit.
    doc.tables.profiles![0]!.settings_json = JSON.stringify({ padding: 'x'.repeat(1024 * 1024 + 1) });
    expect((await post('/api/profiles/import', doc)).status).toBe(201);
    const before = dump();
    const tooLarge = await call('/api/profiles/import', { method: 'POST', body: 'x'.repeat(PROFILE_IMPORT_LIMIT_BYTES + 1) });
    expect(tooLarge.status).toBe(413);
    expect((await tooLarge.json()).error).toMatch(/50 MiB/);
    expect(dump()).toEqual(before);
    expect((await call('/api/profiles/import', { method: 'POST', headers: { 'content-length': String(PROFILE_IMPORT_LIMIT_BYTES + 1) }, body: '{}' })).status).toBe(413);
    expect((await call('/api/profiles/import', { method: 'POST', headers: { 'content-length': '1' }, body: 'x'.repeat(PROFILE_IMPORT_LIMIT_BYTES + 1) })).status).toBe(413);
    expect(dump()).toEqual(before);
    expect((await post('/api/profiles', { padding: 'x'.repeat(1024 * 1024 + 1) })).status).toBe(413);
  });
});

describe('a profile file written by an older version of the app', () => {
  // The last version before Phase 6. Since then three migrations added three tables of a profile's own and two columns.
  const BEFORE_PHASE_6 = '0030_typical_arachne';
  /** A file of today, as the version before Phase 6 would have written it. */
  const asWrittenThen = (doc: ProfileExportDocument): any => {
    const old: any = structuredClone(doc);
    old.schema = BEFORE_PHASE_6;
    for (const table of ['course_imports', 'skill_materials', 'material_passages']) delete old.tables[table];
    for (const row of old.tables.skills) delete row.material_revision;
    for (const row of old.tables.nodes) delete row.sources_json;
    return old;
  };
  const asImported = (tables: Record<string, Record<string, unknown>[]>) => ({ ...tables, trait_notes: tables.trait_notes!.map((row) => ({ ...row, reply_json: null })) });

  it("is brought up to this version through the app's own migrations, and restored whole", async () => {
    await richProfile();
    const now = (await exported()).json;
    expect(now.schema).toBe(PROFILE_EXPORT_SCHEMA);
    expect(migrationTags().indexOf(BEFORE_PHASE_6)).toBeLessThan(migrationTags().indexOf(PROFILE_EXPORT_SCHEMA));
    const then = asWrittenThen(now);
    expect(then.tables.skills[0]).not.toHaveProperty('material_revision');
    expect((await call(`/api/profiles/${profileId}`, { method: 'DELETE' })).status).toBe(200);

    const res = await post('/api/profiles/import', then);
    expect(res.status).toBe(201);
    // Every row is back, with what the migrations since then give an old row: no material, no course file.
    const back = (await exported()).json;
    expect(back.schema).toBe(PROFILE_EXPORT_SCHEMA);
    expect(back.tables).toEqual(asImported(now.tables));
    expect(back.tables.skills!.map((s) => s.material_revision)).toEqual(back.tables.skills!.map(() => 0));
    expect(back.tables.course_imports).toEqual([]);
    // And the pages open on it.
    expect((await call('/api/today?mode=standard&minutes=30')).status).toBe(200);
  });

  it('refuses in words a file that does not fit the version it names, and keeps nothing of it', async () => {
    await course();
    const then = asWrittenThen((await exported()).json);
    await call(`/api/profiles/${profileId}`, { method: 'DELETE' });
    const mutations: Array<[string, (doc: any) => unknown, RegExp]> = [
      ['a table that version did not have', (d) => ({ ...d, tables: { ...d.tables, course_imports: [] } }), /older version of PACE.*"course_imports".*did not have/],
      ['a column that version did not have', (d) => { d.tables.skills[0].material_revision = 0; return d; }, /Unknown column "material_revision" in skills/],
      ['a table of the installation', (d) => ({ ...d, tables: { ...d.tables, engine_config: [] } }), /not profile data/],
      ['a table that never was', (d) => ({ ...d, tables: { ...d.tables, 'skills"; DROP TABLE profiles; --': [] } }), /did not have/],
      ['rows that are not a list', (d) => ({ ...d, tables: { ...d.tables, skills: 'all of them' } }), /not a list/],
      ['a row that is not a row', (d) => { d.tables.skills.push('one more'); return d; }, /Invalid row in skills/],
      ['a value that is not a value', (d) => { d.tables.skills[0].title = { $ne: null }; return d; }, /Invalid value for skills\.title/],
      ['a row with a field left out', (d) => { delete d.tables.skills[0].title; return d; }, /Missing value for skills\.title/],
      ['a row the old tables would not take', (d) => { d.tables.skills[0].title = null; return d; }, /do not fit the version it names/],
      ['an empty row', (d) => { d.tables.skills.push({}); return d; }, /Missing value for skills\./],
      // What comes out of the scratch database is checked like any file of this version.
      ["another profile's row", (d) => { d.tables.skills[0].profile_id = 'someone-else'; return d; }, /Every row must belong/],
      ['a link that leaves the file', (d) => { d.tables.levels[0].map_id = 'missing'; return d; }, /foreign key/],
      ['a version that belongs to nobody', (d) => { d.tables.content_versions[0].owner_id = 'someone-elses-lesson'; return d; }, /owner.*outside this file/],
      ['a repeated row', (d) => { d.tables.skills.push(d.tables.skills[0]); return d; }, /do not fit the version it names/],
    ];
    for (const [label, mutate, message] of mutations) {
      const before = dump();
      const res = await post('/api/profiles/import', mutate(structuredClone(then)));
      expect(res.status, label).toBe(400);
      expect((await res.json()).error, label).toMatch(message);
      expect(dump(), label).toEqual(before);
    }
    // The file itself, untouched, is taken.
    expect((await post('/api/profiles/import', then)).status).toBe(201);
  });

  it('leaves a file from a newer version alone: this copy cannot know what its rows mean', async () => {
    const doc = (await exported()).json;
    await call(`/api/profiles/${profileId}`, { method: 'DELETE' });
    const res = await post('/api/profiles/import', { ...doc, schema: '9999_future' });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/file is newer than this installation/);
  });

  it('can start from every version the database has had', () => {
    const tags = migrationTags();
    expect(tags.at(-1)).toBe(PROFILE_EXPORT_SCHEMA);
    const profile = Object.entries(PROFILE_TABLE_CLASSIFICATION).filter(([, kind]) => kind === 'profile').map(([name]) => name);
    for (const tag of tags) {
      const out = upgradeRows({}, tag, profile, []);
      expect(Object.keys(out).sort(), tag).toEqual([...profile].sort());
      expect(Object.values(out).every((rows) => rows.length === 0), tag).toBe(true);
    }
    expect(() => upgradeRows({}, 'not-a-version', profile, [])).toThrow(/does not know/);
  });
});
