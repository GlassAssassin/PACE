import { ArrowDown, ArrowRight, CheckCircle2, Circle, CircleDot, MinusCircle, TriangleAlert, type LucideIcon } from 'lucide-react';
import type { MinimapEntry, WidgetPublicOf } from '@pace/core/widgets';
import { SafeMarkdown } from '../render/Safe';
import { StateLine } from './parts';

/** The same words the course page uses for how far along a concept is; each has its own shape as well as a color. */
const STATE: Record<MinimapEntry['state'], { label: string; icon: LucideIcon; className: string }> = {
  untouched: { label: 'Not started', icon: Circle, className: 'text-muted' },
  frontier: { label: 'Not started', icon: Circle, className: 'text-muted' },
  learning: { label: 'In progress', icon: CircleDot, className: 'text-accent' },
  mastered: { label: 'Mastered', icon: CheckCircle2, className: 'text-ok' },
  decaying: { label: 'Slipping: due for another look', icon: TriangleAlert, className: 'text-warn' },
  retired: { label: 'Retired', icon: MinusCircle, className: 'text-muted' },
};

function Entry({ node }: { node: MinimapEntry }) {
  const s = STATE[node.state];
  const Icon = s.icon;
  return (
    <li className="flex items-start gap-2.5 rounded-2xl border border-line bg-panel px-3.5 py-2.5" data-node={node.key}>
      <Icon className={`mt-0.5 size-5 shrink-0 ${s.className}`} aria-hidden />
      <span className="min-w-0">
        <span className="block font-semibold">{node.title}</span>
        <span className="block text-sm text-muted">{s.label}</span>
      </span>
    </li>
  );
}

function Group({ title, nodes, empty }: { title: string; nodes: MinimapEntry[]; empty: string }) {
  return (
    <div className="min-w-0 space-y-2">
      <p className="text-xs font-bold tracking-wider text-muted uppercase">{title}</p>
      {nodes.length > 0 ? (
        <ul className="space-y-2">
          {nodes.map((n) => (
            <Entry key={n.key} node={n} />
          ))}
        </ul>
      ) : (
        <p className="rounded-2xl border border-dashed border-line px-3.5 py-2.5 text-sm text-muted">{empty}</p>
      )}
    </div>
  );
}

const Arrow = () => (
  <span className="flex justify-center text-muted" aria-hidden>
    <ArrowDown className="size-5 md:hidden" />
    <ArrowRight className="hidden size-5 md:block" />
  </span>
);

const named = (nodes: MinimapEntry[]): string => nodes.map((n) => `${n.title} (${STATE[n.state].label.toLowerCase()})`).join('; ');

/** Where one concept sits: what it builds on, and what builds on it, each with how far along the learner is. */
export function ConceptMinimap({ view }: { view: WidgetPublicOf<'concept_minimap'> }) {
  const { focus, before, after } = view.map;
  return (
    <div className="space-y-4">
      <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)] md:items-center">
        <Group title="Builds on" nodes={before} empty="Nothing before it in this course." />
        <Arrow />
        <div className="min-w-0 space-y-2">
          <p className="text-xs font-bold tracking-wider text-accent uppercase">You are here</p>
          <ul className="rounded-[1.25rem] ring-2 ring-accent/50">
            <Entry node={focus} />
          </ul>
        </div>
        <Arrow />
        <Group title="Leads to" nodes={after} empty="Nothing after it yet." />
      </div>
      {view.params.note_md && <SafeMarkdown source={view.params.note_md} />}
      <StateLine>
        You are at: {named([focus])}. {before.length > 0 ? `It builds on: ${named(before)}.` : 'Nothing comes before it in this course.'} {after.length > 0 ? `It leads to: ${named(after)}.` : 'Nothing builds on it yet.'}
      </StateLine>
    </div>
  );
}
