import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { Hono, type Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import { bodyLimit } from 'hono/body-limit';
import { MAX_UPLOAD_BYTES, proposeChange } from '@pace/core';
import { checkServiceUrl } from '@pace/ai';
import { checkKey, KEYED_ENGINES, serviceOrigin } from './engineKeys';
import { removeProfileMaterials } from './materials';
import { callImages, registerMediaRoutes, removeProfileMedia } from './media';
import { importLimit, registerPortabilityRoutes } from './portability';
import { z } from 'zod';
import {
  AGE_RANGES,
  APP_NAME,
  localDate,
  selftestTask,
  type CallDetailDto,
  type CallDto,
  type EngineConfigDto,
  type EngineStatusDto,
  type JobRow,
  type ProfileDto,
  type SelftestDto,
  type SessionDto,
  type UsageDayDto,
} from '@pace/core';
import { aiCallLog, desc, engineConfig, eq, generationJobs, gte, isNull, or, profiles, skills, stamp, taskInstances } from '@pace/db';
import { toJob } from './dto';
import { apiEngines, callBodyExpired, purgeOldCallBodies, readCallBody, type Services } from './services';
import { registerAssetRoutes } from './assets';
import { registerCodeCheckRoutes } from './codeCheck';
import { registerDesktopRoutes, type DesktopOptions } from './desktop';
import { registerDeviceRoutes } from './devices';
import { registerExamRoutes } from './exams';
import { registerLessonPlayRoutes } from './lessonPlay';
import { registerPlacementRoutes } from './placement';
import { registerLearningProfileRoutes } from './learningProfile';
import { registerOwnerMarkRoutes, type OwnerMarksOptions } from './ownerMarks';
import { registerProbeRoutes } from './probes';
import { registerPromptRoutes } from './prompts';
import { registerReplanRoutes } from './replan';
import { registerReportRoutes } from './reports';
import { deviceOf, isForwarded, isRemote, needsNoToken, registerRemoteRoutes, RemoteAccess, remoteGuard } from './remote';
import { registerReviewRoutes } from './reviews';
import { registerTransferRoutes } from './transfer';
import { registerTutorRoutes } from './tutor';
import { registerSkillRoutes } from './skills';
import { registerUnitCheckRoutes } from './unitChecks';

export interface AppOptions {
  services: Services;
  port: number;
  /** The built web app. When absent, only the API is served. */
  webDist?: string;
  /** Extra browser origins allowed to call the API (the Vite dev server). */
  devOrigins?: string[];
  onActivity?: () => void;
  /** Tests only: adds a route that moves the app's clock forward. */
  testClock?: boolean;
  /** The origin of the code sandbox, when it is being served. The app may put it in a frame and nothing more. */
  sandboxOrigin?: string | null;
  /** Where "Check the grader by hand" finds the gold answers and keeps the owner's marks. Tests point it at folders of their own. */
  ownerMarks?: OwnerMarksOptions;
  /**
   * PACE on the owner's other devices (Phase 6, Part 6b). The server passes the one it also uses to open
   * and close the remote door; without it the app makes its own, which is off until the owner turns it on.
   */
  remote?: RemoteAccess;

  /** Set when the installed app's shell started this server (Phase 6, Part 6a): its key for the reminder check. */
  desktop?: DesktopOptions;
  /**
   * The secret this run of the server was started with (`launchKey.ts`). The session token is given only to a
   * window PACE opened itself, by way of `/launch`, or to a program that shows the secret. Required, so no way
   * of starting the app can leave the gate open by forgetting it; only tests pass `null`, which opens it.
   */
  launchSecret: string | null;
}

/**
 * What `/launch` hands the window: a value derived from the secret, never the secret itself. The window
 * keeps it in its own storage, which belongs to this origin and port alone (a cookie would also be sent to
 * every other port on 127.0.0.1), and shows it to `/api/session` in a header.
 */
export const launchProof = (secret: string): string => createHash('sha256').update(`pace-browser:${secret}`).digest('hex');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

const profileInput = z.object({
  displayName: z.string().trim().min(1).max(40),
  ageRange: z.enum(AGE_RANGES),
  instructionLanguage: z.string().trim().min(2).max(40),
  timezone: z.string().trim().min(1).max(64),
  dailyMinutesDefault: z.number().int().min(5).max(480),
});

// The engine's path names a program to run, so it must be Claude Code itself and on this computer:
// a network path (\\host\share) would also send the user's Windows sign-in to that host when it is checked.
const claudePathInput = z
  .string()
  .trim()
  .max(400)
  .refine((p) => !/^[\\/]{2}/.test(p), 'A network path cannot be used for Claude Code. Use a path on this computer.')
  .refine((p) => p === '' || /(^|[\\/])claude(\.exe|\.cmd)?$/i.test(p), 'That path must end in claude.exe (or claude.cmd).');
// A model alias goes to `--model`; it may never look like another option.
const tierAlias = z.string().trim().regex(/^[a-z0-9][a-z0-9._\-[\]]{0,59}$/i, 'A model name has letters, digits, dots, dashes and brackets only.');

/** Compares a presented token with the real one in constant time, so its length is all that timing can tell. */
function sameToken(given: string | undefined, real: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(real);
  return a.length === b.length && timingSafeEqual(a, b);
}

// A model name for a web-API engine travels inside a JSON body, never on a command line. Services name models
// with colons and slashes (llama3.1:8b, meta-llama/llama-3.1-70b), so those are allowed; spaces and quotes are not.
const apiModel = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._:/@+\-[\]]{0,119}$/, 'A model name has letters, digits and . _ : / @ + - [ ] only.');
const apiModelOrEmpty = z.union([z.literal(''), apiModel]);
const serviceUrl = z
  .string()
  .trim()
  .max(300)
  .transform((value, ctx) => {
    const checked = checkServiceUrl(value);
    if (!checked.ok) {
      ctx.addIssue({ code: 'custom', message: checked.error });
      return z.NEVER;
    }
    return checked.url;
  });
const apiEnginesInput = z.object({
  anthropicModels: z.object({ deep: apiModel, standard: apiModel, fast: apiModel }),
  openaiBaseUrl: serviceUrl.nullable(),
  openaiModels: z.object({ deep: apiModelOrEmpty, standard: apiModelOrEmpty, fast: apiModelOrEmpty }),
  openaiImages: z.boolean(),
});
// `address`: for an OpenAI-compatible key, the service address it is for (the one in the form, saved or not). The key is bound to it.
const keyInput = z.object({ engine: z.enum(KEYED_ENGINES as [string, ...string[]]), key: z.string().max(600).nullable(), address: z.string().max(500).nullable().optional() });

const configInput = z.object({
  adapter: z.enum(['none', 'claude_code', 'anthropic_api', 'openai_compatible', 'mock']),
  claudePath: claudePathInput.nullable(),
  tierMap: z.object({ deep: tierAlias, standard: tierAlias, fast: tierAlias }),
  apiEngines: apiEnginesInput.optional(),
  concurrency: z.number().int().min(1).max(4),
  dailyCallCap: z.number().int().min(1).max(5000),
  dailyOutputTokenCap: z.number().int().min(1000).max(100_000_000),
});

const toProfile = (p: typeof profiles.$inferSelect): ProfileDto => ({
  id: p.id,
  displayName: p.displayName,
  ageRange: p.ageRange,
  instructionLanguage: p.instructionLanguage,
  timezone: p.timezone,
  dailyMinutesDefault: p.dailyMinutesDefault,
  settings: p.settings,
  createdAt: p.createdAt,
});

const toCall = (c: typeof aiCallLog.$inferSelect): CallDto => ({
  id: c.id,
  createdAt: c.createdAt,
  taskId: c.taskId,
  adapter: c.adapter,
  model: c.model,
  attempt: c.attempt,
  status: c.status,
  durationMs: c.durationMs,
  usage: c.usage,
  error: c.error,
});

const toConfig = (c: typeof engineConfig.$inferSelect): EngineConfigDto => ({
  adapter: c.adapter,
  claudePath: c.claudePath,
  tierMap: c.tierMap,
  apiEngines: apiEngines(c),
  concurrency: c.concurrency,
  dailyCallCap: c.dailyCallCap,
  dailyOutputTokenCap: c.dailyOutputTokenCap,
});

export function createApp(options: AppOptions): Hono {
  const { services: s, port } = options;
  const app = new Hono();
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const origins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`, ...(options.devOrigins ?? [])]);

  const remote = options.remote ?? new RemoteAccess({ db: s.db, doorPort: port + 2, appPort: port });

  // DNS-rebinding and cross-site protection (spec/12 §12.1): only our own host and origin may talk to us.
  app.use('*', async (c, next) => {
    // A request that came in by the remote door has rules of its own, and is never treated as local.
    if (isRemote(c)) return remoteGuard(remote, c, next, { webDist: options.webDist, onActivity: options.onActivity });
    // This port is never forwarded to. A forwarded request here means a proxy was pointed at the wrong port:
    // through one, the `Host` below could be anything the sender liked.
    if (isForwarded(c)) return c.json({ error: 'Forwarded requests are not accepted here.' }, 403);
    const host = c.req.header('host') ?? '';
    if (!hosts.has(host)) return c.json({ error: 'Forbidden host.' }, 403);
    const origin = c.req.header('origin');
    if (origin && !origins.has(origin)) return c.json({ error: 'Forbidden origin.' }, 403);
    if (c.req.header('sec-fetch-site') === 'cross-site') return c.json({ error: 'Cross-site requests are not allowed.' }, 403);
    options.onActivity?.();
    await next();
  });

  app.get('/health', (c) => c.json({ ok: true, app: APP_NAME, version: s.version }));

  // The window PACE opens is pointed here, with this run's secret. It is sent on to the app with a proof in the
  // address's fragment (which never travels back to a server), and keeps that proof in its own storage.
  // Anything that reaches this port some other way (a port forward someone set up, say) does not have the
  // secret, so it never gets the session token (M1).
  const launchSecret = options.launchSecret;
  // Only an explicit null (tests, in-process scripts) opens the gate; anything else must be a real secret.
  if (launchSecret !== null && !(typeof launchSecret === 'string' && /^[a-f0-9]{32,128}$/.test(launchSecret))) {
    throw new Error('createApp needs this run\'s launch secret (launchKey.ts), or null in a test.');
  }
  const proof = launchSecret === null ? null : launchProof(launchSecret);
  app.get('/launch', (c) => {
    c.header('Cache-Control', 'no-store');
    c.header('Referrer-Policy', 'no-referrer');
    if (isRemote(c)) return c.notFound();
    if (launchSecret === null || proof === null) return c.redirect('/', 303);
    if (!sameToken(c.req.query('k'), launchSecret)) {
      return c.html('<!doctype html><meta charset="utf-8"><title>PACE</title><p style="font-family:system-ui;margin:3rem">This link is out of date. Close this window and open PACE again from its shortcut.</p>', 403);
    }
    return c.redirect(`/#pace-launch=${proof}`, 303);
  });
  /** True when the request comes from a window PACE opened, or a program that knows this run's secret. */
  const launchedByPace = (c: Context): boolean => {
    if (launchSecret === null || proof === null) return true;
    if (sameToken(c.req.header('x-pace-launch-proof'), proof)) return true;
    return sameToken(c.req.header('x-pace-launch'), launchSecret);
  };

  // The app window fetches its session token here on load. The guards above keep other sites out.
  app.get('/api/session', (c) => {
    c.header('Cache-Control', 'no-store');
    if (isRemote(c)) {
      // A paired device gets a token of its own, never the computer's, and no sandbox address: the
      // sandbox is on this computer only, so code is run at the computer.
      const device = deviceOf(c);
      if (!device) return c.json({ error: 'This device is not paired with PACE.', code: 'unpaired' }, 401);
      const renewed = remote.renewedCookie(c.req.header('cookie'));
      if (renewed) c.header('Set-Cookie', renewed);
      const forDevice: SessionDto = { token: remote.tokenFor(device), appName: APP_NAME, version: s.version, sandboxOrigin: null, remote: true, deviceName: device.name };
      return c.json(forDevice);
    }
    if (!launchedByPace(c)) {
      return c.json({ error: 'This window was not opened by PACE. Close it and open PACE from its shortcut.', code: 'not_launched' }, 401);
    }
    const body: SessionDto = { token: s.token, appName: APP_NAME, version: s.version, sandboxOrigin: options.sandboxOrigin ?? null };
    return c.json(body);
  });

  app.use('/api/*', async (c, next) => {
    if (c.req.path === '/api/session' || needsNoToken(c)) return next();
    const device = deviceOf(c);
    const right = isRemote(c) ? device !== null && remote.tokenMatches(device, c.req.header('x-pace-token')) : sameToken(c.req.header('x-pace-token'), s.token);
    if (!right) return c.json({ error: 'Missing or wrong session token.' }, 401);
    await next();
  });

  app.get('/api/ping', (c) => c.json({ ok: true }));

  // A profile import accepts up to 50 MiB and a course file up to 20 MiB; ordinary API requests accept up to 1 MiB.
  app.use('/api/*', async (c, next) => {
    const importing = importLimit(c.req.method, c.req.path);
    // A picture upload accepts up to 15 MB (spec/10 §10.8); what it is gets checked from its bytes afterwards.
    // Every route that takes a picture ends in `/uploads`: a lesson's, a review's, an exam sitting's, a transfer question's and a project's.
    const uploading = c.req.method === 'POST' && c.req.path.endsWith('/uploads');
    const maxSize = importing ? importing.maxSize : uploading ? MAX_UPLOAD_BYTES : 1024 * 1024;
    const onError = (ctx: Context) =>
      uploading
        ? ctx.json({ error: 'That file is too large. The limit is 15 MB.', fix: 'Save it smaller, or take a screenshot of it, and upload that.', code: 'too_large' }, 413)
        : ctx.json({ error: importing ? importing.message : 'The request is too large. The limit is 1 MiB.' }, 413);
    if (Number(c.req.header('content-length')) > maxSize) return onError(c);
    // Hono otherwise trusts Content-Length without counting bytes. Count the actual
    // body as well, including chunked uploads and understated length headers.
    if (c.req.raw.headers.has('content-length')) {
      const headers = new Headers(c.req.raw.headers);
      headers.delete('content-length');
      c.req.raw = new Request(c.req.raw, { headers });
    }
    return bodyLimit({ maxSize, onError })(c, next);
  });

  /** The profile the window is using, or null. An unknown ID is ignored rather than trusted. */
  const activeProfileId = (c: Context): string | null => {
    const id = c.req.header('x-pace-profile');
    if (!id) return null;
    return s.db.select({ id: profiles.id }).from(profiles).where(eq(profiles.id, id)).get()?.id ?? null;
  };
  /** Rows a profile may see: its own, plus engine-level rows that belong to no profile. */
  const visibleTo = (profileId: string | null, rowProfileId: string | null) => rowProfileId === null || rowProfileId === profileId;

  // The installed app's reminder: its setting, and a note of when each profile last did something. Registered
  // before the other routes so that it sees every request that changes something.
  registerDesktopRoutes(app, s, activeProfileId, options.desktop);

  // ---- Profiles (a local convenience; no PINs — DECISIONS D5) ----
  app.get('/api/profiles', (c) => c.json(s.db.select().from(profiles).all().map(toProfile)));

  app.post('/api/profiles', async (c) => {
    const parsed = profileInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Invalid profile.', issues: parsed.error.issues.map((i) => i.message) }, 400);
    const meta = stamp();
    s.db.insert(profiles).values({ ...meta, ...parsed.data, settings: { momentumLines: true } }).run();
    return c.json(toProfile(s.db.select().from(profiles).where(eq(profiles.id, meta.id)).get()!), 201);
  });

  app.patch('/api/profiles/:id', async (c) => {
    const id = c.req.param('id');
    const parsed = profileInput.partial().safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Invalid profile.' }, 400);
    const res = s.db.update(profiles).set({ ...parsed.data, updatedAt: Date.now() }).where(eq(profiles.id, id)).run();
    if (!res.changes) return c.json({ error: 'No such profile.' }, 404);
    return c.json(toProfile(s.db.select().from(profiles).where(eq(profiles.id, id)).get()!));
  });

  // Deleting a profile: cancel its jobs first so nothing can write afterwards, then remove every row and log body.
  app.delete('/api/profiles/:id', (c) => {
    const id = c.req.param('id');
    if (!s.db.select({ id: profiles.id }).from(profiles).where(eq(profiles.id, id)).get()) return c.json({ error: 'No such profile.' }, 404);
    for (const job of s.jobs.list(id, 10_000)) s.jobs.cancel(job.id);
    for (const t of s.db.select({ id: taskInstances.id }).from(taskInstances).where(eq(taskInstances.profileId, id)).all()) s.tasks.cancel(t.id);
    s.db.transaction((tx) => {
      tx.delete(aiCallLog).where(eq(aiCallLog.profileId, id)).run();
      tx.delete(taskInstances).where(eq(taskInstances.profileId, id)).run();
      tx.delete(generationJobs).where(eq(generationJobs.profileId, id)).run();
      // Each skill takes its course, reports and equipment with it.
      tx.delete(skills).where(eq(skills.profileId, id)).run();
      tx.delete(profiles).where(eq(profiles.id, id)).run();
    });
    purgeOldCallBodies(s.db, s.paths.callLogs, 36_500);
    // Its pictures: the rows went with its skills, the files go with its folder.
    removeProfileMedia(s.paths.uploads, id);
    // The same for the files it gave its courses as material.
    removeProfileMaterials(s.paths, id);
    return c.json({ ok: true });
  });

  registerPortabilityRoutes(app, s, activeProfileId);
  registerRemoteRoutes(app, remote);

  // ---- AI engine ----
  const engineStatus = async (force = false): Promise<EngineStatusDto> => {
    const adapter = s.getAdapter();
    const status =
      adapter.id === 'claude_code' ? await s.claude.status(force) : adapter.id === 'anthropic_api' ? await s.anthropic.status(force) : adapter.id === 'openai_compatible' ? await s.openai.status(force) : await adapter.status();
    const used = s.budget.usageToday();
    return {
      config: toConfig(s.config()),
      keys: {
        anthropic_api: s.keys.has('anthropic_api'),
        openai_compatible: s.keys.has('openai_compatible', serviceOrigin(apiEngines(s.config()).openaiBaseUrl)),
        openaiKeyElsewhere: s.keys.storedElsewhere('openai_compatible', serviceOrigin(apiEngines(s.config()).openaiBaseUrl)),
        protection: s.keys.protection,
      },
      status,
      // The status check can say "signed in" when the sign-in has in fact run out. The last call this server made
      // tells the truth: one that could not be started at all was refused by Claude Code itself. Kept in memory from
      // the server's own calls (`refusedAfter`), never read from the call log, which a restored profile also fills.
      lastCallRefused: s.engine.lastCallRefused,
      rateLimit: s.engine.rateLimit,
      usageToday: { calls: used.calls, inputTokens: used.inputTokens, outputTokens: used.outputTokens },
      pausedUntil: s.engine.pausedUntil,
    };
  };

  app.get('/api/engine', async (c) => {
    const full = await engineStatus(c.req.query('refresh') === '1');
    if (!isRemote(c)) return c.json(full);
    // A paired device is told whether the engine works, never where it is on this computer or which plan it is on:
    // a program's path can hold the Windows user name, and the status text can repeat that path.
    const { version: _version, plan: _plan, ...state } = full.status;
    const { keys: _keys, ...rest } = full;
    const forDevice: EngineStatusDto = {
      ...rest,
      // A service address can name a machine on the owner's network; a device is not told it, nor which keys exist.
      config: { ...full.config, claudePath: null, apiEngines: { ...full.config.apiEngines, openaiBaseUrl: null } },
      status: { ...state, detail: full.status.ready ? 'Ready.' : 'Not ready. Check it at the computer PACE runs on.' },
    };
    return c.json(forDevice);
  });

  app.put('/api/engine/config', async (c) => {
    const parsed = configInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Invalid settings.', issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) }, 400);
    const { apiEngines: engines, ...rest } = parsed.data;
    s.db
      .update(engineConfig)
      .set({ ...rest, ...(engines ? { apiEngines: engines } : {}), updatedAt: Date.now() })
      .where(eq(engineConfig.id, 'default'))
      .run();
    s.jobs.resumePaused();
    return c.json(await engineStatus(true));
  });

  // Stores or removes an API key. Only at the computer (`REMOTE_LOCAL_ONLY`); the key is never sent back out.
  app.put('/api/engine/key', async (c) => {
    c.header('Cache-Control', 'no-store');
    const parsed = keyInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Invalid key request.' }, 400);
    const engine = parsed.data.engine as (typeof KEYED_ENGINES)[number];
    if (parsed.data.key === null || parsed.data.key.trim() === '') {
      s.keys.clear(engine);
    } else {
      const problem = checkKey(parsed.data.key);
      if (problem) return c.json({ error: problem }, 400);
      // An OpenAI-compatible key is saved for one service, and goes only there.
      let origin: string | null = null;
      if (engine === 'openai_compatible') {
        const checked = checkServiceUrl(parsed.data.address ?? '');
        if (!checked.ok) return c.json({ error: `Set the service address first. ${checked.error}` }, 400);
        origin = serviceOrigin(checked.url);
      }
      try {
        await s.keys.set(engine, parsed.data.key, origin);
      } catch {
        return c.json({ error: 'The key could not be stored safely on this computer.' }, 500);
      }
    }
    s.jobs.resumePaused();
    return c.json(await engineStatus(true));
  });

  app.post('/api/engine/selftest', async (c) => {
    const profileId = activeProfileId(c);
    const started = Date.now();
    const nonce = `check-${started.toString(36)}`;
    const outcome = await s.tasks.run(selftestTask, { profileId, ref: { kind: 'engine', id: 'default' }, params: { nonce } });
    if (outcome.status === 'rate_limited') s.pauseForRateLimit(outcome.resetsAt);
    const body: SelftestDto = {
      status: outcome.status,
      instanceId: outcome.instanceId,
      output: outcome.status === 'succeeded' ? outcome.output : null,
      errors: outcome.status === 'succeeded' ? [] : outcome.errors,
      durationMs: Date.now() - started,
      resetsAt: outcome.status === 'rate_limited' ? (outcome.resetsAt ?? null) : null,
    };
    return c.json(body);
  });

  // ---- "What was sent" ----
  app.get('/api/calls', (c) => {
    const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') ?? 50)));
    const profileId = activeProfileId(c);
    const scope = profileId ? or(eq(aiCallLog.profileId, profileId), isNull(aiCallLog.profileId)) : isNull(aiCallLog.profileId);
    const rows = s.db.select().from(aiCallLog).where(scope).orderBy(desc(aiCallLog.createdAt), desc(aiCallLog.id)).limit(limit).all();
    return c.json(rows.map(toCall));
  });

  app.get('/api/calls/:id', (c) => {
    const row = s.db.select().from(aiCallLog).where(eq(aiCallLog.id, c.req.param('id'))).get();
    if (!row || !visibleTo(activeProfileId(c), row.profileId)) return c.json({ error: 'No such call.' }, 404);
    // Bodies past the retention window are never served, even if the sweep hasn't removed the files yet.
    const expired = callBodyExpired(row.createdAt);
    const request = expired ? null : readCallBody(s.paths.callLogs, row.requestRef);
    const body: CallDetailDto = {
      ...toCall(row),
      request,
      response: expired ? null : readCallBody(s.paths.callLogs, row.responseRef),
      // A picture that was sent is listed with the request, and is gone from this view when the request is.
      images: callImages(s, row.profileId, request),
    };
    return c.json(body);
  });

  app.get('/api/usage', (c) => {
    const days = Math.min(60, Math.max(1, Number(c.req.query('days') ?? 14)));
    const since = Date.now() - days * 86_400_000;
    const byDay = new Map<string, UsageDayDto>();
    for (const row of s.db.select().from(aiCallLog).where(gte(aiCallLog.createdAt, since)).all()) {
      const day = localDate(row.createdAt);
      const d = byDay.get(day) ?? { day, calls: 0, inputTokens: 0, outputTokens: 0, durationMs: 0, byTask: {} };
      d.calls++;
      d.inputTokens += row.usage?.inputTokens ?? 0;
      d.outputTokens += row.usage?.outputTokens ?? 0;
      d.durationMs += row.durationMs ?? 0;
      const t = (d.byTask[row.taskId] ??= { calls: 0, outputTokens: 0 });
      t.calls++;
      t.outputTokens += row.usage?.outputTokens ?? 0;
      byDay.set(day, d);
    }
    return c.json([...byDay.values()].sort((a, b) => (a.day < b.day ? 1 : -1)));
  });

  registerSkillRoutes(app, s, activeProfileId);
  registerLessonPlayRoutes(app, s, activeProfileId);
  registerReviewRoutes(app, s, activeProfileId);
  registerPlacementRoutes(app, s, activeProfileId);
  registerUnitCheckRoutes(app, s, activeProfileId);
  registerTutorRoutes(app, s, activeProfileId);
  registerPromptRoutes(app, s);
  registerReplanRoutes(app, s, activeProfileId);
  registerLearningProfileRoutes(app, s, activeProfileId);
  registerProbeRoutes(app, s, activeProfileId, { test: options.testClock });
  registerReportRoutes(app, s, activeProfileId);
  registerExamRoutes(app, s, activeProfileId);
  registerTransferRoutes(app, s, activeProfileId);
  registerCodeCheckRoutes(app, s, activeProfileId);
  // Phase 5: the model and asset manager (downloads, and the files it serves under /models/) and per-device capabilities.
  registerAssetRoutes(app, s, { test: options.testClock });
  registerDeviceRoutes(app, s);
  registerMediaRoutes(app, s, activeProfileId);
  // The owner's marks on the grader's gold answers: about the installation, so no profile is involved.
  registerOwnerMarkRoutes(app, options.ownerMarks);

  // Tests only: moves the app's clock forward so reviews come due. Never registered in normal use.
  if (options.testClock) {
    app.post('/api/test/clock', async (c) => {
      const body = (await c.req.json().catch(() => null)) as { advanceDays?: number } | null;
      const days = Number(body?.advanceDays);
      if (!Number.isFinite(days) || days < 0 || days > 3650) return c.json({ error: 'advanceDays must be a number of days.' }, 400);
      s.clock.offsetMs += Math.round(days * 86_400_000);
      return c.json({ now: s.now() });
    });
    // Tests only: what "Ask Tailscale" finds from now on. The browser tests never read the real Tailscale of the
    // computer they run on, and never depend on what it publishes.
    app.post('/api/test/serve-status', async (c) => {
      const body = (await c.req.json().catch(() => null)) as { ok?: boolean; problem?: string; json?: unknown } | null;
      const found = body?.ok === false ? { ok: false as const, problem: String(body.problem ?? 'Tailscale did not answer.') } : { ok: true as const, json: body?.json ?? {} };
      remote.readServeWith(() => Promise.resolve(found));
      return c.json({ ok: true });
    });
    // Tests only: a suggested change for the profile in use, made the way the session-length rule makes one. Reaching
    // one for real takes ten study sessions; the browser tests need one to look at.
    app.post('/api/test/suggestion', (c) => {
      const profileId = activeProfileId(c);
      if (!profileId) return c.json({ error: 'Pick a profile first.' }, 400);
      const line = 'In 12 study sessions, answers in the last third of a session went less well than in the first third.';
      const made = s.db.transaction((tx) => proposeChange(tx, profileId, { field: 'session_minutes', from: 'as_stated', to: '15', basis: { kind: 'session_shape', line } }, s.now()));
      return c.json({ made });
    });
  }

  // ---- Background jobs ----
  app.get('/api/jobs', (c) => {
    const profileId = activeProfileId(c);
    return c.json(s.jobs.list(null, 200).filter((j) => visibleTo(profileId, j.profileId)).slice(0, 30).map(toJob));
  });

  app.post('/api/jobs/engine-check', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { rounds?: number };
    const rounds = Math.max(1, Math.min(5, Number(body.rounds ?? 3)));
    const job = s.jobs.enqueue({
      kind: 'engine.check',
      profileId: activeProfileId(c),
      ref: { kind: 'engine', id: 'default' },
      params: { rounds },
      priority: 0,
      reservedCalls: rounds,
    });
    return c.json(toJob(job), 201);
  });

  app.post('/api/jobs/:id/cancel', (c) => {
    const job = s.jobs.get(c.req.param('id'));
    if (!job || !visibleTo(activeProfileId(c), job.profileId)) return c.json({ error: 'No such job.' }, 404);
    return c.json({ ok: s.jobs.cancel(job.id) });
  });

  // Job progress as server-sent events. The client reads it with fetch so it can send the token header.
  app.get('/api/jobs/stream', (c) => {
    const profileId = activeProfileId(c);
    return streamSSE(c, async (stream) => {
      const pending: JobRow[] = [];
      let wake: (() => void) | null = null;
      const off = s.jobs.onChange((job) => {
        if (!visibleTo(profileId, job.profileId)) return;
        pending.push(job);
        wake?.();
      });
      stream.onAbort(() => {
        off();
        wake?.();
      });
      await stream.writeSSE({ event: 'ready', data: '{}' });
      while (!stream.aborted) {
        const job = pending.shift();
        if (job) {
          await stream.writeSSE({ event: 'job', data: JSON.stringify(toJob(job)) });
          continue;
        }
        await new Promise<void>((resolve) => {
          wake = resolve;
          setTimeout(resolve, 15_000);
        });
        wake = null;
        if (!stream.aborted && pending.length === 0) await stream.writeSSE({ event: 'ping', data: '{}' });
      }
      off();
    });
  });

  app.all('/api/*', (c) => c.json({ error: 'Not found.' }, 404));

  // ---- The built web app, with a fallback to index.html for client-side routes ----
  if (options.webDist) {
    const root = normalize(options.webDist);
    app.get('*', (c) => {
      let rel: string;
      try {
        rel = decodeURIComponent(c.req.path).replace(/^\/+/, '');
      } catch {
        return c.text('Bad request', 400);
      }
      let file = normalize(join(root, rel));
      if (!file.startsWith(root + sep) && file !== root) return c.text('Forbidden', 403);
      if (!existsSync(file) || statSync(file).isDirectory()) file = join(root, 'index.html');
      if (!existsSync(file)) return c.text('The web app has not been built yet. Run "pnpm build".', 503);
      const type = MIME[extname(file).toLowerCase()] ?? 'application/octet-stream';
      c.header('Content-Type', type);
      c.header('X-Content-Type-Options', 'nosniff');
      c.header('Referrer-Policy', 'no-referrer');
      if (type.startsWith('text/html')) {
        c.header('Cache-Control', 'no-store');
        // The app origin never runs inline or third-party script (spec/12 §12.4).
        c.header(
          'Content-Security-Policy',
          // The one frame the app may hold is the code sandbox, on its own origin (spec/10 §10.5). A paired device holds none.
          `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-src ${isRemote(c) ? "'none'" : (options.sandboxOrigin ?? "'none'")}; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
        );
        c.header('X-Frame-Options', 'DENY');
      } else {
        c.header('Cache-Control', rel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
      }
      return c.body(readFileSync(file));
    });
  }

  return app;
}
