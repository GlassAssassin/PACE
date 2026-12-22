// The sound-input exercise types (DECISIONS §2.12: `sing_pitch`, `rhythm_tap`, `play_along_mic`,
// `play_along_midi`, `speak_phrase`, `dictation`), in the shared exercise shape (§2.16).
//
// Each is answered through a sensor (a microphone, a MIDI keyboard, a speech recognizer) or, for
// dictation, by typing what a built-in voice said. The browser does the sensing and sends what it
// measured; code on the server decides the grade from that evidence (`audio/grade.ts`). When the
// evidence can't be trusted the grade is `ungradable`, never a miss (spec/10 §10.9).
//
// Like the code types, only a lesson may hold these. Exams and placement keep the plain
// `exerciseSchema`, so a sensor is never the only way through a test that gates progress.
import { z } from 'zod';
import { itemKey, sharedExerciseFields } from '../content/exercise';
import { DURATIONS, PITCH, type Duration } from '../music/schema';

const line = (max: number) => z.string().min(1).max(max);
const text = (max: number) => z.string().max(max);

export const AUDIO_TYPES = ['sing_pitch', 'rhythm_tap', 'play_along_mic', 'play_along_midi', 'speak_phrase', 'dictation'] as const;
export type AudioType = (typeof AUDIO_TYPES)[number];
export const isAudioType = (type: string): type is AudioType => (AUDIO_TYPES as readonly string[]).includes(type);

/** A language tag as browsers write it: "en", "es-ES", "zh-Hans-CN". */
export const LANGUAGE_TAG = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/;
const pitch = z.string().regex(PITCH);
const duration = z.enum(DURATIONS);
/** One step of a rhythm: a note length, or the same with "r" in front for a rest ("rq" is a quarter rest). */
export const RHYTHM_STEP = /^r?(?:w|h\.|h|q\.|q|e\.|e|s)$/;
const tempo = z.number().int().min(40).max(200);
const toleranceMs = z.number().int().min(30).max(250);
const toleranceCents = z.number().int().min(10).max(100);
const countIn = z.number().int().min(2).max(8);

/**
 * What every sound-input exercise adds to the shared fields. `alternative_id` names another exercise
 * of the same lesson and concept that needs no sensor; it is offered when the microphone, keyboard
 * or voice is missing, or when a measurement could not be trusted. Null means "come back to it later".
 */
const audioFields = { ...sharedExerciseFields, alternative_id: itemKey.nullable() };

export const singPitchSchema = z.object({
  ...audioFields,
  type: z.literal('sing_pitch'),
  /** True: the notes are played first, to be sung back. False: the learner finds them alone. */
  reference: z.boolean(),
  answer: z.object({
    /** One note, or a few to sing one after another. */
    notes: z.array(pitch).min(1).max(8),
    tolerance_cents: toleranceCents,
    /** True when the same note in any octave counts, as it should for most voices. */
    any_octave: z.boolean(),
  }),
});

export const rhythmTapSchema = z.object({
  ...audioFields,
  type: z.literal('rhythm_tap'),
  answer: z.object({
    pattern: z.array(z.string().regex(RHYTHM_STEP)).min(2).max(32),
    tempo,
    tolerance_ms: toleranceMs,
    count_in_beats: countIn,
  }),
});

export const playAlongMicSchema = z.object({
  ...audioFields,
  type: z.literal('play_along_mic'),
  answer: z.object({
    /** One note at a time: a microphone can't follow chords as they are played (spec/10 §10.2). A null pitch is a rest. */
    notes: z.array(z.object({ pitch: pitch.nullable(), duration })).min(2).max(32),
    tempo,
    tolerance_ms: toleranceMs,
    tolerance_cents: toleranceCents,
    any_octave: z.boolean(),
    count_in_beats: countIn,
  }),
});

export const playAlongMidiSchema = z.object({
  ...audioFields,
  type: z.literal('play_along_midi'),
  answer: z.object({
    /** One entry per moment: one note, several together (a chord), or none (a rest). */
    events: z.array(z.object({ notes: z.array(pitch).max(6), duration })).min(1).max(48),
    tempo,
    /** `strict`: played with the count, each note in time. `free`: the right notes in the right order, at any speed. */
    timing: z.enum(['strict', 'free']),
    tolerance_ms: toleranceMs,
    /** How hard the keys should be pressed, where the keyboard reports it. */
    dynamics: z.enum(['any', 'soft', 'loud']),
    count_in_beats: countIn,
  }),
});

export const speakPhraseSchema = z.object({
  ...audioFields,
  type: z.literal('speak_phrase'),
  answer: z.object({
    /** What is to be said. Other acceptable wordings go in `accept`. */
    phrase: line(300),
    language: z.string().regex(LANGUAGE_TAG),
    /** True: the phrase is on the page, to be read aloud (practice only). False: it is said from memory. */
    shown: z.boolean(),
  }),
});

export const dictationSchema = z.object({
  ...audioFields,
  type: z.literal('dictation'),
  /** What a built-in voice says. Other acceptable spellings go in `accept`. */
  answer: z.object({ text: line(300), language: z.string().regex(LANGUAGE_TAG) }),
});

export const audioExerciseSchemas = [singPitchSchema, rhythmTapSchema, playAlongMicSchema, playAlongMidiSchema, speakPhraseSchema, dictationSchema] as const;
export type SingPitchExercise = z.infer<typeof singPitchSchema>;
export type RhythmTapExercise = z.infer<typeof rhythmTapSchema>;
export type PlayAlongMicExercise = z.infer<typeof playAlongMicSchema>;
export type PlayAlongMidiExercise = z.infer<typeof playAlongMidiSchema>;
export type SpeakPhraseExercise = z.infer<typeof speakPhraseSchema>;
export type DictationExercise = z.infer<typeof dictationSchema>;
export type AudioExercise = SingPitchExercise | RhythmTapExercise | PlayAlongMicExercise | PlayAlongMidiExercise | SpeakPhraseExercise | DictationExercise;
/** Takes anything with a type, so it narrows the wider set of exercises a lesson may hold. */
export const isAudioExercise = (e: { type: string }): e is AudioExercise => isAudioType(e.type);
/**
 * True when one note follows straight on from the same note. A microphone hears pitch, not attacks:
 * it can't tell a note played twice from one note held, so such a line can't be judged from sound.
 */
export function repeatsANote(pitches: readonly (string | null)[]): boolean {
  return pitches.some((p, i) => i > 0 && p !== null && pitches[i - 1] !== null && midiOf(p) === midiOf(pitches[i - 1]!));
}
/** True when a keyboard piece is one note at a time with no note repeated straight away, so a microphone could follow it. */
export const isOneLine = (e: PlayAlongMidiExercise): boolean => e.answer.events.every((event) => event.notes.length <= 1) && !repeatsANote(e.answer.events.map((event) => event.notes[0] ?? null));

// ---- What the browser sends back: the evidence, never a grade ----

/** One pitch reading: when (ms), the frequency found (Hz) and how clear it was (0 to 1). */
const frame = z.tuple([z.number().min(-10_000).max(600_000), z.number().min(0).max(20_000), z.number().min(0).max(1)]);
const frames = z.array(frame).max(6000);
/** This device's measured delay in ms (spec/10 §10.2), or null when it has not been measured. */
const latency = z.number().min(-200).max(1000).nullable();
/**
 * Set when the learner did not attempt it: a requirement was missing when the activity started
 * (`need` names it), or they chose to come back to it. Either way nothing was measured.
 */
const postponed = z.object({ need: text(80).nullable(), reason: text(300) }).optional();
/** "I don't know": an answer, and a miss. Only offered where a blank is allowed. */
const blank = z.boolean().optional();

export const STT_ENGINES = ['web_speech_local', 'whisper_local', 'sherpa_local', 'web_speech_cloud', 'fake'] as const;
export type SttEngineId = (typeof STT_ENGINES)[number];

export const speechTimingSchema = z.object({
  /** From the first sound to the last. */
  duration_ms: z.number().min(0).max(600_000),
  /** Time spent making sound within that. */
  speech_ms: z.number().min(0).max(600_000),
  /** Silences inside the phrase: where each began and how long it lasted. */
  pauses: z.array(z.object({ at_ms: z.number().min(0).max(600_000), ms: z.number().min(0).max(600_000) })).max(40),
});
export type SpeechTiming = z.infer<typeof speechTimingSchema>;

export const midiNoteSchema = z.object({ t_ms: z.number().min(-10_000).max(600_000), midi: z.number().int().min(0).max(127), velocity: z.number().int().min(1).max(127) });
export type MidiNote = z.infer<typeof midiNoteSchema>;

export const audioResponseSchemas = [
  z.object({ type: z.literal('sing_pitch'), frames, duration_ms: z.number().min(0).max(600_000), postponed, blank }),
  z.object({ type: z.literal('rhythm_tap'), onsets_ms: z.array(z.number().min(-10_000).max(600_000)).max(400), input: z.enum(['mic', 'tap']), latency_ms: latency, postponed, blank }),
  z.object({ type: z.literal('play_along_mic'), frames, latency_ms: latency, postponed, blank }),
  z.object({
    type: z.literal('play_along_midi'),
    events: z.array(midiNoteSchema).max(600),
    /** A keyboard, a MIDI file of the learner's playing, or (one note at a time only) the microphone. */
    source: z.enum(['device', 'file', 'mic']),
    /** Pitch readings, when the microphone stood in for a keyboard. */
    frames: frames.optional(),
    latency_ms: latency,
    postponed,
    blank,
  }),
  z.object({
    type: z.literal('speak_phrase'),
    transcript: text(600),
    engine: z.enum(STT_ENGINES),
    /** The learner said the recognizer got it wrong. Nothing is then counted. */
    misheard: z.boolean(),
    timing: speechTimingSchema.nullable(),
    postponed,
    blank,
  }),
  z.object({ type: z.literal('dictation'), text: text(600), plays: z.number().int().min(0).max(999), postponed, blank }),
] as const;
export type AudioResponse = z.infer<(typeof audioResponseSchemas)[number]>;
export type AudioResponseOfType<T extends AudioType> = Extract<AudioResponse, { type: T }>;
export const isAudioResponse = (r: { type: string }): r is AudioResponse => isAudioType(r.type);

// ---- Time ----

const BEATS: Record<Duration, number> = { w: 4, 'h.': 3, h: 2, 'q.': 1.5, q: 1, 'e.': 0.75, e: 0.5, s: 0.25 };
export const beatsOf = (d: string): number => BEATS[d.replace(/^r/, '') as Duration] ?? 1;
export const beatMs = (bpm: number): number => 60_000 / bpm;

/** When each sounded step of a rhythm begins, in ms from the first beat; rests take time and make no sound. */
export function rhythmOnsets(pattern: readonly string[], bpm: number): number[] {
  const out: number[] = [];
  let at = 0;
  for (const step of pattern) {
    if (!step.startsWith('r')) out.push(at);
    at += beatsOf(step) * beatMs(bpm);
  }
  return out;
}

/** How long a rhythm or a line of notes lasts, in ms. */
export const patternMs = (steps: readonly string[], bpm: number): number => steps.reduce((sum, s) => sum + beatsOf(s), 0) * beatMs(bpm);

const LETTER: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
/** The MIDI number of a pitch written like "C4" or "F#3". Middle C (C4) is 60. */
export function midiOf(name: string): number {
  const m = /^([A-G])(#{1,2}|b{1,2})?(-?\d)$/.exec(name);
  if (!m) throw new Error(`"${name}" is not a pitch.`);
  const accidental = m[2] ? (m[2].startsWith('#') ? m[2].length : -m[2].length) : 0;
  return 12 * (Number(m[3]) + 1) + LETTER[m[1]!]! + accidental;
}
const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
/** A MIDI number as a note name with its octave: 69 is "A4". */
export const midiName = (midi: number): string => `${NAMES[((Math.round(midi) % 12) + 12) % 12]}${Math.floor(Math.round(midi) / 12) - 1}`;
