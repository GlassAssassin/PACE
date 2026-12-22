import { describe, expect, it } from 'vitest';
import { exerciseSchema, responseSchema, type Asset } from '../content/exercise';
import { gradeDeterministic } from '../grading/deterministic';
import { publicExercise } from '../lessons/session';
import { checkMusicExercise, computeMusicKey, gradeMusic, musicAnswerText, musicChoices, musicReveal, publicAssets, publicMusic, readNotationAsset, rhythmWords, type MusicExercise } from './exercise';
import type { NotationSpec } from './schema';
import { formatValue } from './theory';

const shared = { node_id: 'n1', difficulty: 4, assets: [], accept: [], rubric: [], hints: [], explanation_md: '', distractor_feedback: [], misconception_tags: [], solicit_explanation: false, sources: [], est_minutes: 1 };
const row = (notes: string[][], duration: NotationSpec['events'][number]['duration'] = 'h', over: Partial<NotationSpec> = {}): NotationSpec => ({ clef: 'treble', key: 'C', meter: null, tempo: 80, events: notes.map((n) => ({ notes: n, duration })), ...over });

const theory = (call: string, key: string): MusicExercise => ({ ...shared, id: 'e1', type: 'music_theory', prompt_md: 'A question in words.', answer: { call, key } });
const read = (notation: NotationSpec, call: string, key: string): MusicExercise => ({ ...shared, id: 'e2', type: 'notation_read', prompt_md: 'Look at the staff.', notation, answer: { call, key } });
const ear = (sound: NotationSpec, call: string, key: string, choices: string[] = []): MusicExercise => ({ ...shared, id: 'e3', type: 'ear_training', prompt_md: 'Listen.', sound, choices, answer: { call, key } });
const issuesOf = (e: MusicExercise): string[] => {
  const issues: string[] = [];
  checkMusicExercise('exercises.x', e, issues);
  return issues;
};

describe('the three music exercise types', () => {
  it('are part of the shared exercise shape, and refuse fields it does not name', () => {
    expect(exerciseSchema.safeParse(theory("transpose('D', 'major third')", 'F#')).success).toBe(true);
    expect(exerciseSchema.safeParse(read(row([['C4'], ['G4']]), 'interval_between(e1, e2)', 'perfect fifth')).success).toBe(true);
    expect(exerciseSchema.safeParse(ear(row([['C4'], ['E4']]), 'interval_between(e1, e2)', 'major third', ['major third', 'minor third'])).success).toBe(true);
    // A spec with a field of its own invention is refused: nothing but notes and lengths gets through.
    const withAbc = { ...read(row([['C4']]), 'note_name(e1)', 'C4'), notation: { ...row([['C4']]), abc: 'X:1' } };
    expect(exerciseSchema.safeParse(withAbc).success).toBe(false);
    expect(exerciseSchema.safeParse({ ...ear(row([['C4']]), 'note_name(e1)', 'C4'), choices: Array.from({ length: 14 }, (_, i) => `c${i}`) }).success).toBe(false);
    expect(responseSchema.safeParse({ type: 'ear_training', text: '', skipped: true, plays: 3 }).success).toBe(true);
    expect(responseSchema.safeParse({ type: 'music_theory', text: 'x'.repeat(301) }).success).toBe(false);
  });

  it('work the key out from the call, reading the notes of the staff or the sound by position', () => {
    expect(formatValue(computeMusicKey(theory("chord_notes('E', 'major')", 'whatever the lesson says')))).toBe('E G# B');
    expect(formatValue(computeMusicKey(read(row([['D4'], ['A4']]), 'interval_between(e1, e2)', '')))).toBe('perfect fifth');
    expect(formatValue(computeMusicKey(read(row([['F4', 'A4', 'C5']], 'w'), 'chord_quality(e1)', '')))).toBe('major');
    expect(formatValue(computeMusicKey(ear(row([['C4'], ['D4'], ['E4'], ['C4']], 'q'), "scale_degrees('C', 'major', notes)", '')))).toBe('1 2 3 1');
    expect(formatValue(computeMusicKey(ear(row([['B4'], ['B4'], [], ['B4']], 'q'), 'rhythm_of(rhythm)', '')))).toBe('q q rq q');
    // The answer shown to a learner is the computed one, whatever the lesson stated.
    expect(musicAnswerText(theory("chord_notes('E', 'major')", 'E G B'))).toBe('E G# B');
  });
});

describe('grading', () => {
  it('grades against the computed key, never the stated one', () => {
    const lying = theory("chord_notes('E', 'major')", 'E G B');
    expect(gradeMusic(lying, { text: 'E G B' })).toMatchObject({ correct: false, key: 'E G# B' });
    expect(gradeMusic(lying, { text: 'E G# B' })).toMatchObject({ correct: true, unreadable: false, skipped: false, blank: false, note: null });
  });

  it('tells a miss, a near miss, a blank and unreadable text apart', () => {
    const e = theory("transpose('D', 'major third')", 'F#');
    expect(gradeMusic(e, { text: 'G' })).toMatchObject({ correct: false, unreadable: false, note: null });
    expect(gradeMusic(e, { text: 'Gb' })).toMatchObject({ correct: false, unreadable: false, note: expect.stringContaining('right sound under a different name') });
    expect(gradeMusic(e, { text: '  ' })).toMatchObject({ correct: false, unreadable: false, blank: true });
    expect(gradeMusic(e, { text: 'the black key' })).toMatchObject({ correct: false, unreadable: true, note: expect.stringContaining('Type a note name') });
  });

  it('compares a written answer by spelling and a heard one by sound', () => {
    const written = read(row([['C4'], ['F#4']]), 'interval_between(e1, e2)', 'augmented fourth');
    const heard = ear(row([['C4'], ['F#4']]), 'interval_between(e1, e2)', 'tritone');
    expect(gradeMusic(written, { text: 'diminished fifth' }).correct).toBe(false);
    expect(gradeMusic(heard, { text: 'diminished fifth' }).correct).toBe(true);
    expect(gradeMusic(heard, { text: 'tritone' }).correct).toBe(true);
    expect(gradeMusic(written, { text: 'tritone' }).correct).toBe(false);
  });

  it('lets only a listening question be skipped, and a skip is not a wrong answer', () => {
    const heard = ear(row([['C4'], ['E4']]), 'interval_between(e1, e2)', 'major third');
    expect(gradeMusic(heard, { text: '', skipped: true })).toEqual({ correct: false, unreadable: false, skipped: true, blank: true, note: null, key: 'major third' });
    // On a written question the flag means nothing: a blank is a blank.
    expect(gradeMusic(theory("transpose('D', 'major third')", 'F#'), { text: '', skipped: true })).toMatchObject({ skipped: false, blank: true, correct: false });
  });

  it('is what the shared grader uses for these types', () => {
    const e = theory("key_signature('A', 'major')", '3 sharps');
    const right = gradeDeterministic(e, { type: 'music_theory', text: 'three sharps' });
    expect(right).toMatchObject({ correct: true, score: 1, blank: false, music: { correct: true, key: '3 sharps' } });
    const wrong = gradeDeterministic(e, { type: 'music_theory', text: '3 flats' });
    expect(wrong).toMatchObject({ correct: false, score: 0, music: { note: expect.stringContaining('sharps or flats') } });
    const skipped = gradeDeterministic(ear(row([['C4'], ['E4']]), 'interval_between(e1, e2)', 'major third'), { type: 'ear_training', text: '', skipped: true });
    expect(skipped).toMatchObject({ correct: false, blank: false, music: { skipped: true } });
  });
});

describe('the lesson checks for one exercise', () => {
  it('pass a right key and refuse a wrong one, by the rule for its kind', () => {
    expect(issuesOf(theory("chord_notes('D', 'major')", 'D F# A'))).toEqual([]);
    expect(issuesOf(theory("chord_notes('D', 'major')", 'D F A'))).toEqual(['exercises.x.answer.key: "D F A" disagrees with what code computes for chord_notes(\'D\', \'major\'), which is "D F# A"']);
    expect(issuesOf(theory("chord_notes('D', 'major')", 'D Gb A'))).toHaveLength(1);
    // A heard key may use any name for the sound; a written one may not.
    expect(issuesOf(ear(row([['C4'], ['F#4']]), 'interval_between(e1, e2)', 'tritone'))).toEqual([]);
    expect(issuesOf(read(row([['C4'], ['F#4']]), 'interval_between(e1, e2)', 'tritone'))).toHaveLength(1);
    // A key with an octave is satisfied by the note name alone, but not by another octave.
    expect(issuesOf(read(row([['C5']]), 'note_name(e1)', 'C'))).toEqual([]);
    expect(issuesOf(read(row([['C5']]), 'note_name(e1)', 'C4'))).toHaveLength(1);
  });

  it('refuse a call that cannot be worked out, and notation that cannot be drawn', () => {
    expect(issuesOf(theory('made_up(1)', 'x'))).toEqual([expect.stringContaining('exercises.x.answer.call: "made_up" is not one of the music calls')]);
    expect(issuesOf(theory('interval_between(e1, e2)', 'x'))).toEqual([expect.stringContaining('nothing here is called "e1"')]);
    expect(issuesOf(read(row([['C4'], ['G6']]), 'interval_between(e1, e2)', 'x'))).toEqual([expect.stringContaining('more than an octave apart')]);
    expect(issuesOf(read(row([['E4', 'C4', 'G4']], 'w'), 'chord_quality(e1)', 'major')).join()).toContain('exercises.x.notation.events.0.notes: list a chord\'s notes from the lowest up');
    expect(issuesOf(ear(row([['C1'], ['E4']]), 'interval_between(e1, e2)', 'x')).join()).toContain('exercises.x.sound.events.0.notes.0: "C1" is outside C2 to C7');
  });

  it('hold a listening question\'s key to what is played: the call reads every sounding entry and names no note of its own', () => {
    const sound = row([['C4'], ['E4']]);
    // The sound is a major third; a call about two other notes would grade something nobody heard.
    const unrelated = issuesOf(ear(sound, "interval_between('C4', 'G4')", 'perfect fifth'));
    expect(unrelated.join('\n')).toContain('must read everything that is played (e1, e2, or "notes", or "rhythm")');
    expect(unrelated.join('\n')).toContain('"C4" is a note that is not played');
    expect(issuesOf(ear(sound, "interval_between(e1, 'G4')", 'perfect fifth')).join('\n')).toContain('"G4" is a note that is not played');
    expect(issuesOf(ear(sound, 'note_name(e1)', 'C4')).join('\n')).toContain('must read everything that is played');
    expect(issuesOf(ear(row([['C4']]), "interval_between(e1, transpose(e1, 'major third'))", 'major third'))).toEqual([]);
    // The tonic of a scale is context, not a note to be heard.
    expect(issuesOf(ear(row([['C4'], ['D4'], ['E4']], 'q'), "scale_degrees('C', 'major', notes)", '1 2 3'))).toEqual([]);
    // A written question may name whatever notes it likes.
    expect(issuesOf(theory("interval_between('C4', 'G4')", 'perfect fifth'))).toEqual([]);
  });

  it('refuse notation on a listening question, and never send it even so', () => {
    const shown: Asset = { kind: 'notation', content: JSON.stringify(row([['C4'], ['E4']])), alt_text: null, language: null };
    const e = { ...ear(row([['C4'], ['E4']]), 'interval_between(e1, e2)', 'major third'), assets: [shown] };
    expect(issuesOf(e)).toEqual(["exercises.x.assets: a listening question can't carry notation; it would show what is to be heard"]);
    expect(publicExercise(e, 'seed').assets).toEqual([]);
    // The same asset on a question about a staff is sent, as ABC.
    const read1 = { ...read(row([['C4'], ['E4']]), 'interval_between(e1, e2)', 'major third'), assets: [shown] };
    expect(publicExercise(read1, 'seed').assets[0]!.content).toContain('"abc"');
  });

  it('hold a listening question\'s choices to exactly one right answer, and a rhythm to having choices', () => {
    const sound = row([['C4'], ['E4']]);
    expect(issuesOf(ear(sound, 'interval_between(e1, e2)', 'major third', ['minor third', 'major third', 'perfect fifth']))).toEqual([]);
    expect(issuesOf(ear(sound, 'interval_between(e1, e2)', 'major third', ['minor third', 'perfect fifth'])).join()).toContain('found 0');
    expect(issuesOf(ear(sound, 'interval_between(e1, e2)', 'major third', ['major third', 'M3'])).join()).toContain('found 2');
    const rhythm = row([['B4'], ['B4'], ['B4']], 'q');
    expect(issuesOf(ear(rhythm, 'rhythm_of(rhythm)', 'q q q'))).toEqual(['exercises.x.choices: a rhythm question needs at least two rhythms to pick from']);
    expect(issuesOf(ear(rhythm, 'rhythm_of(rhythm)', 'q q q', ['q q q', 'q e e q']))).toEqual([]);
  });
});

describe('what the browser is sent', () => {
  it('for a written question: how to answer, and nothing else', () => {
    const view = publicMusic(theory("transpose('D', 'major third')", 'F#'), 'seed');
    expect(view).toEqual({ answer_kind: 'note', input_hint: 'Type a note name, such as F# or Bb.', notation: null, sound: null, choices: [], hearing: false });
  });

  it('for a question about notation: the staff as ABC, in words and as notes to play', () => {
    const view = publicMusic(read(row([['D4'], ['A4']]), 'interval_between(e1, e2)', 'perfect fifth'), 'seed');
    expect(view.notation).toEqual({
      tempo: 80,
      events: [{ at: 0, beats: 2, midi: [62] }, { at: 2, beats: 2, midi: [69] }],
      abc: ['X:1', 'L:1/16', 'M:none', 'K:C clef=treble', 'D8 A8 |]'].join('\n'),
      description: 'Treble clef, key of C major. D 4, half note; A 4, half note.',
    });
    expect(view).toMatchObject({ answer_kind: 'interval', sound: null, choices: [], hearing: false });
    expect(JSON.stringify(view)).not.toContain('perfect fifth');
  });

  it('for a listening question: times and pitches only, with the names to pick from in a fixed order', () => {
    const e = ear(row([['C4'], ['E4']]), 'interval_between(e1, e2)', 'major third', ['perfect fifth', 'M3', 'minor third']);
    const view = publicMusic(e, 'seed');
    expect(view.sound).toEqual({ tempo: 80, events: [{ at: 0, beats: 2, midi: [60] }, { at: 2, beats: 2, midi: [64] }] });
    expect(view.notation).toBeNull();
    expect(view.hearing).toBe(true);
    // By size, whatever order the lesson wrote them in, and in words whatever form it used.
    expect(view.choices).toEqual([
      { value: 'minor third', label: 'minor third', notation: null },
      { value: 'major third', label: 'major third', notation: null },
      { value: 'perfect fifth', label: 'perfect fifth', notation: null },
    ]);
    expect(JSON.stringify(view)).not.toMatch(/C4|E4|abc|clef|interval_between/);
    // Once it is over, what was played can be drawn and read.
    expect(musicReveal(e)!.description).toBe('Treble clef, key of C major. C 4, half note; E 4, half note.');
    expect(musicReveal(theory("transpose('D', 'major third')", 'F#'))).toBeNull();
  });

  it('offers every interval or every chord quality when a listening question lists none', () => {
    expect(publicMusic(ear(row([['C4'], ['E4']]), 'interval_between(e1, e2)', 'major third'), 's').choices.map((c) => c.value)).toEqual([
      'unison', 'minor second', 'major second', 'minor third', 'major third', 'perfect fourth', 'tritone', 'perfect fifth', 'minor sixth', 'major sixth', 'minor seventh', 'major seventh', 'octave',
    ]);
    // One name for every size from nothing to an octave, so whatever two notes are played, exactly one is right.
    const same = ear(row([['C4'], ['C4']]), 'interval_between(e1, e2)', 'unison');
    expect(issuesOf(same)).toEqual([]);
    expect(gradeMusic(same, { text: 'unison' }).correct).toBe(true);
    for (let semitones = 0; semitones <= 12; semitones++) {
      const upper = ['C4', 'Db4', 'D4', 'Eb4', 'E4', 'F4', 'F#4', 'G4', 'Ab4', 'A4', 'Bb4', 'B4', 'C5'][semitones]!;
      const e = ear(row([['C4'], [upper]]), 'interval_between(e1, e2)', 'x');
      const right = publicMusic(e, 's').choices.filter((c) => gradeMusic(e, { text: c.value }).correct);
      expect(right, upper).toHaveLength(1);
    }
    expect(publicMusic(ear(row([['D4', 'F4', 'A4']], 'w'), 'chord_quality(e1)', 'minor'), 's').choices.map((c) => c.value)).toEqual([
      'major', 'minor', 'diminished', 'augmented', 'dominant seventh', 'major seventh', 'minor seventh', 'half-diminished', 'diminished seventh',
    ]);
    // A melody is typed: there is no list to pick from.
    expect(publicMusic(ear(row([['C4'], ['D4']], 'q'), "scale_degrees('C', 'major', notes)", '1 2'), 's').choices).toEqual([]);
  });

  it('draws each rhythm choice, names it in words, and shuffles by the seed alone', () => {
    const choices = musicChoices('rhythm', ['q q e e q', 'q e e q q', 'e e q q q'], 'seed-a');
    expect(choices.map((c) => c.value).sort()).toEqual(['e e q q q', 'q e e q q', 'q q e e q']);
    const one = choices.find((c) => c.value === 'q q e e q')!;
    expect(one.label).toBe('quarter, quarter, eighth, eighth, quarter');
    expect(one.notation!.abc).toContain('B4 B4 B2B2 B4 |]');
    expect(musicChoices('rhythm', ['q q e e q', 'q e e q q', 'e e q q q'], 'seed-a')).toEqual(choices);
    const orders = new Set(Array.from({ length: 12 }, (_, i) => musicChoices('rhythm', ['q q e e q', 'q e e q q', 'e e q q q'], `s${i}`).map((c) => c.value).join('|')));
    expect(orders.size).toBeGreaterThan(1);
    expect(rhythmWords(['q', 'rq', 'h.'])).toBe('quarter, quarter rest, dotted half');
  });
});

describe('notation as an asset', () => {
  const asset = (content: string): Asset => ({ kind: 'notation', content, alt_text: null, language: null });
  const spec = row([['C4'], ['E4']]);

  it('leaves the server as ABC, a description and notes to play; other assets pass through untouched', () => {
    const diagram: Asset = { kind: 'mermaid', content: 'graph LR; A-->B', alt_text: 'A leads to B.', language: null };
    const [out, same] = publicAssets([asset(JSON.stringify(spec)), diagram]);
    expect(same).toBe(diagram);
    expect(out!.kind).toBe('notation');
    expect(out!.alt_text).toBe('Treble clef, key of C major. C 4, half note; E 4, half note.');
    expect(JSON.parse(out!.content)).toEqual({ tempo: 80, events: [{ at: 0, beats: 2, midi: [60] }, { at: 2, beats: 2, midi: [64] }], abc: 'X:1\nL:1/16\nM:none\nK:C clef=treble\nC8 E8 |]', description: out!.alt_text });
  });

  it('refuses content that is not a notation spec, with the reason', () => {
    expect(readNotationAsset(JSON.stringify(spec))).toEqual({ spec, problem: null });
    expect(readNotationAsset('X:1\nK:C\nCEG').problem).toBe('content must be a notation spec written as JSON');
    expect(readNotationAsset('{"clef":"treble"}').problem).toMatch(/key|events|tempo/);
    expect(readNotationAsset(JSON.stringify({ ...spec, script: 'alert(1)' })).problem).toMatch(/Unrecognized key/i);
    expect(readNotationAsset(JSON.stringify(row([['C1']]))).problem).toContain('outside C2 to C7');
    // Whatever a stored asset holds, the browser gets something it can show safely.
    expect(publicAssets([asset('not json')])[0]).toMatchObject({ content: '{}', alt_text: 'This notation could not be drawn.' });
  });
});
