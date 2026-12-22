// The detectors on synthesized sound (spec/14 §14.7 can't be met here: no microphone is attached).
// A known pitch must be read as that pitch, a known rhythm as those times, and noise as nothing at
// all. The readings are then graded by the same code the server uses, so each test runs the whole
// path from samples to a grade.
import { describe, expect, it } from 'vitest';
import { judgeAudio } from '../../../../packages/core/src/audio/grade';
import { hzToMidi, readPitch } from '../../../../packages/core/src/audio/pitch';
import { rhythmOnsets, type AudioExercise } from '../../../../packages/core/src/audio/schema';
import { analyse, CALIBRATION, estimateOffset, OnsetDetector, PitchTracker } from './analysis';
import { mix, SAMPLE_RATE, synthClicks, synthNoise, synthNotes, synthSpeech } from './synth';

const shared = { node_id: 'n1', difficulty: 3, prompt_md: 'Do it.', assets: [], accept: [], rubric: [], hints: [], explanation_md: '', distractor_feedback: [], misconception_tags: [], solicit_explanation: false, sources: [], est_minutes: 1, alternative_id: null };
const sing: Extract<AudioExercise, { type: 'sing_pitch' }> = { ...shared, id: 'e1', type: 'sing_pitch', reference: true, answer: { notes: ['A3'], tolerance_cents: 50, any_octave: true } };
const rhythm: Extract<AudioExercise, { type: 'rhythm_tap' }> = { ...shared, id: 'e2', type: 'rhythm_tap', answer: { pattern: ['q', 'q', 'e', 'e', 'q'], tempo: 90, tolerance_ms: 90, count_in_beats: 4 } };
const line: Extract<AudioExercise, { type: 'play_along_mic' }> = {
  ...shared,
  id: 'e3',
  type: 'play_along_mic',
  answer: { notes: [{ pitch: 'C4', duration: 'q' }, { pitch: 'D4', duration: 'q' }, { pitch: 'E4', duration: 'q' }, { pitch: 'C4', duration: 'q' }], tempo: 72, tolerance_ms: 120, tolerance_cents: 60, any_octave: true, count_in_beats: 4 },
};

describe('the pitch tracker', () => {
  it('reads a known pitch to within a few cents, with high clarity', () => {
    for (const midi of [45, 57, 60, 69, 76]) {
      const a = analyse(synthNotes([{ midi, startMs: 100, ms: 900 }], 1200), SAMPLE_RATE, { pitch: true });
      const clear = a.frames.filter(([, , clarity]) => clarity >= 0.9);
      expect(clear.length, `note ${midi}`).toBeGreaterThan(20);
      for (const [, hz] of clear.slice(2, -2)) expect(Math.abs(hzToMidi(hz) - midi) * 100, `note ${midi}`).toBeLessThan(8);
    }
  });

  it('hears a note that is 30 cents flat as 30 cents flat', () => {
    const a = analyse(synthNotes([{ midi: 57, startMs: 0, ms: 1000, cents: -30 }], 1000), SAMPLE_RATE, { pitch: true });
    const note = readPitch(a.frames.map(([t, hz, clarity]) => ({ t, hz, clarity }))).notes[0]!;
    expect((note.midi - 57) * 100).toBeGreaterThan(-36);
    expect((note.midi - 57) * 100).toBeLessThan(-24);
  });

  it('gives no clear reading for noise or for silence', () => {
    const noise = analyse(synthNoise(1500), SAMPLE_RATE, { pitch: true });
    expect(noise.frames.length).toBeGreaterThan(40);
    expect(noise.frames.filter(([, , clarity]) => clarity >= 0.9)).toEqual([]);
    const silence = analyse(new Float32Array(SAMPLE_RATE), SAMPLE_RATE, { pitch: true });
    expect(silence.frames.every(([, hz, clarity]) => hz === 0 && clarity === 0)).toBe(true);
  });

  it('stamps each reading with the middle of what it looked at', () => {
    const tracker = new PitchTracker(SAMPLE_RATE);
    tracker.push(synthNotes([{ midi: 60, startMs: 0, ms: 500 }], 500));
    expect(tracker.frames[0]![0]).toBeCloseTo((1024 / SAMPLE_RATE) * 1000, 0);
    expect(tracker.frames[1]![0] - tracker.frames[0]![0]).toBeCloseTo((1024 / SAMPLE_RATE) * 1000, 0);
    expect(tracker.hearing).toBe(true);
  });
});

describe('singing, from samples to a grade', () => {
  const take = (signal: Float32Array) => {
    const a = analyse(signal, SAMPLE_RATE, { pitch: true });
    return judgeAudio(sing, { type: 'sing_pitch', frames: a.frames, duration_ms: a.durationMs });
  };

  it('passes the right note in any octave, a little sharp or flat', () => {
    expect(take(synthNotes([{ midi: 57, startMs: 200, ms: 1200 }], 1600)).grade).toBe('recalled');
    expect(take(synthNotes([{ midi: 69, startMs: 200, ms: 1200, cents: 25 }], 1600)).grade).toBe('recalled');
    expect(take(synthNotes([{ midi: 45, startMs: 200, ms: 1200, cents: -30 }], 1600)).grade).toBe('recalled');
  });

  it('marks a note a whole tone off as a miss', () => {
    expect(take(synthNotes([{ midi: 59, startMs: 200, ms: 1200 }], 1600)).grade).toBe('lapsed');
  });

  it('still hears the note through a quiet room', () => {
    expect(take(mix(synthNotes([{ midi: 57, startMs: 200, ms: 1200 }], 1600), synthNoise(1600, 0.01))).grade).toBe('recalled');
  });

  it('comes back ungradable, with a reason and a fix, for noise alone, for silence and for a note lost in noise', () => {
    for (const signal of [synthNoise(2000), new Float32Array(SAMPLE_RATE * 2), mix(synthNotes([{ midi: 57, startMs: 200, ms: 1200, level: 0.05 }], 1600), synthNoise(1600, 0.4))]) {
      const j = take(signal);
      expect(j.grade).toBe('ungradable');
      expect(j.ungradableReason).toContain('No clear single note could be heard.');
      expect(j.ungradableReason).toContain('closer to the microphone');
    }
  });
});

describe('the onset detector', () => {
  it('finds each clap to within a few milliseconds', () => {
    const times = [300, 800, 1133, 1466, 2100];
    const a = analyse(synthClicks(times, 2600), SAMPLE_RATE, { onsets: 'own' });
    expect(a.onsets).toHaveLength(times.length);
    a.onsets.forEach((t, i) => expect(Math.abs(t - times[i]!)).toBeLessThan(4));
  });

  it('does not count one clap twice, and finds claps over a steady hum', () => {
    const times = [400, 900, 1400];
    const hum = synthNotes([{ midi: 36, startMs: 0, ms: 2000, level: 0.02 }], 2000);
    expect(analyse(mix(synthClicks(times, 2000), hum), SAMPLE_RATE, { onsets: 'own' }).onsets).toHaveLength(3);
  });

  it('hears nothing in steady noise, in silence, or in a hum', () => {
    expect(analyse(synthNoise(2000), SAMPLE_RATE, { onsets: 'own' }).onsets).toEqual([]);
    expect(analyse(new Float32Array(SAMPLE_RATE * 2), SAMPLE_RATE, { onsets: 'own' }).onsets).toEqual([]);
    expect(analyse(synthNotes([{ midi: 48, startMs: 0, ms: 2000, level: 0.3 }], 2000), SAMPLE_RATE, { onsets: 'own' }).onsets).toEqual([]);
  });

  it('reports no onset while it is still measuring the room', () => {
    const d = new OnsetDetector(SAMPLE_RATE);
    const signal = synthClicks([10], 400);
    const found: number[] = [];
    for (let at = 0; at < signal.length; at += 128) {
      const onset = d.push(signal.subarray(at, at + 128));
      if (onset !== null) found.push(onset);
    }
    expect(found).toEqual([]);
  });
});

describe('a clapped rhythm, from samples to a grade', () => {
  const lead = 500;
  const expected = rhythmOnsets(rhythm.answer.pattern, rhythm.answer.tempo);
  /** Claps at the expected times, heard `delay` ms late, graded as a device that measured `latency`. */
  const take = (delay: number, latency: number | null, times = expected) => {
    const a = analyse(synthClicks(times.map((t) => lead + t + delay), lead + 3600), SAMPLE_RATE, { onsets: 'own' });
    return judgeAudio(rhythm, { type: 'rhythm_tap', onsets_ms: a.onsets.map((t) => t - lead), input: 'mic', latency_ms: latency });
  };

  it('passes a known rhythm with no delay, and with a delay that was measured and taken off', () => {
    expect(take(0, 0).grade).toBe('recalled');
    expect(take(130, 130).grade).toBe('recalled');
    expect(take(220, 220).grade).toBe('recalled');
  });

  it('does not blame the learner for a delay that was not taken off', () => {
    const j = take(130, 0);
    expect(j.grade).toBe('ungradable');
    expect(j.ungradableReason).toMatch(/13\d ms late/);
    expect(take(130, null).ungradableReason).toContain('has not been measured');
  });

  it('marks a rhythm with beats missing or badly out of time as partly right or a miss', () => {
    expect(take(0, 0, expected.slice(0, 4)).grade).toBe('partial');
    expect(take(0, 0, [expected[0]!, expected[1]! + 250, expected[2]! - 200]).grade).toBe('lapsed');
  });

  it('comes back ungradable for noise alone: nothing was heard that could be judged', () => {
    const a = analyse(synthNoise(4000), SAMPLE_RATE, { onsets: 'own' });
    const j = judgeAudio(rhythm, { type: 'rhythm_tap', onsets_ms: a.onsets, input: 'mic', latency_ms: 40 });
    expect(j.grade).toBe('ungradable');
    expect(j.ungradableReason).toContain('No claps or taps were heard.');
  });
});

describe('play-along on a microphone, from samples to a grade', () => {
  const beat = 60_000 / line.answer.tempo;
  const notes = (midis: number[], delay = 0) => midis.map((midi, i) => ({ midi, startMs: 400 + i * beat + delay, ms: beat - 80 }));
  const take = (signal: Float32Array, latency: number | null) => {
    const a = analyse(signal, SAMPLE_RATE, { pitch: true });
    return judgeAudio(line, { type: 'play_along_mic', frames: a.frames.map(([t, hz, clarity]) => [t - 400, hz, clarity]), latency_ms: latency });
  };

  it('passes the right notes on the beat, with the measured delay taken off', () => {
    expect(take(synthNotes(notes([60, 62, 64, 60]), 400 + 4 * beat + 200), 0).grade).toBe('recalled');
    expect(take(synthNotes(notes([60, 62, 64, 60], 140), 400 + 4 * beat + 400), 140).grade).toBe('recalled');
  });

  it('marks wrong notes as wrong, and noise as not measured', () => {
    expect(take(synthNotes(notes([60, 62, 65, 67]), 400 + 4 * beat + 200), 0).grade).not.toBe('recalled');
    expect(take(synthNoise(4000), 0).grade).toBe('ungradable');
  });
});

describe('speech activity', () => {
  it('finds the phrase, its length and the pauses inside it', () => {
    const a = analyse(synthSpeech([[200, 900], [1000, 1500], [2600, 3200]], 3600), SAMPLE_RATE, { speech: true });
    const t = a.timing()!;
    expect(Math.abs(t.duration_ms - 3000)).toBeLessThan(60);
    expect(Math.abs(t.speech_ms - 1800)).toBeLessThan(120);
    // The 100 ms gap is not a pause; the 1.1 s one is.
    expect(t.pauses).toHaveLength(1);
    expect(Math.abs(t.pauses[0]!.ms - 1100)).toBeLessThan(60);
  });

  it('reports nothing for silence', () => {
    expect(analyse(new Float32Array(SAMPLE_RATE), SAMPLE_RATE, { speech: true }).timing()).toBeNull();
  });
});

describe('latency calibration', () => {
  const clicks = Array.from({ length: CALIBRATION.clicks }, (_, i) => i * 600);

  it('measures the speaker-to-microphone delay from a click track heard late', () => {
    for (const delay of [35, 92, 180]) {
      const heard = analyse(synthClicks(clicks.map((t) => 300 + t + delay), 6000), SAMPLE_RATE, { onsets: 'own' }).onsets.map((t) => t - 300);
      const estimate = estimateOffset(clicks, heard, CALIBRATION.mic);
      expect(estimate.problem).toBeNull();
      expect(Math.abs(estimate.offsetMs! - delay)).toBeLessThanOrEqual(4);
      expect(estimate.matched).toBe(CALIBRATION.clicks);
    }
  });

  it('gives no offset when too few clicks were heard: headphones, or the volume down', () => {
    expect(estimateOffset(clicks, [90, 690], CALIBRATION.mic)).toMatchObject({ offsetMs: null, problem: 'too_few', matched: 2 });
    expect(estimateOffset(clicks, [], CALIBRATION.mic)).toMatchObject({ offsetMs: null, problem: 'too_few' });
  });

  it('gives no offset when the delays disagree', () => {
    const heard = clicks.map((t, i) => t + (i % 2 ? 40 : 160));
    expect(estimateOffset(clicks, heard, CALIBRATION.mic)).toMatchObject({ offsetMs: null, problem: 'unsteady' });
  });

  it('takes the middle of a learner’s taps, which fall a little either side of the click', () => {
    const taps = clicks.map((t, i) => t + 40 + [-25, 10, 0, 30, -10, 5, 20, -15][i]!);
    const estimate = estimateOffset(clicks, taps, CALIBRATION.tap);
    expect(estimate.problem).toBeNull();
    expect(Math.abs(estimate.offsetMs! - 42)).toBeLessThanOrEqual(8);
    // Taps before the click count too: people anticipate.
    expect(estimateOffset(clicks, clicks.map((t) => t - 30), CALIBRATION.tap).offsetMs).toBe(-30);
  });
});
