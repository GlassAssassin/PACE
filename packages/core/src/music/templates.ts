// Variant templates for music procedures (DECISIONS §2.10, `answer.kind: "music_theory"`).
// A template draws its parameters from a seed and its key is worked out by a whitelisted call, so
// a review of such a concept asks a fresh problem with no AI call, as the `math_expr` ones do.
//
// `answer.call` is a music call (`theory.ts`), optionally led by one word that says how the
// problem is put to the learner:
//   interval_between(low, high)                       in words only
//   show interval_between(low, high)                  the notes the call reads are drawn on a staff
//   hear interval_between(low, transpose(low, iv))    the notes are played and not drawn: ear training
// With `show` and `hear` the notes are the outermost call's note arguments, each one a moment of
// its own, and a list of notes is one chord. The key is computed from those same notes.
import { Note } from 'tonal';
import { compile, MathError, RESERVED_NAMES, variablesIn } from '../math/evaluator';
import { createRng, PRNG_ID } from '../random';
import type { TemplateCheck, VariantTemplate } from '../variants/template';
import { buildMusicPublic, type MusicPublic } from './exercise';
import { checkNotation } from './notation';
import type { NotationSpec } from './schema';
import { callRefs, callReturns, checkMusicAnswer, evaluateCallFull, formatValue, MusicError, parseCall, parseInterval, parseQuality, type AnswerMode, type MusicCheck, type MusicValue, type ParsedCall } from './theory';

export type Presentation = 'words' | 'notation' | 'sound';

export interface MusicVariant {
  seed: string;
  prng: string;
  params: Record<string, number | string>;
  stem: string;
  /** `value` is the key in words; `key` is the value answers are compared with. */
  answer: { kind: 'music_theory'; value: string; key: MusicValue; mode: AnswerMode };
  present: Presentation;
  /** The notes drawn (`notation`) or played (`sound`); null for a problem in words. */
  spec: NotationSpec | null;
  /** For a heard problem: the names to pick from, when the template's own options are the natural list. */
  choices: string[];
}

export const isMusicVariant = (v: unknown): v is MusicVariant => typeof v === 'object' && v !== null && (v as { answer?: { kind?: string } }).answer?.kind === 'music_theory';

/** A music template may have at most this many parameter combinations, because every one is checked. */
export const MAX_COMBINATIONS = 2000;
const MIN_SAMPLES = 20;
/** What a "hear" problem may ask: calls whose answer is about exactly the notes they are given, which are the notes played. */
const HEAR_CALLS = ['interval_between', 'chord_quality'];

type Param = VariantTemplate['params'][number];
interface Prepared {
  params: { param: Param; values: (number | string)[] }[];
  constraints: ((scope: Record<string, number>) => number)[];
  call: ParsedCall;
  present: Presentation;
  stem: string;
}

function readCall(source: string): { call: ParsedCall; present: Presentation } {
  const m = /^\s*(show|hear)\s+(.*)$/s.exec(source);
  return { call: parseCall(m ? m[2]! : source), present: m ? (m[1] === 'show' ? 'notation' : 'sound') : 'words' };
}

function prepare(template: VariantTemplate): { problems: string[]; prepared?: Prepared } {
  const problems: string[] = [];
  const names = new Set<string>();
  const used = new Set<string>();
  const numeric = new Set<string>();
  const params: Prepared['params'] = [];
  for (const param of template.params) {
    const label = `Parameter "${param.name}"`;
    if (names.has(param.name)) problems.push(`${label} has a duplicate name; names must be unique.`);
    names.add(param.name);
    if (RESERVED_NAMES.includes(param.name) || param.name.endsWith('_index')) problems.push(`${label} uses a reserved name.`);
    if (param.type === 'choice') {
      const options = param.options ?? [];
      if (options.length < 2 || options.some((o) => !o.trim()) || new Set(options).size !== options.length) problems.push(`${label} needs 2 to 12 different choice options.`);
      params.push({ param, values: options });
      numeric.add(`${param.name}_index`);
    } else if (param.type === 'int') {
      const { min, max } = param;
      const step = param.step ?? 1;
      if (min === null || max === null || !Number.isInteger(min) || !Number.isInteger(max) || !Number.isInteger(step) || step <= 0 || min > max) {
        problems.push(`${label}: an int needs whole-number min <= max and a positive whole step.`);
        params.push({ param, values: [] });
      } else if ((max - min) / step > MAX_COMBINATIONS) {
        problems.push(`${label} has too many values for a music template.`);
        params.push({ param, values: [] });
      } else {
        params.push({ param, values: Array.from({ length: Math.floor((max - min) / step) + 1 }, (_, i) => min + i * step) });
      }
      numeric.add(param.name);
    } else {
      problems.push(`${label}: a music template uses choice and int parameters only.`);
      params.push({ param, values: [] });
    }
  }

  const constraints: Prepared['constraints'] = [];
  template.constraints.forEach((source, i) => {
    const label = `Constraint ${i + 1} ("${source}")`;
    try {
      for (const name of variablesIn(source)) {
        if (numeric.has(name)) used.add(name.replace(/_index$/, ''));
        else if (!['pi', 'e'].includes(name.toLowerCase())) problems.push(`${label} reads unknown name "${name}"; a text parameter is read as <name>_index.`);
      }
      constraints.push(compile(source));
    } catch (error) {
      if (!(error instanceof MathError)) throw error;
      problems.push(`${label} cannot parse: ${error.message}`);
    }
  });

  for (const field of ['expr', 'language', 'solution_code', 'tests'] as const) {
    if (template.answer[field] !== null) problems.push(`Answer ${field} must be null for music_theory.`);
  }
  let read: { call: ParsedCall; present: Presentation } | undefined;
  if (!template.answer.call?.trim()) problems.push('Answer call is required for music_theory.');
  else {
    try {
      read = readCall(template.answer.call);
      for (const name of callRefs(read.call)) {
        if (names.has(name)) used.add(name);
        else problems.push(`Answer call reads unknown name "${name}".`);
      }
      // What is heard must be all the key is about. `hear transpose(note, interval)` would play one note and ask for another.
      if (read.present === 'sound' && !HEAR_CALLS.includes(read.call.fn)) {
        problems.push(`A "hear" call must be ${HEAR_CALLS.join(' or ')}: its answer is then about exactly the notes that are played.`);
      }
    } catch (error) {
      if (!(error instanceof MusicError)) throw error;
      problems.push(`Answer call: ${error.message}`);
    }
  }

  for (const match of template.stem.matchAll(/\{([^{}]*)\}|[{}]/g)) {
    const name = match[1];
    if (name === undefined) problems.push(`Stem has a stray "${match[0]}".`);
    else if (!names.has(name)) problems.push(`Stem has an unknown placeholder "${match[0]}".`);
    // What is heard must not also be read: a listening problem's stem names none of its parameters.
    else if (read?.present === 'sound') problems.push(`Stem uses {${name}}, but a "hear" problem must not show its parameters.`);
    else used.add(name);
  }
  for (const name of names) {
    if (!used.has(name)) problems.push(`Parameter "${name}" is unused; use it in the stem, the answer call, or a constraint.`);
  }
  const combinations = params.reduce((n, p) => n * Math.max(1, p.values.length), 1);
  if (combinations > MAX_COMBINATIONS) problems.push(`A music template may have at most ${MAX_COMBINATIONS} parameter combinations, because every one is checked; this one has ${combinations}.`);
  return { problems, prepared: read ? { params, constraints, call: read.call, present: read.present, stem: template.stem } : undefined };
}

/** The notes of the outermost call, one moment each: a note alone, a list of notes together. */
function presented(kinds: readonly string[], args: unknown[], present: Presentation): NotationSpec | null {
  if (present === 'words') return null;
  const moments = kinds.flatMap((kind, i) => (kind === 'note' ? [[args[i] as string]] : kind === 'notes' ? [args[i] as string[]] : []));
  if (moments.length === 0) throw new MusicError('A "show" or "hear" call needs at least one note argument to draw or play.');
  const midi = moments.flat().map((n) => Note.get(n).midi);
  if (midi.some((m) => m === null || m === undefined)) throw new MusicError('Notes that are drawn or played need an octave, such as C4.');
  const chord = moments.some((m) => m.length > 1);
  return {
    // Notes that sit mostly below middle C read better in the bass clef.
    clef: (midi as number[]).reduce((sum, m) => sum + m, 0) / midi.length < 58 ? 'bass' : 'treble',
    key: 'C',
    meter: null,
    tempo: 80,
    events: moments.map((notes) => ({ notes: [...notes].sort((a, b) => (Note.get(a).midi ?? 0) - (Note.get(b).midi ?? 0)), duration: chord ? ('w' as const) : ('h' as const) })),
  };
}

/** The template's own list of names, when one of its choice parameters is exactly what the learner picks from. */
function ownChoices(prepared: Prepared, key: MusicValue, mode: AnswerMode): string[] {
  if (key.type !== 'interval' && key.type !== 'quality') return [];
  const readable = (o: string) => (key.type === 'interval' ? parseInterval(o) !== null : parseQuality(o) !== null);
  for (const { param } of prepared.params) {
    const options = param.options ?? [];
    if (param.type === 'choice' && options.every(readable) && options.filter((o) => checkMusicAnswer(key, o, mode).status === 'right').length === 1) return options;
  }
  return [];
}

function build(prepared: Prepared, values: (number | string)[], seed: string): MusicVariant {
  const params: Record<string, number | string> = {};
  prepared.params.forEach(({ param }, i) => (params[param.name] = values[i]!));
  const evaluated = evaluateCallFull(prepared.call, params);
  const spec = presented(evaluated.kinds, evaluated.args, prepared.present);
  if (spec) {
    const problems = checkNotation(spec);
    if (problems.length > 0) throw new MusicError(`The notes can't be drawn: ${problems[0]}.`);
  }
  const mode: AnswerMode = prepared.present === 'sound' ? 'heard' : 'written';
  return {
    seed,
    prng: PRNG_ID,
    params,
    stem: prepared.stem.replace(/\{([^{}]*)\}/g, (_m: string, name: string) => String(params[name])),
    answer: { kind: 'music_theory', value: formatValue(evaluated.value), key: evaluated.value, mode },
    present: prepared.present,
    spec,
    choices: prepared.present === 'sound' ? ownChoices(prepared, evaluated.value, mode) : [],
  };
}

function allowed(prepared: Prepared, values: (number | string)[]): boolean {
  const scope: Record<string, number> = {};
  prepared.params.forEach(({ param }, i) => {
    if (param.type === 'choice') scope[`${param.name}_index`] = (param.options ?? []).indexOf(String(values[i])) + 1;
    else scope[param.name] = Number(values[i]);
  });
  try {
    return prepared.constraints.every((c) => c(scope) !== 0);
  } catch (error) {
    if (error instanceof MathError) return false;
    throw error;
  }
}

/** Every combination of parameters the constraints allow, in a fixed order. At most `MAX_COMBINATIONS` are ever looked at. */
function combinations(prepared: Prepared): (number | string)[][] {
  const out: (number | string)[][] = [];
  const walk = (i: number, values: (number | string)[]): void => {
    if (i === prepared.params.length) {
      if (allowed(prepared, values)) out.push(values);
      return;
    }
    for (const v of prepared.params[i]!.values) walk(i + 1, [...values, v]);
  };
  walk(0, []);
  return out;
}

/**
 * One problem from a seed: a pick from the allowed combinations, never a run of tries that the
 * constraints might all reject. A template that passed the check can therefore always be drawn.
 */
function draw(prepared: Prepared, seed: string): MusicVariant {
  const allowedSets = combinations(prepared);
  if (allowedSets.length === 0) throw new MusicError('The constraints allow no combination of parameters.');
  return build(prepared, allowedSets[createRng(seed).int(0, allowedSets.length - 1)]!, seed);
}

/**
 * Checks a music template. Unlike a numeric one, every combination of parameters the constraints
 * allow is worked out, so a problem that can't be computed, drawn or told apart from its own stem
 * is found now and never in front of a learner.
 */
export function checkMusicTemplate(template: VariantTemplate, opts: { samples?: number; seed?: string } = {}): TemplateCheck {
  const { problems, prepared } = prepare(template);
  const samples: MusicVariant[] = [];
  const count = opts.samples ?? MIN_SAMPLES;
  if (problems.length > 0 || !prepared) return { ok: false, problems, samples };

  let valid = 0;
  const failures = new Set<string>();
  const answers = new Set<string>();
  const walk = (i: number, values: (number | string)[]): void => {
    if (failures.size >= 3) return;
    if (i < prepared.params.length) {
      for (const v of prepared.params[i]!.values) walk(i + 1, [...values, v]);
      return;
    }
    if (!allowed(prepared, values)) return;
    try {
      const variant = build(prepared, values, 'check');
      valid++;
      answers.add(variant.answer.value);
      // The key must be something a learner can give: written out as code writes it, it is read back as right.
      if (checkMusicAnswer(variant.answer.key, variant.answer.value, variant.answer.mode).status !== 'right') {
        failures.add(`The answer "${variant.answer.value}" for ${JSON.stringify(variant.params)} can't be typed as an answer (more than two sharps or flats on a note, for example).`);
      }
      if (variant.present === 'sound' && (variant.answer.key.type === 'interval' || variant.answer.key.type === 'quality')) {
        const offered = variantMusicPublic(variant).choices;
        if (offered.filter((c) => checkMusicAnswer(variant.answer.key, c.value, 'heard').status === 'right').length !== 1) {
          failures.add(`None, or more than one, of the names offered is the answer "${variant.answer.value}" for ${JSON.stringify(variant.params)}.`);
        }
      }
      // An answer of four or more characters must not be readable in the question itself.
      if (variant.answer.value.length >= 4 && variant.stem.toLowerCase().includes(variant.answer.value.toLowerCase())) {
        failures.add(`The stem states its own answer ("${variant.answer.value}") for ${JSON.stringify(variant.params)}.`);
      }
    } catch (error) {
      if (!(error instanceof MusicError)) throw error;
      failures.add(`Answer call fails for ${JSON.stringify(Object.fromEntries(prepared.params.map(({ param }, k) => [param.name, values[k]])))}: ${error.message}`);
    }
  };
  walk(0, []);
  problems.push(...failures);
  if (failures.size === 0) {
    if (valid < 5) problems.push(`The template cannot produce enough different problems: it has ${valid} allowed parameter set${valid === 1 ? '' : 's'}, and needs at least 5.`);
    if (valid > 0 && answers.size < 2) problems.push('The answers are all identical.');
  }
  if (problems.length === 0) {
    try {
      for (let i = 0; i < count; i++) samples.push(draw(prepared, `${opts.seed ?? 'check'}:${i}`));
    } catch (error) {
      if (!(error instanceof MusicError)) throw error;
      problems.push(error.message);
    }
    // A smaller run is useful for diagnosis, but it can never accept a template.
    if (count < MIN_SAMPLES) problems.push(`A template is accepted only after ${MIN_SAMPLES} sample draws; this check drew ${count}.`);
  }
  return { ok: problems.length === 0, problems, samples };
}

/** One problem from a seed. The same seed always gives the same problem. */
export function generateMusicVariant(template: VariantTemplate, seed: string): MusicVariant {
  const { problems, prepared } = prepare(template);
  if (problems.length > 0 || !prepared) throw new MusicError(problems.join('\n') || 'The template has no call.');
  return draw(prepared, seed);
}

/**
 * Compares an answer with a generated problem's key, by the rule its presentation sets. Callers
 * pass a problem they have just generated from its template and seed, so the key is worked out
 * again at the moment of grading and never read back from storage.
 */
export const checkMusicVariantAnswer = (variant: MusicVariant, text: string): MusicCheck => checkMusicAnswer(variant.answer.key, text, variant.answer.mode);

/** A generated problem as the browser gets it: what to draw or play and how to answer. Never the key. */
export function variantMusicPublic(variant: MusicVariant): MusicPublic {
  return buildMusicPublic(
    callReturnsOf(variant),
    { notation: variant.present === 'notation' ? variant.spec : null, sound: variant.present === 'sound' ? variant.spec : null, choices: variant.choices },
    variant.seed,
  );
}

const callReturnsOf = (variant: MusicVariant) => variant.answer.key.type;

/** What kind of answer a template's problems take, without drawing one. */
export function templateAnswerKind(template: VariantTemplate) {
  return callReturns(readCall(template.answer.call ?? '').call);
}
