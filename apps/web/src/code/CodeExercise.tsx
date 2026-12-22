// A code exercise in the lesson player (spec/10 §10.5): an editor, a Run button, and the tests'
// results in plain words. The code is run in the sandbox frame, never on this page; this file only
// shows text and passes messages.
//
// Two buttons, in both kinds of step:
//   - "Run" tries the code against the tests the learner can see. Nothing is recorded.
//   - "Check my answer" (practice) or "Submit my answer" (a check from memory) runs every test,
//     hidden ones too, and sends the code with the sandbox's findings to the server, which grades
//     it from them.
import { CheckCircle2, CircleSlash, Play, XCircle } from 'lucide-react';
import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ExercisePublic, LessonResponse } from '@pace/core';
import { describeFailure, describeRun, describeTest, type RunResult, type RunTest, type TestResult } from '@pace/core/code';
import { api } from '../api';
import { useIsRemote } from '../remote';
import { Button, Notice } from '../ui';
import type { CodeEditorProps } from './CodeMirrorEditor';
import './code.css';
import { runInSandbox, warmSandbox } from './sandbox';

type CodeView = NonNullable<ExercisePublic['code']>;
type CodeResponse = Extract<LessonResponse, { type: 'code' | 'sql' }>;

const CodeMirrorEditor = lazy(() => import('./CodeMirrorEditor'));

const LANGUAGE_NAME: Record<CodeView['language'], string> = { python: 'Python', javascript: 'JavaScript', typescript: 'TypeScript', html: 'HTML and CSS', sql: 'SQL' };

export const isCodeResponse = (r: { type: string } | null | undefined): r is CodeResponse => r?.type === 'code' || r?.type === 'sql';

/** The editor, with a plain text box in its place until it has loaded (and if it cannot load). */
export function CodeEditor(props: CodeEditorProps) {
  const plain = (
    <textarea aria-label={props.label} aria-describedby={props.describedBy} data-testid="code-editor" spellCheck={false} autoCapitalize="off" autoCorrect="off" value={props.value} disabled={props.disabled} onChange={(e) => props.onChange(e.target.value)} />
  );
  return (
    <div className="code-editor">
      <Suspense fallback={plain}>
        <CodeMirrorEditor {...props} />
      </Suspense>
    </div>
  );
}

/** A live picture of an HTML answer, drawn in the sandbox. Scripts in it do not run. */
export function Preview({ html }: { html: string }) {
  const [origin, setOrigin] = useState<string | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let live = true;
    void api.session().then((s) => live && setOrigin(s.sandboxOrigin ?? null));
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    if (!origin || !loaded) return;
    // A short pause, so the picture follows typing without redrawing on every key.
    const timer = setTimeout(() => frame.current?.contentWindow?.postMessage({ type: 'preview', html: html.slice(0, 64_000) }, origin), 250);
    return () => clearTimeout(timer);
  }, [origin, loaded, html]);
  if (!origin) return null;
  return (
    <div>
      <p className="mb-1.5 text-sm font-semibold">Preview</p>
      <iframe
        ref={frame}
        title="Preview of your page"
        src={`${origin}/runner.html`}
        sandbox="allow-scripts allow-same-origin"
        referrerPolicy="no-referrer"
        onLoad={() => setLoaded(true)}
        className="h-56 w-full rounded-2xl border border-line bg-white"
        data-testid="code-preview"
      />
    </div>
  );
}

const visibleIds = (code: CodeView): string[] => code.tests.filter((t) => !t.hidden).map((t) => t.id);

/** What the exercise asks for: the tests the learner may see, in words, and how many more there are. */
export function CodeBrief({ code }: { code: CodeView }) {
  const shown = code.tests.filter((t) => !t.hidden);
  const hidden = code.tests.length - shown.length;
  const plan = new Map(code.plan.tests.map((t) => [t.id, t]));
  return (
    <div className="space-y-3">
      {code.plan.sql && (
        <div>
          <p className="mb-1.5 text-sm font-semibold">The tables</p>
          <pre className="code-block" data-testid="code-tables">
            {code.plan.sql.setup_sql}
          </pre>
        </div>
      )}
      <div>
        <p className="mb-1.5 text-sm font-semibold">Your code is checked against {code.tests.length === 1 ? 'this test' : 'these tests'}</p>
        <ul className="space-y-1.5 text-[15px]" data-testid="code-tests">
          {shown.map((t) => (
            <li key={t.id} className="rounded-xl bg-sunken px-3 py-2">
              <span className="font-medium">{t.name}</span>
              {plan.get(t.id) && plan.get(t.id)!.kind !== 'rows' && <span className="block break-words font-mono text-sm text-muted">{describeTest(plan.get(t.id)!)}</span>}
            </li>
          ))}
          {hidden > 0 && (
            <li className="px-3 text-sm text-muted">
              Plus {hidden} hidden {hidden === 1 ? 'test' : 'tests'}, run when your answer is checked.
            </li>
          )}
        </ul>
      </div>
    </div>
  );
}

function TestLine({ index, name, test, result, hidden, limits }: { index: number; name: string; test: RunTest | undefined; result: TestResult; hidden: boolean; limits: CodeView['plan']['limits'] }) {
  const state = result.passed ? 'Passed' : result.reason === 'not_run' ? 'Not run' : 'Failed';
  const Icon = result.passed ? CheckCircle2 : result.reason === 'not_run' ? CircleSlash : XCircle;
  // A hidden test says only how it went, so its input stays hidden.
  const why = result.passed ? '' : hidden && (result.reason === 'wrong' || result.reason === 'error') ? 'Your code did not give what this test expected.' : describeFailure(result, limits);
  return (
    <li className="flex gap-2.5 rounded-xl bg-panel px-3 py-2" data-testid="test-result" data-passed={result.passed}>
      <Icon className={`mt-0.5 size-5 shrink-0 ${result.passed ? 'text-ok' : result.reason === 'not_run' ? 'text-muted' : 'text-danger'}`} aria-hidden />
      <div className="min-w-0">
        <p>
          <span className="font-bold">{state}:</span> {hidden ? `Hidden test ${index}` : name}
        </p>
        {!hidden && test && test.kind !== 'rows' && <p className="break-words font-mono text-sm text-muted">{describeTest(test)}</p>}
        {why && <p className="break-words text-sm">{why}</p>}
      </div>
    </li>
  );
}

/** The outcome of a run, in plain words: one sentence, then each test, then anything the code printed. */
export function RunReport({ code, run, title, summary = true }: { code: CodeView; run: RunResult; title: string; /** False when the line above already says how the run went. */ summary?: boolean }) {
  const meta = new Map(code.tests.map((t) => [t.id, t]));
  const plan = new Map(code.plan.tests.map((t) => [t.id, t]));
  const dead = run.status === 'unavailable' || run.status === 'crashed';
  const all = run.tests.length > 0 && run.tests.every((t) => t.passed);
  let hiddenSeen = 0;
  return (
    <div className="space-y-2" data-testid="run-report" data-status={run.status}>
      {summary && (
        <Notice tone={dead ? 'warn' : all ? 'ok' : 'warn'} title={title}>
          <p data-testid="run-summary">{describeRun(run, code.plan.limits)}</p>
        </Notice>
      )}
      {!dead && run.tests.length > 0 && (
        <ul className="space-y-1.5 rounded-2xl bg-sunken p-2" aria-label={summary ? 'Test results' : title}>
          {run.tests.map((r) => {
            const m = meta.get(r.id);
            if (m?.hidden) hiddenSeen++;
            return <TestLine key={r.id} index={hiddenSeen} name={m?.name ?? r.id} test={plan.get(r.id)} result={r} hidden={!!m?.hidden} limits={code.plan.limits} />;
          })}
        </ul>
      )}
      {run.stdout && (
        <div>
          <p className="mb-1 text-sm font-semibold">What your code printed</p>
          <pre className="code-block max-h-60 overflow-y-auto" data-testid="run-stdout" tabIndex={0} aria-label="What your code printed">
            {run.stdout}
          </pre>
        </div>
      )}
      {run.stderr && (
        <div>
          <p className="mb-1 text-sm font-semibold">Error messages</p>
          <pre className="code-block max-h-40 overflow-y-auto" data-testid="run-stderr" tabIndex={0} aria-label="Error messages">
            {run.stderr}
          </pre>
        </div>
      )}
    </div>
  );
}

/** The reference solution, once the reveal policy allows it. It arrives as a fenced block; it is shown as text that wraps on a narrow screen. */
export function CodeSolution({ markdown }: { markdown: string }) {
  const lines = markdown.trim().split('\n');
  const fenced = lines.length >= 2 && /^`{3,}[a-z]*$/.test(lines[0]!) && /^`{3,}$/.test(lines.at(-1)!);
  const code = fenced ? lines.slice(1, -1).join('\n') : markdown;
  return (
    <pre className="code-block" data-testid="code-solution">
      {code}
    </pre>
  );
}

/** The code a learner gave, shown back as text. */
export function CodeGiven({ response }: { response: CodeResponse }) {
  return response.code.trim() ? (
    <pre className="code-block" data-testid="code-given">
      {response.code}
    </pre>
  ) : (
    <p>I don’t know.</p>
  );
}

interface AnswerProps {
  exercise: ExercisePublic;
  /** `practice`: every check is shown at once and may be repeated. `verify`: one submission, graded after the "how sure" pick. */
  mode: 'practice' | 'verify';
  busy: boolean;
  /** The learner's last code, when coming back to a step already tried. */
  initial?: string;
  onSubmit: (response: LessonResponse) => void;
  /** Extra buttons beside the main ones: hints, "Just tell me", "I don't know". */
  children?: ReactNode;
  /** On a paired device: this question has already been left for the computer in this sitting. */
  left?: boolean;
}

/**
 * A code question on a paired device (a phone, through the owner's remote address). Code is run in
 * a sandbox that exists only on the computer, so here the question is left for there. Leaving it is
 * not an answer: nothing is measured and nothing counts against the learner.
 */
function AtTheComputer({ exercise, busy, left, onLater }: { exercise: ExercisePublic; busy: boolean; left: boolean; onLater: () => void }) {
  return (
    <div className="space-y-3" data-testid="code-at-computer">
      <CodeBrief code={exercise.code!} />
      <Notice title="This one is done at the computer">
        <p>Writing and running code happens on the computer PACE runs on, not on this device. You can leave this question for there. Nothing here counts against you.</p>
      </Notice>
      {!left && (
        <Button variant="primary" onClick={onLater} disabled={busy} data-testid="code-later">
          Leave it for the computer
        </Button>
      )}
    </div>
  );
}

/** The editor and its buttons, or, on a paired device, the line that says code is done at the computer. */
export function CodeAnswer(props: AnswerProps) {
  const remote = useIsRemote();
  if (remote) {
    const type = props.exercise.type === 'sql' ? 'sql' : 'code';
    return <AtTheComputer exercise={props.exercise} busy={props.busy} left={props.left === true} onLater={() => props.onSubmit({ type, code: '', run: null, postponed: true })} />;
  }
  return <CodeEditorAnswer {...props} />;
}

/** The editor and its buttons. Everything works from the keyboard; what a run found is announced when it arrives. */
function CodeEditorAnswer({ exercise, mode, busy, initial, onSubmit, children }: AnswerProps) {
  const code = exercise.code!;
  const type = exercise.type === 'sql' ? 'sql' : 'code';
  const [text, setText] = useState(initial ?? code.starter_code);
  const [running, setRunning] = useState<null | 'run' | 'check'>(null);
  const [tried, setTried] = useState<RunResult | null>(null);
  const hintId = useId();
  const visible = useMemo(() => visibleIds(code), [code]);

  // Start the language while the learner reads, so the first run does not wait for it.
  useEffect(() => warmSandbox(code.language), [code.language]);

  const run = async (): Promise<void> => {
    setRunning('run');
    setTried(await runInSandbox(code.plan, text, visible));
    setRunning(null);
  };
  const check = async (): Promise<void> => {
    setRunning('check');
    setTried(null);
    const result = await runInSandbox(code.plan, text);
    setRunning(null);
    onSubmit({ type, code: text, run: result });
  };

  const off = busy || running !== null;
  return (
    <div className="space-y-3" data-testid="code-answer">
      <CodeBrief code={code} />
      <div>
        <p className="mb-1.5 text-sm font-semibold">Your {LANGUAGE_NAME[code.language]}</p>
        <CodeEditor language={code.language} value={text} onChange={setText} label={`Your ${LANGUAGE_NAME[code.language]} code`} describedBy={hintId} disabled={off} />
        <p id={hintId} className="mt-1.5 text-sm text-muted">
          Tab indents. To leave the editor with the keyboard, press Esc and then Tab.
        </p>
      </div>
      {code.language === 'html' && <Preview html={text} />}
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => void run()} disabled={off} data-testid="run-code">
          <Play className="size-4" aria-hidden /> Run
        </Button>
        <Button variant="primary" onClick={() => void check()} disabled={off || !text.trim()} data-testid={mode === 'verify' ? 'submit-verify' : 'check-answer'}>
          {mode === 'verify' ? 'Submit my answer' : 'Check my answer'}
        </Button>
        {children}
      </div>
      {/* Announced as it changes, so a screen reader hears that a run has started and what it found. */}
      <div aria-live="polite" className="space-y-2">
        {running && (
          <Notice>
            <p data-testid="code-running">{running === 'run' ? 'Running your code…' : 'Running every test…'} The first run of a language takes a few seconds to start.</p>
          </Notice>
        )}
        {tried && !running && <RunReport code={code} run={tried} title="Your try-out (not recorded)" />}
      </div>
    </div>
  );
}
