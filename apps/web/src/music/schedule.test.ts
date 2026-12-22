import { describe, expect, it } from 'vitest';
import { lengthOf, scheduleOf } from './schedule';

describe('what is handed to the audio clock', () => {
  it('turns beats into seconds at the tempo given', () => {
    const sound = { tempo: 80, events: [{ at: 0, beats: 2, midi: [60] }, { at: 2, beats: 2, midi: [64] }] };
    expect(scheduleOf(sound)).toEqual([
      { time: 0, duration: 1.5, midi: 60 },
      { time: 1.5, duration: 1.5, midi: 64 },
    ]);
    expect(lengthOf(sound)).toBe(3);
    expect(scheduleOf({ ...sound, tempo: 120 }).map((n) => n.time)).toEqual([0, 1]);
  });

  it('starts every note of a chord together, and schedules nothing for a rest', () => {
    const sound = { tempo: 60, events: [{ at: 0, beats: 1, midi: [60, 64, 67] }, { at: 1, beats: 1, midi: [] }, { at: 2, beats: 0.5, midi: [72] }] };
    expect(scheduleOf(sound)).toEqual([
      { time: 0, duration: 1, midi: 60 },
      { time: 0, duration: 1, midi: 64 },
      { time: 0, duration: 1, midi: 67 },
      { time: 2, duration: 0.5, midi: 72 },
    ]);
    // A rest at the end still counts toward the length.
    expect(lengthOf({ tempo: 60, events: [{ at: 0, beats: 1, midi: [60] }, { at: 1, beats: 2, midi: [] }] })).toBe(3);
  });

  it('gives nothing for silence', () => {
    expect(scheduleOf({ tempo: 90, events: [] })).toEqual([]);
    expect(lengthOf({ tempo: 90, events: [] })).toBe(0);
  });
});
