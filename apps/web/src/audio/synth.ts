// Synthesized input: a tone, a line of notes, a click track, noise, a stretch of "speech". Plain
// numbers, the same on every machine. The detector tests feed these to the detectors, and the
// browser tests feed them through the same analysis the microphone's samples go through, because
// no test can depend on a real microphone.

export const SAMPLE_RATE = 48_000;

const hzOf = (midi: number): number => 440 * 2 ** ((midi - 69) / 12);
const samplesFor = (ms: number, rate: number): number => Math.max(0, Math.round((ms / 1000) * rate));

/** A deterministic stand-in for randomness, so noise is the same every run. */
function generator(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export interface SynthNote {
  midi: number;
  startMs: number;
  ms: number;
  /** 0 to 1. Defaults to 0.4. */
  level?: number;
  /** Cents sharp (+) or flat (−). */
  cents?: number;
}

/** Sung or played notes: a fundamental with two quieter overtones, each note fading in and out. */
export function synthNotes(notes: readonly SynthNote[], totalMs: number, rate = SAMPLE_RATE): Float32Array {
  const out = new Float32Array(samplesFor(totalMs, rate));
  for (const n of notes) {
    const f = hzOf(n.midi + (n.cents ?? 0) / 100);
    const [from, length] = [samplesFor(n.startMs, rate), samplesFor(n.ms, rate)];
    const fade = Math.min(samplesFor(15, rate), length >> 1);
    for (let i = 0; i < length && from + i < out.length; i++) {
      const t = i / rate;
      const edge = Math.min(1, i / Math.max(1, fade), (length - i) / Math.max(1, fade));
      out[from + i]! += (n.level ?? 0.4) * edge * (Math.sin(2 * Math.PI * f * t) + 0.35 * Math.sin(2 * Math.PI * 2 * f * t) + 0.15 * Math.sin(2 * Math.PI * 3 * f * t)) * 0.66;
    }
  }
  return out;
}

/** Claps or taps: a short burst of noise that dies away, at each time. */
export function synthClicks(timesMs: readonly number[], totalMs: number, opts: { level?: number; rate?: number } = {}): Float32Array {
  const rate = opts.rate ?? SAMPLE_RATE;
  const out = new Float32Array(samplesFor(totalMs, rate));
  const random = generator(7);
  const length = samplesFor(30, rate);
  for (const at of timesMs) {
    const from = samplesFor(at, rate);
    for (let i = 0; i < length && from + i < out.length; i++) {
      if (from + i < 0) continue;
      out[from + i]! += (opts.level ?? 0.6) * Math.exp(-i / (rate * 0.006)) * (random() * 2 - 1);
    }
  }
  return out;
}

/** A room that is never quiet: steady noise at one level. */
export function synthNoise(totalMs: number, level = 0.3, rate = SAMPLE_RATE): Float32Array {
  const out = new Float32Array(samplesFor(totalMs, rate));
  const random = generator(99);
  for (let i = 0; i < out.length; i++) out[i] = level * (random() * 2 - 1);
  return out;
}

/** Something speech-shaped for the pause detector: stretches of wavering tone with silence between. */
export function synthSpeech(spansMs: readonly [number, number][], totalMs: number, rate = SAMPLE_RATE): Float32Array {
  const out = new Float32Array(samplesFor(totalMs, rate));
  for (const [start, end] of spansMs) {
    for (let i = samplesFor(start, rate); i < samplesFor(end, rate) && i < out.length; i++) {
      const t = i / rate;
      out[i] = 0.3 * Math.sin(2 * Math.PI * (150 + 30 * Math.sin(2 * Math.PI * 3 * t)) * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 5 * t));
    }
  }
  return out;
}

/** Adds signals together, sample by sample. */
export function mix(...signals: Float32Array[]): Float32Array {
  const out = new Float32Array(Math.max(0, ...signals.map((s) => s.length)));
  for (const s of signals) for (let i = 0; i < s.length; i++) out[i]! += s[i]!;
  return out;
}
