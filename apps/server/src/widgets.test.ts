// Widgets inside a lesson, through the real routes (spec/08 §8.3): nothing of a widget is sent
// before its prediction gate is answered, hidden parts arrive only after the learner commits, and
// every recall question goes through the same attempt, grading and receipt path as a verify item.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { MockAdapter } from '@pace/ai';
import { resolvePaths, WIDGETS, type LessonAction, type LessonOutput, type LessonPlayDto, type SkillDetailDto, type SkillInput, type StepView } from '@pace/core';
import { and, attempts, contentVersions, engineConfig, eq, lessons, nodes, receipts, reports, reviewCards } from '@pace/db';
import { botAction } from '../../../packages/core/src/testing';
import { createApp } from './app';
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
/** A Demo course whose name asks for the widget samples. With 60-minute sessions, les1 holds a concept and a fact. */
async function course(): Promise<SkillDetailDto> {
  const input: SkillInput = { requestText: 'Interactive explainers', goal: '', targetLevel: null, deadline: null, dailyMinutes: 60, daysPerWeek: 5, equipmentReported: '', priorExperience: '' };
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
const widgetsOf = (body: LessonOutput) => body.segments.flatMap((s) => (s.kind === 'resolve' && s.widget ? [{ segmentId: s.id, nodeKey: s.node_id, asset: s.widget }] : []));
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

beforeEach(async () => {
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-widgets-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock: new MockAdapter(), token: 'test-token' });
  services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  app = createApp({ launchSecret: null, services, port: PORT });
  profileId = '';
  profileId = (await (await post('/api/profiles', { displayName: 'Ada', ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 })).json()).id;
});
afterEach(() => services.close());

describe('widgets in a lesson', () => {

  it('keeps an alternative widget in a report snapshot and preserves its progress through a rewrite', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    let dto: LessonPlayDto = await (await post(`/api/lessons/${lessonId}/start`)).json();
    dto = await play(lessonId, dto, (v) => v.type === 'explain');
    await act(lessonId, { type: 'explain_differently' });
    dto = await (await act(lessonId, { type: 'explain_differently' })).json();
    const step = current(dto);
    await act(lessonId, { type: 'widget_input', input: { kind: 'guess', text: 'Saved before reporting' } });
    const before = bodyOf(lessonId).segments.find((s) => s.id === step.id)!;
    const made = await post(`/api/lessons/${lessonId}/report`, { stepId: step.id, reason: 'broken', note: 'The optional activity needs another example.' });
    expect(made.status).toBe(201);
    const report = services.db.select().from(reports).get()!;
    expect(report.evalCase.content).toMatchObject({ kind: 'segment', item: before });
    expect(report.evalCase.learner).toBeNull();
    await services.jobs.idle();
    expect(services.db.select().from(reports).where(eq(reports.id, report.id)).get()).toMatchObject({ status: 'replaced' });
    expect(bodyOf(lessonId).segments.find((s) => s.id === step.id)).toMatchObject({ alt_explanations: before.kind === 'resolve' ? before.alt_explanations : [] });
    dto = await (await call(`/api/lessons/${lessonId}`)).json();
    expect(current(dto)).toMatchObject({ type: 'explain', showing: 2, widget: { view: { guesses: ['Saved before reporting'] } } });
  });


  it('takes widget_input inside an alternative, saves it across switches and reloads, and adds no attempts or receipts', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    let dto: LessonPlayDto = await (await post(`/api/lessons/${lessonId}/start`)).json();
    dto = await play(lessonId, dto, (v) => v.type === 'explain');
    const initial = current(dto);
    const total = dto.view!.total;
    expect(initial).not.toHaveProperty('widget');
    expect((await act(lessonId, { type: 'widget_input', input: { kind: 'guess', text: 'early' } })).status).toBe(409);
    // The original visual alternative remains first; the optional activity is second.
    dto = await (await act(lessonId, { type: 'explain_differently' })).json();
    expect(current(dto)).toMatchObject({ type: 'explain', showing: 1 });
    expect(current(dto)).not.toHaveProperty('widget');
    expect((await act(lessonId, { type: 'widget_input', input: { kind: 'guess', text: 'wrong place' } })).status).toBe(409);
    dto = await (await act(lessonId, { type: 'explain_differently' })).json();
    expect(current(dto)).toMatchObject({ type: 'explain', showing: 2, widget: { view: { widget: 'worked_example_stepper', guesses: [], params: { result_md: null } } } });
    expect((await act(lessonId, { type: 'commit', text: 'no gate' })).status).toBe(409);
    expect((await act(lessonId, { type: 'widget_input', input: { kind: 'order', order: ['a'] } })).status).toBe(409);
    expect((await post(`/api/lessons/${lessonId}/act`, { action: { type: 'widget_input', input: { kind: 'eval' } } })).status).toBe(400);

    const sent = await act(lessonId, { type: 'widget_input', input: { kind: 'guess', text: 'Use ten percent first' } });
    expect(sent.status).toBe(200);
    dto = await sent.json();
    expect(current(dto)).toMatchObject({ widget: { view: { guesses: ['Use ten percent first'] } } });
    for (let i = 0; i < 3; i++) dto = await (await act(lessonId, { type: 'explain_differently' })).json();
    dto = await (await call(`/api/lessons/${lessonId}`)).json();
    expect(current(dto)).toMatchObject({ type: 'explain', showing: 2, widget: { view: { guesses: ['Use ten percent first'] } } });
    expect(dto.view!.total).toBe(total);
    expect(services.db.select().from(attempts).where(eq(attempts.lessonId, lessonId)).all()).toHaveLength(0);
    expect(services.db.select().from(receipts).where(eq(receipts.skillId, skill.id)).all()).toHaveLength(0);
    // It is still unfinished; continuing is always possible.
    dto = await (await act(lessonId, { type: 'continue' })).json();
    expect(current(dto).id).not.toBe(initial.id);
  });

  it('loads the live course map when only an alternative needs a minimap', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    const body = structuredClone(bodyOf(lessonId));
    const removedRecall = body.segments.flatMap((s) => s.kind === 'resolve' && s.widget?.widget === 'concept_minimap' ? s.widget.retrieval_prompts : []);
    body.segments = body.segments.filter((s) => s.kind !== 'resolve' || s.widget?.widget !== 'concept_minimap');
    body.exercises = body.exercises.filter((e) => !removedRecall.includes(e.id));
    const resolve = body.segments.find((s) => s.kind === 'resolve')!;
    if (resolve.kind !== 'resolve') throw new Error('expected explanation');
    resolve.alt_explanations = [{ format: 'interactive', content_md: 'See how this fits.', tts_script: null, assets: [], widget: {
      kind: 'widget', widget: 'concept_minimap', params: { focus: resolve.node_id, note_md: 'Your course now.' }, text_alternative: 'The idea, its prerequisites and what builds on it.',
    } }];
    const lesson = services.db.select().from(lessons).where(eq(lessons.id, lessonId)).get()!;
    services.db.update(contentVersions).set({ body }).where(eq(contentVersions.id, lesson.currentVersionId!)).run();
    services.db.update(nodes).set({ title: 'The live concept', state: 'learning' }).where(and(eq(nodes.skillId, skill.id), eq(nodes.nodeKey, resolve.node_id))).run();
    let dto: LessonPlayDto = await (await post(`/api/lessons/${lessonId}/start`)).json();
    dto = await play(lessonId, dto, (v) => v.type === 'explain');
    dto = await (await act(lessonId, { type: 'explain_differently' })).json();
    const step = current(dto);
    if (step.type !== 'explain' || step.widget?.view.widget !== 'concept_minimap') throw new Error('expected alternative minimap');
    expect(step.widget.view.map.focus).toEqual({ key: resolve.node_id, title: 'The live concept', state: 'learning' });
    expect(step.widget.view.map.after.length).toBeGreaterThan(0);
  });

  it('publishes a Demo lesson that uses the whole catalog, after the same checks and review as any lesson', async () => {
    const skill = await course();
    expect(skill.lessons[0]).toMatchObject({ status: 'ready' });
    const used = widgetsOf(bodyOf(skill.lessons[0]!.id)).map((w) => w.asset.widget);
    expect([...used].sort()).toEqual([...WIDGETS].sort());
  });

  it('sends nothing of a widget before its prediction gate is answered, and takes no input before then', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    const [first] = widgetsOf(bodyOf(lessonId));
    expect(first!.asset.widget).toBe('parameter_slider');
    let dto: LessonPlayDto = await (await post(`/api/lessons/${lessonId}/start`)).json();
    dto = await play(lessonId, dto, (v) => v.type === 'widget');

    const gate = current(dto);
    if (gate.type !== 'widget') throw new Error('expected the widget step');
    expect(gate).toMatchObject({ widget: 'parameter_slider', prediction: null, view: null, text_alternative: null, explain_prompt: null, ready: false, canContinue: false, assistance: 'after_grading' });
    // Not in this response, and not anywhere in the lesson as sent so far.
    const sent = JSON.stringify(dto);
    for (const hidden of ['Growth on growth', 'Yearly rate', first!.asset.explain_prompt, first!.asset.text_alternative]) expect(sent).not.toContain(hidden);

    expect((await act(lessonId, { type: 'continue' })).status).toBe(409);
    const early = await act(lessonId, { type: 'widget_input', input: { kind: 'guess', text: 'let me in' } });
    expect([early.status, (await early.json()).error]).toEqual([409, 'Have a go at the question first. A guess is enough.']);
    expect((await act(lessonId, { type: 'commit', text: '   ' })).status).toBe(409);

    dto = await (await act(lessonId, { type: 'commit', noIdea: true })).json();
    const open = current(dto);
    if (open.type !== 'widget') throw new Error('expected the widget step');
    expect(open).toMatchObject({ prediction: { text: '', noIdea: true }, ready: true, explain_prompt: first!.asset.explain_prompt, text_alternative: first!.asset.text_alternative, assistance: 'open', canContinue: false });
    expect(open.view).toEqual({ widget: 'parameter_slider', params: first!.asset.params });
    // The explanation comes before moving on; "not sure" counts.
    expect((await act(lessonId, { type: 'continue' })).status).toBe(409);
    dto = await (await act(lessonId, { type: 'commit', noIdea: true })).json();
    expect(current(dto)).toMatchObject({ type: 'widget', explanation: '', canContinue: true });
    expect((await act(lessonId, { type: 'commit', text: 'again' })).status).toBe(409);
    // A malformed input never reaches the session logic.
    for (const input of [{ kind: 'order', order: ['<script>'] }, { kind: 'values', values: ['1'] }, { kind: 'eval', code: '1' }, 'guess']) {
      expect((await post(`/api/lessons/${lessonId}/act`, { action: { type: 'widget_input', input } })).status).toBe(400);
    }
  });

  it('keeps a widget’s hidden parts on the server until the learner commits inside it', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    let dto: LessonPlayDto = await (await post(`/api/lessons/${lessonId}/start`)).json();
    const reach = async (name: string) => {
      dto = await play(lessonId, dto, (v) => v.type === 'widget' && v.widget === name);
      dto = await (await act(lessonId, { type: 'commit', text: 'my guess' })).json();
      return JSON.stringify(current(dto));
    };
    const send = async (input: unknown) => {
      const res = await post(`/api/lessons/${lessonId}/act`, { action: { type: 'widget_input', input } });
      if (res.status === 200) dto = (await res.json()) as LessonPlayDto;
      return res;
    };
    const step = () => current(dto) as Extract<StepView, { type: 'widget' }>;

    // The plot: the measured values and the note arrive only with the learner's own values.
    let sent = await reach('predict_reveal_plot');
    expect(sent).not.toMatch(/"value":(58|44|33)\b|flattens/);
    expect(step()).toMatchObject({ ready: false, explain_prompt: null });
    expect((await act(lessonId, { type: 'commit', text: 'skipping ahead' })).status).toBe(409);
    expect((await send({ kind: 'values', values: [10, 20] })).status).toBe(409);
    expect((await send({ kind: 'order', order: ['a', 'b', 'c'] })).status).toBe(409);
    expect((await send({ kind: 'values', values: [70, 60, 50] })).status).toBe(200);
    expect(JSON.stringify(step())).toMatch(/"value":58.*"value":44.*"value":33.*flattens/);
    expect(step()).toMatchObject({ ready: true, view: { yours: [70, 60, 50] } });
    expect((await send({ kind: 'values', values: [58, 44, 33] })).status).toBe(409);

    // The list: shuffled, with no reasons and no right order until an order has been checked.
    sent = await reach('drag_to_order');
    const list = step().view as Extract<NonNullable<ReturnType<typeof step>['view']>, { widget: 'drag_to_order' }>;
    const right = ['recall', 'check', 'rate', 'book'];
    expect(list.params.items.map((i) => i.id)).not.toEqual(right);
    expect(list.correct).toBeNull();
    expect(sent).not.toContain('strengthens the memory');
    expect((await send({ kind: 'order', order: ['recall', 'check', 'rate'] })).status).toBe(409);
    expect((await send({ kind: 'order', order: [...right].reverse() })).status).toBe(200);
    expect(step()).toMatchObject({ ready: true, view: { correct: right, tries: 1, last: [...right].reverse() } });
    expect(JSON.stringify(step())).toContain('strengthens the memory');

    // The worked example: one step per guess, the result after the last.
    sent = await reach('worked_example_stepper');
    expect(sent).not.toMatch(/Find 10%|Halve it|Add them|is \*\*12\*\*/);
    // Nor the questions for the later steps: each is sent when its turn comes.
    expect(sent).toContain('Which easy percentage would you find first?');
    expect(sent).not.toMatch(/How can you get the remaining part|What do you do with the two parts/);
    expect((await send({ kind: 'guess', text: 'ten percent first' })).status).toBe(200);
    expect(JSON.stringify(step())).toContain('How can you get the remaining part');
    expect(JSON.stringify(step())).toMatch(/Find 10%/);
    expect(JSON.stringify(step())).not.toMatch(/Halve it|Add them|is \*\*12\*\*/);
    expect(step().ready).toBe(false);
    await send({ kind: 'guess', text: '' });
    await send({ kind: 'guess', text: '' });
    expect(JSON.stringify(step())).toMatch(/Halve it.*Add them.*is \*\*12\*\*/);
    expect(step()).toMatchObject({ ready: true, view: { guesses: ['ten percent first', '', ''] } });
    expect((await send({ kind: 'guess', text: 'one more' })).status).toBe(409);
  });

  it('turns every recall question of every widget into a stored answer, a blind grade and a receipt', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    const body = bodyOf(lessonId);
    const widgets = widgetsOf(body);
    const recallIds = widgets.flatMap((w) => w.asset.retrieval_prompts);
    expect(recallIds).toHaveLength(16);
    const keys = recallIds.map((id) => (body.exercises.find((e) => e.id === id) as { answer: { model_answer_md: string } }).answer.model_answer_md);

    let dto: LessonPlayDto = await (await post(`/api/lessons/${lessonId}/start`)).json();
    const order: string[] = [];
    for (let i = 0; i < 400 && !dto.view!.completed; i++) {
      const step = current(dto);
      if (order.at(-1) !== step.id) order.push(step.id);
      // A recall question is a protected check: until it is graded its key is nowhere in the response.
      if (step.type === 'verify' && step.phase !== 'graded') {
        expect(step.assistance).toBe('after_grading');
        const sent = JSON.stringify(step);
        for (const key of keys.filter((k) => !JSON.stringify(dto.view!.steps.slice(0, -1)).includes(k))) expect(sent).not.toContain(key);
      }
      const res = await act(lessonId, botAction(step, body));
      expect(res.status, `${step.id}: ${JSON.stringify(step).slice(0, 160)}`).toBe(200);
      dto = await res.json();
    }
    expect(dto.view!.completed).toBe(true);

    // Each widget is followed at once by its own recall questions, in order.
    for (const w of widgets) {
      const at = order.indexOf(`${w.segmentId}.widget`);
      expect(order.slice(at - 1, at + 1 + w.asset.retrieval_prompts.length)).toEqual([w.segmentId, `${w.segmentId}.widget`, ...w.asset.retrieval_prompts.map((id) => `${w.segmentId}.${id}`)]);
    }

    const stored = services.db.select().from(attempts).where(eq(attempts.lessonId, lessonId)).all();
    const written = services.db.select().from(receipts).where(eq(receipts.skillId, skill.id)).all();
    for (const w of widgets) {
      for (const id of w.asset.retrieval_prompts) {
        const attempt = stored.find((a) => a.itemId === id);
        expect(attempt, id).toMatchObject({ context: 'verify', nodeKey: w.nodeKey, hintsUsed: 0, told: false, confidence: 70 });
        const receipt = written.filter((r) => r.itemId === id);
        expect(receipt, id).toHaveLength(1);
        // The same receipt a verify item writes: an encode receipt, graded against the rubric by the blind grader.
        expect(receipt[0]).toMatchObject({ kind: 'encode', attemptId: attempt!.id, nodeKey: w.nodeKey, grade: 'recalled', confidence: 70, production: 'the idea holds because of the reason' });
        expect(receipt[0]!.criteria.map((c) => c.criterion_id)).toEqual(['c1', 'c2']);
        expect(receipt[0]!.graderIdentity).toContain('mock');
      }
    }
    // 16 from the widgets, and the two verify items the lesson had anyway.
    expect(written.filter((r) => r.kind === 'encode')).toHaveLength(18);
    // Receipts, and nothing else, moved both concepts on and booked their reviews.
    for (const key of ['n1', 'n2']) {
      expect(services.db.select().from(nodes).where(and(eq(nodes.skillId, skill.id), eq(nodes.nodeKey, key))).get()?.state, key).toBe('learning');
      expect(services.db.select().from(reviewCards).where(and(eq(reviewCards.skillId, skill.id), eq(reviewCards.nodeKey, key))).all(), key).toHaveLength(1);
    }
  });

  it('grades "I don’t know" on a recall question as a lapse, with no AI call, and still writes the receipt', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    let dto: LessonPlayDto = await (await post(`/api/lessons/${lessonId}/start`)).json();
    dto = await play(lessonId, dto, (v) => v.type === 'verify');
    const step = current(dto);
    if (step.type !== 'verify') throw new Error('expected a recall question');
    const [first] = widgetsOf(bodyOf(lessonId));
    expect(step.exercise.id).toBe(first!.asset.retrieval_prompts[0]);
    // The widget it follows is in the lesson so far; the browser tucks it away while this is answered.
    expect(dto.view!.steps.at(-2)).toMatchObject({ type: 'widget', canContinue: true });

    await act(lessonId, { type: 'answer', response: { type: 'free_recall', text: '' } });
    dto = await (await act(lessonId, { type: 'confidence', value: null })).json();
    expect(current(dto)).toMatchObject({ type: 'verify', phase: 'graded', result: { grade: 'lapsed' }, assistance: 'open' });
    const receipt = services.db.select().from(receipts).where(eq(receipts.itemId, step.exercise.id)).get();
    expect(receipt).toMatchObject({ kind: 'encode', grade: 'lapsed', graderIdentity: 'code', confidence: null });
  });

  it('draws the minimap from the course as it stands, not from anything the model wrote', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    let dto: LessonPlayDto = await (await post(`/api/lessons/${lessonId}/start`)).json();
    dto = await play(lessonId, dto, (v) => v.type === 'widget' && v.widget === 'concept_minimap');
    dto = await (await act(lessonId, { type: 'commit', text: 'the idea before it' })).json();
    const step = current(dto);
    if (step.type !== 'widget' || step.view?.widget !== 'concept_minimap') throw new Error('expected the minimap');
    // By now the earlier widgets' recall questions have written receipts, so the concept is in progress.
    expect(step.view.map.focus).toMatchObject({ key: 'n1', state: 'learning' });
    expect(step.view.map.before).toEqual([]);
    expect(step.view.map.after.map((n) => [n.key, n.state])).toEqual([['n2', 'untouched']]);
    expect(step.view.params).toEqual({ note_md: 'This idea is the ground the next ones stand on.' });
  });
});
