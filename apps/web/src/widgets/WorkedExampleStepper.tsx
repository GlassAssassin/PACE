import { useId, useState } from 'react';
import type { WidgetInput, WidgetPublicOf } from '@pace/core/widgets';
import { SafeMarkdown } from '../render/Safe';
import { Button, Notice, Textarea } from '../ui';
import { StateLine } from './parts';

interface Props {
  view: WidgetPublicOf<'worked_example_stepper'>;
  disabled: boolean;
  onInput: (input: WidgetInput) => void;
}

/**
 * A solution shown one step at a time. Before each step the learner is asked what should come
 * next; the step itself is sent by the server only after they answer (an empty guess is allowed).
 */
export function WorkedExampleStepper({ view, disabled, onInput }: Props) {
  const { steps, stem_md, result_md } = view.params;
  const [guess, setGuess] = useState('');
  const fieldId = useId();
  const next = steps.findIndex((s) => s.step_md === null);
  const shown = next === -1 ? steps.length : next;

  return (
    <div className="space-y-4">
      <SafeMarkdown source={stem_md} />
      <ol className="space-y-2" data-testid="stepper-steps">
        {steps.map((s, i) => (
          <li key={s.id} className={`rounded-2xl px-4 py-3 ${i === next ? 'border border-accent/40 bg-accent-soft' : 'bg-sunken'}`}>
            <p className="text-sm font-semibold text-muted">Step {i + 1}</p>
            {s.step_md !== null ? (
              <>
                <SafeMarkdown source={s.step_md} />
                {s.why_md && <p className="mt-1 text-sm text-muted">Why this is allowed: {s.why_md}</p>}
                {view.guesses[i] && <p className="mt-1 text-sm text-muted">Your guess was: {view.guesses[i]}</p>}
              </>
            ) : i === next && !disabled ? (
              <form
                className="mt-1 space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  onInput({ kind: 'guess', text: guess });
                  setGuess('');
                }}
              >
                <label htmlFor={fieldId} className="block font-semibold">
                  {s.ask}
                </label>
                <Textarea id={fieldId} rows={2} placeholder="A guess is fine. You can also leave this empty." value={guess} onChange={(e) => setGuess(e.target.value)} />
                <Button type="submit" variant="primary" data-testid="widget-show-step">
                  Show this step
                </Button>
              </form>
            ) : (
              <p className="text-muted">{i === next ? s.ask : 'Not shown yet.'}</p>
            )}
          </li>
        ))}
      </ol>
      {result_md !== null && (
        <Notice tone="accent" title="Result">
          <SafeMarkdown source={result_md} />
        </Notice>
      )}
      <StateLine>{shown === steps.length ? `All ${steps.length} steps are shown, with the result.` : `${shown} of ${steps.length} steps shown. Step ${shown + 1} is waiting for your guess.`}</StateLine>
    </div>
  );
}
