// A learner's own material (Phase 6, part 6c): how text is read and cut into passages, how the passages for a
// call are chosen, and what code checks about a lesson written from them.
import { describe, expect, it } from 'vitest';
import { checkGrounding, longQuote, quoteWords } from './checks';
import { GROUNDING_BUDGET, MATERIAL_LIMITS, MAX_QUOTE_WORDS, MODEL_KNOWLEDGE, PASSAGE_MAX_CHARS } from './limits';
import { choosePassages, lessonGroundingOf, levelGroundingOf, outlineGroundingOf, overview, terms, type PassageRow } from './select';
import { cleanText, cleanTitle, cutPassages, cutPdfPassages, decodeText, looksLikeMarkdown, titleFromFileName } from './text';

const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);
const sentence = (n: number, word = 'filler'): string => Array.from({ length: n }, (_, i) => `${word}${i}`).join(' ');

describe('reading a file as text', () => {
  it('reads UTF-8 with and without a mark, and UTF-16 with its mark', () => {
    expect(decodeText(bytes('Fractions and decimals'))).toBe('Fractions and decimals');
    expect(cleanText(decodeText(Uint8Array.from([0xef, 0xbb, 0xbf, ...bytes('Notes')]))!)).toBe('Notes');
    const le = Uint8Array.from([0xff, 0xfe, ...[...'Hé'].flatMap((c) => [c.charCodeAt(0) & 0xff, c.charCodeAt(0) >> 8])]);
    expect(cleanText(decodeText(le)!)).toBe('Hé');
  });

  it('refuses bytes that are not text', () => {
    expect(decodeText(Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00, 0xff, 0xfe, 0x00]))).toBeNull(); // a zip, as a .docx is
    expect(decodeText(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]))).toBeNull(); // a JPEG
    expect(decodeText(Uint8Array.from([0x41, 0x00, 0x42]))).toBeNull(); // a NUL in the middle
  });

  it('removes what cannot be seen, and keeps everything that can', () => {
    const hidden = `Visible\u200B text\u202E with\u{E0049}\u{E0067} marks\u0007 and a tab\there.\r\nSecond line.   \n\n\n\nThird.`;
    expect(cleanText(hidden)).toBe('Visible text with marks and a tab\there.\nSecond line.\n\nThird.');
  });

  it('makes a title of one line, and takes one from a file name without its folder or ending', () => {
    expect(cleanTitle('  Chapter 3:\n  Percentages\u0000 ')).toBe('Chapter 3: Percentages');
    expect(cleanTitle('x'.repeat(500)).length).toBe(MATERIAL_LIMITS.titleChars);
    expect(titleFromFileName('C:\\Users\\someone\\..\\stats_chapter_3.final.md')).toBe('stats chapter 3.final');
    expect(titleFromFileName('../../etc/passwd')).toBe('passwd');
  });
});

describe('cutting text into passages', () => {
  it('names each passage by the headings it sits under', () => {
    const text = cleanText(`# Statistics\n\nIntro paragraph.\n\n## The mean\n\nAdd them up and divide.\n\n### A worked case\n\nFour numbers.\n\n## The median\n\nThe middle one.`);
    expect(looksLikeMarkdown(text)).toBe(true);
    expect(cutPassages(text)).toEqual([
      { label: 'Statistics', text: 'Intro paragraph.' },
      { label: 'Statistics › The mean', text: 'Add them up and divide.' },
      { label: 'Statistics › The mean › A worked case', text: 'Four numbers.' },
      { label: 'Statistics › The median', text: 'The middle one.' },
    ]);
  });

  it('keeps a heading with nothing under it, so a syllabus that is all headings is still read', () => {
    const syllabus = cleanText('# Statistics 101\n\n## Week 1: the mean\n## Week 2: the median\n\n## Week 3: spread\n\nRange and standard deviation.\n\n## Week 4: revision');
    expect(cutPassages(syllabus)).toEqual([
      { label: 'Statistics 101', text: 'Week 1: the mean\n\nWeek 2: the median' },
      { label: 'Statistics 101 › Week 3: spread', text: 'Range and standard deviation.' },
      { label: 'Statistics 101', text: 'Week 4: revision' },
    ]);
    // A heading that has headings beneath it is not repeated as text of its own.
    expect(cutPassages(cleanText('# A\n## B\nText under B.')).map((p) => p.text)).toEqual(['Text under B.']);
    // Plain text of numbered lines, each alone, is the same case.
    expect(cutPassages(cleanText('1. Fractions\n\n2. Decimals\n\n3. Percentages')).map((p) => p.text)).toEqual(['1. Fractions\n\n2. Decimals\n\n3. Percentages']);
  });

  it('does not take a # inside fenced code for a heading, and keeps the code whole', () => {
    const text = cleanText('# Code\n\n```python\n# not a heading\nprint(1)\n```\n\nAfter.');
    const passages = cutPassages(text);
    expect(passages).toHaveLength(1);
    expect(passages[0]).toEqual({ label: 'Code', text: '```python\n# not a heading\nprint(1)\n```\n\nAfter.' });
  });

  it('finds headings in plain text, and names a passage under none by its place', () => {
    const plain = cleanText(`CHAPTER ONE\n\nIt begins here, with a full sentence.\n\n1.2 A numbered part\n\nMore of it.`);
    expect(cutPassages(plain).map((p) => p.label)).toEqual(['CHAPTER ONE', 'CHAPTER ONE › 1.2 A numbered part']);
    const bare = cleanText(`${sentence(150)}.\n\n${sentence(150, 'other')}.`);
    expect(cutPassages(bare).map((p) => p.label)).toEqual(['part 1 of 2', 'part 2 of 2']);
  });

  it('never makes a passage longer than the limit, and loses no words', () => {
    const long = cleanText(`# Long\n\n${Array.from({ length: 60 }, (_, i) => `Sentence number ${i} has a few words in it.`).join(' ')}\n\n${'x'.repeat(5000)}`);
    const passages = cutPassages(long);
    expect(passages.length).toBeGreaterThan(3);
    for (const p of passages) expect(p.text.length).toBeLessThanOrEqual(PASSAGE_MAX_CHARS);
    expect(passages.map((p) => p.text).join(' ').replace(/\s+/g, '')).toBe(long.replace(/^# Long/, '').replace(/\s+/g, ''));
  });

  it('cuts a PDF page by page, and passes over a page with no text', () => {
    expect(cutPdfPassages(['First page text.', '', 'Third page.\n\nIts second paragraph.'])).toEqual([
      { label: 'page 1', text: 'First page text.' },
      { label: 'page 3', text: 'Third page.\n\nIts second paragraph.' },
    ]);
  });
});

const row = (n: number, label: string, text: string, material = 'm1'): PassageRow => ({ key: `${material}p${n}`, materialKey: material, materialTitle: `Notes ${material}`, label, text });

describe('choosing the passages for a call', () => {
  const passages = [
    row(1, 'Mean', 'The mean of a set of numbers is their sum divided by how many there are. The mean is pulled towards extreme values.'),
    row(2, 'Median', 'The median is the middle value once the numbers are in order. Extreme values barely move the median.'),
    row(3, 'Mode', 'The mode is the value that appears most often in the set.'),
    row(4, 'Baking', 'Sourdough needs a starter, flour, water, salt and a long slow rise in a warm kitchen.'),
  ];

  it('matches words whatever their ending, and writing without spaces by pairs of characters', () => {
    expect(terms('The Percentages of the classes')).toEqual(['percentage', 'class']);
    expect(terms('日本語')).toEqual(['日本', '本語']);
  });

  it('takes the passages about the question, in reading order, and leaves the rest', () => {
    const chosen = choosePassages(passages, ['Explain how extreme values change the median and the mean of numbers'], 10_000);
    expect(chosen.map((p) => p.key)).toEqual(['m1p1', 'm1p2']);
  });

  it('gives each thing asked about its turn, and never goes over the budget', () => {
    const chosen = choosePassages(passages, ['the mode value appears most often', 'the median middle value in order'], 130);
    expect(chosen.map((p) => p.key)).toEqual(['m1p3']);
    expect(choosePassages(passages, ['the mode value appears most often', 'the median middle value in order'], 400).map((p) => p.key)).toEqual(['m1p2', 'm1p3']);
  });

  it('chooses nothing for a question the material says nothing about', () => {
    expect(choosePassages(passages, ['Conjugating irregular Spanish verbs in the preterite'], 10_000)).toEqual([]);
  });

  it('is the same choice every time', () => {
    const q = ['mean of numbers and extreme values', 'starter flour water'];
    expect(choosePassages(passages, q, 300)).toEqual(choosePassages(passages, q, 300));
  });

  it('gives a course outline all of short material, and the start of each section of long material', () => {
    expect(overview(passages, 10_000)).toEqual({ passages, complete: true });
    const long = Array.from({ length: 80 }, (_, i) => row(i + 1, `Section ${Math.floor(i / 2)}`, `${sentence(180, `w${i}x`)}`));
    const view = overview(long, GROUNDING_BUDGET.outline);
    expect(view.complete).toBe(false);
    expect(view.passages.reduce((sum, p) => sum + p.text.length, 0)).toBeLessThanOrEqual(GROUNDING_BUDGET.outline);
    expect(new Set(view.passages.map((p) => p.label)).size).toBe(view.passages.length);
    expect(view.passages.every((p) => p.text.endsWith(' …'))).toBe(true);
  });

  it('gives a skill with no material nothing at all', () => {
    expect(outlineGroundingOf([])).toBeNull();
    expect(levelGroundingOf([], ['anything'])).toBeNull();
    expect(lessonGroundingOf([], ['anything'])).toBeNull();
  });

  it('keeps every call inside its budget, however much material there is', () => {
    // 300,000 characters: the most a skill can hold.
    const many = Array.from({ length: 300 }, (_, i) => row(i + 1, `Topic ${i}`, `Topic ${i} is about the median and the mean. ${sentence(160, `t${i}w`)}`));
    const size = (g: { passages: { text: string }[] } | null) => g!.passages.reduce((sum, p) => sum + p.text.length, 0);
    const outline = outlineGroundingOf(many)!;
    const level = levelGroundingOf(many, ['the median and the mean', 'topic 7'])!;
    const lesson = lessonGroundingOf(many, ['the median and the mean of topic 12'])!;
    expect(size(outline)).toBeLessThanOrEqual(GROUNDING_BUDGET.outline);
    expect(size(level)).toBeLessThanOrEqual(GROUNDING_BUDGET.level);
    expect(size(lesson)).toBeLessThanOrEqual(GROUNDING_BUDGET.lesson);
    expect([outline.complete, level.complete, lesson.complete]).toEqual([false, false, false]);
    expect(lesson.passages.length).toBeGreaterThan(0);
    // The plan of a course sees what the material holds, section by section; a lesson is not sent that list.
    expect(outline.materials[0]!.sections!.length).toBe(120);
    expect(outline.materials[0]!.sections_left_out).toBe(180);
    expect(lesson.materials[0]).toEqual({ id: 'm1', title: 'Notes m1', passages: 300 });
  });

  it('gives a lesson the passages the course plan named for its concepts first, whatever words they use', () => {
    const many = Array.from({ length: 300 }, (_, i) => row(i + 1, `Topic ${i}`, `Topic ${i} is about the median and the mean. ${sentence(160, `t${i}w`)}`));
    // Nothing in the question matches passage 200 or 41; the plan named them.
    const g = lessonGroundingOf(many, ['Sample idea one: what it is'], ['m1p200', 'm1p41', 'm9p9'])!;
    expect(g.passages.map((p) => p.source_id)).toEqual(['m1p41', 'm1p200']);
    // With room left, matching words fill it, and the named ones stay.
    const both = lessonGroundingOf(many, ['topic 12 is about the median and the mean'], ['m1p200'])!;
    expect(both.passages.map((p) => p.source_id)).toContain('m1p200');
    expect(both.passages.length).toBeGreaterThan(1);
    expect(both.passages.reduce((sum, p) => sum + p.text.length, 0)).toBeLessThanOrEqual(GROUNDING_BUDGET.lesson);
    // More named passages than fit: the first ones in reading order, and never over the budget.
    const tooMany = lessonGroundingOf(many, [], many.map((p) => p.key))!;
    expect(tooMany.passages.reduce((sum, p) => sum + p.text.length, 0)).toBeLessThanOrEqual(GROUNDING_BUDGET.lesson);
    expect(tooMany.passages[0]!.source_id).toBe('m1p1');
  });

  it('shows a level the start of each section when matching words finds little', () => {
    const many = Array.from({ length: 300 }, (_, i) => row(i + 1, `Topic ${i}`, `Topic ${i} is about the median and the mean. ${sentence(160, `t${i}w`)}`));
    const g = levelGroundingOf(many, ['Getting started. A sample unit.'])!;
    expect(g.passages.length).toBeGreaterThan(10);
    expect(g.passages.reduce((sum, p) => sum + p.text.length, 0)).toBeLessThanOrEqual(GROUNDING_BUDGET.level);
    // In reading order, each from a different section.
    const order = g.passages.map((p) => Number(p.source_id.slice(3)));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(new Set(g.passages.map((p) => p.where)).size).toBe(g.passages.length);
  });

  it('sends short material whole, so nothing is lost to a missed word', () => {
    const g = lessonGroundingOf(passages, ['something else entirely'])!;
    expect(g.passages.map((p) => p.source_id)).toEqual(['m1p1', 'm1p2', 'm1p3', 'm1p4']);
    expect(g).toMatchObject({ kind: 'learner_material', complete: true, not_from_material: MODEL_KNOWLEDGE });
    expect(g.passages[0]).toEqual({ source_id: 'm1p1', material_id: 'm1', where: 'Mean', text: passages[0]!.text });
  });
});

describe('what code checks about a lesson written from material', () => {
  const passage = { key: 'm1p1', text: `The mean is the sum divided by the count. ${sentence(60, 'word')}` };
  const check = { ids: ['m1p1', 'm1p2'], passages: [passage] };
  const lesson = (over: Partial<{ sources: string[]; source_note_md: string | null; content_md: string; exercise: string[] }> = {}) => ({
    segments: [
      { id: 's1', kind: 'open_gap', content_md: 'Why an average?' },
      { id: 's2', kind: 'resolve', content_md: over.content_md ?? 'In your own words: add them and divide.', sources: over.sources ?? ['m1p1'], source_note_md: over.source_note_md },
    ],
    exercises: [{ id: 'e1', sources: over.exercise ?? [] }],
  });

  it('passes a lesson that points to what it was given, or says it is general knowledge', () => {
    expect(checkGrounding(lesson(), check)).toEqual([]);
    expect(checkGrounding(lesson({ sources: [MODEL_KNOWLEDGE] }), check)).toEqual([]);
    expect(checkGrounding(lesson({ sources: ['m1p1', MODEL_KNOWLEDGE], exercise: ['m1p2'] }), check)).toEqual([]);
    expect(checkGrounding(lesson({ source_note_md: 'Your material says X. Usually it is Y.' }), check)).toEqual([]);
  });

  it('refuses a pointer to anything it was not given: a made-up id, a title, a link', () => {
    for (const invented of ['m9p9', 'Chapter 3 of the book', 'https://example.com/chapter-3']) {
      const issues = checkGrounding(lesson({ sources: [invented] }), check);
      expect(issues.join(' ')).toContain('is not a source_id of a passage in grounding');
    }
    expect(checkGrounding(lesson({ exercise: ['somewhere'] }), check).join(' ')).toContain('exercises.e1.sources');
  });

  it('refuses an explanation that does not say where it comes from', () => {
    expect(checkGrounding(lesson({ sources: [] }), check).join(' ')).toContain('say where this explanation comes from');
  });

  it('refuses a note about a disagreement that is about no passage', () => {
    expect(checkGrounding(lesson({ sources: [MODEL_KNOWLEDGE], source_note_md: 'They disagree.' }), check).join(' ')).toContain('must be about a passage');
  });

  it('allows a short quote and refuses a long one, wherever in the lesson it is', () => {
    const words = quoteWords(passage.text);
    const short = words.slice(0, MAX_QUOTE_WORDS).join(' ');
    const long = words.slice(3, MAX_QUOTE_WORDS + 6).join(', ').toUpperCase();
    expect(longQuote([`As your notes put it: "${short}"`], [passage])).toBeNull();
    expect(longQuote([`Read this: ${long}.`], [passage])).toEqual({ key: 'm1p1' });
    expect(checkGrounding(lesson({ content_md: `Read this: ${long}.` }), check).join(' ')).toContain(`copies more than ${MAX_QUOTE_WORDS} words in a row from passage m1p1`);
  });

  it('finds a long quote in writing without spaces, however short the text is in characters', () => {
    const han = Array.from({ length: 120 }, (_, i) => String.fromCodePoint(0x4e00 + i)).join('');
    const copied = han.slice(10, 10 + MAX_QUOTE_WORDS + 1);
    expect(copied.length).toBe(MAX_QUOTE_WORDS + 1);
    expect(longQuote([copied], [{ key: 'm1p1', text: han }])).toEqual({ key: 'm1p1' });
    expect(longQuote([han.slice(10, 10 + MAX_QUOTE_WORDS)], [{ key: 'm1p1', text: han }])).toBeNull();
  });

  it('still takes a pointer to a passage that has since been removed, and has nothing left to compare a quote with', () => {
    expect(checkGrounding(lesson({ sources: ['m1p2'], content_md: passage.text }), { ids: ['m1p2'], passages: [] })).toEqual([]);
  });
});
