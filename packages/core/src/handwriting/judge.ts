// Judging a stroke-order answer (spec/10 §10.7), and saying what was found in plain words. Pure:
// the lesson's session logic uses it to answer at once, the server's grader uses it again on the
// stored answer before a receipt is written, and the browser uses the wording while the learner
// practices. Everything here is worked out from what was drawn or chosen and from the stroke data.
//
// Mistakes are information, not points: no score, star or streak is ever shown. The feedback names
// the stroke that went wrong and says how the right one goes.
import type { Grade } from '@pace/db';
import type { StrokeChar } from './data';
import { findingsFor, judgeCharacter, replayGuided, type CharJudged, type GuidedJudged, type StrokeFinding, type StrokeVerdict } from './match';
import { findingWords, how, missWords, strokes } from './words';
import { readPicks, strokeAnswerMode, strokeDataFor, strokeLine, type StrokeAnswerMode, type StrokeCharResponse, type StrokeData, type StrokeExercise, type StrokeResponse } from './schema';

const NOT_COUNTED = 'It does not count against you.';
export const SKIPPED_STROKES = `You skipped this one, so it was not measured. ${NOT_COUNTED}`;
export const UNGRADABLE_STROKES = {
  noData: `The stroke data for this character is not on this computer, so your writing could not be checked. That is a fault in the app's set-up, not in your answer: use “Report a problem”. ${NOT_COUNTED}`,
  unreadable: `Your answer could not be read, so it was not checked. Write it again and try once more. ${NOT_COUNTED}`,
} as const;

/** Said with an exam answer that was chosen from the list and was not right in every stroke. */
export const CHOSEN_WHOLE_LINE = 'The strokes were chosen from the list, where the shape of the character is shown, so in an exam the answer counts only when every stroke is right.';

/** Everything code found for one character of an answer. */
export type CharEvidence = { kind: 'guided'; judged: GuidedJudged } | { kind: 'whole'; judged: CharJudged };

export interface StrokeAnswerJudged {
  mode: StrokeAnswerMode;
  grade: Grade;
  score: number;
  /** True when every stroke of every character was written (in practice: in the end, whatever missed on the way). */
  complete: boolean;
  /** One line that gives no stroke away: how many, never which. */
  line: string;
  /** What went wrong, stroke by stroke. It names strokes and directions, so it is shown only with the answer. */
  detail: string[];
  /** For the receipt: what was checked, and against which data. */
  notes: string;
  /** What code found for each character, kept with the stored answer. */
  characters: CharEvidence[];
  ungradableReason: string | null;
}

const notMeasured = (mode: StrokeAnswerMode, reason: string, notes: string): StrokeAnswerJudged => ({ mode, grade: 'ungradable', score: 0, complete: false, line: reason, detail: [], notes, characters: [], ungradableReason: reason });

/** The tries of a practice run made by choosing: right only when it is the stroke that is due and said to be drawn the right way. */
function replayPicks(c: StrokeChar, picked: readonly { is: number | null; backwards: boolean }[]): GuidedJudged {
  let expected = 0;
  const tries = picked.map((p): StrokeVerdict => {
    if (expected >= c.strokes.length) return { ok: false, expected, drew: p.is, miss: 'extra' };
    if (p.is === null) return { ok: false, expected, drew: null, miss: 'place' };
    if (p.is !== expected) return { ok: false, expected, drew: p.is, miss: p.is > expected ? 'order' : 'done' };
    if (p.backwards) return { ok: false, expected, drew: p.is, miss: 'backwards' };
    expected++;
    return { ok: true, expected: expected - 1, drew: p.is, miss: null };
  });
  return { strokes: c.strokes.length, written: expected, complete: expected === c.strokes.length, tries, misses: tries.filter((t) => !t.ok).length };
}

const prefix = (chars: readonly StrokeChar[], i: number): string => (chars.length > 1 ? `${chars[i]!.char}: ` : '');

/**
 * Judges a stored answer.
 *   `practice`  each stroke drawn (or chosen) is tried against the stroke then due, as the browser did while the learner wrote.
 *   `memory`    each character is judged whole: which stroke each drawn one is, whether they came in turn, and which way each was drawn.
 * `seed` is the lesson's own (or the sitting's), to read back strokes that were chosen in place of drawn.
 * `chosenWhole`: a level exam's rule for a check from memory answered by choosing. The page then
 * shows the character's shape, so there is less to get right: the answer counts only when every
 * stroke is chosen in turn and the right way around, and is a miss otherwise.
 */
export function judgeStrokeAnswer(e: StrokeExercise, data: StrokeData | undefined, r: StrokeResponse, opts: { check: 'practice' | 'memory'; seed: string; chosenWhole?: boolean }): StrokeAnswerJudged {
  const mode = strokeAnswerMode(r);
  if (mode === 'skipped') return notMeasured(mode, SKIPPED_STROKES, 'Not measured: the learner chose to skip.');
  const loaded = strokeDataFor(e, data);
  if (loaded.some((c) => c === null)) return notMeasured(mode, UNGRADABLE_STROKES.noData, 'Not measured: the stroke data for a character of this exercise is not installed.');
  const chars = loaded as StrokeChar[];
  if (r.characters.length > chars.length) return notMeasured(mode, UNGRADABLE_STROKES.unreadable, 'Not measured: the answer holds more characters than the exercise asks for.');
  const total = chars.reduce((n, c) => n + c.strokes.length, 0);
  const given = (i: number): StrokeCharResponse => r.characters[i] ?? { strokes: [] };
  const choosing = mode === 'choose';
  const source = `Checked by code against the stroke data${choosing ? ', from the strokes the learner chose in turn' : ', from the strokes the learner drew'}`;

  if (opts.check === 'practice') {
    const judged = chars.map((c, i) => (choosing ? replayPicks(c, readPicks(c, opts.seed, e.id, i, given(i).picks ?? [])) : replayGuided(c, given(i).strokes.map(strokeLine))));
    const written = judged.reduce((n, j) => n + j.written, 0);
    const misses = judged.reduce((n, j) => n + j.misses, 0);
    const complete = judged.every((j) => j.complete);
    const detail = judged.flatMap((j, i) => j.tries.filter((t) => !t.ok).map((t) => `${prefix(chars, i)}${missWords(chars[i]!, t)}`));
    const line = complete
      ? misses === 0
        ? `All ${strokes(total)}, in order and the right way around.`
        : `All ${strokes(total)} are written. ${misses === 1 ? 'One try' : `${misses} tries`} missed on the way.`
      : `${written} of ${strokes(total)} written so far.`;
    return {
      mode,
      grade: complete ? (misses === 0 ? 'recalled' : 'partial') : written * 2 >= total ? 'partial' : 'lapsed',
      score: Math.round((written / total) * 1000) / 1000,
      complete,
      line,
      detail,
      notes: `${source}: ${written} of ${total} strokes written in order, ${misses} tries missed.`,
      characters: judged.map((j) => ({ kind: 'guided', judged: j })),
      ungradableReason: null,
    };
  }

  const judged = chars.map((c, i) => (choosing ? findingsFor(c.strokes.length, readPicks(c, opts.seed, e.id, i, given(i).picks ?? [], true)) : judgeCharacter(c, given(i).strokes.map(strokeLine))));
  const right = judged.reduce((n, j) => n + j.right, 0);
  // Extra strokes count against the answer as much as missing ones: writing every stroke one can think of earns nothing.
  const outOf = judged.reduce((n, j) => n + Math.max(j.strokes, j.drawn), 0);
  const perfect = judged.every((j) => j.perfect);
  // In an exam a chosen answer is all or nothing (see `chosenWhole` above).
  const whole = opts.chosenWhole === true && choosing;
  const score = perfect ? 1 : whole ? 0 : Math.round((right / outOf) * 1000) / 1000;
  const detail = judged.flatMap((j, i) => [
    ...j.findings.map((f) => findingWords(chars[i]!, f)).filter((w): w is string => w !== null).map((w) => `${prefix(chars, i)}${w}`),
    ...j.missing.map((m) => `${prefix(chars, i)}Stroke ${m + 1} is missing: ${how(chars[i]!, m)}.`),
  ]);
  const line =
    mode === 'blank'
      ? 'Nothing was written.'
      : perfect
        ? `Every stroke is there, in the right order and the right way around.`
        : `${right} of ${strokes(total)} ${right === 1 ? 'is' : 'are'} right: in turn and the right way around.${whole ? ` ${CHOSEN_WHOLE_LINE}` : ''}`;
  return {
    mode,
    grade: perfect ? 'recalled' : score >= 0.5 ? 'partial' : 'lapsed',
    score,
    complete: perfect,
    line,
    detail,
    notes: `${source}: ${right} of ${total} strokes right (in turn and the right way around); ${judged.reduce((n, j) => n + j.drawn, 0)} drawn or chosen.${whole && !perfect ? ' Exam rule: an answer chosen from the list counts only when every stroke is right.' : ''}`,
    characters: judged.map((j) => ({ kind: 'whole', judged: j })),
    ungradableReason: null,
  };
}

/** What a graded check shows with its answer: each character's strokes, and what code found for each stroke the learner made. */
export interface StrokeReveal {
  characters: { data: StrokeChar; findings: StrokeFinding[]; missing: number[] }[];
  detail: string[];
}

export function strokeReveal(e: StrokeExercise, data: StrokeData | undefined, r: StrokeResponse | null, seed: string): StrokeReveal | null {
  const loaded = strokeDataFor(e, data);
  if (loaded.some((c) => c === null)) return null;
  const chars = loaded as StrokeChar[];
  const judged = r ? judgeStrokeAnswer(e, data, r, { check: 'memory', seed }) : null;
  return {
    characters: chars.map((c, i) => {
      const found = judged?.characters[i];
      return { data: c, findings: found?.kind === 'whole' ? found.judged.findings : [], missing: found?.kind === 'whole' ? found.judged.missing : [] };
    }),
    detail: judged?.detail ?? [],
  };
}
