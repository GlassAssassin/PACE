// The widget catalog's shapes (DECISIONS §2.11; spec/08 §8.3). A model only ever writes these JSON
// `params`; the app validates them and draws the widget with its own components. No model-written
// HTML, CSS or code is ever part of a widget, so every params object is strict: an unknown field
// (an `html`, a `script`, an `onclick`) fails the schema instead of being carried along.
import { z } from 'zod';
import { itemKey, nodeKeyRef } from '../content/exercise';

const line = (max: number) => z.string().min(1).max(max);
const text = (max: number) => z.string().max(max);
/** A finite number in a range a chart can draw. Zod already refuses NaN and Infinity. */
const num = z.number().min(-1e9).max(1e9);
const step = z.number().positive().max(1e9);
/** A name an expression may read: lower-case, so it can never collide with anything inherited. */
export const widgetVarName = z.string().regex(/^[a-z][a-z0-9_]{0,15}$/);
/** An expression in the app's own expression language (`capabilities.expression_language`). */
const expr = z.string().min(1).max(200);

const control = { name: widgetVarName, label: line(60), min: num, max: num, step, initial: num };
const axis = z.strictObject({ label: line(60), min: num, max: num, unit: text(12) });

/** 1–3 sliders; a plot responds. Each curve is y as a function of `x` and the sliders. */
export const parameterSliderParams = z.strictObject({
  sliders: z.array(z.strictObject({ ...control, unit: text(12) })).min(1).max(3),
  x: axis,
  y: axis,
  curves: z.array(z.strictObject({ label: line(60), expr })).min(1).max(3),
  /** Single numbers worked out from the sliders, shown beside the plot. */
  readouts: z.array(z.strictObject({ label: line(60), expr, unit: text(12) })).max(4),
});

/** 2–5 dimensions; one whole outcome (a named case, plus its measures) changes as they move. */
export const featureNavigatorParams = z.strictObject({
  dimensions: z.array(z.strictObject({ ...control, low_label: text(40), high_label: text(40) })).min(2).max(5),
  outputs: z.array(z.strictObject({ label: line(60), expr, min: num, max: num, unit: text(12) })).min(1).max(4),
  /** The first outcome whose `when` holds is shown. The last one has `when: null` and catches the rest. */
  outcomes: z.array(z.strictObject({ when: expr.nullable(), label: line(80), description_md: line(600) })).min(2).max(8),
});

/** The learner sets a value for each point that is not given, commits, then sees the real values. */
export const predictRevealPlotParams = z.strictObject({
  x_label: line(60),
  y: z.strictObject({ label: line(60), min: num, max: num, step, unit: text(12) }),
  points: z.array(z.strictObject({ label: line(40), value: num, given: z.boolean() })).min(3).max(12),
  reveal_md: line(800),
});

/** Items written in their correct order. The app shuffles them; the learner rebuilds the order. */
export const dragToOrderParams = z.strictObject({
  instruction: line(200),
  items: z.array(z.strictObject({ id: itemKey, text: line(200), why: text(300) })).min(3).max(8),
});

/** One dimension with two settings. Each row says how one aspect looks under each. */
export const contrastToggleParams = z.strictObject({
  dimension: line(80),
  a_label: line(60),
  b_label: line(60),
  rows: z.array(z.strictObject({ aspect: line(80), a_md: line(400), b_md: line(400) })).min(2).max(8),
});

/** A solution shown one step at a time; before each step the learner says what they think comes next. */
export const workedExampleStepperParams = z.strictObject({
  stem_md: line(1500),
  steps: z.array(z.strictObject({ id: itemKey, ask: line(300), step_md: line(1500), why_md: text(800) })).min(2).max(10),
  result_md: line(800),
});

/** A small process traced step by step: the same named values, one row per step. */
export const stateStepperParams = z.strictObject({
  columns: z.array(line(40)).min(1).max(6),
  steps: z.array(z.strictObject({ label: line(120), values: z.array(text(60)).min(1).max(6), note_md: text(600) })).min(2).max(24),
});

/** Where one concept of this lesson sits. The app fills in its neighbors and how well each is known. */
export const conceptMinimapParams = z.strictObject({
  focus: nodeKeyRef,
  note_md: text(400),
});

export const WIDGET_PARAMS = {
  parameter_slider: parameterSliderParams,
  feature_navigator: featureNavigatorParams,
  predict_reveal_plot: predictRevealPlotParams,
  drag_to_order: dragToOrderParams,
  contrast_toggle: contrastToggleParams,
  worked_example_stepper: workedExampleStepperParams,
  state_stepper: stateStepperParams,
  concept_minimap: conceptMinimapParams,
} as const;

/** What a planned widget carries besides its params (the plugin's Explorable Contract). */
const contract = {
  kind: z.literal('widget'),
  /** Asked, and answered, before anything of the widget is shown. */
  prediction_gate: line(600),
  /** Asked after the learner has used the widget. */
  explain_prompt: line(600),
  /**
   * The ids of this widget's recall questions: `free_recall` exercises in the lesson's `exercises`.
   * They are asked with the widget out of sight, graded like any check, and each one writes a receipt.
   */
  retrieval_prompts: z.array(itemKey).min(2).max(4),
  /** What the widget shows and how to use it, in words, without what the learner is asked to work out. */
  text_alternative: line(1200),
};

const widgetOf = <N extends keyof typeof WIDGET_PARAMS>(name: N) => z.object({ ...contract, widget: z.literal(name), params: WIDGET_PARAMS[name] });

/**
 * The asset kind `widget`: a catalog name and its JSON params. An unknown name fails here.
 * A lesson carries it in a resolve segment's `widget` field (see `lessons/schema.ts`).
 */
export const widgetAssetSchema = z.discriminatedUnion('widget', [
  widgetOf('parameter_slider'),
  widgetOf('feature_navigator'),
  widgetOf('predict_reveal_plot'),
  widgetOf('drag_to_order'),
  widgetOf('contrast_toggle'),
  widgetOf('worked_example_stepper'),
  widgetOf('state_stepper'),
  widgetOf('concept_minimap'),
]);
export type WidgetAsset = z.infer<typeof widgetAssetSchema>;

/** Optional help has no lesson gate, explanation task or graded recall questions. */
const alternativeOf = <N extends keyof typeof WIDGET_PARAMS>(name: N) => widgetOf(name).omit({ prediction_gate: true, explain_prompt: true, retrieval_prompts: true }).extend({
  prediction_gate: z.null().optional(),
  explain_prompt: z.null().optional(),
  retrieval_prompts: z.array(itemKey).max(0).nullable().optional(),
});
export const alternativeWidgetSchema = z.discriminatedUnion('widget', [
  alternativeOf('parameter_slider'),
  alternativeOf('feature_navigator'),
  alternativeOf('predict_reveal_plot'),
  alternativeOf('drag_to_order'),
  alternativeOf('contrast_toggle'),
  alternativeOf('worked_example_stepper'),
  alternativeOf('state_stepper'),
  alternativeOf('concept_minimap'),
]);
export type AlternativeWidgetAsset = z.infer<typeof alternativeWidgetSchema>;
/** Both placements use the same params checks, input rules and public view. */
export type WidgetContent = WidgetAsset | AlternativeWidgetAsset;
export type WidgetContentOf<N extends WidgetName> = Extract<WidgetContent, { widget: N }>;
export type WidgetName = WidgetAsset['widget'];
export type WidgetAssetOf<N extends WidgetName> = Extract<WidgetAsset, { widget: N }>;
export type WidgetParams<N extends WidgetName> = WidgetAssetOf<N>['params'];

/** What a learner sends back from inside a widget. Sizes are capped like every other input. */
export const widgetInputSchema = z.discriminatedUnion('kind', [
  /** A guess at the next step of a worked example. May be empty: "show me" is allowed. */
  z.object({ kind: z.literal('guess'), text: z.string().max(600) }),
  /** One value for each point of a plot that was not given, in order. */
  z.object({ kind: z.literal('values'), values: z.array(num).min(1).max(12) }),
  /** The item ids in the order the learner put them. */
  z.object({ kind: z.literal('order'), order: z.array(itemKey).min(1).max(8) }),
]);
export type WidgetInput = z.infer<typeof widgetInputSchema>;
