// A learner's own material for a course (spec/09 §9.13; Phase 6, part 6c): taking pasted text or a file, reading
// its text, cutting that into passages, keeping it with the learner's other data, listing it and removing it.
//
// A file is never trusted for what it says it is. Its bytes decide: a PDF starts with the PDF mark; anything else
// must decode as text or it is refused. Its name is kept for display only and never becomes part of a path: the
// stored copy is named by the new row's id. Nothing in a file is run or obeyed. What is read from it is text, and
// that text is later given to the AI engine only inside the `grounding` field of a task's input.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  cleanText,
  cleanTitle,
  cutPassages,
  cutPdfPassages,
  decodeText,
  GROUNDING_BUDGET,
  looksLikeMarkdown,
  MATERIAL_LIMITS,
  MATERIAL_REFUSALS,
  MODEL_KNOWLEDGE,
  skillMaterialRows,
  titleFromFileName,
  type AppPaths,
  type LessonOutput,
  type MaterialDetailDto,
  type MaterialDto,
  type MaterialListDto,
  type MaterialPassageRow,
  type MaterialRefusal,
  type MaterialRow,
  type Passage,
  type SkillRow,
} from '@pace/core';
import { and, asc, contentVersions, eq, materialPassages, profiles, skillMaterials, skills, sql, stamp, type Db, type MaterialKind } from '@pace/db';
import { readPdf } from './pdfText';
import type { Services } from './services';

type MaterialServices = Pick<Services, 'db' | 'paths' | 'now'>;

/** Where the files a learner gave are kept: beside the database, one folder per profile. */
export const materialsDir = (paths: Pick<AppPaths, 'home'>): string => join(paths.home, 'media', 'materials');

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const EXT: Record<MaterialKind, string> = { text: 'txt', markdown: 'md', pdf: 'pdf' };

/** The file a row's bytes are kept in. Null for pasted text, and for a row whose ids are not what the app writes. */
export function materialFile(paths: Pick<AppPaths, 'home'>, row: Pick<MaterialRow, 'id' | 'profileId' | 'kind' | 'source'>): string | null {
  if (row.source !== 'file' || !ULID.test(row.id) || !ULID.test(row.profileId) || !EXT[row.kind]) return null;
  return join(materialsDir(paths), row.profileId, `${row.id}.${EXT[row.kind]}`);
}

export type GivenMaterial = { source: 'paste'; title: string; text: string } | { source: 'file'; title: string; fileName: string; bytes: Uint8Array };

type Read = { ok: true; kind: MaterialKind; passages: Passage[]; chars: number; pages: number | null; pagesWithoutText: number | null } | { ok: false; refusal: MaterialRefusal };

const startsWithPdfMark = (bytes: Uint8Array): boolean => Buffer.from(bytes.subarray(0, 1024)).includes('%PDF-');
const extensionOf = (name: string): string => /\.([A-Za-z0-9]{1,8})$/.exec(name)?.[1]?.toLowerCase() ?? '';
const TEXT_EXTENSIONS = new Set(['txt', 'text', 'md', 'markdown', '']);

/** Reads what was given into passages, or says why it cannot be taken. Decided from its bytes, inside fixed limits. */
async function read(given: GivenMaterial): Promise<Read> {
  const ofText = (raw: string, markdown: boolean): Read => {
    const text = cleanText(raw);
    if (!text) return { ok: false, refusal: 'empty' };
    if (text.length < MATERIAL_LIMITS.minChars) return { ok: false, refusal: 'too_short' };
    if (text.length > MATERIAL_LIMITS.charsEach) return { ok: false, refusal: 'too_long' };
    const passages = cutPassages(text);
    // Nothing to teach from was found in it (marks and no words, say): it is not taken as material that would never be used.
    if (passages.length === 0) return { ok: false, refusal: 'too_short' };
    return { ok: true, kind: markdown || looksLikeMarkdown(text) ? 'markdown' : 'text', passages, chars: text.length, pages: null, pagesWithoutText: null };
  };
  if (given.source === 'paste') return ofText(given.text, false);

  const { bytes } = given;
  const ext = extensionOf(given.fileName);
  if (bytes.byteLength === 0) return { ok: false, refusal: 'empty' };
  if (startsWithPdfMark(bytes)) {
    if (bytes.byteLength > MATERIAL_LIMITS.pdfBytes) return { ok: false, refusal: 'pdf_too_large' };
    const pdf = await readPdf(bytes);
    if (!pdf.ok) return pdf;
    const pages = pdf.pages.map(cleanText);
    const chars = pages.reduce((sum, p) => sum + p.length, 0);
    if (chars < MATERIAL_LIMITS.minChars) return { ok: false, refusal: 'pdf_no_text' };
    if (chars > MATERIAL_LIMITS.charsEach) return { ok: false, refusal: 'too_long' };
    const passages = cutPdfPassages(pages);
    if (passages.length === 0) return { ok: false, refusal: 'pdf_no_text' };
    return { ok: true, kind: 'pdf', passages, chars, pages: pages.length, pagesWithoutText: pages.filter((p) => !p).length };
  }
  if (ext === 'pdf') return { ok: false, refusal: 'pdf_damaged' };
  if (!TEXT_EXTENSIONS.has(ext)) return { ok: false, refusal: 'unknown_type' };
  if (bytes.byteLength > MATERIAL_LIMITS.textFileBytes) return { ok: false, refusal: 'file_too_large' };
  const text = decodeText(bytes);
  if (text === null) return { ok: false, refusal: 'not_text' };
  return ofText(text, ext === 'md' || ext === 'markdown');
}

/** A title when the learner gave none: the file's name, or how the text starts. */
function titleFor(given: GivenMaterial, passages: Passage[]): string {
  const own = cleanTitle(given.title);
  if (own) return own;
  if (given.source === 'file') {
    const fromName = titleFromFileName(given.fileName);
    if (fromName) return fromName;
  }
  const first = passages[0];
  const heading = first && !/^(part|page) \d+/.test(first.label) ? first.label.split(' › ')[0]! : '';
  return cleanTitle(heading || (first?.text.split('\n')[0] ?? '').slice(0, 60)) || 'Your notes';
}

/**
 * Adds one piece of material to a skill: reads it, checks every limit, and stores its passages (and a file's own
 * bytes). The skill's material revision moves on, so a course plan or a lesson being written at this moment is
 * written again from what is there now.
 */
export async function addMaterial(s: MaterialServices, skill: Pick<SkillRow, 'id' | 'profileId'>, given: GivenMaterial): Promise<{ ok: true; row: MaterialRow } | { ok: false; refusal: MaterialRefusal }> {
  const got = await read(given);
  if (!got.ok) return got;
  const bytes = given.source === 'file' ? Buffer.from(given.bytes) : Buffer.from(given.text, 'utf8');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const now = s.now();
  const meta = stamp(now);
  const outcome = s.db.transaction((tx): { ok: true; row: MaterialRow } | { ok: false; refusal: MaterialRefusal } => {
    // The skill may have gone while the file was being read.
    if (!tx.select({ id: skills.id }).from(skills).where(eq(skills.id, skill.id)).get()) return { ok: false, refusal: 'empty' };
    const have = skillMaterialRows(tx, skill.id);
    if (have.some((m) => m.sha256 === sha256)) return { ok: false, refusal: 'duplicate' };
    if (have.length >= MATERIAL_LIMITS.perSkill) return { ok: false, refusal: 'too_many' };
    if (have.reduce((sum, m) => sum + m.chars, 0) + got.chars > MATERIAL_LIMITS.charsPerSkill) return { ok: false, refusal: 'skill_full' };
    tx.update(skills).set({ materialRevision: sql`${skills.materialRevision} + 1` }).where(eq(skills.id, skill.id)).run();
    const number = tx.select({ r: skills.materialRevision }).from(skills).where(eq(skills.id, skill.id)).get()!.r;
    const key = `m${number}`;
    const row: MaterialRow = {
      ...meta,
      profileId: skill.profileId,
      skillId: skill.id,
      key,
      title: titleFor(given, got.passages),
      kind: got.kind,
      source: given.source,
      fileName: given.source === 'file' ? cleanTitle(given.fileName.replace(/^.*[\\/]/, '')) || null : null,
      bytes: bytes.byteLength,
      sha256,
      chars: got.chars,
      passages: got.passages.length,
      pages: got.pages,
      pagesWithoutText: got.pagesWithoutText,
    };
    tx.insert(skillMaterials).values(row).run();
    got.passages.forEach((p, ordinal) => {
      tx.insert(materialPassages)
        .values({ ...stamp(now), materialId: row.id, skillId: skill.id, key: `${key}p${ordinal + 1}`, ordinal, label: p.label, text: p.text, chars: p.text.length, usedAt: null })
        .run();
    });
    return { ok: true, row };
  });
  if (!outcome.ok || given.source !== 'file') return outcome;
  const file = materialFile(s.paths, outcome.row);
  try {
    if (!file) throw new Error('This file has nowhere to be stored.');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes, { flag: 'wx' });
  } catch (error) {
    s.db.delete(skillMaterials).where(eq(skillMaterials.id, outcome.row.id)).run();
    // Part of it may have been written (a full disk). It goes too, unless the name was already taken by another file.
    if (file && (error as NodeJS.ErrnoException | null)?.code !== 'EEXIST') rmSync(file, { force: true });
    throw error;
  }
  return outcome;
}

/**
 * Removes one piece of material: its row, its passages and its file. From here on no call is given any of it.
 * Lessons already written keep what they took from it, and a pointer in one of them still reads.
 */
export function removeMaterial(s: Pick<Services, 'db' | 'paths'>, row: MaterialRow): void {
  s.db.transaction((tx) => {
    tx.delete(skillMaterials).where(eq(skillMaterials.id, row.id)).run();
    tx.update(skills).set({ materialRevision: sql`${skills.materialRevision} + 1` }).where(eq(skills.id, row.skillId)).run();
  });
  const file = materialFile(s.paths, row);
  if (file) rmSync(file, { force: true });
}

/** Everything a profile's material files were kept in. Called once the profile's rows are gone. */
export function removeProfileMaterials(paths: Pick<AppPaths, 'home'>, profileId: string): void {
  if (!ULID.test(profileId)) return;
  rmSync(join(materialsDir(paths), profileId), { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
}

/**
 * Removes material files no row refers to: their skill or their profile was deleted. A row whose file is missing
 * stays, as a restored profile has the rows (and so the text) and not the files.
 */
export function sweepMaterials(s: Pick<Services, 'db' | 'paths'>): number {
  const root = materialsDir(s.paths);
  if (!existsSync(root)) return 0;
  let removed = 0;
  for (const profileId of readdirSync(root)) {
    const dir = join(root, profileId);
    // Only the app's own folders are looked into; anything else that turned up here is left alone.
    if (!ULID.test(profileId) || !statSync(dir).isDirectory()) continue;
    const owner = ULID.test(profileId) ? s.db.select({ id: profiles.id }).from(profiles).where(eq(profiles.id, profileId)).get() : undefined;
    const known = new Set(owner ? s.db.select({ id: skillMaterials.id }).from(skillMaterials).where(eq(skillMaterials.profileId, profileId)).all().map((r) => r.id) : []);
    let left = 0;
    for (const name of readdirSync(dir)) {
      if (known.has(name.split('.')[0] ?? '')) {
        left++;
        continue;
      }
      rmSync(join(dir, name), { recursive: true, force: true });
      removed++;
    }
    if (left === 0) rmSync(dir, { recursive: true, force: true });
  }
  return removed;
}

// ---- Views ----

/** The passages that written lessons of a skill point to, by key. */
function pointedTo(db: Db, skillId: string): Set<string> {
  const out = new Set<string>();
  const versions = db.select({ body: contentVersions.body }).from(contentVersions).where(and(eq(contentVersions.skillId, skillId), eq(contentVersions.kind, 'lesson'), eq(contentVersions.status, 'published'))).all();
  for (const v of versions) {
    const body = v.body as Partial<LessonOutput> | null;
    for (const seg of body?.segments ?? []) if (seg.kind === 'resolve') for (const id of seg.sources) if (id !== MODEL_KNOWLEDGE) out.add(id);
    for (const e of body?.exercises ?? []) for (const id of e.sources) if (id !== MODEL_KNOWLEDGE) out.add(id);
  }
  return out;
}

const SECTIONS_SHOWN = 40;

function materialDto(s: Pick<Services, 'paths'>, row: MaterialRow, passages: MaterialPassageRow[], pointed: Set<string>): MaterialDto {
  const own = passages.filter((p) => p.materialId === row.id);
  const sections = [...new Set(own.map((p) => p.label))];
  const file = materialFile(s.paths, row);
  return {
    id: row.id,
    key: row.key,
    title: row.title,
    kind: row.kind,
    source: row.source,
    fileName: row.fileName,
    bytes: row.bytes,
    chars: row.chars,
    passages: own.length,
    pages: row.pages,
    pagesWithoutText: row.pagesWithoutText,
    passagesUsed: own.filter((p) => p.usedAt !== null).length,
    passagesPointedTo: own.filter((p) => pointed.has(p.key)).length,
    sections: sections.slice(0, SECTIONS_SHOWN),
    sectionsTotal: sections.length,
    opening: (own[0]?.text ?? '').slice(0, 280),
    fileHere: row.source === 'file' ? !!file && existsSync(file) : null,
    createdAt: row.createdAt,
  };
}

const passagesOf = (db: Db, skillId: string): MaterialPassageRow[] => db.select().from(materialPassages).where(eq(materialPassages.skillId, skillId)).orderBy(asc(materialPassages.ordinal)).all();

export function materialList(s: Pick<Services, 'db' | 'paths'>, skillId: string): MaterialListDto {
  const rows = skillMaterialRows(s.db, skillId);
  const passages = rows.length > 0 ? passagesOf(s.db, skillId) : [];
  const pointed = rows.length > 0 ? pointedTo(s.db, skillId) : new Set<string>();
  const { perSkill, textFileBytes, pdfBytes, pdfPages, charsEach, charsPerSkill } = MATERIAL_LIMITS;
  return {
    materials: rows.map((row) => materialDto(s, row, passages, pointed)),
    chars: rows.reduce((sum, m) => sum + m.chars, 0),
    limits: { perSkill, textFileBytes, pdfBytes, pdfPages, charsEach, charsPerSkill },
    perCall: { ...GROUNDING_BUDGET },
    pdf: true,
  };
}

const STATUS: Record<MaterialRefusal, 409 | 413 | 415 | 422> = {
  empty: 422,
  too_short: 422,
  file_too_large: 413,
  pdf_too_large: 413,
  unknown_type: 415,
  not_text: 415,
  too_long: 413,
  skill_full: 409,
  too_many: 409,
  duplicate: 409,
  pdf_damaged: 422,
  pdf_locked: 422,
  pdf_too_many_pages: 413,
  pdf_no_text: 422,
  pdf_too_slow: 422,
  pdf_unavailable: 415,
};

const refused = (c: Context, refusal: MaterialRefusal) => c.json({ ...MATERIAL_REFUSALS[refusal], code: refusal }, STATUS[refusal]);

/** A header that carries a name, sent percent-encoded so any characters survive. Never used as a path. */
function headerText(c: Context, name: string): string {
  const raw = c.req.header(name) ?? '';
  try {
    return decodeURIComponent(raw).slice(0, 300);
  } catch {
    return '';
  }
}

export function registerMaterialRoutes(app: Hono, s: Services, activeProfileId: (c: Context) => string | null): void {
  const { db } = s;
  // Files left behind by a deleted skill or profile are cleared when the app starts.
  try {
    sweepMaterials(s);
  } catch {
    /* housekeeping only */
  }

  /** The skill in the address, if it belongs to the profile this window is using. Another profile's id finds nothing. */
  const ownSkill = (c: Context): SkillRow | undefined => {
    const profileId = activeProfileId(c);
    if (!profileId) return undefined;
    return db.select().from(skills).where(and(eq(skills.id, c.req.param('id') ?? ''), eq(skills.profileId, profileId))).get();
  };
  const ownMaterial = (c: Context, skill: SkillRow): MaterialRow | undefined =>
    db.select().from(skillMaterials).where(and(eq(skillMaterials.id, c.req.param('materialId') ?? ''), eq(skillMaterials.skillId, skill.id), eq(skillMaterials.profileId, skill.profileId))).get();
  const notFound = (c: Context) => c.json({ error: 'No such skill.' }, 404);
  /** A skill the app declined has no course to build on anything. */
  const closed = (c: Context) => c.json({ error: 'This skill has no course, so there is nothing to add material to.' }, 409);

  app.get('/api/skills/:id/materials', (c) => {
    const skill = ownSkill(c);
    return skill ? c.json(materialList(s, skill.id)) : notFound(c);
  });

  // Pasted text.
  app.post('/api/skills/:id/materials', async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const skill = ownSkill(c);
    if (!skill) return notFound(c);
    if (skill.status === 'declined') return closed(c);
    // The length is judged after the text is cleaned, in `read`, so the words of a refusal are the same for a file.
    const parsed = z.object({ title: z.string().max(300).default(''), text: z.string() }).safeParse(body);
    if (!parsed.success) return refused(c, 'empty');
    const added = await addMaterial(s, skill, { source: 'paste', title: parsed.data.title, text: parsed.data.text });
    return added.ok ? c.json(materialList(s, skill.id), 201) : refused(c, added.refusal);
  });

  // A file. The body is the file itself; its name comes in a header, for display only.
  app.post('/api/skills/:id/materials/uploads', async (c) => {
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    const skill = ownSkill(c);
    if (!skill) return notFound(c);
    if (skill.status === 'declined') return closed(c);
    const added = await addMaterial(s, skill, { source: 'file', title: headerText(c, 'x-pace-material-title'), fileName: headerText(c, 'x-pace-file-name'), bytes });
    return added.ok ? c.json(materialList(s, skill.id), 201) : refused(c, added.refusal);
  });

  // Everything that was read from one material, for the learner to look through.
  app.get('/api/skills/:id/materials/:materialId', (c) => {
    const skill = ownSkill(c);
    const row = skill && ownMaterial(c, skill);
    if (!skill || !row) return c.json({ error: 'That material is not here.' }, 404);
    const passages = passagesOf(db, skill.id);
    const detail: MaterialDetailDto = {
      ...materialDto(s, row, passages, pointedTo(db, skill.id)),
      text: passages.filter((p) => p.materialId === row.id).map((p) => ({ key: p.key, label: p.label, text: p.text, used: p.usedAt !== null })),
    };
    return c.json(detail);
  });

  app.delete('/api/skills/:id/materials/:materialId', (c) => {
    const skill = ownSkill(c);
    const row = skill && ownMaterial(c, skill);
    if (!skill || !row) return c.json({ error: 'That material is not here.' }, 404);
    removeMaterial(s, row);
    return c.json(materialList(s, skill.id));
  });
}
