// The stroke-order exercise (`handwriting_stroke`; spec/10 §10.7), in the shared exercise shape.
//
// A lesson names the script and the character or characters to write, and says whether the
// learner traces a faint outline or writes on an empty square. That is all a lesson may say: the
// strokes, their order and their direction come from the installed stroke data (`data.ts`,
// `store.ts`), and code checks each stroke against them (`match.ts`). There is no answer key in
// the exercise, so a model can never supply a stroke order.
//
// A lesson holds this type as practice and as a check from memory. Outside a lesson the check from
// memory may be asked again: by a review card that points at it, by a placement question answered
// by doing, by a level exam's performance item and by a transfer question in the taught form.
// Everywhere it is the same exercise, checked by the same code against the same data.
import { z } from 'zod';
import { sharedExerciseFields } from '../content/exercise';
import { strokeSchema, type Stroke } from '../media/strokes';
import { createRng } from '../random';
import { charsOf, directionWords, placeWords, resample, shapeWords, STROKE_SCRIPT_NAMES, STROKE_SCRIPTS, type Point, type StrokeChar, type StrokeScript } from './data';

export const STROKE_TYPE = 'handwriting_stroke';
/** An exercise asks for at most this many characters, written one after another. */
export const MAX_STROKE_CHARS = 4;
/** Strokes drawn for one character: in practice every try is kept, the ones that missed too. */
export const MAX_TRIES = 160;
const MAX_ANSWER_POINTS = 24_000;

/** `outline`: a faint outline of the character to trace. `none`: an empty square. A check from memory always has `none`. */
export const STROKE_GUIDES = ['outline', 'none'] as const;
export type StrokeGuide = (typeof STROKE_GUIDES)[number];

export const strokeExerciseSchema = z.object({
  ...sharedExerciseFields,
  type: z.literal(STROKE_TYPE),
  /** Which stroke data to check against. The same character can be written in a different order in Chinese and in Japanese. */
  script: z.enum(STROKE_SCRIPTS),
  /** The character or characters to write, in order, and nothing else: no spaces, no punctuation, no romanization. */
  characters: z.string().min(1).max(16),
  guide: z.enum(STROKE_GUIDES),
});
export type StrokeExercise = z.infer<typeof strokeExerciseSchema>;
export const isStrokeExercise = (e: { type: string }): e is StrokeExercise => e.type === STROKE_TYPE;

/** The characters an exercise asks for, one entry each. */
export const strokeCharsOf = (e: Pick<StrokeExercise, 'characters'>): string[] => charsOf(e.characters);

/** How a learner who is not drawing says which stroke comes next: a candidate's key, and which of its two ways it is drawn. */
const pickSchema = z.object({ key: z.string().regex(/^s[1-9]\d?$/), way: z.enum(['a', 'b']) });
export type StrokePick = z.infer<typeof pickSchema>;

const charResponseSchema = z.object({
  /** Everything drawn for this character, in the order it was drawn. */
  strokes: z.array(strokeSchema).max(MAX_TRIES),
  /** Or, in place of drawing: the strokes chosen from the candidates, in the order chosen. */
  picks: z.array(pickSchema).max(MAX_TRIES).optional(),
});
export type StrokeCharResponse = z.infer<typeof charResponseSchema>;

/**
 * What the learner sends back: for each character what was drawn (or chosen), or `skipped`.
 * Nothing at all on a check from memory means "I don't know".
 */
export const strokeResponseSchema = z
  .object({
    type: z.literal(STROKE_TYPE),
    characters: z.array(charResponseSchema).max(MAX_STROKE_CHARS),
    skipped: z.boolean().optional(),
    /** While practicing: how many times the learner asked to see the stroke order. Kept as information; it changes no grade. */
    shown: z.number().int().min(0).max(999).optional(),
  })
  .refine((r) => r.characters.reduce((n, c) => n + c.strokes.reduce((m, s) => m + s.points.length, 0), 0) <= MAX_ANSWER_POINTS, { message: `an answer holds at most ${MAX_ANSWER_POINTS} points` });
export type StrokeResponse = z.infer<typeof strokeResponseSchema>;
export const isStrokeResponse = (r: unknown): r is StrokeResponse => typeof r === 'object' && r !== null && (r as { type?: unknown }).type === STROKE_TYPE;

/** How an answer was given. `blank` is "I don't know". */
export type StrokeAnswerMode = 'skipped' | 'draw' | 'choose' | 'blank';
export function strokeAnswerMode(r: StrokeResponse): StrokeAnswerMode {
  if (r.skipped) return 'skipped';
  if (r.characters.some((c) => (c.picks?.length ?? 0) > 0)) return 'choose';
  return r.characters.some((c) => c.strokes.length > 0) ? 'draw' : 'blank';
}

/**
 * Why an answer does not fit the way its question is being asked, or null. Strokes are chosen from
 * the list only once the learner has asked for it (`choosing`): before that the list was never sent.
 * After that the character's shape has been shown, so a drawn answer is no longer taken.
 */
export function strokeModeRefusal(r: StrokeResponse, choosing: boolean): string | null {
  const mode = strokeAnswerMode(r);
  return (mode === 'draw' || mode === 'choose') && (mode === 'choose') !== choosing ? 'That answer does not fit this question.' : null;
}

/** The points of a drawn stroke, without time and pressure: what the check reads. */
export const strokeLine = (s: Stroke): Point[] => s.points.map((p): Point => [p[0], p[1]]);

/** An answer in the words a receipt keeps and a tutor may be told. The strokes themselves stay in the stored answer. */
export function strokeProduction(r: StrokeResponse): string {
  const mode = strokeAnswerMode(r);
  if (mode === 'skipped' || mode === 'blank') return '';
  const count = r.characters.reduce((n, c) => n + (mode === 'choose' ? (c.picks?.length ?? 0) : c.strokes.length), 0);
  return mode === 'choose' ? `[Handwriting, answered by choosing each stroke in turn: ${count} ${count === 1 ? 'choice' : 'choices'}.]` : `[Handwriting: ${count} ${count === 1 ? 'stroke' : 'strokes'} drawn.]`;
}

// ---- Choosing in place of drawing ----
//
// A learner who cannot draw the strokes is shown every stroke of the character as a candidate and
// says which comes next and which way it is drawn. In a check from memory the candidates are in a
// shuffled order with keys that say nothing about the real one, and the two ways each could be
// drawn are in a shuffled order too. Both shuffles come from the lesson's own seed, so the server
// can read a choice back without the browser ever holding the answer.

export interface StrokeCandidate {
  key: string;
  /** The stroke's outline, to show it on the character. */
  outline: string[];
  /** What kind of line it is and where: "a line across, at the top". Never its order or direction. */
  label: string;
  /** The middle of the stroke on the writing square, for putting its letter beside it. */
  at: Point;
  /** The two ways it could be drawn, in words. */
  ways: { a: string; b: string };
  /** Only while practicing, when the browser checks each choice at once: the stroke's real number (from 0) and which way is the real one. */
  index?: number;
  forward?: 'a' | 'b';
}

/** The order the candidates are shown in: `order[n]` is the real stroke number of candidate n. */
function candidateOrder(seed: string, exerciseId: string, charIndex: number, strokes: number): number[] {
  const rng = createRng(`${seed}:${exerciseId}:stroke-candidates:${charIndex}`);
  const order = Array.from({ length: strokes }, (_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  return order;
}
/** Which of the two ways is the real one, for one stroke. */
const forwardWay = (seed: string, exerciseId: string, charIndex: number, stroke: number): 'a' | 'b' => (createRng(`${seed}:${exerciseId}:stroke-way:${charIndex}:${stroke}`).int(0, 1) === 0 ? 'a' : 'b');

export function strokeCandidates(c: StrokeChar, seed: string, exerciseId: string, charIndex: number, withKey: boolean): StrokeCandidate[] {
  return candidateOrder(seed, exerciseId, charIndex, c.strokes.length).map((stroke, n) => {
    const s = c.strokes[stroke]!;
    const forward = forwardWay(seed, exerciseId, charIndex, stroke);
    const there = directionWords(s.median);
    const back = directionWords([...s.median].reverse());
    return {
      key: `s${n + 1}`,
      outline: s.outline,
      label: `${shapeWords(s.median)}, ${placeWords(s.median)}`,
      at: resample(s.median, 3)[1]!,
      ways: forward === 'a' ? { a: there, b: back } : { a: back, b: there },
      ...(withKey ? { index: stroke, forward } : {}),
    };
  });
}

/**
 * What a list of choices says: for each, the real stroke number (null for a key that is not a
 * candidate) and whether it was said to be drawn backwards. With `once`, a stroke chosen a second
 * time is null too: in a check from memory each choice is placed, so a candidate can be used once.
 * In practice a choice that missed is not placed and may be made again, so nothing is used up here.
 */
export function readPicks(c: StrokeChar, seed: string, exerciseId: string, charIndex: number, picks: readonly StrokePick[], once = false): { is: number | null; backwards: boolean }[] {
  const order = candidateOrder(seed, exerciseId, charIndex, c.strokes.length);
  const taken = new Set<number>();
  return picks.map((p) => {
    const stroke = order[Number(p.key.slice(1)) - 1];
    if (stroke === undefined || (once && taken.has(stroke))) return { is: null, backwards: false };
    taken.add(stroke);
    return { is: stroke, backwards: p.way !== forwardWay(seed, exerciseId, charIndex, stroke) };
  });
}

// ---- What the browser is given ----

export interface StrokeCharPublic {
  /** The character's strokes in order. Only while practicing: never before a check from memory is graded. */
  data: StrokeChar | null;
  /** The candidates for choosing in place of drawing. In a check from memory, only once the learner has asked for them. */
  candidates: StrokeCandidate[] | null;
}

/** The part of a stroke-order exercise a learner's browser gets before it is answered. */
export interface StrokePublic {
  script: StrokeScript;
  scriptName: string;
  guide: StrokeGuide;
  /** How many characters to write. Told to the learner, like the number of blanks in a cloze. */
  count: number;
  /** False when the stroke data for one of the characters is not on this computer: the question cannot be measured. */
  available: boolean;
  /** `practice`: each stroke is checked as it is drawn. `memory`: the whole answer is handed in and checked afterwards. */
  check: 'practice' | 'memory';
  /** True when the learner chooses each stroke in place of drawing it. */
  choosing: boolean;
  characters: StrokeCharPublic[];
}

/** The data for an exercise's characters as the session holds it: null where the installed data has none. */
export type StrokeData = Record<string, StrokeChar | null>;
export const strokeDataKey = (script: StrokeScript, char: string): string => `${script}:${char}`;
export const strokeDataFor = (e: StrokeExercise, data: StrokeData | undefined): (StrokeChar | null)[] => strokeCharsOf(e).map((ch) => data?.[strokeDataKey(e.script, ch)] ?? null);

export function publicStroke(e: StrokeExercise, data: StrokeData | undefined, opts: { check: 'practice' | 'memory'; choosing: boolean; seed: string }): StrokePublic {
  const chars = strokeDataFor(e, data);
  const available = chars.every((c) => c !== null);
  const practice = opts.check === 'practice';
  return {
    script: e.script,
    scriptName: STROKE_SCRIPT_NAMES[e.script],
    // A check from memory shows nothing, whatever the exercise says.
    guide: practice ? e.guide : 'none',
    count: chars.length,
    available,
    check: opts.check,
    choosing: opts.choosing,
    characters: chars.map((c, i) => ({
      data: practice ? c : null,
      candidates: c && (practice || opts.choosing) ? strokeCandidates(c, opts.seed, e.id, i, practice) : null,
    })),
  };
}

/** The key in words, from the data: how many strokes each character has, and each stroke's direction and place, in order. */
export function strokeAnswerText(e: StrokeExercise, data: StrokeData | undefined): string {
  const chars = strokeDataFor(e, data);
  if (chars.some((c) => c === null)) return STROKE_KEY_NOTE;
  return (chars as StrokeChar[]).map((c) => `**${c.char}** has ${c.strokes.length} ${c.strokes.length === 1 ? 'stroke' : 'strokes'}:\n\n${c.strokes.map((s, i) => `${i + 1}. ${directionWords(s.median)}, ${placeWords(s.median)}`).join('\n')}`).join('\n\n');
}

/** What stands for the key wherever the stroke data is not to hand (the tutor's notes): the strokes are never written from memory. */
export const STROKE_KEY_NOTE =
  'The strokes, their order and their direction come from the app\'s stroke data and are shown on the page ("Show the stroke order"). They are not written out here, and must not be described from memory.';

/**
 * What the server keeps beside a stored answer given outside a lesson (`attempts.result`): the seed
 * the candidates were shuffled with, so strokes that were chosen can be read back when the receipt
 * is written. A lesson's answers use the lesson's own seed. It is the server's own value: the
 * browser never sends it.
 */
export const strokeSeedKept = (seed: string): { strokeSeed: string } => ({ strokeSeed: seed });

/** The question as a tutor may be told it: in words, never the strokes drawn. */
export const strokeQuestionInWords = (e: StrokeExercise): string =>
  `The learner answers by writing ${strokeCharsOf(e).length === 1 ? 'one character' : `${strokeCharsOf(e).length} characters`} (${STROKE_SCRIPT_NAMES[e.script]}) stroke by stroke on a square${e.guide === 'outline' ? ', over a faint outline' : ''}. Code checks each stroke's order and direction against stroke data. A learner who cannot draw may choose each stroke in turn from a list.`;
