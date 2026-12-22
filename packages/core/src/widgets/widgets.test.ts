import { describe, expect, it } from 'vitest';
import { demoLesson } from '../../../ai/src/demoContent';
import { WIDGETS, currentCapabilities } from '../catalog';
import { checkLesson, hintLeaks, lessonToolResults, type LessonCheckContext } from '../lessons/checks';
import { lessonOutput, type LessonOutput, type SegmentOfKind } from '../lessons/schema';
import { act, buildSteps, initialProgress, viewLesson, type LessonAction, type ProgressState, type SessionContext } from '../lessons/session';
import { tutorAssistance } from '../tutor/context';
import { widgetCatalog } from './catalog';
import { checkWidgetAsset, checkWidgetParams, widgetGiveaway } from './checks';
import { MINIMAP_FIXTURE_MAP, WIDGET_FIXTURES, WIDGET_FIXTURE_LIST } from './fixtures';
import { WIDGET_PARAMS, widgetAssetSchema, widgetInputSchema, type WidgetAsset, type WidgetName } from './schema';
import { allPositions, applyWidgetInput, formatNumber, minimapData, newWidgetState, plotXs, publicWidget, shuffledOrder, snap, widgetReady, widgetWithheld } from './view';

/** A deep copy of a fixture, changed in place. */
const changed = <N extends WidgetName>(name: N, change: (params: any, asset: any) => void): WidgetAsset => {
  const asset = structuredClone(WIDGET_FIXTURES[name]) as any;
  change(asset.params, asset);
  return asset;
};
/** The problems code finds with a changed fixture: schema first, then the sanity rules. */
const problems = <N extends WidgetName>(name: N, change: (params: any, asset: any) => void): string => {
  const parsed = widgetAssetSchema.safeParse(changed(name, change));
  if (!parsed.success) return `schema: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`;
  return checkWidgetParams(parsed.data).join('\n');
};
const SCRIPT = '<script>alert(1)</script><img src=x onerror=alert(2)>';

describe('the widget catalog', () => {
  it('has a schema, a fixture and a catalog entry for every widget name', () => {
    expect(Object.keys(WIDGET_PARAMS).sort()).toEqual([...WIDGETS].sort());
    expect(Object.keys(WIDGET_FIXTURES).sort()).toEqual([...WIDGETS].sort());
    expect(widgetCatalog().map((w) => w.name).sort()).toEqual([...WIDGETS].sort());
  });

  it('gives the builder each widget with a JSON Schema that refuses unknown fields, and an example that passes', () => {
    for (const entry of widgetCatalog()) {
      const schema = entry.params_schema as { type: string; additionalProperties: boolean; properties: object };
      expect(schema.type).toBe('object');
      expect(schema.additionalProperties).toBe(false);
      expect(WIDGET_PARAMS[entry.name].safeParse(entry.example_params).success).toBe(true);
      expect(entry.use_for.length).toBeGreaterThan(10);
      expect(entry.rules.length).toBeGreaterThan(0);
    }
    expect(widgetCatalog(['contrast_toggle', 'nonsense']).map((w) => w.name)).toEqual(['contrast_toggle']);
    // The catalog is plain data: it survives being sent as JSON.
    expect(JSON.parse(JSON.stringify(widgetCatalog()))).toEqual(widgetCatalog());
  });

  it('accepts every fixture, as plain JSON, with no sanity problems', () => {
    for (const fixture of WIDGET_FIXTURE_LIST) {
      const parsed = widgetAssetSchema.parse(JSON.parse(JSON.stringify(fixture)));
      expect(parsed).toEqual(fixture);
      expect(checkWidgetParams(parsed), fixture.widget).toEqual([]);
    }
  });

  it('refuses a widget that is not in the catalog', () => {
    const unknown = { ...WIDGET_FIXTURES.contrast_toggle, widget: 'html_embed' };
    expect(widgetAssetSchema.safeParse(unknown).success).toBe(false);
    // A widget this installation can't draw is refused by the checks, even though its shape is right.
    const issues: string[] = [];
    checkWidgetAsset('w', WIDGET_FIXTURES.contrast_toggle, { widgets: ['parameter_slider'], nodeKey: 'n1', leaks: hintLeaks }, issues);
    expect(issues).toEqual(['w.widget: "contrast_toggle" is not in the widget catalog']);
  });

  it('refuses params that belong to another widget', () => {
    const swapped = { ...WIDGET_FIXTURES.contrast_toggle, params: WIDGET_FIXTURES.state_stepper.params };
    expect(widgetAssetSchema.safeParse(swapped).success).toBe(false);
  });
});

describe('hostile input', () => {
  it('refuses any field the schema does not name: no HTML, script or handler can ride along', () => {
    for (const name of WIDGETS) {
      expect(problems(name, (p) => (p.html = SCRIPT)), name).toMatch(/^schema: .*html/);
      expect(problems(name, (p) => (p.onclick = 'alert(1)')), name).toMatch(/^schema: /);
    }
    expect(problems('parameter_slider', (p) => (p.sliders[0].script = SCRIPT))).toMatch(/^schema: /);
    expect(problems('drag_to_order', (p) => (p.items[0].style = 'position:fixed'))).toMatch(/^schema: /);
    // A key that would reach an object's prototype is just another unknown field.
    const polluted = JSON.parse(JSON.stringify(WIDGET_FIXTURES.contrast_toggle).replace('"dimension"', '"__proto__":{"polluted":true},"dimension"'));
    expect(widgetAssetSchema.safeParse(polluted).success).toBe(false);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
  });

  it('keeps script-like text as text: it is accepted as a label and never as markup', () => {
    // The schema is about shape; a label may contain angle brackets. The components draw it as text.
    const parsed = widgetAssetSchema.parse(changed('contrast_toggle', (p) => (p.rows[0].aspect = '<b>bold</b> & co')));
    expect(checkWidgetParams(parsed)).toEqual([]);
    // In an expression, anything but arithmetic is refused outright.
    expect(problems('parameter_slider', (p) => (p.curves[0].expr = 'alert(1)'))).toContain('params.curves.0.expr: not an expression the app can evaluate');
    expect(problems('parameter_slider', (p) => (p.curves[0].expr = 'x.constructor'))).toContain('not an expression the app can evaluate');
    expect(problems('parameter_slider', (p) => (p.curves[0].expr = 'constructor + x'))).toContain('reads "constructor", but may only read r, s, x');
    expect(problems('feature_navigator', (p) => (p.outcomes[0].when = 'process.exit()'))).toContain('params.outcomes.0.when: not an expression the app can evaluate');
    expect(problems('parameter_slider', (p) => (p.sliders[0].name = '__proto__'))).toMatch(/^schema: .*name/);
    expect(problems('parameter_slider', (p) => (p.sliders[0].name = 'sin'))).toContain('"sin" is a reserved name');
  });

  it('refuses arrays and strings beyond their caps', () => {
    const many = <T>(item: T, n: number): T[] => Array.from({ length: n }, () => structuredClone(item));
    expect(problems('parameter_slider', (p) => (p.sliders = many(p.sliders[0], 4)))).toMatch(/^schema: .*sliders/);
    expect(problems('parameter_slider', (p) => (p.curves = many(p.curves[0], 500)))).toMatch(/^schema: .*curves/);
    expect(problems('feature_navigator', (p) => (p.dimensions = many(p.dimensions[0], 6)))).toMatch(/^schema: .*dimensions/);
    expect(problems('feature_navigator', (p) => (p.outcomes = many(p.outcomes[0], 100000)))).toMatch(/^schema: .*outcomes/);
    expect(problems('predict_reveal_plot', (p) => (p.points = many(p.points[0], 13)))).toMatch(/^schema: .*points/);
    expect(problems('drag_to_order', (p) => (p.items = many(p.items[0], 9)))).toMatch(/^schema: .*items/);
    expect(problems('contrast_toggle', (p) => (p.rows = many(p.rows[0], 9)))).toMatch(/^schema: .*rows/);
    expect(problems('worked_example_stepper', (p) => (p.steps = many(p.steps[0], 11)))).toMatch(/^schema: .*steps/);
    expect(problems('state_stepper', (p) => (p.steps = many(p.steps[0], 25)))).toMatch(/^schema: .*steps/);
    expect(problems('state_stepper', (p) => (p.columns = many('c', 7)))).toMatch(/^schema: .*columns/);
    expect(problems('contrast_toggle', (p) => (p.rows[0].a_md = 'x'.repeat(401)))).toMatch(/^schema: .*a_md/);
    expect(problems('parameter_slider', (p) => (p.curves[0].expr = `1${'+1'.repeat(150)}`))).toMatch(/^schema: .*expr/);
    expect(problems('drag_to_order', (_, a) => (a.retrieval_prompts = many('e1', 5)))).toMatch(/^schema: .*retrieval_prompts/);
    expect(problems('drag_to_order', (_, a) => (a.retrieval_prompts = ['e1']))).toMatch(/^schema: .*retrieval_prompts/);
    expect(problems('drag_to_order', (_, a) => (a.text_alternative = ''))).toMatch(/^schema: .*text_alternative/);
    expect(problems('drag_to_order', (_, a) => (a.prediction_gate = 'x'.repeat(601)))).toMatch(/^schema: .*prediction_gate/);
  });

  it('refuses numbers that are not finite, out of range or of the wrong type', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, 1e12, -1e12, '5', null]) {
      expect(problems('parameter_slider', (p) => (p.sliders[0].max = bad)), String(bad)).toMatch(/^schema: .*max/);
      expect(problems('predict_reveal_plot', (p) => (p.points[1].value = bad)), String(bad)).toMatch(/^schema: .*value/);
    }
    for (const bad of [0, -1, Number.NaN]) expect(problems('parameter_slider', (p) => (p.sliders[0].step = bad)), String(bad)).toMatch(/^schema: .*step/);
    expect(problems('concept_minimap', (p) => (p.focus = '../../etc'))).toMatch(/^schema: .*focus/);
  });

  it('caps what a learner can send from inside a widget', () => {
    expect(widgetInputSchema.safeParse({ kind: 'guess', text: 'x'.repeat(601) }).success).toBe(false);
    expect(widgetInputSchema.safeParse({ kind: 'values', values: Array.from({ length: 13 }, () => 1) }).success).toBe(false);
    expect(widgetInputSchema.safeParse({ kind: 'values', values: [Number.NaN] }).success).toBe(false);
    expect(widgetInputSchema.safeParse({ kind: 'order', order: Array.from({ length: 9 }, (_, i) => `i${i}`) }).success).toBe(false);
    expect(widgetInputSchema.safeParse({ kind: 'order', order: ['<script>'] }).success).toBe(false);
    expect(widgetInputSchema.safeParse({ kind: 'run', code: 'x' }).success).toBe(false);
    expect(widgetInputSchema.safeParse({ kind: 'guess', text: '' }).success).toBe(true);
  });
});

describe('sanity rules', () => {
  it('parameter_slider: controls make sense, curves have values everywhere and every slider matters', () => {
    expect(problems('parameter_slider', (p) => (p.sliders[0].min = 10))).toContain('params.sliders.0: min must be below max');
    expect(problems('parameter_slider', (p) => (p.sliders[0].step = 0.01))).toContain('params.sliders.0.step: too fine');
    expect(problems('parameter_slider', (p) => (p.sliders[0].step = 50))).toContain('params.sliders.0.step: larger than the whole range');
    expect(problems('parameter_slider', (p) => (p.sliders[0].initial = 11))).toContain('params.sliders.0.initial: must lie between min and max');
    expect(problems('parameter_slider', (p) => (p.sliders[0].initial = 2.5))).toContain('params.sliders.0.initial: must be min plus a whole number of steps');
    expect(problems('parameter_slider', (p) => (p.sliders[1].name = 'r'))).toContain('the name "r" is used twice');
    expect(problems('parameter_slider', (p) => (p.sliders[0].name = 'x'))).toContain('"x" is a reserved name');
    expect(problems('parameter_slider', (p) => (p.x.max = -5))).toContain('params.x: min must be below max');
    expect(problems('parameter_slider', (p) => (p.curves[0].expr = 's / (r - 5) + x'))).toContain('params.curves.0.expr: has no value at x=0 with r=5');
    expect(problems('parameter_slider', (p) => (p.curves[0].expr = 's * (1 + r / 100) ^ x + q'))).toContain('reads "q"');
    expect(problems('parameter_slider', (p) => (p.readouts[0].expr = 's + x'))).toContain('params.readouts.0.expr: reads "x"');
    expect(problems('parameter_slider', (p) => (p.y.max = 50))).toContain('most of this curve is off the plot');
    // Every setting a slider can reach is evaluated, not a sample of them: a formula that fails at one position is caught.
    expect(problems('parameter_slider', (p) => (p.curves[0].expr = 's / (r - 1) + x'))).toContain('params.curves.0.expr: has no value at x=0 with r=1');
    expect(problems('parameter_slider', (p) => (p.readouts[0].expr = 's / (r - 9)'))).toContain('params.readouts.0.expr: has no value with r=9');
    // So there is a limit on how many settings there can be, and more is refused rather than sampled.
    expect(
      problems('parameter_slider', (p) => {
        p.sliders = ['a', 'b', 'c'].map((name) => ({ name, label: `Slider ${name}`, min: 0, max: 100, step: 1, initial: 0, unit: '' }));
        p.curves = [{ label: 'Sum', expr: 'a + b + c + x' }];
        p.readouts = [];
      }),
    ).toContain('params.sliders: 1,030,301 settings in all');
    // A slider whose two ends happen to look alike still counts, if the middle differs.
    expect(
      problems('parameter_slider', (p) => {
        p.sliders = [{ name: 'a', label: 'Lean', min: -1, max: 1, step: 1, initial: 0, unit: '' }];
        p.curves = [{ label: 'Bowl', expr: 'a * a * 1000 + x' }];
        p.readouts = [];
      }),
    ).toBe('');
    // And one that only shows its effect once another slider has moved counts too.
    expect(
      problems('parameter_slider', (p) => {
        p.sliders = [
          { name: 'a', label: 'Size', min: 0, max: 2, step: 1, initial: 0, unit: '' },
          { name: 'b', label: 'Tilt', min: 0, max: 2, step: 1, initial: 0, unit: '' },
        ];
        p.curves = [{ label: 'Line', expr: 'a * b * x * 50 + a * 100' }];
        p.readouts = [];
      }),
    ).toBe('');
    expect(
      problems('parameter_slider', (p) => {
        p.curves = [{ label: 'Flat', expr: 's + x' }];
        p.readouts = [];
      }),
    ).toContain('params.sliders.0: moving "Yearly rate" changes nothing on the plot or the readouts');
  });

  it('feature_navigator: outputs stay in range, every outcome can be reached and every dimension matters', () => {
    expect(problems('feature_navigator', (p) => (p.outputs[0].max = 50))).toContain('params.outputs.0: reaches');
    expect(problems('feature_navigator', (p) => Object.assign(p.outputs[0], { expr: '10 / (h - 3)', min: -100, max: 100 }))).toContain('params.outputs.0.expr: has no value with');
    expect(problems('feature_navigator', (p) => (p.outcomes[2].when = 'w < h'))).toContain('the last outcome must have "when": null');
    expect(problems('feature_navigator', (p) => (p.outcomes[0].when = null))).toContain('only the last outcome may have "when": null');
    expect(problems('feature_navigator', (p) => (p.outcomes[1].when = 'w > 100'))).toContain('params.outcomes.1: "A wide rectangle" can never be reached');
    expect(problems('feature_navigator', (p) => (p.outcomes[0].when = 'w == depth'))).toContain('reads "depth"');
    // Every setting is evaluated: a failure at one position out of ten is found.
    expect(problems('feature_navigator', (p) => Object.assign(p.outputs[0], { expr: '10 / (h - 7)', min: -100, max: 100 }))).toContain('has no value with w=1, h=7');
    expect(problems('feature_navigator', (p) => (p.outcomes[1].when = 'w / (h - 9) > 1'))).toContain('params.outcomes.1.when: has no value with w=1, h=9');
    expect(
      problems('feature_navigator', (p) => {
        p.dimensions = ['w', 'h', 'a', 'b', 'c'].map((name) => ({ name, label: `Dimension ${name}`, min: 0, max: 9, step: 1, initial: 0, low_label: '', high_label: '' }));
      }),
    ).toContain('params.dimensions: 100,000 settings in all');
    expect(
      problems('feature_navigator', (p) => {
        p.outputs = [{ label: 'Width only', expr: 'w', min: 0, max: 10, unit: '' }];
        p.outcomes = [
          { when: 'w > 5', label: 'Wide', description_md: 'Wide.' },
          { when: null, label: 'Narrow', description_md: 'Narrow.' },
        ];
      }),
    ).toContain('params.dimensions.1: moving "Height" changes nothing that is shown');
  });

  it('predict_reveal_plot: values sit on the scale and something is left to predict', () => {
    expect(problems('predict_reveal_plot', (p) => (p.points[1].value = 140))).toContain('params.points.1.value: 140 is off the scale (0 to 100)');
    expect(problems('predict_reveal_plot', (p) => p.points.forEach((x: any) => (x.given = true)))).toContain('at least one point must have "given": false');
    expect(problems('predict_reveal_plot', (p) => (p.y.min = 100))).toContain('params.y: min must be below max');
    expect(problems('predict_reveal_plot', (p) => (p.y.step = 0.01))).toContain('params.y.step: too fine');
    expect(problems('predict_reveal_plot', (p) => (p.points[2].label = p.points[1].label))).toContain('is used twice');
    expect(
      problems('predict_reveal_plot', (p) => {
        p.points = Array.from({ length: 8 }, (_, i) => ({ label: `Point ${i}`, value: i, given: i === 0 }));
      }),
    ).toContain('at most 6 points may be left for the learner to predict');
  });

  it('the text widgets: ids and texts are distinct, and something really changes', () => {
    expect(problems('drag_to_order', (p) => (p.items[1].id = p.items[0].id))).toContain('the id "recall" is used twice');
    expect(problems('drag_to_order', (p) => (p.items[1].text = ` ${p.items[0].text.toUpperCase()} `))).toContain('two items read the same');
    expect(problems('contrast_toggle', (p) => (p.b_label = p.a_label))).toContain('the two settings need different names');
    expect(problems('contrast_toggle', (p) => p.rows.forEach((r: any) => (r.b_md = r.a_md)))).toContain('nothing changes between the two settings');
    expect(problems('contrast_toggle', (p) => (p.rows[1].aspect = p.rows[0].aspect))).toContain('is listed twice');
    expect(problems('worked_example_stepper', (p) => (p.steps[1].id = 'k1'))).toContain('the id "k1" is used twice');
    expect(problems('worked_example_stepper', (p) => (p.steps[0].ask = `Is it this: ${p.steps[0].step_md}`))).toContain('params.steps.0.ask: the question contains the step it asks about');
    // A question is on show before the later steps and the result are, so it may not state them either.
    expect(problems('worked_example_stepper', (p) => (p.steps[0].ask = `You will later do this: ${p.steps[2].step_md} What comes first?`))).toContain('params.steps.0.ask: the question contains step "k3", which comes later');
    expect(problems('worked_example_stepper', (p) => (p.steps[1].ask = `Given that ${p.result_md.toLowerCase()} what is the middle step?`))).toContain('params.steps.1.ask: the question contains the result');
    // It may build on a step that is already shown by then.
    expect(problems('worked_example_stepper', (p) => (p.steps[1].ask = `${p.steps[0].step_md} What comes next?`))).toBe('');
    expect(problems('state_stepper', (p) => p.steps[1].values.pop())).toContain('params.steps.1.values: needs 2 value(s), one per column, found 1');
    expect(problems('state_stepper', (p) => (p.steps[2] = structuredClone(p.steps[1])))).toContain('params.steps.2: identical to the step before it');
    expect(problems('state_stepper', (p) => p.steps.forEach((s: any) => (s.values = ['same', 'same'])))).toContain('no value ever changes');
    expect(problems('state_stepper', (p) => (p.columns[1] = p.columns[0]))).toContain('is listed twice');
  });

  it('refuses a gate or a text alternative that gives away what the learner must work out', () => {
    const leak = (asset: WidgetAsset, text: string) => widgetGiveaway(asset, text, hintLeaks);
    expect(leak(WIDGET_FIXTURES.predict_reveal_plot, 'After an hour only 44 percent is left.')).toBe('the value to predict for "After 1 hour" (44)');
    expect(leak(WIDGET_FIXTURES.predict_reveal_plot, 'It starts at 100 percent and ends at 25.')).toBeNull();
    expect(leak(WIDGET_FIXTURES.worked_example_stepper, 'First, find 10%: 80 ÷ 10 = 8. Then carry on.')).toBe('step "k1"');
    expect(leak(WIDGET_FIXTURES.worked_example_stepper, 'In the end: so 15% of 80 is 12.')).toBe('the result');
    const inOrder = WIDGET_FIXTURES.drag_to_order.params.items.map((i) => i.text).join(', then ');
    expect(leak(WIDGET_FIXTURES.drag_to_order, inOrder)).toBe('the items in their right order');
    expect(leak(WIDGET_FIXTURES.drag_to_order, [...WIDGET_FIXTURES.drag_to_order.params.items].reverse().map((i) => i.text).join(', '))).toBeNull();
    for (const fixture of WIDGET_FIXTURE_LIST) {
      for (const text of [fixture.prediction_gate, fixture.text_alternative]) expect(leak(fixture, text), fixture.widget).toBeNull();
    }

    const issues: string[] = [];
    const leaky = changed('predict_reveal_plot', (_, a) => (a.text_alternative = 'After 20 minutes the real value is 58.'));
    checkWidgetAsset('w', leaky, { widgets: [...WIDGETS], nodeKey: 'n1', leaks: hintLeaks }, issues);
    expect(issues).toEqual(['w.text_alternative: gives away the value to predict for "After 20 minutes" (58), which the learner is asked to work out first']);
  });

  it('concept_minimap: the focus is the concept its segment teaches', () => {
    const issues: string[] = [];
    checkWidgetAsset('w', WIDGET_FIXTURES.concept_minimap, { widgets: [...WIDGETS], nodeKey: 'n7', leaks: hintLeaks }, issues);
    expect(issues).toEqual(['w.params.focus: must be "n7", the concept this segment teaches']);
  });
});

describe('what a widget shows, and when', () => {
  const seed = 'seed-1';

  it('predict_reveal_plot: hidden values and the note are held back until the learner commits', () => {
    const asset = WIDGET_FIXTURES.predict_reveal_plot;
    const before = publicWidget(asset, newWidgetState(), seed);
    expect(JSON.stringify(before)).not.toMatch(/58|44|33|flattens/);
    expect(before.widget === 'predict_reveal_plot' && before.params.points.map((p) => p.value)).toEqual([100, null, null, null, 25]);
    expect(widgetReady(asset, newWidgetState())).toBe(false);
    expect(widgetWithheld(asset, newWidgetState())).toEqual([asset.params.reveal_md]);

    expect(applyWidgetInput(asset, newWidgetState(), { kind: 'values', values: [50, 50] })).toEqual({ ok: false, error: 'Set a value for every point that is missing.' });
    expect(applyWidgetInput(asset, newWidgetState(), { kind: 'values', values: [50, 50, 500] })).toEqual({ ok: false, error: 'Each value must be on the scale shown.' });
    expect(applyWidgetInput(asset, newWidgetState(), { kind: 'guess', text: 'x' }).ok).toBe(false);
    const committed = applyWidgetInput(asset, newWidgetState(), { kind: 'values', values: [80, 70, 60] });
    if (!committed.ok) throw new Error(committed.error);
    const after = publicWidget(asset, committed.state, seed);
    expect(after.widget === 'predict_reveal_plot' && after.params.points.map((p) => p.value)).toEqual([100, 58, 44, 33, 25]);
    expect(after.widget === 'predict_reveal_plot' && [after.yours, after.params.reveal_md]).toEqual([[80, 70, 60], asset.params.reveal_md]);
    expect(widgetReady(asset, committed.state)).toBe(true);
    // A locked-in guess can't be changed once the real values are on show.
    expect(applyWidgetInput(asset, committed.state, { kind: 'values', values: [58, 44, 33] })).toEqual({ ok: false, error: 'Your guess is already locked in.' });
  });

  it('drag_to_order: items arrive shuffled, never in order, and the reasons wait for a check', () => {
    const asset = WIDGET_FIXTURES.drag_to_order;
    const right = asset.params.items.map((i) => i.id);
    const before = publicWidget(asset, newWidgetState(), seed);
    if (before.widget !== 'drag_to_order') throw new Error('wrong widget');
    expect(before.params.items.map((i) => i.id).sort()).toEqual([...right].sort());
    expect(before.params.items.every((i) => i.why === null)).toBe(true);
    expect(before.correct).toBeNull();
    expect(JSON.stringify(before)).not.toContain('strengthens the memory');
    // Whatever the seed, the starting order is stable and is never the answer.
    for (let i = 0; i < 200; i++) {
      const order = shuffledOrder(right, `s${i}`);
      expect(order).not.toEqual(right);
      expect(order).toEqual(shuffledOrder(right, `s${i}`));
      expect([...order].sort()).toEqual([...right].sort());
    }
    expect(shuffledOrder(['only'], 'x')).toEqual(['only']);

    expect(applyWidgetInput(asset, newWidgetState(), { kind: 'order', order: ['recall', 'recall', 'check', 'rate'] }).ok).toBe(false);
    expect(applyWidgetInput(asset, newWidgetState(), { kind: 'order', order: ['recall', 'check', 'rate'] }).ok).toBe(false);
    expect(applyWidgetInput(asset, newWidgetState(), { kind: 'order', order: ['recall', 'check', 'rate', 'other'] }).ok).toBe(false);
    const tried = applyWidgetInput(asset, newWidgetState(), { kind: 'order', order: [...right].reverse() });
    if (!tried.ok) throw new Error(tried.error);
    const after = publicWidget(asset, tried.state, seed);
    if (after.widget !== 'drag_to_order') throw new Error('wrong widget');
    expect(after.correct).toEqual(right);
    expect(after.last).toEqual([...right].reverse());
    expect(after.tries).toBe(1);
    expect(after.params.items.every((i) => i.why)).toBe(true);
    // The learner may check again as often as they like; the record stays bounded.
    let state = tried.state;
    for (let i = 0; i < 50; i++) {
      const next = applyWidgetInput(asset, state, { kind: 'order', order: right });
      if (!next.ok) throw new Error(next.error);
      state = next.state;
    }
    expect(state.orders.length).toBeLessThanOrEqual(20);
  });

  it('worked_example_stepper: each step appears only after a guess at it, and the result last', () => {
    const asset = WIDGET_FIXTURES.worked_example_stepper;
    let state = newWidgetState();
    const shown = () => {
      const view = publicWidget(asset, state, seed);
      if (view.widget !== 'worked_example_stepper') throw new Error('wrong widget');
      return view;
    };
    expect(shown().params.steps.map((s) => s.step_md)).toEqual([null, null, null]);
    // Only the question whose turn it is has been sent: a later one may build on a step not yet shown.
    expect(shown().params.steps.map((s) => s.ask)).toEqual([asset.params.steps[0]!.ask, null, null]);
    const building = structuredClone(asset);
    building.params.steps[1]!.ask = `${asset.params.steps[0]!.step_md} What comes next?`;
    expect(JSON.stringify(publicWidget(building, newWidgetState(), seed))).not.toContain('Find 10%');
    expect(JSON.stringify(publicWidget(building, { ...newWidgetState(), guesses: ['a guess'] }, seed))).toContain('What comes next?');
    expect(shown().params.result_md).toBeNull();
    expect(JSON.stringify(shown())).not.toMatch(/Halve it|Add them|is \*\*12\*\*/);
    expect(widgetWithheld(asset, state)).toHaveLength(4);
    for (const [i, guess] of ['find ten percent', '', 'add'].entries()) {
      expect(widgetReady(asset, state)).toBe(false);
      const next = applyWidgetInput(asset, state, { kind: 'guess', text: guess });
      if (!next.ok) throw new Error(next.error);
      state = next.state;
      expect(shown().params.steps.filter((s) => s.step_md !== null)).toHaveLength(i + 1);
    }
    expect(shown().params.result_md).toBe(asset.params.result_md);
    expect(shown().guesses).toEqual(['find ten percent', '', 'add']);
    expect(widgetReady(asset, state)).toBe(true);
    expect(widgetWithheld(asset, state)).toEqual([]);
    expect(applyWidgetInput(asset, state, { kind: 'guess', text: 'more' })).toEqual({ ok: false, error: 'Every step is already shown.' });
  });

  it('the widgets that only show are ready at once and take no input', () => {
    for (const name of ['parameter_slider', 'feature_navigator', 'contrast_toggle', 'state_stepper', 'concept_minimap'] as const) {
      const asset = WIDGET_FIXTURES[name];
      expect(widgetReady(asset, newWidgetState()), name).toBe(true);
      expect(applyWidgetInput(asset, newWidgetState(), { kind: 'guess', text: 'x' }).ok, name).toBe(false);
      expect(widgetWithheld(asset, newWidgetState()), name).toEqual([]);
    }
    const slider = publicWidget(WIDGET_FIXTURES.parameter_slider, newWidgetState(), seed);
    expect(slider).toEqual({ widget: 'parameter_slider', params: WIDGET_FIXTURES.parameter_slider.params });
  });

  it('concept_minimap: neighbors and their states come from the course map, not from the model', () => {
    const view = publicWidget(WIDGET_FIXTURES.concept_minimap, newWidgetState(), seed, MINIMAP_FIXTURE_MAP);
    if (view.widget !== 'concept_minimap') throw new Error('wrong widget');
    expect(view.map.focus).toEqual({ key: 'n1', title: 'What a percentage is', state: 'learning' });
    expect(view.map.before.map((n) => [n.key, n.state])).toEqual([['n0', 'mastered'], ['n9', 'decaying']]);
    expect(view.map.after.map((n) => n.key)).toEqual(['n2', 'n3']);
    // A focus the map does not know still draws, on its own.
    expect(minimapData('n404', MINIMAP_FIXTURE_MAP)).toEqual({ focus: { key: 'n404', title: 'n404', state: 'untouched' }, before: [], after: [] });
    const crowded = Array.from({ length: 30 }, (_, i) => ({ key: `m${i}`, title: `Idea ${i}`, state: 'untouched' as const, requires: ['n1'] }));
    expect(minimapData('n1', [...MINIMAP_FIXTURE_MAP, ...crowded]).after).toHaveLength(6);
  });

  it('helpers: positions snap to the scale and numbers read cleanly', () => {
    expect(snap(0.30000000000000004, { min: 0, max: 1, step: 0.1 })).toBe(0.3);
    expect(snap(99, { min: 0, max: 10, step: 1 })).toBe(10);
    expect(allPositions({ min: 0, max: 1, step: 0.25 })).toEqual([0, 0.25, 0.5, 0.75, 1]);
    // A step that does not divide the range: the last position is the last one a slider can reach.
    expect(allPositions({ min: 0, max: 10, step: 4 })).toEqual([0, 4, 8]);
    expect([plotXs({ min: 0, max: 20 }).length, plotXs({ min: 0, max: 20 })[0], plotXs({ min: 0.1, max: 0.7 }).at(-1)]).toEqual([61, 0, 0.7]);
    expect([formatNumber(1234.5), formatNumber(12.345), formatNumber(0.12345), formatNumber(-0.0001), formatNumber(100)]).toEqual(['1,235', '12.35', '0.123', '0', '100']);
  });
});

describe('widgets in a lesson', () => {
  const NODES = [
    { id: 'n1', title: 'What a percentage is', kind: 'concept', probe: 'What does percent mean?', practice: null },
    { id: 'n2', title: 'The percent sign', kind: 'fact', probe: 'What is the sign for percent?', practice: null },
  ];
  const PLAN = [
    { node_id: 'n1', sequencing: 'example_first', primary_format: 'text', ladder_start: null, feedback_condition: 'hint_ladder' },
    { node_id: 'n2', sequencing: 'example_first', primary_format: 'text', ladder_start: null, feedback_condition: 'hint_ladder' },
  ] as const;
  const lesson = (): LessonOutput => lessonOutput.parse(demoLesson({ skill: { title: 'Interactive explainers' }, lesson: { id: 'les1' }, nodes: NODES, teaching_plan: PLAN }));
  const context = (overrides: Partial<LessonCheckContext> = {}): LessonCheckContext => ({
    lessonKey: 'les1',
    nodes: [
      { key: 'n1', kind: 'concept', hasTemplate: false },
      { key: 'n2', kind: 'fact', hasTemplate: false },
    ],
    plan: [...PLAN],
    capabilities: currentCapabilities(),
    ...overrides,
  });
  const withWidget = (l: LessonOutput, name: WidgetName) => l.segments.find((s): s is SegmentOfKind<'resolve'> => s.kind === 'resolve' && s.widget?.widget === name)!;
  const found = (change: (l: LessonOutput) => void, ctx = context()): string => {
    const l = lesson();
    change(l);
    return checkLesson(l, ctx).join('\n');
  };

  it('the Demo lesson uses every widget and passes every check', () => {
    const l = lesson();
    const used = l.segments.flatMap((s) => (s.kind === 'resolve' && s.widget ? [s.widget.widget] : []));
    expect([...used].sort()).toEqual([...WIDGETS].sort());
    expect(checkLesson(l, context())).toEqual([]);
    expect(lessonToolResults(l, context()).widgets).toContain('every widget is from the catalog');
    // A skill that does not ask for them gets the plain sample lesson, with no widget anywhere.
    const plain = lessonOutput.parse(demoLesson({ skill: { title: 'Percentages' }, lesson: { id: 'les1' }, nodes: NODES, teaching_plan: PLAN }));
    expect(plain.segments.some((s) => s.kind === 'resolve' && s.widget)).toBe(false);
  });

  it('refuses a lesson whose widget is not in the catalog, or whose params fail the schema', () => {
    const raw = demoLesson({ skill: { title: 'Interactive explainers' }, lesson: { id: 'les1' }, nodes: NODES, teaching_plan: PLAN }) as any;
    const widgetSegment = () => structuredClone(raw).segments.find((s: any) => s.widget?.widget === 'parameter_slider');
    const parse = (change: (segment: any) => void) => {
      const copy = structuredClone(raw);
      change(copy.segments.find((s: any) => s.widget?.widget === 'parameter_slider'));
      return lessonOutput.safeParse(copy).success;
    };
    expect(widgetSegment()).toBeTruthy();
    expect(parse(() => {})).toBe(true);
    expect(parse((s) => (s.widget.widget = 'iframe'))).toBe(false);
    expect(parse((s) => (s.widget.params.html = '<b>x</b>'))).toBe(false);
    expect(parse((s) => (s.widget.params.sliders = []))).toBe(false);
    expect(parse((s) => (s.widget.params = 'not an object'))).toBe(false);
    expect(parse((s) => delete s.widget.prediction_gate)).toBe(false);
    expect(parse((s) => (s.widget.retrieval_prompts = ['only-one']))).toBe(false);
    // A widget can't be smuggled into `assets` or an exercise.
    expect(parse((s) => (s.assets = [s.widget]))).toBe(false);
    // A widget this installation no longer has is refused by the checks.
    expect(found(() => {}, context({ capabilities: { ...currentCapabilities(), widgets: ['contrast_toggle'] } }))).toContain('.widget.widget: "parameter_slider" is not in the widget catalog');
  });

  it('refuses a lesson whose widget breaks a sanity rule', () => {
    expect(found((l) => (withWidget(l, 'parameter_slider').widget as any).params.curves.forEach((c: any) => (c.expr = '1 / (x - 10)')))).toMatch(/segments\.s\d+\.widget\.params\.curves\.0\.expr: has no value at x=10/);
    expect(found((l) => ((withWidget(l, 'concept_minimap').widget as any).params.focus = 'n2'))).toMatch(/widget\.params\.focus: must be "n1"/);
    expect(found((l) => (withWidget(l, 'worked_example_stepper').widget!.text_alternative = 'The steps end like this: so 15% of 80 is 12.'))).toMatch(/widget\.text_alternative: gives away the result/);
    expect(found((l) => (withWidget(l, 'contrast_toggle').widget!.explain_prompt = '   '))).toMatch(/widget\.explain_prompt: must not be blank/);
  });

  it('holds a widget recall question to the rules of a protected check', () => {
    const recallOf = (l: LessonOutput, name: WidgetName, i = 0) => l.exercises.find((e) => e.id === withWidget(l, name).widget!.retrieval_prompts[i])!;
    expect(found((l) => (withWidget(l, 'state_stepper').widget!.retrieval_prompts[0] = 'nope'))).toMatch(/widget\.retrieval_prompts: there is no exercise "nope"/);
    expect(found((l) => (withWidget(l, 'state_stepper').widget!.retrieval_prompts[1] = withWidget(l, 'state_stepper').widget!.retrieval_prompts[0]!))).toMatch(/is listed twice/);
    expect(found((l) => (withWidget(l, 'state_stepper').widget!.retrieval_prompts[0] = withWidget(l, 'drag_to_order').widget!.retrieval_prompts[0]!))).toMatch(/is already used by segment/);
    expect(found((l) => (recallOf(l, 'state_stepper').node_id = 'n1'))).toMatch(/node_id: expected "n2"/);
    expect(found((l) => (recallOf(l, 'contrast_toggle').hints = [{ rung: 'H1', text_md: 'A hint.' }]))).toMatch(/hints: a widget's recall question has no hints/);
    expect(found((l) => (recallOf(l, 'contrast_toggle').rubric = []))).toMatch(/rubric: an open item needs a rubric/);
    expect(
      found((l) => {
        const e = recallOf(l, 'contrast_toggle') as any;
        Object.assign(e, { type: 'short_answer', answer: { canonical: 'recall' }, rubric: [] });
      }),
    ).toMatch(/type: a widget's recall question must be free_recall, never a menu/);
    // A verify item of the node can't double as a widget's recall question.
    expect(
      found((l) => {
        const verify = l.segments.find((s) => s.kind === 'verify' && s.node_id === 'n1') as SegmentOfKind<'verify'>;
        withWidget(l, 'contrast_toggle').widget!.retrieval_prompts[0] = verify.exercise_ids[0]!;
      }),
    ).toMatch(/is already used by segment/);
  });

  it('makes each widget a step of its own, followed at once by its recall questions as protected checks', () => {
    const l = lesson();
    const steps = buildSteps(l);
    for (const s of l.segments) {
      if (s.kind !== 'resolve' || !s.widget) continue;
      const at = steps.findIndex((x) => x.id === `${s.id}.widget`);
      expect(steps.slice(at - 1, at + 3).map((x) => [x.id, x.type])).toEqual([
        [s.id, 'explain'],
        [`${s.id}.widget`, 'widget'],
        [`${s.id}.${s.widget.retrieval_prompts[0]}`, 'verify'],
        [`${s.id}.${s.widget.retrieval_prompts[1]}`, 'verify'],
      ]);
    }
    // A lesson written before widgets existed has no such field, and plays exactly as before.
    const old = structuredClone(l);
    for (const s of old.segments) if (s.kind === 'resolve') delete s.widget;
    expect(buildSteps(old).some((x) => x.type === 'widget')).toBe(false);
  });

  it('keeps the widget, and the tutor, closed until the prediction is in; then predict, act, explain', () => {
    const ctx: SessionContext = { lesson: lesson(), nodes: [{ key: 'n1', title: 'Idea', kind: 'concept', template: null }, { key: 'n2', title: 'Term', kind: 'fact', template: null }], plan: [...PLAN], seed: 'seed' };
    const steps = buildSteps(ctx.lesson);
    const stepper = withWidget(ctx.lesson, 'worked_example_stepper');
    let progress: ProgressState = { ...initialProgress(), stepIndex: steps.findIndex((s) => s.id === `${stepper.id}.widget`) };
    const now = () => viewLesson(ctx, progress).steps.at(-1)! as Extract<ReturnType<typeof viewLesson>['steps'][number], { type: 'widget' }>;
    const send = (action: LessonAction) => {
      const result = act(ctx, progress, action, () => 'id');
      if (result.ok) progress = result.progress;
      return result.ok ? 'ok' : result.error;
    };

    expect(now()).toMatchObject({ type: 'widget', view: null, text_alternative: null, explain_prompt: null, assistance: 'after_grading' });
    expect(tutorAssistance(now())).toBe('after_grading');
    expect(send({ type: 'continue' })).toBe('Have a go first. A guess, or "I have no idea", is enough.');
    expect(send({ type: 'widget_input', input: { kind: 'guess', text: 'x' } })).toBe('Have a go at the question first. A guess is enough.');
    expect(send({ type: 'hint' })).toBe('That is not possible on this step.');
    expect(send({ type: 'commit', text: 'in parts' })).toBe('ok');

    expect(tutorAssistance(now())).toBe('open');
    expect(now()).toMatchObject({ ready: false, explain_prompt: null, canContinue: false });
    expect(send({ type: 'commit', text: 'too early' })).toBe('Finish what the activity asks first.');
    expect(send({ type: 'continue' })).toBe('Say what you noticed first, or say you are not sure.');
    expect(send({ type: 'widget_input', input: { kind: 'order', order: ['a'] } })).toBe('That does not fit this step-by-step example.');
    for (let i = 0; i < 3; i++) expect(send({ type: 'widget_input', input: { kind: 'guess', text: '' } })).toBe('ok');
    expect(now()).toMatchObject({ ready: true, explain_prompt: stepper.widget!.explain_prompt, canContinue: false });
    expect(send({ type: 'commit', text: 'because the parts add up' })).toBe('ok');
    expect(now()).toMatchObject({ explanation: 'because the parts add up', canContinue: true });
    expect(send({ type: 'continue' })).toBe('ok');
    // What comes next is the first recall question: protected until graded, like any verify item.
    const recall = viewLesson(ctx, progress).steps.at(-1)!;
    expect(recall).toMatchObject({ type: 'verify', phase: 'answer', assistance: 'after_grading', explanation_md: null, answer_md: null, exercise: { id: stepper.widget!.retrieval_prompts[0] } });
    // Answering it stores an attempt for that exercise; the confidence pick then asks for an encode grade.
    const answered = act(ctx, progress, { type: 'answer', response: { type: 'free_recall', text: 'ten percent, half of it, add' } }, () => 'attempt-1');
    if (!answered.ok) throw new Error(answered.error);
    expect(answered.attempt).toMatchObject({ attemptId: 'attempt-1', itemId: stepper.widget!.retrieval_prompts[0], nodeKey: 'n2', context: 'verify', hintsUsed: 0, told: false });
    const rated = act(ctx, answered.progress, { type: 'confidence', value: 90 }, () => 'unused');
    if (!rated.ok) throw new Error(rated.error);
    expect(rated.grade).toEqual({ stepId: `${stepper.id}.${stepper.widget!.retrieval_prompts[0]}`, attemptId: 'attempt-1', kind: 'encode' });
  });

  it('requires a widget for an interactive explanation', () => {
    expect(found((l) => (withWidget(l, 'contrast_toggle').widget = null))).toMatch(/the interactive format needs a widget/);
    expect(
      found((l) => {
        const first = l.segments.find((s): s is SegmentOfKind<'resolve'> => s.kind === 'resolve' && s.node_id === 'n1')!;
        first.alt_explanations[0]!.format = 'interactive';
      }),
    ).toMatch(/the interactive format needs a widget/);
    // A widget may sit beside a text explanation too; the format need not be `interactive`.
    expect(found((l) => (withWidget(l, 'contrast_toggle').format = 'text'))).toBe('');
  });
});
