import { describe, expect, it } from 'vitest';
import {
  callRefs,
  checkMusicAnswer,
  evaluateCall,
  formatValue,
  intervalWords,
  keyAgrees,
  MUSIC_CALL_LANGUAGE,
  MUSIC_FUNCTIONS,
  MusicError,
  parseCall,
  parseInterval,
  parseNote,
  parseQuality,
  QUALITIES,
  SCALES,
  spokenNote,
  type MusicValue,
} from './theory';

const run = (call: string, scope: Record<string, string | number | string[]> = {}): string => formatValue(evaluateCall(call, scope));
const fails = (call: string, scope: Record<string, string | number | string[]> = {}): string => {
  try {
    evaluateCall(call, scope);
  } catch (error) {
    if (error instanceof MusicError) return error.message;
    throw error;
  }
  throw new Error(`"${call}" should have been refused`);
};

describe('reading a note', () => {
  it('reads letters, accidentals in signs or words, and an octave', () => {
    expect(parseNote('F#4')).toEqual({ name: 'F#4', pc: 'F#', octave: 4 });
    expect(parseNote('f sharp')).toEqual({ name: 'F#', pc: 'F#', octave: null });
    expect(parseNote(' E♭3 ')?.name).toBe('Eb3');
    expect(parseNote('B flat 2')?.name).toBe('Bb2');
    expect(parseNote('Cx')?.name).toBe('C##');
    expect(parseNote('A double-flat')?.name).toBe('Abb');
    expect(parseNote('D natural')?.name).toBe('D');
    expect(parseNote('g')?.name).toBe('G');
  });

  it('takes the first character as the letter, so "bb" is B flat and "b" is B', () => {
    expect(parseNote('bb')?.name).toBe('Bb');
    expect(parseNote('b')?.name).toBe('B');
    expect(parseNote('Bbb')?.name).toBe('Bbb');
  });

  it('refuses anything that is not one note', () => {
    for (const bad of ['', 'H', 'C#9', 'C###', 'do', 'C4 E4', 'C sharp sharp', '<script>', 'C'.repeat(30), '4C', 'C-4x']) expect(parseNote(bad), bad).toBeNull();
  });

  it('says a note in words for a screen reader', () => {
    expect(spokenNote('F#4')).toBe('F sharp 4');
    expect(spokenNote('Bb')).toBe('B flat');
    expect(spokenNote('C5')).toBe('C 5');
    expect(spokenNote('Ebb3')).toBe('E double flat 3');
  });
});

describe('reading an interval', () => {
  it('reads words, short forms and tonal\'s own form', () => {
    const name = (text: string) => {
      const i = parseInterval(text);
      return i && 'name' in i ? i.name : i;
    };
    expect(name('major third')).toBe('3M');
    expect(name('Major 3rd')).toBe('3M');
    expect(name('M3')).toBe('3M');
    expect(name('3M')).toBe('3M');
    expect(name('m3')).toBe('3m');
    expect(name('a minor third')).toBe('3m');
    expect(name('perfect fifth')).toBe('5P');
    expect(name('P5')).toBe('5P');
    expect(name('p5')).toBe('5P');
    expect(name('aug 4')).toBe('4A');
    expect(name('diminished fifth')).toBe('5d');
    expect(name('d5')).toBe('5d');
    expect(name('octave')).toBe('8P');
    expect(name('perfect octave')).toBe('8P');
    expect(name('unison')).toBe('1P');
    expect(name('minor-seventh')).toBe('7m');
  });

  it('keeps M and m apart in the short form', () => {
    expect(parseInterval('M7')).toEqual({ name: '7M' });
    expect(parseInterval('m7')).toEqual({ name: '7m' });
  });

  it('reads "tritone" as a sound, not a spelling', () => {
    expect(parseInterval('tritone')).toEqual({ tritone: true });
    expect(parseInterval('Tritone')).toEqual({ tritone: true });
  });

  it('refuses a quality that does not fit the number, and anything else', () => {
    for (const bad of ['major fifth', 'M5', 'perfect third', 'P3', 'diminished unison', 'major ninth', 'M9', 'third', 'big third', '', 'M', '3', 'major third please', 'D5']) expect(parseInterval(bad), bad).toBeNull();
  });

  it('says an interval in words', () => {
    expect(intervalWords('3M')).toBe('major third');
    expect(intervalWords('4A')).toBe('augmented fourth');
    expect(intervalWords('8P')).toBe('octave');
    expect(intervalWords('1P')).toBe('unison');
    expect(intervalWords('5d')).toBe('diminished fifth');
  });
});

describe('reading a chord quality', () => {
  it('reads names and symbols, with M and m kept apart', () => {
    expect(parseQuality('major')?.name).toBe('major');
    expect(parseQuality('M')?.name).toBe('major');
    expect(parseQuality('m')?.name).toBe('minor');
    expect(parseQuality('Minor')?.name).toBe('minor');
    expect(parseQuality('dim')?.name).toBe('diminished');
    expect(parseQuality('aug')?.name).toBe('augmented');
    expect(parseQuality('7')?.name).toBe('dominant seventh');
    expect(parseQuality('M7')?.name).toBe('major seventh');
    expect(parseQuality('m7')?.name).toBe('minor seventh');
    expect(parseQuality('half diminished')?.name).toBe('half-diminished');
    expect(parseQuality('dim7')?.name).toBe('diminished seventh');
  });

  it('allows a root in front and ignores it', () => {
    expect(parseQuality('D minor')?.name).toBe('minor');
    expect(parseQuality('Dm')?.name).toBe('minor');
    expect(parseQuality('F# dim')?.name).toBe('diminished');
    expect(parseQuality('Bbmaj7')?.name).toBe('major seventh');
  });

  it('refuses what is not a quality', () => {
    for (const bad of ['', 'happy', 'D', 'sus4', 'major minor', 'x'.repeat(50)]) expect(parseQuality(bad), bad).toBeNull();
  });
});

describe('every whitelisted call, against tonal', () => {
  it('has a test here for each name in the table', () => {
    expect(Object.keys(MUSIC_FUNCTIONS).sort()).toEqual(
      ['chord_notes', 'chord_quality', 'degree_of', 'interval_between', 'key_signature', 'note_name', 'relative_key', 'rhythm_of', 'scale_degree', 'scale_degrees', 'scale_notes', 'semitones', 'transpose', 'transpose_down'].sort(),
    );
  });

  it('interval_between', () => {
    expect(run("interval_between('C', 'E')")).toBe('major third');
    expect(run("interval_between('C4', 'G4')")).toBe('perfect fifth');
    expect(run("interval_between('D', 'F')")).toBe('minor third');
    expect(run("interval_between('F', 'B')")).toBe('augmented fourth');
    expect(run("interval_between('B', 'F')")).toBe('diminished fifth');
    expect(run("interval_between('C#4', 'Bb4')")).toBe('diminished seventh');
    expect(run("interval_between('C4', 'C5')")).toBe('octave');
    expect(run("interval_between('A3', 'A3')")).toBe('unison');
    // Given the higher note first, it is still the interval between them.
    expect(run("interval_between('E4', 'C4')")).toBe('major third');
    // Spelling decides the name: C to D# is a second, C to Eb a third, though they sound the same.
    expect(run("interval_between('C4', 'D#4')")).toBe('augmented second');
    expect(run("interval_between('C4', 'Eb4')")).toBe('minor third');
    expect(fails("interval_between('C4', 'E')")).toMatch(/octave, or neither/);
    expect(fails("interval_between('C3', 'E5')")).toMatch(/more than an octave/);
  });

  it('transpose and transpose_down', () => {
    expect(run("transpose('C', 'major third')")).toBe('E');
    expect(run("transpose('C4', 'P5')")).toBe('G4');
    expect(run("transpose('B3', 'minor second')")).toBe('C4');
    expect(run("transpose('F#', 'M3')")).toBe('A#');
    expect(run("transpose('Eb', 'perfect fourth')")).toBe('Ab');
    expect(run("transpose_down('C4', 'minor third')")).toBe('A3');
    expect(run("transpose_down('G', 'perfect fifth')")).toBe('C');
    expect(fails("transpose('C', 'tritone')")).toMatch(/must be an interval/);
  });

  it('semitones', () => {
    expect(run("semitones('major third')")).toBe('4');
    expect(run("semitones('P5')")).toBe('7');
    expect(run("semitones('augmented fourth')")).toBe('6');
    expect(run("semitones('d5')")).toBe('6');
    expect(run("semitones('octave')")).toBe('12');
  });

  it('chord_notes, for every quality the build names', () => {
    expect(run("chord_notes('D', 'major')")).toBe('D F# A');
    expect(run("chord_notes('E', 'major')")).toBe('E G# B');
    expect(run("chord_notes('C', 'minor')")).toBe('C Eb G');
    expect(run("chord_notes('B', 'diminished')")).toBe('B D F');
    expect(run("chord_notes('C', 'augmented')")).toBe('C E G#');
    expect(run("chord_notes('G', 'dominant seventh')")).toBe('G B D F');
    expect(run("chord_notes('F', 'major seventh')")).toBe('F A C E');
    expect(run("chord_notes('D', 'minor seventh')")).toBe('D F A C');
    expect(run("chord_notes('B', 'half-diminished')")).toBe('B D F A');
    expect(run("chord_notes('B', 'diminished seventh')")).toBe('B D F Ab');
    expect(run("chord_notes('D4', 'minor')")).toBe('D4 F4 A4');
    expect(run("chord_notes('Ab', 'major')")).toBe('Ab C Eb');
    expect(fails("chord_notes('D', 'sus4')")).toMatch(/chord quality/);
  });

  it('chord_quality reads a chord in root position, and refuses what it cannot name', () => {
    for (const q of QUALITIES) {
      const notes = run(`chord_notes('D4', '${q.name}')`);
      expect(run('chord_quality(notes)', { notes: notes.split(' ') }), q.name).toBe(q.name);
    }
    expect(run('chord_quality(e1)', { e1: ['C4', 'Eb4', 'G4'] })).toBe('minor');
    expect(fails('chord_quality(e1)', { e1: ['E4', 'G4', 'C5'] })).toMatch(/root position/);
    expect(fails('chord_quality(e1)', { e1: ['C4', 'D4', 'E4'] })).toMatch(/not one of the chords/);
    expect(fails('chord_quality(e1)', { e1: ['C4', 'C5', 'E5'] })).toMatch(/three different notes/);
  });

  it('scale_notes, for every scale the build names', () => {
    expect(run("scale_notes('C', 'major')")).toBe('C D E F G A B');
    expect(run("scale_notes('A', 'minor')")).toBe('A B C D E F G');
    expect(run("scale_notes('A', 'natural minor')")).toBe('A B C D E F G');
    expect(run("scale_notes('A', 'harmonic minor')")).toBe('A B C D E F G#');
    expect(run("scale_notes('A', 'melodic minor')")).toBe('A B C D E F# G#');
    expect(run("scale_notes('Eb', 'major pentatonic')")).toBe('Eb F G Bb C');
    expect(run("scale_notes('A', 'minor pentatonic')")).toBe('A C D E G');
    expect(run("scale_notes('D', 'dorian')")).toBe('D E F G A B C');
    expect(run("scale_notes('E', 'phrygian')")).toBe('E F G A B C D');
    expect(run("scale_notes('F', 'lydian')")).toBe('F G A B C D E');
    expect(run("scale_notes('G', 'mixolydian')")).toBe('G A B C D E F');
    expect(run("scale_notes('B', 'locrian')")).toBe('B C D E F G A');
    expect(run("scale_notes('F#', 'major')")).toBe('F# G# A# B C# D# E#');
    for (const s of SCALES) expect(run(`scale_notes('G', '${s.name}')`).split(' ').length, s.name).toBeGreaterThanOrEqual(5);
    expect(fails("scale_notes('C', 'bogus')")).toMatch(/must be a scale/);
  });

  it('scale_degree, degree_of and scale_degrees', () => {
    expect(run("scale_degree('G', 'major', 7)")).toBe('F#');
    expect(run("scale_degree('F', 'major', 4)")).toBe('Bb');
    expect(run("scale_degree('C', 'major', 1)")).toBe('C');
    expect(fails("scale_degree('C', 'major', 8)")).toMatch(/degrees 1 to 7/);
    expect(fails("scale_degree('C', 'major pentatonic', 6)")).toMatch(/degrees 1 to 5/);
    expect(run("degree_of('G', 'major', 'F#')")).toBe('7');
    expect(run("degree_of('D', 'major', 'A4')")).toBe('5');
    // Spelling counts: Gb is not a note of G major, though F# is.
    expect(fails("degree_of('G', 'major', 'Gb')")).toMatch(/not a note of G major/);
    expect(run("scale_degrees('C', 'major', notes)", { notes: ['C4', 'D4', 'E4', 'C4'] })).toBe('1 2 3 1');
    expect(run("scale_degrees('G', 'major', notes)", { notes: ['G4', 'B4', 'D5', 'F#5', 'G5'] })).toBe('1 3 5 7 1');
  });

  it('key_signature, for every standard key', () => {
    const major: Record<string, string> = { C: 'no sharps or flats', G: '1 sharp', D: '2 sharps', A: '3 sharps', E: '4 sharps', B: '5 sharps', 'F#': '6 sharps', 'C#': '7 sharps', F: '1 flat', Bb: '2 flats', Eb: '3 flats', Ab: '4 flats', Db: '5 flats', Gb: '6 flats', Cb: '7 flats' };
    for (const [tonic, signature] of Object.entries(major)) expect(run(`key_signature('${tonic}', 'major')`), tonic).toBe(signature);
    const minor: Record<string, string> = { A: 'no sharps or flats', E: '1 sharp', B: '2 sharps', 'F#': '3 sharps', D: '1 flat', G: '2 flats', C: '3 flats', F: '4 flats' };
    for (const [tonic, signature] of Object.entries(minor)) expect(run(`key_signature('${tonic}', 'minor')`), tonic).toBe(signature);
    expect(fails("key_signature('G#', 'major')")).toMatch(/standard signature/);
    expect(fails("key_signature('C', 'dorian')")).toMatch(/major or minor/);
  });

  it('relative_key', () => {
    expect(run("relative_key('C', 'major')")).toBe('A');
    expect(run("relative_key('A', 'major')")).toBe('F#');
    expect(run("relative_key('Eb', 'major')")).toBe('C');
    expect(run("relative_key('F#', 'minor')")).toBe('A');
    expect(run("relative_key('D', 'minor')")).toBe('F');
  });

  it('note_name and rhythm_of pass on what is on the staff', () => {
    expect(run('note_name(e1)', { e1: 'F#4' })).toBe('F#4');
    expect(run('rhythm_of(rhythm)', { rhythm: ['q', 'q', 'e', 'e', 'h'] })).toBe('q q e e h');
    expect(run('rhythm_of(rhythm)', { rhythm: ['q', 'rq', 'h'] })).toBe('q rq h');
    expect(fails('rhythm_of(rhythm)', { rhythm: ['q', 'zz'] })).toMatch(/note lengths/);
  });

  it('nests: the result of one call is the argument of another', () => {
    expect(run("interval_between('C4', transpose('C4', 'major sixth'))")).toBe('major sixth');
    expect(run("chord_quality(chord_notes('F4', 'augmented'))")).toBe('augmented');
    expect(run("degree_of('D', 'major', transpose('D', 'P5'))")).toBe('5');
    expect(run("semitones(interval_between('C', 'G'))")).toBe('7');
    expect(fails("transpose('C', key_signature('G', 'major'))")).toMatch(/can't be passed on/);
  });

  it('is described to the lesson builder, call by call', () => {
    for (const name of Object.keys(MUSIC_FUNCTIONS)) expect(MUSIC_CALL_LANGUAGE).toContain(`${name}(`);
  });
});

describe('the call parser refuses anything that is not a call', () => {
  it('reads names, quoted words, numbers and nested calls', () => {
    expect(parseCall("scale_degree(tonic, 'major', 3)")).toEqual({ fn: 'scale_degree', args: [{ kind: 'ref', name: 'tonic' }, { kind: 'text', value: 'major' }, { kind: 'int', value: 3 }] });
    expect(callRefs(parseCall("interval_between(low, transpose(low, iv))"))).toEqual(['low', 'low', 'iv']);
    expect(parseCall('  note_name( "C4" )  ').args).toEqual([{ kind: 'text', value: 'C4' }]);
  });

  it('refuses hostile and malformed input with a MusicError, never anything else', () => {
    const hostile = [
      '',
      'constructor()',
      '__proto__()',
      'toString()',
      'eval("1")',
      "require('fs')",
      'process.exit(1)',
      "interval_between('C','E'); drop",
      "interval_between('C','E') + 1",
      "interval_between('C','E'",
      "interval_between 'C','E'",
      "interval_between(('C'),'E')",
      "interval_between('C' 'E')",
      "interval_between('C',,'E')",
      "interval_between('C','E',)",
      "interval_between('C')",
      "interval_between('C','E','G')",
      "INTERVAL_BETWEEN('C','E')",
      "interval_between(`C`,'E')",
      "interval_between('C\\'','E')",
      "transpose('C', 1.5)",
      "transpose('C', -3)",
      "transpose('C', 99999)",
      "note_name('${x}')",
      "note_name(Note)",
      'note_name(note_name(note_name(note_name("C"))))',
      `note_name('${'C'.repeat(60)}')`,
      `note_name('C')${' '.repeat(300)}`,
      'note_name(\n"C"\n)\nrm',
    ];
    for (const source of hostile) {
      let threw: unknown = null;
      try {
        evaluateCall(source);
      } catch (error) {
        threw = error;
      }
      expect(threw, source).toBeInstanceOf(MusicError);
    }
  });

  it('refuses a name the surroundings do not supply, and an own-property trick', () => {
    expect(fails('note_name(e9)', { e1: 'C4' })).toMatch(/nothing here is called "e9"/);
    expect(fails('note_name(constructor)')).toMatch(/nothing here is called/);
    expect(fails('note_name(tostring)')).toMatch(/nothing here is called/);
  });

  it('refuses an argument of the wrong kind', () => {
    expect(fails("transpose('major third', 'C')")).toMatch(/must be one note/);
    expect(fails("scale_degree('C', 'major', 'three')")).toMatch(/whole number/);
    expect(fails("chord_notes('C', 3)")).toMatch(/chord quality/);
    expect(fails('note_name(notes)', { notes: ['C4', 'E4'] })).toMatch(/must be one note/);
  });
});

describe('comparing an answer with the key: spelling, sound and octaves', () => {
  const note = (name: string): MusicValue => ({ type: 'note', name });
  const check = (key: MusicValue, text: string, mode: 'written' | 'heard' = 'written') => checkMusicAnswer(key, text, mode).status;

  it('a written note is compared by spelling', () => {
    expect(check(note('G#'), 'G#')).toBe('right');
    expect(check(note('G#'), 'g sharp')).toBe('right');
    expect(check(note('G#'), 'Ab')).toBe('wrong');
    expect(checkMusicAnswer(note('G#'), 'Ab', 'written').note).toMatch(/right sound under a different name/);
    expect(check(note('G#'), 'G')).toBe('wrong');
    expect(checkMusicAnswer(note('G#'), 'G', 'written').note).toBeNull();
    expect(check(note('E#'), 'F')).toBe('wrong');
    expect(check(note('Cb'), 'B')).toBe('wrong');
  });

  it('a heard note is compared by sound', () => {
    expect(check(note('G#'), 'Ab', 'heard')).toBe('right');
    expect(check(note('G#4'), 'Ab4', 'heard')).toBe('right');
    expect(check(note('G#4'), 'A4', 'heard')).toBe('wrong');
  });

  it('an octave counts only when the key has one and the learner wrote one', () => {
    expect(check(note('E4'), 'E')).toBe('right');
    expect(check(note('E4'), 'E4')).toBe('right');
    expect(check(note('E4'), 'E5')).toBe('wrong');
    expect(checkMusicAnswer(note('E4'), 'E5', 'written').note).toMatch(/different octave/);
    expect(check(note('E'), 'E7')).toBe('right');
    // B#3 and C4 are one sound in differently numbered octaves; Cb5 and B4 likewise.
    expect(check(note('C4'), 'B#3', 'heard')).toBe('right');
    expect(check(note('C4'), 'B#4', 'heard')).toBe('wrong');
    expect(check(note('B4'), 'Cb5', 'heard')).toBe('right');
    expect(check(note('C4'), 'B#3')).toBe('wrong');
  });

  it('a list of notes is compared in order, one by one', () => {
    const chord: MusicValue = { type: 'notes', names: ['E', 'G#', 'B'] };
    expect(check(chord, 'E G# B')).toBe('right');
    expect(check(chord, 'e, g sharp, b')).toBe('right');
    // Without commas a two-word name can't be told from two notes, so the learner is asked to write it again.
    expect(check(chord, 'e g sharp b')).toBe('unreadable');
    expect(check(chord, 'E, G#, B')).toBe('right');
    expect(check(chord, 'E Ab B')).toBe('wrong');
    expect(checkMusicAnswer(chord, 'E Ab B', 'written').note).toMatch(/different name/);
    expect(check(chord, 'E Ab B', 'heard')).toBe('right');
    expect(check(chord, 'G# E B')).toBe('wrong');
    expect(check(chord, 'E G#')).toBe('wrong');
    expect(check(chord, 'E G# B D')).toBe('wrong');
    expect(check({ type: 'notes', names: ['D4', 'F4', 'A4'] }, 'D F A')).toBe('right');
    expect(check({ type: 'notes', names: ['D4', 'F4', 'A4'] }, 'D4 F4 A5')).toBe('wrong');
  });

  it('a written interval is compared by name, a heard one by size', () => {
    const tritone: MusicValue = { type: 'interval', name: '4A' };
    expect(check(tritone, 'augmented fourth')).toBe('right');
    expect(check(tritone, 'A4')).toBe('right');
    expect(check(tritone, 'diminished fifth')).toBe('wrong');
    expect(checkMusicAnswer(tritone, 'd5', 'written').note).toMatch(/right distance under a different name/);
    expect(check(tritone, 'tritone')).toBe('wrong');
    expect(checkMusicAnswer(tritone, 'tritone', 'written').note).toMatch(/names the sound/);
    expect(check(tritone, 'diminished fifth', 'heard')).toBe('right');
    expect(check(tritone, 'tritone', 'heard')).toBe('right');
    expect(check({ type: 'interval', name: '3M' }, 'tritone', 'heard')).toBe('wrong');
    expect(check({ type: 'interval', name: '3M' }, 'minor third', 'heard')).toBe('wrong');
    expect(check({ type: 'interval', name: '2A' }, 'minor third', 'heard')).toBe('right');
  });

  it('numbers, qualities, key signatures, degrees and rhythms', () => {
    expect(check({ type: 'number', value: 5 }, '5')).toBe('right');
    expect(check({ type: 'number', value: 5 }, '5th')).toBe('right');
    expect(check({ type: 'number', value: 5 }, 'five')).toBe('right');
    expect(check({ type: 'number', value: 5 }, '4')).toBe('wrong');
    expect(check({ type: 'quality', name: 'minor' }, 'D minor')).toBe('right');
    expect(check({ type: 'quality', name: 'minor' }, 'M')).toBe('wrong');
    expect(check({ type: 'accidentals', count: 3 }, '3 sharps')).toBe('right');
    expect(check({ type: 'accidentals', count: 3 }, 'three sharps')).toBe('right');
    expect(check({ type: 'accidentals', count: 3 }, '###')).toBe('right');
    expect(check({ type: 'accidentals', count: 3 }, '3 flats')).toBe('wrong');
    expect(checkMusicAnswer({ type: 'accidentals', count: 3 }, '3 flats', 'written').note).toMatch(/sharps or flats/);
    expect(check({ type: 'accidentals', count: -2 }, '2 flats')).toBe('right');
    expect(check({ type: 'accidentals', count: -2 }, 'bb')).toBe('right');
    expect(check({ type: 'accidentals', count: 0 }, 'none')).toBe('right');
    expect(check({ type: 'accidentals', count: 0 }, 'no sharps or flats')).toBe('right');
    expect(check({ type: 'accidentals', count: 0 }, '0')).toBe('right');
    expect(check({ type: 'accidentals', count: -1 }, '1 flat')).toBe('right');
    expect(check({ type: 'degrees', values: [1, 2, 3, 1] }, '1 2 3 1')).toBe('right');
    expect(check({ type: 'degrees', values: [1, 2, 3, 1] }, '1-2-3-1')).toBe('right');
    expect(check({ type: 'degrees', values: [1, 2, 3, 1] }, '1 2 3')).toBe('wrong');
    expect(check({ type: 'rhythm', pattern: ['q', 'q', 'e', 'e', 'h'] }, 'q q e e h')).toBe('right');
    expect(check({ type: 'rhythm', pattern: ['q', 'q', 'e', 'e', 'h'] }, 'q e e q h')).toBe('wrong');
  });

  it('a blank is a wrong answer; text of the wrong kind is unreadable, and says how to write it', () => {
    expect(check(note('C'), '   ')).toBe('wrong');
    const cases: [MusicValue, string][] = [
      [note('C'), 'the first one'],
      [{ type: 'notes', names: ['C', 'E', 'G'] }, 'C major'],
      [{ type: 'interval', name: '3M' }, 'big'],
      [{ type: 'number', value: 3 }, 'lots'],
      [{ type: 'quality', name: 'major' }, 'happy'],
      [{ type: 'accidentals', count: 2 }, 'a couple'],
      [{ type: 'degrees', values: [1, 2] }, 'do re'],
      [{ type: 'degrees', values: [1, 2] }, '1 9'],
      [{ type: 'rhythm', pattern: ['q'] }, 'ta ta'],
    ];
    for (const [key, text] of cases) {
      const result = checkMusicAnswer(key, text, 'written');
      expect(result.status, text).toBe('unreadable');
      expect(result.note, text).toMatch(/couldn't be read/);
    }
  });

  it('a line shown before the reveal never states the key', () => {
    const keys: MusicValue[] = [note('G#'), { type: 'notes', names: ['E', 'G#', 'B'] }, { type: 'interval', name: '4A' }, { type: 'accidentals', count: 3 }];
    const tries = ['Ab', 'E Ab B', 'd5', 'tritone', '3 flats', 'G#5'];
    for (const key of keys) {
      for (const text of tries) {
        const result = checkMusicAnswer(key, text, 'written');
        // An unreadable answer gets the fixed "how to write it" line, whose example is not about this key.
        const line = result.status === 'unreadable' ? '' : (result.note ?? '');
        expect(line.toLowerCase()).not.toContain(formatValue(key).toLowerCase());
      }
    }
  });

  it('a stated key agrees or not by the same rule', () => {
    expect(keyAgrees(evaluateCall("chord_notes('E', 'major')"), 'E G# B', 'written')).toBe(true);
    expect(keyAgrees(evaluateCall("chord_notes('E', 'major')"), 'E Ab B', 'written')).toBe(false);
    expect(keyAgrees(evaluateCall("chord_notes('E', 'major')"), 'E G B', 'written')).toBe(false);
    expect(keyAgrees(evaluateCall("interval_between('C4', 'F#4')"), 'tritone', 'heard')).toBe(true);
    expect(keyAgrees(evaluateCall("interval_between('C4', 'F#4')"), 'tritone', 'written')).toBe(false);
  });
});
