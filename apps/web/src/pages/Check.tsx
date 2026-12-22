import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import type { LessonAction, ProbePlayDto, StepView, TodayDto } from '@pace/core';
import { api } from '../api';
import { SafeMarkdown } from '../render/Safe';
import { Button, ButtonLink, Card, Notice, Textarea } from '../ui';
import { STEP_ICON, STEP_LABEL, StepBody } from './Lesson';

const MODES: TodayDto['mode'][] = ['quick', 'standard', 'deep'];

/** What a check with recaps calls its steps: the lesson's own names for them promise a lesson. */
const RECAP_LABEL: Partial<Record<StepView['type'], string>> = { predict: 'Practice', explain: 'A short recap', read: 'How that practice problem works out' };

/**
 * A practice problem of a check with recaps: answered once, and nothing is said about how it went until the end.
 * The lesson's own step for a first try promises "Show me how it works" next; here the other problem comes next.
 */
function ColdProblem({ step, act, busy }: { step: Extract<StepView, { type: 'predict' }>; act: (a: LessonAction) => void; busy: boolean }) {
  const [text, setText] = useState('');
  const answer = step.attempts[0];
  const waiting = step.current && !answer;
  return (
    <div className="space-y-3" data-testid="cold-problem">
      <SafeMarkdown source={step.prompt_md} />
      {answer && (
        <div className="rounded-2xl bg-sunken px-4 py-3" data-testid="cold-answer">
          <span className="text-sm font-semibold text-muted">Your answer</span>
          <div className="whitespace-pre-wrap">{answer.noIdea ? 'No idea yet. That is a fine answer here.' : answer.text}</div>
        </div>
      )}
      {waiting &&
        (step.response_kind === 'choice' && step.choices.length > 0 ? (
          <div className="flex flex-wrap gap-2" role="group" aria-label="Your answer">
            {step.choices.map((c) => (
              <Button key={c} onClick={() => act({ type: 'commit', text: c })} disabled={busy} data-testid="cold-choice">
                {c}
              </Button>
            ))}
            <Button variant="ghost" onClick={() => act({ type: 'commit', noIdea: true })} disabled={busy} data-testid="cold-no-idea">
              I have no idea
            </Button>
          </div>
        ) : (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (text.trim()) act({ type: 'commit', text });
            }}
          >
            <Textarea aria-label="Your answer" rows={2} value={text} onChange={(e) => setText(e.target.value)} />
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="primary" disabled={busy || !text.trim()} data-testid="cold-submit">
                That’s my answer
              </Button>
              <Button type="button" variant="ghost" onClick={() => act({ type: 'commit', noIdea: true })} disabled={busy} data-testid="cold-no-idea">
                I have no idea
              </Button>
            </div>
          </form>
        ))}
      {step.current && answer && (
        <div className="space-y-2">
          <p className="text-sm text-muted">Noted. How it works out is shown at the end of the check.</p>
          <Button variant="primary" onClick={() => act({ type: 'continue' })} disabled={busy} data-testid="continue">
            Carry on <ArrowRight className="size-4" aria-hidden />
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * "Need more information", the written kind: two short practice problems on ideas the learner already knows, each
 * followed by a question from memory. Two of its three designs ask both problems first, once each, and then give
 * each idea a short recap before its question; how the problems work out is shown at the end. Its steps are a
 * lesson's steps, shown by the lesson's own parts where they fit, and nothing on the page says what a check is
 * looking at.
 */
export function QuickCheckPage() {
  const { probeId = '' } = useParams();
  const [params] = useSearchParams();
  // The session Today was set to when the check was opened. A link without one is treated as an ordinary session.
  const mode = MODES.find((m) => m === params.get('mode')) ?? 'standard';
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ['probe', probeId], queryFn: () => api.probe(probeId) });
  const store = (dto: ProbePlayDto) => {
    qc.setQueryData(['probe', probeId], dto);
    void qc.invalidateQueries({ queryKey: ['today'] });
  };
  const start = useMutation({ mutationFn: () => api.startProbe(probeId, mode), onSuccess: store });
  const action = useMutation({ mutationFn: (a: LessonAction) => api.actProbe(probeId, a), onSuccess: store });
  // A recap is held for a few seconds before the learner can carry on from it. The server says for how long, and
  // refuses an early "Continue" whatever this page does; the page only keeps the button from being pressed for nothing.
  const [held, setHeld] = useState(false);
  const holdMs = query.data?.holdMs ?? 0;
  const heldStep = query.data?.view?.steps.find((s) => s.current)?.id;
  useEffect(() => {
    if (holdMs <= 0) return setHeld(false);
    setHeld(true);
    const timer = setTimeout(() => setHeld(false), holdMs + 150);
    return () => clearTimeout(timer);
  }, [holdMs, heldStep, query.dataUpdatedAt]);
  const currentRef = useRef<HTMLLIElement>(null);
  const currentId = query.data?.view?.steps.find((s) => s.current)?.id;
  // Each new step is brought into view, so the page never moves on out of sight.
  useEffect(() => {
    currentRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [currentId]);

  if (query.isLoading) return <p className="text-muted">Loading…</p>;
  if (query.isError || !query.data) {
    return (
      <div className="space-y-3">
        <Notice tone="danger">{(query.error as Error | null)?.message ?? 'That check could not be loaded.'}</Notice>
        <Link to="/" className="text-accent underline">
          Back to Today
        </Link>
      </div>
    );
  }
  const check = query.data;
  const view = check.view;
  // A question from memory is answered with the earlier steps out of sight. They return once the answer is in.
  const now = view?.steps.find((s) => s.current);
  const recalling = now?.type === 'verify' && now.phase === 'answer';
  const shown = view ? (recalling ? view.steps.filter((s) => s.current) : view.steps) : [];

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <header className="space-y-3">
        <Link to="/" className="inline-flex min-h-6 items-center gap-1.5 text-sm font-semibold text-muted hover:text-fg">
          <ArrowLeft className="size-4" aria-hidden /> Today
        </Link>
        <h1 className="text-[1.9rem] leading-tight font-bold sm:text-[2.2rem]">A quick check</h1>
        {check.skillTitle && <p className="text-muted">From {check.skillTitle}</p>}
      </header>

      {view && (
        <div className="sticky top-0 z-10 -mx-2 flex items-center gap-3 rounded-b-2xl bg-bg/85 px-2 py-2.5 backdrop-blur">
          <div
            className="h-2.5 flex-1 overflow-hidden rounded-full bg-sunken"
            role="progressbar"
            aria-valuenow={view.total ? Math.round((view.position / view.total) * 100) : 0}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Progress through the check"
          >
            <div className="h-full rounded-full bg-linear-to-r from-accent to-accent-2 transition-[width] duration-500 ease-out" style={{ width: `${view.total ? (view.position / view.total) * 100 : 0}%` }} />
          </div>
          <span className="text-sm font-semibold text-muted tabular-nums">{view.completed ? 'Finished' : `Step ${Math.min(view.position + 1, view.total)} of ${view.total}`}</span>
        </div>
      )}

      {!view && (
        <Card className="animate-rise">
          <div className="space-y-4" data-testid="check-intro">
            {check.status === 'ready' ? (
              <>
                <div className="text-[17px]">
                  <SafeMarkdown source={check.intro} />
                </div>
                {check.recap && <p className="text-muted">First come the two practice problems, answered once each. How they work out is shown at the end.</p>}
                <p className="text-muted">Nothing here changes when your reviews come due. You can stop at any point.</p>
                <div className="flex flex-wrap gap-3">
                  <Button variant="primary" size="lg" onClick={() => start.mutate()} disabled={start.isPending} data-testid="start-check">
                    {start.isPending ? 'Starting…' : 'Start'} <ArrowRight className="size-5" aria-hidden />
                  </Button>
                  <ButtonLink to="/">Not now</ButtonLink>
                </div>
              </>
            ) : check.status === 'writing' ? (
              <p>This check is still being written. It will be on Today when it is ready.</p>
            ) : (
              <>
                <p>This check is no longer on offer.</p>
                <ButtonLink to="/" variant="primary">
                  Back to Today
                </ButtonLink>
              </>
            )}
            {start.isError && <Notice tone="danger">{(start.error as Error).message}</Notice>}
          </div>
        </Card>
      )}

      {view && recalling && view.steps.length > 1 && (
        <p className="rounded-2xl bg-sunken px-4 py-3 text-muted" data-testid="recall-note">
          The earlier steps are tucked away while you answer this one from memory. They come back as soon as your answer is in.
        </p>
      )}
      {view && (
        <ol className="space-y-5" data-testid="check-steps">
          {shown.map((step, i) => {
            const Icon = STEP_ICON[step.type];
            const label = [shown[i - 1]?.nodeKey !== step.nodeKey ? step.nodeTitle : '', (check.recap ? RECAP_LABEL[step.type] : undefined) ?? STEP_LABEL[step.type]].filter(Boolean).join(' · ');
            const holding = held && step.current && step.type === 'explain';
            return (
              <li key={step.id} ref={step.current ? currentRef : undefined} aria-current={step.current ? 'step' : undefined} className="scroll-mt-16">
                <Card className={step.current ? 'animate-rise shadow-lift ring-2 ring-accent/35' : 'opacity-85 shadow-none'}>
                  {label && (
                    <p className="mb-3 flex items-center gap-2 text-xs font-bold tracking-wider text-muted uppercase">
                      <span className={`flex size-7 items-center justify-center rounded-full ${step.current ? 'bg-cta text-cta-fg' : 'bg-sunken text-muted'}`} aria-hidden>
                        <Icon className="size-4" />
                      </span>
                      {label}
                    </p>
                  )}
                  {step.type === 'predict' && check.recap ? (
                    <ColdProblem step={step} act={(a) => action.mutate(a)} busy={action.isPending} />
                  ) : (
                    <StepBody step={step} act={(a) => action.mutate(a)} busy={action.isPending || holding} />
                  )}
                  {holding && (
                    <p className="mt-3 text-sm text-muted" data-testid="recap-hold">
                      Take a moment with this one. You can carry on in a few seconds.
                    </p>
                  )}
                </Card>
              </li>
            );
          })}
        </ol>
      )}
      <div aria-live="polite">{action.isError && <Notice tone="danger">{(action.error as Error).message}</Notice>}</div>

      {view?.completed && (
        <Card className="animate-pop">
          <div className="space-y-4" data-testid="check-done">
            <Notice tone="ok" title="That’s the check">
              Thank you. It counted as practice, and it helps the app teach you better. Your reviews come due exactly as they did before.
            </Notice>
            <div className="flex flex-wrap gap-3">
              <ButtonLink to="/" variant="primary">
                Back to Today
              </ButtonLink>
              <ButtonLink to="/learn">How you learn</ButtonLink>
            </div>
          </div>
        </Card>
      )}
    </div>
  );
}
