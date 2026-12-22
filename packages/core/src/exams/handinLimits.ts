// The limits of a project hand-in, and the languages a project may be written in. This file
// imports nothing, so the web app can load it by itself as `@pace/core/project`; the rest of the
// hand-in rules (`handin.ts`) take them from here.

/**
 * How many pictures one hand-in may hold. They all go to the grader in one call, twice. Four
 * stored pictures are at most 12 MB, about 16 MB once written as text for the engine, which is
 * half of what one request may carry; and every picture more is one more thing the reader has to
 * hold against the rubric at once.
 */
export const PROJECT_MAX_PICTURES = 4;
/** The note that goes with the pictures: what they show, in a few sentences. */
export const PROJECT_NOTE_MAX = 1000;
/** A written project. As it always was. */
export const PROJECT_TEXT_MAX = 8000;
/**
 * A description that stands in for pictures has to be long enough to show the work. It is a floor,
 * not a measure: the rubric decides.
 */
export const PROJECT_WORDS_MIN = 200;
/** A program is at most as long as a grader reads (`grading/receipts.ts`), so nothing handed in goes unread. */
export const PROJECT_CODE_MAX = 6000;
/** A description given in place of pictures, for the same reason. */
export const PROJECT_WORDS_MAX = 6000;
/** How much of what a run printed is kept, of each stream. */
export const PROJECT_RUN_MAX = 2000;
/**
 * A draft of a program may be longer than a program that can be handed in, so that nothing typed is
 * lost while it is being cut down. Past this the draft is not kept, and the page says so.
 */
export const PROJECT_DRAFT_CODE_MAX = 20_000;
/** The tables a project in SQL runs against are at most this long, so that the learner and the graders can read them whole. */
export const PROJECT_TABLES_MAX = 3000;

/**
 * The languages a project may be written in: the ones a `code` exercise has (`code/schema.ts`),
 * and SQL, which has an exercise type of its own. A test keeps the lists in step.
 */
export const PROJECT_CODE_LANGUAGES = ['python', 'javascript', 'typescript', 'html'] as const;
export const PROJECT_LANGUAGES = [...PROJECT_CODE_LANGUAGES, 'sql'] as const;
export type ProjectLanguage = (typeof PROJECT_LANGUAGES)[number];
export const PROJECT_LANGUAGE_NAME: Record<ProjectLanguage, string> = { python: 'Python', javascript: 'JavaScript', typescript: 'TypeScript', html: 'HTML and CSS', sql: 'SQL' };

// ---- A project handed in as several files ----

/**
 * The languages in which a project can be several files, because the code runner really runs the
 * files together (`apps/sandbox`):
 *
 *   python      the files are written into the interpreter's own in-memory file system, and
 *               `import helpers` loads `helpers.py` as Python itself does;
 *   javascript  the files are ES modules, and `import { f } from './helpers.js'` is resolved by
 *               QuickJS's own module system from the files of the hand-in and from nowhere else;
 *   typescript  the same, after the types are stripped from each file;
 *   html        one page and its style sheets: `<link rel="stylesheet" href="styles.css">` is given
 *               the file of that name before the page is drawn. A page still runs no script.
 *
 * SQL is not among them. SQLite has no statement by which one file brings in another (`.read`
 * belongs to the sqlite3 command-line program, not to the language), so "several files" could only
 * be the app gluing them into one script, which is one file under several names.
 */
export const PROJECT_FILES_LANGUAGES = ['python', 'javascript', 'typescript', 'html'] as const;
export type ProjectFilesLanguage = (typeof PROJECT_FILES_LANGUAGES)[number];
export const isProjectFilesLanguage = (language: unknown): language is ProjectFilesLanguage => (PROJECT_FILES_LANGUAGES as readonly unknown[]).includes(language);
/** Why a project in SQL is one file, in words for the builder. */
export const SQL_IS_ONE_FILE = 'a project in SQL is one file: SQL has no way for one file to bring in another, so the code runner could not run several together';

/** How many files one project may be. Few enough that a grader can hold them all against the rubric at once. */
export const PROJECT_FILES_MAX = 5;
/** The longest one file may be. */
export const PROJECT_FILE_MAX = 4000;
/**
 * The most all the files may hold together. A grader reads at most `PROJECT_CODE_MAX` characters of
 * a hand-in (`grading/receipts.ts`), and the files reach it as one text with a line that names each
 * (`projectFilesText`). This leaves room for those lines at their longest, so that every file is
 * read whole: a test builds the longest text there can be and measures it.
 */
export const PROJECT_FILES_TOTAL_MAX = 5400;
/** The longest a file's name may be before its ending. */
export const PROJECT_FILE_STEM_MAX = 30;
/** The endings a file may have, by language. For a page: the page itself, and style sheets. */
export const PROJECT_FILE_ENDINGS: Record<ProjectFilesLanguage, readonly string[]> = { python: ['py'], javascript: ['js'], typescript: ['ts'], html: ['html', 'css'] };
/** The name a project's first file starts with, where the brief names none. */
export const PROJECT_ENTRY_NAME: Record<ProjectFilesLanguage, string> = { python: 'main.py', javascript: 'main.js', typescript: 'main.ts', html: 'index.html' };

export interface ProjectFile {
  name: string;
  content: string;
}

/** Words Python keeps for itself: a file named after one could never be imported. */
const PYTHON_KEYWORDS = new Set(
  'False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield'.split(' '),
);

/**
 * The names of Python's own modules in the runner (Pyodide 314.0.7, Python 3.14.2): its standard library, and the few
 * names the runner itself loads or blocks. A file of a project may not have one of these names: one
 * that is already loaded would win over the file, and one that is not would lose to it, so the
 * program would not mean what it says, and the runner refuses to run it. The list is here so that
 * the same name is refused in a brief, in the editor and at the hand-in, before anybody runs
 * anything. A browser test asks the real runner for its list and compares the two.
 */
export const PYTHON_OWN_MODULES: ReadonlySet<string> = new Set(
  (
    'abc annotationlib antigravity argparse array ast asyncio atexit base64 bdb binascii bisect builtins bz2 cProfile calendar cmath cmd code codecs codeop ' +
    'collections colorsys compileall compression concurrent configparser contextlib contextvars copy copyreg csv ctypes curses dataclasses datetime dbm ' +
    'decimal difflib dis doctest email encodings ensurepip enum errno faulthandler fcntl filecmp fileinput fnmatch fractions ftplib functools gc ' +
    'genericpath getopt getpass gettext glob graphlib grp gzip hashlib heapq hmac html http idlelib imaplib importlib inspect io ipaddress itertools js ' +
    'json keyword linecache locale logging lzma mailbox marshal math micropip mimetypes mmap modulefinder msvcrt multiprocessing netrc nt ntpath nturl2path ' +
    'numbers opcode operator optparse os pathlib pdb pickle pickletools pkgutil platform plistlib poplib posix posixpath pprint profile pstats pty pwd ' +
    'py_compile pyclbr pydoc pydoc_data pyexpat pyodide pyodide_js queue quopri random re readline reprlib resource rlcompleter runpy sched secrets select ' +
    'selectors shelve shlex shutil signal site smtplib socket socketserver sqlite3 sre_compile sre_constants sre_parse ssl stat statistics string ' +
    'stringprep struct subprocess symtable sys sysconfig syslog tabnanny tarfile tempfile termios textwrap this threading time timeit tkinter token ' +
    'tokenize tomllib trace traceback tracemalloc tty turtle turtledemo types typing unicodedata unittest urllib uuid venv warnings wave weakref webbrowser ' +
    'winreg winsound wsgiref xml xmlrpc zipapp zipfile zipimport zlib zoneinfo'
  ).split(/\s+/),
);

const endingOf = (name: string): string => name.slice(name.lastIndexOf('.') + 1);
const endingsInWords = (language: ProjectFilesLanguage): string => PROJECT_FILE_ENDINGS[language].map((e) => `.${e}`).join(' or ');

/**
 * Why a file may not have this name, in words for the learner, or null when it may. Decided by
 * code, the same way in the editor and on the server. A name is letters, digits and underscores,
 * starting with a letter, then one of the language's endings: so it can hold no folder, no "..",
 * no space and nothing a file system or an import could read as anything but a plain name.
 */
export function projectFileNameProblem(language: ProjectFilesLanguage, name: unknown): string | null {
  const rule = `A file name here is letters, digits and underscores, starting with a letter, and ends in ${endingsInWords(language)}.`;
  if (typeof name !== 'string' || name.length === 0) return `Give the file a name. ${rule}`;
  if (name.length > PROJECT_FILE_STEM_MAX + 5) return `That name is too long: use at most ${PROJECT_FILE_STEM_MAX} characters before the ending.`;
  const m = /^([A-Za-z][A-Za-z0-9_]*)\.([a-z]+)$/.exec(name);
  if (!m) return /[\\/]|\.\./.test(name) ? `A file name cannot hold a folder or "..". ${rule}` : rule;
  const [, stem, ending] = m as unknown as [string, string, string];
  if (!PROJECT_FILE_ENDINGS[language].includes(ending)) return `A file in this project ends in ${endingsInWords(language)}.`;
  if (stem.length > PROJECT_FILE_STEM_MAX) return `That name is too long: use at most ${PROJECT_FILE_STEM_MAX} characters before the ending.`;
  if (language === 'python' && PYTHON_KEYWORDS.has(stem)) return `"${stem}" is a word Python keeps for itself, so a file of that name could not be imported. Choose another name.`;
  if (language === 'python' && PYTHON_OWN_MODULES.has(stem)) return `Python has a module of its own called "${stem}", so a file of that name would be confused with it. Choose another name.`;
  return null;
}

const count = (n: number): string => n.toLocaleString('en-US');

/**
 * Why a set of files cannot be a project, in words for the learner, or null when it can. The same
 * rules decide what the editor allows, what a draft may keep (`draft: true`: a file may still be
 * empty, and the files may still be longer than can be handed in) and what the server takes.
 */
export function projectFilesProblem(language: ProjectFilesLanguage, files: readonly ProjectFile[], entry: string, opts: { draft?: boolean } = {}): string | null {
  if (!Array.isArray(files) || files.length === 0) return 'A project needs at least one file.';
  if (files.length > PROJECT_FILES_MAX) return `A project takes up to ${PROJECT_FILES_MAX} files. Take ${files.length - PROJECT_FILES_MAX === 1 ? 'one' : String(files.length - PROJECT_FILES_MAX)} away.`;
  const seen = new Set<string>();
  for (const f of files) {
    if (typeof f?.name !== 'string' || typeof f.content !== 'string') return 'A file has a name and what is written in it.';
    const bad = projectFileNameProblem(language, f.name);
    if (bad) return `“${String(f.name).slice(0, 60)}” can't be used as a file name. ${bad}`;
    // Two names that differ only in capitals are one file on many computers, and two on others.
    if (seen.has(f.name.toLowerCase())) return `Two files are called “${f.name}”. Give each file its own name.`;
    seen.add(f.name.toLowerCase());
  }
  if (!files.some((f) => f.name === entry)) return language === 'html' ? 'A project of this kind has one page (a file ending in .html).' : 'Say which file the run starts in: it must be one of the files.';
  if (language === 'html') {
    const pages = files.filter((f) => endingOf(f.name) === 'html');
    if (pages.length !== 1) return 'A project of this kind has exactly one page (a file ending in .html). Its other files are style sheets (.css).';
    if (endingOf(entry) !== 'html') return 'The page (the file ending in .html) is the file the project starts from.';
  }
  if (opts.draft) return null;
  for (const f of files) {
    if (f.content.trim().length === 0) return `“${f.name}” is empty. Write something in it, or take the file away.`;
    if (f.content.length > PROJECT_FILE_MAX) return `“${f.name}” is ${count(f.content.length - PROJECT_FILE_MAX)} characters too long: one file takes up to ${count(PROJECT_FILE_MAX)}.`;
  }
  const total = files.reduce((sum, f) => sum + f.content.length, 0);
  if (total > PROJECT_FILES_TOTAL_MAX) return `Your files are ${count(total - PROJECT_FILES_TOTAL_MAX)} characters too long together: a project takes up to ${count(PROJECT_FILES_TOTAL_MAX)} characters over all its files, which is as much as the graders read.`;
  return null;
}

/** A draft of several files is kept up to this many characters over all of them, as a draft of one program is. */
export const PROJECT_DRAFT_FILES_TOTAL_MAX = PROJECT_DRAFT_CODE_MAX;

/**
 * The names a brief's project starts with, when it is handed in as several files: the entry file
 * first. Null for a brief of one file, and for anything that could not be several files, so that a
 * brief written before there was a choice, or one that slipped past the checks, is one file.
 */
export function projectFileNames(deliverable: { kind?: unknown; language?: unknown; files?: unknown } | null | undefined): string[] | null {
  const d = deliverable;
  if (d?.kind !== 'code' || !isProjectFilesLanguage(d.language) || !Array.isArray(d.files) || d.files.length === 0) return null;
  const files = (d.files as unknown[]).map((name) => ({ name: String(name), content: '' }));
  return projectFilesProblem(d.language, files, files[0]!.name, { draft: true }) === null ? files.map((f) => f.name) : null;
}
