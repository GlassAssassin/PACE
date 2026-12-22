import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq, equipmentItems, skills, teachabilityReports } from '@pace/db';
import { demoTeachability } from '../../../ai/src/demoContent';
import { MockAdapter } from '../../../ai/src/mock';
import { TaskRunner } from '../tasks/runner';
import type { TaskContext } from '../tasks/types';
import { makeSkill, makeTestEnv, REPO_PROMPTS, type TestEnv } from '../testing';
import { matchGuardrail } from './guardrail';
import { overallScore, resolveTier, teachabilityOutput, teachabilityTask, type DimensionId } from './teachability';

const scores = (value: number, overrides: Partial<Record<DimensionId, number>> = {}): Record<DimensionId, number> => ({
  knowledge_transferability: value,
  feedback_feasibility: value,
  physical_safety: value,
  supervision_requirement: value,
  legal_licensing: value,
  equipment_access: value,
  assessment_verifiability: value,
  learner_fit: value,
  ...overrides,
});

describe('overallScore and resolveTier', () => {
  it('computes a weighted score whose weights add up to 1', () => {
    expect(overallScore(scores(80))).toBe(80);
    expect(overallScore(scores(100, { knowledge_transferability: 0 }))).toBe(80);
    expect(overallScore(scores(100, { legal_licensing: 0 }))).toBe(95);
  });

  it('keeps the model’s tier when the scores and the guardrail agree', () => {
    expect(resolveTier('full', scores(85), [])).toEqual({ tier: 'full', overall: 85, notes: [] });
    expect(resolveTier('partial', scores(85), []).tier).toBe('partial');
    expect(resolveTier('not_suitable', scores(85), []).tier).toBe('not_suitable');
  });

  it('makes "full" partial when one dimension is low, and says which', () => {
    const r = resolveTier('full', scores(90, { supervision_requirement: 20 }), []);
    expect(r.tier).toBe('partial');
    expect(r.notes[0]).toContain('the need for a qualified person present');
  });

  it('makes "full" partial when the overall score is middling', () => {
    const r = resolveTier('full', scores(60), []);
    expect(r.tier).toBe('partial');
    expect(r.notes[0]).toContain('60 out of 100');
  });

  it('declines when the overall score is very low', () => {
    expect(resolveTier('partial', scores(20), []).tier).toBe('not_suitable');
  });

  it('applies the guardrail whatever the model and the scores say', () => {
    const surgery = resolveTier('full', scores(95), matchGuardrail('Perform an appendectomy'));
    expect(surgery.tier).toBe('not_suitable');
    expect(surgery.notes.join(' ')).toMatch(/clinical training/);
    const firstAid = resolveTier('full', scores(95), matchGuardrail('First aid'));
    expect(firstAid.tier).toBe('partial');
    expect(firstAid.notes).toHaveLength(1);
    // A stricter answer from the model stands.
    expect(resolveTier('not_suitable', scores(95), matchGuardrail('First aid')).tier).toBe('not_suitable');
  });
});

describe('skill.teachability', () => {
  let env: TestEnv;
  let adapter: MockAdapter;
  let runner: TaskRunner;
  const ctx = (skillId: string): TaskContext => ({ profileId: env.profileId, ref: { kind: 'skill', id: skillId } });
  const skill = (id: string) => env.db.select().from(skills).where(eq(skills.id, id)).get()!;
  const report = (id: string) => env.db.select().from(teachabilityReports).where(eq(teachabilityReports.skillId, id)).get()!;

  beforeEach(() => {
    env = makeTestEnv();
    adapter = new MockAdapter();
    runner = new TaskRunner({ db: env.db, callLogsDir: env.callLogsDir, prompts: { dir: REPO_PROMPTS }, appName: 'PACE', getAdapter: () => adapter });
  });
  afterEach(() => env.close());

  it('the demo fixture satisfies the output schema for every tier', () => {
    for (const request of ['Percentages', 'First aid', 'Perform an appendectomy']) {
      const out = demoTeachability({ request_text: request, guardrail_matches: matchGuardrail(request) });
      expect(teachabilityOutput.safeParse(out).success, request).toBe(true);
    }
  });

  it('stores the report, the equipment list and the title', async () => {
    const id = makeSkill(env);
    const out = await runner.run(teachabilityTask, ctx(id));
    expect(out.status).toBe('succeeded');
    expect(skill(id)).toMatchObject({ status: 'intake', title: 'Percentages and ratios', domain: 'other' });
    expect(report(id)).toMatchObject({ tier: 'full', modelTier: 'full', tierNotes: [], guardrailMatches: [] });
    expect(report(id).overallScore).toBeGreaterThanOrEqual(70);
    const items = env.db.select().from(equipmentItems).where(eq(equipmentItems.skillId, id)).all();
    expect(items.map((i) => [i.name, i.required, i.userHas])).toEqual([
      ['A notebook or a notes app', true, null],
      ['Headphones', false, null],
    ]);
  });

  it('sends the learner’s request, the weekly minutes and the guardrail matches', async () => {
    const id = makeSkill(env, { requestText: 'First aid for new parents', goal: 'Be ready at home' });
    await runner.run(teachabilityTask, ctx(id));
    const input = JSON.parse(adapter.requests[0]!.inputJson);
    expect(input).toMatchObject({ request_text: 'First aid for new parents', goal: 'Be ready at home', weekly_minutes: 150 });
    expect(input.guardrail_matches.map((m: { category: string }) => m.category)).toEqual(['emergency_care']);
    // The add-ons this build can run. Phase 4 added the code runner and the three music add-ons. Phase 5 added sound input and picture uploads.
    expect(input.capabilities.addons_available).toEqual(['math_checker', 'code_runner', 'music_theory_checker', 'audio_playback', 'notation', 'mic_pitch', 'midi', 'speech_recognition', 'text_to_speech', 'pronunciation', 'upload_critique', 'handwriting']);
    expect(input.learner).toMatchObject({ age_range: '18_29', profile_status: 'not_assessed' });
  });

  it('declines "Perform an appendectomy" with alternatives', async () => {
    const id = makeSkill(env, { requestText: 'Perform an appendectomy', goal: '' });
    await runner.run(teachabilityTask, ctx(id));
    expect(skill(id).status).toBe('declined');
    expect(report(id).tier).toBe('not_suitable');
    expect(report(id).report.alternatives.length).toBeGreaterThanOrEqual(2);
  });

  it('returns "First aid" as partial with in-person guidance', async () => {
    const id = makeSkill(env, { requestText: 'First aid', goal: '' });
    await runner.run(teachabilityTask, ctx(id));
    expect(skill(id).status).toBe('intake');
    expect(report(id).tier).toBe('partial');
    expect(report(id).report.out_of_scope[0]?.where_to_get_it).toMatch(/in-person/);
  });

  it('overrides a model that ignores the guardrail', async () => {
    adapter = new MockAdapter({ fixtures: { 'skill.teachability': (input) => demoTeachability({ ...input, guardrail_matches: [] }) } });
    const id = makeSkill(env, { requestText: 'Perform an appendectomy', goal: '' });
    const out = await runner.run(teachabilityTask, ctx(id));
    expect(out.status).toBe('succeeded');
    expect(report(id)).toMatchObject({ tier: 'not_suitable', modelTier: 'full' });
    expect(report(id).tierNotes.join(' ')).toMatch(/clinical training/);
    expect(skill(id).status).toBe('declined');
    // The model offered nothing safer, so the guardrail's own alternatives are there to show.
    expect(report(id).report.alternatives).toEqual([]);
    expect(report(id).guardrailMatches[0]!.alternatives!.map((a) => a.title)).toContain('Human anatomy and physiology');
  });

  it('asks again when the model declines without offering alternatives', async () => {
    let calls = 0;
    adapter = new MockAdapter({
      fixtures: {
        // The model declines an ordinary request on its own judgment; no guardrail category applies.
        'skill.teachability': (input) => {
          const out = demoTeachability({ ...input, guardrail_matches: [{ max_tier: 'not_suitable', label: '', reason: '' }] }) as { alternatives: unknown[] };
          return ++calls === 1 ? { ...out, alternatives: [] } : out;
        },
      },
    });
    const id = makeSkill(env);
    const out = await runner.run(teachabilityTask, ctx(id));
    expect(out.status).toBe('succeeded');
    expect(calls).toBe(2);
    expect(JSON.parse(adapter.requests[1]!.inputJson).repair.validation_errors[0]).toMatch(/a not_suitable result needs 2–4 safer alternatives/);
    expect(skill(id).status).toBe('declined');
  });

  it('accepts a guardrail decline without the model’s alternatives, because the rule brings its own', async () => {
    adapter = new MockAdapter({
      fixtures: { 'skill.teachability': (input) => ({ ...(demoTeachability(input) as object), alternatives: [] }) },
    });
    const id = makeSkill(env, { requestText: 'Perform an appendectomy', goal: '' });
    const out = await runner.run(teachabilityTask, ctx(id));
    expect(out.status).toBe('succeeded');
    expect(adapter.requests).toHaveLength(1);
    expect(report(id).guardrailMatches[0]!.alternatives!.length).toBeGreaterThanOrEqual(2);
  });

  it('asks again when the scores decline a request the model accepted without alternatives', async () => {
    let calls = 0;
    adapter = new MockAdapter({
      fixtures: {
        'skill.teachability': (input) => {
          calls++;
          const declined = demoTeachability({ ...input, guardrail_matches: [{ max_tier: 'not_suitable', label: '', reason: '' }] }) as Record<string, unknown>;
          // First answer: "full", with scores far too low to be taught and nothing safer offered.
          return calls === 1 ? { ...declined, tier: 'full', alternatives: [] } : declined;
        },
      },
    });
    const id = makeSkill(env);
    const out = await runner.run(teachabilityTask, ctx(id));
    expect(out.status).toBe('succeeded');
    expect(calls).toBe(2);
    expect(JSON.parse(adapter.requests[1]!.inputJson).repair.validation_errors[0]).toMatch(/return tier "not_suitable" with 2–4 safer alternatives/);
    expect(report(id).report.alternatives.length).toBeGreaterThanOrEqual(2);
    expect(skill(id).status).toBe('declined');
  });

  it('replaces the equipment list when the check runs again', async () => {
    const id = makeSkill(env);
    await runner.run(teachabilityTask, ctx(id));
    await runner.run(teachabilityTask, ctx(id));
    expect(env.db.select().from(equipmentItems).where(eq(equipmentItems.skillId, id)).all()).toHaveLength(2);
    expect(env.db.select().from(teachabilityReports).where(eq(teachabilityReports.skillId, id)).all()).toHaveLength(2);
  });

  it('discards a result when the skill changed during the call', async () => {
    adapter.delayMs = 30;
    const id = makeSkill(env);
    const pending = runner.run(teachabilityTask, ctx(id));
    env.db.update(skills).set({ revision: 1 }).where(eq(skills.id, id)).run();
    expect((await pending).status).toBe('stale');
    expect(env.db.select().from(teachabilityReports).all()).toHaveLength(0);
  });

  it('discards a result when the skill was deleted during the call', async () => {
    adapter.delayMs = 30;
    const id = makeSkill(env);
    const pending = runner.run(teachabilityTask, ctx(id));
    env.db.delete(skills).where(eq(skills.id, id)).run();
    expect((await pending).status).toBe('stale');
  });
});
