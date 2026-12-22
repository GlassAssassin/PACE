// Automatic backups (Phase 6, part 6d). Off until the owner names a folder. A backup is the existing
// profile export, one file per profile, written to that folder with the date in its name. It runs when
// the app starts and one is due, and then on its schedule while the app is open. It makes no AI call.
//
// The rule this file is built around: **the only files it ever removes are ones it wrote itself.** It
// keeps a list of every file it has written (name, folder, size, and a SHA-256 of what was written). A
// file is removed only when it is on that list for the folder in use, its name has this feature's own
// pattern, it is still a plain file, and what is in it is still, byte for byte, what was written.
// Anything else in the folder is never changed, moved or removed, whatever it is called. A backup that
// fails removes nothing of its own profile: a profile's oldest backup goes only once its new one is written.
//
// What this does not defend against: someone who can write in the app's own data folder can edit the
// list. They can also delete the database, so the list is not a boundary against them; it is a record
// that keeps the feature from mistaking another file for its own.
import { createHash, randomBytes } from 'node:crypto';
import { constants, copyFileSync, existsSync, linkSync, lstatSync, readFileSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { BACKUP_KEEP_MAX, BACKUP_KEEP_MIN, exportProfile, localDate, PROFILE_IMPORT_LIMIT_BYTES, type AppPaths, type BackupEvery, type BackupSettings, type BackupStatusDto, type PortabilityTable } from '@pace/core';
import { profiles, type Db } from '@pace/db';

interface WrittenFile {
  folder: string;
  name: string;
  bytes: number;
  /** SHA-256 of the bytes written, in hex. A file is the one that was written only while this still holds. */
  sha256: string;
  profileId: string;
  at: number;
}

const sha256 = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');

interface BackupState {
  version: 1;
  settings: BackupSettings;
  lastSuccess: { at: number; folder: string; files: number } | null;
  /** Why the newest try failed. Cleared by the next one that works. */
  lastFailure: { at: number; message: string } | null;
  lastTryAt: number | null;
  /** Every backup file this feature wrote and has not removed since. The only files it may remove. */
  written: WrittenFile[];
}

const DEFAULTS: BackupSettings = { enabled: false, folder: '', every: 'day', keep: 7 };
const DAY_MS = 86_400_000;
/** After a try that failed, the next one waits this long, so a missing folder is not hammered. */
const RETRY_MS = 60 * 60_000;
/** How often the server looks whether a backup is due while the app is open. */
const LOOK_EVERY_MS = 15 * 60_000;
const MAX_LISTED = 5000;

/**
 * A backup file's name: `pace-backup-<name>-<profile id>-<YYYYMMDD>-<HHMMSS>.json`. The profile's name is
 * there for the owner to read, reduced to plain letters and digits; the id is what tells profiles apart.
 * Only a name of exactly this form is ever treated as a backup.
 */
export const BACKUP_NAME = /^pace-backup-(?:[a-z0-9]{1,24}-)?([0-9A-HJKMNP-TV-Z]{26})-(\d{8})-(\d{6})\.json$/;

const two = (n: number): string => String(n).padStart(2, '0');
export function backupFileName(profile: { id: string; displayName: string }, at: number): string {
  const d = new Date(at);
  const slug = profile.displayName.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 24);
  const day = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}`;
  const time = `${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
  return `pace-backup-${slug ? `${slug}-` : ''}${profile.id}-${day}-${time}.json`;
}

/** Windows compares paths without regard to case. */
const fold = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p);
const samePath = (a: string, b: string): boolean => fold(a) === fold(b);
/** True when `inner` is `outer` or anywhere beneath it. Both must already be resolved. */
export function isInside(inner: string, outer: string): boolean {
  const rel = relative(fold(outer), fold(inner));
  // Outside means the way there starts by going up: `..` itself, or `..` and a separator. A folder whose own name begins with two dots is inside.
  const goesUp = rel === '..' || rel.startsWith(`..${sep}`) || rel.startsWith('../');
  return rel === '' || (!goesUp && !isAbsolute(rel));
}

/** True while `folder` is still the very folder it was when it was checked: there, and not swapped for a link that leads elsewhere. */
function stillThatFolder(folder: string): boolean {
  try {
    return samePath(realpathSync.native(folder), folder) && statSync(folder).isDirectory();
  } catch {
    return false;
  }
}
const moved = (): Error => Object.assign(new Error('moved'), { code: 'EMOVED' });
const real = (p: string): string => {
  try {
    return realpathSync.native(p);
  } catch {
    return resolve(p);
  }
};

export type FolderCheck = { ok: true; folder: string } | { ok: false; error: string };

/**
 * Checks a folder the owner typed. It must be a full path to a folder that exists and can be written
 * in, and it must not be the app's own data folder or its program folder, or anywhere inside them:
 * a backup kept beside the thing it backs up is lost with it, and the program folder is replaced on an update.
 * Links and `..` are resolved first, so a path that only looks as if it is elsewhere is caught too.
 */
export function checkBackupFolder(typed: string, own: { home: string; program: string }): FolderCheck {
  const raw = typed.trim().replace(/^"(.*)"$/, '$1').trim();
  if (!raw) return { ok: false, error: 'Type or paste the full path of a folder, such as D:\\Backups\\PACE.' };
  if (raw.length > 400 || raw.includes('\0')) return { ok: false, error: 'That path is too long, or has a character a path cannot have.' };
  if (/^\\\\[?.]\\/.test(raw)) return { ok: false, error: 'That kind of path cannot be used. Type an ordinary folder path, such as D:\\Backups\\PACE.' };
  // A network share would be sent the user's Windows sign-in when it is checked, and every backup after that.
  if (/^[\\/]{2}/.test(raw)) return { ok: false, error: 'A network folder cannot be used for backups. Choose a folder on a disk of this computer, such as D:\\Backups\\PACE.' };
  if (!isAbsolute(raw)) return { ok: false, error: 'Type the full path, starting from the drive, such as D:\\Backups\\PACE. A path that starts from “here” means nothing to the app.' };
  const typedPath = resolve(raw);
  let stat;
  try {
    stat = statSync(typedPath);
  } catch {
    return { ok: false, error: 'There is no folder at that path. Make the folder first, then set it here.' };
  }
  if (!stat.isDirectory()) return { ok: false, error: 'That path is a file, not a folder.' };
  const folder = real(typedPath);
  if (isInside(folder, real(own.home))) return { ok: false, error: 'That folder is inside the app’s own data folder. A backup kept there would be lost together with the data it copies. Choose a folder somewhere else, best on another disk.' };
  if (isInside(folder, real(own.program))) return { ok: false, error: 'That folder is inside the app’s own program folder, which is replaced when the app is updated. Choose a folder somewhere else.' };
  // The only way to know a folder can be written in is to write in it: one small file of the app's own, made new and removed at once.
  const probe = join(folder, `.pace-backup-check-${randomBytes(8).toString('hex')}.tmp`);
  try {
    writeFileSync(probe, 'PACE checks that it can write here.', { flag: 'wx' });
  } catch (e) {
    return { ok: false, error: writeProblem(e) };
  }
  try {
    unlinkSync(probe);
  } catch {
    /* The check file is the app's own; a leftover one is harmless and says what it is. */
  }
  return { ok: true, folder };
}

const taken = (): Error => Object.assign(new Error('exists'), { code: 'EEXIST' });

/**
 * Gives a finished file its real name without ever replacing a file that is there. A hard link refuses a
 * name that is taken, on every system, and the file is whole the moment it has the name. A disk that
 * has no hard links (many USB sticks, some network shares) gets a copy that refuses a name that is
 * taken in the same way. Never a rename: a rename replaces what is there. `link` is a seam for tests.
 */
export function publish(part: string, file: string, link: (from: string, to: string) => void = linkSync): void {
  try {
    link(part, file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw e;
    // Whatever kept the link from being made, the copy either makes the file new or fails: it cannot replace one.
    copyFileSync(part, file, constants.COPYFILE_EXCL);
  }
  rmSync(part, { force: true });
}

/** Why a write failed, in words a person can act on. */
export function writeProblem(e: unknown): string {
  const code = (e as NodeJS.ErrnoException | null)?.code ?? '';
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'The backup folder is not there any more.';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return 'The app is not allowed to write in that folder.';
  if (code === 'ENOSPC' || code === 'EDQUOT') return 'The disk that folder is on is full.';
  if (code === 'EBUSY' || code === 'EIO') return 'The disk that folder is on did not answer.';
  return `The backup could not be written${code ? ` (${code})` : ''}.`;
}

/** When the next backup is due, given the newest one that worked and the newest try. */
export function nextBackupDue(s: Pick<BackupState, 'settings' | 'lastSuccess' | 'lastTryAt' | 'lastFailure'>, now: number): number | null {
  if (!s.settings.enabled || !s.settings.folder) return null;
  let due = now;
  if (s.lastSuccess) {
    if (s.settings.every === 'week') due = s.lastSuccess.at + 7 * DAY_MS;
    // "Each day the app is opened": once on each calendar day, by this computer's clock.
    else due = localDate(s.lastSuccess.at) === localDate(now) ? startOfNextLocalDay(now) : now;
  }
  // A try that failed is not repeated at once.
  if (s.lastFailure && s.lastTryAt !== null && s.lastTryAt + RETRY_MS > due) due = Math.max(due, s.lastTryAt + RETRY_MS);
  return due;
}
function startOfNextLocalDay(now: number): number {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
}

/**
 * Removes this profile's oldest backups beyond `keep`, and only ever files on the app's own list:
 * written by it, into this folder, under a name of its own pattern, still a plain file, and still
 * holding exactly what was written (the same size and the same SHA-256). A listed file that is gone,
 * changed, or no longer a plain file is taken off the list and left exactly as it is. Nothing is removed
 * once the folder is no longer the folder that was checked. Returns the list that remains.
 */
export function rotateBackups(written: WrittenFile[], folder: string, profileId: string, keep: number): { written: WrittenFile[]; removed: string[] } {
  if (!stillThatFolder(folder)) return { written, removed: [] };
  const mine = written.filter((w) => samePath(w.folder, folder) && w.profileId === profileId).sort((a, b) => b.at - a.at || b.name.localeCompare(a.name));
  const drop = new Set<WrittenFile>();
  const removed: string[] = [];
  for (const w of mine.slice(Math.max(BACKUP_KEEP_MIN, keep))) {
    drop.add(w);
    const match = BACKUP_NAME.exec(w.name);
    if (!match || match[1] !== profileId) continue;
    const file = join(folder, w.name);
    // The name holds no separator, so this is a file directly in the folder; checked all the same.
    if (!samePath(resolve(file), join(resolve(folder), w.name))) continue;
    try {
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.size !== w.bytes || typeof w.sha256 !== 'string') continue;
      // Read last, and removed straight after: what is removed is what was just seen to be the file that was written.
      if (sha256(readFileSync(file)) !== w.sha256 || !stillThatFolder(folder)) continue;
      unlinkSync(file);
      removed.push(w.name);
    } catch {
      /* Gone already, or not ours to remove: either way it is left alone. */
    }
  }
  return { written: written.filter((w) => !drop.has(w)), removed };
}

export interface BackupOptions {
  db: Db;
  paths: AppPaths;
  version: string;
  now(): number;
  /** The profile tables an export holds (`profilePortabilityTables`). */
  tables(): PortabilityTable[];
  /** The app's program folder. A backup folder may not be inside it. */
  programRoot?: string;
  /** Tests only: stands in for writing the temporary file (which exists, empty, when this is called), to make a full disk or a refused write. */
  writeFile?: (file: string, data: string) => Promise<void>;
  /** The largest backup that is written: what the import can read back. Tests make it small. */
  maxBytes?: number;
}

export interface Backups {
  status(): BackupStatusDto;
  /** Saves the settings. A folder is checked before it is accepted. */
  save(input: { enabled: boolean; folder: string; every: BackupEvery; keep: number }): { ok: true; status: BackupStatusDto } | { ok: false; error: string };
  /** Writes a backup of every profile now, whether or not one is due. */
  runNow(): Promise<BackupStatusDto>;
  /** Writes a backup if one is due. Used at start-up and by the timer. */
  runIfDue(): Promise<void>;
  /** Looks once now, without holding anything up, and then every few minutes. */
  start(): void;
  stop(): void;
}

const PROGRAM_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

export function createBackups(o: BackupOptions): Backups {
  const stateFile = join(o.paths.home, 'backups.json');
  const own = { home: o.paths.home, program: o.programRoot ?? PROGRAM_ROOT };
  let running: Promise<void> | null = null;
  let timer: NodeJS.Timeout | null = null;

  const read = (): BackupState => {
    const empty: BackupState = { version: 1, settings: { ...DEFAULTS }, lastSuccess: null, lastFailure: null, lastTryAt: null, written: [] };
    try {
      if (!existsSync(stateFile)) return empty;
      const saved = JSON.parse(readFileSync(stateFile, 'utf8')) as Partial<BackupState>;
      const st = saved.settings;
      return {
        version: 1,
        settings: {
          enabled: st?.enabled === true && typeof st.folder === 'string' && st.folder !== '',
          folder: typeof st?.folder === 'string' ? st.folder : '',
          every: st?.every === 'week' ? 'week' : 'day',
          keep: Number.isInteger(st?.keep) ? Math.min(BACKUP_KEEP_MAX, Math.max(BACKUP_KEEP_MIN, st!.keep)) : DEFAULTS.keep,
        },
        lastSuccess: saved.lastSuccess && typeof saved.lastSuccess.at === 'number' ? saved.lastSuccess : null,
        lastFailure: saved.lastFailure && typeof saved.lastFailure.message === 'string' ? saved.lastFailure : null,
        lastTryAt: typeof saved.lastTryAt === 'number' ? saved.lastTryAt : null,
        written: Array.isArray(saved.written) ? saved.written.filter((w) => w && typeof w.name === 'string' && typeof w.folder === 'string' && typeof w.bytes === 'number' && typeof w.sha256 === 'string' && typeof w.profileId === 'string' && typeof w.at === 'number') : [],
      };
    } catch {
      // A settings file that cannot be read turns backups off, and forgets the list: nothing is removed on a guess.
      return empty;
    }
  };
  const save = (state: BackupState): void => {
    const tmp = `${stateFile}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(tmp, JSON.stringify({ ...state, written: state.written.slice(-MAX_LISTED) }, null, 2), 'utf8');
    renameSync(tmp, stateFile);
  };
  const statusOf = (state: BackupState): BackupStatusDto => ({ settings: state.settings, lastSuccess: state.lastSuccess, lastFailure: state.lastFailure, running: running !== null, nextDueAt: nextBackupDue(state, o.now()) });

  /** One backup of every profile. Never throws: what went wrong is recorded for the page to show. */
  async function run(): Promise<void> {
    let state = read();
    if (!state.settings.enabled || !state.settings.folder) return;
    const at = o.now();
    const fail = (message: string): void => {
      state = { ...read(), lastTryAt: at, lastFailure: { at, message }, written: state.written };
      save(state);
    };
    // The folder is checked again every time: it may have gone, or been swapped for a link, since it was set.
    if (!existsSync(state.settings.folder)) return fail(`The backup folder is not there any more: ${state.settings.folder}. Bring it back, or set another folder. Earlier backups were not touched.`);
    const checked = checkBackupFolder(state.settings.folder, own);
    if (!checked.ok) return fail(checked.error);
    if (!samePath(checked.folder, state.settings.folder)) return fail('The backup folder now leads somewhere else than when it was set. Set it again in Settings to go on.');
    const folder = state.settings.folder;
    const everyone = o.db.select({ id: profiles.id, displayName: profiles.displayName }).from(profiles).all();
    let files = 0;
    const problems: string[] = [];
    for (const profile of everyone) {
      // One profile at a time, with room for requests in between: the export itself is a database read.
      await new Promise<void>((next) => setImmediate(next));
      const name = backupFileName(profile, at);
      const file = join(folder, name);
      const part = `${file}.part`;
      try {
        // The id is part of the name. One that is not of the app's own making could lead out of the folder.
        if (!BACKUP_NAME.test(name)) throw new Error('not a backup name');
        const data = JSON.stringify(exportProfile(o.db, o.tables(), profile.id, o.version, at).json);
        // A backup the import could not read back is no backup. It is not written, so it never pushes out one that can be restored.
        if (Buffer.byteLength(data, 'utf8') > (o.maxBytes ?? PROFILE_IMPORT_LIMIT_BYTES)) throw Object.assign(new Error('too large'), { code: 'ETOOBIG' });
        if (!stillThatFolder(folder)) throw moved();
        if (existsSync(file)) throw taken();
        // Written under a temporary name and given its real name when whole, so a half-written file never passes for a backup.
        // The temporary file is made new here, by a create that refuses a name that is taken, and it is written through the
        // handle that create gave: the name is never opened a second time, so nothing put under it afterwards can be written into.
        const handle = await open(part, 'wx');
        try {
          try {
            await (o.writeFile ? o.writeFile(part, data) : handle.writeFile(data, 'utf8'));
          } finally {
            await handle.close();
          }
          // The write waited on the disk. The folder is looked at again before the file is given its name there.
          if (!stillThatFolder(folder)) throw moved();
          publish(part, file);
        } catch (e) {
          // The temporary file is the app's own, and is cleared away only while the folder is still the folder it was made in.
          // If the folder has been exchanged, nothing is removed by a path that now leads somewhere else: the file is left.
          if (stillThatFolder(folder)) rmSync(part, { force: true });
          throw e;
        }
        state.written.push({ folder, name, bytes: Buffer.byteLength(data, 'utf8'), sha256: sha256(data), profileId: profile.id, at });
        files++;
        // Old backups go only after the new one is safely written.
        state.written = rotateBackups(state.written, folder, profile.id, state.settings.keep).written;
        save({ ...read(), written: state.written });
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        problems.push(code === 'EEXIST' ? `A backup of “${profile.displayName}” from this very second is already there. Nothing was overwritten.` : code === 'ETOOBIG' ? `The backup of “${profile.displayName}” would be larger than the 50 MiB the import can read back, so it was not written.` : code === 'EMOVED' ? 'The backup folder changed while the backup was being written, so it was stopped.' : code ? writeProblem(e) : `The backup of “${profile.displayName}” could not be made.`);
      }
    }
    const latest = read();
    if (problems.length > 0 && files < everyone.length) {
      save({ ...latest, written: state.written, lastTryAt: at, lastFailure: { at, message: `${problems[0]}${files > 0 ? ` ${files} of ${everyone.length} profiles were backed up, and only their oldest backups beyond the number kept were removed. The other profiles' earlier backups were not touched.` : ' Earlier backups were not touched.'}` } });
      return;
    }
    save({ ...latest, written: state.written, lastTryAt: at, lastSuccess: { at, folder, files }, lastFailure: problems.length > 0 ? { at, message: problems[0]! } : null });
  }

  const once = (): Promise<void> => {
    running ??= run()
      .catch((e: unknown) => {
        try {
          const at = o.now();
          save({ ...read(), lastTryAt: at, lastFailure: { at, message: `The backup could not be made${e instanceof Error && e.message ? ` (${e.message.slice(0, 200)})` : ''}. Earlier backups were not touched.` } });
        } catch {
          /* Nothing more can be recorded. */
        }
      })
      .finally(() => {
        running = null;
      });
    return running;
  };

  const backups: Backups = {
    status: () => statusOf(read()),
    save(input) {
      const state = read();
      const keep = Math.min(BACKUP_KEEP_MAX, Math.max(BACKUP_KEEP_MIN, Math.round(input.keep)));
      const every: BackupEvery = input.every === 'week' ? 'week' : 'day';
      const typed = input.folder.trim();
      // Turning backups off needs no folder; one that is typed is still checked, so a wrong path is never stored.
      if (!input.enabled && !typed) {
        save({ ...state, settings: { enabled: false, folder: '', every, keep } });
        return { ok: true, status: statusOf(read()) };
      }
      const checked = checkBackupFolder(typed, own);
      if (!checked.ok) return { ok: false, error: checked.error };
      const moved = !samePath(checked.folder, state.settings.folder);
      // A new folder starts with no failure to show; the list of written files is kept, each with the folder it is in.
      save({ ...state, settings: { enabled: input.enabled, folder: checked.folder, every, keep }, ...(moved ? { lastFailure: null, lastTryAt: null } : {}) });
      return { ok: true, status: statusOf(read()) };
    },
    async runNow() {
      await once();
      return statusOf(read());
    },
    async runIfDue() {
      const due = nextBackupDue(read(), o.now());
      if (due !== null && due <= o.now()) await once();
    },
    start() {
      if (timer) return;
      // Not awaited: the app answers its first request whether or not a backup is being written.
      setImmediate(() => void backups.runIfDue());
      timer = setInterval(() => void backups.runIfDue(), LOOK_EVERY_MS);
      timer.unref();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
  return backups;
}

const settingsInput = z.object({ enabled: z.boolean(), folder: z.string().max(500), every: z.enum(['day', 'week']), keep: z.number().int().min(BACKUP_KEEP_MIN).max(BACKUP_KEEP_MAX) });

/**
 * True for a request made by a window on this computer: it asked for the app by this computer's own
 * name, nothing passed it on from elsewhere, and, where the server can see who sent it, the sender is
 * this computer.
 */
const LOOPBACK = /^(?:127\.\d{1,3}\.\d{1,3}\.\d{1,3}|::1|::ffff:127\.\d{1,3}\.\d{1,3}\.\d{1,3})$/;
const PASSED_ON = ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip', 'via', 'tailscale-user-login', 'tailscale-user-name'];
export function fromThisComputer(c: Context): boolean {
  const host = (c.req.header('host') ?? '').replace(/:\d+$/, '').toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]') return false;
  if (PASSED_ON.some((name) => c.req.header(name) !== undefined)) return false;
  const sender = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress;
  return sender === undefined || LOOPBACK.test(sender);
}

/**
 * The routes of the backup settings. They take a path on this computer, so they answer only a window
 * on this computer: a request that reached the app any other way is refused.
 */
export function registerBackupRoutes(app: Hono, backups: Backups): void {
  const local = fromThisComputer;
  const notHere = (c: Context) => c.json({ error: 'Backups are set up on the computer PACE runs on.' }, 403);
  app.get('/api/backups', (c) => {
    c.header('Cache-Control', 'no-store');
    return local(c) ? c.json(backups.status()) : notHere(c);
  });
  app.put('/api/backups', async (c) => {
    if (!local(c)) return notHere(c);
    const parsed = settingsInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: `Keep between ${BACKUP_KEEP_MIN} and ${BACKUP_KEEP_MAX} backups, and choose how often.` }, 400);
    const saved = backups.save(parsed.data);
    return saved.ok ? c.json(saved.status) : c.json({ error: saved.error }, 400);
  });
  app.post('/api/backups/run', async (c) => {
    if (!local(c)) return notHere(c);
    if (!backups.status().settings.enabled) return c.json({ error: 'Backups are off. Turn them on and set a folder first.' }, 409);
    return c.json(await backups.runNow());
  });
}
