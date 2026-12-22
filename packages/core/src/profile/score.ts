import type { Part2Plan, Part3Plan } from './plan';
import { scoreSpan } from './spans';
import type { SpanAttempt } from './spans';

export interface TaskFlags { pauses: number; tabSwitches: number; timeouts: number; accommodations: string[] }
export interface Part2Responses {
  wordTrials: { recalled: string[]; ms: number }[];
  forward: SpanAttempt[];
  backward: SpanAttempt[];
  spatial: SpanAttempt[] | 'not_measured';
  flags: TaskFlags;
}
export interface PairAnswer { pair: number; typed: string; confidence: 90 | 70 | 50 | 25 | null; ms: number }
export interface Part3Responses {
  pairCycles: { answers: PairAnswer[] }[];
  /** The two delays are measured apart, each from the end of its own learning to the start of its own look-back;
   * null when it was not measured. The server fills them in from its own clock. */
  delayed: { words: string[]; pairs: { pair: number; typed: string }[]; wordDelayMs: number | null; pairDelayMs: number | null } | null;
  reflection: { energy: 1 | 2 | 3 | 4 | 5 | null; easy: string; fun: string } | null;
  flags: TaskFlags;
}

function clean(value: string): string { return value.trim().toLowerCase().replace(/[^a-z]/g, ''); }

/** One Damerau edit: insertion, deletion, substitution, or adjacent transposition. */
export function matchWord(typed: string, target: string): boolean {
  const input = clean(typed);
  const word = clean(target);
  if (input === word) return true;
  if (word.length < 5 || Math.abs(input.length - word.length) > 1) return false;
  let i = 0;
  while (i < input.length && input[i] === word[i]) i++;
  if (input.length === word.length) {
    return input.slice(i + 1) === word.slice(i + 1) ||
      (input[i] === word[i + 1] && input[i + 1] === word[i] && input.slice(i + 2) === word.slice(i + 2));
  }
  return input.length > word.length ? input.slice(i + 1) === word.slice(i) : input.slice(i) === word.slice(i + 1);
}

export interface RecallScore {
  correct: number;
  total: number;
  repeats: number;
  intrusions: number;
  matched: string[];
}

/** Exact targets take precedence; ambiguous typos use target order, without double credit. */
export function scoreRecall(targets: readonly string[], recalled: readonly string[]): RecallScore {
  const matched = new Set<string>();
  const seenIntrusions = new Set<string>();
  let repeats = 0;
  let intrusions = 0;
  for (const typed of recalled) {
    const input = clean(typed);
    const target = targets.find((word) => clean(word) === input) ??
      targets.find((word) => matchWord(typed, word));
    if (target !== undefined) {
      if (matched.has(target)) repeats++;
      else matched.add(target);
    } else if (seenIntrusions.has(input)) repeats++;
    else { seenIntrusions.add(input); intrusions++; }
  }
  return { correct: matched.size, total: targets.length, repeats, intrusions, matched: [...matched] };
}

export function scorePart2(plan: Part2Plan, responses: Part2Responses) {
  return {
    wordTrials: responses.wordTrials.slice(0, 3).map((trial) => ({ ...scoreRecall(plan.words, trial.recalled), ms: trial.ms })),
    forward: scoreSpan(plan.digitsForward, responses.forward, 'forward').result,
    backward: scoreSpan(plan.digitsBackward, responses.backward, 'backward').result,
    spatial: responses.spatial === 'not_measured' ? null : scoreSpan(plan.spatial, responses.spatial, 'forward').result,
  };
}

function scoreAnswers<T extends { pair: number; typed: string }>(plan: Part3Plan, answers: T[]) {
  const seen = new Set<number>();
  const scored = answers.filter((answer) => {
    if (!Number.isInteger(answer.pair) || !plan.pairs[answer.pair] || seen.has(answer.pair)) return false;
    seen.add(answer.pair);
    return true;
  }).map((answer) => ({ ...answer, correct: matchWord(answer.typed, plan.pairs[answer.pair]!.word) }));
  return { answers: scored, correct: scored.filter((answer) => answer.correct).length, total: scored.length };
}

export function scorePart3(plan: Part3Plan, responses: Part3Responses) {
  return {
    pairCycles: responses.pairCycles.slice(0, 2).map((cycle) => scoreAnswers(plan, cycle.answers)),
    delayed: responses.delayed === null ? null : {
      words: scoreRecall(plan.part2Words, responses.delayed.words),
      pairs: scoreAnswers(plan, responses.delayed.pairs),
      wordDelayMs: responses.delayed.wordDelayMs,
      pairDelayMs: responses.delayed.pairDelayMs,
    },
  };
}
