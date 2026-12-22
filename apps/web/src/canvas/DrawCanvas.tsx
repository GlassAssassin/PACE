// The drawing surface (spec/10 §10.7). Pointer Events feed a recorder that keeps x, y, time and
// pressure for every point; `perfect-freehand` turns each stroke into the outline that is drawn.
// It works with a mouse, a finger and a pen, and with the keyboard alone: the arrow keys move the
// pen, Space puts it down and lifts it (or, on a picture to mark, Enter places a mark).
//
// The paper is white and the ink near-black in both themes, because that is the picture a grader
// is shown: what is on screen is what is judged.
import { Eraser, Pencil, Redo2, Trash2, Undo2 } from 'lucide-react';
import { useEffect, useId, useMemo, useReducer, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { CANVAS_WIDTH, drawingFull, drawingReducer, emptyDrawing, pointsLeft, strokePath, StrokeRecorder, strokesAt, type MarkTarget, type Stroke, type StrokeDevice } from '@pace/core/canvas';
import { SafeSvg } from '../render/Safe';
import { Button } from '../ui';

const ERASER_RADIUS = 16;
const INK = '#111111';

interface Props {
  height: number;
  backgroundSvg: string | null;
  backgroundAlt: string | null;
  /** `mark`: each tap or key press places a mark. `sketch`: free drawing. */
  mode: 'mark' | 'sketch';
  /** Strokes to start from: the last answer, when the learner is trying again. */
  initial?: Stroke[];
  disabled?: boolean;
  onChange?: (strokes: Stroke[]) => void;
  /** Shown with the answer: where the right marks go. */
  reveal?: MarkTarget[] | null;
}

function Paper({ height, backgroundSvg, backgroundAlt, children }: { height: number; backgroundSvg: string | null; backgroundAlt: string | null; children: React.ReactNode }) {
  return (
    <div className="relative w-full overflow-hidden rounded-2xl border border-line bg-white" style={{ aspectRatio: `${CANVAS_WIDTH} / ${height}` }}>
      {backgroundSvg && (
        <div className="pointer-events-none absolute inset-0 select-none [&_img]:size-full" data-testid="canvas-background">
          <SafeSvg source={backgroundSvg} alt={backgroundAlt ?? 'The picture to draw on'} />
        </div>
      )}
      {children}
    </div>
  );
}

function Ink({ strokes, live }: { strokes: readonly Stroke[]; live?: Stroke | null }) {
  // Finished strokes change rarely; only the stroke under the pen is worked out again as it grows.
  const paths = useMemo(() => strokes.map(strokePath), [strokes]);
  return (
    <>
      {paths.map((d, i) => (
        <path key={i} d={d} fill={INK} data-stroke="" />
      ))}
      {live && <path d={strokePath(live)} fill={INK} data-stroke="live" />}
    </>
  );
}

function Targets({ targets }: { targets: readonly MarkTarget[] }) {
  return (
    <g data-testid="mark-targets">
      {targets.map((t) =>
        t.shape.kind === 'circle' ? (
          <circle key={t.id} cx={t.shape.cx} cy={t.shape.cy} r={t.shape.r} fill="rgba(22,163,74,0.14)" stroke="#15803d" strokeWidth={4} strokeDasharray="12 8" />
        ) : (
          <rect key={t.id} x={t.shape.x} y={t.shape.y} width={t.shape.w} height={t.shape.h} rx={8} fill="rgba(22,163,74,0.14)" stroke="#15803d" strokeWidth={4} strokeDasharray="12 8" />
        ),
      )}
    </g>
  );
}

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** A drawing that was handed in, shown as it was drawn. With `reveal`, the right places are outlined on it. */
export function DrawingShown({ height, backgroundSvg, backgroundAlt, strokes, reveal }: { height: number; backgroundSvg: string | null; backgroundAlt: string | null; strokes: Stroke[]; reveal?: MarkTarget[] | null }) {
  const said = `Your drawing: ${count(strokes.length, 'stroke', 'strokes')}.${reveal?.length ? ` The right ${reveal.length === 1 ? 'place is' : 'places are'} outlined in green: ${reveal.map((t) => t.label).join('; ')}.` : ''}`;
  return (
    <div className="max-w-2xl space-y-1.5" data-testid="drawing-shown">
      <Paper height={height} backgroundSvg={backgroundSvg} backgroundAlt={backgroundAlt}>
        <div role="img" aria-label={said} className="absolute inset-0">
          <svg viewBox={`0 0 ${CANVAS_WIDTH} ${height}`} className="size-full" aria-hidden="true">
            {reveal && <Targets targets={reveal} />}
            <Ink strokes={strokes} />
          </svg>
        </div>
      </Paper>
      {reveal && reveal.length > 0 && <p className="text-sm text-muted">Outlined in green: {reveal.map((t) => t.label).join('; ')}.</p>}
    </div>
  );
}

export function DrawCanvas({ height, backgroundSvg, backgroundAlt, mode, initial, disabled = false, onChange, reveal }: Props) {
  const [state, dispatch] = useReducer(drawingReducer, initial ?? [], emptyDrawing);
  const [live, setLive] = useState<Stroke | null>(null);
  const [tool, setTool] = useState<'pen' | 'eraser'>('pen');
  const [cursor, setCursor] = useState({ x: CANVAS_WIDTH / 2, y: Math.round(height / 2) });
  const [focused, setFocused] = useState(false);
  const [penDown, setPenDown] = useState(false);
  const [said, setSaid] = useState('');
  const surface = useRef<SVGSVGElement>(null);
  const recorder = useRef<StrokeRecorder | null>(null);
  const pointer = useRef<{ id: number; erasing: boolean } | null>(null);
  const help = useId();
  const marking = mode === 'mark';
  const full = drawingFull(state.strokes);

  const changed = useRef(onChange);
  changed.current = onChange;
  useEffect(() => changed.current?.(state.strokes), [state.strokes]);

  /** The recorder is made at the first point, so that times run on from any strokes already there. */
  const rec = (time: number): StrokeRecorder => {
    if (!recorder.current) {
      const last = Math.max(0, ...state.strokes.flatMap((s) => s.points.map((p) => p[2])));
      recorder.current = new StrokeRecorder(height, state.strokes.length > 0 ? time - last - 500 : null);
    }
    return recorder.current;
  };
  const at = (e: { clientX: number; clientY: number }): { x: number; y: number } => {
    const box = surface.current!.getBoundingClientRect();
    return { x: ((e.clientX - box.left) / box.width) * CANVAS_WIDTH, y: ((e.clientY - box.top) / box.height) * height };
  };
  const sample = (e: PointerEvent | ReactPointerEvent) => ({ ...at(e), time: e.timeStamp, pressure: e.pressure });
  const finish = (stroke: Stroke | null): void => {
    setLive(null);
    if (stroke) dispatch({ type: 'add', stroke });
  };
  /** Drops whatever is half-drawn: nothing more is added once the surface is switched off (an answer is on its way). */
  const abandon = (): void => {
    recorder.current?.cancel();
    if (pointer.current && surface.current?.hasPointerCapture(pointer.current.id)) surface.current.releasePointerCapture(pointer.current.id);
    pointer.current = null;
    setLive(null);
    setPenDown(false);
  };
  useEffect(() => {
    // Only the switch itself matters here: this runs when the surface is turned off, not on every draw.
    if (disabled) abandon();
  }, [disabled]);

  // ---- Mouse, finger and pen ----
  const down = (e: ReactPointerEvent<SVGSVGElement>): void => {
    if (disabled || pointer.current || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    surface.current?.setPointerCapture(e.pointerId);
    // A pen's own eraser end (button 5) erases whatever tool is chosen.
    const erasing = tool === 'eraser' || e.button === 5 || (e.buttons & 32) !== 0;
    pointer.current = { id: e.pointerId, erasing };
    if (erasing) dispatch({ type: 'erase_at', ...at(e), radius: ERASER_RADIUS });
    else if (!full) {
      const device: StrokeDevice = e.pointerType === 'pen' ? 'pen' : e.pointerType === 'touch' ? 'touch' : 'mouse';
      // The stroke may grow only as far as the drawing has room for, so it is never drawn and then lost.
      setLive(rec(e.timeStamp).begin(device, sample(e), pointsLeft(state.strokes)));
    }
  };
  const move = (e: ReactPointerEvent<SVGSVGElement>): void => {
    if (disabled || pointer.current?.id !== e.pointerId) return;
    // A fast pen reports several positions between two frames; all of them are kept.
    const events = e.nativeEvent.getCoalescedEvents?.() ?? [];
    for (const ev of events.length > 0 ? events : [e.nativeEvent]) {
      if (pointer.current.erasing) dispatch({ type: 'erase_at', ...at(ev), radius: ERASER_RADIUS });
      else if (recorder.current?.drawing) setLive(recorder.current.add(sample(ev)));
    }
    if (recorder.current?.atLimit) setSaid('This drawing is full. Undo or clear to draw more.');
  };
  const up = (e: ReactPointerEvent<SVGSVGElement>): void => {
    if (disabled || pointer.current?.id !== e.pointerId) return;
    const { erasing } = pointer.current;
    pointer.current = null;
    if (surface.current?.hasPointerCapture(e.pointerId)) surface.current.releasePointerCapture(e.pointerId);
    if (!erasing && recorder.current?.drawing) finish(recorder.current.end(e.type === 'pointercancel' ? undefined : sample(e)));
  };

  // ---- Keyboard ----
  const where = (p: { x: number; y: number }): string => `${Math.round(p.x)} across, ${Math.round(p.y)} down`;
  const key = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (disabled) return;
    const now = performance.now();
    const step = e.shiftKey ? 50 : e.altKey ? 2 : 10;
    const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const delta = moves[e.key];
    if (delta) {
      e.preventDefault();
      const next = { x: Math.min(CANVAS_WIDTH, Math.max(0, cursor.x + delta[0])), y: Math.min(height, Math.max(0, cursor.y + delta[1])) };
      setCursor(next);
      if (penDown && recorder.current?.drawing) setLive(recorder.current.add({ ...next, time: now }));
      setSaid(`${penDown ? 'Drawing. ' : ''}${where(next)}.`);
      return;
    }
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      if (tool === 'eraser') {
        // With the eraser chosen, the key erases what is under the cross, as a click would.
        const hit = strokesAt(state.strokes, cursor.x, cursor.y, ERASER_RADIUS).length;
        if (hit > 0) dispatch({ type: 'erase_at', ...cursor, radius: ERASER_RADIUS });
        return setSaid(hit > 0 ? `Erased ${count(hit, marking ? 'mark' : 'stroke', marking ? 'marks' : 'strokes')} at ${where(cursor)}.` : `Nothing to erase at ${where(cursor)}.`);
      }
      if (full) return setSaid('This drawing is full. Undo or clear to draw more.');
      if (marking) {
        // On a picture to mark, one press is one mark.
        const stroke = rec(now).begin('keyboard', { ...cursor, time: now });
        rec(now).end();
        dispatch({ type: 'add', stroke });
        return setSaid(`Mark placed at ${where(cursor)}.`);
      }
      if (!penDown) {
        setLive(rec(now).begin('keyboard', { ...cursor, time: now }, pointsLeft(state.strokes)));
        setPenDown(true);
        return setSaid(`Pen down at ${where(cursor)}. Move to draw; press Space to lift it.`);
      }
      finish(recorder.current?.end({ ...cursor, time: now }) ?? null);
      setPenDown(false);
      return setSaid('Pen lifted. The stroke is added.');
    }
    if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault();
      if (penDown) {
        recorder.current?.cancel();
        setLive(null);
        setPenDown(false);
        return setSaid('That stroke was dropped.');
      }
      dispatch({ type: 'undo' });
      return setSaid('Undone.');
    }
    if (e.key === 'Escape' && penDown) {
      finish(recorder.current?.end({ ...cursor, time: now }) ?? null);
      setPenDown(false);
      setSaid('Pen lifted. The stroke is added.');
    }
  };
  const blur = (): void => {
    setFocused(false);
    // Leaving the surface with the pen down ends the stroke; nothing is left half-drawn.
    if (penDown && !disabled) {
      finish(recorder.current?.end() ?? null);
      setPenDown(false);
    }
  };

  const things = marking ? count(state.strokes.length, 'mark', 'marks') : count(state.strokes.length, 'stroke', 'strokes');
  const label = `${marking ? 'Picture to mark' : 'Drawing area'}. ${backgroundAlt ? `${backgroundAlt} ` : ''}${things} so far.`;
  return (
    <div className="max-w-2xl space-y-2" data-testid="draw-canvas">
      <div className="flex flex-wrap items-center gap-2" role="toolbar" aria-label="Drawing tools">
        <Button type="button" size="sm" variant={tool === 'pen' ? 'primary' : 'secondary'} aria-pressed={tool === 'pen'} onClick={() => setTool('pen')} disabled={disabled} data-testid="tool-pen">
          <Pencil className="size-4" aria-hidden /> {marking ? 'Mark' : 'Pen'}
        </Button>
        <Button type="button" size="sm" variant={tool === 'eraser' ? 'primary' : 'secondary'} aria-pressed={tool === 'eraser'} onClick={() => setTool('eraser')} disabled={disabled} data-testid="tool-eraser">
          <Eraser className="size-4" aria-hidden /> Eraser
        </Button>
        <Button type="button" size="sm" onClick={() => dispatch({ type: 'undo' })} disabled={disabled || state.undo.length === 0} data-testid="draw-undo">
          <Undo2 className="size-4" aria-hidden /> Undo
        </Button>
        <Button type="button" size="sm" onClick={() => dispatch({ type: 'redo' })} disabled={disabled || state.redo.length === 0} data-testid="draw-redo">
          <Redo2 className="size-4" aria-hidden /> Redo
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => dispatch({ type: 'clear' })} disabled={disabled || state.strokes.length === 0} data-testid="draw-clear">
          <Trash2 className="size-4" aria-hidden /> Clear
        </Button>
      </div>
      <Paper height={height} backgroundSvg={backgroundSvg} backgroundAlt={backgroundAlt}>
        <div
          role="application"
          aria-roledescription={marking ? 'picture to mark' : 'drawing area'}
          aria-label={label}
          aria-describedby={help}
          tabIndex={disabled ? -1 : 0}
          onKeyDown={key}
          onFocus={() => setFocused(true)}
          onBlur={blur}
          className="absolute inset-0 rounded-2xl outline-none focus-visible:ring-4 focus-visible:ring-accent/40"
          data-testid="draw-surface"
        >
          <svg
            ref={surface}
            viewBox={`0 0 ${CANVAS_WIDTH} ${height}`}
            aria-hidden="true"
            className={`size-full touch-none select-none ${disabled ? '' : tool === 'eraser' ? 'cursor-cell' : 'cursor-crosshair'}`}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
          >
            {reveal && <Targets targets={reveal} />}
            <Ink strokes={state.strokes} live={live} />
            {focused && (
              // Where the keyboard's pen is. In the app's blue, so it is not mistaken for ink.
              <g data-testid="key-cursor" stroke="#0034fb" strokeWidth={3} fill="none">
                <line x1={cursor.x - 22} y1={cursor.y} x2={cursor.x + 22} y2={cursor.y} />
                <line x1={cursor.x} y1={cursor.y - 22} x2={cursor.x} y2={cursor.y + 22} />
                <circle cx={cursor.x} cy={cursor.y} r={penDown ? 6 : 11} fill={penDown ? '#0034fb' : 'none'} />
              </g>
            )}
          </svg>
        </div>
      </Paper>
      <p role="status" aria-live="polite" className="text-sm text-muted" data-testid="draw-status">
        {things}.{full ? ' This drawing is full.' : ''} {said}
      </p>
      <p id={help} className="text-sm text-muted">
        {marking
          ? 'Tap or click the spot. With the keyboard: click into the picture or tab to it, move the cross with the arrow keys, press Enter to mark, Backspace to undo.'
          : 'Draw with a mouse, a finger or a pen. With the keyboard: tab to the drawing area, move the pen with the arrow keys, press Space to put it down and again to lift it, Backspace to undo.'}{' '}
        Hold Shift for bigger steps. With the eraser chosen, {marking ? 'Enter' : 'Space'} erases what is under the cross.
      </p>
    </div>
  );
}
