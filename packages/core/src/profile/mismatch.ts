// "You said X, and here's what we've seen" (spec/07 §7.9). Code finds the disagreement: a settled
// experiment whose better way is not the one the learner said they prefer. A model may word it
// kindly; it never finds one itself. What the learner enjoys keeps a share of the mix regardless.
import { eq, experiments } from '@pace/db';
import { createRng } from '../random';
import type { DbLike } from '../tasks/types';
import { teachingChoices } from './adaptations';
import { readoutLine, type ExperimentReadout } from './experiments';
import { statedFormats } from './intake';
import type { ProfileRow } from './traits';

type LedFormat = 'text' | 'visual';
const WORDS: Record<LedFormat, string> = { text: 'explanations in words', visual: 'pictures and diagrams' };
const other = (format: LedFormat): LedFormat => (format === 'text' ? 'visual' : 'text');

export interface MismatchCandidate {
  /** Names the disagreement itself, so wording written for another one is never shown for this one. */
  id: string;
  trait_id: 'format_mix';
  /** What the learner said, in plain words. */
  stated: string;
  /** What their own first reviews showed, with counts. */
  observed: string;
  favorite: LedFormat;
  better: LedFormat;
}

/**
 * The disagreements there are to tell the learner about. Only the format question has a stated
 * side to disagree with: the questionnaire asks what they like, not which order or hints they want.
 */
export function mismatchCandidates(db: DbLike, row: Pick<ProfileRow, 'profileId' | 'intake'>): MismatchCandidate[] {
  const trial = db.select().from(experiments).where(eq(experiments.profileId, row.profileId)).all().find((e) => e.experiment === 'format' && e.status === 'settled');
  const readout = trial?.readout as ExperimentReadout | null | undefined;
  if (!readout || readout.status !== 'suggestive_difference') return [];
  const better = readout.betterArm as LedFormat;
  const favorite = other(better);
  const { favorites } = statedFormats(row.intake);
  // Only when they rated the way that did worse highly, and the way that did better not.
  if (!favorites.includes(favorite) || favorites.includes(better)) return [];
  return [{ id: `format-${favorite}-${better}`, trait_id: 'format_mix', stated: `You said you like learning from ${WORDS[favorite]} more than from ${WORDS[better]}.`, observed: readoutLine(readout), favorite, better }];
}

/** About one idea in five keeps the learner's favorite format when lessons lead with the other one. */
export const ENJOYMENT_EVERY = 5;
// The wording below says "one idea in five"; change both together.

/** The format kept for enjoyment: the learner's stated favorite, when an applied change leads with the other. */
export function enjoymentFormat(db: DbLike, row: Pick<ProfileRow, 'profileId' | 'intake'>): LedFormat | null {
  const applied = teachingChoices(db, row.profileId).primary_format;
  if (!applied) return null;
  const { favorites } = statedFormats(row.intake);
  return favorites.includes(other(applied)) && !favorites.includes(applied) ? other(applied) : null;
}

/** Whether this concept is one of the ideas that keep the favorite. Fixed per concept, so a rewrite teaches it the same way. */
export const keepsFavorite = (skillId: string, nodeKey: string): boolean => createRng(JSON.stringify(['enjoyment-v1', skillId, nodeKey])).int(0, ENJOYMENT_EVERY - 1) === 0;

/** Code's own wording, used until a model has worded the message, and always for what it means for lessons. */
export function mismatchWords(c: MismatchCandidate, leading: LedFormat | null): { message: string; implication: string } {
  return {
    message: `${c.stated} ${c.observed} Enjoying a way of learning and remembering from it are not always the same thing, and this is only what your own reviews have shown so far.`,
    implication:
      leading === c.better
        ? `Lessons now lead with ${WORDS[c.better]} where an idea can be taught either way. About one idea in five still leads with ${WORDS[c.favorite]}, because you enjoy them.`
        : `Nothing has changed. If you apply the suggested change, lessons will lead with ${WORDS[c.better]} where an idea can be taught either way, and about one idea in five will still lead with ${WORDS[c.favorite]}.`,
  };
}
