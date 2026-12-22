// The files of a level's project of several files: a row of buttons to switch between them, and
// the ways to add, rename and take away a file and to say which one a run starts in.
//
// Everything here is plain buttons and one text box, so all of it works from the keyboard with Tab,
// Enter and Space, and nothing depends on a pointer. Which file is open is said by `aria-pressed`
// and in words, never by color alone. After every change the keyboard's place is put on the file
// that is open, so it is never left on a button that has gone.
//
// A name is decided by code, the same way here and on the server (`projectFileNameProblem`): no
// folder, no "..", only the language's own endings.
import { FilePlus2, Pencil, Play, Trash2 } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { PROJECT_FILE_ENDINGS, PROJECT_FILES_MAX, projectFileNameProblem, projectFilesProblem, type ProjectFile, type ProjectFilesLanguage } from '@pace/core/project';
import { Button, Input } from '../ui';

export interface ProjectFileListProps {
  language: ProjectFilesLanguage;
  files: ProjectFile[];
  /** The file a run starts in; for a page with style sheets, the page. */
  entry: string;
  /** The file shown in the editor. */
  open: string;
  disabled?: boolean;
  onOpen: (name: string) => void;
  /** Every change to the set of files: the files, the entry file, and the file to show. */
  onChange: (files: ProjectFile[], entry: string, open: string) => void;
}

type Panel = null | 'add' | 'rename' | 'remove';

/** A free name for a new file: "helpers.py", then "file2.py", "file3.py"; for a page, "styles.css" first. */
function freeName(language: ProjectFilesLanguage, files: readonly ProjectFile[]): string {
  const ending = language === 'html' ? 'css' : PROJECT_FILE_ENDINGS[language][0]!;
  const taken = new Set(files.map((f) => f.name.toLowerCase()));
  const first = language === 'html' ? `styles.${ending}` : `helpers.${ending}`;
  if (!taken.has(first)) return first;
  for (let n = 2; n < 50; n++) if (!taken.has(`file${n}.${ending}`)) return `file${n}.${ending}`;
  return `file.${ending}`;
}

export function ProjectFileList({ language, files, entry, open, disabled, onOpen, onChange }: ProjectFileListProps) {
  const page = language === 'html';
  const [panel, setPanel] = useState<Panel>(null);
  const [name, setName] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  // Said once, politely, after a change: a screen reader hears what happened to the files.
  const [said, setSaid] = useState('');
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const focusOn = useRef<string | null>(null);
  const nameId = useId();
  const problemId = useId();
  const ruleId = useId();

  // After a change, the keyboard's place goes to the open file's button, once it is drawn.
  useEffect(() => {
    if (!focusOn.current) return;
    buttons.current.get(focusOn.current)?.focus();
    focusOn.current = null;
  });

  const close = (focus: string): void => {
    setPanel(null);
    setProblem(null);
    focusOn.current = focus;
  };
  const start = (which: Exclude<Panel, null>): void => {
    setProblem(null);
    setName(which === 'add' ? freeName(language, files) : open);
    setPanel(which);
  };

  const add = (): void => {
    const wanted = name.trim();
    const next = [...files, { name: wanted, content: '' }];
    const bad = projectFileNameProblem(language, wanted) ?? projectFilesProblem(language, next, entry, { draft: true });
    if (bad) return setProblem(bad);
    onChange(next, entry, wanted);
    setSaid(`Added ${wanted}. It is open in the editor.`);
    close(wanted);
  };
  const rename = (): void => {
    const wanted = name.trim();
    if (wanted === open) return close(open);
    const next = files.map((f) => (f.name === open ? { ...f, name: wanted } : f));
    const nextEntry = entry === open ? wanted : entry;
    const bad = projectFileNameProblem(language, wanted) ?? projectFilesProblem(language, next, nextEntry, { draft: true });
    if (bad) return setProblem(bad);
    onChange(next, nextEntry, wanted);
    setSaid(`${open} is now called ${wanted}.`);
    close(wanted);
  };
  const remove = (): void => {
    const next = files.filter((f) => f.name !== open);
    const first = next[0];
    if (!first) return;
    const nextEntry = entry === open ? first.name : entry;
    onChange(next, nextEntry, nextEntry);
    setSaid(`Took ${open} away.${entry === open ? ` A run now starts in ${nextEntry}.` : ''}`);
    close(nextEntry);
  };
  const startHere = (): void => {
    onChange(files, open, open);
    setSaid(`A run now starts in ${open}.`);
    focusOn.current = open;
  };

  const save = (): void => (panel === 'add' ? add() : rename());

  const full = files.length >= PROJECT_FILES_MAX;
  // The page of a page-and-style-sheets project is the project: it cannot be taken away, and it keeps its ending.
  const canRemove = files.length > 1 && !(page && open === entry);
  const endings = PROJECT_FILE_ENDINGS[language];
  const rule = page
    ? panel === 'rename' && open === entry
      ? 'Letters, digits and underscores, starting with a letter, ending in .html: this is the page.'
      : 'Letters, digits and underscores, starting with a letter, ending in .css: a style sheet.'
    : `Letters, digits and underscores, starting with a letter, ending in .${endings[0]}.`;

  return (
    <div className="space-y-2" data-testid="project-files">
      <div role="group" aria-label="Your files" className="flex flex-wrap items-center gap-2">
        {files.map((f) => {
          const isOpen = f.name === open;
          const isEntry = f.name === entry;
          return (
            <button
              key={f.name}
              ref={(el) => {
                if (el) buttons.current.set(f.name, el);
                else buttons.current.delete(f.name);
              }}
              type="button"
              aria-pressed={isOpen}
              disabled={disabled}
              onClick={() => {
                setPanel(null);
                setProblem(null);
                onOpen(f.name);
              }}
              data-testid="project-file"
              data-name={f.name}
              data-entry={isEntry}
              className={`inline-flex min-h-9 max-w-full items-center gap-2 rounded-full border px-3.5 text-sm font-semibold transition-colors focus:outline-none focus-visible:ring-4 focus-visible:ring-accent/25 disabled:cursor-not-allowed disabled:opacity-45 ${
                isOpen ? 'border-accent bg-accent-soft text-fg' : 'border-line bg-panel text-fg hover:border-fg/25 hover:bg-sunken'
              }`}
            >
              <span className="break-all font-mono">{f.name}</span>
              {isEntry && <span className="text-xs font-bold text-accent">{page ? 'the page' : 'run starts here'}</span>}
              {isOpen && <span className="sr-only">, open in the editor</span>}
            </button>
          );
        })}
        {!full && (
          <Button type="button" variant="ghost" size="sm" disabled={disabled} aria-expanded={panel === 'add'} onClick={() => (panel === 'add' ? close(open) : start('add'))} data-testid="project-file-add">
            <FilePlus2 className="size-4" aria-hidden /> Add a file
          </Button>
        )}
      </div>
      {full && (
        <p className="text-sm text-muted" data-testid="project-files-full">
          A project takes up to {PROJECT_FILES_MAX} files. Take one away to add another.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label={`What to do with ${open}`}>
        <Button type="button" size="sm" disabled={disabled} aria-expanded={panel === 'rename'} onClick={() => (panel === 'rename' ? close(open) : start('rename'))} data-testid="project-file-rename">
          <Pencil className="size-4" aria-hidden /> Rename {open}
        </Button>
        {!page && open !== entry && (
          <Button type="button" size="sm" disabled={disabled} onClick={startHere} data-testid="project-file-entry">
            <Play className="size-4" aria-hidden /> Start the run in {open}
          </Button>
        )}
        {canRemove && (
          <Button type="button" size="sm" disabled={disabled} aria-expanded={panel === 'remove'} onClick={() => (panel === 'remove' ? close(open) : start('remove'))} data-testid="project-file-remove">
            <Trash2 className="size-4" aria-hidden /> Take {open} away
          </Button>
        )}
      </div>

      {(panel === 'add' || panel === 'rename') && (
        // Not a form of its own: this sits inside the page's hand-in form, and a form may not hold another. Enter in the
        // box is taken here, so it names the file and never hands the project in; Esc puts the panel away.
        <div
          role="group"
          aria-label={panel === 'add' ? 'Add a file' : `Rename ${open}`}
          className="space-y-2 rounded-2xl border border-line bg-panel px-4 py-3.5"
          data-testid={panel === 'add' ? 'project-file-add-panel' : 'project-file-rename-panel'}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              close(open);
            } else if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
              e.preventDefault();
              save();
            }
          }}
        >
          <label className="block" htmlFor={nameId}>
            <span className="mb-1.5 block text-sm font-semibold">{panel === 'add' ? 'Name of the new file' : `New name for ${open}`}</span>
          </label>
          <Input
            id={nameId}
            autoFocus
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setProblem(null);
            }}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            maxLength={60}
            aria-invalid={problem ? true : undefined}
            aria-describedby={`${ruleId} ${problemId}`}
            className="font-mono"
            data-testid="project-file-name"
          />
          <p id={ruleId} className="text-sm text-muted">
            {rule}
          </p>
          <p id={problemId} className="text-sm text-danger" role="status" aria-live="polite" data-testid="project-file-problem">
            {problem}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="primary" size="sm" onClick={save} data-testid="project-file-save">
              {panel === 'add' ? 'Add the file' : 'Save the name'}
            </Button>
            <Button type="button" size="sm" onClick={() => close(open)} data-testid="project-file-cancel">
              Cancel
            </Button>
          </div>
        </div>
      )}
      {panel === 'remove' && (
        <div className="space-y-2 rounded-2xl border border-line bg-panel px-4 py-3.5" role="group" aria-label={`Take ${open} away?`} data-testid="project-file-remove-panel">
          <p>
            Take <span className="font-mono font-semibold">{open}</span> away? What is written in it goes with it.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="danger" size="sm" autoFocus onClick={remove} data-testid="project-file-remove-yes">
              Take it away
            </Button>
            <Button type="button" size="sm" onClick={() => close(open)} data-testid="project-file-remove-no">
              Keep it
            </Button>
          </div>
        </div>
      )}
      <p className="sr-only" role="status" aria-live="polite" data-testid="project-files-said">
        {said}
      </p>
    </div>
  );
}
