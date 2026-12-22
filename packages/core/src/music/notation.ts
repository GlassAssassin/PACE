// From a notation spec (plain JSON) to the three things the app needs: ABC text for the staff,
// a description in words, and the notes to play with their times. All three come from the same
// spec, so what is drawn, what is said and what is heard can't disagree.
import { Key, Note } from 'tonal';
import type { Duration, NotationSpec } from './schema';
import { spokenNote } from './theory';

/** Length in quarter-note beats. */
export const BEATS: Record<Duration, number> = { w: 4, 'h.': 3, h: 2, 'q.': 1.5, q: 1, 'e.': 0.75, e: 0.5, s: 0.25 };
const DURATION_WORD: Record<Duration, string> = { w: 'whole', 'h.': 'dotted half', h: 'half', 'q.': 'dotted quarter', q: 'quarter', 'e.': 'dotted eighth', e: 'eighth', s: 'sixteenth' };
/** Lowest and highest notes that are drawn and played: C2 to C7. */
const [LOWEST, HIGHEST] = [36, 96];

export interface PlayEvent {
  /** When it starts, in quarter-note beats from the beginning. */
  at: number;
  beats: number;
  /** MIDI note numbers; empty for a rest. */
  midi: number[];
}

/** What is played, with no names and nothing to draw: all an ear-training question sends. */
export interface SoundView {
  tempo: number;
  events: PlayEvent[];
}

/** A piece of notation as the browser gets it. */
export interface NotationView extends SoundView {
  abc: string;
  /** The same music in words, for a screen reader and for anyone who asks. */
  description: string;
}

const keyInfo = (key: string): { tonic: string; minor: boolean; alteration: number; signature: Map<string, number> } => {
  const minor = key.endsWith('m');
  const tonic = minor ? key.slice(0, -1) : key;
  const k = minor ? Key.minorKey(tonic) : Key.majorKey(tonic);
  const alteration = k.alteration;
  // Sharps arrive in the order F C G D A E B, flats in the reverse order.
  const order = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
  const letters = alteration >= 0 ? order.slice(0, alteration) : [...order].reverse().slice(0, -alteration);
  return { tonic, minor, alteration, signature: new Map(letters.map((l) => [l, alteration >= 0 ? 1 : -1])) };
};

/** Everything wrong with a spec that its schema can't say. An empty list means it can be drawn and played. */
export function checkNotation(spec: NotationSpec): string[] {
  const issues: string[] = [];
  const key = keyInfo(spec.key);
  if (!Number.isInteger(key.alteration) || Math.abs(key.alteration) > 7) issues.push(`key: "${spec.key}" has no standard key signature`);
  spec.events.forEach((event, i) => {
    const midi = event.notes.map((n) => Note.get(n).midi);
    midi.forEach((m, j) => {
      if (m === null || m === undefined || m < LOWEST || m > HIGHEST) issues.push(`events.${i}.notes.${j}: "${event.notes[j]}" is outside C2 to C7`);
    });
    if (new Set(event.notes).size !== event.notes.length) issues.push(`events.${i}.notes: the same note is listed twice`);
    if (midi.some((m, j) => j > 0 && m !== null && m !== undefined && (midi[j - 1] ?? 0) >= m)) issues.push(`events.${i}.notes: list a chord's notes from the lowest up`);
  });
  if (spec.events.every((event) => event.notes.length === 0)) issues.push('events: there is nothing but rests');
  return issues;
}

const ACCIDENTAL_MARK: Record<string, string> = { '-2': '__', '-1': '_', '0': '=', '1': '^', '2': '^^' };

function abcPitch(letter: string, octave: number): string {
  if (octave >= 5) return letter.toLowerCase() + "'".repeat(octave - 5);
  return letter + ','.repeat(4 - octave);
}

/**
 * ABC text for abcjs. An accidental is written out whenever the key signature doesn't already give
 * it, and again as a reminder when the same letter was altered earlier in the bar, so the staff
 * reads the same whichever rule a renderer uses for carrying accidentals along a bar.
 */
export function toAbc(spec: NotationSpec): string {
  const key = keyInfo(spec.key);
  const barUnits = spec.meter ? (Number(spec.meter.split('/')[0]) * 16) / Number(spec.meter.split('/')[1]) : Infinity;
  const beatUnits = spec.meter === '6/8' ? 6 : 4;
  let inBar = 0;
  let altered = new Map<string, number>();
  let touched = new Set<string>();
  let body = '';
  spec.events.forEach((event, i) => {
    const units = BEATS[event.duration] * 4;
    const length = units === 1 ? '' : String(units);
    const notes = event.notes.map((name) => {
      const n = Note.get(name);
      const [letter, octave, alt] = [n.letter, n.oct ?? 4, n.alt];
      const at = `${letter}${octave}`;
      const standing = altered.get(at) ?? key.signature.get(letter) ?? 0;
      const mark = alt !== standing || (touched.has(letter) && !altered.has(at)) ? ACCIDENTAL_MARK[String(alt)]! : '';
      if (mark) {
        altered.set(at, alt);
        touched.add(letter);
      }
      return `${mark}${abcPitch(letter, octave)}`;
    });
    body += notes.length === 0 ? `z${length}` : notes.length === 1 ? `${notes[0]}${length}` : `[${notes.join('')}]${length}`;
    inBar += units;
    const last = i === spec.events.length - 1;
    if (inBar >= barUnits && !last) {
      body += ' | ';
      inBar = 0;
      altered = new Map();
      touched = new Set();
    } else if (!last && inBar % beatUnits === 0) {
      body += ' ';
    }
  });
  return ['X:1', 'L:1/16', `M:${spec.meter ?? 'none'}`, `K:${key.tonic}${key.minor ? 'm' : ''} clef=${spec.clef}`, `${body} |]`].join('\n');
}

const listed = (items: string[]): string => (items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

/** The music in words: clef, key, time, then each note or chord with its length. */
export function describeNotation(spec: NotationSpec): string {
  const key = keyInfo(spec.key);
  const head = [`${spec.clef === 'treble' ? 'Treble' : 'Bass'} clef`, `key of ${spokenNote(key.tonic)} ${key.minor ? 'minor' : 'major'}`];
  if (spec.meter) head.push(`${spec.meter.replace('/', ' ')} time`);
  const events = spec.events.map((event) => {
    const length = DURATION_WORD[event.duration];
    if (event.notes.length === 0) return `${length} rest`;
    if (event.notes.length === 1) return `${spokenNote(event.notes[0]!)}, ${length} note`;
    return `${listed(event.notes.map(spokenNote))} together, ${length} note`;
  });
  return `${head.join(', ')}. ${events.join('; ')}.`;
}

/** The notes to play and when, on a clock counted in beats. */
export function playEvents(spec: NotationSpec): PlayEvent[] {
  let at = 0;
  return spec.events.map((event) => {
    const beats = BEATS[event.duration];
    const out: PlayEvent = { at, beats, midi: event.notes.map((n) => Note.get(n).midi ?? 0) };
    at += beats;
    return out;
  });
}

export const soundView = (spec: NotationSpec): SoundView => ({ tempo: spec.tempo, events: playEvents(spec) });
export const notationView = (spec: NotationSpec): NotationView => ({ ...soundView(spec), abc: toAbc(spec), description: describeNotation(spec) });

/** A rhythm on one pitch, for drawing a rhythm a learner may pick. `pattern` holds lengths; "rq" is a quarter rest. */
export function rhythmSpec(pattern: readonly string[], tempo = 90): NotationSpec {
  return {
    clef: 'treble',
    key: 'C',
    meter: null,
    tempo,
    events: pattern.map((d) => (d.startsWith('r') ? { notes: [], duration: d.slice(1) as Duration } : { notes: ['B4'], duration: d as Duration })),
  };
}

/** The values a call may read from a piece of notation: e1, e2, … (each entry's notes), `notes` and `rhythm`. */
export function notationScope(spec: NotationSpec): Record<string, string | string[]> {
  const scope: Record<string, string | string[]> = {
    notes: spec.events.flatMap((e) => e.notes),
    rhythm: spec.events.map((e) => (e.notes.length === 0 ? `r${e.duration}` : e.duration)),
  };
  spec.events.forEach((e, i) => {
    if (e.notes.length > 0) scope[`e${i + 1}`] = e.notes.length === 1 ? e.notes[0]! : e.notes;
  });
  return scope;
}
