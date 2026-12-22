// Step-level checks for a generated problem (Phase 3, "Procedures, extended").
//
// A template may name its intermediate results (`template.ts`, `steps`). A problem generated from it
// then carries a key for every step, computed by code. A learner who enters their own intermediate
// results gets each one checked here, and is told the first step that went wrong and what it should
// have been. Nothing in this file decides a grade: the final answer alone does that, as it always did.
import { z } from 'zod';
import { numbersMatch, parseNumericAnswer } from '../math/evaluator';
import { MAX_TEMPLATE_STEPS, type Variant } from './template';

/** What the learner typed for one step. Steps left empty are not sent, or are sent blank. */
export const stepEntriesSchema = z.array(z.object({ name: z.string().max(16), text: z.string().max(60) })).max(MAX_TEMPLATE_STEPS);
export type StepEntry = z.infer<typeof stepEntriesSchema>[number];

/** A step as the learner sees it before answering: what it is, never its value. */
export interface StepPublic {
  name: string;
  label: string;
}

/** One step the learner entered, marked. */
export interface StepMark {
  /** The step's place in the solution, counting from 1. */
  no: number;
  label: string;
  given: string;
  correct: boolean;
}

export interface StepFeedback {
  marks: StepMark[];
  /** The first step that went wrong, with the value it should have had. Null when every entered step is right. */
  firstWrong: { no: number; label: string; value: string } | null;
  /** The whole of it in one line, ready to show. */
  line: string;
}

/** A computed value in the plainest form that is still exact enough: 12, 1.2, 0.333333. */
export function formatStepValue(value: number): string {
  return String(Number(value.toFixed(6)));
}

/** The steps a learner may fill in for this problem, or undefined when its template names none. */
export function publicSteps(variant: Variant | null | undefined): StepPublic[] | undefined {
  return variant?.steps?.length ? variant.steps.map((s) => ({ name: s.name, label: s.label })) : undefined;
}

/**
 * Checks the steps a learner entered against the keys code computed for this problem. Steps left blank
 * are not judged. Returns null when the problem has no steps or the learner entered none, so the
 * feedback is then exactly what it was before steps existed.
 */
export function checkSteps(variant: Variant | null | undefined, entries: readonly StepEntry[] | undefined, finalCorrect: boolean, tolerance = 1e-6): StepFeedback | null {
  const steps = variant?.steps ?? [];
  if (steps.length === 0 || !entries) return null;
  const marks: StepMark[] = [];
  let firstWrong: StepFeedback['firstWrong'] = null;
  steps.forEach((step, i) => {
    const given = entries.find((e) => e.name === step.name)?.text.trim() ?? '';
    if (!given) return;
    const parsed = parseNumericAnswer(given);
    const correct = parsed !== null && numbersMatch(parsed, step.value, tolerance);
    marks.push({ no: i + 1, label: step.label, given, correct });
    if (!correct && !firstWrong) firstWrong = { no: i + 1, label: step.label, value: formatStepValue(step.value) };
  });
  if (marks.length === 0) return null;
  return { marks, firstWrong, line: stepLine(marks.length === steps.length, firstWrong, finalCorrect) };
}

function stepLine(all: boolean, wrong: StepFeedback['firstWrong'], finalCorrect: boolean): string {
  if (wrong) {
    const fix = `Step ${wrong.no} (${wrong.label}) should be ${wrong.value}.`;
    return finalCorrect ? `The answer is right; step ${wrong.no} was not. ${fix}` : `The first step that went wrong is step ${wrong.no}. ${fix}`;
  }
  if (finalCorrect) return all ? 'Every step is right.' : 'The steps you entered are right.';
  // With a step left out, code cannot say where the slip was: it may be in a step that was not entered.
  return all ? 'Every step is right, so the slip came after the last one.' : 'The steps you entered are right, but the final answer is not.';
}
