// The answer form for stroke-order practice (spec/10 §10.7), and how an answer is shown afterwards.
// A learner writes each character on its own square. One who cannot draw the strokes may choose
// them in turn from a list in place of drawing (which stroke comes next, and which way it is drawn),
// or skip; a skip is never counted against them.
//
// Everything here is drawn from what the server sent. In a check from memory the browser has no
// stroke data at all until the answer has been graded, and the candidates to choose from arrive
// only once the learner asks for them, in a shuffled order that says nothing about the real one.
import { Play } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { LessonResponse } from '@pace/core';
import type { Stroke } from '@pace/core/canvas';
import { missWords, OUTLINE_TRANSFORM, PAD, type StrokeCandidate, type StrokeChar, type StrokeFinding, type StrokePick, type StrokePublic, type StrokeResponse, type StrokeReveal, type StrokeVerdict } from '@pace/core/handwriting';
import { Button, Notice } from '../ui';
import { BLUE, Grid, Ink, INK, OrderPlayer, Paper, StrokeList, StrokeNumbers, StrokeOutline, StrokePad, WRONG } from './StrokePad';

export const isStrokeResponse = (r: { type: string } | null | undefined): r is StrokeResponse => r?.type === 'handwriting_stroke';

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
/** A, B, … Z, then A2, B2, …: the name a candidate goes by on screen. It says nothing about the stroke's place in the order. */
const letter = (n: number): string => `${String.fromCharCode(65 + (n % 26))}${n >= 26 ? Math.floor(n / 26) + 1 : ''}`;

function CandidateShape({ c, fill, opacity }: { c: StrokeCandidate; fill: string; opacity?: number }) {
  return (
    <g transform={OUTLINE_TRANSFORM} fill={fill} opacity={opacity}>
      {c.outline.map((d, i) => (
        <path key={i} d={d} />
      ))}
    </g>
  );
}

interface ChooseProps {
  candidates: StrokeCandidate[];
  /** The character's strokes, while practicing: each choice is then checked at once. */
  data: StrokeChar | null;
  name: string | null;
  disabled: boolean;
  /** Every choice made, in order. In practice that includes the ones that missed. */
  onChange: (picks: StrokePick[]) => void;
  /** Choices to start with, in a check from memory: what a sitting saved before a pause or a reload. */
  initial?: StrokePick[];
}

/** Choosing in place of drawing: the finished shape is shown, and the learner says which stroke comes next and which way it is drawn. */
function ChoosePad({ candidates, data, name, disabled, onChange, initial }: ChooseProps) {
  // Only choices that name a candidate still on offer, each once: from memory every choice is placed.
  const kept = (): StrokePick[] => (data ? [] : (initial ?? []).filter((p, i, all) => candidates.some((c) => c.key === p.key) && all.findIndex((x) => x.key === p.key) === i));
  const [picks, setPicks] = useState<StrokePick[]>(kept);
  /** The candidates placed on the character so far, by key, in order. In practice only the right ones are placed. */
  const [placed, setPlaced] = useState<string[]>(() => kept().map((p) => p.key));
  const [selected, setSelected] = useState<string | null>(null);
  const [said, setSaid] = useState('');
  const group = useId();
  const practice = data !== null;
  const left = candidates.filter((c) => !placed.includes(c.key));
  const chosen = candidates.find((c) => c.key === selected) ?? null;
  const name_of = (c: StrokeCandidate): string => letter(candidates.indexOf(c));

  const record = (next: StrokePick[], nowPlaced: string[]): void => {
    setPicks(next);
    setPlaced(nowPlaced);
    setSelected(null);
    onChange(next);
  };
  const choose = (c: StrokeCandidate, way: 'a' | 'b'): void => {
    const next = [...picks, { key: c.key, way }];
    if (!data) {
      // From memory: the choice is placed and nothing is said about it.
      record(next, [...placed, c.key]);
      return setSaid(`Stroke ${name_of(c)} placed as number ${placed.length + 1}.`);
    }
    const expected = placed.length;
    const drew = c.index ?? -1;
    const verdict: StrokeVerdict =
      drew !== expected ? { ok: false, expected, drew, miss: drew > expected ? 'order' : 'done' } : way !== c.forward ? { ok: false, expected, drew, miss: 'backwards' } : { ok: true, expected, drew, miss: null };
    record(next, verdict.ok ? [...placed, c.key] : placed);
    setSaid(verdict.ok && expected + 1 === data.strokes.length ? `${missWords(data, verdict)} The character is finished.` : missWords(data, verdict));
  };
  const undo = (): void => {
    if (placed.length === 0) return;
    record(picks.slice(0, -1), placed.slice(0, -1));
    setSaid('The last choice was taken back.');
  };

  const total = candidates.length;
  const progress = `${placed.length} of ${count(total, 'stroke', 'strokes')} placed`;
  return (
    <div className="w-full max-w-[340px] space-y-2" data-testid="stroke-choose">
      {name && <p className="text-sm font-semibold">{name}</p>}
      <Paper>
        <div role="img" aria-label={`The finished character${name ? ` (${name.toLowerCase()})` : ''}. ${progress}. The strokes still to place are lettered: ${left.map((c) => `${name_of(c)}, ${c.label}`).join('; ') || 'none'}.`} className="absolute inset-0">
          <svg viewBox={`0 0 ${PAD} ${PAD}`} aria-hidden="true" className="size-full">
            <Grid />
            {candidates.map((c) => (
              <CandidateShape key={c.key} c={c} fill={placed.includes(c.key) ? INK : c.key === selected ? BLUE : '#c3c9d6'} />
            ))}
            <g fontFamily="system-ui, sans-serif" fontWeight={700} fontSize={38} textAnchor="middle">
              {left.map((c) => (
                <g key={c.key}>
                  <circle cx={c.at[0]} cy={c.at[1]} r={32} fill="#ffffff" stroke={c.key === selected ? BLUE : '#334155'} strokeWidth={4} />
                  <text x={c.at[0]} y={c.at[1] + 13} fill={c.key === selected ? BLUE : '#1e293b'}>
                    {name_of(c)}
                  </text>
                </g>
              ))}
            </g>
          </svg>
        </div>
      </Paper>
      <p role="status" aria-live="polite" className="min-h-[2.5rem] text-sm text-muted" data-testid="stroke-status">
        {progress}. {said}
      </p>
      {left.length > 0 && (
        <fieldset className="space-y-2" disabled={disabled}>
          <legend className="text-sm font-semibold">{placed.length === 0 ? 'Which stroke is written first?' : 'Which stroke comes next?'}</legend>
          {/* One to a line, and free to wrap: a label can be longer than a phone is wide. */}
          <div className="flex flex-col items-stretch gap-2">
            {left.map((c) => (
              <Button key={c.key} type="button" size="sm" className="h-auto min-h-11 justify-start whitespace-normal py-2 text-left" variant={c.key === selected ? 'primary' : 'secondary'} aria-pressed={c.key === selected} onClick={() => setSelected(c.key === selected ? null : c.key)} data-testid={`stroke-candidate-${c.key}`}>
                {name_of(c)}: {c.label}
              </Button>
            ))}
          </div>
        </fieldset>
      )}
      {chosen && (
        <fieldset className="space-y-2 rounded-2xl border border-line bg-panel px-3 py-3" disabled={disabled} aria-labelledby={`${group}-way`} data-testid="stroke-way">
          <legend id={`${group}-way`} className="px-1 text-sm font-semibold">
            Which way is stroke {name_of(chosen)} drawn?
          </legend>
          <div className="flex flex-col items-stretch gap-2">
            {(['a', 'b'] as const).map((way) => (
              <Button key={way} type="button" size="sm" className="h-auto min-h-11 justify-start whitespace-normal py-2 text-left" onClick={() => choose(chosen, way)} data-testid={`stroke-way-${way}`}>
                {chosen.ways[way][0]!.toUpperCase()}
                {chosen.ways[way].slice(1)}
              </Button>
            ))}
          </div>
        </fieldset>
      )}
      {!practice && (
        <Button type="button" size="sm" variant="ghost" onClick={undo} disabled={disabled || placed.length === 0} data-testid="stroke-choose-undo">
          Take back the last choice
        </Button>
      )}
    </div>
  );
}

interface AnswerProps {
  stroke: StrokePublic;
  /** `practice`: checked stroke by stroke, with help to hand. `verify`: written from memory and handed in once. */
  mode: 'practice' | 'verify';
  busy: boolean;
  onSubmit: (response: LessonResponse) => void;
  /** Other buttons for this place: a hint, "just tell me". */
  extra?: ReactNode;
  /** "I don't know", where a blank answer is allowed. */
  onDontKnow?: () => void;
  /** In a check from memory: asks the server for the strokes to choose from. Left out, choosing is not offered there. */
  onAlternative?: () => void;
  /**
   * What "Can't draw this?" offers besides choosing the strokes. Left out: a skip that is never
   * counted, as in a lesson. With `run`, that is done in place of a skip (placement asks the same
   * thing in writing; a transfer question shows its written form). Null: nothing (an exam has no skip).
   */
  instead?: { label: string; note: string; run?: () => void } | null;
  /** Said with the offer to choose the strokes, where choosing has a rule of its own (an exam). */
  chooseNote?: string;
  /** What a sitting saved for this question, to start from. Only in a check from memory. */
  initial?: StrokeResponse | null;
  /** Called with the answer as it stands whenever what is drawn or chosen changes, so a sitting can save it as the learner goes. */
  onDraft?: (response: StrokeResponse) => void;
}

const SKIP: { label: string; note: string; run?: () => void } = { label: 'Skip this one', note: 'Either way is fine. A skip is recorded as not measured, and it does not count against you.' };

/** The answer form: a square for each character, or the strokes to choose from, and what is offered in place of either. */
export function StrokeAnswer({ stroke, mode, busy, onSubmit, extra, onDontKnow, onAlternative, instead, chooseNote, initial, onDraft }: AnswerProps) {
  const many = stroke.count > 1;
  const [drawn, setDrawn] = useState<Stroke[][]>(() => stroke.characters.map((_, i) => (stroke.choosing ? [] : (initial?.characters[i]?.strokes ?? []))));
  const [picked, setPicked] = useState<StrokePick[][]>(() => stroke.characters.map((_, i) => (stroke.choosing ? (initial?.characters[i]?.picks ?? []) : [])));
  const [shown, setShown] = useState(0);
  const [choosingHere, setChoosingHere] = useState(false);
  const [open, setOpen] = useState(false);
  const panel = useId();
  const practice = mode === 'practice';
  // While practicing the candidates are already here, so the switch is made on the page. From memory, the server is asked.
  const choosing = practice ? choosingHere : stroke.choosing;
  // Choosing is always to hand while practicing. From memory it is asked of the server, where the place allows it.
  const canChoose = practice || !!onAlternative;
  const other = instead === undefined ? SKIP : instead;
  const skip = (): void => (other?.run ? other.run() : onSubmit({ type: 'handwriting_stroke', characters: [], skipped: true }));
  /** While practicing: the other way of answering, started afresh. What was drawn or chosen so far is dropped, so nothing unseen is ever sent. */
  const switchTo = (choose: boolean): void => {
    setDrawn(stroke.characters.map(() => []));
    setPicked(stroke.characters.map(() => []));
    setChoosingHere(choose);
  };

  const set = <T,>(list: T[][], index: number, value: T[]): T[][] => list.map((x, i) => (i === index ? value : x));
  const given = choosing ? picked.some((p) => p.length > 0) : drawn.some((d) => d.length > 0);
  const answer = (): StrokeResponse => ({
    type: 'handwriting_stroke',
    characters: stroke.characters.map((_, i) => (choosing ? { strokes: [], picks: picked[i] ?? [] } : { strokes: drawn[i] ?? [] })),
    ...(shown > 0 ? { shown } : {}),
  });
  const submit = (): void => onSubmit(answer());
  // A sitting that saves as the learner goes is told of every change.
  const drafted = useRef(onDraft);
  drafted.current = onDraft;
  const current = useRef(answer);
  current.current = answer;
  useEffect(() => {
    if (stroke.available) drafted.current?.(current.current());
  }, [drawn, picked, stroke.available]);

  if (!stroke.available) {
    return (
      <div className="space-y-3" data-testid="stroke-unavailable">
        <Notice tone="warn" title="This can’t be checked on this computer">
          <p>
            The stroke data for this character is not installed, so your writing could not be checked. That is a fault in the app’s set-up, not in you.{' '}
            {other ? (other.run ? other.note : 'You can skip this one; it does not count against you.') : 'It is recorded as not measured, and never as a wrong answer.'}
          </p>
        </Notice>
        <div className="flex flex-wrap gap-2">
          {other && (
            <Button type="button" onClick={skip} disabled={busy} data-testid="stroke-skip">
              {other.label}
            </Button>
          )}
          {extra}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3" data-testid="stroke-answer">
      <p className="text-sm text-muted">
        {choosing
          ? `${many ? `There are ${stroke.count} characters. For each one, say` : 'Say'} which stroke comes next and which way it is drawn, until every stroke is placed.`
          : `${many ? `Write ${stroke.count} characters, one in each square` : 'Write the character in the square'}, one stroke at a time${practice && stroke.guide === 'outline' ? ', over the faint outline' : ''}.`}
      </p>
      <div className="flex flex-wrap gap-5">
        {stroke.characters.map((c, i) => {
          const name = many ? `Character ${i + 1} of ${stroke.count}` : null;
          return choosing && c.candidates ? (
            <ChoosePad key={`choose-${i}`} candidates={c.candidates} data={practice ? c.data : null} name={name} disabled={busy} onChange={(picks) => setPicked((all) => set(all, i, picks))} initial={practice ? undefined : picked[i]} />
          ) : (
            <StrokePad key={`draw-${i}`} data={practice ? c.data : null} guide={stroke.guide} name={name} disabled={busy} onChange={(strokes) => setDrawn((all) => set(all, i, strokes))} onShown={() => setShown((n) => n + 1)} initial={practice ? undefined : drawn[i]} />
          );
        })}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="primary" disabled={busy || !given} onClick={submit} data-testid={practice ? 'check-answer' : 'submit-verify'}>
          {practice ? 'Check my writing' : choosing ? 'Submit my choices' : 'Submit my writing'}
        </Button>
        {extra}
        {onDontKnow && (
          <Button type="button" variant="ghost" onClick={onDontKnow} disabled={busy} data-testid="dont-know">
            I don’t know
          </Button>
        )}
      </div>
      {/* Nothing is offered once the strokes are being chosen where there is no skip and no way back (an exam). */}
      {((canChoose && (!choosing || practice)) || other) && (
        <div className="space-y-3">
          <Button type="button" variant="ghost" size="sm" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)} data-testid="stroke-instead">
            Can’t draw this?
          </Button>
          {open && (
            <div id={panel} className="space-y-3 rounded-2xl border border-line bg-panel px-4 py-3.5" data-testid="stroke-instead-panel">
              {!choosing && canChoose && (
                <>
                  <p className="font-semibold">Choose the strokes instead</p>
                  <p className="text-sm">
                    You are shown the finished character with its strokes lettered. For each stroke you say which comes next and which way it is drawn: left to right, top to bottom, and so on. No drawing is needed, and every choice is a
                    button.
                    {!practice && ' It shows you the shape of the character, so it checks the order and the direction only.'}
                    {chooseNote ? ` ${chooseNote}` : ''}
                  </p>
                </>
              )}
              <div className="flex flex-wrap gap-2">
                {!choosing && canChoose && (
                  <Button type="button" disabled={busy} onClick={() => (practice ? switchTo(true) : onAlternative?.())} data-testid="stroke-use-choices">
                    Choose the strokes instead
                  </Button>
                )}
                {choosing && practice && (
                  <Button type="button" disabled={busy} onClick={() => switchTo(false)} data-testid="stroke-use-drawing">
                    Go back to drawing
                  </Button>
                )}
                {other && (
                  <Button type="button" variant="ghost" disabled={busy} onClick={skip} data-testid="stroke-skip">
                    {other.label}
                  </Button>
                )}
              </div>
              {other && <p className="text-sm text-muted">{other.note}</p>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** How a character is written, from the stroke data: its strokes numbered where each one starts, a button that plays the order, and every stroke in words. */
export function StrokeShown({ characters }: { characters: StrokeChar[] }) {
  const [playing, setPlaying] = useState<{ index: number; token: number } | null>(null);
  return (
    <div className="space-y-2" data-testid="stroke-shown">
      <p className="text-sm font-semibold">How it is written</p>
      <div className="flex flex-wrap gap-5">
        {characters.map((c, i) => (
          <div key={i} className="w-full max-w-[340px] space-y-2">
            <Paper>
              <div role="img" aria-label={`${c.char}: ${count(c.strokes.length, 'stroke', 'strokes')}, numbered where each one starts. Each stroke is listed in words below.`} className="absolute inset-0">
                <svg viewBox={`0 0 ${PAD} ${PAD}`} aria-hidden="true" className="size-full">
                  <Grid />
                  {c.strokes.map((s, n) => (
                    <StrokeOutline key={n} shape={s} fill={playing?.index === i ? '#d5d9e2' : INK} />
                  ))}
                  {playing?.index === i ? <OrderPlayer data={c} token={playing.token} onDone={() => setPlaying(null)} /> : <StrokeNumbers strokes={c.strokes} />}
                </svg>
              </div>
            </Paper>
            <Button type="button" size="sm" onClick={() => setPlaying({ index: i, token: (playing?.token ?? 0) + 1 })} disabled={playing !== null} data-testid="stroke-play">
              <Play className="size-4" aria-hidden /> Play the stroke order
            </Button>
            <StrokeList data={c} />
          </div>
        ))}
      </div>
    </div>
  );
}

const findingColor = (f: StrokeFinding | undefined): string => (!f || f.result === 'right' ? INK : WRONG);

/** A stroke-order answer that was given, shown as it was. Once graded, each stroke the check found wrong is drawn in red and said in words, beside how the character is written. */
export function StrokeGiven({ response, reveal }: { response: StrokeResponse; reveal?: StrokeReveal | null }) {
  if (response.skipped) return <>Skipped.</>;
  const chose = response.characters.some((c) => (c.picks?.length ?? 0) > 0);
  const drew = response.characters.some((c) => c.strokes.length > 0);
  return (
    <div className="space-y-3" data-testid="stroke-given">
      {!chose && !drew && <p>I don’t know.</p>}
      {chose && <p>You chose the strokes in turn: {count(response.characters.reduce((n, c) => n + (c.picks?.length ?? 0), 0), 'choice', 'choices')}.</p>}
      {drew && (
        <div className="flex flex-wrap gap-5">
          {response.characters.map((c, i) => {
            const findings = reveal?.characters[i]?.findings;
            const wrong = findings?.filter((f) => f.result !== 'right').length ?? 0;
            const said = `What you wrote${response.characters.length > 1 ? ` for character ${i + 1}` : ''}: ${count(c.strokes.length, 'stroke', 'strokes')}, numbered in the order you made them.${findings ? ` ${wrong === 0 ? 'None is marked.' : `${count(wrong, 'stroke is', 'strokes are')} marked in red; each is described below.`}` : ''}`;
            return (
              <div key={i} className="w-full max-w-[340px]">
                <Paper>
                  <div role="img" aria-label={said} className="absolute inset-0">
                    <svg viewBox={`0 0 ${PAD} ${PAD}`} aria-hidden="true" className="size-full">
                      <Grid />
                      {c.strokes.map((s, n) => (
                        <Ink key={n} stroke={s} color={findingColor(findings?.[n])} />
                      ))}
                      <StrokeNumbers strokes={c.strokes.map((s) => ({ median: [[s.points[0]![0], s.points[0]![1]] as [number, number]] }))} color={(n) => (findings ? findingColor(findings[n]) : '#334155')} />
                    </svg>
                  </div>
                </Paper>
              </div>
            );
          })}
        </div>
      )}
      {reveal && reveal.detail.length > 0 && (
        <ul className="list-disc space-y-1 pl-6 text-sm" data-testid="stroke-findings">
          {reveal.detail.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      )}
      {reveal && <StrokeShown characters={reveal.characters.map((c) => c.data)} />}
    </div>
  );
}
