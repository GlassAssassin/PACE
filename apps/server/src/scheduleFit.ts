// Runs the official FSRS optimizer for a learner whose reviews make a fit due (spec/09 §9.8).
// The rules, the judging and the bookkeeping are in `@pace/core` (`scheduling/fit.ts`,
// `scheduling/fitStore.ts`); this file only supplies the optimizer and keeps one run per profile.
import { fitSchedule, type FitItem, type FitRow, type ScheduleFitter } from '@pace/core';
import type { Services } from './services';

/**
 * The optimizer is native code with a WebAssembly fallback. It is loaded on first use, so a
 * computer it cannot run on still starts the app: reviews there simply keep the standard timing.
 * The app books reviews with the FSRS-6 model and day-scale steps only, so the fit is asked for the same.
 */
export const optimizerFitter: ScheduleFitter = {
  async fit(train: readonly FitItem[]): Promise<number[]> {
    const { computeParameters, FSRSBindingItem, FSRSBindingReview } = await import('@open-spaced-repetition/binding');
    const items = train.map((item) => new FSRSBindingItem(item.ratings.map((rating, i) => new FSRSBindingReview(rating, item.deltas[i]!))));
    return computeParameters(items, { enableShortTerm: false, modelVersion: 'FSRS-6' });
  },
};

const running = new Map<string, Promise<FitRow | null>>();

/**
 * Starts a fit for this learner if one is due and none is running. It never blocks the request
 * that noticed: the caller may ignore the promise. A failure leaves everything as it was.
 */
export function fitScheduleSoon(s: Pick<Services, 'db' | 'now'>, profileId: string, fitter: ScheduleFitter = optimizerFitter): Promise<FitRow | null> {
  const already = running.get(profileId);
  if (already) return already;
  const run = fitSchedule(s.db, (fn) => s.db.transaction(fn), profileId, fitter, s.now())
    .catch((e: unknown) => {
      console.error(`Schedule fit failed: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    })
    .finally(() => running.delete(profileId));
  running.set(profileId, run);
  return run;
}
