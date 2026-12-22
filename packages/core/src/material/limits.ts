// The fixed limits on a learner's own material (spec/09 §9.13; Phase 6, part 6c), and the words each refusal is
// given in. Everything here is decided by code: nothing a file holds can change a limit.

export const MATERIAL_LIMITS = {
  /** How many things a skill can be given. */
  perSkill: 6,
  /** A file of plain text or Markdown. */
  textFileBytes: 1_000_000,
  /** A PDF. Its text is far smaller than its file. */
  pdfBytes: 10_000_000,
  pdfPages: 200,
  /** Characters of text read from one material, and from all of a skill's together. */
  charsEach: 150_000,
  charsPerSkill: 300_000,
  /** Less than this is not something to build a course on. */
  minChars: 40,
  titleChars: 120,
} as const;

/** A passage is about this long, and never longer than the second figure. */
export const PASSAGE_TARGET_CHARS = 1000;
export const PASSAGE_MAX_CHARS = 1600;

/**
 * The most passage text one call is given, in characters. Material makes a call larger, never more numerous:
 * the plan of a course and of a level get up to 20,000 characters of it (about 5,000 tokens), and a lesson and
 * its review up to 10,000 (about 2,500 tokens).
 */
export const GROUNDING_BUDGET = { outline: 20_000, level: 20_000, lesson: 10_000 } as const;

/** A lesson may quote its material, but never more than this many words in a row. */
export const MAX_QUOTE_WORDS = 40;

/** What a lesson writes in `sources` for a point that is not from the learner's material (spec/09 §9.12). */
export const MODEL_KNOWLEDGE = 'model_knowledge';

export type MaterialRefusal =
  | 'empty'
  | 'too_short'
  | 'file_too_large'
  | 'pdf_too_large'
  | 'unknown_type'
  | 'not_text'
  | 'too_long'
  | 'skill_full'
  | 'too_many'
  | 'duplicate'
  | 'pdf_damaged'
  | 'pdf_locked'
  | 'pdf_too_many_pages'
  | 'pdf_no_text'
  | 'pdf_too_slow'
  | 'pdf_unavailable';

const thousands = (n: number): string => n.toLocaleString('en-US');
const megabytes = (n: number): string => `${n / 1_000_000} MB`;

/** What was wrong and what to do about it, in words for the learner. */
export const MATERIAL_REFUSALS: Record<MaterialRefusal, { error: string; fix: string }> = {
  empty: { error: 'There is nothing in that.', fix: 'Choose a file with text in it, or paste the text.' },
  too_short: { error: 'That is too short to teach from.', fix: `Add at least a few sentences (${MATERIAL_LIMITS.minChars} characters or more).` },
  file_too_large: {
    error: `That file is too large. A text or Markdown file can be up to ${megabytes(MATERIAL_LIMITS.textFileBytes)}.`,
    fix: 'Split it into parts and add the parts you need.',
  },
  pdf_too_large: { error: `That PDF is too large. The limit is ${megabytes(MATERIAL_LIMITS.pdfBytes)}.`, fix: 'Save the chapters you need as a smaller PDF, or paste their text.' },
  unknown_type: {
    error: 'PACE reads plain text (.txt), Markdown (.md) and PDF files.',
    fix: 'Save it as one of those, or copy its text and paste it.',
  },
  not_text: { error: 'That file does not hold text PACE can read.', fix: 'Save it as plain text (UTF-8), or copy its text and paste it.' },
  too_long: {
    error: `That is longer than PACE takes in one piece. The limit is ${thousands(MATERIAL_LIMITS.charsEach)} characters of text, which is about sixty pages of a book.`,
    fix: 'Split it, and add the chapters this course needs.',
  },
  skill_full: {
    error: `This course's material is full. Together it can hold ${thousands(MATERIAL_LIMITS.charsPerSkill)} characters of text.`,
    fix: 'Remove something you no longer need, or add a shorter piece.',
  },
  too_many: { error: `A course can have ${MATERIAL_LIMITS.perSkill} pieces of material.`, fix: 'Remove one, or join two into one file.' },
  duplicate: { error: "That is already in this course's material.", fix: 'Nothing needs doing.' },
  pdf_damaged: { error: 'That PDF could not be read. It may be damaged.', fix: 'Open it and save it again, or paste its text.' },
  pdf_locked: { error: 'That PDF is locked with a password.', fix: 'Save a copy without the password, or paste its text.' },
  pdf_too_many_pages: { error: `That PDF has too many pages. The limit is ${MATERIAL_LIMITS.pdfPages}.`, fix: 'Save the chapters you need as a smaller PDF.' },
  pdf_no_text: {
    error: 'No text could be read from that PDF. It may be scanned pages, which are pictures of text.',
    fix: 'PACE does not read pictures of text. Paste the text, or use a PDF that has its text in it.',
  },
  pdf_too_slow: { error: 'That PDF took too long to read.', fix: 'Save the chapters you need as a smaller PDF, or paste their text.' },
  pdf_unavailable: { error: 'PDF files cannot be read on this installation.', fix: 'Paste the text, or save it as plain text.' },
};

/** What is always lost when a PDF is read. Said on the page beside every PDF. */
export const PDF_LOSSES = 'Only the text of a PDF is read. Its layout, tables, formulas set as pictures, and pictures are not kept, and scanned pages have no text to read.';
