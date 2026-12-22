// The quick check at the start of a unit (spec/09 §9.4, stage B): a few questions on what the
// learner may already know, so that it is not taught again. No timer, no hints, no tutor, and no
// mark: afterwards the page says in words what will be gone over briefly and what is taught in full.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Loader2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import type { ExerciseResponse, UnitCheckDto } from '@pace/core';
import { api } from '../api';
import { emptyResponse, ExerciseInput, hasAnswer } from '../lesson/ExerciseInput';
import { Badge, Button, ButtonLink, Card, Notice, PageHeader } from '../ui';
import { Question } from './Lesson';
import { gapBefore, gapLessonToOpen, gapPreparing, gapWhy, GoOnWithout } from './UnitCheckLines';

const dayOf = (ms: number): string => new Date(ms).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });

/** Puts the keyboard at the top of what just appeared, so the next Tab reaches its first control. */
function useFocusOnMount<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => ref.current?.focus(), []);
  return ref;
}

/** The check beside a course's first lesson: what it is for, and that nothing waits for it. */
function StartIntro({ check, onStart, onSkip, busy }: { check: UnitCheckDto; onStart: () => void; onSkip: () => void; busy: boolean }) {
  return (
    <Card>
      <div className="space-y-4" data-testid="unit-check-intro">
        <p className="text-[17px]">Your course starts above its first level. This quick check asks about what your starting level takes for granted from the levels beneath it.</p>
        <ul className="list-disc space-y-1.5 pl-5 text-muted">
          <li>{check.questions === 1 ? 'One short question.' : `${check.questions} short questions.`} There is no timer.</li>
          <li>Nothing is marked while you answer. “I don’t know” is a fine answer, and better than a guess.</li>
          <li data-testid="unit-check-asks-below">If something is not in place yet, it is gone over first, before you go further. If it all is, nothing changes.</li>
          <li data-testid="unit-check-no-wait">Your lesson does not wait for this. You can start it now and come back, or skip the check.</li>
        </ul>
        <div className="flex flex-wrap gap-3">
          <Button variant="primary" onClick={onStart} disabled={busy} data-testid="unit-check-start">
            Start the check <ArrowRight className="size-4" aria-hidden />
          </Button>
          <Button variant="ghost" onClick={onSkip} disabled={busy} data-testid="unit-check-skip">
            Skip it and carry on with the course
          </Button>
        </div>
      </div>
    </Card>
  );
}

function Intro({ check, onStart, onSkip, busy }: { check: UnitCheckDto; onStart: () => void; onSkip: () => void; busy: boolean }) {
  if (check.atStart) return <StartIntro check={check} onStart={onStart} onSkip={onSkip} busy={busy} />;
  return (
    <Card>
      <div className="space-y-4" data-testid="unit-check-intro">
        <p className="text-[17px]">A quick check before this unit, so you are not taught what you already know.</p>
        <ul className="list-disc space-y-1.5 pl-5 text-muted">
          <li>{check.questions === 1 ? 'One short question.' : `${check.questions} short questions.`} There is no timer.</li>
          <li>Nothing is marked while you answer. “I don’t know” is a fine answer, and better than a guess.</li>
          <li>What you already know is not given a lesson. It comes back in a short review a few days later, to make sure.</li>
          {check.asksBelow && (
            <li data-testid="unit-check-asks-below">
              {check.questions === 1 ? 'The question is' : 'Part of it is'} about an earlier level that this unit builds on. If something there is not in place yet, it is gone over first.
            </li>
          )}
          <li>You can stop at any point. Whatever was not asked is simply taught.</li>
        </ul>
        <div className="flex flex-wrap gap-3">
          <Button variant="primary" onClick={onStart} disabled={busy} data-testid="unit-check-start">
            Start the check <ArrowRight className="size-4" aria-hidden />
          </Button>
          <Button variant="ghost" onClick={onSkip} disabled={busy} data-testid="unit-check-skip">
            Skip it and teach me the whole unit
          </Button>
        </div>
      </div>
    </Card>
  );
}

function Asking({
  check,
  onAnswer,
  onRegrade,
  onStop,
  busy,
}: {
  check: UnitCheckDto;
  onAnswer: (body: { itemId: string; response?: ExerciseResponse; idk?: boolean }) => void;
  onRegrade: () => void;
  onStop: () => void;
  busy: boolean;
}) {
  const q = check.question!;
  const e = q.exercise;
  const [value, setValue] = useState<ExerciseResponse>(() => emptyResponse(e));
  const top = useFocusOnMount<HTMLDivElement>();
  return (
    <Card>
      <div className="space-y-4" data-testid="unit-check-question">
        <div ref={top} tabIndex={-1} className="flex flex-wrap items-center gap-2 outline-none" aria-label={`Question ${q.number} of ${check.questions}`}>
          <Badge tone="accent">
            Question {q.number} of {check.questions}
          </Badge>
        </div>
        <div className="text-lg">
          <Question exercise={e} />
        </div>
        {check.awaitingGrade ? (
          busy ? (
            <p className="flex items-center gap-2 text-muted">
              <Loader2 className="size-4 animate-spin" aria-hidden /> Checking…
            </p>
          ) : (
            // Reached when the check failed, or the page was reopened before it came back.
            <Notice tone="warn" title="Not checked yet">
              <p>{check.pendingError ?? 'Your answer is saved, but its check hasn’t come back.'}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button size="sm" onClick={onRegrade} data-testid="unit-check-regrade">
                  Check it again
                </Button>
                {/* Also when the check never came back (the app was closed in the middle of it): the learner is never kept here. */}
                <Button size="sm" variant="ghost" onClick={onStop}>
                  Stop here
                </Button>
              </div>
            </Notice>
          )
        ) : (
          <>
            <p className="text-sm text-muted">No hints here, and nothing is marked until the end. “I don’t know” is a fine answer, and better than a guess.</p>
            <ExerciseInput exercise={e} value={value} onChange={setValue} disabled={busy} />
            <div className="flex flex-wrap gap-3">
              <Button variant="primary" onClick={() => onAnswer({ itemId: e.id, response: value })} disabled={busy || !hasAnswer(value)} data-testid="unit-check-submit">
                Submit
              </Button>
              <Button onClick={() => onAnswer({ itemId: e.id, idk: true })} disabled={busy} data-testid="unit-check-idk">
                I don’t know
              </Button>
              <Button variant="ghost" onClick={onStop} disabled={busy} data-testid="unit-check-stop">
                {check.answered > 0 ? 'Stop here' : 'Skip the check'}
              </Button>
            </div>
          </>
        )}
      </div>
    </Card>
  );
}

/** Where the learner goes from here: the next lesson of the course, once it is written. */
function NextLesson({ check }: { check: UnitCheckDto }) {
  const next = check.nextLesson;
  return (
    <div className="flex flex-wrap items-center gap-3" data-testid="unit-check-next">
      {next && (next.status === 'ready' || next.status === 'started') ? (
        <ButtonLink to={`/lessons/${next.id}`} variant="primary" data-testid="unit-check-lesson">
          {next.status === 'started' ? 'Carry on with your lesson' : 'Start the next lesson'} <ArrowRight className="size-4" aria-hidden />
        </ButtonLink>
      ) : next ? (
        <p className="flex items-center gap-2 text-muted" data-testid="unit-check-writing">
          <Loader2 className="size-4 animate-spin" aria-hidden /> Your next lesson, “{next.title}”, is being written. It takes a few minutes.
        </p>
      ) : null}
      <ButtonLink to={`/skills/${check.skillId}`}>Back to the course</ButtonLink>
    </div>
  );
}

/** What the check found about earlier levels: what is gone over first and why, and what is already in place. Words only. */
function Below({ check }: { check: UnitCheckDto }) {
  const below = check.result?.below;
  if (!below || (below.gaps.length === 0 && below.inPlace.length === 0)) return null;
  return (
    <section aria-labelledby="unit-check-below" data-testid="unit-check-below">
      <h3 id="unit-check-below" className="text-xs font-bold tracking-wider text-muted uppercase">
        From an earlier level
      </h3>
      {below.gaps.length > 0 && (
        <ul className="mt-2 space-y-2">
          {below.gaps.map((gap) => {
            const open = gapLessonToOpen(gap);
            return (
              <li key={gap.id} className="space-y-1.5 rounded-2xl bg-accent-soft/60 px-4 py-3" data-testid="unit-check-gap">
                <p className="font-semibold">{gap.statement}</p>
                {gap.stage === 'dropped' ? (
                  <p className="text-sm">
                    {gap.reason === 'unreadable'
                      ? 'Your answer to the question about this could not be read, so it says nothing either way. Nothing changes, and it is not asked again.'
                      : gap.reason === 'learner'
                      ? 'This was not in place in the check. You chose to go on without going over it, so the unit carries on as planned.'
                      : gap.reason === 'nothing_found'
                        ? 'This was not in place in the check, but the earlier level holds nothing that teaches it. The unit carries on as planned.'
                        : 'This was not in place in the check, but going over it could not be prepared. The unit carries on as planned.'}
                  </p>
                ) : (
                  <>
                    <p className="text-sm">
                      {gapWhy()} So it is gone over first, before {gap.unitUnderWay ? gapBefore(gap) : `“${gap.unitTitle}” starts`}
                      {gap.stage === 'done' ? '. That is done now.' : '.'}
                    </p>
                    {gap.stage === 'preparing' && (
                      <>
                        <p className="flex items-start gap-2 text-sm">
                          <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin" aria-hidden />
                          <span>{gapPreparing(gap)} You do not have to wait here: your reviews and a lesson you are in carry on.</span>
                        </p>
                        <div className="flex flex-wrap items-center gap-3">
                          <GoOnWithout checkId={check.id} skillId={check.skillId} gapId={gap.id} />
                        </div>
                      </>
                    )}
                    {gap.stage === 'to_take' && (
                      <>
                        <ul className="list-disc space-y-0.5 pl-5 text-sm" data-testid="unit-check-gap-lessons">
                          {gap.lessons.map((l) => (
                            <li key={l.id}>
                              {l.title}
                              {l.status === 'done' ? ' (done)' : ''}
                            </li>
                          ))}
                        </ul>
                        {/* The button below the result leads to the same lesson when it is what comes next: one button is enough. */}
                        <div className="flex flex-wrap items-center gap-3">
                          {open && open.id !== check.nextLesson?.id && (
                            <ButtonLink to={`/lessons/${open.id}`} size="sm" variant="primary" data-testid="unit-check-gap-lesson">
                              {open.status === 'started' ? 'Carry on with it' : 'Start it'} <ArrowRight className="size-4" aria-hidden />
                            </ButtonLink>
                          )}
                          {/* Not wanted after all: one button takes the lessons that have not been started out of the course again. */}
                          {gap.canDrop && <GoOnWithout checkId={check.id} skillId={check.skillId} gapId={gap.id} />}
                        </div>
                      </>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {below.inPlace.length > 0 && (
        <p className="mt-2 text-muted" data-testid="unit-check-in-place">
          You showed that {below.inPlace.length === 1 ? 'this is' : 'these are'} in place, so nothing changes: {below.inPlace.map((t) => `“${t}”`).join(' and ')}
        </p>
      )}
    </section>
  );
}

function Outcome({ check }: { check: UnitCheckDto }) {
  const r = check.result!;
  const top = useFocusOnMount<HTMLHeadingElement>();
  return (
    <Card>
      <div className="animate-rise space-y-5" data-testid="unit-check-result">
        <div>
          <h2 ref={top} tabIndex={-1} className="font-display text-2xl font-bold outline-none">
            What happens next
          </h2>
          {r.stoppedEarly && (
            <p className="mt-1 text-muted">
              {check.atStart ? 'You stopped before the end. What you were not asked about may come up in a later check.' : 'You stopped before the end. What you were not asked about is taught in full.'}
            </p>
          )}
        </div>
        <Below check={check} />
        {/* The check beside a course's first lesson asks nothing about the unit's own concepts, so it says nothing about them. */}
        {!check.atStart && r.brief.length > 0 && (
          <section aria-labelledby="unit-check-brief" data-testid="unit-check-brief">
            <h3 id="unit-check-brief" className="text-xs font-bold tracking-wider text-muted uppercase">
              Gone over briefly
            </h3>
            <p className="mt-1 text-muted">You showed you already know {r.brief.length === 1 ? 'this' : 'these'}, so {r.brief.length === 1 ? 'it gets' : 'they get'} no lesson.</p>
            <ul className="mt-2 space-y-2">
              {r.brief.map((c) => (
                <li key={c.key} className="rounded-2xl bg-ok-soft/60 px-4 py-3">
                  <p className="font-semibold">{c.title}</p>
                  <p className="text-sm">
                    {c.recapIn ? `The lesson “${c.recapIn}” opens with a short reminder of it. ` : ''}
                    {c.reviewDueAt ? `A short review on ${dayOf(c.reviewDueAt)} checks that it holds.` : 'A short review in a few days checks that it holds.'} If it does not, it is taught after all.
                  </p>
                </li>
              ))}
            </ul>
          </section>
        )}
        {!check.atStart && (
          <section aria-labelledby="unit-check-full" data-testid="unit-check-full">
            <h3 id="unit-check-full" className="text-xs font-bold tracking-wider text-muted uppercase">
              Taught in full
            </h3>
            {r.full.length > 0 ? (
              <ul className="mt-2 space-y-2">
                {r.full.map((c) => (
                  <li key={c.key} className="rounded-2xl bg-sunken/70 px-4 py-3 font-semibold">
                    {c.title}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-1 text-muted">Nothing in this unit needs a lesson.</p>
            )}
          </section>
        )}
        {check.atStart && (
          <p className="text-muted" data-testid="unit-check-start-note">
            The lessons of “{check.unitTitle}” are taught as planned: this check asked nothing about them.
          </p>
        )}
        <NextLesson check={check} />
      </div>
    </Card>
  );
}

export function UnitCheckPage() {
  const { checkId = '' } = useParams();
  const qc = useQueryClient();
  const [begun, setBegun] = useState(false);
  const query = useQuery({
    queryKey: ['unit-check', checkId],
    queryFn: () => api.unitCheck(checkId),
    // Questions, and afterwards the next lesson, arrive from background work.
    refetchInterval: (q) => {
      const d = q.state.data;
      const preparing = !!d?.result?.below?.gaps.some((g) => g.stage === 'preparing' || (g.stage === 'to_take' && !g.lessons.some((l) => l.status === 'ready' || l.status === 'started')));
      const waiting = d && (preparing || d.status === 'preparing' || (d.status !== 'ready' && d.nextLesson && d.nextLesson.status !== 'ready' && d.nextLesson.status !== 'started'));
      return waiting ? 1500 : false;
    },
  });
  const store = (dto: UnitCheckDto) => {
    qc.setQueryData(['unit-check', checkId], dto);
    if (dto.status !== 'ready') {
      void qc.invalidateQueries({ queryKey: ['today'] });
      void qc.invalidateQueries({ queryKey: ['skill', dto.skillId] });
    }
  };
  const answer = useMutation({
    mutationFn: (body: { itemId: string; response?: ExerciseResponse; idk?: boolean }) => api.unitCheckAnswer(checkId, body),
    onSuccess: store,
    // A refused answer means the screen was behind: show what the server has now.
    onError: () => void qc.invalidateQueries({ queryKey: ['unit-check', checkId] }),
  });
  const regrade = useMutation({ mutationFn: () => api.unitCheckRegrade(checkId), onSuccess: store });
  const leave = useMutation({ mutationFn: () => api.unitCheckLeave(checkId), onSuccess: store });
  const error = (query.error ?? answer.error ?? regrade.error ?? leave.error) as Error | null;
  const check = query.data;

  if (query.isLoading) return <p className="text-muted">Loading…</p>;
  if (!check) {
    return (
      <div className="space-y-3">
        <Notice tone="danger">{error?.message ?? 'That check could not be loaded.'}</Notice>
        <Link to="/" className="text-accent underline">
          Back to Today
        </Link>
      </div>
    );
  }
  const busy = answer.isPending || regrade.isPending || leave.isPending;
  const asking = check.status === 'ready' && !!check.question && (begun || check.answered > 0 || check.awaitingGrade);

  return (
    <div className="mx-auto max-w-3xl space-y-6" data-testid="unit-check">
      <Link to={`/skills/${check.skillId}`} className="inline-flex items-center gap-1.5 text-sm font-semibold text-muted hover:text-fg">
        <ArrowLeft className="size-4" aria-hidden /> {check.skillTitle}
      </Link>
      {check.atStart ? (
        <PageHeader eyebrow="As your course starts" title="A quick check on what your starting level builds on" />
      ) : (
        <PageHeader eyebrow="Before the next unit" title={`A quick check before “${check.unitTitle}”`} />
      )}

      {check.status === 'preparing' && (
        <Card>
          <div className="space-y-3" data-testid="unit-check-preparing">
            <p className="flex items-center gap-2 text-muted">
              <Loader2 className="size-4 animate-spin" aria-hidden /> The questions are being written and checked. This takes a minute or two.
            </p>
            <p className="text-sm text-muted">
              {check.atStart
                ? 'You do not have to wait. Your lesson does not depend on this check: you can start it now and come back.'
                : 'You do not have to wait. If they are not ready when you get to this unit, it is simply taught in full.'}
            </p>
            <Button variant="ghost" onClick={() => leave.mutate()} disabled={busy} data-testid="unit-check-skip">
              {check.atStart ? 'Skip it and carry on with the course' : 'Skip it and teach me the whole unit'}
            </Button>
          </div>
        </Card>
      )}

      {check.status === 'ready' && !asking && <Intro check={check} onStart={() => setBegun(true)} onSkip={() => leave.mutate()} busy={busy} />}
      {asking && <Asking key={check.question!.exercise.id} check={check} onAnswer={(body) => answer.mutate(body)} onRegrade={() => regrade.mutate()} onStop={() => leave.mutate()} busy={busy} />}

      {check.status === 'done' && check.result && <Outcome check={check} />}
      {(check.status === 'passed_over' || check.status === 'not_ready') && (
        <Card>
          <div className="space-y-4" data-testid="unit-check-closed">
            <p className="text-[17px]">
              {check.atStart
                ? check.status === 'passed_over'
                  ? 'You skipped this check. Nothing changes: the course carries on as planned.'
                  : 'This check is no longer on offer. Nothing changes: the course carries on as planned, and what it would have asked may come up in a later check.'
                : check.status === 'passed_over'
                  ? 'You skipped this check. The unit is taught in full.'
                  : 'This check is not on offer: its questions were not ready in time. The unit is taught in full.'}
            </p>
            <NextLesson check={check} />
          </div>
        </Card>
      )}

      <div aria-live="polite">{error && <Notice tone="danger">{error.message}</Notice>}</div>
    </div>
  );
}
