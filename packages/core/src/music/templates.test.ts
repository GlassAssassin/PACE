import { describe, expect, it } from 'vitest';
import { MUSIC_TEMPLATES, type MusicTemplateName } from './fixtures';
import { checkMusicTemplate, checkMusicVariantAnswer, generateMusicVariant, isMusicVariant, MAX_COMBINATIONS, variantMusicPublic, type MusicVariant } from './templates';
import { MusicError } from './theory';
import { PRNG_ID } from '../random';
import { checkTemplate, generateVariant, VariantError, type VariantTemplate } from '../variants/template';

const NAMES = Object.keys(MUSIC_TEMPLATES) as MusicTemplateName[];
const copy = (name: MusicTemplateName): VariantTemplate => structuredClone(MUSIC_TEMPLATES[name]) as VariantTemplate;
const problemsOf = (name: MusicTemplateName, change: (t: VariantTemplate) => void): string => {
  const t = copy(name);
  change(t);
  return checkMusicTemplate(t).problems.join('\n');
};
const draws = (name: MusicTemplateName, n = 60): MusicVariant[] => Array.from({ length: n }, (_, i) => generateMusicVariant(MUSIC_TEMPLATES[name], `seed:${i}`));

describe('every example template', () => {
  it.each(NAMES)('%s passes the check, with 20 sample problems', (name) => {
    const check = checkMusicTemplate(MUSIC_TEMPLATES[name]);
    expect(check.problems).toEqual([]);
    expect(check.ok).toBe(true);
    expect(check.samples).toHaveLength(20);
    expect(check.samples.every(isMusicVariant)).toBe(true);
  });

  it.each(NAMES)('%s is accepted through the shared template check once music_theory is supported, and not before', (name) => {
    expect(checkTemplate(MUSIC_TEMPLATES[name], { supportedKinds: ['math_expr', 'music_theory'] }).ok).toBe(true);
    expect(checkTemplate(MUSIC_TEMPLATES[name]).problems).toContain('Answer kind "music_theory" isn\'t available in this build.');
    // The numeric generator never draws a music problem.
    expect(() => generateVariant(MUSIC_TEMPLATES[name], 's')).toThrow(VariantError);
  });

  it.each(NAMES)('%s gives the same problem for the same seed, and different ones across seeds', (name) => {
    const a = generateMusicVariant(MUSIC_TEMPLATES[name], 'review:card1.1');
    const b = generateMusicVariant(MUSIC_TEMPLATES[name], 'review:card1.1');
    expect(b).toEqual(a);
    expect(a.prng).toBe(PRNG_ID);
    expect(new Set(draws(name).map((v) => JSON.stringify(v.params))).size).toBeGreaterThanOrEqual(5);
  });

  it.each(NAMES)('%s: every key is the one tonal computes, and grades its own answer right', (name) => {
    for (const v of draws(name)) {
      expect(v.answer.kind).toBe('music_theory');
      expect(checkMusicVariantAnswer(v, v.answer.value).status).toBe('right');
      expect(checkMusicVariantAnswer(v, '').status).toBe('wrong');
      expect(v.stem).not.toMatch(/[{}]/);
    }
  });
});

describe('the keys, spot-checked by hand', () => {
  const find = (name: MusicTemplateName, params: Record<string, string | number>): MusicVariant => {
    const wanted = JSON.stringify(params);
    for (let i = 0; i < 2000; i++) {
      const v = generateMusicVariant(MUSIC_TEMPLATES[name], `find:${i}`);
      if (JSON.stringify(v.params) === wanted) return v;
    }
    throw new Error(`no draw of ${name} gave ${wanted}`);
  };

  it('name_interval', () => {
    expect(find('name_interval', { low: 'C', high: 'G' }).answer.value).toBe('perfect fifth');
    expect(find('name_interval', { low: 'E', high: 'G' }).answer.value).toBe('minor third');
    expect(find('name_interval', { low: 'F', high: 'B' }).answer.value).toBe('augmented fourth');
    expect(find('name_interval', { low: 'B', high: 'F' }).answer.value).toBe('diminished fifth');
    expect(find('name_interval', { low: 'B', high: 'C' }).answer.value).toBe('minor second');
    expect(find('name_interval', { low: 'C', high: 'G' }).stem).toBe('Name the interval from C up to G.');
  });

  it('spell_triad, scale_degree, key_signature, transpose', () => {
    expect(find('spell_triad', { root: 'E', quality: 'major' }).answer.value).toBe('E G# B');
    expect(find('spell_triad', { root: 'Eb', quality: 'minor' }).answer.value).toBe('Eb Gb Bb');
    expect(find('scale_degree', { tonic: 'D', degree: 7 }).answer.value).toBe('C#');
    expect(find('scale_degree', { tonic: 'Bb', degree: 4 }).answer.value).toBe('Eb');
    expect(find('key_signature', { tonic: 'A' }).answer.value).toBe('3 sharps');
    expect(find('key_signature', { tonic: 'Ab' }).answer.value).toBe('4 flats');
    expect(find('key_signature', { tonic: 'C' }).answer.value).toBe('no sharps or flats');
    expect(find('transpose', { note: 'D', interval: 'major third' }).answer.value).toBe('F#');
    expect(find('transpose', { note: 'F', interval: 'perfect fourth' }).answer.value).toBe('Bb');
  });

  it('a written answer is held to its spelling; the learner is told when only the name is off', () => {
    const v = find('spell_triad', { root: 'E', quality: 'major' });
    expect(v.answer.mode).toBe('written');
    expect(checkMusicVariantAnswer(v, 'E G# B').status).toBe('right');
    expect(checkMusicVariantAnswer(v, 'E Ab B')).toEqual({ status: 'wrong', note: expect.stringMatching(/right sound under a different name/) });
    expect(checkMusicVariantAnswer(v, 'E G B')).toEqual({ status: 'wrong', note: null });
    expect(checkMusicVariantAnswer(v, 'the usual ones').status).toBe('unreadable');
    const tritone = find('name_interval', { low: 'F', high: 'B' });
    expect(checkMusicVariantAnswer(tritone, 'diminished fifth').status).toBe('wrong');
    expect(checkMusicVariantAnswer(tritone, 'A4').status).toBe('right');
  });

  it('a note read from the staff may be given with or without its octave, but not with the wrong one', () => {
    const v = find('read_note', { note: 'C5' });
    expect(v.answer.value).toBe('C5');
    expect(checkMusicVariantAnswer(v, 'C').status).toBe('right');
    expect(checkMusicVariantAnswer(v, 'c5').status).toBe('right');
    expect(checkMusicVariantAnswer(v, 'C4')).toEqual({ status: 'wrong', note: expect.stringMatching(/different octave/) });
    expect(checkMusicVariantAnswer(v, 'B#4').status).toBe('wrong');
  });
});

describe('how a problem is put', () => {
  it('a problem in words has nothing to draw or play', () => {
    const v = generateMusicVariant(MUSIC_TEMPLATES.name_interval, 's');
    expect(v.present).toBe('words');
    expect(v.spec).toBeNull();
    const view = variantMusicPublic(v);
    expect(view).toMatchObject({ answer_kind: 'interval', notation: null, sound: null, choices: [], hearing: false });
    expect(view.input_hint).toContain('major third');
  });

  it('a "show" problem draws the notes its call reads, and the key is computed from those same notes', () => {
    for (const v of draws('read_interval', 30)) {
      expect(v.present).toBe('notation');
      expect(v.spec!.events.map((e) => e.notes)).toEqual([[v.params.low], [v.params.high]]);
      const view = variantMusicPublic(v);
      expect(view.notation!.abc).toContain('clef=treble');
      expect(view.notation!.description).toContain('half note');
      expect(view.sound).toBeNull();
      expect(view.hearing).toBe(false);
    }
  });

  it('a "hear" problem plays the notes and sends no names, no staff and no key', () => {
    for (const v of draws('hear_interval', 30)) {
      expect(v.present).toBe('sound');
      expect(v.answer.mode).toBe('heard');
      const view = variantMusicPublic(v);
      expect(view.hearing).toBe(true);
      expect(view.notation).toBeNull();
      expect(view.sound!.events).toHaveLength(2);
      expect(view.sound!.events[0]!.midi).toHaveLength(1);
      // The interval that is heard is the one the key names: the size in semitones is what was played.
      const semitones = view.sound!.events[1]!.midi[0]! - view.sound!.events[0]!.midi[0]!;
      expect({ 'minor third': 3, 'major third': 4, 'perfect fourth': 5, 'perfect fifth': 7, octave: 12 }[v.answer.value]).toBe(semitones);
      // The learner picks from the template's own list, in size order whatever the answer is.
      expect(view.choices.map((c) => c.value)).toEqual(['minor third', 'major third', 'perfect fourth', 'perfect fifth', 'octave']);
      const sent = JSON.stringify(view);
      expect(sent).not.toMatch(/[A-G][#b]?\d/);
      expect(sent).not.toContain('abc');
      expect(v.stem).toBe('Listen to the two notes. What interval do you hear?');
    }
  });

  it('a heard interval is graded by sound, so another name for the same sound is right', () => {
    const v = draws('hear_interval', 200).find((x) => x.answer.value === 'major third')!;
    expect(checkMusicVariantAnswer(v, 'major third').status).toBe('right');
    expect(checkMusicVariantAnswer(v, 'diminished fourth').status).toBe('right');
    expect(checkMusicVariantAnswer(v, 'minor third').status).toBe('wrong');
  });

  it('a heard chord is one chord, and its quality is read back from the notes that sound', () => {
    for (const v of draws('hear_chord', 40)) {
      expect(v.spec!.events).toHaveLength(1);
      expect(v.spec!.events[0]!.notes).toHaveLength(3);
      expect(v.answer.value).toBe(v.params.quality);
      const view = variantMusicPublic(v);
      expect(view.choices.map((c) => c.value)).toEqual(['major', 'minor', 'diminished', 'augmented']);
      expect(view.sound!.events[0]!.midi).toHaveLength(3);
    }
  });

  it('low notes are drawn in the bass clef', () => {
    const t = copy('read_note');
    t.params[0]!.options = ['C3', 'D3', 'E3', 'F3', 'G3'];
    expect(checkMusicTemplate(t).ok).toBe(true);
    expect(generateMusicVariant(t, 's').spec!.clef).toBe('bass');
  });
});

describe('what the check refuses', () => {
  it('a call that is missing, unknown or malformed', () => {
    expect(problemsOf('name_interval', (t) => { t.answer.call = null; })).toContain('Answer call is required');
    expect(problemsOf('name_interval', (t) => { t.answer.call = '  '; })).toContain('Answer call is required');
    expect(problemsOf('name_interval', (t) => { t.answer.call = 'interval(low, high)'; })).toContain('is not one of the music calls');
    expect(problemsOf('name_interval', (t) => { t.answer.call = 'interval_between(low, high'; })).toContain('Answer call:');
    expect(problemsOf('name_interval', (t) => { t.answer.call = 'interval_between(low, high); process.exit(1)'; })).toContain('Answer call:');
    expect(problemsOf('name_interval', (t) => { t.answer.call = 'interval_between(low, other)'; })).toContain('unknown name "other"');
    expect(problemsOf('name_interval', (t) => { t.answer.call = 'sing interval_between(low, high)'; })).toContain('Answer call:');
  });

  it('fields that belong to other answer kinds', () => {
    for (const field of ['expr', 'language', 'solution_code', 'tests'] as const) {
      expect(problemsOf('name_interval', (t) => { t.answer[field] = 'x'; })).toContain(`Answer ${field} must be null for music_theory`);
    }
  });

  it('a parameter that is unused, repeated, reserved or of the wrong type', () => {
    expect(problemsOf('key_signature', (t) => { t.params.push({ name: 'extra', type: 'choice', min: null, max: null, step: null, options: ['a', 'b'] }); })).toContain('Parameter "extra" is unused');
    expect(problemsOf('name_interval', (t) => { t.params[1]!.name = 'low'; })).toContain('duplicate name');
    expect(problemsOf('scale_degree', (t) => { t.params[1]!.type = 'decimal'; })).toContain('choice and int parameters only');
    expect(problemsOf('scale_degree', (t) => { t.params[1]!.min = 9; })).toContain('whole-number min <= max');
    expect(problemsOf('name_interval', (t) => { t.params[0]!.options = ['C']; })).toContain('2 to 12 different choice options');
  });

  it('a combination the call cannot work out, found by trying every one', () => {
    // Every option but one is a note. The one bad draw in eight would otherwise surface in front of a learner.
    const text = problemsOf('spell_triad', (t) => { t.params[0]!.options = ['C', 'D', 'E', 'F', 'G', 'A', 'Bb', 'H']; });
    expect(text).toContain('Answer call fails for {"root":"H"');
    expect(problemsOf('scale_degree', (t) => { t.params[1]!.max = 8; })).toContain('degrees 1 to 7');
    expect(problemsOf('key_signature', (t) => { t.params[0]!.options!.push('G#'); })).toContain('standard signature');
  });

  it('notes that cannot be drawn or played', () => {
    expect(problemsOf('read_note', (t) => { t.params[0]!.options = ['C', 'D', 'E', 'F', 'G']; })).toContain('need an octave');
    expect(problemsOf('read_note', (t) => { t.params[0]!.options = ['C1', 'D4', 'E4', 'F4', 'G4']; })).toContain('outside C2 to C7');
    expect(problemsOf('transpose', (t) => { t.answer.call = 'show semitones(interval)'; t.constraints = ['note_index > 0']; t.stem = 'How many semitones is it?'; })).toContain('needs at least one note argument');
  });

  it('a listening problem whose stem shows its parameters, and any stem that states its own answer', () => {
    expect(problemsOf('hear_interval', (t) => { t.stem = 'Listen: {low} then a {interval} higher. What is it?'; })).toContain('a "hear" problem must not show its parameters');
    expect(problemsOf('transpose', (t) => { t.answer.call = "interval_between(note, transpose(note, interval))"; t.stem = 'What is the interval of a {interval} above {note}?'; })).toContain('The stem states its own answer');
    expect(problemsOf('name_interval', (t) => { t.stem = 'Name the interval from {low} up to {hi}.'; })).toContain('unknown placeholder');
  });

  it('too few problems, identical answers, or too many combinations to check', () => {
    expect(problemsOf('key_signature', (t) => { t.params[0]!.options = ['C', 'G']; })).toContain('needs at least 5');
    expect(problemsOf('name_interval', (t) => { t.constraints = ['low_index == 1 and high_index == 1']; })).toContain('needs at least 5');
    const same = problemsOf('transpose', (t) => { t.answer.call = "note_name('C')"; t.constraints = ['note_index > 0 and interval_index > 0']; });
    expect(same).toContain('The answers are all identical');
    const big = copy('scale_degree');
    big.params.push({ name: 'k', type: 'int', min: 1, max: 400, step: 1, options: null });
    big.constraints = ['k > 0'];
    expect(checkMusicTemplate(big).problems.join()).toContain(`at most ${MAX_COMBINATIONS} parameter combinations`);
  });

  it('a constraint that cannot be read, or reads a text parameter by name', () => {
    expect(problemsOf('name_interval', (t) => { t.constraints = ['low_index !='] ; })).toContain('cannot parse');
    expect(problemsOf('name_interval', (t) => { t.constraints = ['low != high']; })).toContain('a text parameter is read as <name>_index');
  });

  it('a short run of samples, which can diagnose but never accept', () => {
    const check = checkMusicTemplate(MUSIC_TEMPLATES.name_interval, { samples: 3 });
    expect(check.ok).toBe(false);
    expect(check.samples).toHaveLength(3);
  });

  it('generating from a broken template throws a MusicError, never a draw', () => {
    const t = copy('name_interval');
    t.answer.call = 'nonsense(low, high)';
    expect(() => generateMusicVariant(t, 's')).toThrow(MusicError);
  });
});

describe('found by the independent review', () => {
  it('a "hear" problem may only ask about exactly the notes it plays', () => {
    // This would play one note and ask for another, which nobody could hear.
    expect(problemsOf('transpose', (t) => { t.answer.call = 'hear transpose(note, interval)'; t.params[0]!.options = ['C4', 'D4', 'E4']; t.stem = 'Listen. Which note is it?'; })).toContain('A "hear" call must be interval_between or chord_quality');
    expect(problemsOf('read_note', (t) => { t.answer.call = 'hear note_name(note)'; })).toContain('A "hear" call must be');
    expect(checkMusicTemplate(MUSIC_TEMPLATES.hear_interval).ok).toBe(true);
    expect(checkMusicTemplate(MUSIC_TEMPLATES.hear_chord).ok).toBe(true);
  });

  it('refuses a template whose key cannot be typed', () => {
    // A major third above C double sharp is E double sharp; an augmented fourth above it is F triple sharp, which no answer box takes.
    const text = problemsOf('transpose', (t) => { t.params[0]!.options = ['C##', 'D##', 'F##', 'G##', 'A##']; t.params[1]!.options = ['major third', 'augmented fourth']; });
    expect(text).toContain("can't be typed as an answer");
    expect(problemsOf('transpose', (t) => { t.params[0]!.options = ['C#', 'D#', 'F#', 'G#', 'A#']; })).toBe('');
  });

  it('draws from the allowed combinations, so a constraint that allows few of them never runs out of tries', () => {
    const t = copy('scale_degree');
    t.params.push({ name: 'n', type: 'int', min: 0, max: 19, step: 1, options: null });
    t.constraints = ['n == 0 and tonic_index == 1'];
    // 6 of 720 combinations are allowed. Trying at random would fail on some seeds; picking from the allowed ones cannot.
    expect(checkMusicTemplate(t).problems).toEqual([]);
    const drawn = Array.from({ length: 300 }, (_, i) => generateMusicVariant(t, `sparse:${i}`));
    expect(drawn.every((v) => v.params.n === 0 && v.params.tonic === 'C')).toBe(true);
    expect(new Set(drawn.map((v) => v.params.degree)).size).toBe(6);
    // A constraint that allows nothing is a problem of the template, reported, never thrown.
    const none = copy('scale_degree');
    none.constraints = ['degree > 99'];
    expect(checkMusicTemplate(none).problems.join()).toContain('needs at least 5');
    expect(() => generateMusicVariant(none, 's')).toThrow(MusicError);
  });

  it('offers exactly one right name for every listening problem a template can make', () => {
    for (const name of ['hear_interval', 'hear_chord'] as const) {
      for (const v of draws(name, 80)) {
        const right = variantMusicPublic(v).choices.filter((c) => checkMusicVariantAnswer(v, c.value).status === 'right');
        expect(right.map((c) => c.value)).toEqual([v.answer.value]);
      }
    }
    // A unison is on the list of every name, so a template that can play the same note twice still has an answer.
    const t = copy('hear_interval');
    t.params[1]!.options = ['unison', 'major third', 'perfect fifth', 'octave', 'minor third'];
    expect(checkMusicTemplate(t).problems).toEqual([]);
  });
});
