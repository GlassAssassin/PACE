import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { nextSpanTrial, scoreSpan, spanResult } from './spans';
import type { SpanAttempt, SpanMode, SpanTrial } from './spans';

const sequences = { 3: [[2, 5, 8], [7, 1, 4]], 4: [[2, 5, 8, 1], [7, 1, 4, 8]], 5: [[2, 5, 8, 1, 3], [7, 1, 4, 8, 2]] };
function answer(trial: SpanTrial, correct: boolean, mode: SpanMode = 'forward'): SpanAttempt {
  return { length: trial.length, index: trial.index, response: correct ? (mode === 'forward' ? [...trial.sequence] : [...trial.sequence].reverse()) : [], ms: 1000, timedOut: false };
}

describe('adaptive spans', () => {
  it('asks both trials at each length and stops after two failures', () => {
    const attempts: SpanAttempt[] = [];
    expect(nextSpanTrial(sequences, attempts, 'forward')).toEqual({ length: 3, index: 0, sequence: [2, 5, 8] });
    attempts.push(answer(nextSpanTrial(sequences, attempts, 'forward')!, true));
    expect(nextSpanTrial(sequences, attempts, 'forward')?.index).toBe(1);
    attempts.push(answer(nextSpanTrial(sequences, attempts, 'forward')!, false));
    expect(nextSpanTrial(sequences, attempts, 'forward')?.length).toBe(4);
    attempts.push(answer(nextSpanTrial(sequences, attempts, 'forward')!, false));
    attempts.push(answer(nextSpanTrial(sequences, attempts, 'forward')!, false));
    expect(spanResult(sequences, attempts, 'forward')).toEqual({ span: 3, trials: 4, correct: 1, finished: true });
    expect(nextSpanTrial(sequences, attempts, 'forward')).toBeNull();
  });

  it.each(['forward', 'backward'] as const)('uses the second success, reaches ceiling and reverses in %s mode', (mode) => {
    const attempts: SpanAttempt[] = [];
    while (true) {
      const next = nextSpanTrial(sequences, attempts, mode);
      if (!next) break;
      attempts.push(answer(next, next.index === 1, mode));
    }
    expect(spanResult(sequences, attempts, mode)).toEqual({ span: 5, trials: 6, correct: 3, finished: true });
    if (mode === 'backward') {
      const original = { ...attempts[0]!, response: [2, 5, 8] };
      expect(spanResult(sequences, [original], mode).correct).toBe(0);
    }
  });

  it('starts below the floor when all fail and treats timeouts as failure', () => {
    const first = nextSpanTrial(sequences, [], 'forward')!;
    const attempts = [{ ...answer(first, true), timedOut: true }, answer({ ...first, index: 1 }, false)];
    expect(spanResult(sequences, attempts, 'forward')).toEqual({ span: 2, trials: 2, correct: 0, finished: true });
  });

  it('does not mutate inputs or expose stored sequences', () => {
    const trial = nextSpanTrial(sequences, [], 'forward')!;
    trial.sequence[0] = 99;
    expect(nextSpanTrial(sequences, [], 'forward')!.sequence[0]).toBe(2);
    const attempts = [answer(nextSpanTrial(sequences, [], 'forward')!, true)];
    attempts.forEach((a) => { Object.freeze(a.response); Object.freeze(a); });
    Object.freeze(attempts);
    const scored = scoreSpan(sequences, attempts, 'forward');
    scored.attempts[0]!.response[0] = 99;
    expect(attempts[0]!.response[0]).toBe(2);
  });

  it('supports empty tables and rejects malformed tables', () => {
    expect(nextSpanTrial({}, [], 'forward')).toBeNull();
    expect(spanResult({}, [], 'forward').finished).toBe(true);
    expect(() => spanResult({ 3: [[1, 2, 3]] }, [], 'forward')).toThrow(RangeError);
  });

  it('agrees on every generated prefix, ignores noise and matches an independent staircase', () => {
    fc.assert(fc.property(fc.array(fc.boolean(), { minLength: 6, maxLength: 6 }), fc.boolean(), (outcomes, backward) => {
      const mode = backward ? 'backward' : 'forward';
      const clean: SpanAttempt[] = [], noisy: SpanAttempt[] = [];
      let span = 2, count = 0, correct = 0, stopped = false;
      for (let length = 3; length <= 5 && !stopped; length++) {
        let successes = 0;
        for (const index of [0, 1] as const) {
          const trial = { length, index, sequence: sequences[length as keyof typeof sequences][index]! };
          const passed = outcomes[count]!;
          const a = answer(trial, passed, mode);
          noisy.push({ ...a, length: 99 }, { ...a, index: index === 0 ? 1 : 0 });
          // Only test invalid noise before the matching event; a future valid event is not noise.
          if (index === 1) noisy.pop();
          expect(spanResult(sequences, noisy, mode)).toEqual(spanResult(sequences, clean, mode));
          clean.push(a); noisy.push(a, { ...a, response: [99] });
          count++;
          if (passed) { successes++; correct++; span = length; }
          const finished = index === 1 && (successes === 0 || length === 5);
          expect(spanResult(sequences, clean, mode)).toEqual({ span, trials: count, correct, finished });
          expect(nextSpanTrial(sequences, clean, mode) === null).toBe(finished);
          expect(spanResult(sequences, noisy, mode)).toEqual(spanResult(sequences, clean, mode));
        }
        stopped = successes === 0;
      }
      expect(count).toBeLessThanOrEqual(6);
      for (let i = 0; i <= noisy.length; i++) {
        const prefix = noisy.slice(0, i);
        expect(nextSpanTrial(sequences, prefix, mode) === null).toBe(spanResult(sequences, prefix, mode).finished);
      }
    }), { seed: 123, numRuns: 200 });
  });
});
