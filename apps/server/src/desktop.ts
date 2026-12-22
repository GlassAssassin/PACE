// The installed app's hooks (Phase 6, Part 6a): the reminder setting, and what the app's shell asks for.
//
// The shell (apps/desktop) is a separate program that starts this server and shows its window. It has
// no way into the page and the page has no way into it; the two meet only here.
//
//   - The page reads and saves the setting through ordinary routes (session token, profile header).
//   - The shell asks `POST /api/desktop/poll` every few seconds: "should a reminder be shown, and should
//     I keep running when the window closes?". It proves it is the shell with a key made at start-up and
//     handed to this server through its environment. The page never sees that key, so a page (or a
//     script that got into one) cannot use up a reminder or read another profile's.
//   - The rule for when a reminder may be shown is in packages/core (`reminders/`). This file gathers
//     what the rule needs and records what it decided.
//
// What is kept, and where: the on/off switch and the time of day are in the profile's own settings, so
// they go with the profile. "Keep running" and the day each profile was last settled are about this
// installation, so they are in `desktop.json` in the data folder and are not part of an export.
import { timingSafeEqual } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  APP_NAME,
  readReminder,
  reminderDecision,
  reminderMinutes,
  reminderWords,
  sampleReminderWords,
  type DesktopPollDto,
  type DesktopSettingsDto,
} from '@pace/core';
import { and, eq, examAttempts, gt, isNull, profiles } from '@pace/db';
import { reviewsReadyNow } from './reviews';
import type { Services } from './services';

export interface DesktopOptions {
  /** The shell's key. Null or absent: this server was not started by the installed app. */
  key?: string | null;
}

export const NOT_INSTALLED = 'Reminders need the installed PACE app. This copy is running in a browser, which cannot stay running to show one.';

/** What is kept about this installation. */
interface DesktopState {
  keepRunning: boolean;
  /** The local day each profile's reminder was last settled, by profile id. */
  settled: Record<string, string>;
}

const stateFile = (home: string) => join(home, 'desktop.json');

/** Reads the installation's state. A missing or damaged file reads as the defaults: everything off. */
export function readDesktopState(home: string): DesktopState {
  try {
    const raw = JSON.parse(readFileSync(stateFile(home), 'utf8')) as Partial<DesktopState> | null;
    const settled: Record<string, string> = {};
    if (raw && typeof raw.settled === 'object' && raw.settled) {
      for (const [id, day] of Object.entries(raw.settled)) if (typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day)) settled[id] = day;
    }
    return { keepRunning: raw?.keepRunning === true, settled };
  } catch {
    return { keepRunning: false, settled: {} };
  }
}

/** Writes the state beside the old file and swaps it in, so a crash never leaves half a file. */
function writeDesktopState(home: string, state: DesktopState): void {
  const file = stateFile(home);
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(state), 'utf8');
  renameSync(tmp, file);
}

const settingsInput = z
  .object({
    reminder: z.object({ enabled: z.boolean(), time: z.string().refine((t) => reminderMinutes(t) !== null, 'The time must look like 18:00.') }).strict(),
    keepRunning: z.boolean(),
  })
  .strict();

const pollInput = z.object({ windowFront: z.boolean() }).strict();

function sameKey(given: string | undefined, key: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(key);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function registerDesktopRoutes(app: Hono, s: Services, activeProfileId: (c: Context) => string | null, options: DesktopOptions = {}): void {
  const key = options.key && options.key.length >= 32 ? options.key : null;
  const installed = key !== null;
  const home = s.paths.home;
  /** When each profile last did something in the app. Kept in memory: after a restart nobody is mid-session. */
  const lastAction = new Map<string, number>();
  let sampleAsked = false;

  // Anything that changes something, sent as a profile, is the learner doing something: a session is
  // under way for a while after it. Reading a page is not counted (an open window reads on its own),
  // and neither are this file's own routes.
  app.use('/api/*', async (c, next) => {
    const method = c.req.method;
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && !c.req.path.startsWith('/api/desktop/')) {
      const profileId = activeProfileId(c);
      if (profileId) lastAction.set(profileId, s.now());
    }
    await next();
  });

  const view = (profileId: string): DesktopSettingsDto => {
    const row = s.db.select({ settings: profiles.settings }).from(profiles).where(eq(profiles.id, profileId)).get();
    return { installed, reminder: readReminder(row?.settings.reminder), keepRunning: readDesktopState(home).keepRunning };
  };

  app.get('/api/desktop/settings', (c) => {
    const profileId = activeProfileId(c);
    if (!profileId) return c.json({ error: 'Pick a profile first.' }, 400);
    return c.json(view(profileId));
  });

  app.put('/api/desktop/settings', async (c) => {
    const profileId = activeProfileId(c);
    if (!profileId) return c.json({ error: 'Pick a profile first.' }, 400);
    if (!installed) return c.json({ error: NOT_INSTALLED }, 409);
    const parsed = settingsInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Choose on or off, and a time of day such as 18:00.' }, 400);
    const row = s.db.select({ settings: profiles.settings }).from(profiles).where(eq(profiles.id, profileId)).get();
    if (!row) return c.json({ error: 'Pick a profile first.' }, 400);
    s.db.update(profiles).set({ settings: { ...row.settings, reminder: parsed.data.reminder }, updatedAt: Date.now() }).where(eq(profiles.id, profileId)).run();
    const state = readDesktopState(home);
    if (state.keepRunning !== parsed.data.keepRunning) writeDesktopState(home, { ...state, keepRunning: parsed.data.keepRunning });
    return c.json(view(profileId));
  });

  // "Show a sample": the shell shows it the next time it asks. It is how the learner finds out whether
  // Windows lets this app show notifications at all, without waiting for a real one.
  app.post('/api/desktop/reminder/sample', (c) => {
    if (!installed) return c.json({ error: NOT_INSTALLED }, 409);
    sampleAsked = true;
    return c.json({ ok: true });
  });

  const examRunning = (profileId: string, now: number): boolean =>
    s.db
      .select({ id: examAttempts.id })
      .from(examAttempts)
      .where(and(eq(examAttempts.profileId, profileId), eq(examAttempts.status, 'open'), isNull(examAttempts.pausedAt), gt(examAttempts.deadlineAt, now)))
      .get() !== undefined;

  /** One look at every profile that has a reminder on. At most one reminder comes back; another profile's waits for the next look. */
  const look = (windowFront: boolean): DesktopPollDto['notify'] => {
    if (sampleAsked) {
      sampleAsked = false;
      return { kind: 'sample', ...sampleReminderWords(APP_NAME) };
    }
    const all = s.db.select().from(profiles).all();
    const now = s.now();
    let state = readDesktopState(home);
    // A deleted profile's day is dropped the next time anything is written.
    const known = new Set(all.map((p) => p.id));
    for (const profile of all) {
      const settings = readReminder(profile.settings.reminder);
      if (!settings.enabled) continue;
      const decision = reminderDecision({
        settings,
        now,
        timezone: profile.timezone,
        settledDay: state.settled[profile.id] ?? null,
        lastActionAt: lastAction.get(profile.id) ?? null,
        windowFront,
        examRunning: examRunning(profile.id, now),
        reviewsDue: () => reviewsReadyNow(s, profile.id, now),
      });
      if (decision.action !== 'settle' && decision.action !== 'notify') continue;
      // The day is recorded before the reminder is handed over: if the shell stops in between, the
      // reminder is lost, which is better than one shown twice.
      state = { ...state, settled: { ...Object.fromEntries(Object.entries(state.settled).filter(([id]) => known.has(id))), [profile.id]: decision.day } };
      writeDesktopState(home, state);
      if (decision.action === 'notify') return { kind: 'reminder', ...reminderWords({ appName: APP_NAME, displayName: profile.displayName, severalProfiles: all.length > 1 }) };
    }
    return null;
  };

  app.post('/api/desktop/poll', async (c) => {
    // Without the shell's key this route does not exist, whoever asks.
    if (!key || !sameKey(c.req.header('x-pace-desktop'), key)) return c.json({ error: 'Not found.' }, 404);
    const parsed = pollInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Invalid request.' }, 400);
    let notify: DesktopPollDto['notify'] = null;
    try {
      notify = look(parsed.data.windowFront);
    } catch (err) {
      // A reminder is never worth breaking the shell's loop over. The reason goes to the server's log.
      console.error(`The reminder check failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    const body: DesktopPollDto = { keepRunning: readDesktopState(home).keepRunning, notify };
    c.header('Cache-Control', 'no-store');
    return c.json(body);
  });
}
