import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { MockAdapter, demoProfile } from '@pace/ai';
import { checkProfileAnalysis, FORMAT_ITEMS, learnerContext, nextSpanTrial, profileAnalyzeInput, resolvePaths, teachingDefaults, type ActivityDto, type AssessmentMetrics, type Part2Responses, type Part3Responses, type SpanAttempt, type HowYouLearnDto, type LessonOutput, type LessonPlayDto, type SkillDetailDto, type SkillInput } from '@pace/core';
import { aiCallLog, assessments, contentVersions, engineConfig, eq, learnerProfiles, lessons, profiles, type IntakeJson } from '@pace/db';
import { botAction } from '../../../packages/core/src/testing';
import { createApp } from './app';
import { createServices, type Services } from './services';

const PORT = 5317;
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));
let services: Services;
let app: Hono;
let mock: MockAdapter;
let profileId: string;

type LooseResponse = Omit<Response, 'json'> & { json(): Promise<any> };
const call = (path: string, init: RequestInit & { profile?: string | null } = {}): Promise<LooseResponse> => {
  const headers = new Headers(init.headers);
  headers.set('host', `127.0.0.1:${PORT}`);
  headers.set('x-pace-token', services.token);
  const profile = init.profile === undefined ? profileId : init.profile;
  if (profile) headers.set('x-pace-profile', profile);
  if (init.body) headers.set('content-type', 'application/json');
  return Promise.resolve(app.request(`http://127.0.0.1:${PORT}${path}`, { ...init, headers })) as Promise<LooseResponse>;
};
const post = (path: string, body: unknown = {}) => call(path, { method: 'POST', body: JSON.stringify(body) });
const newProfile = async (name: string): Promise<string> => {
  const body = { displayName: name, ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 };
  return (await (await call('/api/profiles', { method: 'POST', body: JSON.stringify(body), profile: null })).json()).id;
};
const page = async (profile?: string): Promise<HowYouLearnDto> => (await call('/api/learning-profile', profile ? { profile } : {})).json();
/** Answers that favor pictures and trying things, with two accommodations. */
const intake = (over: Partial<IntakeJson> = {}): IntakeJson => ({
  goals: 'Read menus and chat a little on a trip next spring.',
  drivers: ['trip', 'curiosity'],
  goal_orientation: 'mastery',
  daily_minutes: 20,
  focus_minutes: 15,
  tone: 'neutral',
  format_items: Object.fromEntries(FORMAT_ITEMS.map((i) => [i.id, i.format === 'visual' ? 5 : i.format === 'interactive' ? 4 : 2])),
  structure: 'guided',
  big_picture_first: true,
  momentum_lines: false,
  accommodations: ['extended_time', 'larger_text'],
  ...over,
});
const trait = (dto: HowYouLearnDto, id: string) => dto.traits.find((t) => t.id === id)!;
const flags = { pauses: 0, tabSwitches: 0, timeouts: 0, accommodations: ['made_up_by_the_browser'] };
/** Runs one adaptive span the way the screen does, answering right up to `knows` items long. */
function span(sequences: Record<number, number[][]>, mode: 'forward' | 'backward', knows: number): SpanAttempt[] {
  const attempts: SpanAttempt[] = [];
  for (let trial = nextSpanTrial(sequences, attempts, mode); trial; trial = nextSpanTrial(sequences, attempts, mode)) {
    const right = mode === 'backward' ? [...trial.sequence].reverse() : trial.sequence;
    attempts.push({ length: trial.length, index: trial.index, response: trial.length <= knows ? right : [], ms: 1500, timedOut: false });
  }
  return attempts;
}
const startActivity = async (part: string): Promise<ActivityDto> => (await post(`/api/learning-profile/activities/${part}/start`)).json();
const finish = (id: string, responses: unknown) => post(`/api/learning-profile/activities/${id}/finish`, { responses });
/** The memory activity as a learner with a given span and word recall would do it. */
function memoryRun(a: ActivityDto, knows: number, words: number, spatial = true): Part2Responses {
  if (a.part !== 'memory') throw new Error('not the memory activity');
  return {
    wordTrials: [0, 1, 2].map(() => ({ recalled: a.plan.words.slice(0, words), ms: 20_000 })),
    forward: span(a.plan.digitsForward, 'forward', knows),
    backward: span(a.plan.digitsBackward, 'backward', knows - 1),
    spatial: spatial ? span(a.plan.spatial, 'forward', knows - 1) : 'not_measured',
    flags,
  };
}

function boot(options: ConstructorParameters<typeof MockAdapter>[0] = {}): void {
  mock = new MockAdapter(options);
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-profile-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
  services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  app = createApp({ launchSecret: null, services, port: PORT });
}

beforeEach(async () => {
  boot();
  profileId = await newProfile('Ada');
});
afterEach(() => services.close());

describe('How you learn', () => {
  it('starts with nothing assumed, and offers the questionnaire', async () => {
    const dto = await page();
    expect(dto).toMatchObject({ assessed: false, intake: null, traits: [], playbook: [], complete: false, summary: { state: 'none' } });
    expect(dto.form.formatItems).toHaveLength(10);
    expect(dto.form.formatItems[0]).toEqual({ id: 'f1', text: expect.any(String) });
    // Until then every AI task is told the learner has not been assessed.
    expect(learnerContext(services.db, profileId)).toMatchObject({ profile_status: 'not_assessed', traits: {}, playbook_directives: [] });
    expect(teachingDefaults(services.db, profileId)).toMatchObject({ chunk_size: 4, feedback_style: 'hint_ladder', tone: 'warm and plain' });
  });

  it('makes a usable profile the moment part 1 is saved, then words it', async () => {
    const res = await post('/api/learning-profile/intake', { intake: intake() });
    expect(res.status).toBe(201);
    let dto: HowYouLearnDto = await res.json();
    // Usable at once: every trait has a status and plain words, before any AI call has finished.
    expect(dto).toMatchObject({ assessed: true, summary: { state: 'writing', md: null }, complete: false });
    expect(dto.traits).toHaveLength(11);
    expect(dto.traits.every((t) => t.plain.length > 20)).toBe(true);
    expect(trait(dto, 'motivation')).toMatchObject({ status: 'settled', statusLabel: 'Settled' });
    expect(trait(dto, 'accommodations').status).toBe('settled');
    expect(trait(dto, 'retention')).toMatchObject({ status: 'waiting', statusLabel: 'Waiting for your first reviews' });
    expect(trait(dto, 'working_memory')).toMatchObject({ status: 'unknown', statusLabel: 'Still learning about you', core: true });
    expect(trait(dto, 'format_mix').statusLabel).toBe('Still learning about you');
    // Nothing on the page is a score or a percentage.
    expect(JSON.stringify(dto.traits)).not.toMatch(/\d+%|percentile|score/i);
    expect(dto.playbook.length).toBeGreaterThanOrEqual(5);

    await services.jobs.idle();
    dto = await page();
    expect(dto.summary).toMatchObject({ state: 'ready', error: null });
    expect(dto.summary.md).toContain('how the app will teach you');
    expect(dto.playbook).toContain('Offer extended time on any timed item.');
    expect(services.db.select().from(aiCallLog).all().filter((c) => c.taskId === 'profile.analyze')).toHaveLength(1);

    // The accommodations and the daily time took effect on the profile itself.
    const person = services.db.select().from(profiles).where(eq(profiles.id, profileId)).get()!;
    expect(person).toMatchObject({ dailyMinutesDefault: 20, settings: { extendedTime: true, textScale: 1.15, momentumLines: false, focusProfile: false } });
    // From now on every AI task is told what the learner said, and lessons use it.
    const told = learnerContext(services.db, profileId);
    expect(told).toMatchObject({ profile_status: 'assessed', accommodations: expect.arrayContaining(['extended_time', 'larger_text']) });
    expect(told.traits.feedback_style).toEqual({ value: { style: 'hint_ladder', tone: 'neutral' }, status: 'early_hint' });
    expect(told.traits.format_mix!.value).toEqual({ primary: ['text', 'visual', 'interactive'], keep_for_engagement: ['visual', 'interactive'] });
    expect(told.playbook_directives.length).toBeGreaterThanOrEqual(5);
    expect(teachingDefaults(services.db, profileId)).toMatchObject({ chunk_size: 4, tone: 'even and plain', keep_for_engagement: ['visual', 'interactive'], session_minutes: 15 });
  });

  it('refuses answers that are missing or out of range, and needs a profile', async () => {
    const missing = intake();
    delete missing.format_items.f3;
    expect((await post('/api/learning-profile/intake', { intake: missing })).status).toBe(400);
    expect((await post('/api/learning-profile/intake', { intake: intake({ tone: 'sarcastic' as IntakeJson['tone'] }) })).status).toBe(400);
    expect((await post('/api/learning-profile/intake', { intake: intake({ format_items: { ...intake().format_items, f1: 9 } }) })).status).toBe(400);
    expect((await post('/api/learning-profile/intake', { intake: intake({ accommodations: ['telepathy'] }) })).status).toBe(400);
    expect((await call('/api/learning-profile', { profile: null })).status).toBe(400);
    expect(services.db.select().from(learnerProfiles).all()).toHaveLength(0);
  });

  it('does not let the model overrule what the learner said, or invent a measurement', async () => {
    services.close();
    let reply: (input: any) => any = (input) => {
      const out = demoProfile(input) as any;
      out.traits.feedback_style.value.tone = 'blunt';
      out.traits.working_memory.value.recommended_chunk_size = 7;
      out.traits.working_memory.needs_evidence = false;
      return out;
    };
    boot({ fixtures: { 'profile.analyze': (input: any) => reply(input) } });
    profileId = await newProfile('Ada');
    await post('/api/learning-profile/intake', { intake: intake() });
    await services.jobs.idle();
    let dto = await page();
    // The summary failed, but the profile is whole: the learner's tone, the unmeasured default.
    expect(dto.summary).toMatchObject({ state: 'failed', md: null, error: expect.stringContaining('couldn\'t be written') });
    expect(teachingDefaults(services.db, profileId)).toMatchObject({ chunk_size: 4, tone: 'even and plain' });
    expect(trait(dto, 'working_memory').status).toBe('unknown');
    // The first try and two repairs were all sent back.
    expect(services.db.select().from(aiCallLog).all().filter((c) => c.taskId === 'profile.analyze').length).toBe(3);

    // Asking again, with a model that behaves, fills the summary in.
    reply = demoProfile;
    expect((await post('/api/learning-profile/summary')).status).toBe(200);
    await services.jobs.idle();
    dto = await page();
    expect(dto.summary.state).toBe('ready');
    // A note under "That's not right" is kept and shown back; it changes no value. The summary can then be written afresh.
    expect((await post('/api/learning-profile/traits/working_memory/note', { note: 'I can take in more than this at once.' })).status).toBe(201);
    expect((await post('/api/learning-profile/traits/telepathy/note', { note: 'x' })).status).toBe(404);
    expect((await post('/api/learning-profile/traits/working_memory/note', { note: '' })).status).toBe(400);
    dto = await page();
    expect(trait(dto, 'working_memory')).toMatchObject({ status: 'unknown', note: { text: 'I can take in more than this at once.' } });
    expect(teachingDefaults(services.db, profileId).chunk_size).toBe(4);
    const refresh = await post('/api/learning-profile/summary');
    expect(refresh.status).toBe(200);
    expect((await refresh.json()).summary.state).toBe('writing');
    expect((await post('/api/learning-profile/summary')).status).toBe(409);
    await services.jobs.idle();
    // The model was shown the note, as evidence to weigh.
    const sent = JSON.parse(mock.requests.filter((r) => r.taskId === 'profile.analyze').at(-1)!.inputJson);
    expect(JSON.stringify(sent)).toContain('I can take in more than this at once.');
    expect((await page()).summary.state).toBe('ready');
  });

  it('holds the model to the safe defaults and to the learner\'s own limits', async () => {
    await post('/api/learning-profile/intake', { intake: intake({ daily_minutes: 60, focus_minutes: 10, accommodations: ['focus_profile', 'larger_text'] }) });
    await services.jobs.idle();
    const row = services.db.select().from(learnerProfiles).get()!;
    const input = profileAnalyzeInput(services.db, row);
    expect(input.defaults).toMatchObject({ session_minutes_cap: 10, primary_formats: ['text', 'visual', 'interactive'], feedback_style: 'hint_ladder' });
    const good = demoProfile(input) as any;
    expect(checkProfileAnalysis(good, input)).toEqual([]);
    const bad = (change: (out: any) => void): string[] => {
      const out = structuredClone(good);
      change(out);
      return checkProfileAnalysis(out, input);
    };
    // A session longer than the learner can concentrate, or than the Focus profile allows.
    expect(bad((o) => { o.traits.session_shape.value = { session_minutes: 60, break_every_minutes: 60 }; })).toEqual([
      'traits.session_shape.value.session_minutes: at most 10, from the learner\'s time, focus span and accommodations',
      'traits.session_shape.value.break_every_minutes: at most 10, the learner\'s focus span',
    ]);
    // No experiment has run: hints one step at a time, and a mix of formats, whatever the model would like.
    expect(bad((o) => { o.traits.feedback_style.value.style = 'worked_solution'; })).toEqual(['traits.feedback_style.value.style: "hint_ladder" until the learner\'s lessons show otherwise']);
    expect(bad((o) => { o.traits.format_mix.value.primary = ['visual']; })[0]).toMatch(/lead with the balanced mix/);
    // A summary well outside the asked-for length is sent back.
    expect(bad((o) => { o.summary_for_learner_md = Array.from({ length: 100 }, () => 'word').join(' '); })[0]).toMatch(/100 words; write 120 to 200/);
    expect(bad((o) => { o.summary_for_learner_md = Array.from({ length: 250 }, () => 'word').join(' ') + ' padding'.repeat(5); })[0]).toMatch(/write 120 to 200/);
    // What the learner ticked as their reasons is kept as ticked, with the model's wording beside it.
    expect(row.traits.motivation.value).toMatchObject({ drivers: ['trip', 'curiosity'], in_words: ['trip', 'curiosity'] });
    expect(teachingDefaults(services.db, profileId).session_minutes).toBe(10);

    // Unticking larger text undoes it.
    expect(services.db.select().from(profiles).get()!.settings.textScale).toBe(1.15);
    await post('/api/learning-profile/intake', { intake: intake({ accommodations: ['focus_profile'] }) });
    await services.jobs.idle();
    expect(services.db.select().from(profiles).get()!.settings).toMatchObject({ textScale: 1, focusProfile: true });
    expect(learnerContext(services.db, profileId).accommodations).not.toContain('larger_text');
  });

  it('counts confidence and first tries from receipts, and keeps one profile per person', async () => {
    await post('/api/learning-profile/intake', { intake: intake({ accommodations: [] }) });
    await services.jobs.idle();
    expect(trait(await page(), 'calibration')).toMatchObject({ status: 'unknown', evidence: null });

    // One lesson taken: its checks carry "how sure" picks.
    const skillBody: SkillInput = { requestText: 'Percentages and ratios', goal: '', targetLevel: null, deadline: null, dailyMinutes: 60, daysPerWeek: 5, equipmentReported: '', priorExperience: '' };
    const created: SkillDetailDto = await (await post('/api/skills', skillBody)).json();
    await services.jobs.idle();
    await post(`/api/skills/${created.id}/confirm`);
    await services.jobs.idle();
    await post(`/api/skills/${created.id}/outline/approve`);
    await services.jobs.idle();
    const skill: SkillDetailDto = await (await call(`/api/skills/${created.id}`)).json();
    const lessonId = skill.lessons[0]!.id;
    const lesson = services.db.select().from(lessons).where(eq(lessons.id, lessonId)).get()!;
    const body = services.db.select().from(contentVersions).where(eq(contentVersions.id, lesson.currentVersionId!)).get()!.body as LessonOutput;
    let play: LessonPlayDto = await (await post(`/api/lessons/${lessonId}/start`)).json();
    for (let i = 0; i < 300 && !play.view!.completed; i++) play = await (await post(`/api/lessons/${lessonId}/act`, { action: botAction(play.view!.steps.at(-1)!, body) })).json();
    await services.jobs.idle();

    const dto = await page();
    expect(trait(dto, 'calibration')).toMatchObject({ status: 'early_hint', statusLabel: 'Still learning about you' });
    expect(trait(dto, 'calibration').evidence).toMatch(/^\d+ answers? with a “how sure” pick so far; it takes at least 10\.$/);
    // This learner's sessions are 25 minutes, so a lesson is sized for that and not for the skill's 60 minutes a day: one idea, not two.
    expect(trait(dto, 'challenge').evidence).toMatch(/^1 idea met in lessons so far; 12 settle it\.$/);
    expect(dto.complete).toBe(false);
    // The lesson builder was told about the learner when it wrote the next lesson.
    const told = learnerContext(services.db, profileId);
    expect(told.traits.calibration!.status).toBe('early_hint');

    // Changing the answers makes a new version; another profile has none; deleting the profile removes both.
    expect((await post('/api/learning-profile/intake', { intake: intake({ tone: 'blunt', accommodations: [] }) })).status).toBe(201);
    await services.jobs.idle();
    expect(services.db.select().from(learnerProfiles).all().map((r) => r.version)).toEqual([1, 2]);
    expect(teachingDefaults(services.db, profileId).tone).toBe('direct and plain');
    const other = await newProfile('Grace');
    expect((await page(other)).assessed).toBe(false);
    expect((await call(`/api/profiles/${profileId}`, { method: 'DELETE', profile: null })).status).toBe(200);
    expect(services.db.select().from(learnerProfiles).all()).toHaveLength(0);
    expect(services.db.select().from(assessments).all()).toHaveLength(0);
  });

  it('runs the memory activity from a seeded plan, scores it in code, and settles how much to bring in at once', async () => {
    // The activities come after the questions, never before.
    expect((await post('/api/learning-profile/activities/memory/start')).status).toBe(409);
    await post('/api/learning-profile/intake', { intake: intake({ accommodations: [] }) });
    await services.jobs.idle();
    expect((await page()).activities).toEqual([
      { part: 'memory', title: 'Words and patterns', minutes: 5, done: false },
      { part: 'pairs', title: 'Symbols and words', minutes: 4, done: false },
    ]);
    expect((await post('/api/learning-profile/activities/dance/start')).status).toBe(404);

    // Leaving and starting again gives new words: the abandoned run is set aside, not resumed.
    const first = await startActivity('memory');
    const run = await startActivity('memory');
    expect(run.part === 'memory' && first.part === 'memory' && run.plan.words.join() !== first.plan.words.join()).toBe(true);
    expect(run.part === 'memory' && run.plan.words).toHaveLength(12);
    expect((await finish(first.id, memoryRun(first, 9, 12))).status).toBe(409);
    expect((await finish(run.id, { nonsense: true })).status).toBe(400);

    // A strong run: every word, every span to its end.
    const res = await finish(run.id, memoryRun(run, 9, 12));
    expect(res.status).toBe(200);
    let dto: HowYouLearnDto = await res.json();
    expect(dto.activities[0]).toMatchObject({ part: 'memory', done: true });
    expect(trait(dto, 'working_memory')).toMatchObject({ status: 'settled', statusLabel: 'Settled' });
    expect(trait(dto, 'working_memory').plain).toContain('about 7 new ideas');
    // The profile is usable at once, and the summary is written again.
    expect(teachingDefaults(services.db, profileId).chunk_size).toBe(7);
    expect(dto.summary.state).toBe('writing');
    expect(dto.playbook[0]).toBe('Introduce at most 7 new ideas before a recall check.');
    await services.jobs.idle();
    dto = await page();
    expect(dto.summary.state).toBe('ready');
    expect((await finish(run.id, memoryRun(run, 9, 12))).status).toBe(409);
    // What is stored: the plan, the seed, the answers, and the accommodations as the profile has them.
    const stored = services.db.select().from(assessments).all().filter((r) => r.part === 'memory');
    expect(stored.map((r) => r.status).sort()).toEqual(['done', 'skipped']);
    const done = stored.find((r) => r.status === 'done')!;
    expect(done).toMatchObject({ seed: expect.any(String), prng: expect.any(String) });
    expect((done.responses as Part2Responses).flags.accommodations).toEqual([]);
    const metrics = services.db.select().from(learnerProfiles).all().at(-1)!.metrics as AssessmentMetrics;
    expect(metrics.span_forward.value).toBe(1);
    expect(metrics.wordlist_trial1.value).toBe(1);
    // Nothing on the page became a score.
    expect(JSON.stringify(dto.traits)).not.toMatch(/\d+%|percentile|score/i);
    // The model may weigh what was measured, within one of it; it may not replace it.
    const row = services.db.select().from(learnerProfiles).all().at(-1)!;
    const input = profileAnalyzeInput(services.db, row);
    expect(input).toMatchObject({ parts_completed: ['intake', 'memory'], defaults: { chunk_size_now: 7, chunk_size_measured: true } });
    const out = demoProfile(input) as any;
    out.traits.working_memory.value.recommended_chunk_size = 6;
    expect(checkProfileAnalysis(out, input)).toEqual([]);
    out.traits.working_memory.value.recommended_chunk_size = 4;
    expect(checkProfileAnalysis(out, input)).toEqual(['traits.working_memory.value.recommended_chunk_size: the measures give 7; stay within 1 of it']);
  });

  it('never reads a skipped pattern task as low, keeps the Focus profile\'s limit, and settles only when the spans agree', async () => {
    await post('/api/learning-profile/intake', { intake: intake({ accommodations: ['focus_profile'] }) });
    await services.jobs.idle();
    // A middling run with the tapping task skipped.
    let run = await startActivity('memory');
    let dto: HowYouLearnDto = await (await finish(run.id, memoryRun(run, 6, 7, false))).json();
    const metrics = () => services.db.select().from(learnerProfiles).all().at(-1)!.metrics as AssessmentMetrics;
    expect(metrics().span_spatial).toMatchObject({ value: null, n: 0 });
    expect(metrics().coverage.working_memory.not_taken).toContain('span_spatial');
    expect(trait(dto, 'working_memory').status).toBe('settled');
    // The Focus profile caps how much comes at once, whatever was measured.
    expect(teachingDefaults(services.db, profileId).chunk_size).toBe(3);
    await services.jobs.idle();

    // A retake where forward and backward disagree widely: an early hint, not settled.
    run = await startActivity('memory');
    const uneven = memoryRun(run, 9, 12, false);
    uneven.backward = span(run.part === 'memory' ? run.plan.digitsBackward : {}, 'backward', 2);
    dto = await (await finish(run.id, uneven)).json();
    expect(trait(dto, 'working_memory')).toMatchObject({ status: 'early_hint', statusLabel: 'Still learning about you' });
    expect(trait(dto, 'working_memory').plain).toContain('did not all point the same way');
    await services.jobs.idle();
  });

  it('runs the paired symbols, records each real delay, and counts the confidence picks', async () => {
    await post('/api/learning-profile/intake', { intake: intake({ accommodations: ['extended_time'] }) });
    await services.jobs.idle();
    const memory = await startActivity('memory');
    const mark = (id: string, name: string) => post(`/api/learning-profile/activities/${id}/marks/${name}`);
    // The word list is learned a minute in; the digits and squares take three minutes more.
    services.clock.offsetMs += 60_000;
    expect((await mark(memory.id, 'words_done')).status).toBe(200);
    expect((await mark(memory.id, 'pairs_done')).status).toBe(404);
    services.clock.offsetMs += 3 * 60_000;
    // Sent twice, a milestone keeps its first time.
    expect((await mark(memory.id, 'words_done')).status).toBe(200);
    await finish(memory.id, memoryRun(memory, 6, 8));
    expect((await mark(memory.id, 'words_done')).status).toBe(409);
    await services.jobs.idle();

    const run = await startActivity('pairs');
    if (run.part !== 'pairs' || memory.part !== 'memory') throw new Error('wrong part');
    expect(run).toMatchObject({ slow: true, askWordList: true });
    expect(run.plan.pairs).toHaveLength(8);
    // Invented symbols as plain strokes, and words that were not in the word list.
    expect(run.plan.pairs.every((p) => /^<svg viewBox="0 0 48 48"[^<]*>(<line [^<]*\/>)+<\/svg>$/.test(p.glyph.svg))).toBe(true);
    expect(run.plan.pairs.some((p) => memory.plan.words.includes(p.word))).toBe(false);

    // Sure and right on the first four pairs, sure and wrong on the rest: overconfident.
    const answers = (cycle: number) => run.plan.testOrders[cycle]!.map((pair) => ({ pair, typed: pair < 4 ? run.plan.pairs[pair]!.word : 'nothing', confidence: 90 as const, ms: 4000 }));
    const responses: Part3Responses = {
      pairCycles: [{ answers: answers(0) }, { answers: answers(1) }],
      delayed: { words: memory.plan.words.slice(0, 5), pairs: run.plan.delayedPairOrder.map((pair) => ({ pair, typed: pair < 4 ? run.plan.pairs[pair]!.word : '' })), wordDelayMs: 5, pairDelayMs: 5 } as Part3Responses['delayed'],
      reflection: { energy: 4, easy: 'the words', fun: 'the symbols' },
      flags,
    };
    // Two minutes of symbols, the word list straight after, one minute of looking back, then a minute of symbols again.
    services.clock.offsetMs += 2 * 60_000;
    await mark(run.id, 'pairs_done');
    await mark(run.id, 'words_recall');
    services.clock.offsetMs += 60_000;
    await mark(run.id, 'pairs_recall');
    services.clock.offsetMs += 60_000;
    let dto: HowYouLearnDto = await (await finish(run.id, responses)).json();
    expect(dto.activities.map((a) => a.done)).toEqual([true, true]);
    const row = services.db.select().from(learnerProfiles).all().at(-1)!;
    const metrics = row.metrics as AssessmentMetrics;
    expect(metrics.pairs_cycle1.value).toBe(0.5);
    expect(metrics.pairs_delayed.value).toBe(0.5);
    expect(metrics.wordlist_delayed.value).toBeCloseTo(5 / 12);
    // Each delay is the app's own measurement, from the end of that learning to the start of its look-back: five
    // minutes for the word list (not the later steps, and not the browser's "5 ms"), one for the symbols.
    expect(metrics.raw.wordlist_delay_minutes).toBeCloseTo(5, 1);
    expect(metrics.raw.pairs_delay_minutes).toBeCloseTo(1, 1);
    // Sixteen rated answers settle calibration, and it leans sure-but-wrong.
    expect(trait(dto, 'calibration')).toMatchObject({ status: 'settled' });
    expect(trait(dto, 'calibration').plain).toContain('surer than your results');
    expect(trait(dto, 'calibration').evidence).toBe('16 answers with a “how sure” pick so far.');
    expect(learnerContext(services.db, profileId).traits.calibration!.value).toMatchObject({ rated_items: 16 });
    expect(profileAnalyzeInput(services.db, row).parts_completed).toEqual(['intake', 'memory', 'pairs']);
    await services.jobs.idle();
    dto = await page();
    expect(dto.summary.state).toBe('ready');
    // Another profile can neither see nor finish it, nor time it.
    const other = await newProfile('Grace');
    const again = await startActivity('pairs');
    expect((await call(`/api/learning-profile/activities/${again.id}/marks/pairs_done`, { method: 'POST', profile: other })).status).toBe(404);
    // A run whose milestones never arrived keeps its answers and leaves the delays unknown.
    await (await finish(again.id, responses)).json();
    const untimed = services.db.select().from(learnerProfiles).all().at(-1)!.metrics as AssessmentMetrics;
    expect(untimed.pairs_delayed.n).toBe(8);
    expect(untimed.raw.pairs_delay_minutes).toBeNull();
    expect(untimed.raw.wordlist_delay_minutes).toBeNull();
    await services.jobs.idle();
    const last = await startActivity('pairs');
    expect((await call(`/api/learning-profile/activities/${last.id}/finish`, { method: 'POST', profile: other, body: JSON.stringify({ responses }) })).status).toBe(404);
  });
});

describe('the later look-back', () => {
  const HOUR = 3_600_000;
  const MINUTE = 60_000;
  const mark = (id: string, name: string) => post(`/api/learning-profile/activities/${id}/marks/${name}`);
  const today = async (query = '', profile?: string): Promise<{ lookBack: boolean }> => (await call(`/api/today${query}`, profile ? { profile } : {})).json();
  const later = (profile?: string) => call('/api/learning-profile/look-back/later', { method: 'POST', body: '{}', ...(profile ? { profile } : {}) });
  const lookbackRows = () => services.db.select().from(assessments).all().filter((r) => r.part === 'delayed');
  const metricsNow = () => services.db.select().from(learnerProfiles).all().filter((r) => r.profileId === profileId).at(-1)!.metrics as AssessmentMetrics;
  const retention = () => services.db.select().from(learnerProfiles).all().filter((r) => r.profileId === profileId).at(-1)!.traits.retention;

  /** Both activities done with no time passing: 8 of 12 words and 6 of 8 symbols still there at the first look back. */
  async function activitiesDone() {
    await post('/api/learning-profile/intake', { intake: intake() });
    await services.jobs.idle();
    const memory = await startActivity('memory');
    if (memory.part !== 'memory') throw new Error('wrong part');
    await mark(memory.id, 'words_done');
    await finish(memory.id, memoryRun(memory, 6, 8));
    await services.jobs.idle();
    const run = await symbols(memory.plan.words);
    return { memory, run };
  }
  async function symbols(words: string[]) {
    const run = await startActivity('pairs');
    if (run.part !== 'pairs') throw new Error('wrong part');
    const answers = (cycle: number) => run.plan.testOrders[cycle]!.map((pair) => ({ pair, typed: run.plan.pairs[pair]!.word, confidence: 70 as const, ms: 4000 }));
    for (const name of ['pairs_done', 'words_recall', 'pairs_recall']) await mark(run.id, name);
    const done = await finish(run.id, { pairCycles: [{ answers: answers(0) }, { answers: answers(1) }], delayed: { words: words.slice(0, 8), pairs: run.plan.delayedPairOrder.map((pair) => ({ pair, typed: pair < 6 ? run.plan.pairs[pair]!.word : '' })) }, reflection: null, flags });
    expect(done.status).toBe(200);
    await services.jobs.idle();
    return run;
  }

  it('opens twenty hours after the symbols, sends the symbols only, and is scored with delays the server measured', async () => {
    expect((await page()).lookBack).toBeNull();
    await post('/api/learning-profile/intake', { intake: intake() });
    await services.jobs.idle();
    expect((await page()).lookBack).toBeNull();
    expect((await post('/api/learning-profile/activities/delayed/start')).status).toBe(409);
    expect((await later()).status).toBe(409);

    const { memory, run } = await activitiesDone();
    const ended = services.db.select().from(assessments).where(eq(assessments.id, run.id)).get()!.endedAt!;
    expect((await page()).lookBack).toEqual({ state: 'waiting', opensAt: ended + 20 * HOUR, title: 'A look back', minutes: 2 });
    expect((await today()).lookBack).toBe(false);
    const early = await post('/api/learning-profile/activities/delayed/start');
    expect(early.status).toBe(409);
    expect((await early.json()).error).toMatch(/not time yet/);
    expect((await later()).status).toBe(409);
    services.clock.offsetMs += 20 * HOUR - MINUTE;
    expect((await page()).lookBack!.state).toBe('waiting');
    expect((await today()).lookBack).toBe(false);
    services.clock.offsetMs += MINUTE;
    expect((await page()).lookBack).toMatchObject({ state: 'ready', opensAt: null });
    expect((await today()).lookBack).toBe(true);
    // Quick is reviews only.
    expect((await today('?mode=quick')).lookBack).toBe(false);

    const before = retention();
    expect(before.status).toBe('waiting');
    const look = await startActivity('delayed');
    if (look.part !== 'delayed') throw new Error('wrong part');
    // The symbols in an order of their own, and nothing else: no word of either kind is in what the browser gets.
    expect(Object.keys(look).sort()).toEqual(['id', 'part', 'plan', 'slow']);
    expect(Object.keys(look.plan).sort()).toEqual(['askWordList', 'items']);
    expect(look.plan.askWordList).toBe(true);
    expect([...look.plan.items.map((i) => i.pair)].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    for (const item of look.plan.items) {
      expect(Object.keys(item).sort()).toEqual(['glyph', 'pair']);
      expect(item.glyph).toEqual(run.plan.pairs[item.pair]!.glyph);
    }
    // Only its own milestones are timed.
    expect((await mark(look.id, 'pairs_done')).status).toBe(404);
    services.clock.offsetMs += MINUTE / 2;
    expect((await mark(look.id, 'words_recall')).status).toBe(200);
    services.clock.offsetMs += MINUTE;
    expect((await mark(look.id, 'pairs_recall')).status).toBe(200);
    services.clock.offsetMs += MINUTE;

    // Unreadable answers are refused and the run stays open.
    expect((await finish(look.id, { words: 'apple', pairs: [], flags })).status).toBe(400);
    // Half of what was there a few minutes after learning: 4 of the 8 words, 3 of the 6 symbols.
    const answers = { words: memory.plan.words.slice(0, 4), pairs: look.plan.items.map(({ pair }) => ({ pair, typed: pair < 3 ? run.plan.pairs[pair]!.word : '' })), flags, wordDelayMs: 5, pairDelayMs: 5 };
    const done = await finish(look.id, answers);
    expect(done.status).toBe(200);
    const dto: HowYouLearnDto = await done.json();
    expect(dto.lookBack).toMatchObject({ state: 'done' });
    expect((await today()).lookBack).toBe(false);

    const metrics = metricsNow();
    expect(metrics.wordlist_delayed_later.value).toBeCloseTo(4 / 12);
    expect(metrics.pairs_delayed_later.value).toBeCloseTo(3 / 8);
    // Each delay is the app's own: from the end of that learning to the moment its look back began, not the browser's "5 ms".
    expect(metrics.raw.wordlist_delayed_later_delay_minutes).toBeCloseTo(20 * 60 + 0.5, 1);
    expect(metrics.raw.pairs_delayed_later_delay_minutes).toBeCloseTo(20 * 60 + 1.5, 1);
    // The first look back's figures are still there beside it.
    expect(metrics.wordlist_delayed.value).toBeCloseTo(8 / 12);
    expect(metrics.pairs_delayed.value).toBeCloseTo(6 / 8);
    // What the profile's accommodations were is recorded from the profile, not from the browser.
    const stored = lookbackRows().find((r) => r.id === look.id)!;
    expect((stored.responses as Part3Responses).flags.accommodations).toEqual(intake().accommodations);
    expect(stored).toMatchObject({ status: 'done', plan: { sourceId: run.id } });

    // "When to review" gets an early hint in words. Nothing about when reviews happen changes.
    expect(trait(dto, 'retention')).toMatchObject({ status: 'early_hint', statusLabel: 'Still learning about you' });
    expect(trait(dto, 'retention').plain).toContain('you still had about half of the words and symbols');
    expect(trait(dto, 'retention').plain).toContain('Reviews stay timed the standard way');
    expect(trait(dto, 'retention').plain).not.toMatch(/\d/);
    expect(retention().value).toMatchObject({ desired_retention: before.value.desired_retention, lookback_kept: 0.5 });
    expect(learnerContext(services.db, profileId).traits.retention!.value).toMatchObject({ desired_retention: before.value.desired_retention });
    // How much a lesson brings in at once is untouched by it.
    expect(trait(dto, 'working_memory')).toMatchObject({ status: 'settled' });
    await services.jobs.idle();
    expect((await page()).summary.state).toBe('ready');

    // Once for a run: it cannot be started, finished or put away again.
    expect((await post('/api/learning-profile/activities/delayed/start')).status).toBe(409);
    expect((await finish(look.id, answers)).status).toBe(409);
    expect((await later()).status).toBe(409);
  });

  it('can be put away from Today for good, stays on the profile page, and belongs to one profile and one run', async () => {
    const { memory } = await activitiesDone();
    const other = await newProfile('Grace');
    services.clock.offsetMs += 21 * HOUR;
    expect((await today()).lookBack).toBe(true);
    // Another profile has nothing to look back at, and cannot start, put away or finish this one.
    expect((await today('', other)).lookBack).toBe(false);
    expect((await later(other)).status).toBe(409);
    expect((await call('/api/learning-profile/activities/delayed/start', { method: 'POST', body: '{}', profile: other })).status).toBe(409);

    // "Not now": gone from Today, twice asked is once stored, and still on offer on the profile page.
    expect((await later()).status).toBe(200);
    expect((await later()).status).toBe(200);
    expect(lookbackRows().filter((r) => r.status === 'skipped')).toHaveLength(1);
    expect((await today()).lookBack).toBe(false);
    services.clock.offsetMs += 30 * 24 * HOUR;
    expect((await today()).lookBack).toBe(false);
    expect((await page()).lookBack).toMatchObject({ state: 'ready' });

    // Started and left: a new start makes a new run, and the one left behind can no longer be finished.
    const left = await startActivity('delayed');
    const look = await startActivity('delayed');
    if (look.part !== 'delayed') throw new Error('wrong part');
    expect(look.id).not.toBe(left.id);
    const nothing = { words: [], pairs: [], flags };
    expect((await finish(left.id, nothing)).status).toBe(409);
    expect((await call(`/api/learning-profile/activities/${look.id}/finish`, { method: 'POST', profile: other, body: JSON.stringify({ responses: nothing }) })).status).toBe(404);
    expect((await call(`/api/learning-profile/activities/${look.id}/marks/words_recall`, { method: 'POST', body: '{}', profile: other })).status).toBe(404);

    // Nothing came back, and its recalls were never timed: the delays count from when the run was opened, and
    // "When to review" says so kindly.
    const opened = services.db.select().from(assessments).where(eq(assessments.id, look.id)).get()!.createdAt;
    const wordsDone = services.db.select().from(assessments).where(eq(assessments.id, memory.id)).get()!.marks!.words_done!;
    const dto: HowYouLearnDto = await (await finish(look.id, nothing)).json();
    expect(metricsNow().raw.wordlist_delayed_later_delay_minutes).toBeCloseTo((opened - wordsDone) / MINUTE, 1);
    expect(metricsNow().wordlist_delayed_later).toMatchObject({ value: 0, n: 12 });
    // No answer was sent for any symbol: each is counted as a blank, so it is none of eight and not "nothing asked".
    expect(metricsNow().pairs_delayed_later).toMatchObject({ value: 0, n: 8 });
    expect((lookbackRows().find((r) => r.id === look.id)!.responses as Part3Responses).delayed!.pairs).toHaveLength(8);
    expect(trait(dto, 'retention').plain).toContain('almost none of');
    expect(trait(dto, 'retention').plain).toContain('That is common, and it is what reviews are for.');
    await services.jobs.idle();

    // Doing "Symbols and words" again starts the wait again, and the old look back is not counted with the new symbols.
    await symbols(memory.plan.words);
    expect((await page()).lookBack).toMatchObject({ state: 'waiting' });
    expect((await today()).lookBack).toBe(false);
    expect(metricsNow().wordlist_delayed_later.value).toBeNull();
    expect(metricsNow().raw.pairs_delayed_later_delay_minutes).toBeNull();
    services.clock.offsetMs += 20 * HOUR;
    // The earlier "not now" was for the earlier run.
    expect((await today()).lookBack).toBe(true);
  });

  it('asks for the symbols alone when no word list was learned', async () => {
    await post('/api/learning-profile/intake', { intake: intake() });
    await services.jobs.idle();
    const run = await symbols([]);
    services.clock.offsetMs += 20 * HOUR;
    const look = await startActivity('delayed');
    if (look.part !== 'delayed') throw new Error('wrong part');
    expect(look.plan.askWordList).toBe(false);
    // Words sent anyway are not kept or counted.
    const dto: HowYouLearnDto = await (await finish(look.id, { words: ['stray'], pairs: look.plan.items.map(({ pair }) => ({ pair, typed: run.plan.pairs[pair]!.word })), flags })).json();
    expect(metricsNow().wordlist_delayed_later.value).toBeNull();
    expect(metricsNow().pairs_delayed_later).toMatchObject({ value: 1, n: 8 });
    expect((lookbackRows().find((r) => r.id === look.id)!.responses as Part3Responses).delayed!.words).toEqual([]);
    expect(trait(dto, 'retention').plain).toContain('you still had most of');
  });
});
