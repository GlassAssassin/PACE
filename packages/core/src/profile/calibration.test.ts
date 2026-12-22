import { describe, expect, it } from 'vitest';
import { FORMAT_ITEMS } from './intake';
import { basisStale, mergeBasis } from './analyze';
import { CALIBRATION_LEAN, calibrationLean, traitsFromIntake, withBehavior, type BehaviorEvidence } from './traits';

const initial = traitsFromIntake({
  goals: 'A trip.', drivers: ['trip'], goal_orientation: 'mixed', daily_minutes: 30, focus_minutes: 25, tone: 'encouraging',
  format_items: Object.fromEntries(FORMAT_ITEMS.map((i) => [i.id, 3])), structure: 'balanced', big_picture_first: true, momentum_lines: true, accommodations: [],
});
const evidence = (rated: number, bias: number, brier: number): BehaviorEvidence => ({ rated, bias, brier, encodedNodes: 0, firstTrySuccess: null, reviews: rated, unratedReviews: 0, usableReviews: 0, sittings: 0 });
const calibration = (rated: number, bias: number, brier: number) => withBehavior(initial, evidence(rated, bias, brier)).calibration;

describe('how sure against how they do', () => {
  it('says nothing about a lean until there are ten rated answers', () => {
    const t = calibration(9, 0.5, 0.27);
    expect(t.status).toBe('early_hint');
    expect(t.plain_language).toMatch(/^A few more answers/);
  });

  it('settles on "lines up" when the lean is within the margin', () => {
    expect(calibrationLean(evidence(10, 0.05, 0.25))).toBe('even');
    expect(calibrationLean(evidence(10, -CALIBRATION_LEAN.margin, 0.25))).toBe('even');
    const t = calibration(10, 0.05, 0.25);
    expect(t).toMatchObject({ status: 'settled', needs_evidence: false });
    expect(t.plain_language).toBe('How sure you feel lines up well with how you do.');
  });

  it('does not name a lean that ten noisy answers cannot tell from chance', () => {
    // A lean of 0.25 with answers that swing widely: the standard error is about 0.15.
    expect(calibrationLean(evidence(10, 0.25, 0.3))).toBe('unclear');
    const t = calibration(10, 0.25, 0.3);
    expect(t).toMatchObject({ status: 'early_hint', needs_evidence: true });
    expect(t.plain_language).not.toMatch(/surer than your results|know more than you think|lines up/);
    expect(t.plain_language).toMatch(/not clearly enough to say which/);
    // The same lean over many more answers is clear.
    expect(calibrationLean(evidence(60, -0.25, 0.3))).toBe('less_sure');
    expect(calibration(60, -0.25, 0.3)).toMatchObject({ status: 'settled' });
    expect(calibration(60, -0.25, 0.3).plain_language).toMatch(/^You tend to know more than you think/);
  });

  it('names a lean at ten answers when they agree with each other', () => {
    // Sure and wrong about half the time, consistently: little spread around a large lean.
    expect(calibrationLean(evidence(10, 0.5, 0.27))).toBe('surer');
    expect(calibration(10, 0.5, 0.27).plain_language).toMatch(/^You tend to be surer than your results/);
  });
});

describe('when the summary is written again', () => {
  it('is out of date when a trait has newly settled or a verdict has changed, and not when one stops being settled', () => {
    expect(basisStale('accommodations,motivation|', 'accommodations,motivation|')).toBe(false);
    expect(basisStale('accommodations,motivation|', 'accommodations,calibration,motivation|')).toBe(true);
    expect(basisStale('accommodations,calibration,motivation|', 'accommodations,motivation|')).toBe(false);
    expect(basisStale('accommodations|', 'accommodations|sequencing=rule_first')).toBe(true);
    expect(basisStale('accommodations|sequencing=rule_first', 'accommodations|sequencing=rule_first')).toBe(false);
  });

  it('remembers every trait a summary has been written with, so one that comes and goes costs one rewrite', () => {
    const first = mergeBasis(null, 'accommodations,calibration|');
    expect(first).toBe('accommodations,calibration|');
    // Calibration becomes unclear, then settles again: nothing new to write about.
    const later = mergeBasis(first, 'accommodations|');
    expect(later).toBe('accommodations,calibration|');
    expect(basisStale(later, 'accommodations,calibration|')).toBe(false);
  });
});
