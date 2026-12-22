// One entry point for the whole catalog. Given the public view of a widget (what the server allows
// the browser to see of its JSON), it draws the matching component. There is no other way a
// widget reaches the page: no HTML, CSS or script written by a model is ever inserted.
import type { ReactNode } from 'react';
import type { WidgetInput, WidgetName, WidgetPublic } from '@pace/core/widgets';
import { ConceptMinimap } from './ConceptMinimap';
import { ContrastToggle } from './ContrastToggle';
import { DragToOrder } from './DragToOrder';
import { FeatureNavigator } from './FeatureNavigator';
import { ParameterSlider } from './ParameterSlider';
import { PredictRevealPlot } from './PredictRevealPlot';
import { StateStepper } from './StateStepper';
import { WorkedExampleStepper } from './WorkedExampleStepper';

/** What each widget is called on the page, and by a screen reader. */
export const WIDGET_TITLE: Record<WidgetName, string> = {
  parameter_slider: 'Move the sliders',
  feature_navigator: 'Change one thing at a time',
  predict_reveal_plot: 'Draw it first',
  drag_to_order: 'Put it in order',
  contrast_toggle: 'Flip the switch',
  worked_example_stepper: 'Step by step',
  state_stepper: 'Follow it through',
  concept_minimap: 'Where this sits',
};

interface Props {
  view: WidgetPublic;
  textAlternative: string;
  /** True when nothing may be sent: a request is on its way, or the step is no longer the current one. */
  disabled: boolean;
  onInput: (input: WidgetInput) => void;
}

function body({ view, disabled, onInput }: Props): ReactNode {
  switch (view.widget) {
    case 'parameter_slider':
      return <ParameterSlider view={view} />;
    case 'feature_navigator':
      return <FeatureNavigator view={view} />;
    case 'predict_reveal_plot':
      return <PredictRevealPlot view={view} disabled={disabled} onInput={onInput} />;
    case 'drag_to_order':
      return <DragToOrder view={view} disabled={disabled} onInput={onInput} />;
    case 'contrast_toggle':
      return <ContrastToggle view={view} />;
    case 'worked_example_stepper':
      return <WorkedExampleStepper view={view} disabled={disabled} onInput={onInput} />;
    case 'state_stepper':
      return <StateStepper view={view} />;
    case 'concept_minimap':
      return <ConceptMinimap view={view} />;
  }
}

export function WidgetView(props: Props) {
  const title = WIDGET_TITLE[props.view.widget];
  return (
    <section aria-label={title} data-testid="widget" data-widget={props.view.widget} className="space-y-4 rounded-3xl border border-line bg-panel p-4 sm:p-5">
      <p className="text-xs font-bold tracking-wider text-accent uppercase">{title}</p>
      {body(props)}
      <details className="text-sm">
        <summary className="inline-flex min-h-9 cursor-pointer items-center rounded-lg px-1 font-semibold text-muted hover:text-fg">Describe this in words</summary>
        <p className="mt-1.5 leading-relaxed" data-testid="widget-text-alternative">
          {props.textAlternative}
        </p>
      </details>
    </section>
  );
}
