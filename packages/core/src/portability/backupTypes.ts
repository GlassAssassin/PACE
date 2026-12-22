// What the automatic-backup settings look like to the Settings page (Phase 6, part 6d). The server
// module that writes backups is `apps/server/src/backups.ts`.

export type BackupEvery = 'day' | 'week';

export interface BackupSettings {
  enabled: boolean;
  /** The folder as it was checked: absolute, with links and `..` resolved. Empty until one is set. */
  folder: string;
  every: BackupEvery;
  /** How many backups to keep for each profile. */
  keep: number;
}

export interface BackupStatusDto {
  settings: BackupSettings;
  /** The newest backup that worked: when, where, and how many files (one for each profile). */
  lastSuccess: { at: number; folder: string; files: number } | null;
  /** Why the newest try failed, in plain words. Null once a later one has worked. */
  lastFailure: { at: number; message: string } | null;
  running: boolean;
  /** When the next backup is due, or null while backups are off. */
  nextDueAt: number | null;
}

export const BACKUP_KEEP_MIN = 1;
export const BACKUP_KEEP_MAX = 60;
