// A level exam that asks a sound-input or a picture question, through the real routes: what the
// builder is offered, how such an exam is verified, sitting it in the form and through the written
// way, an answer that could not be measured, a pause and the end of the time in the middle of a
// sound answer, who grades what and what it costs, the daily limit, and where an upload is kept.
import { existsSync } from 'node:fs';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { demoExam, type MockFixture } from '@pace/ai';
import {
  EXAM_TYPES,
  examBuildTask,
  mediaFile,
  NO_CALIBRATION,
  NO_CONSENTS,
  PARABOLA_SVG,
  saveDevice,
  type AudioExercise,
  type DeviceRecord,
  type ExamBody,
  type ExamItem,
  type ExamSittingDto,
  type LevelCheckDto,
  type MediaExercise,
  type MediaUploadDto,
  type SkillDetailDto,
} from '@pace/core';
import { and, attempts, contentVersions, engineConfig, eq, examAttempts, exams, generationJobs, mediaAssets, nodes, receipts } from '@pace/db';
import { fakeAudioResponse } from '../../../packages/core/src/audio/fake';
import { mediaBotAnswer } from '../../../packages/core/src/testing';
import { closeExpiredSittings } from './exams';
import { FULL, makeBench, type Bench, type LooseResponse } from './examTesting';

const RUBRIC = [
  { id: 'c1', criterion: 'CRITERION the central idea', points: 2, core: true },
  { id: 'c2', criterion: 'CRITERION the reason', points: 1, core: false },
];
const shared = (id: string, nodeId: string, minutes: number) => ({
  id,
  node_id: nodeId,
  difficulty: 6,
  assets: [],
  accept: [],
  hints: [],
  explanation_md: `EXPLAINED ${id}`,
  distractor_feedback: [],
  misconception_tags: [],
  solicit_explanation: false,
  sources: [],
  est_minutes: minutes,
});

/**
 * An exam for the bench's four ideas, written as the builder would for a course taught by sound
 * and by picture: a rhythm to tap (with its written stand-in), a picture to mark, a drawing and
 * an upload. Every key is a word no question contains, so a leak is easy to see.
 */
const mediaExam: MockFixture = (input) => {
  if (input?.mode !== 'level_exam') return demoExam(input);
  const n = Number(input.sitting_no ?? 1);
  const component = input.exam_spec.components[0];
  const asked = ['x1', 'x2', 'x3', 'x4'];
  return {
    mode: 'level_exam',
    level_id: input.level.id,
    capstone: null,
    uncertain_items: [],
    warnings: [],
    level_exam: {
      learner_intro_md: 'A short check with sound and pictures.',
      components: [{ id: component.id, strand: component.strand, item_ids: asked, requires_capability: 'audio_playback' }],
      items: [
        { ...shared('x1', 'n1', 2), type: 'rhythm_tap', prompt_md: `Exam ${n}: tap this rhythm with the count.`, rubric: [], alternative_id: 'x1w', answer: { pattern: ['q', 'e', 'e', 'q'], tempo: 90, tolerance_ms: 90, count_in_beats: 4 } },
        { ...shared('x1w', 'n1', 3), type: 'free_recall', prompt_md: `Exam ${n}, STANDIN-PROMPT: how do two eighth notes fit against one beat?`, answer: { model_answer_md: 'KEY-STANDIN two eighths fill one beat' }, rubric: RUBRIC },
        {
          ...shared('x2', 'n2', 1),
          type: 'draw_canvas',
          prompt_md: `Exam ${n}: mark the lowest point of the curve.`,
          canvas: { height: 600, background_svg: PARABOLA_SVG, background_alt: 'A U-shaped curve on a pair of axes.' },
          answer: { kind: 'mark', targets: [{ id: 't1', label: 'TARGET-LABEL', shape: { kind: 'circle', cx: 500, cy: 450, r: 45 } }], model_answer_md: 'KEY-MARK the bottom of the U' },
          rubric: [{ id: 'c1', criterion: 'CRITERION names the turning point', points: 1, core: true }],
          alternative: { prompt_md: 'In words: where is the lowest point of the curve?' },
        },
        {
          ...shared('x3', 'n3', 3),
          type: 'draw_canvas',
          prompt_md: `Exam ${n}: draw a square and put a mark in each corner.`,
          canvas: { height: 600, background_svg: null, background_alt: null },
          answer: { kind: 'sketch', model_answer_md: 'KEY-SKETCH a closed shape with four equal sides' },
          rubric: RUBRIC,
          alternative: { prompt_md: 'In words: describe a square and where its corners are.' },
        },
        {
          ...shared('x4', 'n4', 4),
          type: 'upload_critique',
          prompt_md: `Exam ${n}: draw a bar chart of three counts on paper and upload a photo of it.`,
          deliverable: 'A photo of your bar chart',
          answer: { model_answer_md: 'KEY-UPLOAD three labeled bars' },
          rubric: RUBRIC,
          alternative: { prompt_md: 'In words: describe the bar chart you would draw.' },
        },
      ],
      coverage: (input.level.can_do as { id: string }[]).map((cd) => ({ can_do_id: cd.id, item_ids: asked })),
    },
  };
};

/** Nothing of this may reach the browser before the exam is graded: keys, rubrics, explanations, where the marks go, the stand-in before it is chosen. */
const SECRETS = ['KEY-', 'CRITERION', 'EXPLAINED', 'TARGET-LABEL', '"targets"', '"rubric"', 'model_answer_md', 'explanation_md', '"alternative_id"', '"grade"'];
const TAUGHT: Record<string, string[]> = { n1: ['rhythm_tap', 'free_recall'], n2: ['draw_canvas', 'short_answer'], n3: ['draw_canvas', 'free_recall'], n4: ['upload_critique', 'free_recall'] };
const WORDS = 'the shape is closed and each corner is where two sides meet';

let b: Bench;
beforeEach(async () => {
  b = await makeBench({ fixtures: { 'exam.build': mediaExam } });
  b.services.db.update(engineConfig).set({ dailyCallCap: 5000 }).where(eq(engineConfig.id, 'default')).run();
});
afterEach(() => b.close());

const db = () => b.services.db;
const calls = (taskId: string) => b.mock.requests.filter((r) => r.taskId === taskId).length;
const examRow = () => db().select().from(exams).all().find((e) => e.mode === 'level_exam')!;
const examBody = (): ExamBody => db().select().from(contentVersions).where(eq(contentVersions.id, examRow().currentVersionId!)).get()!.body as ExamBody;
const item = <T extends ExamItem = ExamItem>(id: string): T => examBody().exercises.find((e) => e.id === id) as T;
const row = (id: string) => db().select().from(examAttempts).where(eq(examAttempts.id, id)).get()!;
const examReceipts = () => db().select().from(receipts).all().filter((r) => r.kind === 'exam');
const examAnswers = () => db().select().from(attempts).all().filter((a) => a.context === 'exam');
const pictures = () => db().select().from(mediaAssets).all();
const gradeJobs = () => db().select().from(generationJobs).all().filter((j) => j.kind === 'exam.grade');
const level1 = async (skillId: string): Promise<LevelCheckDto> => (await (await b.call(`/api/skills/${skillId}/exams`)).json())[0];
const sitting = async (id: string): Promise<ExamSittingDto> => (await b.call(`/api/exams/${id}`)).json();
const png = (width = 300, height = 220): Promise<Buffer> => sharp({ create: { width, height, channels: 3, background: '#7799cc' } }).png().toBuffer();
const upload = (attemptId: string, itemId: string, bytes: Uint8Array, profile?: string): Promise<LooseResponse> => b.call(`/api/exams/${attemptId}/uploads?item=${itemId}`, { method: 'POST', body: bytes as unknown as RequestInit['body'], profile });

/** The bench's first level mastered, with its ideas taught by sound and by picture, as the course map would say. */
async function taughtInForm(): Promise<SkillDetailDto> {
  const skill = await b.mastered();
  for (const [key, types] of Object.entries(TAUGHT)) db().update(nodes).set({ exerciseTypes: types }).where(and(eq(nodes.skillId, skill.id), eq(nodes.nodeKey, key))).run();
  return skill;
}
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
async function ready(): Promise<{ skill: SkillDetailDto; dto: ExamSittingDto }> {
  const skill = await taughtInForm();
  expect((await written(skill)).exam.state).toBe('ready');
  return { skill, dto: await start(skill) };
}
/** Sends an answer and checks that nothing about any answer came back. */
async function send(dto: ExamSittingDto, body: Record<string, unknown>, status = 200): Promise<ExamSittingDto> {
  const res = await b.post(`/api/exams/${dto.id}/answer`, { itemId: dto.question!.exercise.id, ...body });
  expect(res.status, JSON.stringify(body).slice(0, 120)).toBe(status);
  const next = await res.json();
  if (status !== 200) return dto;
  for (const secret of SECRETS) expect(JSON.stringify(next), secret).not.toContain(secret);
  expect(next.result).toBeNull();
  return next;
}
/** The answer a learner who knows it gives the question on screen, in the question's own form. */
function inForm(dto: ExamSittingDto): Record<string, unknown> {
  const e = item(dto.question!.exercise.id);
  if (e.type === 'rhythm_tap') return { response: fakeAudioResponse(e as AudioExercise) };
  if (e.type === 'draw_canvas') return { response: mediaBotAnswer(e as MediaExercise) };
  return { response: { type: e.type, text: FULL } };
}
async function handIn(dto: ExamSittingDto): Promise<ExamSittingDto> {
  expect((await b.post(`/api/exams/${dto.id}/submit`)).status).toBe(200);
  await b.services.jobs.idle();
  return sitting(dto.id);
}

describe('what the exam builder is offered', () => {
  const device = (over: Partial<DeviceRecord['capabilities']> = {}): DeviceRecord => ({
    capabilities: { mic: 'granted', audio_out: true, audio_worklet: true, midi: 'no_devices', midi_inputs: [], browser: 'chromium', stt: { web_speech_local: [], web_speech_cloud: false }, tts: { local: {}, remote: {} }, pronunciation_tier: 1, webgpu: false, reported_output_ms: null, ...over },
    calibration: NO_CALIBRATION,
    consents: NO_CONSENTS,
  });
  const input = () => examBuildTask.buildInput(db(), { profileId: b.profileId, ref: { kind: 'exam', id: examRow().id } });

  it('offers a course with no sound or picture exercises exactly what it always was', async () => {
    const skill = await b.mastered();
    await written(skill);
    const sent = JSON.parse(b.mock.requests.filter((r) => r.taskId === 'exam.build').at(-1)!.inputJson);
    expect(sent.capabilities).toEqual({ exercise_types: [...EXAM_TYPES], deliverable_kinds: ['text'], performance: [], expression_language: expect.any(String) });
    expect(sent.exercise_catalog).toEqual([...EXAM_TYPES]);
    expect(Object.keys(sent)).not.toContain('media_catalog');
    // A device with every sensor changes nothing for such a course.
    saveDevice(db(), 'device-key-1', device({ midi: 'ready' }), b.services.now());
    expect(input().capabilities).toEqual(sent.capabilities);
    expect((await level1(skill.id)).exam.performance).toBeNull();
    // The reviewer of such an exam is told nothing about performance questions either.
    const review = JSON.parse(b.mock.requests.filter((r) => r.taskId === 'content.verify').at(-1)!.inputJson);
    expect(Object.keys(review.tool_results)).not.toContain('performance_items');
  });

  it('offers a sound question only for an idea taught that way and a device that could answer it, and a picture question for any device', async () => {
    const skill = await taughtInForm();
    await written(skill);
    // No device has reported yet: the picture questions are on offer, the sound question is not.
    expect(input().capabilities.performance).toEqual([
      { type: 'draw_canvas', requires_capability: 'drawing_canvas', node_ids: ['n2', 'n3'] },
      { type: 'upload_critique', requires_capability: 'upload_critique', node_ids: ['n4'] },
    ]);
    expect(input().media_catalog?.map((x) => x.type)).toEqual(['draw_canvas', 'upload_critique']);
    saveDevice(db(), 'device-key-1', device(), b.services.now());
    const offered = input();
    expect(offered.capabilities.performance[0]).toEqual({ type: 'rhythm_tap', requires_capability: 'audio_playback', node_ids: ['n1'] });
    expect(offered.capabilities.device).toMatchObject({ microphone: true, midi_keyboard: false });
    expect(offered.exercise_catalog).toEqual([...EXAM_TYPES, 'rhythm_tap', 'draw_canvas', 'upload_critique']);
  });
});

describe('an exam with sound and picture questions', () => {
  it('is checked by code, solved blind only where a solver can answer, reviewed, and offered with its sound and picture questions counted', async () => {
    const skill = await taughtInForm();
    const before = calls('content.verify');
    const check = await written(skill);
    // Four questions are asked. The stand-in is a fifth item, answered only in place of the first, so it adds no question and no time.
    expect(check.exam).toMatchObject({ state: 'ready', questions: 4, minutes: 10, timeAllowedMinutes: 15, performance: { sound: 1, picture: 3 } });
    expect(examBody().exercises.map((e) => [e.id, e.type])).toEqual([['x1', 'rhythm_tap'], ['x1w', 'free_recall'], ['x2', 'draw_canvas'], ['x3', 'draw_canvas'], ['x4', 'upload_critique']]);
    expect(calls('content.verify') - before).toBe(2);
    const [solve, review] = b.mock.requests.filter((r) => r.taskId === 'content.verify').slice(-2).map((r) => JSON.parse(r.inputJson));
    // A solver that answers in text can neither tap nor draw: only the written stand-in is solved blind, without its key.
    expect(solve.solve_items.map((x: { item_id: string }) => x.item_id)).toEqual(['x1w']);
    expect(JSON.stringify(solve.solve_items)).not.toContain('KEY-');
    // The reviewer sees everything, and is told what code checked about the performance questions.
    expect(review.content.level_exam.items).toHaveLength(5);
    expect(review.tool_results).toMatchObject({ performance_items: expect.stringContaining('Not solved blind'), sound_input: expect.any(String), picture_exercises: expect.any(String) });
    expect(review.key_comparison).toEqual([{ item_id: 'x1w', agreement: 'needs_judgment' }]);
  });

  it('does not publish an exam whose sound question has no written way through', async () => {
    b.close();
    const noStandIn: MockFixture = (input, req) => {
      const out = mediaExam(input, req) as { level_exam: { items: { id: string; alternative_id?: string | null }[] } };
      out.level_exam.items = out.level_exam.items.filter((e) => e.id !== 'x1w').map((e) => (e.id === 'x1' ? { ...e, alternative_id: null } : e));
      return out;
    };
    b = await makeBench({ fixtures: { 'exam.build': noStandIn } });
    const skill = await taughtInForm();
    const check = await written(skill);
    expect(check.exam.state).toBe('stopped');
    expect(db().select().from(contentVersions).where(eq(contentVersions.ownerId, examRow().id)).all()).toHaveLength(0);
  });

  it('is sat in the form: every answer is stored before anything is graded, nothing about an answer leaves the server, and each is graded by whoever should grade it', async () => {
    const { skill, dto: first } = await ready();
    let dto = first;
    expect(dto).toMatchObject({ total: 4, answered: 0, clock: { allowedMinutes: 15 }, question: { number: 1, standIn: false, canStandIn: true, exercise: { id: 'x1', type: 'rhythm_tap', audio: { kind: 'rhythm_tap', has_alternative: true } } }, notMeasured: null, draftPicture: null });
    for (const secret of [...SECRETS, 'STANDIN-PROMPT']) expect(JSON.stringify(dto), secret).not.toContain(secret);
    const before = { text: calls('answer.grade'), image: calls('answer.grade_image') };

    dto = await send(dto, inForm(dto));
    expect(dto.question).toMatchObject({ number: 2, canStandIn: false, exercise: { id: 'x2', media: { kind: 'draw', mode: 'mark', marks_wanted: 1 } } });
    dto = await send(dto, inForm(dto));
    expect(dto.question).toMatchObject({ number: 3, exercise: { id: 'x3', media: { kind: 'draw', mode: 'sketch' } } });
    dto = await send(dto, inForm(dto));
    expect(dto.question).toMatchObject({ number: 4, exercise: { id: 'x4', media: { kind: 'upload' } } });

    // A picture is taken only for the question on screen, and an answer may name only that picture.
    expect((await upload(dto.id, 'x3', await png())).status).toBe(400);
    const sent = await upload(dto.id, 'x4', await png());
    expect(sent.status).toBe(201);
    const picture: MediaUploadDto = await sent.json();
    expect(pictures().find((p) => p.id === picture.id)).toMatchObject({ kind: 'upload', scope: `exam:${dto.id}`, itemId: 'x4', lessonId: null, attemptId: null });
    await send(dto, { response: { type: 'upload_critique', image_id: '01HZXW3K8Q9V7T2M4N6P8R0S1T' } }, 400);
    dto = await send(dto, { response: { type: 'upload_critique', image_id: picture.id } });
    expect(dto).toMatchObject({ answered: 4, question: null, status: 'open' });

    // Stored, and not graded: no receipt, no grader call, and no image made of the drawing yet.
    expect(examAnswers().map((a) => a.itemId)).toEqual(['x1', 'x2', 'x3', 'x4']);
    expect(examReceipts()).toHaveLength(0);
    expect([calls('answer.grade'), calls('answer.grade_image')]).toEqual([before.text, before.image]);
    expect(pictures().find((p) => p.id === picture.id)!.attemptId).toBe(examAnswers()[3]!.id);

    dto = await handIn(dto);
    expect(dto).toMatchObject({ status: 'graded', error: null, result: { outcome: 'passed', overall: 1, deferredReason: null } });
    // What a device measured and a marked-up picture are graded by code; a drawing and an upload by the image grader, twice each.
    const graded = examReceipts();
    expect(graded.map((r) => [r.itemId, r.nodeKey, r.grade, r.graderIdentity === 'code']).sort()).toEqual([['x1', 'n1', 'recalled', true], ['x2', 'n2', 'recalled', true], ['x3', 'n3', 'recalled', false], ['x4', 'n4', 'recalled', false]]);
    expect([calls('answer.grade') - before.text, calls('answer.grade_image') - before.image]).toEqual([0, 4]);
    // The job held exactly the four calls it made, and counted each of them.
    expect(gradeJobs().map((j) => [j.status, j.reservedCalls, j.usedCalls])).toEqual([['succeeded', 4, 4]]);
    // The image made of the drawing is kept with its answer; the upload stays with the answer that named it.
    expect(pictures().map((p) => p.kind).sort()).toEqual(['drawing', 'upload']);

    // Now, and only now, the keys are shown, with each answer as it was given.
    const items = dto.result!.items;
    expect(items.map((i) => [i.number, i.grade, i.form, i.standIn])).toEqual([[1, 'recalled', 'sound', false], [2, 'recalled', 'picture', false], [3, 'recalled', 'picture', false], [4, 'recalled', 'picture', false]]);
    expect(items[0]).toMatchObject({ given: { type: 'rhythm_tap', input: 'tap' }, yourAnswer: '', explanation_md: 'EXPLAINED x1' });
    expect(items[1]).toMatchObject({ mediaReveal: { targets: [{ label: 'TARGET-LABEL' }] }, answer_md: 'KEY-MARK the bottom of the U', given: { type: 'draw_canvas' } });
    expect(items[3]).toMatchObject({ given: { type: 'upload_critique', image_id: picture.id }, media: { kind: 'upload' } });
    expect((await level1(skill.id)).exam).toMatchObject({ state: 'passed', performance: null });
  });

  it('takes the written question in place of the sound question, for good, and counts it in that question’s place', async () => {
    const { dto: first } = await ready();
    let dto = first;
    const before = { text: calls('answer.grade'), image: calls('answer.grade_image') };
    // Only the question on screen can be changed, and only by its own profile.
    expect((await b.post(`/api/exams/${dto.id}/stand-in`, { itemId: 'x3' })).status).toBe(409);
    expect((await b.post(`/api/exams/${dto.id}/stand-in`, { itemId: 'x1' }, await b.newProfile('Bo'))).status).toBe(404);
    const res = await b.post(`/api/exams/${dto.id}/stand-in`, { itemId: 'x1' });
    expect(res.status).toBe(200);
    dto = await res.json();
    expect(dto).toMatchObject({ total: 4, answered: 0, question: { number: 1, standIn: true, canStandIn: false, exercise: { id: 'x1w', type: 'free_recall' } } });
    expect(dto.question!.exercise.prompt_md).toContain('STANDIN-PROMPT');
    for (const secret of SECRETS) expect(JSON.stringify(dto), secret).not.toContain(secret);
    // Asking again changes nothing, and the sound question can no longer be answered.
    expect((await (await b.post(`/api/exams/${dto.id}/stand-in`, { itemId: 'x1' })).json()).question.exercise.id).toBe('x1w');
    expect(row(dto.id).standIns).toEqual(['x1']);
    expect((await b.post(`/api/exams/${dto.id}/answer`, { itemId: 'x1', response: fakeAudioResponse(item<AudioExercise>('x1')) })).status).toBe(409);
    await send(dto, { response: fakeAudioResponse(item<AudioExercise>('x1')) }, 400);

    dto = await send(dto, { response: { type: 'free_recall', text: FULL } });
    expect(dto.question).toMatchObject({ number: 2, exercise: { id: 'x2' } });
    expect(row(dto.id).answers).toMatchObject([{ itemId: 'x1', via: 'x1w', idk: false }]);
    // The picture questions are answered in words: the same rubric, read by the blind grader.
    for (const id of ['x2', 'x3', 'x4']) dto = await send(dto, { response: { type: item(id).type, ...(id === 'x4' ? { image_id: null } : { strokes: [] }), text: WORDS } });
    expect(examAnswers().map((a) => a.itemId)).toEqual(['x1w', 'x2', 'x3', 'x4']);

    dto = await handIn(dto);
    expect(dto).toMatchObject({ status: 'graded', result: { outcome: 'passed', overall: 1 } });
    // Four answers in words, two independent graders each, and no picture was looked at.
    expect([calls('answer.grade') - before.text, calls('answer.grade_image') - before.image]).toEqual([8, 0]);
    expect(gradeJobs().map((j) => j.reservedCalls)).toEqual([8]);
    expect(examReceipts().map((r) => [r.itemId, r.nodeKey, r.grade]).sort()).toEqual([['x1w', 'n1', 'recalled'], ['x2', 'n2', 'recalled'], ['x3', 'n3', 'recalled'], ['x4', 'n4', 'recalled']]);
    // The result says how each was answered, and shows the question that was answered.
    const items = dto.result!.items;
    expect(items.map((i) => [i.form, i.standIn])).toEqual([['written', true], ['written', false], ['written', false], ['written', false]]);
    expect(items[0]).toMatchObject({ yourAnswer: FULL, answer_md: 'KEY-STANDIN two eighths fill one beat', given: null });
    expect(items[0]!.prompt_md).toContain('STANDIN-PROMPT');
    expect(dto.result!.components[0]).toMatchObject({ questions: 4, graded: 4, recalled: 4, met: true });
  });

  it('is a plain fail when the written way is taken and not known: skipping the sensor is no easier way to pass', async () => {
    const { dto: first } = await ready();
    let dto: ExamSittingDto = await (await b.post(`/api/exams/${first.id}/stand-in`, { itemId: 'x1' })).json();
    while (dto.question) dto = await send(dto, { idk: true });
    dto = await handIn(dto);
    expect(dto).toMatchObject({ status: 'graded', result: { outcome: 'failed', overall: 0 } });
    expect(dto.result!.items.map((i) => i.grade)).toEqual(['lapsed', 'lapsed', 'lapsed', 'lapsed']);
    expect(calls('answer.grade_image')).toBe(0);
  });
});

describe('an answer that could not be measured', () => {
  /** A take from a device whose delay was never measured: code can't time it fairly, so it says nothing about the learner. */
  const unmeasured = () => fakeAudioResponse(item<AudioExercise>('x1'), { latencyMs: null });

  it('is not stored as an answer: the question stays open, it can be made again, and nothing says whether it was right', async () => {
    const { dto: first } = await ready();
    let dto = await send(first, { response: unmeasured() });
    expect(dto).toMatchObject({ answered: 0, question: { number: 1, exercise: { id: 'x1' }, canStandIn: true } });
    expect(dto.notMeasured).toEqual(expect.stringContaining('sound'));
    expect(dto.notMeasured).not.toMatch(/\b(right|wrong|correct|incorrect)\b/i);
    expect(examAnswers()).toHaveLength(0);
    expect(row(dto.id)).toMatchObject({ answers: [], draft: { itemId: 'x1', notMeasured: dto.notMeasured } });
    // The page's own save of the same take does not wipe what is known about it; a reload shows it again.
    expect((await b.post(`/api/exams/${dto.id}/draft`, { itemId: 'x1', response: unmeasured() })).status).toBe(200);
    expect((await sitting(dto.id)).notMeasured).toBe(dto.notMeasured);
    // An exam has no "later" and no skip.
    await send(dto, { response: { ...fakeAudioResponse(item<AudioExercise>('x1')), postponed: { need: 'timing:tap', reason: 'Not now.' } } }, 400);

    // Made again and measured, it is the answer, and there is no second try after that.
    dto = await send(dto, inForm(dto));
    expect(dto).toMatchObject({ answered: 1, notMeasured: null, question: { number: 2 } });
    expect((await b.post(`/api/exams/${dto.id}/answer`, { itemId: 'x1', response: fakeAudioResponse(item<AudioExercise>('x1')) })).status).toBe(409);
    expect(examAnswers().map((a) => a.itemId)).toEqual(['x1']);
    await send(dto, { response: { type: 'draw_canvas', strokes: [], skipped: true } }, 400);
  });

  it('left as it is, is recorded as not measured: never a miss, never against the idea, and the sitting is deferred rather than passed', async () => {
    const { skill, dto: first } = await ready();
    let dto = await send(first, { response: unmeasured() });
    // "Leave it and go on": what the sitting holds is handed in as it stands.
    expect((await b.post(`/api/exams/${dto.id}/answer`, { itemId: 'x2', saved: true })).status).toBe(409);
    dto = await send(dto, { saved: true });
    expect(dto).toMatchObject({ answered: 1, notMeasured: null, question: { number: 2 } });
    while (dto.question) dto = await send(dto, dto.question.exercise.id === 'x4' ? { response: { type: 'upload_critique', image_id: null, text: WORDS } } : inForm(dto));
    dto = await handIn(dto);
    expect(dto).toMatchObject({ status: 'graded', result: { outcome: 'deferred', overall: 1 } });
    expect(dto.result!.deferredReason).toContain('1 of your 4 answers could not be graded');
    expect(dto.result!.items.map((i) => i.grade)).toEqual(['ungradable', 'recalled', 'recalled', 'recalled']);
    expect(dto.result!.revisit).toEqual([]);
    expect(dto.result!.components[0]).toMatchObject({ questions: 4, graded: 3, recalled: 3 });
    expect(row(dto.id).passed).toBeNull();
    // The receipt says "not measured" and carries no rating; the idea is where it was.
    expect(examReceipts().find((r) => r.itemId === 'x1')).toMatchObject({ grade: 'ungradable', rating: null, graderIdentity: 'code' });
    expect(db().select().from(nodes).where(eq(nodes.skillId, skill.id)).all().filter((n) => n.nodeKey === 'n1')[0]!.state).toBe('mastered');
    // Not a pass: the project stays locked and a new exam can be written.
    expect(await level1(skill.id)).toMatchObject({ exam: { state: 'deferred' }, capstone: { state: 'locked' } });
  });

  it('tells the learner at once when a picture could not be judged as a picture, so it can be answered in words instead', async () => {
    const { dto: first } = await ready();
    let dto = await send(first, inForm(first));
    dto = await send(dto, inForm(dto));
    // The engine in use can't be shown pictures: said now, during the sitting, not after the hand-in.
    const adapter = b.services.getAdapter() as { supportsImages?: boolean };
    adapter.supportsImages = false;
    dto = await send(dto, inForm(dto));
    expect(dto).toMatchObject({ answered: 2, question: { number: 3, exercise: { id: 'x3' } } });
    expect(dto.notMeasured).toContain('cannot look at pictures');
    expect(dto.draft).toMatchObject({ itemId: 'x3', response: { type: 'draw_canvas' } });
    // A picture to mark is decided by code and was not held up; an answer in words goes through.
    dto = await send(dto, { response: { type: 'draw_canvas', strokes: [], text: WORDS } });
    expect(dto).toMatchObject({ answered: 3, notMeasured: null, question: { number: 4 } });
    adapter.supportsImages = true;
    // A picture too small to make out is caught the same way.
    const tiny: MediaUploadDto = await (await upload(dto.id, 'x4', await png(20, 20))).json();
    dto = await send(dto, { response: { type: 'upload_critique', image_id: tiny.id } });
    expect(dto).toMatchObject({ answered: 3, draftPicture: { id: tiny.id, width: 20 } });
    expect(dto.notMeasured).toContain('too small');
    const picture: MediaUploadDto = await (await upload(dto.id, 'x4', await png())).json();
    // The earlier picture was replaced, not kept beside the new one.
    expect(pictures().map((p) => p.id)).toEqual([picture.id]);
    dto = await send(dto, { response: { type: 'upload_critique', image_id: picture.id } });
    expect(dto).toMatchObject({ answered: 4, question: null });
    expect((await handIn(dto)).result).toMatchObject({ outcome: 'passed' });
  });
});

describe('a picture that was left as not measured', () => {
  it('stays not measured whatever a grader could say of it later', async () => {
    const { dto: first } = await ready();
    let dto = await send(first, inForm(first));
    dto = await send(dto, inForm(dto));
    // While the drawing is on screen the engine can't be shown pictures. The learner is told, and leaves it.
    const adapter = b.services.getAdapter() as { supportsImages?: boolean };
    adapter.supportsImages = false;
    dto = await send(dto, { response: { type: 'draw_canvas', strokes: [{ device: 'mouse', points: [[100, 100, 0, 0.5], [400, 100, 200, 0.5]] }] } });
    const reason = dto.notMeasured!;
    expect(reason).toContain('cannot look at pictures');
    dto = await send(dto, { saved: true });
    expect(row(dto.id).answers[2]).toMatchObject({ itemId: 'x3', notMeasured: reason });
    dto = await send(dto, { response: { type: 'upload_critique', image_id: null, text: WORDS } });
    // By the time it is graded the engine can look at pictures, and this one-stroke drawing would be judged a part answer.
    adapter.supportsImages = true;
    const images = calls('answer.grade_image');
    dto = await handIn(dto);
    // It was promised "never as a wrong answer": no grader is asked, and it is recorded with the reason the learner was given.
    expect(calls('answer.grade_image')).toBe(images);
    expect(dto.result!.items[2]).toMatchObject({ grade: 'ungradable', feedbackLine: reason });
    expect(examReceipts().find((r) => r.itemId === 'x3')).toMatchObject({ grade: 'ungradable', rating: null, graderIdentity: 'code' });
    expect(dto.result).toMatchObject({ outcome: 'deferred' });
    expect(gradeJobs().map((j) => j.reservedCalls)).toEqual([2]);
  });
});

describe('the clock, a pause and the hand-in with a sound answer under way', () => {
  const GRACE = 15_000;

  it('keeps a finished take through a pause, stops sending the question, and hands the take in when the time ends', async () => {
    const { dto: first } = await ready();
    const take = fakeAudioResponse(item<AudioExercise>('x1'));
    // A finished take is saved like typed words, before it is submitted.
    expect((await b.post(`/api/exams/${first.id}/draft`, { itemId: 'x1', response: take, pauses: 0 })).status).toBe(200);
    // The pause carries what the page holds at that instant; from then on the question and the take are not sent.
    const paused: ExamSittingDto = await (await b.post(`/api/exams/${first.id}/pause`, { itemId: 'x1', response: take })).json();
    expect(paused).toMatchObject({ status: 'open', question: null, draft: null, notMeasured: null, clock: { pause: { paused: true } } });
    expect(JSON.stringify(paused)).not.toContain('onsets_ms');
    for (const secret of SECRETS) expect(JSON.stringify(paused), secret).not.toContain(secret);
    // Nothing is taken while paused: no answer, no stand-in, no picture.
    expect((await b.post(`/api/exams/${first.id}/answer`, { itemId: 'x1', response: take })).status).toBe(409);
    expect((await b.post(`/api/exams/${first.id}/stand-in`, { itemId: 'x1' })).status).toBe(409);
    expect((await upload(first.id, 'x1', await png())).status).toBe(409);
    b.tick(120_000);
    const resumed: ExamSittingDto = await (await b.post(`/api/exams/${first.id}/resume`)).json();
    expect(resumed.clock!.remainingMs).toBe(first.clock!.remainingMs);
    // The take is still there, and can be handed in as it is: the server's own copy, not one the page sends again.
    expect(resumed).toMatchObject({ question: { number: 1, exercise: { id: 'x1' } }, draft: { itemId: 'x1', response: { type: 'rhythm_tap', onsets_ms: take.type === 'rhythm_tap' ? take.onsets_ms : [] } } });

    // The time runs out with nobody looking: the saved take is the answer, graded from what was measured.
    b.tick(resumed.clock!.remainingMs + GRACE + 1);
    expect(closeExpiredSittings(b.services)).toBe(1);
    expect(row(first.id)).toMatchObject({ status: 'grading', endedBy: 'time', draft: null });
    await b.services.jobs.idle();
    const dto = await sitting(first.id);
    expect(dto).toMatchObject({ status: 'graded', endedBy: 'time', result: { timedOut: true, unanswered: 3, outcome: 'failed' } });
    expect(dto.result!.items.map((i) => [i.grade, i.unanswered])).toEqual([['recalled', false], [null, true], [null, true], [null, true]]);
    expect(examReceipts().map((r) => [r.itemId, r.grade])).toEqual([['x1', 'recalled']]);
    expect(dto.result!.revisit).toEqual([]);
  });

  it('submits the saved take when asked, and hands in nothing for a take that was still being made when the time ended', async () => {
    const { dto: first } = await ready();
    const take = fakeAudioResponse(item<AudioExercise>('x1'));
    await b.post(`/api/exams/${first.id}/draft`, { itemId: 'x1', response: take });
    // "Submit the saved take": no evidence travels with the request.
    let dto = await send(first, { saved: true });
    expect(dto).toMatchObject({ answered: 1, question: { number: 2 } });
    expect(examAnswers()[0]).toMatchObject({ itemId: 'x1', response: { type: 'rhythm_tap' } });
    // A take in progress is never saved (the page saves a take only once it is finished), so at the end of the
    // time there is nothing of it to hand in: the question on screen was not answered, and that says nothing about its idea.
    b.tick(dto.clock!.remainingMs + GRACE + 1);
    const late = await b.post(`/api/exams/${dto.id}/timeup`, {});
    expect((await late.json()).status).toBe('grading');
    await b.services.jobs.idle();
    dto = await sitting(dto.id);
    expect(dto.result).toMatchObject({ timedOut: true, unanswered: 3 });
    expect(examReceipts().map((r) => r.itemId)).toEqual(['x1']);
  });

  it('hands in at the end of the time a take that could not be measured as not measured, never as a miss', async () => {
    const { dto: first } = await ready();
    // The take is on record as not measured, and the time ends before another is made.
    let dto = await send(first, { response: fakeAudioResponse(item<AudioExercise>('x1'), { latencyMs: null }) });
    expect(dto.notMeasured).not.toBeNull();
    b.tick(dto.clock!.remainingMs + 1);
    dto = await (await b.post(`/api/exams/${dto.id}/timeup`, {})).json();
    // Handed in. Nothing here needs a grader, so the grading may already be done.
    expect(['grading', 'graded']).toContain(dto.status);
    await b.services.jobs.idle();
    expect(row(dto.id).answers[0]).toMatchObject({ itemId: 'x1', notMeasured: expect.any(String) });
    dto = await sitting(dto.id);
    expect(dto.result!.items[0]).toMatchObject({ grade: 'ungradable', unanswered: false });
    // Not a miss: it is no evidence about the idea, and it is not on the list of what to go back over.
    expect(dto.result!.revisit).toEqual([]);
    expect(examReceipts().map((r) => [r.itemId, r.grade])).toEqual([['x1', 'ungradable']]);
  });

  it('takes what was drawn, and the picture that was chosen, as the answer when the time ends', async () => {
    const { skill, dto: first } = await ready();
    let dto = await send(first, inForm(first));
    dto = await send(dto, inForm(dto));
    // Two strokes are on the canvas and saved as the learner draws; the time-up request carries the newest.
    const drawn = mediaBotAnswer(item<MediaExercise>('x3'));
    expect((await b.post(`/api/exams/${dto.id}/draft`, { itemId: 'x3', response: drawn })).status).toBe(200);
    expect((await sitting(dto.id)).draft).toMatchObject({ itemId: 'x3', response: { type: 'draw_canvas' } });
    b.tick(dto.clock!.remainingMs + 1);
    dto = await (await b.post(`/api/exams/${dto.id}/timeup`, { itemId: 'x3', response: drawn })).json();
    await b.services.jobs.idle();
    dto = await sitting(dto.id);
    expect(dto.result!.items.map((i) => [i.grade, i.unanswered])).toEqual([['recalled', false], ['recalled', false], ['recalled', false], [null, true]]);
    expect(calls('answer.grade_image')).toBe(2);

    // A new exam (the last was not passed): this time the upload question is on screen with a picture chosen when the time ends.
    await written(skill);
    dto = await start(skill);
    for (let i = 0; i < 3; i++) dto = await send(dto, inForm(dto));
    const picture: MediaUploadDto = await (await upload(dto.id, 'x4', await png())).json();
    const other: MediaUploadDto = { ...picture, id: '01HZXW3K8Q9V7T2M4N6P8R0S1T' };
    // A draft may name only a picture uploaded for this question in this sitting.
    expect((await b.post(`/api/exams/${dto.id}/draft`, { itemId: 'x4', response: { type: 'upload_critique', image_id: other.id } })).status).toBe(400);
    expect((await b.post(`/api/exams/${dto.id}/draft`, { itemId: 'x4', response: { type: 'upload_critique', image_id: picture.id } })).status).toBe(200);
    expect((await sitting(dto.id)).draftPicture).toMatchObject({ id: picture.id });
    b.tick(dto.clock!.remainingMs + GRACE + 1);
    expect(closeExpiredSittings(b.services)).toBe(1);
    await b.services.jobs.idle();
    dto = await sitting(dto.id);
    expect(dto.result!.items[3]).toMatchObject({ grade: 'recalled', unanswered: false, given: { type: 'upload_critique', image_id: picture.id } });
    expect(pictures().find((p) => p.id === picture.id)!.attemptId).not.toBeNull();
  });
});

describe('the daily limit on AI calls', () => {
  const cap = (n: number) => b.services.db.update(engineConfig).set({ dailyCallCap: n }).where(eq(engineConfig.id, 'default')).run();

  it('counts a picture’s grading like any other call: with none left the sitting waits, saved, and is finished when calls come back', async () => {
    const { dto: first } = await ready();
    let dto = first;
    expect(dto.noImageCall).toBe(false);
    for (let i = 0; i < 2; i++) dto = await send(dto, inForm(dto));
    // The day's calls are used up. It is said before the learner draws, and only where a picture has to be looked at.
    cap(1);
    dto = await sitting(dto.id);
    expect(dto).toMatchObject({ question: { exercise: { id: 'x3' } }, noImageCall: true });
    dto = await send(dto, inForm(dto));
    dto = await send(dto, { response: { type: 'upload_critique', image_id: null, text: WORDS } });
    expect(dto.noImageCall).toBe(false);
    const before = { text: calls('answer.grade'), image: calls('answer.grade_image') };

    expect((await b.post(`/api/exams/${dto.id}/submit`)).status).toBe(200);
    await b.services.jobs.idle();
    // Handed in at once (that needs no AI). The grading is held: nothing was sent, no picture was looked at.
    expect(gradeJobs().map((j) => [j.status, j.reservedCalls])).toEqual([['paused', 4]]);
    expect(gradeJobs()[0]!.error).toContain('Daily cap');
    expect([calls('answer.grade'), calls('answer.grade_image')]).toEqual([before.text, before.image]);
    expect(await sitting(dto.id)).toMatchObject({ status: 'grading', error: null, job: { status: 'paused' }, result: null });
    expect(examAnswers()).toHaveLength(4);

    // With allowance again the same job finishes the sitting: the drawing by two image graders, the words by two blind graders.
    cap(5000);
    b.services.jobs.resumePaused();
    await b.services.jobs.idle();
    expect(gradeJobs().map((j) => j.status)).toEqual(['succeeded']);
    expect([calls('answer.grade') - before.text, calls('answer.grade_image') - before.image]).toEqual([2, 2]);
    expect(await sitting(dto.id)).toMatchObject({ status: 'graded', result: { outcome: 'passed' } });
  });

  it('picks up where it stopped when the calls run out part-way: what was graded is not graded twice', async () => {
    const { dto: first } = await ready();
    let dto = first;
    for (let i = 0; i < 3; i++) dto = await send(dto, inForm(dto));
    dto = await send(dto, { response: { type: 'upload_critique', image_id: (await (await upload(dto.id, 'x4', await png())).json()).id } });
    // Two calls are left today: enough for the drawing's two graders, not for the upload's.
    const used = b.services.budget.usageToday().calls;
    cap(used + 2);
    expect((await b.post(`/api/exams/${dto.id}/submit`)).status).toBe(200);
    await b.services.jobs.idle();
    expect(gradeJobs().map((j) => j.status)).toEqual(['paused']);
    cap(5000);
    b.services.jobs.resumePaused();
    await b.services.jobs.idle();
    expect(await sitting(dto.id)).toMatchObject({ status: 'graded', result: { outcome: 'passed' } });
    // Four picture calls in all, however the day's limit cut the work up, and one receipt for each answer.
    expect(calls('answer.grade_image')).toBe(4);
    expect(examReceipts().map((r) => r.itemId).sort()).toEqual(['x1', 'x2', 'x3', 'x4']);
  });
});

describe('the calls a sitting with sound and pictures holds for its grading', () => {
  const setCap = (calls: number) => db().update(engineConfig).set({ dailyCallCap: calls }).where(eq(engineConfig.id, 'default')).run();

  it('are exactly the calls it makes when a drawing goes to the image grader and a picture question is answered in words', async () => {
    const { dto: first } = await ready();
    const before = { text: calls('answer.grade'), image: calls('answer.grade_image') };
    let dto = first;
    // A sound take and a marked-up picture (code), a drawing (the image grader, twice), and the upload question answered in words (two text graders).
    for (let i = 0; i < 3; i++) dto = await send(dto, inForm(dto));
    dto = await send(dto, { response: { type: 'upload_critique', image_id: null, text: WORDS } });
    // Exactly four calls are left today: enough, because the job asks for nothing beyond what it holds.
    setCap(b.services.budget.usageToday().calls + 4);
    dto = await handIn(dto);
    expect(dto).toMatchObject({ status: 'graded', error: null });
    expect([calls('answer.grade') - before.text, calls('answer.grade_image') - before.image]).toEqual([2, 2]);
    expect(gradeJobs().map((j) => [j.status, j.reservedCalls, j.usedCalls])).toEqual([['succeeded', 4, 4]]);
  });

  it('are none when every answer is one code grades, and then the result does not wait for the day’s limit', async () => {
    const { dto: first } = await ready();
    const before = { text: calls('answer.grade'), image: calls('answer.grade_image') };
    let dto = first;
    // The sound take and the marked-up picture are answered; the drawing and the upload are "I don't know".
    for (let i = 0; i < 2; i++) dto = await send(dto, inForm(dto));
    for (let i = 0; i < 2; i++) dto = await send(dto, { idk: true });
    setCap(1);
    expect(b.services.budget.check(1).ok).toBe(false);
    dto = await handIn(dto);
    expect(dto).toMatchObject({ status: 'graded', error: null, result: { outcome: 'failed' } });
    expect([calls('answer.grade') - before.text, calls('answer.grade_image') - before.image]).toEqual([0, 0]);
    expect(gradeJobs().map((j) => [j.status, j.reservedCalls, j.usedCalls])).toEqual([['succeeded', 0, 0]]);
    expect(dto.result!.items.map((i) => i.grade)).toEqual(['recalled', 'recalled', 'lapsed', 'lapsed']);
  });

  it('holds no call for a picture the engine in use cannot be shown: it is recorded as not measured by code', async () => {
    const { dto: first } = await ready();
    let dto = first;
    for (let i = 0; i < 2; i++) dto = await send(dto, inForm(dto));
    // The drawing is answered as a drawing, with an engine that can look at pictures; the upload question is "I don't know".
    dto = await send(dto, inForm(dto));
    dto = await send(dto, { idk: true });
    // Before the hand-in the engine is changed to one that cannot be sent a picture, and the day's calls are used up.
    b.mock.supportsImages = false;
    setCap(1);
    const before = calls('answer.grade_image');
    dto = await handIn(dto);
    expect(calls('answer.grade_image')).toBe(before);
    expect(gradeJobs().map((j) => [j.status, j.reservedCalls])).toEqual([['succeeded', 0]]);
    // Not measured is never a miss: the sitting is not judged a fail on it.
    expect(dto.result!.items.map((i) => i.grade)).toEqual(['recalled', 'recalled', 'ungradable', 'lapsed']);
  });
});

describe('a picture uploaded in an exam', () => {
  const fileOf = (p: { id: string; profileId: string; mime: string }) => mediaFile(b.services.paths.uploads, p)!;

  it('belongs to the sitting and the question it answers, and to nobody else', async () => {
    const { skill, dto: first } = await ready();
    // No upload question is on screen yet.
    expect((await upload(first.id, 'x4', await png())).status).toBe(400);
    let dto = first;
    for (let i = 0; i < 3; i++) dto = await send(dto, inForm(dto));
    const other = await b.newProfile('Bo');
    expect((await upload(dto.id, 'x4', await png(), other)).status).toBe(404);
    expect((await upload(dto.id, 'x4', new TextEncoder().encode('not a picture'))).status).toBe(415);
    const picture: MediaUploadDto = await (await upload(dto.id, 'x4', await png())).json();
    const stored = pictures().find((p) => p.id === picture.id)!;
    expect(existsSync(fileOf(stored))).toBe(true);
    // Another profile can neither see it nor name it; its own profile can look at it.
    expect((await b.call(`/api/media/${picture.id}`, { profile: other })).status).toBe(404);
    expect((await b.call(`/api/media/${picture.id}`)).status).toBe(200);

    // Answered in words instead: the picture was never handed in, so it is not kept.
    dto = await send(dto, { response: { type: 'upload_critique', image_id: null, text: WORDS } });
    expect(pictures().filter((p) => p.kind === 'upload')).toEqual([]);
    expect(existsSync(fileOf(stored))).toBe(false);
    expect((await handIn(dto)).result).toMatchObject({ outcome: 'passed' });
    void skill;
  });

  it('is removed when the sitting is left, and can’t be carried into another sitting', async () => {
    const { skill, dto: first } = await ready();
    let dto = first;
    for (let i = 0; i < 3; i++) dto = await send(dto, inForm(dto));
    const picture: MediaUploadDto = await (await upload(dto.id, 'x4', await png())).json();
    const stored = pictures().find((p) => p.id === picture.id)!;
    // A sitting from before a written exam could be sat only once: it can be left and the same exam sat again.
    const { one_sitting: _rule, ...policy } = b.services.db.select().from(examAttempts).where(eq(examAttempts.id, dto.id)).get()!.policy;
    b.services.db.update(examAttempts).set({ policy }).where(eq(examAttempts.id, dto.id)).run();
    expect((await b.post(`/api/exams/${dto.id}/abandon`)).status).toBe(200);
    expect(pictures()).toEqual([]);
    expect(existsSync(fileOf(stored))).toBe(false);

    // The same exam sat again: a picture from the earlier sitting, or a made-up id, is not one this sitting can name.
    dto = await start(skill);
    for (let i = 0; i < 3; i++) dto = await send(dto, inForm(dto));
    await send(dto, { response: { type: 'upload_critique', image_id: picture.id } }, 400);
    expect(examAnswers().filter((a) => a.itemId === 'x4')).toHaveLength(0);
    // The upload is refused once the sitting is closed.
    expect((await b.post(`/api/exams/${dto.id}/abandon`)).status).toBe(200);
    expect((await upload(dto.id, 'x4', await png())).status).toBe(409);
  });
});
