// "Procedures, extended" (Phase 3) through the real routes, in Demo mode: an erroneous example and a
// "which method fits?" set inside a lesson, and step feedback on the cold solve and in a review.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { MockAdapter } from '@pace/ai';
import { isErroneous, resolvePaths, type ErroneousExample, type LessonAction, type LessonOutput, type LessonPlayDto, type ReviewPlayDto, type SkillDetailDto, type SkillInput, type StepView } from '@pace/core';
import { and, attempts, contentVersions, engineConfig, eq, lessons, nodes, receipts, reviewCards } from '@pace/db';
import { botAction } from '../../../packages/core/src/testing';
import { createApp } from './app';
import { createServices, type Services } from './services';

const PORT = 5317;
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));
const DAY = 86_400_000;
let services: Services;
let app: Hono;
let mock: MockAdapter;
let profileId: string;

type LooseResponse = Omit<Response, 'json'> & { json(): Promise<any> };
type Ladder = Extract<StepView, { type: 'ladder' }>;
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
/** A course whose first lesson is ready. With 60-minute sessions the second lesson holds the whole "First methods" unit. */
async function course(requestText: string): Promise<SkillDetailDto> {
  const input: SkillInput = { requestText, goal: '', targetLevel: null, deadline: null, dailyMinutes: 60, daysPerWeek: 5, equipmentReported: '', priorExperience: '' };
  const created: SkillDetailDto = await (await post('/api/skills', input)).json();
  await settled(created.id);
  await post(`/api/skills/${created.id}/confirm`);
  await settled(created.id);
  await post(`/api/skills/${created.id}/outline/approve`);
  return settled(created.id);
}
const act = (lessonId: string, action: LessonAction): Promise<LooseResponse> => post(`/api/lessons/${lessonId}/act`, { action });
const current = (dto: LessonPlayDto): StepView => dto.view!.steps.at(-1)!;
const ladder = (dto: LessonPlayDto): Ladder => {
  const step = current(dto);
  if (step.type !== 'ladder') throw new Error(`on a ${step.type} step, not a ladder`);
  return step;
};
const bodyOf = (lessonId: string): LessonOutput => {
  const lesson = services.db.select().from(lessons).where(eq(lessons.id, lessonId)).get()!;
  return services.db.select().from(contentVersions).where(eq(contentVersions.id, lesson.currentVersionId!)).get()!.body as LessonOutput;
};
async function start(lessonId: string): Promise<LessonPlayDto> {
  const res = await post(`/api/lessons/${lessonId}/start`);
  expect(res.status).toBe(200);
  return res.json();
}
/** Plays with the scripted learner until `stop` says so or the lesson ends. */
async function play(lessonId: string, dto: LessonPlayDto, stop: (v: StepView) => boolean = () => false, opts: { wrongFirst?: boolean } = {}): Promise<LessonPlayDto> {
  const body = bodyOf(lessonId);
  for (let i = 0; i < 400 && !dto.view!.completed && !stop(current(dto)); i++) {
    const res = await act(lessonId, botAction(current(dto), body, opts));
    if (res.status !== 200) throw new Error(`${current(dto).type}: ${(await res.json()).error}`);
    dto = await res.json();
  }
  return dto;
}
const ok = async (res: LooseResponse): Promise<LessonPlayDto> => {
  expect(res.status, res.status === 200 ? '' : JSON.stringify(await res.clone().json())).toBe(200);
  return res.json();
};
/** The second lesson of a course, ready to start: the first is played to the end, which gets the second written. */
async function methodLesson(requestText: string): Promise<{ skill: SkillDetailDto; lessonId: string }> {
  const skill = await course(requestText);
  const first = skill.lessons[0]!.id;
  await play(first, await start(first));
  const after = await settled(skill.id);
  expect(after.lessons[1]).toMatchObject({ status: 'ready' });
  return { skill: after, lessonId: after.lessons[1]!.id };
}
const nodeTitled = (skillId: string, part: string) => services.db.select().from(nodes).where(eq(nodes.skillId, skillId)).all().find((n) => n.title.includes(part))!;
const spotOf = (lessonId: string, nodeKey: string): ErroneousExample => bodyOf(lessonId).exercises.find((e): e is ErroneousExample => isErroneous(e) && e.node_id === nodeKey)!;
const calls = (task: string): number => mock.requests.filter((r) => r.taskId === task).length;
const percent = (stem: string): number => {
  const share = /What percentage of (\d+) is (\d+)/.exec(stem);
  if (share) return (Number(share[2]) / Number(share[1])) * 100;
  const m = /(\d+)% of (\d+)/.exec(stem)!;
  return (Number(m[1]) * Number(m[2])) / 100;
};
const advance = (days: number): void => { services.clock.offsetMs += days * DAY; };

beforeEach(async () => {
  mock = new MockAdapter();
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-procedures-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
  services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  app = createApp({ launchSecret: null, services, port: PORT });
  profileId = '';
  const body = { displayName: 'Ada', ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 };
  profileId = (await (await call('/api/profiles', { method: 'POST', body: JSON.stringify(body) })).json()).id;
});
afterEach(() => services.close());

describe('the sample course of a skill about methods', () => {
  it('has two methods that are told apart, each with an error bank and a template that names its steps', async () => {
    const skill = await course('Percentage methods');
    const [first, second] = [nodeTitled(skill.id, 'find a percentage of a number'), nodeTitled(skill.id, 'find what percentage one number is of another')];
    expect(first.practice).toMatchObject({ discriminates_from: [], error_bank: [{ error: 'Dividing by the percentage instead of by 100' }], variant_template: { steps: [{ name: 'tenth' }, { name: 'twentieth' }] } });
    expect(second.practice).toMatchObject({ discriminates_from: [first.nodeKey], error_bank: [{ error: 'Dividing the whole by the part' }], variant_template: { steps: [{ name: 'fraction' }] } });
  });

  it('leaves every other sample course as it was, apart from the steps on its percentage template', async () => {
    const skill = await course('Percentages and ratios');
    const all = services.db.select().from(nodes).where(eq(nodes.skillId, skill.id)).all();
    expect(all.filter((n) => n.kind === 'procedure' && n.title.includes('what percentage one number'))).toEqual([]);
    expect(nodeTitled(skill.id, 'find a percentage of a number').practice).toMatchObject({ discriminates_from: [], variant_template: { steps: [{ name: 'tenth' }, { name: 'twentieth' }] } });
  });
});

describe('an erroneous example in a lesson', () => {
  it('is published only after the blind solver found the same wrong step', async () => {
    const { lessonId } = await methodLesson('Percentage methods');
    const lesson = services.db.select().from(lessons).where(eq(lessons.id, lessonId)).get()!;
    const version = services.db.select().from(contentVersions).where(eq(contentVersions.id, lesson.currentVersionId!)).get()!;
    const spots = (version.body as LessonOutput).exercises.filter(isErroneous);
    expect(spots).toHaveLength(2);
    expect(version.status).toBe('published');
    for (const spot of spots) {
      expect(version.verification.solve?.resolutions.find((r) => r.item_id === spot.id)?.my_answer_md.split('\n')[0]).toBe('x2');
      expect(version.verification.solve?.comparison.find((c) => c.item_id === spot.id)).toEqual({ item_id: spot.id, agreement: 'match' });
    }
    // The solver was never sent which step is wrong.
    const solve = mock.requests.filter((r) => r.taskId === 'content.verify' && JSON.parse(r.inputJson).mode === 'solve').at(-1)!;
    expect(solve.inputJson).toContain('120 ÷ 30 = 4');
    for (const secret of ['"wrong"', '120 ÷ 100', 'fix_value', 'One percent is one hundredth']) expect(solve.inputJson, secret).not.toContain(secret);
  });

  it('is found and put right with a number, graded by code, with no AI call and no receipt', async () => {
    const { skill, lessonId } = await methodLesson('Percentage methods');
    const node = nodeTitled(skill.id, 'find a percentage of a number');
    let dto = await play(lessonId, await start(lessonId), (v) => v.type === 'ladder' && v.erroneous !== undefined);
    const spot = spotOf(lessonId, node.nodeKey);
    const before = { grade: calls('answer.grade'), receipts: services.db.select().from(receipts).all().length, state: node.state };

    // Nothing sent says which step is wrong, what it should be, or why.
    expect(ladder(dto)).toMatchObject({ problem: null, erroneous: { id: spot.id, phase: 'find', prompt_md: 'What is 30% of 120?', wrongStepId: null, fix_md: null, explanation_md: null } });
    for (const secret of ['"wrong"', '120 ÷ 100', 'One percent is one hundredth', '1.2']) expect(JSON.stringify(dto), secret).not.toContain(secret);
    expect((await act(lessonId, { type: 'ladder_answer', text: '36' })).status).toBe(409);

    dto = await ok(await act(lessonId, { type: 'erroneous_pick', stepId: 'x3' }));
    expect(ladder(dto).erroneous).toMatchObject({ phase: 'find', picks: [{ no: 3, correct: false }], wrongStepId: null });
    expect(JSON.stringify(dto)).not.toContain('120 ÷ 100');
    dto = await ok(await act(lessonId, { type: 'hint' }));
    dto = await ok(await act(lessonId, { type: 'erroneous_pick', stepId: 'x2' }));
    expect(ladder(dto).erroneous).toMatchObject({ phase: 'fix', wrongStepNo: 2, fixKind: 'number', fix_md: null });
    dto = await ok(await act(lessonId, { type: 'erroneous_fix', text: '4' }));
    expect(ladder(dto).erroneous).toMatchObject({ phase: 'fix', attempts: [{ correct: false }], fix_md: null });
    dto = await ok(await act(lessonId, { type: 'erroneous_fix', text: '1.2' }));
    expect(ladder(dto)).toMatchObject({ erroneous: { phase: 'done', attempts: [{ correct: false }, { correct: true }], fix_md: 'Find one percent of 120: 120 ÷ 100 = 1.2.', explanation_md: expect.stringContaining('one hundredth') }, problem: { no: 1 } });

    // Practice only: every answer is stored, none is graded by a model, and nothing about mastery moved.
    const stored = services.db.select().from(attempts).where(and(eq(attempts.lessonId, lessonId), eq(attempts.itemId, spot.id))).all();
    expect(stored.map((a) => a.context)).toEqual(['practice', 'practice', 'practice', 'practice']);
    expect(calls('answer.grade')).toBe(before.grade);
    expect(services.db.select().from(receipts).all()).toHaveLength(before.receipts);
    expect(nodeTitled(skill.id, 'find a percentage of a number').state).toBe(before.state);
  });

  it('put right in words goes to the blind grader as practice, which sees the solution and the fix but writes no receipt', async () => {
    const { skill, lessonId } = await methodLesson('Percentage methods');
    const node = nodeTitled(skill.id, 'find what percentage one number is of another');
    let dto = await play(lessonId, await start(lessonId), (v) => v.type === 'ladder' && v.nodeKey === node.nodeKey && v.erroneous !== undefined);
    const spot = spotOf(lessonId, node.nodeKey);
    const before = { grade: calls('answer.grade'), receipts: services.db.select().from(receipts).all().length };
    dto = await ok(await act(lessonId, { type: 'erroneous_pick', stepId: 'x2' }));
    expect(ladder(dto).erroneous).toMatchObject({ phase: 'fix', fixKind: 'text' });

    // Two words: the demo grader calls that a part answer, so the fix stays back and the learner may try again.
    dto = await ok(await act(lessonId, { type: 'erroneous_fix', text: 'Swap them' }));
    expect(ladder(dto)).toMatchObject({ problem: null, erroneous: { phase: 'fix', awaitingGrade: false, attempts: [{ correct: false, grade: 'partial', feedbackLine: null }], fix_md: null } });
    dto = await ok(await act(lessonId, { type: 'erroneous_fix', text: 'Divide the part by the whole, so ten divided by forty.' }));
    expect(ladder(dto)).toMatchObject({ erroneous: { phase: 'done', attempts: [{ correct: false }, { correct: true, grade: 'recalled' }], fix_md: 'Divide the part by the whole: 10 ÷ 40 = 0.25.' }, problem: { no: 1 } });

    expect(calls('answer.grade')).toBe(before.grade + 2);
    const sent = JSON.parse(mock.requests.filter((r) => r.taskId === 'answer.grade').at(-1)!.inputJson).items[0];
    expect(sent).toMatchObject({ kind: 'practice', production: 'Divide the part by the whole, so ten divided by forty.', item: { type: 'free_response', rubric: spot.rubric, answer_key: { model_answer_md: 'Divide the part by the whole: 10 ÷ 40 = 0.25.' } } });
    expect(sent.item.prompt_md).toContain('A worked solution, in which step 2 is wrong');
    expect(sent.item.prompt_md).toContain('2. Divide the whole by the part: 40 ÷ 10 = 4.');
    expect(services.db.select().from(receipts).all()).toHaveLength(before.receipts);
  });
});

describe('"which method fits?" in a lesson', () => {
  it('ends the newer method’s ladder with a mixed set, graded by code, with no receipt and no AI call', async () => {
    const { skill, lessonId } = await methodLesson('Percentage methods');
    const [first, second] = [nodeTitled(skill.id, 'find a percentage of a number'), nodeTitled(skill.id, 'find what percentage one number is of another')];
    let dto = await play(lessonId, await start(lessonId), (v) => v.type === 'ladder' && v.mixed !== undefined);
    // The first method has been taught by now: its check from memory is on record.
    expect(nodeTitled(skill.id, 'find a percentage of a number').state).toBe('learning');
    const step = ladder(dto);
    expect(step).toMatchObject({ nodeKey: second.nodeKey, canContinue: false, problem: null, mixed: { total: 4, problem: { no: 1, picked: null }, results: [] } });
    expect(step.mixed!.methods.map((m) => m.title).sort()).toEqual([first.title, second.title].sort());
    const before = { all: mock.requests.length, receipts: services.db.select().from(receipts).all().length, state: nodeTitled(skill.id, second.title).state, cards: services.db.select().from(reviewCards).all().map((c) => c.dueAt) };

    // Problem 1: the wrong method first. It is marked, the right one is named, and the problem is still solved.
    const stem = step.mixed!.problem!.stem;
    const fits = /^What percentage of/.test(stem) ? second : first;
    const other = fits === first ? second : first;
    expect((await act(lessonId, { type: 'method_answer', text: '1' })).status).toBe(409);
    dto = await ok(await act(lessonId, { type: 'method_pick', key: other.nodeKey }));
    expect(ladder(dto).mixed!.problem).toMatchObject({ no: 1, picked: { key: other.nodeKey, right: false, method: fits.title } });
    dto = await ok(await act(lessonId, { type: 'method_answer', text: String(percent(stem)) }));
    expect(ladder(dto).mixed).toMatchObject({ problem: { no: 2, picked: null }, results: [{ no: 1, pickedRight: false, correct: true, method: fits.title }] });

    dto = await play(lessonId, dto, (v) => v.type !== 'ladder' || v.canContinue);
    const done = ladder(dto);
    expect(done.mixed!.results.map((r) => [r.pickedRight, r.correct])).toEqual([[false, true], [true, true], [true, true], [true, true]]);
    // Two problems from each method.
    expect(done.mixed!.results.filter((r) => r.method === first.title)).toHaveLength(2);

    const stored = services.db.select().from(attempts).where(eq(attempts.lessonId, lessonId)).all().filter((a) => a.itemId.includes('#mix'));
    expect(stored.map((a) => [a.context, a.nodeKey])).toEqual(Array(4).fill(['ladder', second.nodeKey]));
    expect(mock.requests).toHaveLength(before.all);
    expect(services.db.select().from(receipts).all()).toHaveLength(before.receipts);
    expect(nodeTitled(skill.id, second.title).state).toBe(before.state);
    expect(services.db.select().from(reviewCards).all().map((c) => c.dueAt)).toEqual(before.cards);

    // The lesson then carries on to its end as usual.
    dto = await play(lessonId, dto);
    expect(dto).toMatchObject({ status: 'done', view: { completed: true } });
  });

  it('is left out while the sibling has not been taught', async () => {
    const { skill, lessonId } = await methodLesson('Percentage methods');
    const [first, second] = [nodeTitled(skill.id, 'find a percentage of a number'), nodeTitled(skill.id, 'find what percentage one number is of another')];
    let dto = await play(lessonId, await start(lessonId), (v) => v.type === 'ladder' && v.nodeKey === second.nodeKey);
    // As if the first method had been skipped: it has no graded answer to its name.
    services.db.update(nodes).set({ state: 'frontier' }).where(eq(nodes.id, first.id)).run();
    dto = await play(lessonId, dto, (v) => v.type !== 'ladder' || v.canContinue);
    expect(ladder(dto)).toMatchObject({ nodeKey: second.nodeKey, canContinue: true });
    expect(ladder(dto)).not.toHaveProperty('mixed');
  });

  it('is not part of a sample course with one method', async () => {
    const { lessonId } = await methodLesson('Percentages and ratios');
    let dto = await start(lessonId);
    const seen: StepView[] = [];
    for (let i = 0; i < 400 && !dto.view!.completed; i++) {
      seen.push(current(dto));
      dto = await ok(await act(lessonId, botAction(current(dto), bodyOf(lessonId))));
    }
    expect(seen.some((v) => v.type === 'ladder')).toBe(true);
    for (const v of seen) {
      expect(v).not.toHaveProperty('erroneous');
      expect(v).not.toHaveProperty('mixed');
    }
  });
});

describe('step feedback', () => {
  it('on the cold solve names the first wrong step, and the final answer alone decides', async () => {
    const { lessonId } = await methodLesson('Percentages and ratios');
    let dto = await play(lessonId, await start(lessonId), (v) => v.type === 'ladder' && v.rung === 'L4' && v.problem !== null);
    const problem = ladder(dto).problem!;
    expect(problem.steps).toEqual([{ name: 'tenth', label: 'Ten percent of the number' }, { name: 'twentieth', label: 'Five percent of the number' }]);
    const n = Number(/of (\d+)/.exec(problem.stem)![1]);
    // The keys of the steps are not in anything sent before the answer.
    expect(JSON.stringify(ladder(dto).problem)).not.toContain(`"value"`);
    const before = mock.requests.length;

    dto = await ok(await act(lessonId, { type: 'ladder_answer', text: String(percent(problem.stem)), steps: [{ name: 'tenth', text: String(n / 10 + 2) }, { name: 'twentieth', text: String(n / 20) }] }));
    expect(ladder(dto).results.at(-1)).toMatchObject({
      rung: 'L4',
      correct: true,
      stepNote: `The answer is right; step 1 was not. Step 1 (Ten percent of the number) should be ${n / 10}.`,
      steps: [{ no: 1, correct: false }, { no: 2, correct: true }],
    });
    expect(ladder(dto).canContinue).toBe(true);
    expect(mock.requests).toHaveLength(before);
    const stored = services.db.select().from(attempts).where(eq(attempts.lessonId, lessonId)).all().filter((a) => a.context === 'ladder').at(-1)!;
    expect(stored.result).toMatchObject({ correct: true, rung: 'L4', steps: { firstWrong: { no: 1, value: String(n / 10) } } });
    expect((await act(lessonId, { type: 'ladder_answer', text: '1', steps: Array(7).fill({ name: 'tenth', text: '1' }) })).status).toBe(400);
  });

  it('in a review of a templated procedure comes from code, with no AI call, and does not change the grade or the schedule', async () => {
    const { skill, lessonId } = await methodLesson('Percentages and ratios');
    await play(lessonId, await start(lessonId));
    const node = nodeTitled(skill.id, 'find a percentage of a number');
    const card = () => services.db.select().from(reviewCards).all().find((c) => c.nodeKey === node.nodeKey)!;
    expect(card().source).toBe('variant_template');
    // Only this card is asked, so the test does not depend on the order of a sitting.
    services.db.update(reviewCards).set({ suspended: true }).run();
    services.db.update(reviewCards).set({ suspended: false }).where(eq(reviewCards.id, card().id)).run();
    advance(4);

    const review = async (steps: (n: number) => { name: string; text: string }[] | undefined, final: (right: number) => string) => {
      let dto: ReviewPlayDto = await (await post('/api/reviews/start', { mode: 'standard', minutes: 20 })).json();
      const item = dto.view.current!;
      expect(item).toMatchObject({ input: 'number', phase: 'answer', result: null, steps: [{ name: 'tenth', label: 'Ten percent of the number' }, { name: 'twentieth', label: 'Five percent of the number' }] });
      const n = Number(/of (\d+)/.exec(item.prompt_md)![1]);
      const before = mock.requests.length;
      dto = await (await post(`/api/reviews/${dto.id}/act`, { action: { type: 'answer', text: final(percent(item.prompt_md)), steps: steps(n) } })).json();
      // Recall first: nothing about the steps is sent before the answer is graded.
      expect(dto.view.current).toMatchObject({ phase: 'confidence', result: null });
      expect(JSON.stringify(dto.view)).not.toContain('should be');
      dto = await (await post(`/api/reviews/${dto.id}/act`, { action: { type: 'confidence', value: 70 } })).json();
      expect(mock.requests).toHaveLength(before);
      const result = dto.view.current!.result!;
      await post(`/api/reviews/${dto.id}/act`, { action: { type: 'continue' } });
      return { result, n };
    };

    // A wrong step with a right final answer: the review is recalled, and the step is named.
    const dueBefore = card().dueAt;
    const first = await review((n) => [{ name: 'tenth', text: String(n / 10) }, { name: 'twentieth', text: String(n / 20 + 3) }], String);
    expect(first.result).toMatchObject({
      grade: 'recalled',
      stepNote: `The answer is right; step 2 was not. Step 2 (Five percent of the number) should be ${first.n / 20}.`,
      steps: [{ no: 1, correct: true }, { no: 2, correct: false }],
    });
    expect(first.result.nextDueAt).toBeGreaterThan(dueBefore);
    const receipt = services.db.select().from(receipts).all().filter((r) => r.nodeKey === node.nodeKey && r.kind === 'review').at(-1)!;
    expect(receipt).toMatchObject({ grade: 'recalled', rating: 'easy' });
    expect(receipt.graderIdentity).toBe('code');

    // Right steps with a wrong final answer: the review is a miss all the same.
    advance(10);
    // One more than the right answer, whatever it is: a fixed wrong number is right once in a while (5% of 20 is 1).
    const second = await review((n) => [{ name: 'tenth', text: String(n / 10) }], (right) => String(right + 1));
    expect(second.result).toMatchObject({ grade: 'lapsed', stepNote: 'The steps you entered are right, but the final answer is not.' });

    // No steps entered: exactly the result a review always gave.
    advance(10);
    const third = await review(() => undefined, String);
    expect(third.result.grade).toBe('recalled');
    expect(third.result).not.toHaveProperty('stepNote');
    expect(third.result).not.toHaveProperty('steps');
  });
});
