// What a widget shows, and when (spec/08 §8.3, §8.5). Pure logic with no schema library, so the
// browser can use it too. Three widgets hold something the learner is asked to work out first: the
// real values of a plot, the right order of a list, the next step of a worked example. Those parts
// are left out of the view until the learner has committed, so they never reach the browser early.
import { compile, MathError } from '../math/evaluator';
import { createRng } from '../random';
import type { WidgetContent, WidgetContentOf, WidgetInput, WidgetParams } from './schema';

/** What the learner has done inside one widget. Stored with the lesson's progress. */
export interface WidgetState {
  /** Guesses at the next step of a worked example, one per step shown. */
  guesses: string[];
  /** The values the learner committed for a plot's hidden points. */
  values: number[] | null;
  /** Every order the learner asked to have checked, oldest first. */
  orders: string[][];
}
export const newWidgetState = (): WidgetState => ({ guesses: [], values: null, orders: [] });
/** An order is only kept this many times; later checks still work but replace the last one. */
const MAX_ORDERS = 20;

/** One concept on the minimap, as the app knows it now. */
export interface MinimapNode {
  key: string;
  title: string;
  state: 'untouched' | 'frontier' | 'learning' | 'mastered' | 'decaying' | 'retired';
  requires: string[];
}
export interface MinimapEntry {
  key: string;
  title: string;
  state: MinimapNode['state'];
}
export interface MinimapData {
  focus: MinimapEntry;
  /** What the focus builds on, and what builds on it. */
  before: MinimapEntry[];
  after: MinimapEntry[];
}
const MINIMAP_SIDE = 6;

export type WidgetPublic =
  | { widget: 'parameter_slider'; params: WidgetParams<'parameter_slider'> }
  | { widget: 'feature_navigator'; params: WidgetParams<'feature_navigator'> }
  | {
      widget: 'predict_reveal_plot';
      params: {
        x_label: string;
        y: WidgetParams<'predict_reveal_plot'>['y'];
        /** `value` is null for a point the learner has not predicted yet. */
        points: { label: string; value: number | null; given: boolean }[];
        reveal_md: string | null;
      };
      /** The learner's committed values for the hidden points, in order. */
      yours: number[] | null;
    }
  | {
      widget: 'drag_to_order';
      /** Items arrive shuffled; `why` is null until an order has been checked. */
      params: { instruction: string; items: { id: string; text: string; why: string | null }[] };
      /** The last order the learner had checked. */
      last: string[] | null;
      tries: number;
      /** The right order, once an order has been checked. */
      correct: string[] | null;
    }
  | { widget: 'contrast_toggle'; params: WidgetParams<'contrast_toggle'> }
  | {
      widget: 'worked_example_stepper';
      /** `ask` is null for a step whose turn has not come; `step_md` is null until the learner has guessed at it. */
      params: { stem_md: string; steps: { id: string; ask: string | null; step_md: string | null; why_md: string | null }[]; result_md: string | null };
      guesses: string[];
    }
  | { widget: 'state_stepper'; params: WidgetParams<'state_stepper'> }
  | { widget: 'concept_minimap'; params: { note_md: string }; map: MinimapData };
export type WidgetPublicOf<N extends WidgetPublic['widget']> = Extract<WidgetPublic, { widget: N }>;

/** Lower-case text with Markdown marks and extra spaces removed, for deciding whether two strings say the same thing. */
export const plainText = (text: string): string => text.toLowerCase().replace(/[*_`~$\\]/g, '').replace(/\s+/g, ' ').trim();

/** The parts of a widget the learner has not reached yet, for the filter on the tutor's replies. */
export function widgetWithheld(asset: WidgetContent, state: WidgetState): string[] {
  switch (asset.widget) {
    case 'worked_example_stepper':
      return state.guesses.length >= asset.params.steps.length ? [] : [...asset.params.steps.slice(state.guesses.length).map((s) => s.step_md), asset.params.result_md];
    case 'predict_reveal_plot':
      return state.values === null ? [asset.params.reveal_md] : [];
    case 'drag_to_order':
      return state.orders.length === 0 ? asset.params.items.map((i) => i.why).filter(Boolean) : [];
    default:
      return [];
  }
}

/** The same seed always gives the same order, and never the right one. */
export function shuffledOrder(ids: readonly string[], seed: string): string[] {
  const rng = createRng(seed);
  const out = [...ids];
  for (let i = out.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  // Handing over the items already in order would give the answer away.
  if (out.length > 1 && out.every((id, i) => id === ids[i])) out.push(out.shift()!);
  return out;
}

const entry = (n: MinimapNode): MinimapEntry => ({ key: n.key, title: n.title, state: n.state });

/** The focus concept with what it builds on and what builds on it, from the course map as it stands. */
export function minimapData(focus: string, map: readonly MinimapNode[]): MinimapData {
  const node = map.find((n) => n.key === focus) ?? { key: focus, title: focus, state: 'untouched' as const, requires: [] };
  return {
    focus: entry(node),
    before: node.requires.flatMap((key) => map.filter((n) => n.key === key)).slice(0, MINIMAP_SIDE).map(entry),
    after: map.filter((n) => n.requires.includes(focus)).slice(0, MINIMAP_SIDE).map(entry),
  };
}

const hiddenPoints = (asset: WidgetContentOf<'predict_reveal_plot'>): number => asset.params.points.filter((p) => !p.given).length;

/** Has the learner done the part of the widget that asks something of them? Free widgets always have. */
export function widgetReady(asset: WidgetContent, state: WidgetState): boolean {
  switch (asset.widget) {
    case 'predict_reveal_plot':
      return state.values !== null;
    case 'drag_to_order':
      return state.orders.length > 0;
    case 'worked_example_stepper':
      return state.guesses.length >= asset.params.steps.length;
    default:
      return true;
  }
}

/** What the browser may see of a widget now. Built field by field, so nothing hidden slips through. */
export function publicWidget(asset: WidgetContent, state: WidgetState, seed: string, map: readonly MinimapNode[] = []): WidgetPublic {
  switch (asset.widget) {
    case 'parameter_slider':
    case 'feature_navigator':
    case 'contrast_toggle':
    case 'state_stepper':
      return { widget: asset.widget, params: asset.params } as WidgetPublic;
    case 'predict_reveal_plot': {
      const shown = state.values !== null;
      return {
        widget: asset.widget,
        params: {
          x_label: asset.params.x_label,
          y: asset.params.y,
          points: asset.params.points.map((p) => ({ label: p.label, given: p.given, value: p.given || shown ? p.value : null })),
          reveal_md: shown ? asset.params.reveal_md : null,
        },
        yours: state.values,
      };
    }
    case 'drag_to_order': {
      const ids = asset.params.items.map((i) => i.id);
      const checked = state.orders.length > 0;
      const byId = new Map(asset.params.items.map((i) => [i.id, i]));
      return {
        widget: asset.widget,
        params: {
          instruction: asset.params.instruction,
          items: shuffledOrder(ids, seed).map((id) => ({ id, text: byId.get(id)!.text, why: checked ? byId.get(id)!.why : null })),
        },
        last: state.orders.at(-1) ?? null,
        tries: state.orders.length,
        correct: checked ? ids : null,
      };
    }
    case 'worked_example_stepper': {
      const revealed = Math.min(state.guesses.length, asset.params.steps.length);
      return {
        widget: asset.widget,
        params: {
          stem_md: asset.params.stem_md,
          // A question is sent when its turn comes, not before: a later one may build on an earlier step.
          steps: asset.params.steps.map((s, i) => ({ id: s.id, ask: i <= revealed ? s.ask : null, step_md: i < revealed ? s.step_md : null, why_md: i < revealed ? s.why_md : null })),
          result_md: revealed >= asset.params.steps.length ? asset.params.result_md : null,
        },
        guesses: state.guesses.slice(0, revealed),
      };
    }
    case 'concept_minimap':
      return { widget: asset.widget, params: { note_md: asset.params.note_md }, map: minimapData(asset.params.focus, map) };
  }
}

export type WidgetInputResult = { ok: true; state: WidgetState } | { ok: false; error: string };
const refuse = (error: string): WidgetInputResult => ({ ok: false, error });

/** Applies what the learner did inside a widget. Anything that does not fit the widget is refused. */
export function applyWidgetInput(asset: WidgetContent, state: WidgetState, input: WidgetInput): WidgetInputResult {
  switch (asset.widget) {
    case 'worked_example_stepper': {
      if (input.kind !== 'guess') return refuse('That does not fit this step-by-step example.');
      if (state.guesses.length >= asset.params.steps.length) return refuse('Every step is already shown.');
      return { ok: true, state: { ...state, guesses: [...state.guesses, input.text.trim().slice(0, 600)] } };
    }
    case 'predict_reveal_plot': {
      if (input.kind !== 'values') return refuse('That does not fit this plot.');
      if (state.values !== null) return refuse('Your guess is already locked in.');
      const { min, max } = asset.params.y;
      if (input.values.length !== hiddenPoints(asset)) return refuse('Set a value for every point that is missing.');
      if (input.values.some((v) => !Number.isFinite(v) || v < min || v > max)) return refuse('Each value must be on the scale shown.');
      return { ok: true, state: { ...state, values: [...input.values] } };
    }
    case 'drag_to_order': {
      if (input.kind !== 'order') return refuse('That does not fit this list.');
      const ids = asset.params.items.map((i) => i.id);
      if (input.order.length !== ids.length || [...input.order].sort().join('\u0000') !== [...ids].sort().join('\u0000')) {
        return refuse('Put every item in the list exactly once.');
      }
      return { ok: true, state: { ...state, orders: [...state.orders.slice(-(MAX_ORDERS - 1)), [...input.order]] } };
    }
    default:
      return refuse('There is nothing to send for this one. Try it, then say what you noticed.');
  }
}

// ---- Expressions (parameter_slider, feature_navigator) ----

export type Compiled = (vars: Record<string, number>) => number;

/** Parses an expression once, or returns null when it is not one the evaluator accepts. */
export function compileExpr(source: string): Compiled | null {
  try {
    return compile(source);
  } catch (e) {
    if (e instanceof MathError) return null;
    throw e;
  }
}

/** The value of a compiled expression, or null where it has none (a division by zero, say). */
export function valueOf(fn: Compiled | null, vars: Record<string, number>): number | null {
  if (!fn) return null;
  try {
    return fn(vars);
  } catch (e) {
    if (e instanceof MathError) return null;
    throw e;
  }
}

interface Range {
  min: number;
  max: number;
  step: number;
}

/** How many positions a control has, counting both ends. */
export const positions = (r: Range): number => Math.floor((r.max - r.min) / r.step + 1e-9) + 1;

/** The nearest position on a control's scale. */
export function snap(value: number, r: Range): number {
  const clamped = Math.min(r.max, Math.max(r.min, value));
  const snapped = r.min + Math.round((clamped - r.min) / r.step) * r.step;
  // Tidy the float noise that steps like 0.1 leave behind.
  return Number(Math.min(r.max, snapped).toPrecision(12));
}

/** Every position a learner can put a control in, from its lowest to its highest. */
export function allPositions(r: Range): number[] {
  return Array.from({ length: positions(r) }, (_, i) => snap(r.min + i * r.step, r));
}

/** How many points a plotted curve is drawn through, less one. */
export const PLOT_SAMPLES = 60;
/** The x values a curve is worked out at. The checks use the same ones, so what is drawn is what was checked. */
export function plotXs(x: { min: number; max: number }): number[] {
  return Array.from({ length: PLOT_SAMPLES + 1 }, (_, i) => (i === PLOT_SAMPLES ? x.max : x.min + ((x.max - x.min) * i) / PLOT_SAMPLES));
}

/** Every combination of the given values, one list per control. */
export function combinations(lists: number[][]): number[][] {
  return lists.reduce<number[][]>((acc, list) => acc.flatMap((head) => list.map((v) => [...head, v])), [[]]);
}

/** A number as a learner reads it: no float noise, no needless decimals. */
export function formatNumber(value: number): string {
  const abs = Math.abs(value);
  const places = abs >= 1000 ? 0 : abs >= 100 ? 1 : abs >= 1 ? 2 : 3;
  const rounded = Number(value.toFixed(places));
  return (Object.is(rounded, -0) ? 0 : rounded).toLocaleString('en-US', { maximumFractionDigits: places });
}

/** The first outcome whose condition holds; the last one is the fallback. */
export function outcomeIndex(conditions: (Compiled | null)[], whens: (string | null)[], vars: Record<string, number>): number {
  for (let i = 0; i < whens.length; i++) {
    if (whens[i] === null) return i;
    const v = valueOf(conditions[i] ?? null, vars);
    if (v !== null && v !== 0) return i;
  }
  return whens.length - 1;
}
