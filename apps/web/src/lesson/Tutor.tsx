import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowUp, MessageCircle, NotebookPen, RotateCcw, ShieldCheck, Square, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { TutorAskDto, TutorButton, TutorCardDto, TutorEvent, TutorThreadDto } from '@pace/core';
import { api, streamTutorAt, type TutorSend } from '../api';
import { SafeMarkdown } from '../render/Safe';
import { Notice } from '../ui';
import { CodeAsk, ConfidenceAsk, TutorCards, TutorKept } from './TutorCards';

const BUTTONS: [TutorButton, string][] = [
  ['explain_differently', 'Explain differently'],
  ['confused', 'I’m confused'],
  ['too_easy', 'Too easy'],
  ['example', 'Give me an example'],
  ['just_tell_me', 'Just tell me'],
];

interface Live {
  /** What the learner said, or null when the turn was started by the app (a snippet's output going back). */
  said: string | null;
  text: string;
  notes: string[];
  cards: TutorCardDto[];
}

function Bubble({ role, children }: { role: 'learner' | 'tutor'; children: React.ReactNode }) {
  return (
    <div className={role === 'learner' ? 'flex justify-end' : 'flex justify-start'}>
      <div className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-[15px] ${role === 'learner' ? 'bg-accent text-accent-fg' : 'bg-sunken text-fg'}`}>{children}</div>
    </div>
  );
}

const Notes = ({ notes }: { notes: string[] }) =>
  notes.length === 0 ? null : (
    <ul className="space-y-0.5 pl-1 text-xs font-medium text-muted">
      {notes.map((n, i) => (
        <li key={i}>{n}</li>
      ))}
    </ul>
  );

interface PanelProps {
  /** `/api/lessons/<id>` or `/api/reviews/<id>`: the tutor's routes hang off it. */
  base: string;
  /** What the reads are cached under. It changes with the step, because the step decides what help is allowed. */
  cacheKey: readonly unknown[];
  /** The step or question on screen. A reply still being written when it changes is stopped: it was about the one before. */
  stepId: string | undefined;
  /** What the panel says when a step is closed to help, and when nothing has been said yet. */
  protectedLine: string;
  emptyLine: string;
  unavailableLine: string;
  onPlaceChanged?: () => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * The tutor: a panel that floats over the corner of the window (and spans the bottom of a narrow
 * one). The reply appears as it is written; anything that would give a protected answer away has
 * already been held back by the server. Widgets, notation and the "how sure" picker are the app's
 * own components, drawn from data the server checked.
 */
function Panel({ base, cacheKey, stepId, protectedLine, emptyLine, unavailableLine, onPlaceChanged, open, onOpenChange }: PanelProps) {
  const qc = useQueryClient();
  const setOpen = onOpenChange;
  const [draft, setDraft] = useState('');
  const [live, setLive] = useState<Live | null>(null);
  const [ask, setAsk] = useState<TutorAskDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [kept, setKept] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const busy = useRef(false);
  /** Counts turns and step changes. A turn that is no longer the newest may not touch what is on screen. */
  const turn = useRef(0);
  const scroller = useRef<HTMLDivElement>(null);
  const key = ['tutor', ...cacheKey];
  const thread = useQuery({
    queryKey: key,
    queryFn: () => api.tutorAt(base),
    enabled: open,
    // A question the learner asked for is checked in the background: look again until its check is over.
    refetchInterval: (query) => (query.state.data?.reviewItems.some((item) => item.status === 'checking') ? 2500 : false),
  });
  const clear = useMutation({ mutationFn: () => api.clearTutorAt(base), onSuccess: (dto) => qc.setQueryData(key, dto) });
  const refresh = useCallback(() => void qc.invalidateQueries({ queryKey: ['tutor'] }), [qc]);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [thread.data, live, kept]);
  // A reply still being written is dropped when the panel goes away, and when the learner moves to another step.
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => {
    // What was being said, drawn or asked belonged to the step before: it leaves the screen at once,
    // and the turn it came from can no longer put anything back.
    turn.current++;
    abort.current?.abort();
    abort.current = null;
    busy.current = false;
    setLive(null);
    setAsk(null);
  }, [stepId]);
  // The server says what the tutor is waiting on, so a reload shows the same question again.
  useEffect(() => {
    if (!live) setAsk(thread.data?.ask ?? null);
  }, [thread.data, live]);

  const send = useCallback(
    async (body: TutorSend, said: string | null) => {
      if (busy.current) return;
      busy.current = true;
      const mine = ++turn.current;
      const current = (): boolean => turn.current === mine;
      setError(null);
      setAsk(null);
      setLive({ said, text: '', notes: [], cards: [] });
      const controller = new AbortController();
      abort.current = controller;
      let next: TutorAskDto | null = null;
      try {
        await streamTutorAt(base, body, controller.signal, (event: TutorEvent) => {
          if (!current()) return;
          if (event.type === 'text') setLive((l) => (l ? { ...l, text: l.text + event.text } : l));
          else if (event.type === 'tool') {
            if (event.note) setLive((l) => (l ? { ...l, notes: [...l.notes, event.note] } : l));
            // "Just tell me" changes the lesson itself: the answer is now shown there.
            if (event.name === 'mark_told') onPlaceChanged?.();
          } else if (event.type === 'show') setLive((l) => (l ? { ...l, cards: [...l.cards, event.card] } : l));
          else if (event.type === 'ask') next = event.ask;
          else if (event.type === 'error') setError(event.kind === 'cancelled' ? null : event.message);
        });
      } catch (e) {
        if (current() && !controller.signal.aborted) setError((e as Error).message);
      } finally {
        if (current()) abort.current = null;
        await qc.invalidateQueries({ queryKey: ['tutor'] });
        // A turn the learner has moved on from changes nothing: not the reply on screen, not the question asked.
        if (current()) {
          busy.current = false;
          setLive(null);
          setAsk(next);
        }
      }
    },
    [base, onPlaceChanged, qc],
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    // While a reply is still being written nothing is sent, and what was typed stays in the box.
    if (!text || live || ask) return;
    setDraft('');
    void send({ text }, text);
  };
  const ran = useCallback((run: { status: string; stdout: string; stderr: string }) => ask && void send({ answer: { id: ask.id, run } }, null), [ask, send]);

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="kb-clear fixed right-4 bottom-4 z-30 inline-flex min-h-12 items-center gap-2 rounded-full bg-ink px-5 font-semibold text-ink-fg shadow-lift transition-transform hover:-translate-y-0.5"
        data-testid="tutor-open"
      >
        <MessageCircle className="size-5" aria-hidden /> Ask the tutor
      </button>
    );
  }

  const data: TutorThreadDto | undefined = thread.data;
  const protectedNow = data?.assistance === 'after_grading';
  const waiting = !!live || !!ask;
  return (
    <section
      aria-label="Tutor"
      className="kb-clear fixed right-0 bottom-0 z-30 flex h-[min(36rem,82vh)] w-full flex-col border border-line bg-panel shadow-lift sm:right-4 sm:bottom-4 sm:w-[26rem] sm:rounded-3xl max-sm:rounded-t-3xl"
      data-testid="tutor-panel"
    >
      <header className="flex items-center gap-1 border-b border-line px-4 py-3">
        <MessageCircle className="size-5 text-accent" aria-hidden />
        <h2 className="flex-1 pl-1 text-lg font-semibold">{kept ? 'What the tutor keeps' : 'Tutor'}</h2>
        <button
          className="flex size-9 items-center justify-center rounded-full text-muted hover:bg-sunken hover:text-fg"
          onClick={() => setKept((k) => !k)}
          aria-pressed={kept}
          title={kept ? 'Back to the conversation' : 'What the tutor keeps'}
          aria-label={kept ? 'Back to the conversation' : 'What the tutor keeps'}
          data-testid="tutor-kept-toggle"
        >
          {kept ? <ArrowLeft className="size-4" aria-hidden /> : <NotebookPen className="size-4" aria-hidden />}
        </button>
        {!kept && (
          <button className="flex size-9 items-center justify-center rounded-full text-muted hover:bg-sunken hover:text-fg disabled:opacity-40" onClick={() => clear.mutate()} disabled={waiting || clear.isPending || !data?.messages.length} title="Start a new conversation" aria-label="Start a new conversation" data-testid="tutor-clear">
            <RotateCcw className="size-4" aria-hidden />
          </button>
        )}
        <button className="flex size-9 items-center justify-center rounded-full text-muted hover:bg-sunken hover:text-fg" onClick={() => setOpen(false)} aria-label="Close the tutor" data-testid="tutor-close">
          <X className="size-4" aria-hidden />
        </button>
      </header>

      {kept ? (
        <div ref={scroller} tabIndex={0} role="region" aria-label="What the tutor keeps" className="flex-1 overflow-y-auto px-4 py-3 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
          {data ? <TutorKept data={data} onChanged={refresh} /> : <p className="text-sm text-muted">Loading…</p>}
        </div>
      ) : (
        <>
          {/* A long conversation scrolls, so the list can take the keyboard's focus and be scrolled with the arrow keys. */}
          <div ref={scroller} tabIndex={0} role="log" aria-label="Conversation with the tutor" className="flex-1 space-y-3 overflow-y-auto px-4 py-3 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent" aria-live="polite" data-testid="tutor-messages">
            {protectedNow && (
              <p className="flex items-start gap-2 rounded-2xl bg-accent-soft px-3 py-2 text-sm text-fg" data-testid="tutor-protected">
                <ShieldCheck className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />
                {protectedLine}
              </p>
            )}
            {data && data.messages.length === 0 && !live && <p className="text-sm text-muted">{emptyLine}</p>}
            {data?.messages.map((m) => (
              <div key={m.id} className="space-y-1.5">
                {(m.role === 'learner' || m.text || m.cards.length === 0) && <Bubble role={m.role}>{m.role === 'tutor' ? <SafeMarkdown source={m.text || '…'} /> : m.text}</Bubble>}
                {m.role === 'tutor' && <TutorCards cards={m.cards} disabled={!!live} onChanged={refresh} />}
                {m.role === 'tutor' && <Notes notes={m.notes} />}
              </div>
            ))}
            {live && (
              <div className="space-y-1.5">
                {live.said !== null && <Bubble role="learner">{live.said}</Bubble>}
                <Bubble role="tutor">{live.text ? <SafeMarkdown source={live.text} /> : <span className="text-muted">Thinking…</span>}</Bubble>
                {/* What the turn drew is shown at once; it can be used once the turn is stored. */}
                <TutorCards cards={live.cards} disabled onChanged={refresh} />
                <Notes notes={live.notes} />
              </div>
            )}
            {(error ?? thread.error) && <Notice tone="danger">{error ?? (thread.error as Error).message}</Notice>}
            {data && !data.available && <Notice>{unavailableLine}</Notice>}
          </div>

          <div className="space-y-2 border-t border-line px-3 py-3">
            {ask && !live ? (
              ask.kind === 'confidence' ? (
                <ConfidenceAsk busy={!!live} onPick={(value, label) => void send({ answer: { id: ask.id, confidence: value } }, label)} />
              ) : (
                <CodeAsk ask={ask} onDone={ran} />
              )
            ) : (
              <>
                <div className="flex flex-wrap gap-1.5">
                  {BUTTONS.map(([button, label]) => (
                    <button
                      key={button}
                      onClick={() => void send({ button }, label)}
                      disabled={waiting || !data?.available}
                      className="min-h-8 rounded-full border border-line px-3 text-xs font-semibold text-fg transition-colors hover:border-fg/25 hover:bg-sunken disabled:opacity-45"
                      data-testid={`tutor-${button}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <form onSubmit={submit} className="flex items-end gap-2">
                  <textarea
                    aria-label="Message the tutor"
                    rows={1}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) submit(e);
                    }}
                    maxLength={2000}
                    placeholder="Ask a question…"
                    className="max-h-32 min-h-11 flex-1 resize-none rounded-2xl border border-line bg-panel px-3.5 py-2.5 text-[15px] placeholder:text-muted/80 focus:border-accent focus:ring-4 focus:ring-accent/15 focus:outline-none"
                  />
                  {live ? (
                    <button type="button" onClick={() => abort.current?.abort()} className="flex size-11 shrink-0 items-center justify-center rounded-full border border-line text-fg hover:bg-sunken" aria-label="Stop the reply" data-testid="tutor-stop">
                      <Square className="size-4" aria-hidden />
                    </button>
                  ) : (
                    <button type="submit" disabled={!draft.trim() || !data?.available || waiting} className="flex size-11 shrink-0 items-center justify-center rounded-full bg-cta text-cta-fg hover:bg-cta-hover disabled:opacity-45" aria-label="Send" data-testid="tutor-send">
                      <ArrowUp className="size-5" aria-hidden />
                    </button>
                  )}
                </form>
              </>
            )}
          </div>
        </>
      )}
    </section>
  );
}

/** The tutor beside a lesson. */
export function TutorPanel({ lessonId, stepId, onLessonChanged, open, onOpenChange }: { lessonId: string; stepId: string | undefined; onLessonChanged: () => void; open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Panel
      base={`/api/lessons/${lessonId}`}
      // The step decides what help is allowed, so the thread is read again when the step changes.
      cacheKey={[lessonId, stepId]}
      stepId={stepId}
      protectedLine="This step is yours to try first. The tutor can explain what the question is asking; hints and answers open up once you’ve answered."
      emptyLine="Ask about anything on this step. The tutor will get you thinking rather than hand over the answer, because what you work out yourself is what stays."
      unavailableLine="Start the lesson to talk to the tutor."
      onPlaceChanged={onLessonChanged}
      open={open}
      onOpenChange={onOpenChange}
    />
  );
}

/**
 * The tutor beside a review question. A review is a check from memory: until the answer is graded
 * the tutor is told the question and nothing else, and what it said about earlier questions is not
 * on screen. `stepKey` changes when the question or its state does.
 */
export function ReviewTutorPanel({ sessionId, itemId, stepKey, open, onOpenChange }: { sessionId: string; itemId: string; stepKey: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Panel
      base={`/api/reviews/${sessionId}`}
      cacheKey={['review', sessionId, stepKey]}
      stepId={itemId}
      protectedLine="This is a check from memory, so it is yours to answer first. The tutor can say what the question is asking; explanations open up once your answer is graded."
      emptyLine="Ask about this question. Before your answer is graded the tutor can only say what is being asked; afterwards it can explain."
      unavailableLine="There is no review question on screen to ask about."
      open={open}
      onOpenChange={onOpenChange}
    />
  );
}
