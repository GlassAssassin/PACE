// The code exercise types (DECISIONS §2.12: `code`, `sql`), in the shared exercise shape (§2.16).
//
// A code exercise carries its own tests and, as its key, a reference solution plus a few deliberately
// broken ones. None of that code is ever run by the server (DECISIONS D12). Before a lesson with a
// code item is published, an open app window runs the reference solution against the tests in the
// sandbox, and then the broken ones, which must fail (spec/10 §10.5, spec/14 §14.5).
//
// Only lessons may carry these types. Exams, placement, proof and transfer items keep the plain
// `exerciseSchema`, so a code item can never appear where nothing would check it first.
import { z } from 'zod';
import { audioExerciseSchemas, audioResponseSchemas, type AudioExercise, type AudioResponse } from '../audio/schema';
import { exerciseSchema, itemKey, responseSchema, sharedExerciseFields, type Exercise, type ExerciseResponse } from '../content/exercise';
import { erroneousExampleSchema, type ErroneousExample } from '../procedures/erroneous';
// The picture types (`draw_canvas`, `upload_critique`) are lesson-only too, and join the same two unions below.
import { drawExerciseSchema, drawResponseSchema, uploadExerciseSchema, uploadResponseSchema, type MediaExercise, type MediaResponse } from '../media/schema';
// Stroke-order practice (`handwriting_stroke`) joins the same two unions. Its check from memory may also be asked outside a
// lesson (a review card, a placement question, an exam item, a transfer question): each of those places accepts it by its own schema.
import { strokeExerciseSchema, strokeResponseSchema, type StrokeExercise, type StrokeResponse } from '../handwriting/schema';
import { DATA_TIME_MS, DEFAULT_LIMITS, domCheckSchema, runResultSchema, type RunLanguage, type RunLimits, type RunPlan, type RunTest, type SqlRows } from './protocol';

const line = (max: number) => z.string().min(1).max(max);
const text = (max: number) => z.string().max(max);

/** Languages a `code` exercise can be written in. SQL has its own exercise type. */
export const CODE_LANGUAGES = ['python', 'javascript', 'typescript', 'html'] as const;
export type CodeLanguage = (typeof CODE_LANGUAGES)[number];

const testBase = {
  id: itemKey,
  /** What the test checks, in the learner's words: "adds two positive numbers". */
  name: line(200),
  /** A hidden test is run and counted, but its details are not listed for the learner. */
  hidden: z.boolean(),
};

export const codeTestSchema = z.discriminatedUnion('kind', [
  z.object({ ...testBase, kind: z.literal('expression'), expr: line(1000), expect: line(2000) }),
  z.object({ ...testBase, kind: z.literal('output'), stdin: text(4000), expect_stdout: text(8000) }),
  z.object({ ...testBase, kind: z.literal('dom'), selector: line(300), check: domCheckSchema }),
]);
export type CodeTest = z.infer<typeof codeTestSchema>;

/** A solution broken on purpose: an off-by-one, a wrong operator, a dropped edge case. The tests must catch it. */
const mutantSchema = z.object({ id: itemKey, code: line(12_000), note: line(300) });
const mutants = z.array(mutantSchema).min(1).max(4);

export const codeExerciseSchema = z.object({
  ...sharedExerciseFields,
  type: z.literal('code'),
  language: z.enum(CODE_LANGUAGES),
  /** What is in the editor when the learner arrives. It must not already pass. */
  starter_code: text(8000),
  /** True for a task that works through a lot of data: it gets 30 seconds instead of 5. */
  data_task: z.boolean(),
  tests: z.array(codeTestSchema).min(1).max(12),
  answer: z.object({ solution_code: line(12_000), mutants }),
});
export type CodeExercise = z.infer<typeof codeExerciseSchema>;

export const sqlExerciseSchema = z.object({
  ...sharedExerciseFields,
  type: z.literal('sql'),
  /** The tables and rows every test starts from. The learner is shown this. */
  setup_sql: line(12_000),
  starter_code: text(4000),
  /** Null: the rows of the learner's own last query are compared. Otherwise this query is run after theirs (for INSERT, UPDATE and the like). */
  check_sql: text(2000).nullable(),
  /** True when the order of the rows is part of the answer (the question asks for a sort). */
  ordered: z.boolean(),
  /**
   * Each test is a set of data: the shared tables plus this test's extra rows. What a right answer
   * returns is not written here. It is taken from the reference solution when the lesson is checked
   * in the sandbox, so a model never works out a result set by hand.
   */
  tests: z.array(z.object({ ...testBase, setup_sql: text(8000) })).min(1).max(8),
  answer: z.object({ solution_sql: line(8000), mutants }),
});
export type SqlExercise = z.infer<typeof sqlExerciseSchema>;

export type RunnableExercise = CodeExercise | SqlExercise;
export const RUNNABLE_TYPES = ['code', 'sql'] as const;
export type RunnableType = (typeof RUNNABLE_TYPES)[number];

/** Every exercise a lesson may hold: the shared types, the two that run in the sandbox, the erroneous example of a procedure's ladder, the sound-input types, the two picture types and stroke-order practice. */
export const lessonExerciseSchema = z.discriminatedUnion('type', [...exerciseSchema.options, codeExerciseSchema, sqlExerciseSchema, erroneousExampleSchema, ...audioExerciseSchemas, drawExerciseSchema, uploadExerciseSchema, strokeExerciseSchema]);
export type LessonExercise = Exercise | RunnableExercise | ErroneousExample | AudioExercise | MediaExercise | StrokeExercise;

export const isRunnable = (e: { type: string }): e is RunnableExercise => e.type === 'code' || e.type === 'sql';

/**
 * What the learner sends for a code item: their code, and what the sandbox said when it ran.
 * `postponed`: sent from a device that has no code runner (a paired phone: code is run at the computer).
 * Nothing was written or run, so nothing is measured and nothing counts against the learner.
 */
const codeAnswer = { code: text(64_000), run: runResultSchema.nullable(), postponed: z.literal(true).optional() };
export const codeResponseSchema = z.object({ type: z.literal('code'), ...codeAnswer });
export const sqlResponseSchema = z.object({ type: z.literal('sql'), ...codeAnswer });
export const lessonResponseSchema = z.discriminatedUnion('type', [...responseSchema.options, codeResponseSchema, sqlResponseSchema, ...audioResponseSchemas, drawResponseSchema, uploadResponseSchema, strokeResponseSchema]);
export type RunnableResponse = z.infer<typeof codeResponseSchema> | z.infer<typeof sqlResponseSchema>;
export type LessonResponse = ExerciseResponse | RunnableResponse | AudioResponse | MediaResponse | StrokeResponse;

export const isRunnableResponse = (r: { type: string }): r is RunnableResponse => r.type === 'code' || r.type === 'sql';

/** The rows a right answer gives, by test id, for one SQL exercise. Recorded when the lesson was checked. */
export type ExpectedRows = Record<string, SqlRows>;

export const runLanguageOf = (e: RunnableExercise): RunLanguage => (e.type === 'sql' ? 'sql' : e.language);

export const limitsFor = (e: RunnableExercise): RunLimits => ({ ...DEFAULT_LIMITS, timeMs: e.type === 'code' && e.data_task ? DATA_TIME_MS : DEFAULT_LIMITS.timeMs });

const FILE_NAME: Record<RunLanguage, string> = { python: 'solution.py', javascript: 'solution.js', typescript: 'solution.ts', html: 'index.html', sql: 'query.sql' };

/** The tests as the sandbox takes them. For SQL, `expected` supplies the rows; without it the sandbox reports rows instead of comparing. */
export function runTestsFor(e: RunnableExercise, expected: ExpectedRows | null): RunTest[] {
  if (e.type === 'sql') return e.tests.map((t) => ({ id: t.id, kind: 'rows', setup_sql: t.setup_sql, expect: expected?.[t.id] ?? null }));
  return e.tests.map((t): RunTest => {
    if (t.kind === 'expression') return { id: t.id, kind: 'expression', expr: t.expr, expect: t.expect };
    if (t.kind === 'output') return { id: t.id, kind: 'output', stdin: t.stdin, expect_stdout: t.expect_stdout };
    return { id: t.id, kind: 'dom', selector: t.selector, check: t.check };
  });
}

export function runPlan(e: RunnableExercise, expected: ExpectedRows | null): RunPlan {
  const language = runLanguageOf(e);
  return {
    language,
    fileName: FILE_NAME[language],
    tests: runTestsFor(e, expected),
    limits: limitsFor(e),
    sql: e.type === 'sql' ? { setup_sql: e.setup_sql, check_sql: e.check_sql, ordered: e.ordered } : null,
  };
}

/** The part of a code exercise a learner's browser is given: no solution and no broken solutions. */
export interface CodePublic {
  language: RunLanguage;
  starter_code: string;
  tests: { id: string; name: string; hidden: boolean }[];
  plan: RunPlan;
}

export function publicCode(e: RunnableExercise, expected: ExpectedRows | null): CodePublic {
  return {
    language: runLanguageOf(e),
    starter_code: e.starter_code,
    tests: e.tests.map((t) => ({ id: t.id, name: t.name, hidden: t.hidden })),
    plan: runPlan(e, expected),
  };
}

const FENCE: Record<RunLanguage, string> = { python: 'python', javascript: 'javascript', typescript: 'typescript', html: 'html', sql: 'sql' };

/** The reference solution as Markdown, for showing once the reveal policy allows it. */
export function solutionMarkdown(e: RunnableExercise): string {
  const code = e.type === 'sql' ? e.answer.solution_sql : e.answer.solution_code;
  // A fence longer than any run of backticks in the code, so the code can't close it early.
  const longest = Math.max(2, ...[...code.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}${FENCE[runLanguageOf(e)]}\n${code.replace(/\s+$/, '')}\n${fence}`;
}
