// What the lesson builder is told about the code exercise types (prompt 08, `code_catalog`).
// Each entry says what the type is for, what its fields mean, the rules code checks, and gives one
// complete example. The examples are real: a test checks that each passes the schema and the rules.
import { HINT_RUNGS } from '../content/exercise';
import { DATA_TIME_MS, DEFAULT_LIMITS, RUNTIME_START_MS } from './protocol';
import { CODE_LANGUAGES, type CodeExercise, type SqlExercise } from './schema';

const hints = (texts: [string, string, string, string]) => HINT_RUNGS.map((rung, i) => ({ rung, text_md: texts[i]! }));
const common = { difficulty: 3, assets: [], accept: [], rubric: [], distractor_feedback: [], misconception_tags: [], solicit_explanation: false, sources: [], est_minutes: 4 };

export const CODE_EXAMPLE: CodeExercise = {
  ...common,
  id: 'e7',
  node_id: 'n3',
  type: 'code',
  language: 'python',
  prompt_md: 'Write a function `count_vowels(text)` that returns how many vowels (a, e, i, o, u) are in `text`. Upper and lower case both count.',
  starter_code: 'def count_vowels(text):\n    # Your code here\n    pass\n',
  data_task: false,
  tests: [
    { id: 't1', name: 'counts the vowels in a plain word', hidden: false, kind: 'expression', expr: "count_vowels('banana')", expect: '3' },
    { id: 't2', name: 'counts capital letters too', hidden: false, kind: 'expression', expr: "count_vowels('AREA')", expect: '3' },
    { id: 't3', name: 'gives 0 for an empty string', hidden: true, kind: 'expression', expr: "count_vowels('')", expect: '0' },
  ],
  answer: {
    solution_code: "def count_vowels(text):\n    return sum(1 for ch in text.lower() if ch in 'aeiou')\n",
    mutants: [
      { id: 'm1', code: "def count_vowels(text):\n    return sum(1 for ch in text if ch in 'aeiou')\n", note: 'Forgets capital letters.' },
      { id: 'm2', code: "def count_vowels(text):\n    return sum(1 for ch in text.lower() if ch in 'aeio')\n", note: 'Leaves out the letter u.' },
    ],
  },
  hints: hints([
    'Say in your own words what has to be counted.',
    'Think about how to look at one letter at a time.',
    'Go through the letters; for each one, decide whether it belongs to the group you are counting.',
    'Make the text lower case first, then count the letters that are in the group of vowels.',
  ]),
  explanation_md: 'Lower-casing first means one check covers both cases. Then each letter is tested against the five vowels and the matches are counted.',
};

export const SQL_EXAMPLE: SqlExercise = {
  ...common,
  id: 'e9',
  node_id: 'n4',
  type: 'sql',
  prompt_md: 'List the title of every book published after 2000, earliest first.',
  setup_sql: "CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT, year INTEGER);\nINSERT INTO books VALUES (1, 'Dune', 1965), (2, 'Atonement', 2001), (3, 'Wolf Hall', 2009);",
  starter_code: 'SELECT title FROM books;',
  check_sql: null,
  ordered: true,
  tests: [
    { id: 't1', name: 'the books in the table above', hidden: false, setup_sql: '' },
    { id: 't2', name: 'a book from exactly 2000, and newer books added out of order', hidden: true, setup_sql: "INSERT INTO books VALUES (4, 'White Teeth', 2000), (5, 'Piranesi', 2020), (6, 'Gilead', 2004);" },
  ],
  answer: {
    solution_sql: 'SELECT title FROM books WHERE year > 2000 ORDER BY year;',
    mutants: [
      { id: 'm1', code: 'SELECT title FROM books WHERE year >= 2000 ORDER BY year;', note: 'Includes the year 2000 itself.' },
      { id: 'm2', code: 'SELECT title FROM books WHERE year > 2000;', note: 'Leaves out the sort.' },
    ],
  },
  hints: hints([
    'Which rows are wanted, and in what order?',
    'One part of the query picks the rows; another puts them in order.',
    'Filter on the year first, then sort what is left.',
    'Use WHERE with a comparison on year, and ORDER BY on the same column.',
  ]),
  explanation_md: '`WHERE year > 2000` keeps only the later books, and `ORDER BY year` puts the earliest first.',
};

export interface CodeCatalogEntry {
  type: 'code' | 'sql';
  use_for: string;
  learner_does: string;
  fields: Record<string, string>;
  rules: string[];
  example: CodeExercise | SqlExercise;
}

const SHARED_RULES = [
  'The reference solution is run against the tests in a browser sandbox before the lesson is published. If it fails any test, the lesson is refused.',
  'Every broken solution in answer.mutants is run too, and each must fail at least one test. Write the tests so that they do: cover the edge cases the broken solutions get wrong.',
  'The starter code is run as well and must not pass every test.',
  'At least one test is visible (hidden: false), so the learner can see what is asked. Hidden tests are still run and counted.',
  'rubric and accept are empty: the tests are the grade. All tests passed is a full answer.',
  'As a practice item it has exactly four hints, and no hint contains the solution. As a verify item (procedure nodes only) it has none.',
  'explanation_md explains the reference solution. The learner sees it, with the solution, only after they have passed, been told, or been graded.',
];

/** The code exercise types the builder may use, described for prompt 08. Empty when the code runner is not available. */
export function codeCatalog(exerciseTypes: readonly string[]): CodeCatalogEntry[] {
  const entries: CodeCatalogEntry[] = [
    {
      type: 'code',
      use_for: 'Writing a small program, function or web page: the learner produces working code, and tests decide whether it works.',
      learner_does: 'Writes code in an editor, runs it against the visible tests as often as they like, then has it checked against every test.',
      fields: {
        language: `One of: ${CODE_LANGUAGES.join(', ')}. "html" is one HTML document with its CSS in a <style> block.`,
        starter_code: 'What is in the editor at the start: a signature, a comment, a skeleton. May be empty.',
        data_task: `false for ordinary code (stopped after ${DEFAULT_LIMITS.timeMs / 1000} seconds). true only for work on a lot of data (${DATA_TIME_MS / 1000} seconds).`,
        tests:
          'Each test has id, name (what it checks, in plain words), hidden, kind and the fields of its kind. ' +
          'kind "expression" (python, javascript, typescript): after the code has loaded, the expression `expr` must equal the expression `expect`, both written in the exercise\'s language, for example expr "add(2, 3)", expect "5". ' +
          'kind "output" (python, javascript, typescript): the code is run as a program and what it prints must equal `expect_stdout`; `stdin` is what it may read (python only; "" otherwise). ' +
          'kind "dom" (html only): `selector` is a CSS selector and `check` is one of {"is":"exists"}, {"is":"count","count":2}, {"is":"text","text":"Hello"}, {"is":"style","property":"color","value":"red"}, {"is":"attribute","name":"alt","value":"A cat"}; it is applied to the first matching element.',
        answer: 'solution_code: a complete, correct solution. mutants: 1 to 4 broken solutions, each {id, code, note}: an off-by-one, a wrong operator, a dropped edge case.',
      },
      rules: [
        ...SHARED_RULES,
        'Code has no network, no files outside its own run and no packages beyond the language itself: Python has its standard library only; JavaScript and TypeScript have the language only (no DOM, no Node modules, no fetch). TypeScript types are stripped, not checked.',
        `A run is stopped after its time limit, above ${DEFAULT_LIMITS.memoryMb} MB of memory, and its printed output is cut at ${DEFAULT_LIMITS.outputBytes / 1024} KB. Starting the language itself can take up to ${RUNTIME_START_MS / 1000} seconds on a slow device and is not counted.`,
        'An html exercise has no scripts, forms, frames or anything loaded from elsewhere: no <script>, <link>, <img src="http…">, @import.',
        'Expression tests compare values, not printed text. Use output tests when the exercise is about printing.',
      ],
      example: CODE_EXAMPLE,
    },
    {
      type: 'sql',
      use_for: 'Writing a query against small tables (SQLite). The learner produces a query, and its result rows decide whether it is right.',
      learner_does: 'Reads the tables, writes a query, runs it on the visible data as often as they like, then has it checked on every set of data.',
      fields: {
        setup_sql: 'CREATE TABLE and INSERT statements for the tables every test starts from. The learner sees it.',
        starter_code: 'What is in the editor at the start. May be empty.',
        check_sql: 'null when the answer is the rows of the learner\'s own last query. For INSERT, UPDATE or DELETE exercises, a SELECT that is run after the learner\'s statements; its rows are compared.',
        ordered: 'true when the question asks for a sort, so the order of rows counts. false otherwise.',
        tests: 'Each test is a set of data: {id, name, hidden, setup_sql}, where setup_sql adds rows for this test only ("" for none). Do not write expected rows: they are taken from the reference solution when the lesson is checked.',
        answer: 'solution_sql: a correct query. mutants: 1 to 4 wrong queries, each {id, code, note}, which must return different rows on at least one test\'s data.',
      },
      rules: [
        ...SHARED_RULES,
        'The dialect is SQLite. Column names are not compared; the number of columns and every value are.',
        'Give at least one hidden test whose extra rows hit the edge cases (a boundary value, a NULL, a duplicate), so a nearly-right query is caught.',
        'The reference solution must return at least one row on at least one test\'s data.',
      ],
      example: SQL_EXAMPLE,
    },
  ];
  return entries.filter((e) => exerciseTypes.includes(e.type));
}
