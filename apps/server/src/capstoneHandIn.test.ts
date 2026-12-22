// A level's project handed in as pictures or as a program, through the real routes: what the
// builder is offered, what the checks refuse, what a stored brief still does, the way through for a
// learner who cannot make pictures, who grades what and at how many calls, the daily limit, "not
// yet" and a second hand-in, whose pictures are whose, and what an export holds.
import { existsSync, rmSync } from 'node:fs';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { demoExam, demoGrade, type MockFixture } from '@pace/ai';
import {
  examBuildTask,
  examReviewTask,
  IN_WORDS_RULE,
  mediaFile,
  PROJECT_CODE_MAX,
  PROJECT_MAX_PICTURES,
  PROJECT_NOT_READ,
  PROJECT_RUN_MAX,
  PROJECT_WORDS_MIN,
  projectScope,
  type CapstoneBody,
  type LevelCheckDto,
  type MediaUploadDto,
  type ProfileExportDto,
  type SkillDetailDto,
  type TodayDto,
} from '@pace/core';
import { and, attempts, capstoneSubmissions, contentVersions, engineConfig, eq, exams, generationJobs, mediaAssets, nodes, receipts } from '@pace/db';
import { sweepProjectPictures } from './capstone';
import { FULL, makeBench, percentOf, type Bench, type LooseResponse } from './examTesting';

let b: Bench;
beforeEach(async () => {
  b = await makeBench();
  b.services.db.update(engineConfig).set({ dailyCallCap: 5000 }).where(eq(engineConfig.id, 'default')).run();
});
afterEach(() => b.close());

const db = () => b.services.db;
const calls = (taskId: string) => b.mock.requests.filter((r) => r.taskId === taskId).length;
const sent = (taskId: string) => b.mock.requests.filter((r) => r.taskId === taskId).map((r) => ({ input: JSON.parse(r.inputJson), images: r.images ?? [] }));
const level1 = async (skillId: string, profile?: string): Promise<LevelCheckDto> => (await (await b.call(`/api/skills/${skillId}/exams`, { profile })).json())[0];
const projectExam = () => db().select().from(exams).all().find((e) => e.mode === 'capstone')!;
const brief = (): CapstoneBody => db().select().from(contentVersions).where(eq(contentVersions.id, projectExam().currentVersionId!)).get()!.body as CapstoneBody;
const pictures = () => db().select().from(mediaAssets).all();
const fileOf = (id: string) => mediaFile(b.services.paths.uploads, pictures().find((p) => p.id === id) ?? { id, profileId: b.profileId, mime: 'image/png' })!;
const subs = () => db().select().from(capstoneSubmissions).all().sort((x, y) => x.createdAt - y.createdAt || (x.id < y.id ? -1 : 1));
const projectReceipts = () => db().select().from(receipts).all().filter((r) => r.nodeKey === 'capstone:L1');
const gradeJobs = () => db().select().from(generationJobs).all().filter((j) => j.kind === 'capstone.grade');
const png = (width = 300, height = 220, colour = '#7799cc'): Promise<Buffer> => sharp({ create: { width, height, channels: 3, background: colour } }).png().toBuffer();
const upload = (skillId: string, bytes: Uint8Array, profile?: string): Promise<LooseResponse> => b.call(`/api/skills/${skillId}/levels/L1/capstone/uploads`, { method: 'POST', body: bytes as unknown as RequestInit['body'], profile });
const handIn = (skillId: string, body: unknown, profile?: string): Promise<LooseResponse> => b.post(`/api/skills/${skillId}/levels/L1/capstone/submit`, { handIn: body }, profile);
const added = async (skillId: string, width = 300, height = 220): Promise<MediaUploadDto> => {
  const res = await upload(skillId, await png(width, height));
  expect(res.status).toBe(201);
  return res.json();
};

const PICTURES = { n1: ['draw_canvas', 'free_recall'], n2: ['upload_critique', 'short_answer'] };
const CODE = { n3: ['code', 'free_recall'] };
/** A description long enough to stand in for pictures. */
const DESCRIBED =
  'My chart has three bars standing on one line. The first bar is four squares tall and is labeled apples, the second is two squares tall and is labeled pears, and the third is six squares tall and is labeled plums. A title above it says fruit counted today.';
const PROGRAM = 'scores = [4, 9, 7]\nprint("lowest", min(scores))\nprint("highest", max(scores))\nprint("average", sum(scores) / len(scores))\n';

/** The bench's first level mastered and its exam passed, so the project is on offer. */
async function examPassed(): Promise<SkillDetailDto> {
  const skill = await b.mastered();
  expect((await b.post(`/api/skills/${skill.id}/levels/L1/exam/prepare`)).status).toBe(200);
  await b.services.jobs.idle();
  const started = await b.post(`/api/skills/${skill.id}/levels/L1/exam/start`);
  let dto = await started.json();
  while (dto.question) {
    const e = dto.question.exercise;
    const response = e.type === 'short_answer' ? { type: 'short_answer', text: 'Personalized' } : e.type === 'worked_problem' ? { type: 'worked_problem', text: 'ten percent first, then build up to it', final: percentOf(e.prompt_md) } : { type: e.type, text: FULL };
    dto = await (await b.post(`/api/exams/${dto.id}/answer`, { itemId: e.id, response })).json();
  }
  expect((await b.post(`/api/exams/${dto.id}/submit`)).status).toBe(200);
  await b.services.jobs.idle();
  // Opening the result is reading it: from here Today is about the project.
  expect((await b.call(`/api/exams/${dto.id}`)).status).toBe(200);
  expect((await level1(skill.id)).exam.state).toBe('passed');
  return skill;
}
/** Says, as the course map would, which ideas of the level are taught by picture or by code. */
function taught(skill: SkillDetailDto, by: Record<string, string[]>): void {
  for (const [key, types] of Object.entries(by)) db().update(nodes).set({ exerciseTypes: types }).where(and(eq(nodes.skillId, skill.id), eq(nodes.nodeKey, key))).run();
}
async function briefWritten(skill: SkillDetailDto): Promise<LevelCheckDto> {
  expect((await b.post(`/api/skills/${skill.id}/levels/L1/capstone/prepare`)).status).toBe(200);
  await b.services.jobs.idle();
  return level1(skill.id);
}
/** A project whose brief asks for pictures (or a program), written and waiting. */
async function project(by: Record<string, string[]>): Promise<SkillDetailDto> {
  const skill = await examPassed();
  taught(skill, by);
  expect((await briefWritten(skill)).capstone.state).toBe('ready');
  return skill;
}
const buildInput = () => examBuildTask.buildInput(db(), { profileId: b.profileId, ref: { kind: 'exam', id: projectExam().id } });

describe('a project that is something written', () => {
  it('is written, reviewed, handed in and graded exactly as before for a level with neither pictures nor code', async () => {
    const skill = await examPassed();
    const check = await briefWritten(skill);
    // The builder was offered text and nothing about any other way of handing in.
    const built = sent('exam.build').at(-1)!.input;
    expect(built.mode).toBe('capstone');
    expect(built.capabilities.deliverable_kinds).toEqual(['text']);
    expect(Object.keys(built)).not.toContain('deliverable_catalog');
    // The stored brief has only the two fields a deliverable always had, and the reviewer is told what it always was.
    expect(brief().capstone.deliverable).toEqual({ kind: 'text', description_md: expect.any(String) });
    const review = sent('content.verify').at(-1)!.input;
    expect(review.content_kind).toBe('capstone');
    expect(review.tool_results).toEqual({
      schema: 'valid',
      rubric: 'three to six criteria, exactly one core, each naming nodes of this level',
      deliverable: 'something written, which the app can grade',
      link_allowlist: 'no links outside the allowlist',
      not_checked_by_code: ['whether the brief is realistic and tied to the goal', 'rubric fairness', 'scope and safety'],
    });
    expect(check.capstone.brief!.handIn).toEqual({ kind: 'text', language: null, picturesShow_md: null, inWords_md: null, waiting: [], picturesProblem: null, setupSql: null, files: null, draft: null });

    // It takes no picture, and no hand-in of another kind.
    expect((await upload(skill.id, await png())).status).toBe(400);
    expect((await handIn(skill.id, { type: 'capstone_code', language: 'python', code: PROGRAM, run: null })).status).toBe(400);
    expect((await handIn(skill.id, { type: 'capstone_words', text: DESCRIBED })).status).toBe(400);
    expect(subs()).toHaveLength(0);

    // The old request still hands it in, and the graders get what they always got.
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/capstone/submit`, { text: '  A short note.  ' })).status).toBe(200);
    await b.services.jobs.idle();
    const graded = sent('answer.grade').slice(-2);
    expect(graded.map((g) => g.input.items[0].production)).toEqual(['A short note.', 'A short note.']);
    expect(graded[0]!.input.items[0].item.type).toBe('free_response');
    expect(graded[0]!.input.items[0].item.prompt_md).toMatch(/\*\*What to hand in:\*\* [^\n]+$/);
    expect(graded[0]!.input.items[0].item.prompt_md).not.toContain('How it is handed in');
    expect(graded[0]!.input.items[0].tool_results).toEqual([]);
    expect(Object.keys(graded[0]!.input.items[0])).not.toContain('learner_run');
    expect((await level1(skill.id)).capstone).toMatchObject({ state: 'not_yet', result: { passed: false, points: 4, outOf: 8, text: 'A short note.', given: null, notRead: null } });
    expect(db().select().from(attempts).all().filter((a) => a.context === 'capstone')[0]!.response).toEqual({ type: 'free_response', text: 'A short note.' });
  });

  it('keeps a brief that was stored as text working when the level is later counted as one taught by pictures', async () => {
    const skill = await examPassed();
    await briefWritten(skill);
    taught(skill, { ...PICTURES, ...CODE });
    // The brief is what was written: something written. Nothing about it changes.
    const check = await level1(skill.id);
    expect(check.capstone).toMatchObject({ state: 'ready', brief: { handIn: { kind: 'text', waiting: [] } } });
    expect((await upload(skill.id, await png())).status).toBe(400);
    const refused = await handIn(skill.id, { type: 'capstone_pictures', image_ids: ['01HZZZZZZZZZZZZZZZZZZZZZZZ'], note: '' });
    expect(refused.status).toBe(400);
    expect((await refused.json()).error).toBe('This project is handed in as something written.');
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/capstone/submit`, { text: 'I checked a real discount in a shop, worked it through step by step, and explained why the method fits.' })).status).toBe(200);
    await b.services.jobs.idle();
    expect(await level1(skill.id)).toMatchObject({ capstone: { state: 'passed', result: { passed: true, given: null } }, achieved: true });
  });
});

describe('what the builder is offered, and what the checks refuse', () => {
  it('offers pictures only to a level taught by picture, and a program only to a level taught by writing code', async () => {
    const skill = await examPassed();
    await briefWritten(skill);
    expect(buildInput().capabilities.deliverable_kinds).toEqual(['text']);
    taught(skill, PICTURES);
    expect(buildInput().capabilities.deliverable_kinds).toEqual(['text', 'upload']);
    expect(buildInput().deliverable_catalog!.map((e) => e.kind)).toEqual(['upload']);
    taught(skill, CODE);
    const both = buildInput();
    expect(both.capabilities.deliverable_kinds).toEqual(['text', 'upload', 'code']);
    expect(both.deliverable_catalog!.map((e) => e.kind)).toEqual(['upload', 'code']);
    // No lesson's code is on record for this level, so every language the code runner has is on offer.
    expect(both.deliverable_catalog![1]!.fields.language).toContain('python, javascript, typescript, html');
    // A level taught only by SQL gets no program: a query needs tables, and a brief has none.
    taught(skill, { n1: ['free_recall'], n2: ['short_answer'], n3: ['sql', 'free_recall'] });
    expect(buildInput().capabilities.deliverable_kinds).toEqual(['text']);
    // The level exam is told what it always was, whatever the level is taught with.
    taught(skill, { ...PICTURES, ...CODE });
    const examId = db().select().from(exams).all().find((e) => e.mode === 'level_exam')!.id;
    expect(examBuildTask.buildInput(db(), { profileId: b.profileId, ref: { kind: 'exam', id: examId } }).capabilities.deliverable_kinds).toEqual(['text']);
  });

  it('offers a program only in a language the level’s lessons asked for code in', async () => {
    const skill = await examPassed();
    await briefWritten(skill);
    taught(skill, CODE);
    // A lesson of this level that asked for JavaScript.
    const lesson = db().select().from(contentVersions).all().find((v) => v.kind === 'lesson' && v.status === 'published')!;
    const body = lesson.body as { exercises: Record<string, unknown>[] };
    db().update(contentVersions).set({ body: { ...body, exercises: [...body.exercises, { id: 'zz9', type: 'code', language: 'javascript', prompt_md: 'Write a function that adds two numbers.' }] } }).where(eq(contentVersions.id, lesson.id)).run();
    const offered = buildInput();
    expect(offered.deliverable_catalog![0]!.fields.language).toMatch(/^One of: javascript\./);
    expect(offered.deliverable_catalog![0]!.example.language).toBe('javascript');
    const out = demoExam(offered) as { capstone: { deliverable: { language: string } } };
    expect(out.capstone.deliverable.language).toBe('javascript');
    const check = (o: unknown) => examBuildTask.postValidate!(db(), { profileId: b.profileId, ref: { kind: 'exam', id: projectExam().id } }, o as never);
    expect(check(out)).toEqual([]);
    out.capstone.deliverable.language = 'python';
    expect(check(out).join('\n')).toMatch(/"python" is not a language this level's lessons use/);
  });

  it('refuses a brief whose deliverable is not on offer, and does not publish it', async () => {
    const skill = await examPassed();
    const check = (o: unknown) => examBuildTask.postValidate!(db(), { profileId: b.profileId, ref: { kind: 'exam', id: projectExam().id } }, o as never);
    const withKind = (kind: string, fields: Record<string, unknown> = {}) => {
      const out = demoExam({ mode: 'capstone', level: { id: 'L1' }, nodes: [{ id: 'n1' }], capstone_spec: { title: 'A project' } }) as { capstone: { deliverable: Record<string, unknown> } };
      out.capstone.deliverable = { ...out.capstone.deliverable, kind, ...fields };
      return out;
    };
    await briefWritten(skill);
    // A plain level: nothing but text, and the message is the one it always was.
    expect(check(withKind('recording'))).toEqual(['capstone.deliverable.kind: only text can be handed in and graded on this device']);
    expect(check(withKind('upload')).join('\n')).toMatch(/only text can be handed in.*pictures are for a level that is taught by drawing/);
    expect(check(withKind('code', { language: 'python' })).join('\n')).toMatch(/only text can be handed in.*a program is for a level that is taught by writing code/);
    // A level taught by pictures: pictures, and still no program, recording, performance or anything done away from the app.
    taught(skill, PICTURES);
    expect(check(withKind('code', { language: 'python' })).join('\n')).toMatch(/only text, upload can be handed in/);
    for (const kind of ['recording', 'performance', 'real_world']) expect(check(withKind(kind)).join('\n')).toMatch(/only text, upload can be handed in/);
    expect(check(withKind('text'))).toEqual([]);

    // Through the job: a builder that keeps asking for a recording gets nothing published.
    b.close();
    b = await makeBench({ fixtures: { 'exam.build': (input) => (input?.mode === 'capstone' ? withKind('recording') : demoExam(input)) } });
    b.services.db.update(engineConfig).set({ dailyCallCap: 5000 }).where(eq(engineConfig.id, 'default')).run();
    const again = await examPassed();
    expect((await briefWritten(again)).capstone).toMatchObject({ state: 'stopped', brief: null });
    expect(db().select().from(contentVersions).all().filter((v) => v.kind === 'capstone')).toHaveLength(0);
  });

  it('tells the reviewer how the brief is handed in and what code checked of that', async () => {
    const skill = await project(PICTURES);
    expect(brief().capstone.deliverable).toMatchObject({ kind: 'upload', language: null });
    const review = sent('content.verify').at(-1)!.input;
    expect(review).toMatchObject({ content_kind: 'capstone', mode: 'review' });
    expect(review.content.capstone.deliverable.in_words_md).toBe(brief().capstone.deliverable.in_words_md);
    expect(review.tool_results.hand_in).toEqual({ kind: 'upload', pictures: `1 to ${PROJECT_MAX_PICTURES}`, note_max_characters: 1000, in_words_characters: `${PROJECT_WORDS_MIN} to 6000` });
    expect(review.tool_results.deliverable).toContain('An image grader judges all the pictures together');
    expect(review.tool_results.not_checked_by_code.join(' ')).toContain('could not be answered well without doing the work');
    // The same for a program, read back from the task itself.
    taught(skill, CODE);
    const version = db().select().from(contentVersions).where(eq(contentVersions.id, projectExam().currentVersionId!)).get()!;
    const asCode = structuredClone(version.body) as CapstoneBody;
    asCode.capstone.deliverable = { kind: 'code', description_md: 'One program.', language: 'python', pictures_show_md: null, in_words_md: null };
    db().update(contentVersions).set({ body: asCode }).where(eq(contentVersions.id, version.id)).run();
    const forCode = examReviewTask.buildInput(db(), { profileId: b.profileId, ref: { kind: 'content', id: version.id } });
    expect(forCode.tool_results).toMatchObject({ hand_in: { kind: 'code', language: 'python', max_characters: PROJECT_CODE_MAX } });
    expect(JSON.stringify(forCode.tool_results)).toContain('never runs it');
  });
});

describe('a project handed in as pictures', () => {
  it('says plainly how it is handed in, takes several pictures, and has them judged together in two calls', async () => {
    const skill = await project(PICTURES);
    let check = await level1(skill.id);
    expect(check.capstone.brief!.handIn).toMatchObject({ kind: 'upload', language: null, waiting: [], picturesProblem: null });
    expect(check.capstone.brief!.handIn.picturesShow_md).toContain('every label readable');
    expect(check.capstone.brief!.handIn.inWords_md).toContain('describe your chart or diagram in words');

    // Three pictures, one after the other: each is kept, none replaces another.
    const one = await added(skill.id, 300, 220);
    const two = await added(skill.id, 640, 480);
    const three = await added(skill.id, 250, 400);
    expect(pictures().map((p) => [p.scope, p.itemId, p.attemptId, p.lessonId, p.kind, p.source])).toEqual(Array(3).fill([projectScope(projectExam().id), 'capstone', null, null, 'upload', 'upload']));
    // A reload shows them again: they are on the server already.
    check = await level1(skill.id);
    expect(check.capstone.brief!.handIn.waiting.map((p) => p.id)).toEqual([one.id, two.id, three.id]);
    // Nothing is graded and nothing is sent anywhere by uploading.
    expect(calls('answer.grade_image')).toBe(0);

    const grader = calls('answer.grade');
    const res = await handIn(skill.id, { type: 'capstone_pictures', image_ids: [two.id, one.id, three.id], note: '  Three views of my bar chart.  ' });
    expect(res.status).toBe(200);
    expect((await res.json())[0].capstone.state).toBe('grading');
    // The job holds the two calls it is about to make.
    expect(gradeJobs().map((j) => j.reservedCalls)).toEqual([2]);
    await b.services.jobs.idle();

    // One hand-in, read twice: two calls to the image grader, each with all three pictures in the learner's order.
    const readings = sent('answer.grade_image');
    expect(readings).toHaveLength(2);
    expect(calls('answer.grade')).toBe(grader);
    for (const reading of readings) {
      expect(reading.images.map((i) => i.mediaId)).toEqual([two.id, one.id, three.id]);
      const item = reading.input.items[0];
      expect(item.images.map((i: { media_id: string; position: number }) => [i.media_id, i.position])).toEqual([[two.id, 1], [one.id, 2], [three.id, 3]]);
      expect(item.image).toEqual({ media_id: two.id, mime: 'image/png', width: 640, height: 480, made_with: 'upload' });
      expect(item.item.type).toBe('upload_critique');
      expect(item.item.prompt_md).toContain('**How it is handed in:** as pictures of the work');
      expect(item.item.prompt_md).toContain('**What the pictures must show:**');
      expect(item.item.rubric.map((r: { id: string }) => r.id)).toEqual(['k1', 'k2', 'k3']);
      // The app's own line and the learner's note travel apart, so the note can never pass for the app's words.
      expect(item.production).toBe('[3 pictures handed in.]');
      expect(item.learner_note).toBe('Three views of my bar chart.');
      expect(item.tool_results[0]).toMatchObject({ tool: 'upload', pictures: 3 });
      expect(item.tool_results[0].note).toContain('as one hand-in');
    }
    expect(readings.map((r) => r.input.items[0].sid.slice(-2))).toEqual(['.1', '.2']);
    expect(gradeJobs().map((j) => j.status)).toEqual(['succeeded']);

    // One receipt, on the project. The pictures now belong to the hand-in, and the result shows them back with no score to it.
    expect(projectReceipts()).toHaveLength(1);
    expect(projectReceipts()[0]).toMatchObject({ kind: 'exam', grade: 'recalled', production: "[3 pictures handed in.]\n\nThe learner's note: Three views of my bar chart." });
    const attemptId = subs()[0]!.submissionRef;
    expect(pictures().map((p) => p.attemptId)).toEqual([attemptId, attemptId, attemptId]);
    check = await level1(skill.id);
    expect(check).toMatchObject({ achieved: true, capstone: { state: 'passed', result: { passed: true, text: '', notRead: null, given: { type: 'pictures', note: 'Three views of my bar chart.' } } } });
    const given = check.capstone.result!.given!;
    expect(given.type === 'pictures' && given.pictures.map((p) => p.id)).toEqual([two.id, one.id, three.id]);
    expect(check.capstone.result!.criteria.map((c) => c.status)).toEqual(['met', 'met', 'met']);
    // Each is served to its own profile, as every picture is.
    expect((await b.call(`/api/media/${one.id}`)).status).toBe(200);
    // A passed project takes nothing more.
    expect((await upload(skill.id, await png())).status).toBe(400);
    expect((await handIn(skill.id, { type: 'capstone_pictures', image_ids: [one.id], note: '' })).status).toBe(409);
  });

  it('checks and strips each picture as a lesson’s upload is, and holds to four of them', async () => {
    const skill = await project(PICTURES);
    // Not a picture, and a picture dressed as another kind: refused with the lesson's own words, and nothing is kept.
    const notOne = await upload(skill.id, new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'));
    expect(notOne.status).toBe(415);
    expect(await notOne.json()).toMatchObject({ code: 'svg', error: 'SVG files can’t be uploaded.' });
    expect((await upload(skill.id, new Uint8Array())).status).toBe(422);
    expect(pictures()).toHaveLength(0);
    // What is kept is written out again from the pixels: a photo's own details do not survive.
    const photo = await sharp({ create: { width: 320, height: 240, channels: 3, background: '#aa7744' } }).withExif({ IFD0: { Copyright: 'SECRET-OWNER', ImageDescription: 'SECRET-PLACE' } }).jpeg().toBuffer();
    expect(photo.toString('latin1')).toContain('SECRET-PLACE');
    const kept: MediaUploadDto = await (await upload(skill.id, photo)).json();
    expect(kept).toMatchObject({ mime: 'image/jpeg', width: 320, height: 240 });
    const served = Buffer.from(await (await b.call(`/api/media/${kept.id}`)).arrayBuffer());
    expect(served.toString('latin1')).not.toContain('SECRET');

    // A picture as large as a phone takes them, well over the 1 MiB an ordinary request may be, is taken like any other.
    const noise = Buffer.alloc(1100 * 1100 * 3);
    for (let i = 0; i < noise.length; i++) noise[i] = (i * 2654435761) >>> 24;
    const large = await sharp(noise, { raw: { width: 1100, height: 1100, channels: 3 } }).png({ compressionLevel: 0 }).toBuffer();
    expect(large.byteLength).toBeGreaterThan(2 * 1024 * 1024);
    const big = await upload(skill.id, large);
    expect(big.status).toBe(201);
    expect(await big.json()).toMatchObject({ width: 1100, height: 1100 });
    // The same holds for the other places a picture is sent to: the size is not what refuses these.
    for (const path of ['/api/exams/none/uploads?item=x', '/api/reviews/none/uploads?item=x', `/api/transfer/${skill.id}/n1/uploads?item=x`]) {
      expect((await b.call(path, { method: 'POST', body: large as unknown as RequestInit['body'] })).status, path).not.toBe(413);
    }
    // An ordinary request is still held to 1 MiB.
    expect((await b.call(`/api/skills/${skill.id}/levels/L1/capstone/submit`, { method: 'POST', body: JSON.stringify({ text: 'x'.repeat(1024 * 1024 + 10) }) })).status).toBe(413);

    for (let i = 2; i < PROJECT_MAX_PICTURES; i++) await added(skill.id);
    // The fifth is refused, in words that say what to do, and is not stored.
    const fifth = await upload(skill.id, await png());
    expect(fifth.status).toBe(409);
    expect((await fifth.json()).error).toBe('A project takes up to 4 pictures. Take one away before you add another.');
    expect(pictures()).toHaveLength(PROJECT_MAX_PICTURES);
    // One taken back makes room for another.
    expect((await b.call(`/api/media/${kept.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(existsSync(fileOf(kept.id))).toBe(false);
    const fresh = await added(skill.id);
    const ids = pictures().map((p) => p.id);
    expect(ids).toHaveLength(PROJECT_MAX_PICTURES);

    // A hand-in needs at least one picture and at most four, each named once.
    for (const bad of [[], [...ids, fresh.id], [fresh.id, fresh.id]]) {
      const refused = await handIn(skill.id, { type: 'capstone_pictures', image_ids: bad, note: '' });
      expect(refused.status).toBe(400);
      expect((await refused.json()).error).toBe('Add one to 4 pictures first. The note can be up to 1,000 characters.');
    }
    expect((await handIn(skill.id, { type: 'capstone_pictures', image_ids: [fresh.id], note: 'x'.repeat(1001) })).status).toBe(400);
    // A picture too small to make out is said so now, while something can still be done about it.
    const tiny: MediaUploadDto = await (await b.call(`/api/media/${ids[0]}`, { method: 'DELETE' }).then(async () => upload(skill.id, await png(20, 20)))).json();
    const unreadable = await handIn(skill.id, { type: 'capstone_pictures', image_ids: [tiny.id], note: '' });
    expect(unreadable.status).toBe(409);
    expect((await unreadable.json()).error).toBe(PROJECT_NOT_READ.tooSmall(20, 20));
    expect(subs()).toHaveLength(0);
    expect(calls('answer.grade_image')).toBe(0);
  });

  it('after a “not yet”, is handed in again, and the new hand-in replaces the first one’s pictures', async () => {
    const skill = await project(PICTURES);
    // The sample grader goes by size: a small picture makes the hand-in partly there, which is half the points.
    const small = await added(skill.id, 120, 120);
    const large = await added(skill.id, 400, 300);
    expect((await handIn(skill.id, { type: 'capstone_pictures', image_ids: [small.id, large.id], note: 'First try.' })).status).toBe(200);
    // While it is being read, nothing more is taken.
    expect((await upload(skill.id, await png())).status).toBe(400);
    expect((await handIn(skill.id, { type: 'capstone_pictures', image_ids: [large.id], note: '' })).status).toBe(409);
    await b.services.jobs.idle();
    let check = await level1(skill.id);
    expect(check).toMatchObject({ achieved: false, capstone: { state: 'not_yet', result: { passed: false, notRead: null, given: { type: 'pictures', note: 'First try.' } } } });
    expect(check.capstone.result!.criteria.map((c) => c.status)).toEqual(['met', 'missed', 'missed']);
    const first = subs()[0]!.submissionRef;
    expect(pictures().map((p) => [p.id, p.attemptId])).toEqual([[small.id, first], [large.id, first]]);
    // A picture that is part of a hand-in can't be taken back; it stays until a new hand-in replaces it.
    expect((await b.call(`/api/media/${small.id}`, { method: 'DELETE' })).status).toBe(409);

    // Again: the large picture is kept, the small one is left out, and two new ones are added, one of which is then left out too.
    const better = await added(skill.id, 500, 500);
    const spare = await added(skill.id, 300, 300);
    expect((await level1(skill.id)).capstone.brief!.handIn.waiting.map((p) => p.id)).toEqual([better.id, spare.id]);
    const smallFile = fileOf(small.id);
    const spareFile = fileOf(spare.id);
    expect((await handIn(skill.id, { type: 'capstone_pictures', image_ids: [large.id, better.id], note: 'Second try.' })).status).toBe(200);
    await b.services.jobs.idle();
    const second = subs()[1]!.submissionRef;
    // The first hand-in's small picture and the spare are gone, files and rows; the two handed in belong to the new hand-in.
    expect(pictures().map((p) => [p.id, p.attemptId])).toEqual([[large.id, second], [better.id, second]]);
    expect(existsSync(smallFile)).toBe(false);
    expect(existsSync(spareFile)).toBe(false);
    expect(existsSync(fileOf(large.id))).toBe(true);
    expect((await b.call(`/api/media/${small.id}`)).status).toBe(404);
    check = await level1(skill.id);
    expect(check).toMatchObject({ achieved: true, capstone: { state: 'passed', result: { passed: true, given: { type: 'pictures', note: 'Second try.' } } } });
    const given = check.capstone.result!.given!;
    expect(given.type === 'pictures' && given.pictures.map((p) => p.id)).toEqual([large.id, better.id]);
    expect(subs().map((x) => [x.status, x.passed])).toEqual([['graded', false], ['graded', true]]);
    expect(projectReceipts()).toHaveLength(2);
    // Four readings in all: two for each hand-in. The second saw only its own two pictures.
    expect(sent('answer.grade_image').map((r) => r.images.map((i) => i.mediaId))).toEqual([[small.id, large.id], [small.id, large.id], [large.id, better.id], [large.id, better.id]]);
  });

  it('says “not read”, with the reason and nothing counted, for a hand-in the grader could not make out, and lets it be handed in again', async () => {
    b.close();
    // An image grader that cannot make the pictures out.
    const blind: MockFixture = (input) => ({
      results: (input?.items ?? []).map((it: { sid: string }) => ({
        sid: it.sid, grade: 'ungradable', criteria: [], error_class: null, misconceptions: [], rubric_notes: '', probe_gap: [], feedback_line: '',
        ungradable_reason: 'The photos are too dark to see the chart. Take them again in better light. It does not count against you.',
        measurement_caveat: null, unverified_by_execution: false, appeal_outcome: null, agrees_with_tutor: null,
      })),
      warnings: [],
    });
    b = await makeBench({ fixtures: { 'answer.grade_image': blind } });
    b.services.db.update(engineConfig).set({ dailyCallCap: 5000 }).where(eq(engineConfig.id, 'default')).run();
    const skill = await project(PICTURES);
    const dark = await added(skill.id);
    expect((await handIn(skill.id, { type: 'capstone_pictures', image_ids: [dark.id], note: '' })).status).toBe(200);
    await b.services.jobs.idle();
    // An unreadable first reading stands, so no second one is asked for.
    expect(calls('answer.grade_image')).toBe(1);
    expect(subs().map((x) => [x.status, x.passed])).toEqual([['graded', null]]);
    const check = await level1(skill.id);
    expect(check.capstone).toMatchObject({ state: 'not_yet', result: { passed: null, points: 0, notRead: 'The photos are too dark to see the chart. Take them again in better light. It does not count against you.' } });
    expect(check.achieved).toBe(false);
    // It can be handed in again at once, with the same picture or another.
    expect((await handIn(skill.id, { type: 'capstone_pictures', image_ids: [dark.id], note: 'Again.' })).status).toBe(200);
    await b.services.jobs.idle();
    expect(subs()).toHaveLength(2);
  });

  it('records a hand-in whose picture file has gone as not read, with no call made', async () => {
    const skill = await project(PICTURES);
    const picture = await added(skill.id);
    // Held back from grading, so the file can go missing between the hand-in and the reading.
    b.services.engine.pausedUntil = Date.now() + 3_600_000;
    expect((await handIn(skill.id, { type: 'capstone_pictures', image_ids: [picture.id], note: '' })).status).toBe(200);
    await b.services.jobs.idle();
    expect(gradeJobs().map((j) => j.status)).toEqual(['paused']);
    rmSync(fileOf(picture.id));
    b.services.engine.pausedUntil = null;
    b.services.jobs.resumePaused();
    await b.services.jobs.idle();
    expect(calls('answer.grade_image')).toBe(0);
    expect(projectReceipts().map((r) => [r.grade, r.graderIdentity, r.ungradableReason])).toEqual([['ungradable', 'code', PROJECT_NOT_READ.unreadable]]);
    expect((await level1(skill.id)).capstone).toMatchObject({ state: 'not_yet', result: { passed: null, notRead: PROJECT_NOT_READ.unreadable } });
  });
});

describe('pictures left behind', () => {
  it('clears, at start-up, the pictures of a hand-in that a later hand-in replaced, and no others', async () => {
    const skill = await project(PICTURES);
    const old = await added(skill.id, 120, 120);
    expect((await handIn(skill.id, { type: 'capstone_pictures', image_ids: [old.id], note: '' })).status).toBe(200);
    await b.services.jobs.idle();
    const first = subs()[0]!.submissionRef;
    const next = await added(skill.id);
    const oldRow = pictures().find((p) => p.id === old.id)!;
    expect((await handIn(skill.id, { type: 'capstone_pictures', image_ids: [next.id], note: '' })).status).toBe(200);
    await b.services.jobs.idle();
    expect(pictures().map((p) => p.id)).toEqual([next.id]);
    // As if the app had stopped between storing the second hand-in and clearing what it replaced: the first one's picture is still on record.
    db().insert(mediaAssets).values(oldRow).run();
    expect(oldRow.attemptId).toBe(first);
    // Not this sweep's to touch: a picture still waiting to be handed in, an exam answer's picture, and a lesson answer's.
    db().insert(mediaAssets).values({ ...oldRow, id: '01HZZZZZZZZZZZZZZZZZZZZZZ4', attemptId: null }).run();
    db().insert(mediaAssets).values({ ...oldRow, id: '01HZZZZZZZZZZZZZZZZZZZZZZ6', scope: 'exam:some-sitting', attemptId: 'an-exam-answer' }).run();
    db().insert(mediaAssets).values({ ...oldRow, id: '01HZZZZZZZZZZZZZZZZZZZZZZ5', scope: null, lessonId: 'a-lesson', attemptId: 'a-lesson-answer' }).run();
    expect(sweepProjectPictures(b.services)).toBe(1);
    expect(pictures().map((p) => p.id).sort()).toEqual(['01HZZZZZZZZZZZZZZZZZZZZZZ4', '01HZZZZZZZZZZZZZZZZZZZZZZ5', '01HZZZZZZZZZZZZZZZZZZZZZZ6', next.id].sort());
    expect(sweepProjectPictures(b.services)).toBe(0);
  });
});

describe('the way through for a learner who cannot make or photograph the work', () => {
  it('takes the same project described in words, judged by the same rubric and pass mark by two text graders', async () => {
    const skill = await project(PICTURES);
    // Too short to stand in for pictures.
    const short = await handIn(skill.id, { type: 'capstone_words', text: 'I drew a bar chart with three labeled bars.' });
    expect(short.status).toBe(400);
    expect((await short.json()).error).toContain(`at least ${PROJECT_WORDS_MIN} characters`);
    expect((await handIn(skill.id, { type: 'capstone_words', text: ' '.repeat(400) })).status).toBe(400);
    // A written project's own shape is not the way through: the description says what it is.
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/capstone/submit`, { text: DESCRIBED })).status).toBe(400);

    const images = calls('answer.grade_image');
    const grader = calls('answer.grade');
    expect((await handIn(skill.id, { type: 'capstone_words', text: DESCRIBED })).status).toBe(200);
    expect(gradeJobs().map((j) => j.reservedCalls)).toEqual([2]);
    await b.services.jobs.idle();
    expect(calls('answer.grade') - grader).toBe(2);
    expect(calls('answer.grade_image')).toBe(images);
    const item = sent('answer.grade').at(-1)!.input.items[0];
    // The graders know it stands in for pictures, are given what was asked instead, and are held to the same rubric.
    expect(item.item.type).toBe('free_response');
    expect(item.item.prompt_md).toContain('The learner could not hand in pictures and was asked this instead: If you cannot draw or photograph it, describe your chart or diagram in words instead');
    expect(item.item.prompt_md).toContain(IN_WORDS_RULE);
    expect(item.item.rubric).toEqual(brief().exercises[0]!.rubric);
    expect(item.production).toBe(DESCRIBED);
    expect(await level1(skill.id)).toMatchObject({ achieved: true, capstone: { state: 'passed', result: { passed: true, text: DESCRIBED, given: { type: 'words', text: DESCRIBED } } } });
    expect(pictures()).toHaveLength(0);
  });

  it('is not an easier way to pass: the same partial reading is a “not yet” in words as it is in pictures', async () => {
    b.close();
    // A text grader that finds the main point and nothing else, as the sample image grader does for a small picture.
    const strict: MockFixture = (input) => {
      const out = demoGrade(input) as { results: { grade: string; criteria: { criterion_id: string; status: string; points_awarded: number }[] }[] };
      const rubric: { id: string; points: number; core: boolean }[] = input.items[0].item.rubric;
      if (!String(input.items[0].item.prompt_md).includes('could not hand in pictures')) return out;
      out.results[0] = { ...out.results[0]!, grade: 'partial', criteria: rubric.map((c) => ({ criterion_id: c.id, status: c.core ? 'met' : 'missed', points_awarded: c.core ? c.points : 0, note: '' })) };
      return out;
    };
    b = await makeBench({ fixtures: { 'answer.grade': strict } });
    b.services.db.update(engineConfig).set({ dailyCallCap: 5000 }).where(eq(engineConfig.id, 'default')).run();
    const skill = await project(PICTURES);
    const small = await added(skill.id, 120, 120);
    expect((await handIn(skill.id, { type: 'capstone_pictures', image_ids: [small.id], note: '' })).status).toBe(200);
    await b.services.jobs.idle();
    const inPictures = subs()[0]!;
    expect((await handIn(skill.id, { type: 'capstone_words', text: DESCRIBED })).status).toBe(200);
    await b.services.jobs.idle();
    const inWords = subs()[1]!;
    expect([inPictures.score, inPictures.passed]).toEqual([0.5, false]);
    expect([inWords.score, inWords.passed]).toEqual([0.5, false]);
    // The description replaced the pictures, so they are gone.
    expect(pictures()).toHaveLength(0);
    expect(existsSync(fileOf(small.id))).toBe(false);
    expect((await level1(skill.id)).capstone).toMatchObject({ state: 'not_yet', result: { passed: false, given: { type: 'words' } } });
  });

  it('says before anything is uploaded when the engine in use cannot look at pictures, and still takes the description', async () => {
    const skill = await project(PICTURES);
    const picture = await added(skill.id);
    b.mock.supportsImages = false;
    expect((await level1(skill.id)).capstone.brief!.handIn.picturesProblem).toBe(PROJECT_NOT_READ.engine);
    const refused = await handIn(skill.id, { type: 'capstone_pictures', image_ids: [picture.id], note: '' });
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toBe(PROJECT_NOT_READ.engine);
    expect(subs()).toHaveLength(0);
    // The picture is still there for when the engine can look at it.
    expect(pictures().map((p) => p.attemptId)).toEqual([null]);
    expect((await handIn(skill.id, { type: 'capstone_words', text: DESCRIBED })).status).toBe(200);
    await b.services.jobs.idle();
    expect(calls('answer.grade_image')).toBe(0);
    expect((await level1(skill.id)).capstone.state).toBe('passed');
  });
});

describe('a project handed in as a program', () => {
  it('is read as written work by two graders, who are shown the learner’s own run as the learner’s, never as proof', async () => {
    const skill = await project(CODE);
    const check = await level1(skill.id);
    expect(brief().capstone.deliverable).toMatchObject({ kind: 'code', language: 'python', pictures_show_md: null, in_words_md: null });
    expect(check.capstone.brief!.handIn).toEqual({ kind: 'code', language: 'python', picturesShow_md: null, inWords_md: null, waiting: [], picturesProblem: null, setupSql: null, files: null, draft: null });
    // It takes no picture, and no program in another language.
    expect((await upload(skill.id, await png())).status).toBe(400);
    const wrong = await handIn(skill.id, { type: 'capstone_code', language: 'javascript', code: 'console.log(1)', run: null });
    expect(wrong.status).toBe(400);
    expect((await wrong.json()).error).toBe('This project is written in Python.');
    // Nothing, and too much, are refused.
    for (const code of ['', '   \n  ', 'x'.repeat(PROJECT_CODE_MAX + 1)]) {
      const refused = await handIn(skill.id, { type: 'capstone_code', language: 'python', code, run: null });
      expect(refused.status).toBe(400);
      expect((await refused.json()).error).toBe('Write your program in the editor first (up to 6,000 characters).');
    }
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/capstone/submit`, { text: PROGRAM })).status).toBe(400);

    const grader = calls('answer.grade');
    const requests = b.mock.requests.length;
    const run = { outcome: 'finished', stdout: `lowest 4\nhighest 9\naverage 6.67\n${'#'.repeat(5000)}`, stderr: '', error: null, truncated: false };
    expect((await handIn(skill.id, { type: 'capstone_code', language: 'python', code: PROGRAM, run })).status).toBe(200);
    expect(gradeJobs().map((j) => j.reservedCalls)).toEqual([2]);
    await b.services.jobs.idle();
    // Two readings by the text grader, and no other call of any kind: nothing here runs the program.
    expect(calls('answer.grade') - grader).toBe(2);
    expect(b.mock.requests.length - requests).toBe(2);
    expect(calls('answer.grade_image')).toBe(0);
    const item = sent('answer.grade').at(-1)!.input.items[0];
    expect(item.production).toBe(PROGRAM);
    expect(item.item.prompt_md).toContain('**How it is handed in:** as one program in Python, of up to 6,000 characters');
    expect(item.item.rubric.map((r: { id: string }) => r.id)).toEqual(['k1', 'k2', 'k3']);
    // The run is in a field of its own. `tool_results` is for what the app itself executed, and it executed nothing.
    expect(item.tool_results).toEqual([]);
    expect(item.learner_run).toMatchObject({ ran: true, outcome: 'finished', stopped_with: null, output_cut_short: true });
    // What the run printed is cut to what is kept, and marked as the learner's own.
    expect(item.learner_run.printed).toHaveLength(PROJECT_RUN_MAX);
    expect(item.learner_run.printed.startsWith('lowest 4\nhighest 9')).toBe(true);
    expect(item.learner_run.note).toContain("the learner's own run, not a check by the app, and it is not proof of anything");
    expect(item.learner_run.note).toContain("The app's server did not run this program");

    // The program is stored as text with the hand-in, and shown back with the result.
    const stored = db().select().from(attempts).all().find((a) => a.context === 'capstone')!.response as { code: string; run: { stdout: string; truncated: boolean } };
    expect(stored.code).toBe(PROGRAM);
    expect([stored.run.stdout.length, stored.run.truncated]).toEqual([PROJECT_RUN_MAX, true]);
    const after = await level1(skill.id);
    expect(after).toMatchObject({ achieved: true, capstone: { state: 'passed', result: { passed: true, text: '', given: { type: 'code', language: 'python', code: PROGRAM, run: { outcome: 'finished', truncated: true } } } } });
    expect(projectReceipts()[0]).toMatchObject({ production: PROGRAM, grade: 'recalled' });
  });

  it('needs no run: a program handed in when the code runner would not start is read all the same, and can be handed in again', async () => {
    const skill = await project(CODE);
    // Four words: the sample grader calls that partly there.
    expect((await handIn(skill.id, { type: 'capstone_code', language: 'python', code: 'x = 1\nprint(x)\n', run: null })).status).toBe(200);
    await b.services.jobs.idle();
    const item = sent('answer.grade').at(-1)!.input.items[0];
    expect(item.tool_results).toEqual([]);
    expect(item.learner_run).toMatchObject({ ran: false });
    expect(item.learner_run.note).toContain('Judge the program by reading it');
    expect((await level1(skill.id)).capstone).toMatchObject({ state: 'not_yet', result: { passed: false, given: { type: 'code', code: 'x = 1\nprint(x)\n', run: null } } });
    // A run that stopped with an error goes with the program as it is: it is the learner's to show.
    const run = { outcome: 'error', stdout: '', stderr: '', error: 'ZeroDivisionError: division by zero', truncated: false };
    expect((await handIn(skill.id, { type: 'capstone_code', language: 'python', code: PROGRAM, run })).status).toBe(200);
    await b.services.jobs.idle();
    expect(sent('answer.grade').at(-1)!.input.items[0].learner_run).toMatchObject({ ran: true, outcome: 'error', stopped_with: 'ZeroDivisionError: division by zero' });
    expect(await level1(skill.id)).toMatchObject({ achieved: true, capstone: { state: 'passed' } });
    expect(subs().map((x) => [x.status, x.passed])).toEqual([['graded', false], ['graded', true]]);
  });
});

describe('grading a project waits its turn', () => {
  it('holds the two calls it will make, waits for the daily limit with the hand-in saved, and is read when the limit lets it', async () => {
    const skill = await project(PICTURES);
    const picture = await added(skill.id);
    const lines = async (): Promise<string[]> => ((await (await b.call('/api/today')).json()) as TodayDto).exams.map((l) => `${l.subject}:${l.kind}`);
    expect(await lines()).toEqual(['project:ready']);
    // Today's allowance is used up.
    b.services.db.update(engineConfig).set({ dailyCallCap: 1 }).where(eq(engineConfig.id, 'default')).run();
    expect((await handIn(skill.id, { type: 'capstone_pictures', image_ids: [picture.id], note: '' })).status).toBe(200);
    await b.services.jobs.idle();
    expect(gradeJobs().map((j) => [j.status, j.reservedCalls])).toEqual([['paused', 2]]);
    expect(gradeJobs()[0]!.error).toContain('Daily cap');
    expect(calls('answer.grade_image')).toBe(0);
    // The hand-in is saved and the page can say why it waits. Today says it is being read.
    const waiting = await level1(skill.id);
    expect(waiting.capstone).toMatchObject({ state: 'grading', error: null, job: { status: 'paused' } });
    expect(waiting.capstone.job!.error).toContain('Daily cap');
    expect(await lines()).toEqual(['project:grading']);
    expect(pictures().map((p) => p.attemptId)).toEqual([subs()[0]!.submissionRef]);

    // One call short of the two it needs: it still waits, and sends nothing.
    const used = b.services.budget.usageToday().calls;
    b.services.db.update(engineConfig).set({ dailyCallCap: used + 1 }).where(eq(engineConfig.id, 'default')).run();
    b.services.jobs.resumePaused();
    await b.services.jobs.idle();
    expect(gradeJobs().map((j) => j.status)).toEqual(['paused']);
    expect(calls('answer.grade_image')).toBe(0);

    // Exactly the two it reserved are enough: its readings come out of its own reservation, and need nothing beyond it.
    b.services.db.update(engineConfig).set({ dailyCallCap: used + 2 }).where(eq(engineConfig.id, 'default')).run();
    b.services.jobs.resumePaused();
    await b.services.jobs.idle();
    expect(gradeJobs().map((j) => j.status)).toEqual(['succeeded']);
    expect(calls('answer.grade_image')).toBe(2);
    expect(b.services.budget.usageToday().calls).toBe(used + 2);
    b.services.db.update(engineConfig).set({ dailyCallCap: 5000 }).where(eq(engineConfig.id, 'default')).run();
    // Today: a result to see, then nothing once it has been seen and passed.
    expect(await lines()).toEqual(['project:result']);
    expect((await level1(skill.id)).capstone.state).toBe('passed');
    expect(await lines()).toEqual([]);
    // Asking for the grading again when there is nothing to grade is refused.
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/capstone/regrade`)).status).toBe(409);
  });

  it('takes one of two hand-ins sent at the same moment', async () => {
    const skill = await project(CODE);
    const both = await Promise.all([1, 2].map(() => handIn(skill.id, { type: 'capstone_code', language: 'python', code: PROGRAM, run: null })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    await b.services.jobs.idle();
    expect(subs()).toHaveLength(1);
    expect(projectReceipts()).toHaveLength(1);
  });
});

describe('whose pictures they are', () => {
  it('keeps a project and its pictures to the profile they belong to', async () => {
    const skill = await project(PICTURES);
    const mine = await added(skill.id);
    const other = await b.newProfile('Grace');
    // Another profile can't add to it, hand it in, see its picture or take it away.
    expect((await upload(skill.id, await png(), other)).status).toBe(404);
    expect((await handIn(skill.id, { type: 'capstone_pictures', image_ids: [mine.id], note: '' }, other)).status).toBe(404);
    expect((await handIn(skill.id, { type: 'capstone_words', text: DESCRIBED }, other)).status).toBe(404);
    expect((await b.call(`/api/media/${mine.id}`, { profile: other })).status).toBe(404);
    expect((await b.call(`/api/media/${mine.id}`, { method: 'DELETE', profile: other })).status).toBe(404);
    expect((await b.call(`/api/skills/${skill.id}/exams`, { profile: other })).status).toBe(404);
    expect(subs()).toHaveLength(0);
    expect(pictures().map((p) => [p.id, p.attemptId])).toEqual([[mine.id, null]]);

    // Nor can it be used in a project of the other profile's own, whatever id is sent.
    const theirs = pictures()[0]!;
    db().insert(mediaAssets).values({ ...theirs, id: '01HZZZZZZZZZZZZZZZZZZZZZZ9', profileId: other }).run();
    const stolen = await handIn(skill.id, { type: 'capstone_pictures', image_ids: ['01HZZZZZZZZZZZZZZZZZZZZZZ9'], note: '' });
    expect(stolen.status).toBe(400);
    expect((await stolen.json()).error).toBe('One of those pictures was not uploaded for this project. Add it again.');
    // A picture of the same profile that was uploaded for something else is not this project's either.
    db().insert(mediaAssets).values({ ...theirs, id: '01HZZZZZZZZZZZZZZZZZZZZZZ8', scope: 'exam:somewhere-else' }).run();
    expect((await handIn(skill.id, { type: 'capstone_pictures', image_ids: ['01HZZZZZZZZZZZZZZZZZZZZZZ8'], note: '' })).status).toBe(400);
    // And one that is already part of an answer that this hand-in does not replace.
    db().insert(mediaAssets).values({ ...theirs, id: '01HZZZZZZZZZZZZZZZZZZZZZZ7', attemptId: 'another-answer' }).run();
    expect((await handIn(skill.id, { type: 'capstone_pictures', image_ids: ['01HZZZZZZZZZZZZZZZZZZZZZZ7'], note: '' })).status).toBe(400);
    expect(subs()).toHaveLength(0);
    expect(calls('answer.grade_image')).toBe(0);
  });

  it('lists a hand-in’s pictures in the profile’s export as it lists every picture, and removes them with the profile', async () => {
    const skill = await project(PICTURES);
    const one = await added(skill.id);
    const two = await added(skill.id, 500, 400);
    expect((await handIn(skill.id, { type: 'capstone_pictures', image_ids: [one.id, two.id], note: 'Both sides.' })).status).toBe(200);
    await b.services.jobs.idle();
    const attemptId = subs()[0]!.submissionRef;
    const exported: ProfileExportDto = await (await b.call(`/api/profiles/${b.profileId}/export`)).json();
    const listed = exported.json.tables.media_assets!;
    expect(listed.map((r) => [r.id, r.kind, r.scope, r.attempt_id, r.item_id])).toEqual([
      [one.id, 'upload', projectScope(projectExam().id), attemptId, 'capstone'],
      [two.id, 'upload', projectScope(projectExam().id), attemptId, 'capstone'],
    ]);
    // Rows only, as for every picture: no file and no bytes. The hand-in itself, with its note, is there.
    expect(Object.keys(listed[0]!).sort()).toEqual(['attempt_id', 'bytes', 'created_at', 'expires_at', 'height', 'id', 'item_id', 'keep', 'kind', 'lesson_id', 'mime', 'profile_id', 'scope', 'sha256', 'skill_id', 'source', 'updated_at', 'width']);
    const handedIn = exported.json.tables.attempts!.find((r) => r.id === attemptId)!;
    expect(JSON.stringify(handedIn)).toContain('Both sides.');
    expect(JSON.stringify(handedIn)).toContain(one.id);
    expect(exported.json.tables.capstone_submissions).toHaveLength(1);

    const files = [fileOf(one.id), fileOf(two.id)];
    expect(files.every((f) => existsSync(f))).toBe(true);
    expect((await b.call(`/api/profiles/${b.profileId}`, { method: 'DELETE' })).status).toBe(200);
    expect(pictures()).toHaveLength(0);
    expect(files.some((f) => existsSync(f))).toBe(false);
  });
});
