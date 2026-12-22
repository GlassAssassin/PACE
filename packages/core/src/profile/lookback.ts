// The later look-back (spec/07 §7.2, the row "Later"): a day or so after the memory activities, the
// learner is asked once more for the word list and the symbols' words, with nothing shown again.
// It is the only measure in the profile of what is still there after a night. It is an early hint
// about how fast new things fade and nothing more: no review is timed from it.
import { z } from 'zod';
import type { TraitJson, TraitId } from '@pace/db';
import type { ActivityMark } from '../api';
import { createRng } from '../random';
import type { AssessmentMetrics } from './metrics';
import type { Part3Plan } from './plan';
import type { Part3Responses, TaskFlags } from './score';

/** The look-back opens this long after "Symbols and words" was finished (spec/00-overview §16: "after 20 hours"). */
export const LOOKBACK_AFTER_MS = 20 * 3_600_000;
export const LOOKBACK_MINUTES = 2;
export const LOOKBACK_TITLE = 'A look back';
/** The moments of a look-back run that the server times: each of its two recalls begun. */
export const LOOKBACK_MARKS: readonly ActivityMark[] = ['words_recall', 'pairs_recall'];

/** What is kept with a look-back run: the plan of the "Symbols and words" run it looks back at, and which run that was. */
export interface LookbackPlan extends Part3Plan {
  sourceId: string;
  /** The order the symbols are asked in, made from this run's own seed. */
  order: number[];
}
/** A look-back the learner put away from Today. It is a row of its own, so the run it belongs to is left as it was. */
export interface LookbackPutAway {
  sourceId: string;
  putAway: true;
}

/** What the browser is given: the symbols to ask about, in order, and whether to ask for the word list. Never a word. */
export interface LookbackPublic {
  items: { pair: number; glyph: { id: string; svg: string } }[];
  askWordList: boolean;
}

export type LookbackState =
  /** "Symbols and words" has not been done, so there is nothing to look back at. */
  | { state: 'none' }
  | { state: 'waiting'; opensAt: number }
  /** `putAway`: the learner said "Not now" on Today. It is still offered on the "How you learn" page. */
  | { state: 'ready'; putAway: boolean }
  | { state: 'done' };

interface RunLike {
  id: string;
  endedAt: number | null;
}
interface LookbackRowLike {
  status: string;
  plan: unknown;
}

const sourceOf = (plan: unknown): string | null => (plan && typeof plan === 'object' && typeof (plan as { sourceId?: unknown }).sourceId === 'string' ? (plan as { sourceId: string }).sourceId : null);

/**
 * Where the look-back stands for the newest finished "Symbols and words" run. A look-back belongs to one
 * run: doing the activity again starts the wait again, with new symbols.
 */
export function lookbackState(pairs: RunLike | undefined, rows: readonly LookbackRowLike[], now: number): LookbackState {
  if (!pairs || pairs.endedAt === null) return { state: 'none' };
  const mine = rows.filter((r) => sourceOf(r.plan) === pairs.id);
  if (mine.some((r) => r.status === 'done')) return { state: 'done' };
  const opensAt = pairs.endedAt + LOOKBACK_AFTER_MS;
  if (now < opensAt) return { state: 'waiting', opensAt };
  return { state: 'ready', putAway: mine.some((r) => (r.plan as Partial<LookbackPutAway>).putAway === true) };
}

/** The plan stored with a look-back run. The symbols come back in an order of their own. */
export function buildLookback(seed: string, sourceId: string, source: Part3Plan): LookbackPlan {
  const rng = createRng(`assessment-v1:lookback:${seed}`);
  const order = source.pairs.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  return { ...source, seed, sourceId, order };
}

export function publicLookback(plan: LookbackPlan): LookbackPublic {
  return { items: plan.order.map((pair) => ({ pair, glyph: plan.pairs[pair]!.glyph })), askWordList: plan.part2Words.length > 0 };
}

export interface LookbackResponses {
  words: string[];
  pairs: { pair: number; typed: string }[];
  flags: TaskFlags;
}

const typed = z.string().max(60);
export const lookbackResponsesSchema: z.ZodType<LookbackResponses> = z.object({
  words: z.array(typed).max(60),
  pairs: z.array(z.object({ pair: z.number().int().min(0).max(7), typed })).max(8),
  // The accommodations are filled in by the server from the profile, never taken from the browser.
  flags: z.object({ pauses: z.number().int().min(0).max(200), tabSwitches: z.number().int().min(0).max(2000), timeouts: z.number().int().min(0).max(200), accommodations: z.array(z.string().max(40)).max(8).default([]) }),
});

/**
 * A look-back in the shape the metrics read (`computeMetrics`, `delayedLater`). The delays are the
 * server's own: from the end of each learning to the moment its look-back began.
 *
 * Every symbol of the plan is counted, once. One the browser sent no answer for is a blank, and of
 * two answers for one symbol the first stands. Otherwise the share that came back would be worked
 * out over the answers that happened to be sent: one right answer alone would read as "all of them".
 */
export function lookbackAsDelayed(r: LookbackResponses, plan: LookbackPlan, delays: { wordDelayMs: number | null; pairDelayMs: number | null }): Part3Responses {
  const pairs = plan.pairs.map((_, pair) => ({ pair, typed: r.pairs.find((a) => a.pair === pair)?.typed ?? '' }));
  return {
    pairCycles: [],
    delayed: { words: plan.part2Words.length > 0 ? r.words : [], pairs, wordDelayMs: plan.part2Words.length > 0 ? delays.wordDelayMs : null, pairDelayMs: delays.pairDelayMs },
    reflection: null,
    flags: r.flags,
  };
}

export type Kept = 'most' | 'half' | 'little' | 'none';

/**
 * How much of what the learner still had at the end of the activities was there at the look-back:
 * the later recall over the recall a few minutes after learning. Null when the first look-back
 * brought back nothing, or was not taken, because there is then nothing to have kept.
 */
export function lookbackKept(metrics: AssessmentMetrics | null): { ratio: number; kept: Kept } | null {
  if (!metrics) return null;
  let earlier = 0;
  let later = 0;
  for (const [first, second] of [
    ['wordlist_delayed', 'wordlist_delayed_later'],
    ['pairs_delayed', 'pairs_delayed_later'],
  ] as const) {
    const a = metrics[first];
    const b = metrics[second];
    // Only what was asked both times is compared.
    if (a.value === null || b.value === null || a.n === 0 || b.n === 0) continue;
    earlier += a.value * a.n;
    later += b.value * b.n;
  }
  if (earlier <= 0) return null;
  const ratio = Math.round(Math.min(1, later / earlier) * 100) / 100;
  return { ratio, kept: ratio >= 0.75 ? 'most' : ratio >= 0.4 ? 'half' : ratio > 0 ? 'little' : 'none' };
}

const KEPT_WORDS: Record<Kept, string> = {
  most: 'most of',
  half: 'about half of',
  little: 'a little of',
  none: 'almost none of',
};

/**
 * What the look-back adds to "When to review": an early hint, in words and never as a count. It does
 * not change when anything is reviewed; only the learner's own reviews do that (`withScheduleFit`).
 * A trait that reviews have already settled is left alone.
 */
export function withLookback(traits: Record<TraitId, TraitJson>, metrics: AssessmentMetrics | null): Record<TraitId, TraitJson> {
  const kept = lookbackKept(metrics);
  if (!kept || traits.retention.status === 'settled') return traits;
  return {
    ...traits,
    retention: {
      ...traits.retention,
      status: 'early_hint',
      value: { ...traits.retention.value, lookback_kept: kept.ratio },
      plain_language: `A day or more after the memory activities, with no practice in between, you still had ${KEPT_WORDS[kept.kept]} the words and symbols you knew at the end of them.${kept.kept === 'none' || kept.kept === 'little' ? ' That is common, and it is what reviews are for.' : ''} This is an early look only. Reviews stay timed the standard way until your own reviews show how fast things fade for you.`,
      evidence_refs: [...new Set([...traits.retention.evidence_refs, 'metrics.wordlist_delayed_later', 'metrics.pairs_delayed_later'])],
    },
  };
}
