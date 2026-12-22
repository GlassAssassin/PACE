import { createRequire } from 'node:module';
import type { Context, Hono } from 'hono';
import {
  COURSE_IMPORT_LIMIT_BYTES,
  CourseFileError,
  courseOrigin,
  exportCourse,
  exportProfile,
  importCourse,
  importProfile,
  portabilityTables,
  PROFILE_EXPORT_SCHEMA,
  PROFILE_IMPORT_LIMIT_BYTES,
  PROFILE_TABLE_CLASSIFICATION,
  ProfilePortabilityError,
  type GetPortabilityTableConfig,
} from '@pace/core';
import { and, eq, migrationTags, OlderRowsError, skills, upgradeRows } from '@pace/db';
import { registerBackupRoutes } from './backups';
import type { Services } from './services';

// Drizzle belongs to @pace/db. Resolve its existing dependency there, without adding a
// second dependency or exposing infrastructure modules to the core package.
const { getTableConfig } = createRequire(import.meta.resolve('@pace/db'))('drizzle-orm/sqlite-core') as { getTableConfig: GetPortabilityTableConfig };
export const profilePortabilityTables = portabilityTables(getTableConfig);

export const PROFILE_IMPORT_PATH = '/api/profiles/import';

/**
 * A profile file written by an older version of the app, with its rows brought up to this version; any other
 * input is handed back as it is, for the import to accept or to refuse in its own words.
 *
 * A file holds rows as the database had them on the day it was written, and names that version. Rows from an
 * older version are taken the way the real database went: through the app's own migrations, in a scratch
 * database (`upgradeRows`, @pace/db). What comes back is then checked by `importProfile` like any file of this
 * version, so an older file is trusted no more than a new one. A file from a newer version is not touched: this
 * copy cannot know what its rows mean.
 */
export function broughtUpToDate(input: unknown): unknown {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return input;
  const file = input as Record<string, unknown>;
  const tables = file.tables;
  if (file.format !== 'pace-profile-export' || file.formatVersion !== 1 || typeof file.schema !== 'string' || file.schema === PROFILE_EXPORT_SCHEMA) return input;
  if (typeof tables !== 'object' || tables === null || Array.isArray(tables) || !migrationTags().includes(file.schema)) return input;
  const kinds = Object.entries(PROFILE_TABLE_CLASSIFICATION);
  const profile = kinds.filter(([, kind]) => kind === 'profile').map(([name]) => name);
  const never = kinds.filter(([, kind]) => kind !== 'profile').map(([name]) => name);
  try {
    return { ...file, schema: PROFILE_EXPORT_SCHEMA, tables: upgradeRows(tables as Record<string, unknown>, file.schema, profile, never) };
  } catch (error) {
    if (error instanceof OlderRowsError) throw new ProfilePortabilityError(`This file was written by an older version of PACE and could not be brought up to this one. ${error.message} Nothing was imported.`);
    throw error;
  }
}
export const COURSE_IMPORT_PATH = '/api/skills/import';
/**
 * The two requests that may be larger than 1 MiB because they carry a file, and how large each may be.
 * `app.ts` reads this when it sets the limit for a request; every other request keeps the ordinary limit.
 */
export function importLimit(method: string, path: string): { maxSize: number; message: string } | null {
  if (method !== 'POST') return null;
  if (path === PROFILE_IMPORT_PATH) return { maxSize: PROFILE_IMPORT_LIMIT_BYTES, message: 'The import file is too large. The limit is 50 MiB.' };
  if (path === COURSE_IMPORT_PATH) return { maxSize: COURSE_IMPORT_LIMIT_BYTES, message: 'The course file is too large. The limit is 20 MiB.' };
  return null;
}

export function registerPortabilityRoutes(app: Hono, s: Services, activeProfileId: (c: Context) => string | null): void {
  app.get('/api/profiles/:id/export', (c) => {
    if (activeProfileId(c) !== c.req.param('id')) return c.json({ error: 'Choose this profile before exporting it.' }, 403);
    c.header('Cache-Control', 'no-store');
    return c.json(exportProfile(s.db, profilePortabilityTables, c.req.param('id'), s.version, s.now()));
  });
  app.post(PROFILE_IMPORT_PATH, async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    try {
      return c.json(importProfile(s.db, profilePortabilityTables, broughtUpToDate(body)), 201);
    } catch (error) {
      if (error instanceof ProfilePortabilityError) return c.json({ error: error.message }, 400);
      throw error;
    }
  });

  // ---- A course as a file (Phase 6). Neither route makes an AI call. ----
  /** The skill in the URL, if it belongs to the profile this window is using. */
  const ownSkill = (c: Context) => {
    const profileId = activeProfileId(c);
    if (!profileId) return undefined;
    return s.db.select().from(skills).where(and(eq(skills.id, c.req.param('id') ?? ''), eq(skills.profileId, profileId))).get();
  };

  // Registered before the skill routes, so `import` is never read as a skill's id.
  app.post(COURSE_IMPORT_PATH, async (c) => {
    const profileId = activeProfileId(c);
    if (!profileId) return c.json({ error: 'Choose a profile first.' }, 400);
    const body: unknown = await c.req.json().catch(() => null);
    if (body === null) return c.json({ error: 'This file could not be read. Choose a PACE course file.' }, 400);
    try {
      return c.json(importCourse(s.db, profileId, body, s.now()), 201);
    } catch (error) {
      if (error instanceof CourseFileError) return c.json({ error: error.message }, 400);
      throw error;
    }
  });

  app.get('/api/skills/:id/course-file', (c) => {
    const skill = ownSkill(c);
    if (!skill) return c.json({ error: 'No such skill.' }, 404);
    c.header('Cache-Control', 'no-store');
    try {
      return c.json(exportCourse(s.db, skill.id, s.version, s.now()));
    } catch (error) {
      if (error instanceof CourseFileError) return c.json({ error: error.message }, 409);
      throw error;
    }
  });

  // Where a course came from: null for one written on this copy.
  app.get('/api/skills/:id/origin', (c) => {
    const skill = ownSkill(c);
    return skill ? c.json({ origin: courseOrigin(s.db, skill.id) }) : c.json({ error: 'No such skill.' }, 404);
  });

  registerBackupRoutes(app, s.backups);
}
