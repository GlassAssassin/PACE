import { z } from 'zod';
import { compile, MathError, numbersMatch, parseNumericAnswer, RESERVED_NAMES, variablesIn } from '../math/evaluator';
import { checkMusicTemplate, type MusicVariant } from '../music/templates';
import { createRng, PRNG_ID } from '../random';
import type { Rng } from '../random';

export const ANSWER_KINDS = ['math_expr', 'music_theory', 'code_tests'] as const;
export type AnswerKind = (typeof ANSWER_KINDS)[number];

/** The most intermediate steps a template may name. */
export const MAX_TEMPLATE_STEPS = 6;
const nullableText = z.string().max(4000).nullable();
const schema = z.strictObject({
  params: z.array(z.strictObject({
    name: z.string().regex(/^[a-z][a-z0-9_]{0,15}$/),
    type: z.enum(['int', 'decimal', 'choice']),
    min: z.number().nullable(),
    max: z.number().nullable(),
    step: z.number().nullable(),
    options: z.array(z.string().min(1).max(40)).max(12).nullable(),
  })).min(1).max(6),
  constraints: z.array(z.string().min(1).max(200)).max(8),
  stem: z.string().min(1).max(600),
  answer: z.strictObject({
    kind: z.enum(ANSWER_KINDS),
    expr: nullableText,
    call: nullableText,
    language: nullableText,
    solution_code: nullableText,
    tests: z.string().nullable(),
  }),
  check_md: z.string().min(1).max(600),
  /**
   * Named intermediate results of the solution, in order (Phase 3, "Procedures, extended"). Each is an
   * expression over the parameters and the steps before it, and the answer must build on every one.
   * Absent or null on a template that only checks the final answer.
   */
  steps: z
    .array(z.strictObject({ name: z.string().regex(/^[a-z][a-z0-9_]{0,15}$/), label: z.string().min(1).max(120), expr: z.string().min(1).max(300) }))
    .max(MAX_TEMPLATE_STEPS)
    .nullable()
    .optional(),
});

export type VariantTemplate = z.infer<typeof schema>;
export const variantTemplateSchema: z.ZodType<VariantTemplate> = schema;

export class VariantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VariantError';
  }
}

export interface Variant {
  seed: string;
  prng: string;
  params: Record<string, number | string>;
  stem: string;
  answer: { kind: 'math_expr'; value: number };
  /** The key of every named step, computed by code. Only on a template that names steps. */
  steps?: VariantStep[];
}

export interface VariantStep {
  name: string;
  label: string;
  value: number;
}

export interface TemplateCheck {
  ok: boolean;
  problems: string[];
  /** Numeric problems for a `math_expr` template; music problems for a `music_theory` one. */
  samples: (Variant | MusicVariant)[];
}

type Param = VariantTemplate['params'][number];
type Expression = ReturnType<typeof compile>;
type Grid = { min: bigint; step: bigint; first: bigint; last: bigint; places: number; displayPlaces: number };
type PreparedParam = { param: Param; grid?: Grid; numericOptions?: number[] };
type PreparedStep = { name: string; label: string; expr: Expression };
type Prepared = { params: PreparedParam[]; constraints: Expression[]; steps: PreparedStep[]; answer?: Expression; stem: string };
const MAX_TRIES = 200;
/** A template is accepted only after this many sample draws all worked (spec/08 §8.4). */
export const MIN_TEMPLATE_SAMPLES = 20;
const NUMERIC_TEXT = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

function numericOption(text: string): number | null {
  const trimmed = text.trim();
  const number = Number(trimmed);
  return NUMERIC_TEXT.test(trimmed) && Number.isFinite(number) ? number : null;
}

function decimalPlaces(value: number): number {
  const [mantissa = '', exponent = '0'] = String(value).toLowerCase().split('e');
  return Math.max(0, (mantissa.split('.')[1]?.length ?? 0) - Number(exponent));
}

// Integer decimal arithmetic preserves grid endpoints such as 0.3 on a 0.1 step.
function scaledInteger(value: number, places: number): bigint {
  const [mantissa = '', exponent = '0'] = String(value).toLowerCase().split('e');
  const fractional = mantissa.split('.')[1]?.length ?? 0;
  return BigInt(mantissa.replace('.', '')) * 10n ** BigInt(places + Number(exponent) - fractional);
}

function roundedUnits(value: bigint, places: number, displayPlaces: number): bigint {
  const divisor = 10n ** BigInt(places - displayPlaces);
  const magnitude = value < 0n ? -value : value;
  const rounded = (magnitude + divisor / 2n) / divisor;
  return value < 0n ? -rounded : rounded;
}

function fixedText(value: bigint, places: number): string {
  const sign = value < 0n ? '-' : '';
  const digits = (value < 0n ? -value : value).toString().padStart(places + 1, '0');
  return sign + (places === 0 ? digits : `${digits.slice(0, -places)}.${digits.slice(-places)}`);
}

function makeGrid(min: number, max: number, step: number, displayPlaces: number): Grid {
  const places = Math.max(decimalPlaces(min), decimalPlaces(max), decimalPlaces(step));
  const start = scaledInteger(min, places);
  const end = scaledInteger(max, places);
  const stride = scaledInteger(step, places);
  let first = 0n;
  let last = (end - start) / stride;
  const unit = 10n ** BigInt(places - displayPlaces);
  // Rounding an offset grid must not put a drawn value outside the bounds.
  if (roundedUnits(start, places, displayPlaces) * unit < start) first++;
  if (roundedUnits(start + last * stride, places, displayPlaces) * unit > end) last--;
  return { min: start, step: stride, first, last, places, displayPlaces };
}

function gridIndex(rng: Rng, last: bigint): bigint {
  if (last <= BigInt(Number.MAX_SAFE_INTEGER)) return BigInt(rng.int(0, Number(last)));
  const bits = last.toString(2).length;
  const mask = (1n << BigInt(bits)) - 1n;
  let index: bigint;
  do {
    index = 0n;
    for (let i = 0; i < bits; i += 32) index = (index << 32n) | BigInt(rng.int(0, 0xffffffff));
    index &= mask;
  } while (index > last);
  return index;
}

function prepare(template: VariantTemplate, supportedKinds: readonly AnswerKind[]): { problems: string[]; prepared?: Prepared } {
  const parsed = variantTemplateSchema.safeParse(template);
  if (!parsed.success) {
    return { problems: parsed.error.issues.map((issue) => `${issue.path.join('.') || 'Template'}: ${issue.message}`) };
  }
  template = parsed.data;
  const problems: string[] = [];
  const names = new Set<string>();
  const provided = new Map<string, string>();
  const used = new Set<string>();
  const params: PreparedParam[] = [];
  for (const param of template.params) {
    const label = `Parameter "${param.name}"`;
    if (names.has(param.name)) problems.push(`${label} has a duplicate name; names must be unique.`);
    names.add(param.name);
    if (RESERVED_NAMES.includes(param.name)) problems.push(`${label} uses a reserved name.`);
    if (param.name.endsWith('_index')) problems.push(`${label} must not end in _index.`);
    const prepared: PreparedParam = { param };
    if (param.type === 'choice') {
      if (!param.options || param.options.length < 2 || param.options.length > 12) problems.push(`${label} needs 2 to 12 choice options.`);
      if (param.options?.some((option) => !option.trim())) problems.push(`${label} needs non-empty choice options.`);
      if (param.options && new Set(param.options).size !== param.options.length) problems.push(`${label} needs unique choice options.`);
      for (const field of ['min', 'max', 'step'] as const) {
        if (param[field] !== null) problems.push(`${label}: ${field} must be null for a choice.`);
      }
      const numeric = param.options?.map(numericOption);
      if (numeric && numeric.every((value): value is number => value !== null)) {
        prepared.numericOptions = numeric;
        provided.set(param.name, param.name);
      }
      provided.set(`${param.name}_index`, param.name);
    } else {
      provided.set(param.name, param.name);
      if (param.options !== null) problems.push(`${label}: options must be null for ${param.type}.`);
      const { min, max } = param;
      const step = param.step ?? (param.type === 'int' ? 1 : null);
      let valid = true;
      if (param.type === 'int') {
        if (min === null || !Number.isInteger(min)) { problems.push(`${label}: min must be an integer.`); valid = false; }
        if (max === null || !Number.isInteger(max)) { problems.push(`${label}: max must be an integer.`); valid = false; }
        if (min !== null && max !== null && min > max) { problems.push(`${label} needs min <= max.`); valid = false; }
        if (step === null || !Number.isInteger(step) || step <= 0) { problems.push(`${label}: step must be a positive integer.`); valid = false; }
      } else {
        if (min === null || max === null || min >= max) { problems.push(`${label} needs numeric bounds with min < max.`); valid = false; }
        if (step === null || step <= 0) { problems.push(`${label}: decimal step is required and must be > 0.`); valid = false; }
      }
      if (valid && min !== null && max !== null && step !== null) {
        prepared.grid = makeGrid(min, max, step, param.type === 'int' ? 0 : decimalPlaces(step));
        if (prepared.grid.first > prepared.grid.last) problems.push(`${label} has no grid values inside its bounds at the step's precision.`);
      }
    }
    params.push(prepared);
  }

  // `visible` holds the step names an expression may read; the ones it does read are added to `reads`.
  const readExpression = (source: string, label: string, visible: ReadonlySet<string> = new Set(), reads?: Set<string>): Expression | undefined => {
    try {
      for (const name of variablesIn(source)) {
        const param = provided.get(name);
        if (param !== undefined) used.add(param);
        else if (visible.has(name)) reads?.add(name);
        else if (!['pi', 'e'].includes(name.toLowerCase())) problems.push(`${label} reads unknown name "${name}".`);
      }
      return compile(source);
    } catch (error) {
      if (!(error instanceof MathError)) throw error;
      problems.push(`${label} cannot parse: ${error.message}`);
      return undefined;
    }
  };
  const constraints: Expression[] = [];
  template.constraints.forEach((source, index) => {
    const expression = readExpression(source, `Constraint ${index + 1} ("${source}")`);
    if (expression) constraints.push(expression);
  });
  for (const match of template.stem.matchAll(/\{([^{}]*)\}|[{}]/g)) {
    const name = match[1];
    if (name === undefined) problems.push(`Stem has a stray "${match[0]}".`);
    else if (!names.has(name)) problems.push(`Stem has an unknown placeholder "${match[0]}".`);
    else used.add(name);
  }

  // Steps, in order: each may read the parameters and the steps before it.
  const steps: PreparedStep[] = [];
  const stepNames = new Set<string>();
  const stepReads = new Map<string, Set<string>>();
  for (const [index, step] of (template.steps ?? []).entries()) {
    const label = `Step ${index + 1} ("${step.name}")`;
    if (stepNames.has(step.name)) problems.push(`${label} has a duplicate name; step names must be unique.`);
    if (provided.has(step.name) || names.has(step.name)) problems.push(`${label} has the name of a parameter.`);
    if (RESERVED_NAMES.includes(step.name) || ['pi', 'e'].includes(step.name)) problems.push(`${label} uses a reserved name.`);
    if (step.name.endsWith('_index')) problems.push(`${label} must not end in _index.`);
    const reads = new Set<string>();
    const expression = readExpression(step.expr, `${label} expr`, stepNames, reads);
    if (expression) steps.push({ name: step.name, label: step.label, expr: expression });
    stepNames.add(step.name);
    stepReads.set(step.name, reads);
  }
  if (stepNames.size > 0 && template.answer.kind !== 'math_expr') problems.push('Steps are only for math_expr answers; set steps to null.');

  let answer: Expression | undefined;
  const answerReads = new Set<string>();
  if (!supportedKinds.includes(template.answer.kind)) problems.push(`Answer kind "${template.answer.kind}" isn't available in this build.`);
  if (template.answer.kind === 'math_expr') {
    if (!template.answer.expr?.trim()) problems.push('Answer expr is required for math_expr.');
    else answer = readExpression(template.answer.expr, 'Answer expr', stepNames, answerReads);
    for (const field of ['call', 'language', 'solution_code', 'tests'] as const) {
      if (template.answer[field] !== null) problems.push(`Answer ${field} must be null for math_expr.`);
    }
  }
  for (const name of names) {
    if (!used.has(name)) problems.push(`Parameter "${name}" is unused; use it in the stem, answer expr, or a constraint.`);
  }
  // Every step must lead to the answer: read by the answer expr itself, or by a step that is.
  const reached = new Set<string>();
  const follow = (name: string): void => {
    if (reached.has(name)) return;
    reached.add(name);
    for (const earlier of stepReads.get(name) ?? []) follow(earlier);
  };
  for (const name of answerReads) follow(name);
  for (const name of template.answer.kind === 'math_expr' ? stepNames : []) {
    if (!reached.has(name)) problems.push(`Step "${name}" is not used: write the answer expr in terms of the steps, so the answer builds on every one.`);
  }
  return { problems, prepared: { params, constraints, steps, answer, stem: template.stem } };
}

class RejectedDraws extends VariantError {}

/**
 * The ways one step's value is shifted to see whether the answer follows it. Several, so that one unlucky
 * value (a shift that lands on a division by zero, or on a whole turn of a `mod`) cannot decide.
 */
const NUDGES: readonly ((value: number) => number)[] = [(v) => v + 1, (v) => v - 1, (v) => v + Math.abs(v) + 1, (v) => v / 2 + 0.25];

/** Works out every step in order, into `scope`. `nudge` shifts one step's value on the way. */
function runSteps(prepared: Prepared, scope: Record<string, number>, nudge?: { name: string; shift: (value: number) => number }): VariantStep[] {
  return prepared.steps.map((step) => {
    let value = step.expr(scope);
    if (!Number.isFinite(value)) throw new MathError('The result is not a finite number.');
    if (step.name === nudge?.name) value = nudge.shift(value);
    scope[step.name] = value;
    return { name: step.name, label: step.label, value };
  });
}

function draw(prepared: Prepared, seed: string): Variant {
  return drawWithScope(prepared, seed).variant;
}

function drawWithScope(prepared: Prepared, seed: string): { variant: Variant; scope: Record<string, number> } {
  if (!prepared.answer) throw new VariantError('Only math_expr answers can be generated in this build.');
  const rng = createRng(seed);
  for (let attempt = 0; attempt < MAX_TRIES; attempt++) {
    const params: Record<string, number | string> = {};
    const scope: Record<string, number> = {};
    const display = new Map<string, string>();
    for (const { param, grid, numericOptions } of prepared.params) {
      if (param.type === 'choice') {
        const index = rng.int(0, param.options!.length - 1);
        const text = param.options![index]!;
        params[param.name] = text;
        display.set(param.name, text);
        scope[`${param.name}_index`] = index + 1;
        if (numericOptions) scope[param.name] = numericOptions[index]!;
      } else {
        const g = grid!;
        const index = g.first + gridIndex(rng, g.last - g.first);
        const text = fixedText(roundedUnits(g.min + index * g.step, g.places, g.displayPlaces), g.displayPlaces);
        const value = Number(text);
        params[param.name] = value;
        scope[param.name] = value;
        display.set(param.name, text);
      }
    }
    try {
      if (!prepared.constraints.every((constraint) => constraint(scope) !== 0)) continue;
    } catch (error) {
      if (error instanceof MathError) continue;
      throw error;
    }
    let value: number;
    let steps: VariantStep[] = [];
    try {
      steps = runSteps(prepared, scope);
    } catch (error) {
      if (!(error instanceof MathError)) throw error;
      throw new VariantError(`A step expr failed for drawn params ${JSON.stringify(params)}: ${error.message}`);
    }
    try {
      value = prepared.answer(scope);
      if (!Number.isFinite(value)) throw new MathError('The result is not a finite number.');
    } catch (error) {
      if (!(error instanceof MathError)) throw error;
      throw new VariantError(`Answer expr failed for drawn params ${JSON.stringify(params)}: ${error.message}`);
    }
    const variant: Variant = {
      seed,
      prng: PRNG_ID,
      params,
      stem: prepared.stem.replace(/\{([^{}]*)\}/g, (_match: string, name: string) => display.get(name)!),
      answer: { kind: 'math_expr', value },
      // A template without steps gives exactly the problem it always gave.
      ...(steps.length > 0 ? { steps } : {}),
    };
    return { variant, scope };
  }
  throw new RejectedDraws('The constraints reject almost every draw; no valid draw was found within 200 tries.');
}

export function checkTemplate(template: VariantTemplate, opts: { samples?: number; seed?: string; supportedKinds?: readonly AnswerKind[] } = {}): TemplateCheck {
  // A music template's key comes from a whitelisted `tonal` call, checked by its own rules (`music/templates.ts`).
  const music = variantTemplateSchema.safeParse(template);
  if (music.success && music.data.answer.kind === 'music_theory' && (opts.supportedKinds ?? ['math_expr']).includes('music_theory')) {
    const checked = checkMusicTemplate(music.data, opts);
    // A music key is one whitelisted call, so there are no intermediate numbers for code to check.
    return music.data.steps?.length ? { ...checked, ok: false, problems: [...checked.problems, 'Steps are only for math_expr answers; set steps to null.'] } : checked;
  }
  const { problems, prepared } = prepare(template, opts.supportedKinds ?? ['math_expr']);
  const samples: Variant[] = [];
  const scopes: Record<string, number>[] = [];
  const count = opts.samples ?? MIN_TEMPLATE_SAMPLES;
  if (!Number.isInteger(count) || count < 1) problems.push('Sample count must be a positive integer.');
  if (problems.length > 0 || !prepared?.answer) return { ok: problems.length === 0, problems, samples };
  for (let i = 0; i < count; i++) {
    try {
      const drawn = drawWithScope(prepared, `${opts.seed ?? 'check'}:${i}`);
      samples.push(drawn.variant);
      scopes.push(drawn.scope);
    } catch (error) {
      if (!(error instanceof VariantError)) throw error;
      problems.push(error.message);
      if (error instanceof RejectedDraws) break;
    }
  }
  if (new Set(samples.map((sample) => JSON.stringify(sample.params))).size < 5) problems.push('The template cannot produce enough different problems: samples need at least 5 distinct parameter sets.');
  if (samples.length > 0 && samples.every((sample) => sample.answer.value === samples[0]!.answer.value)) problems.push('The sample answers are all identical.');
  // The answer must really follow each step: with one step's value shifted, some sample's answer has to move.
  // A step the answer only mentions ("0 * step") is refused here. A shift that cannot be worked out (it lands on a
  // division by zero, say) proves nothing either way, so it is not counted.
  for (const step of problems.length === 0 ? prepared.steps : []) {
    let tested = false;
    const moves = samples.some((sample, i) =>
      NUDGES.some((shift) => {
        const scope = { ...scopes[i]! };
        try {
          runSteps(prepared, scope, { name: step.name, shift });
          const shifted = prepared.answer!(scope);
          if (!Number.isFinite(shifted)) return false;
          tested = true;
          return !numbersMatch(shifted, sample.answer.value);
        } catch (error) {
          if (!(error instanceof MathError)) throw error;
          return false;
        }
      }),
    );
    if (!moves) {
      problems.push(
        tested
          ? `Step "${step.name}" does not change the answer: the answer must depend on every step.`
          : `Step "${step.name}" could not be tested: the answer expr fails whenever the step's value is shifted, so the app cannot tell that the answer depends on it.`,
      );
    }
  }
  // A smaller run is useful for diagnosis, but it can never accept a template.
  if (count < MIN_TEMPLATE_SAMPLES) problems.push(`A template is accepted only after ${MIN_TEMPLATE_SAMPLES} sample draws; this check drew ${count}.`);
  return { ok: problems.length === 0, problems, samples };
}

function requirePrepared(template: VariantTemplate): Prepared {
  const { problems, prepared } = prepare(template, ['math_expr']);
  if (problems.length > 0 || !prepared) throw new VariantError(problems.join('\n'));
  return prepared;
}

export function generateVariant(template: VariantTemplate, seed: string): Variant {
  return draw(requirePrepared(template), seed);
}

export function generateVariants(template: VariantTemplate, baseSeed: string, count: number): Variant[] {
  if (!Number.isInteger(count) || count < 1 || count > 100) throw new VariantError('Variant count must be an integer from 1 to 100.');
  const prepared = requirePrepared(template);
  const seen = new Set<string>();
  const variants: Variant[] = [];
  for (let i = 0; i < count; i++) {
    let variant = draw(prepared, `${baseSeed}:${i}`);
    for (let retry = 1; seen.has(JSON.stringify(variant.params)) && retry <= MAX_TRIES; retry++) {
      variant = draw(prepared, `${baseSeed}:${i}:${retry}`);
    }
    seen.add(JSON.stringify(variant.params));
    variants.push(variant);
  }
  return variants;
}

export function checkNumericAnswer(variant: Variant, learnerText: string, tolerance = 1e-6): { parsed: number | null; correct: boolean } {
  const parsed = parseNumericAnswer(learnerText);
  return { parsed, correct: parsed !== null && numbersMatch(parsed, variant.answer.value, tolerance) };
}
