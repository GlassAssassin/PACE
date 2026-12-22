import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Check, Loader2, Sparkles } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { HowYouLearnDto, IntakeFormDto, NoteReplyDto, TraitCardDto } from '@pace/core';
import { api } from '../api';
import { SafeMarkdown } from '../render/Safe';
import { Badge, Button, ButtonLink, Card, Notice, PageHeader, Textarea } from '../ui';

type Intake = NonNullable<HowYouLearnDto['intake']>;

const TONES: [Intake['tone'], string, string][] = [
  ['encouraging', 'Encouraging', '“Nearly. You have the first step; look again at the second.”'],
  ['neutral', 'Even', '“The first step is right. The second is not.”'],
  ['blunt', 'Blunt', '“Wrong at step two. Redo it.”'],
];
const STRUCTURES: [Intake['structure'], string, string][] = [
  ['guided', 'Lead me', 'One step at a time, in a set order.'],
  ['balanced', 'A bit of both', 'A clear path, with room to look around.'],
  ['exploratory', 'Let me explore', 'Show me the ground and let me find my way.'],
];
const ORIENTATIONS: [Intake['goal_orientation'], string][] = [
  ['mastery', 'I want to really understand it'],
  ['performance', 'I want to pass something, or be able to show it'],
  ['mixed', 'A bit of both'],
];
const DAILY = [10, 20, 30, 45, 60];

const blank = (form: IntakeFormDto, dailyMinutes = 20): Intake => ({
  goals: '',
  drivers: [],
  goal_orientation: 'mixed',
  daily_minutes: dailyMinutes,
  focus_minutes: 25,
  tone: 'encouraging',
  format_items: Object.fromEntries(form.formatItems.map((i) => [i.id, 0])),
  structure: 'balanced',
  big_picture_first: true,
  momentum_lines: true,
  accommodations: [],
});

/** A choice drawn as a card: one of a few, with a line saying what it means. */
function Choice({ picked, onPick, title, sub, testId }: { picked: boolean; onPick: () => void; title: string; sub?: string; testId?: string }) {
  return (
    <button
      type="button"
      onClick={onPick}
      aria-pressed={picked}
      className={`flex min-h-12 w-full flex-col items-start rounded-2xl border px-4 py-3 text-left transition-colors ${picked ? 'border-accent bg-accent-soft' : 'border-line hover:bg-sunken'}`}
      data-testid={testId}
    >
      <span className="font-semibold">{title}</span>
      {sub && <span className="text-sm text-muted">{sub}</span>}
    </button>
  );
}

/** A yes-or-no the learner can flip, with what it does in plain words. */
function Toggle({ on, onChange, title, sub, testId }: { on: boolean; onChange: (v: boolean) => void; title: string; sub?: string; testId?: string }) {
  return (
    <label className={`flex min-h-12 cursor-pointer items-start gap-3 rounded-2xl border px-4 py-3 transition-colors ${on ? 'border-accent bg-accent-soft' : 'border-line hover:bg-sunken'}`}>
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} className="mt-1 size-4 accent-accent" data-testid={testId} />
      <span>
        <span className="font-semibold">{title}</span>
        {sub && <span className="block text-sm text-muted">{sub}</span>}
      </span>
    </label>
  );
}

function Group({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <fieldset className="space-y-3">
      <legend className="text-lg font-semibold">{title}</legend>
      {hint && <p className="-mt-1 text-sm text-muted">{hint}</p>}
      {children}
    </fieldset>
  );
}

/** Part 1 of the one-time assessment: about six minutes of questions, five short screens. */
function Questionnaire({ form, start, onDone, onCancel }: { form: IntakeFormDto; start: Intake; onDone: (dto: HowYouLearnDto) => void; onCancel?: () => void }) {
  const [step, setStep] = useState(0);
  const [a, setA] = useState<Intake>(start);
  const [agreed, setAgreed] = useState(false);
  const save = useMutation({ mutationFn: () => api.saveIntake(a), onSuccess: onDone });
  const set = <K extends keyof Intake>(key: K, value: Intake[K]) => setA((old) => ({ ...old, [key]: value }));
  const flip = (key: 'drivers' | 'accommodations', id: string) => set(key, a[key].includes(id) ? a[key].filter((x) => x !== id) : [...a[key], id]);
  const unanswered = form.formatItems.filter((i) => !a.format_items[i.id]).length;
  const steps = ['What for', 'Your time', 'Your style', 'What suits you', 'Anything that helps'];
  const canGo = step === 3 ? unanswered === 0 : step === 4 ? agreed : true;

  return (
    <Card className="animate-rise">
      <div className="space-y-6" data-testid="intake-form">
        <div className="flex items-center gap-3">
          <ol className="flex flex-1 gap-1.5" aria-label="Progress">
            {steps.map((label, i) => (
              <li key={label} className={`h-1.5 flex-1 rounded-full ${i <= step ? 'bg-accent' : 'bg-sunken'}`} aria-current={i === step ? 'step' : undefined} aria-label={label} />
            ))}
          </ol>
          <span className="text-sm font-semibold text-muted tabular-nums">
            {step + 1} of {steps.length}
          </span>
        </div>

        {step === 0 && (
          <div className="space-y-6">
            <Group title="What do you want out of learning here?" hint="A sentence is plenty. Examples in your lessons are chosen with it in mind.">
              <Textarea rows={3} maxLength={600} value={a.goals} onChange={(e) => set('goals', e.target.value)} aria-label="What you want out of learning" placeholder="Read menus and chat a little on a trip next spring" data-testid="intake-goals" />
            </Group>
            <Group title="What is behind it?" hint="Pick any that fit.">
              <div className="grid gap-2 sm:grid-cols-2">
                {form.drivers.map((d) => (
                  <Toggle key={d.id} on={a.drivers.includes(d.id)} onChange={() => flip('drivers', d.id)} title={d.label} testId={`intake-driver-${d.id}`} />
                ))}
              </div>
            </Group>
            <Group title="Which sounds more like you?">
              <div className="grid gap-2 sm:grid-cols-3">
                {ORIENTATIONS.map(([value, label]) => (
                  <Choice key={value} picked={a.goal_orientation === value} onPick={() => set('goal_orientation', value)} title={label} />
                ))}
              </div>
            </Group>
          </div>
        )}

        {step === 1 && (
          <div className="space-y-6">
            <Group title="How much time do you have on a study day?">
              <div className="flex flex-wrap gap-2">
                {DAILY.map((m) => (
                  <Button key={m} variant={a.daily_minutes === m ? 'primary' : 'secondary'} onClick={() => set('daily_minutes', m)} aria-pressed={a.daily_minutes === m} data-testid={`intake-daily-${m}`}>
                    {m} minutes
                  </Button>
                ))}
              </div>
            </Group>
            <Group title="How long can you usually concentrate before you want a break?" hint="Sessions are planned to end before that point, not after it.">
              <div className="flex flex-wrap gap-2">
                {form.focusMinutes.map((m) => (
                  <Button key={m} variant={a.focus_minutes === m ? 'primary' : 'secondary'} onClick={() => set('focus_minutes', m)} aria-pressed={a.focus_minutes === m} data-testid={`intake-focus-${m}`}>
                    {m} minutes
                  </Button>
                ))}
              </div>
            </Group>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-6">
            <Group title="When an answer misses, how should the app say so?">
              <div className="grid gap-2 sm:grid-cols-3">
                {TONES.map(([value, label, example]) => (
                  <Choice key={value} picked={a.tone === value} onPick={() => set('tone', value)} title={label} sub={example} testId={`intake-tone-${value}`} />
                ))}
              </div>
            </Group>
            <Group title="When you start something new, what suits you?">
              <div className="grid gap-2 sm:grid-cols-3">
                {STRUCTURES.map(([value, label, sub]) => (
                  <Choice key={value} picked={a.structure === value} onPick={() => set('structure', value)} title={label} sub={sub} testId={`intake-structure-${value}`} />
                ))}
              </div>
            </Group>
            <div className="grid gap-2 sm:grid-cols-2">
              <Toggle on={a.big_picture_first} onChange={(v) => set('big_picture_first', v)} title="Show me the whole map first" sub="A short overview before the details." />
              <Toggle on={a.momentum_lines} onChange={(v) => set('momentum_lines', v)} title="Tell me how my memory is growing" sub="A short line now and then, after a review. No points, no streaks." />
            </div>
          </div>
        )}

        {step === 3 && (
          <Group title="How much is each of these like you?" hint="This is about what you enjoy. Which formats actually help you most is something your lessons will show.">
            <ul className="space-y-3">
              {form.formatItems.map((item) => (
                <li key={item.id} className="rounded-2xl border border-line p-4">
                  <p className="font-medium" id={`q-${item.id}`}>
                    {item.text}
                  </p>
                  {/* Real radio buttons: one tab stop for the five, and the arrow keys move between them. */}
                  <div className="mt-3 flex gap-2" role="radiogroup" aria-labelledby={`q-${item.id}`}>
                    {[1, 2, 3, 4, 5].map((value) => (
                      <label key={value} className="flex-1 cursor-pointer" data-testid={`intake-${item.id}-${value}`}>
                        <input
                          type="radio"
                          name={`scale-${item.id}`}
                          value={value}
                          checked={a.format_items[item.id] === value}
                          onChange={() => set('format_items', { ...a.format_items, [item.id]: value })}
                          aria-label={`${value} of 5${value === 1 ? ', not me' : value === 5 ? ', very me' : ''}`}
                          className="peer sr-only"
                        />
                        <span className="flex min-h-11 items-center justify-center rounded-full border border-line text-sm font-semibold text-muted transition-colors peer-checked:border-accent peer-checked:bg-cta peer-checked:text-cta-fg peer-focus-visible:ring-4 peer-focus-visible:ring-accent/30 hover:bg-sunken peer-checked:hover:bg-cta">
                          {value}
                        </span>
                      </label>
                    ))}
                  </div>
                  <div className="mt-1.5 flex justify-between text-xs font-medium text-muted" aria-hidden>
                    <span>Not me</span>
                    <span>Very me</span>
                  </div>
                </li>
              ))}
            </ul>
            {unanswered > 0 && <p className="text-sm text-muted">{unanswered === 1 ? 'One left to answer.' : `${unanswered} left to answer.`}</p>}
          </Group>
        )}

        {step === 4 && (
          <div className="space-y-6">
            <Group title="Anything that would help?" hint="These apply everywhere straight away, and you can change them at any time.">
              <div className="grid gap-2 sm:grid-cols-2">
                {form.accommodations.map((x) => (
                  <Toggle key={x.id} on={a.accommodations.includes(x.id)} onChange={() => flip('accommodations', x.id)} title={x.label} testId={`intake-accommodation-${x.id}`} />
                ))}
              </div>
            </Group>
            <Toggle
              on={agreed}
              onChange={setAgreed}
              title="I understand what this is for"
              sub="It is about how to teach me. It isn’t a test, and nothing here is a score. My answers are kept on this computer; the AI engine is sent them to write my summary, and what they say about how to teach me goes with each request to plan a course or write a lesson."
              testId="intake-consent"
            />
          </div>
        )}

        {save.isError && <Notice tone="danger">{(save.error as Error).message}</Notice>}
        <div className="flex flex-wrap items-center gap-2">
          {step > 0 && (
            <Button variant="ghost" onClick={() => setStep(step - 1)} disabled={save.isPending}>
              <ArrowLeft className="size-4" aria-hidden /> Back
            </Button>
          )}
          {step < steps.length - 1 ? (
            <Button variant="primary" onClick={() => setStep(step + 1)} disabled={!canGo} data-testid="intake-next">
              Next <ArrowRight className="size-4" aria-hidden />
            </Button>
          ) : (
            <Button variant="primary" onClick={() => save.mutate()} disabled={!canGo || save.isPending} data-testid="intake-save">
              {save.isPending ? 'Saving…' : 'Save my answers'}
            </Button>
          )}
          {onCancel && (
            <Button variant="ghost" onClick={onCancel} disabled={save.isPending}>
              Cancel
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}

const day = (at: number): string => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });

/**
 * The reply to a "That's not right" note. The app's own reply is there the moment the note is saved, written from
 * what it had recorded then. The engine words two parts of it (that the note was read, and what the learner can
 * change), and its wording takes their place only once it has passed the app's checks. What was measured, what a note
 * changes and what would settle it are always the app's own sentences, and the two it reworded stay on the page under it.
 */
function NoteReply({ reply }: { reply: NoteReplyDto }) {
  const [saved, measured, effect, yours, settles] = reply.lines;
  const e = reply.engine;
  return (
    <div className="space-y-1.5 rounded-2xl border border-line px-3 py-2.5 text-sm" data-testid="trait-reply" data-worded={e ? 'engine' : 'app'}>
      <p className="font-semibold">The app’s reply</p>
      {/* Read out when the engine's words arrive. */}
      <div className="space-y-1.5" aria-live="polite">
        {e ? (
          <>
            <p>
              {e.read} {measured}
            </p>
            <p>{effect}</p>
            <p>
              {e.yourSay} {settles}
            </p>
          </>
        ) : (
          <>
            <p>
              {saved} {measured}
            </p>
            <p>{effect}</p>
            <p>
              {yours} {settles}
            </p>
          </>
        )}
      </div>
      {e && (
        <details className="text-muted">
          <summary className="min-h-6 cursor-pointer font-semibold leading-6">The app’s own words for this</summary>
          <ul className="mt-1 space-y-1">
            {[saved, yours].map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </details>
      )}
      <p className="text-xs text-muted">Written on {day(reply.at)}, from what the app had recorded then.</p>
    </div>
  );
}

function TraitCard({ trait, onNote, onTakeBack }: { trait: TraitCardDto; onNote: (note: string) => Promise<unknown>; onTakeBack: () => Promise<unknown> }) {
  const tone = trait.status === 'settled' ? 'ok' : trait.status === 'waiting' ? 'accent' : 'neutral';
  const [writing, setWriting] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      setWriting(false);
      setText('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="flex flex-col gap-2 rounded-3xl border border-line bg-panel p-5 shadow-card" data-testid={`trait-${trait.id}`}>
      <div className="flex flex-wrap items-start gap-2">
        <h3 className="min-w-0 flex-1 text-lg font-semibold">{trait.title}</h3>
        <Badge tone={tone}>{trait.statusLabel}</Badge>
      </div>
      <p>{trait.plain}</p>
      {trait.evidence && <p className="text-sm text-muted">{trait.evidence}</p>}
      {trait.note && (
        <p className="rounded-2xl bg-sunken px-3 py-2 text-sm" data-testid="trait-note">
          <span className="font-semibold">You said:</span> {trait.note.text}
        </p>
      )}
      {trait.note?.reply && <NoteReply reply={trait.note.reply} />}
      {writing ? (
        <div className="space-y-2">
          <Textarea rows={2} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} aria-label={`What isn’t right about “${trait.title}”`} placeholder="What isn’t right, in your own words" autoFocus data-testid="trait-note-text" />
          <div className="flex gap-2">
            <Button size="sm" variant="primary" onClick={() => void send(() => onNote(text.trim()))} disabled={busy || !text.trim()} data-testid="trait-note-save">
              Save
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setWriting(false)} disabled={busy}>
              Cancel
            </Button>
          </div>
          <p className="text-xs text-muted">
            Your note is kept with this and gets a short reply. It doesn’t overwrite what was measured; your accommodations and answers are yours to change directly. The AI engine is sent your note, to word the reply
            and whenever your summary is written.{trait.note ? ' A new note takes the place of the one above.' : ''}
          </p>
        </div>
      ) : (
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          <button type="button" onClick={() => setWriting(true)} disabled={busy} className="inline-flex min-h-6 w-fit items-center text-sm font-semibold text-muted underline-offset-2 hover:text-fg hover:underline" data-testid="trait-dispute">
            {trait.note ? 'Write a new note' : 'That’s not right'}
          </button>
          {trait.note && (
            <button type="button" onClick={() => void send(onTakeBack)} disabled={busy} className="inline-flex min-h-6 w-fit items-center text-sm font-semibold text-muted underline-offset-2 hover:text-fg hover:underline" aria-label={`Take back your note on “${trait.title}”`} data-testid="trait-note-remove">
              Take it back
            </button>
          )}
        </div>
      )}
      {error && <Notice tone="danger">{error}</Notice>}
    </li>
  );
}

export function HowYouLearn() {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const query = useQuery({
    queryKey: ['learning-profile'],
    queryFn: api.learningProfile,
    // The summary is written in the background; the page waits for it without being asked.
    refetchInterval: (q) => (q.state.data?.summary.state === 'writing' || q.state.data?.wordingUnderWay || q.state.data?.replyUnderWay ? 2000 : false),
  });
  const store = (dto: HowYouLearnDto) => {
    qc.setQueryData(['learning-profile'], dto);
    void qc.invalidateQueries({ queryKey: ['profiles'] });
    setEditing(false);
  };
  const again = useMutation({ mutationFn: api.retryProfileSummary, onSuccess: store });
  const decide = useMutation({ mutationFn: (v: { id: string; decision: 'apply' | 'decline' | 'undo' }) => api.decideAdaptation(v.id, v.decision), onSuccess: store });
  const dto = query.data;

  return (
    <div className="space-y-8">
      <PageHeader title="How you learn" sub="What the app has learned about teaching you, and what each choice rests on." />
      {query.isError && <Notice tone="danger">{(query.error as Error).message}</Notice>}

      {dto && !dto.assessed && !editing && (
        <Card className="animate-rise">
          <div className="flex flex-wrap items-center gap-5" data-testid="intake-welcome">
            <span className="flex size-14 shrink-0 items-center justify-center rounded-2xl bg-accent-soft text-accent" aria-hidden>
              <Sparkles className="size-7" />
            </span>
            <div className="min-w-0 flex-1 basis-72 space-y-2">
              <h2 className="text-2xl font-bold">There are no wrong answers about you</h2>
              <p className="text-muted">
                A few questions about your goals, your time and how you like to be taught, so lessons start out fitting you. About six minutes. Your lessons don’t wait for it, and it is never a test.
              </p>
              <Button variant="primary" size="lg" onClick={() => setEditing(true)} data-testid="intake-start">
                Start <ArrowRight className="size-5" aria-hidden />
              </Button>
            </div>
          </div>
        </Card>
      )}

      {dto && editing && <Questionnaire form={dto.form} start={dto.intake ?? blank(dto.form)} onDone={store} onCancel={() => setEditing(false)} />}

      {dto?.assessed && !editing && (
        <>
          <Card title="How the app will teach you">
            <div data-testid="profile-summary">
              {dto.summary.state === 'writing' && (
                <p className="flex items-center gap-2 text-muted" role="status">
                  <Loader2 className="size-4 animate-spin" aria-hidden /> Writing your summary. Your answers already shape your lessons.
                </p>
              )}
              {dto.summary.state === 'ready' && dto.summary.md && (
                <>
                  <SafeMarkdown source={dto.summary.md} />
                  <Button variant="ghost" size="sm" className="mt-3" onClick={() => again.mutate()} disabled={again.isPending} data-testid="profile-summary-refresh">
                    Write it afresh
                  </Button>
                </>
              )}
              {dto.summary.state === 'failed' && (
                <Notice tone="warn">
                  {dto.summary.error}
                  <Button size="sm" className="mt-2" onClick={() => again.mutate()} disabled={again.isPending} data-testid="profile-summary-retry">
                    Write it again
                  </Button>
                </Notice>
              )}
              {again.isError && <Notice tone="danger">{(again.error as Error).message}</Notice>}
            </div>
          </Card>

          {dto.lookBack && dto.lookBack.state !== 'done' && (
            <Card title="A look back at the memory activities">
              <div className="flex flex-wrap items-center gap-3" data-testid="profile-lookback" data-state={dto.lookBack.state}>
                <p className="min-w-0 flex-1 basis-72 text-muted">
                  About {dto.lookBack.minutes} minutes: the words and the symbols once more, a day or so later, without seeing them again. It gives an early look at how fast new things fade for you. Never a test, never a score.
                  {dto.lookBack.state === 'waiting' && dto.lookBack.opensAt !== null && ` It opens ${new Date(dto.lookBack.opensAt).toLocaleString(undefined, { weekday: 'long', hour: 'numeric', minute: '2-digit' })}.`}
                </p>
                {dto.lookBack.state === 'ready' ? (
                  <ButtonLink to="/learn/activity/delayed" variant="primary" data-testid="lookback-start">
                    Start
                  </ButtonLink>
                ) : (
                  <Badge>Not yet</Badge>
                )}
              </div>
            </Card>
          )}

          {dto.activities.some((a) => !a.done) && (
            <Card title="Two short activities to tune your lessons">
              <div className="space-y-4" data-testid="profile-activities">
                <p className="text-muted">They show how much a lesson should bring in at once, and how your sense of “I know this” lines up with what you remember. Never a test, never a score, and never in the way of a lesson.</p>
                <ul className="grid gap-3 sm:grid-cols-2">
                  {dto.activities.map((a) => (
                    <li key={a.part} className="flex flex-wrap items-center gap-3 rounded-2xl border border-line p-4">
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold">{a.title}</p>
                        <p className="text-sm text-muted">About {a.minutes} minutes</p>
                      </div>
                      {a.done ? (
                        <Badge tone="ok">Done</Badge>
                      ) : (
                        <ButtonLink to={`/learn/activity/${a.part}`} variant="primary" size="sm" data-testid={`activity-${a.part}`}>
                          Start <ArrowRight className="size-4" aria-hidden />
                        </ButtonLink>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            </Card>
          )}

          {dto.proposals.length > 0 && (
            <Card title="Suggested changes">
              <p className="mb-3 text-sm text-muted">From what your own lessons and reviews have shown. Nothing changes unless you say so, and anything you apply can be undone.</p>
              <ul className="space-y-3" data-testid="profile-proposals">
                {dto.proposals.map((p) => (
                  <li key={p.id} className="space-y-3 rounded-2xl border border-line p-4" data-testid="profile-proposal" data-worded={p.wording ? 'engine' : 'app'}>
                    <p className="text-lg font-semibold">{p.wording?.headline ?? p.title}</p>
                    {/* The engine's wording, once it has passed the app's checks. Until then, and if it never does, the app's own. It is read out when it arrives. */}
                    <div aria-live="polite">
                      {p.wording && (
                        <div className="space-y-2 text-[15px]" data-testid="proposal-wording">
                          <SafeMarkdown source={p.wording.whatChanges} />
                          <SafeMarkdown source={p.wording.why} />
                          <p className="text-sm text-muted">{p.wording.undoNote}</p>
                        </div>
                      )}
                    </div>
                    <details className="text-sm text-muted">
                      <summary className="min-h-6 cursor-pointer font-semibold leading-6">Why am I seeing this?</summary>
                      {p.wording && <p className="mt-1.5">{p.wording.whySeeing}</p>}
                      <p className="mt-1.5">
                        {p.wording && <span className="font-semibold">What the app recorded: {p.title}. </span>}
                        {p.explanation}
                      </p>
                    </details>
                    <div className="flex flex-wrap gap-2">
                      <Button variant="primary" size="sm" onClick={() => decide.mutate({ id: p.id, decision: 'apply' })} disabled={decide.isPending} data-testid="adaptation-apply">
                        <Check className="size-4" aria-hidden /> Apply
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => decide.mutate({ id: p.id, decision: 'decline' })} disabled={decide.isPending} data-testid="adaptation-decline">
                        Not now
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
              {decide.isError && <Notice tone="danger">{(decide.error as Error).message}</Notice>}
            </Card>
          )}

          {dto.mismatches.length > 0 && (
            <Card title="What you said, and what we’ve seen">
              <ul className="space-y-4" data-testid="profile-mismatches">
                {dto.mismatches.map((m) => (
                  <li key={m.id} className="space-y-2">
                    <SafeMarkdown source={m.message} />
                    <p className="rounded-2xl bg-accent-soft px-4 py-3 text-sm">{m.implication}</p>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card title="Your teaching playbook">
            <p className="mb-3 text-sm text-muted">The rules every lesson is written to, right now. They change only on evidence, and only with your OK.</p>
            {dto.changes.length > 0 && (
              <div className="mb-4 space-y-2 rounded-2xl bg-accent-soft p-4" data-testid="profile-changes">
                <p className="text-sm font-semibold">Changed on your say-so, from your own results. These replace any line below that says otherwise.</p>
                <ul className="space-y-2">
                  {dto.changes.map((c) => (
                    <li key={c.id} className="flex flex-wrap items-center gap-3">
                      <span className="min-w-0 flex-1">{c.title}</span>
                      <Button variant="ghost" size="sm" onClick={() => decide.mutate({ id: c.id, decision: 'undo' })} disabled={decide.isPending} data-testid="adaptation-undo">
                        Undo
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <ul className="space-y-2" data-testid="profile-playbook">
              {dto.playbook.map((line, i) => (
                <li key={i} className="flex items-start gap-2.5">
                  <Check className="mt-1 size-4 shrink-0 text-accent" aria-hidden />
                  <span>{line}</span>
                </li>
              ))}
            </ul>
          </Card>

          <section className="space-y-3">
            <h2 className="text-xl font-semibold">What the app knows, and what it is still finding out</h2>
            <p className="text-muted">{dto.complete ? 'Everything that shapes your lessons is settled. It keeps being checked as you study.' : 'Nothing here is a score. Each one settles as you take lessons and reviews.'}</p>
            <ul className="grid items-start gap-4 lg:grid-cols-2" data-testid="profile-traits">
              {dto.traits.map((t) => (
                <TraitCard key={t.id} trait={t} onNote={async (note) => store(await api.traitNote(t.id, note))} onTakeBack={async () => store(await api.removeTraitNote(t.id))} />
              ))}
            </ul>
          </section>

          {dto.history.length > 0 && (
            <details className="rounded-3xl border border-line bg-panel p-5" data-testid="profile-history">
              <summary className="cursor-pointer text-lg font-semibold">History of suggestions</summary>
              <ul className="mt-3 space-y-2">
                {dto.history.map((h) => (
                  <li key={h.id} className="flex flex-wrap items-baseline gap-2">
                    <span className="min-w-0 flex-1">{h.title}</span>
                    <span className="text-sm text-muted">{h.status === 'proposed' ? 'Waiting for you' : h.status === 'applied' ? 'In effect' : h.status === 'declined' ? 'Left for now' : 'Undone'}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={() => setEditing(true)} disabled={dto.summary.state === 'writing'} data-testid="intake-edit">
              Change my answers
            </Button>
            {dto.activities.every((a) => a.done) &&
              dto.activities.map((a) => (
                <ButtonLink key={a.part} to={`/learn/activity/${a.part}`} variant="ghost" size="sm" data-testid={`activity-again-${a.part}`}>
                  Redo “{a.title}”
                </ButtonLink>
              ))}
          </div>
        </>
      )}
    </div>
  );
}
