// Stand-in evidence for tests and the scripted learner: what a device would report for someone who
// performs a sound-input exercise as written, or misses it. Nothing here listens to anything. The
// real detectors live in the browser (`apps/web/src/audio/`) and are tested there on synthesized sound.
import { midiToHz } from './pitch';
import { beatMs, beatsOf, midiOf, rhythmOnsets, type AudioExercise, type AudioResponse } from './schema';

type Frame = [number, number, number];

/** Pitch readings for one held note: every 20 ms, clear, at the note's frequency. */
export function heldFrames(midi: number, startMs: number, lengthMs: number, clarity = 0.97): Frame[] {
  const frames: Frame[] = [];
  for (let t = startMs; t < startMs + lengthMs; t += 20) frames.push([t, midiToHz(midi), clarity]);
  return frames;
}

/** Readings of noise: unclear, and all over the place. Deterministic, so a test gives the same result twice. */
export function noiseFrames(lengthMs: number): Frame[] {
  const frames: Frame[] = [];
  let seed = 12345;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let t = 0; t < lengthMs; t += 20) frames.push([t, 80 + next() * 900, 0.2 + next() * 0.5]);
  return frames;
}

export interface FakeOptions {
  /** A miss that can be trusted: the wrong note, beats left out, other words. */
  wrong?: boolean;
  /** How late everything arrives, as on a device with this much delay. */
  delayMs?: number;
  /** The delay the device is said to have measured; null for a device that never ran the sound check. */
  latencyMs?: number | null;
}

/** What a device would report for a learner who performs the exercise as written. */
export function fakeAudioResponse(e: AudioExercise, opts: FakeOptions = {}): AudioResponse {
  const delay = opts.delayMs ?? 0;
  const latency = opts.latencyMs === undefined ? delay : opts.latencyMs;
  const off = opts.wrong ? 3 : 0;
  switch (e.type) {
    case 'sing_pitch': {
      const frames = e.answer.notes.flatMap((n, i) => heldFrames(midiOf(n) + off, i * 900, 700));
      return { type: 'sing_pitch', frames, duration_ms: e.answer.notes.length * 900 };
    }
    case 'rhythm_tap': {
      const onsets = rhythmOnsets(e.answer.pattern, e.answer.tempo).map((t) => t + delay);
      return { type: 'rhythm_tap', onsets_ms: opts.wrong ? onsets.slice(0, 1) : onsets, input: 'tap', latency_ms: latency };
    }
    case 'play_along_mic': {
      let at = 0;
      const frames: Frame[] = [];
      for (const n of e.answer.notes) {
        const length = beatsOf(n.duration) * beatMs(e.answer.tempo);
        if (n.pitch) frames.push(...heldFrames(midiOf(n.pitch) + off, at + delay, length - 60));
        at += length;
      }
      return { type: 'play_along_mic', frames, latency_ms: latency };
    }
    case 'play_along_midi': {
      let at = 0;
      const events: { t_ms: number; midi: number; velocity: number }[] = [];
      for (const [i, event] of e.answer.events.entries()) {
        const base = e.answer.dynamics === 'soft' ? 40 : e.answer.dynamics === 'loud' ? 100 : 70;
        for (const n of event.notes) events.push({ t_ms: at + delay, midi: midiOf(n) + off, velocity: base + (i % 3) });
        at += beatsOf(event.duration) * beatMs(e.answer.tempo);
      }
      return { type: 'play_along_midi', events, source: 'device', latency_ms: latency };
    }
    case 'speak_phrase':
      return { type: 'speak_phrase', transcript: opts.wrong ? 'something else entirely' : e.answer.phrase, engine: 'fake', misheard: false, timing: { duration_ms: 1800, speech_ms: 1500, pauses: [] } };
    case 'dictation':
      return { type: 'dictation', text: opts.wrong ? 'something else entirely' : e.answer.text, plays: 1 };
  }
}
