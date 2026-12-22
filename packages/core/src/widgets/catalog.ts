// The catalog a lesson builder is given (prompt 08, `widget_catalog`): each widget's name, what it
// is for, what the learner does with it, the JSON shape of its params and one valid example.
// The builder can only pick a name from here and fill in params; it never writes the widget itself.
import { z } from 'zod';
import { WIDGET_FIXTURES } from './fixtures';
import { WIDGET_PARAMS, type WidgetName } from './schema';

export interface WidgetCatalogEntry {
  name: WidgetName;
  use_for: string;
  learner_does: string;
  /** Rules the app checks in code; params that break one are refused. */
  rules: string[];
  /** JSON Schema of `params`. Unknown fields are refused. */
  params_schema: unknown;
  /** A complete `params` object that passes every check. */
  example_params: unknown;
}

const EXPRESSIONS = 'Expressions use `capabilities.expression_language` and may read only the names listed for them.';

const ABOUT: Record<WidgetName, Pick<WidgetCatalogEntry, 'use_for' | 'learner_does' | 'rules'>> = {
  parameter_slider: {
    use_for: 'A cause and its visible effect.',
    learner_does: 'Drags 1 to 3 sliders and watches the curves of a plot respond.',
    rules: [
      `${EXPRESSIONS} A curve's \`expr\` gives y from \`x\` and the slider names; a readout's \`expr\` reads the slider names only.`,
      'Slider names are lower-case and may not be `x`, `pi`, `e` or a function name. `initial` is `min` plus a whole number of steps, and there are at most 200 steps.',
      'The app evaluates every curve and readout at every setting the sliders can reach, so together the sliders may have at most 5,000 settings (their position counts multiplied together).',
      'Every curve has a value at every x for every setting, and with the sliders at `initial` at least half of it lies inside the y range.',
      'Every slider must visibly change a curve or a readout.',
    ],
  },
  feature_navigator: {
    use_for: 'A concept defined by several features or dimensions at once.',
    learner_does: 'Moves 2 to 5 dimension sliders and watches one whole outcome change: a named case and its measures.',
    rules: [
      `${EXPRESSIONS} Outputs and \`when\` conditions read the dimension names.`,
      'The app evaluates every output and condition at every setting the dimensions can reach, so together they may have at most 5,000 settings (their position counts multiplied together).',
      'Each output stays between its `min` and `max` for every setting.',
      'The first outcome whose `when` is true is shown. The last outcome has `when: null` and catches everything else; no other outcome may.',
      'Every outcome must be reachable, and every dimension must change an output or the outcome.',
    ],
  },
  predict_reveal_plot: {
    use_for: 'Checking an intuition about a trend or a set of values.',
    learner_does: 'Sets their own value for each missing point, locks the guess in, then sees the real values beside it.',
    rules: [
      'Points with `given: true` are shown from the start. 1 to 6 points have `given: false`; their values are kept back until the learner commits.',
      'Every value lies on the y scale.',
      '`prediction_gate` and `text_alternative` must not state a value the learner is asked to predict.',
    ],
  },
  drag_to_order: {
    use_for: 'A sequence: a causal chain, the steps of a process, the order of a derivation.',
    learner_does: 'Puts shuffled items in order by dragging, or with move-up and move-down buttons, then has the order checked.',
    rules: [
      'Write `items` in their correct order; the app shuffles them. Each `why` says why the item belongs where it does and is shown only after a check.',
      'Item ids and texts are all different.',
      '`prediction_gate` and `text_alternative` must not list the items in their correct order.',
    ],
  },
  contrast_toggle: {
    use_for: 'A contrast pair: what changes, and what stays the same, when one dimension flips.',
    learner_does: 'Flips one switch between two settings and reads which aspects change.',
    rules: ['The two settings have different names.', 'At least one row differs between `a_md` and `b_md`. A row that is the same under both is shown as staying the same.'],
  },
  worked_example_stepper: {
    use_for: 'A procedure shown as a demonstrated run, for a learner who is new to it.',
    learner_does: 'Steps through a solution; before each step they answer `ask`, a question about what comes next.',
    rules: [
      'A step\'s `ask` must not contain that step, any later step or the result. It may build on the steps before it, which are on show by then.',
      'Steps and the result are kept back until the learner reaches them; `prediction_gate` and `text_alternative` must not state them.',
    ],
  },
  state_stepper: {
    use_for: 'A system, an algorithm or a rule followed one step at a time.',
    learner_does: 'Steps forward and back through a trace and watches named values change.',
    rules: ['Every step has exactly one value per column.', 'Some value must change over the trace, and no step may repeat the one before it.'],
  },
  concept_minimap: {
    use_for: 'Orientation: where this concept sits among the ones around it.',
    learner_does: 'Sees the concept, what it builds on and what builds on it, each labeled with how well they know it.',
    rules: ['`focus` is the id of the node the segment teaches. The app supplies the neighbors and their states; never list them yourself.'],
  },
};

let cached: WidgetCatalogEntry[] | null = null;

/** The whole catalog, or just the named widgets. */
export function widgetCatalog(names?: readonly string[]): WidgetCatalogEntry[] {
  cached ??= (Object.keys(WIDGET_PARAMS) as WidgetName[]).map((name) => ({
    name,
    ...ABOUT[name],
    params_schema: z.toJSONSchema(WIDGET_PARAMS[name]),
    example_params: WIDGET_FIXTURES[name].params,
  }));
  return names ? cached.filter((entry) => names.includes(entry.name)) : cached;
}
