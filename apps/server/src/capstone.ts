// A level's project handed in as pictures or as a program (spec/09 §9.7; spec/10 §10.5, §10.8).
// The routes and the grading job are in `exams.ts`, beside the written project they extend; this
// file holds what is new: taking a picture for a project, deciding whether a hand-in fits its
// brief, storing it, and showing it back.
//
// Pictures are checked, stripped and stored exactly as a lesson's upload is (`media.ts`). They are
// kept under the project's own scope (`media_assets.scope`), become part of a hand-in when it is
// made, and are removed when a later hand-in replaces it. A program is stored as text with the
// hand-in. The server never runs it.
//
// What is written and not yet handed in is kept too (`exams.draft_json`; the rules are in
// `exams/draft.ts`): saved as the learner goes, shown back after a reload, never graded, never
// sent to a model, and removed at the hand-in.
import {
  CAPSTONE_ITEM_ID,
  keptRun,
  PROJECT_CODE_MAX,
  PROJECT_FILES_HOW,
  PROJECT_LANGUAGE_NAME,
  PROJECT_MAX_PICTURES,
  PROJECT_NOT_READ,
  PROJECT_NOTE_MAX,
  PROJECT_TEXT_MAX,
  PROJECT_WORDS_MAX,
  PROJECT_WORDS_MIN,
  isEmptiedDraft,
  projectDraftFor,
  projectDraftSchema,
  projectFileNames,
  projectFilesProblem,
  projectHandInSchema,
  projectPictures,
  projectPicturesProblem,
  projectScope,
  readProjectHandIn,
  type CapstoneBody,
  type DeliverableKindAvailable,
  type ProjectDraft,
  type ProjectFilesLanguage,
  type ProjectForm,
  type ProjectGivenDto,
  type ProjectHandIn,
  type ProjectHandInDto,
  type UploadRefusal,
  type MediaUploadDto,
} from '@pace/core';
import { and, attempts, capstoneSubmissions, desc, eq, exams, isNull, mediaAssets, type Db, type Tx } from '@pace/db';
import { removeImage, removeScopedPicturesExcept, removeScopedUpload, scopedPictures, takeUpload, uploadDto } from './media';
import type { Services } from './services';

type AttemptRow = typeof attempts.$inferSelect;
type PictureServices = Pick<Services, 'db' | 'paths' | 'now' | 'getAdapter'>;

/** The way a stored brief is handed in. A brief written before there was a choice, or naming anything else, is something written. */
export function deliverableKind(body: CapstoneBody | undefined): DeliverableKindAvailable {
  const d = body?.capstone.deliverable;
  if (d?.kind === 'upload') return 'upload';
  // A program in SQL needs the tables it runs against; a brief stored without them is read as something written.
  if (d?.kind === 'code' && d.language && (d.language !== 'sql' || !!d.setup_sql?.trim())) return 'code';
  return 'text';
}

/** The form a project is written in, with the language of a program of several files. */
export interface ProjectFormOf {
  form: ProjectForm;
  language: ProjectFilesLanguage | null;
}

/**
 * The form a stored brief's project is written in. A program is several files only when the brief
 * names files and its language is one whose files the code runner runs together; every brief
 * written before there was a choice names none, and is one file as it always was.
 */
export function projectForm(body: CapstoneBody | undefined): ProjectFormOf {
  const kind = deliverableKind(body);
  const d = body?.capstone.deliverable;
  if (kind === 'code' && projectFileNames(d)) return { form: 'files', language: d!.language as ProjectFilesLanguage };
  return { form: kind, language: null };
}

/**
 * The draft kept for a project, for the profile it belongs to: only the parts that fit the way this
 * project is handed in. Null when there is none. Looked up with the profile, so one profile's
 * draft is never read for another.
 */
export function projectDraft(db: Db, profileId: string, examId: string | undefined, kind: ProjectFormOf): ProjectDraft | null {
  if (!examId) return null;
  const row = db.select({ draft: exams.draft }).from(exams).where(and(eq(exams.id, examId), eq(exams.profileId, profileId), eq(exams.mode, 'capstone'))).get();
  // A stored draft with nothing in it is a form the learner emptied after a hand-in: it is told to the page as such.
  return projectDraftFor(kind.form, row?.draft, kind.language ?? undefined) ?? (isEmptiedDraft(row?.draft) ? {} : null);
}

/**
 * Keeps what the learner has written so far, in place of what was kept before. An empty draft
 * removes it. Returns whether anything is kept now, or `invalid` when what was sent cannot be a
 * draft (a part longer than its box takes). Nothing here grades it or sends it anywhere.
 *
 * `afterHandIn`: the project has been handed in once, so the form starts from that hand-in. An
 * empty draft is then kept as "emptied", so that what the learner cleared does not come back.
 */
export function saveProjectDraft(db: Db, profileId: string, examId: string, kind: ProjectFormOf, raw: unknown, now: number, afterHandIn = false): { kept: boolean } | 'invalid' {
  const sent = projectDraftSchema.safeParse(raw);
  if (!sent.success) return 'invalid';
  // Files are kept only under names this project's files may have: a name with a folder in it, or of another language, is never stored.
  if (kind.form === 'files' && sent.data.files && projectFilesProblem(kind.language!, sent.data.files, sent.data.entry ?? '', { draft: true }) !== null) return 'invalid';
  const parts = projectDraftFor(kind.form, sent.data, kind.language ?? undefined);
  const kept = parts !== null || afterHandIn;
  db.update(exams)
    .set({ draft: kept ? { ...(parts ?? {}), savedAt: now } : null, updatedAt: now })
    .where(and(eq(exams.id, examId), eq(exams.profileId, profileId), eq(exams.mode, 'capstone')))
    .run();
  return { kept };
}

/** Removes a project's draft. Inside the transaction that stores its hand-in: what was handed in is the work now. */
export function clearProjectDraft(tx: Tx, examId: string, now: number): void {
  tx.update(exams).set({ draft: null, updatedAt: now }).where(eq(exams.id, examId)).run();
}

/** How a project is handed in, as the page is told of it, with the pictures that wait on the server for the next hand-in. */
export function projectHandInDto(db: Db, profileId: string, examId: string | undefined, body: CapstoneBody, canSeeImages: boolean): ProjectHandInDto {
  const kind = deliverableKind(body);
  const d = body.capstone.deliverable;
  const waiting = kind === 'upload' && examId ? scopedPictures(db, profileId, projectScope(examId)).filter((row) => row.attemptId === null) : [];
  return {
    kind,
    language: kind === 'code' ? (d.language ?? null) : null,
    picturesShow_md: kind === 'upload' ? (d.pictures_show_md ?? null) : null,
    inWords_md: kind === 'upload' ? (d.in_words_md ?? null) : null,
    waiting: waiting.map(uploadDto),
    // Said before anything is uploaded: the way in words is then the one to take.
    picturesProblem: kind === 'upload' && !canSeeImages ? PROJECT_NOT_READ.engine : null,
    setupSql: kind === 'code' && d.language === 'sql' ? (d.setup_sql ?? null) : null,
    files: kind === 'code' ? projectFileNames(d) : null,
    draft: projectDraft(db, profileId, examId, projectForm(body)),
  };
}

/** What a stored hand-in was, for showing back with its result. Null for a written project. */
export function projectGiven(db: Db, attempt: AttemptRow | undefined): ProjectGivenDto | null {
  const r = attempt ? readProjectHandIn(attempt.response) : null;
  if (!attempt || !r) return null;
  if (r.type === 'capstone_words') return { type: 'words', text: r.text };
  if (r.type === 'capstone_code') return { type: 'code', language: r.language, code: r.code, run: r.run };
  if (r.type === 'capstone_files') return { type: 'files', language: r.language, files: r.files, entry: r.entry, run: r.run };
  // Only the pictures still tied to this hand-in: one that has since been handed in again belongs to the newer hand-in.
  return { type: 'pictures', pictures: projectPictures(db, attempt).map(uploadDto), note: r.note };
}

/** Why a hand-in that could not be read as sent is refused, in words for the learner. */
export function handInShapeProblem(raw: unknown): string {
  const type = (raw as { type?: unknown } | null)?.type;
  if (type === 'capstone_pictures') return `Add one to ${PROJECT_MAX_PICTURES} pictures first. The note can be up to ${PROJECT_NOTE_MAX.toLocaleString('en-US')} characters.`;
  if (type === 'capstone_words') return `Describe your project in at least ${PROJECT_WORDS_MIN} characters (up to ${PROJECT_WORDS_MAX.toLocaleString('en-US')}), so that each point of the rubric can be judged from your words.`;
  if (type === 'capstone_code') return `Write your program in the editor first (up to ${PROJECT_CODE_MAX.toLocaleString('en-US')} characters).`;
  if (type === 'capstone_files') return filesShapeProblem(raw);
  return `Write your project in the box first (up to ${PROJECT_TEXT_MAX.toLocaleString('en-US')} characters).`;
}

/**
 * Why files that were sent cannot be a project, in the most exact words code has: which name, which
 * file, how many characters too many. Decided before anything is stored and before any AI call.
 */
function filesShapeProblem(raw: unknown): string {
  const r = (raw ?? {}) as { language?: unknown; files?: unknown; entry?: unknown };
  const language = (['python', 'javascript', 'typescript', 'html'] as const).find((l) => l === r.language);
  if (!language || !Array.isArray(r.files)) return PROJECT_FILES_HOW;
  const files = (r.files as unknown[]).map((f) => ({ name: (f as { name?: unknown } | null)?.name as string, content: (f as { content?: unknown } | null)?.content as string }));
  return projectFilesProblem(language, files, typeof r.entry === 'string' ? r.entry : '') ?? PROJECT_FILES_HOW;
}

/** Reads what a hand-in request carries: the old `{ text }`, which is a written project, or `{ handIn }`. */
export function readHandIn(raw: unknown): { ok: true; handIn: ProjectHandIn } | { ok: false; error: string } {
  const body = (raw ?? {}) as { text?: unknown; handIn?: unknown };
  const sent = body.handIn !== undefined ? body.handIn : { type: 'free_response', text: body.text };
  const parsed = projectHandInSchema.safeParse(sent);
  return parsed.success ? { ok: true, handIn: parsed.data } : { ok: false, error: handInShapeProblem(sent) };
}

/** Why this hand-in does not fit this brief, or null when it does. */
export function handInKindProblem(body: CapstoneBody, handIn: ProjectHandIn): string | null {
  const kind = deliverableKind(body);
  if (kind === 'upload') return handIn.type === 'capstone_pictures' || handIn.type === 'capstone_words' ? null : 'This project is handed in as pictures, or described in words if you cannot make or photograph it.';
  if (kind === 'code') {
    const language = body.capstone.deliverable.language!;
    // A brief that asks for several files takes several files, and a brief of one file takes one program: never the other.
    if (projectForm(body).form === 'files') {
      if (handIn.type !== 'capstone_files') return `This project is handed in as a program of several files in ${PROJECT_LANGUAGE_NAME[language]}.`;
      return handIn.language === language ? null : `This project is written in ${PROJECT_LANGUAGE_NAME[language]}.`;
    }
    if (handIn.type === 'capstone_files') return `This project is handed in as one program in ${PROJECT_LANGUAGE_NAME[language]}, in one file.`;
    if (handIn.type !== 'capstone_code') return `This project is handed in as a program in ${PROJECT_LANGUAGE_NAME[language]}.`;
    return handIn.language === language ? null : `This project is written in ${PROJECT_LANGUAGE_NAME[language]}.`;
  }
  return handIn.type === 'free_response' ? null : 'This project is handed in as something written.';
}

/**
 * The pictures a hand-in names, if every one may be used: uploaded by this profile for this
 * project, and either still waiting or part of the hand-in this one replaces. Anything else
 * (another profile's picture, another project's, a lesson's, one from an older hand-in) finds nothing.
 */
export function handInPictures(db: Db, profileId: string, examId: string, ids: readonly string[], replacesAttemptId: string | null) {
  const usable = scopedPictures(db, profileId, projectScope(examId)).filter((row) => row.attemptId === null || (replacesAttemptId !== null && row.attemptId === replacesAttemptId));
  const rows = ids.map((id) => usable.find((row) => row.id === id));
  return rows.every((row) => !!row) ? (rows as NonNullable<(typeof rows)[number]>[]) : null;
}

/** Why pictures that are about to be handed in could not be judged as pictures, or null. No AI call. */
export function handInPicturesProblem(s: Pick<Services, 'paths' | 'getAdapter'>, rows: Parameters<typeof projectPicturesProblem>[0]): string | null {
  return projectPicturesProblem(rows, rows.length, s.paths.uploads, s.getAdapter().supportsImages === true);
}

/** What is stored as the hand-in: as sent, with a program's run cut to what is kept. */
export function storedHandIn(handIn: ProjectHandIn): ProjectHandIn {
  return handIn.type === 'capstone_code' || handIn.type === 'capstone_files' ? { ...handIn, run: keptRun(handIn.run) } : handIn;
}

/** Thrown inside the transaction that stores a hand-in when one of its pictures is no longer there to be handed in. */
export class PictureGone extends Error {}

/** Makes the named pictures part of a hand-in. Inside the transaction that stores it. */
export function attachProjectPictures(tx: Tx, profileId: string, examId: string, ids: readonly string[], attemptId: string, replacesAttemptId: string | null, now: number): number {
  let changed = 0;
  for (const id of ids) {
    const row = tx.select().from(mediaAssets).where(and(eq(mediaAssets.id, id), eq(mediaAssets.profileId, profileId), eq(mediaAssets.scope, projectScope(examId)))).get();
    if (!row || (row.attemptId !== null && row.attemptId !== replacesAttemptId)) continue;
    changed += tx.update(mediaAssets).set({ attemptId, updatedAt: now }).where(eq(mediaAssets.id, id)).run().changes;
  }
  return changed;
}

/**
 * After a hand-in is stored: every picture of this project that is not part of it goes. That is the
 * pictures of the hand-in it replaced that were not handed in again, and any uploaded and left out.
 * Housekeeping: a failure here never undoes a hand-in, and `sweepProjectPictures` clears what is
 * left when the app next starts.
 */
export function clearReplacedPictures(s: Pick<Services, 'db' | 'paths'>, profileId: string, examId: string, attemptId: string): void {
  try {
    removeScopedPicturesExcept(s, profileId, projectScope(examId), attemptId);
  } catch {
    /* housekeeping only */
  }
}

export type ProjectUpload = { ok: true; picture: MediaUploadDto } | { ok: false; refusal: UploadRefusal } | { ok: false; full: string };

/**
 * Takes one more picture for a project's next hand-in. It is checked and stripped as every upload
 * is, and kept under the project's scope until it is handed in or taken back. At most four wait at
 * once. One that is not handed in waits as long as the project can still be handed in (the daily sweep of unused
 * uploads leaves a project's pictures alone); it goes when it is taken back, or with the hand-in that leaves it out.
 */
export async function takeProjectPicture(s: PictureServices, owner: { profileId: string; skillId: string; examId: string }, bytes: Uint8Array): Promise<ProjectUpload> {
  const scope = projectScope(owner.examId);
  const full = `A project takes up to ${PROJECT_MAX_PICTURES} pictures. Take one away before you add another.`;
  const waitingNow = () => s.db.select({ id: mediaAssets.id }).from(mediaAssets).where(and(eq(mediaAssets.profileId, owner.profileId), eq(mediaAssets.scope, scope), isNull(mediaAssets.attemptId))).all().length;
  if (waitingNow() >= PROJECT_MAX_PICTURES) return { ok: false, full };
  const taken = await takeUpload(s, { profileId: owner.profileId, skillId: owner.skillId, lessonId: null, itemId: CAPSTONE_ITEM_ID, scope }, bytes, { keepWaiting: true });
  if (!taken.ok) return taken;
  // Two uploads sent together are both checked before either is stored. Whichever finds one too many gives way, with its own picture.
  if (waitingNow() > PROJECT_MAX_PICTURES) {
    removeScopedUpload(s, owner.profileId, scope, taken.picture.id);
    return { ok: false, full };
  }
  return taken;
}

/**
 * Removes, for every project, the pictures that belong to a hand-in other than its newest one: a
 * hand-in replaces the one before it, and its pictures go with it. Run when the app starts, for the
 * case where it stopped between storing a hand-in and clearing what that hand-in replaced. Pictures
 * still waiting to be handed in are not touched here, or by the general sweep: they wait with the
 * project's draft until they are handed in or taken back.
 */
export function sweepProjectPictures(s: Pick<Services, 'db' | 'paths'>): number {
  const rows = s.db.select().from(mediaAssets).where(eq(mediaAssets.kind, 'upload')).all().filter((row) => row.attemptId !== null && String(row.scope ?? '').startsWith('capstone:'));
  let removed = 0;
  const newest = new Map<string, string | null>();
  for (const row of rows) {
    const examId = String(row.scope).slice('capstone:'.length);
    if (!newest.has(examId)) {
      const last = s.db.select({ ref: capstoneSubmissions.submissionRef }).from(capstoneSubmissions).where(eq(capstoneSubmissions.examId, examId)).orderBy(desc(capstoneSubmissions.createdAt), desc(capstoneSubmissions.id)).get();
      newest.set(examId, last?.ref ?? null);
    }
    if (row.attemptId !== newest.get(examId)) {
      removeImage(s, row);
      removed++;
    }
  }
  return removed;
}
