// Taking a lesson: the routes the lesson player talks to. The session logic lives in packages/core
// (`lessons/session.ts`); this file loads and saves, stores answers before they are graded, and
// runs the blind grader. The browser only ever receives what `viewLesson` builds.
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  act,
  applyPracticeGrade,
  applyVerifyGrade,
  dropPendingGrade,
  gapHold,
  initialProgress,
  lessonResponseSchema,
  stepEntriesSchema,
  strokeDataForExercises,
  viewLesson,
  widgetInputSchema,
  type LessonOutput,
  type LessonPlayDto,
  type LessonRow,
  type ProgressState,
  type SessionContext,
  type VerifyResult,
} from '@pace/core';
import { and, asc, attempts, contentVersions, eq, gt, inArray, lessonProgress, lessons, newId, nodes, skills, stamp, type Db } from '@pace/db';
import { confusableSiblings } from './procedures';
import { gradeExerciseAnswer } from './gradeAnswer';
import { attachAnswerMedia } from './media';
import { maybeReplan } from './replan';
import type { Services } from './services';
import { checkAheadOfLevel, enqueueLesson, mapLevelAhead } from './skills';
import { dropUnreadyChecks } from './unitChecks';

type ProgressRow = typeof lessonProgress.$inferSelect;

const actionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('continue') }),
  z.object({ type: z.literal('commit'), text: z.string().max(8000).optional(), noIdea: z.boolean().optional() }),
  z.object({ type: z.literal('hint') }),
  z.object({ type: z.literal('explain_differently') }),
  z.object({ type: z.literal('answer'), response: lessonResponseSchema }),
  z.object({ type: z.literal('retry') }),
  z.object({ type: z.literal('alternative') }),
  z.object({ type: z.literal('tell') }),
  z.object({ type: z.literal('ladder_step'), text: z.string().max(2000).optional() }),
  z.object({ type: z.literal('ladder_answer'), text: z.string().max(600), skipped: z.boolean().optional(), steps: stepEntriesSchema.optional() }),
  // Procedures, extended: the erroneous example and the "which method fits?" problems inside a ladder.
  z.object({ type: z.literal('erroneous_pick'), stepId: z.string().max(24) }),
  z.object({ type: z.literal('erroneous_fix'), text: z.string().max(4000) }),
  z.object({ type: z.literal('method_pick'), key: z.string().max(16) }),
  z.object({ type: z.literal('method_answer'), text: z.string().max(600) }),
  z.object({ type: z.literal('confidence'), value: z.union([z.literal(90), z.literal(70), z.literal(50), z.literal(25), z.null()]) }),
  z.object({ type: z.literal('regrade') }),
  z.object({ type: z.literal('widget_input'), input: widgetInputSchema }),
]);

/** Everything the session logic needs, rebuilt from the version the learner started on. */
export function sessionContext(db: Db, lesson: LessonRow, progress: ProgressRow): SessionContext {
  const version = db.select().from(contentVersions).where(eq(contentVersions.id, progress.contentVersionId)).get();
  if (!version) throw new Error('This lesson\'s content is missing.');
  const body = version.body as LessonOutput;
  const rows = db.select().from(nodes).where(and(eq(nodes.skillId, lesson.skillId), inArray(nodes.nodeKey, lesson.nodeKeys))).all();
  return {
    // Only a lesson written from the learner's own material has this: where its explanations come from.
    ...(version.verification.grounding ? { grounding: version.verification.grounding } : {}),
    lesson: body,
    nodes: lesson.nodeKeys.map((key) => {
      const row = rows.find((n) => n.nodeKey === key);
      return {
        key,
        title: row?.title ?? key,
        kind: row?.kind ?? 'concept',
        // The course map's template, or the one this lesson brought for the node.
        template: row?.practice?.variant_template ?? body.variant_templates.find((t) => t.node_id === key)?.template ?? null,
        // The procedures this one is confused with, and whether each has been taught, for "which method fits?".
        confusable: confusableSiblings(db, row),
      };
    }),
    plan: lesson.teachingPlan,
    seed: progress.seed,
    // What a right SQL answer returns, recorded when this version's code was checked in the sandbox.
    codeExpected: version.verification.code?.expected,
    // The strokes of every character a stroke-order exercise asks for, from the installed stroke data.
    strokeData: strokeDataForExercises(body.exercises),
    // Only a lesson with a minimap needs the rest of the course, as it stands now.
    map: body.segments.some((s) => s.kind === 'resolve' && (s.widget?.widget === 'concept_minimap' || s.alt_explanations.some((alt) => alt.widget?.widget === 'concept_minimap')))
      ? db
          .select({ key: nodes.nodeKey, title: nodes.title, state: nodes.state, edges: nodes.edges })
          .from(nodes)
          .where(eq(nodes.skillId, lesson.skillId))
          .orderBy(asc(nodes.order))
          .all()
          .map((n) => ({ key: n.key, title: n.title, state: n.state, requires: n.edges.requires }))
      : undefined,
  };
}

export const progressOf = (row: ProgressRow): ProgressState => {
  const state = row.state as Partial<ProgressState>;
  return { stepIndex: row.stepIndex, steps: state.steps ?? {}, completed: row.completedAt !== null };
};

export function saveProgress(db: Db, row: ProgressRow, progress: ProgressState, now: number): void {
  db.update(lessonProgress)
    .set({ stepIndex: progress.stepIndex, state: { steps: progress.steps }, completedAt: progress.completed ? (row.completedAt ?? now) : null, updatedAt: now })
    .where(eq(lessonProgress.id, row.id))
    .run();
}

export function lessonPlay(db: Db, lesson: LessonRow): LessonPlayDto {
  const skill = db.select().from(skills).where(eq(skills.id, lesson.skillId)).get();
  const progress = db.select().from(lessonProgress).where(eq(lessonProgress.lessonId, lesson.id)).get();
  // The same rule the start route refuses by, said on the page before the button is pressed.
  const hold = !progress && lesson.status === 'ready' ? gapHold(db, lesson) : null;
  return {
    lessonId: lesson.id,
    skillId: lesson.skillId,
    skillTitle: skill?.title ?? '',
    title: lesson.title ?? '',
    status: lesson.status,
    estMinutes: lesson.estMinutes,
    started: !!progress,
    ...(hold ? { waitsFor: hold === 'preparing' ? LESSON_WAITS_PREPARING : LESSON_WAITS_TO_TAKE } : {}),
    view: progress ? viewLesson(sessionContext(db, lesson, progress), progressOf(progress)) : null,
  };
}

/** Why a lesson that is written cannot be started yet: something a quick check found missing comes first. */
export const LESSON_WAITS_PREPARING =
  'Something from an earlier level is gone over before this lesson, and it is still being prepared. You can start this lesson once that is under way. If you would rather not wait, choose "Go on without it" on the course page.';
export const LESSON_WAITS_TO_TAKE = 'Something from an earlier level is gone over before this lesson. Start that first. If you would rather not, choose "Go on without it" on the course page.';

const GRADING_FAILED: Record<string, string> = {
  rate_limited: 'Your Claude plan\'s limit was reached, so this couldn\'t be graded yet. Your answer is saved. Try again once the limit resets.',
  budget: 'Today\'s limit on AI calls is used up, so this couldn\'t be graded yet. Your answer is saved.',
  cancelled: 'Grading was stopped. Your answer is saved.',
  failed: 'Grading didn\'t finish. Your answer is saved; try again.',
};

export function registerLessonPlayRoutes(app: Hono, s: Services, activeProfileId: (c: Context) => string | null): void {
  const { db } = s;
  /** The lesson in the URL, if its skill belongs to the profile this window is using. */
  const ownLesson = (c: Context): LessonRow | undefined => {
    const profileId = activeProfileId(c);
    const lesson = db.select().from(lessons).where(eq(lessons.id, c.req.param('lessonId') ?? '')).get();
    if (!profileId || !lesson) return undefined;
    return db.select({ id: skills.id }).from(skills).where(and(eq(skills.id, lesson.skillId), eq(skills.profileId, profileId))).get() ? lesson : undefined;
  };
  const notFound = (c: Context) => c.json({ error: 'No such lesson.' }, 404);
  const fresh = (id: string): LessonRow => db.select().from(lessons).where(eq(lessons.id, id)).get()!;

  app.get('/api/lessons/:lessonId', (c) => {
    const lesson = ownLesson(c);
    return lesson ? c.json(lessonPlay(db, lesson)) : notFound(c);
  });

  // Starting fixes the version the learner will take, and gets the next lesson written meanwhile.
  app.post('/api/lessons/:lessonId/start', (c) => {
    const lesson = ownLesson(c);
    if (!lesson) return notFound(c);
    const existing = db.select().from(lessonProgress).where(eq(lessonProgress.lessonId, lesson.id)).get();
    if (!existing) {
      if (lesson.status !== 'ready' || !lesson.currentVersionId) return c.json({ error: 'This lesson isn\'t ready yet.' }, 409);
      // Something from an earlier level is gone over first (a quick check found it missing). A lesson that was written
      // before that turned up is not started ahead of it. The learner can always go on without it, with one button.
      const hold = gapHold(db, lesson);
      if (hold) return c.json({ error: hold === 'preparing' ? LESSON_WAITS_PREPARING : LESSON_WAITS_TO_TAKE }, 409);
      const meta = stamp(s.now());
      const profileId = activeProfileId(c)!;
      db.transaction((tx) => {
        tx.insert(lessonProgress)
          .values({ ...meta, lessonId: lesson.id, skillId: lesson.skillId, profileId, contentVersionId: lesson.currentVersionId!, seed: meta.id, state: { steps: initialProgress().steps } })
          .run();
        tx.update(lessons).set({ status: 'started', updatedAt: meta.createdAt }).where(eq(lessons.id, lesson.id)).run();
      });
      const next = db
        .select()
        .from(lessons)
        .where(and(eq(lessons.levelId, lesson.levelId), gt(lessons.order, lesson.order)))
        .orderBy(asc(lessons.order))
        .get();
      if (next) enqueueLesson(s, next, profileId);
      // The last lesson of its level: the next level's first unit may start with a quick check, whose questions are written now.
      else checkAheadOfLevel(s, fresh(lesson.id), profileId);
      mapLevelAhead(s, lesson, profileId);
    }
    return c.json(lessonPlay(db, fresh(lesson.id)));
  });

  app.post('/api/lessons/:lessonId/act', async (c) => {
    // The body is read first; from here to the save nothing waits, so the state checked is the state changed.
    const parsed = z.object({ action: actionSchema }).safeParse(await c.req.json().catch(() => null));
    const lesson = ownLesson(c);
    if (!lesson) return notFound(c);
    if (!parsed.success) return c.json({ error: 'That action isn\'t valid.' }, 400);
    const row = db.select().from(lessonProgress).where(eq(lessonProgress.lessonId, lesson.id)).get();
    if (!row) return c.json({ error: 'Start the lesson first.' }, 409);

    const ctx = sessionContext(db, lesson, row);
    const result = act(ctx, progressOf(row), parsed.data.action, newId);
    if (!result.ok) return c.json({ error: result.error }, 409);
    const now = s.now();
    let finished = false;
    db.transaction((tx) => {
      const a = result.attempt;
      if (a) {
        tx.insert(attempts)
          .values({
            id: a.attemptId,
            createdAt: now,
            updatedAt: now,
            profileId: row.profileId,
            skillId: lesson.skillId,
            lessonId: lesson.id,
            contentVersionId: row.contentVersionId,
            itemId: a.itemId,
            nodeKey: a.nodeKey,
            context: a.context,
            response: a.response,
            variant: a.variant,
            hintsUsed: a.hintsUsed,
            told: a.told,
            confidence: a.confidence,
            result: a.result,
            submittedAt: now,
          })
          .run();
      }
      if (result.confidenceFor) {
        tx.update(attempts).set({ confidence: result.confidenceFor.confidence, updatedAt: now }).where(eq(attempts.id, result.confidenceFor.attemptId)).run();
      }
      saveProgress(tx as unknown as Db, row, result.progress, now);
      if (result.progress.completed) tx.update(lessons).set({ status: 'done', updatedAt: now }).where(eq(lessons.id, lesson.id)).run();
      finished = result.progress.completed && lesson.status !== 'done';
    });
    // An uploaded picture now belongs to the answer that names it.
    attachAnswerMedia(db, row.profileId, result.attempt, now);
    // A finished unit, or a concept that keeps slipping, is a reason to look at the plan (spec/09 §9.11).
    if (finished) maybeReplan(s, lesson);
    // A quick check for the next unit whose questions are not ready yet is not waited for: that unit is taught in full.
    if (finished) dropUnreadyChecks(s, lesson.skillId);

    if (result.grade) {
      const { stepId, attemptId, kind, code } = result.grade;
      // The exercise that was answered: the step's own, or the stand-in a sound-input question declared.
      const itemId = result.grade.itemId ?? stepId.split('.').pop();
      // Who grades it is decided in one place (`gradeAnswer.ts`), shared with a review card that asks an exercise again.
      const item = ctx.lesson.exercises.find((e) => e.id === itemId);
      const graded = await gradeExerciseAnswer(s, item, attemptId, kind, { code });
      if (graded.status === 'failed' && graded.reason === 'rate_limited') s.pauseForRateLimit(graded.resetsAt);
      // Other actions may have been saved while the grader ran, so the result is applied to the newest state.
      const latest = db.select().from(lessonProgress).where(eq(lessonProgress.id, row.id)).get();
      if (latest) {
        const before = progressOf(latest);
        let after: ProgressState;
        if (kind === 'practice') {
          after =
            graded.status === 'graded'
              ? applyPracticeGrade(before, stepId, attemptId, { grade: graded.judged.grade, score: graded.judged.score, feedbackLine: graded.feedbackLine })
              : dropPendingGrade(before, stepId, attemptId);
        } else if (graded.status === 'graded') {
          const rubric = item?.rubric ?? [];
          const verdict: VerifyResult = {
            grade: graded.judged.grade,
            feedbackLine: graded.feedbackLine,
            criteria: graded.judged.criteria.map((x) => ({ criterion: rubric.find((r) => r.id === x.criterion_id)?.criterion ?? x.criterion_id, status: x.status })),
            ungradableReason: graded.ungradableReason,
          };
          // Applied only while the step still holds the answer that was graded: a late grade for an earlier try is dropped.
          after = applyVerifyGrade(before, stepId, { receiptId: graded.receiptId ?? '', result: verdict }, attemptId);
        } else {
          after = applyVerifyGrade(before, stepId, { error: GRADING_FAILED[graded.reason] ?? GRADING_FAILED.failed! }, attemptId);
        }
        saveProgress(db, latest, after, s.now());
      }
    }
    return c.json(lessonPlay(db, fresh(lesson.id)));
  });
}
