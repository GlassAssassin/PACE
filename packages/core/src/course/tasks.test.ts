import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { courseMaps, eq, levels, nodes, skills, units } from '@pace/db';
import { demoCourseMap } from '../../../ai/src/demoContent';
import { MockAdapter } from '../../../ai/src/mock';
import { teachabilityTask } from '../skills/teachability';
import { TaskRunner } from '../tasks/runner';
import type { TaskContext } from '../tasks/types';
import { makeSkill, makeTestEnv, REPO_PROMPTS, type TestEnv } from '../testing';
import { courseLevelTask, courseOutlineTask, currentMap, latestMap, levelsToMap, mapLevels } from './tasks';

let env: TestEnv;
let adapter: MockAdapter;
let runner: TaskRunner;
let skillId: string;

const ctx = (params?: Record<string, unknown>): TaskContext => ({ profileId: env.profileId, ref: { kind: 'skill', id: skillId }, params });
const skill = () => env.db.select().from(skills).where(eq(skills.id, skillId)).get()!;
const lastInput = () => JSON.parse(adapter.requests.at(-1)!.inputJson);
const approve = () => {
  const draft = latestMap(env.db, skillId, ['draft'])!;
  env.db.update(courseMaps).set({ status: 'approved', approvedAt: Date.now() }).where(eq(courseMaps.id, draft.id)).run();
  env.db.update(skills).set({ status: 'mapping' }).where(eq(skills.id, skillId)).run();
};
const levelRow = (key: string) => mapLevels(env.db, currentMap(env.db, skillId)!.id).find((l) => l.levelKey === key)!;
const nodeKeys = (levelKey: string) =>
  env.db.select().from(nodes).where(eq(nodes.levelId, levelRow(levelKey).id)).all().sort((a, b) => a.order - b.order).map((n) => n.nodeKey);

beforeEach(async () => {
  env = makeTestEnv();
  adapter = new MockAdapter();
  runner = new TaskRunner({ db: env.db, callLogsDir: env.callLogsDir, prompts: { dir: REPO_PROMPTS }, appName: 'PACE', getAdapter: () => adapter });
  skillId = makeSkill(env);
  await runner.run(teachabilityTask, ctx());
  env.db.update(skills).set({ status: 'mapping' }).where(eq(skills.id, skillId)).run();
});
afterEach(() => env.close());

describe('course.map, outline mode', () => {
  it('stores a draft map with its levels and units, and waits for review', async () => {
    const out = await runner.run(courseOutlineTask, ctx());
    expect(out.status).toBe('succeeded');
    const map = currentMap(env.db, skillId)!;
    expect(map).toMatchObject({ version: 1, status: 'draft', startLevelKey: 'L1', ownerFeedback: null });
    expect(mapLevels(env.db, map.id).map((l) => [l.levelKey, l.order, l.estHours, l.mapState])).toEqual([
      ['L1', 0, 6, 'outline'],
      ['L2', 1, 8, 'outline'],
      ['L3', 2, 10, 'outline'],
    ]);
    expect(env.db.select().from(units).where(eq(units.levelId, levelRow('L1').id)).all()).toHaveLength(3);
    expect(skill().status).toBe('review_map');
  });

  it('tells the architect the scope, the capabilities and the policies', async () => {
    await runner.run(courseOutlineTask, ctx());
    const input = lastInput();
    expect(input).toMatchObject({ mode: 'outline', user_feedback: null, previous_outline: null, mastery_policies: ['default_concept', 'default_procedure', 'default_fact'] });
    expect(input.skill).toMatchObject({ title: 'Percentages and ratios', weekly_minutes: 150 });
    expect(input.teachability.tier).toBe('full');
    expect(input.capabilities.exercise_types).toContain('worked_problem');
    expect(input.capabilities.expression_language).toContain('_index');
  });

  it('a change request sends the old outline along and replaces the draft', async () => {
    await runner.run(courseOutlineTask, ctx());
    env.db.update(skills).set({ status: 'mapping' }).where(eq(skills.id, skillId)).run();
    const out = await runner.run(courseOutlineTask, ctx({ feedback: '  Fewer levels, please.  ' }));
    expect(out.status).toBe('succeeded');
    expect(lastInput().user_feedback).toBe('Fewer levels, please.');
    expect(lastInput().previous_outline.title).toBe('Percentages and ratios: sample course');
    const maps = env.db.select().from(courseMaps).where(eq(courseMaps.skillId, skillId)).all().sort((a, b) => a.version - b.version);
    expect(maps.map((m) => [m.version, m.status])).toEqual([
      [1, 'superseded'],
      [2, 'draft'],
    ]);
    expect(maps[1]).toMatchObject({ ownerFeedback: 'Fewer levels, please.', title: 'Percentages and ratios: sample course (revised)' });
  });

  it('is refused for a declined skill', async () => {
    skillId = makeSkill(env, { requestText: 'Perform an appendectomy', goal: '' });
    await runner.run(teachabilityTask, ctx());
    const out = await runner.run(courseOutlineTask, ctx());
    expect(out.status).toBe('failed');
    expect(env.db.select().from(courseMaps).where(eq(courseMaps.skillId, skillId)).all()).toHaveLength(0);
  });

  it('retries when the outline breaks a rule the app checks', async () => {
    let calls = 0;
    adapter = new MockAdapter({
      fixtures: {
        'course.map': (input) => {
          const out = demoCourseMap(input) as { start_level_id: string };
          return ++calls === 1 ? { ...out, start_level_id: 'L9' } : out;
        },
      },
    });
    const out = await runner.run(courseOutlineTask, ctx());
    expect(out.status).toBe('succeeded');
    expect(JSON.parse(adapter.requests[1]!.inputJson).repair.validation_errors[0]).toContain('start_level_id');
  });
});

describe('course.map, level mode', () => {
  beforeEach(async () => {
    await runner.run(courseOutlineTask, ctx());
  });

  it('needs an approved outline', async () => {
    const out = await runner.run(courseLevelTask, ctx({ levelKey: 'L1' }));
    expect(out.status).toBe('failed');
    if (out.status === 'failed') expect(out.errors[0]).toMatch(/approved/);
  });

  it('names the levels to detail first: the starting level and the next', () => {
    expect(levelsToMap(env.db, skillId)).toEqual([]);
    approve();
    expect(levelsToMap(env.db, skillId)).toEqual(['L1', 'L2']);
  });

  it('stores the concept nodes and makes the course active', async () => {
    approve();
    const out = await runner.run(courseLevelTask, ctx({ levelKey: 'L1' }));
    expect(out.status).toBe('succeeded');
    expect(nodeKeys('L1')).toEqual(['n1', 'n2', 'n3', 'n4']);
    expect(skill().status).toBe('active');
    expect(levelRow('L1')).toMatchObject({ mapState: 'mapped' });
    expect(levelsToMap(env.db, skillId)).toEqual(['L2']);

    const rows = env.db.select().from(nodes).where(eq(nodes.skillId, skillId)).all();
    const procedure = rows.find((n) => n.kind === 'procedure')!;
    expect(procedure.practice?.variant_template?.stem).toBe('What is {p}% of {n}?');
    expect(procedure.masteryPolicy).toMatchObject({ id: 'default_procedure', min_score: 0.85, min_separate_days: 2 });
    expect(rows.filter((n) => n.kind !== 'procedure').every((n) => n.practice === null)).toBe(true);
    expect(rows.every((n) => n.state === 'untouched')).toBe(true);
    expect(rows.find((n) => n.nodeKey === 'n2')!.edges.requires).toEqual(['n1']);
  });

  it('gives the next level the earlier nodes and continues the numbering', async () => {
    approve();
    await runner.run(courseLevelTask, ctx({ levelKey: 'L1' }));
    const out = await runner.run(courseLevelTask, ctx({ levelKey: 'L2' }));
    expect(out.status).toBe('succeeded');
    const input = lastInput();
    expect(input).toMatchObject({ mode: 'level', level_id: 'L2', next_node_number: 5, unmapped_earlier_levels: [] });
    expect(input.earlier_nodes.map((n: { id: string }) => n.id)).toEqual(['n1', 'n2', 'n3', 'n4']);
    expect(input.earlier_nodes[0]).toMatchObject({ level_id: 'L1', strand: 'ideas' });
    expect(nodeKeys('L2')).toEqual(['n5', 'n6', 'n7', 'n8']);
    expect(env.db.select().from(nodes).where(eq(nodes.nodeKey, 'n5')).get()!.edges.requires).toEqual(['n4']);
  });

  it('describes earlier levels that were never mapped', async () => {
    approve();
    await runner.run(courseLevelTask, ctx({ levelKey: 'L2' }));
    const input = lastInput();
    expect(input.earlier_nodes).toEqual([]);
    expect(input.unmapped_earlier_levels).toEqual([
      { level_id: 'L1', name: 'Foundations', can_do: expect.any(Array), unit_titles: ['Getting started', 'First methods', 'Foundations review'] },
    ]);
    // Mapping a later level first doesn't start the course: its starting level has no nodes yet.
    expect(skill().status).toBe('mapping');
  });

  it('never lowers the exam pass marks and fills in the capstone’s node list', async () => {
    adapter = new MockAdapter({
      fixtures: {
        'course.map': (input) => {
          const out = demoCourseMap(input) as { exam: { pass_policy: object }; capstone: { node_ids: string[] } };
          out.exam.pass_policy = { min_overall: 0.5, min_component: 0.9 };
          out.capstone.node_ids = ['n1'];
          return out;
        },
      },
    });
    approve();
    await runner.run(courseLevelTask, ctx({ levelKey: 'L1' }));
    expect(levelRow('L1').exam?.pass_policy).toEqual({ min_overall: 0.8, min_component: 0.9 });
    expect(levelRow('L1').capstone?.node_ids).toEqual(['n1', 'n2', 'n3', 'n4']);
  });

  it('replaces a level’s nodes when it is mapped again', async () => {
    approve();
    await runner.run(courseLevelTask, ctx({ levelKey: 'L1' }));
    await runner.run(courseLevelTask, ctx({ levelKey: 'L1' }));
    expect(nodeKeys('L1')).toEqual(['n1', 'n2', 'n3', 'n4']);
  });

  it('retries when the nodes break a rule, and fails after three tries', async () => {
    adapter = new MockAdapter({
      fixtures: {
        'course.map': (input) => {
          const out = demoCourseMap(input) as { nodes: { rubric: { core: boolean }[] }[] };
          out.nodes[0]!.rubric.forEach((r) => (r.core = true));
          return out;
        },
      },
    });
    approve();
    const out = await runner.run(courseLevelTask, ctx({ levelKey: 'L1' }));
    expect(out.status).toBe('failed');
    expect(adapter.requests).toHaveLength(3);
    expect(env.db.select().from(nodes).all()).toHaveLength(0);
    expect(levelRow('L1').mapState).toBe('outline');
  });

  it('removes the whole course with the skill', async () => {
    approve();
    await runner.run(courseLevelTask, ctx({ levelKey: 'L1' }));
    env.db.delete(skills).where(eq(skills.id, skillId)).run();
    for (const table of [courseMaps, levels, units, nodes]) expect(env.db.select().from(table).all()).toHaveLength(0);
  });
});
