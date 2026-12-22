// Erroneous examples (Phase 3, "Procedures, extended"; spec/09 §9.6: find → explain → fix).
//
// A worked solution of three to eight steps in which exactly one step is wrong, built on a mistake
// from the node's `error_bank`. The learner says which step is wrong (code checks that), then what
// it should have been: a number, which code checks, or their own words, which the blind grader reads
// against a rubric. It is practice inside a procedure's ladder: after the worked example, before
// the problems. It writes no receipt, so it never touches mastery or the schedule, and it is never a
// verify item or a review item.
//
// Which step is wrong, and why, stay on the server until the learner has answered: `viewErroneous`
// builds what the browser gets field by field.
import { z } from 'zod';
import type { Grade } from '@pace/db';
import { itemKey, sharedExerciseFields, type Hint } from '../content/exercise';
import { numbersMatch, parseNumericAnswer } from '../math/evaluator';

const line = (max: number) => z.string().min(1).max(max);

export const ERRONEOUS_MIN_STEPS = 3;
export const ERRONEOUS_MAX_STEPS = 8;

export const erroneousExampleSchema = z.object({
  ...sharedExerciseFields,
  type: z.literal('erroneous_example'),
  /** The solution as the learner sees it, in order. `prompt_md` is the problem it solves. Exactly one step is marked wrong. */
  steps: z.array(z.object({ id: itemKey, step_md: line(2000), wrong: z.boolean() })).min(ERRONEOUS_MIN_STEPS).max(ERRONEOUS_MAX_STEPS),
  answer: z.object({
    /** Which entry of the node's `practice.error_bank` the wrong step makes: 1 for the first. */
    error_no: z.number().int().min(1).max(6),
    /** The wrong step, written correctly. Shown once the learner has answered. */
    fix_md: line(2000),
    /** When the step's result is a number: the right number, which code checks. Null when it is put right in words. */
    fix_value: z.number().nullable(),
  }),
});
export type ErroneousExample = z.infer<typeof erroneousExampleSchema>;

export const isErroneous = (e: { type: string }): e is ErroneousExample => e.type === 'erroneous_example';

const wrongStep = (e: ErroneousExample) => e.steps.find((s) => s.wrong);
const stepNo = (e: ErroneousExample, id: string): number => e.steps.findIndex((s) => s.id === id) + 1;
const squash = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// ---- The code checks (the `checked` stage) ----

export interface ErroneousCheckContext {
  /** The kind of the node the exercise is on. */
  nodeKind: string | undefined;
  /** How many entries the node's `error_bank` has. */
  errorBank: number;
  /** The lesson checks' own "does this text state that answer" test, shared so both read alike. */
  leaks: (text: string, answer: string) => boolean;
}

const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth'];

/** Does a hint point at a step by its number or its id? ("step 3", "the third step", "w3") */
export function hintNamesStep(hint: string, no: number, id: string): boolean {
  const h = hint.toLowerCase();
  const escaped = id.toLowerCase().replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  return [String.raw`\bstep\s*#?\s*${no}(?!\d)`, String.raw`\b${ORDINALS[no - 1] ?? 'no-such-word'}\s+(?:step|line)\b`, String.raw`(?<![\p{L}\p{N}])${escaped}(?![\p{L}\p{N}])`].some((p) => new RegExp(p, 'u').test(h));
}

/** Everything code can check about an erroneous example. A lesson that fails any of these goes back to the builder. */
export function checkErroneous(at: string, e: ErroneousExample, c: ErroneousCheckContext, issues: string[]): void {
  const ids = e.steps.map((s) => s.id);
  for (const d of new Set(ids.filter((id, i) => ids.indexOf(id) !== i))) issues.push(`${at}.steps: the id "${d}" is used twice`);
  const wrong = e.steps.filter((s) => s.wrong);
  if (wrong.length !== 1) {
    issues.push(`${at}.steps: exactly one step must be wrong, found ${wrong.length}; mark one step "wrong": true and write every other step correctly`);
  }
  if (c.nodeKind !== 'procedure') issues.push(`${at}.type: an erroneous example belongs to a procedure node`);
  if (c.errorBank === 0) issues.push(`${at}: the node has no error_bank, so it gets no erroneous example; remove this exercise`);
  else if (e.answer.error_no > c.errorBank) issues.push(`${at}.answer.error_no: the node's error_bank has ${c.errorBank} ${c.errorBank === 1 ? 'entry' : 'entries'}`);
  if (!e.explanation_md.trim()) issues.push(`${at}.explanation_md: say why the wrong step is wrong`);

  const bad = wrong[0];
  if (wrong.length !== 1 || !bad) return;
  if (squash(bad.step_md) === squash(e.answer.fix_md)) issues.push(`${at}.answer.fix_md: the fix is the same as the wrong step`);
  // A step that already shows the right number is not wrong, whatever its flag says.
  if (e.answer.fix_value !== null && c.leaks(bad.step_md, String(e.answer.fix_value))) {
    issues.push(`${at}.steps.${bad.id}: the wrong step already states the right value (${e.answer.fix_value})`);
  }
  const no = stepNo(e, bad.id);
  const named = e.hints.find((h) => hintNamesStep(h.text_md, no, bad.id));
  if (named) issues.push(`${at}.hints.${named.rung}: the hint points at the wrong step; no rung may say which step it is`);
}

/** What a hint must not contain: the right value of a numeric step. */
export const erroneousAnswerStrings = (e: ErroneousExample): string[] => (e.answer.fix_value === null ? [] : [String(e.answer.fix_value)]);

/** The key in words, for the tutor and for the reveal. */
export function erroneousAnswerText(e: ErroneousExample): string {
  const bad = wrongStep(e);
  return bad ? `Step ${stepNo(e, bad.id)} is wrong. It should be: ${e.answer.fix_md}` : e.answer.fix_md;
}

// ---- The blind solve (prompt 11) ----

/** What the blind solver is given: the problem and the steps as shown. No flags, no fix, no hints. */
export function erroneousSolveFields(e: ErroneousExample): { steps: { id: string; text_md: string }[]; answer_format: string } {
  return {
    steps: e.steps.map((s) => ({ id: s.id, text_md: s.step_md })),
    answer_format:
      'Exactly one step of this worked solution is wrong. Put the id of that step alone on the first line. ' +
      (e.answer.fix_value === null ? 'On the second line, say what that step should have been.' : 'On the second line, put the number that step should have given, alone.'),
  };
}

/**
 * The one number a line gives, read whole by the shared parser: the line itself ("1.2", "x = .25", "3/4"), or the
 * single number inside a sentence ("It should give 1.2."). Null when there is none or more than one, so a line code
 * cannot be sure of goes to judgment instead of being guessed at.
 */
function soleNumber(line: string): number | null {
  const bare = line.replace(/^[^\d.+\-−]*(?:=|:)\s*/, '').trim();
  const whole = parseNumericAnswer(bare);
  if (whole !== null) return whole;
  const tokens = line.match(/(?<![\p{L}\d.])[-−]?(?:\d[\d,]*(?:\.\d+)?|\.\d+)(?:e[-+]?\d+)?(?:\s*\/\s*\d+)?%?/giu) ?? [];
  return tokens.length === 1 ? parseNumericAnswer(tokens[0]!.replace(/,+$/, '')) : null;
}

/** Did the blind solver find the same wrong step (and, for a numeric step, the same right value)? */
export function compareErroneous(e: ErroneousExample, answer: string): 'match' | 'mismatch' | 'needs_judgment' {
  const lines = answer.split('\n').map((l) => l.replace(/[*_`]/g, '').trim()).filter(Boolean);
  const ids = new Set(e.steps.map((s) => s.id));
  const named = (lines[0] ?? '').split(/[\s,;:.()]+/).filter((t) => ids.has(t));
  // No step named, or more than one: code can't tell what was meant.
  if (new Set(named).size !== 1) return 'needs_judgment';
  if (named[0] !== wrongStep(e)?.id) return 'mismatch';
  if (e.answer.fix_value === null) return 'match';
  const number = soleNumber(lines[1] ?? '');
  if (number === null) return 'needs_judgment';
  return numbersMatch(number, e.answer.fix_value) ? 'match' : 'mismatch';
}

// ---- The blind grader (prompt 12), for a step put right in words ----

/** The item the grader reads: the solution as shown, which step was wrong, and the question the learner answered. */
export function erroneousGradeItem(e: ErroneousExample): { type: string; prompt_md: string; rubric: ErroneousExample['rubric']; answer_key: unknown } {
  const bad = wrongStep(e);
  const no = bad ? stepNo(e, bad.id) : 0;
  const shown = e.steps.map((s, i) => `${i + 1}. ${s.step_md}`).join('\n');
  return {
    type: 'free_response',
    prompt_md: `${e.prompt_md}\n\nA worked solution, in which step ${no} is wrong:\n\n${shown}\n\nWhat should step ${no} have been? Put it right in your own words.`,
    rubric: e.rubric,
    answer_key: { model_answer_md: e.answer.fix_md },
  };
}

// ---- Taking it: state, view, actions ----

export interface FixAttempt {
  attemptId: string;
  text: string;
  /** null while an AI grade is still to come. */
  correct: boolean | null;
  grade: Grade | null;
  feedbackLine: string | null;
}

export interface ErroneousState {
  hints: number;
  told: boolean;
  /** The step ids the learner picked, in order. */
  picks: string[];
  attempts: FixAttempt[];
}

export const newErroneous = (): ErroneousState => ({ hints: 0, told: false, picks: [], attempts: [] });

export interface ErroneousView {
  id: string;
  prompt_md: string;
  /** The steps as shown. Which one is wrong is not part of this. */
  steps: { id: string; no: number; step_md: string }[];
  phase: 'find' | 'fix' | 'done';
  picks: { stepId: string; no: number; correct: boolean }[];
  hints: Hint[];
  canHint: boolean;
  told: boolean;
  /** Null until the learner has found the step, been told, or (worked-solution style) missed once. */
  wrongStepId: string | null;
  wrongStepNo: number | null;
  /** How the fix is given. Null while the step is still to be found. */
  fixKind: 'number' | 'text' | null;
  attempts: FixAttempt[];
  awaitingGrade: boolean;
  /** The step put right, and why it was wrong. Only once the fix is right, told, or (worked-solution style) missed. */
  fix_md: string | null;
  explanation_md: string | null;
}

interface Flags {
  found: boolean;
  /** The wrong step may be shown. */
  step: boolean;
  /** The fix and the explanation may be shown; the example is finished. */
  fix: boolean;
  awaiting: boolean;
}

/** `worked`: the node's feedback condition is `worked_solution`, so one miss is answered with the solution (DECISIONS §2.9). */
function flags(e: ErroneousExample, state: ErroneousState, worked: boolean): Flags {
  const bad = wrongStep(e)?.id;
  const found = bad !== undefined && state.picks.includes(bad);
  const step = found || state.told || (worked && state.picks.length > 0);
  const fix = state.told || state.attempts.some((a) => a.correct === true) || (worked && state.attempts.some((a) => a.correct === false));
  return { found, step, fix, awaiting: state.attempts.some((a) => a.correct === null) };
}

/** True once there is nothing left to do on the example, so the ladder's problems can begin. */
export const erroneousDone = (e: ErroneousExample, state: ErroneousState, worked: boolean): boolean => flags(e, state, worked).fix;

export function viewErroneous(e: ErroneousExample, state: ErroneousState, worked: boolean, current: boolean): ErroneousView {
  const f = flags(e, state, worked);
  const bad = wrongStep(e);
  const phase = f.fix ? 'done' : f.step ? 'fix' : 'find';
  return {
    id: e.id,
    prompt_md: e.prompt_md,
    steps: e.steps.map((s, i) => ({ id: s.id, no: i + 1, step_md: s.step_md })),
    phase,
    picks: state.picks.map((id) => ({ stepId: id, no: stepNo(e, id), correct: id === bad?.id })),
    hints: e.hints.slice(0, state.hints),
    canHint: current && phase === 'find' && state.hints < e.hints.length,
    told: state.told,
    wrongStepId: f.step && bad ? bad.id : null,
    wrongStepNo: f.step && bad ? stepNo(e, bad.id) : null,
    fixKind: f.step ? (e.answer.fix_value === null ? 'text' : 'number') : null,
    // The grader has seen the fix, and its sentence can give it away, so it waits for the reveal.
    attempts: f.fix ? state.attempts : state.attempts.map((a) => ({ ...a, feedbackLine: null })),
    // Once the example is finished, an answer whose check never arrived is no longer waited for.
    awaitingGrade: f.awaiting && !f.fix,
    fix_md: f.fix ? e.answer.fix_md : null,
    explanation_md: f.fix ? e.explanation_md : null,
  };
}

export type ErroneousAction = { type: 'hint' } | { type: 'tell' } | { type: 'erroneous_pick'; stepId: string } | { type: 'erroneous_fix'; text: string };

export type ErroneousActResult =
  | { ok: false; error: string }
  | {
      ok: true;
      state: ErroneousState;
      /** An answer to store. */
      attempt?: { attemptId: string; response: unknown; result: unknown };
      /** True when the stored answer goes to the blind grader before anything is said about it. */
      toGrade?: boolean;
    };

const refuse = (error: string): ErroneousActResult => ({ ok: false, error });

export function actErroneous(e: ErroneousExample, state: ErroneousState, worked: boolean, action: ErroneousAction, newId: () => string): ErroneousActResult {
  const f = flags(e, state, worked);
  if (f.fix) return refuse('This example is finished. Carry on to the problems.');
  // Being told is always possible, so an answer whose check never arrived cannot hold the lesson up.
  if (action.type === 'tell') return { ok: true, state: { ...state, told: true } };
  if (f.awaiting) return refuse('Your last answer is still being checked.');
  switch (action.type) {
    case 'hint':
      if (f.step || state.hints >= e.hints.length) return refuse('There are no more hints here.');
      return { ok: true, state: { ...state, hints: state.hints + 1 } };
    case 'erroneous_pick': {
      if (f.step) return refuse('The wrong step is already marked. Say what it should have been.');
      if (!e.steps.some((s) => s.id === action.stepId)) return refuse('That is not one of the steps.');
      if (state.picks.includes(action.stepId)) return refuse('You have already tried that step.');
      const correct = action.stepId === wrongStep(e)?.id;
      return {
        ok: true,
        state: { ...state, picks: [...state.picks, action.stepId] },
        attempt: { attemptId: newId(), response: { type: 'erroneous_pick', step_id: action.stepId }, result: { erroneous: { part: 'find', correct } } },
      };
    }
    case 'erroneous_fix': {
      if (!f.step) return refuse('Find the wrong step first.');
      const text = action.text.trim().slice(0, 4000);
      if (!text) return refuse('Give your answer first, or ask to be told.');
      const attemptId = newId();
      const blank: FixAttempt = { attemptId, text, correct: null, grade: null, feedbackLine: null };
      if (e.answer.fix_value === null) {
        // Put right in words: stored first, then read by the blind grader against the rubric.
        return { ok: true, state: { ...state, attempts: [...state.attempts, blank] }, attempt: { attemptId, response: { type: 'free_response', text }, result: null }, toGrade: true };
      }
      const parsed = parseNumericAnswer(text);
      if (parsed === null) return refuse('Give a number here.');
      const correct = numbersMatch(parsed, e.answer.fix_value);
      return {
        ok: true,
        state: { ...state, attempts: [...state.attempts, { ...blank, correct }] },
        attempt: { attemptId, response: { type: 'free_response', text }, result: { erroneous: { part: 'fix', parsed, correct, key: e.answer.fix_value } } },
      };
    }
  }
}

/** Records what the blind grader said about a fix given in words. */
export function applyErroneousGrade(state: ErroneousState, attemptId: string, graded: { grade: Grade; feedbackLine: string } | null): ErroneousState {
  return {
    ...state,
    attempts: state.attempts.map((a) => {
      if (a.attemptId !== attemptId) return a;
      // No grade could be had: the learner may try again or ask to be told, and nothing is recorded as right.
      if (!graded) return { ...a, correct: false, feedbackLine: 'This answer could not be checked just now.' };
      return { ...a, grade: graded.grade, feedbackLine: graded.feedbackLine, correct: graded.grade === 'recalled' };
    }),
  };
}
