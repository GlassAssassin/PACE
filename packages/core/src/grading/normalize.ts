import { numbersMatch, parseNumericAnswer } from '../math/evaluator';

/** Text as a learner would mean it, keeping diacritics. */
export function normalizeAnswer(text: string): string {
  // Folding each code point also handles sharp s and final sigma. Dotless i stays distinct.
  let answer = [...text.normalize('NFKC').toLowerCase()]
    .map((ch) => ch === '\u0131' ? ch : ch.toUpperCase().toLowerCase())
    .join('')
    .normalize('NFKC')
    .replace(/[\u2018-\u201b]/g, "'")
    .replace(/[\u201c-\u201f]/g, '"')
    .replace(/[\p{Dash_Punctuation}\u2212]/gu, '-')
    .replace(/\s+/gu, ' ')
    .trim();

  // Punctuation may be inside or outside surrounding quotes, including nested quotes.
  let previous: string;
  do {
    previous = answer;
    answer = answer.replace(/[.!?;:,]+$/u, '').trim();
    if (answer.length >= 2 && ((answer.startsWith('"') && answer.endsWith('"')) ||
      (answer.startsWith("'") && answer.endsWith("'")))) {
      answer = answer.slice(1, -1).trim();
    }
  } while (answer !== previous);
  return answer;
}

/** Normalized text with combining marks removed. */
export function foldDiacritics(text: string): string {
  return normalizeAnswer(text).normalize('NFD').replace(/\p{M}/gu, '');
}

/** Damerau-Levenshtein distance on code points, capped at max + 1. */
export function editDistance(a: string, b: string, max = Infinity): number {
  const left = [...a];
  const right = [...b];
  if (Math.abs(left.length - right.length) > max) return max + 1;
  if (a === b) return 0;
  if (!left.length || !right.length) {
    const distance = Math.max(left.length, right.length);
    return distance > max ? max + 1 : distance;
  }

  // Remember earlier occurrences so a character can participate in more than one edit.
  const sentinel = left.length + right.length;
  const rows: number[][] = [new Array<number>(right.length + 2).fill(sentinel)];
  rows.push([sentinel, ...Array.from({ length: right.length + 1 }, (_, j) => j)]);
  const lastRow = new Map<string, number>();
  for (let i = 1; i <= left.length; i++) {
    const row = [sentinel, i];
    rows.push(row);
    let lastColumn = 0;
    let minimum = i;
    for (let j = 1; j <= right.length; j++) {
      const priorRow = lastRow.get(right[j - 1]!) ?? 0;
      const priorColumn = lastColumn;
      const same = left[i - 1] === right[j - 1];
      if (same) lastColumn = j;
      const distance = Math.min(
        rows[i]![j]! + (same ? 0 : 1),
        row[j]! + 1,
        rows[i]![j + 1]! + 1,
        rows[priorRow]![priorColumn]! + (i - priorRow - 1) + 1 + (j - priorColumn - 1),
      );
      row.push(distance);
      minimum = Math.min(minimum, distance);
    }
    lastRow.set(left[i - 1]!, i);
    if (minimum > max) return max + 1;
  }
  const distance = rows[left.length + 1]![right.length + 1]!;
  return distance > max ? max + 1 : distance;
}

export type TextMatch = 'exact' | 'accent' | 'typo' | 'none';

/** Finds the strongest accepted spelling or numeric equivalent. */
export function matchText(given: string, accepted: readonly string[]): TextMatch {
  const normalized = normalizeAnswer(given);
  if (!normalized) return 'none';
  const numeric = parseNumericAnswer(normalized);
  const folded = foldDiacritics(normalized);
  let best: TextMatch = 'none';
  for (const answer of accepted) {
    const key = normalizeAnswer(answer);
    const keyNumber = parseNumericAnswer(key);
    if (normalized === key || (numeric !== null && keyNumber !== null && numbersMatch(numeric, keyNumber))) {
      return 'exact';
    }
    if (folded === foldDiacritics(key)) {
      best = 'accent';
    } else if (best === 'none' && keyNumber === null && [...key].length >= 6 && editDistance(normalized, key, 1) === 1) {
      best = 'typo';
    }
  }
  return best;
}
