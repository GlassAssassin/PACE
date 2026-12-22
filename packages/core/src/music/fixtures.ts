// Example music templates: one of each way a music problem can be put. Demo mode uses them, the
// tests check every one, and the lesson builder's prompt shows two of them.
import type { VariantTemplate } from '../variants/template';

const choice = (name: string, options: string[]): VariantTemplate['params'][number] => ({ name, type: 'choice', min: null, max: null, step: null, options });
const music = (call: string): VariantTemplate['answer'] => ({ kind: 'music_theory', expr: null, call, language: null, solution_code: null, tests: null });
const NATURALS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];

export const MUSIC_TEMPLATES = {
  /** In words: name the interval between two natural notes. */
  name_interval: {
    params: [choice('low', NATURALS), choice('high', NATURALS)],
    constraints: ['low_index != high_index'],
    stem: 'Name the interval from {low} up to {high}.',
    answer: music('interval_between(low, high)'),
    check_md: 'Count the letter names from the lower note to the upper one, counting both, for the number. Then count the semitones to find whether it is major, minor, perfect, augmented or diminished.',
  },
  /** In words: spell a triad. */
  spell_triad: {
    params: [choice('root', ['C', 'D', 'E', 'F', 'G', 'A', 'Bb', 'Eb']), choice('quality', ['major', 'minor'])],
    constraints: [],
    stem: 'Spell the {root} {quality} triad, from the root up.',
    answer: music('chord_notes(root, quality)'),
    check_md: 'The letters skip one each time: root, third, fifth. A major triad has a major third then a minor third; a minor triad has them the other way around.',
  },
  /** In words: a note of a major scale by its degree. */
  scale_degree: {
    params: [choice('tonic', ['C', 'G', 'D', 'A', 'F', 'Bb']), { name: 'degree', type: 'int', min: 2, max: 7, step: 1, options: null }],
    constraints: [],
    stem: 'Which note is degree {degree} of the {tonic} major scale?',
    answer: music("scale_degree(tonic, 'major', degree)"),
    check_md: 'Write the scale out from the tonic, one letter per degree, and add the sharps or flats of its key signature.',
  },
  /** In words: a key signature. */
  key_signature: {
    params: [choice('tonic', ['C', 'G', 'D', 'A', 'E', 'F', 'Bb', 'Eb', 'Ab'])],
    constraints: [],
    stem: 'How many sharps or flats are in the key signature of {tonic} major?',
    answer: music("key_signature(tonic, 'major')"),
    check_md: 'Go round the circle of fifths from C: each step up a fifth adds a sharp, each step down a fifth adds a flat.',
  },
  /** In words: move a note up by an interval. */
  transpose: {
    params: [choice('note', ['C', 'D', 'E', 'F', 'G', 'A']), choice('interval', ['major second', 'minor third', 'major third', 'perfect fourth', 'perfect fifth'])],
    constraints: [],
    stem: 'Which note is a {interval} above {note}?',
    answer: music('transpose(note, interval)'),
    check_md: 'Count up the letter names for the number, then adjust with a sharp or flat until the semitones fit the interval.',
  },
  /** On the staff: name the interval between two notes that are drawn. */
  read_interval: {
    params: [choice('low', ['C4', 'D4', 'E4', 'F4', 'G4']), choice('high', ['G4', 'A4', 'B4', 'C5'])],
    constraints: [],
    stem: 'Name the interval between the two notes on the staff.',
    answer: music('show interval_between(low, high)'),
    check_md: 'Count the lines and spaces from the lower note to the upper one, counting both, for the number. Then count the semitones for the quality.',
  },
  /** On the staff: name one note. */
  read_note: {
    params: [choice('note', ['E4', 'F4', 'G4', 'A4', 'B4', 'C5', 'D5', 'E5', 'F5'])],
    constraints: [],
    stem: 'Name the note on the staff.',
    answer: music('show note_name(note)'),
    check_md: 'In the treble clef the lines are E G B D F from the bottom, and the spaces are F A C E.',
  },
  /** By ear: two notes one after the other. The second note is worked out from the first and the interval. */
  hear_interval: {
    params: [choice('low', ['C4', 'D4', 'E4', 'F4', 'G4', 'A4']), choice('interval', ['minor third', 'major third', 'perfect fourth', 'perfect fifth', 'octave'])],
    constraints: [],
    stem: 'Listen to the two notes. What interval do you hear?',
    answer: music('hear interval_between(low, transpose(low, interval))'),
    check_md: 'Sing the two notes back, then sing up the scale from the lower one and count the steps.',
  },
  /** By ear: a chord. Its quality is read back from the notes that are played. */
  hear_chord: {
    params: [choice('root', ['C4', 'D4', 'E4', 'F4', 'G4']), choice('quality', ['major', 'minor', 'diminished', 'augmented'])],
    constraints: [],
    stem: 'Listen to the chord. What quality is it?',
    answer: music('hear chord_quality(chord_notes(root, quality))'),
    check_md: 'Listen for the third above the lowest note: wide in a major chord, narrow in a minor one. Then listen to the outer notes: a diminished chord sounds squeezed, an augmented one stretched.',
  },
} satisfies Record<string, VariantTemplate>;

export type MusicTemplateName = keyof typeof MUSIC_TEMPLATES;
