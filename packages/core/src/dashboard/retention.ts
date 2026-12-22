// The retention and come-back figures (spec/14 §14.7; spec/13, skill dashboard): recall at about
// 7, 30 and 90 days after an idea was learned, counted from receipts. Nothing here is estimated.
// An idea with no review inside a window is counted as "unmeasured", never left out and never guessed.
import type { Grade } from '@pace/db';
import { DAY_MS } from '../scheduling/fsrs';

/**
 * The three checkpoints, and the days after learning that count as "about then". The 7-day window
 * is the spec's own (spec/07 §7.6: "the review 4–14 days after encoding"); the other two keep
 * roughly the same proportions and do not overlap.
 */
export const RETENTION_WINDOWS = [
  { days: 7, from: 4, to: 14 },
  { days: 30, from: 21, to: 45 },
  { days: 90, from: 60, to: 120 },
] as const;
export type RetentionDays = (typeof RETENTION_WINDOWS)[number]['days'];

/** One idea a lesson taught: when its first gradable lesson check was, and its first-try reviews since. */
export interface TaughtIdea {
  skillId: string;
  nodeKey: string;
  /** When it was learned: the first lesson check that could be graded. */
  learnedAt: number;
  /** First attempts at a review, oldest first. Re-asks after a miss and ungradable answers are not passed in. */
  reviews: { at: number; grade: Exclude<Grade, 'ungradable'> }[];
}

export interface RetentionWindow {
  days: RetentionDays;
  /** The days after learning that count for this checkpoint. */
  from: number;
  to: number;
  /** Ideas learned long enough ago for this checkpoint to have been reached. */
  reached: number;
  /** Of those, the ones with a review inside the window. */
  measured: number;
  recalled: number;
  partly: number;
  missed: number;
  /** Reached, but no review fell inside the window. */
  unmeasured: number;
  /** Learned too recently for this checkpoint. */
  tooSoon: number;
}

export interface RetentionReport {
  /** Ideas taught: the ones with a lesson check that could be graded. */
  taught: number;
  /** Of those, the ones that have come back for at least one review. */
  cameBack: number;
  windows: RetentionWindow[];
}

/**
 * Counts recall at each checkpoint. For one idea and one checkpoint:
 * - too soon: it was learned fewer than `from` days ago;
 * - measured: the first review that fell `from` to `to` days after learning, with its grade;
 * - unmeasured: the checkpoint has been reached and no review fell inside the window.
 * An idea whose window is still open and has no review yet is unmeasured until one arrives.
 */
export function retentionReport(ideas: readonly TaughtIdea[], now: number): RetentionReport {
  const windows: RetentionWindow[] = RETENTION_WINDOWS.map((w) => ({ ...w, reached: 0, measured: 0, recalled: 0, partly: 0, missed: 0, unmeasured: 0, tooSoon: 0 }));
  let cameBack = 0;
  for (const idea of ideas) {
    const reviews = [...idea.reviews].filter((r) => r.at >= idea.learnedAt).sort((a, b) => a.at - b.at);
    if (reviews.length > 0) cameBack++;
    for (const w of windows) {
      if (now < idea.learnedAt + w.from * DAY_MS) {
        w.tooSoon++;
        continue;
      }
      w.reached++;
      const first = reviews.find((r) => r.at >= idea.learnedAt + w.from * DAY_MS && r.at <= idea.learnedAt + w.to * DAY_MS);
      if (!first) {
        w.unmeasured++;
        continue;
      }
      w.measured++;
      if (first.grade === 'recalled') w.recalled++;
      else if (first.grade === 'partial') w.partly++;
      else w.missed++;
    }
  }
  return { taught: ideas.length, cameBack, windows };
}

/** The headline for one checkpoint, in plain words with counts. No percentage, and nothing about anyone else. */
export function retentionLine(w: RetentionWindow): string {
  if (w.reached === 0) return 'Too soon to tell. Nothing was learned long enough ago.';
  if (w.measured === 0) return `Unmeasured. None of the ${w.reached} ${w.reached === 1 ? 'idea' : 'ideas'} had a review in this window.`;
  const parts = [`Recalled ${w.recalled} of ${w.measured} measured`];
  if (w.partly > 0) parts.push(`${w.partly} partly`);
  if (w.missed > 0) parts.push(`${w.missed} missed`);
  return `${parts.join(', ')}.`;
}

/** What was tried in a new setting (transfer questions): a measure of its own, per skill. */
export interface TransferTally {
  tried: number;
  used: number;
  partly: number;
  notYet: number;
}

export function transferTally(grades: readonly Grade[]): TransferTally {
  const counted = grades.filter((g) => g !== 'ungradable');
  return {
    tried: counted.length,
    used: counted.filter((g) => g === 'recalled').length,
    partly: counted.filter((g) => g === 'partial').length,
    notYet: counted.filter((g) => g === 'lapsed').length,
  };
}
