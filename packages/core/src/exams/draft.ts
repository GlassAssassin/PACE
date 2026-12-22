// What a learner has written for a level's project and not handed in yet (spec/09 §9.7).
//
// The app keeps it on this computer, with the project it belongs to, so that closing the window
// loses nothing. A draft is the learner's working copy and nothing more:
//
//   - it is never graded, and no model is ever sent it: nothing but the page that shows it back
//     reads it;
//   - it holds only what belongs to the way this project is handed in (words for a written
//     project; the note and the description for a project in pictures; the program for a program;
//     every file, and which one a run starts in, for a program of several files);
//   - it is removed when the project is handed in, and goes with the skill and with the profile;
//   - pictures are not part of it. A picture is on the server from the moment it is added, and
//     waits there for the hand-in.
//
// This file depends on Zod and the limits only.
import { z } from 'zod';
import type { DeliverableKindAvailable } from './handin';
import {
  PROJECT_DRAFT_CODE_MAX,
  PROJECT_DRAFT_FILES_TOTAL_MAX,
  PROJECT_FILES_MAX,
  PROJECT_NOTE_MAX,
  PROJECT_TEXT_MAX,
  PROJECT_WORDS_MAX,
  projectFilesProblem,
  type ProjectFile,
  type ProjectFilesLanguage,
} from './handinLimits';

/**
 * What the page sends to be kept. Each part is at most as long as its box takes; a program may be
 * longer than can be handed in, and so may the files of one, up to the same length over all of them.
 */
export const projectDraftSchema = z.strictObject({
  text: z.string().max(PROJECT_TEXT_MAX).optional(),
  note: z.string().max(PROJECT_NOTE_MAX).optional(),
  words: z.string().max(PROJECT_WORDS_MAX).optional(),
  code: z.string().max(PROJECT_DRAFT_CODE_MAX).optional(),
  files: z
    .array(z.strictObject({ name: z.string().min(1).max(60), content: z.string().max(PROJECT_DRAFT_FILES_TOTAL_MAX) }))
    .max(PROJECT_FILES_MAX)
    .refine((files) => files.reduce((sum, f) => sum + f.content.length, 0) <= PROJECT_DRAFT_FILES_TOTAL_MAX)
    .optional(),
  entry: z.string().min(1).max(60).optional(),
});
export type ProjectDraft = z.infer<typeof projectDraftSchema>;

/**
 * The form a project is written in: the way it is handed in, with a program of several files as a
 * form of its own (`files`), because what it keeps is not what a program of one file keeps.
 */
export type ProjectForm = DeliverableKindAvailable | 'files';

type TextPart = 'text' | 'note' | 'words' | 'code';
const PARTS: Record<ProjectForm, readonly TextPart[]> = { text: ['text'], upload: ['note', 'words'], code: ['code'], files: [] };
const ALL_TEXT_PARTS: readonly TextPart[] = ['text', 'note', 'words', 'code'];

/** The files of a stored or sent draft, when they are files at all. */
function draftFiles(raw: unknown): { files: ProjectFile[]; entry: string } | null {
  const r = raw as { files?: unknown; entry?: unknown } | null;
  if (!r || !Array.isArray(r.files) || r.files.length === 0 || typeof r.entry !== 'string') return null;
  const files: ProjectFile[] = [];
  for (const f of r.files as unknown[]) {
    const file = f as { name?: unknown; content?: unknown } | null;
    if (typeof file?.name !== 'string' || typeof file.content !== 'string') return null;
    files.push({ name: file.name, content: file.content });
  }
  return { files, entry: r.entry };
}

const holdsFiles = (raw: unknown): boolean => !!draftFiles(raw)?.files.some((f) => f.content.trim() !== '');

/**
 * The parts of a draft that belong to a project written in this form, exactly as typed, with
 * nothing empty among them. Null when nothing is left: an empty draft is no draft. Used both on
 * what the page sends and on what is stored, so a part that does not fit the brief is never kept
 * or shown.
 *
 * `language`: for a program of several files, the language of the brief. The files are kept only
 * when they could be this project's files (their names, their number, one of them the entry), and
 * only while at least one of them holds something: files with nothing in them are no draft.
 */
export function projectDraftFor(form: ProjectForm, raw: unknown, language?: ProjectFilesLanguage): ProjectDraft | null {
  if (typeof raw !== 'object' || raw === null) return null;
  if (form === 'files') {
    const kept = draftFiles(raw);
    if (!kept || !language || !holdsFiles(raw) || projectFilesProblem(language, kept.files, kept.entry, { draft: true }) !== null) return null;
    return kept;
  }
  const out: ProjectDraft = {};
  for (const part of PARTS[form]) {
    const value = (raw as Record<string, unknown>)[part];
    if (typeof value === 'string' && value.trim() !== '') out[part] = value;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * What is stored for a project that has been handed in once, when the learner has since emptied
 * the form: a draft with no parts. It says "nothing, on purpose", so that the form does not fill
 * itself again from the last hand-in after a reload. Before a first hand-in an empty draft is
 * simply no draft.
 */
export function isEmptiedDraft(stored: unknown): boolean {
  if (typeof stored !== 'object' || stored === null || typeof (stored as { savedAt?: unknown }).savedAt !== 'number') return false;
  // A draft that holds a part of any kind is not an emptied one, whatever kind of project is asking.
  if (holdsFiles(stored)) return false;
  return !ALL_TEXT_PARTS.some((part) => typeof (stored as Record<string, unknown>)[part] === 'string' && String((stored as Record<string, unknown>)[part]).trim() !== '');
}

/** Why a draft could not be kept, in words for the learner. */
export const PROJECT_DRAFT_TOO_LONG = `That is too long to keep. A draft of a program is kept up to ${PROJECT_DRAFT_CODE_MAX.toLocaleString('en-US')} characters.`;
