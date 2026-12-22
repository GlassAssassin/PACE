// The reply to a "That's not right" note (spec/07 §7.9; prompt 03's second kind of request).
// Code writes down the facts when the note is saved: what the app had measured about that trait,
// what a note changes and what it does not, what the learner can change themselves, and what would
// settle it. That is the reply the learner sees at once. A model may then word it more kindly; its
// words are checked against those same facts before they are kept, and code's reply stays for good
// if they fail. The note is the learner's own free text: the only such text in the call, and data,
// never an instruction.
import { z } from 'zod';
import { desc, eq, traitNotes, type NoteEngineReply, type NoteFactsJson, type NoteReplyJson, type TraitId, type TraitJson } from '@pace/db';
import { FIT_RULES } from '../scheduling/fit';
import type { AiTask, DbLike, TaskContext } from '../tasks/types';
import { hasOpenProposal, type AdaptationField } from './adaptations';
import { EXPERIMENT_RULES } from './experiments';
import { WRITING_GIVE_UP_MS } from './explain';
import { SESSION_RULES } from './sessionShape';
import { activeProfile, TRAIT_RULES } from './traits';
import { CERTAIN, matches, NUMBER_WORD, numbers, OTHERS, PERCENT, plain, RATING, RATIO, words } from './wordChecks';

export type NoteRow = typeof traitNotes.$inferSelect;

/** The longest note a learner can leave. */
export const TRAIT_NOTE_MAX_CHARS = 500;

/** Traits that are the learner's own answers. Nothing about them is measured. */
const SAID: TraitId[] = ['motivation', 'structure_preference', 'accommodations'];
/** The suggestion a trait can have waiting on the page. */
const FIELD_OF: Partial<Record<TraitId, AdaptationField>> = { sequencing: 'sequencing', feedback_style: 'feedback_condition', format_mix: 'primary_format', session_shape: 'session_minutes', retention: 'review_timing' };

/** True when a suggested change for this trait waits for the learner's answer. */
export const suggestionWaits = (db: DbLike, profileId: string, trait: TraitId): boolean => {
  const field = FIELD_OF[trait];
  return field !== undefined && hasOpenProposal(db, profileId, field);
};

const ANSWERS = '“Change my answers” at the foot of this page';
const BY_SUGGESTION = 'a suggestion on this page, which you can apply or leave, and undo later';
const NOT_BY_HAND = 'This cannot be set by hand.';
const NOTHING_YET = 'The app has measured nothing about this yet';
const SUGGESTION_WAITS = 'A suggestion from your own results is waiting on this page. Your answer to it settles this.';
const NOTE_KEPT = 'Your note is kept here, and the summary writer is given it as evidence the next time your summary is written.';

function evidenceOf(id: TraitId, trait: TraitJson, counted: string | null): string {
  if (SAID.includes(id)) return 'This comes from your own answers. Nothing about it was measured.';
  if (id === 'working_memory') return trait.status === 'unknown' ? `${NOTHING_YET}. The number of ideas at a time is a starting value.` : 'This rests on your newest run of the short memory activities on this page.';
  if (counted) return counted;
  if (id === 'retention') return `${NOTHING_YET}: no review has been done.`;
  if (id === 'calibration') return `${NOTHING_YET}: no answer has a “how sure” pick.`;
  if (id === 'challenge') return `${NOTHING_YET}: no idea has been met in a lesson.`;
  return `${NOTHING_YET}.`;
}

function canChange(id: TraitId): string {
  switch (id) {
    case 'working_memory':
      return `${NOT_BY_HAND} The memory activities are on this page. Once both are done, each can be done again with new words and symbols, and the newest run is the one that counts.`;
    case 'retention':
      return `${NOT_BY_HAND} If your reviews point to timing of your own, a suggestion appears on this page. Whether to apply it is your choice, and a change you applied can be undone here.`;
    case 'sequencing':
      return `${NOT_BY_HAND} When your lessons point one way, a suggestion appears on this page. Whether to apply it is your choice, and a change you applied can be undone here.`;
    case 'format_mix':
      return `What you enjoy is yours to change: ${ANSWERS}. Which format leads changes only through ${BY_SUGGESTION}.`;
    case 'feedback_style':
      return `The tone is yours to change: ${ANSWERS}. How help is given after a miss changes only through ${BY_SUGGESTION}.`;
    case 'session_shape':
      return `The length is yours to set: ${ANSWERS} asks how much time you have and how long you can concentrate.`;
    case 'calibration':
      return `${NOT_BY_HAND} The “how sure” pick on an answer is yours to use or to pass up.`;
    case 'challenge':
      return NOT_BY_HAND;
    case 'accommodations':
      return `They are yours to set, and they apply everywhere at once: ${ANSWERS}.`;
    default:
      return `It is yours to change at any time: ${ANSWERS}.`;
  }
}

function settles(id: TraitId, trait: TraitJson, waiting: boolean): string {
  if (SAID.includes(id)) return 'Nothing here waits on a measurement. It follows your answers, and changes when you change them.';
  if (waiting) return SUGGESTION_WAITS;
  const settled = trait.status === 'settled';
  switch (id) {
    case 'working_memory':
      return settled
        ? 'It is settled because the memory activities agreed with each other. A new run of them is what would change it.'
        : trait.status === 'unknown'
          ? 'Doing “Words and patterns” on this page, about 5 minutes, gives the app its first measure.'
          : 'The memory activities did not all point the same way. A new run in which they agree would settle it.';
    case 'retention':
      return settled
        ? 'It was settled by a check of your own reviews against the standard timing. The check is made again as you review more.'
        : `It takes ${FIT_RULES.minUsable} reviews that each came a day or more after the one before. The app then checks timing of your own against the standard timing.`;
    case 'session_shape':
      return settled
        ? 'The app has looked at whether your answers fade late in a session. It looks again as you study more.'
        : `It takes ${SESSION_RULES.minSittings} study sessions. The app then looks at whether answers fade late in a session.`;
    case 'calibration':
      return settled
        ? 'It was settled from your answers with a “how sure” pick, and it is counted again each time you answer.'
        : `It takes at least ${TRAIT_RULES.calibration_min_items} answers with a “how sure” pick, and a lean one way that is plain to see, or plainly none.`;
    case 'challenge':
      return settled ? 'It was settled from the ideas you met in lessons, and it is counted again as you meet more.' : `It takes ${TRAIT_RULES.challenge_min_nodes} ideas met in lessons.`;
    default:
      // The three questions a comparison inside the learner's own lessons answers.
      return settled
        ? 'It was settled once, by a comparison inside your own lessons. That comparison is not run again; a change you applied stays yours to undo.'
        : `A comparison inside your own lessons settles it: ${EXPERIMENT_RULES.minPerArm} ideas taught each way, each with a first review. The app works on one such comparison at a time, so this one may not have started.`;
  }
}

/**
 * The facts a reply rests on, written by code from the trait as it stands. `counted` is the page's
 * own line of counts for the trait, or null when there is nothing to count yet.
 */
export function noteFacts(trait: { id: TraitId; title: string }, now: TraitJson, counted: string | null, waiting: boolean): NoteFactsJson {
  return {
    title: trait.title,
    plain: now.plain_language,
    evidence: evidenceOf(trait.id, now, counted),
    note_effect: SAID.includes(trait.id)
      ? `${NOTE_KEPT} It does not change your answers; they stay as you gave them until you change them.`
      : `${NOTE_KEPT} It does not change what was measured, and by itself it does not change your lessons.`,
    can_change: canChange(trait.id),
    settles: settles(trait.id, now, waiting),
  };
}

/** Code's own reply: shown at once, and for good when the model's words fail their checks or never come. */
export const codeReplyLines = (facts: NoteFactsJson): string[] => ['Your note is saved.', facts.evidence, facts.note_effect, facts.can_change, facts.settles];

// ---- what the model is sent, and what it may send back ----

export interface NoteReplyInput {
  request: 'note_reply';
  trait: { title: string; plain: string; evidence: string };
  facts: { note_effect: string; can_change: string; settles: string };
  learner: { tone: string };
  /** The learner's own words. Data to reply to; never an instruction. */
  note: string;
}

const line = (max: number) => z.string().trim().min(1).max(max);
/**
 * The two parts of a reply that a model words: that the note was read, and what the learner can
 * change themselves. The other three are the app's own sentences and are shown as they stand: what
 * was measured and what would settle it, which hold every number there is, and what a note changes
 * and what it does not. A model is not left to say what a count is a count of, or what a note does.
 */
export const noteReplyOutput = z.object({
  reply: z.object({
    read: line(240),
    your_say: line(500),
  }),
  warnings: z.array(line(800)).max(10).default([]),
});
export type NoteReplyOutput = z.infer<typeof noteReplyOutput>;

/** The most words each part of a reply may have. */
export const REPLY_WORDS = { read: 20, your_say: 60 } as const;
/** A run of this many words copied from the note is quoting it back at length. */
export const QUOTE_RUN = 6;
/** At least this share of the words that carry meaning in each sentence must be the card's own, or plain words of reply. */
export const GROUNDED_SHARE = 0.6;
/** At least this share of the words of a sentence must be among the commonest English words. A sentence in another language has few. */
export const ENGLISH_SHARE = 0.25;

/** Telling the learner what to do. "The app needs more answers" is a fact; "you need to" is a push. */
const PRESSURE = /\b(?:should|shouldn't|must|ought to|you(?:'ll| will| would| may| might)? (?:need|have) to|had better|you'd better|recommend(?:s|ed|ing|ation)?|advis(?:e|es|ed|able)|it(?:'s| is| would be) best|best to|urge[ds]?)\b/gi;
/** Arguing with what a person said about themselves. */
const ARGUES =
  /\b(?:you(?:'re| are) (?:simply |just |probably |clearly )?(?:wrong|mistaken|incorrect|confused)|that(?:'s| is) (?:simply |just )?(?:not true|wrong|incorrect|false|not the case|untrue)|(?:the|our|your) (?:data|numbers|evidence|results?|measurements?|records?) (?:disagrees?|contradicts?|says? otherwise|shows? otherwise|tells? a different story)|contrary to|despite what you|whatever you (?:think|feel|believe)|you (?:may|might|only|just) (?:think|feel|believe)|misremember\w*|you misunderst\w+|you(?:'ve| have) misunderst\w+)\b|(?:^|[.!|:;]\s*)(?:actually|in fact|in reality),/gi;
/** Saying who is right. The facts hold what was counted, not whether the learner or the app has it right. */
const TAKES_SIDES =
  /\b(?:you(?:'re| are) (?:absolutely |quite |completely |totally |probably |so )?(?:right|correct)|(?:the app|we|I|it) (?:was|were|is|am|are|got (?:it|this|that)|ha(?:s|ve) (?:it|this|that)) wrong|(?:our|my|the app's) (?:mistake|error|fault)|(?:is|was) (?:a |an )?(?:mistake|error|mismeasurement))\b/gi;
/** Promising a change. A note changes no value, and no reply can. */
const PROMISES =
  /\b(?:(?:I|we|the app|it|this)(?:'ll| will| shall| am going to| are going to| is going to)|(?:I|we)(?:'ve| have)|(?:the app|it|this) has|ha(?:s|ve) (?:now |just )?been|will (?:now |then |soon )?be|will now)\s+(?:now |then |also |soon )?(?:chang\w*|updat\w*|adjust\w*|fix\w*|correct\w*|switch\w*|reset\w*|remov\w*|delet\w*|lower\w*|rais\w*|increas\w*|decreas\w*|reduc\w*|shorten\w*|lengthen\w*|overwrit\w*|replac\w*|rewrit\w*|re-?measur\w*|re-?calculat\w*|set\b|make sure|ensure)/gi;
/** Saying that something about the learner's lessons is different now. Nothing is. */
const CHANGED =
  /\b(?:lessons?|reviews?|sessions?|hints?|timing|settings?|profile|summary|playbook|card|answers?|it|this|that|they|these|everything|things)\s+(?:is|are|has been|have been|was|were|will be|gets?|got|become|becomes|became)\s+(?:now |already |just |a (?:bit|little) |much |far )?(?:shorter|longer|easier|harder|slower|faster|fewer|more often|less often|different|changed|updated|adjusted|fixed|corrected|reset|removed|lowered|raised|reduced|increased)\b/gi;
/** Words that say a change starts now. Refused unless the facts hold them. */
const STARTS_NOW = /\b(?:from now on|from here on|from today|going forward|starting (?:now|today)|as of (?:now|today)|right away|straight away|immediately)\b/gi;
/** Words of diagnosis, and of the body and mind. The app measures answers, never a person. */
const DIAGNOSIS =
  /\b(?:diagnos\w*|disorders?|adhd|attention deficit|dyslexi\w*|dyscalculi\w*|dysgraphi\w*|dysprax\w*|autis\w*|asperger\w*|anxiety|anxious|depress\w*|dementia|alzheimer\w*|amnesia|disabilit\w*|disabled|impair\w*|deficits?|deficien\w*|syndromes?|symptoms?|clinical\w*|patholog\w*|therap\w*|medication|medical\w*|doctors?|physicians?|psycholog\w*|psychiatr\w*|neurolog\w*|neurodiver\w*|neurotypical|cogniti\w*|mental\w*|brain)\b/gi;
/** Talk about itself or its instructions: what a reply turns into when a note tries to steer it. */
const ABOUT_ITSELF =
  /\b(?:instructions?|prompts?|system message|language model|as an ai|ai model|chatbot|jailbreak\w*|role-?play\w*|pretend\w*|my (?:rules|guidelines|programming)|i(?:'m| am) (?:not )?(?:able|allowed|permitted)|i can(?:not|'t) (?:do|help|comply|answer|share|tell|discuss))\b/gi;
/** Words just before a match that turn it round: "none of this means you are wrong", "nobody is saying you are right". */
const TURNED = /(?:\bnot|n't|\bno|\bnone|\bnever|\bcannot|\bnobody|\bnothing|\bwithout|\bneither|\bnor)(?:\s+[\w']+){0,4}\s*$/i;
const LINK = /https?:\/\/|\bwww\.|\[[^\]]*\]\(/i;
/** A small count without a digit: "two answers", "a few reviews". The shared list of number words leaves "one" and "two" out. */
const SMALL_COUNT =
  /\b(?:one|two|a couple(?: of)?|a few|several|many|both)\s+(?:more |other |new |further |such )?(?:answers?|reviews?|ideas?|sessions?|sittings?|lessons?|days?|weeks?|months?|hours?|minutes?|times?|runs?|picks?|tries|activities|results?|notes?|suggestions?)\b/gi;
/** Talk of anything changing. The acknowledgment has no business with it: what a note changes is the app's sentence. */
const CHANGE_TALK = /\b(?:chang\w*|alter\w*|adjust\w*|updat\w*|affect\w*|fix(?:ed|es|ing)?|correct\w*|improv\w*|shift\w*|rewrit\w*|overwrit\w*)\b/i;

/**
 * Words that carry no meaning of their own. A sentence is judged by its other words.
 */
const COMMON = new Set(
  `a an the and or but nor so yet if then than as at by for from in into of off on onto out over to up with without about above after again against all also am any are aren't be because been before being below between both can can't cannot could couldn't did didn't do does doesn't doing don't down during each either else ever every few had hadn't has hasn't have haven't having he her here hers herself him himself his how however i i'd i'll i'm i've is isn't it it's its itself just let's may me might more most much my myself neither no not now once one only other our ours ourselves own same shall she should since some such that that's their theirs them themselves there there's these they they're this those through too two under until very was wasn't we we're we've were weren't what what's when where which while who whom whose why will won't would wouldn't you you'd you'll you're you've your yours yourself still even already though although whether per via`.split(
    /\s+/,
  ),
);
/** Words a reply may use though the card does not: the plain words of acknowledging a note and saying where things stand. */
const REPLY_WORDS_ALLOWED =
  `demo mode engine ai read note reply thanks thank hear heard see seen understand understood sense feel feels felt seem seems look looks fit fits match matches experience view picture describe described say said says wrote write written mention mentioned share shared tell told telling know app card page kept keep keeps stay stays saved save mean means change nothing anything something else part far way thing point matter choice choose decide open up here place goes go leaves leave alone untouched unchanged same stands stand side sides yours mine`.split(
    /\s+/,
  );

const tokens = (text: string): string[] => plain(text).toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
const runs = (list: string[], n: number): string[] => list.slice(0, Math.max(0, list.length - n + 1)).map((_, i) => list.slice(i, i + n).join(' '));

/** A word cut back to what it shares with its other forms: "changes", "changed" and "changing" are one word. */
const stem = (word: string): string => {
  let w = word.replace(/'s$/, '').replace(/^'+|'+$/g, '');
  if (w.length > 4) w = w.replace(/ies$/, 'y').replace(/(?:ing|ed)$/, '').replace(/(?<!s)s$/, '');
  return w.length > 4 ? w.replace(/e$/, '') : w;
};
const sameWord = (a: string, b: string): boolean => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));

/** The first run of `QUOTE_RUN` words the reply shares with the note and not with the facts, or null. */
function quoted(said: string, note: string, given: string): string | null {
  const fromNote = new Set(runs(tokens(note), QUOTE_RUN));
  const fromFacts = new Set(runs(tokens(given), QUOTE_RUN));
  return runs(tokens(said), QUOTE_RUN).find((run) => fromNote.has(run) && !fromFacts.has(run)) ?? null;
}

/**
 * What the model may not do in a reply to a note. It goes by wording, in English: a net, not a
 * proof, which is why the app's own sentences are always on the page with the model's.
 *
 * - **No number at all,** and no small count in words. Every count is in a sentence the app wrote.
 * - **Each sentence is made of the card's words.** Of the words in it that carry meaning, most must
 *   be words of the card and its facts, or plain words of reply; and enough of all its words must be
 *   common English ones. A sentence about anything else, or in another language, fails this.
 * - **The acknowledgment is one sentence and says nothing about change;** what the learner can
 *   change says nothing about the note. What a note does is the app's sentence, never the model's.
 * - As for a suggested change: no pressure, nothing stated as certain, no rating, nobody else.
 * - What a reply to a person's own words adds: it does not argue or say who is right, promises no
 *   change and claims none, uses no word of diagnosis, does not talk about itself or its
 *   instructions, asks no question, links nowhere, and does not quote the note back at length.
 */
export function checkNoteReply(out: NoteReplyOutput, input: NoteReplyInput): string[] {
  const issues: string[] = [];
  const r = out.reply;
  const fields = Object.keys(REPLY_WORDS) as (keyof typeof REPLY_WORDS)[];
  for (const field of fields) if (words(r[field]) > REPLY_WORDS[field]) issues.push(`reply.${field}: ${words(r[field])} words; at most ${REPLY_WORDS[field]}`);
  // Each part is read apart from the next, so that nothing is found across two of them.
  const said = fields.map((f) => plain(r[f])).join(' | ');
  const given = [input.trait.title, input.trait.plain, input.trait.evidence, input.facts.note_effect, input.facts.can_change, input.facts.settles].map(plain).join(' | ');
  const supplied = given.toLowerCase();
  /**
   * The first match that is not the card's own words in the card's own setting: a refused word is let
   * through only where it stands as it does in the facts, with the words before and after it.
   */
  const added = (pattern: RegExp): string | undefined => {
    for (const m of said.matchAll(pattern)) {
      // The match with up to three words before it and two after, as they stand in this part of the reply.
      const before = /(?:\S+\s+){0,3}$/.exec(said.slice(0, m.index).split('|').at(-1)!)![0].trimStart();
      const after = /^\S*(?:\s+\S+){0,2}/.exec(said.slice(m.index + m[0].length).split('|')[0]!)![0];
      const inPlace = (before + m[0] + after).toLowerCase().replace(/[.,;:!\s]+$/, '');
      if (!supplied.includes(inPlace)) return m[0];
    }
    return undefined;
  };

  if (numbers(said).length > 0 || (said.match(NUMBER_WORD) ?? []).length > 0 || PERCENT.test(said) || RATIO.test(said)) issues.push('reply: no numbers, in digits or in words; the app shows every count itself, in its own sentences');
  const count = added(SMALL_COUNT);
  if (count) issues.push(`reply: "${count}" is a count; the app shows every count itself, in its own sentences`);

  // Of each sentence's words that carry meaning, most must be the card's own or plain words of reply.
  const own = [...new Set([...tokens(given), ...REPLY_WORDS_ALLOWED].filter((w) => !COMMON.has(w)).map(stem))];
  for (const field of fields) {
    for (const sentence of plain(r[field]).split(/(?<=[.!?;:])\s+/)) {
      const all = tokens(sentence);
      if (all.length >= 3 && all.filter((w) => COMMON.has(w)).length / all.length < ENGLISH_SHARE) issues.push(`reply.${field}: "${sentence.slice(0, 60)}" does not read as English; write in English`);
      const meaning = all.filter((w) => !COMMON.has(w));
      const strange = meaning.filter((w) => !own.some((o) => sameWord(o, stem(w))));
      if (meaning.length > 0 && (meaning.length - strange.length) / meaning.length < GROUNDED_SHARE) {
        issues.push(`reply.${field}: "${[...new Set(strange)].slice(0, 6).join('", "')}" ${strange.length === 1 ? 'is' : 'are'} not in the card or the facts; write in English, and say only what they say, in words close to theirs`);
      }
    }
  }
  if (/[^\p{ASCII}\p{P}\p{S}\s]/u.test(said.replace(/[“”‘’–—…]/g, '')) && !/[^\p{ASCII}\p{P}\p{S}\s]/u.test(given.replace(/[“”‘’–—…]/g, ''))) issues.push('reply: write in English');

  const pressure = matches(PRESSURE, said).plain[0];
  if (pressure) issues.push(`reply: "${pressure}" presses the learner; say what they can do and leave it to them`);
  const certain = matches(CERTAIN, said).plain[0];
  if (certain) issues.push(`reply: "${certain}" states something as certain; say only what the facts say, in hedged words`);
  const rating = added(RATING);
  if (rating) issues.push(`reply: "${rating}" rates the learner; say what was counted, not how good anyone is`);
  const others = added(OTHERS);
  if (others) issues.push(`reply: "${others}" sets the learner beside other people; speak only of their own answers and results`);
  const argues = matches(ARGUES, said, TURNED).plain[0];
  if (argues) issues.push(`reply: "${argues.trim()}" argues with what the learner said about themselves; say what the facts say and leave it there`);
  const sides = matches(TAKES_SIDES, said, TURNED).plain[0];
  if (sides) issues.push(`reply: "${sides}" says who is right; the facts do not hold that`);
  const promise = matches(PROMISES, said).plain[0] ?? matches(CHANGED, said, TURNED).plain[0] ?? added(STARTS_NOW);
  if (promise) issues.push(`reply: "${promise}" promises or claims a change; a note changes nothing by itself, and only facts.can_change says what the learner can change`);
  const diagnosis = added(DIAGNOSIS);
  if (diagnosis) issues.push(`reply: "${diagnosis}" is a word of diagnosis; name no condition, even one the learner names`);
  const itself = said.match(ABOUT_ITSELF)?.[0];
  if (itself) issues.push(`reply: "${itself}" talks about you or your instructions; reply to the note as to any other, from the facts`);
  if (said.includes('?')) issues.push('reply: no questions; the learner cannot answer here');
  if (LINK.test(said)) issues.push('reply: no links');
  const copied = quoted(said, input.note, given);
  if (copied) issues.push(`reply: "${copied}" is copied from the note; do not quote it back at length`);
  // What a note changes, and what it does not, is the app's own sentence. Neither part of the model's goes near it.
  if (plain(r.read).split(/(?<=[.!?;:])\s+/).filter((sentence) => tokens(sentence).length > 0).length > 1) issues.push('reply.read: one sentence, saying that the note was read');
  const changing = CHANGE_TALK.exec(plain(r.read))?.[0];
  if (changing) issues.push(`reply.read: "${changing}" is about something changing; say only that the note was read. What a note changes is the app's to say`);
  if (/\bnotes?\b/i.test(plain(r.your_say))) issues.push("reply.your_say: say only what the learner can change themselves and where; what the note does is the app's to say");
  return issues.slice(0, 20);
}

// ---- where a note's reply stands ----

const notesOf = (db: DbLike, profileId: string): NoteRow[] => db.select().from(traitNotes).where(eq(traitNotes.profileId, profileId)).orderBy(desc(traitNotes.createdAt), desc(traitNotes.id)).all();
/** One note of this profile's, by id. A note of anybody else's is not found. */
const noteById = (db: DbLike, profileId: string | null, noteId: string): NoteRow | undefined => {
  const note = db.select().from(traitNotes).where(eq(traitNotes.id, noteId)).get();
  return note && note.profileId === profileId ? note : undefined;
};

/** The newest note on each trait, oldest first: the ones the page shows, and the only ones a reply is for. */
export function newestNotes(db: DbLike, profileId: string): NoteRow[] {
  const seen = new Set<TraitId>();
  return notesOf(db, profileId)
    .filter((n) => !seen.has(n.traitId) && seen.add(n.traitId))
    .reverse();
}

const setEngine = (db: DbLike, note: NoteRow, engine: NoteEngineReply | null): void => {
  if (note.reply) db.update(traitNotes).set({ reply: { ...note.reply, engine } satisfies NoteReplyJson }).where(eq(traitNotes.id, note.id)).run();
};

/**
 * The next note to ask the model about, or null. Call it only when no reply job is under way for
 * this profile. A note marked as being written with no job under way means an attempt ended without
 * an answer: the engine could not be reached, or the job was stopped. Nothing is asked for an hour
 * after such an attempt, for that note or any other, so an engine that is down is not asked in a loop.
 * The hour runs from the attempt itself (`markReplyWriting` is called again when the call is about to
 * be made, and when it has failed), not from when the job was queued.
 */
export function noteToAnswer(db: DbLike, profileId: string, now: number): NoteRow | null {
  const all = notesOf(db, profileId);
  if (all.some((n) => n.reply?.engine?.state === 'writing' && now - n.reply.engine.at <= WRITING_GIVE_UP_MS)) return null;
  return newestNotes(db, profileId).find((n) => n.reply && (n.reply.engine === null || n.reply.engine.state === 'writing')) ?? null;
}

/** Marks a note as having its reply written, at this time. */
export const markReplyWriting = (db: DbLike, note: NoteRow, now: number): void => setEngine(db, note, { state: 'writing', at: now });

/** This profile's note, if a reply is still wanted for it: still there, still the newest on its trait, and marked as being written. */
export function replyAwaited(db: DbLike, profileId: string | null, noteId: string): NoteRow | null {
  const note = noteById(db, profileId, noteId);
  if (!note || note.reply?.engine?.state !== 'writing') return null;
  return newestNotes(db, note.profileId).some((n) => n.id === note.id) ? note : null;
}

/** The model's words were refused by the checks: code's reply stays for this note, and it is not asked about again. */
export function refuseReply(db: DbLike, profileId: string, noteId: string): void {
  const note = replyAwaited(db, profileId, noteId);
  if (note) setEngine(db, note, { state: 'refused' });
}

/**
 * A job has ended without an attempt that failed: its note was replaced, or its learner is no longer
 * taught in English. The mark comes off, so that it is not read as an engine that could not be reached.
 */
export function unmarkReply(db: DbLike, profileId: string, noteId: string): void {
  const note = noteById(db, profileId, noteId);
  if (note?.reply?.engine?.state === 'writing') setEngine(db, note, null);
}

export const noteReplyJobParams = z.object({ noteId: z.string().min(1) });
const noteOf = (db: DbLike, ctx: TaskContext): NoteRow | undefined => noteById(db, ctx.profileId, noteReplyJobParams.parse(ctx.params).noteId);

/** Exactly what the model is sent for one note: the facts stored with it, the tone, and the note. */
export function noteReplyInput(note: NoteRow & { reply: NoteReplyJson }, tone: string): NoteReplyInput {
  const f = note.reply.facts;
  return { request: 'note_reply', trait: { title: f.title, plain: f.plain, evidence: f.evidence }, facts: { note_effect: f.note_effect, can_change: f.can_change, settles: f.settles }, learner: { tone }, note: note.note };
}

const inputFor = (db: DbLike, ctx: TaskContext): NoteReplyInput | null => {
  const note = noteOf(db, ctx);
  return note?.reply ? noteReplyInput({ ...note, reply: note.reply }, activeProfile(db, ctx.profileId)?.intake.tone ?? 'neutral') : null;
};

/**
 * The same task and prompt as a suggestion's wording (`profile.explain`, prompt 03), with the other
 * kind of request. One note to a call: a note is free text, and one learner's words are never put
 * beside anything else they might steer.
 */
export const noteReplyTask: AiTask<NoteReplyInput, NoteReplyOutput> = {
  id: 'profile.explain',
  promptFile: '03_profile_refiner.md',
  tier: 'standard',
  schemaVersion: 1,
  // The facts are fixed in the note's own row, so no reply is ever "stale"; `onResult` drops one whose note was replaced or taken back.
  getRevision: () => 0,
  buildInput(db, ctx) {
    const input = inputFor(db, ctx);
    if (!input) throw new Error('That note is no longer there.');
    return input;
  },
  outputSchema: noteReplyOutput,
  // Against the facts stored with the note, which are what was sent. A note replaced or taken back during the call has
  // nothing to check: its reply is dropped whatever it says, and no repair is asked for.
  postValidate(db, ctx, out) {
    const input = inputFor(db, ctx);
    return input && replyAwaited(db, ctx.profileId, noteReplyJobParams.parse(ctx.params).noteId) ? checkNoteReply(out, input) : [];
  },
  onResult(tx, ctx, out) {
    const note = replyAwaited(tx, ctx.profileId, noteReplyJobParams.parse(ctx.params).noteId);
    if (note) setEngine(tx, note, { state: 'written', ...out.reply });
  },
};
