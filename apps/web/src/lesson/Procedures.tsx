// "Procedures, extended" (Phase 3): the three things a procedure's practice gains.
//   - StepFields / StepNote: entering your own intermediate results, and what code found for each.
//   - ErroneousExample: a worked solution with one wrong step to find and put right.
//   - MixedSet: "which method fits?", problems from this method and the ones it is confused with.
// Everything here is drawn from what the server sent. Which step is wrong, each step's value and
// which method a problem calls for are not in the page until the learner has answered.
import { Lightbulb } from 'lucide-react';
import { useState } from 'react';
import type { ErroneousView, LessonAction, MixedView, StepEntry, StepMark, StepPublic } from '@pace/core';
import { SafeMarkdown } from '../render/Safe';
import { Badge, Button, Input, Notice, Textarea } from '../ui';

type Act = (action: LessonAction) => void;

/** The steps the learner filled in, or undefined when they left them all blank. */
export function stepEntries(values: Record<string, string>): StepEntry[] | undefined {
  const entries = Object.entries(values)
    .filter(([, text]) => text.trim())
    .map(([name, text]) => ({ name, text: text.trim() }));
  return entries.length > 0 ? entries : undefined;
}

/**
 * Optional boxes for the intermediate results of a generated problem. They stay closed until the
 * learner opens them, so a problem solved cold is still cold, and any of them may be left blank.
 */
export function StepFields({ steps, values, onChange, disabled }: { steps: StepPublic[]; values: Record<string, string>; onChange: (values: Record<string, string>) => void; disabled?: boolean }) {
  return (
    <details className="group rounded-2xl border border-line bg-sunken/50" data-testid="step-fields">
      <summary className="cursor-pointer rounded-2xl px-4 py-3 text-sm font-semibold text-muted hover:text-fg">Check my steps too (optional)</summary>
      <div className="space-y-3 px-4 pb-4">
        <p className="text-sm text-muted">Fill in any you like. Only your final answer counts; these show where a slip came in.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {steps.map((s, i) => (
            <label key={s.name} className="block">
              <span className="mb-1.5 block text-sm font-semibold">
                Step {i + 1}: {s.label}
              </span>
              <Input inputMode="decimal" value={values[s.name] ?? ''} disabled={disabled} onChange={(e) => onChange({ ...values, [s.name]: e.target.value })} />
            </label>
          ))}
        </div>
      </div>
    </details>
  );
}

/** What code found for the steps the learner entered: one line, then each step marked. */
export function StepNote({ note, marks }: { note: string; marks: StepMark[] }) {
  return (
    <div className="mt-2 space-y-1" data-testid="step-note">
      <p className="font-medium">{note}</p>
      <ul className="space-y-0.5 text-sm">
        {marks.map((m) => (
          <li key={m.no}>
            Step {m.no} ({m.label}): you had {m.given}, {m.correct ? 'right' : 'not right'}.
          </li>
        ))}
      </ul>
    </div>
  );
}

const choiceClass =
  'flex min-h-13 cursor-pointer items-start gap-3 rounded-2xl border border-line bg-panel px-4 py-2.5 transition-colors hover:border-fg/25 has-[:checked]:border-accent has-[:checked]:bg-accent-soft has-[:disabled]:cursor-default has-[:focus-visible]:ring-4 has-[:focus-visible]:ring-accent/20';

/** A worked solution with exactly one wrong step: find it, then say what it should have been. */
export function ErroneousExample({ view, act, busy, current }: { view: ErroneousView; act: Act; busy: boolean; current: boolean }) {
  const [pick, setPick] = useState('');
  const [fix, setFix] = useState('');
  const open = current && view.phase !== 'done' && !view.awaitingGrade;
  const tried = new Set(view.picks.map((p) => p.stepId));
  const last = view.picks.at(-1);
  const found = view.picks.some((p) => p.correct);
  const no = view.wrongStepNo;
  return (
    <section className="space-y-3 rounded-2xl border border-line p-4" data-testid="erroneous" aria-label="Find the mistake">
      <Badge tone="accent">Find the mistake</Badge>
      <p className="text-sm text-muted">Here is someone else’s solution. Exactly one step is wrong.</p>
      <SafeMarkdown source={view.prompt_md} />
      {view.phase === 'find' && open ? (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (pick) act({ type: 'erroneous_pick', stepId: pick });
            setPick('');
          }}
        >
          <fieldset className="space-y-2" disabled={busy}>
            <legend className="mb-1 text-sm font-semibold">Which step is wrong? Choose one.</legend>
            {view.steps.map((s) => (
              <label key={s.id} className={choiceClass}>
                <input type="radio" name={`err-${view.id}`} className="mt-0.5 size-6 shrink-0 accent-(--accent)" checked={pick === s.id} disabled={tried.has(s.id)} onChange={() => setPick(s.id)} />
                <span className="min-w-0">
                  <span className="text-sm font-semibold text-muted">Step {s.no}</span>
                  <SafeMarkdown source={s.step_md} />
                  {tried.has(s.id) && <span className="text-sm text-muted">You tried this one. It is fine as it stands.</span>}
                </span>
              </label>
            ))}
          </fieldset>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" disabled={busy || !pick} data-testid="erroneous-pick">
              That step is wrong
            </Button>
            {view.canHint && (
              <Button type="button" onClick={() => act({ type: 'hint' })} disabled={busy} data-testid="erroneous-hint">
                {view.hints.length === 0 ? 'Give me a hint' : 'Another hint'}
              </Button>
            )}
            <Button type="button" variant="ghost" onClick={() => act({ type: 'tell' })} disabled={busy} data-testid="erroneous-tell">
              Just tell me
            </Button>
          </div>
        </form>
      ) : (
        <ol className="space-y-2" data-testid="erroneous-steps">
          {view.steps.map((s) => (
            <li key={s.id} className={`rounded-xl px-4 py-2.5 ${s.id === view.wrongStepId ? 'bg-warn-soft' : 'bg-sunken'}`}>
              <span className="flex flex-wrap items-center gap-2 text-sm font-semibold text-muted">
                Step {s.no}
                {s.id === view.wrongStepId && <Badge tone="warn">The wrong step</Badge>}
              </span>
              <SafeMarkdown source={s.step_md} />
            </li>
          ))}
        </ol>
      )}
      {view.hints.length > 0 && (
        <ul className="space-y-2" data-testid="erroneous-hints">
          {view.hints.map((h, i) => (
            <li key={h.rung} className="flex gap-3 rounded-2xl bg-accent-soft px-4 py-3">
              <Lightbulb className="mt-1 size-5 shrink-0 text-accent" aria-hidden />
              <div className="min-w-0">
                <span className="text-sm font-bold text-accent">Hint {i + 1}</span>
                <SafeMarkdown source={h.text_md} />
              </div>
            </li>
          ))}
        </ul>
      )}
      <div aria-live="polite" className="space-y-3">
        {view.phase === 'find' && last && !last.correct && (
          <Notice tone="warn" title="Not that one">
            Step {last.no} is fine as it stands. Look again, take a hint, or ask to be told.
          </Notice>
        )}
        {view.phase !== 'find' && no !== null && (
          <div data-testid="erroneous-found">
            {found ? (
              <Notice tone="ok" title="That’s the one">
                Step {no} is where it goes wrong.
              </Notice>
            ) : (
              <Notice title={`It is step ${no}`}>Step {no} is where it goes wrong.</Notice>
            )}
          </div>
        )}
        {view.attempts.map((a, i) => (
          <div key={a.attemptId} data-testid="erroneous-fix-result">
            {a.correct === null ? (
              view.awaitingGrade && <Notice>Checking your answer…</Notice>
            ) : (
              <Notice tone={a.correct ? 'ok' : 'warn'} title={a.correct ? 'Right' : `${a.grade === 'partial' ? 'Partly there' : 'Not quite'}${view.attempts.length > 1 ? ` (try ${i + 1})` : ''}`}>
                <p>You wrote: {a.text}</p>
                {a.feedbackLine ? <p>{a.feedbackLine}</p> : !a.correct && <p>Have another go, or ask to be told.</p>}
              </Notice>
            )}
          </div>
        ))}
      </div>
      {view.awaitingGrade && !busy && current && (
        // Reached when the page was reopened before a check arrived.
        <Notice tone="warn" title="Not checked yet">
          <p>Your answer is saved, but its check hasn’t arrived.</p>
          <Button size="sm" className="mt-2" onClick={() => act({ type: 'tell' })} data-testid="erroneous-tell">
            Just tell me
          </Button>
        </Notice>
      )}
      {view.phase === 'fix' && open && no !== null && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (fix.trim()) act({ type: 'erroneous_fix', text: fix });
            setFix('');
          }}
        >
          {view.fixKind === 'number' ? (
            <label className="block max-w-xs">
              <span className="mb-1.5 block text-sm font-semibold">What number should step {no} have given?</span>
              <Input inputMode="decimal" value={fix} disabled={busy} onChange={(e) => setFix(e.target.value)} />
            </label>
          ) : (
            <label className="block">
              <span className="mb-1.5 block text-sm font-semibold">What should step {no} have been? Put it right in your own words.</span>
              <Textarea rows={3} value={fix} disabled={busy} onChange={(e) => setFix(e.target.value)} />
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" disabled={busy || !fix.trim()} data-testid="erroneous-fix">
              Check my fix
            </Button>
            <Button type="button" variant="ghost" onClick={() => act({ type: 'tell' })} disabled={busy} data-testid="erroneous-tell">
              Just tell me
            </Button>
          </div>
        </form>
      )}
      {view.fix_md !== null && (
        <div data-testid="erroneous-answer">
          <Notice tone="accent" title={no === null ? 'Put right' : `Step ${no}, put right`}>
            <SafeMarkdown source={view.fix_md} />
            {view.explanation_md && <SafeMarkdown source={view.explanation_md} />}
          </Notice>
        </div>
      )}
    </section>
  );
}

function MethodPick({ view, act, busy }: { view: MixedView; act: Act; busy: boolean }) {
  const [pick, setPick] = useState('');
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (pick) act({ type: 'method_pick', key: pick });
      }}
    >
      <fieldset className="space-y-2" disabled={busy}>
        <legend className="mb-1 text-sm font-semibold">Which method fits this one? Choose before you work it out.</legend>
        {view.methods.map((m) => (
          <label key={m.key} className={choiceClass}>
            <input type="radio" name="method" className="size-6 shrink-0 accent-(--accent)" checked={pick === m.key} onChange={() => setPick(m.key)} />
            <span>{m.title}</span>
          </label>
        ))}
      </fieldset>
      <Button type="submit" variant="primary" disabled={busy || !pick} data-testid="method-pick">
        That’s the method
      </Button>
    </form>
  );
}

function MethodSolve({ act, busy }: { act: Act; busy: boolean }) {
  const [text, setText] = useState('');
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) act({ type: 'method_answer', text });
      }}
    >
      <label className="block max-w-xs">
        <span className="mb-1.5 block text-sm font-semibold">Now solve it. Your answer</span>
        <Input inputMode="decimal" value={text} disabled={busy} onChange={(e) => setText(e.target.value)} />
      </label>
      <Button type="submit" variant="primary" disabled={busy || !text.trim()} data-testid="method-answer">
        Check my answer
      </Button>
    </form>
  );
}

/** "Which method fits?": for each mixed problem, pick the method, then solve it. Code checks both. */
export function MixedSet({ view, act, busy, current }: { view: MixedView; act: Act; busy: boolean; current: boolean }) {
  const p = view.problem;
  return (
    <section className="space-y-3 rounded-2xl border border-line p-4" data-testid="mixed" aria-label="Which method fits?">
      <Badge tone="accent">Which method fits?</Badge>
      <p className="text-sm text-muted">These {view.total} problems are mixed: some call for this method, some for one you learned before. Pick the method first, then solve.</p>
      {view.results.map((r) => (
        <div key={r.no} data-testid="mixed-result">
          <Notice tone={r.pickedRight && r.correct ? 'ok' : 'warn'} title={`Problem ${r.no}: ${r.pickedRight ? 'right method' : 'another method fits'}, ${r.correct ? 'right answer' : 'answer not quite'}`}>
            <p>{r.stem}</p>
            <p>
              It calls for: {r.method}. You answered {r.given}.{r.correct ? '' : ` The answer is ${r.answer}.`}
            </p>
          </Notice>
        </div>
      ))}
      {p && current && (
        <div className="space-y-3" data-testid="mixed-problem">
          <p className="font-medium">
            Problem {p.no} of {view.total}
          </p>
          <SafeMarkdown source={p.stem} />
          <div aria-live="polite">
            {p.picked && (
              <Notice tone={p.picked.right ? 'ok' : 'warn'} title={p.picked.right ? 'Yes, that fits' : 'Not that one'}>
                {p.picked.right ? 'Use' : 'This one calls for'}: {p.picked.method}.
              </Notice>
            )}
          </div>
          {p.picked === null ? <MethodPick key={`pick-${p.no}`} view={view} act={act} busy={busy} /> : <MethodSolve key={`solve-${p.no}`} act={act} busy={busy} />}
        </div>
      )}
    </section>
  );
}
