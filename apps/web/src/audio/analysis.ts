// Listening, as plain arithmetic on samples (spec/10 §10.2, §10.4). Three detectors, each fed the
// microphone's samples a small block at a time:
//
//   - `OnsetDetector`: when a clap or a tap begins. It runs inside the AudioWorklet
//     (`input.worklet.ts`), on the audio thread, so its times are sample-exact.
//   - `PitchTracker`: the pitch of a single note, many times a second, with how clear it was
//     (`pitchy`). Gating by clarity and the median filter are applied when the answer is graded
//     (`@pace/core`, `audio/pitch.ts`), so the raw readings are what is stored.
//   - `SpeechActivity`: when someone is speaking and when they pause, by loudness.
//
// Nothing here touches the microphone or the network. The same classes run on real input and on
// synthesized input (`synth.ts`), which is how they are tested.
import { PitchDetector } from 'pitchy';
import { ONSET, OnsetDetector, rms } from './onset';

export { ONSET, OnsetDetector };

export const PITCH = {
  /** Samples looked at for one reading: about 43 ms at 48 kHz, enough for the lowest voice. */
  window: 2048,
  /** A new reading every this many samples: about 47 a second at 48 kHz. */
  hop: 1024,
  /** Quieter than this is silence, and gives no reading (decibels relative to full scale). */
  minDecibels: -45,
} as const;

export type Frame = [number, number, number];

/** Reads the pitch of what it is fed, several dozen times a second. Fed blocks of samples in order. */
export class PitchTracker {
  private readonly detector = PitchDetector.forFloat32Array(PITCH.window);
  private readonly buffer = new Float32Array(PITCH.window);
  private filled = 0;
  private sinceHop = 0;
  private samples = 0;
  /** Each reading: [ms from the first sample to the middle of the window, Hz, clarity 0 to 1]. */
  readonly frames: Frame[] = [];

  constructor(private readonly sampleRate: number) {
    this.detector.minVolumeDecibels = PITCH.minDecibels;
  }

  push(block: Float32Array): void {
    for (let i = 0; i < block.length; i++) {
      // A sliding window: the oldest sample leaves as the newest arrives.
      if (this.filled < PITCH.window) this.buffer[this.filled++] = block[i]!;
      else {
        this.buffer.copyWithin(0, 1);
        this.buffer[PITCH.window - 1] = block[i]!;
      }
      this.samples++;
      this.sinceHop++;
      if (this.filled === PITCH.window && this.sinceHop >= PITCH.hop) {
        this.sinceHop = 0;
        const [hz, clarity] = this.detector.findPitch(this.buffer, this.sampleRate);
        const middle = ((this.samples - PITCH.window / 2) / this.sampleRate) * 1000;
        this.frames.push([Math.round(middle * 10) / 10, Number.isFinite(hz) ? Math.round(hz * 100) / 100 : 0, Number.isFinite(clarity) ? Math.round(Math.max(0, Math.min(1, clarity)) * 1000) / 1000 : 0]);
      }
    }
  }

  /** True when the newest reading is one clear pitch: for the "I can hear a note" light. */
  get hearing(): boolean {
    const last = this.frames.at(-1);
    return !!last && last[2] >= 0.9 && last[1] > 0;
  }
}

export const SPEECH = {
  minLevel: 0.015,
  ratio: 3,
  /** A silence this long inside a phrase is a pause; shorter gaps are just the spaces between sounds. */
  pauseMs: 250,
} as const;

export interface Timing {
  duration_ms: number;
  speech_ms: number;
  pauses: { at_ms: number; ms: number }[];
}

/** Marks when there is speech and when there is silence, by loudness against the room. */
export class SpeechActivity {
  private samples = 0;
  private floor = 0;
  private blocks = 0;
  /** Stretches of sound: [start ms, end ms]. */
  private readonly spans: [number, number][] = [];

  constructor(private readonly sampleRate: number) {}

  push(block: Float32Array): void {
    const startMs = (this.samples / this.sampleRate) * 1000;
    this.samples += block.length;
    const endMs = (this.samples / this.sampleRate) * 1000;
    const level = rms(block);
    this.blocks++;
    if (startMs < ONSET.warmupMs) {
      this.floor += (level - this.floor) / this.blocks;
      return;
    }
    const speaking = level >= Math.max(SPEECH.minLevel, this.floor * SPEECH.ratio);
    if (!speaking) {
      this.floor += (level - this.floor) * 0.05;
      return;
    }
    const last = this.spans.at(-1);
    // Sound that follows sound within a few blocks is the same stretch.
    if (last && startMs - last[1] <= 40) last[1] = endMs;
    else this.spans.push([startMs, endMs]);
  }

  /** The phrase from its first sound to its last, with the silences inside it. Null when nothing was said. */
  timing(): Timing | null {
    const first = this.spans[0];
    const last = this.spans.at(-1);
    if (!first || !last) return null;
    const pauses: Timing['pauses'] = [];
    for (let i = 1; i < this.spans.length; i++) {
      const gap = this.spans[i]![0] - this.spans[i - 1]![1];
      if (gap >= SPEECH.pauseMs) pauses.push({ at_ms: Math.round(this.spans[i - 1]![1] - first[0]), ms: Math.round(gap) });
    }
    return { duration_ms: Math.round(last[1] - first[0]), speech_ms: Math.round(this.spans.reduce((sum, [a, b]) => sum + (b - a), 0)), pauses: pauses.slice(0, 40) };
  }
}

export interface AnalyserOptions {
  pitch?: boolean;
  /** `own`: find onsets here. `external`: they arrive from the worklet through `addOnset`. */
  onsets?: 'own' | 'external';
  speech?: boolean;
}

/** One take's worth of listening: whichever detectors the activity asked for, fed the same samples. */
export class InputAnalyser {
  private readonly pitch: PitchTracker | null;
  private readonly onset: OnsetDetector | null;
  private readonly speech: SpeechActivity | null;
  private samples = 0;
  readonly onsets: number[] = [];
  /** How loud the newest block was, 0 to 1: for a level meter. */
  level = 0;

  constructor(
    readonly sampleRate: number,
    opts: AnalyserOptions,
  ) {
    this.pitch = opts.pitch ? new PitchTracker(sampleRate) : null;
    this.onset = opts.onsets === 'own' ? new OnsetDetector(sampleRate) : null;
    this.speech = opts.speech ? new SpeechActivity(sampleRate) : null;
  }

  push(block: Float32Array): void {
    this.samples += block.length;
    this.level = rms(block);
    this.pitch?.push(block);
    this.speech?.push(block);
    const onset = this.onset?.push(block);
    if (onset !== null && onset !== undefined) this.onsets.push(onset);
  }

  addOnset(ms: number): void {
    this.onsets.push(ms);
  }

  get frames(): Frame[] {
    return this.pitch?.frames ?? [];
  }
  get hearing(): boolean {
    return this.pitch?.hearing ?? false;
  }
  get durationMs(): number {
    return (this.samples / this.sampleRate) * 1000;
  }
  timing(): Timing | null {
    return this.speech?.timing() ?? null;
  }
}

/** Feeds a whole signal through an analyser in the small blocks an AudioWorklet delivers. */
export function analyse(signal: Float32Array, sampleRate: number, opts: AnalyserOptions, blockSize = 128): InputAnalyser {
  const analyser = new InputAnalyser(sampleRate, opts);
  for (let at = 0; at < signal.length; at += blockSize) analyser.push(signal.subarray(at, Math.min(signal.length, at + blockSize)));
  return analyser;
}

// ---- Latency calibration (spec/10 §10.2) ----

export interface OffsetEstimate {
  /** The delay to take off every timing, in ms; null when it could not be measured. */
  offsetMs: number | null;
  /** How many of the clicks were matched. */
  matched: number;
  /** The spread of the matched delays (the middle half), in ms. A large spread means an unsteady measurement. */
  spreadMs: number | null;
  /** Why not, when it could not be measured. */
  problem: 'too_few' | 'unsteady' | null;
}

/**
 * From the moments clicks were played and the moments they were heard (or tapped), the usual delay
 * between the two. Each click is matched to the nearest answer within `windowMs`; the median is
 * the offset. Too few matches, or matches that disagree, give no offset rather than a wrong one.
 */
export function estimateOffset(clicksMs: readonly number[], heardMs: readonly number[], opts: { windowMs: number; minMatches: number; maxSpreadMs: number; earliestMs?: number }): OffsetEstimate {
  const used = new Set<number>();
  const delays: number[] = [];
  for (const click of clicksMs) {
    let best = -1;
    for (let i = 0; i < heardMs.length; i++) {
      const delay = heardMs[i]! - click;
      if (used.has(i) || delay < (opts.earliestMs ?? 0) || delay > opts.windowMs) continue;
      if (best === -1 || Math.abs(delay) < Math.abs(heardMs[best]! - click)) best = i;
    }
    if (best !== -1) {
      used.add(best);
      delays.push(heardMs[best]! - click);
    }
  }
  if (delays.length < opts.minMatches) return { offsetMs: null, matched: delays.length, spreadMs: null, problem: 'too_few' };
  const sorted = [...delays].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
  const spread = at(0.75) - at(0.25);
  const mid = sorted.length >> 1;
  const median = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  if (spread > opts.maxSpreadMs) return { offsetMs: null, matched: delays.length, spreadMs: Math.round(spread), problem: 'unsteady' };
  return { offsetMs: Math.round(median), matched: delays.length, spreadMs: Math.round(spread), problem: null };
}

/** How the two calibration tests are judged. */
export const CALIBRATION = {
  clicks: 8,
  bpm: 100,
  /** The speaker-to-microphone test: the click must be heard within this long, and the delays must agree closely. */
  mic: { windowMs: 450, minMatches: 5, maxSpreadMs: 25, earliestMs: 0 },
  /** The tap-along test: people tap a little before or after the click, so a wider, two-sided window. */
  tap: { windowMs: 300, minMatches: 6, maxSpreadMs: 70, earliestMs: -150 },
} as const;
