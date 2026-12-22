// "Report a problem" (spec/09 §9.9): the learner says what is wrong with a step or a review card.
// The report is kept, with a case for the eval set that holds the content as it was generated and,
// only if they chose to include it, their own answer (spec/12 §12.3). A reported review card is
// taken out of rotation. The lesson the report is about is then written again with what was said,
// through the same checks as any lesson; when that is published the report is closed and the card
// comes back with the new version's question.
import type { Context, Hono } from 'hono';
import { buildEvalCase, buildSteps, reportExcerpt, reportInput, teachCheckConcept, type EvalCaseParts, type LessonOutput, type ReportDto } from '@pace/core';
import { and, attempts, contentVersions, desc, eq, lessonProgress, lessons, newId, receipts, reports, reviewCards, reviewSessions, skills, stamp, type Db } from '@pace/db';
import { contextOf, play, saveState, stateOf } from './reviews';
import type { Services } from './services';
import { ACTIVE_JOB, enqueueRewrite, latestRewriteJob } from './skills';
import { writeTaughtAfterAll } from './unitChecks';

type ReportRow = typeof reports.$inferSelect;
type AttemptRow = typeof attempts.$inferSelect;

/** At most this many reports a profile may have open, so a stuck button can't fill the database. */
const MAX_OPEN = 500;

/** The learner's answer to an item and how it was graded, for the case. */
function attemptParts(db: Db, attempt: AttemptRow | undefined): EvalCaseParts['attempt'] {
  if (!attempt) return null;
  const receipt = db.select().from(receipts).where(eq(receipts.attemptId, attempt.id)).orderBy(desc(receipts.createdAt), desc(receipts.id)).get();
  if (receipt) return { response: attempt.response, grade: receipt.grade, graderIdentity: receipt.graderIdentity, feedbackLine: receipt.feedbackLine };
  // A practice answer has no receipt: what the app's own checker found stands in for the grade.
  const correct = (attempt.result as { correct?: unknown } | null)?.correct;
  return { response: attempt.response, grade: typeof correct === 'boolean' ? (correct ? 'correct' : 'incorrect') : null, graderIdentity: typeof correct === 'boolean' ? 'code' : null, feedbackLine: null };
}

/** The lesson a report is about: named on a lesson report, and the owner of the reported version on a review card's. */
function lessonOf(db: Db, row: Pick<ReportRow, 'lessonId' | 'contentVersionId'>): string | null {
  return row.lessonId ?? db.select({ ownerId: contentVersions.ownerId }).from(contentVersions).where(eq(contentVersions.id, row.contentVersionId)).get()?.ownerId ?? null;
}

/** Where the rewrite of the reported lesson stands. */
function rewriteOf(db: Db, row: ReportRow): ReportDto['rewrite'] {
  if (row.status === 'replaced') return 'done';
  const lessonId = lessonOf(db, row);
  const job = lessonId ? latestRewriteJob(db, lessonId) : undefined;
  if (!job) return 'waiting';
  // A rewrite under way is told of every report open when it writes, this one included.
  if (ACTIVE_JOB.includes(job.status)) return 'writing';
  // A finished rewrite that was started for this report, and left it open, did not pass.
  return Array.isArray(job.params.reports) && job.params.reports.includes(row.id) ? 'failed' : 'waiting';
}

function reportDto(db: Db, row: ReportRow): ReportDto {
  const skill = db.select({ title: skills.title }).from(skills).where(eq(skills.id, row.skillId)).get();
  const lesson = row.lessonId ? db.select({ title: lessons.title }).from(lessons).where(eq(lessons.id, row.lessonId)).get() : undefined;
  return {
    id: row.id,
    createdAt: row.createdAt,
    surface: row.surface,
    reason: row.reason,
    note: row.note,
    includeAnswer: row.includeAnswer,
    status: row.status,
    skillTitle: skill?.title ?? '',
    lessonTitle: lesson?.title ?? null,
    excerpt: reportExcerpt(row.evalCase.content),
    rewrite: rewriteOf(db, row),
  };
}

export function registerReportRoutes(app: Hono, s: Services, activeProfileId: (c: Context) => string | null): void {
  const { db } = s;
  const read = async (c: Context) => reportInput.safeParse(await c.req.json().catch(() => null));
  const full = (profileId: string): boolean => db.select({ id: reports.id }).from(reports).where(and(eq(reports.profileId, profileId), eq(reports.status, 'open'))).all().length >= MAX_OPEN;
  const tooMany = (c: Context) => c.json({ error: 'There are a lot of open reports already. Clear some under Settings, then report this one.' }, 429);

  // A step of a lesson, or the lesson as a whole.
  app.post('/api/lessons/:lessonId/report', async (c) => {
    const profileId = activeProfileId(c);
    const lesson = db.select().from(lessons).where(eq(lessons.id, c.req.param('lessonId') ?? '')).get();
    const owned = profileId && lesson ? db.select({ id: skills.id }).from(skills).where(and(eq(skills.id, lesson.skillId), eq(skills.profileId, profileId))).get() : undefined;
    if (!profileId || !lesson || !owned) return c.json({ error: 'No such lesson.' }, 404);
    const parsed = await read(c);
    if (!parsed.success) return c.json({ error: 'Pick what is wrong first.' }, 400);
    if (full(profileId)) return tooMany(c);
    const input = parsed.data;

    // The version the learner is looking at, which is not always the newest one.
    const progress = db.select().from(lessonProgress).where(eq(lessonProgress.lessonId, lesson.id)).get();
    const versionId = progress?.contentVersionId ?? lesson.currentVersionId;
    const version = versionId ? db.select().from(contentVersions).where(eq(contentVersions.id, versionId)).get() : undefined;
    if (!version) return c.json({ error: 'This lesson has not been written yet.' }, 409);
    const body = version.body as LessonOutput;

    // A report on the whole lesson keeps the whole lesson: a case has to stand on its own.
    let content: EvalCaseParts['content'] = { kind: 'lesson', versionId: version.id, itemId: null, item: body };
    let nodeKey: string | null = null;
    let attempt: AttemptRow | undefined;
    if (input.stepId) {
      const step = buildSteps(body).find((x) => x.id === input.stepId);
      if (!step) return c.json({ error: 'That step is not part of this lesson.' }, 400);
      nodeKey = step.nodeKey;
      const exercise = 'exerciseId' in step ? body.exercises.find((e) => e.id === step.exerciseId) : undefined;
      content = exercise
        ? { kind: 'exercise', versionId: version.id, itemId: exercise.id, item: exercise }
        : { kind: 'segment', versionId: version.id, itemId: step.segmentId, item: body.segments.find((seg) => seg.id === step.segmentId) ?? null };
      if (exercise) {
        attempt = db
          .select()
          .from(attempts)
          .where(and(eq(attempts.profileId, profileId), eq(attempts.contentVersionId, version.id), eq(attempts.itemId, exercise.id)))
          .orderBy(desc(attempts.createdAt), desc(attempts.id))
          .get();
      }
    }

    const id = newId();
    db.insert(reports)
      .values({
        ...stamp(s.now()),
        id,
        profileId,
        skillId: lesson.skillId,
        lessonId: lesson.id,
        contentVersionId: version.id,
        itemId: content.itemId,
        nodeKey,
        surface: 'lesson',
        reason: input.reason,
        note: input.note,
        includeAnswer: input.includeAnswer,
        status: 'open',
        evalCase: buildEvalCase({ surface: 'lesson', reason: input.reason, note: input.note, includeAnswer: input.includeAnswer, content, attempt: attemptParts(db, attempt) }),
      })
      .run();
    enqueueRewrite(s, lesson.id, profileId, s.now());
    return c.json(reportDto(db, db.select().from(reports).where(eq(reports.id, id)).get()!), 201);
  });

  // The review card on screen. It stops coming back, and leaves this sitting.
  app.post('/api/reviews/:id/report', async (c) => {
    const profileId = activeProfileId(c);
    const row = db.select().from(reviewSessions).where(eq(reviewSessions.id, c.req.param('id') ?? '')).get();
    if (!profileId || !row || row.profileId !== profileId) return c.json({ error: 'No such review session.' }, 404);
    const parsed = await read(c);
    if (!parsed.success) return c.json({ error: 'Pick what is wrong first.' }, 400);
    if (full(profileId)) return tooMany(c);
    const input = parsed.data;

    const ctx = contextOf(db, row);
    const state = stateOf(row, ctx);
    const entry = state.completed ? undefined : state.entries[state.index];
    const info = entry ? ctx.cards.find((card) => card.cardId === entry.cardId) : undefined;
    if (!entry || !info) return c.json({ error: 'There is no question on screen to report.' }, 409);
    const attempt = entry.attemptId ? db.select().from(attempts).where(eq(attempts.id, entry.attemptId)).get() : undefined;
    // A generated problem is reported as it was shown; its numbers were made by code, not typed by the learner.
    const item = { source: info.source, prompt_md: info.prompt_md, rubric: info.rubric, template: info.template, variant: attempt?.variant ?? null };
    const now = s.now();

    db.transaction((tx) => {
      tx.insert(reports)
        .values({
          ...stamp(now),
          profileId,
          skillId: info.skillId,
          lessonId: null,
          contentVersionId: info.contentVersionId,
          itemId: info.itemId,
          nodeKey: info.nodeKey,
          surface: 'review',
          reason: input.reason,
          note: input.note,
          includeAnswer: input.includeAnswer,
          status: 'open',
          evalCase: buildEvalCase({
            surface: 'review',
            reason: input.reason,
            note: input.note,
            includeAnswer: input.includeAnswer,
            content: { kind: 'review_item', versionId: info.contentVersionId, itemId: info.itemId, item },
            attempt: attemptParts(db, attempt),
          }),
        })
        .run();
      tx.update(reviewCards).set({ suspended: true, updatedAt: now }).where(eq(reviewCards.id, info.cardId)).run();
      // A concept that a unit's quick check passed over has no lesson, and this card was the only thing checking it.
      // With the card set aside, the concept is taught after all; its lesson gives it a new card.
      teachCheckConcept(tx, info.skillId, info.nodeKey, now);
    });
    writeTaughtAfterAll(s, info.skillId, profileId);
    // The sitting carries on without the card. Its place in the sitting, and any second try waiting,
    // is taken out for good, so taking the report back later can't bring it back into this sitting.
    saveState(db, row, stateOf(row, contextOf(db, row)), now);
    const lessonId = lessonOf(db, { lessonId: null, contentVersionId: info.contentVersionId });
    if (lessonId) enqueueRewrite(s, lessonId, profileId, now);
    return c.json(play(db, db.select().from(reviewSessions).where(eq(reviewSessions.id, row.id)).get()!, now), 201);
  });

  app.get('/api/reports', (c) => {
    const profileId = activeProfileId(c);
    if (!profileId) return c.json([]);
    const rows = db.select().from(reports).where(eq(reports.profileId, profileId)).orderBy(desc(reports.createdAt), desc(reports.id)).limit(MAX_OPEN).all();
    return c.json(rows.map((row) => reportDto(db, row)));
  });

  // The learner asks for the rewrite again: after one that did not pass its checks, or a second one the same day.
  app.post('/api/reports/:id/rewrite', (c) => {
    const profileId = activeProfileId(c);
    const row = db.select().from(reports).where(eq(reports.id, c.req.param('id') ?? '')).get();
    if (!profileId || !row || row.profileId !== profileId) return c.json({ error: 'No such report.' }, 404);
    const lessonId = row.status === 'open' ? lessonOf(db, row) : null;
    if (!lessonId || !enqueueRewrite(s, lessonId, profileId, s.now(), true)) return c.json({ error: 'There is nothing to rewrite for this report right now.' }, 409);
    return c.json(reportDto(db, row));
  });

  // Taking a report back deletes it and its case. A review card it set aside returns to rotation.
  app.delete('/api/reports/:id', (c) => {
    const profileId = activeProfileId(c);
    const row = db.select().from(reports).where(eq(reports.id, c.req.param('id') ?? '')).get();
    if (!profileId || !row || row.profileId !== profileId) return c.json({ error: 'No such report.' }, 404);
    db.transaction((tx) => {
      tx.delete(reports).where(eq(reports.id, row.id)).run();
      // A report already answered by a rewrite set nothing aside any more: the card came back with its new question.
      if (row.status !== 'open' || row.surface !== 'review' || !row.itemId) return;
      // A card is one idea of one skill. It may ask a newer version's question by now (a rewrite answered an
      // earlier report), so it is found by its idea, not by the version that was reported.
      if (!row.nodeKey) return;
      const others = tx
        .select({ id: reports.id })
        .from(reports)
        .where(and(eq(reports.profileId, profileId), eq(reports.surface, 'review'), eq(reports.status, 'open'), eq(reports.skillId, row.skillId), eq(reports.nodeKey, row.nodeKey)))
        .all();
      if (others.length > 0) return;
      tx.update(reviewCards)
        .set({ suspended: false, updatedAt: s.now() })
        .where(and(eq(reviewCards.profileId, profileId), eq(reviewCards.skillId, row.skillId), eq(reviewCards.nodeKey, row.nodeKey)))
        .run();
    });
    return c.json({ ok: true });
  });
}
