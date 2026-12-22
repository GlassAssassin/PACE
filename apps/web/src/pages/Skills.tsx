import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Check, Clock, CornerLeftUp, PenLine } from 'lucide-react';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import type { CourseLevelDto, CourseMapDto, CourseNodeDto, JobDto, LessonSummaryDto, ProfileDto, SkillDetailDto, SkillInput, SkillStep, SkillSummaryDto, TeachabilityDto } from '@pace/core';
import { api, watchJobs } from '../api';
import { SafeMarkdown } from '../render/Safe';
import { LevelChecksCard } from './Exam';
import { MaterialCard, MaterialPicker, sendPending, type PendingMaterial } from './Material';
import { PlacementCard } from './Placement';
import { SkillRetentionCard } from './Progress';
import { ReplanCard } from './Replan';
import { UnitCheckLines, UnitChecksTaken } from './UnitCheckLines';
import { Badge, Button, ButtonLink, Card, Field, Input, Meter, Notice, PageHeader, Select, SkillGlyph, Textarea } from '../ui';
import { CourseFileCard, CourseOriginNote, ImportCourseCard, useCourseOrigin } from './CourseFile';

export const STEP_LABEL: Record<SkillStep, string> = {
  checking: 'Checking it can be taught…',
  check_failed: 'The check didn’t finish',
  declined: 'Not something the app can teach',
  confirm_scope: 'Ready for you to review',
  outlining: 'Designing the course…',
  outline_failed: 'The outline didn’t finish',
  review_outline: 'Outline ready for you to review',
  detailing: 'Writing the concepts…',
  detailing_failed: 'The concepts didn’t finish',
  placement: 'Finding where to start',
  ready: 'Course ready',
};
const WORKING: SkillStep[] = ['checking', 'outlining', 'detailing'];
const FAILED: SkillStep[] = ['check_failed', 'outline_failed', 'detailing_failed'];
const stepTone = (step: SkillStep) =>
  step === 'ready' ? 'ok' : step === 'declined' || FAILED.includes(step) ? 'danger' : WORKING.includes(step) ? 'accent' : 'warn';

const TIER = {
  full: { label: 'Can be taught in full', tone: 'ok' },
  partial: { label: 'Can be taught in part', tone: 'warn' },
  not_suitable: { label: 'Not something the app can teach', tone: 'danger' },
} as const;

const KIND_LABEL = { concept: 'Idea', procedure: 'Method', fact: 'Fact' } as const;
const UNIT_LABEL: Record<string, string> = { consolidation: 'Catch-up', core: 'New material', practice: 'Practice', project: 'Project', review: 'Review' };

const formatDay = (day: string) => new Date(`${day}T00:00:00`).toLocaleDateString(undefined, { dateStyle: 'medium' });
const hours = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(1)} ${n === 1 ? 'hour' : 'hours'}`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Keeps skill data fresh while background work is running: job events first, a slow poll as a fallback. */
function useSkillUpdates(skillId?: string) {
  const qc = useQueryClient();
  useEffect(
    () =>
      watchJobs(() => {
        void qc.invalidateQueries({ queryKey: ['skills'] });
        if (skillId) void qc.invalidateQueries({ queryKey: ['skill', skillId] });
      }),
    [qc, skillId],
  );
}

/** How much of what is written so far the learner has started and mastered. Mastery comes from receipts only. */
function MasteryBar({ skill }: { skill: Pick<SkillSummaryDto, 'nodeCount' | 'learningCount' | 'masteredCount'> }) {
  if (skill.nodeCount === 0 || skill.learningCount + skill.masteredCount === 0) return null;
  const pct = (n: number) => `${(n / skill.nodeCount) * 100}%`;
  return (
    <span className="block" data-testid="mastery-bar">
      <span className="flex h-2 overflow-hidden rounded-full bg-sunken" aria-hidden>
        <span className="bg-done" style={{ width: pct(skill.masteredCount) }} />
        <span className="bg-doing" style={{ width: pct(skill.learningCount) }} />
      </span>
      <span className="mt-1.5 block text-sm text-muted">
        {skill.masteredCount} mastered · {skill.learningCount} in progress
      </span>
    </span>
  );
}

const STATE_DOT: Record<CourseNodeDto['state'], { className: string; label: string }> = {
  untouched: { className: 'bg-line', label: 'Not started' },
  frontier: { className: 'bg-line', label: 'Not started' },
  learning: { className: 'bg-doing', label: 'In progress' },
  mastered: { className: 'bg-done', label: 'Mastered' },
  decaying: { className: 'bg-warn', label: 'Slipping: due for another look' },
  retired: { className: 'bg-line opacity-50', label: 'Retired' },
};

function StateDot({ state }: { state: CourseNodeDto['state'] }) {
  const s = STATE_DOT[state];
  return <span className={`mr-2 inline-block size-2.5 shrink-0 rounded-full align-middle ${s.className}`} title={s.label} role="img" aria-label={s.label} />;
}

export function SkillsList() {
  useSkillUpdates();
  const skills = useQuery({ queryKey: ['skills'], queryFn: api.skills });
  return (
    <div className="space-y-8">
      <PageHeader
        title="Skills"
        sub="Everything you’re learning, each with its own course."
        action={
          <ButtonLink to="/skills/new" variant="primary" data-testid="new-skill">
            Learn something new
          </ButtonLink>
        }
      />
      {skills.isError && <Notice tone="danger">{(skills.error as Error).message}</Notice>}
      {skills.data?.length === 0 && (
        <Card>
          <p className="text-[17px]">Nothing here yet. Type anything you want to learn. The app checks whether it can teach it, then plans a course for you to approve.</p>
        </Card>
      )}
      <ul className="grid gap-4 md:grid-cols-2" data-testid="skills-list">
        {skills.data?.map((s) => (
          <li key={s.id}>
            <Link
              to={`/skills/${s.id}`}
              className="flex h-full gap-4 rounded-3xl border border-line/70 bg-panel p-5 shadow-card transition-[transform,box-shadow] hover:-translate-y-0.5 hover:shadow-lift"
            >
              <SkillGlyph id={s.id} title={s.title} size="lg" />
              <span className="min-w-0 flex-1 space-y-2">
                <span className="block font-display text-xl leading-snug font-semibold">{s.title}</span>
                <span className="block">
                  <Badge tone={stepTone(s.step)}>{STEP_LABEL[s.step]}</Badge>
                </span>
                {s.levelCount > 0 && (
                  <span className="block text-sm text-muted">
                    {plural(s.levelCount, 'level')}
                    {s.nodeCount > 0 ? ` · ${plural(s.nodeCount, 'concept')} written so far` : ''}
                  </span>
                )}
                <MasteryBar skill={s} />
              </span>
            </Link>
          </li>
        ))}
      </ul>
      <ImportCourseCard />
    </div>
  );
}

export function NewSkill({ profile }: { profile: ProfileDto }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const [form, setForm] = useState({
    requestText: params.get('q') ?? '',
    goal: '',
    targetLevel: '',
    deadline: '',
    dailyMinutes: String(profile.dailyMinutesDefault),
    daysPerWeek: '5',
    equipmentReported: '',
    priorExperience: '',
  });
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value }));
  // Material of the learner's own, if they add any: sent once the skill exists, before its course is planned.
  const [material, setMaterial] = useState<PendingMaterial[]>([]);
  const create = useMutation({
    mutationFn: async (input: SkillInput) => {
      const skill = await api.createSkill(input);
      return { skill, problems: await sendPending(skill.id, material) };
    },
    onSuccess: ({ skill, problems }) => {
      void qc.invalidateQueries({ queryKey: ['skills'] });
      qc.setQueryData(['skill', skill.id], skill);
      // What could not be taken is said on the skill's page, beside where it can be added again.
      void navigate(`/skills/${skill.id}`, { state: { materialProblems: problems } });
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate({
      requestText: form.requestText,
      goal: form.goal,
      targetLevel: form.targetLevel.trim() || null,
      deadline: form.deadline || null,
      dailyMinutes: Number(form.dailyMinutes),
      daysPerWeek: Number(form.daysPerWeek),
      equipmentReported: form.equipmentReported,
      priorExperience: form.priorExperience,
    });
  };

  return (
    <div className="max-w-2xl space-y-8">
      <PageHeader title="Learn something new" sub="The app first checks honestly what it can teach, then plans a course for you to approve. Only the first box is required." />
      <Card>
        <form onSubmit={submit} className="space-y-4" data-testid="new-skill-form">
          <Field label="What do you want to learn?">
            <Input value={form.requestText} onChange={set('requestText')} placeholder="Conversational Spanish, statistics, sourdough baking…" maxLength={300} required autoFocus />
          </Field>
          <Field label="Why? What do you want to be able to do?" hint="Your goal shapes the examples and how far the course goes.">
            <Textarea value={form.goal} onChange={set('goal')} placeholder="Order food and chat with people on a trip to Mexico in March" maxLength={600} />
          </Field>
          <Field label="What do you already know about it?">
            <Textarea value={form.priorExperience} onChange={set('priorExperience')} placeholder="Two years at school, mostly forgotten" maxLength={600} rows={2} />
          </Field>
          <Field label="Level you’re aiming for">
            <Input value={form.targetLevel} onChange={set('targetLevel')} placeholder="Hold a ten-minute conversation" maxLength={200} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Minutes a day">
              <Input type="number" min={5} max={480} value={form.dailyMinutes} onChange={set('dailyMinutes')} required />
            </Field>
            <Field label="Days a week">
              <Select value={form.daysPerWeek} onChange={set('daysPerWeek')}>
                {[1, 2, 3, 4, 5, 6, 7].map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Deadline">
              <Input type="date" value={form.deadline} onChange={set('deadline')} />
            </Field>
          </div>
          <Field label="Equipment or software you already have">
            <Input value={form.equipmentReported} onChange={set('equipmentReported')} placeholder="A keyboard with 61 keys; Excel" maxLength={600} />
          </Field>
          <MaterialPicker pending={material} onChange={setMaterial} busy={create.isPending} />
          {create.isError && <Notice tone="danger">{(create.error as Error).message}</Notice>}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="primary" disabled={create.isPending} data-testid="create-skill">
              {create.isPending ? (material.length > 0 ? 'Starting, and reading your material…' : 'Starting…') : 'Check and plan this'}
            </Button>
            <ButtonLink to="/skills" variant="ghost">
              Cancel
            </ButtonLink>
          </div>
        </form>
      </Card>
    </div>
  );
}

function Bullets({ items }: { items: ReactNode[] }) {
  return (
    <ul className="list-disc space-y-1 pl-5">
      {items.map((item, i) => (
        <li key={i}>{item}</li>
      ))}
    </ul>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <h3 className="mb-1.5 text-xs font-bold tracking-wider text-muted uppercase">{title}</h3>
      {children}
    </div>
  );
}

function Working({ job, onStop, stopping }: { job: JobDto | null; onStop: () => void; stopping: boolean }) {
  const paused = job?.status === 'paused';
  return (
    <Card>
      <div className="space-y-3" data-testid="skill-working">
        {paused ? (
          <Notice tone="warn" title="Paused">
            {job?.error ?? 'Waiting for the AI engine.'} It carries on by itself.
          </Notice>
        ) : (
          <Meter value={(job?.progress ?? 0) / 100} label={job?.stage && job.stage !== 'Queued' ? job.stage : 'Waiting to start'} />
        )}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted">This usually takes a minute or two. You can leave this page; it keeps going.</p>
          <Button size="sm" onClick={onStop} disabled={stopping || !job}>
            Stop
          </Button>
        </div>
      </div>
    </Card>
  );
}

function Failed({ job, onRetry, retrying, onKeep, soft }: { job: JobDto | null; onRetry: () => void; retrying: boolean; onKeep?: () => void; soft?: string }) {
  const stopped = job?.status === 'cancelled';
  return (
    <Notice tone={soft ? 'warn' : 'danger'} title={soft ?? (stopped ? 'This step was stopped' : 'This step didn’t finish')}>
      <p>{stopped ? 'Nothing was lost. You can start it again.' : (job?.error ?? 'Something went wrong.')}</p>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <Button size="sm" onClick={onRetry} disabled={retrying} data-testid="skill-retry">
          {retrying ? 'Starting…' : 'Try again'}
        </Button>
        {onKeep && (
          <Button size="sm" onClick={onKeep} data-testid="keep-outline">
            Keep the outline as it was
          </Button>
        )}
        <Link to="/settings/sent" className="text-sm underline">
          See what was sent
        </Link>
      </div>
    </Notice>
  );
}

function Equipment({ skill, locked }: { skill: SkillDetailDto; locked: boolean }) {
  const qc = useQueryClient();
  const answer = useMutation({
    mutationFn: (v: { itemId: string; userHas: boolean | null }) => api.setEquipment(skill.id, v.itemId, v.userHas),
    onSuccess: (updated) => qc.setQueryData(['skill', skill.id], updated),
  });
  if (skill.equipment.length === 0) return null;
  const missing = skill.equipment.some((e) => e.required && e.userHas === false);
  return (
    <Section title="What you’ll need">
      <ul className="divide-y divide-line" data-testid="equipment">
        {skill.equipment.map((e) => (
          <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <div className="min-w-0">
              <span className="font-medium">{e.name}</span> <Badge tone={e.required ? 'accent' : 'neutral'}>{e.required ? 'Needed' : 'Nice to have'}</Badge>
              {e.alternativeNote && <p className="text-sm text-muted">Free alternative: {e.alternativeNote}</p>}
            </div>
            {!locked && (
              <div className="flex gap-2">
                <Button size="sm" variant={e.userHas === true ? 'primary' : 'secondary'} aria-pressed={e.userHas === true} onClick={() => answer.mutate({ itemId: e.id, userHas: e.userHas === true ? null : true })}>
                  I have this
                </Button>
                <Button size="sm" variant={e.userHas === false ? 'primary' : 'secondary'} aria-pressed={e.userHas === false} onClick={() => answer.mutate({ itemId: e.id, userHas: e.userHas === false ? null : false })}>
                  I’ll get it
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {missing && <p className="mt-1 text-sm text-muted">You can start without it. Only the hands-on parts wait until you have it.</p>}
    </Section>
  );
}

function TeachabilityCard({ skill, t }: { skill: SkillDetailDto; t: TeachabilityDto }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [understood, setUnderstood] = useState(false);
  const confirm = useMutation({ mutationFn: () => api.confirmScope(skill.id), onSuccess: (updated) => qc.setQueryData(['skill', skill.id], updated) });
  const r = t.report;
  const overridden = t.tier !== t.modelTier;
  // When the app's rules decline something the AI accepted, the rules bring their own suggestions.
  // Fewer than two from the AI are topped up from the rules, so a decline never offers just one.
  const fallback = t.guardrail.flatMap((g) => g.alternatives).filter((a) => !r.alternatives.some((x) => x.title === a.title));
  const alternatives = r.alternatives.length >= 2 ? r.alternatives : [...r.alternatives, ...fallback];
  const awaiting = skill.step === 'confirm_scope';
  return (
    <Card title="Can the app teach this?" action={<Badge tone={TIER[t.tier].tone}>{TIER[t.tier].label}</Badge>}>
      <div className="space-y-4" data-testid="teachability">
        {t.tierNotes.length > 0 && (
          <Notice tone={t.tier === 'not_suitable' ? 'danger' : 'warn'} title="The app’s own rules apply here">
            <Bullets items={t.tierNotes} />
          </Notice>
        )}
        {/* When the app's rules decline a request the AI accepted, the AI's upbeat message would mislead. */}
        {!(overridden && t.tier === 'not_suitable') && <SafeMarkdown source={r.user_message_md} />}

        {t.tier === 'not_suitable' ? (
          alternatives.length > 0 && (
            <Section title="What the app can teach instead">
              <ul className="space-y-2" data-testid="alternatives">
                {alternatives.map((a) => (
                  <li key={a.title} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-sunken px-4 py-3">
                    <div>
                      <span className="font-medium">{a.title}</span>
                      <p className="text-sm text-muted">{a.why_it_helps}</p>
                    </div>
                    <Button size="sm" onClick={() => void navigate(`/skills/new?q=${encodeURIComponent(a.title)}`)}>
                      Try this instead
                    </Button>
                  </li>
                ))}
              </ul>
            </Section>
          )
        ) : (
          <>
            {r.in_scope.length > 0 && (
              <Section title="What the course covers">
                <Bullets items={r.in_scope} />
              </Section>
            )}
            {r.out_of_scope.length > 0 && (
              <Section title="What it can’t cover">
                <Bullets
                  items={r.out_of_scope.map((o) => (
                    <>
                      <span className="font-medium">{o.item}.</span> {o.why} {o.where_to_get_it && <span className="text-muted">Where to get it: {o.where_to_get_it}</span>}
                    </>
                  ))}
                />
              </Section>
            )}
            <Section title="How far you can get here">
              <p className="font-medium">{r.ceiling.level}</p>
              {r.ceiling.reason && <p className="text-muted">{r.ceiling.reason}</p>}
            </Section>
            {r.safety_notes.length > 0 && (
              <Notice tone="warn" title="Safety">
                <Bullets items={r.safety_notes} />
              </Notice>
            )}
            {r.learner_factors.length > 0 && (
              <Section title="Worth knowing">
                <Bullets items={r.learner_factors} />
              </Section>
            )}
            {r.capability_gaps.length > 0 && (
              <Section title="Not in the app yet">
                <Bullets items={r.capability_gaps.map((g) => `${g.gap}${g.workaround ? ` For now: ${g.workaround}` : ''}`)} />
              </Section>
            )}
            <Equipment skill={skill} locked={false} />
          </>
        )}

        {awaiting && (
          <div className="space-y-3 border-t border-line pt-4">
            {t.tier === 'partial' && (
              <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-1 size-4" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} data-testid="understand-scope" />
                <span>I understand the app teaches only part of this, and what it leaves out.</span>
              </label>
            )}
            {confirm.isError && <Notice tone="danger">{(confirm.error as Error).message}</Notice>}
            <Button variant="primary" onClick={() => confirm.mutate()} disabled={confirm.isPending || (t.tier === 'partial' && !understood)} data-testid="confirm-scope">
              {confirm.isPending ? 'Starting…' : 'Plan my course'}
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}

function LevelCard({ level, map, writing }: { level: CourseLevelDto; map: CourseMapDto; writing: boolean }) {
  const mapped = level.mapState === 'mapped';
  // A level beneath the one the course started at: the learner was placed above it. It is mapped only when a check finds something missing in it.
  const below = map.levels.findIndex((l) => l.key === level.key) < Math.max(0, map.levels.findIndex((l) => l.key === map.startLevelKey));
  const strandLabel = new Map(map.strands.map((s) => [s.id, s.label]));
  return (
    <li className="rounded-2xl border border-line p-4 sm:p-5" data-testid={`level-${level.key}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-display text-lg font-semibold">
          {level.name}
          {level.frameworkEquivalent && <span className="ml-2 text-sm font-normal text-muted">{level.frameworkEquivalent}</span>}
        </h3>
        <div className="flex items-center gap-2">
          {level.key === map.startLevelKey && <Badge tone="accent">You start here</Badge>}
          <span className="text-sm text-muted">about {hours(level.estHours)}</span>
        </div>
      </div>
      <p className="mt-2 text-sm font-medium">By the end you can say:</p>
      <Bullets items={level.canDo} />
      {level.inScopeNote && <p className="mt-2 text-sm text-muted">{level.inScopeNote}</p>}
      <ol className="mt-3 space-y-2">
        {level.units.map((u) => (
          <li key={u.key} className="rounded-xl bg-sunken/70 px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">{u.title}</span>
              <span className="flex flex-wrap items-center gap-2">
                {/* Only in a course planned from the learner's own material. */}
                {u.basis === 'material' && <Badge tone="accent">From your material</Badge>}
                {u.basis === 'general_knowledge' && <Badge tone="warn">Added: not in your material</Badge>}
                <Badge>{UNIT_LABEL[u.type] ?? u.type}</Badge>
              </span>
            </div>
            {u.summary && <p className="text-sm text-muted">{u.summary}</p>}
            {u.nodes.length > 0 && (
              <ul className="mt-2 space-y-1">
                {u.nodes.map((n) => (
                  <li key={n.key} className="flex flex-wrap items-baseline justify-between gap-x-3 text-[15px]" title={n.claim}>
                    <span>
                      <StateDot state={n.state} />
                      {n.title}
                      {n.threshold && <span className="ml-1.5 text-sm font-semibold text-accent">key idea</span>}
                    </span>
                    <span className="text-sm text-muted">
                      {KIND_LABEL[n.kind]} · {strandLabel.get(n.strand) ?? n.strand} · {n.estMinutes} min
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ol>
      {mapped && below ? (
        <p className="mt-3 text-sm text-muted" data-testid={`level-below-${level.key}`}>
          Your course starts above this level. Only what a quick check found missing is gone over, which is what is listed here. It has no level check and no project.
        </p>
      ) : below ? (
        <p className="mt-3 text-sm text-muted">Your course starts above this level. Its concepts are written only if a quick check finds something missing here.</p>
      ) : mapped ? (
        <p className="mt-3 text-sm text-muted">
          {level.examFormat ? `Level check: ${level.examFormat}` : ''}
          {level.capstoneTitle ? ` Project: ${level.capstoneTitle}.` : ''}
        </p>
      ) : (
        <p className="mt-3 text-sm text-muted">
          {map.status !== 'approved'
            ? 'The individual concepts are written once you approve the outline.'
            : writing
              ? 'The individual concepts for this level are being written now.'
              : 'The individual concepts for this level are written when you get close to it, so they reflect how the earlier levels went.'}
        </p>
      )}
      {level.warnings.length > 0 && (
        <div className="mt-2">
          <Notice title="The AI wasn’t sure about">
            <Bullets items={level.warnings} />
          </Notice>
        </div>
      )}
    </li>
  );
}

function CourseCard({ skill, map }: { skill: SkillDetailDto; map: CourseMapDto }) {
  const qc = useQueryClient();
  const [changing, setChanging] = useState(false);
  const [feedback, setFeedback] = useState('');
  const store = (updated: SkillDetailDto) => qc.setQueryData(['skill', skill.id], updated);
  const approve = useMutation({ mutationFn: (placement: boolean) => api.approveOutline(skill.id, placement), onSuccess: store });
  const change = useMutation({
    mutationFn: () => api.changeOutline(skill.id, feedback),
    onSuccess: (updated) => {
      store(updated);
      // The redesigned outline comes back with the Approve button, not this form.
      setChanging(false);
      setFeedback('');
    },
  });
  const e = map.estimate;
  const reviewing = skill.step === 'review_outline';
  const error = (approve.error ?? change.error) as Error | null;
  const startIndex = Math.max(0, map.levels.findIndex((l) => l.key === map.startLevelKey));

  return (
    <Card title={map.title} action={<Badge tone={map.status === 'approved' ? 'ok' : 'warn'}>{map.status === 'approved' ? 'Approved' : 'Waiting for your OK'}</Badge>}>
      <div className="space-y-4" data-testid="course-map">
        <p className="text-muted">
          {map.framework.is_official ? `Levels follow ${map.framework.name}, described in the app’s own words.` : `Levels follow a ladder made for this course (${map.framework.name}). It is not an official standard.`}
          {map.framework.notes ? ` ${map.framework.notes}` : ''}
        </p>
        <p className="flex items-start gap-2.5 rounded-2xl bg-sunken/70 px-4 py-3" data-testid="course-estimate">
          <Clock className="mt-1 size-4 shrink-0 text-muted" aria-hidden />
          <span>
          <span className="font-semibold">About {hours(e.hours)}</span> of learning. At {e.weeklyMinutes} minutes a week that is roughly {plural(e.weeks, 'week')}, finishing around {formatDay(e.finishDate)}.
          </span>
        </p>
        {e.fitsDeadline === false && e.deadline && (
          <Notice tone="warn" title={`This is more than fits before ${formatDay(e.deadline)}`}>
            About {hours(e.hoursBeforeDeadline ?? 0)} of the {hours(e.hours)} fit before then at your pace.
            {map.scopedTarget ? ` A smaller goal on the way: ${map.scopedTarget}` : ''} You can also move the deadline or add time below.
          </Notice>
        )}
        {e.fitsDeadline === true && e.deadline && <Notice tone="ok">This fits before your deadline of {formatDay(e.deadline)}.</Notice>}

        <ol className="space-y-3">
          {map.levels.map((l, i) => (
            // After approval the starting level and the one after it are detailed first.
            <LevelCard key={l.key} level={l} map={map} writing={skill.step === 'detailing' && i >= startIndex && i <= startIndex + 1} />
          ))}
        </ol>

        {map.outOfScopeGuidance.length > 0 && (
          <Section title="Outside the app">
            <Bullets items={map.outOfScopeGuidance.map((g) => `${g.item}${g.suggestion ? `: ${g.suggestion}` : ''}`)} />
          </Section>
        )}
        {map.personalizationNotes.length > 0 && (
          <Section title="Made for you">
            <Bullets items={map.personalizationNotes} />
          </Section>
        )}
        {map.warnings.length > 0 && (
          <Notice title="The AI wasn’t sure about">
            <Bullets items={map.warnings} />
          </Notice>
        )}

        {reviewing && (
          <div className="space-y-3 border-t border-line pt-4">
            {error && <Notice tone="danger">{error.message}</Notice>}
            {changing ? (
              <form
                className="space-y-3"
                onSubmit={(ev) => {
                  ev.preventDefault();
                  change.mutate();
                }}
              >
                <Field label="What should change?" hint="Say it in your own words. The outline is redesigned with your changes.">
                  <Textarea value={feedback} onChange={(ev) => setFeedback(ev.target.value)} placeholder="Less grammar at the start, more speaking practice" maxLength={1000} required autoFocus />
                </Field>
                <div className="flex flex-wrap gap-3">
                  <Button type="submit" variant="primary" disabled={change.isPending || feedback.trim().length < 3}>
                    {change.isPending ? 'Sending…' : 'Redesign the outline'}
                  </Button>
                  <Button type="button" onClick={() => setChanging(false)}>
                    Never mind
                  </Button>
                </div>
              </form>
            ) : (
              <div className="flex flex-wrap gap-3">
                <Button variant="primary" onClick={() => approve.mutate(false)} disabled={approve.isPending} data-testid="approve-outline">
                  {approve.isPending ? 'Starting…' : 'Approve this outline'}
                </Button>
                {map.levels.length > 1 && (
                  <Button onClick={() => approve.mutate(true)} disabled={approve.isPending} data-testid="approve-with-placement" title="A short checklist and a few questions, about five minutes">
                    Approve, and find my level first
                  </Button>
                )}
                <Button onClick={() => setChanging(true)} data-testid="change-outline">
                  Ask for changes
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}

const isActive = (job: JobDto | null) => !!job && ['queued', 'running', 'paused'].includes(job.status);

function LessonRow({ skill, lesson, canStart, number }: { skill: SkillDetailDto; lesson: LessonSummaryDto; canStart: boolean; number: number | null }) {
  // Why a lesson that has not been started must wait, if it must. The server decides: it is the one that would refuse.
  const held = lesson.heldBy === 'check';
  const heldForGap = lesson.heldBy === 'gap_preparing' ? 'preparing' : lesson.heldBy === 'gap_to_take' ? 'to_take' : null;
  // Written already, but something from an earlier level is gone over before it: it cannot be started yet.
  const readyButWaiting = lesson.status === 'ready' && heldForGap !== null;
  const qc = useQueryClient();
  const write = useMutation({ mutationFn: () => api.generateLesson(skill.id, lesson.id), onSuccess: (updated) => qc.setQueryData(['skill', skill.id], updated) });
  const stop = useMutation({ mutationFn: (jobId: string) => api.cancelJob(jobId), onSuccess: () => qc.invalidateQueries({ queryKey: ['skill', skill.id] }) });
  // A lesson is being written only while a job is behind it; one left "generating" without a job can be restarted.
  const unwritten = lesson.status === 'queued' || lesson.status === 'generating';
  const writing = unwritten && isActive(lesson.job);
  const c = lesson.contents;
  // A lesson that came in a course file was not checked on this copy, and its line says so.
  const fromFile = useCourseOrigin(skill.id)?.lessonIds.includes(lesson.id) ?? false;
  return (
    <li className="flex gap-4 rounded-2xl border border-line/70 bg-panel p-4" data-testid={`lesson-${lesson.key}`}>
      <span
        aria-hidden
        className={`flex size-10 shrink-0 items-center justify-center rounded-full font-display text-base font-bold ${
          lesson.status === 'done' ? 'bg-ok-soft text-ok' : lesson.status === 'started' || (lesson.status === 'ready' && !readyButWaiting) ? 'bg-cta text-cta-fg' : 'bg-sunken text-muted'
        }`}
      >
        {lesson.status === 'done' ? <Check className="size-5" /> : (number ?? <CornerLeftUp className="size-5" />)}
      </span>
      <div className="min-w-0 flex-1">
      <div className="flex items-start justify-between gap-3">
        <span className="min-w-0 text-[17px] font-semibold">
          {number !== null && <span className="sr-only">{number}. </span>}
          {lesson.title ?? lesson.nodeTitles.join(' · ')}
        </span>
        {lesson.status === 'done' ? (
          <Badge tone="ok">Done</Badge>
        ) : lesson.status === 'started' ? (
          <Badge tone="accent">In progress</Badge>
        ) : readyButWaiting ? (
          <Badge tone="accent">After what comes first</Badge>
        ) : lesson.status === 'ready' ? (
          <Badge tone="ok">Ready</Badge>
        ) : writing ? (
          <Badge tone="accent">Being written and checked…</Badge>
        ) : lesson.failure ? (
          <Badge tone="danger">Not finished</Badge>
        ) : held ? (
          <Badge tone="accent">After the quick check</Badge>
        ) : heldForGap ? (
          <Badge tone="accent">After what comes first</Badge>
        ) : (
          <Badge>Not written yet</Badge>
        )}
      </div>
      {lesson.title && <p className="text-sm text-muted">Covers: {lesson.nodeTitles.join(' · ')}</p>}
      {lesson.goesOver && (
        <p className="text-sm text-muted" data-testid={`goes-over-${lesson.key}`}>
          From an earlier level, gone over first because a quick check showed it is not in place yet: {lesson.goesOver}
        </p>
      )}

      {c && (
        <p className="mt-1 text-sm text-muted">
          About {Math.round(lesson.estMinutes ?? lesson.targetMinutes)} minutes · {plural(c.steps, 'step')} · {plural(c.practiceItems, 'question')} ·{' '}
          {fromFile ? 'from the course file: checked where it was written, not here' : c.correctionsApplied > 0 ? `checked independently, ${plural(c.correctionsApplied, 'correction')} made` : 'checked independently, no corrections needed'}
        </p>
      )}
      {c && lesson.material && (
        <p className="mt-1 text-sm text-muted" data-testid={`lesson-material-${lesson.key}`}>
          {lesson.material.pointsTo > 0
            ? `Written from your material: it points to ${plural(lesson.material.pointsTo, 'passage')} of it.`
            : 'No part of your material was matched to this, so it is written from general knowledge.'}
          {lesson.material.notes > 0 ? ` It has ${plural(lesson.material.notes, 'note')} where your material and the AI engine disagree.` : ''}
        </p>
      )}
      {readyButWaiting && (
        <p className="mt-1 text-sm text-muted" data-testid={`waits-${lesson.key}`}>
          {heldForGap === 'preparing'
            ? 'Written and ready. It can be started once what comes first from an earlier level is under way, or once you choose to go on without it.'
            : 'Written and ready. It can be started once you have started what comes first from an earlier level, or once you choose to go on without it.'}
        </p>
      )}
      {(lesson.status === 'ready' || lesson.status === 'started' || lesson.status === 'done') && !readyButWaiting && (
        <ButtonLink to={`/lessons/${lesson.id}`} size="sm" variant={lesson.status === 'done' ? 'secondary' : 'primary'} className="mt-3" data-testid={`open-${lesson.key}`}>
          {lesson.status === 'ready' ? 'Start this lesson' : lesson.status === 'started' ? 'Carry on' : 'Look back at it'}
          {lesson.status !== 'done' && <ArrowRight className="size-4" aria-hidden />}
        </ButtonLink>
      )}

      {writing && (
        <div className="mt-2 space-y-2">
          {lesson.job?.status === 'paused' ? (
            <Notice tone="warn" title="Paused">
              {lesson.job.error ?? 'Waiting for the AI engine.'} It carries on by itself.
            </Notice>
          ) : (
            <Meter value={(lesson.job?.progress ?? 0) / 100} label={lesson.job?.stage && lesson.job.stage !== 'Queued' ? lesson.job.stage : 'Waiting to start'} />
          )}
          <Button size="sm" onClick={() => lesson.job && stop.mutate(lesson.job.id)} disabled={stop.isPending || !lesson.job}>
            Stop
          </Button>
        </div>
      )}

      {/* A lesson of a unit whose quick check is waiting is written around the answers, so it is not offered yet. */}
      {!writing && unwritten && held && <p className="mt-1 text-sm text-muted">Written once the quick check before this unit is taken or skipped.</p>}
      {!writing && unwritten && !held && heldForGap && (
        <p className="mt-1 text-sm text-muted">
          {heldForGap === 'preparing'
            ? 'Written once what comes first from an earlier level is ready, or once you choose to go on without it.'
            : 'Written once you have started what comes first from an earlier level.'}
        </p>
      )}
      {!writing && unwritten && !held && !heldForGap && (
        <div className="mt-2 space-y-2">
          {lesson.failure && <p className="text-sm text-danger">{lesson.failure}</p>}
          {(canStart || lesson.failure) && (
            <Button size="sm" onClick={() => write.mutate()} disabled={write.isPending} data-testid={`write-${lesson.key}`}>
              <PenLine className="size-4" aria-hidden />
              {write.isPending ? 'Starting…' : lesson.failure ? 'Try again' : 'Write this lesson'}
            </Button>
          )}
          {write.isError && <p className="text-sm text-danger">{(write.error as Error).message}</p>}
        </div>
      )}
      </div>
    </li>
  );
}

function LessonsCard({ skill, map }: { skill: SkillDetailDto; map: CourseMapDto }) {
  // Lessons are written in order: only the first unwritten one offers the button.
  const nextUnwritten = skill.lessons.find((l) => (l.status === 'queued' || l.status === 'generating') && !isActive(l.job));
  const levels = map.levels.filter((level) => skill.lessons.some((l) => l.levelKey === level.key));
  const checks = skill.unitChecks ?? [];
  const startIndex = Math.max(0, map.levels.findIndex((l) => l.key === map.startLevelKey));
  let number = 0;
  return (
    <Card title="Lessons">
      <div className="space-y-4" data-testid="lessons">
        <p className="text-muted">
          Each lesson is written when you need it, then checked twice before you see it: a second AI call answers every question without the answer key, and a
          third reviews the whole lesson. Writing one takes a few minutes.
        </p>
        <UnitCheckLines checks={checks} withSkill={false} />
        <UnitChecksTaken checks={checks} />
        {levels.map((level) => (
          <div key={level.key}>
            <h3 className="mb-2 text-xs font-bold tracking-wider text-muted uppercase">
              {level.name}
              {map.levels.indexOf(level) < startIndex ? ' · gone over first' : ''}
            </h3>
            <ol className="space-y-3">
              {skill.lessons
                .filter((l) => l.levelKey === level.key)
                .map((l) => (
                  // A lesson from an earlier level that goes over a gap is not counted among the course's own lessons.
                  <LessonRow
                    key={l.id}
                    skill={skill}
                    lesson={l}
                    number={l.goesOver ? null : ++number}
                    canStart={l.id === nextUnwritten?.id}
                  />
                ))}
            </ol>
          </div>
        ))}
      </div>
    </Card>
  );
}

function ScheduleCard({ skill }: { skill: SkillDetailDto }) {
  const qc = useQueryClient();
  const [minutes, setMinutes] = useState(String(skill.dailyMinutes));
  const [days, setDays] = useState(String(skill.daysPerWeek));
  const [deadline, setDeadline] = useState(skill.deadline ?? '');
  const save = useMutation({
    mutationFn: () => api.updateSkillSchedule(skill.id, { dailyMinutes: Number(minutes), daysPerWeek: Number(days), deadline: deadline || null }),
    onSuccess: (updated) => qc.setQueryData(['skill', skill.id], updated),
  });
  const changed = Number(minutes) !== skill.dailyMinutes || Number(days) !== skill.daysPerWeek || (deadline || null) !== skill.deadline;
  return (
    <Card title="Your time">
      <form
        className="grid items-end gap-4 sm:grid-cols-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label="Minutes a day">
          <Input type="number" min={5} max={480} value={minutes} onChange={(e) => setMinutes(e.target.value)} required />
        </Field>
        <Field label="Days a week">
          <Select value={days} onChange={(e) => setDays(e.target.value)}>
            {[1, 2, 3, 4, 5, 6, 7].map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Deadline">
          <Input type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
        </Field>
        <Button type="submit" disabled={!changed || save.isPending}>
          {save.isPending ? 'Saving…' : 'Save'}
        </Button>
      </form>
      {save.isError && (
        <div className="mt-3">
          <Notice tone="danger">{(save.error as Error).message}</Notice>
        </div>
      )}
    </Card>
  );
}

export function SkillPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  useSkillUpdates(id);
  const query = useQuery({
    queryKey: ['skill', id],
    queryFn: () => api.skill(id),
    // Job events normally bring updates; this covers a dropped event stream.
    refetchInterval: (q) => {
      const d = q.state.data;
      const busy = d && (WORKING.includes(d.step) || isActive(d.job) || d.lessons.some((l) => l.status === 'generating' || isActive(l.job)));
      return busy ? 3000 : false;
    },
  });
  const store = (updated: SkillDetailDto) => qc.setQueryData(['skill', id], updated);
  const retry = useMutation({ mutationFn: () => api.retrySkill(id), onSuccess: store });
  const keep = useMutation({ mutationFn: () => api.keepOutline(id), onSuccess: store });
  const stop = useMutation({ mutationFn: (jobId: string) => api.cancelJob(jobId), onSuccess: () => qc.invalidateQueries({ queryKey: ['skill', id] }) });
  const [confirmDelete, setConfirmDelete] = useState(false);
  // Null for a course written on this copy.
  const origin = useCourseOrigin(id);
  // Refusals from the new-skill form, if it sent material that could not be taken.
  const location = useLocation();
  const materialProblems = (location.state as { materialProblems?: string[] } | null)?.materialProblems ?? [];
  const remove = useMutation({
    mutationFn: () => api.deleteSkill(id),
    onSuccess: () => {
      qc.removeQueries({ queryKey: ['skill', id] });
      void qc.invalidateQueries({ queryKey: ['skills'] });
      void navigate('/skills');
    },
  });

  if (query.isLoading) return <p className="text-muted">Loading…</p>;
  if (query.isError || !query.data) {
    return (
      <div className="space-y-3">
        <Notice tone="danger">{(query.error as Error | null)?.message ?? 'That skill could not be loaded.'}</Notice>
        <Link to="/skills" className="text-accent underline">
          Back to skills
        </Link>
      </div>
    );
  }
  const skill = query.data;
  const jobActive = !!skill.job && ['queued', 'running', 'paused'].includes(skill.job.status);
  const working = WORKING.includes(skill.step) || (skill.step === 'ready' && jobActive);
  // The course is usable, but the level after the starting one didn't get its concepts.
  const nextLevelStopped = skill.step === 'ready' && skill.job?.kind === 'course.levels' && (skill.job.status === 'failed' || skill.job.status === 'cancelled');

  return (
    <div className="space-y-6">
      <header className="space-y-4">
        <Link to="/skills" className="inline-flex items-center gap-1.5 text-sm font-semibold text-muted hover:text-fg">
          <ArrowLeft className="size-4" aria-hidden /> All skills
        </Link>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
          <SkillGlyph id={skill.id} title={skill.title} size="lg" />
          <div className="min-w-0 flex-1 basis-64">
            <h1 className="text-[2rem] leading-tight font-bold sm:text-[2.4rem]">{skill.title}</h1>
            {skill.goal && <p className="mt-1 text-[17px] text-muted">Goal: {skill.goal}</p>}
          </div>
          <span data-testid="skill-step">
            <Badge tone={stepTone(skill.step)}>{STEP_LABEL[skill.step]}</Badge>
          </span>
        </div>
        {skill.masteredCount + skill.learningCount > 0 && (
          <div className="max-w-md">
            <MasteryBar skill={skill} />
          </div>
        )}
      </header>

      {working && <Working job={skill.job} stopping={stop.isPending} onStop={() => skill.job && stop.mutate(skill.job.id)} />}
      {FAILED.includes(skill.step) && (
        <Failed job={skill.job} retrying={retry.isPending} onRetry={() => retry.mutate()} onKeep={skill.step === 'outline_failed' && skill.map ? () => keep.mutate() : undefined} />
      )}
      {nextLevelStopped && <Failed job={skill.job} retrying={retry.isPending} onRetry={() => retry.mutate()} soft="The next level’s concepts aren’t written yet" />}
      {(retry.error ?? keep.error) && <Notice tone="danger">{((retry.error ?? keep.error) as Error).message}</Notice>}

      {/* Said once the plan is new; it goes away when the first lesson is under way. */}
      <CourseOriginNote origin={origin} />
      {skill.step === 'ready' && !origin && !skill.lessons.some((l) => l.status === 'started' || l.status === 'done') && (
        <Notice tone="ok" title="Your course is planned">
          The first levels are mapped out concept by concept, in the order you’ll learn them, and your first lesson is written straight away.
        </Notice>
      )}
      {skill.step === 'placement' && <PlacementCard skill={skill} />}
      {skill.map && skill.lessons.length > 0 && <LessonsCard skill={skill} map={skill.map} />}
      {skill.step === 'ready' && skill.lessons.length > 0 && <LevelChecksCard skillId={skill.id} />}
      {skill.step === 'ready' && skill.lessons.length > 0 && <SkillRetentionCard skillId={skill.id} />}
      {/* Once a lesson is under way there is something to go on, and still something that can be changed. */}
      {skill.step === 'ready' && skill.lessons.length > 0 && <ReplanCard skill={skill} />}

      {skill.map && <CourseCard skill={skill} map={skill.map} />}
      {skill.step !== 'declined' && <MaterialCard skillId={skill.id} planned={skill.map?.status === 'approved'} problems={materialProblems} />}
      {skill.map && <ScheduleCard key={`${skill.dailyMinutes}-${skill.daysPerWeek}-${skill.deadline}`} skill={skill} />}
      {skill.teachability && <TeachabilityCard skill={skill} t={skill.teachability} />}
      {skill.step === 'ready' && skill.map && <CourseFileCard skillId={skill.id} />}

      <div className="flex flex-wrap items-center gap-3 pt-2">
        {confirmDelete ? (
          <>
            <span>Delete this skill and its course?</span>
            <Button variant="danger" size="sm" onClick={() => remove.mutate()} disabled={remove.isPending} data-testid="confirm-delete-skill">
              Yes, delete it
            </Button>
            <Button size="sm" onClick={() => setConfirmDelete(false)}>
              Keep it
            </Button>
          </>
        ) : (
          <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(true)} data-testid="delete-skill">
            Delete this skill
          </Button>
        )}
      </div>
    </div>
  );
}
