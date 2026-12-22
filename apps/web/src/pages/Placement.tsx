import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Compass, Loader2 } from 'lucide-react';
import { useState } from 'react';
import type { ExerciseResponse, LessonResponse, PlacementDto, SkillDetailDto } from '@pace/core';
import { SOUND_NEED_LINES, soundReadiness } from '@pace/core/placement';
import { api } from '../api';
import { AudioAnswer, emptyEvidence } from '../audio/AudioAnswer';
import { deviceKey, useDevice } from '../audio/device';
import { MediaAnswer } from '../canvas/MediaExercise';
import { StrokeAnswer } from '../handwriting/StrokeExercise';
import { emptyResponse, ExerciseInput, hasAnswer } from '../lesson/ExerciseInput';
import { SafeMarkdown } from '../render/Safe';
import { Badge, Button, ButtonLink, Card, Meter, Notice } from '../ui';
import { Question } from './Lesson';

type Rating = PlacementDto['ratings'][string];
type Result = NonNullable<PlacementDto['result']>;

const RATINGS: [Rating, string][] = [
  ['yes', 'Yes'],
  ['sometimes', 'Sometimes'],
  ['not_yet', 'Not yet'],
];

const STATUS_LABEL: Record<PlacementDto['status'], string> = {
  checklist: 'A quick checklist',
  preparing: 'Writing your questions',
  walking: 'A few questions',
  summarizing: 'Your starting point',
  done: 'Your starting point',
  skipped: 'Skipped',
};

/** What one strand's result means, in a sentence. Statuses and levels come from code, never from the AI. */
function strandLine(s: Result['strands'][number]): string {
  switch (s.status) {
    case 'placed':
      return `Starts at ${s.levelName}.`;
    case 'floor':
      return `Starts at the beginning (${s.levelName}).`;
    case 'ceiling':
      return `You showed everything that was asked. Starts at ${s.levelName}.`;
    case 'not_enough_evidence':
      return `Not enough to say yet. ${s.levelName} for now; your first lessons will settle it.`;
    case 'not_tested':
      return 'Not tested. Your first lessons will fill this in.';
  }
}

/**
 * Shown on the checklist of a course that can ask a question by sound. Setting sound up is offered
 * here, once, before any question is written: so nobody meets a permission prompt or a sound check
 * halfway through the questions. Whatever the device is not ready for is simply asked in writing.
 */
function SoundSetup({ types }: { types: PlacementDto['soundTypes'] }) {
  const device = useDevice();
  const [checking, setChecking] = useState(false);
  if (!device.record) return null;
  const { ready, needs } = soundReadiness(types, device.record);
  if (needs.length === 0) {
    return (
      <p className="text-sm text-muted" data-testid="placement-sound-ready">
        Some questions will ask you to sing, play or say your answer. You can always choose to answer in writing instead.
      </p>
    );
  }
  return (
    <div data-testid="placement-sound-setup">
      <Notice title="Some questions here can be answered by sound">
        <p>{ready.length > 0 ? 'This device is ready for some of them. For the rest:' : 'This device is not set up for that yet:'}</p>
        <ul className="mt-1 list-disc space-y-1 pl-5">
          {needs.map((need) => (
            <li key={need}>{SOUND_NEED_LINES[need]}</li>
          ))}
        </ul>
        <p className="mt-2">You can set it up now, which takes about a minute, and then come back here. Or carry on as you are: those questions are asked in writing instead, and nothing counts against you.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <ButtonLink to="/settings/sound" size="sm" data-testid="placement-sound-settings">
            Set up sound
          </ButtonLink>
          <Button
            size="sm"
            variant="ghost"
            disabled={checking}
            data-testid="placement-sound-again"
            onClick={() => {
              setChecking(true);
              void device.refresh().finally(() => setChecking(false));
            }}
          >
            {checking ? 'Checking…' : 'Check again'}
          </Button>
        </div>
      </Notice>
    </div>
  );
}

function Checklist({ placement, onSubmit, busy }: { placement: PlacementDto; onSubmit: (ratings: Record<string, Rating>) => void; busy: boolean }) {
  const [ratings, setRatings] = useState<Record<string, Rating>>(placement.ratings);
  return (
    <div className="space-y-5" data-testid="placement-checklist">
      <p className="text-[17px] text-muted">
        Tick what you can already do. It only decides where the questions begin, so a rough answer is fine. Anything left alone counts as “not yet”.
      </p>
      {placement.soundTypes.length > 0 && <SoundSetup types={placement.soundTypes} />}
      {placement.checklist.map((level) => (
        <fieldset key={level.levelKey} className="space-y-2">
          <legend className="mb-1 text-xs font-bold tracking-wider text-muted uppercase">{level.levelName}</legend>
          {level.statements.map((s) => (
            <div key={s.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-2xl bg-sunken/70 px-4 py-2.5">
              <span className="min-w-0 flex-1 basis-64" id={`cando-${s.id}`}>
                {s.text}
              </span>
              <div role="radiogroup" aria-labelledby={`cando-${s.id}`} className="inline-flex rounded-full bg-panel p-1 shadow-card">
                {RATINGS.map(([value, label]) => {
                  const on = (ratings[s.id] ?? 'not_yet') === value;
                  return (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      onClick={() => setRatings((r) => ({ ...r, [s.id]: value }))}
                      className={`min-h-9 rounded-full px-3.5 text-sm font-semibold transition-colors ${
                        // "Not yet" is where every row starts, so it is the quiet one; a "yes" stands out.
                        on ? (value === 'yes' ? 'bg-accent text-accent-fg' : value === 'sometimes' ? 'bg-accent-soft text-accent' : 'bg-sunken text-fg') : 'text-muted hover:text-fg'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </fieldset>
      ))}
      <Button variant="primary" onClick={() => onSubmit(ratings)} disabled={busy} data-testid="placement-ratings">
        {busy ? 'Starting…' : 'Find my level'} <ArrowRight className="size-4" aria-hidden />
      </Button>
    </div>
  );
}

/** Why a written question is on screen in place of one asked by sound, on a picture or by writing a character. It never says how an answer did. */
const STOOD_IN: Record<'sound' | 'picture' | 'writing', string> = {
  sound: 'The sound question could not be measured, so it does not count either way.',
  picture: 'The picture question was not measured, so it does not count either way.',
  writing: 'The character was not written, so that question does not count either way.',
};

function Walk({ placement, onAnswer, onRegrade, onStop, busy }: { placement: PlacementDto; onAnswer: (body: { itemId: string; response?: LessonResponse; idk?: boolean }) => void; onRegrade: () => void; onStop: () => void; busy: boolean }) {
  const q = placement.question!;
  const e = q.exercise;
  const [value, setValue] = useState<ExerciseResponse>(() => emptyResponse(e));
  const answer = (response: LessonResponse) => onAnswer({ itemId: e.id, response });
  // "I don't know" and "Stop here" are the card's own, on every question, whatever form it is asked in.
  const always = (
    <>
      <Button onClick={() => onAnswer({ itemId: e.id, idk: true })} disabled={busy} data-testid="placement-idk">
        I don’t know
      </Button>
      <Button variant="ghost" onClick={onStop} disabled={busy} data-testid="placement-stop">
        Stop here
      </Button>
    </>
  );
  return (
    <div className="space-y-4" data-testid="placement-question">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="accent">Question {q.number}</Badge>
        <Badge>
          {q.strandLabel} · {q.levelName}
        </Badge>
      </div>
      <div className="text-lg">
        <Question exercise={q.exercise} />
      </div>
      {placement.awaitingGrade ? (
        busy ? (
          <p className="flex items-center gap-2 text-muted">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Checking…
          </p>
        ) : (
          // Reached when the check failed, or the page was reopened before it came back.
          <Notice tone="warn" title="Not checked yet">
            <p>{placement.pendingError ?? 'Your answer is saved, but its check hasn’t come back.'}</p>
            <Button size="sm" className="mt-2" onClick={onRegrade} data-testid="placement-regrade">
              Check it again
            </Button>
          </Notice>
        )
      ) : e.audio ? (
        // Answered by sound. The written question that stands in for it is one press away, and is asked by itself if nothing can be measured.
        <div className="space-y-4" data-testid="placement-sound">
          <p className="text-sm text-muted">No hints here, and nothing is marked until the end. Take as many tries as you like before you submit. If you would rather not use sound, answer in writing instead.</p>
          <AudioAnswer
            exercise={e}
            mode="verify"
            busy={busy}
            placement
            onSubmit={answer}
            onAlternative={() => answer({ ...emptyEvidence(e.audio!.kind), postponed: { need: null, reason: 'You chose to answer this one in writing. The sound question does not count either way.' } })}
          />
          <div className="flex flex-wrap gap-3">{always}</div>
        </div>
      ) : e.media ? (
        // A picture to mark. Code decides it from where the marks are; nothing is sent anywhere to be judged.
        <div className="space-y-4" data-testid="placement-picture">
          <p className="text-sm text-muted">No hints here, and nothing is marked until the end. If you can’t mark the picture, answer in writing instead.</p>
          <MediaAnswer exercise={e} media={e.media} mode="verify" busy={busy} onSubmit={answer} onStandIn={() => answer({ type: 'draw_canvas', strokes: [], skipped: true })} />
          <div className="flex flex-wrap gap-3">{always}</div>
        </div>
      ) : e.stroke ? (
        // A character to write from memory. Code checks each stroke against the stroke data; nothing is sent anywhere to be judged.
        // The strokes are never offered as a list here: a learner who cannot draw is asked the same thing in writing.
        <div className="space-y-4" data-testid="placement-writing">
          <p className="text-sm text-muted">No hints here, and nothing is marked until the end. Nothing is shown while you write. If you can’t draw it, answer in writing instead.</p>
          <StrokeAnswer
            stroke={e.stroke}
            mode="verify"
            busy={busy}
            onSubmit={answer}
            instead={{ label: 'Answer in writing instead', note: 'You are asked the same thing in writing. The character does not count either way.' }}
          />
          <div className="flex flex-wrap gap-3">{always}</div>
        </div>
      ) : (
        <>
          {q.standsInFor && (
            <div data-testid="placement-stood-in">
              <Notice title="Asked in writing instead">
                <p>{q.standsInFor.reason ?? STOOD_IN[q.standsInFor.form]}</p>
              </Notice>
            </div>
          )}
          <p className="text-sm text-muted">No hints here, and nothing is marked until the end. “I don’t know” is a fine answer, and better than a guess.</p>
          <ExerciseInput exercise={e} value={value} onChange={setValue} disabled={busy} />
          <div className="flex flex-wrap gap-3">
            <Button variant="primary" onClick={() => answer(value)} disabled={busy || !hasAnswer(value)} data-testid="placement-submit">
              Submit
            </Button>
            {always}
          </div>
        </>
      )}
    </div>
  );
}

function Outcome({ placement, onStart, busy }: { placement: PlacementDto; onStart: (choice: 'placed' | 'lower' | 'zero') => void; busy: boolean }) {
  const r = placement.result!;
  return (
    <div className="animate-rise space-y-5" data-testid="placement-result">
      <div>
        <p className="text-sm font-bold tracking-wide text-accent uppercase">{r.provisional ? 'A starting point for now' : 'Your starting point'}</p>
        <h3 className="mt-1 font-display text-3xl font-bold">{r.startLevelName}</h3>
        {r.stoppedEarly && <p className="mt-1 text-muted">You stopped before the end, so this rests on what you showed so far. Your first lessons will finish the picture.</p>}
      </div>
      {placement.summary ? (
        <SafeMarkdown source={placement.summary.message_md} />
      ) : placement.status === 'summarizing' ? (
        <p className="flex items-center gap-2 text-muted" data-testid="placement-summarizing">
          <Loader2 className="size-4 animate-spin" aria-hidden /> Writing up where you are…
        </p>
      ) : null}
      <ul className="space-y-2">
        {r.strands.map((s) => {
          const note = placement.summary?.strandNotes.find((n) => n.label === s.label)?.note;
          return (
            <li key={s.strand} className="rounded-2xl bg-sunken/70 px-4 py-3">
              <p className="font-semibold">{s.label}</p>
              <p className="text-muted">{strandLine(s)}</p>
              {note && <p className="mt-1 text-sm">{note}</p>}
            </li>
          );
        })}
      </ul>
      {placement.summary?.selfAssessmentNote && <p className="text-muted">{placement.summary.selfAssessmentNote}</p>}
      <div className="flex flex-wrap gap-3">
        <Button variant="primary" onClick={() => onStart('placed')} disabled={busy} data-testid="placement-start">
          Start at {r.startLevelName} <ArrowRight className="size-4" aria-hidden />
        </Button>
        {r.lowerLevel && (
          <Button onClick={() => onStart('lower')} disabled={busy} data-testid="placement-lower">
            I’m rusty, start lower ({r.lowerLevel.name})
          </Button>
        )}
        {r.startLevelKey !== r.firstLevel.key && r.lowerLevel?.key !== r.firstLevel.key && (
          <Button variant="ghost" onClick={() => onStart('zero')} disabled={busy} data-testid="placement-zero">
            Start from the very beginning
          </Button>
        )}
      </div>
    </div>
  );
}

/** Finding where to start: a checklist, a handful of questions, then the result (spec/09 §9.4). */
export function PlacementCard({ skill }: { skill: SkillDetailDto }) {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ['placement', skill.id],
    queryFn: () => api.placement(skill.id),
    // Questions and the write-up arrive from background work.
    refetchInterval: (q) => {
      const d = q.state.data;
      return d && (d.status === 'preparing' || d.status === 'summarizing' || (d.status === 'walking' && !d.question)) ? 1500 : false;
    },
  });
  const store = (dto: PlacementDto) => qc.setQueryData(['placement', skill.id], dto);
  const storeSkill = (updated: SkillDetailDto) => {
    qc.setQueryData(['skill', skill.id], updated);
    void qc.invalidateQueries({ queryKey: ['skills'] });
  };
  // The device is named, so the questions are written for what this device can take right now.
  const ratings = useMutation({ mutationFn: (r: Record<string, Rating>) => api.placementRatings(skill.id, r, deviceKey()), onSuccess: store });
  const answer = useMutation({
    mutationFn: (body: { itemId: string; response?: LessonResponse; idk?: boolean }) => api.placementAnswer(skill.id, body),
    onSuccess: store,
    // A refused answer means the screen was behind: show what the server has now.
    onError: () => void qc.invalidateQueries({ queryKey: ['placement', skill.id] }),
  });
  const regrade = useMutation({ mutationFn: () => api.placementRegrade(skill.id), onSuccess: store });
  const stop = useMutation({ mutationFn: () => api.placementStop(skill.id), onSuccess: store });
  const retry = useMutation({ mutationFn: () => api.placementRetry(skill.id, deviceKey()), onSuccess: store });
  const skip = useMutation({ mutationFn: () => api.placementSkip(skill.id), onSuccess: storeSkill });
  const start = useMutation({ mutationFn: (choice: 'placed' | 'lower' | 'zero') => api.placementStart(skill.id, choice), onSuccess: storeSkill });
  const error = (query.error ?? ratings.error ?? answer.error ?? regrade.error ?? stop.error ?? retry.error ?? skip.error ?? start.error) as Error | null;

  const p = query.data;
  if (!p) return error ? <Notice tone="danger">{error.message}</Notice> : null;
  const jobStopped = !!p.job && (p.job.status === 'failed' || p.job.status === 'cancelled');
  const canSkip = p.status === 'checklist' || p.status === 'preparing' || p.status === 'walking';

  return (
    <Card
      title={
        <span className="flex items-center gap-2.5">
          <Compass className="size-5 text-accent" aria-hidden /> Where should you start?
        </span>
      }
      action={<Badge tone="accent">{STATUS_LABEL[p.status]}</Badge>}
      className="shadow-lift ring-2 ring-accent/25"
    >
      <div className="space-y-5" data-testid="placement">
        {p.status === 'checklist' && <Checklist placement={p} onSubmit={(r) => ratings.mutate(r)} busy={ratings.isPending} />}

        {p.status === 'preparing' &&
          (jobStopped ? (
            <Notice tone="warn" title="The questions didn’t get written">
              <p>{p.job?.status === 'cancelled' ? 'This was stopped. Nothing was lost.' : (p.job?.error ?? 'Something went wrong.')}</p>
              <Button size="sm" className="mt-2" onClick={() => retry.mutate()} disabled={retry.isPending} data-testid="placement-retry">
                Try again
              </Button>
            </Notice>
          ) : p.job?.status === 'paused' ? (
            <Notice tone="warn" title="Paused">
              {p.job.error ?? 'Waiting for the AI engine.'} It carries on by itself.
            </Notice>
          ) : (
            <div className="space-y-2" data-testid="placement-preparing">
              <Meter value={(p.job?.progress ?? 0) / 100} label={p.job?.stage && p.job.stage !== 'Queued' ? p.job.stage : 'Writing a few questions to find your level'} />
              <p className="text-sm text-muted">The first questions take under a minute. Each one is checked by a second AI call before you see it.</p>
            </div>
          ))}

        {p.status === 'walking' && p.question && (
          <Walk key={p.question.exercise.id} placement={p} onAnswer={(body) => answer.mutate(body)} onRegrade={() => regrade.mutate()} onStop={() => stop.mutate()} busy={answer.isPending || regrade.isPending || stop.isPending} />
        )}

        {p.status === 'walking' && !p.question && (
          <p className="flex items-center gap-2 text-muted" data-testid="placement-waiting">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Writing the next questions…
          </p>
        )}

        {(p.status === 'summarizing' || p.status === 'done') && p.result && <Outcome placement={p} onStart={(choice) => start.mutate(choice)} busy={start.isPending} />}
        {p.status === 'summarizing' && jobStopped && (
          <Notice tone="warn" title="The write-up didn’t finish">
            Your starting point above stands without it.
          </Notice>
        )}

        <div aria-live="polite">{error && <Notice tone="danger">{error.message}</Notice>}</div>
        {canSkip && (
          <p className="border-t border-line pt-4 text-sm text-muted">
            Rather not?{' '}
            {/* Tall enough to hit with a finger, though it reads as part of the sentence. */}
            <button className="inline-block py-1 font-semibold text-accent underline underline-offset-2 disabled:opacity-50" onClick={() => skip.mutate()} disabled={skip.isPending} data-testid="placement-skip">
              Skip this and start at {p.suggestedStart.name}
            </button>
            .
          </p>
        )}
      </div>
    </Card>
  );
}
