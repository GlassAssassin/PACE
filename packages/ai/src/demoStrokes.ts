// Demo mode's stroke-order exercises. A skill whose name mentions handwriting, stroke order or
// calligraphy gets the plain sample course with these added: on every idea and every term, one
// character to trace over its outline, the same character on an empty square, and a check from
// memory. Every other skill is unchanged.
//
// The same course also asks for a character outside its lessons, so each path can be seen: a review
// card that asks a lesson's check again, a placement question on the "Terms" strand, the first
// question of a level exam, and an idea's transfer question. Each is used only where the app
// offered the form, which it does only while the stroke data is installed.
//
// The sample course names the characters and what they mean. It never describes a stroke: the
// strokes, their order and their direction come from the app's stroke data, and code checks them,
// exactly as with the real AI engine. So this is one part of Demo mode where the check is real.
import { STROKE_CHECK_EXAMPLE, STROKE_PRACTICE_EXAMPLE } from '@pace/core';

export const showsHandwriting = (title: unknown): boolean => /\b(handwriting|stroke[- ]order|calligraphy)\b/i.test(String(title ?? ''));

/** The characters the sample course teaches, in turn: a few of the simplest Chinese characters. */
const CHARACTERS = [
  { char: '人', means: 'person', said: 'rén' },
  { char: '大', means: 'big', said: 'dà' },
  { char: '口', means: 'mouth', said: 'kǒu' },
  { char: '木', means: 'tree', said: 'mù' },
  { char: '山', means: 'mountain', said: 'shān' },
  { char: '日', means: 'sun', said: 'rì' },
] as const;

type Sample = Record<string, unknown>;

/** True when the builder was offered stroke-order practice for Chinese: the stroke data is installed. */
export const strokesOffered = (input: any): boolean => (input?.stroke_catalog ?? []).some((entry: any) => (entry?.scripts ?? []).some((s: any) => s?.script === 'zh'));

/** The character a node teaches: the first node the first character, and round again after the last. */
const characterFor = (nodeId: string) => CHARACTERS[(Math.max(1, Number(String(nodeId).replace(/\D/g, '')) || 1) - 1) % CHARACTERS.length]!;

const SCRIPT = 'zh';
const TYPE = 'handwriting_stroke';
/** True when a list of installed scripts (`capabilities.stroke_scripts`, or a catalog entry's `scripts`) has Chinese. */
const hasChinese = (scripts: unknown): boolean => Array.isArray(scripts) && scripts.some((s: any) => s?.script === SCRIPT);

/** The add-on the teachability report names for a handwriting course, when this installation has it. */
export const demoStrokeAddons = (input: any): string[] => (showsHandwriting(input?.request_text) && (input?.capabilities?.addons_available ?? []).includes('handwriting') ? ['handwriting'] : []);

/**
 * What the course map says of an idea or a term of the handwriting course: it is also taught by
 * writing a character, and an idea's question in a new setting can be answered by writing one.
 * Empty when the map was not offered the type: no stroke data is installed.
 */
export function demoStrokeNodeFields(input: any, nodeId: string, kind: string, types: string[]): Sample {
  if (!showsHandwriting(input?.skill?.title) || kind === 'procedure') return {};
  if (!(input?.capabilities?.exercise_types ?? []).includes(TYPE) || !hasChinese(input?.capabilities?.stroke_scripts)) return {};
  const c = characterFor(nodeId);
  return {
    exercise_types: [...types, TYPE],
    ...(kind === 'concept'
      ? {
          transfer_item: {
            type: TYPE,
            script: SCRIPT,
            characters: c.char,
            prompt_md: `Demo mode, a new setting: you are labeling a drawing for a friend and need the character that means "${c.means}" (${c.said}). Write it from memory, stroke by stroke.`,
            accept: [],
            explanation_md: '',
            est_minutes: 2,
          },
        }
      : {}),
  };
}

/** The characters the placement asks for, level by level: none of them is the first one a lesson teaches. */
const PLACEMENT_CHARACTERS: Record<string, (typeof CHARACTERS)[number]> = { L1: CHARACTERS[2], L2: CHARACTERS[3], L3: CHARACTERS[4] };

/**
 * The handwriting course's "Terms" strand asked by doing it: a character to write from memory.
 * Only when the placement was offered the form. The typed question beside it stands in for it.
 */
export function demoStrokePlacement(input: any, t: any, id: string, shared: Sample): Sample | null {
  if (!showsHandwriting(input?.skill?.title) || t?.strand !== 'terms') return null;
  const catalog = input?.doing_catalog;
  if (!(catalog?.types ?? []).includes(TYPE) || !(catalog?.stroke_catalog ?? []).some((entry: any) => hasChinese(entry?.scripts))) return null;
  const c = PLACEMENT_CHARACTERS[String(t.level_id)] ?? CHARACTERS[2];
  return { ...shared, id, type: TYPE, script: SCRIPT, characters: c.char, guide: 'none', rubric: [], prompt_md: `Demo mode: write the character that means "${c.means}" (${c.said}), stroke by stroke, from memory.` };
}

/** The level exam's first question for the handwriting course: the character its idea teaches, written from memory. */
export function demoStrokeExamItem(node: any, sitting: number): Sample {
  const c = characterFor(String(node?.id ?? 'n1'));
  return { type: TYPE, script: SCRIPT, characters: c.char, guide: 'none', rubric: [], prompt_md: `Demo exam ${sitting}: write the character that means "${c.means}" (${c.said}). Write it from memory, one stroke at a time.` };
}

export function demoStrokeExercises(nodeId: string, newId: () => string): { practice: Sample[]; verify: Sample[] } {
  const c = characterFor(nodeId);
  const named = `${c.char} (${c.said}, "${c.means}")`;
  return {
    practice: [
      { ...structuredClone(STROKE_PRACTICE_EXAMPLE), id: newId(), node_id: nodeId, characters: c.char, guide: 'outline', prompt_md: `Write ${named}, one stroke at a time, over the outline. Use "Show the stroke order" first if you like.` },
      { ...structuredClone(STROKE_PRACTICE_EXAMPLE), id: newId(), node_id: nodeId, characters: c.char, guide: 'none', prompt_md: `Now write ${named} again, this time on an empty square.` },
    ],
    verify: [{ ...structuredClone(STROKE_CHECK_EXAMPLE), id: newId(), node_id: nodeId, characters: c.char, guide: 'none', prompt_md: `From memory, write the character for "${c.means}" (${c.said}), stroke by stroke.` }],
  };
}
