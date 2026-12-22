import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Loader2 } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import type { ActivityDto, ActivityMark, ActivityPart, HowYouLearnDto, LookbackResponses, Part2Responses, Part3Responses } from '@pace/core';
import { nextSpanTrial, type SpanAttempt } from '@pace/core/spans';
import { api } from '../api';
import { SafeSvg } from '../render/Safe';
import { Button, Card, Input, Notice, Textarea } from '../ui';
import { CONFIDENCE } from './Lesson';

type Memory = Extract<ActivityDto, { part: 'memory' }>;
type Pairs = Extract<ActivityDto, { part: 'pairs' }>;
type Delayed = Extract<ActivityDto, { part: 'delayed' }>;
type Flags = Part2Responses['flags'];

/** Tests run the activities faster than a person could; nothing else sets this. */
const speed = (): number => (window as unknown as { __paceSpeed?: number }).__paceSpeed ?? 1;
const pace = (ms: number, slow: boolean): number => (ms * (slow ? 1.6 : 1)) / speed();

/** Counts the times the learner looked away, so the measures can be discounted rather than read as low. */
function useFlags() {
  const flags = useRef<Flags>({ pauses: 0, tabSwitches: 0, timeouts: 0, accommodations: [] });
  useEffect(() => {
    const seen = () => {
      if (document.hidden) flags.current.tabSwitches++;
    };
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  }, []);
  return flags;
}

function Panel({ title, step, children }: { title: string; step?: string; children: ReactNode }) {
  return (
    <Card className="animate-rise">
      <div className="space-y-5" data-testid="activity-panel">
        <div className="flex flex-wrap items-baseline gap-3">
          <h2 className="min-w-0 flex-1 text-xl font-semibold">{title}</h2>
          {step && <span className="text-sm font-semibold text-muted">{step}</span>}
        </div>
        {children}
      </div>
    </Card>
  );
}

/** Shows things one at a time, each for a fixed moment, then says it is done. */
function Show<T>({ items, ms, gap, slow, render, onDone }: { items: T[]; ms: number; gap: number; slow: boolean; render: (item: T) => ReactNode; onDone: () => void }) {
  const [at, setAt] = useState(0);
  const [blank, setBlank] = useState(false);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (at >= items.length) {
      done.current();
      return;
    }
    const timer = setTimeout(
      () => {
        if (blank) {
          setBlank(false);
          setAt(at + 1);
        } else setBlank(true);
      },
      blank ? pace(gap, false) : pace(ms, slow),
    );
    return () => clearTimeout(timer);
  }, [at, blank, items.length, ms, gap, slow]);
  return (
    <div className="flex min-h-40 items-center justify-center rounded-3xl bg-sunken" aria-live="assertive" data-testid="activity-show">
      {at < items.length && !blank ? render(items[at]!) : null}
    </div>
  );
}

const Big = ({ children }: { children: ReactNode }) => <span className="font-display text-5xl font-bold tracking-wide">{children}</span>;
/** An invented symbol on a light tile, so its strokes read the same in both themes. */
const Glyph = ({ svg }: { svg: string }) => (
  <span className="inline-flex size-24 items-center justify-center rounded-2xl bg-white p-3 shadow-card">
    <SafeSvg source={svg} alt="An invented symbol" />
  </span>
);

/** Free recall: every word the learner remembers, in any order. */
function Recall({ label, hint, onSubmit }: { label: string; hint: string; onSubmit: (words: string[], ms: number) => void }) {
  const [text, setText] = useState('');
  const began = useRef(performance.now());
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit(text.split(/[\s,;]+/).filter(Boolean), Math.round(performance.now() - began.current));
  };
  return (
    <form onSubmit={submit} className="space-y-3">
      <p className="text-sm text-muted">{hint}</p>
      <Textarea rows={4} aria-label={label} value={text} onChange={(e) => setText(e.target.value)} autoFocus placeholder="One after another, in any order" data-testid="activity-recall" />
      <Button type="submit" variant="primary" data-testid="activity-recall-done">
        That’s all I remember <ArrowRight className="size-4" aria-hidden />
      </Button>
    </form>
  );
}

/** A digit span: watch, then type. Gets longer while the learner keeps up, and stops after two misses at a length. */
function DigitSpan({ sequences, mode, slow, onDone }: { sequences: Record<number, number[][]>; mode: 'forward' | 'backward'; slow: boolean; onDone: (attempts: SpanAttempt[]) => void }) {
  const [attempts, setAttempts] = useState<SpanAttempt[]>([]);
  const [phase, setPhase] = useState<'ready' | 'showing' | 'answer'>('ready');
  const [typed, setTyped] = useState('');
  const began = useRef(0);
  const trial = nextSpanTrial(sequences, attempts, mode);
  const finished = useRef(false);
  useEffect(() => {
    if (!trial && !finished.current) {
      finished.current = true;
      onDone(attempts);
    }
  });
  if (!trial) return null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setAttempts([...attempts, { length: trial.length, index: trial.index, response: [...typed.replace(/\D/g, '')].map(Number), ms: Math.round(performance.now() - began.current), timedOut: false }]);
    setTyped('');
    setPhase('ready');
  };
  return (
    <div className="space-y-4">
      {phase === 'ready' && (
        <Button variant="primary" onClick={() => setPhase('showing')} autoFocus data-testid="span-show">
          Show me {trial.length} digits
        </Button>
      )}
      {phase === 'showing' && (
        <Show
          key={attempts.length}
          items={trial.sequence}
          ms={900}
          gap={200}
          slow={slow}
          render={(d) => <Big>{d}</Big>}
          onDone={() => {
            began.current = performance.now();
            setPhase('answer');
          }}
        />
      )}
      {phase === 'answer' && (
        <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
          <label className="min-w-0 flex-1 basis-56 space-y-1.5">
            <span className="text-sm font-semibold">{mode === 'forward' ? 'Type them in the same order' : 'Type them in reverse order, last one first'}</span>
            <Input inputMode="numeric" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus data-testid="span-answer" />
          </label>
          <Button type="submit" variant="primary" data-testid="span-submit">
            Done
          </Button>
        </form>
      )}
    </div>
  );
}

/** The same idea with places instead of digits: squares light up, then the learner taps them in order. */
function TapSpan({ sequences, slow, onDone }: { sequences: Record<number, number[][]>; slow: boolean; onDone: (attempts: SpanAttempt[] | 'not_measured') => void }) {
  const [attempts, setAttempts] = useState<SpanAttempt[]>([]);
  const [phase, setPhase] = useState<'ready' | 'showing' | 'answer'>('ready');
  const [lit, setLit] = useState<number | null>(null);
  const [taps, setTaps] = useState<number[]>([]);
  const began = useRef(0);
  const trial = nextSpanTrial(sequences, attempts, 'forward');
  const finished = useRef(false);
  useEffect(() => {
    if (!trial && !finished.current) {
      finished.current = true;
      onDone(attempts);
    }
  });
  // Light the squares one after another.
  useEffect(() => {
    if (phase !== 'showing' || !trial) return;
    let step = 0;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      if (step >= trial.sequence.length * 2) {
        setLit(null);
        began.current = performance.now();
        setPhase('answer');
        return;
      }
      setLit(step % 2 === 0 ? trial.sequence[step / 2]! : null);
      timer = setTimeout(tick, step % 2 === 0 ? pace(650, slow) : pace(250, false));
      step++;
    };
    tick();
    return () => clearTimeout(timer);
    // The sequence is fixed for a trial; attempts.length identifies the trial.
  }, [phase, attempts.length]);
  if (!trial) return null;
  const record = (response: number[]) => {
    setAttempts([...attempts, { length: trial.length, index: trial.index, response, ms: Math.round(performance.now() - began.current), timedOut: false }]);
    setTaps([]);
    setPhase('ready');
  };
  const tap = (cell: number) => {
    if (phase !== 'answer') return;
    const next = [...taps, cell];
    if (next.length >= trial.length) record(next);
    else setTaps(next);
  };
  return (
    <div className="space-y-4">
      <div className="mx-auto grid w-fit grid-cols-3 gap-3" role="group" aria-label="Nine squares">
        {Array.from({ length: 9 }, (_, cell) => (
          <button
            key={cell}
            type="button"
            onClick={() => tap(cell)}
            disabled={phase !== 'answer'}
            aria-label={`Square ${cell + 1}${taps.includes(cell) ? ', tapped' : ''}`}
            className={`size-20 rounded-2xl border-2 transition-colors sm:size-24 ${lit === cell ? 'border-accent bg-cta' : taps.includes(cell) ? 'border-accent bg-accent-soft' : 'border-line bg-sunken'} ${phase === 'answer' ? 'cursor-pointer hover:border-accent' : ''}`}
            data-testid={`tap-${cell}`}
          />
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        {phase === 'ready' && (
          <Button variant="primary" onClick={() => setPhase('showing')} autoFocus data-testid="tap-show">
            Show me {trial.length} squares
          </Button>
        )}
        {phase === 'showing' && <p className="text-muted" role="status">Watch the squares…</p>}
        {phase === 'answer' && (
          <>
            <p className="text-muted" role="status">
              Tap them in the same order. {taps.length} of {trial.length}.
            </p>
            <Button variant="ghost" size="sm" onClick={() => record(taps)} data-testid="tap-lost">
              I’ve lost it
            </Button>
          </>
        )}
        {attempts.length === 0 && phase === 'ready' && (
          <Button variant="ghost" size="sm" onClick={() => onDone('not_measured')} data-testid="tap-skip">
            Skip this one
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * One of the two memory activities (spec/07 §7.2), run from a plan the server made. Everything is
 * timed and recorded here and scored by the server; nothing on this page is marked right or wrong.
 */
export function ActivityPage() {
  const { part = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [activity, setActivity] = useState<ActivityDto | null>(null);
  const start = useMutation({ mutationFn: () => api.startActivity(part as ActivityPart | 'delayed'), onSuccess: setActivity });
  // Milestones are timed by the server. They are sent in order, and the answers wait for them.
  const marks = useRef<Promise<unknown>>(Promise.resolve());
  const mark = (name: ActivityMark) => {
    const id = activity!.id;
    marks.current = marks.current.then(() => api.markActivity(id, name)).catch(() => undefined);
  };
  const finish = useMutation({
    mutationFn: async (responses: Part2Responses | Part3Responses | LookbackResponses) => {
      await marks.current;
      return api.finishActivity(activity!.id, responses);
    },
    onSuccess: (dto: HowYouLearnDto) => {
      qc.setQueryData(['learning-profile'], dto);
      void qc.invalidateQueries({ queryKey: ['today'] });
      void navigate('/learn');
    },
  });
  const begun = useRef(false);
  useEffect(() => {
    if (begun.current) return;
    begun.current = true;
    start.mutate();
    // Started once, when the page opens.
  }, []);

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <Link to="/learn" className="inline-flex items-center gap-1.5 text-sm font-semibold text-muted hover:text-fg">
        Leave, and do this later
      </Link>
      {start.isError && <Notice tone="danger">{(start.error as Error).message}</Notice>}
      {finish.isError && (
        <Notice tone="danger">
          {(finish.error as Error).message}
          <Button size="sm" className="mt-2" onClick={() => finish.mutate(finish.variables!)}>
            Try saving again
          </Button>
        </Notice>
      )}
      {finish.isPending && (
        <p className="flex items-center gap-2 text-muted" role="status">
          <Loader2 className="size-4 animate-spin" aria-hidden /> Saving…
        </p>
      )}
      {/* Once a run has handed over its answers it is not shown again: a failed save is retried with those answers. */}
      {activity?.part === 'memory' && finish.isIdle && <MemoryRun activity={activity} mark={mark} onDone={(r) => finish.mutate(r)} />}
      {activity?.part === 'pairs' && finish.isIdle && <PairsRun activity={activity} mark={mark} onDone={(r) => finish.mutate(r)} />}
      {activity?.part === 'delayed' && finish.isIdle && <DelayedRun activity={activity} mark={mark} onDone={(r) => finish.mutate(r)} />}
    </div>
  );
}

/**
 * The later look-back: a day or so after the memory activities, the word list and the symbols once
 * more. Nothing is shown again, and this window is never sent a word: only the symbols to ask about.
 */
function DelayedRun({ activity, mark, onDone }: { activity: Delayed; mark: (name: ActivityMark) => void; onDone: (responses: LookbackResponses) => void }) {
  const { plan } = activity;
  const flags = useFlags();
  const [stage, setStage] = useState<'intro' | 'words' | 'pairs'>('intro');
  const [words, setWords] = useState<string[]>([]);
  const [at, setAt] = useState(0);
  const [typed, setTyped] = useState('');
  const [answers, setAnswers] = useState<{ pair: number; typed: string }[]>([]);

  if (stage === 'intro') {
    return (
      <Panel title="A look back">
        <p>A day or so ago you learned a list of words and eight symbols. This asks for them once more, without showing them again.</p>
        <p className="text-muted">Most of them fade overnight, for everybody. Nothing here is a score; it gives the app an early look at how fast new things fade for you. About two minutes.</p>
        <Button
          variant="primary"
          size="lg"
          onClick={() => {
            mark(plan.askWordList ? 'words_recall' : 'pairs_recall');
            setStage(plan.askWordList ? 'words' : 'pairs');
          }}
          data-testid="activity-begin"
        >
          Begin <ArrowRight className="size-5" aria-hidden />
        </Button>
      </Panel>
    );
  }
  if (stage === 'words') {
    return (
      <Panel title="The word list">
        <Recall
          label="The words you remember from the list"
          hint="Type any of the twelve words you still remember. A few, or none, is normal after a day."
          onSubmit={(recalled) => {
            setWords(recalled);
            mark('pairs_recall');
            setStage('pairs');
          }}
        />
      </Panel>
    );
  }
  const item = plan.items[at]!;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const next = [...answers, { pair: item.pair, typed: typed.trim() }];
    setTyped('');
    if (at + 1 < plan.items.length) {
      setAnswers(next);
      setAt(at + 1);
      return;
    }
    // The server works out how long ago each was learned from its own record.
    onDone({ words, pairs: next, flags: flags.current });
  };
  return (
    <Panel title="Which word went with it?" step={`${at + 1} of ${plan.items.length}`}>
      <form onSubmit={submit} className="flex flex-wrap items-center gap-5">
        <Glyph svg={item.glyph.svg} />
        <label className="min-w-0 flex-1 basis-48 space-y-1.5">
          <span className="text-sm font-semibold">Its word</span>
          <Input key={`later-${at}`} autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus placeholder="Leave it empty if it won’t come" data-testid="lookback-answer" />
        </label>
        <Button type="submit" variant="primary" data-testid="lookback-next">
          Next
        </Button>
      </form>
    </Panel>
  );
}

/** Part 2: the word list three times, digits forward, digits backward, then the squares. */
function MemoryRun({ activity, mark, onDone }: { activity: Memory; mark: (name: ActivityMark) => void; onDone: (responses: Part2Responses) => void }) {
  const { plan, slow } = activity;
  const flags = useFlags();
  const [stage, setStage] = useState<'intro' | 'study' | 'recall' | 'forward' | 'backward' | 'squares'>('intro');
  const [trial, setTrial] = useState(0);
  const [words, setWords] = useState<Part2Responses['wordTrials']>([]);
  const [forward, setForward] = useState<SpanAttempt[]>([]);
  const [backward, setBackward] = useState<SpanAttempt[]>([]);

  if (stage === 'intro') {
    return (
      <Panel title="Words and patterns">
        <p>Four short things: a list of words shown three times, two rounds of digits, and a pattern of squares. They get harder until they are too hard for anyone, so missing some is the point, not a problem.</p>
        <p className="text-muted">Nothing here is a score. It only sets how much a lesson brings in at once. About five minutes; if you leave, you can start again later with new words.</p>
        <Button variant="primary" size="lg" onClick={() => setStage('study')} data-testid="activity-begin">
          Begin <ArrowRight className="size-5" aria-hidden />
        </Button>
      </Panel>
    );
  }
  if (stage === 'study') {
    return (
      <Panel title="The word list" step={`Time ${trial + 1} of 3`}>
        <p className="text-muted">{trial === 0 ? 'Twelve words, one at a time. Just read each one.' : 'The same twelve words, in a different order.'}</p>
        <Show key={trial} items={plan.studyOrders[trial]!.map((i) => plan.words[i]!)} ms={1500} gap={250} slow={slow} render={(w) => <Big>{w}</Big>} onDone={() => setStage('recall')} />
      </Panel>
    );
  }
  if (stage === 'recall') {
    return (
      <Panel title="The word list" step={`Time ${trial + 1} of 3`}>
        <Recall
          key={trial}
          label="The words you remember"
          hint="Type every word you remember, in any order. Spelling slips are fine."
          onSubmit={(recalled, ms) => {
            setWords([...words, { recalled, ms }]);
            if (trial < 2) {
              setTrial(trial + 1);
              setStage('study');
            } else {
              // The list is learned: its look-back, in the other activity, is timed from here.
              mark('words_done');
              setStage('forward');
            }
          }}
        />
      </Panel>
    );
  }
  if (stage === 'forward') {
    return (
      <Panel title="Digits, in order">
        <p className="text-muted">Digits appear one at a time. Afterwards, type them in the same order. It gets longer each time you keep up, and stops by itself.</p>
        <DigitSpan
          key="forward"
          sequences={plan.digitsForward}
          mode="forward"
          slow={slow}
          onDone={(attempts) => {
            setForward(attempts);
            setStage('backward');
          }}
        />
      </Panel>
    );
  }
  if (stage === 'backward') {
    return (
      <Panel title="Digits, backwards">
        <p className="text-muted">The same, but this time type them in reverse: the last digit first.</p>
        {/* Its own key: otherwise React would carry the first round's answers into this one. */}
        <DigitSpan
          key="backward"
          sequences={plan.digitsBackward}
          mode="backward"
          slow={slow}
          onDone={(attempts) => {
            setBackward(attempts);
            setStage('squares');
          }}
        />
      </Panel>
    );
  }
  return (
    <Panel title="The squares">
      <p className="text-muted">Squares light up one after another. Afterwards, tap them in the same order. If tapping a pattern isn’t workable for you, skip it: it is simply left out, and never counts against you.</p>
      <TapSpan sequences={plan.spatial} slow={slow} onDone={(spatial) => onDone({ wordTrials: words, forward, backward, spatial, flags: flags.current })} />
    </Panel>
  );
}

/** Part 3: eight invented symbols and their words, twice; the word list again; a short reflection; the symbols once more. */
function PairsRun({ activity, mark, onDone }: { activity: Pairs; mark: (name: ActivityMark) => void; onDone: (responses: Part3Responses) => void }) {
  const { plan, slow, askWordList } = activity;
  const flags = useFlags();
  const [stage, setStage] = useState<'intro' | 'study' | 'test' | 'words' | 'reflect' | 'again'>('intro');
  const [cycle, setCycle] = useState(0);
  const [at, setAt] = useState(0);
  const [typed, setTyped] = useState('');
  const [cycles, setCycles] = useState<Part3Responses['pairCycles']>([]);
  const [current, setCurrent] = useState<Part3Responses['pairCycles'][number]['answers']>([]);
  const [delayedWords, setDelayedWords] = useState<string[]>([]);
  const [reflection, setReflection] = useState<NonNullable<Part3Responses['reflection']>>({ energy: null, easy: '', fun: '' });
  const [again, setAgain] = useState<{ pair: number; typed: string }[]>([]);
  const began = useRef(performance.now());

  if (stage === 'intro') {
    return (
      <Panel title="Symbols and words">
        <p>Eight made-up symbols, each with a word. You see them, then each symbol comes back alone and you type its word and say how sure you are. Twice through, then two short look-backs.</p>
        <p className="text-muted">Nobody gets them all the first time. Nothing here is a score; it shows how your sense of “I know this” lines up with what you remember. About four minutes.</p>
        <Button variant="primary" size="lg" onClick={() => setStage('study')} data-testid="activity-begin">
          Begin <ArrowRight className="size-5" aria-hidden />
        </Button>
      </Panel>
    );
  }
  if (stage === 'study') {
    return (
      <Panel title="Symbols and words" step={`Time ${cycle + 1} of 2`}>
        <p className="text-muted">Each symbol with its word. Just look.</p>
        <Show
          key={cycle}
          items={plan.studyOrders[cycle]!.map((i) => plan.pairs[i]!)}
          ms={3000}
          gap={300}
          slow={slow}
          render={(p) => (
            <span className="flex items-center gap-5">
              <Glyph svg={p.glyph.svg} />
              <span className="text-3xl font-bold">{p.word}</span>
            </span>
          )}
          onDone={() => {
            began.current = performance.now();
            setAt(0);
            setStage('test');
          }}
        />
      </Panel>
    );
  }
  if (stage === 'test') {
    const pair = plan.testOrders[cycle]![at]!;
    const answer = (confidence: 90 | 70 | 50 | 25 | null) => {
      const answers = [...current, { pair, typed: typed.trim(), confidence, ms: Math.round(performance.now() - began.current) }];
      setTyped('');
      began.current = performance.now();
      if (at + 1 < plan.testOrders[cycle]!.length) {
        setCurrent(answers);
        setAt(at + 1);
        return;
      }
      setCycles([...cycles, { answers }]);
      setCurrent([]);
      if (cycle === 0) {
        setCycle(1);
        setStage('study');
      } else {
        mark('pairs_done');
        if (askWordList) mark('words_recall');
        setStage(askWordList ? 'words' : 'reflect');
      }
    };
    return (
      <Panel title="Which word goes with it?" step={`${at + 1} of ${plan.testOrders[cycle]!.length}`}>
        <div className="flex flex-wrap items-center gap-5">
          <Glyph svg={plan.pairs[pair]!.glyph.svg} />
          <label className="min-w-0 flex-1 basis-48 space-y-1.5">
            <span className="text-sm font-semibold">Its word</span>
            <Input key={`${cycle}-${at}`} autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus placeholder="Leave it empty if it won’t come" data-testid="pair-answer" />
          </label>
        </div>
        <div className="space-y-2">
          <p className="text-sm font-semibold">How sure are you?</p>
          <div className="flex flex-wrap gap-2">
            {CONFIDENCE.map(([value, label]) => (
              <Button key={value} onClick={() => answer(value as 90 | 70 | 50 | 25)} data-testid={`pair-confidence-${value}`}>
                {label}
              </Button>
            ))}
            <Button variant="ghost" onClick={() => answer(null)}>
              Skip
            </Button>
          </div>
        </div>
      </Panel>
    );
  }
  if (stage === 'words') {
    return (
      <Panel title="The word list, once more">
        <Recall
          label="The words you remember from the list"
          hint="Earlier you learned a list of twelve words. Type any you still remember. A few is normal."
          onSubmit={(recalled) => {
            setDelayedWords(recalled);
            setStage('reflect');
          }}
        />
      </Panel>
    );
  }
  if (stage === 'reflect') {
    return (
      <Panel title="A moment to look back">
        <fieldset className="space-y-2">
          <legend className="font-semibold">How is your energy right now?</legend>
          <div className="flex gap-2">
            {([1, 2, 3, 4, 5] as const).map((value) => (
              <label key={value} className="flex-1 cursor-pointer">
                <input type="radio" name="energy" className="peer sr-only" checked={reflection.energy === value} onChange={() => setReflection({ ...reflection, energy: value })} aria-label={`${value} of 5${value === 1 ? ', flat' : value === 5 ? ', full' : ''}`} />
                <span className="flex min-h-11 items-center justify-center rounded-full border border-line text-sm font-semibold text-muted transition-colors peer-checked:border-accent peer-checked:bg-cta peer-checked:text-cta-fg peer-focus-visible:ring-4 peer-focus-visible:ring-accent/30 hover:bg-sunken peer-checked:hover:bg-cta">
                  {value}
                </span>
              </label>
            ))}
          </div>
          <div className="flex justify-between text-xs font-medium text-muted" aria-hidden>
            <span>Flat</span>
            <span>Full</span>
          </div>
        </fieldset>
        <label className="block space-y-1.5">
          <span className="font-semibold">What felt easy?</span>
          <Input value={reflection.easy} maxLength={300} onChange={(e) => setReflection({ ...reflection, easy: e.target.value })} data-testid="reflect-easy" />
        </label>
        <label className="block space-y-1.5">
          <span className="font-semibold">What was fun, if anything?</span>
          <Input value={reflection.fun} maxLength={300} onChange={(e) => setReflection({ ...reflection, fun: e.target.value })} />
        </label>
        <Button
          variant="primary"
          onClick={() => {
            mark('pairs_recall');
            setAt(0);
            setStage('again');
          }}
          data-testid="reflect-done"
        >
          Next <ArrowRight className="size-4" aria-hidden />
        </Button>
      </Panel>
    );
  }
  const pair = plan.delayedPairOrder[at]!;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const answers = [...again, { pair, typed: typed.trim() }];
    setTyped('');
    if (at + 1 < plan.delayedPairOrder.length) {
      setAgain(answers);
      setAt(at + 1);
      return;
    }
    // The server fills in the two delays from its own timing of the run.
    onDone({ pairCycles: cycles, delayed: { words: delayedWords, pairs: answers, wordDelayMs: null, pairDelayMs: null }, reflection, flags: flags.current });
  };
  return (
    <Panel title="The symbols, one last time" step={`${at + 1} of ${plan.delayedPairOrder.length}`}>
      <form onSubmit={submit} className="flex flex-wrap items-center gap-5">
        <Glyph svg={plan.pairs[pair]!.glyph.svg} />
        <label className="min-w-0 flex-1 basis-48 space-y-1.5">
          <span className="text-sm font-semibold">Its word</span>
          <Input key={`again-${at}`} autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus placeholder="Leave it empty if it won’t come" data-testid="pair-again" />
        </label>
        <Button type="submit" variant="primary" data-testid="pair-again-next">
          Next
        </Button>
      </form>
    </Panel>
  );
}
