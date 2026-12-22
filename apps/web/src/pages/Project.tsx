// A level's project (the capstone) on a skill's page: its brief, the form it is handed in with,
// and its result (spec/13, screen 10).
//
// A project is handed in the way its brief says: as something written, as one to four pictures of
// the work with a short note, or as a program written in the app's editor: one file, or, where the
// brief asks for it, a few named files that are run together (`FilesForm`). Nobody is stopped: a
// learner who cannot make or photograph the work describes it in words instead, judged by the same
// rubric; and a program can be handed in whether or not the code runner starts.
//
// What is written here is kept on this computer as it is written (`useProjectDraft`): the words,
// the note, the description or the program are saved about a second after each change, and come
// back after a reload or another day. A draft is never graded and never sent to the AI engine, and
// it is removed when the project is handed in. Pictures are on the server from the moment they are
// added, and wait there with it.
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ImagePlus, Loader2, Lock, Play, X } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { LevelCheckDto, MediaUploadDto, ProjectDraft, ProjectGivenDto, ProjectHandIn, ProjectHandInDto, ProjectRun } from '@pace/core';
import { MAX_UPLOAD_BYTES, UPLOAD_REFUSALS } from '@pace/core/canvas';
import { DEFAULT_LIMITS, type RunPlan, type RunResult } from '@pace/core/code';
import {
  isProjectFilesLanguage,
  PROJECT_CODE_MAX,
  PROJECT_DRAFT_CODE_MAX,
  PROJECT_ENTRY_NAME,
  PROJECT_FILE_MAX,
  PROJECT_FILES_MAX,
  PROJECT_FILES_TOTAL_MAX,
  PROJECT_LANGUAGE_NAME,
  PROJECT_MAX_PICTURES,
  PROJECT_NOTE_MAX,
  PROJECT_TEXT_MAX,
  PROJECT_WORDS_MAX,
  PROJECT_WORDS_MIN,
  projectFilesProblem,
  type ProjectFile,
  type ProjectFilesLanguage,
  type ProjectLanguage,
} from '@pace/core/project';
import { api, ApiError } from '../api';
import { StoredPicture } from '../canvas/MediaExercise';
import { CodeEditor, Preview } from '../code/CodeExercise';
import '../code/code.css';
import { ProjectFileList } from '../code/ProjectFileList';
import { ProjectPreview } from '../code/ProjectPreview';
import { runInSandbox, runProjectInSandbox, warmSandbox } from '../code/sandbox';
import { SafeMarkdown } from '../render/Safe';
import { Badge, Button, Meter, Notice, Textarea } from '../ui';

type Check = LevelCheckDto;
type Store = (dto: LevelCheckDto[]) => void;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const count = (n: number) => n.toLocaleString('en-US');
const CRITERION = { met: 'Present: ', partly: 'Partly: ', missed: 'Missing: ' } as const;
const SENT = 'To judge them, the app sends your pictures to the AI engine chosen in Settings. Everything sent is listed there, under “What was sent”.';

/** Where a project's draft stands. `none`: nothing has been written yet. */
type DraftState = 'none' | 'saving' | 'saved' | 'failed' | 'too_long' | 'refused';

/**
 * Keeps what is written for a project on this computer as it is written. A second after the last
 * change the parts are sent to the app (never to the AI engine), one save at a time and in order,
 * so an older version can never land on top of a newer one. The same happens when the window is
 * hidden and when the form leaves the page. The page's stored copy of the project is told too, so
 * leaving the course page and coming back shows the words without a reload.
 *
 * `handingIn` is called just before a hand-in is sent: from then on no save is made, so a save of
 * the words that were just handed in cannot land after the hand-in and be kept as a draft of them.
 * Saving starts again when the hand-in is refused (`refused`: the words are then still only a
 * draft, and are saved at once) or when something more is typed.
 */
function useProjectDraft(skillId: string, levelKey: string, parts: ProjectDraft, stored: ProjectDraft | null, refused: boolean): { state: DraftState; handingIn: () => void } {
  const qc = useQueryClient();
  const key = JSON.stringify(parts);
  const latest = useRef({ key, parts });
  latest.current = { key, parts };
  // What the server holds, as far as this page knows: at first, the draft it sent with the project.
  const savedAs = useRef(key);
  const [state, setState] = useState<DraftState>(stored ? 'saved' : 'none');
  const sending = useRef<Promise<void> | null>(null);
  const retry = useRef<number | undefined>(undefined);
  const gone = useRef(false);
  const held = useRef(false);
  const save = useCallback(async (): Promise<void> => {
    while (sending.current) await sending.current;
    const now = latest.current;
    if (held.current || now.key === savedAs.current) return;
    // A line that says a save did not go through stays as it is while the next try is on its way, so it is said once and not at every try.
    if (!gone.current) setState((was) => (was === 'failed' || was === 'too_long' || was === 'refused' ? was : 'saving'));
    const run: Promise<void> = api
      .saveProjectDraft(skillId, levelKey, now.parts)
      .then(
        ({ kept }) => {
          savedAs.current = now.key;
          qc.setQueryData<LevelCheckDto[]>(['levelChecks', skillId], (old) =>
            old?.map((level) => (level.levelKey === levelKey && level.capstone.brief ? { ...level, capstone: { ...level.capstone, brief: { ...level.capstone.brief, handIn: { ...level.capstone.brief.handIn, draft: kept ? now.parts : null } } } } : level)),
          );
          if (!gone.current && latest.current.key === now.key) setState(kept ? 'saved' : 'none');
        },
        (e: unknown) => {
          // Once the form has left the page (the project was handed in, say), the one save made on the way out is not repeated.
          if (gone.current) return;
          if (e instanceof ApiError && e.status === 400) return setState('too_long');
          // Refused because the project is not taking a draft right now (it is being read, say).
          if (e instanceof ApiError && e.status >= 400 && e.status < 500) return setState('refused');
          setState('failed');
          window.clearTimeout(retry.current);
          retry.current = window.setTimeout(() => void save(), 3000);
        },
      )
      .finally(() => {
        if (sending.current === run) sending.current = null;
      });
    sending.current = run;
    await run;
  }, [skillId, levelKey, qc]);
  const first = useRef(true);
  useEffect(() => {
    // Something more was typed (after a hand-in that was refused, say): saving starts again.
    if (!first.current) held.current = false;
    first.current = false;
    if (key === savedAs.current) return;
    setState((was) => (was === 'failed' || was === 'too_long' || was === 'refused' ? was : 'saving'));
    const timer = window.setTimeout(() => void save(), 1000);
    return () => window.clearTimeout(timer);
  }, [key, save]);
  useEffect(() => {
    gone.current = false;
    const onHide = () => {
      if (document.visibilityState === 'hidden') void save();
    };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.clearTimeout(retry.current);
      gone.current = true;
      // Leaving the form (for another page of the app, say) saves what was typed in the last moment. That holds while a
      // hand-in is on its way too: if it is refused, the words are kept; if it went through, the server refuses this save.
      held.current = false;
      void save();
    };
  }, [save]);
  const handingIn = useCallback(() => {
    held.current = true;
    window.clearTimeout(retry.current);
  }, []);
  // The hand-in did not go through: what is in the form is still a draft, and is saved now.
  useEffect(() => {
    if (!refused || !held.current) return;
    held.current = false;
    void save();
  }, [refused, save]);
  return { state, handingIn };
}

/**
 * One calm line on where the draft stands. While all is well it is not read out as it changes: it
 * would speak at every pause in typing. When a save did not go through, that is said once, politely,
 * by the part beside it that is read out, because then there is something the learner has to know.
 */
function DraftLine({ state, id }: { state: DraftState; id?: string }) {
  const problem =
    state === 'failed'
      ? 'Not saved: the app could not be reached. Keep this page open; it tries again by itself.'
      : state === 'too_long'
        ? `Too long to keep: a draft is kept up to ${count(PROJECT_DRAFT_CODE_MAX)} characters. Cut it down and it is saved again.`
        : state === 'refused'
          ? 'Not saved: the project is not taking a draft right now. What you wrote is still here on the page.'
          : null;
  return (
    <div id={id} className="text-sm" data-testid="project-draft-state" data-state={state}>
      {!problem && (
        <p className="text-muted">
          {state === 'saved'
            ? 'Saved on this computer. It stays here until you hand it in, so you can close the page and come back.'
            : state === 'saving'
              ? 'Saving on this computer…'
              : 'What you write here is saved on this computer as you go, so you can close the page and come back. A draft is never graded.'}
        </p>
      )}
      <p className="text-danger" role="status" aria-live="polite" data-testid="project-draft-problem">
        {problem}
      </p>
    </div>
  );
}

/** How the brief's project is handed in, said plainly before anything is made. */
function howToHandIn(h: ProjectHandInDto): string {
  if (h.kind === 'upload') {
    return `As pictures: one to ${PROJECT_MAX_PICTURES} photos or screenshots of your work, with a short note. If you cannot make or photograph it, you can describe it in words instead, and that is judged by the same rubric.`;
  }
  if (h.kind === 'code' && h.language === 'sql') {
    return `As SQL, written in the app’s editor (up to ${count(PROJECT_CODE_MAX)} characters), about the tables shown below. You can run it here before you hand it in. The graders read it as you wrote it.`;
  }
  if (h.kind === 'code' && h.language === 'html' && h.files) {
    return `As a web page and its style sheets, written in the app’s editor: up to ${PROJECT_FILES_MAX} files, and up to ${count(PROJECT_FILES_TOTAL_MAX)} characters over all of them. You see the page drawn here as you write. The graders read every file as you wrote it.`;
  }
  if (h.kind === 'code' && h.language && h.files) {
    return `As a program in ${PROJECT_LANGUAGE_NAME[h.language]} made of several files, written in the app’s editor: up to ${PROJECT_FILES_MAX} files, and up to ${count(PROJECT_FILES_TOTAL_MAX)} characters over all of them. You can run it here before you hand it in: the run starts in the file you choose, with the others beside it. The graders read every file as you wrote it.`;
  }
  if (h.kind === 'code' && h.language) {
    return `As a program in ${PROJECT_LANGUAGE_NAME[h.language]}, written in the app’s editor (up to ${count(PROJECT_CODE_MAX)} characters). You can run it here before you hand it in. The graders read it as you wrote it.`;
  }
  return `As something written, of up to ${count(PROJECT_TEXT_MAX)} characters.`;
}

/** The rows a query gave, one to a line, as the text that is shown and handed in. */
function rowsAsText(rows: readonly (readonly (string | number | null)[])[]): string {
  const head = rows.length === 0 ? 'Your last query gave no rows.' : `Your last query gave ${plural(rows.length, 'row')}:`;
  return [head, ...rows.map((r) => r.map((v) => (v === null ? 'NULL' : String(v))).join(' | '))].join('\n');
}

/** What the learner's own run gave, in the shape that is handed in. Null when nothing was run. */
function runRecord(result: RunResult, sql = false): ProjectRun | null {
  if (result.status === 'unavailable' || result.status === 'crashed') return null;
  const test = result.tests[0];
  if (sql) {
    // SQL prints nothing: what a run gives is the rows of the last query, or the error that stopped it.
    const outcome = result.status === 'timeout' ? 'timeout' : result.status === 'memory' ? 'memory' : test?.reason === 'pass' ? 'finished' : 'error';
    return { outcome, stdout: outcome === 'finished' && test?.rows ? rowsAsText(test.rows) : '', stderr: '', error: outcome === 'error' ? (test?.message ?? null) : null, truncated: false };
  }
  const outcome = result.status === 'timeout' ? 'timeout' : result.status === 'memory' ? 'memory' : test?.reason === 'error' ? 'error' : 'finished';
  return { outcome, stdout: result.stdout, stderr: result.stderr, error: outcome === 'error' ? (test?.message ?? null) : null, truncated: result.truncated };
}

/** One sentence on how a run ended. */
function runLine(run: ProjectRun, sql = false): string {
  if (sql) {
    if (run.outcome === 'timeout') return `Your SQL was still running after ${DEFAULT_LIMITS.timeMs / 1000} seconds, so it was stopped.`;
    if (run.outcome === 'memory') return `Your SQL asked for more than ${DEFAULT_LIMITS.memoryMb} MB of memory, so it was stopped.`;
    if (run.outcome === 'error') return run.error ? `Your SQL stopped with an error: ${run.error}` : 'Your SQL stopped with an error.';
    return 'Your SQL ran to the end.';
  }
  if (run.outcome === 'timeout') return `Your program was still running after ${DEFAULT_LIMITS.timeMs / 1000} seconds, so it was stopped. Look for a loop that never ends.`;
  if (run.outcome === 'memory') return `Your program asked for more than ${DEFAULT_LIMITS.memoryMb} MB of memory, so it was stopped.`;
  if (run.outcome === 'error') return run.error ? `Your program stopped with an error: ${run.error}` : 'Your program stopped with an error.';
  return run.stdout.trim() ? 'Your program ran to the end.' : 'Your program ran to the end and printed nothing.';
}

/** What a run printed, as text. `line`: false where the sentence on how it ended is said elsewhere (in a part of the page that is read out as it changes). */
function RunOutput({ run, mine, line = true, sql = false }: { run: ProjectRun; mine: boolean; line?: boolean; sql?: boolean }) {
  const printed = sql ? (mine ? 'What your last query gave' : 'What the last query gave when you ran it') : mine ? 'What your program printed' : 'What it printed when you ran it';
  return (
    <div className="space-y-2" data-testid="project-run" data-outcome={run.outcome}>
      {line && <p data-testid="project-run-line">{runLine(run, sql)}</p>}
      {run.stdout && (
        <div>
          <p className="mb-1 text-sm font-semibold">{printed}</p>
          <pre className="code-block max-h-60 overflow-y-auto" tabIndex={0} role="region" aria-label={sql ? 'What your last query gave' : 'What your program printed'} data-testid="project-run-stdout">
            {run.stdout}
          </pre>
        </div>
      )}
      {run.stderr && (
        <div>
          <p className="mb-1 text-sm font-semibold">Error messages</p>
          <pre className="code-block max-h-40 overflow-y-auto" tabIndex={0} role="region" aria-label="Error messages" data-testid="project-run-stderr">
            {run.stderr}
          </pre>
        </div>
      )}
      {run.truncated && <p className="text-sm text-muted">It printed more than is kept, so the output is cut short.</p>}
    </div>
  );
}

/**
 * A program is run as a whole, with nothing to read while it runs. What it prints is all that comes back.
 * SQL runs against the tables the brief names, built afresh for every run, and what comes back is
 * the rows of the last query (`expect: null` asks the sandbox to report them, not to compare them).
 */
const runPlanFor = (language: Exclude<ProjectLanguage, 'html'>, setupSql: string | null): RunPlan =>
  language === 'sql'
    ? { language, fileName: 'project.sql', tests: [{ id: 'run', kind: 'rows', setup_sql: '', expect: null }], limits: DEFAULT_LIMITS, sql: { setup_sql: setupSql ?? '', check_sql: null, ordered: true } }
    : {
        language,
        fileName: language === 'python' ? 'project.py' : language === 'typescript' ? 'project.ts' : 'project.js',
        tests: [{ id: 'run', kind: 'output', stdin: '', expect_stdout: '' }],
        limits: DEFAULT_LIMITS,
        sql: null,
      };

/** What was handed in, shown back beside the rubric's findings. */
function Given({ given }: { given: ProjectGivenDto }) {
  if (given.type === 'words') {
    return (
      <div data-testid="project-given-words">
        <p className="mb-1 text-sm font-semibold">The description you handed in</p>
        <p className="whitespace-pre-wrap break-words rounded-2xl bg-panel px-4 py-3">{given.text}</p>
      </div>
    );
  }
  if (given.type === 'code') {
    return (
      <div className="space-y-2" data-testid="project-given-code">
        <p className="text-sm font-semibold">{given.language === 'sql' ? 'The SQL you handed in' : `The ${PROJECT_LANGUAGE_NAME[given.language]} program you handed in`}</p>
        <pre className="code-block max-h-96 overflow-y-auto" tabIndex={0} role="region" aria-label={given.language === 'sql' ? 'The SQL you handed in' : 'The program you handed in'}>
          {given.code}
        </pre>
        {given.run ? (
          <>
            <RunOutput run={given.run} mine={false} sql={given.language === 'sql'} />
            <p className="text-sm text-muted">The graders were shown this as your own run. The app did not run your {given.language === 'sql' ? 'SQL' : 'program'}.</p>
          </>
        ) : (
          <p className="text-sm text-muted">Handed in without a run. The graders read {given.language === 'sql' ? 'the SQL' : 'the program'} as you wrote it.</p>
        )}
      </div>
    );
  }
  if (given.type === 'files') {
    const page = given.language === 'html';
    // The file a run starts in comes first, as the graders read it.
    const files = [...given.files.filter((f) => f.name === given.entry), ...given.files.filter((f) => f.name !== given.entry)];
    return (
      <div className="space-y-2" data-testid="project-given-files">
        <p className="text-sm font-semibold">
          {page ? 'The page and style sheets you handed in' : `The ${PROJECT_LANGUAGE_NAME[given.language]} program you handed in`}: {plural(files.length, 'file')}
        </p>
        <ul className="space-y-2">
          {files.map((f) => (
            <li key={f.name} data-testid="project-given-file" data-name={f.name}>
              <p className="mb-1 text-sm">
                <span className="font-mono font-semibold">{f.name}</span>
                {f.name === given.entry && <span className="text-muted">{page ? ' (the page)' : ' (the run starts here)'}</span>}
              </p>
              <pre className="code-block max-h-80 overflow-y-auto" tabIndex={0} role="region" aria-label={`${f.name}, as you handed it in`}>
                {f.content}
              </pre>
            </li>
          ))}
        </ul>
        {given.run ? (
          <>
            <RunOutput run={given.run} mine={false} />
            <p className="text-sm text-muted">The graders were shown this as your own run. The app did not run your program.</p>
          </>
        ) : (
          <p className="text-sm text-muted">{page ? 'The graders read the files as you wrote them. They do not see the page drawn.' : 'Handed in without a run. The graders read the files as you wrote them.'}</p>
        )}
      </div>
    );
  }
  return (
    <div className="space-y-2" data-testid="project-given-pictures">
      <p className="text-sm font-semibold">{given.pictures.length === 1 ? 'The picture you handed in' : `The ${given.pictures.length} pictures you handed in`}</p>
      {given.pictures.length === 0 && <p className="text-sm text-muted">These pictures are no longer on this computer.</p>}
      <ul className="grid gap-3 sm:grid-cols-2">
        {given.pictures.map((p, i) => (
          <li key={p.id}>
            <StoredPicture id={p.id} alt={`Picture ${i + 1} of ${given.pictures.length} of your project`} />
          </li>
        ))}
      </ul>
      {given.note.trim() && (
        <p className="whitespace-pre-wrap break-words">
          <span className="font-semibold">Your note: </span>
          {given.note}
        </p>
      )}
    </div>
  );
}

/** The result of the newest hand-in. A written project keeps the line it always had. */
function Result({ result }: { result: NonNullable<Check['capstone']['result']> }) {
  const notRead = result.notRead;
  // A project in pictures or as a program is told what was found, in words, with no score.
  const title = notRead ? 'Not read' : result.given ? (result.passed ? 'Passed' : 'Not yet') : result.passed ? `Passed: ${result.points} of ${result.outOf} points` : `Not yet: ${result.points} of ${result.outOf} points`;
  return (
    <div className="space-y-3" data-testid="capstone-result">
      <Notice tone={notRead ? 'neutral' : result.passed ? 'ok' : 'warn'} title={title}>
        {notRead ? (
          <p data-testid="project-not-read">{notRead}</p>
        ) : (
          <>
            <p>{result.feedbackLine}</p>
            <ul className="mt-2 space-y-1 text-sm">
              {result.criteria.map((x) => (
                <li key={x.criterion}>
                  {CRITERION[x.status]}
                  {x.criterion}
                </li>
              ))}
            </ul>
            {!result.passed && <p className="mt-2">Add what is missing and hand it in again whenever you like.</p>}
          </>
        )}
      </Notice>
      {result.given && <Given given={result.given} />}
    </div>
  );
}

interface FormProps {
  again: boolean;
  busy: boolean;
  /** The last hand-in was refused: what is in the form is still only a draft. */
  refused: boolean;
  handIn: (handIn: ProjectHandIn) => void;
}

/** The written project: the form it always had. */
function TextForm({ skillId, levelKey, again, busy, refused, initial, draft, submit }: { skillId: string; levelKey: string; again: boolean; busy: boolean; refused: boolean; initial: string; draft: ProjectDraft | null; submit: (text: string) => void }) {
  // What was being written comes first, emptied boxes included; with no draft at all, the last hand-in is there to be improved.
  const [text, setText] = useState(draft ? (draft.text ?? '') : initial);
  const { state, handingIn } = useProjectDraft(skillId, levelKey, { text }, draft, refused);
  const hint = useId();
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        handingIn();
        submit(text);
      }}
    >
      <label className="block">
        <span className="mb-1.5 block text-sm font-semibold">Your project</span>
        <Textarea rows={7} maxLength={PROJECT_TEXT_MAX} value={text} onChange={(e) => setText(e.target.value)} disabled={busy} aria-describedby={hint} data-testid="capstone-text" />
      </label>
      <DraftLine state={state} id={hint} />
      <Button type="submit" variant="primary" size="sm" disabled={busy || !text.trim()} data-testid="capstone-submit">
        {busy ? 'Handing in…' : again ? 'Hand it in again' : 'Hand it in'}
      </Button>
    </form>
  );
}

/** The way through for a learner who cannot make or photograph the work: the same project, described in words. */
function InWords({ h, again, busy, handIn, text, setText, startOpen, saved }: Omit<FormProps, 'refused'> & { h: ProjectHandInDto; text: string; setText: (text: string) => void; startOpen: boolean; saved: string }) {
  // (`handIn` here is the picture form's own, which holds the draft's saving back first.)
  const [open, setOpen] = useState(startOpen || !!text.trim());
  const panel = useId();
  const hint = useId();
  const length = text.trim().length;
  return (
    <div className="space-y-3">
      <Button type="button" variant="ghost" size="sm" aria-expanded={open} aria-controls={open ? panel : undefined} onClick={() => setOpen(!open)} data-testid="project-in-words">
        Can’t make or photograph it?
      </Button>
      {open && (
        <form
          id={panel}
          className="space-y-3 rounded-2xl border border-line bg-panel px-4 py-3.5"
          data-testid="project-in-words-panel"
          onSubmit={(e) => {
            e.preventDefault();
            handIn({ type: 'capstone_words', text });
          }}
        >
          <p className="font-semibold">Describe it in words instead</p>
          <SafeMarkdown source={h.inWords_md ?? 'Describe the finished work in words, exactly enough that someone else could make it again from your description.'} />
          <label className="block">
            <span className="mb-1.5 block text-sm font-semibold">Your description</span>
            <Textarea rows={7} maxLength={PROJECT_WORDS_MAX} value={text} onChange={(e) => setText(e.target.value)} disabled={busy} aria-describedby={`${hint} ${saved}`} data-testid="project-words" />
          </label>
          <p id={hint} className="text-sm text-muted">
            It is judged by the same rubric and the same pass mark as pictures. It has to show each point: saying that something was done is not enough. At least {PROJECT_WORDS_MIN} characters and at most {count(PROJECT_WORDS_MAX)}; you have written {count(length)}.
          </p>
          <Button type="submit" variant="primary" size="sm" disabled={busy || length < PROJECT_WORDS_MIN} data-testid="project-words-submit">
            {busy ? 'Handing in…' : again ? 'Hand in my description again' : 'Hand in my description'}
          </Button>
        </form>
      )}
    </div>
  );
}

/** Pictures of the work, with a short note. */
function PictureForm({ skillId, levelKey, h, again, busy, refused, handIn, last }: FormProps & { skillId: string; levelKey: string; h: ProjectHandInDto; last: ProjectGivenDto | null }) {
  // The pictures of the hand-in being improved come first, then the ones added since and not handed in.
  const kept = last?.type === 'pictures' ? last.pictures : [];
  // Every one of them is shown, even past the limit, so that nothing waits on the server out of sight.
  const [pictures, setPictures] = useState<MediaUploadDto[]>(() => [...kept, ...h.waiting.filter((w) => !kept.some((k) => k.id === w.id))]);
  // The note and the description being written come first; with nothing kept, the last hand-in's are there to be improved.
  // A draft that is there decides both boxes, an emptied one included: what the learner cleared does not come back from the last hand-in.
  const [note, setNote] = useState(h.draft ? (h.draft.note ?? '') : last?.type === 'pictures' ? last.note : '');
  const [words, setWords] = useState(h.draft ? (h.draft.words ?? '') : last?.type === 'words' ? last.text : '');
  const { state: draftState, handingIn } = useProjectDraft(skillId, levelKey, { note, words }, h.draft, refused);
  const savedLine = useId();
  const send = (x: ProjectHandIn): void => {
    handingIn();
    handIn(x);
  };
  const [problem, setProblem] = useState<{ error: string; fix: string | null } | null>(null);
  const [sending, setSending] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const addBox = useRef<HTMLDivElement>(null);
  const hint = useId();
  const room = PROJECT_MAX_PICTURES - pictures.length;
  // The course page keeps what the server last said about this project. It is told of every picture added or taken
  // away here, so that leaving this page and coming back shows the pictures that really wait on the server.
  const qc = useQueryClient();
  const waitingIds = pictures.filter((p) => !kept.some((k) => k.id === p.id));
  const waitingKey = waitingIds.map((p) => p.id).join('.');
  useEffect(() => {
    qc.setQueryData<LevelCheckDto[]>(['levelChecks', skillId], (old) =>
      old?.map((level) => (level.levelKey === levelKey && level.capstone.brief ? { ...level, capstone: { ...level.capstone, brief: { ...level.capstone.brief, handIn: { ...level.capstone.brief.handIn, waiting: waitingIds } } } } : level)),
    );
    // Only when the set of waiting pictures changes: `waitingKey` stands for it.
  }, [waitingKey]);

  const add = async (files: FileList | null): Promise<void> => {
    const chosen = [...(files ?? [])];
    if (chosen.length === 0) return;
    setProblem(null);
    setSending(true);
    let left = room;
    try {
      for (const file of chosen) {
        if (left <= 0) {
          setProblem({ error: `A project takes up to ${PROJECT_MAX_PICTURES} pictures.`, fix: 'Take one away before you add another.' });
          break;
        }
        // The size is checked here too, so nobody waits for 15 MB to travel only to be told no. Everything else is the server's to decide.
        if (file.size > MAX_UPLOAD_BYTES) {
          setProblem(UPLOAD_REFUSALS.too_large);
          break;
        }
        const result = await api.uploadProjectPicture(skillId, levelKey, file);
        if (!result.ok) {
          setProblem({ error: result.error, fix: result.fix });
          break;
        }
        left--;
        setPictures((now) => [...now, result.picture]);
      }
    } catch {
      setProblem({ error: 'The picture could not be sent to the app.', fix: 'Check that the app is still running, then try again.' });
    } finally {
      // Whatever happened, the form is usable again.
      setSending(false);
      if (input.current) input.current.value = '';
    }
  };
  const takeAway = (picture: MediaUploadDto): void => {
    // One that was never handed in may be forgotten by the server at once. One from the last hand-in stays with it until a new hand-in replaces it.
    if (!kept.some((k) => k.id === picture.id)) void api.removePicture(picture.id).catch(() => undefined);
    setPictures((now) => now.filter((p) => p.id !== picture.id));
    setProblem(null);
    // The button that was pressed is gone with its picture. The keyboard's place moves to where a picture is added, once that is drawn.
    requestAnimationFrame(() => (input.current ?? addBox.current)?.focus());
  };

  return (
    <div className="space-y-4" data-testid="project-pictures-form">
      {h.picturesProblem && (
        <div data-testid="project-pictures-problem">
          <Notice tone="warn" title="Pictures can’t be judged right now">
            {h.picturesProblem}
          </Notice>
        </div>
      )}
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          send({ type: 'capstone_pictures', image_ids: pictures.map((p) => p.id), note });
        }}
      >
        <div>
          <p className="mb-1.5 text-sm font-semibold">Your pictures</p>
          {pictures.length === 0 ? (
            <p className="text-muted" data-testid="project-no-pictures">
              No picture added yet.
            </p>
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2" data-testid="project-pictures">
              {pictures.map((p, i) => (
                <li key={p.id} className="space-y-2 rounded-2xl border border-line bg-panel p-3" data-testid="project-picture">
                  <StoredPicture id={p.id} alt={`Picture ${i + 1} of your project`} />
                  <Button type="button" size="sm" onClick={() => takeAway(p)} disabled={busy || sending} data-testid="project-picture-remove">
                    <X className="size-4" aria-hidden /> Take picture {i + 1} away
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
        {room > 0 && (
          <div ref={addBox} tabIndex={-1} className="rounded-2xl border-2 border-dashed border-line bg-panel px-4 py-4">
            <label className="block">
              <span className="mb-1.5 flex items-center gap-2 font-semibold">
                <ImagePlus className="size-5 text-accent" aria-hidden /> {pictures.length === 0 ? 'Add a picture' : 'Add another picture'}
              </span>
              <input
                ref={input}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                multiple
                disabled={busy || sending}
                aria-describedby={hint}
                onChange={(e) => void add(e.target.files)}
                className="block min-h-11 w-full max-w-full cursor-pointer rounded-2xl border border-line bg-panel px-3 py-2 text-sm file:mr-3 file:rounded-full file:border-0 file:bg-accent-soft file:px-4 file:py-1.5 file:font-semibold file:text-accent focus:border-accent focus:outline-none focus:ring-4 focus:ring-accent/15 disabled:opacity-60"
                data-testid="project-picture-file"
              />
            </label>
            <p id={hint} className="mt-2 text-sm text-muted">
              Up to {PROJECT_MAX_PICTURES} PNG, JPEG or WebP pictures, 15 MB each at most. A photo or a screenshot is fine. Details stored inside a file, such as where and when a photo was taken, are removed. Pictures you add wait here until you
              hand them in or take them away.
            </p>
          </div>
        )}
        <div aria-live="polite">
          {sending && <p className="text-sm">Uploading and checking the picture…</p>}
          {problem && (
            <div data-testid="project-upload-problem">
              <Notice tone="warn" title={problem.error}>
                {problem.fix && <p>{problem.fix}</p>}
              </Notice>
            </div>
          )}
        </div>
        <label className="block">
          <span className="mb-1.5 block text-sm font-semibold">A short note on what the pictures show (you can leave it empty)</span>
          <Textarea rows={3} maxLength={PROJECT_NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} disabled={busy} aria-describedby={savedLine} data-testid="project-note" />
        </label>
        {room < 0 && (
          <p className="text-sm text-danger" data-testid="project-too-many">
            A project takes up to {PROJECT_MAX_PICTURES} pictures. Take {-room} away before you hand in.
          </p>
        )}
        <DraftLine state={draftState} id={savedLine} />
        <Button type="submit" variant="primary" size="sm" disabled={busy || sending || pictures.length === 0 || room < 0} data-testid="project-pictures-submit">
          {busy ? 'Handing in…' : again ? `Hand in ${plural(pictures.length, 'picture')} again` : pictures.length > 0 ? `Hand in ${plural(pictures.length, 'picture')}` : 'Hand in my pictures'}
        </Button>
        <p className="text-sm text-muted">{SENT}</p>
      </form>
      <InWords h={h} again={again && last?.type === 'words'} busy={busy} handIn={send} text={words} setText={setWords} startOpen={!!h.picturesProblem} saved={savedLine} />
    </div>
  );
}

/** A program, written in the editor, which the learner may run in their own window first. */
function CodeForm({ skillId, levelKey, language, setupSql, draft, again, busy, refused, handIn, last }: FormProps & { skillId: string; levelKey: string; language: ProjectLanguage; setupSql: string | null; draft: ProjectDraft | null; last: ProjectGivenDto | null }) {
  // The program being written comes first; with nothing kept, the last hand-in is there to be improved.
  const [text, setText] = useState(draft ? (draft.code ?? '') : last?.type === 'code' ? last.code : '');
  const { state: draftState, handingIn } = useProjectDraft(skillId, levelKey, { code: text }, draft, refused);
  const savedLine = useId();
  const sql = language === 'sql';
  // The last run, with the exact program it was a run of.
  const [ran, setRan] = useState<{ code: string; run: ProjectRun | null } | null>(null);
  const [running, setRunning] = useState(false);
  const hint = useId();
  const name = PROJECT_LANGUAGE_NAME[language];
  const page = language === 'html';
  const plan = useMemo(() => (language === 'html' ? null : runPlanFor(language, setupSql)), [language, setupSql]);
  // Start the language while the learner writes, so the first run does not wait for it.
  useEffect(() => {
    if (language !== 'html') warmSandbox(language);
  }, [language]);

  const run = async (): Promise<void> => {
    if (!plan) return;
    setRunning(true);
    const code = text;
    const result = await runInSandbox(plan, code);
    setRan({ code, run: runRecord(result, sql) });
    setRunning(false);
  };
  const over = text.length - PROJECT_CODE_MAX;
  const current = ran !== null && ran.code === text;
  const off = busy || running;
  return (
    <form
      className="space-y-3"
      data-testid="project-code-form"
      onSubmit={(e) => {
        e.preventDefault();
        handingIn();
        // The run goes with the program only when it was a run of exactly this program.
        handIn({ type: 'capstone_code', language, code: text, run: current ? ran.run : null });
      }}
    >
      {sql && setupSql && (
        <details className="rounded-xl bg-panel px-4 py-3" data-testid="project-tables">
          <summary className="cursor-pointer font-semibold">The tables your SQL runs against</summary>
          <p className="mt-2 text-sm text-muted">Every run starts from these tables afresh, so nothing a run changes is kept. A run shows the rows of your last query.</p>
          <pre className="code-block mt-2 max-h-60 overflow-y-auto" tabIndex={0} role="region" aria-label="The tables your SQL runs against">
            {setupSql}
          </pre>
        </details>
      )}
      <div>
        <p className="mb-1.5 text-sm font-semibold">Your {name}</p>
        <CodeEditor language={language} value={text} onChange={setText} label={sql ? 'Your SQL' : `Your ${name} program`} describedBy={`${hint} ${savedLine}`} disabled={off} />
        <p id={hint} className="mt-1.5 text-sm text-muted">
          Tab indents. To leave the editor with the keyboard, press Esc and then Tab. {count(text.length)} of {count(PROJECT_CODE_MAX)} characters.
        </p>
        <DraftLine state={draftState} id={savedLine} />
      </div>
      {page && <Preview html={text} />}
      <div className="flex flex-wrap gap-2">
        {!page && (
          <Button type="button" onClick={() => void run()} disabled={off || !text.trim()} data-testid="project-run-code">
            <Play className="size-4" aria-hidden /> Run
          </Button>
        )}
        <Button type="submit" variant="primary" disabled={off || !text.trim() || over > 0} data-testid="project-code-submit">
          {busy ? 'Handing in…' : again ? 'Hand it in again' : 'Hand it in'}
        </Button>
      </div>
      {/* Announced as it changes, so a screen reader hears that a run has started and what it gave. */}
      <div aria-live="polite" className="space-y-2">
        {over > 0 && <p className="text-sm text-danger">Your {sql ? 'SQL' : 'program'} is {plural(over, 'character')} too long to hand in.</p>}
        {running && (
          <Notice>
            <p data-testid="project-running">Running your {sql ? 'SQL' : 'program'}… The first run of a language takes a few seconds to start.</p>
          </Notice>
        )}
        {!running && ran && !ran.run && (
          <div data-testid="project-run-unavailable">
            <Notice tone="warn" title="The code runner did not start">
              Nothing was run. You can try again, or hand your {sql ? 'SQL' : 'program'} in as it is: it is read as you wrote it, so a run is not needed.
            </Notice>
          </div>
        )}
        {!running && ran?.run && <p data-testid="project-run-line">{runLine(ran.run, sql)}</p>}
        {!running && !page && (
          <p className="text-sm text-muted" data-testid="project-run-note">
            {ran?.run
              ? current
                ? sql
                  ? 'What this run gave is handed in with your SQL, as your own run. The app does not run your SQL for the graders.'
                  : 'What this run printed is handed in with your program, as your own run. The app does not run your program for the graders.'
                : `You changed the ${sql ? 'SQL' : 'program'} after this run, so the run is not handed in with it. Run it again if you want it to be.`
              : `You can hand it in without running it. The graders read the ${sql ? 'SQL' : 'program'} as you wrote it.`}
          </p>
        )}
        {page && <p className="text-sm text-muted">The preview is for you. The graders read the page as you wrote it.</p>}
      </div>
      {/* What the run printed can be long, so it is beside the part that is read out, not inside it. */}
      {!running && ran?.run && <RunOutput run={ran.run} mine line={false} sql={sql} />}
    </form>
  );
}

/** The files a project of several files starts from: what was being written, else the last hand-in, else the names the brief gives, empty. */
function startingFiles(language: ProjectFilesLanguage, names: readonly string[], draft: ProjectDraft | null, last: ProjectGivenDto | null): { files: ProjectFile[]; entry: string } {
  if (draft?.files && draft.files.length > 0 && draft.entry) return { files: draft.files.map((f) => ({ name: f.name, content: f.content })), entry: draft.entry };
  // A draft with nothing in it, after a hand-in, is a form the learner emptied: it does not fill itself again from that hand-in.
  if (!draft && last?.type === 'files') return { files: last.files.map((f) => ({ name: f.name, content: f.content })), entry: last.entry };
  const start = names.length > 0 ? names : [PROJECT_ENTRY_NAME[language]];
  return { files: start.map((name) => ({ name, content: '' })), entry: start[0]! };
}

/** The editor's colors for one file: a style sheet is CSS, every other file is in the project's language. */
const editorLanguage = (language: ProjectFilesLanguage, name: string) => (language === 'html' && name.endsWith('.css') ? ('css' as const) : language);

/**
 * A program of several files: a row of files to switch between, the editor for the one that is
 * open, and a run of all of them together, which starts in the entry file. A page with style
 * sheets is drawn instead of run. The draft keeps every file.
 */
function FilesForm({
  skillId,
  levelKey,
  language,
  names,
  draft,
  again,
  busy,
  refused,
  handIn,
  last,
}: FormProps & { skillId: string; levelKey: string; language: ProjectFilesLanguage; names: readonly string[]; draft: ProjectDraft | null; last: ProjectGivenDto | null }) {
  const [start] = useState(() => startingFiles(language, names, draft, last));
  const [files, setFiles] = useState<ProjectFile[]>(start.files);
  const [entry, setEntry] = useState(start.entry);
  const [open, setOpen] = useState(start.entry);
  const { state: draftState, handingIn } = useProjectDraft(skillId, levelKey, { files, entry }, draft, refused);
  const savedLine = useId();
  const hint = useId();
  const page = language === 'html';
  const name = PROJECT_LANGUAGE_NAME[language];
  // The last run, with exactly the files it was a run of.
  const snapshot = JSON.stringify({ files, entry });
  const [ran, setRan] = useState<{ of: string; run: ProjectRun | null } | null>(null);
  const [running, setRunning] = useState(false);
  // Start the language while the learner writes, so the first run does not wait for it.
  useEffect(() => {
    if (language !== 'html') warmSandbox(language);
  }, [language]);

  const shown = files.find((f) => f.name === open) ?? files[0]!;
  const total = files.reduce((sum, f) => sum + f.content.length, 0);
  // Why these files could not be handed in as they are, by the same rules the server uses.
  const problem = projectFilesProblem(language, files, entry);
  const started = total > 0;
  const current = ran !== null && ran.of === snapshot;
  const off = busy || running;
  const run = async (): Promise<void> => {
    if (language === 'html') return;
    setRunning(true);
    const of = snapshot;
    const result = await runProjectInSandbox(language, files, entry, DEFAULT_LIMITS);
    setRan({ of, run: runRecord(result) });
    setRunning(false);
  };
  const entryHasCode = !!files.find((f) => f.name === entry)?.content.trim();
  return (
    <form
      className="space-y-3"
      data-testid="project-files-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (problem) return;
        handingIn();
        // The run goes with the files only when it was a run of exactly these files.
        handIn({ type: 'capstone_files', language, files, entry, run: current ? ran.run : null });
      }}
    >
      <div className="space-y-2">
        <p className="text-sm font-semibold">Your files</p>
        <ProjectFileList
          language={language}
          files={files}
          entry={entry}
          open={shown.name}
          disabled={off}
          onOpen={setOpen}
          onChange={(nextFiles, nextEntry, nextOpen) => {
            setFiles(nextFiles);
            setEntry(nextEntry);
            setOpen(nextOpen);
          }}
        />
      </div>
      <div>
        <p className="mb-1.5 text-sm font-semibold">
          <span className="font-mono">{shown.name}</span>
          {shown.name === entry ? (page ? ', the page' : ', where a run starts') : ''}
        </p>
        <CodeEditor
          key={shown.name}
          language={editorLanguage(language, shown.name)}
          value={shown.content}
          onChange={(value) => setFiles((now) => now.map((f) => (f.name === shown.name ? { ...f, content: value } : f)))}
          label={`${shown.name}, a file of your ${name} project`}
          describedBy={`${hint} ${savedLine}`}
          disabled={off}
        />
        <p id={hint} className="mt-1.5 text-sm text-muted" data-testid="project-files-count">
          Tab indents. To leave the editor with the keyboard, press Esc and then Tab. This file: {count(shown.content.length)} of {count(PROJECT_FILE_MAX)} characters. All {plural(files.length, 'file')}: {count(total)} of {count(PROJECT_FILES_TOTAL_MAX)}.
        </p>
        <DraftLine state={draftState} id={savedLine} />
      </div>
      {page && <ProjectPreview files={files} entry={entry} />}
      <div className="flex flex-wrap gap-2">
        {!page && (
          <Button type="button" onClick={() => void run()} disabled={off || !entryHasCode} data-testid="project-run-code">
            <Play className="size-4" aria-hidden /> Run, starting in {entry}
          </Button>
        )}
        <Button type="submit" variant="primary" disabled={off || problem !== null} data-testid="project-code-submit">
          {busy ? 'Handing in…' : again ? `Hand in ${plural(files.length, 'file')} again` : `Hand in ${plural(files.length, 'file')}`}
        </Button>
      </div>
      {/* Announced as it changes, so a screen reader hears that a run has started and what it gave. */}
      <div aria-live="polite" className="space-y-2">
        {started && problem && (
          <p className="text-sm text-danger" data-testid="project-files-problem">
            {problem}
          </p>
        )}
        {running && (
          <Notice>
            <p data-testid="project-running">Running your program… The first run of a language takes a few seconds to start.</p>
          </Notice>
        )}
        {!running && ran && !ran.run && (
          <div data-testid="project-run-unavailable">
            <Notice tone="warn" title="The code runner did not start">
              Nothing was run. You can try again, or hand your files in as they are: they are read as you wrote them, so a run is not needed.
            </Notice>
          </div>
        )}
        {!running && ran?.run && <p data-testid="project-run-line">{runLine(ran.run)}</p>}
        {!running && !page && (
          <p className="text-sm text-muted" data-testid="project-run-note">
            {ran?.run
              ? current
                ? 'What this run printed is handed in with your files, as your own run. The app does not run your program for the graders.'
                : 'You changed a file after this run, so the run is not handed in with them. Run it again if you want it to be.'
              : 'A run starts in the file marked “run starts here” and can use the other files. You can hand the files in without running them: the graders read them as you wrote them.'}
          </p>
        )}
        {page && <p className="text-sm text-muted">The preview is for you: it shows the page with every style sheet the page links. The graders read the files as you wrote them.</p>}
      </div>
      {/* What the run printed can be long, so it is beside the part that is read out, not inside it. */}
      {!running && ran?.run && <RunOutput run={ran.run} mine line={false} />}
    </form>
  );
}

export function Capstone({ skillId, check, store }: { skillId: string; check: Check; store: Store }) {
  const c = check.capstone;
  const prepare = useMutation({ mutationFn: () => api.prepareCapstone(skillId, check.levelKey), onSuccess: store });
  const submit = useMutation({ mutationFn: (text: string) => api.submitCapstone(skillId, check.levelKey, text), onSuccess: store });
  const submitProject = useMutation({ mutationFn: (handIn: ProjectHandIn) => api.submitProject(skillId, check.levelKey, handIn), onSuccess: store });
  const regrade = useMutation({ mutationFn: () => api.regradeCapstone(skillId, check.levelKey), onSuccess: store });
  const error = (prepare.error ?? submit.error ?? submitProject.error ?? regrade.error) as Error | null;
  const total = c.brief ? c.brief.criteria.reduce((sum, r) => sum + r.points, 0) : 0;
  const need = Math.ceil(total * check.policy.capstoneMin);
  if (c.state === 'locked') {
    return (
      <p className="flex items-center gap-2 text-sm text-muted">
        <Lock className="size-4" aria-hidden /> A small project comes after the exam.
      </p>
    );
  }
  const h = c.brief?.handIn;
  const again = c.state === 'not_yet';
  const busy = submit.isPending || submitProject.isPending;
  // A hand-in that was refused leaves the words in the form as a draft, to be saved like one.
  const refused = submit.isError || submitProject.isError;
  const last = c.result?.given ?? null;
  return (
    <div className="space-y-3 rounded-2xl bg-sunken/70 p-4" data-testid={`capstone-${check.levelKey}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-semibold">The project{c.brief ? `: ${c.brief.title}` : ''}</h4>
        <Badge tone={c.state === 'passed' ? 'ok' : c.state === 'not_yet' ? 'warn' : 'accent'}>
          {c.state === 'passed' ? 'Passed' : c.state === 'not_yet' ? (c.result?.notRead ? 'Not read' : 'Not yet') : c.state === 'grading' ? 'Being read…' : c.state === 'writing' ? 'Being written and checked…' : c.state === 'ready' ? 'Ready' : 'Next'}
        </Badge>
      </div>

      {(c.state === 'offer' || c.state === 'stopped') && (
        <>
          <p className="text-muted">One piece of work that uses the whole level on something real. Its brief is written for you and checked before you see it.</p>
          {c.failure && <p className="text-sm text-danger">{c.failure}</p>}
          <Button variant="primary" size="sm" onClick={() => prepare.mutate()} disabled={prepare.isPending} data-testid="capstone-prepare">
            {c.state === 'stopped' ? 'Try again' : 'Write my project brief'}
          </Button>
        </>
      )}
      {c.state === 'writing' && <Meter value={(c.job?.progress ?? 0) / 100} label={c.job?.stage && c.job.stage !== 'Queued' ? c.job.stage : 'Waiting to start'} />}

      {c.brief && h && (
        <div className="space-y-3">
          <SafeMarkdown source={c.brief.brief_md} />
          <p>
            <span className="font-semibold">What to hand in: </span>
            {c.brief.deliverable_md}
          </p>
          <p data-testid="project-how">
            <span className="font-semibold">How you hand it in: </span>
            {howToHandIn(h)}
          </p>
          {h.kind === 'upload' && h.picturesShow_md && (
            <p data-testid="project-pictures-show">
              <span className="font-semibold">What the pictures must show: </span>
              {h.picturesShow_md}
            </p>
          )}
          <details className="rounded-xl bg-panel px-4 py-3">
            <summary className="cursor-pointer font-semibold">How it is judged, and a checklist</summary>
            <ul className="mt-2 space-y-1 text-sm">
              {c.brief.criteria.map((r) => (
                <li key={r.criterion}>
                  {r.criterion} ({plural(r.points, 'point')}
                  {r.core ? ', the main one' : ''})
                </li>
              ))}
            </ul>
            <p className="mt-2 text-sm text-muted">
              A pass is {need} of {total} points, with the main one not missed.{' '}
              {h.kind === 'upload'
                ? 'An AI grader looks at your pictures twice, each time afresh, and the lower grade stands. A description in words is read by two separate AI graders in the same way.'
                : h.kind === 'code' && h.files
                  ? h.language === 'html'
                    ? 'Two separate AI graders read every file, and the lower grade stands. They read the page as you wrote it and do not see it drawn.'
                    : 'Two separate AI graders read every file, and the lower grade stands. The app does not run your program for them.'
                  : h.kind === 'code'
                  ? `Two separate AI graders read your ${h.language === 'sql' ? 'SQL' : 'program'}, and the lower grade stands. The app does not run it for them.`
                  : 'Two separate AI graders read it, and the lower grade stands.'}
            </p>
            <div className="mt-2 text-sm">
              <SafeMarkdown source={c.brief.self_check_md} />
            </div>
          </details>
        </div>
      )}

      {c.result && <Result result={c.result} />}

      {(c.state === 'ready' || c.state === 'not_yet') &&
        h &&
        (h.kind === 'upload' ? (
          <PictureForm skillId={skillId} levelKey={check.levelKey} h={h} again={again} busy={busy} refused={refused} handIn={(x) => submitProject.mutate(x)} last={last} />
        ) : h.kind === 'code' && h.files && isProjectFilesLanguage(h.language) ? (
          <FilesForm skillId={skillId} levelKey={check.levelKey} language={h.language} names={h.files} draft={h.draft} again={again} busy={busy} refused={refused} handIn={(x) => submitProject.mutate(x)} last={last} />
        ) : h.kind === 'code' && h.language ? (
          <CodeForm skillId={skillId} levelKey={check.levelKey} language={h.language} setupSql={h.setupSql} draft={h.draft} again={again} busy={busy} refused={refused} handIn={(x) => submitProject.mutate(x)} last={last} />
        ) : (
          <TextForm skillId={skillId} levelKey={check.levelKey} again={again} busy={busy} refused={refused} initial={c.result?.text ?? ''} draft={h.draft} submit={(text) => submit.mutate(text)} />
        ))}
      {c.state === 'grading' &&
        (c.error ? (
          <Notice tone="warn" title="Not graded yet">
            <p>{c.error}</p>
            <Button size="sm" className="mt-2" onClick={() => regrade.mutate()} disabled={regrade.isPending}>
              Grade it again
            </Button>
          </Notice>
        ) : c.job?.status === 'paused' ? (
          <Notice tone="warn" title="Waiting">
            {c.job.error ?? 'Waiting for the AI engine.'} Your project is saved, and the reading carries on by itself.
          </Notice>
        ) : (
          <p className="flex items-center gap-2 text-muted">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Being read against its rubric…
          </p>
        ))}
      <div aria-live="polite">{error && <Notice tone="danger">{error.message}</Notice>}</div>
    </div>
  );
}
