// The verification queue's routes (spec/10 §10.5; DECISIONS D12). The server never runs generated
// code. An open app window asks here for a lesson whose code is waiting to be checked, runs it in
// its sandbox frame, and reports what happened; code on the server then decides.
//
// What a window is handed is the lesson's own solution, starter and broken solutions, to run. It is
// never shown: the window passes it straight to the sandbox. What comes back is validated against a
// strict schema, and the decision is made from it by `decideCodeCheck`, not by the window.
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { claimCodeCheck, codeCheckReportSchema, pendingCodeChecks, releaseCodeCheck, renewCodeCheck, settleImportedLessons, submitCodeCheck, type CodeCheckClaimDto } from '@pace/core';
import { and, contentVersions, eq, skills } from '@pace/db';
import type { Services } from './services';

const windowId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
const claimBody = z.object({ windowId });
const reportBody = z.object({ windowId, report: codeCheckReportSchema });

export function registerCodeCheckRoutes(app: Hono, s: Services, activeProfileId: (c: Context) => string | null): void {
  const { db } = s;
  /** True when the version in the URL belongs to a skill of the profile this window is using. */
  const own = (c: Context, profileId: string): boolean => {
    const version = db.select({ skillId: contentVersions.skillId }).from(contentVersions).where(eq(contentVersions.id, c.req.param('id') ?? '')).get();
    return !!version && !!db.select({ id: skills.id }).from(skills).where(and(eq(skills.id, version.skillId), eq(skills.profileId, profileId))).get();
  };
  /** A lesson whose check has been settled can carry on (or be written again): wake the job that is waiting for it. */
  const wake = (profileId: string): void => {
    // A lesson that came in a course file has no job waiting for it: what its run decided is carried out here.
    settleImportedLessons(db, profileId, s.now());
    s.jobs.resumePaused();
  };

  // A window asks for work. It gets the oldest waiting check of its own profile, for a lease, or nothing.
  app.post('/api/code-checks/claim', async (c) => {
    const profileId = activeProfileId(c);
    const parsed = claimBody.safeParse(await c.req.json().catch(() => null));
    if (!profileId || !parsed.success) return c.json({ error: 'Invalid request.' }, 400);
    const outcome = claimCodeCheck(db, profileId, parsed.data.windowId, s.now());
    if (outcome.settled) wake(profileId);
    // Every time a window looks: a verdict on an imported lesson that was stored just before the app stopped is carried out now.
    else settleImportedLessons(db, profileId, s.now());
    const body: CodeCheckClaimDto = { check: outcome.check, waiting: pendingCodeChecks(db, profileId) };
    return c.json(body);
  });

  app.post('/api/code-checks/:id/renew', async (c) => {
    const profileId = activeProfileId(c);
    const parsed = claimBody.safeParse(await c.req.json().catch(() => null));
    if (!profileId || !parsed.success || !own(c, profileId)) return c.json({ error: 'No such check.' }, 404);
    return c.json({ ok: renewCodeCheck(db, c.req.param('id'), parsed.data.windowId, s.now()) });
  });

  // This window's sandbox would not start. The check goes back in the queue for another window.
  app.post('/api/code-checks/:id/release', async (c) => {
    const profileId = activeProfileId(c);
    const parsed = claimBody.safeParse(await c.req.json().catch(() => null));
    if (!profileId || !parsed.success || !own(c, profileId)) return c.json({ error: 'No such check.' }, 404);
    return c.json({ ok: releaseCodeCheck(db, c.req.param('id'), parsed.data.windowId, s.now()) });
  });

  app.post('/api/code-checks/:id/report', async (c) => {
    const profileId = activeProfileId(c);
    const parsed = reportBody.safeParse(await c.req.json().catch(() => null));
    if (!profileId || !own(c, profileId)) return c.json({ error: 'No such check.' }, 404);
    if (!parsed.success) return c.json({ error: 'That report is not valid.' }, 400);
    const outcome = submitCodeCheck(db, c.req.param('id'), parsed.data.windowId, parsed.data.report, s.now());
    if (outcome === 'gone') return c.json({ error: 'This check is no longer yours.' }, 409);
    if (outcome === 'passed' || outcome === 'failed') wake(profileId);
    return c.json({ outcome });
  });
}
