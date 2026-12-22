// Sanity rules for a widget's params: what a schema can't say. A widget that passes the schema can
// still be useless or misleading (a slider that changes nothing, a curve off the plot, an outcome
// nobody can reach), so each catalog entry has its own rules here. They run with the lesson's other
// code checks, and a lesson that fails any of them is never stored.
import { RESERVED_NAMES, variablesIn, MathError } from '../math/evaluator';
import type { WidgetContent, WidgetContentOf } from './schema';
import { allPositions, combinations, compileExpr, outcomeIndex, plainText as plain, plotXs, positions, snap, valueOf, type Compiled } from './view';

const MAX_POSITIONS = 201;
/**
 * How many settings a widget's controls may have between them (the product of their positions).
 * Every one is evaluated here, so a formula can't fail at a setting nobody looked at; more than this
 * is refused rather than sampled.
 */
export const MAX_SETTINGS = 5000;
const duplicates = (items: string[]): string[] => [...new Set(items.filter((x, i) => items.indexOf(x) !== i))];
const close = (a: number, b: number, scale = 1): boolean => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(scale));

interface Control {
  name: string;
  label: string;
  min: number;
  max: number;
  step: number;
  initial: number;
}

function checkControls(at: string, controls: Control[], reserved: string[], issues: string[]): void {
  for (const d of duplicates(controls.map((c) => c.name))) issues.push(`${at}: the name "${d}" is used twice`);
  for (const d of duplicates(controls.map((c) => plain(c.label)))) issues.push(`${at}: the label "${d}" is used twice`);
  controls.forEach((c, i) => {
    const where = `${at}.${i}`;
    if (reserved.includes(c.name)) issues.push(`${where}.name: "${c.name}" is a reserved name; pick another`);
    if (c.min >= c.max) {
      issues.push(`${where}: min must be below max`);
      return;
    }
    if (c.step > c.max - c.min) issues.push(`${where}.step: larger than the whole range`);
    else if (positions(c) > MAX_POSITIONS) issues.push(`${where}.step: too fine; at most ${MAX_POSITIONS - 1} steps from min to max`);
    if (c.initial < c.min || c.initial > c.max) issues.push(`${where}.initial: must lie between min and max`);
    else if (!close(snap(c.initial, c), c.initial, c.max - c.min)) issues.push(`${where}.initial: must be min plus a whole number of steps`);
  });
}

/** Compiles an expression that may read only the given names. Problems are reported; null means unusable. */
function compileWith(where: string, source: string, allowed: string[], issues: string[]): Compiled | null {
  let used: string[];
  try {
    used = variablesIn(source);
  } catch (e) {
    issues.push(`${where}: not an expression the app can evaluate (${e instanceof MathError ? e.message : 'unreadable'})`);
    return null;
  }
  const unknown = used.filter((name) => !allowed.includes(name) && !['pi', 'e'].includes(name.toLowerCase()));
  if (unknown.length > 0) {
    issues.push(`${where}: reads ${unknown.map((u) => `"${u}"`).join(', ')}, but may only read ${allowed.join(', ')}`);
    return null;
  }
  return compileExpr(source);
}

const settings = (controls: Control[], values: number[]): Record<string, number> => Object.fromEntries(controls.map((c, i) => [c.name, values[i]!]));

/** Every setting the controls can be in between them, or null (with the problem reported) when there are too many to check. */
function everySetting(at: string, controls: Control[], issues: string[]): number[][] | null {
  const count = controls.reduce((n, c) => n * positions(c), 1);
  if (count > MAX_SETTINGS) {
    issues.push(`${at}: ${count.toLocaleString('en-US')} settings in all (each control's positions multiplied together); every one is checked, and at most ${MAX_SETTINGS.toLocaleString('en-US')} can be, so use fewer or coarser controls`);
    return null;
  }
  return combinations(controls.map(allPositions));
}

/**
 * Which controls change what is shown. Two settings that differ in one control only: if what is
 * shown differs, that control matters. Stops as soon as every control is known to.
 */
function controlsThatMatter(controls: Control[], all: number[][], signature: (values: number[]) => string): boolean[] {
  const matters = controls.map(() => false);
  const seen: Map<string, string>[] = controls.map(() => new Map());
  for (const values of all) {
    if (matters.every(Boolean)) break;
    const shown = signature(values);
    controls.forEach((_, d) => {
      if (matters[d]) return;
      const others = values.filter((_, k) => k !== d).join(',');
      const before = seen[d]!.get(others);
      if (before === undefined) seen[d]!.set(others, shown);
      else if (before !== shown) matters[d] = true;
    });
  }
  return matters;
}
const describe = (vars: Record<string, number>): string => Object.entries(vars).map(([k, v]) => `${k}=${v}`).join(', ');

function checkParameterSlider(a: WidgetContentOf<'parameter_slider'>, issues: string[]): void {
  const p = a.params;
  checkControls('params.sliders', p.sliders, [...RESERVED_NAMES, 'x', 'pi', 'e'], issues);
  if (p.x.min >= p.x.max) issues.push('params.x: min must be below max');
  if (p.y.min >= p.y.max) issues.push('params.y: min must be below max');
  for (const d of duplicates(p.curves.map((c) => plain(c.label)))) issues.push(`params.curves: the label "${d}" is used twice`);
  if (issues.length > 0) return;

  const names = p.sliders.map((s) => s.name);
  const curves = p.curves.map((c, i) => compileWith(`params.curves.${i}.expr`, c.expr, [...names, 'x'], issues));
  const readouts = p.readouts.map((r, i) => compileWith(`params.readouts.${i}.expr`, r.expr, names, issues));
  if (issues.length > 0) return;

  const all = everySetting('params.sliders', p.sliders, issues);
  if (!all) return;
  // The same x values the plot is drawn through, at every setting the sliders can reach.
  const xs = plotXs(p.x);
  const combos = all.map((values) => settings(p.sliders, values));
  const initial = settings(p.sliders, p.sliders.map((s) => s.initial));

  // Every curve and readout has a value wherever the learner can take the sliders.
  curves.forEach((fn, i) => {
    for (const vars of combos) {
      const gap = xs.find((x) => valueOf(fn, { ...vars, x }) === null);
      if (gap !== undefined) {
        issues.push(`params.curves.${i}.expr: has no value at x=${Number(gap.toPrecision(4))} with ${describe(vars)}`);
        return;
      }
    }
    const inside = xs.filter((x) => {
      const y = valueOf(fn, { ...initial, x })!;
      return y >= p.y.min && y <= p.y.max;
    }).length;
    if (inside < xs.length / 2) issues.push(`params.curves.${i}: with the sliders at their starting values, most of this curve is off the plot; widen params.y or change the curve`);
  });
  readouts.forEach((fn, i) => {
    const gap = combos.find((vars) => valueOf(fn, vars) === null);
    if (gap) issues.push(`params.readouts.${i}.expr: has no value with ${describe(gap)}`);
  });
  if (issues.length > 0) return;

  // No decoration: a slider that changes nothing the learner can see, wherever it is put, has no place here.
  const picture = (values: number[]): string => {
    const vars = settings(p.sliders, values);
    return [...curves.flatMap((fn) => xs.map((x) => valueOf(fn, { ...vars, x })!)), ...readouts.map((fn) => valueOf(fn, vars)!)].map((v) => v.toPrecision(9)).join(',');
  };
  controlsThatMatter(p.sliders, all, picture).forEach((matters, i) => {
    if (!matters) issues.push(`params.sliders.${i}: moving "${p.sliders[i]!.label}" changes nothing on the plot or the readouts`);
  });
}

function checkFeatureNavigator(a: WidgetContentOf<'feature_navigator'>, issues: string[]): void {
  const p = a.params;
  checkControls('params.dimensions', p.dimensions, [...RESERVED_NAMES, 'pi', 'e'], issues);
  p.outputs.forEach((o, i) => o.min >= o.max && issues.push(`params.outputs.${i}: min must be below max`));
  for (const d of duplicates(p.outputs.map((o) => plain(o.label)))) issues.push(`params.outputs: the label "${d}" is used twice`);
  for (const d of duplicates(p.outcomes.map((o) => plain(o.label)))) issues.push(`params.outcomes: the label "${d}" is used twice`);
  p.outcomes.forEach((o, i) => {
    const last = i === p.outcomes.length - 1;
    if (last && o.when !== null) issues.push(`params.outcomes.${i}.when: the last outcome must have "when": null, so there is always something to show`);
    if (!last && o.when === null) issues.push(`params.outcomes.${i}.when: only the last outcome may have "when": null`);
  });
  if (issues.length > 0) return;

  const names = p.dimensions.map((d) => d.name);
  const outputs = p.outputs.map((o, i) => compileWith(`params.outputs.${i}.expr`, o.expr, names, issues));
  const whens = p.outcomes.map((o) => o.when);
  const conditions = p.outcomes.map((o, i) => (o.when === null ? null : compileWith(`params.outcomes.${i}.when`, o.when, names, issues)));
  if (issues.length > 0) return;

  const combos = everySetting('params.dimensions', p.dimensions, issues);
  if (!combos) return;
  const reached = new Set<number>();
  const shown = new Map<number[], string>();
  for (const values of combos) {
    const vars = settings(p.dimensions, values);
    const row: number[] = [];
    for (const [i, fn] of outputs.entries()) {
      const v = valueOf(fn, vars);
      const o = p.outputs[i]!;
      if (v === null) return void issues.push(`params.outputs.${i}.expr: has no value with ${describe(vars)}`);
      if (v < o.min - 1e-9 || v > o.max + 1e-9) return void issues.push(`params.outputs.${i}: reaches ${Number(v.toPrecision(6))} with ${describe(vars)}, outside its min and max`);
      row.push(v);
    }
    const unreadable = conditions.findIndex((fn, i) => whens[i] !== null && valueOf(fn, vars) === null);
    if (unreadable !== -1) return void issues.push(`params.outcomes.${unreadable}.when: has no value with ${describe(vars)}`);
    const outcome = outcomeIndex(conditions, whens, vars);
    reached.add(outcome);
    shown.set(values, `${outcome}|${row.map((v) => v.toPrecision(9)).join(',')}`);
  }
  const matters = controlsThatMatter(p.dimensions, combos, (values) => shown.get(values)!);
  p.outcomes.forEach((o, i) => !reached.has(i) && issues.push(`params.outcomes.${i}: "${o.label}" can never be reached with these dimensions`));
  p.dimensions.forEach((d, i) => !matters[i] && issues.push(`params.dimensions.${i}: moving "${d.label}" changes nothing that is shown`));
}

function checkPredictRevealPlot(a: WidgetContentOf<'predict_reveal_plot'>, issues: string[]): void {
  const { y, points } = a.params;
  if (y.min >= y.max) return void issues.push('params.y: min must be below max');
  if (y.step > y.max - y.min) issues.push('params.y.step: larger than the whole scale');
  else if (positions(y) > 2 * MAX_POSITIONS) issues.push(`params.y.step: too fine; at most ${2 * MAX_POSITIONS - 2} steps from min to max`);
  for (const d of duplicates(points.map((p) => plain(p.label)))) issues.push(`params.points: the label "${d}" is used twice`);
  points.forEach((p, i) => (p.value < y.min || p.value > y.max) && issues.push(`params.points.${i}.value: ${p.value} is off the scale (${y.min} to ${y.max})`));
  const hidden = points.filter((p) => !p.given).length;
  if (hidden === 0) issues.push('params.points: at least one point must have "given": false, for the learner to predict');
  if (hidden > 6) issues.push('params.points: at most 6 points may be left for the learner to predict');
}

function checkDragToOrder(a: WidgetContentOf<'drag_to_order'>, issues: string[]): void {
  for (const d of duplicates(a.params.items.map((i) => i.id))) issues.push(`params.items: the id "${d}" is used twice`);
  for (const d of duplicates(a.params.items.map((i) => plain(i.text)))) issues.push(`params.items: two items read the same ("${d.slice(0, 40)}"), so their order can't be told apart`);
}

function checkContrastToggle(a: WidgetContentOf<'contrast_toggle'>, issues: string[]): void {
  const p = a.params;
  if (plain(p.a_label) === plain(p.b_label)) issues.push('params.b_label: the two settings need different names');
  for (const d of duplicates(p.rows.map((r) => plain(r.aspect)))) issues.push(`params.rows: the aspect "${d}" is listed twice`);
  if (p.rows.every((r) => plain(r.a_md) === plain(r.b_md))) issues.push('params.rows: nothing changes between the two settings; at least one row must differ');
}

function checkWorkedExampleStepper(a: WidgetContentOf<'worked_example_stepper'>, issues: string[]): void {
  const { steps } = a.params;
  for (const d of duplicates(steps.map((s) => s.id))) issues.push(`params.steps: the id "${d}" is used twice`);
  // A question is shown while its own step, every later step and the result are still hidden, so it may state none of them.
  steps.forEach((s, i) => {
    const ask = plain(s.ask);
    const given = [...steps.slice(i).map((later) => ({ what: later.id === s.id ? 'the step it asks about' : `step "${later.id}", which comes later`, text: plain(later.step_md) })), { what: 'the result', text: plain(a.params.result_md) }];
    const leak = given.find((g) => g.text.length >= 8 && ask.includes(g.text));
    if (leak) issues.push(`params.steps.${i}.ask: the question contains ${leak.what}`);
  });
}

function checkStateStepper(a: WidgetContentOf<'state_stepper'>, issues: string[]): void {
  const { columns, steps } = a.params;
  for (const d of duplicates(columns.map(plain))) issues.push(`params.columns: "${d}" is listed twice`);
  steps.forEach((s, i) => {
    if (s.values.length !== columns.length) issues.push(`params.steps.${i}.values: needs ${columns.length} value(s), one per column, found ${s.values.length}`);
    const before = steps[i - 1];
    if (before && before.label === s.label && before.values.join('\u0000') === s.values.join('\u0000')) issues.push(`params.steps.${i}: identical to the step before it`);
  });
  if (steps.every((s) => s.values.join('\u0000') === steps[0]!.values.join('\u0000'))) issues.push('params.steps: no value ever changes; a trace must show something changing');
}

/** The sanity rules for one widget's params. An empty list means the widget may be drawn. */
export function checkWidgetParams(asset: WidgetContent): string[] {
  const issues: string[] = [];
  switch (asset.widget) {
    case 'parameter_slider':
      checkParameterSlider(asset, issues);
      break;
    case 'feature_navigator':
      checkFeatureNavigator(asset, issues);
      break;
    case 'predict_reveal_plot':
      checkPredictRevealPlot(asset, issues);
      break;
    case 'drag_to_order':
      checkDragToOrder(asset, issues);
      break;
    case 'contrast_toggle':
      checkContrastToggle(asset, issues);
      break;
    case 'worked_example_stepper':
      checkWorkedExampleStepper(asset, issues);
      break;
    case 'state_stepper':
      checkStateStepper(asset, issues);
      break;
    case 'concept_minimap':
      break; // Its one rule needs the lesson: see `checkWidgetAsset`.
  }
  return issues.slice(0, 8);
}

/**
 * Does text shown before the learner has committed give away what the widget asks them to work out?
 * `leaks` is the lesson's own hint-leak scan, so both use one rule for "contains the answer".
 */
export function widgetGiveaway(asset: WidgetContent, shownEarly: string, leaks: (text: string, answer: string) => boolean): string | null {
  switch (asset.widget) {
    case 'predict_reveal_plot': {
      const given = new Set(asset.params.points.filter((p) => p.given).map((p) => p.value));
      // A value that is also one of the given points is on show anyway.
      const hidden = asset.params.points.find((p) => !p.given && !given.has(p.value) && leaks(shownEarly, String(p.value)));
      return hidden ? `the value to predict for "${hidden.label}" (${hidden.value})` : null;
    }
    case 'worked_example_stepper': {
      const step = asset.params.steps.find((s) => leaks(shownEarly, s.step_md));
      if (step) return `step "${step.id}"`;
      return leaks(shownEarly, asset.params.result_md) ? 'the result' : null;
    }
    case 'drag_to_order': {
      const text = plain(shownEarly);
      const at = asset.params.items.map((i) => text.indexOf(plain(i.text)));
      return at.every((p, i) => p !== -1 && (i === 0 || p > at[i - 1]!)) ? 'the items in their right order' : null;
    }
    default:
      return null;
  }
}

export interface WidgetCheckContext {
  /** The widget names this installation can draw (`capabilities.widgets`). */
  widgets: readonly string[];
  /** The node of the segment the widget sits in. */
  nodeKey: string;
  leaks: (text: string, answer: string) => boolean;
}

/** Everything code can say about one widget asset on its own: catalog, params, and its texts. */
export function checkWidgetAsset(at: string, asset: WidgetContent, c: WidgetCheckContext, issues: string[]): void {
  if (!c.widgets.includes(asset.widget)) {
    issues.push(`${at}.widget: "${asset.widget}" is not in the widget catalog`);
    return;
  }
  for (const problem of checkWidgetParams(asset)) issues.push(`${at}.${problem}`);
  if (asset.widget === 'concept_minimap' && asset.params.focus !== c.nodeKey) issues.push(`${at}.params.focus: must be "${c.nodeKey}", the concept this segment teaches`);
  for (const field of ['prediction_gate', 'explain_prompt', 'text_alternative'] as const) {
    if (asset[field] !== null && asset[field] !== undefined && !asset[field].trim()) issues.push(`${at}.${field}: must not be blank`);
  }
  for (const d of duplicates(asset.retrieval_prompts ?? [])) issues.push(`${at}.retrieval_prompts: "${d}" is listed twice`);
  for (const field of ['prediction_gate', 'text_alternative'] as const) {
    const text = asset[field];
    if (text === null || text === undefined) continue;
    const leak = widgetGiveaway(asset, text, c.leaks);
    if (leak) issues.push(`${at}.${field}: gives away ${leak}, which the learner is asked to work out first`);
  }
}
