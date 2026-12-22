import { describe, expect, it } from 'vitest';
import { checkNotation, describeNotation, notationScope, notationView, playEvents, rhythmSpec, soundView, toAbc } from './notation';
import { notationSchema, type NotationSpec } from './schema';

const spec = (over: Partial<NotationSpec> = {}): NotationSpec => ({
  clef: 'treble',
  key: 'C',
  meter: '4/4',
  tempo: 90,
  events: [
    { notes: ['C4'], duration: 'q' },
    { notes: ['E4'], duration: 'q' },
    { notes: ['G4'], duration: 'h' },
  ],
  ...over,
});
const body = (s: NotationSpec): string => toAbc(s).split('\n').at(-1)!;

describe('the notation spec', () => {
  it('accepts a plain spec and refuses anything it does not name', () => {
    expect(notationSchema.safeParse(spec()).success).toBe(true);
    const bad: unknown[] = [
      { ...spec(), abc: 'X:1' },
      { ...spec(), html: '<script>alert(1)</script>' },
      { ...spec(), clef: 'alto' },
      { ...spec(), key: 'H' },
      { ...spec(), key: 'C major' },
      { ...spec(), meter: '5/4' },
      { ...spec(), tempo: 20 },
      { ...spec(), tempo: 90.5 },
      { ...spec(), events: [] },
      { ...spec(), events: [{ notes: ['C4'], duration: 'q', lyric: 'la' }] },
      { ...spec(), events: [{ notes: ['C'], duration: 'q' }] },
      { ...spec(), events: [{ notes: ['c4'], duration: 'q' }] },
      { ...spec(), events: [{ notes: ['C4"]|[K:G'], duration: 'q' }] },
      { ...spec(), events: [{ notes: ['C###4'], duration: 'q' }] },
      { ...spec(), events: [{ notes: ['C4'], duration: 'x' }] },
      { ...spec(), events: [{ notes: Array.from({ length: 7 }, () => 'C4'), duration: 'q' }] },
      { ...spec(), events: Array.from({ length: 49 }, () => ({ notes: ['C4'], duration: 'q' })) },
    ];
    for (const b of bad) expect(notationSchema.safeParse(b).success, JSON.stringify(b).slice(0, 80)).toBe(false);
  });

  it('finds what the schema cannot say', () => {
    expect(checkNotation(spec())).toEqual([]);
    expect(checkNotation(spec({ key: 'G#' })).join()).toContain('no standard key signature');
    expect(checkNotation(spec({ events: [{ notes: ['C1'], duration: 'q' }] })).join()).toContain('outside C2 to C7');
    expect(checkNotation(spec({ events: [{ notes: ['E4', 'C4', 'G4'], duration: 'q' }] })).join()).toContain('from the lowest up');
    expect(checkNotation(spec({ events: [{ notes: ['C4', 'C4'], duration: 'q' }] })).join()).toContain('listed twice');
    expect(checkNotation(spec({ events: [{ notes: [], duration: 'q' }] })).join()).toContain('nothing but rests');
  });
});

describe('ABC text', () => {
  it('writes the header, the lengths and the bar lines', () => {
    expect(toAbc(spec())).toBe(['X:1', 'L:1/16', 'M:4/4', 'K:C clef=treble', 'C4 E4 G8 |]'].join('\n'));
    expect(toAbc(spec({ clef: 'bass', key: 'F#m', meter: null })).split('\n').slice(2, 4)).toEqual(['M:none', 'K:F#m clef=bass']);
    const twoBars = spec({ events: ['C4', 'D4', 'E4', 'F4', 'G4'].map((n) => ({ notes: [n], duration: 'q' as const })) });
    expect(body(twoBars)).toBe('C4 D4 E4 F4 | G4 |]');
  });

  it('writes octaves as ABC does: C4 is "C", C5 is "c", C3 is "C,"', () => {
    const s = spec({ meter: null, events: ['C2', 'C3', 'C4', 'C5', 'C6', 'B4'].map((n) => ({ notes: [n], duration: 'q' as const })) });
    expect(body(s)).toBe("C,,4 C,4 C4 c4 c'4 B4 |]");
  });

  it('writes chords, rests and beams', () => {
    const s = spec({ events: [{ notes: ['C4', 'E4', 'G4'], duration: 'h' }, { notes: [], duration: 'q' }, { notes: ['D4'], duration: 'e' }, { notes: ['E4'], duration: 'e' }] });
    expect(body(s)).toBe('[CEG]8 z4 D2E2 |]');
    expect(body(spec({ events: [{ notes: ['C4'], duration: 'q.' }, { notes: ['D4'], duration: 'e' }, { notes: ['E4'], duration: 's' }, { notes: ['F4'], duration: 'e.' }, { notes: ['A4'], duration: 'q' }, { notes: ['G4'], duration: 'w' }] }))).toBe('C6D2 EF3 A4 | G16 |]');
  });

  it('leaves out an accidental the key signature already gives, and writes every other one', () => {
    // G major has F sharp: F#4 needs no mark, F natural does.
    const g = spec({ key: 'G', meter: null, events: ['F#4', 'F4', 'G4'].map((n) => ({ notes: [n], duration: 'q' as const })) });
    expect(body(g)).toBe('F4 =F4 G4 |]');
    // In C every sharp and flat is written, double ones too.
    const c = spec({ meter: null, events: ['F#4', 'Bb4', 'C##5', 'Ebb4'].map((n) => ({ notes: [n], duration: 'q' as const })) });
    expect(body(c)).toBe('^F4 _B4 ^^c4 __E4 |]');
    // F major has B flat.
    expect(body(spec({ key: 'F', meter: null, events: [{ notes: ['Bb4'], duration: 'q' }, { notes: ['B4'], duration: 'q' }] }))).toBe('B4 =B4 |]');
  });

  it('cancels an accidental later in the bar, and starts each bar from the key signature', () => {
    const s = spec({ events: ['F#4', 'F4', 'F#4', 'F#4', 'F#4'].map((n) => ({ notes: [n], duration: 'q' as const })) });
    // ^F, then a natural, then the sharp again, then nothing (it stands); the next bar marks it afresh.
    expect(body(s)).toBe('^F4 =F4 ^F4 F4 | ^F4 |]');
    // The same letter in another octave gets a reminder, whichever way a renderer carries accidentals.
    const octaves = spec({ meter: null, events: ['F#4', 'F5'].map((n) => ({ notes: [n], duration: 'q' as const })) });
    expect(body(octaves)).toBe('^F4 =f4 |]');
  });

  it('never lets text from a spec into the ABC: only notes, lengths and bar lines', () => {
    const abc = toAbc(spec({ key: 'Bb', events: [{ notes: ['C#4', 'Eb5'], duration: 'e.' }, { notes: [], duration: 's' }] }));
    expect(abc.split('\n').at(-1)).toMatch(/^[A-Ga-gz,'^_=\[\]0-9| ]+$/);
  });
});

describe('the description in words', () => {
  it('says the clef, the key, the time and each note with its length', () => {
    expect(describeNotation(spec())).toBe('Treble clef, key of C major, 4 4 time. C 4, quarter note; E 4, quarter note; G 4, half note.');
    expect(describeNotation(spec({ clef: 'bass', key: 'F#m', meter: null, events: [{ notes: ['F#2', 'A2', 'C#3'], duration: 'w' }, { notes: [], duration: 'q.' }] }))).toBe(
      'Bass clef, key of F sharp minor. F sharp 2, A 2 and C sharp 3 together, whole note; dotted quarter rest.',
    );
    expect(describeNotation(spec({ key: 'Bb', events: [{ notes: ['Bb4', 'D5'], duration: 'e' }] }))).toContain('B flat 4 and D 5 together, eighth note');
  });
});

describe('what is played', () => {
  it('gives each note its time in beats and its MIDI number', () => {
    expect(playEvents(spec())).toEqual([
      { at: 0, beats: 1, midi: [60] },
      { at: 1, beats: 1, midi: [64] },
      { at: 2, beats: 2, midi: [67] },
    ]);
    const s = spec({ events: [{ notes: ['C4', 'E4', 'G4'], duration: 'q.' }, { notes: [], duration: 'e' }, { notes: ['B#3'], duration: 's' }] });
    expect(playEvents(s)).toEqual([
      { at: 0, beats: 1.5, midi: [60, 64, 67] },
      { at: 1.5, beats: 0.5, midi: [] },
      { at: 2, beats: 0.25, midi: [60] },
    ]);
  });

  it('sends a listening question the sound alone: no names, nothing to draw', () => {
    const sound = soundView(spec());
    expect(Object.keys(sound).sort()).toEqual(['events', 'tempo']);
    expect(JSON.stringify(sound)).not.toMatch(/[A-G]\d|abc|clef/);
    const view = notationView(spec());
    expect(view.abc).toContain('K:C');
    expect(view.description).toContain('C 4');
    expect(view.events).toEqual(sound.events);
  });

  it('draws a rhythm on one pitch', () => {
    const r = rhythmSpec(['q', 'e', 'e', 'rq', 'h']);
    expect(checkNotation(r)).toEqual([]);
    expect(body(r)).toBe('B4 B2B2 z4 B8 |]');
  });
});

describe('what a call may read from the staff', () => {
  it('names each entry, every note in order, and the rhythm', () => {
    const s = spec({ events: [{ notes: ['C4'], duration: 'q' }, { notes: [], duration: 'e' }, { notes: ['E4', 'G4'], duration: 'h' }] });
    expect(notationScope(s)).toEqual({ notes: ['C4', 'E4', 'G4'], rhythm: ['q', 're', 'h'], e1: 'C4', e3: ['E4', 'G4'] });
  });
});
