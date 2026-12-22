// "Need more information" (spec/07 §7.7): a short check, offered only when a core trait is not
// settling from ordinary study. This build has one kind: how sure the learner is against how they
// do, for someone who has been passing up the "how sure" pick. It is made of reviews that are due
// anyway, so it is real practice on the skill they are studying and needs no new content.
import type { SessionMode, TraitId, TraitStatus } from '@pace/db';

export const CHECK_RULES = {
  /** Reviews in a check: about two minutes. */
  items: 4,
  /** Checks a learner can be given in any seven days. */
  perWeek: 3,
  /** After a skip, the same trait is not asked about again for this many days. */
  skipDays: 7,
  /** First review answers given without a "how sure" pick before a check is offered. */
  unratedMin: 6,
} as const;
const DAY = 86_400_000;

export type CheckBlock = 'no_profile' | 'quick_session' | 'focus_profile' | 'settled' | 'still_settling' | 'one_a_day' | 'three_a_week' | 'skipped';

export interface CheckFacts {
  mode: SessionMode;
  /** The learner set the Focus profile: checks are never offered. */
  focusProfile: boolean;
  /** Calibration's status as code has it. Null when the learner has no profile yet. */
  calibration: TraitStatus | null;
  /** First review answers given without a "how sure" pick. */
  unrated: number;
  /** Every check offered before: when, how it ended, and whether that was earlier today. */
  history: { traitId: TraitId; outcome: 'started' | 'skipped'; at: number; today: boolean }[];
  now: number;
}

/** Why no check is offered now; null when one may be. The order is the order a person would give the reasons in. */
export function checkBlocked(f: CheckFacts): CheckBlock | null {
  if (f.calibration === null) return 'no_profile';
  if (f.mode === 'quick') return 'quick_session';
  if (f.focusProfile) return 'focus_profile';
  if (f.calibration === 'settled') return 'settled';
  // Someone who uses the pick settles this from their ordinary reviews; nothing needs asking.
  if (f.unrated < CHECK_RULES.unratedMin) return 'still_settling';
  if (f.history.some((h) => h.today)) return 'one_a_day';
  if (f.history.filter((h) => h.outcome === 'started' && f.now - h.at < 7 * DAY).length >= CHECK_RULES.perWeek) return 'three_a_week';
  if (f.history.some((h) => h.outcome === 'skipped' && h.traitId === 'calibration' && f.now - h.at < CHECK_RULES.skipDays * DAY)) return 'skipped';
  return null;
}
