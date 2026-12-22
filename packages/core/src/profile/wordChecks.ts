// What a model's words about a learner may not hold, whichever prompt-03 request they answer: a
// suggested change (`explain.ts`) or the reply to a note (`noteReply.ts`). The checks go by wording,
// in English, so they are a net and not a proof.

/**
 * Text as the checks read it: full-width and other compatibility forms folded to plain ones, list
 * numbers and Markdown marks dropped, curly quotes straightened, runs of space made one.
 */
export const plain = (text: string): string =>
  text
    .normalize('NFKC')
    .replace(/^\s*(?:\d+[.)]|[-*+])\s+/gm, '')
    .replace(/[*_`~#>]/g, '')
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();

export const words = (text: string): number => plain(text).split(/[\s/‐-―-]+/).filter(Boolean).length;
/** Numbers written in digits, with a thousands comma dropped so that 1,200 and 1200 are one number. */
export const numbers = (text: string): string[] => (text.match(/\d+(?:[.,]\d+)*/g) ?? []).map((n) => n.replace(/,(?=\d{3}(?:\D|$))/g, ''));
/** Numbers written as words. "One" and "two" are left out: they are too often not a count ("one of the two ways"). */
export const NUMBER_WORD =
  /\b(?:three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|half|halves|thirds?|quarters?|fifths?|tenths?|twice|thrice|doubled?|doubles|tripled?|triples|dozens?)\b/gi;
export const PERCENT = /%|\bper ?cent|\bpct\b|\bpercentage/i;
/** A number made into a ratio: "3x", "twice as", "times better". */
export const RATIO = /\d ?[x×]\b|\btimes (?:as|more|better|worse|less|fewer|faster|slower)\b/i;

/** Telling the learner what to do. A suggestion is theirs to take or leave. */
export const PRESSURE = /\b(?:should|shouldn't|must|ought to|needs? to|ha(?:ve|s) to|had better|you'd better|recommend(?:s|ed|ing|ation)?|advis(?:e|es|ed|able)|it(?:'s| is| would be) best|best to|urge[ds]?)\b/gi;
/** Stating an early result as certain. No verdict here is proof. */
export const CERTAIN =
  /\b(?:proves?|proved|proven|proof|definitely|certainly|certain|guarantees?|guaranteed|for sure|no doubt|undoubtedly|without (?:a )?doubt|clearly (?:shows?|works?|better)|obviously|we know|always works?)\b/gi;
/** Rating the learner. The facts are about what was taught and how, never about how good anyone is. */
export const RATING =
  /\b(?:scores?|scored|scoring|rank(?:s|ed|ing)?|percentile|IQ|grades?|smart(?:er)?|clever(?:er)?|talent(?:ed)?|gifted|intelligen(?:t|ce)|struggl(?:e|es|ed|ing)|(?:good|bad|poor|weak|strong) at|weakness(?:es)?)\b/gi;
/** Setting the learner beside other people. The app knows nobody else, and never compares. */
export const OTHERS =
  /\b(?:(?:other|most|many|some|few) (?:learners|people|students|users)|(?:learners|people|students|users) like you|than (?:others|average|most)|(?:above|below) (?:the )?average|average (?:learner|person|student|user)|typical (?:learner|person|student|user)|peers?|classmates?|everyone else|compared (?:with|to) others)\b/gi;
/** A "not", "no" or "too early" in the few words before a match turns it round: "does not prove", "nothing you have to do". */
export const NEGATED = /(?:\bnot|n't|\bno|\bnever|\bcannot|\btoo early|\bnothing|\bwithout)(?:\s+[\w']+){0,3}\s*$/i;

/** The matches of a pattern in a text, apart from those that a negation just before turns round; and those turned round. */
export function matches(pattern: RegExp, text: string, negation: RegExp = NEGATED): { plain: string[]; negated: string[] } {
  const found = { plain: [] as string[], negated: [] as string[] };
  for (const m of text.matchAll(pattern)) (negation.test(text.slice(Math.max(0, m.index - 40), m.index)) ? found.negated : found.plain).push(m[0]);
  return found;
}

/**
 * Numbers in what the model said that code did not supply: in digits, in words, as a percentage or as
 * a ratio. `said` and `given` are already folded by `plain`. `source` names where the numbers may come
 * from, in the words of the prompt.
 */
export function numberIssues(said: string, given: string, source: string): string[] {
  const issues: string[] = [];
  const allowed = new Set(numbers(given));
  const invented = [...new Set(numbers(said).filter((n) => !allowed.has(n)))];
  if (invented.length > 0) issues.push(`the number${invented.length === 1 ? '' : 's'} ${invented.join(', ')} ${invented.length === 1 ? 'is' : 'are'} not in ${source}; quote numbers only from there and work out no new ones`);
  const spelled = new Set((given.match(NUMBER_WORD) ?? []).map((w) => w.toLowerCase()));
  const spelledOut = [...new Set((said.match(NUMBER_WORD) ?? []).map((w) => w.toLowerCase()).filter((w) => !spelled.has(w)))];
  if (spelledOut.length > 0) issues.push(`"${spelledOut.join('", "')}" ${spelledOut.length === 1 ? 'is a number in words that is' : 'are numbers in words that are'} not in ${source}; quote numbers as they are written there and work out no new ones`);
  if (PERCENT.test(said) && !PERCENT.test(given)) issues.push(`no percentage is in ${source}, so none may be stated`);
  const ratio = RATIO.exec(said);
  if (ratio && !RATIO.test(given)) issues.push(`"${ratio[0]}" makes a ratio that is not in ${source}; work out no new numbers`);
  return issues;
}
