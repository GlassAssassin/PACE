// The tutor's tools (spec/09 §9.10; DECISIONS §2.17). The model asks for one with a text tag; the
// app validates the arguments, checks the request against what the learner may be helped with
// right now, and only then carries it out. No tool can change mastery, scope or settings.
import { z } from 'zod';
import { WIDGETS } from '../catalog';
import { rubricRowSchema } from '../content/exercise';
import { hintLeaks } from '../lessons/checks';
import { evaluate, MathError } from '../math/evaluator';
import { checkNotation } from '../music/notation';
import { notationSchema } from '../music/schema';
import { evaluateCall, formatValue, MusicError } from '../music/theory';
import { checkWidgetAsset } from '../widgets/checks';
import { widgetAssetSchema, type WidgetAsset } from '../widgets/schema';

/** What help is allowed on the item in front of the learner (DECISIONS §2.18). */
export type Assistance = 'open' | 'after_grading';

export const OBSERVATIONS = ['explain_differently', 'too_easy', 'confused', 'high_confidence_error', 'gave_up', 'other'] as const;

/** What `run_check` can run as a program. The page and the database kinds need more than a snippet. */
export const TUTOR_CODE_LANGUAGES = ['python', 'javascript', 'typescript'] as const;
export type TutorCodeLanguage = (typeof TUTOR_CODE_LANGUAGES)[number];

/** A note the tutor keeps is this long at most, and a profile has this many at most (spec/05 §5.2). */
export const NOTE_MAX_CHARS = 240;
export const NOTE_CAP = 50;
/** A learner may have this many added review questions in one skill. */
export const ADDED_ITEMS_PER_SKILL = 20;

/** The most the tutor may have said aloud in one go: a word, a phrase or a sentence or two, not a lecture. */
export const SPEAK_MAX_CHARS = 300;
/**
 * A language tag as browsers name voices ("es", "pt-BR", "zh-Hans-CN", "de-CH-1901"): a language of two
 * or three letters, then whatever a well-formed tag may carry. The platform decides what is well formed.
 */
const LANGUAGE_TAG = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/;
const isLanguageTag = (tag: string): boolean => {
  if (tag.length > 35 || !LANGUAGE_TAG.test(tag)) return false;
  try {
    return Intl.getCanonicalLocales(tag).length === 1;
  } catch {
    return false;
  }
};

const line = (max: number) => z.string().trim().min(1).max(max);

const schemas = {
  run_check: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('math'), expression: z.string().min(1).max(300) }),
    z.strictObject({ kind: z.literal('music_theory'), call: z.string().min(1).max(200) }),
    z.strictObject({ kind: z.literal('code'), language: z.enum(TUTOR_CODE_LANGUAGES), code: z.string().min(1).max(4000) }),
  ]),
  confidence_pick: z.object({ item_id: z.string().max(40).optional() }),
  show_widget: z.object({
    widget: z.string().min(1).max(40),
    params: z.record(z.string(), z.unknown()),
    prediction_gate: line(600),
    explain_prompt: line(600),
    /** Questions to answer from memory once the widget is out of sight. The tutor never grades them. */
    retrieval_prompts: z.array(line(400)).min(2).max(4),
    text_alternative: line(1200),
  }),
  play_notation: z.object({ notation: notationSchema, caption: line(300) }),
  /** A word or phrase said aloud by a voice on the learner's own device. The words are shown as well. */
  speak: z.object({ text: line(SPEAK_MAX_CHARS), language_code: z.string().refine(isLanguageTag, 'must be a language tag such as "es" or "pt-BR"'), rate: z.number().min(0.5).max(1.2).default(0.9) }),
  /** Code for the learner to change and run for themselves. Nothing is graded and nothing comes back to the tutor. */
  open_sandbox: z.object({ language: z.enum(TUTOR_CODE_LANGUAGES), code: z.string().min(1).max(4000), instructions_md: line(600) }),
  add_review_item: z.object({ node_id: z.string().max(40).optional(), prompt_md: z.string().trim().min(8).max(600), rubric: z.array(rubricRowSchema).min(1).max(4) }),
  save_note: z.object({ note: z.string().trim().min(3).max(NOTE_MAX_CHARS) }),
  log_observation: z.object({ observation: z.enum(OBSERVATIONS), detail: z.string().max(600).default('') }),
  suggest_break: z.object({ minutes: z.number().int().min(1).max(60), reason: z.string().max(300).default('') }),
  mark_told: z.object({ node_id: z.string().max(40).optional(), item_id: z.string().max(40).optional() }),
} as const;

export type TutorToolName = keyof typeof schemas;
export type TutorToolCall = { [K in TutorToolName]: { name: K; args: z.infer<(typeof schemas)[K]> } }[TutorToolName];
export type ToolArgs<K extends TutorToolName> = z.infer<(typeof schemas)[K]>;

/** Tools that end the model's turn and get an answer back. */
export const RESULT_TOOLS: ReadonlySet<string> = new Set(['run_check', 'confidence_pick']);
/** Before an item is answered, only these may run: nothing that could work out, show or store an answer. */
const ALLOWED_BEFORE_ANSWER: ReadonlySet<string> = new Set(['log_observation', 'suggest_break']);
/**
 * The most a tool's arguments may be, as JSON. A widget carries a whole explanation, so it gets more room.
 * So does code: every quote and line break in it is two characters as JSON, so 4,000 characters of code can be 8,000.
 */
const MAX_ARGS: Partial<Record<TutorToolName, number>> = { show_widget: 12_000, run_check: 12_000, open_sandbox: 12_000 };

/** Validates a tool call and checks it against the assistance state. */
export function checkToolCall(name: string, args: unknown, assistance: Assistance): { ok: true; call: TutorToolCall } | { ok: false; error: string } {
  // `in` would also say yes to names every object inherits, such as "constructor".
  if (!Object.hasOwn(schemas, name)) return { ok: false, error: `There is no tool called "${name}".` };
  if (assistance === 'after_grading' && !ALLOWED_BEFORE_ANSWER.has(name)) {
    return { ok: false, error: `"${name}" isn't allowed until the learner has answered this item.` };
  }
  if (JSON.stringify(args ?? null).length > (MAX_ARGS[name as TutorToolName] ?? 4000)) return { ok: false, error: 'The arguments are too large.' };
  const parsed = schemas[name as TutorToolName].safeParse(args);
  if (!parsed.success) return { ok: false, error: parsed.error.issues.map((i) => `${i.path.join('.') || 'arguments'}: ${i.message}`).join('; ').slice(0, 400) };
  return { ok: true, call: { name, args: parsed.data } as TutorToolCall };
}

/** Works out a calculation with the app's own evaluator, so the tutor never does sums in its head. */
export function runCheck(args: { kind: 'math'; expression: string }): { ok: true; value: number } | { ok: false; error: string } {
  try {
    const value = evaluate(args.expression, {});
    return Number.isFinite(value) ? { ok: true, value } : { ok: false, error: 'The result is not a finite number.' };
  } catch (e) {
    return { ok: false, error: e instanceof MathError ? e.message : 'That expression could not be evaluated.' };
  }
}

/**
 * Works out one of the whitelisted music calls (`music/theory.ts`): an interval, a chord, a scale
 * degree. The call is read by the music parser and nothing else; no text is evaluated as code.
 */
export function runMusicCheck(call: string): { ok: true; value: string } | { ok: false; error: string } {
  try {
    return { ok: true, value: formatValue(evaluateCall(call)) };
  } catch (e) {
    return { ok: false, error: e instanceof MusicError ? e.message : 'That call could not be worked out.' };
  }
}

/** What came back from running a snippet in the app window's sandbox. Sizes are capped like every other input. */
export const tutorRunSchema = z.strictObject({
  status: z.enum(['ok', 'timeout', 'memory', 'crashed', 'unavailable']),
  stdout: z.string().max(4000),
  stderr: z.string().max(2000),
});
export type TutorRun = z.infer<typeof tutorRunSchema>;

/** What the model is told about a run. Nothing is claimed about code that was not run. */
export function runResultForModel(run: TutorRun): Record<string, unknown> {
  if (run.status === 'unavailable') return { error: 'The code could not be run in this window, so nothing is known about what it does. Say so; do not guess its output.' };
  if (run.status === 'crashed') return { error: 'The runner stopped before the code finished, so nothing is known about what it does.' };
  return {
    status: run.status === 'ok' ? 'ran' : run.status === 'timeout' ? 'stopped at the time limit' : 'stopped at the memory limit',
    stdout: run.stdout,
    ...(run.stderr.trim() ? { error_output: run.stderr } : {}),
  };
}

/**
 * A widget the tutor asked for, as the asset a lesson would carry. It goes through the catalog, the
 * schema of its params and every sanity rule a lesson's widget goes through (`widgets/checks.ts`).
 */
export function tutorWidgetAsset(args: ToolArgs<'show_widget'>, nodeKey: string): { ok: true; asset: WidgetAsset } | { ok: false; error: string } {
  const parsed = widgetAssetSchema.safeParse({
    kind: 'widget',
    widget: args.widget,
    params: args.params,
    prediction_gate: args.prediction_gate,
    explain_prompt: args.explain_prompt,
    // A lesson names graded exercises here. The tutor's recall questions are plain text and ungraded; these stand in for them.
    retrieval_prompts: args.retrieval_prompts.map((_, i) => `recall${i + 1}`),
    text_alternative: args.text_alternative,
  });
  if (!parsed.success) {
    const known = (WIDGETS as readonly string[]).includes(args.widget);
    return { ok: false, error: known ? parsed.error.issues.slice(0, 4).map((i) => `${i.path.join('.') || 'widget'}: ${i.message}`).join('; ').slice(0, 400) : `"${args.widget}" is not in the widget catalog.` };
  }
  const issues: string[] = [];
  checkWidgetAsset('show_widget', parsed.data, { widgets: WIDGETS, nodeKey, leaks: hintLeaks }, issues);
  return issues.length > 0 ? { ok: false, error: issues.slice(0, 4).join('; ').slice(0, 600) } : { ok: true, asset: parsed.data };
}

/** The sanity rules for a notation the tutor wants shown and played: the same ones a lesson's notation meets. */
export function tutorNotationProblems(args: ToolArgs<'play_notation'>): string[] {
  return checkNotation(args.notation);
}

// ---- A signal of correctness ----

const VERDICT =
  /(?:(?<![\p{L}\p{N}])(?:that(?:'s| is| was)|you(?:'re| are| were)|it(?:'s| is)|this is|your answer is)\s+(?:(?:absolutely|exactly|quite|nearly|almost|very|so)\s+)?(?:spot[ -]on|right|correct|wrong|incorrect|not right|not correct|not quite|close|perfect|off)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:you got it|you have it|you(?:'ve| have) got it|not quite|nearly there|almost there|so close|spot[ -]on|well done|good job|great job|nice work|nice one|nicely done|good work|great work|exactly right|that's it|bingo)(?![\p{L}\p{N}])|(?:^|[.!?\n]\s*)(?:yes|yep|yeah|no|nope|correct|right|exactly|perfect|close|almost|wrong|incorrect|nice|great|good)\s*[,.!—-])/iu;

/**
 * Does this text tell the learner how their answer did? Used to refuse a confidence pick that
 * comes after such a signal: confidence collected once the result is known measures nothing.
 */
export function signalsCorrectness(text: string): boolean {
  return VERDICT.test(text.replace(/[‘’]/g, "'"));
}
