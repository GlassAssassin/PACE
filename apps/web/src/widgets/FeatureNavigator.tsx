import { useMemo, useState } from 'react';
import { compileExpr, outcomeIndex, valueOf, type WidgetPublicOf } from '@pace/core/widgets';
import { SafeMarkdown } from '../render/Safe';
import { Bar, Slider, StateLine, withUnit } from './parts';

/** Several dimensions, one whole outcome: a named case and its measures, all answering the sliders together. */
export function FeatureNavigator({ view }: { view: WidgetPublicOf<'feature_navigator'> }) {
  const p = view.params;
  const [values, setValues] = useState<Record<string, number>>(() => Object.fromEntries(p.dimensions.map((d) => [d.name, d.initial])));
  const outputs = useMemo(() => p.outputs.map((o) => compileExpr(o.expr)), [p.outputs]);
  const conditions = useMemo(() => p.outcomes.map((o) => (o.when === null ? null : compileExpr(o.when))), [p.outcomes]);
  const outcome = p.outcomes[outcomeIndex(conditions, p.outcomes.map((o) => o.when), values)]!;
  const measured = p.outputs.map((_, i) => valueOf(outputs[i] ?? null, values));
  // A value that can't be worked out is said to be missing, never shown as a number.
  const read = (i: number): string => (measured[i] === null ? 'no value' : withUnit(measured[i]!, p.outputs[i]!.unit));

  return (
    <div className="space-y-4">
      <div className="grid gap-5 md:grid-cols-2">
        <div className="space-y-2">
          {p.dimensions.map((d) => (
            <Slider
              key={d.name}
              label={d.label}
              min={d.min}
              max={d.max}
              step={d.step}
              value={values[d.name] ?? d.initial}
              lowLabel={d.low_label}
              highLabel={d.high_label}
              onChange={(v) => setValues((old) => ({ ...old, [d.name]: v }))}
            />
          ))}
        </div>
        <div className="space-y-3 rounded-2xl bg-accent-soft p-4" data-testid="navigator-outcome">
          <p className="text-xs font-bold tracking-wider text-muted uppercase">What you have made</p>
          <p className="font-display text-2xl leading-tight font-bold">{outcome.label}</p>
          <SafeMarkdown source={outcome.description_md} />
          <ul className="space-y-2">
            {p.outputs.map((o, i) => (
              <li key={o.label}>
                <div className="flex justify-between gap-3 text-sm font-semibold">
                  <span>{o.label}</span>
                  <span className="tabular-nums">{read(i)}</span>
                </div>
                <div className="mt-1 flex rounded-full bg-panel">
                  <Bar value={measured[i] ?? o.min} min={o.min} max={o.max} />
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <StateLine>
        {p.dimensions.map((d) => `${d.label}: ${withUnit(values[d.name] ?? d.initial, '')}`).join('; ')}. That makes: {outcome.label}. {p.outputs.map((o, i) => `${o.label}: ${read(i)}`).join('; ')}.
      </StateLine>
    </div>
  );
}
