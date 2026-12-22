import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { contentVersions, courseMaps, eq, lessons, skills } from '@pace/db';
import { demoLesson, demoVerify } from '../../../ai/src/demoContent';
import { MockAdapter } from '../../../ai/src/mock';
import { courseLevelTask, courseOutlineTask, latestMap } from '../course/tasks';
import { teachabilityTask } from '../skills/teachability';
import { TaskRunner } from '../tasks/runner';
import type { TaskContext } from '../tasks/types';
import { WIDGETS } from '../catalog';
import { makeSkill, makeTestEnv, REPO_PROMPTS, type TestEnv } from '../testing';
import { levelLessons } from './plan';
import type { LessonOutput } from './schema';
import { LESSON_NOT_VERIFIED, applyReviewDecision, contentReviewTask, contentSolveTask, failLesson, lessonBuildTask, lessonVersions, nextLessonStep, startLessonRun } from './tasks';

let env: TestEnv;
let adapter: MockAdapter;
let runner: TaskRunner;
let skillId: string;

const on = (kind: string, id: string, params?: Record<string, unknown>): TaskContext => ({ profileId: env.profileId, ref: { kind, id }, params });
const allLessons = () => env.db.select().from(lessons).where(eq(lessons.skillId, skillId)).all().sort((a, b) => a.lessonKey.localeCompare(b.lessonKey, 'en', { numeric: true }));
const lesson = (key: string) => allLessons().find((l) => l.lessonKey === key)!;
const inputsFor = (taskId: string, mode?: string) =>
  adapter.requests.filter((r) => r.taskId === taskId).map((r) => JSON.parse(r.inputJson)).filter((i) => !mode || i.mode === mode);

/** Runs a lesson the way the background job does: apply decisions, take the next step, repeat. */
async function generate(lessonId: string): Promise<string> {
  env.db.transaction((tx) => startLessonRun(tx, lessonId, Date.now()));
  for (let pass = 0; pass < 12; pass++) {
    env.db.transaction((tx) => applyReviewDecision(tx, lessonId, Date.now()));
    const next = nextLessonStep(env.db, lessonId);
    if (next.step === 'done') return 'done';
    if (next.step === 'fail') {
      env.db.transaction((tx) => failLesson(tx, lessonId, next.reason, Date.now()));
      return next.reason;
    }
    const out =
      next.step === 'build'
        ? await runner.run(lessonBuildTask, on('lesson', lessonId))
        : next.step === 'solve'
          ? await runner.run(contentSolveTask, on('content', next.versionId))
          : await runner.run(contentReviewTask, on('content', next.versionId));
    if (out.status !== 'succeeded') return `${next.step} ${out.status}: ${out.errors[0]}`;
  }
  return 'too many passes';
}

const reviewWith = (decide: (input: any, call: number) => Record<string, unknown>) => {
  let reviews = 0;
  adapter = new MockAdapter({
    fixtures: { 'content.verify': (input) => (input.mode === 'solve' ? demoVerify(input) : { ...(demoVerify(input) as object), ...decide(input, ++reviews) }) },
  });
  runner = new TaskRunner({ db: env.db, callLogsDir: env.callLogsDir, prompts: { dir: REPO_PROMPTS }, appName: 'PACE', getAdapter: () => adapter });
};
const issue = { id: 'i1', target: 'exercise', target_id: 'e1', severity: 'critical', type: 'wrong_answer_key', explanation: 'The explanation is wrong.', suggested_fix: 'Say it plainly.' };
const fix = (input: any) => {
  const target = (input.content as LessonOutput).exercises[0]!;
  return { verdict: 'fix', issues: [{ ...issue, target_id: target.id }], patches: [{ issue_id: 'i1', target: 'exercise', id: target.id, field: 'explanation_md', value_json: '"A corrected explanation."' }] };
};

beforeEach(async () => {
  env = makeTestEnv();
  adapter = new MockAdapter();
  runner = new TaskRunner({ db: env.db, callLogsDir: env.callLogsDir, prompts: { dir: REPO_PROMPTS }, appName: 'PACE', getAdapter: () => adapter });
  skillId = makeSkill(env);
  await runner.run(teachabilityTask, on('skill', skillId));
  env.db.update(skills).set({ status: 'mapping' }).where(eq(skills.id, skillId)).run();
  await runner.run(courseOutlineTask, on('skill', skillId));
  const draft = latestMap(env.db, skillId, ['draft'])!;
  env.db.update(courseMaps).set({ status: 'approved' }).where(eq(courseMaps.id, draft.id)).run();
  env.db.update(skills).set({ status: 'mapping' }).where(eq(skills.id, skillId)).run();
  await runner.run(courseLevelTask, on('skill', skillId, { levelKey: 'L1' }));
});
afterEach(() => env.close());

describe('planning lessons', () => {
  it('groups a level’s concepts into lessons that fit the session, unit by unit', () => {
    // Unit 1 holds a 20-minute idea and an 8-minute fact; unit 2 holds two 20-minute nodes. Sessions are 30 minutes.
    expect(allLessons().map((l) => [l.lessonKey, l.nodeKeys, l.status, l.targetMinutes, l.order])).toEqual([
      ['les1', ['n1', 'n2'], 'queued', 30, 0],
      ['les2', ['n3'], 'queued', 30, 1],
      ['les3', ['n4'], 'queued', 30, 2],
    ]);
  });

  it('decides how each concept is taught before the lesson is written', () => {
    expect(lesson('les1').teachingPlan).toEqual([
      { node_id: 'n1', sequencing: 'example_first', primary_format: 'text', ladder_start: null, feedback_condition: 'hint_ladder' },
      { node_id: 'n2', sequencing: 'example_first', primary_format: 'text', ladder_start: null, feedback_condition: 'hint_ladder' },
    ]);
    expect(lesson('les2').teachingPlan[0]).toMatchObject({ node_id: 'n3', ladder_start: 'L1' });
  });

  it('keeps numbering lessons across levels, and replaces a level’s lessons when it is mapped again', async () => {
    await runner.run(courseLevelTask, on('skill', skillId, { levelKey: 'L2' }));
    expect(allLessons().map((l) => l.lessonKey)).toEqual(['les1', 'les2', 'les3', 'les4', 'les5', 'les6']);
    await runner.run(courseLevelTask, on('skill', skillId, { levelKey: 'L1' }));
    expect(allLessons().map((l) => l.lessonKey)).toEqual(['les4', 'les5', 'les6', 'les7', 'les8', 'les9']);
    const level = env.db.select().from(lessons).where(eq(lessons.lessonKey, 'les7')).get()!;
    expect(levelLessons(env.db, level.levelId).map((l) => l.lessonKey)).toEqual(['les7', 'les8', 'les9']);
  });
});

describe('lesson.build', () => {
  it('sends the plan, the nodes with their prerequisites, and only what this build can show', async () => {
    await runner.run(lessonBuildTask, on('lesson', lesson('les2').id));
    const input = inputsFor('lesson.build')[0];
    expect(input.lesson).toEqual({ id: 'les2', purpose: 'new', node_ids: ['n3'], target_minutes: 30 });
    expect(input.teaching_plan).toHaveLength(1);
    expect(input.nodes[0]).toMatchObject({ id: 'n3', kind: 'procedure' });
    expect(input.nodes[0].prerequisites).toEqual([{ id: 'n2', title: expect.any(String), claim: expect.any(String), state: 'untouched', in_this_lesson: false }]);
    expect(input.nodes[0].practice.variant_template.stem).toBe('What is {p}% of {n}?');
    expect(input.capabilities).toMatchObject({ formats: ['text', 'visual', 'interactive'], asset_kinds: ['mermaid', 'svg', 'katex', 'code', 'notation'] });
    // The builder is handed the whole widget catalog, each entry with its params shape and an example.
    expect(input.widget_catalog.map((w: { name: string }) => w.name)).toEqual([...WIDGETS]);
    expect(input.widget_catalog.every((w: { params_schema: unknown; example_params: unknown; rules: string[] }) => w.params_schema && w.example_params && w.rules.length > 0)).toBe(true);
    expect(input.learner).toMatchObject({ chunk_size: 4, target_success_rate: 0.82, profile_status: 'not_assessed' });
    expect(input.verifier_feedback).toBeNull();
    expect(input.link_allowlist).toContain('wikipedia.org');
  });

  it('stores a checked version and the title, and leaves the lesson unpublished', async () => {
    const id = lesson('les1').id;
    const out = await runner.run(lessonBuildTask, on('lesson', id));
    expect(out.status).toBe('succeeded');
    const [version] = lessonVersions(env.db, id);
    expect(version).toMatchObject({ version: 1, status: 'checked', kind: 'lesson', ownerId: id });
    expect(version!.verification).toEqual({ run: 0, generation: 0, patchedFrom: null, solve: null, review: null, rejected: null });
    expect(lesson('les1')).toMatchObject({ status: 'queued', currentVersionId: null });
    expect(lesson('les1').title).toMatch(/^Sample lesson/);
  });

  it('sends a lesson that breaks a rule back to the builder', async () => {
    let calls = 0;
    adapter = new MockAdapter({
      fixtures: {
        'lesson.build': (input) => {
          const out = demoLesson(input) as LessonOutput;
          if (++calls === 1) out.segments = out.segments.filter((s) => s.kind !== 'predict');
          return out;
        },
      },
    });
    runner = new TaskRunner({ db: env.db, callLogsDir: env.callLogsDir, prompts: { dir: REPO_PROMPTS }, appName: 'PACE', getAdapter: () => adapter });
    const out = await runner.run(lessonBuildTask, on('lesson', lesson('les1').id));
    expect(out.status).toBe('succeeded');
    expect(JSON.parse(adapter.requests[1]!.inputJson).repair.validation_errors.join()).toContain('must open with open_gap, then predict');
  });
});

describe('verification and publishing', () => {
  it('publishes a lesson that passes: build, blind solve, review', async () => {
    const id = lesson('les1').id;
    expect(await generate(id)).toBe('done');
    expect(adapter.requests.slice(-3).map((r) => r.taskId)).toEqual(['lesson.build', 'content.verify', 'content.verify']);
    const [version] = lessonVersions(env.db, id);
    expect(version!.status).toBe('published');
    expect(version!.verification.solve!.comparison.filter((c) => c.agreement === 'mismatch')).toEqual([]);
    expect(version!.verification.review).toMatchObject({ verdict: 'pass', issues: [] });
    expect(lesson('les1')).toMatchObject({ status: 'ready', currentVersionId: version!.id, failure: null, run: 1 });
    // Added up by code from the segments: 12.5 minutes for the idea and 9 for the fact.
    expect(lesson('les1').estMinutes).toBe(21.5);
  });

  it('gives the solver the whitelist and the reviewer everything', async () => {
    await generate(lesson('les1').id);
    const [solve] = inputsFor('content.verify', 'solve');
    expect(Object.keys(solve).sort()).toEqual(['content_kind', 'envelope', 'framework_equivalent', 'mode', 'skill_title', 'solve_items']);
    expect(JSON.stringify(solve)).not.toContain('model_answer_md');
    const [review] = inputsFor('content.verify', 'review');
    expect(review.content.exercises[0].answer).toBeDefined();
    expect(review.solve_results).toHaveLength(solve.solve_items.length);
    expect(review.key_comparison.some((c: { agreement: string }) => c.agreement === 'match')).toBe(true);
    expect(review.tool_results.hint_leak_scan).toContain('no practice hint contains');
    expect(review.learner.teaching_plan).toHaveLength(2);
    expect(review.patched_version).toBe(false);
  });

  it('applies the reviewer’s corrections as a new version, and reviews that version once more', async () => {
    reviewWith((input, call) => (call === 1 ? fix(input) : {}));
    const id = lesson('les1').id;
    expect(await generate(id)).toBe('done');
    const versions = lessonVersions(env.db, id).reverse();
    expect(versions.map((v) => [v.version, v.status])).toEqual([
      [1, 'superseded'],
      [2, 'published'],
    ]);
    expect((versions[0]!.body as LessonOutput).exercises[0]!.explanation_md).toContain('Demo mode');
    expect((versions[1]!.body as LessonOutput).exercises[0]!.explanation_md).toBe('A corrected explanation.');
    expect(versions[1]!.verification).toMatchObject({ patchedFrom: versions[0]!.id, generation: 0 });
    // One blind solve only; the corrected version carries those answers into its extra review.
    expect(inputsFor('content.verify', 'solve')).toHaveLength(1);
    const reviews = inputsFor('content.verify', 'review');
    expect(reviews.map((r) => r.patched_version)).toEqual([false, true]);
    expect(reviews[1].content.exercises[0].explanation_md).toBe('A corrected explanation.');
  });

  it('writes the lesson again when the corrected version still does not pass, with the reviewer’s findings', async () => {
    reviewWith((input, call) => (call <= 2 ? fix(input) : {}));
    const id = lesson('les1').id;
    expect(await generate(id)).toBe('done');
    const versions = lessonVersions(env.db, id).reverse();
    expect(versions.map((v) => [v.version, v.status, v.verification.generation])).toEqual([
      [1, 'superseded', 0],
      [2, 'rejected', 0],
      [3, 'published', 1],
    ]);
    expect(versions[1]!.verification.rejected).toBe('The corrected version did not pass its second review.');
    const builds = inputsFor('lesson.build');
    expect(builds).toHaveLength(2);
    expect(builds[1].verifier_feedback[0]).toMatchObject({ id: 'i1', type: 'wrong_answer_key' });
    expect(inputsFor('content.verify', 'solve')).toHaveLength(2);
  });

  it('gives up visibly after one regeneration, and a retry starts a clean run', async () => {
    reviewWith(() => ({ verdict: 'regenerate', regenerate_reason: 'The explanations are wrong throughout.' }));
    const id = lesson('les1').id;
    const reason = await generate(id);
    expect(reason).toBe(LESSON_NOT_VERIFIED);
    // The reviewer's own words stay in the version record, not in what the learner is shown.
    expect(lessonVersions(env.db, id)[0]!.verification.rejected).toBe('The explanations are wrong throughout.');
    expect(lessonVersions(env.db, id).map((v) => v.status)).toEqual(['rejected', 'rejected']);
    expect(lesson('les1')).toMatchObject({ status: 'queued', currentVersionId: null });
    expect(lesson('les1').failure).toContain('twice');

    reviewWith(() => ({}));
    expect(await generate(id)).toBe('done');
    expect(lesson('les1')).toMatchObject({ status: 'ready', failure: null, run: 2 });
    expect(inputsFor('lesson.build')[0].verifier_feedback).toBeNull();
  });

  it('discards a review that arrives after its version was rejected', async () => {
    const id = lesson('les1').id;
    await runner.run(lessonBuildTask, on('lesson', id));
    const [version] = lessonVersions(env.db, id);
    await runner.run(contentSolveTask, on('content', version!.id));
    adapter.delayMs = 30;
    const pending = runner.run(contentReviewTask, on('content', version!.id));
    env.db.update(contentVersions).set({ status: 'rejected' }).where(eq(contentVersions.id, version!.id)).run();
    expect((await pending).status).toBe('stale');
    expect(lessonVersions(env.db, id)[0]!.verification.review).toBeNull();
  });

  it('never publishes on a review whose patches would not apply', async () => {
    reviewWith((input) => ({ ...fix(input), patches: [{ issue_id: 'i1', target: 'exercise', id: 'e99', field: 'answer', value_json: '{}' }] }));
    const id = lesson('les1').id;
    const result = await generate(id);
    expect(result).toMatch(/^review failed: patches\.0\.id: there is no exercise "e99"/);
    expect(lessonVersions(env.db, id)[0]!.status).toBe('checked');
    expect(lesson('les1').status).not.toBe('ready');
  });

  it('removes lessons and their versions with the skill', async () => {
    await generate(lesson('les1').id);
    env.db.delete(skills).where(eq(skills.id, skillId)).run();
    expect(env.db.select().from(lessons).all()).toHaveLength(0);
    expect(env.db.select().from(contentVersions).all()).toHaveLength(0);
  });
});
