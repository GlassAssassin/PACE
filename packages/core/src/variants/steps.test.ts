import { describe, expect, it } from 'vitest';
import { checkSteps, formatStepValue, publicSteps, stepEntriesSchema } from './steps';
import { checkTemplate, generateVariant, variantTemplateSchema, type VariantTemplate } from './template';

/** "What is p% of n?", worked as ten percent, then five percent, then built up. */
const template = (change: (t: VariantTemplate & { steps: NonNullable<VariantTemplate['steps']> }) => void = () => {}): VariantTemplate => {
  const t = {
    params: [
      { name: 'p', type: 'int' as const, min: 5, max: 95, step: 5, options: null },
      { name: 'n', type: 'int' as const, min: 20, max: 400, step: 20, options: null },
    ],
    constraints: ['p != 50'],
    stem: 'What is {p}% of {n}?',
    answer: { kind: 'math_expr' as const, expr: 'tenth * floor(p / 10) + twentieth * (mod(p, 10) / 5)', call: null, language: null, solution_code: null, tests: null },
    check_md: 'Divide by the number and multiply by 100.',
    steps: [
      { name: 'tenth', label: 'Ten percent of the number', expr: 'n / 10' },
      { name: 'twentieth', label: 'Five percent of the number', expr: 'tenth / 2' },
    ],
  };
  change(t);
  return t;
};
const problems = (change: Parameters<typeof template>[0]): string => checkTemplate(template(change)).problems.join('\n');
const plain = (): VariantTemplate => ({ ...template(), answer: { ...template().answer, expr: 'n * p / 100' }, steps: undefined });

describe('a template with steps', () => {
  it('is accepted, and every generated problem carries a key for each step', () => {
    const check = checkTemplate(template());
    expect(check.problems).toEqual([]);
    expect(check.ok).toBe(true);
    for (const sample of check.samples) {
      const { p, n } = sample.params as { p: number; n: number };
      expect('steps' in sample && sample.steps).toEqual([
        { name: 'tenth', label: 'Ten percent of the number', value: n / 10 },
        { name: 'twentieth', label: 'Five percent of the number', value: n / 20 },
      ]);
      expect(sample.answer.value).toBeCloseTo((n * p) / 100, 9);
    }
  });

  it('gives the same step keys for the same seed', () => {
    expect(generateVariant(template(), 'seed-7')).toEqual(generateVariant(template(), 'seed-7'));
    expect(generateVariant(template(), 'seed-7').steps).toHaveLength(2);
  });

  it('leaves a template without steps exactly as it was: no steps on the problem, the same answer', () => {
    expect(variantTemplateSchema.safeParse(plain()).success).toBe(true);
    expect(variantTemplateSchema.safeParse({ ...plain(), steps: null }).success).toBe(true);
    const [without, withSteps] = [generateVariant(plain(), 'seed-3'), generateVariant(template(), 'seed-3')];
    expect(without).not.toHaveProperty('steps');
    // The same seed draws the same parameters whether or not the template names steps.
    expect(without.params).toEqual(withSteps.params);
    expect(without.stem).toBe(withSteps.stem);
    expect(without.answer.value).toBeCloseTo(withSteps.answer.value, 9);
    expect(publicSteps(without)).toBeUndefined();
  });

  it('refuses a step the answer does not build on', () => {
    expect(problems((t) => { t.answer.expr = 'n * p / 100'; })).toContain('Step "tenth" is not used');
    // Only the first step is read by the answer: the second leads nowhere.
    expect(problems((t) => { t.answer.expr = 'tenth * p / 10'; })).toMatch(/Step "twentieth" is not used/);
    expect(problems((t) => { t.answer.expr = 'tenth * p / 10'; })).not.toMatch(/Step "tenth" is not used/);
  });

  it('counts a step as used when a later step the answer reads builds on it', () => {
    expect(problems((t) => { t.answer.expr = 'twentieth * (p / 5)'; })).toBe('');
  });

  it('refuses a step the answer only mentions without depending on it', () => {
    expect(problems((t) => { t.answer.expr = 'n * p / 100 + 0 * tenth + 0 * twentieth'; })).toMatch(/Step "tenth" does not change the answer[\s\S]*Step "twentieth" does not change the answer/);
  });

  it('does not take a shift that breaks the answer as proof that the answer depends on the step', () => {
    // The answer is n whatever the step is; shifting the step to 2n + 1 divides by zero, which proves nothing.
    expect(problems((t) => { t.steps = [{ name: 'same', label: 'The number', expr: 'n' }]; t.answer.expr = 'n + 0 / (2 * n + 1 - same) + 0 * p'; })).toContain('Step "same" does not change the answer');
  });

  it('accepts a step the answer follows even when one shift happens to leave the answer alone', () => {
    // mod(step, n + 1) is unchanged by adding n + 1 to the step, and changed by adding 1.
    expect(problems((t) => { t.steps = [{ name: 'same', label: 'The number', expr: 'n' }]; t.answer.expr = 'mod(same, n + 1) + p'; })).toBe('');
  });

  it('refuses a step whose every shift breaks the answer, since nothing can then be told', () => {
    expect(problems((t) => { t.steps = [{ name: 'same', label: 'The number', expr: 'n' }]; t.answer.expr = 'if(same == n, n * p / 100, ln(0 - 1))'; })).toContain('Step "same" could not be tested');
  });

  it('checks every step expr the way it checks the answer: it must parse, read known names and stay finite', () => {
    expect(problems((t) => { t.steps[0]!.expr = 'n /'; })).toContain('Step 1 ("tenth") expr cannot parse');
    expect(problems((t) => { t.steps[0]!.expr = 'm / 10'; })).toContain('Step 1 ("tenth") expr reads unknown name "m"');
    expect(problems((t) => { t.steps[0]!.expr = 'n / (p - p)'; })).toContain('A step expr failed for drawn params');
    expect(problems((t) => { t.steps[0]!.expr = 'ln(0 * n)'; })).toContain('A step expr failed for drawn params');
  });

  it('lets a step read only the steps before it', () => {
    expect(problems((t) => { t.steps[0]!.expr = 'twentieth * 2'; })).toContain('Step 1 ("tenth") expr reads unknown name "twentieth"');
    expect(problems((t) => { t.constraints = ['tenth > 1']; })).toContain('reads unknown name "tenth"');
  });

  it('refuses step names that clash', () => {
    expect(problems((t) => { t.steps[1]!.name = 'tenth'; })).toContain('has a duplicate name');
    expect(problems((t) => { t.steps[0]!.name = 'n'; })).toContain('has the name of a parameter');
    expect(problems((t) => { t.steps[0]!.name = 'floor'; })).toContain('uses a reserved name');
    expect(problems((t) => { t.steps[0]!.name = 'p_index'; })).toContain('must not end in _index');
  });

  it('allows at most six steps, and none on a music template', () => {
    expect(problems((t) => { t.steps = Array.from({ length: 7 }, (_, i) => ({ name: `s${i}`, label: 'x', expr: 'n' })); })).toMatch(/steps/);
    const music = { ...template(), answer: { kind: 'music_theory' as const, expr: null, call: "interval_between('C', 'G')", language: null, solution_code: null, tests: null } };
    expect(checkTemplate(music, { supportedKinds: ['math_expr', 'music_theory'] }).problems.join('\n')).toContain('Steps are only for math_expr answers');
  });
});

describe('checkSteps', () => {
  // 35% of 80: ten percent is 8, five percent is 4, the answer is 28.
  const variant = { seed: 's', prng: 'x', params: { p: 35, n: 80 }, stem: 'What is 35% of 80?', answer: { kind: 'math_expr' as const, value: 28 }, steps: [{ name: 'tenth', label: 'Ten percent of the number', value: 8 }, { name: 'twentieth', label: 'Five percent of the number', value: 4 }] };
  const enter = (tenth: string, twentieth: string) => [{ name: 'tenth', text: tenth }, { name: 'twentieth', text: twentieth }];

  it('shows a learner the steps by name and label, never by value', () => {
    expect(publicSteps(variant)).toEqual([{ name: 'tenth', label: 'Ten percent of the number' }, { name: 'twentieth', label: 'Five percent of the number' }]);
    expect(JSON.stringify(publicSteps(variant))).not.toMatch(/\d/);
  });

  it('says nothing when no step was entered, or the problem has none', () => {
    expect(checkSteps(variant, undefined, true)).toBeNull();
    expect(checkSteps(variant, [], false)).toBeNull();
    expect(checkSteps(variant, enter('  ', ''), false)).toBeNull();
    expect(checkSteps({ ...variant, steps: undefined }, enter('8', '4'), true)).toBeNull();
    expect(checkSteps(null, enter('8', '4'), true)).toBeNull();
  });

  it('names the first step that went wrong and shows its right value', () => {
    const wrong = checkSteps(variant, enter('8', '5'), false)!;
    expect(wrong.firstWrong).toEqual({ no: 2, label: 'Five percent of the number', value: '4' });
    expect(wrong.line).toBe('The first step that went wrong is step 2. Step 2 (Five percent of the number) should be 4.');
    expect(wrong.marks).toEqual([
      { no: 1, label: 'Ten percent of the number', given: '8', correct: true },
      { no: 2, label: 'Five percent of the number', given: '5', correct: false },
    ]);
    // An error carried forward is reported once, at the step where it began.
    expect(checkSteps(variant, enter('10', '5'), false)!.firstWrong).toMatchObject({ no: 1, value: '8' });
  });

  it('says so plainly when the answer is right and a step was not', () => {
    expect(checkSteps(variant, enter('8', '6'), true)!.line).toBe('The answer is right; step 2 was not. Step 2 (Five percent of the number) should be 4.');
  });

  it('tells a right set of steps from a wrong final answer', () => {
    expect(checkSteps(variant, enter('8', '4'), true)!.line).toBe('Every step is right.');
    expect(checkSteps(variant, enter('8', ''), true)!.line).toBe('The steps you entered are right.');
    expect(checkSteps(variant, enter('8', '4'), false)!.line).toBe('Every step is right, so the slip came after the last one.');
    // With a step left out, the slip may be in the one that was not entered, so no place is claimed for it.
    expect(checkSteps(variant, enter('', '4'), false)!.line).toBe('The steps you entered are right, but the final answer is not.');
  });

  it('judges only the steps that were filled in, and reads numbers the way answers are read', () => {
    const only = checkSteps(variant, [{ name: 'twentieth', text: ' 4.0 ' }], false)!;
    expect(only.marks).toEqual([{ no: 2, label: 'Five percent of the number', given: '4.0', correct: true }]);
    // Text that is not a number is a wrong step, and an entry for a step the problem does not have is ignored.
    expect(checkSteps(variant, [{ name: 'tenth', text: 'eight' }, { name: 'other', text: '1' }], true)!.marks).toEqual([{ no: 1, label: 'Ten percent of the number', given: 'eight', correct: false }]);
  });

  it('writes computed values without floating-point noise', () => {
    expect(formatStepValue(0.1 + 0.2)).toBe('0.3');
    expect(formatStepValue(14.000000000000002)).toBe('14');
    expect(formatStepValue(1 / 3)).toBe('0.333333');
    expect(formatStepValue(-2.5)).toBe('-2.5');
  });

  it('accepts at most six entries of bounded length from the browser', () => {
    expect(stepEntriesSchema.safeParse(enter('8', '4')).success).toBe(true);
    expect(stepEntriesSchema.safeParse(Array.from({ length: 7 }, () => ({ name: 'a', text: '1' }))).success).toBe(false);
    expect(stepEntriesSchema.safeParse([{ name: 'a', text: 'x'.repeat(61) }]).success).toBe(false);
  });
});
