// Sound out (spec/10 §10.1). Three rules:
//   1. Nothing sounds, and no audio code is even loaded, until the learner presses Play.
//   2. Everything is scheduled on the audio clock through Tone.js's Transport, never with a timer.
//   3. Nothing is fetched. The instrument is a smplr sampler whose samples are worked out here, in
//      the browser, as plain numbers: no sound files, no CDN, no download.
import type { SoundView } from '@pace/core';
import { lengthOf, scheduleOf, type ScheduledNote } from './schedule';

/** One press of Play: what was handed to the audio clock. Tests read this instead of listening. */
export interface PlayRecord {
  tempo: number;
  notes: ScheduledNote[];
  /** False when the browser would not start audio; the notes are still recorded. */
  audible: boolean;
}

declare global {
  interface Window {
    __paceAudio?: { plays: PlayRecord[] };
  }
}

interface Engine {
  start(): Promise<void>;
  schedule(notes: ScheduledNote[], length: number, onEnd: () => void): void;
  stop(): void;
}

/** A sample every four semitones from C2 to C7; smplr shifts the nearest one for the notes between. */
const SAMPLED = Array.from({ length: 16 }, (_, i) => 36 + i * 4);
const SAMPLE_SECONDS = 2.6;

/**
 * A plucked, piano-like tone as numbers: a few partials that die away, the higher ones faster,
 * with a short soft attack. Plain arithmetic, so it is the same on every machine.
 */
function tone(context: BaseAudioContext, midi: number): AudioBuffer {
  const rate = context.sampleRate;
  const length = Math.floor(rate * SAMPLE_SECONDS);
  const buffer = context.createBuffer(1, length, rate);
  const data = buffer.getChannelData(0);
  const f0 = 440 * 2 ** ((midi - 69) / 12);
  const partials = [1, 0.5, 0.28, 0.16, 0.09, 0.05].map((gain, i) => ({ gain, freq: f0 * (i + 1) * Math.sqrt(1 + 0.0004 * (i + 1) ** 2), decay: 1.1 + 0.9 * i + f0 / 500 })).filter((p) => p.freq < rate / 2.2);
  const total = partials.reduce((sum, p) => sum + p.gain, 0);
  for (let n = 0; n < length; n++) {
    const t = n / rate;
    let v = 0;
    for (const p of partials) v += p.gain * Math.exp(-p.decay * t) * Math.sin(2 * Math.PI * p.freq * t);
    // 6 ms in, and a fade over the last 80 ms so the sample never ends on a click.
    data[n] = (v / total) * Math.min(1, t / 0.006) * Math.min(1, (SAMPLE_SECONDS - t) / 0.08) * 0.8;
  }
  return buffer;
}

const within = <T,>(promise: Promise<T>, ms: number): Promise<T> =>
  // A guard on starting audio, not a way of timing notes: some browsers never answer when they have no sound device.
  Promise.race([promise, new Promise<T>((_, reject) => window.setTimeout(() => reject(new Error('Audio did not start.')), ms))]);

async function load(): Promise<Engine> {
  const [Tone, { Sampler }] = await Promise.all([import('tone'), import('smplr')]);
  const context = new AudioContext({ latencyHint: 'interactive' });
  // Tone wakes its scheduler from a Web Worker made from a blob, which the app's Content-Security-
  // Policy does not allow. Its other wake-up is a plain timer. Either way the timer only wakes the
  // scheduler: each note is still placed on the audio clock, a little ahead of time.
  Tone.setContext(new Tone.Context({ context, clockSource: 'timeout' }));
  const buffers: Record<number, AudioBuffer> = {};
  for (const midi of SAMPLED) buffers[midi] = tone(context, midi);
  const piano = Sampler(context, { buffers, volume: 100 });
  await within(piano.ready, 4000);
  const transport = Tone.getTransport();
  return {
    start: () => within(Tone.start(), 2500),
    schedule(notes, length, onEnd) {
      transport.stop();
      transport.cancel();
      piano.stop();
      // Each callback is given its moment on the audio clock, and the note is started at exactly that moment.
      for (const n of notes) transport.schedule((time) => piano.start({ note: n.midi, time, duration: n.duration, velocity: 92 }), n.time);
      transport.schedule(() => {
        transport.stop();
        transport.cancel();
        onEnd();
      }, length + 0.4);
      transport.start('+0.06');
    },
    stop() {
      transport.stop();
      transport.cancel();
      piano.stop();
    },
  };
}

let engine: Promise<Engine> | null = null;
let stopCurrent: (() => void) | null = null;

/** Stops whatever is playing. */
export function stopSound(): void {
  stopCurrent?.();
  stopCurrent = null;
}

/**
 * Plays a sound now, because the learner asked. Resolves once playback has been scheduled, with
 * whether anything can be heard. `onEnd` runs when it finishes or is stopped.
 */
export async function playSound(sound: SoundView, onEnd: () => void): Promise<{ audible: boolean }> {
  stopSound();
  const notes = scheduleOf(sound);
  const length = lengthOf(sound);
  const record: PlayRecord = { tempo: sound.tempo, notes, audible: false };
  (window.__paceAudio ??= { plays: [] }).plays.push(record);
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    if (stopCurrent === stop) stopCurrent = null;
    onEnd();
  };
  let stop = end;
  stopCurrent = stop;
  try {
    const e = await (engine ??= load());
    await e.start();
    if (ended) return { audible: false };
    stop = () => {
      e.stop();
      end();
    };
    stopCurrent = stop;
    e.schedule(notes, length, end);
    record.audible = true;
  } catch {
    // No sound on this device. The button still runs its course, so the page says what happened.
    engine = null;
    const timer = window.setTimeout(end, Math.min(length, 4) * 1000);
    stop = () => {
      window.clearTimeout(timer);
      end();
    };
    stopCurrent = stop;
  }
  return { audible: record.audible };
}
