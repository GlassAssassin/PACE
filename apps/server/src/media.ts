// Pictures on the server (spec/10 §10.7, §10.8; spec/12 §12.3): taking an upload, keeping it,
// serving it back to its own profile, making the image of a drawing, and grading a picture answer.
//
// An upload is never stored as it arrived. Its bytes say what it is (`sniffImage`); then it is
// decoded and written out again from its pixels alone, which leaves behind everything that is not
// pixels: EXIF (camera, place, time), color profiles, comments, thumbnails, and anything hidden
// after the end of the image. Only that re-encoded copy is kept, shown or sent anywhere.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Context, Hono } from 'hono';
import sharp from 'sharp';
import {
  answerImage,
  CANVAS_WIDTH,
  gradeMediaAttempt,
  IMAGE_MIME,
  isMediaExercise,
  MAX_IMAGE_PIXELS,
  MIN_READABLE_SIDE,
  mediaAnswerMode,
  mediaFile,
  mediaId,
  profileMediaDir,
  readMediaFile,
  readMediaResponse,
  safeBackground,
  sniffImage,
  storedExercise,
  strokesSvg,
  UPLOAD_REFUSALS,
  type AttemptRecord,
  type CallImageDto,
  type DrawExercise,
  type GradeAttemptResult,
  type GradeKind,
  type ImageType,
  type MediaExercise,
  type MediaRow,
  type MediaUploadDto,
  type Stroke,
  UNGRADABLE_MEDIA,
  type UploadRefusal,
} from '@pace/core';
import { and, attempts, contentVersions, eq, isNull, lessonProgress, lessons, lt, mediaAssets, skills, stamp, type Db } from '@pace/db';
import type { Services } from './services';

/** The longest side of a stored picture. A model looks at less than this, and a larger copy only costs space. */
export const STORE_MAX_SIDE = 2000;
/** A stored picture is at most this large, so it stays well inside what can be sent to the engine. */
export const STORE_MAX_BYTES = 3 * 1024 * 1024;
/** An upload that never became part of an answer is removed after a day. */
const UNUSED_UPLOAD_MS = 24 * 60 * 60_000;
/**
 * A level's project keeps its waiting pictures for as long as it can be handed in, like the words
 * written for it (`exams/draft.ts`): closing the window for a few days loses nothing. There are at
 * most four, and they go when they are taken back, with the hand-in that leaves them out, or with
 * the skill. So the daily sweep passes over a picture whose scope is a project's.
 */
const waitsWithItsProject = (row: { scope: string | null }): boolean => String(row.scope ?? '').startsWith('capstone:');

/** What the server needs to keep, read and grade a picture. A job handler has this much and no more. */
export type MediaServices = Pick<Services, 'db' | 'paths' | 'now' | 'tasks' | 'getAdapter'>;

export type Reencoded = { ok: true; type: ImageType; data: Buffer; width: number; height: number } | { ok: false; refusal: UploadRefusal };

/**
 * Checks a file by its content and writes it out again from its pixels. PNG stays PNG, JPEG stays
 * JPEG, WebP stays WebP, turned the right way up and at most 2000 pixels on its longer side; a
 * result that is still very large becomes a JPEG. Nothing that came with the file survives but the picture.
 */
export async function reencodeUpload(bytes: Uint8Array): Promise<Reencoded> {
  const sniffed = sniffImage(bytes);
  if (!sniffed.ok) return sniffed;
  // The decoder has its own limit as well, in case a header lies about the size.
  const open = () => sharp(bytes, { limitInputPixels: MAX_IMAGE_PIXELS, failOn: 'error', sequentialRead: true });
  try {
    const meta = await open().metadata();
    // What the decoder finds must be what the first bytes said: a file that is one thing dressed as another is refused.
    if (meta.format !== sniffed.type) return { ok: false, refusal: 'not_an_image' };
    // `rotate()` with no angle turns the picture as its EXIF says, before the EXIF is dropped.
    const pixels = (side: number) => open().rotate().resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true });
    const first = pixels(STORE_MAX_SIDE);
    let type: ImageType = sniffed.type;
    let out = await (type === 'png' ? first.png({ compressionLevel: 9 }) : type === 'jpeg' ? first.jpeg({ quality: 88, mozjpeg: true }) : first.webp({ quality: 88 })).toBuffer({ resolveWithObject: true });
    for (const [side, quality] of [
      [STORE_MAX_SIDE, 82],
      [1400, 70],
    ] as const) {
      if (out.data.byteLength <= STORE_MAX_BYTES) break;
      type = 'jpeg';
      out = await pixels(side).flatten({ background: '#ffffff' }).jpeg({ quality, mozjpeg: true }).toBuffer({ resolveWithObject: true });
    }
    if (out.data.byteLength > STORE_MAX_BYTES) return { ok: false, refusal: 'too_large' };
    return { ok: true, type, data: out.data, width: out.info.width, height: out.info.height };
  } catch (error) {
    return { ok: false, refusal: /pixel limit/i.test(String((error as Error)?.message)) ? 'too_many_pixels' : 'damaged' };
  }
}

/** Writes a picture's file and its row. The file's name comes from the new row's id, never from the learner. */
function storeImage(
  s: Pick<Services, 'db' | 'paths' | 'now'>,
  owner: { profileId: string; skillId: string; lessonId: string | null; itemId: string | null; attemptId: string | null; scope?: string | null },
  image: { type: ImageType; data: Buffer; width: number; height: number },
  kind: MediaRow['kind'],
): MediaRow {
  const meta = stamp(s.now());
  const row: MediaRow = {
    ...meta,
    ...owner,
    scope: owner.scope ?? null,
    kind,
    mime: IMAGE_MIME[image.type],
    bytes: image.data.byteLength,
    width: image.width,
    height: image.height,
    sha256: createHash('sha256').update(image.data).digest('hex'),
    source: kind === 'drawing' ? 'canvas' : 'upload',
    keep: true,
    expiresAt: null,
  };
  const file = mediaFile(s.paths.uploads, row);
  if (!file) throw new Error('This picture has nowhere to be stored.');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, image.data, { flag: 'wx' });
  try {
    s.db.insert(mediaAssets).values(row).run();
  } catch (error) {
    rmSync(file, { force: true });
    throw error;
  }
  return row;
}

export function removeImage(s: Pick<Services, 'db' | 'paths'>, row: MediaRow): void {
  s.db.delete(mediaAssets).where(eq(mediaAssets.id, row.id)).run();
  const file = mediaFile(s.paths.uploads, row);
  if (file) rmSync(file, { force: true });
}

/** Everything a profile's pictures were kept in. Called once the profile's rows are gone. */
export function removeProfileMedia(uploadsDir: string, profileId: string): void {
  const dir = profileMediaDir(uploadsDir, profileId);
  if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
}

/**
 * Removes picture files no row refers to (their skill or profile was deleted), and uploads that
 * never became part of an answer and are more than a day old. A row whose file is missing stays:
 * a restored profile has the rows and not the files.
 */
export function sweepMedia(s: Pick<Services, 'db' | 'paths' | 'now'>): number {
  let removed = 0;
  for (const row of s.db.select().from(mediaAssets).where(and(isNull(mediaAssets.attemptId), eq(mediaAssets.kind, 'upload'), lt(mediaAssets.createdAt, s.now() - UNUSED_UPLOAD_MS))).all()) {
    // (One whose file is not on this computer, after an import from another one, say, is nothing to wait for: it goes like any
    // unused upload. "Not there" is the file being absent while the uploads folder is there; a file that only could not be read is kept.)
    if (waitsWithItsProject(row)) {
      const file = mediaFile(s.paths.uploads, row);
      if (!existsSync(s.paths.uploads) || (file && existsSync(file))) continue;
    }
    removeImage(s, row);
    removed++;
  }
  if (!existsSync(s.paths.uploads)) return removed;
  for (const profileId of readdirSync(s.paths.uploads)) {
    const dir = profileMediaDir(s.paths.uploads, profileId);
    if (!dir) continue;
    const known = new Set(s.db.select({ id: mediaAssets.id }).from(mediaAssets).where(eq(mediaAssets.profileId, profileId)).all().map((r) => r.id));
    let left = 0;
    for (const name of readdirSync(dir)) {
      if (known.has(name.split('.')[0] ?? '')) {
        left++;
        continue;
      }
      rmSync(`${dir}/${name}`, { recursive: true, force: true });
      removed++;
    }
    if (left === 0) rmSync(dir, { recursive: true, force: true });
  }
  return removed;
}

// ---- Drawings ----

/** The exercise has a picture to draw on, and it could not be drawn. The drawing is then not judged at all. */
export class BackgroundError extends Error {}

/**
 * The image of a drawing, for a grader to look at: white, then the exercise's own picture when it
 * has one and it is safe to draw, then the learner's strokes in black. Made by code from the stored
 * strokes, so it shows exactly what was drawn and nothing else.
 *
 * A drawing made on a picture means nothing without it. If the exercise has a picture and it is not
 * safe to draw, or will not draw, this throws `BackgroundError` instead of leaving the picture out.
 */
export async function renderDrawing(e: DrawExercise, strokes: readonly Stroke[]): Promise<{ type: ImageType; data: Buffer; width: number; height: number }> {
  const height = e.canvas.height;
  const layers: { input: Buffer }[] = [];
  if (e.canvas.background_svg) {
    const background = safeBackground(e);
    if (!background) throw new BackgroundError('The picture to draw on is not safe to draw.');
    try {
      layers.push({ input: await sharp(Buffer.from(background, 'utf8'), { limitInputPixels: 16_000_000 }).resize(CANVAS_WIDTH, height, { fit: 'fill' }).png().toBuffer() });
    } catch {
      throw new BackgroundError('The picture to draw on could not be drawn.');
    }
  }
  layers.push({ input: Buffer.from(strokesSvg(strokes, height), 'utf8') });
  const data = await sharp({ create: { width: CANVAS_WIDTH, height, channels: 3, background: '#ffffff' } }).composite(layers).png({ compressionLevel: 9 }).toBuffer();
  return { type: 'png', data, width: CANVAS_WIDTH, height };
}

const attemptOf = (db: Db, id: string) => db.select().from(attempts).where(eq(attempts.id, id)).get();

function exerciseOf(db: Db, versionId: string, itemId: string): MediaExercise | null {
  const version = db.select().from(contentVersions).where(eq(contentVersions.id, versionId)).get();
  // A lesson's exercise, or a placement's picture to mark.
  const e = storedExercise(version?.body, itemId);
  return e && isMediaExercise(e) ? e : null;
}

/**
 * Grades a picture answer (`lessonPlay.ts` sends every drawing and upload here). A drawing that a
 * grader must look at is first turned into its image, once. Everything else is `gradeMediaAttempt`.
 */
export async function gradeMedia(s: MediaServices, attemptId: string, kind: GradeKind, opts: { alwaysSecond?: boolean; jobId?: string } = {}): Promise<GradeAttemptResult> {
  const attempt = attemptOf(s.db, attemptId);
  const e = attempt ? exerciseOf(s.db, attempt.contentVersionId, attempt.itemId) : null;
  let imageProblem: string | undefined;
  if (attempt && e?.type === 'draw_canvas') {
    const r = readMediaResponse(e, attempt.response);
    if (r?.type === 'draw_canvas' && mediaAnswerMode(e, r) === 'picture') {
      const existing = answerImage(s.db, attempt, e);
      if (!existing || !readMediaFile(s.paths.uploads, existing)) {
        try {
          if (existing) removeImage(s, existing);
          const image = await renderDrawing(e, r.strokes);
          storeImage(s, { profileId: attempt.profileId, skillId: attempt.skillId, lessonId: attempt.lessonId, itemId: attempt.itemId, attemptId: attempt.id }, image, 'drawing');
        } catch (error) {
          // No image could be made. The grade below is then "could not be graded", never a miss, and never a
          // drawing judged without the picture it was drawn on.
          if (error instanceof BackgroundError) imageProblem = UNGRADABLE_MEDIA.background;
        }
      }
    }
  }
  return gradeMediaAttempt({ db: s.db, tasks: s.tasks, now: s.now, mediaDir: s.paths.uploads, canSeeImages: () => s.getAdapter().supportsImages === true }, attemptId, kind, { imageProblem, alwaysSecond: opts.alwaysSecond, jobId: opts.jobId });
}

/** An uploaded picture becomes part of the answer that names it. From then on it is kept with that answer. */
export function attachAnswerMedia(db: Db, profileId: string, attempt: Pick<AttemptRecord, 'attemptId' | 'response'> | undefined, now: number): void {
  const response = attempt?.response as { type?: unknown; image_id?: unknown } | undefined;
  if (!attempt || response?.type !== 'upload_critique' || !mediaId.safeParse(response.image_id).success) return;
  db.update(mediaAssets)
    .set({ attemptId: attempt.attemptId, updatedAt: now })
    .where(and(eq(mediaAssets.id, String(response.image_id)), eq(mediaAssets.profileId, profileId), isNull(mediaAssets.attemptId)))
    .run();
}

/**
 * The pictures that went with a logged call, for "What was sent". The log holds a reference to each
 * (spec/12 §12.3); this says whether the picture is still here to be shown.
 */
export function callImages(s: Pick<Services, 'db' | 'paths'>, profileId: string | null, request: unknown): CallImageDto[] {
  const refs = (request as { images?: unknown } | null)?.images;
  if (!Array.isArray(refs)) return [];
  return refs.flatMap((ref): CallImageDto[] => {
    const id = mediaId.safeParse((ref as { media_id?: unknown })?.media_id);
    if (!id.success) return [];
    const { mime, bytes } = ref as { mime?: unknown; bytes?: unknown };
    const row = profileId ? s.db.select().from(mediaAssets).where(and(eq(mediaAssets.id, id.data), eq(mediaAssets.profileId, profileId))).get() : undefined;
    return [
      {
        id: id.data,
        mime: typeof mime === 'string' ? mime : '',
        bytes: typeof bytes === 'number' ? bytes : 0,
        width: row?.width ?? null,
        height: row?.height ?? null,
        available: !!row && readMediaFile(s.paths.uploads, row) !== null,
      },
    ];
  });
}

const STATUS: Record<UploadRefusal, 413 | 415 | 422> = { empty: 422, too_large: 413, svg: 415, not_an_image: 415, too_many_pixels: 422, damaged: 422 };

/** The answer to an upload that was refused: what was wrong, what to do, and the status that goes with it. */
export const uploadRefused = (c: Context, refusal: UploadRefusal) => c.json({ ...UPLOAD_REFUSALS[refusal], code: refusal }, STATUS[refusal]);

/** An exam sitting's own pictures, and a transfer question's: what `media_assets.scope` holds for each. */
export const examScope = (sittingId: string): string => `exam:${sittingId}`;
export const transferScope = (nodeId: string): string => `transfer:${nodeId}`;

/** The pictures uploaded for one question and not yet part of an answer. */
function waitingUploads(db: Db, owner: { profileId: string; lessonId: string | null; scope?: string | null; itemId?: string }): MediaRow[] {
  return db
    .select()
    .from(mediaAssets)
    .where(
      and(
        eq(mediaAssets.profileId, owner.profileId),
        owner.lessonId === null ? isNull(mediaAssets.lessonId) : eq(mediaAssets.lessonId, owner.lessonId),
        owner.scope ? eq(mediaAssets.scope, owner.scope) : isNull(mediaAssets.scope),
        ...(owner.itemId === undefined ? [] : [eq(mediaAssets.itemId, owner.itemId)]),
        eq(mediaAssets.kind, 'upload'),
        isNull(mediaAssets.attemptId),
      ),
    )
    .all();
}

/**
 * Takes one uploaded file as the picture for a question: decides what it is, keeps only its pixels, and stores it.
 * A picture uploaded earlier for the same question and never handed in is replaced. Used by a lesson's upload
 * question, by a review card that asks one again (`reviews.ts`), and, with a `scope`, by an exam sitting and a
 * transfer question, whose pictures belong to no lesson.
 */
export async function takeUpload(
  s: Pick<Services, 'db' | 'paths' | 'now'>,
  owner: { profileId: string; skillId: string; lessonId: string | null; itemId: string; scope?: string | null },
  bytes: Uint8Array,
  /** `keepWaiting`: a level's project is handed in as several pictures, so one more does not replace the ones already waiting. Everything else leaves it out. */
  opts: { keepWaiting?: boolean } = {},
): Promise<{ ok: true; picture: MediaUploadDto } | { ok: false; refusal: UploadRefusal }> {
  // A picture that belongs to no lesson must say what it does belong to.
  if (owner.lessonId === null && !owner.scope) throw new Error('This picture has nothing to belong to.');
  const stored = await reencodeUpload(bytes);
  if (!stored.ok) return stored;
  if (!opts.keepWaiting) for (const old of waitingUploads(s.db, owner)) removeImage(s, old);
  const row = storeImage(s, { ...owner, attemptId: null }, stored, 'upload');
  return { ok: true, picture: { id: row.id, mime: row.mime, width: row.width, height: row.height, bytes: row.bytes } };
}

/**
 * The picture a scoped answer may name: uploaded by this profile, for this sitting or transfer question, for this
 * very question, and not yet part of any answer. Anything else finds nothing.
 */
export function scopedUpload(db: Db, profileId: string, scope: string, itemId: string, imageId: unknown): MediaRow | undefined {
  const id = mediaId.safeParse(imageId);
  if (!id.success) return undefined;
  return waitingUploads(db, { profileId, lessonId: null, scope, itemId }).find((row) => row.id === id.data);
}

/** A stored upload as the page is told of it. */
export const uploadDto = (row: MediaRow): MediaUploadDto => ({ id: row.id, mime: row.mime, width: row.width, height: row.height, bytes: row.bytes });

/**
 * Removes the pictures uploaded under a scope that never became part of an answer: the sitting was handed in or
 * left, or (with `itemId`) that one question was answered another way. One that is part of an answer stays with it.
 */
export function removeScopedUploads(s: Pick<Services, 'db' | 'paths'>, profileId: string, scope: string, itemId?: string): number {
  const rows = waitingUploads(s.db, { profileId, lessonId: null, scope, itemId });
  for (const row of rows) removeImage(s, row);
  return rows.length;
}

/** Every picture kept under a scope for this profile, oldest first: the ones still waiting and the ones that are part of an answer. */
export function scopedPictures(db: Db, profileId: string, scope: string): MediaRow[] {
  return db
    .select()
    .from(mediaAssets)
    .where(and(eq(mediaAssets.profileId, profileId), eq(mediaAssets.scope, scope), eq(mediaAssets.kind, 'upload')))
    .all()
    .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
}

/**
 * Removes every picture kept under a scope that is not part of the answer named: the pictures of a
 * hand-in that has just been replaced, and any that were uploaded and left out. With `null`, all of them.
 */
export function removeScopedPicturesExcept(s: Pick<Services, 'db' | 'paths'>, profileId: string, scope: string, attemptId: string | null): number {
  const rows = scopedPictures(s.db, profileId, scope).filter((row) => attemptId === null || row.attemptId !== attemptId);
  for (const row of rows) removeImage(s, row);
  return rows.length;
}

/** Removes one picture that was uploaded under a scope, if it has not become part of an answer. Nothing else under that scope is touched. */
export function removeScopedUpload(s: Pick<Services, 'db' | 'paths'>, profileId: string, scope: string, id: string): void {
  const row = waitingUploads(s.db, { profileId, lessonId: null, scope }).find((r) => r.id === id);
  if (row) removeImage(s, row);
}

/** Why a picture that is about to be handed in could not be judged as a picture, in words for the learner, or null when it could. Decided by code, with no AI call. */
export function pictureProblem(s: Pick<Services, 'paths' | 'getAdapter'>, upload: MediaRow | null): string | null {
  if (s.getAdapter().supportsImages !== true) return UNGRADABLE_MEDIA.engine;
  if (!upload) return null;
  if (!readMediaFile(s.paths.uploads, upload)) return UNGRADABLE_MEDIA.unreadable;
  if (upload.width < MIN_READABLE_SIDE || upload.height < MIN_READABLE_SIDE) return UNGRADABLE_MEDIA.tooSmall(upload.width, upload.height);
  return null;
}

export function registerMediaRoutes(app: Hono, s: Services, activeProfileId: (c: Context) => string | null): void {
  const { db } = s;
  // Files left behind by a deleted skill or profile, and uploads nobody used, are cleared when the app starts.
  try {
    sweepMedia(s);
  } catch {
    /* housekeeping only */
  }

  /** A picture row, if it belongs to the profile this window is using. Another profile's id finds nothing. */
  const ownMedia = (c: Context): MediaRow | undefined => {
    const profileId = activeProfileId(c);
    const id = mediaId.safeParse(c.req.param('id'));
    if (!profileId || !id.success) return undefined;
    return db.select().from(mediaAssets).where(and(eq(mediaAssets.id, id.data), eq(mediaAssets.profileId, profileId))).get();
  };

  // The body is the file itself. Which lesson and question it answers is in the address, as ids only.
  app.post('/api/media/uploads', async (c) => {
    const profileId = activeProfileId(c);
    const lesson = db.select().from(lessons).where(eq(lessons.id, c.req.query('lesson') ?? '')).get();
    const owned = !!profileId && !!lesson && !!db.select({ id: skills.id }).from(skills).where(and(eq(skills.id, lesson.skillId), eq(skills.profileId, profileId))).get();
    if (!owned) return c.json({ error: 'No such lesson.' }, 404);
    const progress = db.select().from(lessonProgress).where(eq(lessonProgress.lessonId, lesson.id)).get();
    const itemId = c.req.query('item') ?? '';
    const exercise = progress ? exerciseOf(db, progress.contentVersionId, itemId) : null;
    if (exercise?.type !== 'upload_critique') return c.json({ error: 'There is no question here that takes a picture.' }, 400);

    // A picture uploaded earlier for the same question and never handed in is replaced.
    const taken = await takeUpload(s, { profileId, skillId: lesson.skillId, lessonId: lesson.id, itemId }, new Uint8Array(await c.req.arrayBuffer()));
    return taken.ok ? c.json(taken.picture, 201) : uploadRefused(c, taken.refusal);
  });

  app.get('/api/media/:id', (c) => {
    const row = ownMedia(c);
    const stored = row ? readMediaFile(s.paths.uploads, row) : null;
    if (!row || !stored) return c.json({ error: 'That picture is not here.' }, 404);
    c.header('Content-Type', stored.mime);
    c.header('Content-Length', String(stored.data.byteLength));
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Cache-Control', 'private, no-store');
    // Opened on its own, it is a picture and nothing else: no script, no frame, no request.
    c.header('Content-Security-Policy', "default-src 'none'; sandbox");
    return c.body(new Uint8Array(stored.data));
  });

  // Taking back a picture that has not been handed in. One that is part of an answer stays with it.
  app.delete('/api/media/:id', (c) => {
    const row = ownMedia(c);
    if (!row) return c.json({ error: 'That picture is not here.' }, 404);
    if (row.attemptId !== null || row.kind !== 'upload') return c.json({ error: 'That picture is part of an answer and stays with it.' }, 409);
    removeImage(s, row);
    return c.json({ ok: true });
  });
}
