import { ArrowDown, ArrowUp, Check, GripVertical, X } from 'lucide-react';
import { useRef, useState } from 'react';
import type { WidgetInput, WidgetPublicOf } from '@pace/core/widgets';
import { Button, Notice } from '../ui';
import { StateLine } from './parts';

interface Props {
  view: WidgetPublicOf<'drag_to_order'>;
  disabled: boolean;
  onInput: (input: WidgetInput) => void;
}

const moveButton =
  'inline-flex size-9 shrink-0 items-center justify-center rounded-full border border-line bg-panel text-fg transition-colors hover:bg-sunken aria-disabled:cursor-not-allowed aria-disabled:opacity-35 aria-disabled:hover:bg-panel sm:size-10';

/**
 * A list to put in order. Items can be dragged by their handle, or moved with the up and down
 * buttons, which is the keyboard path. The right order stays on the server until an order has
 * been checked; after that each item says whether it is in place, and why it belongs there.
 */
export function DragToOrder({ view, disabled, onInput }: Props) {
  const items = view.params.items;
  const [order, setOrder] = useState<string[]>(() => view.last ?? items.map((i) => i.id));
  const [announce, setAnnounce] = useState('');
  const rows = useRef(new Map<string, HTMLLIElement>());
  const dragging = useRef<string | null>(null);
  const byId = new Map(items.map((i) => [i.id, i]));
  const checked = view.correct !== null;
  const inPlace = (id: string, i: number): boolean => view.correct?.[i] === id;
  const placed = order.filter(inPlace).length;

  const move = (id: string, to: number) => {
    const from = order.indexOf(id);
    if (to < 0 || to >= order.length || to === from) return;
    const next = [...order];
    next.splice(from, 1);
    next.splice(to, 0, id);
    setOrder(next);
    setAnnounce(`“${byId.get(id)?.text}” is now number ${to + 1} of ${order.length}.`);
  };
  /** While a handle is held, the item follows the pointer to whichever row it is over. */
  const follow = (y: number) => {
    const id = dragging.current;
    if (!id) return;
    const over = order.findIndex((other) => {
      const box = rows.current.get(other)?.getBoundingClientRect();
      return box && y >= box.top && y <= box.bottom;
    });
    if (over !== -1) move(id, over);
  };

  return (
    <div className="space-y-4">
      <p className="font-semibold">{view.params.instruction}</p>
      <ol className="space-y-2" data-testid="order-list">
        {order.map((id, i) => {
          const item = byId.get(id)!;
          const ok = inPlace(id, i);
          return (
            <li
              key={id}
              ref={(el) => {
                if (el) rows.current.set(id, el);
                else rows.current.delete(id);
              }}
              data-item={id}
              className={`flex items-center gap-2 rounded-2xl border px-2.5 py-2 ${checked ? (ok ? 'border-ok/40 bg-ok-soft' : 'border-warn/40 bg-warn-soft') : 'border-line bg-panel'}`}
            >
              <span
                className="flex h-10 w-7 shrink-0 cursor-grab touch-none items-center justify-center rounded-full text-muted select-none hover:bg-sunken active:cursor-grabbing sm:w-10"
                aria-hidden
                onPointerDown={(e) => {
                  dragging.current = id;
                  e.currentTarget.setPointerCapture(e.pointerId);
                }}
                onPointerMove={(e) => follow(e.clientY)}
                onPointerUp={() => (dragging.current = null)}
                onPointerCancel={() => (dragging.current = null)}
              >
                <GripVertical className="size-5" />
              </span>
              <span className="hidden size-7 shrink-0 items-center justify-center rounded-full bg-sunken text-sm font-bold tabular-nums sm:flex" aria-hidden>
                {i + 1}
              </span>
              <div className="min-w-0 flex-1">
                <p>{item.text}</p>
                {checked && (
                  <p className={`mt-0.5 flex items-start gap-1.5 text-sm font-semibold ${ok ? 'text-ok' : 'text-warn'}`}>
                    {ok ? <Check className="mt-0.5 size-4 shrink-0" aria-hidden /> : <X className="mt-0.5 size-4 shrink-0" aria-hidden />}
                    <span>
                      {ok ? 'In place.' : 'Not in place yet.'}
                      {ok && item.why && <span className="font-normal text-fg"> {item.why}</span>}
                    </span>
                  </p>
                )}
              </div>
              {/* On a phone the two buttons stack, which leaves the words room to read. */}
              <div className="flex shrink-0 flex-col gap-1 sm:flex-row sm:gap-2">
                <button type="button" className={moveButton} aria-label={`Move “${item.text}” up`} aria-disabled={i === 0} onClick={() => move(id, i - 1)}>
                  <ArrowUp className="size-4" aria-hidden />
                </button>
                <button type="button" className={moveButton} aria-label={`Move “${item.text}” down`} aria-disabled={i === order.length - 1} onClick={() => move(id, i + 1)}>
                  <ArrowDown className="size-4" aria-hidden />
                </button>
              </div>
            </li>
          );
        })}
      </ol>
      <p className="sr-only" aria-live="assertive">
        {announce}
      </p>
      {!checked && !disabled && (
        <Button variant="primary" onClick={() => onInput({ kind: 'order', order })} data-testid="widget-check-order">
          Check my order
        </Button>
      )}
      {checked && placed === order.length && <Notice tone="ok" title="That’s the order">Every part is where it belongs.</Notice>}
      <StateLine>
        Now: {order.map((id, i) => `${i + 1}. ${byId.get(id)!.text}`).join('; ')}.{' '}
        {checked ? `${placed} of ${order.length} are in place.${placed < order.length ? ' Move the others; the marks update as you go.' : ''}` : 'Not checked yet.'}
      </StateLine>
    </div>
  );
}
