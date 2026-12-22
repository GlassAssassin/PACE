import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { evaluate } from '../math/evaluator';
import { createRng, PRNG_ID } from '../random';
import { ANSWER_KINDS, checkNumericAnswer, checkTemplate, generateVariant, generateVariants, VariantError, variantTemplateSchema } from './template';
import type { VariantTemplate } from './template';

type Param = VariantTemplate['params'][number];

function example(): VariantTemplate {
  return {
    params: [
      { name: 'a', type: 'int', min: 2, max: 9, step: 1, options: null },
      { name: 'op', type: 'choice', min: null, max: null, step: null, options: ['+', '-'] },
    ],
    constraints: ['a != 5'],
    stem: 'Solve for x: {a}x {op} 3 = 12',
    answer: { kind: 'math_expr', expr: 'if(op_index == 1, (12 - 3) / a, (12 + 3) / a)', call: null, language: null, solution_code: null, tests: null },
    check_md: 'Substitute your x back into the equation.',
  };
}

function simple(param: Param = { name: 'a', type: 'int', min: 0, max: 20, step: 1, options: null }): VariantTemplate {
  const template = example();
  template.params = [param];
  template.stem = 'Compute {a}.';
  template.constraints = [];
  template.answer.expr = 'a';
  return template;
}

function problems(change: (template: VariantTemplate) => void): string {
  const template = example();
  change(template);
  const result = checkTemplate(template);
  expect(result.ok).toBe(false);
  return result.problems.join('\n');
}

describe('variantTemplateSchema', () => {
  it('accepts the example and all declared answer kinds', () => {
    for (const kind of ANSWER_KINDS) expect(variantTemplateSchema.safeParse({ ...example(), answer: { ...example().answer, kind } }).success).toBe(true);
  });

  it('requires every field, including null fields, and refuses extra object keys', () => {
    const template = example();
    for (const value of [
      { ...template, extra: 1 },
      { ...template, answer: { ...template.answer, extra: 1 } },
      { ...template, params: [{ ...template.params[0], extra: 1 }] },
    ]) expect(variantTemplateSchema.safeParse(value).success).toBe(false);
    for (const field of Object.keys(template)) {
      const value: Record<string, unknown> = { ...template };
      delete value[field];
      expect(variantTemplateSchema.safeParse(value).success, field).toBe(false);
    }
    for (const field of Object.keys(template.params[0]!)) {
      const value: Record<string, unknown> = { ...template.params[0] };
      delete value[field];
      expect(variantTemplateSchema.safeParse({ ...template, params: [value] }).success, field).toBe(false);
    }
    for (const field of Object.keys(template.answer)) {
      const value: Record<string, unknown> = { ...template.answer };
      delete value[field];
      expect(variantTemplateSchema.safeParse({ ...template, answer: value }).success, field).toBe(false);
    }
  });

  it('enforces schema limits on collections, names, numbers and text', () => {
    const template = example();
    const invalid = [
      { params: [] }, { params: Array.from({ length: 7 }, () => template.params[0]) },
      ...['A', '_a', 'a-b', 'a'.repeat(17)].map((name) => ({ params: [{ ...template.params[0], name }] })),
      ...[NaN, Infinity, -Infinity].map((min) => ({ params: [{ ...template.params[0], min }] })),
      ...[[], [''], ['x'.repeat(201)], Array<string>(9).fill('a > 0')].slice(1).map((constraints) => ({ constraints })),
      ...['', 'x'.repeat(601)].flatMap((text) => [{ stem: text }, { check_md: text }]),
      ...['expr', 'call', 'language', 'solution_code'].map((field) => ({ answer: { ...template.answer, [field]: 'x'.repeat(4001) } })),
      { answer: { ...template.answer, kind: 'unknown' } },
      { params: [{ ...template.params[1], options: [''] }] },
      { params: [{ ...template.params[1], options: ['x'.repeat(41)] }] },
      { params: [{ ...template.params[1], options: Array<string>(13).fill('x') }] },
    ];
    for (const patch of invalid) expect(variantTemplateSchema.safeParse({ ...template, ...patch }).success, JSON.stringify(patch)).toBe(false);
    expect(variantTemplateSchema.safeParse({ ...template, constraints: [] }).success).toBe(true);
    expect(checkTemplate({ ...template, stem: '' }).problems.join()).toContain('stem');
    expect(() => generateVariant({ ...template, stem: '' }, 'bad')).toThrow(VariantError);
  });
});

describe('checkTemplate structural rules', () => {
  it('checks and generates the supplied example', () => {
    const result = checkTemplate(example());
    expect(result.problems).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.samples).toHaveLength(20);
    expect(result.samples.map((sample) => sample.seed)).toEqual(Array.from({ length: 20 }, (_, i) => `check:${i}`));
    const variant = generateVariant(example(), 'example');
    expect(variant.prng).toBe(PRNG_ID);
    expect(variant.stem).toBe(`Solve for x: ${variant.params.a}x ${variant.params.op} 3 = 12`);
    expect(variant.answer.value).toBe((variant.params.op === '+' ? 9 : 15) / Number(variant.params.a));
  });

  it('requires unique parameter names', () => {
    expect(problems((t) => { t.params[1]!.name = 'a'; })).toContain('duplicate name');
  });

  it('refuses reserved parameter names', () => {
    expect(problems((t) => { t.params[0]!.name = 'sqrt'; })).toContain('reserved name');
  });

  it('reserves the _index suffix for choice indices', () => {
    expect(problems((t) => { t.params[0]!.name = 'op_index'; })).toContain('must not end in _index');
  });

  it.each(['min', 'max'] as const)('requires an integer %s for int parameters', (field) => {
    for (const value of [null, 1.5]) expect(problems((t) => { t.params[0]![field] = value; })).toContain(`${field} must be an integer`);
  });

  it('requires min <= max for int parameters and allows a singleton', () => {
    expect(problems((t) => { t.params[0]!.min = 10; })).toContain('min <= max');
    expect(generateVariant(simple({ name: 'a', type: 'int', min: 3, max: 3, step: null, options: null }), 'one').params.a).toBe(3);
  });

  it('requires a positive integer step for int parameters, with null meaning 1', () => {
    for (const step of [0, -1, 0.5]) expect(problems((t) => { t.params[0]!.step = step; })).toContain('step must be a positive integer');
    const template = simple();
    template.params[0]!.step = null;
    expect(checkTemplate(template).ok).toBe(true);
  });

  it.each(['int', 'decimal'] as const)('requires null options for a %s parameter', (type) => {
    expect(problems((t) => { Object.assign(t.params[0]!, { type, step: 1, options: ['1', '2'] }); })).toContain('options must be null');
  });

  it('requires strict numeric decimal bounds', () => {
    for (const bounds of [{ min: 2, max: 2 }, { min: 3, max: 2 }, { min: null, max: 2 }, { min: 0, max: null }]) {
      expect(problems((t) => { Object.assign(t.params[0]!, { type: 'decimal', ...bounds }); })).toContain('min < max');
    }
  });

  it('requires a positive, non-null decimal step', () => {
    for (const step of [null, 0, -0.1]) expect(problems((t) => { Object.assign(t.params[0]!, { type: 'decimal', step }); })).toContain('decimal step is required and must be > 0');
  });

  it('requires 2 to 12 unique, non-empty choice options', () => {
    for (const options of [null, [], ['+']]) expect(problems((t) => { t.params[1]!.options = options; })).toContain('2 to 12');
    expect(problems((t) => { t.params[1]!.options = ['+', '+']; })).toContain('unique choice options');
    expect(problems((t) => { t.params[1]!.options = [' ', '-']; })).toContain('non-empty choice options');
  });

  it.each(['min', 'max', 'step'] as const)('requires a null %s for choices', (field) => {
    expect(problems((t) => { t.params[1]![field] = 1; })).toContain(`${field} must be null for a choice`);
  });

  it('exposes numeric choices by name and preserves the original option text in params', () => {
    const template = simple({ name: 'a', type: 'choice', min: null, max: null, step: null, options: ['2', '0.5', '-3', '+4', '1e2', '.25'] });
    template.answer.expr = 'a + a_index';
    expect(checkTemplate(template).problems).toEqual([]);
    for (const variant of generateVariants(template, 'numeric', 6)) {
      const text = String(variant.params.a);
      expect(template.params[0]!.options).toContain(text);
      expect(variant.answer.value).toBe(Number(text) + template.params[0]!.options!.indexOf(text) + 1);
    }
  });

  it('exposes choice indices starting at 1 even when only the index is used', () => {
    const template = simple({ name: 'a', type: 'choice', min: null, max: null, step: null, options: ['red', 'blue'] });
    template.stem = 'Pick a color.';
    template.answer.expr = 'a_index';
    const variants = generateVariants(template, 'indices', 2);
    expect(variants.map((variant) => variant.answer.value).sort()).toEqual([1, 2]);
    expect(checkTemplate(template).problems.join()).not.toContain('unused');
    expect(variants[0]!.params).not.toHaveProperty('a_index');
  });

  it('hides the name of a choice when any option is non-numeric', () => {
    expect(problems((t) => { t.params[1]!.options = ['2', '+']; t.answer.expr = 'op'; })).toContain('Answer expr reads unknown name "op"');
    expect(problems((t) => { t.constraints = ['op == 2']; })).toContain('Constraint 1 ("op == 2") reads unknown name "op"');
  });

  it('reports every unknown expression name while allowing evaluator constants', () => {
    expect(problems((t) => { t.answer.expr = 'missing + other'; })).toContain('unknown name "other"');
    expect(problems((t) => { t.constraints = ['missing > 0']; })).toContain('unknown name "missing"');
    const template = simple();
    template.answer.expr = 'a + pi + e + PI + E';
    expect(checkTemplate(template).ok).toBe(true);
  });

  it('requires every constraint to parse', () => {
    expect(problems((t) => { t.constraints = ['a >', '(']; })).toContain('Constraint 1 ("a >") cannot parse');
    expect(problems((t) => { t.constraints = ['a >', '(']; })).toContain('Constraint 2 ("(") cannot parse');
  });

  it('reports unknown placeholders and stray opening or closing braces', () => {
    expect(problems((t) => { t.stem += ' {missing}'; })).toContain('unknown placeholder "{missing}"');
    for (const brace of ['{', '}']) expect(problems((t) => { t.stem += ` ${brace}`; })).toContain(`stray "${brace}"`);
    expect(problems((t) => { t.stem += ' {{a}}'; })).toContain('stray');
  });

  it('requires every parameter to be used in the stem or an expression', () => {
    expect(problems((t) => { t.stem = '{op}'; t.answer.expr = 'op_index'; t.constraints = []; })).toContain('Parameter "a" is unused');
    const template = simple();
    template.stem = 'Compute.';
    expect(checkTemplate(template).ok).toBe(true);
    template.answer.expr = '42';
    template.constraints = ['a > 0'];
    expect(checkTemplate(template).problems.join()).not.toContain('unused');
  });

  it('requires a non-blank math expression and rejects syntax errors', () => {
    for (const expr of [null, '', ' ']) expect(problems((t) => { t.answer.expr = expr; })).toContain('Answer expr is required');
    expect(problems((t) => { t.answer.expr = 'a +'; })).toContain('Answer expr cannot parse');
  });

  it.each(['call', 'language', 'solution_code', 'tests'] as const)('requires null %s for math_expr', (field) => {
    expect(problems((t) => { t.answer[field] = 'unused'; })).toContain(`Answer ${field} must be null`);
  });

  it.each(['music_theory', 'code_tests'] as const)('reports the unsupported kind %s unless explicitly supported', (kind) => {
    const template = example();
    template.answer.kind = kind;
    expect(checkTemplate(template).problems).toContain(`Answer kind "${kind}" isn't available in this build.`);
    // Once a kind is supported it is no longer the complaint. A music template is then held to its own
    // rules (`music/templates.test.ts`), which this numeric example does not meet.
    const supported = checkTemplate(template, { supportedKinds: [kind] });
    expect(supported.problems.join()).not.toContain("isn't available");
    expect(supported.ok).toBe(kind !== 'music_theory');
    expect(() => generateVariant(template, 'unsupported')).toThrow(VariantError);
  });

  it('collects independent structural failures before returning', () => {
    const text = problems((t) => {
      Object.assign(t.params[0]!, { name: 'sqrt', min: 9.5, max: 2, step: 0, options: ['bad'] });
      Object.assign(t.params[1]!, { min: 1, options: ['+', '+'] });
      t.constraints = ['unknown > 0', 'a >'];
      t.stem = '{missing} }';
      t.answer.expr = null;
      t.answer.call = 'unused';
    });
    for (const issue of ['reserved name', 'min must be an integer', 'min <= max', 'positive integer', 'options must be null', 'unique choice', 'unknown name', 'cannot parse', 'unknown placeholder', 'stray', 'expr is required', 'call must be null', 'unused']) expect(text).toContain(issue);
  });
});

describe('sampling and generation', () => {
  it('uses custom sample count and seed', () => {
    const result = checkTemplate(example(), { samples: 8, seed: 'custom' });
    expect(result.samples).toEqual(Array.from({ length: 8 }, (_, i) => generateVariant(example(), `custom:${i}`)));
  });

  it('treats non-zero constraints as true and MathError draws as invalid', () => {
    const template = simple();
    template.constraints = ['1 / a', '-2'];
    expect(checkTemplate(template).problems).toEqual([]);
    expect(generateVariants(template, 'division', 30).every((variant) => Number(variant.params.a) !== 0)).toBe(true);
  });

  it('redraws from the same RNG stream until constraints pass', () => {
    const template = simple();
    template.constraints = ['a >= 18'];
    const rng = createRng('redraw');
    let expected: number;
    do { expected = rng.int(0, 20); } while (expected < 18);
    expect(generateVariant(template, 'redraw').params.a).toBe(expected);
  });

  it('stops sampling after one constraint exhaustion and generation throws VariantError', () => {
    const template = simple();
    template.constraints = ['a < 0'];
    const checked = checkTemplate(template);
    expect(checked.samples).toEqual([]);
    expect(checked.problems.filter((problem) => problem.includes('constraints reject almost every draw'))).toHaveLength(1);
    expect(() => generateVariant(template, 'impossible')).toThrow('200 tries');
    expect(() => generateVariant(template, 'impossible')).toThrow(VariantError);
  });

  it('reports answer MathErrors with the actual drawn params and keeps checking other samples', () => {
    const template = simple();
    template.answer.expr = '1 / 0';
    const result = checkTemplate(template, { samples: 3 });
    expect(result.samples).toEqual([]);
    expect(result.problems.filter((problem) => problem.includes('Answer expr failed for drawn params {"a":'))).toHaveLength(3);
    expect(() => generateVariant(template, 'bad-answer')).toThrow(VariantError);
    expect(() => generateVariant(template, 'bad-answer')).toThrow('Division by zero');
  });

  it('never accepts a template on fewer than 20 sample draws', () => {
    expect(checkTemplate(example()).ok).toBe(true);
    const short = checkTemplate(example(), { samples: 19 });
    expect(short.samples).toHaveLength(19);
    expect(short.ok).toBe(false);
    expect(short.problems).toEqual(['A template is accepted only after 20 sample draws; this check drew 19.']);
    expect(checkTemplate(example(), { samples: 40 }).ok).toBe(true);
  });

  it('requires finite answer values', () => {
    const template = simple();
    for (const expr of ['sqrt(-1)', '10 ^ 400']) {
      template.answer.expr = expr;
      expect(checkTemplate(template, { samples: 1 }).problems.join()).toContain('not a finite number');
    }
  });

  it('requires at least 5 distinct sampled parameter sets', () => {
    const template = simple();
    template.params[0]!.max = 3;
    expect(checkTemplate(template).problems.join()).toContain('at least 5 distinct parameter sets');
  });

  it('rejects samples whose answers are all identical', () => {
    const template = simple();
    template.answer.expr = '42';
    expect(checkTemplate(template).problems.join()).toContain('answers are all identical');
  });

  it('renders ints as digits, decimals at step precision, and choices as literal text', () => {
    const template = example();
    template.params.push({ name: 'd', type: 'decimal', min: 0.5, max: 0.5 + 0.01, step: 0.01, options: null });
    template.stem = '{a}: {d} {d} {op}';
    const variant = generateVariant(template, 'format');
    expect(variant.stem).toMatch(/^\d+: 0\.5[01] 0\.5[01] [+-]$/);
    expect(variant.stem).not.toMatch(/[{}]/);
  });

  it('includes decimal grid endpoints without floating point noise', () => {
    const template = simple({ name: 'a', type: 'decimal', min: 0.1, max: 0.3, step: 0.1, options: null });
    expect(new Set(generateVariants(template, 'endpoints', 3).map((variant) => variant.params.a))).toEqual(new Set([0.1, 0.2, 0.3]));
  });

  it('handles negative and scientific-notation decimal steps with fixed rendering', () => {
    const template = simple({ name: 'a', type: 'decimal', min: -3e-7, max: -1e-7, step: 1e-7, options: null });
    const variants = generateVariants(template, 'small-decimals', 3);
    expect(new Set(variants.map((variant) => variant.params.a))).toEqual(new Set([-3e-7, -2e-7, -1e-7]));
    for (const variant of variants) expect(variant.stem).toMatch(/^Compute -0\.000000[123]\.$/);
  });

  it('handles grids larger than the safe integer range and steps beyond toFixed precision', () => {
    const template = simple({ name: 'a', type: 'decimal', min: 0, max: 1, step: 1e-101, options: null });
    const variant = generateVariant(template, 'tiny-step');
    expect(variant.params.a).toBeGreaterThanOrEqual(0);
    expect(variant.params.a).toBeLessThanOrEqual(1);
    expect(variant.stem).toMatch(/^Compute 0\.\d{101}\.$/);
    expect(variant.answer.value).toBe(variant.params.a);
  });

  it('keeps rounded offset grids inside the bounds and reports empty rounded grids', () => {
    const template = simple({ name: 'a', type: 'decimal', min: 0.15, max: 0.25, step: 0.1, options: null });
    for (const variant of generateVariants(template, 'offset', 5)) expect(variant.params.a).toBe(0.2);
    template.params[0]!.max = 0.16;
    expect(checkTemplate(template).problems.join()).toContain('no grid values inside its bounds');
  });

  it('avoids duplicate parameter sets when enough are available, deterministically', () => {
    const template = simple();
    template.params[0]!.max = 9;
    const variants = generateVariants(template, 'unique', 10);
    expect(new Set(variants.map((variant) => JSON.stringify(variant.params))).size).toBe(10);
    expect(variants).toEqual(generateVariants(template, 'unique', 10));
    for (const [index, variant] of variants.entries()) {
      expect(variant.seed).toMatch(new RegExp(`^unique:${index}(?::[0-9]+)?$`));
      expect(variant).toEqual(generateVariant(template, variant.seed));
    }
  });

  it('uses baseSeed:i when no retry is needed and allows repeats after bounded retries', () => {
    const template = simple();
    const variants = generateVariants(template, 'batch', 2);
    expect(variants[0]!.seed).toBe('batch:0');
    template.params[0]!.max = 0;
    expect(generateVariants(template, 'singleton', 8)).toHaveLength(8);
  });

  it('validates counts and rejects structural problems before attempting draws', () => {
    for (const count of [0, -1, 1.5, 101, NaN, Infinity]) expect(() => generateVariants(example(), 'count', count)).toThrow('count must be an integer from 1 to 100');
    expect(generateVariants(simple(), 'max-count', 100)).toHaveLength(100);
    const template = example();
    template.answer.expr = 'missing';
    expect(() => generateVariant(template, 'structural')).toThrow('unknown name "missing"');
  });

  it('property: deterministic generation leaves its input untouched and renders placeholders', () => {
    fc.assert(fc.property(fc.string(), (seed) => {
      const template = example();
      const original = structuredClone(template);
      const first = generateVariant(template, seed);
      expect(first).toEqual(generateVariant(template, seed));
      expect(template).toEqual(original);
      expect(first.stem).not.toMatch(/[{}]/);
    }));
  });

  it('property: every generated variant satisfies every constraint', () => {
    const template = example();
    template.constraints.push('a > 1', 'a < 10', 'op_index >= 1 and op_index <= 2');
    fc.assert(fc.property(fc.string(), (seed) => {
      const variant = generateVariant(template, seed);
      const scope = { a: Number(variant.params.a), op_index: variant.params.op === '+' ? 1 : 2 };
      for (const constraint of template.constraints) expect(evaluate(constraint, scope)).not.toBe(0);
    }));
  });

  it('property: integer draws stay inside the bounds and on the step grid', () => {
    fc.assert(fc.property(fc.string(), fc.integer({ min: -1000, max: 1000 }), fc.integer({ min: 0, max: 100 }), fc.integer({ min: 1, max: 10 }), (seed, min, width, step) => {
      const value = Number(generateVariant(simple({ name: 'a', type: 'int', min, max: min + width, step, options: null }), seed).params.a);
      expect(value).toBeGreaterThanOrEqual(min);
      expect(value).toBeLessThanOrEqual(min + width);
      expect((value - min) % step).toBe(0);
    }));
  });

  it('property: decimal draws stay inside the bounds, on the step grid, with clean formatting', () => {
    fc.assert(fc.property(fc.string(), fc.integer({ min: -100, max: 100 }), fc.integer({ min: 1, max: 100 }), fc.integer({ min: 1, max: 9 }), fc.integer({ min: 1, max: 3 }), (seed, start, width, stride, places) => {
      const scale = 10 ** places;
      const min = start / scale;
      const max = (start + width) / scale;
      const step = stride / scale;
      const variant = generateVariant(simple({ name: 'a', type: 'decimal', min, max, step, options: null }), seed);
      const value = Number(variant.params.a);
      expect(value).toBeGreaterThanOrEqual(min);
      expect(value).toBeLessThanOrEqual(max);
      expect((value - min) / step).toBeCloseTo(Math.round((value - min) / step), 9);
      expect(variant.stem).toBe(`Compute ${value.toFixed(places)}.`);
      expect(variant.stem).not.toMatch(/[{}]/);
    }));
  });
});

describe('checkNumericAnswer', () => {
  it('uses the shared parser and tolerance comparison', () => {
    const variant = generateVariant(simple(), 'answer');
    variant.answer.value = 0.75;
    for (const text of ['3/4', '75%', '0.75']) expect(checkNumericAnswer(variant, text)).toEqual({ parsed: 0.75, correct: true });
    expect(checkNumericAnswer(variant, '0.7500005').correct).toBe(true);
    expect(checkNumericAnswer(variant, '0.7500005', 1e-8).correct).toBe(false);
    expect(checkNumericAnswer(variant, '1')).toEqual({ parsed: 1, correct: false });
    for (const text of ['', 'three', 'x = 0.75', '1/0']) expect(checkNumericAnswer(variant, text)).toEqual({ parsed: null, correct: false });
  });
});
