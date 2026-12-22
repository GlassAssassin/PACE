import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, CalendarClock, Check, Compass, GraduationCap, History, Minus, Plus, Sparkles } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import type { ExamTodayDto, ProfileDto, ReviewStartInput, SelftestDto, TodayDto, TodayLessonDto } from '@pace/core';
import { EngineNotice } from './EngineNotice';
import { api } from '../api';
import { Button, ButtonLink, Card, Input, Notice, PageHeader, Ring, Segmented, SkillGlyph } from '../ui';
import { TransferOffer } from './Progress';
import { STEP_LABEL } from './Skills';
import { UnitCheckLines } from './UnitCheckLines';
import { EngineCheck } from './Welcome';

type Mode = TodayDto['mode'];

export function SelftestResult({ result }: { result: SelftestDto }) {
  if (result.status === 'succeeded' && result.output) {
    return (
      <Notice tone="ok" title="The engine answered">
        <span data-testid="selftest-ok">
          “{result.output.note}” · {(result.durationMs / 1000).toFixed(1)} s
        </span>
      </Notice>
    );
  }
  if (result.status === 'rate_limited') {
    return (
      <Notice tone="warn" title="Claude usage limit reached">
        Your Claude plan’s limit is used up for now.
        {result.resetsAt ? ` It resets ${new Date(result.resetsAt * 1000).toLocaleString(undefined, { weekday: 'long', hour: 'numeric', minute: '2-digit' })}.` : ''} Everything
        that needs no AI still works.
      </Notice>
    );
  }
  if (result.status === 'budget') {
    return <Notice tone="warn" title="Daily cap reached">{result.errors[0]} Raise it under Settings → AI engine.</Notice>;
  }
  return (
    <Notice tone="danger" title="The engine test didn’t pass">
      {result.errors.join(' ') || `Status: ${result.status}.`}
    </Notice>
  );
}

// ---- Today's choices: how long, and which kind of session. Remembered for the day only. ----

const todayKey = () => new Date().toLocaleDateString('en-CA');
interface DayChoice {
  day: string;
  mode: Mode;
  minutes: number;
}
function readChoice(profile: ProfileDto): DayChoice {
  const fallback: DayChoice = { day: todayKey(), mode: 'standard', minutes: profile.dailyMinutesDefault };
  try {
    const saved = JSON.parse(localStorage.getItem(`pace.today.${profile.id}`) ?? 'null') as Partial<DayChoice> | null;
    if (saved?.day === fallback.day && (saved.mode === 'quick' || saved.mode === 'standard' || saved.mode === 'deep') && typeof saved.minutes === 'number') {
      return { day: fallback.day, mode: saved.mode, minutes: saved.minutes };
    }
  } catch {
    /* a convenience only */
  }
  return fallback;
}
function saveChoice(profile: ProfileDto, choice: DayChoice): void {
  try {
    localStorage.setItem(`pace.today.${profile.id}`, JSON.stringify(choice));
  } catch {
    /* a convenience only */
  }
}

const MODES: { value: Mode; label: string; hint: string }[] = [
  { value: 'quick', label: 'Quick', hint: 'About five minutes, reviews only' },
  { value: 'standard', label: 'Standard', hint: 'Reviews, then your lesson' },
  { value: 'deep', label: 'Deep', hint: 'Reviews, then a longer lesson block' },
];

function MinutesStepper({ minutes, onChange }: { minutes: number; onChange: (m: number) => void }) {
  const step = (by: number) => onChange(Math.max(5, Math.min(240, minutes + by)));
  return (
    <div className="inline-flex items-center rounded-full bg-sunken p-1" role="group" aria-label="Minutes for today">
      <button className="flex size-9 items-center justify-center rounded-full text-muted hover:bg-panel hover:text-fg disabled:opacity-40" onClick={() => step(-5)} disabled={minutes <= 5} aria-label="Five minutes less">
        <Minus className="size-4" aria-hidden />
      </button>
      <span className="min-w-20 text-center text-sm font-semibold tabular-nums" data-testid="today-minutes">
        {minutes} min
      </span>
      <button className="flex size-9 items-center justify-center rounded-full text-muted hover:bg-panel hover:text-fg disabled:opacity-40" onClick={() => step(5)} disabled={minutes >= 240} aria-label="Five minutes more">
        <Plus className="size-4" aria-hidden />
      </button>
    </div>
  );
}

/** How far off a moment is, in words. `now` is the app's own clock. */
export function fromNow(at: number, now: number): string {
  const hours = (at - now) / 3_600_000;
  if (hours <= 1) return 'within the hour';
  if (hours < 20) return `in about ${Math.round(hours)} hours`;
  const days = Math.round(hours / 24);
  return days <= 1 ? 'tomorrow' : `in ${days} days`;
}

// ---- The reviews panel: the first thing to do today ----

function Hero({ eyebrow, title, children, ring, actions }: { eyebrow: string; title: ReactNode; children?: ReactNode; ring: ReactNode; actions?: ReactNode }) {
  return (
    <section className="on-ink relative overflow-hidden rounded-[2rem] bg-ink p-6 text-ink-fg shadow-lift sm:p-8" data-testid="today-reviews">
      <div aria-hidden className="pointer-events-none absolute -top-28 -right-20 size-80 rounded-full bg-brand/60 blur-3xl" />
      <div aria-hidden className="pointer-events-none absolute -bottom-32 left-10 size-64 rounded-full bg-accent-2/30 blur-3xl" />
      <div className="relative flex flex-wrap items-center gap-x-7 gap-y-5">
        {ring}
        <div className="min-w-0 flex-1 basis-64">
          <p className="text-sm font-bold tracking-wide text-spark uppercase">{eyebrow}</p>
          <h2 className="mt-1 text-[1.75rem] leading-tight font-bold sm:text-[2rem]">{title}</h2>
          {children && <div className="mt-2 max-w-xl text-[17px] text-ink-muted">{children}</div>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-3">{actions}</div>}
      </div>
    </section>
  );
}

function ReviewsHero({ today, start, starting, end }: { today: TodayDto; start: (input: Partial<ReviewStartInput>) => void; starting: boolean; end: (sessionId: string) => void }) {
  const r = today.reviews;
  const big = (text: ReactNode) => <span className="font-display text-4xl font-bold tabular-nums">{text}</span>;
  if (r.session) {
    const left = r.session.total - r.session.position;
    return (
      <Hero
        eyebrow="Reviews"
        title="You’re partway through"
        ring={
          <Ring onInk size={116} value={r.session.total ? r.session.position / r.session.total : 0} label={`${r.session.position} of ${r.session.total} done`}>
            {big(left)}
          </Ring>
        }
        actions={
          <>
            <ButtonLink to={`/review/${r.session.id}`} variant="primary" size="lg" data-testid="resume-reviews">
              Carry on <ArrowRight className="size-5" aria-hidden />
            </ButtonLink>
            <Button variant="onInk" onClick={() => end(r.session!.id)} data-testid="end-review">
              End this session
            </Button>
          </>
        }
      >
        {left === 1 ? 'One left in this session.' : `${left} left in this session.`} It stays open for the rest of today. Ending it leaves whatever is still due for another time.
      </Hero>
    );
  }
  if (r.count === 0) {
    return (
      <Hero
        eyebrow="Reviews"
        title={r.heldForCalls ? 'A picture review is waiting' : r.hasCards ? 'Nothing to review right now' : 'Reviews start after your first lesson'}
        ring={
          <Ring onInk size={116} value={r.hasCards && !r.heldForCalls ? 1 : 0} label={r.heldForCalls ? 'One review is waiting' : r.hasCards ? 'All caught up' : 'No reviews yet'}>
            {r.hasCards && !r.heldForCalls ? <Check className="size-10 text-spark" aria-hidden /> : <CalendarClock className="size-9 text-ink-muted" aria-hidden />}
          </Ring>
        }
      >
        {r.heldForCalls
          ? null
          : r.hasCards
          ? r.nextDueAt
            ? `You’re caught up. The next one comes due ${fromNow(r.nextDueAt, today.now)}.`
            : 'You’re caught up.'
          : 'Each idea you learn comes back here just before you’d forget it. A few minutes a day is what makes it stick.'}
        {r.heldForCalls && <HeldForCalls only />}
      </Hero>
    );
  }
  const minutes = `About ${r.minutes} ${r.minutes === 1 ? 'minute' : 'minutes'}.`;
  if (today.welcomeBack) {
    return (
      <Hero
        eyebrow="Welcome back"
        title="Nothing’s owed."
        ring={
          <Ring onInk size={116} value={0} label={`${r.count} reviews in a short set`}>
            {big(r.count)}
          </Ring>
        }
        actions={
          <>
            <Button variant="primary" size="lg" onClick={() => start({})} disabled={starting} data-testid="start-reviews">
              A short set <ArrowRight className="size-5" aria-hidden />
            </Button>
            {/* Offered only when there is more due than a short set holds. */}
            {r.more && (
              <Button variant="onInk" onClick={() => start({ scope: 'catch_up' })} disabled={starting} data-testid="start-catch-up">
                A longer catch-up
              </Button>
            )}
          </>
        }
      >
        <p data-testid="welcome-back">
          Pick up wherever suits you. A short set of {r.count} is the best use of a few minutes. {minutes}
        </p>
        {today.welcomeBack.costLine && <p className="mt-1.5">{today.welcomeBack.costLine}</p>}
        {r.heldForCalls && <HeldForCalls />}
        {today.welcomeBack.skills.length > 1 && (
          <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
            <span>Or just one skill:</span>
            {today.welcomeBack.skills.map((s) => (
              <Button key={s.id} variant="onInk" size="sm" onClick={() => start({ skillId: s.id })} disabled={starting}>
                {s.title}
              </Button>
            ))}
          </div>
        )}
      </Hero>
    );
  }
  return (
    <Hero
      eyebrow="Reviews"
      title={r.count === 1 ? 'One review is ready' : `${r.count} reviews are ready`}
      ring={
        <Ring onInk size={116} value={0} label={`${r.count} reviews ready`}>
          {big(r.count)}
        </Ring>
      }
      actions={
        <Button variant="primary" size="lg" onClick={() => start({})} disabled={starting} data-testid="start-reviews">
          {starting ? 'Starting…' : 'Start reviews'} <ArrowRight className="size-5" aria-hidden />
        </Button>
      }
    >
      {minutes} {r.more ? 'More is due than fits today; these are the ones worth the most right now.' : 'These are the ideas closest to slipping.'}
      {r.heldForCalls && <HeldForCalls />}
    </Hero>
  );
}

/** Said when a review whose answer is a picture is due and can't be offered: judging a picture takes an AI call, and today's are used up. */
function HeldForCalls({ only = false }: { only?: boolean }) {
  return (
    <p className={only ? undefined : 'mt-1.5'} data-testid="held-for-calls">
      {only ? 'It is due, but judging' : 'A picture review is waiting too. Judging'} a picture takes an AI call, and today’s limit is used up, so it will be offered again tomorrow.
    </p>
  );
}

// ---- Lessons and skills ----

function LessonTile({ lesson }: { lesson: TodayLessonDto }) {
  return (
    <Link
      to={`/lessons/${lesson.lessonId}`}
      className="group flex items-center gap-4 rounded-3xl border border-line/70 bg-panel p-5 shadow-card transition-[transform,box-shadow] hover:-translate-y-0.5 hover:shadow-lift"
      data-testid="today-lesson"
    >
      <span className="hidden sm:block">
        <SkillGlyph id={lesson.skillId} title={lesson.skillTitle} size="lg" />
      </span>
      <span className="sm:hidden">
        <SkillGlyph id={lesson.skillId} title={lesson.skillTitle} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-muted">
          {lesson.started ? 'In progress' : 'Next lesson'} · {lesson.skillTitle}
        </span>
        <span className="block text-lg leading-snug font-semibold">{lesson.title}</span>
        {lesson.estMinutes !== null && <span className="block text-sm text-muted">About {Math.round(lesson.estMinutes)} minutes</span>}
      </span>
      <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-sunken text-fg transition-colors group-hover:bg-cta group-hover:text-cta-fg" aria-hidden>
        <ArrowRight className="size-5" />
      </span>
    </Link>
  );
}

/** A course suggestion that is waiting: made after a unit, so easy to miss without a pointer. */
function PlanChecks({ today }: { today: TodayDto }) {
  if (today.planChecks.length === 0) return null;
  return (
    <ul className="space-y-2" data-testid="today-plan-checks">
      {today.planChecks.map((p) => (
        <li key={p.skillId}>
          <Link to={`/skills/${p.skillId}`} className="flex items-center gap-3 rounded-2xl border border-line bg-panel px-4 py-3 shadow-card transition-colors hover:border-accent/50">
            <Compass className="size-5 shrink-0 text-accent" aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="font-semibold">A suggestion for {p.skillTitle} is waiting.</span> <span className="text-muted">Have a look and say yes or not now.</span>
            </span>
            <ArrowRight className="size-4 shrink-0 text-muted" aria-hidden />
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** What a level's project line says. It always leads to the course page, where the project lives. */
function projectLine(x: ExamTodayDto): { lead: string; rest: string; to: string } {
  const project = `${x.levelName} project for ${x.skillTitle}`;
  const to = `/skills/${x.skillId}#exams`;
  switch (x.kind) {
    case 'grading':
      return { lead: `Your ${project} is handed in and being read.`, rest: 'The result will be here when it is done.', to };
    case 'result':
      return { lead: `The result of your ${project} is ready.`, rest: 'Open it when you want to see how it went.', to };
    case 'writing':
      return { lead: `The brief for your ${project} is being written and checked.`, rest: 'That takes a few minutes.', to };
    case 'ready':
      return { lead: `Your ${project} is ready to start.`, rest: 'Its brief is written. Work on it whenever suits you.', to };
    case 'open':
      return { lead: `Your ${project} is in progress.`, rest: 'Add to it and hand it in again whenever you like.', to };
    case 'stopped':
      return { lead: `The brief for your ${project} couldn’t be written.`, rest: 'You can ask for it again.', to };
    default:
      return { lead: `Next for ${x.levelName} in ${x.skillTitle}: a small project.`, rest: 'Have its brief written whenever you like.', to };
  }
}

/** What one line about an exam says, and where it leads. Never a score, a result, or anything that is "due". */
function examLine(x: ExamTodayDto): { lead: string; rest: string; to: string } {
  if (x.subject === 'project') return projectLine(x);
  const exam = `${x.levelName} exam for ${x.skillTitle}`;
  const course = `/skills/${x.skillId}#exams`;
  const sitting = x.attemptId ? `/exam/${x.attemptId}` : course;
  const clock = x.minutesLeft === null ? '' : x.minutesLeft < 1 ? 'Less than a minute is left on its clock.' : `About ${x.minutesLeft} ${x.minutesLeft === 1 ? 'minute is' : 'minutes are'} left on its clock.`;
  switch (x.kind) {
    case 'open':
      // A paused sitting's clock stands still; the pause ends by itself when its time runs out.
      if (x.paused) return { lead: `Your ${exam} is paused.`, rest: `${clock} The clock starts again when you carry on, or by itself when the pause time runs out.`.trim(), to: sitting };
      return { lead: `Your ${exam} is under way.`, rest: clock || 'Carry on whenever you like.', to: sitting };
    case 'retake':
      // Said once per result, with no word about how the last one went.
      return { lead: `A new ${exam} can be written whenever you’re ready.`, rest: 'It will have new questions. There is no hurry.', to: course };
    case 'grading':
      return { lead: `Your ${exam} is handed in and being graded.`, rest: 'The result will be here when it is done.', to: sitting };
    case 'result':
      return { lead: `The result of your ${exam} is ready.`, rest: 'Open it when you want to see how it went.', to: sitting };
    case 'writing':
      return { lead: `Your ${exam} is being written and checked.`, rest: 'That takes a few minutes.', to: course };
    case 'ready':
      return {
        lead: `Your ${exam} is written and waiting.`,
        rest: `${x.questions ?? 0} ${x.questions === 1 ? 'question' : 'questions'}${x.timeAllowedMinutes !== null ? `, timed at ${x.timeAllowedMinutes} ${x.timeAllowedMinutes === 1 ? 'minute' : 'minutes'}` : ''}. Start it whenever suits you.`,
        to: course,
      };
    case 'offer':
      return { lead: `You’re ready for the ${exam}.`, rest: 'Have it written whenever you like.', to: course };
    case 'stopped':
      return { lead: `The ${exam} couldn’t be written.`, rest: 'You can ask for it again.', to: course };
  }
}

/** Level exams and projects, one calm line per level: what can be done, and a way to it. */
function ExamLines({ exams }: { exams: ExamTodayDto[] }) {
  const qc = useQueryClient();
  // "Not now" puts the offer of a new exam away for good; the course page still has it.
  const later = useMutation({ mutationFn: (attemptId: string) => api.retakeLater(attemptId), onSettled: () => qc.invalidateQueries({ queryKey: ['today'] }) });
  if (exams.length === 0) return null;
  return (
    <ul className="space-y-2" data-testid="today-exams">
      {exams.map((x) => {
        const line = examLine(x);
        if (x.kind === 'retake') {
          // An offer, not a task: it can be taken up or put away, so it has both a way in and a "Not now".
          return (
            <li key={`${x.skillId}-${x.levelKey}`}>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-line bg-panel px-4 py-3 shadow-card" data-testid="today-exam-retake">
                <GraduationCap className="size-5 shrink-0 text-accent" aria-hidden />
                <p className="min-w-0 flex-1 basis-64">
                  <span className="font-semibold">{line.lead}</span> <span className="text-muted">{line.rest}</span>
                </p>
                <div className="flex flex-wrap gap-2">
                  <ButtonLink to={line.to} size="sm" data-testid="today-retake-open">
                    Go to the exam <ArrowRight className="size-4" aria-hidden />
                  </ButtonLink>
                  <Button variant="ghost" size="sm" onClick={() => x.attemptId && later.mutate(x.attemptId)} disabled={later.isPending} data-testid="today-retake-later">
                    Not now
                  </Button>
                </div>
              </div>
            </li>
          );
        }
        return (
          <li key={`${x.skillId}-${x.levelKey}`}>
            <Link to={line.to} className="flex items-center gap-3 rounded-2xl border border-line bg-panel px-4 py-3 shadow-card transition-colors hover:border-accent/50" data-testid={`today-${x.subject}-${x.kind}`}>
              <GraduationCap className="size-5 shrink-0 text-accent" aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="font-semibold">{line.lead}</span> <span className="text-muted">{line.rest}</span>
              </span>
              <ArrowRight className="size-4 shrink-0 text-muted" aria-hidden />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** The later look-back at the memory activities: one line, once it has opened, with a way to put it away for good. */
function LookBackOffer({ later, busy }: { later: () => void; busy: boolean }) {
  return (
    <Card className="animate-rise">
      <div className="flex flex-wrap items-center gap-4" data-testid="today-lookback">
        <span className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-accent-soft text-accent" aria-hidden>
          <History className="size-6" />
        </span>
        <div className="min-w-0 flex-1 basis-72">
          <h2 className="text-lg font-semibold">A look back</h2>
          <p className="text-muted">Two minutes: the words and symbols from the memory activities once more, without seeing them again. It shows the app how fast new things fade for you. Never a score.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <ButtonLink to="/learn/activity/delayed" variant="primary" data-testid="today-lookback-start">
            Start <ArrowRight className="size-4" aria-hidden />
          </ButtonLink>
          <Button variant="ghost" onClick={later} disabled={busy} data-testid="today-lookback-later">
            Not now
          </Button>
        </div>
      </div>
    </Card>
  );
}

/** "Need more information", the written kind: two short practice problems on ideas already learned. Offered rarely, always skippable. */
function QuickCheckOffer({ check, mode, skip, busy }: { check: NonNullable<TodayDto['quickCheck']>; mode: TodayDto['mode']; skip: () => void; busy: boolean }) {
  return (
    <Card className="animate-rise">
      <div className="flex flex-wrap items-center gap-4" data-testid="today-quick-check">
        <span className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-accent-soft text-accent" aria-hidden>
          <Compass className="size-6" />
        </span>
        <div className="min-w-0 flex-1 basis-72">
          <h2 className="text-lg font-semibold">Need more information</h2>
          <p className="text-muted">
            {check.started
              ? `You started a quick check on ${check.skillTitle}. It picks up where you left it.`
              : check.recap
                ? `A quick check so I can teach you better: two practice problems on ideas you already know from ${check.skillTitle}, then a short recap and a question from memory for each. About three minutes, and it counts as practice.`
                : `A quick check so I can teach you better: two short practice problems from ${check.skillTitle}, on ideas you already know. About three minutes, and it counts as practice.`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <ButtonLink to={`/checks/${check.probeId}?mode=${mode}`} variant="primary" data-testid="quick-check-open">
            {check.started ? 'Carry on' : 'Have a look'} <ArrowRight className="size-4" aria-hidden />
          </ButtonLink>
          {!check.started && (
            <Button variant="ghost" onClick={skip} disabled={busy} data-testid="quick-check-skip">
              Skip
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}

/** "Need more information": offered rarely, always skippable, and made of reviews that are due anyway. */
function CheckOffer({ check, start, skip, busy }: { check: NonNullable<TodayDto['check']>; start: () => void; skip: () => void; busy: boolean }) {
  return (
    <Card className="animate-rise">
      <div className="flex flex-wrap items-center gap-4" data-testid="today-check">
        <span className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-accent-soft text-accent" aria-hidden>
          <Compass className="size-6" />
        </span>
        <div className="min-w-0 flex-1 basis-72">
          <h2 className="text-lg font-semibold">Need more information</h2>
          <p className="text-muted">
            A quick 2-minute check so I can teach you better: {check.items} of today’s reviews from {check.skillTitle}, and after each answer, a pick of how sure you are. It counts as review.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" onClick={start} disabled={busy} data-testid="check-start">
            Start <ArrowRight className="size-4" aria-hidden />
          </Button>
          <Button variant="ghost" onClick={skip} disabled={busy} data-testid="check-skip">
            Skip
          </Button>
        </div>
      </div>
    </Card>
  );
}

function Lessons({ today }: { today: TodayDto }) {
  const lessons = [...today.inProgress, ...today.next];
  if (today.mode === 'quick') return <p className="text-muted">Quick is reviews only. Switch to Standard when you have time for a lesson.</p>;
  if (lessons.length === 0) return null;
  return (
    <section className="space-y-3">
      <h2 className="text-xl font-semibold">{today.inProgress.length > 0 ? 'Then, your lesson' : 'Then, something new'}</h2>
      <div className={`grid gap-4 ${lessons.length > 1 ? 'lg:grid-cols-2' : ''}`}>
        {lessons.map((l) => (
          <LessonTile key={l.lessonId} lesson={l} />
        ))}
      </div>
    </section>
  );
}

function SkillsToday() {
  const navigate = useNavigate();
  const skills = useQuery({ queryKey: ['skills'], queryFn: api.skills });
  const [wish, setWish] = useState('');
  if (!skills.data) return null;
  if (skills.data.length === 0) {
    const submit = (e: FormEvent) => {
      e.preventDefault();
      void navigate(`/skills/new${wish.trim() ? `?q=${encodeURIComponent(wish.trim())}` : ''}`);
    };
    return (
      <Card className="animate-rise">
        <div className="flex flex-wrap items-center gap-5">
          <span className="flex size-14 shrink-0 items-center justify-center rounded-2xl bg-accent-soft text-accent" aria-hidden>
            <Sparkles className="size-7" />
          </span>
          <div className="min-w-0 flex-1 basis-72">
            <h2 className="text-2xl font-bold">What do you want to learn?</h2>
            <p className="mt-1 text-muted">Type anything you want to learn, and the app plans a course for it.</p>
            <form onSubmit={submit} className="mt-4 flex flex-wrap gap-3">
              <Input className="min-w-0 flex-1 basis-56" aria-label="Something to learn" value={wish} onChange={(e) => setWish(e.target.value)} placeholder="Conversational Spanish, statistics, sourdough…" maxLength={300} />
              <Button type="submit" variant="primary">
                Learn something new
              </Button>
            </form>
          </div>
        </div>
      </Card>
    );
  }
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-xl font-semibold">Your skills</h2>
        <Link to="/skills/new" className="text-sm font-semibold text-accent hover:underline">
          Learn something new
        </Link>
      </div>
      <ul className="grid gap-3 sm:grid-cols-2" data-testid="today-skills">
        {skills.data.slice(0, 6).map((s) => (
          <li key={s.id}>
            <Link to={`/skills/${s.id}`} className="flex items-center gap-3 rounded-2xl border border-line/70 bg-panel px-4 py-3 transition-colors hover:border-fg/25">
              <SkillGlyph id={s.id} title={s.title} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{s.title}</span>
                <span className="block truncate text-sm text-muted">
                  {s.masteredCount + s.learningCount > 0 ? `${s.masteredCount} mastered · ${s.learningCount} in progress` : STEP_LABEL[s.step]}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Today({ profile }: { profile: ProfileDto }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [choice, setChoice] = useState(() => readChoice(profile));
  const choose = (next: Partial<DayChoice>) => {
    const updated = { ...choice, ...next, day: todayKey() };
    setChoice(updated);
    saveChoice(profile, updated);
  };
  const today = useQuery({
    queryKey: ['today', choice.mode, choice.minutes],
    queryFn: () => api.today(choice.mode, choice.minutes),
    refetchOnMount: 'always',
    placeholderData: (previous) => previous,
    // An exam being written or graded finishes in the background: look again until it has.
    refetchInterval: (q) => (q.state.data?.exams.some((x) => x.kind === 'writing' || x.kind === 'grading') ? 3000 : false),
  });
  const start = useMutation({
    mutationFn: (input: Partial<ReviewStartInput>) => api.startReview({ mode: choice.mode, minutes: choice.minutes, ...input }),
    onSuccess: (session) => {
      qc.setQueryData(['review', session.id], session);
      void navigate(`/review/${session.id}`);
    },
  });
  const end = useMutation({ mutationFn: (sessionId: string) => api.endReview(sessionId), onSuccess: () => qc.invalidateQueries({ queryKey: ['today'] }) });
  const startCheck = useMutation({
    mutationFn: () => api.startCheck(choice.mode),
    onSuccess: (session) => {
      qc.setQueryData(['review', session.id], session);
      void navigate(`/review/${session.id}`);
    },
  });
  const skipCheck = useMutation({ mutationFn: () => api.skipCheck(choice.mode), onSuccess: () => qc.invalidateQueries({ queryKey: ['today'] }) });
  const skipQuickCheck = useMutation({ mutationFn: (probeId: string) => api.skipProbe(probeId, choice.mode), onSuccess: () => qc.invalidateQueries({ queryKey: ['today'] }) });
  const lookBackLater = useMutation({ mutationFn: () => api.putAwayLookBack(), onSuccess: () => qc.invalidateQueries({ queryKey: ['today'] }) });
  const test = useMutation({
    mutationFn: api.selftest,
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['engine'] });
      void qc.invalidateQueries({ queryKey: ['calls'] });
    },
  });
  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow={new Date(today.data?.now ?? Date.now()).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}
        title={`Hello, ${profile.displayName}`}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Segmented label="Kind of session" value={choice.mode} options={MODES} onChange={(mode) => choose({ mode })} />
            <MinutesStepper minutes={choice.minutes} onChange={(minutes) => choose({ minutes })} />
          </div>
        }
      />

      {/* When the AI engine cannot do its work (not signed in, say): one line, with what to do. */}
      <EngineNotice />
      {today.data && <ReviewsHero today={today.data} start={(input) => start.mutate(input)} starting={start.isPending} end={(id) => end.mutate(id)} />}
      {(today.error ?? start.error ?? end.error ?? startCheck.error ?? skipCheck.error) && <Notice tone="danger">{((today.error ?? start.error ?? end.error ?? startCheck.error ?? skipCheck.error) as Error).message}</Notice>}
      {today.data && <ExamLines exams={today.data.exams} />}
      {today.data?.check && <CheckOffer check={today.data.check} start={() => startCheck.mutate()} skip={() => skipCheck.mutate()} busy={startCheck.isPending || skipCheck.isPending} />}
      {today.data?.quickCheck && <QuickCheckOffer check={today.data.quickCheck} mode={choice.mode} skip={() => skipQuickCheck.mutate(today.data.quickCheck!.probeId)} busy={skipQuickCheck.isPending} />}
      {skipQuickCheck.isError && <Notice tone="danger">{(skipQuickCheck.error as Error).message}</Notice>}
      {today.data?.lookBack && <LookBackOffer later={() => lookBackLater.mutate()} busy={lookBackLater.isPending} />}
      {lookBackLater.isError && <Notice tone="danger">{(lookBackLater.error as Error).message}</Notice>}
      {choice.mode !== 'quick' && <TransferOffer />}
      {today.data && <PlanChecks today={today.data} />}
      {/* A quick check that is waiting at the start of a unit. Never in a Quick session. */}
      {today.data && <UnitCheckLines checks={today.data.unitChecks ?? []} withSkill />}
      {today.data && <Lessons today={today.data} />}
      <SkillsToday />

      <Card title="AI engine">
        <div className="space-y-3">
          <EngineCheck compact />
          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={() => test.mutate()} disabled={test.isPending} data-testid="run-selftest">
              {test.isPending ? 'Testing…' : 'Test the engine'}
            </Button>
            <Link to="/settings/sent" className="text-sm font-semibold text-accent hover:underline">
              See exactly what was sent
            </Link>
          </div>
          {test.data && <SelftestResult result={test.data} />}
          {test.isError && <Notice tone="danger">{(test.error as Error).message}</Notice>}
        </div>
      </Card>
    </div>
  );
}
