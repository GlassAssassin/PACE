// The writing square for stroke-order practice (spec/10 §10.7). A character is written on it one
// stroke at a time, with a mouse, a finger or a pen, or with the keyboard alone: the arrow keys move
// the pen, Space puts it down and lifts it. Strokes are captured exactly as the drawing canvas
// captures them (x, y, time and pressure for every point).
//
//   practice  each stroke is checked as it is drawn, by the same code the server runs again on the
//             stored strokes. A right stroke is filled in; one that missed is named, and the stroke
//             that was due is shown. The stroke order can be played on request.
//   memory    nothing is shown and nothing is said about right or wrong: the strokes stay as drawn
//             until the answer is handed in.
//
// The paper is white and the ink near-black in both themes, like the drawing canvas.
import { Play, RotateCcw, Trash2, Undo2 } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { StrokeRecorder, type Stroke, type StrokeDevice } from '@pace/core/canvas';
import { directionWords, missWords, OUTLINE_TRANSFORM, PAD, pathLength, placeWords, replayGuided, type Point, type StrokeChar, type StrokeShape } from '@pace/core/handwriting';
import { Button } from '../ui';

export const INK = '#111111';
const GUIDE = '#d5d9e2';
const GRID = '#cbd5e1';
export const BLUE = '#0034fb';
export const WRONG = '#b91c1c';
/** Strokes drawn for one character: the same limit the server holds an answer to. */
const MAX_TRIES = 160;

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
const lineOf = (s: Stroke): Point[] => s.points.map((p): Point => [p[0], p[1]]);
const reducedMotion = (): boolean => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

/** A stroke as the learner drew it: a round-ended line of an even width, thick enough to read on a small square. A tap is a dot. */
export function Ink({ stroke, color = INK, live = false }: { stroke: Stroke; color?: string; live?: boolean }) {
  const mark = live ? 'live' : '';
  if (stroke.points.length === 1) return <circle cx={stroke.points[0]![0]} cy={stroke.points[0]![1]} r={14} fill={color} data-stroke={mark} />;
  return <polyline points={stroke.points.map((p) => `${p[0]},${p[1]}`).join(' ')} fill="none" stroke={color} strokeWidth={24} strokeLinecap="round" strokeLinejoin="round" data-stroke={mark} />;
}

/** The square itself: white paper with a faint cross to place the strokes by. */
export function Paper({ children }: { children: ReactNode }) {
  return <div className="relative aspect-square w-full max-w-[340px] overflow-hidden rounded-2xl border border-line bg-white">{children}</div>;
}

export function Grid() {
  return (
    <g stroke={GRID} strokeWidth={2} strokeDasharray="14 12" fill="none">
      <line x1={PAD / 2} y1={0} x2={PAD / 2} y2={PAD} />
      <line x1={0} y1={PAD / 2} x2={PAD} y2={PAD / 2} />
    </g>
  );
}

/** One stroke of the character as its filled shape. */
export function StrokeOutline({ shape, fill, opacity }: { shape: StrokeShape; fill: string; opacity?: number }) {
  return (
    <g transform={OUTLINE_TRANSFORM} fill={fill} opacity={opacity}>
      {shape.outline.map((d, i) => (
        <path key={i} d={d} />
      ))}
    </g>
  );
}

const edge = (v: number): number => Math.min(PAD - 46, Math.max(46, v));

/** A small numbered disc where each stroke starts. */
export function StrokeNumbers({ strokes, color = BLUE }: { strokes: readonly { median: readonly Point[] }[]; color?: string | ((index: number) => string) }) {
  return (
    <g fontFamily="system-ui, sans-serif" fontWeight={700} fontSize={40} textAnchor="middle">
      {strokes.map((s, i) => {
        const [x, y] = s.median[0]!;
        const tone = typeof color === 'function' ? color(i) : color;
        return (
          <g key={i}>
            <circle cx={edge(x)} cy={edge(y)} r={30} fill="#ffffff" stroke={tone} strokeWidth={4} />
            <text x={edge(x)} y={edge(y) + 14} fill={tone}>
              {i + 1}
            </text>
          </g>
        );
      })}
    </g>
  );
}

/** A stroke being written along its center line: a wide line following it, cut to the stroke's own shape. */
function WritingStroke({ shape, clip, ms }: { shape: StrokeShape; clip: string; ms: number }) {
  const [go, setGo] = useState(false);
  const length = Math.ceil(pathLength(shape.median)) + 260;
  useEffect(() => {
    const frame = requestAnimationFrame(() => setGo(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <>
      <clipPath id={clip}>
        {shape.outline.map((d, i) => (
          <path key={i} d={d} transform={OUTLINE_TRANSFORM} />
        ))}
      </clipPath>
      <polyline
        points={shape.median.map((p) => p.join(',')).join(' ')}
        fill="none"
        stroke={BLUE}
        strokeWidth={230}
        strokeLinecap="round"
        strokeLinejoin="round"
        clipPath={`url(#${clip})`}
        strokeDasharray={length}
        style={{ strokeDashoffset: go ? 0 : length, transition: go ? `stroke-dashoffset ${ms}ms linear` : 'none' }}
      />
    </>
  );
}

const strokeMs = (shape: StrokeShape): number => Math.round(Math.min(1300, 420 + pathLength(shape.median) * 0.7));

/**
 * The stroke order, played: each stroke is written in turn, in blue. With reduced motion the
 * strokes simply appear one after another. `token` starts it again; `onDone` is told when it ends.
 */
export function OrderPlayer({ data, token, onDone }: { data: StrokeChar; token: number; onDone?: () => void }) {
  const [at, setAt] = useState(0);
  const uid = useId().replace(/:/g, '');
  const done = useRef(onDone);
  done.current = onDone;
  const still = useMemo(reducedMotion, [token]);
  useEffect(() => {
    setAt(0);
    let stroke = 0;
    let timer: ReturnType<typeof setTimeout>;
    const next = (): void => {
      const shape = data.strokes[stroke];
      if (!shape) return void done.current?.();
      timer = setTimeout(
        () => {
          stroke++;
          setAt(stroke);
          next();
        },
        (still ? 350 : strokeMs(shape)) + 220,
      );
    };
    next();
    return () => clearTimeout(timer);
  }, [data, token, still]);
  return (
    <g data-testid="stroke-order-playing">
      {data.strokes.slice(0, at).map((s, i) => (
        <StrokeOutline key={i} shape={s} fill={BLUE} />
      ))}
      {!still && data.strokes[at] && <WritingStroke key={`${token}-${at}`} shape={data.strokes[at]} clip={`${uid}-${at}`} ms={strokeMs(data.strokes[at])} />}
    </g>
  );
}

/** Every stroke in words, numbered: what the played order shows, for anyone who cannot watch it. */
export function StrokeList({ data }: { data: StrokeChar }) {
  return (
    <ol className="list-decimal space-y-0.5 pl-6 text-sm" data-testid="stroke-list">
      {data.strokes.map((s, i) => (
        <li key={i}>
          {directionWords(s.median)}, {placeWords(s.median)}
        </li>
      ))}
    </ol>
  );
}

interface PadProps {
  /** The character's strokes, while practicing. Null in a check from memory: the browser does not have them. */
  data: StrokeChar | null;
  /** `outline`: a faint outline to trace. Only with `data`. */
  guide: 'outline' | 'none';
  /** Which character this square is for, when there are several: "Character 2 of 3". */
  name: string | null;
  disabled?: boolean;
  /** Everything drawn so far, in order. In practice that includes the tries that missed. */
  onChange: (strokes: Stroke[]) => void;
  /** Called each time the learner asks to see the stroke order. */
  onShown?: () => void;
  /** Strokes to start with: what a sitting saved for this square before a pause or a reload. */
  initial?: Stroke[];
}

export function StrokePad({ data, guide, name, disabled = false, onChange, onShown, initial }: PadProps) {
  const practice = data !== null;
  const [strokes, setStrokes] = useState<Stroke[]>(() => initial ?? []);
  const [live, setLive] = useState<Stroke | null>(null);
  const [cursor, setCursor] = useState({ x: PAD / 2, y: PAD / 2 });
  const [focused, setFocused] = useState(false);
  const [penDown, setPenDown] = useState(false);
  const [said, setSaid] = useState('');
  /** A stroke shown as a hint after a miss, from 0. */
  const [hint, setHint] = useState<number | null>(null);
  const [playing, setPlaying] = useState<number | null>(null);
  const [listed, setListed] = useState(false);
  const surface = useRef<SVGSVGElement>(null);
  const recorder = useRef<StrokeRecorder | null>(null);
  const pointer = useRef<number | null>(null);
  const help = useId();

  // The same replay the server makes from the stored strokes: each one is tried against the stroke then due.
  const judged = useMemo(() => (data ? replayGuided(data, strokes.map(lineOf)) : null), [data, strokes]);
  const written = judged?.written ?? 0;
  const finished = judged?.complete ?? false;
  const full = strokes.length >= MAX_TRIES;
  const locked = disabled || finished || full || playing !== null;

  const changed = useRef(onChange);
  changed.current = onChange;
  useEffect(() => changed.current(strokes), [strokes]);
  useEffect(() => {
    if (hint === null) return;
    const timer = setTimeout(() => setHint(null), 2600);
    return () => clearTimeout(timer);
  }, [hint, strokes.length]);

  const rec = (time: number): StrokeRecorder => {
    if (!recorder.current) {
      const last = Math.max(0, ...strokes.flatMap((s) => s.points.map((p) => p[2])));
      recorder.current = new StrokeRecorder(PAD, strokes.length > 0 ? time - last - 300 : null);
    }
    return recorder.current;
  };
  const at = (e: { clientX: number; clientY: number }): { x: number; y: number } => {
    const box = surface.current!.getBoundingClientRect();
    return { x: ((e.clientX - box.left) / box.width) * PAD, y: ((e.clientY - box.top) / box.height) * PAD };
  };
  const sample = (e: PointerEvent | ReactPointerEvent) => ({ ...at(e), time: e.timeStamp, pressure: e.pressure });

  /** A finished stroke: kept, and in practice checked at once. */
  const finish = (stroke: Stroke | null): void => {
    setLive(null);
    if (!stroke) return;
    const next = [...strokes, stroke];
    setStrokes(next);
    if (!data) return setSaid('');
    const replay = replayGuided(data, next.map(lineOf));
    const verdict = replay.tries.at(-1)!;
    if (verdict.ok) {
      setHint(null);
      setSaid(replay.complete ? `${missWords(data, verdict)} The character is finished.` : missWords(data, verdict));
    } else {
      // The stroke that went wrong is named, and the one that was due is shown.
      setSaid(missWords(data, verdict));
      if (verdict.miss !== 'extra') setHint(verdict.expected);
    }
  };
  const abandon = (): void => {
    recorder.current?.cancel();
    if (pointer.current !== null && surface.current?.hasPointerCapture(pointer.current)) surface.current.releasePointerCapture(pointer.current);
    pointer.current = null;
    setLive(null);
    setPenDown(false);
  };
  useEffect(() => {
    // Nothing more is added once the square is switched off: an answer is on its way.
    if (disabled) abandon();
  }, [disabled]);

  // ---- Mouse, finger and pen ----
  const down = (e: ReactPointerEvent<SVGSVGElement>): void => {
    if (locked || pointer.current !== null || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    surface.current?.setPointerCapture(e.pointerId);
    pointer.current = e.pointerId;
    const device: StrokeDevice = e.pointerType === 'pen' ? 'pen' : e.pointerType === 'touch' ? 'touch' : 'mouse';
    setLive(rec(e.timeStamp).begin(device, sample(e)));
  };
  const move = (e: ReactPointerEvent<SVGSVGElement>): void => {
    if (locked || pointer.current !== e.pointerId) return;
    const events = e.nativeEvent.getCoalescedEvents?.() ?? [];
    for (const ev of events.length > 0 ? events : [e.nativeEvent]) if (recorder.current?.drawing) setLive(recorder.current.add(sample(ev)));
  };
  const up = (e: ReactPointerEvent<SVGSVGElement>): void => {
    if (pointer.current !== e.pointerId) return;
    pointer.current = null;
    if (surface.current?.hasPointerCapture(e.pointerId)) surface.current.releasePointerCapture(e.pointerId);
    if (!locked && recorder.current?.drawing) finish(recorder.current.end(e.type === 'pointercancel' ? undefined : sample(e)));
  };

  // ---- Keyboard ----
  const where = (p: { x: number; y: number }): string => `${Math.round(p.x)} across, ${Math.round(p.y)} down`;
  const key = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (locked) return;
    const now = performance.now();
    const step = e.shiftKey ? 100 : e.altKey ? 5 : 25;
    const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const delta = moves[e.key];
    if (delta) {
      e.preventDefault();
      const next = { x: Math.min(PAD, Math.max(0, cursor.x + delta[0])), y: Math.min(PAD, Math.max(0, cursor.y + delta[1])) };
      setCursor(next);
      if (penDown && recorder.current?.drawing) setLive(recorder.current.add({ ...next, time: now }));
      setSaid(`${penDown ? 'Drawing. ' : ''}${where(next)}.`);
      return;
    }
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      if (!penDown) {
        setLive(rec(now).begin('keyboard', { ...cursor, time: now }));
        setPenDown(true);
        return setSaid(`Pen down at ${where(cursor)}. Move to draw the stroke; press Space to lift the pen.`);
      }
      setPenDown(false);
      return finish(recorder.current?.end({ ...cursor, time: now }) ?? null);
    }
    if (e.key === 'Backspace' || e.key === 'Delete' || e.key === 'Escape') {
      e.preventDefault();
      if (penDown) {
        recorder.current?.cancel();
        setLive(null);
        setPenDown(false);
        return setSaid('That stroke was dropped.');
      }
      // In a check from memory the last stroke can be taken back. In practice a stroke is checked the moment it is drawn.
      if (!practice && e.key !== 'Escape' && strokes.length > 0) {
        setStrokes(strokes.slice(0, -1));
        setSaid('The last stroke was taken back.');
      }
    }
  };
  const blur = (): void => {
    setFocused(false);
    if (penDown && !locked) {
      setPenDown(false);
      finish(recorder.current?.end() ?? null);
    }
  };

  const restart = (): void => {
    abandon();
    recorder.current = null;
    setStrokes([]);
    setHint(null);
    setSaid('Cleared. Start with the first stroke.');
  };
  const play = (): void => {
    abandon();
    setHint(null);
    setListed(true);
    setPlaying((playing ?? 0) + 1);
    setSaid('Showing the stroke order. Each stroke is listed below, in words.');
    onShown?.();
  };

  const progress = practice ? `${written} of ${count(data.strokes.length, 'stroke', 'strokes')} written` : `${count(strokes.length, 'stroke', 'strokes')} so far`;
  const label = `Writing square${name ? ` for ${name.toLowerCase()}` : ''}. ${progress}.`;
  return (
    <div className="w-full max-w-[340px] space-y-2" data-testid="stroke-pad">
      {name && <p className="text-sm font-semibold">{name}</p>}
      <Paper>
        <div
          role="application"
          aria-roledescription="writing square"
          aria-label={label}
          aria-describedby={help}
          tabIndex={disabled ? -1 : 0}
          onKeyDown={key}
          onFocus={() => setFocused(true)}
          onBlur={blur}
          className="absolute inset-0 rounded-2xl outline-none focus-visible:ring-4 focus-visible:ring-accent/40"
          data-testid="stroke-surface"
        >
          <svg
            ref={surface}
            viewBox={`0 0 ${PAD} ${PAD}`}
            aria-hidden="true"
            className={`size-full touch-none select-none ${locked ? '' : 'cursor-crosshair'}`}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
          >
            <Grid />
            {data && guide === 'outline' && (
              <g data-testid="stroke-outline">
                {data.strokes.map((s, i) => (
                  <StrokeOutline key={i} shape={s} fill={GUIDE} />
                ))}
              </g>
            )}
            {/* In practice a right stroke is filled in as the character's own stroke; what missed is not kept on the paper. */}
            {data && data.strokes.slice(0, written).map((s, i) => <g key={i} data-written=""><StrokeOutline shape={s} fill={INK} /></g>)}
            {!data && strokes.map((s, i) => <Ink key={i} stroke={s} />)}
            {data && hint !== null && data.strokes[hint] && playing === null && (
              <g data-testid="stroke-hint">
                <StrokeOutline shape={data.strokes[hint]} fill={BLUE} opacity={0.55} />
              </g>
            )}
            {data && playing !== null && <OrderPlayer data={data} token={playing} onDone={() => setPlaying(null)} />}
            {live && <Ink stroke={live} live />}
            {focused && !locked && (
              <g data-testid="key-cursor" stroke={BLUE} strokeWidth={4} fill="none">
                <line x1={cursor.x - 30} y1={cursor.y} x2={cursor.x + 30} y2={cursor.y} />
                <line x1={cursor.x} y1={cursor.y - 30} x2={cursor.x} y2={cursor.y + 30} />
                <circle cx={cursor.x} cy={cursor.y} r={penDown ? 9 : 15} fill={penDown ? BLUE : 'none'} />
              </g>
            )}
          </svg>
        </div>
      </Paper>
      <p role="status" aria-live="polite" className="min-h-[2.5rem] text-sm text-muted" data-testid="stroke-status">
        {progress}.{full ? ' This square is full. Start again to write more.' : ''} {said}
      </p>
      <div className="flex flex-wrap gap-2" role="toolbar" aria-label="Writing tools">
        {practice ? (
          <>
            <Button type="button" size="sm" onClick={play} disabled={disabled || playing !== null} data-testid="stroke-show-order">
              <Play className="size-4" aria-hidden /> Show the stroke order
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={restart} disabled={disabled || strokes.length === 0} data-testid="stroke-restart">
              <RotateCcw className="size-4" aria-hidden /> Start again
            </Button>
          </>
        ) : (
          <>
            <Button type="button" size="sm" onClick={() => setStrokes(strokes.slice(0, -1))} disabled={disabled || strokes.length === 0} data-testid="stroke-undo">
              <Undo2 className="size-4" aria-hidden /> Undo
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={restart} disabled={disabled || strokes.length === 0} data-testid="stroke-clear">
              <Trash2 className="size-4" aria-hidden /> Clear
            </Button>
          </>
        )}
      </div>
      {data && listed && <StrokeList data={data} />}
      <p id={help} className="text-sm text-muted">
        Write one stroke at a time with a mouse, a finger or a pen. With the keyboard: tab to the square, move the pen with the arrow keys (hold Shift for bigger steps), press Space to put it down and again to lift it.
        {practice ? ' Each stroke is checked as you finish it.' : ' Backspace takes back the last stroke.'}
      </p>
    </div>
  );
}
