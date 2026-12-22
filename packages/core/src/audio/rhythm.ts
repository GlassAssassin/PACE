// Scoring a tapped or clapped rhythm against the timeline (spec/10 §10.2). Every time that arrives
// from the browser is first corrected by the device's measured delay, then each expected beat is
// matched to the nearest onset within the tolerance. Pure arithmetic.

export interface RhythmScore {
  /** Expected onsets that were matched. */
  hits: number;
  expected: number;
  /** Onsets that matched nothing: an extra clap, or noise. */
  extras: number;
  /** For each expected onset: how late (+) or early (−) the matched onset was, in ms; null when missed. */
  errors: (number | null)[];
  /**
   * When every beat was played steadily but all of them landed early or late by about the same
   * amount, that amount in ms; otherwise null. A steady shift is what a wrong device delay looks
   * like, so it is treated as a measurement problem, not as the learner's timing (spec/10 §10.9).
   */
  steadyShift: number | null;
}

/** Applies the device's measured delay: what was heard late is moved back to when it happened. */
export const correctTimes = (times: readonly number[], latencyMs: number): number[] => times.map((t) => t - latencyMs);

/** Matches each expected onset to the nearest unused onset within the tolerance. Both lists in ms. */
export function matchOnsets(expected: readonly number[], onsets: readonly number[], toleranceMs: number): { errors: (number | null)[]; used: Set<number> } {
  const used = new Set<number>();
  const errors = expected.map((at) => {
    let best = -1;
    for (let i = 0; i < onsets.length; i++) {
      if (used.has(i)) continue;
      const off = Math.abs(onsets[i]! - at);
      if (off <= toleranceMs && (best === -1 || off < Math.abs(onsets[best]! - at))) best = i;
    }
    if (best === -1) return null;
    used.add(best);
    return onsets[best]! - at;
  });
  return { errors, used };
}

const medianOf = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

/** The widest steady shift looked for, in ms. Beyond this a take is simply out of time. */
export const MAX_STEADY_SHIFT_MS = 400;

/**
 * Scores corrected onsets against the expected ones. `windowMs` is how long the pattern lasts: onsets
 * outside it (before the first beat or after the end, by more than the tolerance) are ignored, so a
 * late clap of relief does not count as a mistake.
 */
export function scoreRhythm(expected: readonly number[], corrected: readonly number[], opts: { toleranceMs: number; windowMs: number }): RhythmScore {
  const tol = opts.toleranceMs;
  const inWindow = corrected.filter((t) => t >= -MAX_STEADY_SHIFT_MS && t <= opts.windowMs + MAX_STEADY_SHIFT_MS).sort((a, b) => a - b);
  const { errors, used } = matchOnsets(expected, inWindow, tol);
  const hits = errors.filter((e) => e !== null).length;
  // Only onsets inside the pattern itself can be extras.
  const extras = inWindow.filter((t, i) => !used.has(i) && t >= -tol && t <= opts.windowMs + tol).length;

  // Was it steady but shifted? Only asked when exactly as many onsets came as were expected. They are
  // paired in order, first with first (pairing each beat with its nearest onset would pair a beat with
  // its neighbor's once the shift passes half a beat). The middle offset is the shift; if taking it
  // off puts every beat well inside the tolerance, the playing was steady and the clock was off.
  let steadyShift: number | null = null;
  if (hits < expected.length && inWindow.length === expected.length && expected.length >= 3) {
    const offsets = expected.map((at, i) => inWindow[i]! - at);
    const shift = medianOf(offsets);
    if (Math.abs(shift) > tol * 0.75 && Math.abs(shift) <= MAX_STEADY_SHIFT_MS && offsets.every((o) => Math.abs(o - shift) <= tol / 2)) steadyShift = Math.round(shift);
  }
  return { hits, expected: expected.length, extras, errors, steadyShift };
}

/** From 0 to 1: beats hit, less the extras, over the beats asked for. */
export const rhythmFraction = (s: Pick<RhythmScore, 'hits' | 'extras' | 'expected'>): number => (s.expected === 0 ? 0 : Math.max(0, Math.min(1, (s.hits - s.extras) / s.expected)));
