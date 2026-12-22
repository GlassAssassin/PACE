// From pitch readings to notes (spec/10 §10.2). The browser's detector reports, many times a
// second, a frequency and how clear it was. Here those readings are gated by clarity, smoothed with
// a running median (a detector's commonest mistake is to jump an octave for one reading), and
// grouped into held notes. Pure arithmetic: the same readings always give the same notes.
//
// This is single notes only. Chords can't be told apart reliably from a microphone as they are
// played, so nothing here tries (spec/10 §10.2).

export interface PitchFrame {
  /** ms from the start of the take. */
  t: number;
  hz: number;
  /** 0 to 1: how sure the detector was that this is one steady pitch. */
  clarity: number;
}

export const PITCH_GATE = {
  /** Readings less clear than this are treated as no note at all: noise, breath, a room. */
  minClarity: 0.9,
  /** Roughly C2 to F6: every singing voice and most single-line instruments. */
  minHz: 62,
  maxHz: 1420,
  /** Readings further apart than this are not the same held note. */
  maxGapMs: 140,
  /** A reading further than this from the note so far starts a new note (in semitones). */
  maxDrift: 0.8,
} as const;

export const hzToMidi = (hz: number): number => 69 + 12 * Math.log2(hz / 440);
export const midiToHz = (midi: number): number => 440 * 2 ** ((midi - 69) / 12);

export const median = (values: readonly number[]): number => {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

export interface VoicedFrame {
  t: number;
  /** Pitch as a MIDI number with a fraction: 69.5 is halfway from A4 to B flat. */
  midi: number;
}

/** Keeps the readings that are clearly one pitch in a singable range, in time order. */
export function gateFrames(frames: readonly PitchFrame[]): VoicedFrame[] {
  return frames
    .filter((f) => Number.isFinite(f.t) && Number.isFinite(f.hz) && f.clarity >= PITCH_GATE.minClarity && f.hz >= PITCH_GATE.minHz && f.hz <= PITCH_GATE.maxHz)
    .map((f) => ({ t: f.t, midi: hzToMidi(f.hz) }))
    .sort((a, b) => a.t - b.t);
}

/** A running median over neighboring readings: one stray reading (an octave jump) is outvoted. */
export function medianFilter(frames: readonly VoicedFrame[], window = 5): VoicedFrame[] {
  const half = window >> 1;
  return frames.map((f, i) => {
    // Only neighbors close in time vote: a reading from another note says nothing about this one.
    const near = frames.slice(Math.max(0, i - half), i + half + 1).filter((x) => Math.abs(x.t - f.t) <= PITCH_GATE.maxGapMs * 2);
    return { t: f.t, midi: median(near.map((x) => x.midi)) };
  });
}

export interface HeldNote {
  start: number;
  end: number;
  /** The note's pitch: the median of its readings. */
  midi: number;
  frames: number;
}

/** Groups smoothed readings into held notes. A gap or a move of most of a semitone ends a note. */
export function segmentNotes(frames: readonly VoicedFrame[]): HeldNote[] {
  const notes: HeldNote[] = [];
  let run: VoicedFrame[] = [];
  const close = () => {
    if (run.length >= 3) notes.push({ start: run[0]!.t, end: run.at(-1)!.t, midi: median(run.map((f) => f.midi)), frames: run.length });
    run = [];
  };
  for (const f of frames) {
    const last = run.at(-1);
    if (last && (f.t - last.t > PITCH_GATE.maxGapMs || Math.abs(f.midi - median(run.map((x) => x.midi))) > PITCH_GATE.maxDrift)) close();
    run.push(f);
  }
  close();
  return notes;
}

/** How far a sung pitch is from a target, in cents. With `anyOctave`, the nearest octave of the target is used. */
export function centsOff(midi: number, target: number, anyOctave: boolean): number {
  let diff = midi - target;
  if (anyOctave) diff = diff - 12 * Math.round(diff / 12);
  return diff * 100;
}

export interface PitchReading {
  /** Every held note found, in time order. */
  notes: HeldNote[];
  /** ms covered by clear readings. */
  voicedMs: number;
  /** Clear readings as a share of all readings, 0 to 1. */
  voicedShare: number;
  frames: number;
}

/** Everything the graders need from one take. */
export function readPitch(frames: readonly PitchFrame[]): PitchReading {
  const voiced = medianFilter(gateFrames(frames));
  const notes = segmentNotes(voiced);
  return {
    notes,
    voicedMs: notes.reduce((sum, n) => sum + (n.end - n.start), 0),
    voicedShare: frames.length === 0 ? 0 : voiced.length / frames.length,
    frames: frames.length,
  };
}

/** A note has to be held this long to count as sung, and this long to count within a line of several. */
export const HOLD_MS = { single: 250, inLine: 150 } as const;

export interface PitchMatch {
  target: number;
  /** The held note taken as the learner's attempt at this target; null when none was found. */
  sung: HeldNote | null;
  cents: number | null;
  hit: boolean;
}

/**
 * Matches the notes that were sung, in order, to the notes that were asked for. For each target the
 * first long-enough note within tolerance is a hit; failing that, the nearest long-enough note is
 * reported so the learner can be told how far off it was.
 */
export function matchPitches(notes: readonly HeldNote[], targets: readonly number[], opts: { toleranceCents: number; anyOctave: boolean }): PitchMatch[] {
  const hold = targets.length === 1 ? HOLD_MS.single : HOLD_MS.inLine;
  const long = notes.filter((n) => n.end - n.start >= hold);
  let from = 0;
  return targets.map((target) => {
    const rest = long.slice(from);
    const index = rest.findIndex((n) => Math.abs(centsOff(n.midi, target, opts.anyOctave)) <= opts.toleranceCents);
    if (index !== -1) {
      const sung = rest[index]!;
      from += index + 1;
      return { target, sung, cents: centsOff(sung.midi, target, opts.anyOctave), hit: true };
    }
    // The nearest thing to it, for the feedback. It does not use up a note.
    const nearest = [...rest].sort((a, b) => Math.abs(centsOff(a.midi, target, opts.anyOctave)) - Math.abs(centsOff(b.midi, target, opts.anyOctave)))[0] ?? null;
    return { target, sung: nearest, cents: nearest ? centsOff(nearest.midi, target, opts.anyOctave) : null, hit: false };
  });
}
