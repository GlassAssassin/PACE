// Music theory decided by code (DECISIONS §2.10: the `music_theory` answer kind is "a whitelisted
// `tonal` call"). A key is never taken on trust: it is the result of one of the calls below, worked
// out by the `tonal` library when a lesson is checked and again when an answer is graded.
//
// The rule for spelling and octaves, in one place:
//   * A WRITTEN answer is compared by spelling. G# is not Ab, and an augmented fourth is not a
//     diminished fifth, even though each pair sounds the same. Such an answer is wrong, and the
//     learner is told it is the right sound under another name.
//   * A HEARD answer (ear training) is compared by sound: nobody can hear a spelling.
//   * An octave is checked only when the key has one AND the learner wrote one. "E" answers a
//     question whose key is E4; "E5" does not. A key without an octave ignores any octave written.
//   * A list of notes (a chord, a scale) is compared in order, from the first note asked for.
import { Chord, Interval, Key, Note, Scale } from 'tonal';
import { DURATIONS, type MusicAnswerKind } from './schema';

export class MusicError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MusicError';
  }
}

export type MusicValue =
  | { type: 'note'; name: string }
  | { type: 'notes'; names: string[] }
  /** `name` is tonal's own form: number then quality, "3M", "5P", "4A". */
  | { type: 'interval'; name: string }
  | { type: 'number'; value: number }
  | { type: 'quality'; name: string }
  /** Sharps are positive, flats negative: A major is 3, F major is -1. */
  | { type: 'accidentals'; count: number }
  | { type: 'degrees'; values: number[] }
  | { type: 'rhythm'; pattern: string[] };

export type AnswerMode = 'written' | 'heard';

// ---- Reading what a person (or a lesson) wrote ----

export interface ParsedNote {
  /** As tonal names it: "F#4", "Bb". */
  name: string;
  pc: string;
  octave: number | null;
}

const ACCIDENTALS: Record<string, string> = {
  '': '',
  natural: '',
  '#': '#',
  sharp: '#',
  '##': '##',
  x: '##',
  doublesharp: '##',
  b: 'b',
  flat: 'b',
  bb: 'bb',
  doubleflat: 'bb',
};

/** "F#4", "f sharp", "Bb", "E♭3". The first character is always the letter, so "bb" is B flat. */
export function parseNote(text: string): ParsedNote | null {
  const t = text.trim().replace(/♯/g, '#').replace(/♭/g, 'b').replace(/𝄪/g, '##').replace(/𝄫/g, 'bb').replace(/♮/g, '');
  if (t.length === 0 || t.length > 20) return null;
  const letter = t[0]!.toUpperCase();
  if (!/^[A-G]$/.test(letter)) return null;
  const m = /^(natural|doublesharp|doubleflat|sharp|flat|##|#|x|bb|b)?([0-8])?$/.exec(t.slice(1).toLowerCase().replace(/[\s-]+/g, ''));
  if (!m) return null;
  const pc = `${letter}${ACCIDENTALS[m[1] ?? '']!}`;
  const octave = m[2] === undefined ? null : Number(m[2]);
  const name = `${pc}${octave ?? ''}`;
  return Note.get(name).empty ? null : { name, pc, octave };
}

const QUALITY_OF: Record<string, string> = { perfect: 'P', perf: 'P', major: 'M', maj: 'M', minor: 'm', min: 'm', augmented: 'A', aug: 'A', diminished: 'd', dim: 'd' };
const NUMBER_OF: Record<string, number> = {
  unison: 1, prime: 1, first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, octave: 8, eighth: 8,
  '1st': 1, '2nd': 2, '3rd': 3, '4th': 4, '5th': 5, '6th': 6, '7th': 7, '8th': 8, '8ve': 8,
  '1': 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8,
};
const PERFECTABLE = new Set([1, 4, 5, 8]);

function intervalName(quality: string, num: number): string | null {
  const fits = PERFECTABLE.has(num) ? 'PAd' : 'MmAd';
  if (!fits.includes(quality) || (num === 1 && quality === 'd')) return null;
  const name = `${num}${quality}`;
  return Interval.get(name).empty ? null : name;
}

/**
 * "major third", "M3", "3M", "maj 3rd", "perfect fifth", "P5", "octave". Case matters only in the
 * short form, where M is major and m is minor. "tritone" names a sound, not a spelling.
 */
export function parseInterval(text: string): { name: string } | { tritone: true } | null {
  const t = text.trim();
  if (t.length === 0 || t.length > 40) return null;
  const short = /^([PpMmAad])\s?([1-8])$/.exec(t) ?? /^([1-8])\s?([PpMmAad])$/.exec(t);
  if (short) {
    const [q, n] = /\d/.test(short[1]!) ? [short[2]!, short[1]!] : [short[1]!, short[2]!];
    const name = intervalName(q === 'p' ? 'P' : q === 'a' ? 'A' : q, Number(n));
    return name ? { name } : null;
  }
  const words = t.toLowerCase().replace(/[-_.]+/g, ' ').replace(/\s+/g, ' ').replace(/^(?:an?|the) /, '').trim();
  if (words === 'tritone') return { tritone: true };
  if (words === 'unison' || words === 'octave') return { name: words === 'unison' ? '1P' : '8P' };
  const m = /^([a-z]+) ?([a-z0-9]+)$/.exec(words);
  const quality = m ? QUALITY_OF[m[1]!] : undefined;
  const num = m ? NUMBER_OF[m[2]!] : undefined;
  if (!quality || !num) return null;
  const name = intervalName(quality, num);
  return name ? { name } : null;
}

interface Quality {
  /** The name shown to a learner, and tonal's own name for the chord type. */
  name: string;
  /** The symbol tonal builds the chord from. */
  symbol: string;
  /** Other ways to write it. Lower-case, except `exact`, where case tells M from m. */
  aliases: string[];
  exact: string[];
}
export const QUALITIES: readonly Quality[] = [
  { name: 'major', symbol: 'M', aliases: ['maj', 'major triad'], exact: ['M'] },
  { name: 'minor', symbol: 'm', aliases: ['min', 'minor triad'], exact: ['m'] },
  { name: 'diminished', symbol: 'dim', aliases: ['dim', 'diminished triad', '°', 'o'], exact: [] },
  { name: 'augmented', symbol: 'aug', aliases: ['aug', 'augmented triad', '+'], exact: [] },
  { name: 'dominant seventh', symbol: '7', aliases: ['dominant 7th', 'dominant 7', 'dominant', 'dom7', 'dom 7', '7'], exact: [] },
  { name: 'major seventh', symbol: 'maj7', aliases: ['major 7th', 'major 7', 'maj7', 'maj 7'], exact: ['M7'] },
  { name: 'minor seventh', symbol: 'm7', aliases: ['minor 7th', 'minor 7', 'min7', 'min 7'], exact: ['m7'] },
  { name: 'half-diminished', symbol: 'm7b5', aliases: ['half diminished', 'half-diminished seventh', 'half diminished seventh', 'm7b5', 'ø', 'ø7'], exact: [] },
  { name: 'diminished seventh', symbol: 'dim7', aliases: ['diminished 7th', 'diminished 7', 'dim7', 'dim 7', '°7', 'o7'], exact: [] },
];

function qualityNamed(text: string): Quality | null {
  const t = text.trim();
  const lower = t.toLowerCase().replace(/\s+/g, ' ');
  return QUALITIES.find((q) => q.exact.includes(t)) ?? QUALITIES.find((q) => q.name === lower || q.aliases.includes(lower)) ?? null;
}

/** "minor", "m", "dim7", "dominant seventh". A root before it is allowed and ignored: "D minor", "Dm". */
export function parseQuality(text: string): Quality | null {
  if (text.trim().length === 0 || text.length > 40) return null;
  const whole = qualityNamed(text);
  if (whole) return whole;
  const rooted = /^\s*[A-G](?:#|b|♯|♭)?\s*(.+)$/.exec(text);
  return rooted ? qualityNamed(rooted[1]!) : null;
}

/** Scales a call may name, with tonal's own name first. */
export const SCALES: readonly { name: string; aliases: string[] }[] = [
  { name: 'major', aliases: ['ionian'] },
  { name: 'minor', aliases: ['natural minor', 'aeolian'] },
  { name: 'harmonic minor', aliases: [] },
  { name: 'melodic minor', aliases: [] },
  { name: 'major pentatonic', aliases: [] },
  { name: 'minor pentatonic', aliases: [] },
  { name: 'dorian', aliases: [] },
  { name: 'phrygian', aliases: [] },
  { name: 'lydian', aliases: [] },
  { name: 'mixolydian', aliases: [] },
  { name: 'locrian', aliases: [] },
];
const scaleNamed = (text: string): string | null => {
  const lower = text.trim().toLowerCase().replace(/\s+/g, ' ');
  return SCALES.find((s) => s.name === lower || s.aliases.includes(lower))?.name ?? null;
};

const COUNT_WORDS: Record<string, number> = { zero: 0, no: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };

function parseCount(text: string): number | null {
  const t = text.trim().toLowerCase();
  const m = /^(\d{1,3})(?:st|nd|rd|th)?$/.exec(t);
  if (m) return Number(m[1]);
  return t in COUNT_WORDS ? COUNT_WORDS[t]! : null;
}

/** "3 sharps", "two flats", "###", "bb", "none". Sharps count up, flats down. */
function parseAccidentals(text: string): number | null {
  const t = text.trim().toLowerCase().replace(/♯/g, '#').replace(/♭/g, 'b').replace(/\s+/g, ' ');
  if (t.length === 0 || t.length > 40) return null;
  if (/^(?:0|none|nothing|no sharps or flats|no flats or sharps|no sharps|no flats|no accidentals)$/.test(t)) return 0;
  if (/^#{1,7}$/.test(t)) return t.length;
  if (/^b{1,7}$/.test(t)) return -t.length;
  const m = /^([a-z]+|\d) ?(sharps?|flats?|#|b)$/.exec(t);
  const n = m ? parseCount(m[1]!) : null;
  if (!m || n === null || n < 0 || n > 7) return null;
  return n === 0 ? 0 : /^(?:sharp|#)/.test(m[2]!) ? n : -n;
}

const tokens = (text: string): string[] => text.trim().split(/[\s,;]+|(?<=\d)-(?=\d)/).filter(Boolean);

/** Notes in a list: separated by commas when there are any (so "G sharp" may be two words), otherwise by spaces. */
const noteTokens = (text: string): string[] => (/[,;]/.test(text) ? text.split(/[,;]+/).map((t) => t.trim()).filter(Boolean) : tokens(text));

const RHYTHM_TOKEN = new Set<string>([...DURATIONS, ...DURATIONS.map((d) => `r${d}`)]);

// ---- Saying a value ----

const QUALITY_WORD: Record<string, string> = { P: 'perfect', M: 'major', m: 'minor', A: 'augmented', d: 'diminished' };
const NUMBER_WORD = ['', 'unison', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'octave'];

/** tonal's "3M" as "major third". */
export function intervalWords(name: string): string {
  const i = Interval.get(name);
  if (i.empty || i.num === undefined || i.num < 1 || i.num > 8) return name;
  if (i.q === 'P' && (i.num === 1 || i.num === 8)) return NUMBER_WORD[i.num]!;
  return `${QUALITY_WORD[i.q ?? ''] ?? i.q} ${NUMBER_WORD[i.num]}`;
}

/** A note name in words, for a screen reader: "F sharp 4", "B flat". */
export function spokenNote(name: string): string {
  const n = Note.get(name);
  if (n.empty) return name;
  const acc = n.acc === '#' ? ' sharp' : n.acc === 'b' ? ' flat' : n.acc === '##' ? ' double sharp' : n.acc === 'bb' ? ' double flat' : '';
  return `${n.letter}${acc}${n.oct === undefined ? '' : ` ${n.oct}`}`;
}

/** A key as a learner reads it and could type it. */
export function formatValue(value: MusicValue): string {
  switch (value.type) {
    case 'note':
      return value.name;
    case 'notes':
      return value.names.join(' ');
    case 'interval':
      return intervalWords(value.name);
    case 'number':
      return String(value.value);
    case 'quality':
      return value.name;
    case 'accidentals':
      return value.count === 0 ? 'no sharps or flats' : `${Math.abs(value.count)} ${value.count > 0 ? 'sharp' : 'flat'}${Math.abs(value.count) === 1 ? '' : 's'}`;
    case 'degrees':
      return value.values.join(' ');
    case 'rhythm':
      return value.pattern.join(' ');
  }
}

/** How to write an answer of each kind. Shown beside the answer box, and when an answer can't be read. */
export const INPUT_HINTS: Record<MusicAnswerKind, string> = {
  note: 'Type a note name, such as F# or Bb.',
  notes: 'Type the note names in order with spaces between them, such as D F# A.',
  interval: 'Type the interval, such as major third or M3.',
  number: 'Type a whole number.',
  quality: 'Type the chord quality, such as major, minor or diminished.',
  accidentals: 'Type how many sharps or flats, such as 3 sharps, 2 flats or none.',
  degrees: 'Type the scale degrees in order with spaces between them, such as 1 2 3 1.',
  rhythm: 'Pick the rhythm you heard.',
};

/** The intervals offered in ear training when a question names no shorter list. Named by sound: one name for each size from 0 to 12 semitones, in that order. */
export const EAR_INTERVALS = ['unison', 'minor second', 'major second', 'minor third', 'major third', 'perfect fourth', 'tritone', 'perfect fifth', 'minor sixth', 'major sixth', 'minor seventh', 'major seventh', 'octave'] as const;

// ---- Comparing an answer with a key ----

export interface MusicCheck {
  status: 'right' | 'wrong' | 'unreadable';
  /** A line that is safe to show before the answer is revealed: it never states the key. */
  note: string | null;
}

const RIGHT: MusicCheck = { status: 'right', note: null };
const WRONG: MusicCheck = { status: 'wrong', note: null };
const unreadable = (kind: MusicAnswerKind): MusicCheck => ({ status: 'unreadable', note: `That couldn't be read as an answer here. ${INPUT_HINTS[kind]}` });

type NoteMatch = 'same' | 'respelled' | 'octave' | 'different';

function matchNote(keyName: string, given: ParsedNote): NoteMatch {
  const key = Note.get(keyName);
  const got = Note.get(given.name);
  // The octave counts only when both sides state one (see the rule at the top of this file).
  const octaveOff = key.oct !== undefined && given.octave !== null && key.midi !== got.midi;
  if (key.pc === got.pc) return octaveOff ? 'octave' : 'same';
  if (key.chroma !== got.chroma) return 'different';
  // B#3 and C4 are one sound but sit in different numbered octaves, so sound is compared by pitch.
  return octaveOff && key.midi !== got.midi ? 'different' : 'respelled';
}

const RESPELLED = 'That is the right sound under a different name. Here the spelling matters: check the letter names.';
const OCTAVE = 'That is the right note name in a different octave.';

/**
 * Compares what was written with the key. `unreadable` means the text is not an answer of the
 * right kind at all (a blank is a wrong answer, not an unreadable one): the caller asks again
 * rather than marking it.
 */
export function checkMusicAnswer(key: MusicValue, text: string, mode: AnswerMode): MusicCheck {
  if (!text.trim()) return WRONG;
  switch (key.type) {
    case 'note': {
      const given = parseNote(text);
      if (!given) return unreadable('note');
      const m = matchNote(key.name, given);
      if (m === 'same' || (m === 'respelled' && mode === 'heard')) return RIGHT;
      return { status: 'wrong', note: m === 'respelled' ? RESPELLED : m === 'octave' ? OCTAVE : null };
    }
    case 'notes': {
      const given = noteTokens(text).map(parseNote);
      if (given.length === 0 || given.some((n) => n === null)) return unreadable('notes');
      if (given.length !== key.names.length) return WRONG;
      const matches = key.names.map((name, i) => matchNote(name, given[i]!));
      const ok = (m: NoteMatch) => m === 'same' || (m === 'respelled' && mode === 'heard');
      if (matches.every(ok)) return RIGHT;
      const bySound = matches.every((m) => m === 'same' || m === 'respelled');
      return { status: 'wrong', note: bySound ? RESPELLED : null };
    }
    case 'interval': {
      const given = parseInterval(text);
      if (!given) return unreadable('interval');
      const semitones = Interval.get(key.name).semitones;
      if ('tritone' in given) return mode === 'heard' && semitones === 6 ? RIGHT : { status: 'wrong', note: mode === 'written' && semitones === 6 ? 'Tritone names the sound. Here the written name is wanted: which kind of fourth or fifth is it?' : null };
      if (given.name === key.name) return RIGHT;
      const sameSound = Interval.get(given.name).semitones === semitones;
      if (sameSound && mode === 'heard') return RIGHT;
      return { status: 'wrong', note: sameSound ? 'That is the right distance under a different name. Here the name follows the letters: count them again.' : null };
    }
    case 'number': {
      const given = parseCount(text);
      if (given === null) return unreadable('number');
      return given === key.value ? RIGHT : WRONG;
    }
    case 'quality': {
      const given = parseQuality(text);
      if (!given) return unreadable('quality');
      return given.name === key.name ? RIGHT : WRONG;
    }
    case 'accidentals': {
      const given = parseAccidentals(text);
      if (given === null) return unreadable('accidentals');
      if (given === key.count) return RIGHT;
      return { status: 'wrong', note: given === -key.count && given !== 0 ? 'That is the right count, but check whether they are sharps or flats.' : null };
    }
    case 'degrees': {
      const given = tokens(text).map(parseCount);
      if (given.length === 0 || given.some((n) => n === null || n < 1 || n > 7)) return unreadable('degrees');
      return given.length === key.values.length && given.every((n, i) => n === key.values[i]) ? RIGHT : WRONG;
    }
    case 'rhythm': {
      const given = tokens(text.toLowerCase());
      if (given.length === 0 || given.some((d) => !RHYTHM_TOKEN.has(d))) return unreadable('rhythm');
      return given.join(' ') === key.pattern.join(' ') ? RIGHT : WRONG;
    }
  }
}

// ---- The whitelisted calls ----

export type CallArg = { kind: 'text'; value: string } | { kind: 'int'; value: number } | { kind: 'ref'; name: string } | { kind: 'call'; call: ParsedCall };
export interface ParsedCall {
  fn: string;
  args: CallArg[];
}
/** What a name in a call may stand for: one note or word, a number, or a list of notes or durations. */
export type ScopeValue = string | number | string[];

type ArgKind = 'note' | 'notes' | 'interval' | 'quality' | 'scale' | 'mode' | 'int' | 'rhythm';

interface MusicFunction {
  args: readonly ArgKind[];
  returns: MusicAnswerKind;
  about: string;
  run: (args: never[]) => MusicValue;
}

const fail = (message: string): never => {
  throw new MusicError(message);
};

const pcOf = (name: string): string => Note.get(name).pc;

function scaleNotes(tonic: string, scale: string): string[] {
  const notes = Scale.get(`${tonic} ${scale}`).notes;
  return notes.length > 0 ? notes : fail(`There is no ${scale} scale on ${tonic}.`);
}

function degreeOf(tonic: string, scale: string, note: string): number {
  const at = scaleNotes(tonic, scale).map(pcOf).indexOf(pcOf(note));
  return at === -1 ? fail(`${pcOf(note)} is not a note of ${pcOf(tonic)} ${scale} as spelled.`) : at + 1;
}

const define = <A extends unknown[]>(args: readonly ArgKind[], returns: MusicAnswerKind, about: string, run: (...a: A) => MusicValue): MusicFunction => ({
  args,
  returns,
  about,
  run: (a: never[]) => run(...(a as unknown as A)),
});

/**
 * Every call a key may be computed by. Nothing outside this table can be named: a call is read by
 * a small parser of its own (`parseCall`), never evaluated as code.
 */
export const MUSIC_FUNCTIONS: Readonly<Record<string, MusicFunction>> = {
  interval_between: define(['note', 'note'], 'interval', 'the interval from the first note up to the second (or between them, lower note first), within an octave', (a: string, b: string) => {
    const [na, nb] = [Note.get(a), Note.get(b)];
    if ((na.oct === undefined) !== (nb.oct === undefined)) fail('Give both notes an octave, or neither.');
    let name = Interval.distance(a, b);
    if (name.startsWith('-')) name = Interval.distance(b, a);
    const i = Interval.get(name);
    if (i.empty || i.num === undefined || i.num > 8) fail(`${a} and ${b} are more than an octave apart.`);
    return { type: 'interval', name };
  }),
  transpose: define(['note', 'interval'], 'note', 'the note that interval above the given note', (note: string, interval: string) => {
    const name = Note.transpose(note, interval);
    return name ? { type: 'note', name } : fail(`${note} can't be moved up by ${interval}.`);
  }),
  transpose_down: define(['note', 'interval'], 'note', 'the note that interval below the given note', (note: string, interval: string) => {
    const name = Note.transpose(note, `-${interval}`);
    return name ? { type: 'note', name } : fail(`${note} can't be moved down by ${interval}.`);
  }),
  semitones: define(['interval'], 'number', 'how many semitones the interval spans', (interval: string) => ({ type: 'number', value: Interval.get(interval).semitones ?? fail('That interval has no size.') })),
  chord_notes: define(['note', 'quality'], 'notes', 'the notes of the chord, from the root up', (root: string, quality: string) => {
    // Built interval by interval from the root, so a root with an octave gives notes with octaves.
    const names = Chord.getChord(quality, pcOf(root)).intervals.map((interval) => Note.transpose(root, interval));
    return names.length > 0 && names.every(Boolean) ? { type: 'notes', names } : fail(`There is no ${quality} chord on ${root}.`);
  }),
  chord_quality: define(['notes'], 'quality', 'the quality of a chord given in root position, lowest note first', (notes: string[]) => {
    const pcs = notes.map(pcOf);
    if (new Set(pcs).size < 3) fail('A chord needs at least three different notes.');
    for (const symbol of Chord.detect(pcs)) {
      const chord = Chord.get(symbol);
      const quality = QUALITIES.find((q) => q.name === chord.type);
      if (!symbol.includes('/') && chord.tonic === pcs[0] && quality && chord.notes.length === new Set(pcs).size) return { type: 'quality', name: quality.name };
    }
    return fail(`${pcs.join(' ')} is not one of the chords this build names, in root position.`);
  }),
  scale_notes: define(['note', 'scale'], 'notes', 'the notes of the scale, from the tonic up', (tonic: string, scale: string) => ({ type: 'notes', names: scaleNotes(tonic, scale) })),
  scale_degree: define(['note', 'scale', 'int'], 'note', 'the note on that degree of the scale (1 is the tonic)', (tonic: string, scale: string, n: number) => {
    const notes = scaleNotes(tonic, scale);
    return n >= 1 && n <= notes.length ? { type: 'note', name: notes[n - 1]! } : fail(`A ${scale} scale has degrees 1 to ${notes.length}.`);
  }),
  degree_of: define(['note', 'scale', 'note'], 'number', 'which degree of the scale the last note is', (tonic: string, scale: string, note: string) => ({ type: 'number', value: degreeOf(tonic, scale, note) })),
  scale_degrees: define(['note', 'scale', 'notes'], 'degrees', 'the scale degree of each note in turn', (tonic: string, scale: string, notes: string[]) => ({
    type: 'degrees',
    values: notes.map((n) => degreeOf(tonic, scale, n)),
  })),
  key_signature: define(['note', 'mode'], 'accidentals', 'how many sharps or flats the key has', (tonic: string, mode: string) => {
    const count = mode === 'major' ? Key.majorKey(pcOf(tonic)).alteration : Key.minorKey(pcOf(tonic)).alteration;
    return Number.isInteger(count) && Math.abs(count) <= 7 ? { type: 'accidentals', count } : fail(`${pcOf(tonic)} ${mode} is not a key with a standard signature.`);
  }),
  relative_key: define(['note', 'mode'], 'note', 'the tonic of the relative minor of a major key, or the relative major of a minor key', (tonic: string, mode: string) => {
    const name = mode === 'major' ? Key.majorKey(pcOf(tonic)).minorRelative : Key.minorKey(pcOf(tonic)).relativeMajor;
    return name ? { type: 'note', name } : fail(`${pcOf(tonic)} ${mode} has no relative key.`);
  }),
  note_name: define(['note'], 'note', 'the name of the note itself (for reading one note from the staff)', (note: string) => ({ type: 'note', name: note })),
  rhythm_of: define(['rhythm'], 'rhythm', 'the note lengths in order (for a rhythm that is heard)', (pattern: string[]) => ({ type: 'rhythm', pattern })),
};

const MAX_CALL = 200;
const MAX_DEPTH = 3;
const TOKEN = /\s*(?:([a-z][a-z0-9_]{0,30})|(\d{1,3})(?![\w.])|'([^'"\\,()]{0,40})'|"([^'"\\,()]{0,40})"|([(),]))/y;

/**
 * Reads `name(argument, argument)`. An argument is a quoted word, a small whole number, a name, or
 * another call. It is read by this parser and nothing else: no text is ever evaluated as code, and
 * anything that is not exactly this shape is refused.
 */
export function parseCall(source: string): ParsedCall {
  if (typeof source !== 'string' || source.length > MAX_CALL) throw new MusicError('A call is at most 200 characters.');
  type Token = { ident?: string; int?: number; text?: string; mark?: string };
  const list: Token[] = [];
  let at = 0;
  while (source.slice(at).trim() !== '') {
    TOKEN.lastIndex = at;
    const m = TOKEN.exec(source);
    if (!m) throw new MusicError(`A call is written name(argument, argument); "${source.slice(at).trim().slice(0, 20)}" can't be read.`);
    list.push(m[1] !== undefined ? { ident: m[1] } : m[2] !== undefined ? { int: Number(m[2]) } : m[5] !== undefined ? { mark: m[5] } : { text: m[3] ?? m[4] ?? '' });
    at = TOKEN.lastIndex;
  }
  let i = 0;
  const call = (depth: number): ParsedCall => {
    const fn = list[i]?.ident;
    if (fn === undefined || list[i + 1]?.mark !== '(') throw new MusicError('A call is written name(argument, argument), with nothing before or after it.');
    if (!Object.hasOwn(MUSIC_FUNCTIONS, fn)) throw new MusicError(`"${fn}" is not one of the music calls: ${Object.keys(MUSIC_FUNCTIONS).join(', ')}.`);
    if (depth > MAX_DEPTH) throw new MusicError('Calls can be nested at most three deep.');
    i += 2;
    const args: CallArg[] = [];
    while (list[i]?.mark !== ')') {
      if (args.length > 0) {
        if (list[i]?.mark !== ',') throw new MusicError(`${fn}: arguments are separated by commas.`);
        i++;
      }
      const t = list[i];
      if (!t || t.mark !== undefined) throw new MusicError(`${fn}: an argument is a quoted word, a whole number, a name or another call.`);
      if (t.ident !== undefined && list[i + 1]?.mark === '(') args.push({ kind: 'call', call: call(depth + 1) });
      else {
        args.push(t.ident !== undefined ? { kind: 'ref', name: t.ident } : t.int !== undefined ? { kind: 'int', value: t.int } : { kind: 'text', value: t.text ?? '' });
        i++;
      }
    }
    i++;
    const want = MUSIC_FUNCTIONS[fn]!.args.length;
    if (args.length !== want) throw new MusicError(`${fn} takes ${want} argument${want === 1 ? '' : 's'}, not ${args.length}.`);
    return { fn, args };
  };
  const parsed = call(1);
  if (i !== list.length) throw new MusicError('A call is written name(argument, argument), with nothing before or after it.');
  return parsed;
}

function coerce(kind: ArgKind, value: ScopeValue, at: string): unknown {
  const text = typeof value === 'string' ? value : Array.isArray(value) && value.length === 1 ? value[0]! : null;
  switch (kind) {
    case 'note': {
      const note = text === null ? null : parseNote(text);
      return note ? note.name : fail(`${at} must be one note, such as F# or C4.`);
    }
    case 'notes': {
      const list = Array.isArray(value) ? value : typeof value === 'string' ? noteTokens(value) : [];
      const notes = list.map((n) => parseNote(n));
      return list.length > 0 && list.length <= 48 && notes.every((n) => n !== null) ? notes.map((n) => n!.name) : fail(`${at} must be a list of notes.`);
    }
    case 'interval': {
      const interval = text === null ? null : parseInterval(text);
      return interval && 'name' in interval ? interval.name : fail(`${at} must be an interval, such as major third or P5.`);
    }
    case 'quality':
      return (text === null ? null : qualityNamed(text))?.symbol ?? fail(`${at} must be a chord quality: ${QUALITIES.map((q) => q.name).join(', ')}.`);
    case 'scale':
      return (text === null ? null : scaleNamed(text)) ?? fail(`${at} must be a scale: ${SCALES.map((s) => s.name).join(', ')}.`);
    case 'mode':
      return text === 'major' || text === 'minor' ? text : fail(`${at} must be major or minor.`);
    case 'int': {
      const n = typeof value === 'number' ? value : text !== null && /^\d{1,3}$/.test(text.trim()) ? Number(text) : NaN;
      return Number.isInteger(n) ? n : fail(`${at} must be a whole number.`);
    }
    case 'rhythm': {
      const list = (Array.isArray(value) ? value : typeof value === 'string' ? tokens(value) : []).map((d) => d.toLowerCase());
      return list.length > 0 && list.length <= 48 && list.every((d) => RHYTHM_TOKEN.has(d)) ? list : fail(`${at} must be a list of note lengths.`);
    }
  }
}

/** The names a call reads from its surroundings (a template's parameters, or the notes on the staff). */
export const callRefs = (call: ParsedCall): string[] => call.args.flatMap((a) => (a.kind === 'ref' ? [a.name] : a.kind === 'call' ? callRefs(a.call) : []));

const TONIC_FIRST = new Set(['scale_notes', 'scale_degree', 'degree_of', 'scale_degrees', 'key_signature', 'relative_key']);

/**
 * Notes a call writes out itself, other than the tonic of a scale or key. In a listening question
 * such a note was never played, so the key would not be about what was heard.
 */
export function writtenNotes(call: ParsedCall): string[] {
  const kinds = MUSIC_FUNCTIONS[call.fn]?.args ?? [];
  return call.args.flatMap((arg, i) => {
    if (arg.kind === 'call') return writtenNotes(arg.call);
    const note = kinds[i] === 'note' || kinds[i] === 'notes';
    return arg.kind === 'text' && note && !(i === 0 && TONIC_FIRST.has(call.fn)) ? [arg.value] : [];
  });
}

/** A computed value as the argument of another call. */
function asArgument(value: MusicValue, at: string): ScopeValue {
  switch (value.type) {
    case 'note':
    case 'interval':
    case 'quality':
      return value.name;
    case 'notes':
      return value.names;
    case 'number':
      return value.value;
    case 'rhythm':
      return value.pattern;
    default:
      return fail(`${at}: the result of that call can't be passed on.`);
  }
}

export interface Evaluated {
  value: MusicValue;
  /** The checked arguments of the outermost call, in order: a note is a name, a list of notes is a list. */
  args: unknown[];
  kinds: readonly ArgKind[];
}

/** Works a call out, and keeps the outermost call's arguments (a template draws or plays its notes). */
export function evaluateCallFull(call: ParsedCall | string, scope: Readonly<Record<string, ScopeValue>> = {}): Evaluated {
  const parsed = typeof call === 'string' ? parseCall(call) : call;
  const fn = Object.hasOwn(MUSIC_FUNCTIONS, parsed.fn) ? MUSIC_FUNCTIONS[parsed.fn]! : fail(`"${parsed.fn}" is not one of the music calls.`);
  const args = parsed.args.map((arg, i) => {
    const at = `Argument ${i + 1} of ${parsed.fn}`;
    const raw =
      arg.kind === 'call'
        ? asArgument(evaluateCallFull(arg.call, scope).value, at)
        : arg.kind === 'ref'
          ? Object.hasOwn(scope, arg.name)
            ? scope[arg.name]!
            : fail(`${at}: nothing here is called "${arg.name}".`)
          : arg.value;
    return coerce(fn.args[i]!, raw, at);
  });
  try {
    return { value: fn.run(args as never[]), args, kinds: fn.args };
  } catch (error) {
    if (error instanceof MusicError) throw error;
    // tonal does not throw on bad input, but nothing it might throw may escape as anything else.
    throw new MusicError(`${parsed.fn} could not be worked out for those values.`);
  }
}

/**
 * Works a call out. `scope` supplies the values of any names in it. Every failure is a
 * `MusicError` with a sentence a lesson writer can act on; nothing else is thrown.
 */
export const evaluateCall = (call: ParsedCall | string, scope: Readonly<Record<string, ScopeValue>> = {}): MusicValue => evaluateCallFull(call, scope).value;

/** What kind of answer a call gives, without running it. */
export const callReturns = (call: ParsedCall): MusicAnswerKind => MUSIC_FUNCTIONS[call.fn]!.returns;

/** Does a key as a lesson states it agree with what code computed? Compared exactly as an answer would be. */
export const keyAgrees = (computed: MusicValue, stated: string, mode: AnswerMode): boolean => checkMusicAnswer(computed, stated, mode).status === 'right';

/** The call language in a few lines, for the lesson builder (`capabilities.music_calls`). */
export const MUSIC_CALL_LANGUAGE = [
  'A key is one call: name(argument, argument). An argument is a quoted word ("F#", "major third", "minor"), a whole number, a name, or another call.',
  'In a variant template a name is a parameter. In notation_read and ear_training, e1, e2, … are the notes of the 1st, 2nd, … entry of the notation, "notes" is every note in order, and "rhythm" is every length in order.',
  `Calls: ${Object.entries(MUSIC_FUNCTIONS).map(([name, f]) => `${name}(${f.args.join(', ')}) gives ${f.returns}: ${f.about}`).join('; ')}.`,
  `Notes are a letter, an optional # or b, and an optional octave (C4 is middle C). Intervals are written like "major third", "perfect fifth" or "M3", "P5". Chord qualities: ${QUALITIES.map((q) => q.name).join(', ')}. Scales: ${SCALES.map((s) => s.name).join(', ')}.`,
  'Written answers are compared by spelling (G# is not Ab); ear_training answers by sound. An octave is checked only when the key has one and the learner wrote one.',
].join(' ');
