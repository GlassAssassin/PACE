// Music in lessons and reviews, through the real routes (spec/10 §10.1, §10.9): a music answer is
// graded by code against the key tonal computes and gets a receipt with no AI call; a listening
// question can be skipped and is then recorded as not measured, never as a miss; and a review of a
// music procedure asks a fresh generated problem.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { MockAdapter } from '@pace/ai';
import { resolvePaths, type LessonAction, type LessonOutput, type LessonPlayDto, type ReviewPlayDto, type SkillDetailDto, type SkillInput, type StepView } from '@pace/core';
import { aiCallLog, and, attempts, contentVersions, engineConfig, eq, lessonProgress, lessons, nodes, receipts, reviewCards, reviewLogs } from '@pace/db';
import { botAction, musicBotAnswer } from '../../../packages/core/src/testing';
import { createApp } from './app';
import { createServices, type Services } from './services';

const PORT = 5317;
const DAY = 86_400_000;
const EPOCH = Date.UTC(2026, 10, 2, 9);
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));
let services: Services;
let app: Hono;
let profileId: string;

type LooseResponse = Omit<Response, 'json'> & { json(): Promise<any> };
const call = (path: string, init: RequestInit = {}): Promise<LooseResponse> => {
  const headers = new Headers(init.headers);
  headers.set('host', `127.0.0.1:${PORT}`);
  headers.set('x-pace-token', services.token);
  if (profileId) headers.set('x-pace-profile', profileId);
  if (init.body) headers.set('content-type', 'application/json');
  return Promise.resolve(app.request(`http://127.0.0.1:${PORT}${path}`, { ...init, headers })) as Promise<LooseResponse>;
};
const post = (path: string, body: unknown = {}) => call(path, { method: 'POST', body: JSON.stringify(body) });
const settled = async (id: string): Promise<SkillDetailDto> => {
  await services.jobs.idle();
  return (await call(`/api/skills/${id}`)).json();
};
/** A Demo course whose name asks for the music course. With 30-minute sessions, les1 holds intervals and key signatures. */
async function course(): Promise<SkillDetailDto> {
  const input: SkillInput = { requestText: 'Music theory basics', goal: '', targetLevel: null, deadline: null, dailyMinutes: 30, daysPerWeek: 5, equipmentReported: '', priorExperience: '' };
  const created: SkillDetailDto = await (await post('/api/skills', input)).json();
  await settled(created.id);
  await post(`/api/skills/${created.id}/confirm`);
  await settled(created.id);
  await post(`/api/skills/${created.id}/outline/approve`);
  return settled(created.id);
}
const act = (lessonId: string, action: LessonAction): Promise<LooseResponse> => post(`/api/lessons/${lessonId}/act`, { action });
const current = (dto: LessonPlayDto): StepView => dto.view!.steps.at(-1)!;
const bodyOf = (lessonId: string): LessonOutput => {
  const lesson = services.db.select().from(lessons).where(eq(lessons.id, lessonId)).get()!;
  return services.db.select().from(contentVersions).where(eq(contentVersions.id, lesson.currentVersionId!)).get()!.body as LessonOutput;
};
/** Plays with the scripted learner until `stop` says so or the lesson ends. */
async function play(lessonId: string, dto: LessonPlayDto, stop: (v: StepView) => boolean = () => false): Promise<LessonPlayDto> {
  const body = bodyOf(lessonId);
  for (let i = 0; i < 400 && !dto.view!.completed && !stop(current(dto)); i++) {
    const res = await act(lessonId, botAction(current(dto), body));
    if (res.status !== 200) throw new Error(`${current(dto).type}: ${(await res.json()).error}`);
    dto = await res.json();
  }
  return dto;
}
const start = async (lessonId: string): Promise<LessonPlayDto> => (await post(`/api/lessons/${lessonId}/start`)).json();
/** Takes a whole lesson with the scripted learner, and waits for the next one to be written. */
async function take(skillId: string, index: number): Promise<SkillDetailDto> {
  const skill = await settled(skillId);
  const lessonId = skill.lessons[index]!.id;
  const done = await play(lessonId, await start(lessonId));
  expect(done.view!.completed).toBe(true);
  return settled(skillId);
}
const aiCalls = (): number => services.db.select().from(aiCallLog).all().length;
const gradeCalls = (): number => services.db.select().from(aiCallLog).all().filter((c) => c.taskId === 'answer.grade').length;
const receiptsOf = (itemId: string) => services.db.select().from(receipts).where(eq(receipts.itemId, itemId)).all();
const advance = (days: number): void => { services.clock.offsetMs += days * DAY; };
const reviewAct = async (id: string, action: unknown): Promise<LooseResponse> => post(`/api/reviews/${id}/act`, { action });

beforeEach(async () => {
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-music-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock: new MockAdapter(), token: 'test-token' });
  services.db.update(engineConfig).set({ adapter: 'mock', dailyCallCap: 2000 }).where(eq(engineConfig.id, 'default')).run();
  services.now = () => EPOCH + services.clock.offsetMs;
  app = createApp({ launchSecret: null, services, port: PORT });
  profileId = '';
  profileId = (await (await post('/api/profiles', { displayName: 'Ada', ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 })).json()).id;
});
afterEach(() => services.close());

describe('a music skill in Demo mode', () => {
  it('publishes a lesson with notation, theory questions and ear training, after the same checks, blind solve and review as any lesson', async () => {
    const skill = await course();
    // The first level has four lessons (intervals with key signatures, then one each); the next level is mapped ahead.
    expect(skill.lessons.slice(0, 4).map((l) => l.status)).toEqual(['ready', 'queued', 'queued', 'queued']);
    const body = bodyOf(skill.lessons[0]!.id);
    expect(body.exercises.map((e) => e.type)).toEqual(['notation_read', 'ear_training', 'music_theory', 'ear_training', 'music_theory', 'music_theory']);
    const lesson = services.db.select().from(lessons).where(eq(lessons.id, skill.lessons[0]!.id)).get()!;
    const version = services.db.select().from(contentVersions).where(eq(contentVersions.id, lesson.currentVersionId!)).get()!;
    expect(version.status).toBe('published');
    // The blind solver's answers were compared with the keys code computed, and every one matched.
    const comparison = version.verification!.solve!.comparison;
    for (const e of body.exercises) expect(comparison.find((c) => c.item_id === e.id)?.agreement, e.prompt_md).toBe('match');
  });

  it('sends the staff as ABC with its description, and a listening question as sound alone', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    let dto = await play(lessonId, await start(lessonId), (v) => v.type === 'explain');
    const explain = current(dto);
    if (explain.type !== 'explain') throw new Error('expected the explanation');
    // A notation asset leaves the server as what code made of it; the spec itself is not sent.
    expect(explain.assets).toHaveLength(1);
    const shown = JSON.parse(explain.assets[0]!.content);
    expect(shown.abc).toBe(['X:1', 'L:1/16', 'M:none', 'K:C clef=treble', 'C8 E8 |]'].join('\n'));
    expect(shown.events).toEqual([{ at: 0, beats: 2, midi: [60] }, { at: 2, beats: 2, midi: [64] }]);
    expect(explain.assets[0]!.alt_text).toBe('Treble clef, key of C major. C 4, half note; E 4, half note.');

    dto = await play(lessonId, dto, (v) => v.type === 'exercise' && v.exercise.type === 'notation_read');
    const read = current(dto);
    if (read.type !== 'exercise') throw new Error('expected a practice question');
    expect(read.exercise.music).toMatchObject({ answer_kind: 'interval', sound: null, choices: [], hearing: false });
    expect(read.exercise.music!.notation!.description).toBe('Treble clef, key of C major. D 4, half note; A 4, half note.');
    expect(read).toMatchObject({ answer_md: null, explanation_md: null, music_reveal: null });
    expect(JSON.stringify(read)).not.toContain('interval_between');

    dto = await play(lessonId, dto, (v) => v.type === 'exercise' && v.exercise.type === 'ear_training');
    const ear = current(dto);
    if (ear.type !== 'exercise') throw new Error('expected a listening question');
    expect(ear.exercise.music).toMatchObject({ answer_kind: 'interval', notation: null, hearing: true });
    expect(ear.exercise.music!.sound).toEqual({ tempo: 80, events: [{ at: 0, beats: 2, midi: [60] }, { at: 2, beats: 2, midi: [64] }] });
    expect(ear.exercise.music!.choices.map((c) => c.value)).toEqual(['minor third', 'major third', 'perfect fifth']);
    // Nothing that names the notes, draws them or states the key is in the step as sent.
    const sent = JSON.stringify(ear);
    for (const hidden of ['C4', 'E4', 'C 4', 'abc', 'clef', 'interval_between', '"key"']) expect(sent).not.toContain(hidden);
    expect(ear).toMatchObject({ answer_md: null, music_reveal: null });
  });

  it('grades practice answers by code: unreadable text is asked for again, a miss is told apart from a near miss, nothing becomes a receipt', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    let dto = await play(lessonId, await start(lessonId), (v) => v.type === 'exercise' && v.exercise.type === 'notation_read');
    const stepId = current(dto).id;
    const before = aiCalls();
    const answer = (text: string) => act(lessonId, { type: 'answer', response: { type: 'notation_read', text } });

    // Not an interval at all: nothing is stored, and the learner is told how to write one.
    const unreadable = await answer('quite far');
    expect([unreadable.status, (await unreadable.json()).error]).toEqual([409, "That couldn't be read as an answer here. Type the interval, such as major third or M3."]);
    expect((await answer('   ')).status).toBe(409);
    expect(services.db.select().from(attempts).all().filter((a) => a.context === 'practice')).toHaveLength(0);

    // The right sound under the wrong name: wrong, with a line that does not give the answer away.
    dto = await (await answer('diminished sixth')).json();
    let step = current(dto);
    if (step.type !== 'exercise') throw new Error('expected a practice question');
    expect(step.attempts.at(-1)).toMatchObject({ correct: false, score: 0, note: 'That is the right distance under a different name. Here the name follows the letters: count them again.' });
    expect(step).toMatchObject({ answer_md: null, explanation_md: null });
    expect(JSON.stringify(dto)).not.toContain('perfect fifth');

    // Plainly wrong, then right.
    dto = await (await answer('major third')).json();
    step = current(dto);
    if (step.type !== 'exercise') throw new Error('expected a practice question');
    expect(step.attempts.at(-1)).toMatchObject({ correct: false, note: null });
    dto = await (await answer('P5')).json();
    step = current(dto);
    if (step.type !== 'exercise') throw new Error('expected a practice question');
    expect(step.attempts.at(-1)).toMatchObject({ correct: true, score: 1 });
    expect(step).toMatchObject({ answer_md: 'perfect fifth', canContinue: true });

    const stored = services.db.select().from(attempts).all().filter((a) => a.context === 'practice');
    expect(stored.map((a) => (a.result as any).music)).toEqual([
      { correct: false, key: 'perfect fifth' },
      { correct: false, key: 'perfect fifth' },
      { correct: true, key: 'perfect fifth' },
    ]);
    expect(services.db.select().from(receipts).all()).toHaveLength(0);
    expect(aiCalls()).toBe(before);
    expect(stepId).toContain('.');
  });

  it('lets a listening question be skipped in practice: not marked, and what was played is then shown', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    let dto = await play(lessonId, await start(lessonId), (v) => v.type === 'exercise' && v.exercise.type === 'ear_training');
    // A question that is not about hearing can't be skipped this way.
    dto = await (await act(lessonId, { type: 'answer', response: { type: 'ear_training', text: '', skipped: true, plays: 0 } })).json();
    const step = current(dto);
    if (step.type !== 'exercise') throw new Error('expected a listening question');
    expect(step.attempts).toEqual([expect.objectContaining({ correct: false, skipped: true, score: null })]);
    expect(step).toMatchObject({ canContinue: true, answer_md: 'major third' });
    expect(step.music_reveal!.description).toBe('Treble clef, key of C major. C 4, half note; E 4, half note.');
    expect(step.music_reveal!.abc).toContain('C8 E8');
    expect(services.db.select().from(attempts).all().at(-1)).toMatchObject({ context: 'practice', result: { music: { skipped: true } } });
    expect(services.db.select().from(receipts).all()).toHaveLength(0);
    expect((await act(lessonId, { type: 'continue' })).status).toBe(200);
  });

  it('writes a code receipt for each check: right, a near miss, and a skipped listening question that is never a miss', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    const body = bodyOf(lessonId);
    let dto = await play(lessonId, await start(lessonId), (v) => v.type === 'verify');
    const theory = current(dto);
    if (theory.type !== 'verify') throw new Error('expected a check');
    expect(theory.exercise).toMatchObject({ type: 'music_theory', prompt_md: 'Which note is a major third above D?' });
    expect(theory.exercise.music).toMatchObject({ answer_kind: 'note', notation: null, sound: null, hearing: false });
    const graded = gradeCalls();

    // Unreadable text is refused; a real answer is stored before anything is said about it.
    expect((await act(lessonId, { type: 'answer', response: { type: 'music_theory', text: 'the black one' } })).status).toBe(409);
    dto = await (await act(lessonId, { type: 'answer', response: { type: 'music_theory', text: 'f sharp' } })).json();
    expect(current(dto)).toMatchObject({ type: 'verify', phase: 'confidence', result: null, answer_md: null });
    expect(services.db.select().from(receipts).all()).toHaveLength(0);
    dto = await (await act(lessonId, { type: 'confidence', value: 90 })).json();
    expect(current(dto)).toMatchObject({ type: 'verify', phase: 'graded', answer_md: 'F#', result: { grade: 'recalled', feedbackLine: 'Right.', criteria: [], ungradableReason: null } });
    const first = receiptsOf(theory.exercise.id);
    expect(first).toEqual([expect.objectContaining({ kind: 'encode', grade: 'recalled', modelGrade: 'recalled', score: 1, rating: 'easy', confidence: 90, graderIdentity: 'code', production: 'f sharp', rubricNotes: 'Checked against the key code computed with tonal.' })]);
    // The first rated receipt books the concept for review.
    const card = services.db.select().from(reviewCards).where(and(eq(reviewCards.skillId, skill.id), eq(reviewCards.nodeKey, 'n1'))).get()!;
    expect(card).toBeTruthy();

    // The listening check: skipped. It is stored, never asked how sure, and its receipt is "not measured".
    dto = await (await act(lessonId, { type: 'continue' })).json();
    const ear = current(dto);
    if (ear.type !== 'verify') throw new Error('expected the listening check');
    expect(ear.exercise).toMatchObject({ type: 'ear_training' });
    expect(ear.exercise.music!.hearing).toBe(true);
    expect(JSON.stringify(ear.exercise)).not.toMatch(/D4|A4|D 4|abc/);
    dto = await (await act(lessonId, { type: 'answer', response: { type: 'ear_training', text: '', skipped: true } })).json();
    const skipped = current(dto);
    if (skipped.type !== 'verify') throw new Error('expected the listening check');
    expect(skipped).toMatchObject({ phase: 'graded', confidence: null, answer_md: 'perfect fifth', result: { grade: 'ungradable', feedbackLine: 'You skipped this listening question, so it was not measured. It does not count against you.', ungradableReason: 'You skipped this listening question, so it was not measured. It does not count against you.' } });
    expect(skipped.music_reveal!.description).toBe('Treble clef, key of C major. D 4, half note; A 4, half note.');
    expect(receiptsOf(ear.exercise.id)).toEqual([expect.objectContaining({ kind: 'encode', grade: 'ungradable', rating: null, score: 0, graderIdentity: 'code', ungradableReason: 'You skipped this listening question, so it was not measured. It does not count against you.' })]);
    // Not measured means nothing moved: the concept stands where the right answer left it, and its card is untouched.
    expect(services.db.select().from(reviewCards).where(eq(reviewCards.id, card.id)).get()).toEqual(card);
    expect(services.db.select().from(nodes).where(and(eq(nodes.skillId, skill.id), eq(nodes.nodeKey, 'n1'))).get()!.state).toBe('learning');

    // The fact's check, answered with the right count of the wrong sign: a miss, with a line that helps.
    dto = await play(lessonId, await (await act(lessonId, { type: 'continue' })).json(), (v) => v.type === 'verify');
    const fact = current(dto);
    if (fact.type !== 'verify') throw new Error('expected the fact check');
    expect(fact.exercise.prompt_md).toBe('How many sharps or flats are in the key signature of A major?');
    await act(lessonId, { type: 'answer', response: { type: 'music_theory', text: '3 flats' } });
    dto = await (await act(lessonId, { type: 'confidence', value: null })).json();
    expect(current(dto)).toMatchObject({ phase: 'graded', answer_md: '3 sharps', result: { grade: 'lapsed', feedbackLine: 'That is the right count, but check whether they are sharps or flats.' } });
    expect(receiptsOf(fact.exercise.id)).toEqual([expect.objectContaining({ grade: 'lapsed', rating: 'again', score: 0, graderIdentity: 'code', confidence: null })]);

    // Every one of those was graded by code: the AI grader was never called.
    expect(gradeCalls()).toBe(graded);
    expect(body.exercises.filter((e) => e.type === 'free_recall')).toHaveLength(0);
  });

  it('a blank check is a miss by code, and grading it twice writes one receipt', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    let dto = await play(lessonId, await start(lessonId), (v) => v.type === 'verify');
    const step = current(dto);
    if (step.type !== 'verify') throw new Error('expected a check');
    await act(lessonId, { type: 'answer', response: { type: 'music_theory', text: '' } });
    dto = await (await act(lessonId, { type: 'confidence', value: 25 })).json();
    expect(current(dto)).toMatchObject({ phase: 'graded', result: { grade: 'lapsed', feedbackLine: 'No answer this time. The answer is below.' } });
    expect((await act(lessonId, { type: 'regrade' })).status).toBe(409);
    expect(receiptsOf(step.exercise.id)).toHaveLength(1);
  });
});

describe('reviews of a music procedure', () => {
  it('asks a fresh generated problem whose key tonal computes, graded with no AI call', async () => {
    let skill = await course();
    skill = await take(skill.id, 0);
    skill = await take(skill.id, 1); // Name an interval from its two notes
    const card = services.db.select().from(reviewCards).where(and(eq(reviewCards.skillId, skill.id), eq(reviewCards.nodeKey, 'n3'))).get()!;
    expect(card.source).toBe('variant_template');

    advance(3);
    const before = aiCalls();
    const res = await post('/api/reviews/start', { mode: 'standard', minutes: 30, skillId: skill.id });
    expect(res.status).toBe(201);
    let dto: ReviewPlayDto = await res.json();
    const seen: string[] = [];
    let answeredMusic = 0;
    for (let i = 0; i < 40 && !dto.view.completed; i++) {
      const item = dto.view.current!;
      if (item.phase === 'graded') {
        dto = await (await reviewAct(dto.id, { type: 'continue' })).json();
      } else if (item.phase === 'confidence') {
        dto = await (await reviewAct(dto.id, { type: 'confidence', value: 70 })).json();
      } else if (item.input === 'music') {
        expect(item.prompt_md).toMatch(/^Name the interval from [A-G] up to [A-G]\.$/);
        expect(item.music).toMatchObject({ answer_kind: 'interval', notation: null, sound: null, hearing: false });
        expect(item.result).toBeNull();
        seen.push(item.prompt_md);
        // Unreadable text is asked for again and stores nothing.
        const bad = await reviewAct(dto.id, { type: 'answer', text: 'a big one' });
        expect(bad.status).toBe(409);
        dto = await (await reviewAct(dto.id, { type: 'answer', text: musicBotAnswer(item.prompt_md, item.music!) })).json();
        answeredMusic++;
      } else {
        dto = await (await reviewAct(dto.id, { type: 'answer', text: 'the idea holds because of the reason it rests on' })).json();
      }
    }
    expect(answeredMusic).toBe(1);
    const review = services.db.select().from(receipts).all().filter((r) => r.kind === 'review' && r.nodeKey === 'n3');
    expect(review).toEqual([expect.objectContaining({ grade: 'recalled', rating: 'easy', confidence: 70, graderIdentity: 'code', score: 1, rubricNotes: 'Checked against the key code computed with tonal.' })]);
    const attempt = services.db.select().from(attempts).where(eq(attempts.id, review[0]!.attemptId)).get()!;
    expect(attempt.variant).toMatchObject({ stem: seen[0], present: 'words', answer: { kind: 'music_theory', mode: 'written' } });
    expect((attempt.variant as any).answer.value).toBe(review[0]!.production);
    // The card moved on, from that one receipt.
    const after = services.db.select().from(reviewCards).where(eq(reviewCards.id, card.id)).get()!;
    expect(after.dueAt).toBeGreaterThan(card.dueAt);
    expect(services.db.select().from(reviewLogs).where(eq(reviewLogs.cardId, card.id)).all()).toHaveLength(1);
    // The music review itself cost no AI call: the only calls in this sitting graded the recall questions of the first lesson.
    const during = services.db.select().from(aiCallLog).all().slice(before);
    expect(during.every((c) => c.taskId === 'answer.grade')).toBe(true);
    expect(during.length).toBe(services.db.select().from(receipts).all().filter((r) => r.kind === 'review' && r.graderIdentity !== 'code').length);
  });

  it('plays a listening problem as sound alone, and a skip is recorded as not measured and moves nothing', async () => {
    let skill = await course();
    skill = await take(skill.id, 0);
    skill = await take(skill.id, 1);
    skill = await take(skill.id, 2); // Recognize an interval by ear
    const card = services.db.select().from(reviewCards).where(and(eq(reviewCards.skillId, skill.id), eq(reviewCards.nodeKey, 'n4'))).get()!;
    expect(card.source).toBe('variant_template');

    advance(3);
    let dto: ReviewPlayDto = await (await post('/api/reviews/start', { mode: 'standard', minutes: 30, skillId: skill.id })).json();
    let heard = 0;
    for (let i = 0; i < 40 && !dto.view.completed; i++) {
      const item = dto.view.current!;
      if (item.phase === 'graded') {
        dto = await (await reviewAct(dto.id, { type: 'continue' })).json();
      } else if (item.phase === 'confidence') {
        dto = await (await reviewAct(dto.id, { type: 'confidence', value: 70 })).json();
      } else if (item.input === 'music' && item.music!.hearing) {
        heard++;
        expect(item.prompt_md).toBe('Listen to the two notes. What interval do you hear?');
        expect(item.music!.sound!.events).toHaveLength(2);
        expect(item.music!.choices.map((c) => c.value)).toEqual(['minor third', 'major third', 'perfect fourth', 'perfect fifth', 'octave']);
        expect(JSON.stringify(item.music)).not.toMatch(/[A-G][#b]?\d|abc|clef/);
        expect(item.music_reveal).toBeNull();
        dto = await (await reviewAct(dto.id, { type: 'answer', text: '', skipped: true })).json();
        const done = dto.view.current!;
        // Straight to the result: no "how sure" for something that was not attempted.
        expect(done).toMatchObject({ phase: 'graded', confidence: null, result: { grade: 'ungradable', nextDueAt: null, askAgain: false, ungradableReason: 'You skipped this listening question, so it was not measured. It does not count against you.' } });
        expect(done.result!.feedbackLine).toBe('You skipped this listening question, so it was not measured. It does not count against you.');
        // Everything heard is then there to read: the notes that were played, drawn and in words.
        expect(done.music_reveal!.description).toMatch(/^Treble clef, key of C major\. [A-G] \d, half note; /);
        expect(done.result!.answer_md).toMatch(/third|fourth|fifth|octave/);
      } else if (item.input === 'music') {
        dto = await (await reviewAct(dto.id, { type: 'answer', text: musicBotAnswer(item.prompt_md, item.music!) })).json();
      } else {
        dto = await (await reviewAct(dto.id, { type: 'answer', text: 'the idea holds because of the reason it rests on' })).json();
      }
    }
    expect(heard).toBe(1);
    const receipt = services.db.select().from(receipts).all().filter((r) => r.kind === 'review' && r.nodeKey === 'n4');
    expect(receipt).toEqual([expect.objectContaining({ grade: 'ungradable', rating: null, score: 0, graderIdentity: 'code', confidence: null })]);
    // Not a miss: the card keeps its schedule and no review is logged against it.
    expect(services.db.select().from(reviewCards).where(eq(reviewCards.id, card.id)).get()).toEqual(card);
    expect(services.db.select().from(reviewLogs).where(eq(reviewLogs.cardId, card.id)).all()).toHaveLength(0);
    expect(dto.view.summary).toMatchObject({ missed: 0 });
    expect(services.db.select().from(nodes).where(and(eq(nodes.skillId, skill.id), eq(nodes.nodeKey, 'n4'))).get()!.state).not.toBe('decaying');

    // It is still due, and heard this time it is graded by sound: any name for the same sound is right.
    advance(1);
    dto = await (await post('/api/reviews/start', { mode: 'standard', minutes: 30, skillId: skill.id })).json();
    const again = dto.view.current!;
    expect(again.input).toBe('music');
    dto = await (await reviewAct(dto.id, { type: 'answer', text: musicBotAnswer(again.prompt_md, again.music!) })).json();
    dto = await (await reviewAct(dto.id, { type: 'confidence', value: 50 })).json();
    expect(dto.view.current).toMatchObject({ phase: 'graded', result: { grade: 'recalled', feedbackLine: 'Right.' } });
    expect(services.db.select().from(reviewCards).where(eq(reviewCards.id, card.id)).get()!.dueAt).toBeGreaterThan(card.dueAt);
  });
});

describe('a practice ladder with music problems', () => {
  it('draws its problems from the music template, grades them by code, and lets only a listening problem be skipped', async () => {
    let skill = await course();
    skill = await take(skill.id, 0);

    // The written procedure: problems in words, typed. There is nothing to skip.
    const written = skill.lessons[1]!.id;
    let dto = await play(written, await start(written), (v) => v.type === 'ladder' && v.problem !== null);
    let step = current(dto);
    if (step.type !== 'ladder') throw new Error('expected the practice ladder');
    expect(step.problem!.stem).toMatch(/^Name the interval from [A-G] up to [A-G]\.$/);
    expect(step.problem!.music).toMatchObject({ answer_kind: 'interval', notation: null, sound: null, hearing: false });
    const noSkip = await act(written, { type: 'ladder_answer', text: '', skipped: true });
    expect([noSkip.status, (await noSkip.json()).error]).toEqual([409, 'Give your answer first.']);
    const unreadable = await act(written, { type: 'ladder_answer', text: 'far' });
    expect([unreadable.status, (await unreadable.json()).error]).toEqual([409, "That couldn't be read as an answer here. Type the interval, such as major third or M3."]);
    expect((await play(written, dto)).view!.completed).toBe(true);
    skill = await settled(skill.id);

    // The listening procedure: each problem is two notes to hear, with the template's own names to pick from.
    const heard = skill.lessons[2]!.id;
    dto = await play(heard, await start(heard), (v) => v.type === 'ladder' && v.problem !== null);
    step = current(dto);
    if (step.type !== 'ladder') throw new Error('expected the practice ladder');
    expect(step.problem).toMatchObject({ no: 1, stem: 'Listen to the two notes. What interval do you hear?' });
    expect(step.problem!.music).toMatchObject({ answer_kind: 'interval', notation: null, hearing: true });
    expect(step.problem!.music!.choices.map((c) => c.value)).toEqual(['minor third', 'major third', 'perfect fourth', 'perfect fifth', 'octave']);
    expect(JSON.stringify(step.problem)).not.toMatch(/[A-G][#b]?\d|abc|clef/);
    const key = musicBotAnswer(step.problem!.stem, step.problem!.music!);

    // A wrong answer is marked and the answer shown; the next problem is a new one.
    dto = await (await act(heard, { type: 'ladder_answer', text: 'minor second' })).json();
    step = current(dto);
    if (step.type !== 'ladder') throw new Error('expected the practice ladder');
    expect(step.results).toEqual([expect.objectContaining({ no: 1, given: 'minor second', correct: false, answer: key })]);
    expect(step.problem!.no).toBe(2);
    // A right answer, by ear.
    dto = await (await act(heard, { type: 'ladder_answer', text: musicBotAnswer(step.problem!.stem, step.problem!.music!) })).json();
    step = current(dto);
    if (step.type !== 'ladder') throw new Error('expected the practice ladder');
    expect(step.results.at(-1)).toMatchObject({ no: 2, correct: true });
    // A skip ends the practice there, with no mark against it.
    dto = await (await act(heard, { type: 'ladder_answer', text: '', skipped: true })).json();
    step = current(dto);
    if (step.type !== 'ladder') throw new Error('expected the practice ladder');
    expect(step.results.at(-1)).toMatchObject({ no: 3, correct: false, skipped: true, given: '' });
    expect(step).toMatchObject({ canContinue: true, problem: null });

    const stored = services.db.select().from(attempts).all().filter((a) => a.lessonId === heard && a.context === 'ladder');
    expect(stored.map((a) => a.result)).toEqual([
      expect.objectContaining({ correct: false, key }),
      expect.objectContaining({ correct: true }),
      { skipped: true, rung: expect.any(String) },
    ]);
    // Each stored answer keeps the problem it was for: the seed, the notes played and the computed key.
    expect(stored[0]!.variant).toMatchObject({ present: 'sound', answer: { kind: 'music_theory', value: key, mode: 'heard' }, spec: { events: [{ duration: 'h' }, { duration: 'h' }] } });
    // Practice on a ladder leaves no receipt, skipped or not.
    expect(services.db.select().from(receipts).all().filter((r) => r.nodeKey === 'n4')).toHaveLength(0);
  });
});

describe('a ladder problem is graded against a key worked out again', () => {
  it('ignores a key stored with the problem: the template and the seed decide', async () => {
    let skill = await course();
    skill = await take(skill.id, 0);
    const lessonId = skill.lessons[1]!.id;
    let dto = await play(lessonId, await start(lessonId), (v) => v.type === 'ladder' && v.problem !== null);
    let step = current(dto);
    if (step.type !== 'ladder') throw new Error('expected the practice ladder');
    const key = musicBotAnswer(step.problem!.stem, step.problem!.music!);

    // Spoil what is stored with the problem, as a bug or a hand-edited row might.
    const row = services.db.select().from(lessonProgress).where(eq(lessonProgress.lessonId, lessonId)).get()!;
    const state = structuredClone(row.state) as { steps: Record<string, { problem: { answer: string; variant: { answer: { value: string; key: unknown } } } }> };
    const stored = state.steps[step.id]!.problem;
    expect(stored.variant.answer.value).toBe(key);
    stored.answer = 'unison';
    stored.variant.answer = { ...stored.variant.answer, value: 'unison', key: { type: 'interval', name: '1P' } };
    services.db.update(lessonProgress).set({ state }).where(eq(lessonProgress.id, row.id)).run();

    // The spoiled key is not the answer; the computed one is.
    dto = await (await act(lessonId, { type: 'ladder_answer', text: 'unison' })).json();
    step = current(dto);
    if (step.type !== 'ladder') throw new Error('expected the practice ladder');
    expect(step.results.at(-1)).toMatchObject({ no: 1, given: 'unison', correct: false, answer: key });
    const attempt = services.db.select().from(attempts).all().filter((a) => a.lessonId === lessonId && a.context === 'ladder').at(-1)!;
    expect(attempt.result).toMatchObject({ correct: false, key });
    expect(attempt.variant).toMatchObject({ answer: { value: key } });
  });
});
