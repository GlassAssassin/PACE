// Pieces every widget shares. A widget is drawn from validated JSON by these components alone:
// labels are React text nodes and `_md` fields go through the safe Markdown renderer, so nothing a
// model wrote can become markup, a style or a script.
import { useId, type ReactNode } from 'react';
import { formatNumber } from '@pace/core/widgets';

/** A number with its unit, as a learner reads it. */
export const withUnit = (value: number, unit: string): string => `${formatNumber(value)}${unit ? (unit === '%' ? '%' : ` ${unit}`) : ''}`;

/**
 * What the widget shows right now, in words. It is on the page for everyone, and announced politely
 * when it changes, so the widget never depends on seeing a picture or a color.
 */
export function StateLine({ children }: { children: ReactNode }) {
  return (
    <p role="status" aria-live="polite" data-testid="widget-state" className="rounded-xl bg-sunken px-3.5 py-2.5 text-sm leading-relaxed text-fg">
      {children}
    </p>
  );
}

interface SliderProps {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  unit?: string;
  lowLabel?: string;
  highLabel?: string;
  onChange: (value: number) => void;
  disabled?: boolean;
}

/** A labeled slider. It is a native range input, so arrow keys, Home and End all work. */
export function Slider({ label, min, max, step, value, unit = '', lowLabel, highLabel, onChange, disabled }: SliderProps) {
  const id = useId();
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="text-sm font-semibold">
          {label}
        </label>
        {/* The slider itself speaks its value (aria-valuetext), so this copy is for the eye only. */}
        <span className="text-sm font-bold tabular-nums text-accent" aria-hidden>
          {withUnit(value, unit)}
        </span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-valuetext={withUnit(value, unit)}
        onChange={(e) => onChange(Number(e.target.value))}
        className="block h-11 w-full cursor-pointer accent-accent disabled:cursor-not-allowed disabled:opacity-60"
      />
      {(lowLabel || highLabel) && (
        <div className="-mt-1 flex justify-between gap-3 text-xs text-muted" aria-hidden>
          <span>{lowLabel}</span>
          <span>{highLabel}</span>
        </div>
      )}
    </div>
  );
}

/** A horizontal bar for one value on a scale. The number beside it carries the meaning; the bar only shows it. */
export function Bar({ value, min, max, tone = 'solid' }: { value: number; min: number; max: number; tone?: 'solid' | 'outline' }) {
  const pct = max > min ? Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100)) : 0;
  return (
    <div className="h-3.5 flex-1 overflow-hidden rounded-full bg-sunken" aria-hidden>
      <div
        className={tone === 'solid' ? 'h-full rounded-full bg-accent transition-[width] duration-200' : 'h-full rounded-full border-2 border-dashed border-accent transition-[width] duration-200'}
        style={{ width: `${Math.max(pct, 2)}%` }}
      />
    </div>
  );
}
