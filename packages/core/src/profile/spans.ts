export interface SpanAttempt {
  length: number;
  index: 0 | 1;
  response: number[];
  ms: number;
  timedOut: boolean;
}

export interface SpanTrial { length: number; index: 0 | 1; sequence: number[] }
export interface SpanResult { span: number; trials: number; correct: number; finished: boolean }
export type SpanMode = 'forward' | 'backward';

export interface ScoredSpanAttempt extends SpanAttempt { correct: boolean }

/** Replay only the next requested trial; stale, duplicate and out-of-order events are ignored. */
export function scoreSpan(sequences: Record<number, number[][]>, attempts: SpanAttempt[], mode: SpanMode): {
  result: SpanResult; next: SpanTrial | null; attempts: ScoredSpanAttempt[];
} {
  const lengths = Object.keys(sequences).map(Number).sort((a, b) => a - b);
  if (lengths.some((length) => !Number.isSafeInteger(length) || length < 1 ||
      sequences[length]?.length !== 2 || sequences[length]!.some((sequence) => sequence.length !== length))) {
    throw new RangeError('Each span length must have two sequences of that length.');
  }
  let level = 0;
  let index: 0 | 1 = 0;
  let passedAtLength = false;
  let span = (lengths[0] ?? 1) - 1;
  let correct = 0;
  const scored: ScoredSpanAttempt[] = [];
  for (const attempt of attempts) {
    const length = lengths[level];
    if (length === undefined) break;
    if (attempt.length !== length || attempt.index !== index) continue;
    const original = sequences[length]![index]!;
    const expected = mode === 'backward' ? [...original].reverse() : original;
    const right = !attempt.timedOut && attempt.response.length === expected.length &&
      attempt.response.every((digit, i) => digit === expected[i]);
    scored.push({ ...attempt, response: [...attempt.response], correct: right });
    if (right) { correct++; span = length; passedAtLength = true; }
    if (index === 0) index = 1;
    else if (!passedAtLength) level = lengths.length;
    else { level++; index = 0; passedAtLength = false; }
  }
  const length = lengths[level];
  const next = length === undefined ? null : { length, index, sequence: [...sequences[length]![index]!] };
  return { result: { span, trials: scored.length, correct, finished: next === null }, next, attempts: scored };
}

export function nextSpanTrial(sequences: Record<number, number[][]>, attempts: SpanAttempt[], mode: SpanMode): SpanTrial | null {
  return scoreSpan(sequences, attempts, mode).next;
}

export function spanResult(sequences: Record<number, number[][]>, attempts: SpanAttempt[], mode: SpanMode): SpanResult {
  return scoreSpan(sequences, attempts, mode).result;
}
