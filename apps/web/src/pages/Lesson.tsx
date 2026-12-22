import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, BookOpen, Brain, Dumbbell, Lightbulb, MessageSquareText, PencilLine, Scale, SlidersHorizontal, Target, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import type { ExercisePublic, ExerciseResponse, LessonAction, LessonPlayDto, StepView } from '@pace/core';
import { api } from '../api';
import { ExplanationSource } from './Material';
import { UnitCheckAfterLesson } from './UnitCheckLines';
import { AudioAnswer, audioGiven, ListenFor } from '../audio/AudioAnswer';
import { isMediaResponse, MediaAnswer, MediaGiven, strokesOf } from '../canvas/MediaExercise';
import { CodeAnswer, CodeGiven, CodeSolution, isCodeResponse, RunReport } from '../code/CodeExercise';
import { isStrokeResponse, StrokeAnswer, StrokeGiven, StrokeShown } from '../handwriting/StrokeExercise';
import { emptyResponse, ExerciseInput, hasAnswer } from '../lesson/ExerciseInput';
import { ErroneousExample, MixedSet, stepEntries, StepFields, StepNote } from '../lesson/Procedures';
import { ReportProblem } from '../lesson/Report';
import { useIsRemote } from '../remote';
import { MusicAnswer, WhatWasPlayed } from '../music/MusicAnswer';
import { NotationAsset } from '../music/Notation';
import { TutorPanel } from '../lesson/Tutor';
import { SafeMarkdown, SafeMermaid, SafeSvg } from '../render/Safe';
import { Badge, Button, ButtonLink, Card, Input, Notice, Textarea } from '../ui';
import { WidgetView } from '../widgets/Widget';

type Step<T extends StepView['type']> = Extract<StepView, { type: T }>;
type Act = (action: LessonAction) => void;
interface StepProps<T extends StepView['type']> {
  step: Step<T>;
  act: Act;
  busy: boolean;
}

export const GRADE = {
  recalled: { label: 'Got it', tone: 'ok' },
  partial: { label: 'Partly there', tone: 'warn' },
  lapsed: { label: 'Not yet', tone: 'danger' },
  ungradable: { label: 'Couldn’t be graded', tone: 'neutral' },
} as const;
export const CONFIDENCE: [number, string][] = [
  [90, 'Certain'],
  [70, 'Pretty sure'],
  [50, 'Half unsure'],
  [25, 'Just guessing'],
];
const RUNG = { L1: 'Worked example', L2: 'Finish it yourself', L3: 'Fill in the key step', L4: 'Solve it cold' } as const;

export function Assets({ assets }: { assets: { kind: string; content: string; alt_text: string | null; language: string | null }[] }) {
  return (
    <>
      {assets.map((a, i) =>
        a.kind === 'mermaid' ? (
          <SafeMermaid key={i} source={a.content} caption={a.alt_text ?? undefined} />
        ) : a.kind === 'svg' ? (
          <SafeSvg key={i} source={a.content} alt={a.alt_text ?? 'A diagram'} />
        ) : a.kind === 'katex' ? (
          <SafeMarkdown key={i} source={`$$${a.content}$$`} />
        ) : a.kind === 'notation' ? (
          <NotationAsset key={i} content={a.content} alt={a.alt_text} />
        ) : (
          <pre key={i} className="overflow-x-auto rounded-xl bg-sunken p-4 text-sm">
            <code>{a.content}</code>
          </pre>
        ),
      )}
    </>
  );
}

/** A cloze prompt marks its blanks as {{id}}; the learner sees numbered gaps. */
const promptText = (e: ExercisePublic): string => (e.blanks ?? []).reduce((text, id, i) => text.replaceAll(`{{${id}}}`, `______ (${i + 1})`), e.prompt_md);

export function Question({ exercise }: { exercise: ExercisePublic }) {
  return (
    <div className="space-y-3">
      <SafeMarkdown source={promptText(exercise)} />
      <Assets assets={exercise.assets} />
    </div>
  );
}

/** A typed or picked music answer, as the server expects it for that kind of question. */
export function musicResponse(e: ExercisePublic, text: string, plays: number): ExerciseResponse {
  if (e.type === 'ear_training') return { type: 'ear_training', text, plays };
  return { type: e.type === 'notation_read' ? 'notation_read' : 'music_theory', text };
}

function Continue({ act, busy, label = 'Continue' }: { act: Act; busy: boolean; label?: string }) {
  return (
    <Button variant="primary" onClick={() => act({ type: 'continue' })} disabled={busy} data-testid="continue">
      {label} <ArrowRight className="size-4" aria-hidden />
    </Button>
  );
}

function Hints({ hints }: { hints: { rung: string; text_md: string }[] }) {
  if (hints.length === 0) return null;
  return (
    <ul className="space-y-2" data-testid="hints">
      {hints.map((h, i) => (
        <li key={h.rung} className="flex gap-3 rounded-2xl bg-accent-soft px-4 py-3">
          <Lightbulb className="mt-1 size-5 shrink-0 text-accent" aria-hidden />
          <div className="min-w-0">
            <span className="text-sm font-bold text-accent">Hint {i + 1}</span>
            <SafeMarkdown source={h.text_md} />
          </div>
        </li>
      ))}
    </ul>
  );
}

function YourWords({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rounded-2xl bg-sunken px-4 py-3">
      <span className="text-sm font-semibold text-muted">{label}</span>
      <div className="whitespace-pre-wrap">{children}</div>
    </div>
  );
}

function ReadStep({ step, act, busy }: StepProps<'read'>) {
  return (
    <div className="space-y-3">
      <SafeMarkdown source={step.content_md} />
      {step.current && <Continue act={act} busy={busy} />}
    </div>
  );
}

function PredictStep({ step, act, busy }: StepProps<'predict'>) {
  const [text, setText] = useState('');
  // A new guess is taken at the start, and again after each hint.
  const wantsGuess = step.current && step.attempts.length === step.hints.length;
  const commit = (value: string) => {
    act({ type: 'commit', text: value });
    setText('');
  };
  return (
    <div className="space-y-3" data-testid="predict">
      <SafeMarkdown source={step.prompt_md} />
      {step.attempts.map((a, i) => (
        <YourWords key={i} label={i === 0 ? 'Your first thought' : 'Your next try'}>
          {a.noIdea ? 'No idea yet. That’s a fine place to start.' : a.text}
        </YourWords>
      ))}
      <Hints hints={step.hints} />
      {wantsGuess &&
        (step.response_kind === 'choice' && step.choices.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {step.choices.map((c) => (
              <Button key={c} onClick={() => commit(c)} disabled={busy}>
                {c}
              </Button>
            ))}
            <Button variant="ghost" onClick={() => act({ type: 'commit', noIdea: true })} disabled={busy}>
              I have no idea
            </Button>
          </div>
        ) : (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              commit(text);
            }}
          >
            {step.response_kind === 'numeric' ? (
              <Input aria-label="Your guess" inputMode="decimal" className="max-w-xs" value={text} onChange={(e) => setText(e.target.value)} />
            ) : (
              <Textarea aria-label="Your guess" rows={2} placeholder="Take a guess before reading on" value={text} onChange={(e) => setText(e.target.value)} />
            )}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="primary" disabled={busy || !text.trim()} data-testid="commit-guess">
                That’s my guess
              </Button>
              <Button type="button" variant="ghost" onClick={() => act({ type: 'commit', noIdea: true })} disabled={busy} data-testid="no-idea">
                I have no idea
              </Button>
            </div>
          </form>
        ))}
      {step.current && !wantsGuess && (
        <div className="flex flex-wrap gap-2">
          <Continue act={act} busy={busy} label="Show me how it works" />
          {step.canHint && (
            <Button onClick={() => act({ type: 'hint' })} disabled={busy}>
              Give me a hint and let me try again
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

export function ExplainStep({ step, act, busy }: StepProps<'explain'>) {
  // Keep visited widgets mounted so local sliders, switches and unfinished drafts survive a switch.
  // Only public views already received from the server are cached.
  const visited = useRef(new Map<number, NonNullable<Step<'explain'>['widget']>>());
  useEffect(() => {
    if (step.widget) visited.current.set(step.showing, step.widget);
  }, [step.showing, step.widget]);
  const widgets = new Map(visited.current);
  if (step.widget) widgets.set(step.showing, step.widget);
  return (
    <div className="space-y-3" data-testid="explain">
      <SafeMarkdown source={step.content_md} />
      <Assets assets={step.assets} />
      {/* Only in a lesson written from the learner's own material: where this explanation comes from. */}
      {step.basis && <ExplanationSource basis={step.basis} />}
      {[...widgets].map(([showing, widget]) => (
        <div key={showing} hidden={showing !== step.showing || !step.widget}>
          <WidgetView
            view={widget.view}
            textAlternative={widget.text_alternative}
            disabled={busy || !step.current || showing !== step.showing}
            onInput={(input) => act({ type: 'widget_input', input })}
          />
        </div>
      ))}
      {step.memory_hook_md && (
        <Notice tone="accent" title="A way to remember it">
          <SafeMarkdown source={step.memory_hook_md} />
        </Notice>
      )}
      {step.current && (
        <div className="flex flex-wrap gap-2">
          <Continue act={act} busy={busy} />
          {step.alternatives > 0 && (
            <Button onClick={() => act({ type: 'explain_differently' })} disabled={busy} data-testid="explain-differently">
              Explain it differently
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** Self-explanation and analogy share one shape: write first, then see the model's version. */
function WriteThenSee({ prompt, text, reveal, revealLabel, current, act, busy }: { prompt: ReactNode; text: string | null; reveal: string | null; revealLabel: string; current: boolean; act: Act; busy: boolean }) {
  const [draft, setDraft] = useState('');
  return (
    <div className="space-y-3">
      {prompt}
      {text === null && current && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            act({ type: 'commit', text: draft });
          }}
        >
          <Textarea aria-label="Your explanation" rows={3} value={draft} onChange={(e) => setDraft(e.target.value)} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" disabled={busy || !draft.trim()}>
              That’s my explanation
            </Button>
            <Button type="button" variant="ghost" onClick={() => act({ type: 'commit', noIdea: true })} disabled={busy}>
              I’m not sure
            </Button>
          </div>
        </form>
      )}
      {text !== null && <YourWords label="You wrote">{text || 'Not sure yet.'}</YourWords>}
      {reveal !== null && (
        <Notice tone="accent" title={revealLabel}>
          <SafeMarkdown source={reveal} />
        </Notice>
      )}
      {current && text !== null && <Continue act={act} busy={busy} />}
    </div>
  );
}

/**
 * An interactive widget: predict, then act, then explain. Until the prediction is in, the server
 * has sent nothing of the widget, so there is nothing here to peek at. Its recall questions follow
 * as steps of their own, answered from memory with this step out of sight.
 */
function WidgetStep({ step, act, busy }: StepProps<'widget'>) {
  const [guess, setGuess] = useState('');
  const [noticed, setNoticed] = useState('');
  return (
    <div className="space-y-4" data-testid="widget-step">
      <SafeMarkdown source={step.prediction_gate} />
      {step.prediction === null
        ? step.current && (
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                act({ type: 'commit', text: guess });
              }}
            >
              <Textarea aria-label="Your guess" rows={2} placeholder="Take a guess before you try it" value={guess} onChange={(e) => setGuess(e.target.value)} />
              <div className="flex flex-wrap gap-2">
                <Button type="submit" variant="primary" disabled={busy || !guess.trim()} data-testid="widget-commit-guess">
                  That’s my guess
                </Button>
                <Button type="button" variant="ghost" onClick={() => act({ type: 'commit', noIdea: true })} disabled={busy} data-testid="widget-no-idea">
                  I have no idea
                </Button>
              </div>
            </form>
          )
        : <YourWords label="Your guess first">{step.prediction.noIdea ? 'No idea yet. That’s a fine place to start.' : step.prediction.text}</YourWords>}
      {step.view && <WidgetView view={step.view} textAlternative={step.text_alternative ?? ''} disabled={busy || !step.current} onInput={(input) => act({ type: 'widget_input', input })} />}
      {step.view && !step.ready && step.current && <p className="text-sm text-muted">Finish the activity above. Then you’ll be asked what you noticed.</p>}
      {step.explain_prompt !== null && (
        <div className="space-y-3" data-testid="widget-explain">
          <SafeMarkdown source={step.explain_prompt} />
          {step.explanation === null
            ? step.current && (
                <form
                  className="space-y-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    act({ type: 'commit', text: noticed });
                  }}
                >
                  <Textarea aria-label="What you noticed" rows={3} value={noticed} onChange={(e) => setNoticed(e.target.value)} />
                  <div className="flex flex-wrap gap-2">
                    <Button type="submit" variant="primary" disabled={busy || !noticed.trim()} data-testid="widget-commit-explain">
                      That’s what I noticed
                    </Button>
                    <Button type="button" variant="ghost" onClick={() => act({ type: 'commit', noIdea: true })} disabled={busy}>
                      I’m not sure
                    </Button>
                  </div>
                </form>
              )
            : <YourWords label="You wrote">{step.explanation || 'Not sure yet.'}</YourWords>}
        </div>
      )}
      {step.current && step.canContinue && <Continue act={act} busy={busy} />}
    </div>
  );
}

/** The code of a stored answer, for putting back in the editor. */
const codeOf = (response: { type: string } | null | undefined): string | undefined => (isCodeResponse(response) ? response.code : undefined);
/** A code question that was left for the computer, on a paired device: nothing was written or run. */
const leftForComputer = (response: { type: string } | null | undefined): boolean => isCodeResponse(response) && response.postponed === true;

function ExerciseStep({ step, act, busy }: StepProps<'exercise'>) {
  const [value, setValue] = useState<ExerciseResponse>(() => emptyResponse(step.exercise));
  const right = step.attempts.some((a) => a.correct);
  // A listening question that was skipped is over: what was played is shown instead.
  const skipped = step.attempts.some((a) => a.skipped);
  const open = step.current && !right && !skipped && !step.awaitingGrade;
  const music = step.exercise.music;
  const audio = step.exercise.audio;
  const media = step.exercise.media;
  const stroke = step.exercise.stroke;
  const last = step.attempts.at(-1);
  const help = (
    <>
      {step.canHint && (
        <Button type="button" onClick={() => act({ type: 'hint' })} disabled={busy} data-testid="hint">
          {step.hints.length === 0 ? 'Give me a hint' : 'Another hint'}
        </Button>
      )}
      {!step.told && (
        <Button type="button" variant="ghost" onClick={() => act({ type: 'tell' })} disabled={busy} data-testid="tell">
          Just tell me
        </Button>
      )}
    </>
  );
  return (
    <div className="space-y-3" data-testid="exercise">
      <Question exercise={step.exercise} />
      <Hints hints={step.hints} />
      {step.attempts.map((a, i) => (
        <div key={a.attemptId} data-testid="attempt-result" className="space-y-2">
          {a.correct === null ? (
            <Notice>Checking your answer…</Notice>
          ) : a.skipped ? (
            <Notice title={audio ? 'Left for later' : 'Skipped'}>
              {audio ? (a.note ?? 'Not counted.') : media ? 'Not counted. The answer is shown below.' : stroke ? 'Not counted. How the character is written is shown below.' : 'Not counted. What was played is shown below, to read or to hear.'}
            </Notice>
          ) : stroke && a.grade === 'ungradable' ? (
            // Writing that could not be checked (the stroke data is not here) is not a miss.
            <Notice title="Couldn’t be checked">{a.note ?? 'This could not be checked.'}</Notice>
          ) : audio && a.grade === 'ungradable' ? (
            // A measurement that could not be trusted: said plainly, with what to do, and never as a miss.
            <Notice title="Not counted">{a.note}</Notice>
          ) : step.exercise.code && a.grade === 'ungradable' && isCodeResponse(a.response) && a.response.postponed ? (
            // A code question met on a paired device: left for the computer, and never a miss.
            <Notice title="Left for the computer">{a.note ?? 'Not counted.'}</Notice>
          ) : media && a.grade === 'ungradable' ? (
            // A picture that could not be checked is not a miss: the reason and what to do about it, and another go.
            <Notice title="Couldn’t be checked">{a.feedbackLine ?? 'This picture could not be checked. Try again.'}</Notice>
          ) : (
            <Notice
              tone={a.correct ? 'ok' : 'warn'}
              title={a.correct ? (a.close ? 'Right, but check the spelling' : 'Right') : `${a.grade === 'partial' ? 'Partly there' : 'Not quite'}${step.attempts.length > 1 ? ` (try ${i + 1})` : ''}`}
            >
              {a.feedbackLine ? <p>{a.feedbackLine}</p> : a.note ? <p>{a.note}</p> : !a.correct && a.feedback.length === 0 && <p>Have another go, take a hint, or ask to be told.</p>}
              {/* Stroke order: each try that missed, named by its stroke. Shown once the answer may be. */}
              {stroke && a.detail && a.detail.length > 0 && (
                <ul className="mt-2 list-disc space-y-1 pl-5 text-sm" data-testid="stroke-findings">
                  {a.detail.map((line, n) => (
                    <li key={n}>{line}</li>
                  ))}
                </ul>
              )}
              {a.feedback.map((f) => (
                <SafeMarkdown key={f.option_id} source={f.feedback_md} />
              ))}
            </Notice>
          )}
          {audio && i === step.attempts.length - 1 && <ListenFor lines={a.detail} />}
          {/* A code answer: what each test found, for the newest check. */}
          {step.exercise.code && isCodeResponse(a.response) && a.response.run && i === step.attempts.length - 1 && <RunReport code={step.exercise.code} run={a.response.run} title={`Check ${i + 1}`} summary={!a.feedbackLine} />}
        </div>
      ))}
      {open && step.exercise.code && (
        <CodeAnswer exercise={step.exercise} mode="practice" busy={busy} initial={codeOf(step.attempts.at(-1)?.response)} left={leftForComputer(step.attempts.at(-1)?.response)} onSubmit={(response) => act({ type: 'answer', response })}>
          {step.canHint && (
            <Button onClick={() => act({ type: 'hint' })} disabled={busy} data-testid="hint">
              {step.hints.length === 0 ? 'Give me a hint' : 'Another hint'}
            </Button>
          )}
          {!step.told && (
            <Button variant="ghost" onClick={() => act({ type: 'tell' })} disabled={busy} data-testid="tell">
              Just tell me
            </Button>
          )}
        </CodeAnswer>
      )}
      {open && music && (
        <MusicAnswer
          key={step.attempts.length}
          music={music}
          busy={busy}
          submitLabel="Check my answer"
          submitTestId="check-answer"
          onAnswer={(text, plays) => act({ type: 'answer', response: musicResponse(step.exercise, text, plays) })}
          onSkip={(plays) => act({ type: 'answer', response: { type: 'ear_training', text: '', skipped: true, plays } })}
          extra={help}
        />
      )}
      {open && audio && (
        <AudioAnswer
          key={step.attempts.length}
          exercise={step.exercise}
          mode="practice"
          busy={busy}
          onSubmit={(response) => act({ type: 'answer', response })}
          onAlternative={audio.has_alternative ? () => act({ type: 'alternative' }) : undefined}
          extra={help}
        />
      )}
      {step.alternative && !stroke && <p className="text-sm text-muted">This question stands in for the one that needed sound.</p>}
      {open && media && (
        // Remade after each try, so the last drawing comes back to be corrected and an upload starts afresh.
        <MediaAnswer key={step.attempts.length} exercise={step.exercise} media={media} mode="practice" busy={busy} initial={strokesOf(last?.response)} onSubmit={(response) => act({ type: 'answer', response })} extra={help} />
      )}
      {!open && media && last && isMediaResponse(last.response) && !last.skipped && (
        <YourWords label="Your answer">
          <MediaGiven media={media} response={last.response} reveal={step.media_reveal} />
        </YourWords>
      )}
      {open && stroke && (
        // Remade after each try, so the square starts empty again.
        <StrokeAnswer key={step.attempts.length} stroke={stroke} mode="practice" busy={busy} onSubmit={(response) => act({ type: 'answer', response })} extra={help} />
      )}
      {/* Once it is written, told or skipped: how the character is written, from the stroke data. */}
      {stroke && (right || skipped || step.told) && stroke.characters.every((c) => c.data) && <StrokeShown characters={stroke.characters.map((c) => c.data!)} />}
      {open && !step.exercise.code && !music && !audio && !media && !stroke && (
        <>
          <ExerciseInput exercise={step.exercise} value={value} onChange={setValue} disabled={busy} />
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => act({ type: 'answer', response: value })} disabled={busy || !hasAnswer(value)} data-testid="check-answer">
              Check my answer
            </Button>
            {help}
          </div>
        </>
      )}
      {step.answer_md !== null && !(stroke && !step.explanation_md) && (
        <Notice tone="accent" title={stroke ? 'About this' : 'The answer'}>
          {/* For stroke order the answer is already on the page: the character, its order played, and each stroke in words. */}
          {stroke ? null : step.exercise.code ? <CodeSolution markdown={step.answer_md} /> : <SafeMarkdown source={step.answer_md} />}
          {step.explanation_md && <SafeMarkdown source={step.explanation_md} />}
        </Notice>
      )}
      <WhatWasPlayed view={step.music_reveal} />
      {step.current && step.canContinue && <Continue act={act} busy={busy} label={right || step.told || skipped ? 'Continue' : 'Move on'} />}
    </div>
  );
}

function LadderStep({ step, act, busy }: StepProps<'ladder'>) {
  const [text, setText] = useState('');
  // The intermediate results the learner chose to enter, for a problem whose template names its steps.
  const [stepValues, setStepValues] = useState<Record<string, string>>({});
  const next = step.worked?.steps.findIndex((s) => s.step_md === null && !s.yours) ?? -1;
  const stepping = step.current && step.rung === 'L1' && next !== -1;
  return (
    <div className="space-y-3" data-testid="ladder">
      <Badge tone="accent">{RUNG[step.rung]}</Badge>
      {step.worked && (
        <div className="space-y-3 rounded-2xl border border-line p-4">
          <SafeMarkdown source={step.worked.stem_md} />
          <ol className="space-y-2">
            {step.worked.steps.map((s, i) => (
              <li key={s.id} className="rounded-xl bg-sunken px-4 py-2.5">
                <span className="text-sm font-semibold text-muted">Step {i + 1}</span>
                {s.step_md === null ? (
                  <p className="text-muted">{s.yours ? 'This step is yours to supply.' : i === next ? 'What do you think comes next?' : 'Not shown yet.'}</p>
                ) : (
                  <>
                    <SafeMarkdown source={s.step_md} />
                    {s.licensed_by_md && <p className="text-sm text-muted">Why this is allowed: {s.licensed_by_md}</p>}
                  </>
                )}
              </li>
            ))}
          </ol>
          {step.worked.final_answer_md !== null && (
            <p>
              <span className="font-medium">Answer:</span> {step.worked.final_answer_md}
            </p>
          )}
        </div>
      )}
      {stepping && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            act({ type: 'ladder_step', text });
            setText('');
          }}
        >
          <Textarea aria-label="Your guess at the next step" rows={2} placeholder="What would you do next? A guess is fine." value={text} onChange={(e) => setText(e.target.value)} />
          <Button type="submit" variant="primary" disabled={busy} data-testid="next-step">
            Show the next step
          </Button>
        </form>
      )}
      {step.erroneous && <ErroneousExample view={step.erroneous} act={act} busy={busy} current={step.current} />}
      {step.results.map((r) =>
        r.skipped ? (
          <Notice key={r.no} title={`Problem ${r.no}: skipped`}>
            Not counted. It was {r.answer}.
          </Notice>
        ) : (
          <Notice key={r.no} tone={r.correct ? 'ok' : 'warn'} title={`Problem ${r.no}: ${r.correct ? 'right' : 'not quite'}`}>
            You answered {r.given}.{r.correct ? '' : ` The answer is ${r.answer}.`}
            {r.stepNote && <StepNote note={r.stepNote} marks={r.steps ?? []} />}
          </Notice>
        ),
      )}
      {step.current && step.problem?.music && (
        <div className="space-y-3">
          <p className="font-medium">Problem {step.problem.no}</p>
          <SafeMarkdown source={step.problem.stem} />
          <MusicAnswer
            key={step.problem.no}
            music={step.problem.music}
            busy={busy}
            submitLabel="Check my answer"
            submitTestId="ladder-answer"
            onAnswer={(answer) => act({ type: 'ladder_answer', text: answer })}
            onSkip={() => act({ type: 'ladder_answer', text: '', skipped: true })}
          />
        </div>
      )}
      {step.current && step.problem && !step.problem.music && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!text.trim()) return;
            act({ type: 'ladder_answer', text, ...(step.problem?.steps ? { steps: stepEntries(stepValues) } : {}) });
            setText('');
            setStepValues({});
          }}
        >
          <p className="font-medium">Problem {step.problem.no}</p>
          <SafeMarkdown source={step.problem.stem} />
          {step.problem.steps && <StepFields key={step.problem.no} steps={step.problem.steps} values={stepValues} onChange={setStepValues} disabled={busy} />}
          <Input aria-label="Your answer" inputMode="decimal" className="max-w-xs" value={text} onChange={(e) => setText(e.target.value)} />
          <Button type="submit" variant="primary" disabled={busy || !text.trim()} data-testid="ladder-answer">
            Check my answer
          </Button>
        </form>
      )}
      {step.mixed && <MixedSet view={step.mixed} act={act} busy={busy} current={step.current} />}
      {step.current && step.canContinue && <Continue act={act} busy={busy} />}
    </div>
  );
}

function VerifyStep({ step, act, busy }: StepProps<'verify'>) {
  const remote = useIsRemote();
  const [value, setValue] = useState<ExerciseResponse>(() => emptyResponse(step.exercise));
  const given = step.response && 'text' in step.response ? [step.response.text, 'final' in step.response && step.response.final ? `Final answer: ${step.response.final}` : ''].filter(Boolean).join('\n') : '';
  const music = step.exercise.music;
  const audio = step.exercise.audio;
  const media = step.exercise.media;
  const stroke = step.exercise.stroke;
  const skipped = !!step.response && 'skipped' in step.response && step.response.skipped === true;
  return (
    <div className="space-y-3" data-testid="verify">
      <Badge>From memory</Badge>
      <Question exercise={step.exercise} />
      {step.phase === 'answer' && step.current && step.exercise.code && (
        <>
          {/* On a paired device there is no code runner: the question is left for the computer, and says so itself. */}
          {!remote && <p className="text-sm text-muted">No hints on this one. Run your code as often as you like. When you submit, every test is run once, and that run is what counts.</p>}
          <CodeAnswer exercise={step.exercise} mode="verify" busy={busy} onSubmit={(response) => act({ type: 'answer', response })}>
            <Button variant="ghost" onClick={() => act({ type: 'answer', response: { type: step.exercise.type === 'sql' ? 'sql' : 'code', code: '', run: null } })} disabled={busy} data-testid="dont-know">
              I don’t know
            </Button>
          </CodeAnswer>
        </>
      )}
      {step.phase === 'answer' && step.current && music && (
        <>
          <p className="text-sm text-muted">No hints on this one. It checks what you can recall, and the answer comes after you give yours.</p>
          <MusicAnswer
            music={music}
            busy={busy}
            submitLabel="Submit my answer"
            submitTestId="submit-verify"
            onAnswer={(text, plays) => act({ type: 'answer', response: musicResponse(step.exercise, text, plays) })}
            onSkip={(plays) => act({ type: 'answer', response: { type: 'ear_training', text: '', skipped: true, plays } })}
            onDontKnow={() => act({ type: 'answer', response: emptyResponse(step.exercise) })}
          />
        </>
      )}
      {step.alternative && !stroke && <p className="text-sm text-muted">This question stands in for the one that needed sound.</p>}
      {step.phase === 'answer' && step.current && audio && (
        <>
          <p className="text-sm text-muted">No hints on this one. Take as many tries as you like before you submit; what you submit is what counts.</p>
          <AudioAnswer exercise={step.exercise} mode="verify" busy={busy} onSubmit={(response) => act({ type: 'answer', response })} onAlternative={audio.has_alternative ? () => act({ type: 'alternative' }) : undefined} />
        </>
      )}
      {step.phase === 'answer' && step.current && media && (
        <>
          <p className="text-sm text-muted">No hints on this one. It checks what you can do from memory, and the answer comes after you give yours.</p>
          <MediaAnswer
            exercise={step.exercise}
            media={media}
            mode="verify"
            busy={busy}
            onSubmit={(response) => act({ type: 'answer', response })}
            onDontKnow={() => act({ type: 'answer', response: media.kind === 'draw' ? { type: 'draw_canvas', strokes: [] } : { type: 'upload_critique', image_id: null } })}
          />
        </>
      )}
      {step.phase === 'answer' && step.current && stroke && (
        <>
          <p className="text-sm text-muted">No hints on this one, and nothing is shown while you write. It checks what you can write from memory; how it went comes after you hand it in.</p>
          <StrokeAnswer
            // Remade when the learner asks to choose the strokes instead: the squares give way to the list.
            key={stroke.choosing ? 'choose' : 'draw'}
            stroke={stroke}
            mode="verify"
            busy={busy}
            onSubmit={(response) => act({ type: 'answer', response })}
            onDontKnow={() => act({ type: 'answer', response: { type: 'handwriting_stroke', characters: [] } })}
            onAlternative={() => act({ type: 'alternative' })}
          />
        </>
      )}
      {step.phase === 'answer' && step.current && !step.exercise.code && !music && !audio && !media && !stroke && (
        <>
          <p className="text-sm text-muted">No hints on this one. It checks what you can recall, and the explanation comes after you answer.</p>
          <ExerciseInput exercise={step.exercise} value={value} onChange={setValue} disabled={busy} />
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => act({ type: 'answer', response: value })} disabled={busy || !hasAnswer(value)} data-testid="submit-verify">
              Submit my answer
            </Button>
            <Button variant="ghost" onClick={() => act({ type: 'answer', response: emptyResponse(step.exercise) })} disabled={busy} data-testid="dont-know">
              I don’t know
            </Button>
          </div>
        </>
      )}
      {step.phase !== 'answer' && media && isMediaResponse(step.response) && (
        <YourWords label="Your answer">
          <MediaGiven media={media} response={step.response} reveal={step.media_reveal} />
        </YourWords>
      )}
      {step.phase !== 'answer' && stroke && isStrokeResponse(step.response) && (
        <YourWords label="Your answer">
          <StrokeGiven response={step.response} reveal={step.stroke_reveal} />
        </YourWords>
      )}
      {step.phase !== 'answer' && !(media && isMediaResponse(step.response)) && !(stroke && isStrokeResponse(step.response)) && (leftForComputer(step.response) ? <YourWords label="Your answer">Left for the computer.</YourWords> : isCodeResponse(step.response) ? <YourWords label="Your answer"><CodeGiven response={step.response} /></YourWords> : <YourWords label="Your answer">{skipped ? 'Skipped.' : (audio ? audioGiven(step.response) : null) || given || 'I don’t know.'}</YourWords>)}
      {step.phase === 'confidence' && step.current && (
        // Nothing here may hint at right or wrong: the pick comes before any feedback.
        <div className="space-y-2" data-testid="confidence-row">
          <p className="font-semibold">Before you see how it went: how sure are you?</p>
          <div className="flex flex-wrap gap-2">
            {CONFIDENCE.map(([v, label]) => (
              <Button key={v} onClick={() => act({ type: 'confidence', value: v })} disabled={busy}>
                {label}
              </Button>
            ))}
            <Button variant="ghost" onClick={() => act({ type: 'confidence', value: null })} disabled={busy}>
              Skip
            </Button>
          </div>
        </div>
      )}
      {step.phase === 'grading' &&
        (busy ? (
          <Notice>Grading your answer…</Notice>
        ) : (
          // Reached when grading failed, or when the page was reopened before a grade arrived.
          <Notice tone="warn" title="Not graded yet">
            <p>{step.gradingError ?? 'Your answer is saved, but its grade hasn’t arrived.'}</p>
            {step.current && (
              <Button size="sm" className="mt-2" onClick={() => act({ type: 'regrade' })} data-testid="regrade">
                Grade my answer
              </Button>
            )}
          </Notice>
        ))}
      {step.result && (
        <div className="space-y-3" data-testid="verify-result">
          <Notice tone={GRADE[step.result.grade].tone} title={skipped ? 'Skipped' : leftForComputer(step.response) ? 'Left for the computer' : GRADE[step.result.grade].label}>
            <p>{step.result.ungradableReason ?? step.result.feedbackLine}</p>
            {step.result.criteria.length > 0 && (
              <ul className="mt-2 space-y-1 text-sm">
                {step.result.criteria.map((c) => (
                  <li key={c.criterion}>
                    {c.status === 'met' ? 'Present: ' : c.status === 'partly' ? 'Partly: ' : 'Missing: '}
                    {c.criterion}
                  </li>
                ))}
              </ul>
            )}
          </Notice>
          {/* A code answer: what each test found, shown only now that it has been graded. */}
          {step.exercise.code && isCodeResponse(step.response) && step.response.run && step.result.grade !== 'ungradable' && <RunReport code={step.exercise.code} run={step.response.run} title="What each test found" summary={false} />}
          <ListenFor lines={step.audio_detail} />
          {(step.canRetry || (step.current && audio?.has_alternative && step.result.grade === 'ungradable')) && (
            <div className="flex flex-wrap gap-2">
              {step.canRetry && (
                <Button onClick={() => act({ type: 'retry' })} disabled={busy} data-testid="retry-code">
                  Try again
                </Button>
              )}
              {/* A sound question that could not be measured: the question that stands in for it is offered too. */}
              {step.current && audio?.has_alternative && step.result.grade === 'ungradable' && (
                <Button onClick={() => act({ type: 'alternative' })} disabled={busy} data-testid="use-alternative">
                  Do the other question instead
                </Button>
              )}
            </div>
          )}
          {step.answer_md !== null && !(stroke && !step.explanation_md) && (
            <Notice tone="accent" title={stroke ? 'About this' : music ? 'The answer' : 'A full answer'}>
              {stroke ? null : step.exercise.code ? <CodeSolution markdown={step.answer_md} /> : <SafeMarkdown source={step.answer_md} />}
              {step.explanation_md && <SafeMarkdown source={step.explanation_md} />}
            </Notice>
          )}
          <WhatWasPlayed view={step.music_reveal} />
        </div>
      )}
      {step.current && step.phase === 'graded' && <Continue act={act} busy={busy} />}
    </div>
  );
}

export function StepBody(props: { step: StepView; act: Act; busy: boolean }) {
  const { step, act, busy } = props;
  switch (step.type) {
    case 'read':
      return <ReadStep step={step} act={act} busy={busy} />;
    case 'predict':
      return <PredictStep step={step} act={act} busy={busy} />;
    case 'explain':
      return <ExplainStep step={step} act={act} busy={busy} />;
    case 'self_explain':
      return <WriteThenSee prompt={<SafeMarkdown source={step.prompt_md} />} text={step.text} reveal={step.model_answer_md} revealLabel="One way to put it" current={step.current} act={act} busy={busy} />;
    case 'analogy':
      return (
        <WriteThenSee
          prompt={
            <div className="space-y-3">
              <SafeMarkdown source={step.content_md} />
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-2xl bg-sunken p-4">
                  <SafeMarkdown source={step.case_a_md} />
                </div>
                <div className="rounded-2xl bg-sunken p-4">
                  <SafeMarkdown source={step.case_b_md} />
                </div>
              </div>
              <SafeMarkdown source={step.correspondence_prompt_md} />
            </div>
          }
          text={step.text}
          reveal={step.principle_md}
          revealLabel="What they share"
          current={step.current}
          act={act}
          busy={busy}
        />
      );
    case 'widget':
      return <WidgetStep step={step} act={act} busy={busy} />;
    case 'exercise':
      // Keyed by the exercise: when a sound question's stand-in takes its place, the form starts afresh.
      return <ExerciseStep key={step.exercise.id} step={step} act={act} busy={busy} />;
    case 'ladder':
      return <LadderStep step={step} act={act} busy={busy} />;
    case 'verify':
      return <VerifyStep key={step.exercise.id} step={step} act={act} busy={busy} />;
  }
}

export const STEP_ICON: Record<StepView['type'], LucideIcon> = {
  read: BookOpen,
  predict: Target,
  explain: Lightbulb,
  self_explain: MessageSquareText,
  analogy: Scale,
  widget: SlidersHorizontal,
  exercise: PencilLine,
  ladder: Dumbbell,
  verify: Brain,
};

export const STEP_LABEL: Record<StepView['type'], string> = {
  read: '',
  predict: 'Your turn first',
  explain: 'How it works',
  self_explain: 'In your own words',
  analogy: 'A comparison',
  widget: 'Try it yourself',
  exercise: 'Practice',
  ladder: 'Practice, step by step',
  verify: 'Check',
};

export function LessonPage() {
  const { lessonId = '' } = useParams();
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ['lesson', lessonId], queryFn: () => api.lesson(lessonId) });
  const store = (dto: LessonPlayDto) => {
    qc.setQueryData(['lesson', lessonId], dto);
    void qc.invalidateQueries({ queryKey: ['skill', dto.skillId] });
    // An answer can open the tutor's help on the step it was given on (a first guess, a widget's prediction),
    // so the tutor panel asks again what it may say instead of keeping what it was told when the step began.
    void qc.invalidateQueries({ queryKey: ['tutor', lessonId] });
  };
  const start = useMutation({ mutationFn: () => api.startLesson(lessonId), onSuccess: store });
  const action = useMutation({ mutationFn: (a: LessonAction) => api.actLesson(lessonId, a), onSuccess: store });
  const [tutorOpen, setTutorOpen] = useState(false);
  const currentRef = useRef<HTMLLIElement>(null);
  const currentId = query.data?.view?.steps.find((s) => s.current)?.id;
  // Each new step is brought into view and announced, so the page never jumps ahead silently.
  useEffect(() => {
    currentRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [currentId]);

  if (query.isLoading) return <p className="text-muted">Loading…</p>;
  if (query.isError || !query.data) {
    return (
      <div className="space-y-3">
        <Notice tone="danger">{(query.error as Error | null)?.message ?? 'That lesson could not be loaded.'}</Notice>
        <Link to="/skills" className="text-accent underline">
          Back to skills
        </Link>
      </div>
    );
  }
  const lesson = query.data;
  const view = lesson.view;
  // A "from memory" question is answered with the earlier steps out of sight. They return once the answer is in.
  const now = view?.steps.find((s) => s.current);
  const recalling = now?.type === 'verify' && now.phase === 'answer';
  const shown = view ? (recalling ? view.steps.filter((s) => s.current) : view.steps) : [];

  return (
    // With the tutor open on a wide window, the lesson moves aside so the panel covers none of it.
    // The space at the bottom lets the last thing on the page scroll clear of the tutor button.
    <div className={`mx-auto max-w-3xl space-y-6 ${view && !view.completed ? 'pb-20' : ''} ${tutorOpen ? 'lg:mx-0 lg:mr-[27.5rem] lg:max-w-none' : ''}`}>
      <header className="space-y-3">
        <Link to={`/skills/${lesson.skillId}`} className="inline-flex items-center gap-1.5 text-sm font-semibold text-muted hover:text-fg">
          <ArrowLeft className="size-4" aria-hidden /> {lesson.skillTitle}
        </Link>
        <h1 className="text-[1.9rem] leading-tight font-bold sm:text-[2.2rem]">{lesson.title}</h1>
      </header>
      {view && (
        // The progress line stays in sight while the lesson scrolls.
        <div className="sticky top-0 z-10 -mx-2 flex items-center gap-3 rounded-b-2xl bg-bg/85 px-2 py-2.5 backdrop-blur">
          <div
            className="h-2.5 flex-1 overflow-hidden rounded-full bg-sunken"
            role="progressbar"
            aria-valuenow={view.total ? Math.round((view.position / view.total) * 100) : 0}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Lesson progress"
          >
            <div className="h-full rounded-full bg-linear-to-r from-accent to-accent-2 transition-[width] duration-500 ease-out" style={{ width: `${view.total ? (view.position / view.total) * 100 : 0}%` }} />
          </div>
          <span className="text-sm font-semibold text-muted tabular-nums">{view.completed ? 'Finished' : `Step ${Math.min(view.position + 1, view.total)} of ${view.total}`}</span>
        </div>
      )}

      {!view && (
        <Card className="animate-rise">
          <div className="space-y-4">
            {lesson.status === 'ready' && lesson.waitsFor ? (
              // Something a quick check found missing comes first. Said here, not only when Start is pressed.
              <>
                <Notice tone="accent" title="This lesson waits for something else first">
                  <p data-testid="lesson-waits">{lesson.waitsFor}</p>
                </Notice>
                <ButtonLink to={`/skills/${lesson.skillId}`} variant="primary">
                  Open the course page <ArrowRight className="size-5" aria-hidden />
                </ButtonLink>
              </>
            ) : lesson.status === 'ready' ? (
              <>
                <p className="text-[17px]">
                  About {Math.round(lesson.estMinutes ?? 20)} minutes. Each idea starts with a question for you. A guess is all it takes, and “I have no idea” is a fine answer.
                </p>
                <Button variant="primary" size="lg" onClick={() => start.mutate()} disabled={start.isPending} data-testid="start-lesson">
                  {start.isPending ? 'Starting…' : 'Start the lesson'} <ArrowRight className="size-5" aria-hidden />
                </Button>
              </>
            ) : (
              <p>This lesson isn’t ready yet. It is written and checked from the skill’s page.</p>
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
        <ol className="space-y-5" data-testid="lesson-steps">
          {shown.map((step, i) => {
            const Icon = STEP_ICON[step.type];
            const label = [shown[i - 1]?.nodeKey !== step.nodeKey ? step.nodeTitle : '', STEP_LABEL[step.type]].filter(Boolean).join(' · ');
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
                  <StepBody step={step} act={(a) => action.mutate(a)} busy={action.isPending} />
                </Card>
              </li>
            );
          })}
        </ol>
      )}
      <div aria-live="polite">{action.isError && <Notice tone="danger">{(action.error as Error).message}</Notice>}</div>
      {view && (
        // About the step in front of the learner, or the lesson as a whole once it is finished.
        <ReportProblem
          key={`report-${currentId ?? 'lesson'}`}
          subject={currentId ? 'this step' : 'this lesson'}
          send={(input) => api.reportLesson(lessonId, { ...input, stepId: currentId ?? null })}
          sentNote="The lesson is being written again with what you said, and checked like any other. You can follow it, or take the report back, under Settings → Reports."
        />
      )}
      {view && !view.completed && <TutorPanel lessonId={lessonId} stepId={currentId} open={tutorOpen} onOpenChange={setTutorOpen} onLessonChanged={() => void qc.invalidateQueries({ queryKey: ['lesson', lessonId] })} />}

      {view?.completed && (
        <Card className="animate-pop">
          <div className="space-y-4" data-testid="lesson-done">
            <Notice tone="ok" title="Lesson finished">
              Your answers to the “from memory” questions are on record, and each idea is booked for a short review. The first ones come due within three days; you’ll find them on Today.
            </Notice>
            {/* A quick check before the next unit, when one is waiting. */}
            <UnitCheckAfterLesson skillId={lesson.skillId} />
            <div className="flex flex-wrap gap-3">
              <ButtonLink to="/" variant="primary">
                Back to Today
              </ButtonLink>
              <ButtonLink to={`/skills/${lesson.skillId}`}>Back to the course</ButtonLink>
            </div>
          </div>
        </Card>
      )}
    </div>
  );
}
