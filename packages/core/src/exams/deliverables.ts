// Which ways of handing in a project one level may use, what the builder is told about each
// (prompt 09, `deliverable_catalog`), and what code checks about the one a brief picked.
//
// The rule: a project is handed in the way the level's skill is practiced. A level whose ideas are
// taught by drawing or by uploading a picture may ask for pictures; a level taught by writing code
// may ask for a program; every level may ask for something written, and a level with neither gets
// only that, exactly as before.
import { ADDONS_AVAILABLE } from '../catalog';
import {
  criterionProblem,
  isProjectFilesLanguage,
  PROJECT_CODE_LANGUAGES,
  PROJECT_CODE_MAX,
  PROJECT_FILE_MAX,
  PROJECT_FILES_MAX,
  PROJECT_FILES_TOTAL_MAX,
  PROJECT_LANGUAGE_NAME,
  PROJECT_MAX_PICTURES,
  PROJECT_NOTE_MAX,
  PROJECT_RUN_MAX,
  PROJECT_WORDS_MAX,
  PROJECT_WORDS_MIN,
  projectFileNames,
  projectFilesProblem,
  SQL_IS_ONE_FILE,
  type DeliverableKindAvailable,
  type ProjectFilesLanguage,
  type ProjectLanguage,
} from './handin';
import type { CapstoneOutput, ProjectTables } from './schema';

/** The capability name a brief may put in `requires_capability` for each kind: the app's own add-on names. */
export const DELIVERABLE_CAPABILITY: Record<DeliverableKindAvailable, string | null> = { text: null, upload: 'upload_critique', code: 'code_runner' };

const PICTURE_TYPES = ['draw_canvas', 'upload_critique'];

/** True when some idea of the level is taught with one of these exercise types. */
export const levelTaughtBy = (nodes: readonly { exerciseTypes: readonly string[] | null }[], types: readonly string[]): boolean => nodes.some((n) => (n.exerciseTypes ?? []).some((t) => types.includes(t)));

/**
 * The kinds one level's project may be handed in as, from what its ideas are taught with. Always `text`, first.
 * `sqlTables`: the level's lessons have SQL exercises whose tables a project can run against. A query
 * needs its tables, so a level taught by SQL gets a program only then; with none, it gets a written project.
 */
export function levelDeliverables(nodes: readonly { exerciseTypes: readonly string[] | null }[], sqlTables = false): DeliverableKindAvailable[] {
  const code = levelTaughtBy(nodes, ['code']) || (sqlTables && levelTaughtBy(nodes, ['sql']));
  return [
    'text',
    ...(ADDONS_AVAILABLE.includes('upload_critique') && levelTaughtBy(nodes, PICTURE_TYPES) ? (['upload'] as const) : []),
    ...(ADDONS_AVAILABLE.includes('code_runner') && code ? (['code'] as const) : []),
  ];
}

/**
 * The languages a project may be written in: the ones this level's lessons asked for code in, or,
 * when no lesson's code is on record, every language a `code` exercise can have.
 */
export function projectLanguages(taught: readonly string[]): ProjectLanguage[] {
  const known = PROJECT_CODE_LANGUAGES.filter((l) => taught.includes(l));
  return known.length > 0 ? known : [...PROJECT_CODE_LANGUAGES];
}

export interface DeliverableCatalogEntry {
  kind: 'upload' | 'code';
  use_for: string;
  learner_does: string;
  fields: Record<string, string>;
  rules: string[];
  example: CapstoneOutput['deliverable'];
  /** For a program in SQL: the sets of tables a brief may name in `tables_id`. Present only when SQL is on offer. */
  tables?: ProjectTables[];
  /** For a program: the languages in which it may be several files, with the limits and how the files reach one another. Present only when one is on offer. */
  several_files?: { languages: ProjectFilesLanguage[]; max_files: number; max_characters_one_file: number; max_characters_all_files: number; how_files_reach_each_other: Record<string, string>; example: CapstoneOutput['deliverable'] };
}

/** How the files of a project reach one another in each language, for the builder: only what the code runner really does. */
const FILES_REACH: Record<ProjectFilesLanguage, string> = {
  python: 'Files end in .py. One file uses another with `import helpers` or `from helpers import total`, which loads helpers.py. A run starts in the entry file. A file may not have the name of a module of Python\'s own (json.py, random.py, string.py): the app refuses such a name, because the code runner could not run it.',
  javascript: 'Files end in .js and are ES modules. One file uses another with `import { total } from "./helpers.js"`, and helpers.js says `export function total…`. A run starts in the entry file. There is no `require`.',
  typescript: 'Files end in .ts and are ES modules. One file uses another with `import { total } from "./helpers"` (or "./helpers.ts"), and helpers.ts says `export function total…`. Types are stripped, not checked. A run starts in the entry file.',
  html: 'Exactly one page, ending in .html, named first; every other file is a style sheet ending in .css. The page uses a style sheet with `<link rel="stylesheet" href="styles.css">`. No script file: a page runs no script. A style sheet cannot `@import` another.',
};

/** The example of a project of several files, in the first language on offer that can be one. */
function filesExample(language: ProjectFilesLanguage): CapstoneOutput['deliverable'] {
  if (language === 'html') {
    return { kind: 'code', description_md: 'A one-page plant care card: the page in index.html, and all of its styling in styles.css, which the page links.', language, files: ['index.html', 'styles.css'], pictures_show_md: null, in_words_md: null };
  }
  const end = language === 'python' ? 'py' : language === 'typescript' ? 'ts' : 'js';
  return {
    kind: 'code',
    description_md: `A small program in two files: stats.${end} holds the functions that work out the lowest, the highest and the average of a list, and main.${end} imports them, applies them to the list written at its top, and prints each result with a label.`,
    language,
    files: [`main.${end}`, `stats.${end}`],
    pictures_show_md: null,
    in_words_md: null,
  };
}

/** What the builder is told about each way of handing in beyond text. Empty when text is the only one. */
export function deliverableCatalog(kinds: readonly DeliverableKindAvailable[], languages: readonly ProjectLanguage[], tables: readonly ProjectTables[] = []): DeliverableCatalogEntry[] {
  const sql = languages.includes('sql') && tables.length > 0;
  // Several files are offered only in a language whose files the code runner really runs together. A level taught by SQL
  // alone is told nothing of them, and is sent exactly what it was sent before.
  const several = languages.filter(isProjectFilesLanguage);
  const entries: DeliverableCatalogEntry[] = [
    {
      kind: 'upload',
      use_for: 'A project whose result is something to look at: a drawing, a diagram, a chart, a layout, a thing made by hand and photographed, a screenshot of work done in another program.',
      learner_does: `Makes the thing, then uploads one to ${PROJECT_MAX_PICTURES} pictures of it (PNG, JPEG or WebP; a photo or a screenshot) with a note of up to ${PROJECT_NOTE_MAX.toLocaleString('en-US')} characters. All the pictures are judged together, as one hand-in.`,
      fields: {
        description_md: 'What to hand in, for the learner: what to make and what to take pictures of.',
        pictures_show_md: 'What the pictures must show, so that every rubric criterion can be judged from them: which views, which parts, what must be readable. Required.',
        in_words_md:
          'The same project for a learner who cannot make or photograph it: a request to describe the finished work in words, exactly enough that someone else could make it from the description. Required. It is judged by the same rubric and the same pass mark, so it must ask for the same work at the same difficulty, never an easier task.',
        language: 'null.',
      },
      rules: [
        'Every rubric criterion is something that can be seen in a still picture, or read in the short note. Nothing that needs sound, movement or a time taken: the app refuses such a criterion.',
        'Every rubric criterion has a `description` of what full credit looks like in the pictures.',
        'The same rubric judges the description in words, so each criterion must also be something a careful description can show.',
        `Ask for no more than ${PROJECT_MAX_PICTURES} pictures. Do not ask for a picture of the learner, of other people, or of anything private.`,
        'Use `requires_capability: "upload_critique"`, or null.',
      ],
      example: {
        kind: 'upload',
        description_md: 'Your finished floor plan, drawn to scale on paper or in any drawing program.',
        pictures_show_md: 'The whole plan in one picture, with every room label and the scale bar readable. If the labels are too small to read there, add a closer picture of each half.',
        in_words_md:
          'If you cannot draw or photograph the plan, describe it in words instead: the outline and its measurements, each room with its size and what it joins, where every door and window goes, and the scale you would draw it at. Write it so exactly that someone else could draw the same plan from your words.',
        language: null,
      },
    },
    {
      kind: 'code',
      use_for: 'A project whose result is a small working program or web page.',
      learner_does: `Writes one program of up to ${PROJECT_CODE_MAX.toLocaleString('en-US')} characters in the app's editor, may run it there as often as they like, and hands it in. It is read as written work by two graders. The app never runs it; if the learner ran it, the graders are also shown the first ${PROJECT_RUN_MAX.toLocaleString('en-US')} characters of what that run printed, marked as the learner's own run and not as proof.`,
      fields: {
        description_md: 'What to hand in, for the learner: what the program must do, in plain words.',
        language: `One of: ${languages.join(', ')}. "html" is one HTML document with its CSS in a <style> block.${sql ? ' "sql" is one or more statements in SQLite\'s SQL, run against the tables named in `tables_id`.' : ''}`,
        pictures_show_md: 'null.',
        in_words_md: 'null.',
        ...(sql
          ? {
              tables_id: 'For "sql": the `id` of one entry of `tables` below, the tables the learner\'s queries run against. Null for every other language.',
              setup_sql: 'Leave it out. The app copies the tables you named into the brief, and shows them to the learner and to the graders.',
            }
          : {}),
        ...(several.length > 0
          ? {
              files: `Leave it out, or null, for a project of one file. For a project of several files (only in ${several.join(', ')}): the names the project starts with, two to ${PROJECT_FILES_MAX} of them, the entry file first. See \`several_files\`.`,
            }
          : {}),
      },
      rules: [
        'Every rubric criterion is something a grader can judge by reading the program: what it does, how it is put together, which cases it handles. Nothing that needs a screenshot, a place it was put online, other people trying it, or a measured speed: the app refuses such a criterion.',
        'Every rubric criterion has a `description` of what full credit looks like in the program.',
        `The whole project fits in one file of ${PROJECT_CODE_MAX.toLocaleString('en-US')} characters. It has no network, no files and no packages beyond the language itself: Python has its standard library only; JavaScript and TypeScript have the language only; an html page has no scripts and nothing loaded from elsewhere.`,
        'The program reads no input while it runs: anything it works on is written into the program.',
        ...(sql
          ? [
              'A project in SQL runs against one of the sets of tables in `tables`, and no other. They are the tables of this level\'s own lessons, where they were run in the code runner before the lesson was published. Write no tables of your own, and ask only about tables and columns that set really has.',
              'In SQL, say in `description_md` which questions the queries must answer. The learner may write several statements; a run shows the rows of the last query only, so the graders judge the queries by reading them.',
            ]
          : []),
        ...(several.length > 0
          ? [
              `A project may be several files only in ${several.join(', ')}, because those are the languages whose files the code runner runs together${languages.includes('sql') ? `; ${SQL_IS_ONE_FILE}` : ''}. Ask for several files only when the work is naturally in parts (a file of helpers and a program that uses it; a page and its style sheet), and then name them in \`files\`, the entry file first. The app refuses \`files\` in any other language, more than ${PROJECT_FILES_MAX} names, and a name that is not letters, digits and underscores with the language's own ending.`,
              `A project of several files is smaller, not larger: at most ${PROJECT_FILES_TOTAL_MAX.toLocaleString('en-US')} characters over all its files and ${PROJECT_FILE_MAX.toLocaleString('en-US')} in one, because the graders read every file in one reading. Say in \`description_md\` what belongs in which file. The learner may add, rename and take away files, so word the rubric around what the program does and how its parts are divided, never around a file being called a certain name.`,
            ]
          : []),
        'Use `requires_capability: "code_runner"`, or null. A learner whose code runner will not start can still hand the program in.',
      ],
      // The example is in the first language on offer. Where that is SQL (a level taught by SQL only), it is an example in SQL, naming a set of tables.
      example:
        sql && languages[0] === 'sql'
          ? {
              kind: 'code',
              description_md: 'Two queries about the tables named in `tables_id`: one that lists every row of one table in a stated order, and one that counts them.',
              language: 'sql',
              tables_id: tables[0]!.id,
              pictures_show_md: null,
              in_words_md: null,
            }
          : {
              kind: 'code',
              description_md: 'One Python program that reads the list of scores written at its top and prints the lowest, the highest and the average, each on its own line with a label.',
              language: languages.find((l) => l !== 'sql') ?? 'python',
              pictures_show_md: null,
              in_words_md: null,
            },
      ...(sql ? { tables: [...tables] } : {}),
      ...(several.length > 0
        ? {
            several_files: {
              languages: several,
              max_files: PROJECT_FILES_MAX,
              max_characters_one_file: PROJECT_FILE_MAX,
              max_characters_all_files: PROJECT_FILES_TOTAL_MAX,
              how_files_reach_each_other: Object.fromEntries(several.map((l) => [l, FILES_REACH[l]])),
              example: filesExample(several[0]!),
            },
          }
        : {}),
    },
  ];
  return entries.filter((e) => kinds.includes(e.kind));
}

/** Code's checks on the deliverable a brief picked, and on whether its rubric can be judged from that kind of hand-in. */
export function checkDeliverable(cap: CapstoneOutput, kinds: readonly DeliverableKindAvailable[], languages: readonly ProjectLanguage[], issues: string[], tables: readonly ProjectTables[] = []): void {
  const d = cap.deliverable;
  const at = 'capstone.deliverable';
  if (!(kinds as readonly string[]).includes(d.kind)) {
    const why =
      d.kind === 'upload' ? '; pictures are for a level that is taught by drawing or by uploading a picture' : d.kind === 'code' ? '; a program is for a level that is taught by writing code' : '';
    issues.push(`${at}.kind: only ${kinds.join(', ')} can be handed in and graded on this device${why}`);
    return;
  }
  const kind = d.kind as DeliverableKindAvailable;
  const set = (v: string | null | undefined): v is string => typeof v === 'string' && v.trim().length > 0;
  // A level with nothing but text was never told of the other kinds' fields, and a brief for it is checked as it always was:
  // a field left over from another kind is refused only where another kind was on offer.
  const more = kinds.length > 1;
  if (kind === 'code') {
    if (!d.language) issues.push(`${at}.language: a program names its language; use one of ${languages.join(', ')}`);
    else if (!languages.includes(d.language)) issues.push(`${at}.language: "${d.language}" is not a language this level's lessons use; use ${languages.map((l) => `${l} (${PROJECT_LANGUAGE_NAME[l]})`).join(' or ')}`);
  } else if (more && d.language != null) issues.push(`${at}.language: only a "code" deliverable has a language; use null`);
  // A project in SQL runs against tables that were already run in the sandbox, in one of this level's lessons: it names
  // them, and never brings its own. The app copies them into the brief, so a copy that is there must be that very set.
  if (kind === 'code' && d.language === 'sql') {
    const named = tables.find((t) => t.id === d.tables_id);
    if (!named) issues.push(`${at}.tables_id: a project in SQL names the tables its queries run against; use one of ${tables.map((t) => `"${t.id}"`).join(', ') || '(none on offer: use another language or kind)'}`);
    else if (d.setup_sql != null && d.setup_sql !== named.setup_sql) issues.push(`${at}.setup_sql: leave this out; the app copies the tables named in tables_id, and a project cannot bring tables of its own`);
  } else if (more) {
    if (d.tables_id != null) issues.push(`${at}.tables_id: only a program in "sql" names tables; use null`);
    if (d.setup_sql != null) issues.push(`${at}.setup_sql: only a program in "sql" has tables; leave it out`);
  }
  // Several files only where they can be handed in: in a language whose files the code runner runs together, a few of
  // them, each with a name code allows. A brief that asks for anything else is refused here, before it is published.
  if (kind === 'code' && d.files != null) {
    const names = d.files;
    if (d.language === 'sql') issues.push(`${at}.files: ${SQL_IS_ONE_FILE}; leave files out`);
    else if (d.language && isProjectFilesLanguage(d.language) && languages.includes(d.language)) {
      const problem = names.length < 2 ? null : projectFilesProblem(d.language, names.map((name) => ({ name, content: '' })), names[0]!, { draft: true });
      if (names.length < 2) issues.push(`${at}.files: a project of several files names at least two files, the entry file first; for a project of one file, leave files out`);
      else if (problem) issues.push(`${at}.files: ${problem} Name two to ${PROJECT_FILES_MAX} files, ${d.language === 'html' ? 'the page first' : 'the entry file first'}; for a project of one file, leave files out`);
    }
  } else if (more && kind !== 'code' && d.files != null) issues.push(`${at}.files: only a "code" deliverable has files; use null`);
  if (kind === 'upload') {
    if (!set(d.pictures_show_md)) issues.push(`${at}.pictures_show_md: say what the pictures must show, so that every criterion can be judged from them`);
    if (!set(d.in_words_md)) issues.push(`${at}.in_words_md: write the same project for a learner who cannot make or photograph it, to be described in words and judged by the same rubric, so that nobody is stopped`);
    else if (d.in_words_md.trim().length < 80) issues.push(`${at}.in_words_md: too short to ask for the same work; say what the description must cover (the learner must write at least ${PROJECT_WORDS_MIN} characters)`);
  } else if (more) {
    if (d.pictures_show_md != null) issues.push(`${at}.pictures_show_md: only an "upload" deliverable has this; use null`);
    if (d.in_words_md != null) issues.push(`${at}.in_words_md: only an "upload" deliverable has this; use null`);
  }
  // A capability, when one is named, is the one this kind of hand-in uses. (A name that is not on offer at all is refused by the caller, as it always was.)
  const own = DELIVERABLE_CAPABILITY[kind];
  const named = cap.requires_capability;
  if (named !== null && named !== own && kinds.some((k) => DELIVERABLE_CAPABILITY[k] === named)) {
    issues.push(`capstone.requires_capability: a "${kind}" deliverable ${own ? `uses "${own}"; name that, or null` : 'needs no capability; use null'}`);
  }
  for (const r of cap.rubric) {
    const problem = criterionProblem(kind, r);
    if (problem) issues.push(`capstone.rubric.${r.id}: ${problem}`);
  }
}

/** What the reviewer is told about a brief's hand-in and what code checked of it (prompt 11, `tool_results`). Null for a written project. */
export function deliverableReview(d: CapstoneOutput['deliverable']): { deliverable: string; hand_in: Record<string, unknown>; rubric_fit: string; not_checked_by_code: string[] } | null {
  if (d.kind === 'upload') {
    return {
      deliverable:
        'pictures of the work, with a short note in words. An image grader judges all the pictures together against the rubric, twice, and the lower grade stands. A learner who cannot make or photograph the work describes it in words instead (`deliverable.in_words_md`); two text graders judge that description by the same rubric and the same pass mark',
      hand_in: { kind: 'upload', pictures: `1 to ${PROJECT_MAX_PICTURES}`, note_max_characters: PROJECT_NOTE_MAX, in_words_characters: `${PROJECT_WORDS_MIN} to ${PROJECT_WORDS_MAX}` },
      rubric_fit: 'the brief says what the pictures must show and carries the project in words; every criterion has a description of full credit; no criterion is worded around sound, movement or a time taken',
      not_checked_by_code: [
        'whether every criterion can really be seen in a still picture of this work, or read in the short note',
        'whether `pictures_show_md` asks for pictures from which every criterion can be judged',
        'whether `in_words_md` asks for the same work at the same difficulty, and could not be answered well without doing the work',
      ],
    };
  }
  if (d.kind === 'code' && d.language === 'sql') {
    return {
      deliverable:
        'SQL (SQLite) written in the app\'s editor, about the tables in `deliverable.setup_sql`. The app never runs it: two graders read the queries as written work against the rubric, with those tables in front of them, and the lower grade stands. If the learner ran the queries in their own window, the graders are also shown the rows the last query gave, marked as the learner\'s own run and not as proof',
      hand_in: { kind: 'code', language: 'sql', max_characters: PROJECT_CODE_MAX, tables: 'the set named in `tables_id`, copied by the app from one of this level\'s lessons, where it was run in the code runner before that lesson was published', runs: 'in the learner\'s own window only, optional; a run shows the rows of the last query' },
      rubric_fit: 'the tables are a set this level\'s lessons use; every criterion has a description of full credit; no criterion is worded around a screenshot, a place online, other people trying it or a measured speed',
      not_checked_by_code: [
        'whether the brief asks only about tables and columns that `setup_sql` really has',
        'whether every criterion can be judged by reading the queries, without running them',
        `whether the queries asked for fit in ${PROJECT_CODE_MAX.toLocaleString('en-US')} characters`,
      ],
    };
  }
  const files = projectFileNames(d);
  if (files && d.language) {
    const page = d.language === 'html';
    return {
      deliverable: `a program in ${PROJECT_LANGUAGE_NAME[d.language]} made of several files, written in the app's editor. The app never runs it: two graders read every file as written work against the rubric, in one reading each, and the lower grade stands. ${page ? 'The learner sees the page drawn, with its style sheets applied, in their own window; the graders read its text and do not see it drawn' : "If the learner ran it in their own window, the graders are also shown what that run printed, marked as the learner's own run and not as proof"}`,
      hand_in: {
        kind: 'code',
        language: d.language,
        files_the_brief_starts_with: files,
        max_files: PROJECT_FILES_MAX,
        max_characters_one_file: PROJECT_FILE_MAX,
        max_characters_all_files: PROJECT_FILES_TOTAL_MAX,
        file_names: 'letters, digits and underscores with the ending of the language; the learner may add, rename and take away files',
        runs: page
          ? "none: the page is drawn in the learner's own window with the style sheets it links; it runs no script and loads nothing from elsewhere"
          : "in the learner's own window only, optional; a run starts in the entry file, with the other files beside it for it to import; no network, no packages beyond the language, no input while running",
      },
      rubric_fit: `the language is one this level's lessons use and one whose files the code runner runs together; the files are at most ${PROJECT_FILES_MAX}, with names the app allows; every criterion has a description of full credit; no criterion is worded around a screenshot, a place online, other people trying it or a measured speed`,
      not_checked_by_code: [
        'whether every criterion can be judged by reading the files, without running them',
        `whether the project fits in ${PROJECT_FILES_TOTAL_MAX.toLocaleString('en-US')} characters over all its files, with at most ${PROJECT_FILE_MAX.toLocaleString('en-US')} in one, and needs nothing the code runner lacks`,
        'whether the work is naturally in several files, and the brief says what belongs in which',
        'whether any criterion depends on a file having a certain name, which the learner may change',
      ],
    };
  }
  if (d.kind === 'code') {
    return {
      deliverable: `one program in ${d.language ? PROJECT_LANGUAGE_NAME[d.language] : 'the named language'}, written in the app's editor. The app never runs it: two graders read it as written work against the rubric, and the lower grade stands. If the learner ran it in their own window, the graders are also shown what that run printed, marked as the learner's own run and not as proof`,
      hand_in: { kind: 'code', language: d.language ?? null, max_characters: PROJECT_CODE_MAX, runs: 'in the learner\'s own window only, optional; no network, no files, no packages beyond the language, no input while running' },
      rubric_fit: 'the language is one this level\'s lessons use; every criterion has a description of full credit; no criterion is worded around a screenshot, a place online, other people trying it or a measured speed',
      not_checked_by_code: [
        'whether every criterion can be judged by reading the program, without running it',
        `whether the project fits in one file of ${PROJECT_CODE_MAX.toLocaleString('en-US')} characters and needs nothing the code runner lacks`,
      ],
    };
  }
  return null;
}
