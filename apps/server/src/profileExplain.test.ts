// `profile.explain`: the engine words a suggested change. Code's own wording is always there first,
// and stays when the engine's words fail their checks or never arrive.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { MockAdapter, demoExplain } from '@pace/ai';
import { FORMAT_ITEMS, markForWording, resolvePaths, type HowYouLearnDto } from '@pace/core';
import { adaptations, aiCallLog, engineConfig, eq, profiles, stamp, type IntakeJson } from '@pace/db';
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
const intake: IntakeJson = {
  goals: 'Read menus and chat a little on a trip next spring, with my friend Rosalind.',
  drivers: ['trip'],
  goal_orientation: 'mastery',
  daily_minutes: 20,
  focus_minutes: 15,
  tone: 'blunt',
  format_items: Object.fromEntries(FORMAT_ITEMS.map((i) => [i.id, 3])),
  structure: 'guided',
  big_picture_first: true,
  momentum_lines: false,
  accommodations: [],
};

const RULE_LINE = 'Over 30 ideas, you remembered those taught with the rule first better: 80% across 15 ideas against 53% across 15 taught with an example first.';
const SESSION_LINE = 'In 12 study sessions, answers in the last third of a session went less well than in the first third.';
const FIT_LINE = 'Over 240 reviews, timing fitted to your own results predicted what you remembered better than the standard timing did.';

/** A suggestion as code makes one, put in directly: how one comes about has tests of its own. */
function suggest(over: Partial<typeof adaptations.$inferInsert> = {}, who = profileId): string {
  const meta = stamp(services.now());
  services.clock.offsetMs += 1000;
  services.db
    .insert(adaptations)
    .values({ ...meta, profileId: who, field: 'sequencing', fromValue: 'example_first', toValue: 'rule_first', basis: { kind: 'experiment', experiment: 'sequencing', line: RULE_LINE }, status: 'proposed', decidedAt: null, suppressedUntil: null, ...over })
    .run();
  return meta.id;
}
const explainCalls = () => services.db.select().from(aiCallLog).all().filter((c) => c.taskId === 'profile.explain');
const rowOf = (id: string) => services.db.select().from(adaptations).where(eq(adaptations.id, id)).get()!;
const decide = (id: string, decision: string) => post(`/api/learning-profile/adaptations/${id}`, { decision });

function boot(options: ConstructorParameters<typeof MockAdapter>[0] = {}): void {
  mock = new MockAdapter(options);
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-explain-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
  services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  app = createApp({ launchSecret: null, services, port: PORT });
}
async function ready(options: ConstructorParameters<typeof MockAdapter>[0] = {}): Promise<void> {
  boot(options);
  profileId = await newProfile('Ada');
  await post('/api/learning-profile/intake', { intake });
  await services.jobs.idle();
}

beforeEach(() => ready());
afterEach(() => services.close());

describe('the engine words a suggested change', () => {
  it('shows the app’s own wording at once, then the engine’s once it is written and checked', async () => {
    const id = suggest();
    // Nobody has looked yet: no call.
    await services.jobs.idle();
    expect(explainCalls()).toHaveLength(0);
    expect(rowOf(id).wording).toBeNull();

    const first = await page();
    expect(first.proposals).toHaveLength(1);
    expect(first.proposals[0]).toMatchObject({ id, title: 'Start new ideas with the rule, then an example', wording: null });
    expect(first.proposals[0]!.explanation).toContain(RULE_LINE);
    expect(first.wordingUnderWay).toBe(true);
    // Looking again while it is being written asks for nothing more.
    await page();
    await page();
    await services.jobs.idle();
    expect(explainCalls()).toHaveLength(1);
    expect(explainCalls()[0]).toMatchObject({ status: 'ok', profileId });

    const second = await page();
    expect(second.wordingUnderWay).toBe(false);
    expect(second.proposals[0]).toMatchObject({
      title: 'Start new ideas with the rule, then an example',
      wording: { headline: 'Which comes first: the example or the rule', whatChanges: expect.stringContaining('Start new ideas with the rule, then an example'), why: expect.stringContaining(RULE_LINE), whySeeing: expect.any(String), undoNote: expect.stringMatching(/undo/) },
    });
    // The app's own wording is still there beside it.
    expect(second.proposals[0]!.explanation).toBe(first.proposals[0]!.explanation);
    // Once written, it is never asked for again.
    await page();
    await services.jobs.idle();
    expect(explainCalls()).toHaveLength(1);
  });

  it('sends the engine the suggestion, the facts code wrote and the tone, and nothing else about the learner', async () => {
    services.close();
    const seen: any[] = [];
    await ready({ fixtures: { 'profile.explain': (input) => (seen.push(input), demoExplain(input)) } });
    suggest();
    suggest({ field: 'session_minutes', fromValue: 'as_stated', toValue: '15', basis: { kind: 'session_shape', line: SESSION_LINE } });
    suggest({ field: 'review_timing', fromValue: 'standard', toValue: 'fit:abc', basis: { kind: 'schedule_fit', line: FIT_LINE } });
    await page();
    await services.jobs.idle();
    // One call for all three, in the order they were made.
    expect(seen).toHaveLength(1);
    expect(explainCalls()).toHaveLength(1);
    const input = seen[0];
    expect(input.learner).toEqual({ tone: 'blunt' });
    expect(input.proposals).toEqual([
      { proposal_id: 'p1', trait_id: 'sequencing', field: 'sequencing', from: 'Start new ideas with an example, then the rule', to: 'Start new ideas with the rule, then an example', verdict: { kind: 'experiment', label: 'suggestive', facts: [RULE_LINE, expect.stringContaining('Lessons written from now on')], basis: expect.stringContaining('not proof') } },
      { proposal_id: 'p2', trait_id: 'session_shape', field: 'session_minutes', from: 'Plan sessions at the length you said', to: 'Plan sessions of about 15 minutes', verdict: { kind: 'behavior_rule', label: 'suggestive', facts: [SESSION_LINE, expect.stringContaining('not why')], basis: expect.stringContaining('not why') } },
      { proposal_id: 'p3', trait_id: 'retention', field: 'review_timing', from: 'Time reviews the standard way', to: 'Time reviews from your own results', verdict: { kind: 'fit', label: 'passed', facts: [FIT_LINE, expect.stringContaining('Reviews booked from now on')], basis: expect.stringContaining('estimate') } },
    ]);
    // Nothing the learner wrote, and no name or id of theirs, is in what was sent.
    const sent = JSON.stringify(input);
    for (const secret of ['Rosalind', 'menus', 'Ada', profileId]) expect(sent).not.toContain(secret);
    const dto = await page();
    expect(dto.proposals.map((p) => p.wording?.headline)).toEqual(['When your reviews come back', 'How long a session is planned for', 'Which comes first: the example or the rule']);
    expect(dto.proposals.find((p) => p.title === 'Plan sessions of about 15 minutes')!.wording!.why).toContain(SESSION_LINE);
  });

  it('keeps the app’s wording when the engine’s words fail the checks, shows no error, and does not ask again', async () => {
    services.close();
    let asked = 0;
    await ready({
      fixtures: {
        'profile.explain': (input) => {
          asked++;
          const out = demoExplain(input) as { explanations: { why_md: string }[] };
          // A difference the model worked out for itself, and a push.
          out.explanations[0]!.why_md = 'The rule-first ideas came back 27 points more often, so you should switch. You can undo it.';
          return out;
        },
      },
    });
    const id = suggest();
    await page();
    await services.jobs.idle();
    // Asked, and asked again to put it right; refused each time.
    const tries = asked;
    expect(tries).toBeGreaterThanOrEqual(2);
    expect(rowOf(id).wording).toMatchObject({ state: 'refused' });
    const dto = await page();
    expect(dto.proposals[0]).toMatchObject({ title: 'Start new ideas with the rule, then an example', wording: null });
    expect(dto.wordingUnderWay).toBe(false);
    expect(dto.summary.state).toBe('ready');
    expect(JSON.stringify(dto)).not.toContain('27 points');
    await page();
    await services.jobs.idle();
    expect(asked).toBe(tries);
    // The suggestion works as before.
    const applied: HowYouLearnDto = await (await decide(id, 'apply')).json();
    expect(applied.proposals).toEqual([]);
    expect(applied.changes).toMatchObject([{ id, title: 'Start new ideas with the rule, then an example', wording: null }]);
  });

  it('keeps the app’s wording when the engine cannot be reached, and asks again an hour later, not before', async () => {
    const id = suggest();
    mock.mode = 'adapter_error';
    await page();
    await services.jobs.idle();
    // Nothing was said about the words, so they are not refused; and nothing is under way, so the page does not keep asking.
    expect(rowOf(id).wording).toMatchObject({ state: 'writing' });
    mock.mode = 'valid';
    const dto = await page();
    expect(dto.proposals[0]).toMatchObject({ wording: null });
    expect(dto.wordingUnderWay).toBe(false);
    // No background job is left reporting a failure.
    const jobs: { kind: string; status: string }[] = await (await call('/api/jobs')).json();
    expect(jobs.filter((j) => j.kind === 'profile.explain')).toHaveLength(1);
    expect(jobs.filter((j) => j.kind === 'profile.explain' && j.status === 'failed')).toEqual([]);
    // Looking again within the hour asks for nothing.
    services.clock.offsetMs += 59 * 60_000;
    await page();
    await services.jobs.idle();
    expect(explainCalls().filter((c) => c.status === 'ok')).toHaveLength(0);
    // After it, the engine is asked once more, and its words arrive.
    services.clock.offsetMs += 2 * 60_000;
    expect((await page()).wordingUnderWay).toBe(true);
    await services.jobs.idle();
    expect(explainCalls().filter((c) => c.status === 'ok')).toHaveLength(1);
    expect((await page()).proposals[0]!.wording).toMatchObject({ headline: 'Which comes first: the example or the rule' });
    expect((await decide(id, 'decline')).status).toBe(200);
  });

  it('checks a reply against what was sent, when a suggestion was answered while the engine wrote', async () => {
    services.close();
    let asked = 0;
    let declineNow = '';
    await ready({
      fixtures: {
        'profile.explain': (input) => {
          asked++;
          // The learner says "Not now" to the first suggestion while the call is out.
          services.db.update(adaptations).set({ status: 'declined', decidedAt: services.now() }).where(eq(adaptations.id, declineNow)).run();
          return demoExplain(input);
        },
      },
    });
    declineNow = suggest();
    const kept = suggest({ field: 'session_minutes', fromValue: 'as_stated', toValue: '15', basis: { kind: 'session_shape', line: SESSION_LINE } });
    await page();
    await services.jobs.idle();
    // One call, no repair: the reply for both suggestions is right for what was asked.
    expect(asked).toBe(1);
    expect(explainCalls().map((c) => c.status)).toEqual(['ok']);
    // The suggestion still waiting has its words; the one answered meanwhile was given none.
    expect(rowOf(kept).wording).toMatchObject({ state: 'written', headline: 'How long a session is planned for' });
    expect(rowOf(declineNow).wording).toMatchObject({ state: 'writing' });
    const dto = await page();
    expect(dto.proposals.map((p) => p.wording?.headline)).toEqual(['How long a session is planned for']);
    expect(dto.wordingUnderWay).toBe(false);
    await services.jobs.idle();
    expect(asked).toBe(1);
  });

  it('asks for no repair of words nobody is waiting for: the one suggestion was answered while the engine wrote', async () => {
    services.close();
    let asked = 0;
    let declineNow = '';
    await ready({
      fixtures: {
        'profile.explain': (input) => {
          asked++;
          services.db.update(adaptations).set({ status: 'declined', decidedAt: services.now() }).where(eq(adaptations.id, declineNow)).run();
          const out = demoExplain(input) as { explanations: { why_md: string }[] };
          // Words the checks would refuse, and a repair would be asked for.
          out.explanations[0]!.why_md = 'The rule-first ideas came back 27 points more often, so you should switch. You can undo it.';
          return out;
        },
      },
    });
    declineNow = suggest();
    await page();
    await services.jobs.idle();
    expect(asked).toBe(1);
    expect(explainCalls()).toHaveLength(1);
    // None of it is kept: the suggestion was answered.
    expect(rowOf(declineNow).wording?.state).not.toBe('written');
  });

  it('makes no call when every suggestion it was queued for has been answered before it starts', async () => {
    const id = suggest();
    const params = markForWording(services.db, profileId, services.now())!;
    expect(params.rows).toEqual([{ id, key: expect.stringContaining(RULE_LINE) }]);
    services.db.update(adaptations).set({ status: 'applied', decidedAt: services.now() }).where(eq(adaptations.id, id)).run();
    services.jobs.enqueue({ kind: 'profile.explain', profileId, ref: { kind: 'profile', id: profileId }, params, priority: 0, reservedCalls: 3 });
    await services.jobs.idle();
    expect(explainCalls()).toHaveLength(0);
    const jobs: { kind: string; status: string }[] = (await (await call('/api/jobs')).json()).filter((j: { kind: string }) => j.kind === 'profile.explain');
    expect(jobs.map((j) => j.status)).toEqual(['succeeded']);
  });

  it('asks the engine for nothing when the learner is taught in another language: the checks read English', async () => {
    const other = await newProfile('Inés');
    services.db.update(profiles).set({ instructionLanguage: 'Spanish' }).where(eq(profiles.id, other)).run();
    await call('/api/learning-profile/intake', { method: 'POST', body: JSON.stringify({ intake }), profile: other });
    await services.jobs.idle();
    const id = suggest({}, other);
    const dto = await page(other);
    await services.jobs.idle();
    expect(dto.proposals[0]).toMatchObject({ id, title: 'Start new ideas with the rule, then an example', wording: null });
    expect(dto.wordingUnderWay).toBe(false);
    expect(explainCalls()).toHaveLength(0);
    expect(rowOf(id).wording).toBeNull();
  });

  it('does not take the engine’s wording from an imported file', async () => {
    const id = suggest();
    await page();
    await services.jobs.idle();
    expect(rowOf(id).wording).toMatchObject({ state: 'written' });
    const file = (await (await call(`/api/profiles/${profileId}/export`)).json()).json;
    expect((await call(`/api/profiles/${profileId}`, { method: 'DELETE' })).status).toBeLessThan(300);
    const imported = await call('/api/profiles/import', { method: 'POST', body: JSON.stringify(file), profile: null });
    expect([imported.status, imported.status === 201 ? '' : (await imported.json()).error]).toEqual([201, '']);
    // The suggestion is back with the app's own wording, and the engine is asked again through the checks.
    expect(rowOf(id)).toMatchObject({ status: 'proposed', wording: null });
    expect((await page()).proposals[0]).toMatchObject({ id, wording: null });
    await services.jobs.idle();
    // One call from before the export, whose log row came back with the profile, and one new one.
    expect(explainCalls().filter((c) => c.status === 'ok')).toHaveLength(2);
    expect((await page()).proposals[0]!.wording).toMatchObject({ headline: 'Which comes first: the example or the rule' });
  });

  it('has no route that makes a suggestion in a normal run of the app', async () => {
    expect((await post('/api/test/suggestion')).status).toBe(404);
    expect((await page()).proposals).toEqual([]);
  });

  it('never shows words written for one suggestion on another', async () => {
    const id = suggest({ field: 'session_minutes', fromValue: 'as_stated', toValue: '15', basis: { kind: 'session_shape', line: SESSION_LINE } });
    await page();
    await services.jobs.idle();
    expect((await page()).proposals[0]!.wording!.why).toContain('12 study sessions');
    // A newer reading replaces the suggestion while it waits, as `proposeChange` does: its words are out of date at once.
    const newer = 'In 20 study sessions, answers in the last third of a session went less well than in the first third.';
    services.db.update(adaptations).set({ toValue: '10', basis: { kind: 'session_shape', line: newer } }).where(eq(adaptations.id, id)).run();
    const stale = await page();
    expect(stale.proposals[0]).toMatchObject({ title: 'Plan sessions of about 10 minutes', wording: null });
    expect(stale.proposals[0]!.explanation).toContain('20 study sessions');
    await services.jobs.idle();
    const fresh = await page();
    expect(fresh.proposals[0]!.wording!.why).toContain('20 study sessions');
    expect(fresh.proposals[0]!.wording!.whatChanges).toContain('10 minutes');
    expect(explainCalls()).toHaveLength(2);
    // Another profile's page shows none of it, and asks for none.
    const other = await newProfile('Grace');
    expect((await page(other)).proposals).toEqual([]);
    await services.jobs.idle();
    expect(explainCalls()).toHaveLength(2);
  });

  it('leaves applying, declining and undoing as they were, keeps the words with the change, and exports them', async () => {
    const id = suggest();
    const declinedId = suggest({ field: 'feedback_condition', fromValue: 'hint_ladder', toValue: 'worked_solution', basis: { kind: 'experiment', experiment: 'feedback', line: 'Over 30 ideas, you remembered those taught with the worked solution better: 73% across 15 ideas against 47% across 15 taught with hints one step at a time.' } });
    await page();
    await services.jobs.idle();
    const applied: HowYouLearnDto = await (await decide(id, 'apply')).json();
    expect(applied.changes).toMatchObject([{ id, wording: { headline: 'Which comes first: the example or the rule' } }]);
    const declined: HowYouLearnDto = await (await decide(declinedId, 'decline')).json();
    expect(declined.proposals).toEqual([]);
    expect(declined.history.map((h) => [h.status, h.title])).toEqual([
      ['declined', 'After a miss, show the worked solution'],
      ['applied', 'Start new ideas with the rule, then an example'],
    ]);
    const undone: HowYouLearnDto = await (await decide(id, 'undo')).json();
    expect(undone.changes).toEqual([]);
    expect((await decide(id, 'undo')).status).toBe(409);
    // A decided suggestion is never worded again.
    await page();
    await services.jobs.idle();
    expect(explainCalls()).toHaveLength(1);
    // The words travel with the profile's data.
    const exported = await (await call(`/api/profiles/${profileId}/export`)).text();
    expect(exported).toContain('Which comes first: the example or the rule');
  });

  it('waits for the daily limit like any other background work, with the app’s wording shown meanwhile', async () => {
    const id = suggest();
    const cap = (dailyCallCap: number): void => void services.db.update(engineConfig).set({ dailyCallCap }).where(eq(engineConfig.id, 'default')).run();
    const used = services.budget.usageToday().calls;
    cap(used);
    const dto = await page();
    expect(dto.proposals[0]).toMatchObject({ wording: null });
    await services.jobs.idle();
    // Nothing was sent, and nothing was refused: the words are still wanted, and the job waits.
    expect(explainCalls().filter((c) => c.status === 'ok')).toHaveLength(0);
    expect(rowOf(id).wording).toMatchObject({ state: 'writing' });
    const waiting: { kind: string; status: string; error: string | null }[] = (await (await call('/api/jobs')).json()).filter((j: { kind: string }) => j.kind === 'profile.explain');
    expect(waiting).toHaveLength(1);
    expect(waiting[0]!.error).toContain('Daily cap');
    // While it waits the page is not told that words are on their way, so it does not keep asking.
    expect(dto.wordingUnderWay || (await page()).wordingUnderWay).toBe(false);
    // Looking again does not queue a second one, however long the wait.
    await page();
    services.clock.offsetMs += 3 * 3_600_000;
    await page();
    await page();
    const queued = async (): Promise<{ status: string }[]> => (await (await call('/api/jobs')).json()).filter((j: { kind: string }) => j.kind === 'profile.explain');
    expect((await queued()).map((j) => j.status)).toEqual(['paused']);
    // When the limit lifts, the one job makes the one call, and the words arrive.
    cap(used + 10);
    services.jobs.resumePaused();
    await services.jobs.idle();
    expect(explainCalls().filter((c) => c.status === 'ok')).toHaveLength(1);
    expect((await queued()).map((j) => j.status)).toEqual(['succeeded']);
    expect((await page()).proposals[0]!.wording).toMatchObject({ headline: 'Which comes first: the example or the rule' });
  });
});
