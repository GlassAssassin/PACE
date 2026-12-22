import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, CalendarClock, Check, ChevronDown, CircleDashed, Loader2, RotateCcw, Sparkles, X } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import type { ExerciseResponse, LessonResponse, ReviewAction, ReviewItemView, ReviewPlayDto, ReviewSummary } from '@pace/core';
import { api } from '../api';
import { AudioAnswer, audioGiven, ListenFor } from '../audio/AudioAnswer';
import { isMediaResponse, MediaAnswer, MediaGiven } from '../canvas/MediaExercise';
import { isStrokeResponse, StrokeAnswer, StrokeGiven } from '../handwriting/StrokeExercise';
import { emptyResponse, ExerciseInput, hasAnswer } from '../lesson/ExerciseInput';
import { stepEntries, StepFields, StepNote } from '../lesson/Procedures';
import { ReportProblem } from '../lesson/Report';
import { ReviewTutorPanel } from '../lesson/Tutor';
import { MusicAnswer, WhatWasPlayed } from '../music/MusicAnswer';
import { SafeMarkdown } from '../render/Safe';
import { Badge, Button, ButtonLink, Card, Input, Notice, SkillGlyph, Textarea } from '../ui';
import { Assets, CONFIDENCE, GRADE, musicResponse, Question } from './Lesson';
import { fromNow } from './Today';

type Act = (action: ReviewAction) => void;

const CRITERION = {
  met: { icon: Check, label: 'Present', className: 'bg-ok-soft text-ok' },
  partly: { icon: CircleDashed, label: 'Partly', className: 'bg-warn-soft text-warn' },
  missed: { icon: X, label: 'Missing', className: 'bg-danger-soft text-danger' },
} as const;

/** A listening problem the learner chose not to hear: recorded as not measured, shown as skipped. */
const skippedListening = (item: ReviewItemView): boolean => item.input === 'music' && item.result?.grade === 'ungradable';
/** A picture question the learner chose to skip. */
const skippedPicture = (item: ReviewItemView): boolean => isMediaResponse(item.given) && item.given.skipped === true;
/** A character to write that the learner chose to skip. */
const skippedWriting = (item: ReviewItemView): boolean => isStrokeResponse(item.given) && item.given.skipped === true;

/**
 * The answer form for a card that asks one of its lesson's own exercises again: a sound question, a
 * drawing, an upload, a character to write, or the typed question that stands in for a sound
 * question. It is the form the lesson used, with the same ways out: the stand-in, the answer in
 * words, choosing each stroke in place of drawing it, a skip.
 */
function ExerciseAnswer({ item, act, busy, sessionId }: { item: ReviewItemView; act: Act; busy: boolean; sessionId: string }) {
  const exercise = item.exercise!;
  // The caller keys this form by the exercise, so the typed stand-in starts with an empty answer of its own shape.
  const [value, setValue] = useState<ExerciseResponse>(() => emptyResponse(exercise));
  const respond = (response: LessonResponse) => act({ type: 'respond', response });
  if (exercise.audio) {
    return (
      <>
        <p className="text-sm text-muted">Take as many tries as you like before you submit; what you submit is what counts.</p>
        <AudioAnswer exercise={exercise} mode="verify" busy={busy} onSubmit={respond} onAlternative={exercise.audio.has_alternative ? () => act({ type: 'alternative' }) : undefined} />
      </>
    );
  }
  if (exercise.media) {
    const media = exercise.media;
    return (
      <>
        {item.noImageCall && (
          // Said before anything is drawn: a picture handed in now would wait for a grade that can't be given today.
          <div data-testid="no-image-call">
            <Notice tone="warn" title="A picture can’t be judged right now">
              <p>
                Today’s limit on AI calls is used up, and a picture needs one to be judged. You can stop here with “Finish later”, or skip this one below: a skip is not counted. If you answer anyway, your answer is saved, but it can only be graded today if
                the limit is raised in Settings.
              </p>
            </Notice>
          </div>
        )}
        <MediaAnswer
          exercise={exercise}
          media={media}
          mode="verify"
          busy={busy}
          onSubmit={respond}
          onDontKnow={() => respond(media.kind === 'draw' ? { type: 'draw_canvas', strokes: [] } : { type: 'upload_critique', image_id: null })}
          upload={(file) => api.uploadReviewPicture(sessionId, exercise.id, file)}
        />
      </>
    );
  }
  if (exercise.stroke) {
    return (
      <>
        <p className="text-sm text-muted">Nothing is shown while you write. It checks what you can write from memory; how it went comes after you hand it in.</p>
        <StrokeAnswer
          stroke={exercise.stroke}
          mode="verify"
          busy={busy}
          onSubmit={respond}
          onDontKnow={() => respond({ type: 'handwriting_stroke', characters: [] })}
          onAlternative={() => act({ type: 'alternative' })}
        />
      </>
    );
  }
  if (exercise.music) {
    return <MusicAnswer music={exercise.music} busy={busy} submitLabel="Submit my answer" submitTestId="submit-review" onAnswer={(text, plays) => respond(musicResponse(exercise, text, plays))} onDontKnow={() => respond(emptyResponse(exercise))} />;
  }
  return (
    <div className="space-y-4">
      <ExerciseInput exercise={exercise} value={value} onChange={setValue} disabled={busy} />
      <div className="flex flex-wrap gap-3">
        <Button variant="primary" onClick={() => respond(value)} disabled={busy || !hasAnswer(value)} data-testid="submit-review">
          Submit my answer
        </Button>
        <Button variant="ghost" onClick={() => respond(emptyResponse(exercise))} disabled={busy} data-testid="review-dont-know">
          I don’t know
        </Button>
      </div>
    </div>
  );
}

/** What was given for a sound or picture question, shown back as it was: the drawing, the picture, the words, or a line about the take. */
function Given({ item }: { item: ReviewItemView }) {
  const media = item.exercise?.media;
  if (media && isMediaResponse(item.given)) return <MediaGiven media={media} response={item.given} reveal={item.media_reveal} />;
  // A character that was written: shown as it was drawn and, once graded, beside how it is written.
  if (item.exercise?.stroke && isStrokeResponse(item.given)) return <StrokeGiven response={item.given} reveal={item.stroke_reveal} />;
  return <>{(item.exercise?.audio ? audioGiven(item.given) : null) || item.response || 'I don’t know.'}</>;
}

function AnswerForm({ item, act, busy }: { item: ReviewItemView; act: Act; busy: boolean }) {
  const [text, setText] = useState('');
  // The intermediate results the learner chose to enter, for a problem whose template names its steps.
  const [stepValues, setStepValues] = useState<Record<string, string>>({});
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim()) act({ type: 'answer', text, ...(item.steps ? { steps: stepEntries(stepValues) } : {}) });
  };
  // A generated music problem: a staff to read or a sound to play, then a name to pick or type.
  if (item.input === 'music' && item.music) {
    return (
      <MusicAnswer
        music={item.music}
        busy={busy}
        submitLabel="Submit my answer"
        submitTestId="submit-review"
        onAnswer={(answer) => act({ type: 'answer', text: answer })}
        onSkip={() => act({ type: 'answer', text: '', skipped: true })}
        onDontKnow={() => act({ type: 'answer', text: '' })}
      />
    );
  }
  return (
    <form onSubmit={submit} className="space-y-4">
      {item.input === 'number' && item.steps && <StepFields steps={item.steps} values={stepValues} onChange={setStepValues} disabled={busy} />}
      {item.input === 'number' ? (
        <Input aria-label="Your answer" inputMode="decimal" autoFocus className="max-w-xs text-lg" value={text} onChange={(e) => setText(e.target.value)} placeholder="Your answer" />
      ) : (
        <Textarea aria-label="Your answer" rows={4} autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="Answer from memory, in your own words" />
      )}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" variant="primary" disabled={busy || !text.trim()} data-testid="submit-review">
          Submit my answer
        </Button>
        <Button type="button" variant="ghost" onClick={() => act({ type: 'answer', text: '' })} disabled={busy} data-testid="review-dont-know">
          I don’t know
        </Button>
      </div>
    </form>
  );
}

function Result({ item, now, act, busy }: { item: ReviewItemView; now: number; act: Act; busy: boolean }) {
  const result = item.result!;
  const exercise = item.input === 'exercise' ? item.exercise : undefined;
  // A sound question that could not be measured: the typed question that stands in for it is offered too.
  const standIn = !!exercise?.audio?.has_alternative && !item.alternative && result.grade === 'ungradable';
  return (
    <div className="animate-rise space-y-4" data-testid="review-result">
      <Notice tone={GRADE[result.grade].tone} title={skippedListening(item) || skippedPicture(item) || skippedWriting(item) ? 'Skipped' : GRADE[result.grade].label}>
        <p>{result.ungradableReason ?? result.feedbackLine}</p>
      </Notice>
      <ListenFor lines={item.audio_detail} />
      {(item.canRetry || standIn) && (
        // Not measured is not a miss: the same question may be answered again, and nothing about its answer is shown until it is.
        <div className="flex flex-wrap gap-2">
          {item.canRetry && (
            <Button onClick={() => act({ type: 'retry' })} disabled={busy} data-testid="review-retry">
              Try again
            </Button>
          )}
          {standIn && (
            <Button onClick={() => act({ type: 'alternative' })} disabled={busy} data-testid="use-alternative">
              Do the other question instead
            </Button>
          )}
        </div>
      )}
      {result.criteria.length > 0 && (
        <ul className="space-y-2">
          {result.criteria.map((c) => {
            const s = CRITERION[c.status];
            return (
              <li key={c.criterion} className="flex items-start gap-3">
                <span className={`mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full ${s.className}`} title={s.label}>
                  <s.icon className="size-3.5" aria-hidden />
                </span>
                <span>
                  <span className="sr-only">{s.label}: </span>
                  {c.criterion}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {result.answer_md !== null && !exercise && (
        <Notice tone="accent" title="The answer">
          <p className="text-lg font-semibold tabular-nums">{result.answer_md}</p>
          {result.check_md && <SafeMarkdown source={result.check_md} />}
        </Notice>
      )}
      {result.answer_md !== null && exercise && !(exercise.stroke && !item.explanation_md) && (
        // The exercise's own answer and explanation, as its lesson shows them after a check.
        <div data-testid="review-answer">
          <Notice tone="accent" title={exercise.stroke ? 'About this' : exercise.audio || exercise.music ? 'The answer' : 'A full answer'}>
            {/* For a character the answer is already on the page: the character, its order played, and each stroke in words. */}
            {!exercise.stroke && <SafeMarkdown source={result.answer_md} />}
            {item.explanation_md && <SafeMarkdown source={item.explanation_md} />}
          </Notice>
        </div>
      )}
      {result.stepNote && (
        // What code found for the steps the learner entered. It never changes the grade above.
        <Notice tone={(result.steps ?? []).every((m) => m.correct) ? 'ok' : 'warn'} title="Your steps">
          <StepNote note={result.stepNote} marks={result.steps ?? []} />
        </Notice>
      )}
      <WhatWasPlayed view={item.music_reveal} />
      {item.reteach_md && (
        // Open after a miss. After a part-right answer it waits behind one click: most of it is already known.
        <details className="group rounded-2xl border border-line bg-sunken/50" open={result.grade === 'lapsed'} data-testid="reteach">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-2xl px-4 py-3 text-sm font-bold tracking-wide text-muted uppercase hover:text-fg [&::-webkit-details-marker]:hidden">
            {result.grade === 'lapsed' ? 'Here it is again' : 'See the explanation again'}
            <ChevronDown className="size-4 transition-transform group-open:rotate-180" aria-hidden />
          </summary>
          <div className="space-y-3 px-4 pb-4">
            <SafeMarkdown source={item.reteach_md} />
            <Assets assets={item.reteach_assets} />
            {item.memory_hook_md && (
              <Notice tone="accent" title="A way to remember it">
                <SafeMarkdown source={item.memory_hook_md} />
              </Notice>
            )}
          </div>
        </details>
      )}
      <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm font-medium text-muted">
        {result.askAgain && (
          <span className="inline-flex items-center gap-1.5" data-testid="ask-again-note">
            <RotateCcw className="size-4" aria-hidden /> You’ll get another go at this in a moment.
          </span>
        )}
        {result.nextDueAt !== null && (
          <span className="inline-flex items-center gap-1.5" data-testid="next-due">
            <CalendarClock className="size-4" aria-hidden /> Comes back {fromNow(result.nextDueAt, now)}.
          </span>
        )}
        {result.growthLine && (
          <span className="inline-flex items-center gap-1.5 text-accent" data-testid="growth-line">
            <Sparkles className="size-4" aria-hidden /> {result.growthLine}
          </span>
        )}
      </div>
    </div>
  );
}

function Item({ item, act, busy, last, now, check, sessionId }: { item: ReviewItemView; act: Act; busy: boolean; last: boolean; now: number; check: boolean; sessionId: string }) {
  const exercise = item.input === 'exercise' ? item.exercise : undefined;
  return (
    <Card className="animate-rise" key={item.id}>
      <div className="space-y-5" data-testid="review-item">
        <div className="flex flex-wrap items-center gap-3">
          <SkillGlyph id={item.skillId} title={item.skillTitle} size="sm" />
          <span className="min-w-0 flex-1 text-sm font-semibold text-muted">
            {item.skillTitle} · {item.nodeTitle}
          </span>
          {item.attemptNo > 1 ? <Badge tone="accent">Once more</Badge> : <Badge>From memory</Badge>}
        </div>
        <div className="text-lg">{exercise ? <Question exercise={exercise} /> : <SafeMarkdown source={item.prompt_md} />}</div>
        {item.alternative && !exercise?.stroke && <p className="text-sm text-muted">This question stands in for the one that needed sound.</p>}

        {item.phase === 'answer' && (
          <>
            {item.attemptNo > 1 && <p className="text-sm text-muted">You saw the explanation a moment ago. Try it again without looking.</p>}
            {/* Remade when the learner asks to choose the strokes of a character instead: the squares give way to the list. */}
            {exercise ? <ExerciseAnswer key={`${exercise.id}${exercise.stroke?.choosing ? ':choose' : ''}`} item={item} act={act} busy={busy} sessionId={sessionId} /> : <AnswerForm item={item} act={act} busy={busy} />}
          </>
        )}
        {item.phase !== 'answer' && (
          <div className="rounded-2xl bg-sunken px-4 py-3" data-testid="review-given">
            <span className="text-sm font-semibold text-muted">Your answer</span>
            <div className="whitespace-pre-wrap">{exercise ? <Given item={item} /> : skippedListening(item) ? 'Skipped.' : item.response || 'I don’t know.'}</div>
          </div>
        )}
        {item.phase === 'confidence' && (
          // Nothing here may hint at right or wrong: the pick comes before any feedback.
          <div className="space-y-3" data-testid="review-confidence">
            <p className="font-semibold">Before you see how it went: how sure are you?</p>
            <div className="flex flex-wrap gap-2">
              {CONFIDENCE.map(([v, label]) => (
                <Button key={v} onClick={() => act({ type: 'confidence', value: v })} disabled={busy}>
                  {label}
                </Button>
              ))}
              {/* In a check the pick is the point, so there is nothing to skip to. */}
              {!check && (
                <Button variant="ghost" onClick={() => act({ type: 'confidence', value: null })} disabled={busy}>
                  Skip
                </Button>
              )}
            </div>
          </div>
        )}
        {item.phase === 'grading' &&
          (busy ? (
            <p className="flex items-center gap-2 text-muted">
              <Loader2 className="size-4 animate-spin" aria-hidden /> Grading your answer…
            </p>
          ) : (
            // Reached when grading failed, or when the page was reopened before a grade arrived.
            <Notice tone="warn" title="Not graded yet">
              <p>{item.gradingError ?? 'Your answer is saved, but its grade hasn’t arrived.'}</p>
              <Button size="sm" className="mt-2" onClick={() => act({ type: 'regrade' })} data-testid="review-regrade">
                Grade my answer
              </Button>
            </Notice>
          ))}
        {item.phase === 'graded' && (
          <>
            <Result item={item} now={now} act={act} busy={busy} />
            <Button variant="primary" onClick={() => act({ type: 'continue' })} disabled={busy} data-testid="review-continue">
              {last ? 'Finish' : 'Next'} <ArrowRight className="size-4" aria-hidden />
            </Button>
          </>
        )}
      </div>
    </Card>
  );
}

function Stat({ n, label, className }: { n: number; label: string; className: string }) {
  return (
    <div className={`rounded-2xl px-4 py-4 text-center ${className}`}>
      <div className="font-display text-4xl font-bold tabular-nums">{n}</div>
      <div className="text-sm font-semibold">{label}</div>
    </div>
  );
}

function Summary({ summary }: { summary: ReviewSummary }) {
  return (
    <Card className="animate-pop">
      <div className="space-y-5" data-testid="review-summary">
        <div>
          <h2 className="text-3xl font-bold">{summary.reviewed === 0 ? 'Stopped before the first one' : 'That’s the session'}</h2>
          <p className="mt-1 text-muted">
            {summary.reviewed === 0
              ? 'Nothing was reviewed this time. Whatever was due is still there when you want it.'
              : `${summary.reviewed} ${summary.reviewed === 1 ? 'idea' : 'ideas'} looked at. Each one is booked to come back just before you’d forget it.`}
          </p>
        </div>
        {summary.reviewed > 0 && (
          <div className="grid grid-cols-3 gap-3">
            <Stat n={summary.recalled} label="Got it" className="bg-ok-soft text-ok" />
            <Stat n={summary.partial} label="Partly there" className="bg-warn-soft text-warn" />
            <Stat n={summary.missed} label="To revisit" className="bg-danger-soft text-danger" />
          </div>
        )}
        {summary.growthLines.length > 0 && (
          <ul className="space-y-1.5">
            {summary.growthLines.map((line, i) => (
              <li key={i} className="flex items-center gap-2 font-medium text-accent">
                <Sparkles className="size-4 shrink-0" aria-hidden /> {line}
              </li>
            ))}
          </ul>
        )}
        <ButtonLink to="/" variant="primary" data-testid="review-done">
          Back to Today
        </ButtonLink>
      </div>
    </Card>
  );
}

export function ReviewPage() {
  const { sessionId = '' } = useParams();
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ['review', sessionId], queryFn: () => api.review(sessionId) });
  const store = (dto: ReviewPlayDto) => {
    qc.setQueryData(['review', sessionId], dto);
    void qc.invalidateQueries({ queryKey: ['today'] });
    void qc.invalidateQueries({ queryKey: ['skills'] });
  };
  // How long the learner took on the item in front of them, measured from when it appeared.
  const shownAt = useRef(Date.now());
  const currentId = query.data?.view.current?.id;
  useEffect(() => {
    shownAt.current = Date.now();
  }, [currentId]);
  // Set after "Report a problem": the card has left the sitting, so the thanks is shown above the next one.
  const [setAside, setSetAside] = useState(false);
  const [tutorOpen, setTutorOpen] = useState(false);
  const action = useMutation({
    mutationFn: (a: ReviewAction) => api.actReview(sessionId, a, a.type === 'answer' || a.type === 'respond' ? Math.min(3_600_000, Date.now() - shownAt.current) : undefined),
    onSuccess: (dto) => {
      setSetAside(false);
      store(dto);
    },
  });

  if (query.isLoading) return <p className="text-muted">Loading…</p>;
  if (query.isError || !query.data) {
    return (
      <div className="space-y-3">
        <Notice tone="danger">{(query.error as Error | null)?.message ?? 'That review session could not be loaded.'}</Notice>
        <Link to="/" className="font-semibold text-accent underline">
          Back to Today
        </Link>
      </div>
    );
  }
  const { view, ended, check } = query.data;
  const item = ended ? null : view.current;
  const pct = view.total ? Math.round((view.position / view.total) * 100) : 0;

  return (
    // With the tutor open on a wide window, the question moves aside so the panel covers none of it.
    // The space at the bottom lets the last thing on the page scroll clear of the tutor button.
    <div className={`mx-auto max-w-2xl space-y-6 ${item ? 'pb-20' : ''} ${item && tutorOpen ? 'lg:mx-0 lg:mr-[27.5rem] lg:max-w-none' : ''}`}>
      <header className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-2xl font-bold">{check ? 'A quick check' : 'Review'}</h1>
          {item && (
            // Leaving keeps the sitting, with any second tries still waiting, until the day is over.
            <ButtonLink to="/" variant="ghost" size="sm" data-testid="pause-review">
              Finish later
            </ButtonLink>
          )}
        </div>
        {item && (
          <div className="flex items-center gap-3">
            <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-sunken" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Session progress">
              <div className="h-full rounded-full bg-linear-to-r from-accent to-accent-2 transition-[width] duration-500 ease-out" style={{ width: `${pct}%` }} />
            </div>
            <span className="text-sm font-semibold text-muted tabular-nums" data-testid="review-position">
              {Math.min(view.position + 1, view.total)} of {view.total}
            </span>
          </div>
        )}
      </header>

      {setAside && (
        <div role="status" data-testid="report-set-aside">
          <Notice tone="ok">Thanks, that’s reported. The card is set aside while the lesson it came from is written again and checked. It comes back with a new question when that is done. You can follow it, or take the report back, under Settings → Reports.</Notice>
        </div>
      )}
      {check && item && view.position === 0 && item.phase === 'answer' && (
        <div data-testid="check-intro">
          <Notice>Need more information: these are {view.total} of today’s reviews. After each answer, pick how sure you are before you see how it went. That is what helps the app teach you better, and it all counts as review.</Notice>
        </div>
      )}
      {item ? <Item key={item.id} check={check} sessionId={sessionId} item={item} now={query.data.now} act={(a) => action.mutate(a)} busy={action.isPending} last={view.position + 1 >= view.total && !item.result?.askAgain} /> : <Summary summary={view.summary ?? { reviewed: 0, recalled: 0, partial: 0, missed: 0, growthLines: [] }} />}
      <div aria-live="polite">{action.error && <Notice tone="danger">{(action.error as Error).message}</Notice>}</div>
      {item && (
        <ReportProblem
          key={`report-${item.id}`}
          subject="this card"
          send={async (input) => {
            store(await api.reportReview(sessionId, input));
            setSetAside(true);
          }}
          sentNote=""
        />
      )}
      {item && <ReviewTutorPanel sessionId={sessionId} itemId={item.id} stepKey={`${item.id}:${item.phase}`} open={tutorOpen} onOpenChange={setTutorOpen} />}
    </div>
  );
}
