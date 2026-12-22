import { useState } from 'react';
import { snap, type WidgetInput, type WidgetPublicOf } from '@pace/core/widgets';
import { SafeMarkdown } from '../render/Safe';
import { Button, Notice } from '../ui';
import { Bar, Slider, StateLine, withUnit } from './parts';

interface Props {
  view: WidgetPublicOf<'predict_reveal_plot'>;
  disabled: boolean;
  onInput: (input: WidgetInput) => void;
}

/**
 * The learner draws the missing part of a chart, one value per point, and locks it in. Only then do
 * the real values arrive from the server and appear beside the learner's own.
 */
export function PredictRevealPlot({ view, disabled, onInput }: Props) {
  const { y, points } = view.params;
  const hidden = points.filter((p) => !p.given);
  const middle = snap((y.min + y.max) / 2, y);
  const [draft, setDraft] = useState<number[]>(() => hidden.map(() => middle));
  const revealed = view.yours !== null;
  const mine = (label: string): number => (view.yours ?? draft)[hidden.findIndex((p) => p.label === label)] ?? middle;

  return (
    <div className="space-y-4">
      <p className="text-sm font-semibold text-muted">
        {y.label}
        {y.unit && ` (${y.unit})`}, by {view.params.x_label.toLowerCase()}
      </p>
      <ul className="space-y-3">
        {points.map((p) => (
          <li key={p.label} className="rounded-2xl border border-line px-4 py-3">
            {p.given ? (
              <Row label={p.label} note="Given" value={withUnit(p.value!, y.unit)}>
                <Bar value={p.value!} min={y.min} max={y.max} />
              </Row>
            ) : !revealed ? (
              <Slider
                label={`${p.label}: your value`}
                min={y.min}
                max={y.max}
                step={y.step}
                unit={y.unit}
                value={mine(p.label)}
                disabled={disabled}
                onChange={(v) => setDraft((old) => old.map((x, i) => (hidden[i]!.label === p.label ? v : x)))}
              />
            ) : (
              <div className="space-y-2">
                <Row label={p.label} note="You said" value={withUnit(mine(p.label), y.unit)}>
                  <Bar value={mine(p.label)} min={y.min} max={y.max} tone="outline" />
                </Row>
                <Row label="" note="Measured" value={withUnit(p.value!, y.unit)}>
                  <Bar value={p.value!} min={y.min} max={y.max} />
                </Row>
              </div>
            )}
          </li>
        ))}
      </ul>
      {!revealed && !disabled && (
        <Button variant="primary" onClick={() => onInput({ kind: 'values', values: draft })} data-testid="widget-lock">
          Lock in my guess
        </Button>
      )}
      {view.params.reveal_md && (
        <Notice tone="accent" title="What was measured">
          <SafeMarkdown source={view.params.reveal_md} />
        </Notice>
      )}
      <StateLine>
        {revealed
          ? `${hidden.map((p) => `${p.label}: you said ${withUnit(mine(p.label), y.unit)}, it was ${withUnit(points.find((x) => x.label === p.label)!.value!, y.unit)}`).join('; ')}.`
          : `${points.filter((p) => p.given).map((p) => `${p.label}: ${withUnit(p.value!, y.unit)}`).join('; ')}. Your values so far: ${hidden.map((p) => `${p.label}: ${withUnit(mine(p.label), y.unit)}`).join('; ')}. The measured values appear once you lock yours in.`}
      </StateLine>
    </div>
  );
}

function Row({ label, note, value, children }: { label: string; note: string; value: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="font-semibold">
          {label}
          {label && ' '}
          <span className="font-normal text-muted">{label ? `(${note.toLowerCase()})` : note}</span>
        </span>
        <span className="font-bold tabular-nums">{value}</span>
      </div>
      <div className="mt-1.5 flex">{children}</div>
    </div>
  );
}
