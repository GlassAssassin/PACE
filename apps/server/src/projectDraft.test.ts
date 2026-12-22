// A project's draft, and a project in SQL, through the real routes.
//
// The draft: saved, shown again, replaced, emptied; kept only while the project can be handed in
// and only in the parts that fit the brief; never graded and never sent to a model; removed at the
// hand-in, with the skill and with the profile; unseen by another profile; in the export.
//
// SQL: offered only to a level taught by SQL whose lessons have tables; the brief names one of
// those sets and is stored with exactly those tables; the queries are read by two graders who are
// shown the tables and the learner's own run, marked as the learner's.
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { demoExam } from '@pace/ai';
import { examBuildTask, examReviewTask, PROJECT_DRAFT_CODE_MAX, PROJECT_TABLES_MAX, projectTableSets, type CapstoneBody, type LevelCheckDto, type MediaUploadDto, type ProfileExportDto, type SkillDetailDto } from '@pace/core';
import { and, attempts, capstoneSubmissions, contentVersions, engineConfig, eq, exams, generationJobs, lessons, mediaAssets, newId, nodes, receipts } from '@pace/db';
import { FULL, makeBench, percentOf, type Bench, type LooseResponse } from './examTesting';
import { sweepMedia } from './media';

let b: Bench;
beforeEach(async () => {
  b = await makeBench();
  b.services.db.update(engineConfig).set({ dailyCallCap: 5000 }).where(eq(engineConfig.id, 'default')).run();
});
afterEach(() => b.close());

const db = () => b.services.db;
const calls = (taskId: string) => b.mock.requests.filter((r) => r.taskId === taskId).length;
const sent = (taskId: string) => b.mock.requests.filter((r) => r.taskId === taskId).map((r) => JSON.parse(r.inputJson));
const level1 = async (skillId: string, profile?: string): Promise<LevelCheckDto> => (await (await b.call(`/api/skills/${skillId}/exams`, { profile })).json())[0];
const projectExam = () => db().select().from(exams).all().find((e) => e.mode === 'capstone')!;
const brief = (): CapstoneBody => db().select().from(contentVersions).where(eq(contentVersions.id, projectExam().currentVersionId!)).get()!.body as CapstoneBody;
const keep = (skillId: string, draft: unknown, profile?: string): Promise<LooseResponse> => b.post(`/api/skills/${skillId}/levels/L1/capstone/draft`, draft, profile);
const handIn = (skillId: string, body: unknown): Promise<LooseResponse> => b.post(`/api/skills/${skillId}/levels/L1/capstone/submit`, body);
const shown = async (skillId: string) => (await level1(skillId)).capstone.brief!.handIn.draft;
const png = (): Promise<Buffer> => sharp({ create: { width: 300, height: 220, channels: 3, background: '#7799cc' } }).png().toBuffer();

/** The bench's first level mastered and its exam passed, so the project is on offer. */
async function examPassed(): Promise<SkillDetailDto> {
  const skill = await b.mastered();
  expect((await b.post(`/api/skills/${skill.id}/levels/L1/exam/prepare`)).status).toBe(200);
  await b.services.jobs.idle();
  let dto = await (await b.post(`/api/skills/${skill.id}/levels/L1/exam/start`)).json();
  while (dto.question) {
    const e = dto.question.exercise;
    const response = e.type === 'short_answer' ? { type: 'short_answer', text: 'Personalized' } : e.type === 'worked_problem' ? { type: 'worked_problem', text: 'ten percent first, then build up to it', final: percentOf(e.prompt_md) } : { type: e.type, text: FULL };
    dto = await (await b.post(`/api/exams/${dto.id}/answer`, { itemId: e.id, response })).json();
  }
  expect((await b.post(`/api/exams/${dto.id}/submit`)).status).toBe(200);
  await b.services.jobs.idle();
  expect((await b.call(`/api/exams/${dto.id}`)).status).toBe(200);
  return skill;
}
function taught(skill: SkillDetailDto, by: Record<string, string[]>): void {
  for (const [key, types] of Object.entries(by)) db().update(nodes).set({ exerciseTypes: types }).where(and(eq(nodes.skillId, skill.id), eq(nodes.nodeKey, key))).run();
}
async function briefWritten(skill: SkillDetailDto): Promise<LevelCheckDto> {
  expect((await b.post(`/api/skills/${skill.id}/levels/L1/capstone/prepare`)).status).toBe(200);
  await b.services.jobs.idle();
  return level1(skill.id);
}
/** A project written and waiting, on a level taught as `by` says (nothing: a written project). */
async function project(by: Record<string, string[]> = {}): Promise<SkillDetailDto> {
  const skill = await examPassed();
  taught(skill, by);
  expect((await briefWritten(skill)).capstone.state).toBe('ready');
  return skill;
}
const PICTURES = { n1: ['draw_canvas', 'free_recall'], n2: ['upload_critique', 'short_answer'] };
const CODE = { n3: ['code', 'free_recall'] };
/** A marker no prompt, brief or sample answer holds, so finding it anywhere means the draft got there. */
const MARK = 'DRAFT-ONLY-ZEBRA-7Q';

describe('a project’s draft', () => {
  it('is saved, shown again, replaced, and removed when it is emptied', async () => {
    const skill = await project();
    expect(await shown(skill.id)).toBeNull();
    const first = await keep(skill.id, { text: `My plan so far. ${MARK}` });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ kept: true });
    // It is on this computer, with the project: a fresh read of the course page (a reload, or the next day) shows it.
    expect(await shown(skill.id)).toEqual({ text: `My plan so far. ${MARK}` });
    b.advance(3);
    expect(await shown(skill.id)).toEqual({ text: `My plan so far. ${MARK}` });
    expect(projectExam().draft).toMatchObject({ text: `My plan so far. ${MARK}`, savedAt: expect.any(Number) });
    // A later save takes the place of the earlier one, exactly as typed (the space at each end is kept).
    expect(await (await keep(skill.id, { text: '  A better plan.\n' })).json()).toEqual({ kept: true });
    expect(await shown(skill.id)).toEqual({ text: '  A better plan.\n' });
    // Nothing but space is no draft: it is removed.
    expect(await (await keep(skill.id, { text: '   \n' })).json()).toEqual({ kept: false });
    expect(await shown(skill.id)).toBeNull();
    expect(projectExam().draft).toBeNull();
    // The project is as it was: still ready, nothing handed in.
    expect((await level1(skill.id)).capstone).toMatchObject({ state: 'ready', result: null });
    expect(db().select().from(capstoneSubmissions).all()).toHaveLength(0);
  });

  it('is never graded and never sent to a model', async () => {
    const skill = await project();
    const before = { requests: b.mock.requests.length, attempts: db().select().from(attempts).all().length, receipts: db().select().from(receipts).all().length, jobs: db().select().from(generationJobs).all().length };
    for (const text of ['one', `two ${MARK}`, `three ${MARK} and more`]) expect((await keep(skill.id, { text })).status).toBe(200);
    await b.services.jobs.idle();
    // No call, no stored answer, no receipt, no job: a draft is only kept.
    expect({ requests: b.mock.requests.length, attempts: db().select().from(attempts).all().length, receipts: db().select().from(receipts).all().length, jobs: db().select().from(generationJobs).all().length }).toEqual(before);
    // What is handed in is what the hand-in holds, not the draft: the graders never see the draft's words.
    expect((await handIn(skill.id, { text: FULL })).status).toBe(200);
    await b.services.jobs.idle();
    expect(calls('answer.grade') > 0).toBe(true);
    expect(b.mock.requests.some((r) => r.inputJson.includes(MARK))).toBe(false);
    expect(JSON.stringify(db().select().from(attempts).all())).not.toContain(MARK);
  });

  it('is removed by the hand-in, and after a “not yet” a new draft is kept and comes before the last hand-in', async () => {
    const skill = await project();
    expect((await keep(skill.id, { text: `Half written. ${MARK}` })).status).toBe(200);
    // Two words: the sample grader calls that "not yet".
    expect((await handIn(skill.id, { text: 'Too short.' })).status).toBe(200);
    expect(projectExam().draft).toBeNull();
    // While it is being read there is nothing to draft.
    b.mock.delayMs = 0;
    await b.services.jobs.idle();
    const after = await level1(skill.id);
    expect(after.capstone).toMatchObject({ state: 'not_yet', result: { text: 'Too short.' } });
    expect(after.capstone.brief!.handIn.draft).toBeNull();
    // Working on it again: the new draft is kept beside the result, and the page is given both.
    expect(await (await keep(skill.id, { text: 'Too short. And now more.' })).json()).toEqual({ kept: true });
    const again = await level1(skill.id);
    expect(again.capstone).toMatchObject({ state: 'not_yet', result: { text: 'Too short.' } });
    expect(again.capstone.brief!.handIn.draft).toEqual({ text: 'Too short. And now more.' });
    // The form is emptied: after a hand-in that is kept as "emptied", so the box does not fill again from the last hand-in.
    expect(await (await keep(skill.id, { text: '' })).json()).toEqual({ kept: true });
    expect((await level1(skill.id)).capstone.brief!.handIn.draft).toEqual({});
    expect(projectExam().draft).toEqual({ savedAt: expect.any(Number) });
    expect(await (await keep(skill.id, { text: 'Too short. And now more.' })).json()).toEqual({ kept: true });
    // The second hand-in removes that one too.
    expect((await handIn(skill.id, { text: FULL })).status).toBe(200);
    await b.services.jobs.idle();
    expect(projectExam().draft).toBeNull();
    expect((await level1(skill.id)).capstone.state).toBe('passed');
  });

  it('is kept only while the project can be handed in', async () => {
    const skill = await examPassed();
    // No brief yet.
    expect((await keep(skill.id, { text: 'early' })).status).toBe(409);
    await briefWritten(skill);
    expect((await keep(skill.id, { text: 'now' })).status).toBe(200);
    // Being read: held back by a plan limit, so it stays "being read".
    b.services.engine.pausedUntil = Date.now() + 3_600_000;
    expect((await handIn(skill.id, { text: FULL })).status).toBe(200);
    expect((await level1(skill.id)).capstone.state).toBe('grading');
    expect((await keep(skill.id, { text: 'while it is read' })).status).toBe(409);
    expect(projectExam().draft).toBeNull();
    b.services.engine.pausedUntil = null;
    b.services.jobs.resumePaused();
    await b.services.jobs.idle();
    // Passed: the project is finished, and keeps no draft.
    expect((await level1(skill.id)).capstone.state).toBe('passed');
    expect((await keep(skill.id, { text: 'afterwards' })).status).toBe(409);
    expect(projectExam().draft).toBeNull();
    // A level with no such project, and something that is not a draft at all.
    expect((await b.post(`/api/skills/${skill.id}/levels/L9/capstone/draft`, { text: 'x' })).status).toBe(404);
  });

  it('holds only the parts that fit the way the project is handed in, each up to its limit', async () => {
    // A written project keeps words, and nothing meant for another kind.
    const skill = await project();
    expect(await (await keep(skill.id, { text: 'words', note: 'a note', words: 'a description', code: 'print(1)' })).json()).toEqual({ kept: true });
    expect(await shown(skill.id)).toEqual({ text: 'words' });
    expect(projectExam().draft).toEqual({ text: 'words', savedAt: expect.any(Number) });
    expect(await (await keep(skill.id, { code: 'print(1)' })).json()).toEqual({ kept: false });
    expect(await shown(skill.id)).toBeNull();
    // A written project is at most 8,000 characters, and so is its draft; a field nobody knows is refused.
    expect((await keep(skill.id, { text: 'x'.repeat(8000) })).status).toBe(200);
    expect((await keep(skill.id, { text: 'x'.repeat(8001) })).status).toBe(400);
    expect((await keep(skill.id, { text: 'x', other: 'y' })).status).toBe(400);
    expect((await keep(skill.id, 'not an object')).status).toBe(400);
    expect((await shown(skill.id))!.text).toHaveLength(8000);
  });

  it('keeps the note and the description of a project in pictures, and the pictures wait with them', async () => {
    const skill = await project(PICTURES);
    const upload = await b.call(`/api/skills/${skill.id}/levels/L1/capstone/uploads`, { method: 'POST', body: (await png()) as unknown as RequestInit['body'] });
    expect(upload.status).toBe(201);
    const picture: MediaUploadDto = await upload.json();
    expect(await (await keep(skill.id, { note: 'The front.', words: 'It has three bars.', text: 'not for pictures' })).json()).toEqual({ kept: true });
    // Three days later the unused-upload sweep runs, as it does when the app starts. The project's picture is still there, with the draft.
    b.advance(3);
    expect(sweepMedia(b.services)).toBe(0);
    const h = (await level1(skill.id)).capstone.brief!.handIn;
    expect(h.draft).toEqual({ note: 'The front.', words: 'It has three bars.' });
    expect(h.waiting.map((w) => w.id)).toEqual([picture.id]);
    // A waiting picture whose file is not on this computer (its row came with an import, say) is nothing to wait for: the sweep removes it.
    const lost = { ...db().select().from(mediaAssets).all()[0]!, id: newId(), createdAt: b.services.now() - 3 * 86_400_000 };
    db().insert(mediaAssets).values(lost).run();
    expect(sweepMedia(b.services)).toBe(1);
    expect(db().select().from(mediaAssets).all().map((p) => p.id)).toEqual([picture.id]);
    // And it can still be handed in. The draft goes; the picture now belongs to the hand-in.
    expect((await handIn(skill.id, { handIn: { type: 'capstone_pictures', image_ids: [picture.id], note: 'The front.' } })).status).toBe(200);
    await b.services.jobs.idle();
    expect(projectExam().draft).toBeNull();
    expect(db().select().from(mediaAssets).all().map((p) => p.attemptId)).toEqual([db().select().from(capstoneSubmissions).all()[0]!.submissionRef]);
  });

  it('keeps a program as it is typed, longer than can be handed in, up to a limit that is said', async () => {
    const skill = await project(CODE);
    const program = 'scores = [4, 9, 7]\n\tprint(min(scores))\n';
    expect(await (await keep(skill.id, { code: program })).json()).toEqual({ kept: true });
    expect(await shown(skill.id)).toEqual({ code: program });
    // A program being cut down to size is kept while it is still too long to hand in.
    expect((await keep(skill.id, { code: 'x'.repeat(PROJECT_DRAFT_CODE_MAX) })).status).toBe(200);
    const tooLong = await keep(skill.id, { code: 'x'.repeat(PROJECT_DRAFT_CODE_MAX + 1) });
    expect(tooLong.status).toBe(400);
    expect((await tooLong.json()).error).toContain('20,000');
    // The refused save changed nothing.
    expect((await shown(skill.id))!.code).toHaveLength(PROJECT_DRAFT_CODE_MAX);
  });

  it('is never shown to another profile, and another profile cannot write it', async () => {
    const skill = await project();
    expect((await keep(skill.id, { text: `Mine. ${MARK}` })).status).toBe(200);
    const other = await b.newProfile('Grace');
    expect((await keep(skill.id, { text: 'Theirs.' }, other)).status).toBe(404);
    expect((await b.call(`/api/skills/${skill.id}/exams`, { profile: other })).status).toBe(404);
    expect(await shown(skill.id)).toEqual({ text: `Mine. ${MARK}` });
    // Nothing the other profile can ask for holds it: its skills, its Today, its own export.
    for (const path of ['/api/skills', '/api/today', `/api/profiles/${other}/export`]) {
      const res = await b.call(path, { profile: other });
      expect(res.status, path).toBe(200);
      expect(JSON.stringify(await res.json()), path).not.toContain(MARK);
    }
    expect((await b.call(`/api/profiles/${b.profileId}/export`, { profile: other })).status).toBe(403);
  });

  it('is part of the profile’s export, comes back with an import, and goes with the profile', async () => {
    const skill = await project(CODE);
    expect((await keep(skill.id, { code: `print("${MARK}")` })).status).toBe(200);
    const exported: ProfileExportDto = await (await b.call(`/api/profiles/${b.profileId}/export`)).json();
    const rows = exported.json.tables.exams!.filter((r) => r.mode === 'capstone');
    expect(rows).toHaveLength(1);
    expect(JSON.parse(String(rows[0]!.draft_json))).toMatchObject({ code: `print("${MARK}")` });
    // The level exam's row has none.
    expect(exported.json.tables.exams!.filter((r) => r.mode === 'level_exam').map((r) => r.draft_json)).toEqual([null]);

    // Deleting the profile removes the draft with everything else of the profile.
    expect((await b.call(`/api/profiles/${b.profileId}`, { method: 'DELETE' })).status).toBe(200);
    expect(db().select().from(exams).all()).toHaveLength(0);
    expect(JSON.stringify(db().select().from(exams).all())).not.toContain(MARK);

    // Brought back from the file, the draft is there again for the profile it belongs to.
    const imported = await b.call('/api/profiles/import', { method: 'POST', body: JSON.stringify(exported.json), profile: null });
    expect(imported.status).toBe(201);
    const back = (await (await b.call(`/api/skills/${skill.id}/exams`, { profile: b.profileId })).json()) as LevelCheckDto[];
    expect(back[0]!.capstone).toMatchObject({ state: 'ready' });
    expect(back[0]!.capstone.brief!.handIn.draft).toEqual({ code: `print("${MARK}")` });
  });

  it('goes with its skill', async () => {
    const skill = await project();
    expect((await keep(skill.id, { text: 'Soon gone.' })).status).toBe(200);
    expect((await b.call(`/api/skills/${skill.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(db().select().from(exams).all()).toHaveLength(0);
  });

  it('leaves a project with no draft exactly as it was, as every project stored before drafts existed is', async () => {
    const skill = await project();
    // A row from before has an empty column (the migration adds it with no value), and its brief has none of the newer fields.
    expect(projectExam().draft).toBeNull();
    expect(Object.keys(brief().capstone.deliverable).sort()).toEqual(['description_md', 'kind']);
    const h = (await level1(skill.id)).capstone.brief!.handIn;
    expect(h).toEqual({ kind: 'text', language: null, picturesShow_md: null, inWords_md: null, waiting: [], picturesProblem: null, setupSql: null, files: null, draft: null });
    // The old request still hands it in, and it is graded as it always was.
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/capstone/submit`, { text: FULL })).status).toBe(200);
    await b.services.jobs.idle();
    expect((await level1(skill.id)).capstone).toMatchObject({ state: 'passed', result: { passed: true, points: 8, outOf: 8, text: FULL, given: null } });
  });
});

// ---- A project in SQL ----

const BOOKS = "CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT, year INTEGER);\nINSERT INTO books VALUES (1, 'Dune', 1965), (2, 'Atonement', 2001), (3, 'Wolf Hall', 2009);";
const SQL = { n3: ['sql', 'free_recall'] };
const QUERIES = '-- every book, oldest first\nSELECT title, year FROM books ORDER BY year;\n-- how many there are\nSELECT COUNT(*) FROM books;\n';
const ran = (status: 'queued' | 'passed' | 'failed') => ({ status, claims: 1, claimedBy: null, leaseUntil: null, expected: {}, summary: [], reasons: [], decidedAt: 1 });
/**
 * The level's lessons are given an SQL exercise with these tables. By default as a published lesson version holds
 * one: the version is published and its sandbox check is on record as passed. `as` makes another version of the
 * lesson instead, in that state and with that outcome of the check.
 */
function lessonWithTables(setup: string, id = 'zz8', as?: { status: 'checked' | 'superseded' | 'rejected' | 'published'; code: 'queued' | 'passed' | 'failed' | null }): void {
  const lesson = db().select().from(lessons).all()[0]!;
  const version = db().select().from(contentVersions).where(eq(contentVersions.id, lesson.currentVersionId!)).get()!;
  const body = version.body as { exercises: Record<string, unknown>[] };
  if (!as) {
    db().update(contentVersions).set({ verification: { ...version.verification, code: ran('passed') }, body: { ...body, exercises: [...body.exercises, { id, type: 'sql', prompt_md: 'List every book published after 2000.', setup_sql: setup }] } }).where(eq(contentVersions.id, version.id)).run();
  } else {
    const { code: _was, ...verification } = version.verification;
    db()
      .insert(contentVersions)
      .values({ ...version, id: newId(), version: version.version + 50 + db().select().from(contentVersions).all().length, status: as.status, verification: as.code ? { ...verification, code: ran(as.code) } : verification, body: { ...body, exercises: [{ id, type: 'sql', prompt_md: 'Another version.', setup_sql: setup }] } })
      .run();
  }
}
const buildInput = () => examBuildTask.buildInput(db(), { profileId: b.profileId, ref: { kind: 'exam', id: projectExam().id } });
const check = (out: unknown) => examBuildTask.postValidate!(db(), { profileId: b.profileId, ref: { kind: 'exam', id: projectExam().id } }, out as never);

describe('a project in SQL', () => {
  it('is offered only to a level taught by SQL whose published lessons have tables to run against', async () => {
    const skill = await examPassed();
    await briefWritten(skill);
    // Taught by SQL, but no lesson of the level has an SQL exercise on record: a written project, as before.
    taught(skill, SQL);
    expect(buildInput().capabilities.deliverable_kinds).toEqual(['text']);
    // Tables in a lesson version that was never published are not tables the learner was given.
    lessonWithTables(BOOKS, 'zz7', { status: 'checked', code: 'passed' });
    expect(buildInput().capabilities.deliverable_kinds).toEqual(['text']);
    // "Superseded" does not mean "was once run": a version that failed its check, or was never run, is marked so when its lesson is written again.
    lessonWithTables('CREATE TABLE broken (;', 'zz4', { status: 'superseded', code: 'failed' });
    lessonWithTables(BOOKS, 'zz3', { status: 'superseded', code: 'queued' });
    lessonWithTables(BOOKS, 'zz2', { status: 'rejected', code: 'failed' });
    // Nor is a published version with no passed check on record one whose tables are known to build.
    lessonWithTables(BOOKS, 'zz1', { status: 'published', code: null });
    lessonWithTables(BOOKS, 'zz0', { status: 'published', code: 'queued' });
    expect(buildInput().capabilities.deliverable_kinds).toEqual(['text']);
    expect(projectTableSets(db(), projectExam().levelId)).toEqual([]);
    // Tables too long to be read whole are not offered either.
    lessonWithTables(`${BOOKS}\n-- ${'x'.repeat(PROJECT_TABLES_MAX)}`, 'zz6');
    expect(buildInput().capabilities.deliverable_kinds).toEqual(['text']);
    // A published lesson's tables: now a program is on offer, in SQL only, with those tables named.
    lessonWithTables(BOOKS);
    const offered = buildInput();
    expect(offered.capabilities.deliverable_kinds).toEqual(['text', 'code']);
    const entry = offered.deliverable_catalog![0]!;
    expect(entry.fields.language).toMatch(/^One of: sql\./);
    expect(entry.tables).toEqual([{ id: expect.stringMatching(/^tables_[0-9a-f]{8}$/), setup_sql: BOOKS, from: 'List every book published after 2000.' }]);
    expect(entry.fields.tables_id).toContain('`tables`');
    // SQL is the only language here, so the example the builder is shown is one in SQL, naming that set.
    expect(entry.example).toMatchObject({ kind: 'code', language: 'sql', tables_id: entry.tables![0]!.id });
    expect(entry.example.description_md).not.toContain('Python');
    // The same tables in two lessons are one set, and the id is the same every time it is worked out.
    lessonWithTables(BOOKS, 'zz5');
    expect(projectTableSets(db(), projectExam().levelId)).toEqual(entry.tables);
    // A level not taught by SQL is not offered them, whatever its lessons hold.
    taught(skill, { n3: ['free_recall'] });
    expect(buildInput().capabilities.deliverable_kinds).toEqual(['text']);
    // Taught by code as well: the lessons' languages, and SQL beside them. The example is then the program it always was.
    taught(skill, { n3: ['sql', 'code'] });
    expect(buildInput().deliverable_catalog![0]!.fields.language).toMatch(/^One of: python, javascript, typescript, html, sql\./);
    expect(buildInput().deliverable_catalog![0]!.example).toEqual({ kind: 'code', description_md: expect.stringContaining('One Python program'), language: 'python', pictures_show_md: null, in_words_md: null });
  });

  it('names one of those sets, cannot bring tables of its own, and is stored with exactly the tables it names', async () => {
    const skill = await examPassed();
    taught(skill, SQL);
    lessonWithTables(BOOKS);
    const tablesId = projectTableSets(db(), db().select().from(lessons).all()[0]!.levelId)[0]!.id;
    const ready = await briefWritten(skill);
    expect(ready.capstone.state).toBe('ready');
    // The sample builder named the set; code copied the tables in, and built the graders' question with them.
    expect(brief().capstone.deliverable).toMatchObject({ kind: 'code', language: 'sql', tables_id: tablesId, setup_sql: BOOKS });
    expect(brief().exercises[0]!.prompt_md).toContain('The queries are about these tables, which the app set up:');
    expect(brief().exercises[0]!.prompt_md).toContain(BOOKS);
    expect(ready.capstone.brief!.handIn).toEqual({ kind: 'code', language: 'sql', picturesShow_md: null, inWords_md: null, waiting: [], picturesProblem: null, setupSql: BOOKS, files: null, draft: null });
    // The reviewer was told what kind of hand-in it is and where the tables come from, and was sent the tables.
    const review = sent('content.verify').at(-1)!;
    expect(review.tool_results.hand_in).toMatchObject({ kind: 'code', language: 'sql' });
    expect(review.tool_results.deliverable).toContain('The app never runs it');
    expect(JSON.stringify(review.content)).toContain('CREATE TABLE books');
    expect(examReviewTask.id).toBe('content.verify');

    // What the checks refuse.
    const out = demoExam(buildInput()) as { capstone: { deliverable: Record<string, unknown> } };
    expect(check(out)).toEqual([]);
    const changed = (change: (d: Record<string, unknown>) => void) => {
      const copy = structuredClone(out);
      change(copy.capstone.deliverable);
      return check(copy).join('\n');
    };
    expect(changed((d) => (d.tables_id = 'tables_00000000'))).toMatch(/tables_id: a project in SQL names the tables its queries run against; use one of "tables_/);
    expect(changed((d) => delete d.tables_id)).toMatch(/tables_id: a project in SQL names the tables/);
    expect(changed((d) => (d.setup_sql = 'CREATE TABLE mine (x);'))).toMatch(/setup_sql: leave this out; the app copies the tables named in tables_id/);
    // The very tables it names are let be (a corrected brief is checked with them already copied in).
    expect(changed((d) => (d.setup_sql = BOOKS))).toBe('');
    // Tables on a program that is not SQL are refused, and so is a language the level does not have.
    taught(skill, { n3: ['sql', 'code'] });
    expect(changed((d) => Object.assign(d, { language: 'python' }))).toMatch(/tables_id: only a program in "sql" names tables/);
    expect(changed((d) => Object.assign(d, { language: 'python', tables_id: null, setup_sql: BOOKS }))).toMatch(/setup_sql: only a program in "sql" has tables/);
  });

  it('is read as written work by two graders, who are shown the tables and the learner’s own run as the learner’s', async () => {
    const skill = await examPassed();
    taught(skill, SQL);
    lessonWithTables(BOOKS);
    await briefWritten(skill);
    // Another language is not this project, and neither is something written.
    expect((await handIn(skill.id, { handIn: { type: 'capstone_code', language: 'python', code: 'print(1)', run: null } })).status).toBe(400);
    expect((await handIn(skill.id, { text: FULL })).status).toBe(400);
    const before = { text: calls('answer.grade'), image: calls('answer.grade_image') };
    const run = { outcome: 'finished', stdout: 'Your last query gave 1 row:\n3', stderr: '', error: null, truncated: false };
    expect((await handIn(skill.id, { handIn: { type: 'capstone_code', language: 'sql', code: QUERIES, run } })).status).toBe(200);
    await b.services.jobs.idle();
    // Two readings by the text grader, and nothing else: the server ran nothing.
    expect([calls('answer.grade') - before.text, calls('answer.grade_image') - before.image]).toEqual([2, 0]);
    const item = sent('answer.grade').at(-1)!.items[0];
    expect(item.production).toBe(QUERIES);
    expect(item.item.prompt_md).toContain(BOOKS);
    expect(item.tool_results).toEqual([]);
    expect(item.learner_run).toMatchObject({ ran: true, outcome: 'finished', printed: 'Your last query gave 1 row:\n3' });
    expect(item.learner_run.note).toContain('It is the learner\'s own run, not a check by the app');
    const result = (await level1(skill.id)).capstone;
    expect(result).toMatchObject({ state: 'passed', result: { passed: true, given: { type: 'code', language: 'sql', code: QUERIES, run: { outcome: 'finished' } } } });
    expect(db().select().from(generationJobs).all().filter((j) => j.kind === 'capstone.grade').map((j) => [j.status, j.reservedCalls, j.usedCalls])).toEqual([['succeeded', 2, 2]]);
  });

  it('keeps its draft like any program, and needs no run to be handed in', async () => {
    const skill = await examPassed();
    taught(skill, SQL);
    lessonWithTables(BOOKS);
    await briefWritten(skill);
    expect(await (await keep(skill.id, { code: 'SELECT title FROM books' })).json()).toEqual({ kept: true });
    expect(await shown(skill.id)).toEqual({ code: 'SELECT title FROM books' });
    expect((await handIn(skill.id, { handIn: { type: 'capstone_code', language: 'sql', code: QUERIES, run: null } })).status).toBe(200);
    await b.services.jobs.idle();
    expect(projectExam().draft).toBeNull();
    expect(sent('answer.grade').at(-1)!.items[0].learner_run).toMatchObject({ ran: false });
  });

  it('reads a stored brief in SQL that has lost its tables as something written, never as a program with nothing to run against', async () => {
    const skill = await examPassed();
    taught(skill, SQL);
    lessonWithTables(BOOKS);
    await briefWritten(skill);
    const version = db().select().from(contentVersions).where(eq(contentVersions.id, projectExam().currentVersionId!)).get()!;
    const body = version.body as CapstoneBody;
    db().update(contentVersions).set({ body: { ...body, capstone: { ...body.capstone, deliverable: { ...body.capstone.deliverable, setup_sql: null } } } }).where(eq(contentVersions.id, version.id)).run();
    expect((await level1(skill.id)).capstone.brief!.handIn).toMatchObject({ kind: 'text', language: null, setupSql: null });
  });
});

describe('a hand-in that code settles by itself', () => {
  it('does not wait for the day’s limit: with no call to make, the job holds none', async () => {
    const skill = await project(PICTURES);
    const upload = await b.call(`/api/skills/${skill.id}/levels/L1/capstone/uploads`, { method: 'POST', body: (await png()) as unknown as RequestInit['body'] });
    const picture: MediaUploadDto = await upload.json();
    // The grading is stopped once (a plan limit), and meanwhile the engine is changed to one that cannot be sent pictures.
    b.services.engine.pausedUntil = Date.now() + 3_600_000;
    expect((await handIn(skill.id, { handIn: { type: 'capstone_pictures', image_ids: [picture.id], note: '' } })).status).toBe(200);
    await b.services.jobs.idle();
    const first = db().select().from(generationJobs).all().find((j) => j.kind === 'capstone.grade')!;
    expect([first.status, first.reservedCalls]).toEqual(['paused', 2]);
    b.services.jobs.cancel(first.id);
    b.services.engine.pausedUntil = null;
    b.mock.supportsImages = false;
    // Asked to be read again with the day's calls used up: code can already tell the pictures cannot be judged, so no call is held and nothing waits.
    db().update(engineConfig).set({ dailyCallCap: 1 }).where(eq(engineConfig.id, 'default')).run();
    expect(b.services.budget.check(1).ok).toBe(false);
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/capstone/regrade`)).status).toBe(200);
    await b.services.jobs.idle();
    const jobs = db().select().from(generationJobs).all().filter((j) => j.kind === 'capstone.grade').sort((x, y) => x.createdAt - y.createdAt || (x.id < y.id ? -1 : 1));
    expect(jobs.map((j) => [j.status, j.reservedCalls])).toEqual([
      ['cancelled', 2],
      ['succeeded', 0],
    ]);
    expect(calls('answer.grade_image')).toBe(0);
    expect((await level1(skill.id)).capstone).toMatchObject({ state: 'not_yet', result: { passed: null } });
    expect((await level1(skill.id)).capstone.result!.notRead).toContain('cannot look at pictures');
  });
});
