// What the app draws inside the tutor's conversation when the tutor asks for it: a widget from the
// catalog, a piece of notation to play, a phrase to hear, code to try, a review question the learner
// asked for, the "how sure" picker, and a snippet run in the sandbox. Each is drawn by the app's own components from data the
// server has checked; nothing here renders markup a model wrote.
import { useMutation, useQuery } from '@tanstack/react-query';
import { CheckCircle2, Clock, Loader2, Play, RotateCcw, Trash2, Volume2, XCircle } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { TutorAskDto, TutorCardDto, TutorNoteDto, TutorThreadDto } from '@pace/core';
import { pickVoice, REMOTE_VOICE_LABEL } from '@pace/core/audio';
import { DEFAULT_LIMITS, type RunPlan, type RunResult } from '@pace/core/code';
import type { WidgetInput } from '@pace/core/widgets';
import { api, onProfileSwitch } from '../api';
import { deviceKey, languageName } from '../audio/device';
import { listVoices, speak, stopSpeaking } from '../audio/io';
import { CodeEditor } from '../code/CodeExercise';
import { Notation } from '../music/Notation';
import { SafeMarkdown } from '../render/Safe';
import { Button } from '../ui';
import { WidgetView } from '../widgets/Widget';

type WidgetCard = Extract<TutorCardDto, { kind: 'widget' }>;
type RunReport = { status: string; stdout: string; stderr: string };
/**
 * A run as it is reported: what was printed, and what went wrong. An error the program raised comes
 * back from the sandbox with its one check, not in the error stream, so it is added here; otherwise
 * a program that stopped on an error would read as one that ran and printed nothing.
 */
const reportOf = (result: RunResult): RunReport => {
  const raised = result.tests.find((t) => t.reason === 'error')?.message?.trim() ?? '';
  return { status: result.status, stdout: result.stdout.slice(0, 4000), stderr: [result.stderr.trim(), raised].filter(Boolean).join(String.fromCharCode(10)).slice(0, 2000) };
};
const FILE: Record<Extract<TutorAskDto, { kind: 'code' }>['language'], string> = { python: 'snippet.py', javascript: 'snippet.js', typescript: 'snippet.ts' };
type ReviewItemCard = Extract<TutorCardDto, { kind: 'review_item' }>;

/** The four bands, in the words the lesson and the review use. */
const CONFIDENCE: [number, string][] = [
  [90, 'Certain'],
  [70, 'Pretty sure'],
  [50, 'Half unsure'],
  [25, 'Just guessing'],
];

/**
 * A widget the tutor showed. The question comes first: nothing of the widget is sent to this
 * window until it has been answered. What the learner does inside it goes to the server, which
 * decides what may be shown next, exactly as in a lesson.
 */
function TutorWidget({ card, disabled, onChanged }: { card: WidgetCard; disabled: boolean; onChanged: () => void }) {
  const [now, setNow] = useState(card);
  const [guess, setGuess] = useState('');
  useEffect(() => setNow(card), [card]);
  const send = useMutation({
    mutationFn: (body: { prediction: string } | { input: WidgetInput }) => api.tutorWidget(card.id, body),
    onSuccess: (next) => {
      if (next.kind === 'widget') setNow(next);
      onChanged();
    },
  });
  const predict = (e: FormEvent) => {
    e.preventDefault();
    send.mutate({ prediction: guess.trim() });
  };
  return (
    <div className="space-y-3" data-testid="tutor-widget">
      {now.view === null ? (
        <form onSubmit={predict} className="space-y-2 rounded-2xl border border-line bg-panel p-3">
          <p className="text-xs font-bold tracking-wider text-accent uppercase">Your guess first</p>
          <div className="text-[15px]">
            <SafeMarkdown source={now.prediction_gate} />
          </div>
          <textarea
            aria-label="Your guess"
            rows={2}
            value={guess}
            maxLength={600}
            onChange={(e) => setGuess(e.target.value)}
            className="w-full resize-none rounded-xl border border-line bg-panel px-3 py-2 text-[15px] placeholder:text-muted/80 focus:border-accent focus:ring-4 focus:ring-accent/15 focus:outline-none"
            placeholder="A guess is enough."
            data-testid="tutor-widget-guess"
          />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" variant="primary" disabled={disabled || send.isPending || !guess.trim()} data-testid="tutor-widget-commit">
              Lock in my guess
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={disabled || send.isPending} onClick={() => send.mutate({ prediction: '' })} data-testid="tutor-widget-no-idea">
              No idea yet
            </Button>
          </div>
        </form>
      ) : (
        <>
          <p className="rounded-xl bg-sunken px-3 py-2 text-sm">
            <span className="font-semibold text-muted">Your guess: </span>
            {now.prediction?.trim() ? now.prediction : 'No idea yet. That’s a fine place to start.'}
          </p>
          <WidgetView view={now.view} textAlternative={now.text_alternative ?? ''} disabled={disabled || send.isPending} onInput={(input) => send.mutate({ input })} />
          {now.explain_prompt && (
            <div className="space-y-1 rounded-2xl bg-accent-soft px-3 py-2 text-sm" data-testid="tutor-widget-after">
              <SafeMarkdown source={now.explain_prompt} />
              {now.retrieval_prompts.length > 0 && (
                <>
                  <p className="pt-1 font-semibold">Then, with it out of sight, tell the tutor:</p>
                  <ul className="list-disc space-y-0.5 pl-5">
                    {now.retrieval_prompts.map((q, i) => (
                      <li key={i}>{q}</li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}
        </>
      )}
      {send.error && (
        <p role="alert" className="text-sm text-danger">
          {(send.error as Error).message}
        </p>
      )}
    </div>
  );
}

const ITEM_STATE: Record<ReviewItemCard['status'], { icon: typeof Clock; line: string; tone: string }> = {
  checking: { icon: Clock, line: 'Being checked independently. It joins your reviews only if it passes.', tone: 'text-muted' },
  scheduled: { icon: CheckCircle2, line: 'Checked, and in your reviews.', tone: 'text-ok' },
  rejected: { icon: XCircle, line: 'Not added: it did not pass its check.', tone: 'text-danger' },
  removed: { icon: XCircle, line: 'Removed.', tone: 'text-muted' },
};

/** A review question the learner asked for, and where it stands. */
export function ReviewItemLine({ item, onRemove, busy }: { item: ReviewItemCard; onRemove?: () => void; busy?: boolean }) {
  const state = ITEM_STATE[item.status];
  const Icon = state.icon;
  return (
    <div className="space-y-1 rounded-2xl border border-line bg-panel px-3 py-2.5" data-testid="tutor-review-item" data-status={item.status}>
      <p className="text-xs font-bold tracking-wider text-accent uppercase">Review question</p>
      <div className="text-[15px]">{item.prompt_md === null ? <span className="text-muted">Hidden while this question is open.</span> : <SafeMarkdown source={item.prompt_md} />}</div>
      <p className={`flex items-start gap-1.5 text-sm ${state.tone}`}>
        <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span>
          {state.line}
          {item.status === 'rejected' && item.reason ? ` ${item.reason}` : ''}
        </span>
      </p>
      {onRemove && item.status !== 'removed' && (
        <Button size="sm" variant="ghost" onClick={onRemove} disabled={busy} data-testid="tutor-review-item-remove">
          <Trash2 className="size-4" aria-hidden /> Remove
        </Button>
      )}
    </div>
  );
}

type SpeechCard = Extract<TutorCardDto, { kind: 'speech' }>;
type SandboxCard = Extract<TutorCardDto, { kind: 'sandbox' }>;

/**
 * A word or phrase the tutor wants heard. The words are always shown. A voice on this device says
 * them when the learner asks; an online voice is used only where the learner has turned that on.
 */
function TutorSpeech({ card }: { card: SpeechCard }) {
  const voices = useQuery({ queryKey: ['voices'], queryFn: listVoices, staleTime: 60_000 });
  // Only what the learner agreed to on this device is read. Nothing is detected or stored from here.
  const stored = useQuery({ queryKey: ['device', 'stored'], queryFn: () => api.device(deviceKey()).catch(() => ({ record: null })), staleTime: 0 });
  const choice = pickVoice(voices.data ?? [], card.language, stored.data?.record?.consents.remote_voices ?? false);
  const picked = choice.voice;
  const [speaking, setSpeaking] = useState(false);
  const [plays, setPlays] = useState(0);
  useEffect(() => () => stopSpeaking(), []);
  const play = async () => {
    if (!picked) return;
    setSpeaking(true);
    setPlays((n) => n + 1);
    await speak(card.text, picked, card.rate);
    setSpeaking(false);
  };
  const language = languageName(card.language);
  return (
    <div className="space-y-2 rounded-2xl border border-line bg-panel px-3 py-2.5" data-testid="tutor-speech">
      <p className="text-xs font-bold tracking-wider text-accent uppercase">Listen</p>
      <p lang={card.language} className="text-[15px] font-semibold break-words" data-testid="tutor-speech-text">
        {card.text}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" onClick={() => void play()} disabled={speaking || !picked} aria-pressed={speaking} data-testid="tutor-speech-play">
          <Volume2 className="size-4" aria-hidden /> {plays === 0 ? 'Play' : 'Play again'}
        </Button>
        <span role="status" aria-live="polite" className="text-sm text-muted" data-testid="tutor-speech-state">
          {speaking ? 'Speaking…' : ''}
        </span>
      </div>
      <p className="text-sm text-muted" data-testid="tutor-speech-voice">
        {picked
          ? picked.localService
            ? `Voice: ${picked.name}, on this computer. Nothing is sent anywhere.`
            : `Voice: ${picked.name}. ${REMOTE_VOICE_LABEL.replace('It is off unless you turn it on.', 'You turned this on for this device.')}`
          : voices.isLoading || stored.isLoading
            ? 'Looking for a voice…'
            : choice.remote.length > 0
              ? `This device has no ${language} voice of its own, so this can only be read here. An online voice exists; it stays off unless you turn it on under Sound.`
              : `This device has no ${language} voice, so this can only be read here.`}
      </p>
    </div>
  );
}

const SANDBOX_LANGUAGE: Record<SandboxCard['language'], string> = { python: 'Python', javascript: 'JavaScript', typescript: 'TypeScript' };
/** The most a learner's changed code may be before it is run. */
const SANDBOX_MAX_CHARS = 8000;

/** What a try-out run came to, in words. Nothing is compared with anything: there is no right output here. */
const sandboxLine = (run: RunReport): string =>
  run.status === 'ok'
    ? run.stderr.trim()
      ? 'It stopped on an error.'
      : run.stdout.trim()
        ? 'It ran.'
        : 'It ran and printed nothing.'
    : run.status === 'timeout'
      ? 'It ran for too long and was stopped.'
      : run.status === 'memory'
        ? 'It asked for too much memory and was stopped.'
        : 'The code runner did not start, so nothing was run. Try again.';

/**
 * Code the tutor set out for the learner to change and run. It runs in this window's sandbox frame,
 * the only place the app runs code. Nothing is graded or stored, and nothing goes back to the tutor:
 * the learner says what they found.
 */
function TutorSandbox({ card }: { card: SandboxCard }) {
  const [text, setText] = useState(card.code);
  const [running, setRunning] = useState(false);
  const [run, setRun] = useState<RunReport | null>(null);
  const hintId = useId();
  const name = SANDBOX_LANGUAGE[card.language];
  const go = async () => {
    setRunning(true);
    const plan: RunPlan = { language: card.language, fileName: FILE[card.language], tests: [{ id: 'out', kind: 'output', stdin: '', expect_stdout: '' }], limits: DEFAULT_LIMITS, sql: null };
    const report = await import('../code/sandbox')
      .then(({ runInSandbox }) => runInSandbox(plan, text))
      .then(reportOf)
      .catch((): RunReport => ({ status: 'unavailable', stdout: '', stderr: '' }));
    setRun(report);
    setRunning(false);
  };
  return (
    <div className="space-y-2 rounded-2xl border border-line bg-panel px-3 py-2.5" data-testid="tutor-sandbox">
      <p className="text-xs font-bold tracking-wider text-accent uppercase">Try it</p>
      <div className="text-[15px]">
        <SafeMarkdown source={card.instructions_md} />
      </div>
      <CodeEditor language={card.language} value={text} onChange={(value) => setText(value.slice(0, SANDBOX_MAX_CHARS))} label={`${name} code to try`} describedBy={hintId} disabled={running} />
      <p id={hintId} className="text-xs text-muted">
        Tab indents. To leave the editor with the keyboard, press Esc and then Tab. Nothing here is graded or kept, and the tutor does not see what you run: tell it what you found.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="primary" onClick={() => void go()} disabled={running || !text.trim()} data-testid="tutor-sandbox-run">
          <Play className="size-4" aria-hidden /> Run
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => {
            setText(card.code);
            setRun(null);
          }}
          disabled={running || text === card.code}
          data-testid="tutor-sandbox-reset"
        >
          <RotateCcw className="size-4" aria-hidden /> Start again
        </Button>
      </div>
      <div aria-live="polite" className="space-y-1.5">
        {running && (
          <p className="flex items-center gap-2 text-sm" data-testid="tutor-sandbox-running">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Running in this window… The first run of a language takes a few seconds to start.
          </p>
        )}
        {run && !running && (
          <div className="space-y-1.5" data-testid="tutor-sandbox-result">
            <p className="text-sm font-semibold">{sandboxLine(run)}</p>
            {run.stdout.trim() && (
              <pre className="max-h-40 overflow-auto rounded-xl bg-sunken px-3 py-2 text-xs" data-testid="tutor-sandbox-stdout">
                <code>{run.stdout}</code>
              </pre>
            )}
            {run.stderr.trim() && (
              <>
                <p className="text-sm text-muted">The error, in the language’s own words:</p>
                <pre className="max-h-40 overflow-auto rounded-xl bg-sunken px-3 py-2 text-xs" data-testid="tutor-sandbox-stderr">
                  <code>{run.stderr}</code>
                </pre>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** Everything the app drew for one turn, in order. */
export function TutorCards({ cards, disabled, onChanged }: { cards: TutorCardDto[]; disabled: boolean; onChanged: () => void }) {
  if (cards.length === 0) return null;
  return (
    <div className="space-y-2">
      {cards.map((card) =>
        card.kind === 'widget' ? (
          <TutorWidget key={card.id} card={card} disabled={disabled} onChanged={onChanged} />
        ) : card.kind === 'notation' ? (
          <div key={card.id} data-testid="tutor-notation">
            <Notation view={card.view} caption={card.caption} />
          </div>
        ) : card.kind === 'speech' ? (
          <TutorSpeech key={card.id} card={card} />
        ) : card.kind === 'sandbox' ? (
          <TutorSandbox key={card.id} card={card} />
        ) : (
          <ReviewItemLine key={card.id} item={card} />
        ),
      )}
    </div>
  );
}

/** The app's "how sure are you?" picker, where the composer would be. The tutor says nothing about the answer until one is picked. */
export function ConfidenceAsk({ onPick, busy }: { onPick: (value: number | null, label: string) => void; busy: boolean }) {
  return (
    <div className="space-y-2" data-testid="tutor-confidence" role="group" aria-label="How sure are you?">
      <p className="text-sm font-semibold">Before the tutor says anything about your answer: how sure are you?</p>
      <div className="flex flex-wrap gap-1.5">
        {CONFIDENCE.map(([value, label]) => (
          <Button key={value} size="sm" onClick={() => onPick(value, label)} disabled={busy} data-testid={`tutor-confidence-${value}`}>
            {label}
          </Button>
        ))}
        <Button size="sm" variant="ghost" onClick={() => onPick(null, 'Skipped.')} disabled={busy} data-testid="tutor-confidence-skip">
          Skip
        </Button>
      </div>
    </div>
  );
}

/**
 * Runs under way, by the id of the question that asked for them. The panel can be closed and opened
 * again while a snippet runs; the reopened panel waits for the same run instead of starting another.
 */
const runs = new Map<string, Promise<RunReport>>();
// They belong to the profile that was open. Another profile in this window starts with none.
onProfileSwitch(() => runs.clear());

/**
 * A snippet the tutor wants run. It runs in this window's sandbox frame, the only place the app
 * runs code, and what it printed goes back to the tutor. If the sandbox does not start, that is
 * what goes back, and the tutor is told it knows nothing about the code.
 */
export function CodeAsk({ ask, onDone }: { ask: Extract<TutorAskDto, { kind: 'code' }>; onDone: (run: RunReport) => void }) {
  // The newest `onDone`, so a run started by an earlier mount reports through the panel as it is now.
  const done = useRef(onDone);
  done.current = onDone;
  const { id, language, code } = ask;
  useEffect(() => {
    let run = runs.get(id);
    if (!run) {
      const plan: RunPlan = { language, fileName: FILE[language], tests: [{ id: 'out', kind: 'output', stdin: '', expect_stdout: '' }], limits: DEFAULT_LIMITS, sql: null };
      run = import('../code/sandbox')
        .then(({ runInSandbox }) => runInSandbox(plan, code))
        .then(reportOf)
        .catch((): RunReport => ({ status: 'unavailable', stdout: '', stderr: '' }));
      runs.set(id, run);
    }
    let mounted = true;
    void run.then((report) => {
      // Reported once, by whichever mount is on screen when the run ends.
      if (!mounted || runs.get(id) !== run) return;
      runs.delete(id);
      done.current(report);
    });
    return () => {
      mounted = false;
    };
  }, [id, language, code]);
  return (
    <div className="space-y-1.5" data-testid="tutor-code-run" role="status">
      <p className="flex items-center gap-2 text-sm font-semibold">
        <Loader2 className="size-4 animate-spin" aria-hidden /> Running the tutor’s {ask.language} snippet in this window…
      </p>
      <pre className="max-h-28 overflow-auto rounded-xl bg-sunken px-3 py-2 text-xs">
        <code>{ask.code}</code>
      </pre>
    </div>
  );
}

/** What the tutor keeps: its notes about the learner, and the review questions the learner asked for. Each can be deleted. */
export function TutorKept({ data, onChanged }: { data: TutorThreadDto; onChanged: () => void }) {
  const removeNote = useMutation({ mutationFn: (id: string) => api.removeTutorNote(id), onSuccess: onChanged });
  const removeItem = useMutation({ mutationFn: (id: string) => api.removeTutorReviewItem(id), onSuccess: onChanged });
  const error = (removeNote.error ?? removeItem.error) as Error | null;
  return (
    <div className="space-y-5" data-testid="tutor-kept">
      <section aria-labelledby="tutor-notes-heading" className="space-y-2">
        <h3 id="tutor-notes-heading" className="text-sm font-bold">
          Notes the tutor keeps
        </h3>
        <p className="text-sm text-muted">Short notes about how you like to learn, so the tutor does not start from nothing each time. At most 50 are kept. They stay on this computer, in this profile, and you can delete any of them.</p>
        {data.notes.length === 0 ? (
          <p className="text-sm text-muted" data-testid="tutor-notes-empty">
            Nothing yet.
          </p>
        ) : (
          <ul className="space-y-1.5">
            {data.notes.map((note: TutorNoteDto) => (
              <li key={note.id} className="flex items-start gap-2 rounded-2xl border border-line bg-panel px-3 py-2" data-testid="tutor-note">
                <div className="min-w-0 flex-1">
                  <p className="text-[15px] break-words">{note.text ?? <span className="text-muted">Hidden while this question is open.</span>}</p>
                  <p className="text-xs text-muted">
                    {note.skillTitle} · {new Date(note.createdAt).toLocaleDateString(undefined, { dateStyle: 'medium' })}
                  </p>
                </div>
                <button
                  className="flex size-9 shrink-0 items-center justify-center rounded-full text-muted hover:bg-sunken hover:text-fg disabled:opacity-40"
                  onClick={() => removeNote.mutate(note.id)}
                  disabled={removeNote.isPending}
                  aria-label="Delete this note"
                  data-testid="tutor-note-delete"
                >
                  <Trash2 className="size-4" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="tutor-items-heading" className="space-y-2">
        <h3 id="tutor-items-heading" className="text-sm font-bold">
          Review questions you asked for
        </h3>
        <p className="text-sm text-muted">Each one is checked independently before it can come up in your reviews. Removing one takes it out of your reviews.</p>
        {data.reviewItems.length === 0 ? (
          <p className="text-sm text-muted">Nothing yet. Ask the tutor to help you remember something specific.</p>
        ) : (
          <div className="space-y-1.5">
            {data.reviewItems.map((item) => (
              <ReviewItemLine key={item.id} item={item} onRemove={() => removeItem.mutate(item.id)} busy={removeItem.isPending} />
            ))}
          </div>
        )}
      </section>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error.message}
        </p>
      )}
    </div>
  );
}
