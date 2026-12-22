import { useState } from 'react';
import { plainText, type WidgetPublicOf } from '@pace/core/widgets';
import { SafeMarkdown } from '../render/Safe';
import { Badge, Segmented } from '../ui';
import { StateLine } from './parts';

/** The same rule the lesson checks use for "nothing changes in this row". */
const same = (a: string, b: string): boolean => plainText(a) === plainText(b);

/** One switch, two settings. Every row says in words whether it changes when the switch flips. */
export function ContrastToggle({ view }: { view: WidgetPublicOf<'contrast_toggle'> }) {
  const p = view.params;
  const [side, setSide] = useState<'a' | 'b'>('a');
  const changing = p.rows.filter((r) => !same(r.a_md, r.b_md));
  const steady = p.rows.filter((r) => same(r.a_md, r.b_md));
  const label = side === 'a' ? p.a_label : p.b_label;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="text-sm font-semibold">{p.dimension}</span>
        <Segmented
          label={p.dimension}
          value={side}
          onChange={setSide}
          options={[
            { value: 'a', label: p.a_label },
            { value: 'b', label: p.b_label },
          ]}
        />
      </div>
      <dl className="space-y-2" data-testid="contrast-rows">
        {p.rows.map((r) => {
          const changes = !same(r.a_md, r.b_md);
          return (
            <div key={r.aspect} className={`rounded-2xl border px-4 py-3 ${changes ? 'border-accent/40 bg-accent-soft' : 'border-line bg-panel'}`}>
              <dt className="flex flex-wrap items-center justify-between gap-2 text-sm font-semibold text-muted">
                {r.aspect}
                <Badge tone={changes ? 'accent' : 'neutral'}>{changes ? 'Changes' : 'Stays the same'}</Badge>
              </dt>
              <dd className="mt-1">
                <SafeMarkdown source={side === 'a' ? r.a_md : r.b_md} />
              </dd>
            </div>
          );
        })}
      </dl>
      <StateLine>
        Showing: {label}. {changing.length > 0 && `Changes when you flip: ${changing.map((r) => r.aspect).join(', ')}.`} {steady.length > 0 && `Stays the same: ${steady.map((r) => r.aspect).join(', ')}.`}
      </StateLine>
    </div>
  );
}
