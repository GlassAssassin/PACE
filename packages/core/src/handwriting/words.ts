// What the stroke check found, in plain words (spec/10 §10.7). Pure and small: the browser says
// these lines while the learner practices, and the judge writes them into the feedback. Every line
// names the stroke by its number and says how the right one goes, worked out from the stroke data.
import { directionWords, placeWords, type StrokeChar } from './data';
import type { StrokeFinding, StrokeVerdict } from './match';

const ordinal = (n: number): string => {
  const words = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
  return words[n - 1] ?? `${n}th`;
};
export const strokes = (n: number): string => `${n} ${n === 1 ? 'stroke' : 'strokes'}`;
export const how = (c: StrokeChar, index: number): string => `${directionWords(c.strokes[index]!.median)}, ${placeWords(c.strokes[index]!.median)}`;

/** What to say about a stroke that missed while practicing: which stroke it was, and how the one that is due goes. */
export function missWords(c: StrokeChar, v: StrokeVerdict): string {
  const due = v.expected + 1;
  switch (v.miss) {
    case 'backwards':
      return `That is stroke ${due}, drawn the wrong way around. It goes ${directionWords(c.strokes[v.expected]!.median)}.`;
    case 'order':
      return `That is stroke ${(v.drew ?? 0) + 1}. Stroke ${due} comes first: ${how(c, v.expected)}.`;
    case 'done':
      return `Stroke ${(v.drew ?? 0) + 1} is already written. Stroke ${due} is next: ${how(c, v.expected)}.`;
    case 'extra':
      return `This character is finished: it has ${strokes(c.strokes.length)}.`;
    case 'place':
      return `That is not where stroke ${due} goes. It runs ${how(c, v.expected)}.`;
    default:
      return `Stroke ${due} of ${c.strokes.length} is right.`;
  }
}

/** What to say about one stroke of a whole character written from memory. Null for a stroke that is right. */
export function findingWords(c: StrokeChar, f: StrokeFinding): string | null {
  const drawnAs = `the ${ordinal(f.drawn + 1)} stroke you made`;
  if (f.is === null) return `${drawnAs[0]!.toUpperCase()}${drawnAs.slice(1)} is not a stroke of this character where it was put.`;
  const goes = `It goes ${directionWords(c.strokes[f.is]!.median)}.`;
  switch (f.result) {
    case 'right':
      return null;
    case 'backwards':
      return `Stroke ${f.is + 1} was drawn the wrong way around. ${goes}`;
    case 'order':
      return `Stroke ${f.is + 1} was made out of turn: it was ${drawnAs}.`;
    case 'order_backwards':
      return `Stroke ${f.is + 1} was made out of turn (it was ${drawnAs}) and drawn the wrong way around. ${goes}`;
    default:
      return null;
  }
}
