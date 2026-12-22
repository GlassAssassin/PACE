// Level exams and capstones (spec/13, screen 10): the card on a skill's page, and the exam itself.
// Nothing on the exam screen says right or wrong until the sitting is handed in and graded.
// A question may be a sound-input or a picture question. It is answered with the lesson's own forms;
// the ways through without a sensor are the written question that stands in for a sound question and
// the answer in words to a picture question. The only thing said about such an answer before the
// result is whether it could be measured at all.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Check, Clock, GraduationCap, Pause, Play } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import type { ExamClockDto, ExamResponse, ExamResultDto, ExamResultItemDto, ExamSittingDto, ExerciseResponse, LevelCheckDto, ProjectGivenDto } from '@pace/core';
import { examAnnouncement, minutesInWords, pausedInWords, pauseLeftInWords, pauseRuleInWords, timeLeftInWords } from '@pace/core/exam-timing';
import { api, ApiError } from '../api';
import { AudioAnswer, audioGiven } from '../audio/AudioAnswer';
import { isMediaResponse, MediaAnswer, MediaGiven, strokesOf } from '../canvas/MediaExercise';
import { isStrokeResponse, StrokeAnswer, StrokeGiven, StrokeShown } from '../handwriting/StrokeExercise';
import { emptyResponse, ExerciseInput, hasAnswer } from '../lesson/ExerciseInput';
import { SafeMarkdown } from '../render/Safe';
import { Badge, Button, ButtonLink, Card, Meter, Notice } from '../ui';
import { GRADE, Question } from './Lesson';
import { Capstone } from './Project';

/** A share from 0 to 1 as whole points out of 100, cut rather than rounded up: 79.9 is shown as 79, never as the 80 a pass needs. */
const points = (share: number | null): string => (share === null ? 'no score' : `${Math.floor(share * 100 + 1e-9)} out of 100`);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const levelClaim = (c: { frameworkEquivalent: string; levelName: string }) => (c.frameworkEquivalent.trim() ? `Level achieved ${c.frameworkEquivalent.trim().startsWith('≈') ? '' : '≈ '}${c.frameworkEquivalent.trim()}` : `Level achieved: ${c.levelName}`);
const CRITERION = { met: 'Present: ', partly: 'Partly: ', missed: 'Missing: ' } as const;
/** What tells one hand-in of a project from the next, so the form starts afresh from the newest. */
const projectKey = (given: ProjectGivenDto | null): string => (!given ? '' : given.type === 'pictures' ? given.pictures.map((p) => p.id).join('.') : given.type === 'code' ? String(given.code.length) : given.type === 'files' ? given.files.map((f) => `${f.name}:${f.content.length}`).join('.') : String(given.text.length));

/** What the exam's card says about its sound and picture questions and its characters to write, and that none of them needs a device to pass. */
function performanceNote(p: { sound: number; picture: number; writing?: number }): string {
  const writing = p.writing ?? 0;
  const parts = [p.sound > 0 ? `${plural(p.sound, 'question')} answered by sound (singing, tapping, playing or speaking)` : '', p.picture > 0 ? `${plural(p.picture, 'question')} answered with a drawing or a picture` : ''].filter((x) => x);
  const one = p.sound + p.picture === 1;
  const others = parts.length > 0 ? `This exam has ${parts.join(' and ')}. ${one ? 'It' : 'Each'} can be answered in writing instead, and that counts the same, so you can pass without a microphone, a keyboard or a pen.` : '';
  // A character to write has its own way through: its strokes can be chosen from a list in place of drawing them.
  const written =
    writing > 0
      ? `${parts.length > 0 ? 'It also has' : 'This exam has'} ${plural(writing, 'question')} answered by writing a character from memory, stroke by stroke, with a pen, a finger, a mouse or the keyboard. If you can’t draw, you can choose each stroke from a list instead.`
      : '';
  return [others, written].filter((x) => x).join(' ');
}

/** An exam answer as it is shown back with the result: the drawing or the picture, a line about a sound take, or the words. */
function GivenAnswer({ item }: { item: ExamResultItemDto }) {
  // A character the clock cut off: nothing was written, and how it is written is shown now that the exam is graded.
  if (item.unanswered && item.strokeReveal) {
    return (
      <>
        <p>Not reached before the time ran out.</p>
        <StrokeShown characters={item.strokeReveal.characters.map((c) => c.data)} />
      </>
    );
  }
  if (item.unanswered) return <>Not reached before the time ran out.</>;
  if (item.media && isMediaResponse(item.given)) return <MediaGiven media={item.media} response={item.given} reveal={item.mediaReveal} />;
  // A character: what was written with each stroke the check found wrong marked, beside how it is written.
  if (isStrokeResponse(item.given)) return <StrokeGiven response={item.given} reveal={item.strokeReveal} />;
  // "I don't know": how the character is written is still shown.
  if (item.strokeReveal) return <StrokeGiven response={{ type: 'handwriting_stroke', characters: [] }} reveal={item.strokeReveal} />;
  return <>{(item.form === 'sound' ? audioGiven(item.given) : null) || item.yourAnswer || 'I don’t know.'}</>;
}

const EXAM_BADGE: Record<LevelCheckDto['exam']['state'], { label: string; tone: 'ok' | 'warn' | 'neutral' | 'accent' }> = {
  not_ready: { label: 'Not open yet', tone: 'neutral' },
  offer: { label: 'Ready to be written', tone: 'accent' },
  writing: { label: 'Being written and checked…', tone: 'accent' },
  stopped: { label: 'Not written', tone: 'warn' },
  ready: { label: 'Ready', tone: 'ok' },
  open: { label: 'Under way', tone: 'accent' },
  grading: { label: 'Being graded…', tone: 'accent' },
  passed: { label: 'Passed', tone: 'ok' },
  failed: { label: 'Not passed yet', tone: 'warn' },
  deferred: { label: 'No result yet', tone: 'neutral' },
  left: { label: 'Closed with no result', tone: 'neutral' },
};

function LevelCheck({ skillId, check, store }: { skillId: string; check: LevelCheckDto; store: (dto: LevelCheckDto[]) => void }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const e = check.exam;
  const prepare = useMutation({ mutationFn: () => api.prepareExam(skillId, check.levelKey), onSuccess: store });
  const start = useMutation({
    mutationFn: () => api.startExam(skillId, check.levelKey),
    onSuccess: (sitting) => {
      qc.setQueryData(['exam', sitting.id], sitting);
      void navigate(`/exam/${sitting.id}`);
    },
  });
  const error = (prepare.error ?? start.error) as Error | null;
  const r = check.readiness;
  const badge = EXAM_BADGE[e.state];
  return (
    <li className="space-y-3 rounded-2xl border border-line/70 bg-panel p-4" data-testid={`level-check-${check.levelKey}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-[17px] font-semibold">{check.levelName}</h3>
          {check.frameworkEquivalent.trim() && <p className="text-sm text-muted">{check.frameworkEquivalent}</p>}
        </div>
        <span data-testid={`exam-state-${check.levelKey}`}>
          <Badge tone={badge.tone}>{badge.label}</Badge>
        </span>
      </div>

      {check.achieved && (
        <div data-testid="level-achieved">
          <Notice tone="ok" title={levelClaim(check)}>
            You passed the exam and the project. This is the app’s own measure, not an official certificate.
          </Notice>
        </div>
      )}

      {e.state === 'not_ready' && (
        <div className="space-y-2">
          <p className="text-muted">
            The exam opens once every idea in this level has been taught and {r.needed} of {r.total} are mastered. So far: {r.taught} taught, {r.mastered} mastered.
          </p>
          <Meter value={r.needed ? Math.min(1, r.mastered / r.needed) : 0} label="Mastered, of what the exam needs" />
        </div>
      )}
      {e.state === 'offer' && (
        <div className="space-y-2">
          <p className="text-muted">You’re ready for this level’s exam. It is written for you and checked twice before you see it, which takes a few minutes.</p>
          <Button variant="primary" onClick={() => prepare.mutate()} disabled={prepare.isPending} data-testid="exam-prepare">
            {prepare.isPending ? 'Starting…' : 'Write my exam'}
          </Button>
        </div>
      )}
      {e.state === 'stopped' && (
        <div className="space-y-2">
          <p className="text-sm text-danger">{e.failure ?? 'The exam could not be written.'}</p>
          <Button onClick={() => prepare.mutate()} disabled={prepare.isPending} data-testid="exam-prepare">
            Try again
          </Button>
        </div>
      )}
      {e.state === 'writing' &&
        (e.job?.status === 'paused' ? (
          <Notice tone="warn" title="Paused">
            {e.job.error ?? 'Waiting for the AI engine.'} It carries on by itself.
          </Notice>
        ) : (
          <Meter value={(e.job?.progress ?? 0) / 100} label={e.job?.stage && e.job.stage !== 'Queued' ? e.job.stage : 'Waiting to start'} />
        ))}
      {e.state === 'ready' && (
        <div className="space-y-2">
          <p className="text-muted">
            {plural(e.questions ?? 0, 'question')}. No hints, and nothing is marked until you hand it in. To pass: {points(check.policy.minOverall)} overall, and {points(check.policy.minComponent)} in each part.
          </p>
          {/* Said before the start, so the clock is never a surprise. */}
          {e.timeAllowedMinutes !== null && (
            <p className="flex items-start gap-2 text-muted" data-testid="exam-time-allowed">
              <Clock className="mt-1 size-4 shrink-0" aria-hidden />
              <span>
                This exam is timed. You have {minutesInWords(e.timeAllowedMinutes)} from the moment you start{e.extendedTime ? ', which includes your extra time' : ''}. The clock keeps running if you close the page, and when the time
                ends the exam is handed in as it stands. {e.pause ? `You can pause it ${pauseRuleInWords(e.pause.times, e.pause.minutes)}, and you` : 'You'} can hide the clock while you work.
              </span>
            </p>
          )}
          {/* Said before the start, so nobody finds out mid-exam that a question wants a microphone. */}
          {e.performance && (
            <p className="text-muted" data-testid="exam-performance-note">
              {performanceNote(e.performance)}
            </p>
          )}
          {/* Said before the start, so nobody finds out afterwards that leaving does not give a fresh start. */}
          <p className="text-muted" data-testid="exam-one-sitting">
            A written exam is sat once. If you leave the page you come back to the same sitting, where you left it.
          </p>
          <Button variant="primary" onClick={() => start.mutate()} disabled={start.isPending} data-testid="exam-start">
            {start.isPending ? 'Opening…' : 'Start the exam'} <ArrowRight className="size-4" aria-hidden />
          </Button>
        </div>
      )}
      {(e.state === 'open' || e.state === 'grading') && e.attemptId && (
        <ButtonLink to={`/exam/${e.attemptId}`} variant="primary" data-testid="exam-open">
          {e.state === 'open' ? 'Carry on with the exam' : 'See how grading is going'} <ArrowRight className="size-4" aria-hidden />
        </ButtonLink>
      )}
      {(e.state === 'failed' || e.state === 'deferred') && (
        <div className="space-y-2">
          <p className="text-muted">
            {e.state === 'failed' ? 'Not passed this time. The result shows which ideas to go back over.' : 'That sitting could not be judged, and nothing counts against you.'} When you’re ready, the next one is a new exam with new
            questions.
          </p>
          {e.failure && <p className="text-sm text-danger">{e.failure}</p>}
          <div className="flex flex-wrap gap-2">
            {e.attemptId && (
              <ButtonLink to={`/exam/${e.attemptId}`} data-testid="exam-result-link">
                See the result
              </ButtonLink>
            )}
            <Button variant="primary" onClick={() => prepare.mutate()} disabled={prepare.isPending} data-testid="exam-retake">
              {prepare.isPending ? 'Starting…' : 'Write a new exam'}
            </Button>
          </div>
        </div>
      )}
      {e.state === 'left' && (
        <div className="space-y-2" data-testid="exam-left">
          <p className="text-muted">
            The last sitting ended with nothing to grade: it was given up, or its time ran out before any question was answered. Nothing counts against you. That exam is closed, so the next one is a new exam with new questions.
          </p>
          {e.failure && <p className="text-sm text-danger">{e.failure}</p>}
          <Button variant="primary" onClick={() => prepare.mutate()} disabled={prepare.isPending} data-testid="exam-retake">
            {prepare.isPending ? 'Starting…' : 'Write a new exam'}
          </Button>
        </div>
      )}
      {e.state === 'passed' && e.attemptId && (
        <div className="flex flex-wrap items-center gap-3">
          <span className="flex items-center gap-1.5 font-semibold text-ok">
            <Check className="size-4" aria-hidden /> Exam passed
          </span>
          <ButtonLink to={`/exam/${e.attemptId}`} size="sm" data-testid="exam-result-link">
            See the result
          </ButtonLink>
        </div>
      )}

      <Capstone key={`${check.capstone.state}-${check.capstone.result?.text.length ?? 0}-${projectKey(check.capstone.result?.given ?? null)}`} skillId={skillId} check={check} store={store} />
      <div aria-live="polite">{error && <Notice tone="danger">{error.message}</Notice>}</div>
    </li>
  );
}

/** A skill's levels with their exams and projects. Levels not yet mapped have none. */
export function LevelChecksCard({ skillId }: { skillId: string }) {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ['levelChecks', skillId],
    queryFn: () => api.levelChecks(skillId),
    // Writing and grading happen in the background.
    refetchInterval: (q) => (q.state.data?.some((l) => ['writing', 'grading'].includes(l.exam.state) || ['writing', 'grading'].includes(l.capstone.state)) ? 1500 : false),
    // "No such skill" is an answer, not a fault to try again: it is taken at once (see `gone` below).
    retry: (failures, error) => !(error instanceof ApiError && error.status === 404) && failures < 3,
  });
  const store = (dto: LevelCheckDto[]) => qc.setQueryData(['levelChecks', skillId], dto);
  // Today's line about an exam leads here: bring the card into view once it has been drawn.
  const { hash } = useLocation();
  const anchor = useRef<HTMLDivElement>(null);
  const loaded = !!query.data && query.data.length > 0;
  useEffect(() => {
    if (hash === '#exams' && loaded) anchor.current?.scrollIntoView({ block: 'start' });
  }, [hash, loaded]);
  // "No such skill" (it was deleted, or it belongs to another profile and this page was reached with the Back button after a
  // switch): what an earlier look left in this window is not shown. It can hold a project's draft and a hand-in's words.
  const gone = query.error instanceof ApiError && query.error.status === 404;
  if (gone || !query.data || query.data.length === 0) return query.error ? <Notice tone="danger">{(query.error as Error).message}</Notice> : null;
  return (
    <div id="exams" ref={anchor} className="scroll-mt-6">
      <Card
        title={
          <span className="flex items-center gap-2.5">
            <GraduationCap className="size-5 text-accent" aria-hidden /> Level exams
          </span>
        }
      >
        <div className="space-y-4" data-testid="level-checks">
          <p className="text-muted">Each level ends with an exam and a small project. Whether you pass is decided by a fixed rule on your scores, never by the AI’s opinion.</p>
          <ul className="space-y-3">
            {query.data.map((check) => (
              <LevelCheck key={check.levelKey} skillId={skillId} check={check} store={store} />
            ))}
          </ul>
        </div>
      </Card>
    </div>
  );
}

function Result({ sitting, result }: { sitting: ExamSittingDto; result: ExamResultDto }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const retake = useMutation({
    mutationFn: () => api.prepareExam(sitting.skillId, sitting.levelKey),
    onSuccess: (dto) => {
      qc.setQueryData(['levelChecks', sitting.skillId], dto);
      void navigate(`/skills/${sitting.skillId}`);
    },
  });
  const right = result.items.filter((i) => i.grade === 'recalled').length;
  const rule = `A pass is ${points(sitting.policy.minOverall)} overall, and ${points(sitting.policy.minComponent)} in each part.`;
  return (
    <div className="animate-rise space-y-6" data-testid="exam-result">
      {result.outcome === 'passed' && (
        <section className="rounded-3xl bg-ok-soft p-6" data-testid="exam-passed">
          <p className="text-sm font-bold tracking-wide text-ok uppercase">Passed</p>
          <h2 className="mt-1 font-display text-3xl font-bold">You passed the {sitting.levelName} exam</h2>
          <p className="mt-2 text-[17px]">
            {right} of {result.items.length} answers were fully right, for {points(result.overall)}. {rule}
          </p>
          <p className="mt-2">
            {result.levelAchieved ? levelClaim(sitting) + '. The exam and the project are both done.' : 'One step is left for this level: a small project. It is waiting on the course page.'}
          </p>
        </section>
      )}
      {result.outcome === 'failed' && (
        <section className="rounded-3xl bg-warn-soft p-6" data-testid="exam-failed">
          <p className="text-sm font-bold tracking-wide text-warn uppercase">Not passed this time</p>
          <h2 className="mt-1 font-display text-3xl font-bold">Not there yet, and that’s useful to know</h2>
          <p className="mt-2 text-[17px]">
            {right} of {result.items.length} answers were fully right, for {points(result.overall)}. {rule}
          </p>
          <p className="mt-2">An exam shows what to work on. Nothing is lost, and the next one is a new exam with new questions.</p>
        </section>
      )}
      {result.outcome === 'deferred' && (
        <section className="rounded-3xl bg-sunken p-6" data-testid="exam-deferred">
          <p className="text-sm font-bold tracking-wide text-muted uppercase">No result yet</p>
          <h2 className="mt-1 font-display text-3xl font-bold">This sitting couldn’t be judged</h2>
          <p className="mt-2 text-[17px]">{result.deferredReason}</p>
        </section>
      )}

      {result.timedOut && (
        <div data-testid="exam-timed-out">
          <Notice title="The time ran out, so the exam was handed in as it stood">
            {result.unanswered > 0
              ? `${result.unanswered === 1 ? 'One question had' : `${result.unanswered} questions had`} no answer by then. An unanswered question earns nothing, and it says nothing about what you know: it is not counted against any idea.`
              : 'Every question had an answer by then, counting what you had typed for the one on screen.'}
          </Notice>
        </div>
      )}

      {result.revisit.length > 0 && (
        <Card title={result.outcome === 'passed' ? 'Worth another look' : 'What to go back over'}>
          <ul className="space-y-2" data-testid="exam-revisit">
            {result.revisit.map((n) => (
              <li key={n.nodeKey} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-sunken/70 px-4 py-2.5">
                <span className="min-w-0 flex-1 basis-56 font-medium">{n.title}</span>
                {n.lessonId && (
                  <Link to={`/lessons/${n.lessonId}`} className="text-sm font-semibold text-accent underline underline-offset-2">
                    Look back at its lesson
                  </Link>
                )}
              </li>
            ))}
          </ul>
          <p className="mt-3 text-sm text-muted">These ideas also keep coming up in your reviews.</p>
          {result.outcome !== 'passed' && (
            <div className="mt-4 flex flex-wrap gap-2">
              <Button variant="primary" onClick={() => retake.mutate()} disabled={retake.isPending} data-testid="exam-retake">
                {retake.isPending ? 'Starting…' : 'Write a new exam'}
              </Button>
              <ButtonLink to={`/skills/${sitting.skillId}`}>Back to the course</ButtonLink>
            </div>
          )}
          {retake.error && <p className="mt-2 text-sm text-danger">{(retake.error as Error).message}</p>}
        </Card>
      )}

      <Card title="How it was decided">
        <p className="text-muted">
          {rule} Each part’s score is the average of its answers; the overall score weighs the parts as the course planned them. The scores are added up by the app, not by the AI.
        </p>
        {sitting.clock && (
          <p className="mt-2 text-muted" data-testid="exam-time-rule">
            Time allowed: {minutesInWords(sitting.clock.allowedMinutes)}
            {sitting.clock.extendedTime ? ', including your extra time' : ''}. {result.timedOut ? 'The clock handed this sitting in.' : 'You handed it in before the time ended.'}
            {sitting.clock.pause.used > 0 && <span data-testid="exam-pause-record"> {pausedInWords(sitting.clock.pause.used, sitting.clock.pause.pausedMs)}</span>}
          </p>
        )}
        {/* On a phone each row becomes a short labeled list rather than a table that scrolls sideways. */}
        <table className="mt-3 w-full text-left text-[15px]" data-testid="exam-components">
          <thead className="text-xs tracking-wide text-muted uppercase max-sm:hidden">
            <tr>
              <th scope="col" className="py-1.5 pr-3 font-bold">Part</th>
              <th scope="col" className="py-1.5 pr-3 font-bold">Fully right</th>
              <th scope="col" className="py-1.5 pr-3 font-bold">Score</th>
              <th scope="col" className="py-1.5 font-bold">Needed</th>
            </tr>
          </thead>
          <tbody>
            {result.components.map((c) => (
              <tr key={c.id} className="border-t border-line max-sm:block max-sm:py-2">
                <td className="py-2 pr-3 font-medium max-sm:block max-sm:py-0.5 max-sm:font-semibold">{c.label}</td>
                <td data-label="Fully right" className="py-2 pr-3 max-sm:flex max-sm:justify-between max-sm:gap-4 max-sm:py-0.5 max-sm:pr-0 max-sm:before:text-sm max-sm:before:font-normal max-sm:before:text-muted max-sm:before:content-[attr(data-label)] tabular-nums">
                  <span>
                    {c.recalled} of {c.questions}
                    {c.graded < c.questions ? ` (${c.questions - c.graded} not graded)` : ''}
                  </span>
                </td>
                <td data-label="Score" className="py-2 pr-3 max-sm:flex max-sm:justify-between max-sm:gap-4 max-sm:py-0.5 max-sm:pr-0 max-sm:before:text-sm max-sm:before:font-normal max-sm:before:text-muted max-sm:before:content-[attr(data-label)] tabular-nums">
                  <span>{points(c.score)}</span>
                </td>
                <td data-label="Needed" className="py-2 pr-3 max-sm:flex max-sm:justify-between max-sm:gap-4 max-sm:py-0.5 max-sm:pr-0 max-sm:before:text-sm max-sm:before:font-normal max-sm:before:text-muted max-sm:before:content-[attr(data-label)]">
                  <span>
                    <span className="mr-2 tabular-nums">{points(sitting.policy.minComponent)}</span>
                    <Badge tone={c.met === null ? 'neutral' : c.met ? 'ok' : 'warn'}>{c.met === null ? 'Not enough to say' : c.met ? 'Reached' : 'Not reached'}</Badge>
                  </span>
                </td>
              </tr>
            ))}
            <tr className="border-t border-line font-semibold max-sm:block max-sm:py-2">
              <td className="py-2 pr-3 max-sm:block max-sm:py-0.5">Overall</td>
              <td data-label="Fully right" className="py-2 pr-3 max-sm:flex max-sm:justify-between max-sm:gap-4 max-sm:py-0.5 max-sm:pr-0 max-sm:before:text-sm max-sm:before:font-normal max-sm:before:text-muted max-sm:before:content-[attr(data-label)] tabular-nums">
                <span>
                  {right} of {result.items.length}
                </span>
              </td>
              <td data-label="Score" className="py-2 pr-3 max-sm:flex max-sm:justify-between max-sm:gap-4 max-sm:py-0.5 max-sm:pr-0 max-sm:before:text-sm max-sm:before:font-normal max-sm:before:text-muted max-sm:before:content-[attr(data-label)] tabular-nums">
                <span>{points(result.overall)}</span>
              </td>
              <td data-label="Needed" className="py-2 pr-3 max-sm:flex max-sm:justify-between max-sm:gap-4 max-sm:py-0.5 max-sm:pr-0 max-sm:before:text-sm max-sm:before:font-normal max-sm:before:text-muted max-sm:before:content-[attr(data-label)] tabular-nums">
                <span>{points(sitting.policy.minOverall)}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </Card>

      <Card title="Your answers">
        <ol className="space-y-5">
          {result.items.map((item) => (
            <li key={item.number} className="space-y-2 border-t border-line pt-4 first:border-t-0 first:pt-0" data-testid={`exam-item-${item.number}`}>
              <div className="flex flex-wrap items-center gap-2">
                <Badge>Question {item.number}</Badge>
                <span className="text-sm text-muted">{item.nodeTitle}</span>
                {item.standIn && <Badge>Answered in writing instead of by sound</Badge>}
                {!item.standIn && item.form === 'written' && item.media && <Badge>Answered in words instead of a picture</Badge>}
                {item.form === 'chosen' && <Badge>Answered by choosing the strokes instead of drawing them</Badge>}
              </div>
              <SafeMarkdown source={item.prompt_md} />
              <div className="rounded-xl bg-sunken/70 px-3 py-2 whitespace-pre-wrap" data-testid={`exam-given-${item.number}`}>
                <span className="text-sm font-semibold text-muted">Your answer: </span>
                <GivenAnswer item={item} />
              </div>
              {item.grade && (
                <Notice tone={GRADE[item.grade].tone} title={GRADE[item.grade].label}>
                  {item.feedbackLine && <p>{item.feedbackLine}</p>}
                  {item.criteria.length > 0 && (
                    <ul className="mt-1 space-y-1 text-sm">
                      {item.criteria.map((c) => (
                        <li key={c.criterion}>
                          {CRITERION[c.status]}
                          {c.criterion}
                        </li>
                      ))}
                    </ul>
                  )}
                </Notice>
              )}
              {/* For a character the answer is already above: the character, its order to play, and each stroke in words. Only what is said about it is left. */}
              {!(item.strokeReveal && !item.explanation_md) && (
                <details className="rounded-xl bg-accent-soft px-4 py-3">
                  <summary className="cursor-pointer font-semibold text-accent">{item.strokeReveal ? 'About this' : 'A full answer'}</summary>
                  <div className="mt-2 space-y-2">
                    {!item.strokeReveal && <SafeMarkdown source={item.answer_md} />}
                    {item.explanation_md && <SafeMarkdown source={item.explanation_md} />}
                  </div>
                </details>
              )}
            </li>
          ))}
        </ol>
      </Card>
    </div>
  );
}

/**
 * A sitting's clock, counted down in the browser from the figure the server sent. The count uses
 * the time since that figure arrived (a monotonic timer), never the computer's clock, so changing
 * the date or the time changes nothing; every response from the server sets it again.
 */
/** When each figure from the server was first seen, on the page's own monotonic timer. */
const arrivedAt = new WeakMap<ExamClockDto, number>();
function arrival(clock: ExamClockDto): number {
  let at = arrivedAt.get(clock);
  if (at === undefined) {
    at = performance.now();
    arrivedAt.set(clock, at);
  }
  return at;
}

/**
 * Counts one of the server's figures down: the exam's time left, or the pause time left. `ms` is
 * the figure as it came with `clock`. While it is not running (the exam's clock during a pause)
 * it stands still at that figure.
 */
function useTimeLeft(clock: ExamClockDto | null, ms: number | null, running: boolean): number | null {
  // A figure kept from before the page was left (the app keeps the last answer from the server for
  // a moment) is counted from when it arrived, not from now: coming back never adds time.
  const leftNow = useCallback(() => (clock && ms !== null ? Math.max(0, ms - (running ? performance.now() - arrival(clock) : 0)) : null), [clock, ms, running]);
  const [left, setLeft] = useState<number | null>(leftNow);
  useEffect(() => {
    setLeft(leftNow());
    if (!clock || !running) return;
    const timer = window.setInterval(() => setLeft(leftNow()), 1000);
    return () => window.clearInterval(timer);
  }, [clock, running, leftNow]);
  return left;
}

const HIDE_CLOCK = 'pace.exam.hideClock';
function readHidden(): boolean {
  try {
    return localStorage.getItem(HIDE_CLOCK) === '1';
  } catch {
    return false;
  }
}

/**
 * The time left, in words, by the minute. It never flashes and never changes color. It is said
 * aloud (politely) at a few fixed points only. The learner can hide it; the last minute is still
 * said, because what is typed is handed in when the time ends.
 */
function ExamClock({ clock, left, onPause, pausing, error }: { clock: ExamClockDto; left: number; onPause: () => void; pausing: boolean; error: string | null }) {
  const [hidden, setHidden] = useState(readHidden);
  const [said, setSaid] = useState('');
  const before = useRef(left);
  useEffect(() => {
    const note = examAnnouncement(clock.allowedMinutes * 60_000, before.current, left);
    before.current = left;
    if (note && (!hidden || note.kind === 'one' || note.kind === 'up')) setSaid(note.text);
  }, [left, hidden, clock.allowedMinutes]);
  // A pause beginning or ending is said once, politely, whether or not the time is shown.
  const paused = clock.pause.paused;
  const wasPaused = useRef(paused);
  useEffect(() => {
    if (paused === wasPaused.current) return;
    wasPaused.current = paused;
    setSaid(paused ? 'Paused. The clock is stopped and the questions are hidden.' : 'The clock is running again.');
  }, [paused]);
  const toggle = () => {
    const next = !hidden;
    setHidden(next);
    try {
      localStorage.setItem(HIDE_CLOCK, next ? '1' : '0');
    } catch {
      /* a convenience only */
    }
  };
  const lastMinute = left < 60_000;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl bg-sunken/70 px-4 py-2" data-testid="exam-clock">
      <Clock className="size-4 shrink-0 text-muted" aria-hidden />
      <p className="min-w-0 flex-1 basis-40 text-[15px] font-semibold" data-testid="exam-time-left">
        {paused && 'Paused. '}
        {hidden && !lastMinute ? 'The time is hidden' : `${timeLeftInWords(left)}${clock.extendedTime && !lastMinute ? ', with your extra time' : ''}${lastMinute ? '.' : ''}`}
        {lastMinute && left > 0 && <span className="font-normal text-muted"> When it ends, what you have typed is handed in as it stands.</span>}
      </p>
      {!paused && clock.pause.canPause && (
        <Button variant="ghost" size="sm" onClick={onPause} disabled={pausing} data-testid="exam-pause">
          <Pause className="size-4" aria-hidden /> Pause
        </Button>
      )}
      <Button variant="ghost" size="sm" onClick={toggle} aria-pressed={hidden} data-testid="exam-clock-toggle">
        {hidden ? 'Show the time' : 'Hide the time'}
      </Button>
      {/* Spoken at half-time, five minutes, one minute and time up; silent in between. */}
      <p className="sr-only" role="status" aria-live="polite" data-testid="exam-clock-said">
        {said}
      </p>
      {/* Why a pause could not start, if it could not. */}
      {error && (
        <p className="basis-full text-sm text-danger" role="alert" data-testid="exam-pause-error">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * A paused sitting: the question is not on the page at all (the server does not send it), and the
 * exam's clock stands still. The pause time left is counted down in words; when it runs out the
 * clock starts again by itself, and the page asks the server and shows the question again.
 */
function Paused({ clock, pauseLeft, onResume, resuming, error }: { clock: ExamClockDto; pauseLeft: number; onResume: () => void; resuming: boolean; error: Error | null }) {
  const p = clock.pause;
  const after = p.times - p.used;
  // The button that was pressed is gone, so the keyboard is put on the way back.
  const actions = useRef<HTMLDivElement>(null);
  useEffect(() => {
    actions.current?.querySelector('button')?.focus();
  }, []);
  return (
    <Card className="animate-rise">
      <div className="space-y-3" data-testid="exam-paused">
        <h2 className="text-xl font-semibold">Paused</h2>
        <p>The questions are hidden and the clock is stopped. Every answer you saved is kept, and so is what you were typing.</p>
        <p className="text-muted" data-testid="exam-pause-left">
          {pauseLeftInWords(pauseLeft)}. When it runs out, the clock starts again by itself, whether or not this page is open.{' '}
          {after > 0 ? `After this one you can pause ${after === 1 ? 'once' : `${after} times`} more.` : 'This is the last pause of this sitting.'}
        </p>
        <div ref={actions}>
          <Button variant="primary" size="lg" onClick={onResume} disabled={resuming} data-testid="exam-resume">
            <Play className="size-5" aria-hidden /> {resuming ? 'Starting the clock…' : 'Carry on'}
          </Button>
        </div>
        <div aria-live="polite">{error && <Notice tone="danger">{error.message}</Notice>}</div>
      </div>
    </Card>
  );
}

/** What the line under the question says about pausing: how many are left and how long, or that there are none. */
function pauseNote(clock: ExamClockDto): string {
  const p = clock.pause;
  if (p.times === 0) return '';
  const n = p.times - p.used;
  if (!p.canPause || n <= 0) return ' Its pauses are used up.';
  return ` You can pause ${n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`}${p.used > 0 ? ' more' : ''}: ${pauseLeftInWords(p.leftMs).toLowerCase()}.`;
}

/** How the page reaches what is being typed: to have it saved, and to read it as it is this instant. */
interface Typing {
  save: () => Promise<void>;
  now: () => { itemId: string; response: ExamResponse } | null;
}

const sameAnswer = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function Sitting({ sitting, store, flush, pausing }: { sitting: ExamSittingDto; store: (dto: ExamSittingDto) => void; flush: RefObject<Typing | null>; pausing: boolean }) {
  const qc = useQueryClient();
  const q = sitting.question;
  const sound = q?.exercise.audio;
  const media = q?.exercise.media;
  const stroke = q?.exercise.stroke;
  const kept = q && sitting.draft?.itemId === q.exercise.id ? sitting.draft.response : null;
  // What was typed or drawn before a reload or in another tab comes back from the server. A sound take that was
  // kept stays on the server: the page says it is there, and "use it" hands in the server's own copy.
  const [value, setValue] = useState<ExamResponse | null>(() => {
    if (!q || sound) return null;
    if (media) return kept ?? (media.kind === 'draw' ? { type: 'draw_canvas', strokes: [] } : { type: 'upload_critique', image_id: null });
    // A character: the strokes written (or chosen) so far.
    if (stroke) return kept ?? { type: 'handwriting_stroke', characters: [] };
    return kept ?? emptyResponse(q.exercise);
  });
  // A take or a picture that could not be measured stays on the page with its reason until another is made.
  const [remade, setRemade] = useState(false);
  const [leaving, setLeaving] = useState(false);
  // What is typed is saved a moment after each change, so that if the time runs out it is handed in as the answer.
  const latest = useRef(value);
  latest.current = value;
  const savedAs = useRef(JSON.stringify(value));
  const itemId = q?.exercise.id;
  // The server's copy can arrive a moment after the page does (coming back to the exam from another
  // page), or come from another tab. It is put in the box as long as nothing has been typed here.
  const touched = useRef(false);
  const type = (next: ExamResponse) => {
    touched.current = true;
    setValue(next);
  };
  // A finished sound take, or what a picture form holds. The forms report once when they open; only a change is news.
  const made = (next: ExamResponse | null) => {
    if (next === null || sameAnswer(next, latest.current)) return;
    setRemade(true);
    type(next);
  };
  const held = !sound && !media && !stroke && sitting.draft && sitting.draft.itemId === itemId ? JSON.stringify(sitting.draft.response) : null;
  useEffect(() => {
    if (held === null || touched.current || held === JSON.stringify(latest.current)) return;
    savedAs.current = held;
    setValue(JSON.parse(held) as ExerciseResponse);
  }, [held]);
  // Saves go to the server one at a time, in the order they were typed: a later save waits for the
  // one before it, so an older version can never land on top of a newer one. Whoever waits for
  // `save()` waits until the newest words have been sent.
  const sending = useRef<Promise<void> | null>(null);
  const pauses = sitting.clock?.pause.used;
  const retry = useRef<number | undefined>(undefined);
  const gone = useRef(false);
  const save = useCallback(async (): Promise<void> => {
    while (sending.current) await sending.current;
    const now = latest.current;
    const key = JSON.stringify(now);
    if (!itemId || !now || key === savedAs.current) return;
    const run: Promise<void> = api
      // The number of pauses this page knows of goes with the save, so the server can tell a save from before a pause.
      .examDraft(sitting.id, { itemId, response: now, pauses })
      .then(
        () => {
          savedAs.current = key;
          // The page's kept copy of the sitting learns of it too, so leaving and coming back shows these words.
          qc.setQueryData<ExamSittingDto>(['exam', sitting.id], (old) => (old && old.question?.exercise.id === itemId ? { ...old, draft: { itemId, response: now } } : old));
        },
        (e: unknown) => {
          // Refused (the question has an answer now, or the sitting is closed): there is nothing more to save.
          // Anything else (the server could not be reached) is tried again shortly, and on the next change.
          // Once the question has left the screen, the one save made on the way out is not repeated.
          if (gone.current) return;
          if (e instanceof ApiError && e.status >= 400 && e.status < 500) {
            // The page was behind (the sitting was paused and carried on with in another window, say): ask the
            // server where it stands. The words stay in the box, and are saved again once the page has caught up.
            void qc.invalidateQueries({ queryKey: ['exam', sitting.id] });
            return;
          }
          window.clearTimeout(retry.current);
          retry.current = window.setTimeout(() => void save(), 3000);
        },
      )
      .finally(() => {
        if (sending.current === run) sending.current = null;
      });
    sending.current = run;
    await run;
  }, [itemId, sitting.id, qc, pauses]);
  useEffect(() => {
    const timer = window.setTimeout(() => void save(), 1200);
    return () => window.clearTimeout(timer);
  }, [value, save]);
  useEffect(() => {
    gone.current = false;
    flush.current = { save, now: () => (itemId && latest.current ? { itemId, response: latest.current } : null) };
    const onHide = () => {
      if (document.visibilityState === 'hidden') void save();
    };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      flush.current = null;
      document.removeEventListener('visibilitychange', onHide);
      window.clearTimeout(retry.current);
      gone.current = true;
      // Leaving the question (to another page of the app, say) saves what was typed in the last moment.
      // After an answer this is refused by the server, as it should be: the answer stands.
      void save();
    };
  }, [flush, save, itemId]);
  const answer = useMutation({
    mutationFn: (body: { itemId: string; response?: ExamResponse; idk?: boolean; saved?: boolean }) => api.answerExam(sitting.id, body),
    onSuccess: (dto) => {
      // The same question came back: the answer could not be measured. Its reason is shown until another answer is made.
      if (dto.notMeasured) setRemade(false);
      store(dto);
    },
    // A refused answer means the screen was behind: show what the server has now.
    onError: () => void qc.invalidateQueries({ queryKey: ['exam', sitting.id] }),
  });
  // "Do the other question instead": the written question takes the sound question's place for good.
  const standIn = useMutation({ mutationFn: (id: string) => api.examStandIn(sitting.id, id), onSuccess: store, onError: () => void qc.invalidateQueries({ queryKey: ['exam', sitting.id] }) });
  const submit = useMutation({ mutationFn: () => api.submitExam(sitting.id), onSuccess: store });
  const abandon = useMutation({ mutationFn: () => api.abandonExam(sitting.id), onSuccess: store });
  // While a pause is on its way the words it carried are the ones that will be kept, so nothing more can be typed or sent.
  const busy = answer.isPending || submit.isPending || abandon.isPending || standIn.isPending || pausing;
  const error = (answer.error ?? standIn.error ?? submit.error ?? abandon.error) as Error | null;
  const respond = (response: ExamResponse) => q && answer.mutate({ itemId: q.exercise.id, response });
  const notMeasured = !remade ? sitting.notMeasured : null;
  // A sound take kept from before a pause or a reload, with nothing newer made on this page.
  const keptTake = sound && kept && !notMeasured && value === null ? audioGiven(kept) : null;
  return (
    <div className="space-y-5">
      {sitting.answered === 0 && q && (
        <Notice>
          <SafeMarkdown source={sitting.intro_md} />
        </Notice>
      )}
      {q ? (
        <Card className="animate-rise">
          <div className="-m-2 space-y-4 rounded-2xl p-2" data-testid="exam-question" data-exam-focus tabIndex={-1}>
            <Badge tone="accent">
              Question {q.number} of {sitting.total}
            </Badge>
            {q.standIn && (
              <p className="text-sm text-muted" data-testid="exam-stand-in">
                This written question takes the place of the sound question. It counts the same.
              </p>
            )}
            <div className="text-lg">
              <Question exercise={q.exercise} />
            </div>
            <p className="text-sm text-muted">No hints here, and nothing is marked until you hand the exam in. “I don’t know” is a fine answer, and better than a guess.</p>
            {notMeasured && (
              <div data-testid="exam-not-measured">
                <Notice tone="warn" title={sound ? 'That take could not be measured' : stroke ? 'That writing could not be checked' : 'That picture can’t be judged as it is'}>
                  <p>{notMeasured}</p>
                  <p className="mt-2">
                    {sound ? `You can make it again${q.canStandIn ? ', do the written question instead,' : ''} or leave it.` : stroke ? 'You can write it again, or leave it.' : 'You can choose another picture, answer in words instead, or leave it.'} Left as it is, it is recorded as not
                    measured: never as a wrong answer, though an exam with a question that was not measured can’t be passed on that sitting.
                  </p>
                  <Button size="sm" className="mt-2" onClick={() => answer.mutate({ itemId: q.exercise.id, saved: true })} disabled={busy} data-testid="exam-leave-unmeasured">
                    Leave it and go on
                  </Button>
                </Notice>
              </div>
            )}
            {keptTake && (
              <div data-testid="exam-kept-take">
                <Notice title="Your last take is saved">
                  <p>{keptTake} You can submit it as your answer, or make a new one below.</p>
                  <Button size="sm" className="mt-2" onClick={() => answer.mutate({ itemId: q.exercise.id, saved: true })} disabled={busy} data-testid="exam-use-kept">
                    Submit the saved take
                  </Button>
                </Notice>
              </div>
            )}
            {sound ? (
              <>
                <p className="text-sm text-muted">
                  Take as many tries as you like before you submit; what you submit is what counts, and it can’t be changed afterwards.
                  {q.canStandIn ? ' If you would rather not, or can’t, use sound here, “Do the other question instead” gives you a written question that counts the same. Once you choose it, it is the one you answer.' : ''}
                </p>
                <AudioAnswer exercise={q.exercise} mode="verify" busy={busy} onSubmit={respond} onAlternative={q.canStandIn ? () => standIn.mutate(q.exercise.id) : undefined} onTake={made} noLater />
              </>
            ) : stroke ? (
              <>
                <p className="text-sm text-muted">
                  {stroke.choosing
                    ? 'You are choosing the strokes for this question. In an exam an answer given this way counts only when every stroke is in the right order and the right way around.'
                    : 'Nothing is shown while you write, and what you submit can’t be changed afterwards. If the time ends first, the strokes you have written by then are handed in.'}
                </p>
                <StrokeAnswer
                  stroke={stroke}
                  mode="verify"
                  busy={busy}
                  onSubmit={(response) => respond(response as ExamResponse)}
                  onDontKnow={() => answer.mutate({ itemId: q.exercise.id, idk: true })}
                  // "Choose the strokes instead" is asked of the server, and is for good: the list shows the shape of the character.
                  onAlternative={() => standIn.mutate(q.exercise.id)}
                  chooseNote="In an exam, an answer given this way counts only when every stroke is in the right order and the right way around, and once you choose it you can’t go back to drawing."
                  // An exam has no skip.
                  instead={null}
                  initial={isStrokeResponse(kept) ? kept : null}
                  onDraft={made}
                  // Stroke data that has gone from this computer: the question is recorded as not measured, and the sitting moves on.
                  extra={
                    stroke.available ? undefined : (
                      <Button type="button" onClick={() => respond({ type: 'handwriting_stroke', characters: [] })} disabled={busy} data-testid="exam-stroke-go-on">
                        Go on to the next question
                      </Button>
                    )
                  }
                />
              </>
            ) : media ? (
              <>
                {sitting.noImageCall && (
                  // Said before anything is drawn: a picture handed in now waits for a grade that can't be given today.
                  <div data-testid="exam-no-image-call">
                    <Notice tone="warn" title="A picture can’t be judged right now">
                      <p>Today’s limit on AI calls is used up, and a picture needs one to be judged. You can still answer with a picture: the exam is then graded when calls are available again. An answer in words waits the same way.</p>
                    </Notice>
                  </div>
                )}
                <MediaAnswer
                  exercise={q.exercise}
                  media={media}
                  mode="verify"
                  busy={busy}
                  // The form is the lesson's and can hold any lesson answer; here it only ever gives a picture answer.
                  onSubmit={(response) => respond(response as ExamResponse)}
                  onDontKnow={() => answer.mutate({ itemId: q.exercise.id, idk: true })}
                  upload={(file) => api.uploadExamPicture(sitting.id, q.exercise.id, file)}
                  onDraft={made}
                  initial={strokesOf(kept)}
                  initialText={isMediaResponse(kept) ? kept.text : undefined}
                  initialPicture={sitting.draftPicture}
                  noSkip
                />
              </>
            ) : (
              value && (
                <>
                  <ExerciseInput exercise={q.exercise} value={value as ExerciseResponse} onChange={type} disabled={busy} />
                  <div className="flex flex-wrap gap-3">
                    <Button variant="primary" onClick={() => answer.mutate({ itemId: q.exercise.id, response: value })} disabled={busy || !hasAnswer(value as ExerciseResponse)} data-testid="exam-answer">
                      Save and go on <ArrowRight className="size-4" aria-hidden />
                    </Button>
                    <Button onClick={() => answer.mutate({ itemId: q.exercise.id, idk: true })} disabled={busy} data-testid="exam-idk">
                      I don’t know
                    </Button>
                  </div>
                </>
              )
            )}
          </div>
        </Card>
      ) : (
        <Card className="animate-rise">
          <div className="-m-2 space-y-3 rounded-2xl p-2" data-testid="exam-hand-in" data-exam-focus tabIndex={-1}>
            <h2 className="text-xl font-semibold">Every question has an answer</h2>
            <p className="text-muted">
              You answered all {sitting.total}. Once you hand the exam in it can’t be changed, and it is graded: each answer in words, and each picture that has to be looked at, is read by two separate AI graders, and the lower grade
              stands. What a microphone or a keyboard measured is graded by the app itself.
            </p>
            <Button variant="primary" size="lg" onClick={() => submit.mutate()} disabled={busy} data-testid="exam-submit">
              {submit.isPending ? 'Handing in…' : 'Hand in the exam'}
            </Button>
          </div>
        </Card>
      )}
      <div aria-live="polite">{error && <Notice tone="danger">{error.message}</Notice>}</div>
      <div className="flex flex-wrap items-center gap-3 text-sm text-muted">
        {leaving ? (
          <>
            <span data-testid="exam-abandon-ask">
              {sitting.oneSitting
                ? 'Give this sitting up? It ends here for good. Nothing is graded and nothing counts against you, but this exam can’t be sat again: the next one is a new exam with new questions. If you only need a break, close the page or pause instead, and come back to this sitting.'
                : 'Leave without handing in? Nothing will be graded or recorded, and you can sit this exam another time.'}
            </span>
            <Button variant="danger" size="sm" onClick={() => abandon.mutate()} disabled={busy} data-testid="exam-abandon-confirm">
              {sitting.oneSitting ? 'Yes, give it up' : 'Yes, leave it'}
            </Button>
            <Button size="sm" onClick={() => setLeaving(false)} data-testid="exam-abandon-cancel">
              Keep going
            </Button>
          </>
        ) : (
          <>
            <span>
              {sitting.clock
                ? `Your answers are saved as you go, and so is what you are typing${sound ? ' (and a take, once it is finished)' : media ? ' or drawing' : ''}. The clock keeps running if you close this page.${pauseNote(sitting.clock)}${sitting.oneSitting ? ' If you leave, you come back to this same sitting.' : ''}`
                : 'Your answers are saved as you go. You can close this and carry on later.'}
            </span>
            <Button variant="ghost" size="sm" onClick={() => setLeaving(true)} data-testid="exam-abandon">
              {sitting.oneSitting ? 'Give up this sitting' : 'Leave this exam'}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

export function ExamPage() {
  const { attemptId = '' } = useParams();
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ['exam', attemptId],
    queryFn: () => api.examSitting(attemptId),
    // Grading happens in the background. A timed sitting asks the server for the time again every
    // half minute, and whenever the window is looked at again, so the countdown never drifts far.
    refetchInterval: (q) => (q.state.data?.status === 'grading' && !q.state.data.error ? 1200 : q.state.data?.status === 'open' && q.state.data.clock ? 30_000 : false),
    refetchOnWindowFocus: (q) => q.state.data?.status === 'open' && !!q.state.data.clock,
    // Coming back to the page always asks the server where the sitting stands.
    refetchOnMount: 'always',
  });
  const store = (dto: ExamSittingDto) => {
    qc.setQueryData(['exam', attemptId], dto);
    void qc.invalidateQueries({ queryKey: ['levelChecks', dto.skillId] });
    void qc.invalidateQueries({ queryKey: ['today'] });
  };
  const regrade = useMutation({ mutationFn: () => api.regradeExam(attemptId), onSuccess: store });

  const open = query.data?.status === 'open';
  const clock = query.data?.clock ?? null;
  const paused = open && clock?.pause.paused === true;
  // While paused the exam's clock stands still and the pause time runs down instead.
  const left = useTimeLeft(clock, clock?.remainingMs ?? null, open && !paused);
  const pauseLeft = useTimeLeft(clock, clock?.pause.leftMs ?? null, paused);
  // What is being typed, saved on request: the question on screen registers how.
  const flush = useRef<Typing | null>(null);
  // When the countdown ends, the server is asked at once to hand the sitting in, and the request
  // carries what is typed at this instant. It waits for nothing: a save still on its way (or stuck)
  // cannot hold it up, and the server stores these words and closes the sitting in one step, so an
  // older save that lands afterwards is refused. The server decides by its own clock; if it says
  // there is still time, the countdown is set again.
  const timeUp = useMutation({
    mutationFn: () => api.examTimeUp(attemptId, flush.current?.now() ?? undefined),
    onSuccess: store,
    onError: () => void qc.invalidateQueries({ queryKey: ['exam', attemptId] }),
  });
  const asked = useRef<ExamClockDto | null>(null);
  const handIn = timeUp.mutate;
  useEffect(() => {
    // Once per figure from the server: a refusal brings a new figure, and with it another go.
    if (!open || paused || !clock || left === null || left > 0 || asked.current === clock) return;
    asked.current = clock;
    handIn();
  }, [open, paused, clock, left, handIn]);

  // A pause carries what is typed at this instant, like the time-up request: the server saves the
  // words and hides the question in one step, so nothing typed is lost and no older save can land
  // on top. From then on the question is not on this page at all.
  // If a pause or a "carry on" fails (its answer was lost on the way, say), the page cannot know whether it
  // took effect. The server is asked, and the request counts as still under way until that answer is in, so
  // the question stays locked meanwhile and nothing is typed against a state the page does not know.
  const refresh = () => qc.invalidateQueries({ queryKey: ['exam', attemptId] });
  // The words are read at the press itself, and the box is locked until the answer is back, so none can be typed after the reading.
  const pause = useMutation({ mutationFn: (typed: ReturnType<Typing['now']>) => api.pauseExam(attemptId, typed ?? undefined), onSuccess: store, onError: refresh });
  const resume = useMutation({ mutationFn: () => api.resumeExam(attemptId), onSuccess: store, onError: refresh });
  // When the pause time runs out the server has already started the clock again: ask it, once per figure.
  const woke = useRef<ExamClockDto | null>(null);
  useEffect(() => {
    if (!paused || !clock || pauseLeft === null || pauseLeft > 0 || woke.current === clock) return;
    woke.current = clock;
    void qc.invalidateQueries({ queryKey: ['exam', attemptId] });
  }, [paused, clock, pauseLeft, qc, attemptId]);
  // Coming out of a pause, the keyboard is put on the question that has come back.
  const cameFromPause = useRef(false);
  useEffect(() => {
    if (paused) cameFromPause.current = true;
    else if (cameFromPause.current) {
      cameFromPause.current = false;
      document.querySelector<HTMLElement>('[data-exam-focus]')?.focus();
    }
  }, [paused]);

  if (query.isLoading) return <p className="text-muted">Loading…</p>;
  if (query.isError || !query.data) {
    return (
      <div className="space-y-3">
        <Notice tone="danger">{(query.error as Error | null)?.message ?? 'That exam could not be loaded.'}</Notice>
        <Link to="/skills" className="font-semibold text-accent underline">
          Back to skills
        </Link>
      </div>
    );
  }
  const sitting = query.data;
  const pct = sitting.total ? Math.round((sitting.answered / sitting.total) * 100) : 0;
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <header className="space-y-3">
        <Link to={`/skills/${sitting.skillId}`} className="inline-flex items-center gap-1.5 text-sm font-semibold text-muted hover:text-fg">
          <ArrowLeft className="size-4" aria-hidden /> {sitting.skillTitle}
        </Link>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-[2rem] leading-tight font-bold">Level exam: {sitting.levelName}</h1>
          {sitting.frameworkEquivalent.trim() && <Badge>{sitting.frameworkEquivalent}</Badge>}
        </div>
        {sitting.status === 'open' && (
          <div className="flex items-center gap-3">
            <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-sunken" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Questions answered">
              <div className="h-full rounded-full bg-linear-to-r from-accent to-accent-2 transition-[width] duration-500 ease-out" style={{ width: `${pct}%` }} />
            </div>
            <span className="text-sm font-semibold text-muted tabular-nums" data-testid="exam-position">
              {sitting.answered} of {sitting.total} answered
            </span>
          </div>
        )}
        {sitting.status === 'open' && sitting.clock && left !== null && <ExamClock clock={sitting.clock} left={left} onPause={() => pause.mutate(flush.current?.now() ?? null)} pausing={pause.isPending} error={(pause.error as Error | null)?.message ?? null} />}
      </header>

      {sitting.status === 'open' && sitting.answered === 0 && sitting.question && sitting.clock && (
        <p className="text-muted" data-testid="exam-timed-note">
          This sitting is timed: {minutesInWords(sitting.clock.allowedMinutes)} in all{sitting.clock.extendedTime ? ', including your extra time' : ''}, counted from when you started it.
        </p>
      )}

      {sitting.status === 'open' && paused && sitting.clock && <Paused clock={sitting.clock} pauseLeft={pauseLeft ?? sitting.clock.pause.leftMs} onResume={() => resume.mutate()} resuming={resume.isPending} error={resume.error as Error | null} />}
      {sitting.status === 'open' && !paused && <Sitting key={`${sitting.question?.exercise.id ?? 'hand-in'}${sitting.question?.exercise.stroke?.choosing ? ':choose' : ''}`} sitting={sitting} store={store} flush={flush} pausing={pause.isPending} />}

      {sitting.status === 'grading' && (
        <Card>
          <div className="space-y-3" data-testid="exam-grading">
            <h2 className="text-xl font-semibold">Handed in</h2>
            {sitting.endedBy === 'time' && (
              <p data-testid="exam-time-up">
                The time ran out, so the exam was handed in as it stood. Every answer you had saved is in, and so is what you had typed, drawn or finished recording for the question on screen.
              </p>
            )}
            {sitting.error ? (
              <Notice tone="warn" title="Not graded yet">
                <p>{sitting.error}</p>
                <Button size="sm" className="mt-2" onClick={() => regrade.mutate()} disabled={regrade.isPending} data-testid="exam-regrade">
                  Grade it again
                </Button>
              </Notice>
            ) : sitting.job?.status === 'paused' ? (
              <Notice tone="warn" title="Paused">
                {sitting.job.error ?? 'Waiting for the AI engine.'} Your answers are saved, and grading carries on by itself.
              </Notice>
            ) : (
              <Meter value={(sitting.job?.progress ?? 0) / 100} label={sitting.job?.stage && sitting.job.stage !== 'Queued' ? sitting.job.stage : 'Waiting to start'} />
            )}
            <p className="text-sm text-muted">You can leave this page. The result will be here when you come back.</p>
            {regrade.error && <Notice tone="danger">{(regrade.error as Error).message}</Notice>}
          </div>
        </Card>
      )}

      {sitting.status === 'abandoned' && !sitting.oneSitting && (
        <Notice title={sitting.endedBy === 'time' ? 'The time ran out before any answer was saved' : 'You left this sitting'}>
          Nothing was graded and nothing was recorded. The exam is still on the <Link to={`/skills/${sitting.skillId}#exams`} className="font-semibold text-accent underline">course page</Link> whenever you want it
          {sitting.endedBy === 'time' ? ', with its full time' : ''}.
        </Notice>
      )}
      {sitting.status === 'abandoned' && sitting.oneSitting && (
        <div data-testid="exam-given-up">
          <Notice title={sitting.endedBy === 'time' ? 'The time ran out before any answer was saved' : 'You gave this sitting up'}>
            Nothing was graded and nothing counts against you. This exam is closed. When you want another try, a new exam with new questions can be written on the{' '}
            <Link to={`/skills/${sitting.skillId}#exams`} className="font-semibold text-accent underline">
              course page
            </Link>
            .
          </Notice>
        </div>
      )}

      {sitting.result && <Result sitting={sitting} result={sitting.result} />}
    </div>
  );
}
