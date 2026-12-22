import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { attempts, courseMaps, eq, lessons, nodes, receipts, skills, stamp } from '@pace/db';
import { demoGrade } from '../../../ai/src/demoContent';
import { MockAdapter } from '../../../ai/src/mock';
import { courseLevelTask, courseOutlineTask, latestMap } from '../course/tasks';
import type { LessonOutput } from '../lessons/schema';
import { applyReviewDecision, contentReviewTask, contentSolveTask, lessonBuildTask, lessonVersions, nextLessonStep, startLessonRun } from '../lessons/tasks';
import { teachabilityTask } from '../skills/teachability';
import { TaskRunner } from '../tasks/runner';
import type { TaskContext } from '../tasks/types';
import { makeSkill, makeTestEnv, REPO_PROMPTS, type TestEnv } from '../testing';
import { gradeAttempt, productionText } from './receipts';

let env: TestEnv;
let adapter: MockAdapter;
let runner: TaskRunner;
let skillId: string;
let versionId: string;
let body: LessonOutput;

const on = (kind: string, id: string, params?: Record<string, unknown>): TaskContext => ({ profileId: env.profileId, ref: { kind, id }, params });
const useAdapter = (a: MockAdapter) => {
  adapter = a;
  runner = new TaskRunner({ db: env.db, callLogsDir: env.callLogsDir, prompts: { dir: REPO_PROMPTS }, appName: 'PACE', getAdapter: () => adapter });
};
const gradeCalls = () => adapter.requests.filter((r) => r.taskId === 'answer.grade');
const allReceipts = () => env.db.select().from(receipts).all();

/** Stores an answer the way the lesson player does, and returns its ID. */
function answer(nodeKey: string, response: Record<string, unknown>, extra: Partial<typeof attempts.$inferInsert> = {}): string {
  const verifyId = body.segments.find((s) => s.node_id === nodeKey && s.kind === 'verify')!;
  const meta = stamp();
  env.db
    .insert(attempts)
    .values({
      ...meta,
      profileId: env.profileId,
      skillId,
      lessonId: null,
      contentVersionId: versionId,
      itemId: (verifyId as { exercise_ids: string[] }).exercise_ids[0]!,
      nodeKey,
      context: 'verify',
      response,
      confidence: 90,
      submittedAt: meta.createdAt,
      ...extra,
    })
    .run();
  return meta.id;
}
const grade = (id: string, kind: Parameters<typeof gradeAttempt>[2] = 'encode') => gradeAttempt({ db: env.db, tasks: runner }, id, kind);

beforeEach(async () => {
  env = makeTestEnv();
  useAdapter(new MockAdapter());
  skillId = makeSkill(env, { dailyMinutes: 60 });
  await runner.run(teachabilityTask, on('skill', skillId));
  env.db.update(skills).set({ status: 'mapping' }).where(eq(skills.id, skillId)).run();
  await runner.run(courseOutlineTask, on('skill', skillId));
  env.db.update(courseMaps).set({ status: 'approved' }).where(eq(courseMaps.id, latestMap(env.db, skillId, ['draft'])!.id)).run();
  await runner.run(courseLevelTask, on('skill', skillId, { levelKey: 'L1' }));
  // With 60-minute sessions the second lesson holds the procedure n3 and the concept n4.
  const lesson = env.db.select().from(lessons).where(eq(lessons.lessonKey, 'les2')).get()!;
  env.db.transaction((tx) => startLessonRun(tx, lesson.id, Date.now()));
  for (let pass = 0; pass < 8; pass++) {
    env.db.transaction((tx) => applyReviewDecision(tx, lesson.id, Date.now()));
    const next = nextLessonStep(env.db, lesson.id);
    if (next.step === 'done') break;
    if (next.step === 'build') await runner.run(lessonBuildTask, on('lesson', lesson.id));
    else if (next.step === 'solve') await runner.run(contentSolveTask, on('content', next.versionId));
    else if (next.step === 'review') await runner.run(contentReviewTask, on('content', next.versionId));
  }
  const version = lessonVersions(env.db, lesson.id)[0]!;
  expect(version.status).toBe('published');
  versionId = version.id;
  body = version.body as LessonOutput;
  adapter.requests.length = 0;
});
afterEach(() => env.close());

describe('gradeAttempt', () => {
  it('writes one receipt for a full answer, with the score, the rating and who graded it', async () => {
    const id = answer('n4', { type: 'free_recall', text: 'The method works because ten percent is a tenth.' });
    const result = await grade(id);
    expect(result).toMatchObject({ status: 'graded', judged: { grade: 'recalled', score: 1, flags: [] } });
    const [receipt] = allReceipts();
    expect(receipt).toMatchObject({
      attemptId: id,
      nodeKey: 'n4',
      kind: 'encode',
      grade: 'recalled',
      modelGrade: 'recalled',
      rating: 'easy',
      score: 1,
      confidence: 90,
      production: 'The method works because ten percent is a tenth.',
      contentVersionId: versionId,
      flags: [],
    });
    expect(receipt!.graderIdentity).toMatch(/^mock:mock:[0-9a-f]{16}$/);
    expect(receipt!.criteria.map((c) => c.status)).toEqual(['met', 'met']);
    expect(env.db.select().from(nodes).where(eq(nodes.nodeKey, 'n4')).get()!.state).toBe('learning');
  });

  it('shows the grader the item, the rubric and the answer, and nothing from the lesson', async () => {
    await grade(answer('n4', { type: 'free_recall', text: 'The method works because ten percent is a tenth.' }));
    const sent = gradeCalls()[0]!.inputJson;
    const input = JSON.parse(sent);
    expect(input.items).toHaveLength(1);
    expect(input.items[0]).toMatchObject({ kind: 'encode', confidence: 90, production_truncated: false, tool_results: [], appeal: null });
    expect(input.items[0].item).toMatchObject({ type: 'free_recall', node_kind: 'concept', rubric: [{ id: 'c1', core: true }, { id: 'c2', core: false }] });
    for (const hidden of ['Read the question again', 'Demo mode: with the real AI engine', 'this is where the idea is explained', 'Sample lesson', 'segments']) {
      expect(sent, hidden).not.toContain(hidden);
    }
  });

  it('lapses a blank answer in code, with no AI call', async () => {
    const id = answer('n4', { type: 'free_recall', text: '   ' }, { confidence: null });
    const result = await grade(id);
    expect(result).toMatchObject({ status: 'graded', judged: { grade: 'lapsed', score: 0 } });
    expect(gradeCalls()).toHaveLength(0);
    expect(allReceipts()[0]).toMatchObject({ grade: 'lapsed', rating: 'again', graderIdentity: 'code', confidence: null });
  });

  it('asks a second grader about a partial on a boundary', async () => {
    const id = answer('n4', { type: 'free_recall', text: 'ten percent first' }, { confidence: 50 });
    const result = await grade(id);
    expect(result).toMatchObject({ judged: { grade: 'partial' } });
    expect(gradeCalls().map((r) => JSON.parse(r.inputJson).items[0].sid)).toEqual([`${id}.1`, `${id}.2`]);
    expect(allReceipts()).toHaveLength(1);
    expect(allReceipts()[0]).toMatchObject({ grade: 'partial', rating: 'hard', flags: [] });
  });

  it('writes nothing when the second grader cannot be reached, and a retry reuses the first', async () => {
    const original = adapter.runStructured.bind(adapter);
    let blockSecond = true;
    adapter.runStructured = async (req) => {
      const second = JSON.parse(req.inputJson).items?.[0]?.sid.endsWith('.2');
      adapter.mode = second && blockSecond ? 'rate_limited' : 'valid';
      return original(req);
    };
    const id = answer('n4', { type: 'free_recall', text: 'ten percent first' });
    expect(await grade(id)).toMatchObject({ status: 'failed', reason: 'rate_limited' });
    expect(allReceipts()).toHaveLength(0);
    expect(env.db.select().from(nodes).where(eq(nodes.nodeKey, 'n4')).get()!.state).toBe('untouched');

    blockSecond = false;
    const before = gradeCalls().length;
    expect(await grade(id)).toMatchObject({ status: 'graded', judged: { grade: 'partial' } });
    // Only the second grader is called again: the first one's answer was kept.
    expect(gradeCalls().slice(before).map((r) => JSON.parse(r.inputJson).items[0].sid)).toEqual([`${id}.2`]);
    expect(allReceipts()).toHaveLength(1);
  });

  it('takes the lower grade when two graders disagree, and flags it', async () => {
    useAdapter(
      new MockAdapter({
        fixtures: {
          'answer.grade': (input) => {
            const out = demoGrade(input) as { results: { sid: string; grade: string; criteria: { status: string; points_awarded: number }[] }[] };
            if (out.results[0]!.sid.endsWith('.2')) {
              out.results[0]!.grade = 'lapsed';
              out.results[0]!.criteria.forEach((c) => Object.assign(c, { status: 'missed', points_awarded: 0 }));
            }
            return out;
          },
        },
      }),
    );
    await grade(answer('n4', { type: 'free_recall', text: 'ten percent first' }));
    expect(allReceipts()[0]).toMatchObject({ grade: 'lapsed', rating: 'again', score: 0 });
    expect(allReceipts()[0]!.flags).toContain('graders_disagree: partial and lapsed');
  });

  it('keeps the lower reading when a grade contradicts its own criteria', async () => {
    useAdapter(
      new MockAdapter({
        fixtures: {
          'answer.grade': (input) => {
            const out = demoGrade(input) as { results: { grade: string; criteria: { criterion_id: string; status: string; points_awarded: number }[] }[] };
            out.results[0]!.grade = 'recalled';
            Object.assign(out.results[0]!.criteria.find((c) => c.criterion_id === 'c1')!, { status: 'missed', points_awarded: 0 });
            return out;
          },
        },
      }),
    );
    await grade(answer('n4', { type: 'free_recall', text: 'The method works because ten percent is a tenth.' }));
    expect(allReceipts()[0]).toMatchObject({ grade: 'lapsed', modelGrade: 'recalled', rating: 'again' });
    expect(allReceipts()[0]!.flags[0]).toContain('grade_mismatch');
  });

  it('applies once: grading the same answer again returns the same receipt and calls nothing', async () => {
    const id = answer('n4', { type: 'free_recall', text: 'The method works because ten percent is a tenth.' });
    const first = await grade(id);
    const calls = gradeCalls().length;
    const second = await grade(id);
    expect(second).toEqual(first);
    expect(gradeCalls()).toHaveLength(calls);
    expect(allReceipts()).toHaveLength(1);
  });

  it('grades practice for feedback only: no receipt, no change to the node', async () => {
    const id = answer('n4', { type: 'free_recall', text: 'The method works because ten percent is a tenth.' }, { context: 'practice' });
    const result = await grade(id, 'practice');
    expect(result).toMatchObject({ status: 'graded', receiptId: null, judged: { grade: 'recalled' } });
    expect(allReceipts()).toHaveLength(0);
    expect(env.db.select().from(nodes).where(eq(nodes.nodeKey, 'n4')).get()!.state).toBe('untouched');
    expect(JSON.parse(gradeCalls()[0]!.inputJson).items[0].kind).toBe('practice');
  });

  it('passes code’s check of the final number to the grader, with the item exactly as it was written', async () => {
    const id = answer('n3', { type: 'worked_problem', text: 'Ten percent is 8, so thirty-five is about 29.', final: '29' }, { result: { numeric: { parsed: 29, correct: false, key: 28 } } });
    const result = await grade(id);
    const item = JSON.parse(gradeCalls()[0]!.inputJson).items[0];
    expect(item.item).toMatchObject({ type: 'worked_problem', node_kind: 'procedure', prompt_md: 'What is 35% of 80? Show each step.', answer_key: { final_answer: '28' } });
    expect(item.production).toBe('Ten percent is 8, so thirty-five is about 29.\n\nFinal answer: 29');
    expect(item.tool_results).toEqual([{ tool: 'math_checker', check: expect.any(String), learner_value: 29, key_value: 28, equal: false }]);
    expect(result).toMatchObject({ judged: { grade: 'lapsed' } });
    expect(allReceipts()[0]).toMatchObject({ grade: 'lapsed', errorClass: 'conceptual', rating: 'again' });
  });

  it('stores an ungradable result without touching the schedule or the node, and asks again when it has no reason', async () => {
    let calls = 0;
    useAdapter(
      new MockAdapter({
        fixtures: {
          'answer.grade': (input) => {
            const out = demoGrade(input) as { results: Record<string, unknown>[] };
            Object.assign(out.results[0]!, { grade: 'ungradable', criteria: [], ungradable_reason: ++calls === 1 ? null : 'The answer is a string of random characters.' });
            return out;
          },
        },
      }),
    );
    const result = await grade(answer('n4', { type: 'free_recall', text: 'asdf qwer zxcv uiop hjkl bnm' }));
    expect(calls).toBe(2);
    expect(result).toMatchObject({ status: 'graded', judged: { grade: 'ungradable' }, ungradableReason: 'The answer is a string of random characters.' });
    expect(allReceipts()[0]).toMatchObject({ grade: 'ungradable', rating: null, ungradableReason: 'The answer is a string of random characters.' });
    expect(env.db.select().from(nodes).where(eq(nodes.nodeKey, 'n4')).get()!.state).toBe('untouched');
  });

  it('reports a plan limit without writing anything, and grades once the limit has passed', async () => {
    const id = answer('n4', { type: 'free_recall', text: 'The method works because ten percent is a tenth.' });
    adapter.mode = 'rate_limited';
    expect(await grade(id)).toMatchObject({ status: 'failed', reason: 'rate_limited', resetsAt: expect.any(Number) });
    expect(allReceipts()).toHaveLength(0);
    adapter.mode = 'valid';
    expect(await grade(id)).toMatchObject({ status: 'graded', judged: { grade: 'recalled' } });
    expect(allReceipts()).toHaveLength(1);
  });

  it('removes attempts and receipts with their skill', async () => {
    await grade(answer('n4', { type: 'free_recall', text: 'The method works because ten percent is a tenth.' }));
    env.db.delete(skills).where(eq(skills.id, skillId)).run();
    expect(env.db.select().from(attempts).all()).toHaveLength(0);
    expect(allReceipts()).toHaveLength(0);
  });
});

describe('productionText', () => {
  it('joins the working and the final answer, and copes with either missing', () => {
    expect(productionText({ text: ' working ', final: ' 8 ' })).toBe('working\n\nFinal answer: 8');
    expect(productionText({ text: '', final: '8' })).toBe('Final answer: 8');
    expect(productionText({ text: 'just words' })).toBe('just words');
    expect(productionText(null)).toBe('');
  });
});
