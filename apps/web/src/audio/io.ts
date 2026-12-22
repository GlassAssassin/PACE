// Sound in, and the clock it is measured against (spec/10 §10.2 to §10.4). Rules:
//   1. Nothing listens until the learner presses a button, and it stops when the take ends. The
//      microphone's samples are analyzed in this page and thrown away; only the readings (pitches,
//      onset times, a transcript) are kept, and they go only to the app's own server.
//   2. Permissions are asked for at that moment, never on page load.
//   3. Music is heard with echo cancellation, noise suppression and automatic gain off; speech with them on.
//   4. The count-in and the microphone share one audio clock, so a clap can be placed against a beat.
//   5. Speech goes to an online recognizer only where the learner turned that on for this device.
//
// Tests cannot use a real microphone, keyboard or voice. `window.__paceFakeInput` stands in for
// them: synthesized sound goes through the same analysis as the microphone's, and scripted MIDI
// notes and a transcript arrive where a device's would. Nothing sets it in ordinary use.
import type { DeviceCapabilities, MidiNote, SttEngineId, VoiceInfo } from '@pace/core/audio';
import { analyse, InputAnalyser, type AnalyserOptions, type Frame, type Timing } from './analysis';
import type { InputMessage } from './input.worklet';
import workletUrl from './input.worklet.ts?worker&url';
import { mix, SAMPLE_RATE, synthClicks, synthNoise, synthNotes, synthSpeech, type SynthNote } from './synth';

// ---- The test stand-in ----

export interface FakeInput {
  /** Count-ins and takes run this many times faster than real time. */
  speed?: number;
  /** Laid over what was detected: a microphone that is there, a keyboard, voices. */
  capabilities?: Partial<DeviceCapabilities>;
  /** What the fake device's real delays are: sound arrives this late. The calibration has to find them. */
  delays?: { mic_ms?: number; tap_ms?: number };
  /** What the microphone hears on the next take. Times are from the first beat, or from the start of an untimed take. */
  mic?: { kind: 'notes'; notes: SynthNote[] } | { kind: 'clicks'; times_ms: number[] } | { kind: 'noise' } | { kind: 'silence' };
  /** When the learner taps, in ms from the first beat. */
  taps_ms?: number[];
  midi?: { inputs: string[]; events: MidiNote[] };
  speech?: { transcript: string; spans?: [number, number][] };
  voices?: VoiceInfo[];
}

declare global {
  interface Window {
    __paceFakeInput?: FakeInput;
    /** What the app asked a voice to say. Tests read this instead of listening. */
    __paceSpeech?: { spoken: { text: string; lang: string; voice: string; local: boolean }[] };
    /** Each count-in that was scheduled. Tests read this instead of listening. */
    __paceCounts?: { bpm: number; beats: number; clicks: number; audible: boolean }[];
  }
}

export const fakeInput = (): FakeInput | null => (typeof window === 'undefined' ? null : (window.__paceFakeInput ?? null));
const speed = (): number => Math.max(1, fakeInput()?.speed ?? 1);
export const wait = (ms: number): Promise<void> => new Promise((resolve) => window.setTimeout(resolve, ms / speed()));

// ---- One audio clock ----

let context: AudioContext | null = null;

/** The page's audio context, started on a press. Null when the device has no working sound. */
export async function audioClock(): Promise<AudioContext | null> {
  try {
    context ??= new AudioContext({ latencyHint: 'interactive' });
    if (context.state !== 'running') await Promise.race([context.resume(), new Promise((resolve) => window.setTimeout(resolve, 1500))]);
    return context.state === 'running' ? context : null;
  } catch {
    return null;
  }
}

/** What the browser says its sound output delay is, in ms. Shown, never trusted: it under-reports. */
export const reportedOutputMs = (): number | null => (context ? Math.round(((context.outputLatency ?? 0) + (context.baseLatency ?? 0)) * 1000) : null);

export interface Count {
  /** The first beat, in ms of page time: taps and MIDI notes are measured from it. */
  zeroPerf: number;
  /** The first beat on the audio clock, in seconds; null in a test, where there is no audio clock. */
  zeroClock: number | null;
  /** False when no sound could start: the count is then shown, not heard. */
  audible: boolean;
  beatMs: number;
  stop(): void;
}

/**
 * Starts a metronome: `countIn` beats before the first beat, then `beats` more. Every click is
 * placed on the audio clock ahead of time; no timer decides when a click sounds.
 */
export async function startCount(opts: { bpm: number; countIn: number; beats: number; quietAfterCountIn?: boolean }): Promise<Count> {
  const beatMs = 60_000 / opts.bpm;
  const record = (clicks: number, audible: boolean) => (window.__paceCounts ??= []).push({ bpm: opts.bpm, beats: opts.beats, clicks, audible });
  const total = opts.countIn + (opts.quietAfterCountIn ? 0 : opts.beats);
  const ctx = fakeInput() ? null : await audioClock();
  if (!ctx) {
    record(total, false);
    return { zeroPerf: performance.now() + (opts.countIn * beatMs) / speed() + 60, zeroClock: null, audible: false, beatMs: beatMs / speed(), stop: () => undefined };
  }
  const first = ctx.currentTime + 0.12;
  const out = ctx.createGain();
  out.gain.value = 0.5;
  out.connect(ctx.destination);
  for (let i = 0; i < total; i++) {
    const at = first + (i * beatMs) / 1000;
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    // The first beat of each group of four is a little higher, so the count can be followed by ear.
    osc.frequency.value = i % 4 === 0 ? 1320 : 990;
    env.gain.setValueAtTime(0.0001, at);
    env.gain.exponentialRampToValueAtTime(1, at + 0.002);
    env.gain.exponentialRampToValueAtTime(0.0001, at + 0.05);
    osc.connect(env).connect(out);
    osc.start(at);
    osc.stop(at + 0.06);
  }
  record(total, true);
  const zeroClock = first + (opts.countIn * beatMs) / 1000;
  return { zeroPerf: performance.now() + (zeroClock - ctx.currentTime) * 1000, zeroClock, audible: true, beatMs, stop: () => out.disconnect() };
}

// ---- The microphone ----

export interface Take {
  frames: Frame[];
  onsets_ms: number[];
  timing: Timing | null;
  duration_ms: number;
}

export interface Listening {
  /** For a level meter and the "I can hear a note" light. */
  live(): { level: number; hearing: boolean };
  /** Sets the moment times are counted from: the first beat. Without it, they count from the start of the take. */
  setZero(count: Count): void;
  stop(): Promise<Take>;
}

export class MicError extends Error {
  constructor(readonly kind: 'denied' | 'absent' | 'unsupported') {
    super(kind);
  }
}

const LEAD_MS = 400;

/** What the fake microphone hears, as samples, with `LEAD_MS` of quiet before the first beat. */
function fakeSignal(fake: FakeInput, lengthMs: number): Float32Array {
  const delay = fake.delays?.mic_ms ?? 0;
  const total = LEAD_MS + lengthMs + 600;
  const mic = fake.mic ?? { kind: 'silence' as const };
  if (mic.kind === 'notes') return mix(synthNotes(mic.notes.map((n) => ({ ...n, startMs: LEAD_MS + n.startMs + delay })), total), synthNoise(total, 0.003));
  if (mic.kind === 'clicks') return mix(synthClicks(mic.times_ms.map((t) => LEAD_MS + t + delay), total), synthNoise(total, 0.003));
  if (mic.kind === 'noise') return synthNoise(total);
  return new Float32Array(Math.round((total / 1000) * SAMPLE_RATE));
}

/**
 * Opens the microphone and starts listening. The browser asks for permission here, at the moment
 * of use. `lengthMs` is how long the take is expected to last (it only sizes the stand-in's signal).
 */
export async function listen(opts: AnalyserOptions & { mode: 'music' | 'speech'; lengthMs: number }): Promise<Listening> {
  const fake = fakeInput();
  if (fake) {
    if (fake.capabilities?.mic === 'denied') throw new MicError('denied');
    const speech = opts.speech && fake.speech?.spans ? synthSpeech(fake.speech.spans.map(([a, b]) => [LEAD_MS + a, LEAD_MS + b]), LEAD_MS + opts.lengthMs + 600) : null;
    const analyser = analyse(speech ?? fakeSignal(fake, opts.lengthMs), SAMPLE_RATE, { ...opts, onsets: opts.onsets ? 'own' : undefined });
    return {
      live: () => ({ level: 0.2, hearing: analyser.frames.some((f) => f[2] >= 0.9) }),
      setZero: () => undefined,
      stop: async () => ({ frames: analyser.frames.map(([t, hz, c]) => [Math.round((t - LEAD_MS) * 10) / 10, hz, c] as Frame), onsets_ms: analyser.onsets.map((t) => t - LEAD_MS), timing: analyser.timing(), duration_ms: analyser.durationMs - LEAD_MS }),
    };
  }
  if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === 'undefined') throw new MicError('unsupported');
  const processing = opts.mode === 'speech';
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: processing, noiseSuppression: processing, autoGainControl: processing }, video: false });
  } catch (error) {
    throw new MicError((error as DOMException)?.name === 'NotFoundError' ? 'absent' : 'denied');
  }
  const ctx = await audioClock();
  if (!ctx) {
    for (const track of stream.getTracks()) track.stop();
    throw new MicError('unsupported');
  }
  let source: MediaStreamAudioSourceNode;
  let node: AudioWorkletNode;
  try {
    await ctx.audioWorklet.addModule(workletUrl);
    source = ctx.createMediaStreamSource(stream);
    node = new AudioWorkletNode(ctx, 'pace-input', { numberOfInputs: 1, numberOfOutputs: 0 });
  } catch {
    // The microphone was opened but the listener could not be built: let go of it at once.
    for (const track of stream.getTracks()) track.stop();
    throw new MicError('unsupported');
  }
  const analyser = new InputAnalyser(ctx.sampleRate, { ...opts, onsets: opts.onsets ? 'external' : undefined });
  let startClock: number | null = null;
  let zeroClock: number | null = null;
  // Stopping twice (the take ending as the learner leaves the page) releases the microphone once and gives the same take.
  let stopped: Promise<Take> | null = null;
  node.port.onmessage = (event: MessageEvent<InputMessage>) => {
    const m = event.data;
    if (m.type === 'start') startClock = m.time;
    else if (m.type === 'onset') analyser.addOnset(m.ms);
    else analyser.push(m.data);
  };
  source.connect(node);
  const finish = (): Take => {
    source.disconnect();
    node.port.onmessage = null;
    node.disconnect();
    // The microphone is released the moment the take ends. Nothing was recorded: only readings remain.
    for (const track of stream.getTracks()) track.stop();
    // Times were counted from the first sample; move them to count from the first beat.
    const shift = zeroClock !== null && startClock !== null ? (zeroClock - startClock) * 1000 : 0;
    return {
      frames: analyser.frames.map(([t, hz, c]) => [Math.round((t - shift) * 10) / 10, hz, c] as Frame),
      onsets_ms: analyser.onsets.map((t) => Math.round((t - shift) * 10) / 10),
      timing: analyser.timing(),
      duration_ms: Math.round(analyser.durationMs),
    };
  };
  return {
    live: () => ({ level: analyser.level, hearing: analyser.hearing }),
    setZero: (count) => {
      zeroClock = count.zeroClock;
    },
    stop: () => (stopped ??= Promise.resolve(finish())),
  };
}

/** A tap on the button or the space bar, in ms from the first beat. */
export const tapTime = (count: Count, eventTimeStamp: number): number => Math.round((eventTimeStamp - count.zeroPerf) * 10) / 10;

/** The taps the stand-in learner makes, when a test is driving. */
export const fakeTaps = (): number[] | null => {
  const fake = fakeInput();
  return fake?.taps_ms ? fake.taps_ms.map((t) => t + (fake.delays?.tap_ms ?? 0)) : null;
};

// ---- MIDI (spec/10 §10.3): WEBMIDI.js for devices, @tonejs/midi for files ----

export type MidiStatus = DeviceCapabilities['midi'];

export function midiSupport(): 'supported' | 'needs_addon' | 'unsupported' {
  if (fakeInput()?.midi) return 'supported';
  if (typeof navigator.requestMIDIAccess === 'function') return /firefox/i.test(navigator.userAgent) ? 'needs_addon' : 'supported';
  return 'unsupported';
}

/** Asks for MIDI access (the browser may prompt) and lists the keyboards that are connected. */
export async function connectMidi(): Promise<{ status: MidiStatus; inputs: string[] }> {
  const fake = fakeInput();
  if (fake?.midi) return { status: fake.midi.inputs.length > 0 ? 'ready' : 'no_devices', inputs: fake.midi.inputs };
  if (midiSupport() === 'unsupported') return { status: 'unsupported', inputs: [] };
  try {
    const { WebMidi } = await import('webmidi');
    await WebMidi.enable();
    const inputs = WebMidi.inputs.map((i) => i.name);
    return { status: inputs.length > 0 ? 'ready' : 'no_devices', inputs };
  } catch {
    return { status: midiSupport() === 'needs_addon' ? 'needs_addon' : 'denied', inputs: [] };
  }
}

/** Calls back for every key pressed on any connected keyboard, with the page time it arrived. Returns how to stop. */
export async function onMidiNotes(handler: (note: { perf: number; midi: number; velocity: number }) => void): Promise<() => void> {
  if (fakeInput()?.midi) return () => undefined;
  const { WebMidi } = await import('webmidi');
  const listener = (e: { timestamp: number; note: { number: number; rawAttack: number } }) => handler({ perf: e.timestamp, midi: e.note.number, velocity: Math.max(1, Math.min(127, e.note.rawAttack)) });
  for (const input of WebMidi.inputs) input.addListener('noteon', listener);
  return () => {
    for (const input of WebMidi.inputs) input.removeListener('noteon', listener);
  };
}

/** What the stand-in keyboard plays, as notes in ms from the first beat. */
export const fakeMidiNotes = (): MidiNote[] | null => {
  const fake = fakeInput();
  return fake?.midi ? fake.midi.events.map((n) => ({ ...n, t_ms: n.t_ms + (fake.delays?.tap_ms ?? 0) })) : null;
};

/** Reads a standard MIDI file of the learner's playing into notes. The file never leaves the page. */
export async function readMidiFile(file: File): Promise<MidiNote[]> {
  if (file.size > 2 * 1024 * 1024) throw new Error('That file is too large to be a short take.');
  const { Midi } = await import('@tonejs/midi');
  const midi = new Midi(await file.arrayBuffer());
  return midi.tracks
    .flatMap((track) => track.notes.map((n) => ({ t_ms: Math.round(n.time * 1000), midi: n.midi, velocity: Math.max(1, Math.min(127, Math.round(n.velocity * 127))) })))
    .sort((a, b) => a.t_ms - b.t_ms)
    .slice(0, 600);
}

// ---- Speech to text (spec/10 §10.4) ----

interface Recognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  processLocally?: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
interface RecognitionCtor {
  new (): Recognition;
  available?: (options: { langs: string[]; processLocally: boolean }) => Promise<string>;
}

const recognitionCtor = (): RecognitionCtor | null => {
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
};

/** True when the browser has speech recognition at all (it may send audio to its maker). */
export const hasWebSpeech = (): boolean => !!fakeInput()?.speech || !!recognitionCtor();

/**
 * True when the browser says it can recognize this language on the device itself. A language pack
 * that would first have to be downloaded from the browser's maker does not count.
 */
export async function localSpeechAvailable(language: string): Promise<boolean> {
  const fake = fakeInput();
  if (fake) return !!fake.capabilities?.stt?.web_speech_local.some((l) => l.split('-')[0] === language.split('-')[0]);
  const ctor = recognitionCtor();
  if (!ctor || typeof ctor.available !== 'function') return false;
  try {
    return (await ctor.available({ langs: [language], processLocally: true })) === 'available';
  } catch {
    return false;
  }
}

export interface Heard {
  transcript: string;
  engine: SttEngineId;
}

export interface Recognising {
  /** Resolves when the recognizer has finished, with what it heard. */
  result: Promise<Heard>;
  stop(): void;
}

/** Listens for one phrase with the engine that was chosen. `online` is only ever true with the learner's consent. */
export function recognise(language: string, engine: SttEngineId): Recognising {
  const fake = fakeInput();
  if (fake?.speech) return { result: wait(600).then(() => ({ transcript: fake.speech!.transcript, engine })), stop: () => undefined };
  const ctor = recognitionCtor();
  if (!ctor) return { result: Promise.reject(new Error('This browser has no speech recognition.')), stop: () => undefined };
  const r = new ctor();
  r.lang = language;
  r.interimResults = false;
  r.continuous = false;
  r.maxAlternatives = 1;
  // On-device recognition is asked for by name; the online engine is used only when that was the choice.
  if (engine === 'web_speech_local') r.processLocally = true;
  const result = new Promise<Heard>((resolve, reject) => {
    let text = '';
    r.onresult = (event) => {
      text = Array.from(event.results, (alt) => alt[0]?.transcript ?? '').join(' ').trim();
    };
    r.onerror = (event) => (event.error === 'no-speech' ? resolve({ transcript: '', engine }) : reject(new Error(event.error)));
    r.onend = () => resolve({ transcript: text, engine });
  });
  r.start();
  return { result, stop: () => r.stop() };
}

// ---- Text to speech (spec/10 §10.4): local voices only, unless the learner agreed otherwise ----

const nativeVoices = (): SpeechSynthesisVoice[] => (typeof speechSynthesis === 'undefined' ? [] : speechSynthesis.getVoices());

/** The voices this device has. Some browsers fill the list a moment after the page loads, so this waits briefly. */
export async function listVoices(): Promise<VoiceInfo[]> {
  const fake = fakeInput();
  if (fake?.voices) return fake.voices;
  if (typeof speechSynthesis === 'undefined') return [];
  if (nativeVoices().length === 0) {
    await new Promise<void>((resolve) => {
      const done = () => resolve();
      speechSynthesis.addEventListener('voiceschanged', done, { once: true });
      window.setTimeout(done, 1200);
    });
  }
  return nativeVoices().map((v) => ({ name: v.name, lang: v.lang, localService: v.localService }));
}

/** Says something with the voice that was chosen. Resolves when it has finished (or could not start). */
export function speak(text: string, voice: VoiceInfo, rate = 0.9): Promise<void> {
  (window.__paceSpeech ??= { spoken: [] }).spoken.push({ text, lang: voice.lang, voice: voice.name, local: voice.localService });
  if (fakeInput()?.voices) return wait(400);
  return new Promise<void>((resolve) => {
    const native = nativeVoices().find((v) => v.name === voice.name && v.lang === voice.lang);
    if (!native) return resolve();
    speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.voice = native;
    utterance.lang = native.lang;
    utterance.rate = rate;
    utterance.onend = () => resolve();
    utterance.onerror = () => resolve();
    speechSynthesis.speak(utterance);
  });
}

export const stopSpeaking = (): void => {
  if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
};

