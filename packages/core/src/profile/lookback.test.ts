import { describe, expect, it } from 'vitest';
import { buildLookback, lookbackAsDelayed, lookbackKept, lookbackResponsesSchema, lookbackState, LOOKBACK_AFTER_MS, publicLookback, withLookback } from './lookback';
import { computeMetrics } from './metrics';
import { buildPart2, buildPart3 } from './plan';
import type { Part3Responses } from './score';
import { traitsFromIntake } from './traits';

const flags = { pauses: 0, tabSwitches: 0, timeouts: 0, accommodations: [] };
const part2 = buildPart2('seed-a');
const part3 = buildPart3('seed-b', part2.words);
const plan = buildLookback('seed-c', 'run-1', part3);
const intake = {
  goals: 'x',
  drivers: [],
  goal_orientation: 'mastery',
  daily_minutes: 20,
  focus_minutes: 15,
  tone: 'neutral',
  format_items: {},
  structure: 'guided',
  big_picture_first: true,
  momentum_lines: false,
  accommodations: [],
} as unknown as Parameters<typeof traitsFromIntake>[0];

/** The metrics of a learner who had `earlier` words and symbols a few minutes after learning, and `later` a day on. */
function metricsOf(earlier: { words: number; pairs: number }, later: { words: number; pairs: number } | null) {
  const answers = (n: number) => part3.pairs.map((p, pair) => ({ pair, typed: pair < n ? p.word : '' }));
  const first: Part3Responses = { pairCycles: [], delayed: { words: part2.words.slice(0, earlier.words), pairs: answers(earlier.pairs), wordDelayMs: 300_000, pairDelayMs: 60_000 }, reflection: null, flags };
  return computeMetrics({
    part3: { plan: part3, responses: first },
    ...(later ? { delayedLater: { plan, responses: lookbackAsDelayed({ words: part2.words.slice(0, later.words), pairs: answers(later.pairs), flags }, plan, { wordDelayMs: 86_400_000, pairDelayMs: 86_300_000 }) } } : {}),
  });
}

describe('when the later look-back is open', () => {
  const run = { id: 'run-1', endedAt: 1_000_000 };
  const opens = run.endedAt + LOOKBACK_AFTER_MS;

  it('has nothing to look back at before "Symbols and words" is done', () => {
    expect(lookbackState(undefined, [], 5_000_000)).toEqual({ state: 'none' });
    expect(lookbackState({ id: 'x', endedAt: null }, [], 5_000_000)).toEqual({ state: 'none' });
  });

  it('waits twenty hours, to the millisecond, and then stays open', () => {
    expect(lookbackState(run, [], opens - 1)).toEqual({ state: 'waiting', opensAt: opens });
    expect(lookbackState(run, [], opens)).toEqual({ state: 'ready', putAway: false });
    expect(lookbackState(run, [], opens + 90 * 86_400_000)).toEqual({ state: 'ready', putAway: false });
  });

  it('is done once, for the run it belongs to, and starts the wait again for a new run', () => {
    const done = [{ status: 'done', plan: { sourceId: 'run-1' } }];
    expect(lookbackState(run, done, opens + 5)).toEqual({ state: 'done' });
    // Done even if looked at before the twenty hours (the clock was moved, say): what is done is done.
    expect(lookbackState(run, done, opens - 5)).toEqual({ state: 'done' });
    const newer = { id: 'run-2', endedAt: opens + 10 };
    expect(lookbackState(newer, done, opens + 20)).toEqual({ state: 'waiting', opensAt: newer.endedAt + LOOKBACK_AFTER_MS });
  });

  it('remembers "not now" for that run only, and a run left unfinished changes nothing', () => {
    const rows = [
      { status: 'skipped', plan: { sourceId: 'run-1', putAway: true } },
      { status: 'skipped', plan: { ...plan, sourceId: 'run-1' } },
      { status: 'in_progress', plan: { ...plan, sourceId: 'run-1' } },
    ];
    expect(lookbackState(run, rows, opens)).toEqual({ state: 'ready', putAway: true });
    expect(lookbackState(run, rows.slice(1), opens)).toEqual({ state: 'ready', putAway: false });
    expect(lookbackState({ id: 'run-2', endedAt: 0 }, rows, opens)).toEqual({ state: 'ready', putAway: false });
    // A row with no plan, or a plan of some other shape, is not this run's.
    expect(lookbackState(run, [{ status: 'done', plan: null }, { status: 'done', plan: 'x' }], opens)).toEqual({ state: 'ready', putAway: false });
  });
});

describe('what a look-back asks, and what the browser is given', () => {
  it('asks every symbol once, in an order of its own made from its seed', () => {
    expect([...plan.order].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(buildLookback('seed-c', 'run-1', part3).order).toEqual(plan.order);
    const orders = new Set(['a', 'b', 'c', 'd', 'e', 'f'].map((s) => buildLookback(s, 'run-1', part3).order.join()));
    expect(orders.size).toBeGreaterThan(1);
    expect(plan).toMatchObject({ sourceId: 'run-1', pairs: part3.pairs, part2Words: part2.words });
  });

  it('sends the symbols and never a word', () => {
    const shown = publicLookback(plan);
    expect(Object.keys(shown).sort()).toEqual(['askWordList', 'items']);
    expect(shown.askWordList).toBe(true);
    expect(shown.items.map((i) => i.pair)).toEqual(plan.order);
    for (const item of shown.items) {
      expect(Object.keys(item).sort()).toEqual(['glyph', 'pair']);
      expect(item.glyph).toEqual(part3.pairs[item.pair]!.glyph);
    }
    // With no word list learned, only the symbols are asked.
    expect(publicLookback(buildLookback('s', 'r', buildPart3('seed-d', []))).askWordList).toBe(false);
  });

  it('reads what the browser sends back, and takes no delay from it', () => {
    const sent = { words: ['apple'], pairs: [{ pair: 0, typed: 'x' }], flags, wordDelayMs: 1, pairDelayMs: 1 };
    const read = lookbackResponsesSchema.parse(sent);
    expect(read).toEqual({ words: ['apple'], pairs: [{ pair: 0, typed: 'x' }], flags });
    expect(lookbackResponsesSchema.safeParse({ words: [], pairs: [{ pair: 9, typed: 'x' }], flags }).success).toBe(false);
    expect(lookbackResponsesSchema.safeParse({ words: Array.from({ length: 61 }, () => 'w'), pairs: [], flags }).success).toBe(false);
    expect(lookbackResponsesSchema.safeParse({ pairs: [], flags }).success).toBe(false);
  });

  it('is scored against the words the learner met, with the delays the server measured', () => {
    const m = metricsOf({ words: 8, pairs: 6 }, { words: 4, pairs: 3 });
    expect(m.wordlist_delayed_later.value).toBeCloseTo(4 / 12);
    expect(m.pairs_delayed_later.value).toBeCloseTo(3 / 8);
    expect(m.raw.wordlist_delayed_later_delay_minutes).toBeCloseTo(1440);
    expect(m.raw.pairs_delayed_later_delay_minutes).toBeCloseTo(86_300_000 / 60_000);
    // A look-back at symbols learned with no word list asks for no words and counts none.
    const alone = buildLookback('s', 'r', buildPart3('seed-d', []));
    const blank = alone.pairs.map((_, pair) => ({ pair, typed: '' }));
    expect(lookbackAsDelayed({ words: ['stray'], pairs: [], flags }, alone, { wordDelayMs: 5, pairDelayMs: 7 }).delayed).toEqual({ words: [], pairs: blank, wordDelayMs: null, pairDelayMs: 7 });
  });

  it('counts every symbol once, whatever the browser sent: a missing answer is a blank, and the first of two stands', () => {
    const word = (pair: number) => part3.pairs[pair]!.word;
    const delays = { wordDelayMs: 86_400_000, pairDelayMs: 86_400_000 };
    const scored = (pairs: { pair: number; typed: string }[]) => computeMetrics({ delayedLater: { plan, responses: lookbackAsDelayed({ words: [], pairs, flags }, plan, delays) } }).pairs_delayed_later;
    // One right answer and nothing else is one of eight, not "all that were sent".
    expect(scored([{ pair: 0, typed: word(0) }])).toMatchObject({ value: 1 / 8, n: 8 });
    // Nothing sent is none of eight, and is still a measurement.
    expect(scored([])).toMatchObject({ value: 0, n: 8 });
    // A second answer for the same symbol cannot correct the first, in either direction.
    expect(scored([{ pair: 0, typed: 'wrong' }, { pair: 0, typed: word(0) }])).toMatchObject({ value: 0, n: 8 });
    expect(scored([{ pair: 0, typed: word(0) }, { pair: 0, typed: 'wrong' }, { pair: 1, typed: word(1) }])).toMatchObject({ value: 2 / 8, n: 8 });
    // So leaving the symbols out cannot make the hint kinder: all eight words back and no symbols is "about half", not "most".
    const earlier: Part3Responses = { pairCycles: [], delayed: { words: part2.words.slice(0, 8), pairs: part3.pairs.map((p, pair) => ({ pair, typed: pair < 6 ? p.word : '' })), wordDelayMs: 300_000, pairDelayMs: 60_000 }, reflection: null, flags };
    const m = computeMetrics({ part3: { plan: part3, responses: earlier }, delayedLater: { plan, responses: lookbackAsDelayed({ words: part2.words.slice(0, 8), pairs: [], flags }, plan, delays) } });
    expect(lookbackKept(m)).toEqual({ ratio: 0.57, kept: 'half' });
  });
});

describe('what the look-back says about how fast things fade', () => {
  it.each([
    [{ words: 8, pairs: 6 }, { words: 7, pairs: 5 }, 'most', 'most of'],
    [{ words: 8, pairs: 6 }, { words: 4, pairs: 3 }, 'half', 'about half of'],
    [{ words: 8, pairs: 6 }, { words: 2, pairs: 1 }, 'little', 'a little of'],
    [{ words: 8, pairs: 6 }, { words: 0, pairs: 0 }, 'none', 'almost none of'],
    // More came back than a few minutes after learning: that is "most", never more than all.
    [{ words: 2, pairs: 1 }, { words: 6, pairs: 5 }, 'most', 'most of'],
  ] as const)('compares the later recall with the earlier one: %j then %j is "%s"', (earlier, later, kept, words) => {
    const m = metricsOf(earlier, later);
    expect(lookbackKept(m)?.kept).toBe(kept);
    expect(lookbackKept(m)!.ratio).toBeLessThanOrEqual(1);
    const traits = withLookback(traitsFromIntake(intake), m);
    expect(traits.retention.status).toBe('early_hint');
    expect(traits.retention.plain_language).toContain(`you still had ${words} the words and symbols`);
    expect(traits.retention.plain_language).toContain('Reviews stay timed the standard way');
    // In words, never as a count or a share.
    expect(traits.retention.plain_language).not.toMatch(/\d/);
  });

  it('says nothing when there is nothing to compare', () => {
    const before = traitsFromIntake(intake);
    // No look-back yet; no metrics at all; nothing was there a few minutes after learning either.
    expect(lookbackKept(metricsOf({ words: 8, pairs: 6 }, null))).toBeNull();
    expect(lookbackKept(null)).toBeNull();
    expect(lookbackKept(metricsOf({ words: 0, pairs: 0 }, { words: 0, pairs: 0 }))).toBeNull();
    expect(withLookback(before, metricsOf({ words: 8, pairs: 6 }, null))).toBe(before);
    expect(withLookback(before, null)).toBe(before);
  });

  it('never changes when anything is reviewed, and leaves a trait the learner’s own reviews have settled', () => {
    const before = traitsFromIntake(intake);
    const m = metricsOf({ words: 8, pairs: 6 }, { words: 1, pairs: 0 });
    const after = withLookback(before, m);
    expect(after.retention.value).toMatchObject({ desired_retention: before.retention.value.desired_retention, lookback_kept: lookbackKept(m)!.ratio });
    expect(after.retention.evidence_refs).toEqual(expect.arrayContaining(['metrics.wordlist_delayed_later', 'metrics.pairs_delayed_later']));
    // Every other trait is the same object as before.
    for (const id of Object.keys(before) as (keyof typeof before)[]) if (id !== 'retention') expect(after[id]).toBe(before[id]);
    const settled = { ...before, retention: { ...before.retention, status: 'settled' as const, plain_language: 'Reviews are timed from your own results.' } };
    expect(withLookback(settled, m)).toBe(settled);
  });
});
