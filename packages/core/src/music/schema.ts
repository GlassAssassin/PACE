// The shape of a piece of written music, as a model or a template states it: plain JSON, never
// markup or ABC text. Code turns it into notation, a description in words and the notes to play
// (`notation.ts`). This file depends on nothing but Zod, so the shared exercise shape can use it.
import { z } from 'zod';

/** w whole, h half, q quarter, e eighth, s sixteenth; a dot adds half as much again. */
export const DURATIONS = ['w', 'h.', 'h', 'q.', 'q', 'e.', 'e', 's'] as const;
export type Duration = (typeof DURATIONS)[number];
export const METERS = ['2/4', '3/4', '4/4', '6/8'] as const;
export const CLEFS = ['treble', 'bass'] as const;

/** A pitch in scientific notation: letter, up to two sharps or flats, octave. C4 is middle C. */
export const PITCH = /^[A-G](?:#{1,2}|b{1,2})?[1-7]$/;
/** A key: its tonic, with "m" for minor. "G", "Bb", "F#m". */
export const KEY = /^[A-G](?:#|b)?m?$/;

export const notationSchema = z.strictObject({
  clef: z.enum(CLEFS),
  key: z.string().regex(KEY),
  /** Null draws no time signature and no bar lines: a row of notes. */
  meter: z.enum(METERS).nullable(),
  /** Quarter notes a minute. */
  tempo: z.number().int().min(40).max(200),
  /** One entry per moment: one note, several together (a chord), or none (a rest). */
  events: z
    .array(z.strictObject({ notes: z.array(z.string().regex(PITCH)).max(6), duration: z.enum(DURATIONS) }))
    .min(1)
    .max(48),
});
export type NotationSpec = z.infer<typeof notationSchema>;

/** What a music question is answered with. It decides how an answer is read and compared. */
export const MUSIC_ANSWER_KINDS = ['note', 'notes', 'interval', 'number', 'quality', 'accidentals', 'degrees', 'rhythm'] as const;
export type MusicAnswerKind = (typeof MUSIC_ANSWER_KINDS)[number];

/** The key of a music question: the whitelisted call that computes it, and the key as written. */
export const musicAnswerSchema = z.object({ call: z.string().min(1).max(200), key: z.string().min(1).max(200) });

/** The exercise types this add-on brings. All three are graded by code alone. */
export const MUSIC_TYPES = ['music_theory', 'notation_read', 'ear_training'] as const;
export type MusicType = (typeof MUSIC_TYPES)[number];
export const isMusicType = (type: string): type is MusicType => (MUSIC_TYPES as readonly string[]).includes(type);
