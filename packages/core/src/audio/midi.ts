// Scoring what was played on a MIDI keyboard (spec/10 §10.3): the notes, their timing and how hard
// the keys were pressed. A keyboard reports exactly which keys went down and when, so chords are
// scored here; from a microphone they are not attempted.
import type { MidiNote } from './schema';

export interface ExpectedChord {
  /** When it begins, in ms from the first beat. */
  at: number;
  /** MIDI numbers. */
  notes: number[];
}

export interface MidiScore {
  /** Notes asked for, counting each note of a chord. */
  expected: number;
  hits: number;
  /** Notes played that matched nothing. */
  extras: number;
  /** Right notes played at the wrong moment (strict timing only). */
  mistimed: number;
  /** The mean key speed of the matched notes, 1 to 127; null when none matched. */
  meanVelocity: number | null;
  /** False when every note came with the same key speed: the keyboard does not report how hard keys are pressed. */
  velocitySensitive: boolean;
}

/** Notes that begin within this many ms of each other are one chord. */
export const CHORD_SPREAD_MS = 70;

const velocityStats = (notes: readonly MidiNote[], all: readonly MidiNote[]): Pick<MidiScore, 'meanVelocity' | 'velocitySensitive'> => ({
  meanVelocity: notes.length === 0 ? null : Math.round(notes.reduce((sum, n) => sum + n.velocity, 0) / notes.length),
  // One note can't show a range; several all at one speed means a keyboard with no touch response.
  velocitySensitive: all.length < 3 || new Set(all.map((n) => n.velocity)).size > 1,
});

/**
 * With the count: each expected note must be played within the tolerance of its moment. `played`
 * times are in ms from the first beat, already corrected for the device's delay.
 */
export function scoreMidiStrict(expected: readonly ExpectedChord[], played: readonly MidiNote[], toleranceMs: number): MidiScore {
  const used = new Set<number>();
  let hits = 0;
  let mistimed = 0;
  const matched: MidiNote[] = [];
  for (const chord of expected) {
    for (const midi of chord.notes) {
      let best = -1;
      for (let i = 0; i < played.length; i++) {
        const p = played[i]!;
        if (used.has(i) || p.midi !== midi) continue;
        const off = Math.abs(p.t_ms - chord.at);
        if (off <= toleranceMs && (best === -1 || off < Math.abs(played[best]!.t_ms - chord.at))) best = i;
      }
      if (best !== -1) {
        used.add(best);
        hits++;
        matched.push(played[best]!);
      }
    }
  }
  // A right note at the wrong moment is said so, not called a wrong note.
  const leftover = played.filter((_, i) => !used.has(i));
  const wanted = expected.flatMap((c) => c.notes);
  const spare = [...wanted];
  for (const m of matched) spare.splice(spare.indexOf(m.midi), 1);
  for (const p of leftover) {
    const at = spare.indexOf(p.midi);
    if (at !== -1) {
      spare.splice(at, 1);
      mistimed++;
    }
  }
  return { expected: wanted.length, hits, extras: leftover.length - mistimed, mistimed, ...velocityStats(matched, played) };
}

/** What was played, grouped into moments: notes that begin together are one chord. */
export function groupChords(played: readonly MidiNote[]): MidiNote[][] {
  const sorted = [...played].sort((a, b) => a.t_ms - b.t_ms);
  const groups: MidiNote[][] = [];
  for (const n of sorted) {
    const last = groups.at(-1);
    if (last && n.t_ms - last[0]!.t_ms <= CHORD_SPREAD_MS) last.push(n);
    else groups.push([n]);
  }
  return groups;
}

/**
 * At any speed: the right notes in the right order. The played moments are lined up against the
 * expected ones (the longest run they share, in order), and each lined-up pair is compared note by note.
 */
export function scoreMidiFree(expected: readonly ExpectedChord[], played: readonly MidiNote[]): MidiScore {
  const groups = groupChords(played);
  const overlap = (chord: ExpectedChord, group: MidiNote[]): number => {
    const pool = group.map((n) => n.midi);
    let n = 0;
    for (const midi of chord.notes) {
      const at = pool.indexOf(midi);
      if (at !== -1) {
        pool.splice(at, 1);
        n++;
      }
    }
    return n;
  };
  // best[i][j]: the most notes that can be matched using the first i expected moments and the first j played ones.
  const best: number[][] = Array.from({ length: expected.length + 1 }, () => new Array<number>(groups.length + 1).fill(0));
  for (let i = 1; i <= expected.length; i++) {
    for (let j = 1; j <= groups.length; j++) {
      best[i]![j] = Math.max(best[i - 1]![j]!, best[i]![j - 1]!, best[i - 1]![j - 1]! + overlap(expected[i - 1]!, groups[j - 1]!));
    }
  }
  // Walk back to find which played notes were the matched ones, for the key speed.
  const matched: MidiNote[] = [];
  let [i, j] = [expected.length, groups.length];
  while (i > 0 && j > 0) {
    const here = best[i]![j]!;
    if (here === best[i - 1]![j]!) i--;
    else if (here === best[i]![j - 1]!) j--;
    else {
      const pool = [...groups[j - 1]!];
      for (const midi of expected[i - 1]!.notes) {
        const at = pool.findIndex((n) => n.midi === midi);
        if (at !== -1) matched.push(...pool.splice(at, 1));
      }
      i--;
      j--;
    }
  }
  const total = expected.reduce((sum, c) => sum + c.notes.length, 0);
  const hits = best[expected.length]![groups.length]!;
  return { expected: total, hits, extras: Math.max(0, played.length - hits), mistimed: 0, ...velocityStats(matched, played) };
}

/** From 0 to 1: notes hit, less the extras, over the notes asked for. */
export const midiFraction = (s: Pick<MidiScore, 'hits' | 'extras' | 'expected'>): number => (s.expected === 0 ? 0 : Math.max(0, Math.min(1, (s.hits - s.extras) / s.expected)));

/** Key speeds, 1 to 127: at or under `soft` is soft, at or over `loud` is loud. */
export const DYNAMICS = { soft: 64, loud: 80 } as const;

/** True when the playing was as soft or as loud as asked. Null when the keyboard can't say. */
export function dynamicsOk(score: Pick<MidiScore, 'meanVelocity' | 'velocitySensitive'>, asked: 'any' | 'soft' | 'loud'): boolean | null {
  if (asked === 'any') return true;
  if (!score.velocitySensitive || score.meanVelocity === null) return null;
  return asked === 'soft' ? score.meanVelocity <= DYNAMICS.soft : score.meanVelocity >= DYNAMICS.loud;
}
