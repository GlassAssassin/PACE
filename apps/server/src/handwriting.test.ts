// Stroke-order practice through the real routes (spec/10 §10.7, §10.9): a Demo lesson that teaches
// characters, an answer checked by code from the strokes themselves with no AI call, nothing of a
// character sent before a check from memory is answered, an answer nobody could measure, and the
// other ways to answer. Every expectation about a stroke is read from the installed stroke data.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { MockAdapter } from '@pace/ai';
import {
  checkLesson,
  directionWords,
  fakeStrokeResponse,
  isStrokeExercise,
  lessonCheckContext,
  loadStrokeChar,
  resolvePaths,
  SKIPPED_STROKES,
  strokeAlong,
  strokeCandidates,
  UNGRADABLE_STROKES,
  useStrokeDataRoots,
  writeChar,
  type LessonAction,
  type LessonOutput,
  type LessonPlayDto,
  type SkillDetailDto,
  type SkillInput,
  type StepView,
  type StrokeChar,
  type StrokeExercise,
  type StrokePick,
  type StrokeResponse,
} from '@pace/core';
import { aiCallLog, attempts, contentVersions, engineConfig, eq, lessonProgress, lessons, nodes, receipts, reviewCards } from '@pace/db';
import { botAction } from '../../../packages/core/src/testing';
import { createApp } from './app';
import { createServices, type Services } from './services';

const PORT = 5317;
const EPOCH = Date.UTC(2026, 10, 2, 9);
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));
let services: Services;
let mock: MockAdapter;
let app: Hono;
let profileId: string;

type LooseResponse = Omit<Response, 'json'> & { json(): Promise<any> };
const call = (path: string, init: RequestInit = {}): Promise<LooseResponse> => {
  const headers = new Headers(init.headers);
  headers.set('host', `127.0.0.1:${PORT}`);
  headers.set('x-pace-token', services.token);
  if (profileId) headers.set('x-pace-profile', profileId);
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
  return Promise.resolve(app.request(`http://127.0.0.1:${PORT}${path}`, { ...init, headers })) as Promise<LooseResponse>;
};
const post = (path: string, body: unknown = {}) => call(path, { method: 'POST', body: JSON.stringify(body) });
const settled = async (id: string): Promise<SkillDetailDto> => {
  await services.jobs.idle();
  return (await call(`/api/skills/${id}`)).json();
};
/** A Demo course whose name asks for stroke-order practice. */
async function course(title = 'Chinese handwriting: stroke order'): Promise<SkillDetailDto> {
  const input: SkillInput = { requestText: title, goal: '', targetLevel: null, deadline: null, dailyMinutes: 30, daysPerWeek: 5, equipmentReported: '', priorExperience: '' };
  const created: SkillDetailDto = await (await post('/api/skills', input)).json();
  await settled(created.id);
  await post(`/api/skills/${created.id}/confirm`);
  await settled(created.id);
  await post(`/api/skills/${created.id}/outline/approve`);
  return settled(created.id);
}
const act = (lessonId: string, action: LessonAction): Promise<LooseResponse> => post(`/api/lessons/${lessonId}/act`, { action });
const acted = async (lessonId: string, action: LessonAction): Promise<LessonPlayDto> => {
  const res = await act(lessonId, action);
  if (res.status !== 200) throw new Error(`${action.type}: ${(await res.json()).error}`);
  return res.json();
};
const current = (dto: LessonPlayDto): StepView => dto.view!.steps.at(-1)!;
const bodyOf = (lessonId: string): LessonOutput => {
  const row = services.db.select().from(lessons).where(eq(lessons.id, lessonId)).get()!;
  return services.db.select().from(contentVersions).where(eq(contentVersions.id, row.currentVersionId!)).get()!.body as LessonOutput;
};
async function play(lessonId: string, dto: LessonPlayDto, stop: (v: StepView) => boolean = () => false, opts: { wrongFirst?: boolean } = {}): Promise<LessonPlayDto> {
  const body = bodyOf(lessonId);
  for (let i = 0; i < 400 && !dto.view!.completed && !stop(current(dto)); i++) dto = await acted(lessonId, botAction(current(dto), body, opts));
  return dto;
}
async function lesson(): Promise<{ lessonId: string; dto: LessonPlayDto; body: LessonOutput }> {
  const skill = await course();
  const lessonId = skill.lessons[0]!.id;
  return { lessonId, dto: await (await post(`/api/lessons/${lessonId}/start`)).json(), body: bodyOf(lessonId) };
}
const stroke = (v: StepView) => (v.type === 'exercise' || v.type === 'verify' ? v.exercise.stroke : undefined);
const practice = (guide: 'outline' | 'none') => (v: StepView) => v.type === 'exercise' && stroke(v)?.guide === guide && stroke(v)?.check === 'practice';
const check = (v: StepView) => v.type === 'verify' && v.phase === 'answer' && !!stroke(v);
const exerciseOf = (body: LessonOutput, v: StepView): StrokeExercise => body.exercises.find((e) => (v.type === 'exercise' || v.type === 'verify') && e.id === v.exercise.id) as StrokeExercise;
const charOf = (e: StrokeExercise): StrokeChar => loadStrokeChar(e.script, e.characters)!;
const drawn = (strokes: ReturnType<typeof writeChar>): StrokeResponse => ({ type: 'handwriting_stroke', characters: [{ strokes }] });
const calls = () => services.db.select().from(aiCallLog).all();
const receiptsOf = (itemId: string) => services.db.select().from(receipts).where(eq(receipts.itemId, itemId)).all();
const attemptsOf = (itemId: string) => services.db.select().from(attempts).where(eq(attempts.itemId, itemId)).all();
const seedOf = (lessonId: string): string => services.db.select().from(lessonProgress).where(eq(lessonProgress.lessonId, lessonId)).get()!.seed;
/** A stroke long enough to have a direction, from 0. */
const longStroke = (c: StrokeChar): number => c.strokes.findIndex((s) => Math.hypot(s.median.at(-1)![0] - s.median[0]![0], s.median.at(-1)![1] - s.median[0]![1]) >= 200);
/** Everything about a character that must not reach the browser before a check is answered: the start of each stroke's outline. */
const secrets = (c: StrokeChar): string[] => c.strokes.map((s) => s.outline[0]!.slice(0, 24));

beforeEach(async () => {
  mock = new MockAdapter();
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-strokes-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
  services.db.update(engineConfig).set({ adapter: 'mock', dailyCallCap: 2000 }).where(eq(engineConfig.id, 'default')).run();
  services.now = () => EPOCH + services.clock.offsetMs;
  app = createApp({ launchSecret: null, services, port: PORT });
  profileId = '';
  profileId = (await (await post('/api/profiles', { displayName: 'Ada', ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 })).json()).id;
});
afterEach(() => {
  useStrokeDataRoots(null);
  services.close();
});

describe('a Demo lesson that teaches characters', () => {
  it('is offered the exercise, names characters the data has, and passes the same checks as any lesson', async () => {
    const { lessonId, body } = await lesson();
    const build = mock.requests.find((r) => r.taskId === 'lesson.build')!;
    const input = JSON.parse(build.inputJson);
    expect(input.exercise_catalog).toContain('handwriting_stroke');
    expect(input.capabilities.stroke_scripts.map((s: { script: string }) => s.script)).toEqual(['zh', 'ja']);
    expect(input.stroke_catalog).toHaveLength(1);
    expect(input.stroke_catalog[0].examples[0]).not.toHaveProperty('answer');

    const strokes = body.exercises.filter(isStrokeExercise);
    // Every idea and every term gets a character to trace, the same one on an empty square, and a check from memory.
    expect(strokes.length).toBeGreaterThanOrEqual(3);
    expect(strokes.length % 3).toBe(0);
    for (const e of strokes) {
      expect(e).not.toHaveProperty('answer');
      expect(e.rubric).toEqual([]);
      expect(loadStrokeChar(e.script, e.characters)).not.toBeNull();
    }
    const verifyIds = new Set(body.segments.flatMap((s) => (s.kind === 'verify' ? s.exercise_ids : [])));
    for (const e of strokes.filter((x) => verifyIds.has(x.id))) {
      expect(e.guide).toBe('none');
      expect(e.hints).toEqual([]);
      // The check names the character by its meaning and leaves the character itself out.
      expect(e.prompt_md).not.toContain(e.characters);
    }
    // Each idea's check from memory is asked again in reviews: one review item points at it, beside the typed one.
    const again = body.review_items.filter((r) => r.source === 'exercise');
    expect(again.map((r) => r.exercise_id).sort()).toEqual(strokes.filter((x) => verifyIds.has(x.id)).map((x) => x.id).sort());
    for (const r of again) expect(body.review_items.some((x) => x.node_id === r.node_id && x.source === 'prompt')).toBe(true);
    const row = services.db.select().from(lessons).where(eq(lessons.id, lessonId)).get()!;
    expect(row.status).toBe('started');
    expect(checkLesson(body, lessonCheckContext(services.db, row))).toEqual([]);
  });

  it('is taken to the end by a learner who writes each character as the data has it, missing once on the way', async () => {
    const { lessonId, dto, body } = await lesson();
    const before = calls().filter((c) => c.taskId.startsWith('answer.')).length;
    const done = await play(lessonId, dto, () => false, { wrongFirst: true });
    expect(done.view!.completed).toBe(true);
    const strokes = body.exercises.filter(isStrokeExercise);
    const verifyIds = new Set(body.segments.flatMap((s) => (s.kind === 'verify' ? s.exercise_ids : [])));
    for (const e of strokes) {
      const given = attemptsOf(e.id);
      expect(given.length).toBeGreaterThanOrEqual(1);
      if (verifyIds.has(e.id)) {
        expect(receiptsOf(e.id)).toHaveLength(1);
        expect(receiptsOf(e.id)[0]).toMatchObject({ kind: 'encode', graderIdentity: 'code', grade: 'recalled' });
      } else expect(receiptsOf(e.id)).toHaveLength(0); // practice never writes a receipt
    }
    // The stroke answers were graded by code: the only grading calls were for the lesson's typed questions.
    const graded = calls().filter((c) => c.taskId.startsWith('answer.')).length - before;
    const typedChecks = body.segments.flatMap((s) => (s.kind === 'verify' ? s.exercise_ids : [])).filter((id) => !strokes.some((e) => e.id === id)).length;
    expect(graded).toBe(typedChecks);
  });

  it('refuses a character the data lacks, and the whole type when no stroke data is installed', async () => {
    const { lessonId, body } = await lesson();
    const row = services.db.select().from(lessons).where(eq(lessons.id, lessonId)).get()!;
    const first = body.exercises.find(isStrokeExercise)!;
    let missing = '';
    for (let cp = 0x9fa5; cp > 0x9f00 && !missing; cp--) if (!loadStrokeChar('zh', String.fromCodePoint(cp))) missing = String.fromCodePoint(cp);
    const changed: LessonOutput = { ...body, exercises: body.exercises.map((e) => (e.id === first.id ? { ...first, characters: missing } : e)) };
    expect(checkLesson(changed, lessonCheckContext(services.db, row))).toEqual([`exercises.${first.id}.characters: the installed stroke data (hanzi-writer-data) has no usable record for "${missing}"; choose another character or another exercise type`]);
    // A review item may ask the check from memory again, once for a node, and never a practice item.
    const verifyId = body.segments.flatMap((s) => (s.kind === 'verify' ? s.exercise_ids : [])).find((id) => body.exercises.some((e) => e.id === id && isStrokeExercise(e)))!;
    const node = body.exercises.find((e) => e.id === verifyId)!.node_id!;
    const reviewed: LessonOutput = { ...body, review_items: [...body.review_items, { id: 'rx9', node_id: node, source: 'exercise', exercise_id: verifyId, prompt_md: null, rubric: [] }] };
    expect(checkLesson(reviewed, lessonCheckContext(services.db, row)).join('\n')).toContain(`${node} has 2 "exercise" review items; one is enough`);
    const practised = body.exercises.find((e) => isStrokeExercise(e) && e.node_id === node && e.id !== verifyId)!;
    const onPractice: LessonOutput = { ...body, review_items: body.review_items.map((r) => (r.source === 'exercise' && r.node_id === node ? { ...r, exercise_id: practised.id } : r)) };
    expect(checkLesson(onPractice, lessonCheckContext(services.db, row)).join('\n')).toContain('a review asks a check from memory, never a practice item');

    useStrokeDataRoots({});
    const issues = checkLesson(body, lessonCheckContext(services.db, row));
    const count = body.exercises.filter(isStrokeExercise).length;
    expect(issues.filter((i) => i.includes('"handwriting_stroke" is not available on this device'))).toHaveLength(count);
    expect(issues.filter((i) => i.includes('is not installed on this computer'))).toHaveLength(count);
  });

  it('gets no stroke exercises, and the builder is not offered the type, when no stroke data is installed', async () => {
    useStrokeDataRoots({});
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    expect(bodyOf(lessonId).exercises.filter(isStrokeExercise)).toEqual([]);
    const input = JSON.parse(mock.requests.find((r) => r.taskId === 'lesson.build')!.inputJson);
    expect(input.exercise_catalog).not.toContain('handwriting_stroke');
    expect(input.capabilities.exercise_types).not.toContain('handwriting_stroke');
    expect(input.capabilities.stroke_scripts).toEqual([]);
    expect(input.stroke_catalog).toEqual([]);
  });

  it('leaves a Demo skill of any other name without stroke exercises', async () => {
    const skill = await course('Everyday statistics');
    expect(bodyOf(skill.lessons[0]!.id).exercises.filter(isStrokeExercise)).toEqual([]);
  });
});

describe('practice: each stroke checked by code from what was drawn', () => {
  it('sends the strokes to trace, finds a backwards stroke from the points themselves, and writes no receipt and makes no AI call', async () => {
    const started = await lesson();
    const { lessonId, body } = started;
    let dto = started.dto;
    dto = await play(lessonId, dto, practice('outline'));
    const step = current(dto);
    if (step.type !== 'exercise') throw new Error('not a practice step');
    const e = exerciseOf(body, step);
    const c = charOf(e);
    expect(step.exercise.stroke).toMatchObject({ script: 'zh', guide: 'outline', count: 1, available: true, check: 'practice', choosing: false });
    expect(step.exercise.stroke!.characters[0]!.data).toEqual(c);
    expect(step.answer_md).toBeNull();

    // The whole character, with one stroke drawn backwards before it is drawn right.
    const k = longStroke(c);
    const right = writeChar(c);
    const tries = [...right.slice(0, k), strokeAlong([...c.strokes[k]!.median].reverse(), 60_000), ...right.slice(k)];
    const before = calls().length;
    // The browser's own opinion is not part of an answer: a field that claims every stroke was right is not even kept.
    dto = await acted(lessonId, { type: 'answer', response: { ...drawn(tries), verdicts: tries.map(() => 'right'), shown: 1 } as StrokeResponse });
    expect(calls().length).toBe(before);
    expect(receiptsOf(e.id)).toEqual([]);

    const after = current(dto);
    if (after.type !== 'exercise') throw new Error('not a practice step');
    const attempt = after.attempts[0]!;
    expect(attempt).toMatchObject({ correct: true, grade: 'partial', note: `All ${c.strokes.length} strokes are written. One try missed on the way.` });
    // Right, so the answer may be shown: the miss is named by its stroke, and the order is given in words from the data.
    expect(attempt.detail).toEqual([`That is stroke ${k + 1}, drawn the wrong way around. It goes ${directionWords(c.strokes[k]!.median)}.`]);
    expect(after.answer_md).toContain(`**${c.char}** has ${c.strokes.length} strokes`);
    // The step's own state keeps how the answer was given, not its points.
    expect(JSON.stringify(attempt.response)).not.toContain('60000');

    // What was drawn is stored whole, with what the check found for each stroke.
    const stored = attemptsOf(e.id)[0]!;
    const response = stored.response as StrokeResponse & { verdicts?: unknown };
    expect(response.characters[0]!.strokes).toHaveLength(c.strokes.length + 1);
    expect(response.characters[0]!.strokes[k]!.points.length).toBeGreaterThan(3);
    expect(response.verdicts).toBeUndefined();
    expect(response.shown).toBe(1);
    const found = (stored.result as { stroke: { characters: { kind: string; judged: { tries: { ok: boolean; miss: string | null; expected: number }[] } }[] } }).stroke.characters[0]!;
    expect(found.kind).toBe('guided');
    expect(found.judged.tries).toHaveLength(c.strokes.length + 1);
    expect(found.judged.tries[k]).toMatchObject({ ok: false, miss: 'backwards', expected: k });
    expect(found.judged.tries.filter((t) => !t.ok)).toHaveLength(1);
  });

  it('does not show what went wrong until the character is written, told or skipped', async () => {
    const started = await lesson();
    const { lessonId, body } = started;
    let dto = started.dto;
    dto = await play(lessonId, dto, practice('none'));
    const step = current(dto);
    const e = exerciseOf(body, step);
    const c = charOf(e);
    // On an empty square the outline is not shown, but the strokes are there for the browser to check each one.
    expect(stroke(step)).toMatchObject({ guide: 'none', check: 'practice' });
    // Only the second stroke: out of order, and unfinished.
    dto = await acted(lessonId, { type: 'answer', response: drawn([strokeAlong(c.strokes[1]!.median)]) });
    let after = current(dto);
    if (after.type !== 'exercise') throw new Error('not a practice step');
    expect(after.attempts[0]).toMatchObject({ correct: false, note: `0 of ${c.strokes.length} strokes written so far.`, feedbackLine: null, detail: [] });
    expect(after.answer_md).toBeNull();
    expect(after.canContinue).toBe(true);
    // A blank is not an answer in practice.
    expect((await act(lessonId, { type: 'answer', response: { type: 'handwriting_stroke', characters: [] } })).status).toBe(409);
    // Another kind of answer does not fit.
    expect((await act(lessonId, { type: 'answer', response: { type: 'draw_canvas', strokes: [strokeAlong(c.strokes[0]!.median)] } })).status).toBe(409);

    // A skip is not a miss, and the order is then shown.
    dto = await acted(lessonId, { type: 'answer', response: { type: 'handwriting_stroke', characters: [], skipped: true } });
    after = current(dto);
    if (after.type !== 'exercise') throw new Error('not a practice step');
    expect(after.attempts.at(-1)).toMatchObject({ skipped: true, correct: false });
    expect(after.answer_md).toContain(`**${c.char}**`);
    expect(receiptsOf(e.id)).toEqual([]);
  });
});

describe('a check from memory', () => {
  /** Plays to the first stroke-order check. */
  async function atCheck(): Promise<{ lessonId: string; dto: LessonPlayDto; e: StrokeExercise; c: StrokeChar }> {
    const { lessonId, dto, body } = await lesson();
    const at = await play(lessonId, dto, check);
    const e = exerciseOf(body, current(at));
    return { lessonId, dto: at, e, c: charOf(e) };
  }
  const graded = async (lessonId: string, response: StrokeResponse): Promise<Extract<StepView, { type: 'verify' }>> => {
    let dto = await acted(lessonId, { type: 'answer', response });
    if (current(dto).type === 'verify' && (current(dto) as { phase: string }).phase === 'confidence') dto = await acted(lessonId, { type: 'confidence', value: 70 });
    const step = current(dto);
    if (step.type !== 'verify') throw new Error('not a check');
    return step;
  };

  it('sends nothing of the character before it is answered, and grades by code with a receipt and no AI call', async () => {
    const { lessonId, dto, e, c } = await atCheck();
    const step = current(dto);
    if (step.type !== 'verify') throw new Error('not a check');
    expect(step.exercise.stroke).toEqual({ script: 'zh', scriptName: 'Chinese characters', guide: 'none', count: 1, available: true, check: 'memory', choosing: false, characters: [{ data: null, candidates: null }] });
    // Nothing protected is in the step: not the strokes, not the candidates, not the answer in words, not the character.
    const sent = JSON.stringify(step);
    for (const secret of secrets(c)) expect(sent).not.toContain(secret);
    expect(sent).not.toContain('"median"');
    expect(sent).not.toContain(c.char);
    expect(step).toMatchObject({ phase: 'answer', answer_md: null, explanation_md: null, stroke_reveal: null, assistance: 'after_grading' });

    const before = calls().length;
    let after = await acted(lessonId, { type: 'answer', response: fakeStrokeResponse(e) });
    // The answer is stored first; how sure comes before any feedback, and still nothing of the character is sent.
    let now = current(after);
    expect(now).toMatchObject({ type: 'verify', phase: 'confidence', answer_md: null, stroke_reveal: null, result: null });
    for (const secret of secrets(c)) expect(JSON.stringify(now)).not.toContain(secret);
    after = await acted(lessonId, { type: 'confidence', value: 90 });
    now = current(after);
    if (now.type !== 'verify') throw new Error('not a check');
    expect(calls().length).toBe(before);
    expect(now).toMatchObject({ phase: 'graded', canRetry: false, assistance: 'open' });
    expect(now.result).toMatchObject({ grade: 'recalled', feedbackLine: 'Every stroke is there, in the right order and the right way around.', ungradableReason: null });
    // Now the character is shown: its strokes, what code found for each one drawn, and the order in words.
    expect(now.stroke_reveal!.characters[0]!.data).toEqual(c);
    expect(now.stroke_reveal!.characters[0]!.findings.map((f) => f.result)).toEqual(c.strokes.map(() => 'right'));
    expect(now.stroke_reveal!.detail).toEqual([]);
    expect(now.answer_md).toContain(`**${c.char}** has ${c.strokes.length} strokes`);

    const [receipt] = receiptsOf(e.id);
    expect(receipt).toMatchObject({ kind: 'encode', graderIdentity: 'code', grade: 'recalled', score: 1, confidence: 90, production: `[Handwriting: ${c.strokes.length} strokes drawn.]`, ungradableReason: null });
    expect(receipt!.rating).not.toBeNull();
    expect(receipt!.rubricNotes).toContain(`${c.strokes.length} of ${c.strokes.length} strokes right`);
    // The receipt holds words, never points; the points are in the stored answer.
    expect(JSON.stringify(receipt)).not.toContain('"points"');
    const stored = attemptsOf(e.id)[0]!;
    expect((stored.response as StrokeResponse).characters[0]!.strokes).toHaveLength(c.strokes.length);
    expect((stored.result as { stroke: { characters: { kind: string; judged: { right: number } }[] } }).stroke.characters[0]).toMatchObject({ kind: 'whole', judged: { right: c.strokes.length, perfect: true } });
    // Grading the same answer again writes nothing new.
    expect((await act(lessonId, { type: 'regrade' })).status).toBe(409);
    expect(receiptsOf(e.id)).toHaveLength(1);
  });

  it('names a stroke drawn backwards, and one made out of turn', async () => {
    const first = await atCheck();
    const k = longStroke(first.c);
    const back = await graded(first.lessonId, drawn(writeChar(first.c, { backwards: k })));
    expect(back.result).toMatchObject({ grade: 'partial', feedbackLine: `${first.c.strokes.length - 1} of ${first.c.strokes.length} strokes ${first.c.strokes.length === 2 ? 'is' : 'are'} right: in turn and the right way around.` });
    const line = `Stroke ${k + 1} was drawn the wrong way around. It goes ${directionWords(first.c.strokes[k]!.median)}.`;
    expect(back.stroke_reveal!.detail).toEqual([line]);
    expect(back.stroke_reveal!.characters[0]!.findings[k]).toMatchObject({ is: k, result: 'backwards' });
    const [receipt] = receiptsOf(first.e.id);
    expect(receipt).toMatchObject({ grade: 'partial', graderIdentity: 'code' });
    expect(receipt!.rubricNotes).toContain(line);
    services.close();

    // A fresh app: the same check, with the first two strokes exchanged.
    mock = new MockAdapter();
    services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-strokes-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
    services.db.update(engineConfig).set({ adapter: 'mock', dailyCallCap: 2000 }).where(eq(engineConfig.id, 'default')).run();
    services.now = () => EPOCH + services.clock.offsetMs;
    app = createApp({ launchSecret: null, services, port: PORT });
    profileId = '';
    profileId = (await (await post('/api/profiles', { displayName: 'Bea', ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 })).json()).id;
    const second = await atCheck();
    const order = second.c.strokes.map((_, i) => i);
    [order[0], order[1]] = [1, 0];
    const swapped = await graded(second.lessonId, drawn(writeChar(second.c, { order })));
    expect(swapped.result!.grade).not.toBe('recalled');
    expect(swapped.stroke_reveal!.detail.join(' ')).toContain('out of turn');
    expect(receiptsOf(second.e.id)[0]!.grade).not.toBe('recalled');
  });

  it('"I don\'t know" is an answer and a miss; a skip is not measured, is final, and shows the answer', async () => {
    const blank = await atCheck();
    const none = await graded(blank.lessonId, { type: 'handwriting_stroke', characters: [] });
    expect(none.result).toMatchObject({ grade: 'lapsed', feedbackLine: 'Nothing was written.' });
    expect(none.canRetry).toBe(false);
    expect(receiptsOf(blank.e.id)[0]).toMatchObject({ grade: 'lapsed', graderIdentity: 'code', production: '' });
    services.close();

    mock = new MockAdapter();
    services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-strokes-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
    services.db.update(engineConfig).set({ adapter: 'mock', dailyCallCap: 2000 }).where(eq(engineConfig.id, 'default')).run();
    services.now = () => EPOCH + services.clock.offsetMs;
    app = createApp({ launchSecret: null, services, port: PORT });
    profileId = '';
    profileId = (await (await post('/api/profiles', { displayName: 'Cal', ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 })).json()).id;
    const skip = await atCheck();
    const cardsBefore = JSON.stringify(services.db.select().from(reviewCards).all());
    const nodeBefore = JSON.stringify(services.db.select().from(nodes).all().map((n) => [n.nodeKey, n.state]));
    const before = calls().length;
    // A skip is graded at once, with no "how sure" pick: there is nothing to be sure of.
    const dto = await acted(skip.lessonId, { type: 'answer', response: { type: 'handwriting_stroke', characters: [], skipped: true } });
    const step = current(dto);
    if (step.type !== 'verify') throw new Error('not a check');
    expect(calls().length).toBe(before);
    expect(step).toMatchObject({ phase: 'graded', canRetry: false });
    expect(step.result).toMatchObject({ grade: 'ungradable', ungradableReason: SKIPPED_STROKES });
    // The skip is the learner's answer: it is final, and the answer is shown.
    expect(step.answer_md).toContain(`**${skip.c.char}**`);
    expect(step.stroke_reveal!.characters[0]!.data.char).toBe(skip.c.char);
    expect((await act(skip.lessonId, { type: 'retry' })).status).toBe(409);
    // Nor can the check be opened again by asking to choose the strokes: the answer has been shown (found by the independent review).
    expect((await act(skip.lessonId, { type: 'alternative' })).status).toBe(409);
    expect(current((await (await call(`/api/lessons/${skip.lessonId}`)).json()) as LessonPlayDto)).toMatchObject({ type: 'verify', phase: 'graded' });
    const [receipt] = receiptsOf(skip.e.id);
    expect(receipt).toMatchObject({ grade: 'ungradable', graderIdentity: 'code', rating: null, ungradableReason: SKIPPED_STROKES });
    // Nothing was booked from it.
    expect(JSON.stringify(services.db.select().from(reviewCards).all())).toBe(cardsBefore);
    expect(JSON.stringify(services.db.select().from(nodes).all().map((n) => [n.nodeKey, n.state]))).toBe(nodeBefore);
  });

  it('is not measured when the stroke data has gone: no miss, the answer stays hidden, and it can be tried again', async () => {
    const { lessonId, e, c } = await atCheck();
    const cardsBefore = JSON.stringify(services.db.select().from(reviewCards).all());
    // The answer is made while the data is there; then the server loses it.
    const answer = fakeStrokeResponse(e);
    useStrokeDataRoots({});
    let dto = await acted(lessonId, { type: 'answer', response: answer });
    let step = current(dto);
    if (step.type !== 'verify') throw new Error('not a check');
    // Graded at once as not measured, with no "how sure" pick.
    expect(step).toMatchObject({ phase: 'graded', canRetry: true, answer_md: null, explanation_md: null, stroke_reveal: null, assistance: 'after_grading' });
    expect(step.result).toMatchObject({ grade: 'ungradable', ungradableReason: UNGRADABLE_STROKES.noData });
    expect(step.exercise.stroke).toMatchObject({ available: false });
    for (const secret of secrets(c)) expect(JSON.stringify(step)).not.toContain(secret);
    expect(receiptsOf(e.id)).toHaveLength(1);
    expect(receiptsOf(e.id)[0]).toMatchObject({ grade: 'ungradable', rating: null, graderIdentity: 'code' });
    expect(JSON.stringify(services.db.select().from(reviewCards).all())).toBe(cardsBefore);
    // Continuing is allowed (nobody is trapped), and so is another try.
    dto = await acted(lessonId, { type: 'retry' });
    step = current(dto);
    expect(step).toMatchObject({ type: 'verify', phase: 'answer', result: null, response: null });

    // The data is back: the same answer is now measured, and a second receipt is written for the second answer.
    useStrokeDataRoots(null);
    dto = await acted(lessonId, { type: 'answer', response: drawn(writeChar(c)) });
    dto = await acted(lessonId, { type: 'confidence', value: null });
    step = current(dto);
    if (step.type !== 'verify') throw new Error('not a check');
    expect(step.result).toMatchObject({ grade: 'recalled' });
    expect(step.canRetry).toBe(false);
    expect(receiptsOf(e.id).map((r) => r.grade).sort()).toEqual(['recalled', 'ungradable']);
  });

  it('can be answered by choosing each stroke in turn: the candidates are sent only on request, and say nothing of the order', async () => {
    const { lessonId, e, c } = await atCheck();
    // Choices given before the learner asked to choose do not fit: the list was never sent.
    const withKey = strokeCandidates(c, seedOf(lessonId), e.id, 0, true);
    const picks: StrokePick[] = c.strokes.map((_, i) => {
      const cand = withKey.find((x) => x.index === i)!;
      return { key: cand.key, way: cand.forward! };
    });
    const chosen: StrokeResponse = { type: 'handwriting_stroke', characters: [{ strokes: [], picks }] };
    expect((await act(lessonId, { type: 'answer', response: chosen })).status).toBe(409);

    let dto = await acted(lessonId, { type: 'alternative' });
    let step = current(dto);
    if (step.type !== 'verify') throw new Error('not a check');
    expect(step.alternative).toBe(true);
    const view = step.exercise.stroke!;
    expect(view).toMatchObject({ choosing: true, check: 'memory' });
    expect(view.characters[0]!.data).toBeNull();
    const candidates = view.characters[0]!.candidates!;
    expect(candidates.map((x) => x.key)).toEqual(c.strokes.map((_, i) => `s${i + 1}`));
    // The shapes are there, since the learner asked to see them; the order and the directions are not.
    expect(JSON.stringify(step)).not.toContain('"index"');
    expect(JSON.stringify(step)).not.toContain('"forward"');
    expect(JSON.stringify(step)).not.toContain('"median"');
    expect(step.answer_md).toBeNull();
    // Asking twice changes nothing, and a drawing no longer fits.
    expect((await act(lessonId, { type: 'alternative' })).status).toBe(409);
    expect((await act(lessonId, { type: 'answer', response: drawn(writeChar(c)) })).status).toBe(409);

    const before = calls().length;
    dto = await acted(lessonId, { type: 'answer', response: chosen });
    dto = await acted(lessonId, { type: 'confidence', value: 50 });
    step = current(dto);
    if (step.type !== 'verify') throw new Error('not a check');
    expect(calls().length).toBe(before);
    expect(step.result).toMatchObject({ grade: 'recalled' });
    expect(receiptsOf(e.id)[0]).toMatchObject({ grade: 'recalled', graderIdentity: 'code', production: `[Handwriting, answered by choosing each stroke in turn: ${c.strokes.length} choices.]` });
    expect(receiptsOf(e.id)[0]!.rubricNotes).toContain('from the strokes the learner chose in turn');
  });

  it('tells the tutor the question in words, and never the strokes that were drawn', async () => {
    const { lessonId, e, c } = await atCheck();
    const tell = async (text: string): Promise<any> => {
      const res = await post(`/api/lessons/${lessonId}/tutor`, { text });
      expect(res.status).toBe(200);
      await res.text();
      return JSON.parse(mock.chatMessages.at(-1)!);
    };
    const closed = await tell('Which stroke comes first?');
    expect(closed.exercise_state).toMatchObject({ type: 'handwriting_stroke', assistance: 'after_grading', prompt_md: e.prompt_md });
    expect(closed.exercise_state.answered_by).toContain('stroke by stroke on a square');
    expect(closed.exercise_state.answered_by).toContain('Code checks');
    // Before the answer: nothing of the character, in any form.
    expect(mock.chatMessages.join('\n')).not.toContain(c.char);
    expect(mock.chatMessages.join('\n')).not.toContain('"points"');

    let dto = await acted(lessonId, { type: 'answer', response: drawn(writeChar(c, { backwards: longStroke(c) })) });
    dto = await acted(lessonId, { type: 'confidence', value: 70 });
    expect(current(dto)).toMatchObject({ type: 'verify', phase: 'graded' });
    const open = await tell('What did I get wrong?');
    expect(open.exercise_state).toMatchObject({ assistance: 'open', last_grade: 'partial' });
    // After grading it is given the order in words, as the page shows it from the stroke data. Never a drawn point.
    expect(open.exercise_state.answer_key_md).toContain(`**${c.char}** has ${c.strokes.length} strokes`);
    const all = mock.chatMessages.join('\n');
    expect(all).not.toContain('"points"');
    expect(all).not.toContain('"strokes":[');
    expect(all).not.toContain(c.strokes[0]!.outline[0]!.slice(0, 24));
  });
});
