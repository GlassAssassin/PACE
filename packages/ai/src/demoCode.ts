// Demo-mode samples of the code exercise types. Unlike the rest of the Demo content these are
// real: each reference solution passes its own tests, each broken solution fails one, and the
// starter fails too. The sandbox runs them for real in the browser tests, so they must stay true.
//
// A Demo skill whose name mentions programming gets them (see `showsCode` in demoContent.ts):
//   - a method (procedure): two practice items (Python, TypeScript) and a check from memory
//     (JavaScript on the first method, Python on the next);
//   - a term (fact): one more practice item, in SQL;
//   - an idea (concept): one more practice item, an HTML page with its CSS.

/** The fields a sample leaves to the lesson: its id, its node, and the lesson's own shared fields. */
type Sample = Record<string, unknown>;

const test = (id: string, name: string, hidden: boolean, expr: string, expect: string) => ({ id, name, hidden, kind: 'expression', expr, expect });

export const PYTHON_TOTAL: Sample = {
  type: 'code',
  language: 'python',
  prompt_md: 'Write a function `total(prices)` that returns the sum of a list of prices. An empty list gives `0`.',
  starter_code: 'def total(prices):\n    # Add up the prices and return the result\n    pass\n',
  data_task: false,
  tests: [
    test('t1', 'adds up three prices', false, 'total([2, 3, 5])', '10'),
    test('t2', 'gives 0 for an empty list', false, 'total([])', '0'),
    test('t3', 'works with prices that are not whole numbers', true, 'total([1.5, 2.5])', '4.0'),
  ],
  answer: {
    solution_code: 'def total(prices):\n    result = 0\n    for price in prices:\n        result += price\n    return result\n',
    mutants: [
      { id: 'm1', code: 'def total(prices):\n    result = 1\n    for price in prices:\n        result += price\n    return result\n', note: 'Starts counting from 1.' },
      { id: 'm2', code: 'def total(prices):\n    result = 0\n    for price in prices[1:]:\n        result += price\n    return result\n', note: 'Skips the first price.' },
    ],
  },
  explanation_md: 'Start from 0, add each price in turn, and return what you have at the end. Starting from 0 is what makes an empty list give 0.',
};

export const TYPESCRIPT_GREET: Sample = {
  type: 'code',
  language: 'typescript',
  prompt_md: 'Finish `greet` so that it returns `Hello, <name>!`. The last line prints the greeting for Ada; leave it in.',
  starter_code: "function greet(name: string): string {\n  return '';\n}\n\nconsole.log(greet('Ada'));\n",
  data_task: false,
  tests: [
    test('t1', 'greets by name', false, "greet('Sam')", "'Hello, Sam!'"),
    { id: 't2', name: 'prints the greeting for Ada', hidden: false, kind: 'output', stdin: '', expect_stdout: 'Hello, Ada!\n' },
  ],
  answer: {
    solution_code: "function greet(name: string): string {\n  return `Hello, ${name}!`;\n}\n\nconsole.log(greet('Ada'));\n",
    mutants: [
      { id: 'm1', code: "function greet(name: string): string {\n  return `Hello, ${name}`;\n}\n\nconsole.log(greet('Ada'));\n", note: 'Leaves off the exclamation mark.' },
      { id: 'm2', code: "function greet(name: string): string {\n  return `Hello ${name}!`;\n}\n\nconsole.log(greet('Ada'));\n", note: 'Leaves out the comma.' },
    ],
  },
  explanation_md: 'A template string puts the name inside the fixed words. The comma and the exclamation mark are part of what is asked for.',
};

export const JAVASCRIPT_COUNT: Sample = {
  type: 'code',
  language: 'javascript',
  prompt_md: 'From memory: write a function `countAbove(numbers, limit)` that returns how many of the numbers are greater than `limit`.',
  starter_code: 'function countAbove(numbers, limit) {\n  // Count the numbers that are greater than the limit\n}\n',
  data_task: false,
  tests: [
    test('t1', 'counts the numbers above the limit', false, 'countAbove([1, 5, 8], 4)', '2'),
    test('t2', 'gives 0 for an empty list', false, 'countAbove([], 3)', '0'),
    test('t3', 'does not count a number equal to the limit', true, 'countAbove([4, 4, 5], 4)', '1'),
  ],
  answer: {
    solution_code: 'function countAbove(numbers, limit) {\n  let count = 0;\n  for (const n of numbers) {\n    if (n > limit) count += 1;\n  }\n  return count;\n}\n',
    mutants: [
      { id: 'm1', code: 'function countAbove(numbers, limit) {\n  let count = 0;\n  for (const n of numbers) {\n    if (n >= limit) count += 1;\n  }\n  return count;\n}\n', note: 'Counts numbers equal to the limit too.' },
      { id: 'm2', code: 'function countAbove(numbers, limit) {\n  return numbers.length;\n}\n', note: 'Counts every number.' },
    ],
  },
  explanation_md: 'Keep a count, go through the numbers, and add one each time a number is greater than the limit. "Greater than" leaves out a number equal to it.',
};

export const PYTHON_LONGEST: Sample = {
  type: 'code',
  language: 'python',
  prompt_md: 'From memory: write a function `longest(words)` that returns the longest word in a list. If two are equally long, return the one that comes first.',
  starter_code: 'def longest(words):\n    # Return the longest word\n    pass\n',
  data_task: false,
  tests: [
    test('t1', 'finds the longest of three words', false, "longest(['a', 'abc', 'ab'])", "'abc'"),
    test('t2', 'works for a single word', false, "longest(['one'])", "'one'"),
    test('t3', 'keeps the first of two equally long words', true, "longest(['aa', 'bb'])", "'aa'"),
  ],
  answer: {
    solution_code: 'def longest(words):\n    best = words[0]\n    for word in words:\n        if len(word) > len(best):\n            best = word\n    return best\n',
    mutants: [
      { id: 'm1', code: 'def longest(words):\n    best = words[0]\n    for word in words:\n        if len(word) >= len(best):\n            best = word\n    return best\n', note: 'Keeps the last of two equally long words.' },
      { id: 'm2', code: 'def longest(words):\n    return words[-1]\n', note: 'Returns the last word.' },
    ],
  },
  explanation_md: 'Remember the best word so far, and replace it only when a longer one turns up. "Longer", not "as long", is what keeps the first of a tie.',
};

export const SQL_BOOKS: Sample = {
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
  explanation_md: '`WHERE year > 2000` keeps only the later books, and `ORDER BY year` puts the earliest first.',
};

export const HTML_GARDEN: Sample = {
  type: 'code',
  language: 'html',
  prompt_md: 'Make the page have one main heading that says "My garden", and make the text of the paragraph with the class `note` green.',
  starter_code: '<h1></h1>\n<p class="note">Water the beans.</p>\n\n<style>\n  /* Your CSS here */\n</style>\n',
  data_task: false,
  tests: [
    { id: 't1', name: 'there is exactly one main heading', hidden: false, kind: 'dom', selector: 'h1', check: { is: 'count', count: 1 } },
    { id: 't2', name: 'the heading says "My garden"', hidden: false, kind: 'dom', selector: 'h1', check: { is: 'text', text: 'My garden' } },
    { id: 't3', name: 'the note is green', hidden: false, kind: 'dom', selector: 'p.note', check: { is: 'style', property: 'color', value: 'green' } },
  ],
  answer: {
    solution_code: '<h1>My garden</h1>\n<p class="note">Water the beans.</p>\n\n<style>\n  .note { color: green; }\n</style>\n',
    mutants: [
      { id: 'm1', code: '<h1>Garden</h1>\n<p class="note">Water the beans.</p>\n\n<style>\n  .note { color: green; }\n</style>\n', note: 'The heading has the wrong words.' },
      { id: 'm2', code: '<h1>My garden</h1>\n<p class="note">Water the beans.</p>\n\n<style>\n  h1 { color: green; }\n</style>\n', note: 'Colors the heading, not the note.' },
    ],
  },
  explanation_md: 'The words go between the `<h1>` tags. `.note` selects elements with that class, and `color` sets the color of their text.',
};
