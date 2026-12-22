// The message channel between the app window and the code sandbox (spec/10 §10.5).
//
// The sandbox is a second origin that runs untrusted code: what a learner typed, and what a model
// wrote. The two sides talk by `postMessage` only, and every message, both ways, is checked against
// the schemas in this file before anything is done with it. Nothing here names a token, a profile,
// a learner or any app state, so none of it can cross: the schemas are strict, and an unknown field
// is an error.
//
// This file depends on nothing but Zod, so the web app and the sandbox can both load it.
import { z } from 'zod';

/** What the sandbox can run. `html` is one HTML document, with its CSS in a <style> block. */
export const RUN_LANGUAGES = ['python', 'javascript', 'typescript', 'html', 'sql'] as const;
export type RunLanguage = (typeof RUN_LANGUAGES)[number];

/** Limits for one run (spec/10 §10.5). Wall time is for the whole run, every test together. */
export interface RunLimits {
  timeMs: number;
  /** Cap on stdout and on stderr, each, in bytes. Anything past it is dropped. */
  outputBytes: number;
  /** Cap on the runtime's heap. A run that asks for more is stopped. */
  memoryMb: number;
}
export const DEFAULT_LIMITS: RunLimits = { timeMs: 5_000, outputBytes: 64 * 1024, memoryMb: 256 };
/** The longer wall time, for exercises marked as data tasks. */
export const DATA_TIME_MS = 30_000;
/** How long a runtime may take to start before the run is given up as unavailable. Not part of the run's own time. */
export const RUNTIME_START_MS = 60_000;

const id = z.string().min(1).max(64);
const sqlValue = z.union([z.string().max(4000), z.number(), z.null()]);
export type SqlValue = z.infer<typeof sqlValue>;
export const sqlRowsSchema = z.array(z.array(sqlValue).max(40)).max(500);
export type SqlRows = z.infer<typeof sqlRowsSchema>;

/** One check on a page: what the first element matching `selector` must be like. */
export const domCheckSchema = z.discriminatedUnion('is', [
  z.strictObject({ is: z.literal('exists') }),
  z.strictObject({ is: z.literal('count'), count: z.number().int().min(0).max(500) }),
  z.strictObject({ is: z.literal('text'), text: z.string().min(1).max(500) }),
  z.strictObject({ is: z.literal('style'), property: z.string().regex(/^[a-z-]{1,60}$/), value: z.string().min(1).max(200) }),
  z.strictObject({ is: z.literal('attribute'), name: z.string().regex(/^[A-Za-z][A-Za-z0-9_:-]{0,60}$/), value: z.string().max(500) }),
]);
export type DomCheck = z.infer<typeof domCheckSchema>;

export const runTestSchema = z.discriminatedUnion('kind', [
  // Python, JavaScript, TypeScript: once the code has loaded, `expr` must equal `expect`. Both are expressions.
  z.strictObject({ id, kind: z.literal('expression'), expr: z.string().min(1).max(1000), expect: z.string().min(1).max(2000) }),
  // Python, JavaScript, TypeScript: the code is run as a program, and what it prints must equal `expect_stdout`.
  z.strictObject({ id, kind: z.literal('output'), stdin: z.string().max(4000), expect_stdout: z.string().max(8000) }),
  // HTML and CSS: a check on the rendered page.
  z.strictObject({ id, kind: z.literal('dom'), selector: z.string().min(1).max(300), check: domCheckSchema }),
  // SQL: the rows the query gives on this data. `expect: null` asks for the rows to be reported, not compared.
  z.strictObject({ id, kind: z.literal('rows'), setup_sql: z.string().max(8000), expect: sqlRowsSchema.nullable() }),
]);
export type RunTest = z.infer<typeof runTestSchema>;

export const runRequestSchema = z.strictObject({
  type: z.literal('run'),
  id,
  language: z.enum(RUN_LANGUAGES),
  /** The code to run. One file today; the name is only used in error messages. */
  files: z.array(z.strictObject({ name: z.string().min(1).max(60), content: z.string().max(64_000) })).length(1),
  tests: z.array(runTestSchema).max(40),
  limits: z.strictObject({
    timeMs: z.number().int().min(100).max(60_000),
    outputBytes: z.number().int().min(256).max(1024 * 1024),
    memoryMb: z.number().int().min(16).max(1024),
  }),
  /** SQL only: the tables every test starts from, the query whose rows are compared (null: the learner's own last query), and whether row order counts. */
  sql: z.strictObject({ setup_sql: z.string().max(12_000), check_sql: z.string().max(2000).nullable(), ordered: z.boolean() }).nullable(),
});
export type RunRequest = z.infer<typeof runRequestSchema>;

/** Everything about a run except its id and the code: fixed by the exercise, never by the learner. */
export interface RunPlan {
  language: RunLanguage;
  fileName: string;
  tests: RunTest[];
  limits: RunLimits;
  sql: RunRequest['sql'];
}

/** A run request for the sandbox: a plan with code filled in. */
export function runRequest(plan: RunPlan, code: string, runId: string, only?: readonly string[]): RunRequest {
  return {
    type: 'run',
    id: runId,
    language: plan.language,
    files: [{ name: plan.fileName, content: code }],
    tests: only ? plan.tests.filter((t) => only.includes(t.id)) : plan.tests,
    limits: plan.limits,
    sql: plan.sql,
  };
}

// ---- A project of several files (a level's project only; `exams/handinLimits.ts` has the rules) ----
//
// A message of its own, so that the `run` message above, which lessons, reviews, placement and
// exams share, is exactly what it was. The files are run together: the run starts in `entry`, and
// the other files are beside it for it to import. It has no tests: what comes back is what the
// program printed, as a `result` whose one test (`PROJECT_RUN_TEST`) says how the run ended.

/** The languages whose files the runners can run together. A page and its style sheets are drawn, not run (`preview_project`). */
export const RUN_PROJECT_LANGUAGES = ['python', 'javascript', 'typescript'] as const;
export type RunProjectLanguage = (typeof RUN_PROJECT_LANGUAGES)[number];
/** As many files as a project may be (`PROJECT_FILES_MAX`; a test keeps the two in step). */
export const RUN_PROJECT_MAX_FILES = 5;
/** The id of the one test in the result of a project's run. */
export const PROJECT_RUN_TEST = 'run';

/** A plain file name: letters, digits and underscores, then a short ending. No folder, and no dot but the one. */
const fileName = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,29}\.[a-z]{1,4}$/);
const projectFile = z.strictObject({ name: fileName, content: z.string().max(64_000) });
const projectFiles = z
  .array(projectFile)
  .min(1)
  .max(RUN_PROJECT_MAX_FILES)
  .refine((files) => new Set(files.map((f) => f.name.toLowerCase())).size === files.length);
const entryAmong = (m: { files: { name: string }[]; entry: string }): boolean => m.files.some((f) => f.name === m.entry);

export const runProjectSchema = z
  .strictObject({
    type: z.literal('run_project'),
    id,
    language: z.enum(RUN_PROJECT_LANGUAGES),
    files: projectFiles,
    /** The file the run starts in. One of `files`. */
    entry: fileName,
    limits: z.strictObject({
      timeMs: z.number().int().min(100).max(60_000),
      outputBytes: z.number().int().min(256).max(1024 * 1024),
      memoryMb: z.number().int().min(16).max(1024),
    }),
  })
  .refine(entryAmong);
export type RunProjectRequest = z.infer<typeof runProjectSchema>;

/** Show a page with its style sheets in the frame: the live preview of a project in HTML and CSS. `entry` is the page. */
export const previewProjectSchema = z.strictObject({ type: z.literal('preview_project'), files: projectFiles, entry: fileName }).refine(entryAmong);
export type PreviewProjectRequest = z.infer<typeof previewProjectSchema>;

/** Why a test did not pass. `not_run` means the run was stopped before the test was reached. */
export const TEST_REASONS = ['pass', 'wrong', 'error', 'timeout', 'memory', 'not_run'] as const;
export type TestReason = (typeof TEST_REASONS)[number];

export const testResultSchema = z.strictObject({
  id,
  passed: z.boolean(),
  reason: z.enum(TEST_REASONS),
  /** What the test wanted and what the code gave, as short text. Null when there is nothing to show. */
  expected: z.string().max(2000).nullable(),
  actual: z.string().max(2000).nullable(),
  /** The error the code raised, in the runtime's own words. */
  message: z.string().max(2000).nullable(),
  /** SQL only, and only when the request asked for rows to be reported. */
  rows: sqlRowsSchema.nullable(),
});
export type TestResult = z.infer<typeof testResultSchema>;

/**
 * How a run ended.
 *  - `ok`: every test was reached and has a verdict.
 *  - `timeout`: the wall-time limit stopped it. Tests not finished are marked `timeout` or `not_run`.
 *  - `memory`: the heap limit stopped it.
 *  - `crashed`: the runtime died with no verdict. Nothing can be said about the code.
 *  - `unavailable`: the sandbox or its runtime did not start. Nothing was run. (Set by the app when the frame is silent.)
 */
export const RUN_STATUSES = ['ok', 'timeout', 'memory', 'crashed', 'unavailable'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

/** A little over the largest output cap, so a capped stream plus its "cut short" note always fits. */
const MAX_STREAM = 1024 * 1024 + 256;

export const runResultSchema = z.strictObject({
  type: z.literal('result'),
  id,
  status: z.enum(RUN_STATUSES),
  stdout: z.string().max(MAX_STREAM),
  stderr: z.string().max(MAX_STREAM),
  /** True when output was dropped at the cap. */
  truncated: z.boolean(),
  timedOut: z.boolean(),
  durationMs: z.number().min(0).max(600_000),
  tests: z.array(testResultSchema).max(40),
});
export type RunResult = z.infer<typeof runResultSchema>;

/** App window to sandbox frame. */
export const toSandboxSchema = z.discriminatedUnion('type', [
  runRequestSchema,
  runProjectSchema,
  previewProjectSchema,
  /** Start a runtime now, so the first run does not wait for it. */
  z.strictObject({ type: z.literal('warm'), language: z.enum(RUN_LANGUAGES) }),
  /** Show a page in the frame. Used for the live preview of an HTML exercise. */
  z.strictObject({ type: z.literal('preview'), html: z.string().max(64_000) }),
  /** Asks the frame to say it is there. */
  z.strictObject({ type: z.literal('hello') }),
]);
export type ToSandbox = z.infer<typeof toSandboxSchema>;

/** Sandbox frame to app window. */
export const fromSandboxSchema = z.discriminatedUnion('type', [
  runResultSchema,
  z.strictObject({ type: z.literal('ready'), protocol: z.literal(1) }),
]);
export type FromSandbox = z.infer<typeof fromSandboxSchema>;

/** The result the app records when the sandbox never answered. */
export function unavailableResult(runId: string, tests: readonly { id: string }[]): RunResult {
  return {
    type: 'result',
    id: runId,
    status: 'unavailable',
    stdout: '',
    stderr: '',
    truncated: false,
    timedOut: false,
    durationMs: 0,
    tests: tests.map((t) => ({ id: t.id, passed: false, reason: 'not_run', expected: null, actual: null, message: null, rows: null })),
  };
}
