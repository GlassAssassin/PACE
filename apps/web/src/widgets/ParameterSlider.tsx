import { useEffect, useMemo, useRef, useState } from 'react';
import { compileExpr, formatNumber, plotXs, valueOf, type WidgetPublicOf } from '@pace/core/widgets';
import { Slider, StateLine, withUnit } from './parts';

const PAD = { left: 46, right: 12, top: 10, bottom: 24 };
/** Each curve has its own line style as well as its own color, so they are told apart without color. */
const LINES = [
  { className: 'text-accent', dash: undefined, name: 'solid line' },
  { className: 'text-warn', dash: '7 5', name: 'dashed line' },
  { className: 'text-ok', dash: '2 5', name: 'dotted line' },
];

/** The plot is drawn at the width it is given, one unit per pixel, so its labels are the same size on a phone and a desk. */
function useWidth(): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(320);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => entry && setWidth(Math.max(220, Math.round(entry.contentRect.width))));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/** 1–3 sliders and a plot that answers them. The curves are worked out here from the params' expressions. */
export function ParameterSlider({ view }: { view: WidgetPublicOf<'parameter_slider'> }) {
  const p = view.params;
  const [values, setValues] = useState<Record<string, number>>(() => Object.fromEntries(p.sliders.map((s) => [s.name, s.initial])));
  const curves = useMemo(() => p.curves.map((c) => compileExpr(c.expr)), [p.curves]);
  const readouts = useMemo(() => p.readouts.map((r) => compileExpr(r.expr)), [p.readouts]);
  const [plot, W] = useWidth();
  const H = Math.round(Math.min(250, Math.max(170, W * 0.42)));

  const sx = (x: number) => PAD.left + ((x - p.x.min) / (p.x.max - p.x.min)) * (W - PAD.left - PAD.right);
  const sy = (y: number) => H - PAD.bottom - ((Math.min(p.y.max, Math.max(p.y.min, y)) - p.y.min) / (p.y.max - p.y.min)) * (H - PAD.top - PAD.bottom);
  const xs = plotXs(p.x);
  const paths = curves.map((fn) =>
    xs
      .map((x) => [x, valueOf(fn, { ...values, x })] as const)
      .filter((pt): pt is readonly [number, number] => pt[1] !== null)
      .map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${sx(x).toFixed(1)} ${sy(y).toFixed(1)}`)
      .join(' '),
  );
  const ends = curves.map((fn) => [valueOf(fn, { ...values, x: p.x.min }), valueOf(fn, { ...values, x: p.x.max })] as const);
  // A value that can't be worked out is said to be missing, never shown as a number.
  const at = (v: number | null, unit = p.y.unit) => (v === null ? 'no value' : withUnit(v, unit));

  return (
    <div className="space-y-4">
      <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
        {p.sliders.map((s) => (
          <Slider key={s.name} label={s.label} min={s.min} max={s.max} step={s.step} value={values[s.name] ?? s.initial} unit={s.unit} onChange={(v) => setValues((old) => ({ ...old, [s.name]: v }))} />
        ))}
      </div>
      <figure className="space-y-2">
        <p className="text-xs font-semibold text-muted" aria-hidden>
          {p.y.label}
          {p.y.unit && ` (${p.y.unit})`}
        </p>
        <div ref={plot} className="w-full">
          <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="block max-w-full" aria-hidden focusable="false" data-testid="slider-plot">
            {[0, 0.5, 1].map((t) => {
              const y = p.y.min + (p.y.max - p.y.min) * t;
              return (
                <g key={t}>
                  <line x1={PAD.left} x2={W - PAD.right} y1={sy(y)} y2={sy(y)} className="stroke-line" strokeWidth="1" />
                  <text x={PAD.left - 7} y={sy(y) + 4} textAnchor="end" className="fill-muted" fontSize="12">
                    {formatNumber(y)}
                  </text>
                </g>
              );
            })}
            {[p.x.min, (p.x.min + p.x.max) / 2, p.x.max].map((x, i) => (
              <text key={x} x={sx(x)} y={H - 6} textAnchor={i === 0 ? 'start' : i === 2 ? 'end' : 'middle'} className="fill-muted" fontSize="12">
                {formatNumber(x)}
              </text>
            ))}
            {paths.map((d, i) => (
              <path key={i} d={d} fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" strokeDasharray={LINES[i % LINES.length]!.dash} className={LINES[i % LINES.length]!.className} />
            ))}
          </svg>
        </div>
        <p className="text-center text-xs font-semibold text-muted" aria-hidden>
          {p.x.label}
          {p.x.unit && ` (${p.x.unit})`}
        </p>
        <ul className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
          {p.curves.map((c, i) => (
            <li key={c.label} className="flex items-center gap-2">
              <svg width="28" height="8" viewBox="0 0 28 8" aria-hidden focusable="false" className={`shrink-0 ${LINES[i % LINES.length]!.className}`}>
                <line x1="1" x2="27" y1="4" y2="4" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeDasharray={LINES[i % LINES.length]!.dash} />
              </svg>
              {c.label}
              <span className="sr-only">({LINES[i % LINES.length]!.name})</span>
            </li>
          ))}
        </ul>
      </figure>
      {p.readouts.length > 0 && (
        <dl className="flex flex-wrap gap-x-8 gap-y-2">
          {p.readouts.map((r, i) => (
            <div key={r.label}>
              <dt className="text-xs font-semibold text-muted">{r.label}</dt>
              <dd className="font-display text-2xl font-bold tabular-nums" data-testid="slider-readout">
                {at(valueOf(readouts[i] ?? null, values), r.unit)}
              </dd>
            </div>
          ))}
        </dl>
      )}
      <StateLine>
        {p.sliders.map((s) => `${s.label}: ${withUnit(values[s.name] ?? s.initial, s.unit)}`).join('; ')}.{' '}
        {p.curves
          .map((c, i) => `${c.label} goes from ${at(ends[i]![0])} at ${p.x.label.toLowerCase()} ${formatNumber(p.x.min)} to ${at(ends[i]![1])} at ${formatNumber(p.x.max)}`)
          .join('. ')}
        .{p.readouts.length > 0 && ` ${p.readouts.map((r, i) => `${r.label}: ${at(valueOf(readouts[i] ?? null, values), r.unit)}`).join('; ')}.`}
      </StateLine>
    </div>
  );
}
