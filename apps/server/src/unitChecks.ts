// The quick check at the start of a unit (spec/09 §9.4, stage B): the job that has its questions
// written and reviewed, and the routes its page talks to. The rules live in packages/core
// (`placement/pretest.ts`, `placement/pretestStore.ts`); this file stores each answer before it is
// graded, and never sends a key.
//
// The learner is never kept waiting for the questions:
//   - they are asked for ahead, when the learner starts the last lesson before the unit;
//   - if they cannot be written, or are not ready when the learner finishes that lesson, the check
//     is dropped and the unit is taught in full, exactly as it was planned;
//   - the check can be passed over at any time, also while its questions are still being written.
// While a check is waiting, the unit's lessons are not written: what they teach depends on it.
//
// One check is different: the one beside a course's first lesson (`standsBeside`). It asks only about
// earlier levels, so no lesson depends on it and none waits for it. It is not dropped when a lesson
// is finished; it ends when it is taken or skipped, when its questions cannot be written, or when the
// unit the course started in has been taken (`endStartChecks`).
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  applyUnitCheck,
  CHECK_HOLDS,
  closeUnitCheck,
  courseShape,
  getUnitCheck,
  gradeDeterministic,
  gradeNumeric,
  heldForGap,
  isAssumedId,
  isBelowStart,
  isOpenType,
  JobPaused,
  lessonsTaughtAfterAll,
  nextPretestStep,
  openUnitCheck,
  parseNumericAnswer,
  pretestItems,
  pretestItemsTask,
  pretestReviewTask,
  pretestSolveTask,
  pretestVersion,
  publicExercise,
  standsBeside,
  startCheckIsOver,
  responseSchema,
  storePretestItems,
  unitNames,
  UNSTARTED,
  type Exercise,
  type ExerciseResponse,
  type PlacementItem,
  type TaskContext,
  type UnitCheckDto,
  type UnitCheckLineDto,
  type UnitCheckRow,
} from '@pace/core';
import { and, attempts, eq, generationJobs, inArray, lessons, newId, nodes, reviewCards, skills, unitChecks, type Db, type UnitCheckAnswerJson, type UnitCheckOutcomeJson } from '@pace/db';
import { gradeExerciseAnswer, type DecidedByCode } from './gradeAnswer';
import { dropStrandedGaps, gapsOfCheck, goOnWithout, hasOpenGap, inPlaceOfCheck, mapForGaps, ownGap } from './levelGaps';
import type { Services } from './services';
import { ACTIVE_JOB, enqueueLesson, runJobTask } from './skills';
import { lineOf, titlesOf } from './unitCheckLines';

type SkillRow = typeof skills.$inferSelect;
type Jobs = Pick<Services, 'db' | 'jobs'>;
/** What ending a check needs: the app's own clock as well. */
type Ending = Pick<Services, 'db' | 'jobs' | 'now'>;

/** Skills in these states take no part in today's plan. */
const INACTIVE = ['paused', 'retired', 'declined'];
const GRADING_FAILED: Record<string, string> = {
  rate_limited: 'Your Claude plan\'s limit was reached, so this couldn\'t be checked yet. Your answer is saved. Try again once the limit resets.',
  budget: 'Today\'s limit on AI calls is used up, so this couldn\'t be checked yet. Your answer is saved.',
  cancelled: 'Checking was stopped. Your answer is saved.',
  failed: 'Checking didn\'t finish. Your answer is saved; try again.',
};

/** How one answered question counts: anything but an answer nobody could read. */
const counts = (a: UnitCheckAnswerJson): boolean => a.outcome !== 'ungradable';
/**
 * True when a check that is left must still be ended on its answers, not passed over: an answer counts, or one of
 * them is about an earlier level. Such a statement is asked once in a course, also when its answer could not be
 * read, so the answer has to be written down (`recordAssumedAnswers`) and not dropped with the check.
 */
const hasAnswersToKeep = (check: Pick<UnitCheckRow, 'answers'>): boolean => check.answers.some((a) => counts(a) || isAssumedId(a.nodeKey));

/**
 * The answers being checked right now, in this run of the app, by the id of the stored answer. One that is stored as
 * waiting and is not here was cut short (the app was closed in the middle of it), or its check failed.
 */
const checking = new Set<string>();
/** True while a check's last answer is really being checked: that call ends by itself, and the answer is waited for. */
const answerInFlight = (check: Pick<UnitCheckRow, 'pending'>): boolean => !!check.pending && !check.pending.error && checking.has(check.pending.attemptId);

const checkJobs = (db: Db, checkId: string) => db.select().from(generationJobs).where(and(eq(generationJobs.refKind, 'unit_check'), eq(generationJobs.refId, checkId))).all();

/** Stops whatever is still writing a check's questions. */
function cancelCheckJobs(s: Jobs, checkId: string): void {
  for (const job of checkJobs(s.db, checkId)) if (ACTIVE_JOB.includes(job.status)) s.jobs.cancel(job.id);
}

/** Has the lesson the learner reaches next written. A lesson whose own unit has a check waiting stays unwritten. */
export function writeNextLesson(s: Jobs, skillId: string, profileId: string): void {
  const waiting = courseShape(s.db, skillId).lessons.filter((l) => (UNSTARTED as readonly string[]).includes(l.status));
  const next = waiting[0] ? s.db.select().from(lessons).where(eq(lessons.id, waiting[0].id)).get() : undefined;
  if (next) enqueueLesson(s, next, profileId);
}

/** Gives up on a check whose questions are not there: the unit is taught in full, as planned. */
function giveUp(s: Jobs, check: Pick<UnitCheckRow, 'id' | 'skillId' | 'profileId'>, ownJob = false): void {
  const closed = s.db.transaction((tx) => closeUnitCheck(tx, check.id, 'not_ready', Date.now()));
  if (!closed) return;
  // The job that writes the questions ends by itself when it is the one giving up; its own outcome stays on record.
  if (!ownJob) cancelCheckJobs(s, check.id);
  writeNextLesson(s, check.skillId, check.profileId);
}

/**
 * The learner has finished a lesson. A check whose questions are still being written is not waited
 * for: unless another lesson of the course is still under way, it is dropped and its unit is taught
 * in full.
 */
export function dropUnreadyChecks(s: Ending, skillId: string): void {
  endStartChecks(s, skillId);
  // The check beside a course's first lesson holds nothing, so nobody is waiting for its questions: it is not dropped here.
  const preparing = s.db.select().from(unitChecks).where(and(eq(unitChecks.skillId, skillId), eq(unitChecks.status, 'preparing'))).all().filter((check) => !standsBeside(s.db, check));
  if (preparing.length === 0) return;
  if (s.db.select({ id: lessons.id }).from(lessons).where(and(eq(lessons.skillId, skillId), eq(lessons.status, 'started'))).get()) return;
  for (const check of preparing) giveUp(s, check);
}

/**
 * A check left `preparing` with nothing writing its questions (the work failed or was stopped in a
 * way its own job could not tidy up) would hold its unit for ever. It is dropped the next time
 * anyone looks.
 */
export function dropStrandedChecks(s: Ending, profileId: string): void {
  for (const check of s.db.select().from(unitChecks).where(and(eq(unitChecks.profileId, profileId), eq(unitChecks.status, 'preparing'))).all()) {
    if (!checkJobs(s.db, check.id).some((job) => ACTIVE_JOB.includes(job.status))) giveUp(s, check);
  }
  const open = s.db.select({ skillId: unitChecks.skillId }).from(unitChecks).where(and(eq(unitChecks.profileId, profileId), inArray(unitChecks.status, [...CHECK_HOLDS]))).all();
  for (const skillId of new Set(open.map((c) => c.skillId))) endStartChecks(s, skillId);
}

/**
 * Ends a check and acts on its answers: the unit's lessons are grouped again, an earlier level is
 * mapped for anything found missing there, and the lesson the learner reaches next is written.
 */
function finishCheck(s: Ending, check: UnitCheckRow, stoppedEarly: boolean): void {
  const applied = s.db.transaction((tx) => applyUnitCheck(tx, check.id, s.now(), stoppedEarly));
  const stale = [...applied.changedLessonIds, ...applied.removedLessonIds];
  if (stale.length > 0) {
    const jobs = s.db.select().from(generationJobs).where(and(eq(generationJobs.refKind, 'lesson'), inArray(generationJobs.refId, stale))).all();
    for (const job of jobs) if (ACTIVE_JOB.includes(job.status)) s.jobs.cancel(job.id);
  }
  cancelCheckJobs(s, check.id);
  // Something from an earlier level was missed: that level is mapped, unless it is mapped already. What comes after waits for it.
  if (applied.gaps.length > 0) mapForGaps(s, check.skillId, check.profileId);
  writeNextLesson(s, check.skillId, check.profileId);
}

/**
 * The check beside a course's first lessons, once the unit the course started in has been taken.
 * It has nothing left to stand beside, so it is not kept on offer for ever: one that was never begun
 * is closed, and what it would have asked is free to be asked before a later unit; one that was
 * begun ends on what was answered. An answer that is being checked right now is left to come back,
 * and the check is looked at again when it has (`grade`).
 */
export function endStartChecks(s: Ending, skillId: string): void {
  for (const check of s.db.select().from(unitChecks).where(and(eq(unitChecks.skillId, skillId), inArray(unitChecks.status, [...CHECK_HOLDS]))).all()) {
    // An answer whose check failed, or was cut short, is not waited for: nothing would ever finish it, and the check
    // would stay on offer for ever. It is the same line the "leave" route draws.
    if (answerInFlight(check) || !startCheckIsOver(s.db, check)) continue;
    if (check.status === 'ready' && hasAnswersToKeep(check)) finishCheck(s, check, true);
    else if (s.db.transaction((tx) => closeUnitCheck(tx, check.id, 'not_ready', s.now()))) cancelCheckJobs(s, check.id);
  }
}

/** After a missed review overturned a check's answer: the lesson that teaches the concept after all gets written. */
export function writeTaughtAfterAll(s: Jobs, skillId: string, profileId: string): void {
  for (const lesson of lessonsTaughtAfterAll(s.db, skillId)) enqueueLesson(s, lesson, profileId);
}

export function registerUnitCheckJobs(s: Pick<Services, 'db' | 'jobs' | 'tasks' | 'pauseForRateLimit'>): void {
  const { db } = s;
  // One call writes the questions, a second answers them blind, a third reviews what is left. Each step is
  // read back from the database, so a restart picks up where it stopped.
  s.jobs.register('placement.pretest', async (ctx) => {
    const checkId = ctx.job.refId;
    const current = () => db.select().from(unitChecks).where(eq(unitChecks.id, checkId)).get();
    const on = (kind: string, id: string): TaskContext => ({ profileId: ctx.job.profileId, ref: { kind, id } });
    try {
      for (let pass = 0; pass < 6; pass++) {
        const check = current();
        // Dropped, passed over, or gone with its skill while the questions were being written.
        if (!check || check.status !== 'preparing') return;
        const next = nextPretestStep(db, checkId);
        if (next.step === 'write') {
          ctx.setStage(standsBeside(db, check) ? 'Writing a few questions on what your starting level builds on' : 'Writing a few questions for the next unit', 15);
          const out = await runJobTask(s, ctx, pretestItemsTask, on('unit_check', checkId), `${ctx.job.id}:items`);
          db.transaction((tx) => {
            const now = getUnitCheck(tx, checkId);
            if (now.status === 'preparing' && !pretestVersion(tx, checkId)) storePretestItems(tx, now, out.items as PlacementItem[], Date.now(), newId);
          });
        } else if (next.step === 'solve') {
          ctx.setStage('Answering each question without its key', 50);
          await runJobTask(s, ctx, pretestSolveTask, on('content', next.versionId), `${ctx.job.id}:solve:${next.versionId}`);
        } else if (next.step === 'review') {
          ctx.setStage('Reviewing the questions independently', 80);
          await runJobTask(s, ctx, pretestReviewTask, on('content', next.versionId), `${ctx.job.id}:review:${next.versionId}`);
        } else {
          const opened = next.usable && db.transaction((tx) => openUnitCheck(tx, checkId, Date.now()));
          if (!opened) giveUp(s, check, true);
          return;
        }
      }
      const check = current();
      if (check) giveUp(s, check, true);
    } catch (e) {
      // Waiting for a limit: the job carries on by itself, and the check is dropped if the learner gets to the unit first.
      if (e instanceof JobPaused) throw e;
      const check = current();
      if (check) giveUp(s, check, true);
      throw e;
    }
  });
}

/** The question a check asks next: its first concept, in order, that has no answer yet and is still to be taught. */
function nextQuestion(db: Db, check: UnitCheckRow): { item: PlacementItem; versionId: string } | null {
  if (check.status !== 'ready') return null;
  const published = pretestItems(db, check.id);
  if (!published) return null;
  const answered = new Set(check.answers.map((a) => a.nodeKey));
  const live = new Set(db.select({ key: nodes.nodeKey, state: nodes.state }).from(nodes).where(eq(nodes.skillId, check.skillId)).all().filter((n) => n.state !== 'retired').map((n) => n.key));
  for (const key of check.targets) {
    // The question on screen stays the one being asked until its answer is in.
    // A statement about an earlier level is no concept, so it cannot have left the course.
    if (check.pending?.nodeKey === key || (!answered.has(key) && (live.has(key) || isAssumedId(key)))) {
      const item = published.body.items.find((i) => i.target_id === key);
      if (item) return { item, versionId: published.versionId };
    }
  }
  return null;
}

/** The checks that are waiting to be taken, across a profile's courses, for Today. */
export function unitChecksToday(s: Ending, profileId: string): UnitCheckLineDto[] {
  dropStrandedChecks(s, profileId);
  dropStrandedGaps(s, profileId);
  const owned = s.db.select().from(skills).where(eq(skills.profileId, profileId)).all().filter((skill) => !INACTIVE.includes(skill.status));
  return owned.flatMap((skill) =>
    s.db
      .select()
      .from(unitChecks)
      .where(and(eq(unitChecks.skillId, skill.id), inArray(unitChecks.status, ['ready', 'done'])))
      .all()
      // A check that was taken is mentioned only while something it found missing from an earlier level is still ahead of the learner.
      .filter((check) => check.status === 'ready' || (!!check.result?.below?.gaps.length && hasOpenGap(s.db, check.id)))
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((check) => lineOf(s.db, check, skill)),
  );
}

/** Everything the check's page may show now. Built field by field: no key or rubric is part of it. */
export function unitCheckView(db: Db, check: UnitCheckRow, now: number): UnitCheckDto {
  const skill = db.select().from(skills).where(eq(skills.id, check.skillId)).get();
  const names = unitNames(db, check.unitId);
  const asked = nextQuestion(db, check);
  const dto: UnitCheckDto = {
    id: check.id,
    skillId: check.skillId,
    skillTitle: skill?.title ?? '',
    unitTitle: names.unitTitle,
    status: check.status,
    questions: check.targets.length,
    answered: check.answers.length,
    asksBelow: check.targets.some(isAssumedId),
    atStart: standsBeside(db, check),
    question: asked ? { number: check.answers.length + 1, exercise: publicExercise(asked.item.exercise, check.id) } : null,
    awaitingGrade: !!check.pending,
    pendingError: check.pending?.error ?? null,
    result: null,
    nextLesson: null,
    now,
  };
  if (check.status === 'done' && check.result) {
    const titles = titlesOf(db, check.skillId);
    const unitLessons = db.select().from(lessons).where(eq(lessons.unitId, check.unitId)).all().sort((a, b) => a.order - b.order);
    const rows = db.select().from(nodes).where(eq(nodes.skillId, check.skillId)).all();
    const cards = db.select().from(reviewCards).where(eq(reviewCards.skillId, check.skillId)).all();
    dto.result = {
      brief: check.result.known.map((key) => {
        // The first lesson of the unit that teaches something built on this concept opens with a reminder of it.
        const builtOn = unitLessons.find((l) => l.nodeKeys.some((k) => rows.find((n) => n.nodeKey === k)?.edges.requires.includes(key)));
        return {
          key,
          title: titles.get(key) ?? key,
          reviewDueAt: cards.find((c) => c.nodeKey === key)?.dueAt ?? null,
          recapIn: builtOn ? (builtOn.title ?? builtOn.nodeKeys.map((k) => titles.get(k) ?? k).join(' · ')) : null,
        };
      }),
      full: check.result.teach.map((key) => ({ key, title: titles.get(key) ?? key })),
      stoppedEarly: check.result.stoppedEarly,
      below: check.result.below ? { inPlace: inPlaceOfCheck(db, check.id), gaps: gapsOfCheck(db, check.id) } : null,
    };
  }
  if (!CHECK_HOLDS.includes(check.status)) {
    const rows = courseShape(db, check.skillId).lessons;
    const first = rows.find((l) => (UNSTARTED as readonly string[]).includes(l.status) || l.status === 'started');
    // A lesson that goes over a gap sorts before the lesson the learner is in the middle of: that one is still what comes next for them.
    const waiting = first && isBelowStart(db, check.skillId, first.levelId) ? (rows.find((l) => l.status === 'started') ?? first) : first;
    // A lesson that waits for something from an earlier level is not "being written": the page says what it waits for.
    if (waiting && !((UNSTARTED as readonly string[]).includes(waiting.status) && heldForGap(db, waiting))) {
      const titles = titlesOf(db, check.skillId);
      dto.nextLesson = { id: waiting.id, status: waiting.status, title: waiting.title ?? waiting.nodeKeys.map((k) => titles.get(k) ?? k).join(' · ') };
    }
  }
  return dto;
}

export function registerUnitCheckRoutes(app: Hono, s: Services, activeProfileId: (c: Context) => string | null): void {
  const { db } = s;
  /** The check in the URL, if it belongs to the profile this window is using. */
  const own = (c: Context): { check: UnitCheckRow; skill: SkillRow } | undefined => {
    const profileId = activeProfileId(c);
    const check = db.select().from(unitChecks).where(eq(unitChecks.id, c.req.param('id') ?? '')).get();
    const skill = check ? db.select().from(skills).where(eq(skills.id, check.skillId)).get() : undefined;
    return profileId && check && skill && skill.profileId === profileId && check.profileId === profileId ? { check, skill } : undefined;
  };
  const notFound = (c: Context) => c.json({ error: 'There is no such check.' }, 404);
  const wrongStep = (c: Context, what: string) => c.json({ error: `${what} isn't possible at this point.` }, 409);
  const view = (c: Context, checkId: string) => c.json(unitCheckView(db, getUnitCheck(db, checkId), s.now()));

  /** Ends the check and acts on its answers: the unit's lessons are grouped again, and the next one is written. */
  const finish = (check: UnitCheckRow, stoppedEarly: boolean): void => finishCheck(s, check, stoppedEarly);

  /** Grades the stored answer, records what it means, and ends the check when nothing is left to ask. */
  const grade = async (checkId: string): Promise<void> => {
    const waiting = getUnitCheck(db, checkId).pending?.attemptId;
    if (!waiting || checking.has(waiting)) return;
    checking.add(waiting);
    try {
      await gradeStored(checkId);
    } finally {
      checking.delete(waiting);
    }
    // The unit a course started in may have been finished while this answer was being checked.
    const after = db.select().from(unitChecks).where(eq(unitChecks.id, checkId)).get();
    if (after) endStartChecks(s, after.skillId);
  };
  const gradeStored = async (checkId: string): Promise<void> => {
    const check = getUnitCheck(db, checkId);
    const pending = check.pending;
    if (!pending || check.status !== 'ready') return;
    const item = pretestItems(db, check.id)?.body.items.find((i) => i.exercise.id === pending.itemId);
    const attempt = db.select().from(attempts).where(eq(attempts.id, pending.attemptId)).get();
    if (!item || !attempt) {
      db.update(unitChecks).set({ pending: null, updatedAt: s.now() }).where(eq(unitChecks.id, check.id)).run();
      return;
    }
    const e: Exercise = item.exercise;
    // A question with a fixed key is decided by code; an answer in the learner's own words by the blind grader
    // (a blank one, and "I don't know", by code). The same rule the walk uses.
    const code: DecidedByCode | null = !isOpenType(e.type) ? { correct: !pending.idk && gradeDeterministic(e, attempt.response as ExerciseResponse).correct, line: '' } : null;
    const graded = await gradeExerciseAnswer(s, e, attempt.id, 'pretest', { code });
    if (graded.status === 'failed') {
      if (graded.reason === 'rate_limited') s.pauseForRateLimit(graded.resetsAt);
      db.update(unitChecks)
        .set({ pending: { ...pending, error: GRADING_FAILED[graded.reason] ?? GRADING_FAILED.failed! }, updatedAt: s.now() })
        .where(and(eq(unitChecks.id, check.id), eq(unitChecks.status, 'ready')))
        .run();
      return;
    }
    // "I don't know" is never treated as a guess; part-right is not yet "already knows this".
    const outcome: UnitCheckOutcomeJson = pending.idk ? 'idk' : graded.judged.grade === 'recalled' ? 'known' : graded.judged.grade === 'ungradable' ? 'ungradable' : 'missed';
    // The newest row is read again: the grader may have taken a while, and the learner may have left meanwhile.
    const latest = getUnitCheck(db, check.id);
    if (latest.status !== 'ready' || latest.pending?.attemptId !== pending.attemptId) return;
    const answers: UnitCheckAnswerJson[] = [...latest.answers, { nodeKey: pending.nodeKey, itemId: pending.itemId, attemptId: pending.attemptId, receiptId: graded.receiptId ?? null, outcome }];
    db.update(unitChecks).set({ answers, pending: null, updatedAt: s.now() }).where(eq(unitChecks.id, check.id)).run();
    const after = getUnitCheck(db, check.id);
    if (!nextQuestion(db, after)) finish(after, false);
  };

  app.get('/api/unit-checks/:id', (c) => {
    const found = own(c);
    if (!found) return notFound(c);
    // A check left with nothing writing its questions is dropped here, so its page never waits for ever.
    if (found.check.status === 'preparing' && !checkJobs(db, found.check.id).some((job) => ACTIVE_JOB.includes(job.status))) giveUp(s, found.check);
    // Nothing left to ask (every concept still open was skipped by proof meanwhile): the check ends on what was answered.
    else if (found.check.status === 'ready' && !found.check.pending && !nextQuestion(db, found.check)) finish(found.check, found.check.answers.length < found.check.targets.length && found.check.answers.length > 0);
    return view(c, found.check.id);
  });

  app.post('/api/unit-checks/:id/answer', async (c) => {
    // The body is read first; from here to the save nothing waits, so the state checked is the state changed.
    const parsed = z.object({ itemId: z.string().max(40), response: responseSchema.optional(), idk: z.boolean().optional() }).safeParse(await c.req.json().catch(() => null));
    const found = own(c);
    if (!found) return notFound(c);
    if (!parsed.success || (!parsed.data.idk && !parsed.data.response)) return c.json({ error: 'That answer isn\'t valid.' }, 400);
    const { check, skill } = found;
    if (check.status !== 'ready') return wrongStep(c, 'Answering');
    if (check.pending) return c.json({ error: 'Your last answer is still being checked.' }, 409);
    const asked = nextQuestion(db, check);
    if (!asked) return wrongStep(c, 'Answering');
    const e: Exercise = asked.item.exercise;
    // The answer must be for the question on screen: a repeated or late submission is refused, not re-aimed.
    if (parsed.data.itemId !== e.id) return c.json({ error: 'That question has already been answered. Here is the next one.' }, 409);
    const idk = parsed.data.idk === true;
    const blank: ExerciseResponse =
      e.type === 'mcq' || e.type === 'multi_select'
        ? { type: e.type, option_ids: [] }
        : e.type === 'cloze'
          ? { type: 'cloze', blanks: [] }
          : e.type === 'ordering'
            ? { type: 'ordering', order: [] }
            : e.type === 'matching'
              ? { type: 'matching', pairs: [] }
              : e.type === 'worked_problem'
                ? { type: 'worked_problem', text: '', final: '' }
                : ({ type: e.type, text: '' } as ExerciseResponse);
    const response = idk ? blank : parsed.data.response!;
    if (response.type !== e.type) return c.json({ error: 'That answer does not fit this question.' }, 400);
    // A numeric key is checked by code, and the grader is told the result rather than left to do sums.
    const key = e.type === 'worked_problem' ? parseNumericAnswer(e.answer.final_answer_md) : null;
    const numeric = response.type === 'worked_problem' && key !== null && !idk ? { ...gradeNumeric(response.final ?? '', key), key } : null;
    const now = s.now();
    const attemptId = newId();
    db.transaction((tx) => {
      // The answer is stored before anything is graded.
      tx.insert(attempts)
        .values({
          id: attemptId,
          createdAt: now,
          updatedAt: now,
          profileId: skill.profileId,
          skillId: skill.id,
          lessonId: null,
          contentVersionId: asked.versionId,
          itemId: e.id,
          nodeKey: asked.item.target_id,
          context: 'placement',
          response,
          result: numeric ? { numeric } : null,
          submittedAt: now,
        })
        .run();
      tx.update(unitChecks).set({ pending: { nodeKey: asked.item.target_id, itemId: e.id, attemptId, idk, error: null }, updatedAt: now }).where(eq(unitChecks.id, check.id)).run();
    });
    await grade(check.id);
    return view(c, check.id);
  });

  // The last answer is stored but could not be checked: check it again.
  app.post('/api/unit-checks/:id/regrade', async (c) => {
    const found = own(c);
    if (!found) return notFound(c);
    if (found.check.status !== 'ready' || !found.check.pending) return wrongStep(c, 'Checking again');
    db.update(unitChecks).set({ pending: { ...found.check.pending, error: null }, updatedAt: s.now() }).where(eq(unitChecks.id, found.check.id)).run();
    await grade(found.check.id);
    return view(c, found.check.id);
  });

  // The learner would rather go on with the unit than wait for what a check found missing from an earlier level.
  app.post('/api/unit-checks/:id/gaps/:gapId/skip', (c) => {
    const found = own(c);
    const gap = found ? ownGap(db, found.check.id, c.req.param('gapId') ?? '', found.skill.profileId) : undefined;
    if (!found || !gap) return notFound(c);
    if (!goOnWithout(s, gap)) return wrongStep(c, 'Going on without it');
    return view(c, found.check.id);
  });

  // Leaving is always allowed. Before any answer the check is passed over and the unit is taught as planned;
  // after one, the check ends on what was answered, and what was not asked is taught as planned.
  app.post('/api/unit-checks/:id/leave', (c) => {
    const found = own(c);
    if (!found) return notFound(c);
    const { check } = found;
    if (!CHECK_HOLDS.includes(check.status)) return wrongStep(c, 'Leaving the check');
    // An answer that is being checked right now is waited for: its call ends by itself, with a grade or an error. One
    // whose check failed is not waited for, and neither is one whose checking was cut short (the app was closed in the
    // middle of it): nothing will ever finish that, and the check can always be left.
    if (answerInFlight(check)) return c.json({ error: 'Your last answer is still being checked.' }, 409);
    // An unreadable answer about an earlier level is kept too: that statement was asked, and is not asked a second time.
    if (check.status === 'ready' && hasAnswersToKeep(check)) {
      finish(check, true);
    } else {
      const closed = db.transaction((tx) => closeUnitCheck(tx, check.id, 'passed_over', s.now()));
      if (closed) {
        cancelCheckJobs(s, check.id);
        writeNextLesson(s, check.skillId, check.profileId);
      }
    }
    return view(c, check.id);
  });
}
