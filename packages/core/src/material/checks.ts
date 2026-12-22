// What code checks about a lesson that was written from a learner's material (Phase 6, part 6c). These run with
// the lesson's other checks, on every build and on every corrected version. A skill with no material has no
// `grounding`, and none of this runs for it.
import { MAX_QUOTE_WORDS, MODEL_KNOWLEDGE } from './limits';

/** What a lesson's checks know about the material its builder was given. */
export interface GroundingCheck {
  /** Every `source_id` the lesson may point to. A passage removed since the lesson was written is still one of them. */
  ids: readonly string[];
  /** The passages that are still here, for the check on long quotes. */
  passages: readonly { key: string; text: string }[];
}

/** The words of a text as they are compared: lower case, marks and punctuation gone, each character of unspaced writing by itself. */
export function quoteWords(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(raw)) out.push(...raw);
    else out.push(raw);
  }
  return out;
}

/** Every string a lesson holds, wherever it is. */
function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) strings(v, out);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) strings(v, out);
  return out;
}

/**
 * The first passage a text copies more than `maxWords` words in a row from, or null. A lesson may quote a short
 * excerpt of its material; it may not carry a page of it.
 */
export function longQuote(texts: readonly string[], passages: GroundingCheck['passages'], maxWords = MAX_QUOTE_WORDS): { key: string } | null {
  const run = maxWords + 1;
  const seen = new Map<string, string>();
  for (const p of passages) {
    const words = quoteWords(p.text);
    for (let i = 0; i + run <= words.length; i++) {
      const shingle = words.slice(i, i + run).join(' ');
      if (!seen.has(shingle)) seen.set(shingle, p.key);
    }
  }
  if (seen.size === 0) return null;
  for (const text of texts) {
    // A text of fewer characters than the run has fewer words than the run. (Writing without spaces has a word a character.)
    if (text.length < run) continue;
    const words = quoteWords(text);
    for (let i = 0; i + run <= words.length; i++) {
      const key = seen.get(words.slice(i, i + run).join(' '));
      if (key) return { key };
    }
  }
  return null;
}

interface SourcedLesson {
  segments: { id: string; kind: string; sources?: string[]; source_note_md?: string | null }[];
  exercises: { id: string; sources?: string[] }[];
}

/**
 * The checks. Every explanation says where it comes from, and only with a passage it was given or the fixed
 * words for "not from the material"; a pointer can therefore never be to something that does not exist. A note
 * that the material and the engine disagree must be about a passage. And no long quotes.
 */
export function checkGrounding(lesson: SourcedLesson, g: GroundingCheck): string[] {
  const issues: string[] = [];
  const allowed = new Set<string>([...g.ids, MODEL_KNOWLEDGE]);
  const unknown = (at: string, sources: readonly string[]) => {
    for (const s of sources) {
      if (!allowed.has(s)) issues.push(`${at}.sources: "${s.slice(0, 60)}" is not a source_id of a passage in grounding. Use one of those, or "${MODEL_KNOWLEDGE}" for a point that is not from the material.`);
    }
  };
  for (const s of lesson.segments) {
    if (s.kind !== 'resolve') continue;
    const sources = s.sources ?? [];
    unknown(`segments.${s.id}`, sources);
    if (sources.length === 0) issues.push(`segments.${s.id}.sources: say where this explanation comes from: the source_id of each passage it rests on, or "${MODEL_KNOWLEDGE}" when it is not from the material.`);
    if (s.source_note_md && !sources.some((x) => x !== MODEL_KNOWLEDGE && allowed.has(x))) {
      issues.push(`segments.${s.id}.source_note_md: a note that the material and you disagree must be about a passage named in this segment's sources.`);
    }
  }
  for (const e of lesson.exercises) unknown(`exercises.${e.id}`, e.sources ?? []);
  const copied = longQuote(strings(lesson), g.passages);
  if (copied) issues.push(`The lesson copies more than ${MAX_QUOTE_WORDS} words in a row from passage ${copied.key}. Teach it in your own words; quote at most a short excerpt.`);
  return issues;
}
