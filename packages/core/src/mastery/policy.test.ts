import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { Grade, MasteryPolicyJson, ReceiptKind } from '@pace/db';
import { daysBetween, evaluateMastery, localDay, type MasteryReceipt } from './policy';

const policy: MasteryPolicyJson = {
  id: 'default_concept',
  min_score: 0.85,
  min_separate_days: 2,
  min_delay_days: 3,
  eligible_kinds: ['encode', 'review', 'exam'],
  count_hinted_attempts: false,
  performance_required: false,
};
const day0 = Date.parse('2026-11-01T12:00:00Z');
const dayMs = 86_400_000;
const at = (day: number) => day0 + day * dayMs;
const receipt = (id: string, day: number, overrides: Partial<MasteryReceipt> = {}): MasteryReceipt => ({
  id,
  kind: 'review',
  grade: 'recalled',
  score: 1,
  hintsUsed: 0,
  told: false,
  createdAt: at(day),
  ...overrides,
});
const encode = receipt('encode', 0, { kind: 'encode' });
const review = receipt('review', 3);
const lapse = receipt('lapse', 4, { grade: 'lapsed', score: 0 });
const mastered = [encode, review];
const recovered = [...mastered, lapse, receipt('recover-1', 5), receipt('recover-2', 7)];
const evaluate = (receipts: readonly MasteryReceipt[], overrides: Partial<MasteryPolicyJson> = {}, timezone = 'UTC') =>
  evaluateMastery({ ...policy, ...overrides }, receipts, timezone);

describe('evaluateMastery', () => {
  it('starts learning with all applicable missing sentences in order', () => {
    expect(evaluate([])).toEqual({
      state: 'learning',
      masteredAt: null,
      lapseAt: null,
      counted: [],
      days: [],
      missing: ['A successful answer.', 'A successful answer at least 3 days after first learning it.'],
    });
    expect(evaluate([], { performance_required: true }).missing).toEqual([
      'A successful answer.',
      'A successful answer at least 3 days after first learning it.',
      'A performance task.',
    ]);
  });

  it('masters at the first successful delayed review and freezes the completed evidence', () => {
    expect(evaluate([...mastered, receipt('extra', 10)])).toEqual({
      state: 'mastered',
      masteredAt: at(3),
      lapseAt: null,
      counted: ['encode', 'review'],
      days: ['2026-11-01', '2026-11-04'],
      missing: [],
    });
    expect(evaluate([encode, receipt('early', 2)])).toMatchObject({
      state: 'learning',
      masteredAt: null,
      missing: ['A successful answer at least 3 days after first learning it.'],
    });
  });

  it('counts distinct local days across New York midnight rather than UTC midnight', () => {
    const receipts = [
      receipt('before', 0, { kind: 'encode', createdAt: Date.parse('2026-11-11T04:59:00Z') }),
      receipt('after', 0, { createdAt: Date.parse('2026-11-11T05:01:00Z') }),
    ];
    expect(evaluate(receipts, { min_delay_days: 1 }, 'America/New_York')).toMatchObject({
      state: 'mastered', days: ['2026-11-10', '2026-11-11'],
    });
    expect(evaluate(receipts, { min_delay_days: 1 })).toMatchObject({
      state: 'learning', days: ['2026-11-11'],
    });
  });

  it('counts a local day only once and pluralizes missing separate days', () => {
    const receipts = [encode, receipt('same-day', 0, { createdAt: at(0) + 60_000 })];
    expect(evaluate(receipts)).toMatchObject({
      state: 'learning',
      counted: ['encode', 'same-day'],
      days: ['2026-11-01'],
      missing: ['A successful answer on 1 more separate day.', 'A successful answer at least 3 days after first learning it.'],
    });
    expect(evaluate(receipts, { min_separate_days: 3 }).missing[0]).toBe('A successful answer on 2 more separate days.');
  });

  it.each([
    ['hinted', { hintsUsed: 1 }],
    ['told', { told: true }],
  ] as const)('excludes a %s answer unless the policy allows it', (_name, overrides) => {
    const receipts = [encode, receipt('assisted', 3, overrides)];
    expect(evaluate(receipts)).toMatchObject({ state: 'learning', counted: ['encode'] });
    expect(evaluate(receipts, { count_hinted_attempts: true })).toMatchObject({
      state: 'mastered', counted: ['encode', 'assisted'],
    });
  });

  it.each<[string, Partial<MasteryReceipt>]>([
    ['below the score threshold', { score: 0.849 }],
    ['ungradable', { grade: 'ungradable' }],
    ['relearn', { kind: 'relearn' }],
    ['pretest', { kind: 'pretest' }],
    ['transfer', { kind: 'transfer' }],
    ['audit', { kind: 'audit' }],
  ])('does not count an answer that is %s', (_name, overrides) => {
    expect(evaluate([encode, receipt('excluded', 3, overrides)])).toMatchObject({
      state: 'learning', counted: ['encode'], days: ['2026-11-01'],
    });
  });

  it('includes scores at the threshold and qualifying partial answers', () => {
    expect(evaluate([encode, receipt('boundary', 3, { score: 0.85, grade: 'partial' })])).toMatchObject({
      state: 'mastered', counted: ['encode', 'boundary'],
    });
  });

  it('respects custom eligible kinds, day counts, and delays', () => {
    const custom = { eligible_kinds: ['transfer'] as ReceiptKind[], min_separate_days: 1, min_delay_days: 0 };
    expect(evaluate([encode], custom).counted).toEqual([]);
    expect(evaluate([receipt('transfer', 0, { kind: 'transfer' })], custom)).toMatchObject({
      state: 'mastered', masteredAt: at(0), counted: ['transfer'],
    });
  });

  it.each([0, 1])('a failed delayed review before mastery does not count or start recovery, even with score %s', (score) => {
    expect(evaluate([encode, receipt('failed-check', 3, { grade: 'lapsed', score })])).toMatchObject({
      state: 'learning', masteredAt: null, lapseAt: null, counted: ['encode'],
      missing: ['A successful answer on 1 more separate day.', 'A successful answer at least 3 days after first learning it.'],
    });
  });

  it('requires a qualifying exam when performance is required', () => {
    const performance = { performance_required: true };
    expect(evaluate(mastered, performance)).toMatchObject({ state: 'learning', missing: ['A performance task.'] });
    expect(evaluate([...mastered, receipt('hinted-exam', 4, { kind: 'exam', hintsUsed: 1 })], performance).missing).toEqual(['A performance task.']);
    expect(evaluate([...mastered, receipt('exam', 5, { kind: 'exam' })], performance)).toMatchObject({
      state: 'mastered', masteredAt: at(5), counted: ['encode', 'review', 'exam'], missing: [],
    });
  });

  it('retains an earlier qualifying exam while waiting for the delayed evidence', () => {
    expect(evaluate([receipt('exam', 0, { kind: 'exam' }), review], { performance_required: true })).toMatchObject({
      state: 'mastered', masteredAt: at(3), counted: ['exam', 'review'],
    });
  });

  it('decays after a lapse, discards prior evidence, and recovers only with fresh evidence', () => {
    expect(evaluate([...mastered, lapse])).toEqual({
      state: 'decaying',
      masteredAt: null,
      lapseAt: at(4),
      counted: [],
      days: [],
      missing: ['A successful answer.', 'A successful answer at least 3 days after the miss.'],
    });
    expect(evaluate([...mastered, lapse, receipt('recover-1', 5), receipt('too-early', 6)])).toMatchObject({
      state: 'decaying', lapseAt: at(4), counted: ['recover-1', 'too-early'],
      missing: ['A successful answer at least 3 days after the miss.'],
    });
    expect(evaluate(recovered)).toEqual({
      state: 'mastered', masteredAt: at(7), lapseAt: null,
      counted: ['recover-1', 'recover-2'], days: ['2026-11-06', '2026-11-08'], missing: [],
    });
  });

  it.each(['partial', 'ungradable'] as const)('a %s review does not decay mastery', (grade) => {
    expect(evaluate([...mastered, receipt('not-a-lapse', 4, { grade, score: 0 })])).toEqual(evaluate(mastered));
  });

  it('a lapsed review starts recovery regardless of its score, hints, or eligibility', () => {
    expect(evaluate([encode, receipt('exam', 3, { kind: 'exam' }), { ...lapse, score: 1, hintsUsed: 2, told: true }], {
      eligible_kinds: ['encode', 'exam'],
    })).toMatchObject({ state: 'decaying', lapseAt: at(4), counted: [] });
  });

  it('a second lapse after recovery starts an empty new phase', () => {
    const twiceLapsed = [...recovered, receipt('second-lapse', 8, { grade: 'lapsed', score: 0 })];
    expect(evaluate(twiceLapsed)).toMatchObject({ state: 'decaying', masteredAt: null, lapseAt: at(8), counted: [], days: [] });
    expect(evaluate([...twiceLapsed, receipt('third-phase-1', 9), receipt('third-phase-2', 11)])).toMatchObject({
      state: 'mastered', masteredAt: at(11), lapseAt: null, counted: ['third-phase-1', 'third-phase-2'],
    });
  });

  it('another missed review during recovery does not move the lapse anchor', () => {
    expect(evaluate([...recovered, receipt('still-missed', 6, { grade: 'lapsed', score: 0 })])).toEqual(evaluate(recovered));
  });

  it('requires a fresh performance task during recovery', () => {
    const receipts = [encode, receipt('exam', 3, { kind: 'exam' }), lapse, receipt('recover-1', 5), receipt('recover-2', 7)];
    expect(evaluate(receipts, { performance_required: true })).toMatchObject({
      state: 'decaying', lapseAt: at(4), counted: ['recover-1', 'recover-2'], missing: ['A performance task.'],
    });
    expect(evaluate([...receipts, receipt('fresh-exam', 8, { kind: 'exam' })], { performance_required: true })).toMatchObject({
      state: 'mastered', masteredAt: at(8), lapseAt: null,
    });
  });

  it('uses the earliest encode as the anchor even when it failed', () => {
    const failedEncode = { ...encode, score: 0, grade: 'lapsed' as const };
    expect(evaluate([failedEncode, receipt('first-success', 1), receipt('delayed', 3)])).toMatchObject({
      state: 'mastered', masteredAt: at(3), counted: ['first-success', 'delayed'],
    });
    expect(evaluate([failedEncode, receipt('later-encode', 2, { kind: 'encode' }), review]).state).toBe('mastered');
  });

  it('does not start the delay clock at an encode that could not be graded', () => {
    const unread = receipt('unread', 0, { kind: 'encode', grade: 'ungradable', score: 0 });
    const real = receipt('real-encode', 10, { kind: 'encode' });
    // One day after the real encoding is not "three days after first learning it".
    expect(evaluate([unread, real, receipt('next-day', 11)])).toMatchObject({
      state: 'learning', counted: ['real-encode', 'next-day'], missing: ['A successful answer at least 3 days after first learning it.'],
    });
    expect(evaluate([unread, real, receipt('next-day', 11), receipt('delayed', 13)])).toMatchObject({ state: 'mastered', masteredAt: at(13) });
  });

  it('falls back to the earliest qualifying receipt when there is no encode', () => {
    expect(evaluate([receipt('ignored', -3, { score: 0 }), receipt('first-success', 0), receipt('delayed', 3)])).toMatchObject({
      state: 'mastered', masteredAt: at(3), counted: ['first-success', 'delayed'],
    });
  });

  it('an unsuccessful encode can change the anchor without counting', () => {
    const receipts = [receipt('first-success', 1), receipt('second-success', 3)];
    expect(evaluate(receipts).state).toBe('learning');
    expect(evaluate([...receipts, { ...encode, score: 0 }])).toMatchObject({
      state: 'mastered', counted: ['first-success', 'second-success'],
    });
  });

  it('uses receipt IDs to order same-time completion, lapse, and recovery evidence', () => {
    const receipts = [
      encode,
      receipt('a-before', 3),
      receipt('b-lapse', 3, { grade: 'lapsed', score: 0 }),
      receipt('c-after', 3),
    ];
    expect(evaluate(receipts.toReversed())).toMatchObject({
      state: 'decaying', lapseAt: at(3), counted: ['c-after'], days: ['2026-11-04'],
    });
    expect(evaluate([...receipts, receipt('recovered', 6)])).toMatchObject({
      state: 'mastered', masteredAt: at(6), counted: ['c-after', 'recovered'],
    });
    expect(evaluate([encode, receipt('b-review', 3), receipt('a-lapse', 3, { grade: 'lapsed', score: 0 })])).toMatchObject({
      state: 'mastered', masteredAt: at(3), lapseAt: null, counted: ['encode', 'b-review'],
    });
  });

  it('does not mutate a frozen input array or its receipt objects', () => {
    const receipts = Object.freeze(recovered.toReversed().map((r) => Object.freeze({ ...r })));
    const before = receipts.map((r) => ({ ...r }));
    expect(evaluate(receipts)).toEqual(evaluate(recovered));
    expect(receipts).toEqual(before);
  });

  const generatedReceipts = fc.array(fc.record({
    kind: fc.constantFrom<ReceiptKind>('encode', 'review', 'pretest', 'transfer', 'audit', 'relearn', 'exam'),
    grade: fc.constantFrom<Grade>('recalled', 'partial', 'lapsed', 'ungradable'),
    score: fc.constantFrom(0, 0.84, 0.85, 1),
    hintsUsed: fc.integer({ min: 0, max: 2 }),
    told: fc.boolean(),
    createdAt: fc.integer({ min: 0, max: 14 }).map(at),
  }), { maxLength: 30 }).map((receipts) => receipts.map((r, i) => ({ ...r, id: `receipt-${i}` })));

  it('property: receipt order does not affect the result', () => {
    fc.assert(fc.property(generatedReceipts.chain((receipts) => fc.shuffledSubarray(receipts, {
      minLength: receipts.length, maxLength: receipts.length,
    }).map((shuffled) => ({ receipts, shuffled }))), ({ receipts, shuffled }) => {
      expect(evaluate(shuffled)).toEqual(evaluate(receipts));
    }));
  });

  it('property: adding nonqualifying evidence cannot change state unless it changes the anchor', () => {
    // An unsuccessful encode is excluded here because the anchor rule lets it affect mastery.
    const noise = fc.record({
      kind: fc.constantFrom<ReceiptKind>('review', 'pretest', 'transfer', 'audit', 'relearn', 'exam'),
      grade: fc.constantFrom<Grade>('recalled', 'partial', 'ungradable'),
      createdAt: fc.integer({ min: -5, max: 20 }).map(at),
      failure: fc.constantFrom<Partial<MasteryReceipt>>({ score: 0 }, { grade: 'ungradable' }, { hintsUsed: 1 }, { told: true }),
    }).map(({ failure, ...r }) => ({ ...receipt('noise', 0), ...r, ...failure }));
    fc.assert(fc.property(generatedReceipts, noise, (receipts, extra) => {
      expect(evaluate([...receipts, extra])).toEqual(evaluate(receipts));
      for (const phase of [mastered, [...mastered, lapse], recovered]) {
        expect(evaluate([...phase, extra])).toEqual(evaluate(phase));
      }
    }));
  });
});

describe('localDay and daysBetween', () => {
  it('formats local calendar days and falls back to UTC for unknown timezones', () => {
    const instant = Date.parse('2026-11-11T01:00:00Z');
    expect(localDay(instant, 'UTC')).toBe('2026-11-11');
    expect(localDay(instant, 'America/New_York')).toBe('2026-11-10');
    expect(localDay(instant, 'Asia/Tokyo')).toBe('2026-11-11');
    expect(localDay(instant, 'Unknown/Timezone')).toBe('2026-11-11');
    expect(evaluateMastery(policy, mastered, 'Unknown/Timezone')).toEqual(evaluate(mastered));
  });

  it('counts calendar days over the spring and fall daylight-saving changes', () => {
    const springBefore = Date.parse('2026-03-08T05:00:00Z');
    const springAfter = Date.parse('2026-03-09T04:00:00Z');
    expect(springAfter - springBefore).toBe(23 * 60 * 60 * 1000);
    expect(localDay(springBefore, 'America/New_York')).toBe('2026-03-08');
    expect(localDay(springAfter, 'America/New_York')).toBe('2026-03-09');
    expect(daysBetween(localDay(springBefore, 'America/New_York'), localDay(springAfter, 'America/New_York'))).toBe(1);
    const fallBefore = Date.parse('2026-11-01T04:00:00Z');
    const fallAfter = Date.parse('2026-11-02T05:00:00Z');
    expect(fallAfter - fallBefore).toBe(25 * 60 * 60 * 1000);
    expect(daysBetween(localDay(fallBefore, 'America/New_York'), localDay(fallAfter, 'America/New_York'))).toBe(1);
    expect(evaluate([
      receipt('spring-encode', 0, { kind: 'encode', createdAt: springBefore }),
      receipt('spring-review', 0, { createdAt: springAfter }),
    ], { min_delay_days: 1 }, 'America/New_York').state).toBe('mastered');
  });

  it.each([
    ['2026-11-10', '2026-11-13', 3],
    ['2026-11-13', '2026-11-10', -3],
    ['2026-11-10', '2026-11-10', 0],
    ['2028-02-28', '2028-03-01', 2],
    ['2026-12-31', '2027-01-01', 1],
  ] as const)('counts from %s to %s as %s days', (a, b, expected) => {
    expect(daysBetween(a, b)).toBe(expected);
  });
});
