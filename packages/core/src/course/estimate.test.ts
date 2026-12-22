import { describe, expect, it } from 'vitest';
import { estimateCourse, isCalendarDate } from './estimate';

const levels = [
  { levelKey: 'L1', order: 0, estHours: 6 },
  { levelKey: 'L2', order: 1, estHours: 8 },
  { levelKey: 'L3', order: 2, estHours: 10 },
];

describe('estimateCourse', () => {
  it('adds up the hours from the starting level and turns them into weeks', () => {
    const e = estimateCourse(levels, 'L1', { weeklyMinutes: 120, deadline: null, today: '2026-11-11' });
    expect(e).toMatchObject({ hours: 24, weeks: 12, finishDate: '2027-02-03', deadline: null, fitsDeadline: null });
  });

  it('leaves out levels before the starting level', () => {
    expect(estimateCourse(levels, 'L2', { weeklyMinutes: 120, deadline: null, today: '2026-11-11' }).hours).toBe(18);
  });

  it('falls back to the first level when the starting level is unknown', () => {
    expect(estimateCourse(levels, 'L9', { weeklyMinutes: 120, deadline: null, today: '2026-11-11' }).hours).toBe(24);
  });

  it('says whether the deadline is realistic and how much fits before it', () => {
    const fits = estimateCourse(levels, 'L1', { weeklyMinutes: 120, deadline: '2027-03-01', today: '2026-11-11' });
    expect(fits.fitsDeadline).toBe(true);
    expect(fits.hoursBeforeDeadline).toBeNull();
    const tight = estimateCourse(levels, 'L1', { weeklyMinutes: 120, deadline: '2026-12-09', today: '2026-11-11' });
    expect(tight.fitsDeadline).toBe(false);
    expect(tight.hoursBeforeDeadline).toBe(8);
  });

  it('crosses month and year ends correctly', () => {
    expect(estimateCourse([{ levelKey: 'L1', order: 0, estHours: 1 }], 'L1', { weeklyMinutes: 60, deadline: null, today: '2026-12-28' }).finishDate).toBe('2027-01-04');
  });
});

describe('isCalendarDate', () => {
  it('accepts real dates only', () => {
    expect(isCalendarDate('2027-02-28')).toBe(true);
    expect(isCalendarDate('2027-02-30')).toBe(false);
    expect(isCalendarDate('next week')).toBe(false);
    expect(isCalendarDate('2027-2-3')).toBe(false);
  });
});
