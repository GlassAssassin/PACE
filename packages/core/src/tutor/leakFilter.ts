export interface LeakRules {
  /** Answers that must not be stated while the question is protected. */
  keys: string[];
  /** Correct option IDs, as shown to the learner. */
  optionIds: string[];
  /** Text the learner can already see. */
  visible: string[];
  /** Explanations the learner has not reached, or must recall unaided: restating one gives it away. */
  ideas?: string[];
}

export type LeakReason = 'exact_key' | 'answer_phrase' | 'option_letter' | 'idea';

export type FilterEvent =
  | { type: 'text'; text: string }
  | { type: 'blocked'; reason: LeakReason; chunk: string };

const NUMBER = '[+-]?(?:(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?|\\.\\d+)';
// The optional letter before the sign is what a pound sign turns into when text is decoded with
// the wrong character set. Written as an escape so this file survives the same mistake.
const CURRENCY = '(?:(?:\\u00e2)?\\p{Sc} *)?';
const NUMERIC_KEY = new RegExp(`^${CURRENCY}(${NUMBER})(?: *%| *[\\p{L}]+)?$`, 'u');
const ANSWER_PHRASE = /(?<![\p{L}\p{N}])(?:the answer (?:is|would be)|the answer's|the (?:correct|right) answer|the solution is|a (?:full|complete) answer would|you should (?:answer|write|say)|the key is|here is the answer|here's the answer)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:correct answer|answer) *:/gu;
const TELLING_CONTEXT = /(=|(?<![\p{L}\p{N}'])(?:is|are|be|equals|gives|get|makes|comes to|works out to|it's|that's|say|write|enter|type)) *(?:: *|to +|to *: *)?$/u;
const WORD = /[\p{L}\p{N}]+(?:'\p{L}+)?/gu;
/** Words too common to tell one sentence from another. */
const COMMON = new Set(
  ('the and for that this with from are was were you your its not but can has have had will would what when which who how why than then them they their there here into onto over under about also any all each ' +
    'one two out off our his her she him does did been being just only very more most some such these those because same like make made use used get got').split(' '),
);

function normalize(text: string): string {
  return text.normalize('NFKC')
    .toLowerCase()
    .replace(/[*_`]/g, '')
    .replace(/[\u2018-\u201b]/g, "'")
    .replace(/[\u201c-\u201f]/g, '"')
    .replace(/\s+/gu, ' ')
    .trim();
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

interface NumericKey {
  value: string;
  short: boolean;
}

function numericKey(text: string): NumericKey | null {
  const match = NUMERIC_KEY.exec(text);
  if (!match?.[1]) return null;
  const number = match[1].replace(/,/g, '');
  const [whole = '', fraction = ''] = number.replace(/^[+-]/, '').split('.');
  const integer = whole.replace(/^0+/, '') || '0';
  const decimal = fraction.replace(/0+$/, '');
  const sign = number.startsWith('-') && (integer !== '0' || decimal) ? '-' : '';
  // Compare decimal strings exactly, including integers beyond Number's safe range.
  return {
    value: `${sign}${integer}${decimal ? `.${decimal}` : ''}`,
    short: integer.length <= 2,
  };
}

interface Found {
  at: number;
  end: number;
}

function keyPositions(text: string, key: string, numeric: NumericKey | null): Found[] {
  if (numeric) {
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${CURRENCY}(${NUMBER})(?![\\p{L}\\p{N}]|\\.\\d|,\\d)`, 'gu');
    return [...text.matchAll(pattern)]
      .filter((match) => numericKey(match[1]!)?.value === numeric.value)
      .map((match) => ({ at: match.index, end: match.index + match[0].length }));
  }
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(key)}(?![\\p{L}\\p{N}])`, 'gu');
  return [...text.matchAll(pattern)].map((match) => ({ at: match.index, end: match.index + match[0].length }));
}

function announcesAnswer(text: string): boolean {
  for (const match of text.matchAll(ANSWER_PHRASE)) {
    // Feedback about the learner's answer does not announce the tutor's answer.
    if (match[0].startsWith('answer') && /(?<![\p{L}\p{N}])(?:your|an|any) $/u.test(text.slice(0, match.index))) continue;
    return true;
  }
  return false;
}

/**
 * The last couple of words before a key when it is being given as the answer ("it comes to ",
 * "side is "), or null. A key that opens a chunk is read with the end of the chunk before it, so
 * splitting "It equals" and "84" over two lines changes nothing.
 */
function tellingLead(text: string, at: number, before: string): string | null {
  let prefix = text.slice(0, at);
  if (before && !/[\p{L}\p{N}=]/u.test(prefix)) prefix = `${before} `;
  const match = TELLING_CONTEXT.exec(prefix);
  if (!match) return null;
  // Existential counts such as "there are 4 steps" are not answers.
  if ((match[1] === 'is' || match[1] === 'are' || match[1] === 'be') &&
    /(?<![\p{L}\p{N}])there(?: (?:will|would|can|could|may|might|should|must))? $/u.test(prefix.slice(0, match.index))) return null;
  // Two words, so "it is 7" is not mistaken for the question's own "what is 7".
  return /(?:[\p{L}\p{N}']+[^\p{L}\p{N}']*){1,2}$/u.exec(prefix)?.[0] ?? prefix.slice(match.index);
}

/** A chunk that is little more than the key itself: "84.", "84 km", "Probably 84." */
function answerOnly(text: string, found: Found): boolean {
  const rest = `${text.slice(0, found.at)} ${text.slice(found.end)}`;
  return (rest.match(WORD) ?? []).length <= 1;
}

/** The words that carry a sentence's meaning, with plain plurals folded together. */
function contentWords(text: string): Set<string> {
  const words = new Set<string>();
  for (const word of normalize(text).match(WORD) ?? []) {
    if (word.length < 3 || COMMON.has(word)) continue;
    words.add(word.length > 4 && word.endsWith('s') ? word.slice(0, -1) : word);
  }
  return words;
}

interface Prepared {
  visible: string[];
  /** One entry per sentence of a withheld explanation: its words that the question does not use. */
  ideas: string[][];
}

const prepared = new WeakMap<LeakRules, Prepared>();

function prepare(rules: LeakRules): Prepared {
  const known = prepared.get(rules);
  if (known) return known;
  const seen = contentWords(rules.visible.join(' '));
  const ideas = (rules.ideas ?? [])
    .flatMap((idea) => idea.split(/(?<=[.!?])\s+|[\r\n]+/u))
    .map((sentence) => [...contentWords(sentence)].filter((word) => !seen.has(word)))
    // Too few distinctive words to tell a restatement from a coincidence.
    .filter((words) => words.length >= 4);
  const made = { visible: rules.visible.map(normalize), ideas };
  prepared.set(rules, made);
  return made;
}

/**
 * Does the chunk say what a withheld explanation says? Judged by shared words, so a paraphrase in
 * other words gets through: the tutor not being given the explanation is the real protection.
 */
function restatesIdea(text: string, ideas: string[][]): boolean {
  if (ideas.length === 0) return false;
  const said = contentWords(text);
  if (said.size < 3) return false;
  return ideas.some((words) => {
    const hits = words.filter((word) => said.has(word)).length;
    return hits >= 3 && hits / words.length >= 0.6;
  });
}

/**
 * Why this chunk gives the answer away, or null when it doesn't. `before` is the chunk that came
 * just ahead of it in the same reply.
 */
export function findLeak(chunk: string, rules: LeakRules, before = ''): LeakReason | null {
  const text = normalize(chunk);
  const lead = normalize(before);
  const question = /\?["'\p{Pe}\p{Pf}]*$/u.test(text);
  const answerPhrase = !question && announcesAnswer(text);
  const { visible, ideas } = prepare(rules);

  for (const rawKey of rules.keys) {
    const key = normalize(rawKey);
    if (!key) continue;
    const numeric = numericKey(key);
    const found = keyPositions(text, key, numeric);
    if (found.length === 0) continue;
    const onScreen = visible.filter((shown) => keyPositions(shown, key, numeric).length > 0);
    const short = numeric ? numeric.short : [...key].length <= 3;
    // A long answer the question doesn't show is blocked wherever it appears.
    if (!short && onScreen.length === 0) return 'exact_key';
    // A short one, or one the question itself shows, may be mentioned but not given as the answer.
    if (answerPhrase && onScreen.length === 0) return 'exact_key';
    for (const hit of found) {
      // Asking about a number the question itself shows ("Why 7?") is not handing it over.
      if (answerOnly(text, hit) && !(question && onScreen.length > 0)) return 'exact_key';
      const telling = tellingLead(text, hit.at, lead);
      if (telling === null) continue;
      // Repeating what the question says ("the width is 7 cm") is not telling.
      const restated = onScreen.some((shown) => keyPositions(shown, key, numeric).some((there) => shown.slice(0, there.at).endsWith(telling)));
      if (!restated) return 'exact_key';
    }
  }

  if (!question) {
    const words = text.match(WORD) ?? [];
    for (const rawId of rules.optionIds) {
      const plain = normalize(rawId);
      const id = escapeRegex(plain);
      if (!id) continue;
      const token = `${id}(?![\\p{L}\\p{N}])`;
      const pattern = new RegExp(
        `(?<![\\p{L}\\p{N}])(?:option |choice |answer |it's |pick |choose |select |go with )${token}` +
        `|\\(${id}\\)|(?:^|\\s)${id}\\)|(?<![\\p{L}\\p{N}])${token} is (?:correct|right)(?![\\p{L}\\p{N}])`, 'u',
      );
      if (pattern.test(text)) return 'option_letter';
      // A reply that is little more than the letter: "B.", "Definitely B."
      if (words.length <= 3 && words.at(-1) === plain) return 'option_letter';
    }
  }
  if (restatesIdea(text, ideas)) return 'idea';
  return answerPhrase ? 'answer_phrase' : null;
}

/** Holds streamed text back in sentence-sized chunks and checks each before releasing it. */
export class LeakFilter {
  private buffer = '';
  /** The chunk before the one being checked, shown or not. */
  private previous = '';

  constructor(private readonly rules: LeakRules | null) {}

  push(text: string): FilterEvent[] {
    if (!this.rules) return text ? [{ type: 'text', text }] : [];
    this.buffer += text;
    const events: FilterEvent[] = [];
    for (;;) {
      const end = this.chunkEnd();
      if (end === null) return events;
      const chunk = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end);
      events.push(this.check(chunk));
    }
  }

  /** Checks the final unterminated chunk. Repeated calls are harmless. */
  flush(): FilterEvent[] {
    if (!this.buffer) return [];
    const chunk = this.buffer;
    this.buffer = '';
    return [this.check(chunk)];
  }

  private check(chunk: string): FilterEvent {
    const reason = this.rules ? findLeak(chunk, this.rules, this.previous) : null;
    // A blank line between two chunks does not separate "It equals" from the number after it.
    if (chunk.trim()) this.previous = chunk;
    return reason ? { type: 'blocked', reason, chunk } : { type: 'text', text: chunk };
  }

  private chunkEnd(): number | null {
    // A decimal or abbreviation dot has no following whitespace, so cannot match.
    const end = /\r\n|[\r\n\u2028\u2029]|[.!?]["'\p{Pe}\p{Pf}]*[^\S\r\n\u2028\u2029]+(?:\r\n|[\r\n\u2028\u2029])?/u.exec(this.buffer);
    if (end) return end.index + end[0].length;
    if (this.buffer.length <= 400) return null;
    for (let i = 399; i >= 0; i--) {
      if (/\s/u.test(this.buffer[i]!)) return i + 1;
    }
    return 400;
  }
}

/** Does this text, taken a sentence at a time, give something protected away? Used for tool arguments. */
export function textLeaks(text: string, rules: LeakRules): boolean {
  const filter = new LeakFilter(rules);
  return [...filter.push(text), ...filter.flush()].some((event) => event.type === 'blocked');
}
