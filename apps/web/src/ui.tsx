import clsx from 'clsx';
import { CheckCircle2, CircleAlert, Info, Sparkles, TriangleAlert } from 'lucide-react';
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react';
import { Link, type LinkProps } from 'react-router';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'onInk';
type Size = 'lg' | 'md' | 'sm';

/** One look for everything that is pressed, whether it is a button or a link. */
export const buttonClass = (variant: Variant = 'secondary', size: Size = 'md', className?: string) =>
  clsx(
    'inline-flex shrink-0 items-center justify-center gap-2 rounded-full font-semibold transition-[background-color,box-shadow,transform,border-color] duration-150 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45 disabled:active:scale-100',
    size === 'lg' && 'min-h-13 px-7 text-[17px]',
    size === 'md' && 'min-h-11 px-5 text-[15px]',
    size === 'sm' && 'min-h-9 px-3.5 text-sm',
    variant === 'primary' && 'bg-cta text-cta-fg shadow-card hover:bg-cta-hover',
    variant === 'secondary' && 'border border-line bg-panel text-fg hover:border-fg/25 hover:bg-sunken',
    variant === 'ghost' && 'text-muted hover:bg-sunken hover:text-fg',
    variant === 'danger' && 'border border-danger/30 bg-danger-soft text-danger hover:border-danger/60',
    // For the dark hero panels, where the page's own surface colors don't apply.
    variant === 'onInk' && 'border border-ink-fg/25 text-ink-fg hover:bg-ink-raised',
    className,
  );

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size };

export function Button({ variant = 'secondary', size = 'md', className, ...rest }: ButtonProps) {
  return <button {...rest} className={buttonClass(variant, size, className)} />;
}

/** A link that looks like a button, for moving to another page. */
export function ButtonLink({ variant = 'secondary', size = 'md', className, ...rest }: LinkProps & { variant?: Variant; size?: Size }) {
  return <Link {...rest} className={buttonClass(variant, size, className)} />;
}

export function Card({ title, action, children, className }: { title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={clsx('rounded-3xl border border-line/70 bg-panel p-5 shadow-card sm:p-6', className)}>
      {(title || action) && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          {title && <h2 className="text-xl font-semibold">{title}</h2>}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

/** The top of a page: a small line of context, the title, and what to do from here. */
export function PageHeader({ eyebrow, title, sub, action }: { eyebrow?: ReactNode; title: ReactNode; sub?: ReactNode; action?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        {eyebrow && <div className="mb-1.5 text-sm font-semibold text-muted">{eyebrow}</div>}
        <h1 className="text-[2rem] font-bold leading-tight sm:text-[2.4rem]">{title}</h1>
        {sub && <p className="mt-1.5 max-w-2xl text-[17px] text-muted">{sub}</p>}
      </div>
      {action}
    </header>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-semibold">{label}</span>
      {children}
      {hint && <span className="mt-1.5 block text-sm text-muted">{hint}</span>}
    </label>
  );
}

const inputClass =
  'min-h-12 w-full rounded-2xl border border-line bg-panel px-4 text-base text-fg transition-[border-color,box-shadow] placeholder:text-muted/80 hover:border-fg/25 focus:border-accent focus:outline-none focus:ring-4 focus:ring-accent/15 disabled:opacity-60';

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={clsx(inputClass, props.className)} />;
}

export function Textarea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea rows={3} {...props} className={clsx(inputClass, 'py-3 leading-relaxed', props.className)} />;
}

export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={clsx(inputClass, props.className)} />;
}

type Tone = 'ok' | 'warn' | 'danger' | 'neutral' | 'accent';
const toneClass: Record<Tone, string> = {
  ok: 'bg-ok-soft text-ok',
  warn: 'bg-warn-soft text-warn',
  danger: 'bg-danger-soft text-danger',
  neutral: 'bg-sunken text-muted',
  accent: 'bg-accent-soft text-accent',
};
const toneIcon = { ok: CheckCircle2, warn: TriangleAlert, danger: CircleAlert, neutral: Info, accent: Sparkles } as const;

export function Badge({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={clsx('inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-bold leading-none', toneClass[tone])}>{children}</span>;
}

export function Notice({ tone = 'neutral', title, children }: { tone?: Tone; title?: string; children: ReactNode }) {
  const Icon = toneIcon[tone];
  return (
    <div role={tone === 'danger' ? 'alert' : 'status'} className={clsx('flex gap-3 rounded-2xl px-4 py-3.5 text-[15px]', toneClass[tone])}>
      <Icon className="mt-0.5 size-5 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1 text-fg">
        {title && <p className={clsx('font-bold', tone !== 'neutral' && toneClass[tone].split(' ')[1])}>{title}</p>}
        <div className={title ? 'mt-0.5' : undefined}>{children}</div>
      </div>
    </div>
  );
}

export function Meter({ value, label, tone = 'accent' }: { value: number; label: string; tone?: 'accent' | 'warn' | 'danger' }) {
  const pct = Math.max(0, Math.min(100, Math.round(value * 100)));
  return (
    <div>
      <div className="mb-1.5 flex justify-between gap-3 text-sm font-medium">
        <span>{label}</span>
        <span className="tabular-nums text-muted">{pct}%</span>
      </div>
      <div className="h-2.5 overflow-hidden rounded-full bg-sunken" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
        <div
          className={clsx('h-full rounded-full transition-[width] duration-500 ease-out', tone === 'accent' && 'bg-linear-to-r from-accent to-accent-2', tone === 'warn' && 'bg-warn', tone === 'danger' && 'bg-danger')}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

/** A ring that fills as something completes. The number in the middle is whatever the caller passes. */
export function Ring({ value, size = 88, stroke = 9, children, label, onInk = false }: { value: number; size?: number; stroke?: number; children?: ReactNode; label: string; onInk?: boolean }) {
  const pct = Math.max(0, Math.min(1, value));
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} role="img" aria-label={label}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} className={onInk ? 'stroke-ink-fg/15' : 'stroke-sunken'} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - pct)}
          className={clsx('transition-[stroke-dashoffset] duration-700 ease-out', onInk ? 'stroke-cta' : 'stroke-accent')}
        />
      </svg>
      <div className="absolute inset-0 flex items-center justify-center">{children}</div>
    </div>
  );
}

/** A small set of choices where exactly one is on. */
export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string; hint?: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-full bg-sunken p-1">
      {options.map((o) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={o.value === value}
          title={o.hint}
          onClick={() => onChange(o.value)}
          className={clsx(
            'min-h-9 rounded-full px-4 text-sm font-semibold transition-colors',
            o.value === value ? 'bg-panel text-fg shadow-card' : 'text-muted hover:text-fg',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** A stable color for a skill, from its ID. */
export function hueOf(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return `hue-${h % 6}`;
}

/** A skill's mark: its first letter on its own color. */
export function SkillGlyph({ id, title, size = 'md' }: { id: string; title: string; size?: 'sm' | 'md' | 'lg' }) {
  return (
    <span
      aria-hidden
      className={clsx(
        hueOf(id),
        'inline-flex shrink-0 items-center justify-center bg-hue-soft font-display font-bold text-hue',
        size === 'sm' && 'size-8 rounded-xl text-base',
        size === 'md' && 'size-11 rounded-2xl text-xl',
        size === 'lg' && 'size-16 rounded-3xl text-3xl',
      )}
    >
      {(title.trim()[0] ?? '?').toUpperCase()}
    </span>
  );
}

export function ComingSoon({ phase, children }: { phase: string; children: ReactNode }) {
  return (
    <div className="rounded-2xl border border-dashed border-line bg-sunken/50 px-4 py-3 text-[15px] text-muted">
      <Badge>Not built yet · {phase}</Badge>
      <p className="mt-2">{children}</p>
    </div>
  );
}

export const formatTime = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export const formatNumber = (n: number) => n.toLocaleString();
