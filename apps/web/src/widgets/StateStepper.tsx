import { ArrowLeft, ArrowRight, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import type { WidgetPublicOf } from '@pace/core/widgets';
import { SafeMarkdown } from '../render/Safe';
import { Badge, Button } from '../ui';
import { StateLine } from './parts';

/** A process followed one step at a time: the same named values, with whatever just changed marked in words. */
export function StateStepper({ view }: { view: WidgetPublicOf<'state_stepper'> }) {
  const { columns, steps } = view.params;
  const [at, setAt] = useState(0);
  const step = steps[at]!;
  const changed = (row: number, col: number): boolean => row > 0 && steps[row]!.values[col] !== steps[row - 1]!.values[col];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={() => setAt((i) => Math.max(0, i - 1))} disabled={at === 0} data-testid="stepper-back">
          <ArrowLeft className="size-4" aria-hidden /> Back
        </Button>
        <Button variant="primary" onClick={() => setAt((i) => Math.min(steps.length - 1, i + 1))} disabled={at === steps.length - 1} data-testid="stepper-next">
          Next step <ArrowRight className="size-4" aria-hidden />
        </Button>
        <Button variant="ghost" onClick={() => setAt(0)} disabled={at === 0}>
          <RotateCcw className="size-4" aria-hidden /> Start again
        </Button>
        <span className="ml-auto text-sm font-semibold text-muted tabular-nums">
          Step {at + 1} of {steps.length}
        </span>
      </div>
      {/* The table can be wider than a phone; it scrolls on its own, and can be reached and scrolled by keyboard. */}
      <div className="overflow-x-auto rounded-2xl border border-line" role="region" aria-label="The steps so far" tabIndex={0}>
        <table className="w-full border-collapse text-left text-[15px]">
          <thead>
            <tr className="bg-sunken text-sm text-muted">
              <th scope="col" className="px-3 py-2.5 sm:px-4 font-semibold">
                Step
              </th>
              {columns.map((c) => (
                <th key={c} scope="col" className="px-3 py-2.5 sm:px-4 font-semibold">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {steps.slice(0, at + 1).map((s, row) => (
              <tr key={row} aria-current={row === at ? 'step' : undefined} className={`border-t border-line ${row === at ? 'bg-accent-soft font-semibold' : 'text-muted'}`}>
                <th scope="row" className="px-3 py-2.5 sm:px-4 font-[inherit]">
                  {row + 1}. {s.label}
                </th>
                {s.values.map((v, col) => (
                  <td key={col} className="px-3 py-2.5 sm:px-4 tabular-nums">
                    {v}
                    {row === at && changed(row, col) && (
                      <span className="ml-2">
                        <Badge tone="accent">changed</Badge>
                      </span>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {step.note_md && <SafeMarkdown source={step.note_md} />}
      <StateLine>
        Step {at + 1} of {steps.length}: {step.label}. {columns.map((c, col) => `${c}: ${step.values[col]}${changed(at, col) ? ' (changed)' : ''}`).join('; ')}.
      </StateLine>
    </div>
  );
}
