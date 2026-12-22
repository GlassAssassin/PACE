// What code checks about a stroke-order exercise before a lesson that holds one is stored (the
// `checked` stage, spec/04 §4.7), and what the lesson builder is told about the type (prompt 08,
// `stroke_catalog`). Node only: the checks look each character up in the installed stroke data.
import { HINT_RUNGS } from '../content/exercise';
import { charsOf, scriptAllows, STROKE_SCRIPT_NAMES, type StrokeChar, type StrokeScript } from './data';
import { MAX_STROKE_CHARS, STROKE_TYPE, type StrokeExercise } from './schema';
import { installedStrokeScripts, loadStrokeChar, STROKE_DATA_SETS, strokeScriptCapabilities, type StrokeScriptCapability } from './store';

/**
 * The code checks for one stroke-order exercise. Problems are added to `issues` and go back to the
 * builder. `lookup` finds a character in the installed data; a test may supply its own.
 */
export function checkStrokeExercise(at: string, e: StrokeExercise, verify: boolean, issues: string[], lookup: (script: StrokeScript, char: string) => StrokeChar | null = loadStrokeChar): void {
  if (!installedStrokeScripts().includes(e.script)) {
    issues.push(`${at}.script: the stroke data for "${e.script}" (${STROKE_SCRIPT_NAMES[e.script]}) is not installed on this computer, so this exercise cannot be checked`);
    return;
  }
  const chars = charsOf(e.characters);
  if (chars.length > MAX_STROKE_CHARS) issues.push(`${at}.characters: at most ${MAX_STROKE_CHARS} characters, found ${chars.length}`);
  for (const ch of chars) {
    if (!scriptAllows(e.script, ch)) issues.push(`${at}.characters: "${ch}" is not ${e.script === 'zh' ? 'a Chinese character' : 'a kana or a kanji'}; give only the characters to write, with no spaces, punctuation or romanization`);
    // The strokes come from the data and from nowhere else: a character the data lacks cannot be asked.
    else if (!lookup(e.script, ch)) issues.push(`${at}.characters: the installed stroke data (${STROKE_DATA_SETS[e.script].package}) has no usable record for "${ch}"; choose another character or another exercise type`);
  }
  if (e.rubric.length > 0) issues.push(`${at}.rubric: strokes are checked by code against stroke data; leave the rubric empty`);
  if (e.accept.length > 0) issues.push(`${at}.accept: a stroke-order exercise has no accepted answers to list; leave it empty`);
  // A check from memory shows nothing until it is answered.
  if (verify && e.guide !== 'none') issues.push(`${at}.guide: a verify item is written from memory on an empty square; use "none"`);
}

/**
 * Outside a lesson a character is always written from memory, shape and all, so the question may
 * not show it: not in its own prompt, and not in a written question shown beside it (`beside`,
 * a transfer question's written form). A lesson's own check may show the character and ask only
 * for the order; an exam, a placement and a transfer question may not.
 */
export function checkStrokeUnseen(at: string, e: Pick<StrokeExercise, 'characters' | 'prompt_md'>, issues: string[], beside?: { at: string; prompt_md: string; what?: string }): void {
  // Compared in one normal form: が can be written as one code point or as か with a combining mark, and looks the same.
  const chars = [...new Set(charsOf(e.characters.normalize('NFC')))];
  const shown = chars.filter((ch) => e.prompt_md.normalize('NFC').includes(ch));
  if (shown.length > 0) issues.push(`${at}.prompt_md: the prompt shows "${shown.join('')}", which is to be written from memory; name the character by its meaning or its reading and leave the character itself out`);
  const near = beside ? chars.filter((ch) => beside.prompt_md.normalize('NFC').includes(ch)) : [];
  if (beside && near.length > 0) issues.push(`${beside.at}: ${beside.what ?? 'the written question'} shows "${near.join('')}", ${beside.what ? `which ${at} asks` : 'the character the other form asks'} to be written from memory; name it by its meaning or its reading there too`);
}

/** What the reviewer is told code already checked (prompt 11, `tool_results`). */
export const STROKE_CHECKS_SUMMARY =
  'every handwriting_stroke exercise names only characters that the installed stroke data has, in a script that is installed; it has no rubric and no answer key, because the strokes, their order and their direction come from that data and are checked by code; a verify item uses guide "none". Not checked by code: whether the prompt, the hints or the explanation describe a stroke order in words (they must not: any such description is the model\'s own and may be wrong), and whether the characters asked for are the ones the node teaches';

const hints = (texts: [string, string, string, string]) => HINT_RUNGS.map((rung, i) => ({ rung, text_md: texts[i]! }));
const common = { difficulty: 2, assets: [], accept: [], rubric: [], distractor_feedback: [], misconception_tags: [], solicit_explanation: false, sources: [], est_minutes: 2 };

export const STROKE_PRACTICE_EXAMPLE: StrokeExercise = {
  ...common,
  id: 'e3',
  node_id: 'n1',
  type: STROKE_TYPE,
  script: 'zh',
  characters: '人',
  guide: 'outline',
  prompt_md: 'Write 人 (rén, "person"), one stroke at a time, over the outline.',
  hints: hints([
    'Look at the outline first. How many separate lines can you see?',
    'Each stroke is one movement without lifting the pen. Decide where the first one starts before you draw.',
    'Use "Show the stroke order" and watch which line is drawn first and from which end.',
    'Copy what you just watched: the same line first, starting from the same end.',
  ]),
  explanation_md: 'The app shows the stroke order from its stroke data. Writing a character the same way each time makes it quicker to write and easier to remember.',
};

export const STROKE_CHECK_EXAMPLE: StrokeExercise = {
  ...common,
  id: 'e4',
  node_id: 'n1',
  type: STROKE_TYPE,
  script: 'zh',
  characters: '人',
  guide: 'none',
  prompt_md: 'From memory, write the character for "person" (rén), stroke by stroke.',
  hints: [],
  explanation_md: 'The right order is shown with your answer, stroke by stroke.',
};

/**
 * What the reviewer is told code checked about a character to write that is asked outside a lesson:
 * in a level exam, a placement or a transfer question (prompt 11, `tool_results`).
 */
export const STROKE_ELSEWHERE_SUMMARY =
  'every handwriting_stroke item names only characters that the installed stroke data has, in a script that is installed; it has no rubric, no accepted answers and no answer key, because the strokes, their order and their direction come from that data and are checked by code; it uses guide "none" and has no hints; its prompt does not show the character it asks for. It is not solved blind: there is no key to compare, and a solver that answers in text cannot write a character. Not checked by code: whether the prompt or the explanation describes a stroke order, a stroke count or a stroke direction in words (they must not: any such description is the model\'s own and may be wrong), and whether the characters asked for are ones the idea teaches';

export interface StrokeCatalogEntry {
  type: typeof STROKE_TYPE;
  use_for: string;
  learner_does: string;
  /** The scripts whose stroke data is installed. Only these may be asked. */
  scripts: StrokeScriptCapability[];
  fields: Record<string, string>;
  rules: string[];
  examples: unknown[];
}

/** Where a character to write from memory may be asked besides a lesson. */
export type StrokePlace = 'exam' | 'placement' | 'transfer';

const PLACE_NOTES: Record<StrokePlace, { use_for: string; way_through: string; rule: string }> = {
  exam: {
    use_for: 'Examining an idea that was taught by writing a character by hand: the learner writes it from memory.',
    way_through: 'A learner who cannot draw may choose each stroke in turn from a list instead. That shows the shape of the character, so code counts such an answer only when every stroke is chosen in turn and the right way around. There is no skip in an exam.',
    rule: 'Ask only for characters the item\'s node teaches. Write no stand-in item for it: choosing the strokes is its way through, and code provides that.',
  },
  placement: {
    use_for: 'Asking a cell of a strand that is about writing characters by hand: the learner writes one from memory.',
    way_through: 'A learner who cannot draw, or who skips, is asked this item\'s own typed "exercise" instead. A skip is no evidence either way.',
    rule: 'Ask for one character, or a short word, that a learner at that level of that strand would be expected to write. The typed "exercise" beside it must be answerable by someone who cannot draw.',
  },
  transfer: {
    use_for: 'Trying an idea that was taught by writing a character by hand in a new setting: the learner writes a character from memory.',
    way_through: 'The node\'s written transfer_probe is what a learner who cannot draw answers instead.',
    rule: 'Ask for a character the node teaches, in a setting the lessons did not use (another word it appears in, another thing it names).',
  },
};

/**
 * The stroke-order type as the writer of an exam, of placement questions or of a course map's
 * transfer questions is told it. Always a check from memory. Empty when no stroke data is installed.
 */
export function strokeCatalogFor(place: StrokePlace, exerciseTypes: readonly string[]): StrokeCatalogEntry[] {
  const scripts = strokeScriptCapabilities();
  if (!exerciseTypes.includes(STROKE_TYPE) || scripts.length === 0) return [];
  const notes = PLACE_NOTES[place];
  return [
    {
      type: STROKE_TYPE,
      use_for: notes.use_for,
      learner_does: `Writes the character one stroke at a time on an empty square, with a pen, a finger, a mouse or the keyboard, from memory. Nothing of the character is shown until the answer has been checked. ${notes.way_through}`,
      scripts,
      fields: {
        script: `One of ${scripts.map((s) => `"${s.script}" (${s.name})`).join(', ')}. Chinese and Japanese can write the same character in a different order, so say which is being learned.`,
        characters: `The character or characters to write, 1 to ${MAX_STROKE_CHARS}, in order, and nothing else: no spaces, punctuation, pinyin or kana readings. Every one must be in the installed stroke data; code checks this.`,
        guide: 'Always "none": an empty square.',
        prompt_md: 'What to write, named by its meaning or its reading. Leave the character itself out of the prompt, so that its shape is recalled too.',
        rubric: 'Always empty: code checks the strokes.',
        accept: 'Always empty.',
        hints: 'Always empty.',
      },
      rules: [
        'Never describe a stroke order, a stroke count or a stroke direction yourself: not in the prompt, the explanation or anywhere else. The app shows them from its stroke data once the answer is checked. A stroke order written from memory can be wrong, and a wrong one taught confidently is worse than none.',
        'There is no answer field. Do not add one.',
        notes.rule,
      ],
      examples: [STROKE_CHECK_EXAMPLE],
    },
  ];
}

/** The stroke-order type for the lesson builder's input. Empty when the type is not available: no stroke data is installed. */
export function strokeCatalog(exerciseTypes: readonly string[]): StrokeCatalogEntry[] {
  const scripts = strokeScriptCapabilities();
  if (!exerciseTypes.includes(STROKE_TYPE) || scripts.length === 0) return [];
  return [
    {
      type: STROKE_TYPE,
      use_for: 'Learning to write a character by hand: its strokes, their order and the direction of each.',
      learner_does:
        'Writes the character one stroke at a time on a square, with a pen, a finger, a mouse or the keyboard. In practice each stroke is checked as it is drawn, and the learner may ask to see the stroke order. In a check from memory the whole character is written first and checked afterwards. A learner who cannot draw may choose each stroke in turn from a list, or skip; a skip is never counted against them.',
      scripts,
      fields: {
        script: `One of ${scripts.map((s) => `"${s.script}" (${s.name})`).join(', ')}. Chinese and Japanese can write the same character in a different order, so say which is being learned.`,
        characters: `The character or characters to write, 1 to ${MAX_STROKE_CHARS}, in order, and nothing else: no spaces, punctuation, pinyin or kana readings. Every one must be in the installed stroke data; code checks this.`,
        guide: '"outline": a faint outline to trace (practice only). "none": an empty square. A verify item always uses "none".',
        prompt_md: 'What to write and what it means or how it sounds. On a verify item you may name the character by its meaning or reading and leave the character itself out, so that its shape is recalled too.',
        rubric: 'Always empty: code checks the strokes.',
      },
      rules: [
        'Never describe a stroke order, a stroke count or a stroke direction yourself: not in the prompt, the hints, the explanation or anywhere else in the lesson. The app shows them from its stroke data. A stroke order written from memory can be wrong, and a wrong one taught confidently is worse than none.',
        'There is no answer field. Do not add one.',
        'On a practice item give four hints about how to look and how to practice (count the lines, watch the order, copy it); on a verify item none.',
        'Teach a character before checking it: use it in a practice item with guide "outline" earlier in the lesson than the verify item that asks for it.',
        'Ask for characters the node teaches. One character per exercise is usually right for a beginner; a short word of two characters is fine once each has been practiced alone.',
      ],
      examples: [STROKE_PRACTICE_EXAMPLE, STROKE_CHECK_EXAMPLE],
    },
  ];
}
