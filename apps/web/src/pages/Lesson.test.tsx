import { afterAll, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { StepView } from '@pace/core';
import { newWidgetState, publicWidget, WIDGET_FIXTURES } from '@pace/core/widgets';
import { ExplainStep } from './Lesson';

vi.hoisted(() => { vi.stubGlobal('localStorage', { getItem: () => null }); });
afterAll(() => vi.unstubAllGlobals());

const explanation = (): Extract<StepView, { type: 'explain' }> => ({
  id: 's4', nodeKey: 'n1', nodeTitle: 'Percentages', current: true, assistance: 'open',
  type: 'explain', format: 'interactive', content_md: 'Try another approach.', assets: [], memory_hook_md: null, showing: 1, alternatives: 1,
  widget: { view: publicWidget(WIDGET_FIXTURES.worked_example_stepper, newWidgetState(), 'ui-test'), text_alternative: 'Follow a percentage calculation in three small steps.' },
});

describe('an alternative widget in the lesson player', () => {
  it('renders the shared widget with keyboard controls, a text fallback, and an enabled Continue while unfinished', () => {
    const markup = renderToStaticMarkup(<ExplainStep step={explanation()} act={vi.fn()} busy={false} />);
    expect(markup).toContain('data-widget="worked_example_stepper"');
    expect(markup).toContain('<label for=');
    expect(markup).toContain('<textarea');
    expect(markup).toContain('<summary');
    expect(markup).toContain('Follow a percentage calculation in three small steps.');
    const continueButton = markup.match(/<button[^>]*data-testid="continue"[^>]*>/)?.[0];
    expect(continueButton).toBeDefined();
    expect(continueButton).not.toMatch(/\sdisabled(?:=|\s|>)/);
    expect(markup).not.toContain(WIDGET_FIXTURES.worked_example_stepper.params.result_md);
    expect(markup).not.toContain(WIDGET_FIXTURES.worked_example_stepper.prediction_gate);
    expect(markup).not.toContain(WIDGET_FIXTURES.worked_example_stepper.explain_prompt);
  });

  it('keeps old text explanations free of widget markup and disables sending on a completed step', () => {
    const plain = explanation();
    delete plain.widget;
    plain.format = 'text';
    const markup = renderToStaticMarkup(<ExplainStep step={plain} act={vi.fn()} busy={false} />);
    expect(markup).not.toContain('data-widget=');
    const completed = { ...explanation(), current: false };
    const frozen = renderToStaticMarkup(<ExplainStep step={completed} act={vi.fn()} busy={false} />);
    expect(frozen).not.toContain('data-testid="widget-show-step"');
    expect(frozen).not.toContain('data-testid="continue"');
  });
});
