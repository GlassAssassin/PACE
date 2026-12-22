// Automatic backups (Phase 6, part 6d): the folder check, the schedule, writing and rotating, and the
// rule that only files this feature wrote are ever removed. The folders are real ones under the
// system's temporary folder; nothing here touches the repo or a real data folder.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import type { BackupStatusDto, ProfileExportDocument } from '@pace/core';
import { profiles } from '@pace/db';
import { BACKUP_NAME, backupFileName, checkBackupFolder, createBackups, isInside, nextBackupDue, publish, registerBackupRoutes, rotateBackups, type Backups } from './backups';
import { DAY, makeBench, type Bench } from './examTesting';
import { profilePortabilityTables } from './portability';

let b: Bench;
let folder: string;
let ben: string;
const made: string[] = [];
const temp = (prefix: string): string => {
  // The folder as the system itself names it, so a path that was shortened or reached through a link is not what the tests set.
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  made.push(dir);
  return dir;
};
const files = (dir = folder): string[] => readdirSync(dir).sort();
const backupsIn = (dir = folder): string[] => files(dir).filter((f) => BACKUP_NAME.test(f));
const stateFile = () => join(b.services.paths.home, 'backups.json');
const state = () => JSON.parse(readFileSync(stateFile(), 'utf8')) as { written: { name: string; folder: string; bytes: number; sha256: string; profileId: string; at: number }[] };
const sha = (text: string | Buffer): string => createHash('sha256').update(text).digest('hex');
const put = (body: unknown) => b.call('/api/backups', { method: 'PUT', body: JSON.stringify(body) });
const status = async (): Promise<BackupStatusDto> => (await b.call('/api/backups')).json();
const run = async (): Promise<BackupStatusDto> => (await b.post('/api/backups/run')).json();
const on = (extra: Record<string, unknown> = {}) => put({ enabled: true, folder, every: 'day', keep: 2, ...extra });

beforeEach(async () => {
  b = await makeBench();
  ben = await b.newProfile('Ben');
  folder = temp('pace-backup-folder-');
});
afterEach(() => {
  b.close();
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('a backup file’s name', () => {
  it('holds the profile’s name in plain letters, its id, and the date and time', () => {
    const at = new Date(2030, 0, 5, 7, 8, 9).getTime();
    const id = '01HZX5N6Q7R8S9T0V1W2X3Y4Z5';
    expect(backupFileName({ id, displayName: 'Ada Quill-Feather 2' }, at)).toBe(`pace-backup-adaquillfeather2-${id}-20300105-070809.json`);
    // A name with nothing a file name can hold is left out, and a name can never bring a path with it.
    expect(backupFileName({ id, displayName: '..\\..\\Windows' }, at)).toBe(`pace-backup-windows-${id}-20300105-070809.json`);
    expect(backupFileName({ id, displayName: '日本語' }, at)).toBe(`pace-backup-${id}-20300105-070809.json`);
    for (const name of ['Ada', '', '../x', 'a'.repeat(80)]) expect(backupFileName({ id, displayName: name }, at)).toMatch(BACKUP_NAME);
  });

  it('is the only form treated as a backup', () => {
    const id = '01HZX5N6Q7R8S9T0V1W2X3Y4Z5';
    expect(BACKUP_NAME.exec(`pace-backup-ada-${id}-20300105-070809.json`)?.[1]).toBe(id);
    for (const no of [
      `pace-backup-ada-${id}-20300105-070809.json.bak`,
      `pace-backup-ada-${id}-20300105-070809.json.part`,
      `Copy of pace-backup-ada-${id}-20300105-070809.json`,
      `pace-backup-ada-${id}-20300105.json`,
      `pace-backup-ada-${id.toLowerCase()}-20300105-070809.json`,
      `pace-backup-ada-${id}-20300105-070809.JSON`,
      `pace-backup-ada/../${id}-20300105-070809.json`,
      `pace-backup-ada-${id}-20300105-070809 (1).json`,
      'pace-backup.json',
      'pace-profile-export.json',
    ]) expect(BACKUP_NAME.test(no), no).toBe(false);
  });
});

describe('the folder check', () => {
  const own = () => ({ home: b.services.paths.home, program: temp('pace-program-') });

  it('accepts a folder that exists and can be written in, and leaves nothing behind in it', () => {
    writeFileSync(join(folder, 'holiday.jpg'), 'not ours');
    const checked = checkBackupFolder(`  "${folder}"  `, own());
    expect(checked).toMatchObject({ ok: true });
    expect(files()).toEqual(['holiday.jpg']);
  });

  it('refuses, in plain words, anything that is not such a folder', () => {
    const where = own();
    const file = join(folder, 'a-file.txt');
    writeFileSync(file, 'x');
    const cases: [string, RegExp][] = [
      ['', /Type or paste the full path/],
      ['   ', /Type or paste the full path/],
      ['Backups\\PACE', /full path, starting from the drive/],
      ['.\\Backups', /full path, starting from the drive/],
      ['..', /full path, starting from the drive/],
      [join(folder, 'not-made-yet'), /no folder at that path/],
      [file, /a file, not a folder/],
      ['\\\\?\\C:\\Windows', /That kind of path cannot be used/],
      ['\\\\.\\PhysicalDrive0', /That kind of path cannot be used/],
      ['\\\\attacker\\share\\PACE', /A network folder cannot be used/],
      ['//attacker/share/PACE', /A network folder cannot be used/],
      [`${folder}\0x`, /too long, or has a character/],
      ['C:\\' + 'a'.repeat(500), /too long/],
    ];
    for (const [typed, words] of cases) {
      const checked = checkBackupFolder(typed, where);
      expect(checked.ok, typed).toBe(false);
      if (!checked.ok) expect(checked.error, typed).toMatch(words);
    }
    expect(files()).toEqual(['a-file.txt']);
  });

  it('refuses the app’s own data folder and program folder, however the path is spelled', () => {
    const where = own();
    const media = join(where.home, 'media');
    mkdirSync(join(where.program, 'apps', 'server'), { recursive: true });
    const inData = /inside the app’s own data folder/;
    const inProgram = /inside the app’s own program folder/;
    const cases: [string, RegExp][] = [
      [where.home, inData],
      [media, inData],
      [join(where.home, 'media', 'logs'), inData],
      // A path with `..` that only looks as if it is elsewhere.
      [join(folder, '..', '..', where.home.split(/[\\/]/).slice(-2).join('\\')), /./],
      [join(folder, '..', where.home.split(/[\\/]/).at(-1)!), inData],
      [join(where.home, 'media', '..', '..', where.home.split(/[\\/]/).at(-1)!, 'media'), inData],
      [where.home.toUpperCase(), process.platform === 'win32' ? inData : /./],
      [where.program, inProgram],
      [join(where.program, 'apps', 'server'), inProgram],
      [join(where.program, 'apps', '..', 'apps'), inProgram],
    ];
    for (const [typed, words] of cases) {
      const checked = checkBackupFolder(typed, where);
      expect(checked.ok, typed).toBe(false);
      if (!checked.ok) expect(checked.error, typed).toMatch(words);
    }
    // A folder that merely holds the data folder, or sits beside it, is fine: the backups do not land inside it.
    expect(isInside(join(where.home, 'x'), where.home)).toBe(true);
    // A folder whose own name begins with two dots is still inside.
    expect(isInside(join(where.home, '..backups'), where.home)).toBe(true);
    expect(isInside(join(where.home, '...'), where.home)).toBe(true);
    mkdirSync(join(where.home, '..backups'));
    const dotted = checkBackupFolder(join(where.home, '..backups'), where);
    expect(dotted.ok).toBe(false);
    if (!dotted.ok) expect(dotted.error).toMatch(inData);
    expect(isInside(`${where.home}-other`, where.home)).toBe(false);
    expect(isInside(join(where.home, '..'), where.home)).toBe(false);
  });

  it('follows a link, so a folder that leads into the data folder is refused too', () => {
    const where = own();
    const link = join(folder, 'looks-elsewhere');
    try {
      symlinkSync(join(where.home, 'media'), link, 'junction');
    } catch {
      return; // This computer does not let a test make a link.
    }
    const checked = checkBackupFolder(link, where);
    expect(checked.ok).toBe(false);
    if (!checked.ok) expect(checked.error).toMatch(/inside the app’s own data folder/);
    expect(readdirSync(join(where.home, 'media')).filter((f) => f.includes('pace-backup'))).toEqual([]);
  });
});

describe('when a backup is due', () => {
  const base = { settings: { enabled: true, folder: 'D:\\b', every: 'day' as const, keep: 3 }, lastSuccess: null, lastTryAt: null, lastFailure: null };
  const noon = new Date(2030, 0, 5, 12).getTime();
  it('is never due while backups are off or have no folder', () => {
    expect(nextBackupDue({ ...base, settings: { ...base.settings, enabled: false } }, noon)).toBeNull();
    expect(nextBackupDue({ ...base, settings: { ...base.settings, folder: '' } }, noon)).toBeNull();
  });
  it('is due at once the first time, then once on each day the app is open, or once a week', () => {
    expect(nextBackupDue(base, noon)).toBe(noon);
    const done = { ...base, lastSuccess: { at: noon, folder: 'D:\\b', files: 1 } };
    expect(nextBackupDue(done, noon + 3 * 3_600_000)).toBe(new Date(2030, 0, 6).getTime());
    expect(nextBackupDue(done, noon + DAY)).toBe(noon + DAY);
    const weekly = { ...done, settings: { ...base.settings, every: 'week' as const } };
    expect(nextBackupDue(weekly, noon + 6 * DAY)).toBe(noon + 7 * DAY);
  });
  it('waits an hour after a try that failed', () => {
    const failed = { ...base, lastTryAt: noon, lastFailure: { at: noon, message: 'x' } };
    expect(nextBackupDue(failed, noon + 60_000)).toBe(noon + 3_600_000);
    expect(nextBackupDue(failed, noon + 2 * 3_600_000)).toBe(noon + 2 * 3_600_000);
  });
});

describe('automatic backups', () => {
  it('are off until a folder is set, and write nothing anywhere while off', async () => {
    expect(await status()).toMatchObject({ settings: { enabled: false, folder: '', every: 'day', keep: 7 }, lastSuccess: null, lastFailure: null, nextDueAt: null });
    await b.services.backups.runIfDue();
    expect((await b.post('/api/backups/run')).status).toBe(409);
    expect(files()).toEqual([]);
    expect(existsSync(stateFile())).toBe(false);
    // Turning them off again needs no folder.
    expect((await put({ enabled: false, folder: '', every: 'week', keep: 3 })).status).toBe(200);
    expect(await status()).toMatchObject({ settings: { enabled: false, folder: '', every: 'week', keep: 3 } });
  });

  it('refuse a folder that fails the check, and keep what was set before', async () => {
    expect((await on()).status).toBe(200);
    for (const bad of [b.services.paths.home, join(b.services.paths.home, 'media'), join(folder, 'missing'), 'relative\\path', '']) {
      const res = await put({ enabled: true, folder: bad, every: 'day', keep: 2 });
      expect(res.status, bad).toBe(400);
      expect((await res.json()).error.length).toBeGreaterThan(20);
    }
    expect((await put({ enabled: true, folder, every: 'day', keep: 0 })).status).toBe(400);
    expect((await put({ enabled: true, folder, every: 'hourly', keep: 2 })).status).toBe(400);
    expect((await status()).settings).toMatchObject({ enabled: true, every: 'day', keep: 2 });
    expect(files(b.services.paths.home).filter((f) => f.includes('pace-backup'))).toEqual([]);
  });

  it('write one file for each profile, with no AI call, and a backup made this way restores through the import', async () => {
    const skill = await b.mastered();
    const calls = b.mock.requests.length;
    expect((await on()).status).toBe(200);
    const done = await run();
    expect(done).toMatchObject({ lastSuccess: { at: b.services.now(), files: 2 }, lastFailure: null, running: false });
    expect(b.mock.requests.length).toBe(calls);
    const names = backupsIn();
    expect(names).toHaveLength(2);
    expect(files()).toEqual(names);
    expect(names.map((n) => BACKUP_NAME.exec(n)![1]).sort()).toEqual([b.profileId, ben].sort());
    const adaFile = names.find((n) => n.includes(b.profileId))!;
    expect(adaFile).toMatch(/^pace-backup-ada-/);

    // The file is the profile export, whole.
    const doc = JSON.parse(readFileSync(join(folder, adaFile), 'utf8')) as ProfileExportDocument;
    const live = (await (await b.call(`/api/profiles/${b.profileId}/export`)).json()).json as ProfileExportDocument;
    expect(doc).toMatchObject({ format: 'pace-profile-export', profileId: b.profileId });
    expect(doc.tables).toEqual(live.tables);
    expect(doc.tables.receipts!.length).toBeGreaterThan(0);

    // Restoring is the existing import: the profile is deleted, and the backup file brings it back with its course.
    expect((await b.call(`/api/profiles/${b.profileId}`, { method: 'DELETE', profile: null })).status).toBe(200);
    expect((await b.call(`/api/skills/${skill.id}`)).status).toBe(404);
    const restored = await b.call('/api/profiles/import', { method: 'POST', body: readFileSync(join(folder, adaFile), 'utf8'), profile: null });
    expect(restored.status).toBe(201);
    expect(await restored.json()).toMatchObject({ id: b.profileId, displayName: 'Ada' });
    const back = await (await b.call(`/api/skills/${skill.id}`)).json();
    expect(back).toMatchObject({ id: skill.id, masteredCount: 4 });
    const after = (await (await b.call(`/api/profiles/${b.profileId}/export`)).json()).json as ProfileExportDocument;
    expect(after.tables.receipts).toEqual(doc.tables.receipts);
  });

  it('keep the newest few for each profile, and never touch a file they did not write', async () => {
    // What a real folder holds: other people's files, and files whose names are close to a backup's.
    const id = b.profileId;
    const others: Record<string, string> = {
      'holiday.jpg': 'a picture',
      'notes.txt': 'my notes',
      'pace-backup.json': '{"mine": true}',
      'pace-profile-export.json': '{"an export I saved by hand": true}',
      // Exactly a backup's name, for this very profile, older than every real one: but this feature did not write it.
      [`pace-backup-ada-${id}-20200101-000000.json`]: '{"a file with a backup’s name that someone else put here": true}',
      [`pace-backup-ada-${id}-20300101-120000.json.bak`]: 'a copy I made',
      [`Copy of pace-backup-ada-${id}-20300101-120000.json`]: 'another copy',
      [`pace-backup-ada-${id}-20300101-120000 (1).json`]: 'a browser download',
    };
    for (const [name, text] of Object.entries(others)) writeFileSync(join(folder, name), text);
    mkdirSync(join(folder, `pace-backup-ada-${id}-20190101-000000.json`));
    mkdirSync(join(folder, 'photos'));
    writeFileSync(join(folder, 'photos', 'one.jpg'), 'kept');
    const untouched = () => {
      for (const [name, text] of Object.entries(others)) expect(readFileSync(join(folder, name), 'utf8'), name).toBe(text);
      expect(statSync(join(folder, `pace-backup-ada-${id}-20190101-000000.json`)).isDirectory()).toBe(true);
      expect(readFileSync(join(folder, 'photos', 'one.jpg'), 'utf8')).toBe('kept');
    };
    const ours = () => backupsIn().filter((n) => state().written.some((w) => w.name === n));

    expect((await on({ keep: 2 })).status).toBe(200);
    for (let day = 0; day < 5; day++) {
      expect(await run()).toMatchObject({ lastFailure: null, lastSuccess: { files: 2 } });
      // Never more than two of ours for each profile, and always the newest.
      expect(ours().length).toBe(Math.min(day + 1, 2) * 2);
      untouched();
      b.advance(1);
    }
    const kept = ours().filter((n) => n.includes(id));
    expect(kept.map((n) => BACKUP_NAME.exec(n)![2])).toEqual(['20300104', '20300105']);
    expect(ours().filter((n) => n.includes(ben))).toHaveLength(2);
    // The list of what was written holds exactly what is still there.
    expect(state().written.map((w) => w.name).sort()).toEqual(ours());
    // Everything else is exactly as it was: 4 backups, the 8 other files and the 2 folders.
    expect(files()).toHaveLength(4 + Object.keys(others).length + 2);

    // Keeping fewer removes the extra ones at the next backup; keeping more removes none.
    expect((await on({ keep: 1 })).status).toBe(200);
    await run();
    expect(ours()).toHaveLength(2);
    untouched();
    b.advance(1);
    expect((await on({ keep: 5 })).status).toBe(200);
    await run();
    expect(ours()).toHaveLength(4);
    untouched();
  });

  it('leave alone a backup of their own that was changed, replaced by a folder, or removed by hand', async () => {
    expect((await on({ keep: 1 })).status).toBe(200);
    await run();
    const [first] = backupsIn().filter((n) => n.includes(b.profileId));
    // Someone edits the first backup: it is no longer the file that was written.
    writeFileSync(join(folder, first!), '{"edited by hand": true}');
    b.advance(1);
    await run();
    const [, second] = backupsIn().filter((n) => n.includes(b.profileId));
    expect(readFileSync(join(folder, first!), 'utf8')).toBe('{"edited by hand": true}');
    // The list records what was written, not only how long it was.
    expect(state().written.every((w) => /^[0-9a-f]{64}$/.test(w.sha256) && sha(readFileSync(join(w.folder, w.name))) === w.sha256)).toBe(true);
    // The second is swapped for a folder of the same name, and Ben's is deleted by hand.
    rmSync(join(folder, second!));
    mkdirSync(join(folder, second!));
    writeFileSync(join(folder, second!, 'inside.txt'), 'kept');
    for (const n of backupsIn().filter((x) => x.includes(ben))) rmSync(join(folder, n));
    b.advance(1);
    expect(await run()).toMatchObject({ lastFailure: null });
    expect(readFileSync(join(folder, first!), 'utf8')).toBe('{"edited by hand": true}');
    expect(readFileSync(join(folder, second!, 'inside.txt'), 'utf8')).toBe('kept');
    // Only the newest of each is still on the list: the changed ones were taken off it, not removed.
    expect(state().written).toHaveLength(2);
    b.advance(1);
    await run();
    expect(existsSync(join(folder, first!))).toBe(true);
    expect(existsSync(join(folder, second!, 'inside.txt'))).toBe(true);
  });

  it('leave alone a file of exactly a backup’s name and size whose content is not what was written', async () => {
    expect((await on({ keep: 1 })).status).toBe(200);
    await run();
    const [first] = backupsIn().filter((n) => n.includes(b.profileId));
    const was = readFileSync(join(folder, first!), 'utf8');
    // The same name, the same number of bytes, other content: someone put their own file where the backup was.
    const theirs = `{"theirs":"${'x'.repeat(was.length - 13)}"}`;
    expect(Buffer.byteLength(theirs)).toBe(Buffer.byteLength(was));
    writeFileSync(join(folder, first!), theirs);
    for (let i = 0; i < 3; i++) {
      b.advance(1);
      expect(await run()).toMatchObject({ lastFailure: null });
    }
    expect(readFileSync(join(folder, first!), 'utf8')).toBe(theirs);
    expect(state().written.some((w) => w.name === first)).toBe(false);
    // A list from before content was recorded, or one edited to name a file without saying what is in it, removes nothing either.
    const saved = JSON.parse(readFileSync(stateFile(), 'utf8'));
    for (const w of saved.written) delete w.sha256;
    writeFileSync(stateFile(), JSON.stringify(saved));
    const before = files();
    b.advance(1);
    await run();
    for (const name of before) expect(existsSync(join(folder, name)), name).toBe(true);
  });

  it('do not write a backup the import could not read back, and do not let it push out one that can be restored', async () => {
    expect((await on({ keep: 1 })).status).toBe(200);
    await run();
    const good = files();
    b.advance(1);
    const small: Backups = createBackups({ db: b.services.db, paths: b.services.paths, version: 'test', now: () => b.services.now(), tables: () => profilePortabilityTables, maxBytes: 200 });
    const failed = await small.runNow();
    expect(failed.lastFailure?.message).toMatch(/would be larger than the 50 MiB the import can read back, so it was not written/);
    expect(failed.lastFailure?.message).toMatch(/Earlier backups were not touched/);
    expect(files()).toEqual(good);
    expect(state().written.map((w) => w.name).sort()).toEqual(good);
  });

  it('remove nothing in a folder they were moved away from, and nothing when their own list is lost', async () => {
    expect((await on({ keep: 1 })).status).toBe(200);
    await run();
    b.advance(1);
    await run();
    const inFirst = files();
    expect(inFirst).toHaveLength(2);
    // A new folder: the old one keeps what it has.
    const second = temp('pace-backup-second-');
    expect((await put({ enabled: true, folder: second, every: 'day', keep: 1 })).status).toBe(200);
    for (let i = 0; i < 3; i++) {
      b.advance(1);
      await run();
    }
    expect(files()).toEqual(inFirst);
    expect(backupsIn(second)).toHaveLength(2);
    // The settings file is lost or unreadable: backups go off, and the files already written are never removed on a guess.
    writeFileSync(stateFile(), '{ this is not json');
    expect(await status()).toMatchObject({ settings: { enabled: false }, lastSuccess: null });
    expect((await put({ enabled: true, folder: second, every: 'day', keep: 1 })).status).toBe(200);
    const before = files(second);
    for (let i = 0; i < 3; i++) {
      b.advance(1);
      await run();
    }
    for (const name of before) expect(existsSync(join(second, name)), name).toBe(true);
    expect(files()).toEqual(inFirst);
  });

  it('say why when the folder goes away, and carry on when it is back', async () => {
    expect((await on()).status).toBe(200);
    await run();
    const kept = files();
    rmSync(folder, { recursive: true, force: true });
    b.advance(1);
    const failed = await run();
    expect(failed.lastFailure).toMatchObject({ at: b.services.now(), message: expect.stringMatching(/backup folder is not there any more/) });
    expect(failed.lastSuccess).toMatchObject({ files: 2 });
    expect(existsSync(folder)).toBe(false);
    // The settings are kept: when the folder is back, the next backup is written and the failure is gone.
    mkdirSync(folder);
    b.advance(1);
    const again = await run();
    expect(again).toMatchObject({ lastFailure: null, lastSuccess: { at: b.services.now(), files: 2 } });
    expect(backupsIn()).toHaveLength(2);
    expect(kept).toHaveLength(2);
  });

  it('refuse to go on when the folder has been swapped for one that leads into the data folder', async () => {
    const parent = temp('pace-backup-parent-');
    const target = join(parent, 'backups');
    mkdirSync(target);
    expect((await put({ enabled: true, folder: target, every: 'day', keep: 2 })).status).toBe(200);
    await run();
    rmSync(target, { recursive: true, force: true });
    try {
      symlinkSync(join(b.services.paths.home, 'media'), target, 'junction');
    } catch {
      return; // This computer does not let a test make a link.
    }
    b.advance(1);
    const failed = await run();
    expect(failed.lastFailure?.message).toMatch(/inside the app’s own data folder/);
    expect(readdirSync(join(b.services.paths.home, 'media')).filter((f) => f.includes('pace-backup'))).toEqual([]);
  });

  it('lose nothing when a write is refused or the disk is full', async () => {
    expect((await on({ keep: 1 })).status).toBe(200);
    await run();
    const good = files();
    const before = Object.fromEntries(good.map((n) => [n, readFileSync(join(folder, n), 'utf8')]));
    for (const [code, words] of [['ENOSPC', /disk that folder is on is full/], ['EACCES', /not allowed to write in that folder/], ['EIO', /did not answer/], ['EWHATEVER', /could not be written \(EWHATEVER\)/]] as const) {
      b.advance(1);
      let tried = 0;
      const broken: Backups = createBackups({
        db: b.services.db,
        paths: b.services.paths,
        version: 'test',
        now: () => b.services.now(),
        tables: () => profilePortabilityTables,
        writeFile: (file) => {
          tried++;
          // What a full disk leaves behind: a part of the file.
          writeFileSync(file, '{"half');
          return Promise.reject(Object.assign(new Error('write failed'), { code }));
        },
      });
      const failed = await broken.runNow();
      expect(tried).toBe(2);
      expect(failed.lastFailure?.message, code).toMatch(words);
      expect(failed.lastFailure?.message).toMatch(/Earlier backups were not touched/);
      // The earlier backups are whole, nothing half-written is left, and nothing was rotated out although only one is kept.
      expect(files()).toEqual(good);
      for (const n of good) expect(readFileSync(join(folder, n), 'utf8')).toBe(before[n]);
      expect(state().written.map((w) => w.name).sort()).toEqual(good);
    }
    // The next good run writes the new ones and only then lets the old ones go.
    b.advance(1);
    expect(await run()).toMatchObject({ lastFailure: null, lastSuccess: { files: 2 } });
    expect(backupsIn()).toHaveLength(2);
    expect(files().some((n) => good.includes(n))).toBe(false);
  });

  it('write only into the temporary file they made: a file already there under that name is not written into or removed', async () => {
    expect((await on()).status).toBe(200);
    const part = `${join(folder, backupFileName({ id: b.profileId, displayName: 'Ada' }, b.services.now()))}.part`;
    writeFileSync(part, 'someone else’s unfinished file');
    const done = await run();
    expect(done.lastFailure?.message).toMatch(/Nothing was overwritten/);
    expect(readFileSync(part, 'utf8')).toBe('someone else’s unfinished file');
    expect(state().written.map((w) => w.profileId)).toEqual([ben]);
  });

  it('when the folder is exchanged while a backup is being written, stop and remove nothing through the new path', async () => {
    const parent = temp('pace-backup-swap-');
    const target = join(parent, 'backups');
    const away = join(parent, 'moved-away');
    const decoy = temp('pace-backup-decoy-');
    mkdirSync(target);
    expect((await put({ enabled: true, folder: target, every: 'day', keep: 2 })).status).toBe(200);
    let swapped = false;
    let linked = true;
    const racing: Backups = createBackups({
      db: b.services.db,
      paths: b.services.paths,
      version: 'test',
      now: () => b.services.now(),
      tables: () => profilePortabilityTables,
      writeFile: async (file, data) => {
        writeFileSync(file, data);
        if (swapped) return;
        swapped = true;
        // While the write is under way the folder is moved aside, and a link to another folder is put in its place.
        // That other folder holds a file under the very name of the temporary file.
        const name = file.split(/[\\/]/).at(-1)!;
        writeFileSync(join(decoy, name), 'not the app’s file');
        try {
          renameSync(target, away);
          symlinkSync(decoy, target, 'junction');
        } catch {
          linked = false;
        }
      },
    });
    const failed = await racing.runNow();
    if (!linked) return; // This computer does not let a test move a folder that is in use, or make a link.
    expect(failed.lastFailure?.message).toMatch(/folder changed while the backup was being written|leads somewhere else|not there any more/);
    // Nothing in the folder the link leads to was written, renamed or removed.
    expect(readdirSync(decoy)).toHaveLength(1);
    expect(readFileSync(join(decoy, readdirSync(decoy)[0]!), 'utf8')).toBe('not the app’s file');
    expect(readdirSync(decoy).filter((n) => BACKUP_NAME.test(n))).toEqual([]);
  });

  it('never overwrite: a file already there under the name a backup would take is left as it is', async () => {
    expect((await on()).status).toBe(200);
    const name = backupFileName({ id: b.profileId, displayName: 'Ada' }, b.services.now());
    writeFileSync(join(folder, name), 'someone else’s file');
    const done = await run();
    expect(done.lastFailure?.message).toMatch(/Nothing was overwritten/);
    expect(readFileSync(join(folder, name), 'utf8')).toBe('someone else’s file');
    // Ben's was written; Ada's name was taken, so it was not, and the file that took it is not on the list.
    expect(state().written.map((w) => w.profileId)).toEqual([ben]);
  });

  it('run when the app starts and one is due, once a day or once a week, and not again before', async () => {
    expect((await on()).status).toBe(200);
    await b.services.backups.runIfDue();
    expect(backupsIn()).toHaveLength(2);
    // Later the same day: nothing more.
    b.tick(3 * 3_600_000);
    await b.services.backups.runIfDue();
    expect(backupsIn()).toHaveLength(2);
    b.advance(1);
    await b.services.backups.runIfDue();
    expect(backupsIn()).toHaveLength(4);
    expect((await status()).nextDueAt).toBeGreaterThan(b.services.now());

    expect((await on({ every: 'week', keep: 10 })).status).toBe(200);
    b.advance(6);
    await b.services.backups.runIfDue();
    expect(backupsIn()).toHaveLength(4);
    b.advance(1.1);
    await b.services.backups.runIfDue();
    expect(backupsIn()).toHaveLength(6);
  });

  it('do not hold the app up: a request is answered while a backup is being written', async () => {
    expect((await on()).status).toBe(200);
    // Each write waits here until the test lets it go.
    const held: (() => void)[] = [];
    const writeStarted = async (): Promise<void> => {
      for (let i = 0; i < 2000 && held.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
      expect(held.length).toBe(1);
    };
    const slow: Backups = createBackups({
      db: b.services.db,
      paths: b.services.paths,
      version: 'test',
      now: () => b.services.now(),
      tables: () => profilePortabilityTables,
      writeFile: (file, data) => new Promise<void>((done) => held.push(() => (writeFileSync(file, data), done()))),
    });
    const running = slow.runNow();
    await writeStarted();
    expect(slow.status().running).toBe(true);
    expect((await b.call('/api/ping')).status).toBe(200);
    expect((await b.call('/api/skills')).status).toBe(200);
    // A second ask while one is running joins it instead of starting another.
    const second = slow.runNow();
    held.shift()!();
    await writeStarted();
    held.shift()!();
    expect((await running).lastSuccess).toMatchObject({ files: 2 });
    expect((await second).running).toBe(false);
    expect(backupsIn()).toHaveLength(2);
    slow.stop();
  });
});

describe('giving a finished backup its name', () => {
  const noLinks = (): void => {
    throw Object.assign(new Error('this disk has no hard links'), { code: 'ENOSYS' });
  };
  it('never replaces a file that is there, with or without hard links, and leaves it exactly as it was', () => {
    for (const link of [undefined, noLinks]) {
      const part = join(folder, 'new.json.part');
      const file = join(folder, 'new.json');
      writeFileSync(part, 'the backup');
      writeFileSync(file, 'someone else’s file');
      expect(() => publish(part, file, link)).toThrow(/EEXIST|exists/);
      expect(readFileSync(file, 'utf8')).toBe('someone else’s file');
      rmSync(file);
      // With the name free, the file is there whole and the temporary one is gone.
      publish(part, file, link);
      expect(readFileSync(file, 'utf8')).toBe('the backup');
      expect(existsSync(part)).toBe(false);
      rmSync(file);
    }
  });
});

describe('rotation, by itself', () => {
  it('removes only listed files of this profile, in this folder, of this feature’s own pattern, that are still what was written', () => {
    const id = '01HZX5N6Q7R8S9T0V1W2X3Y4Z5';
    const other = '01HZX5N6Q7R8S9T0V1W2X3Y4Z6';
    const elsewhere = temp('pace-backup-elsewhere-');
    const name = (day: number, who = id) => `pace-backup-ada-${who}-203001${String(day).padStart(2, '0')}-120000.json`;
    const write = (dir: string, n: string, text = 'backup') => (writeFileSync(join(dir, n), text), { folder: dir, name: n, bytes: text.length, sha256: sha(text), profileId: BACKUP_NAME.exec(n)?.[1] ?? id, at: Number(/-(\d{8})-/.exec(n)?.[1] ?? 0) });
    const listed = [
      write(folder, name(1)),
      write(folder, name(2)),
      write(folder, name(3)),
      write(folder, name(1, other)),
      write(elsewhere, name(1)),
      // On the list by mistake or by a tampered settings file: none of these may be removed.
      { ...write(folder, 'notes.txt'), profileId: id, at: 0 },
      { folder, name: '..\\escape.json', bytes: 6, sha256: sha('backup'), profileId: id, at: 0 },
      { folder, name: join('..', name(1)), bytes: 6, sha256: sha('backup'), profileId: id, at: 0 },
      { ...write(folder, name(4, other)), profileId: id, at: 1 },
    ];
    writeFileSync(join(folder, '..', 'escape.json'), 'backup');
    made.push(join(folder, '..', 'escape.json'));
    const out = rotateBackups(listed, folder, id, 2);
    expect(out.removed).toEqual([name(1)]);
    expect(files()).toEqual([name(1, other), name(4, other), name(2), name(3), 'notes.txt'].sort());
    expect(files(elsewhere)).toEqual([name(1)]);
    expect(existsSync(join(folder, '..', 'escape.json'))).toBe(true);
    // What stays on the list: the two kept, the other profile's, and the other folder's.
    expect(out.written.map((w) => [w.folder === folder, w.name])).toEqual([[true, name(2)], [true, name(3)], [true, name(1, other)], [false, name(1)]]);
    // Asked to keep none, it still keeps one.
    expect(rotateBackups(out.written, folder, id, 0).removed).toEqual([name(2)]);
    // A list entry that gives a real file's name and size but not what is in it removes nothing.
    const real = write(folder, name(5));
    const forged = { ...write(folder, name(4), 'theirs'), sha256: sha('backup') };
    expect(rotateBackups([real, forged], folder, id, 1).removed).toEqual([]);
    expect(readFileSync(join(folder, name(4)), 'utf8')).toBe('theirs');
    // And nothing is removed from a folder that is not the folder that was checked.
    const link = join(elsewhere, 'link');
    try {
      symlinkSync(folder, link, 'junction');
    } catch {
      return;
    }
    const viaLink = [3, 5].map((d) => ({ folder: link, name: name(d), bytes: 6, sha256: sha('backup'), profileId: id, at: d }));
    expect(rotateBackups(viaLink, link, id, 1).removed).toEqual([]);
    expect(existsSync(join(folder, name(3)))).toBe(true);
  });
});

describe('the backup routes', () => {
  it('answer only a window on this computer', async () => {
    const app = new Hono();
    registerBackupRoutes(app, b.services.backups);
    const as = (host: string, method = 'GET', path = '/api/backups') => app.request(`http://${host}${path}`, { method, headers: { host, 'content-type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify({ enabled: true, folder, every: 'day', keep: 2 }) });
    for (const host of ['127.0.0.1:5317', 'localhost:5317', '[::1]:5317']) expect((await as(host)).status, host).toBe(200);
    for (const host of ['pace.example.ts.net', 'pace.example.ts.net:443', '100.64.0.7:5317', '192.168.1.20:5317', 'evil.localhost.example:5317', '127.0.0.1.example:80']) {
      expect((await as(host)).status, host).toBe(403);
      expect((await as(host, 'PUT')).status, host).toBe(403);
      expect((await as(host, 'POST', '/api/backups/run')).status, host).toBe(403);
    }
    // The right name is not enough: a request something passed on, or one the server can see came from another machine, is refused too.
    const get = (headers: Record<string, string>, sender?: string) => app.request('http://127.0.0.1:5317/api/backups', { headers: { host: '127.0.0.1:5317', ...headers } }, sender ? { incoming: { socket: { remoteAddress: sender } } } : undefined);
    expect((await get({})).status).toBe(200);
    for (const sender of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) expect((await get({}, sender)).status, sender).toBe(200);
    for (const sender of ['100.64.0.7', '192.168.1.20', '::ffff:100.64.0.7', 'fd7a:115c:a1e0::1']) expect((await get({}, sender)).status, sender).toBe(403);
    for (const name of ['x-forwarded-for', 'forwarded', 'x-real-ip', 'tailscale-user-login']) expect((await get({ [name]: '100.64.0.7' }, '127.0.0.1')).status, name).toBe(403);
    expect(existsSync(stateFile())).toBe(false);
    expect(files()).toEqual([]);
  });
});

describe('a profile whose id is not the app’s own', () => {
  it('is never written, inside the backup folder or out of it', async () => {
    const now = b.services.now();
    const ada = b.services.db.select().from(profiles).all()[0]!;
    b.services.db.insert(profiles).values({ ...ada, id: 'x/../../planted', displayName: 'Mallory', createdAt: now, updatedAt: now }).run();
    await on();
    const after = await run();
    expect(after.lastFailure?.message).toContain('The backup of “Mallory” could not be made.');
    expect(files().some((f) => !BACKUP_NAME.test(f))).toBe(false);
    expect(readdirSync(join(folder, '..')).filter((f) => f.startsWith('planted'))).toEqual([]);
  });
});
