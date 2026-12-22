// Placement (spec/09 §9.4): the can-do checklist, the walk over the course outline, and the
// result. The rules of the walk live in packages/core (`placement/walk.ts`); this file writes the
// questions in the background, stores each answer before it is graded, and never sends a key.
//
// A cell whose strand is about doing something (saying, singing, playing, finding a place on a
// picture, writing a character by hand) can hold two questions: one answered by doing it, and the typed one that stands in for
// it. The doing question is asked first. If nothing could be measured from the answer (no sensor,
// a skip, noise), that is no evidence either way: the cell stays open and the typed question is
// asked in its place. Who grades an answer is decided in `gradeAnswer.ts`, as for a lesson.
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  blankDoingResponse,
  calibrationDirection,
  canDoStatements,
  doingOf,
  getPlacement,
  gradeDeterministic,
  gradeNumeric,
  isAudioExercise,
  isMediaResponse,
  isOpenType,
  isStrokeExercise,
  isStrokeResponse,
  JobCancelled,
  JobPaused,
  lessonResponseSchema,
  levelsToMap,
  mediaResponseProblem,
  nextCell,
  offerOf,
  outlineCells,
  parseNumericAnswer,
  PER_STRAND_CAP,
  placementExercise,
  placementItems,
  placementItemsTask,
  placementOfferFor,
  placementOutline,
  placementSolveTask,
  placementSoundTypes,
  placementSummaryTask,
  placementTargetsWritten,
  publicExercise,
  startingGuess,
  storePlacementItems,
  strokeDataForExercises,
  strokeModeRefusal,
  walkResult,
  type DoingExercise,
  type Exercise,
  type ExerciseResponse,
  type LessonResponse,
  type PlacementDto,
  type PlacementCell,
  type PlacementItem,
  type PlacementOffer,
  type PlacementRow,
  type PublishedPlacementItem,
  type WalkSetup,
} from '@pace/core';
import {
  and,
  attempts,
  contentVersions,
  courseMaps,
  eq,
  newId,
  placementSessions,
  receipts,
  skills,
  sql,
  type CourseOutlineJson,
  type Db,
  type PlacementAnswerJson,
  type PlacementOutcomeJson,
  type PlacementResultJson,
} from '@pace/db';
import { toJob } from './dto';
import { gradeExerciseAnswer, type DecidedByCode } from './gradeAnswer';
import type { Services } from './services';
import { ACTIVE_JOB, CALLS_PER_TASK, latestSkillJob, runJobTask, skillDetail } from './skills';

type SkillRow = typeof skills.$inferSelect;

/** Questions are written a few cells at a time, so no single reply gets too large. */
const CELLS_PER_CALL = 8;
const GRADING_FAILED: Record<string, string> = {
  rate_limited: 'Your Claude plan\'s limit was reached, so this couldn\'t be checked yet. Your answer is saved. Try again once the limit resets.',
  budget: 'Today\'s limit on AI calls is used up, so this couldn\'t be checked yet. Your answer is saved.',
  cancelled: 'Checking was stopped. Your answer is saved.',
  failed: 'Checking didn\'t finish. Your answer is saved; try again.',
};

export function placementOf(db: Db, skillId: string): PlacementRow | undefined {
  return db.select().from(placementSessions).where(eq(placementSessions.skillId, skillId)).get();
}

function setupOf(db: Db, session: PlacementRow, outline: CourseOutlineJson): WalkSetup {
  return {
    levels: outline.levels.map((l) => l.id),
    strands: outline.strands.map((s) => s.id),
    guess: session.guess,
    available: placementItems(db, session).map((i) => i.target_id),
  };
}

/**
 * The cells the walk can reach from the guess, nearest first: the guessed level's own cells, the
 * levels either side, and the first and last levels, which the walk jumps to once a learner has
 * shown (or missed) everything nearer.
 */
function cellsInReach(outline: CourseOutlineJson, guess: number): PlacementCell[] {
  return outlineCells(outline)
    .filter((c) => Math.abs(c.levelIndex - guess) < PER_STRAND_CAP || c.levelIndex === 0 || c.levelIndex === outline.levels.length - 1)
    .sort((a, b) => Math.abs(a.levelIndex - guess) - Math.abs(b.levelIndex - guess) || a.levelIndex - b.levelIndex);
}

/** The batches the questions are written in: the guessed level first, so the walk can begin early. */
function batchesFor(outline: CourseOutlineJson, guess: number): string[][] {
  const cells = cellsInReach(outline, guess);
  const first = cells.filter((c) => c.levelIndex === Math.max(0, Math.min(outline.levels.length - 1, guess))).map((c) => c.cellId);
  const rest = cells.map((c) => c.cellId).filter((id) => !first.includes(id));
  const batches = first.length ? [first] : [];
  for (let i = 0; i < rest.length; i += CELLS_PER_CALL) batches.push(rest.slice(i, i + CELLS_PER_CALL));
  return batches;
}

/**
 * Where the walk stands: the next cell to ask, whether it is only waiting for questions that are
 * still being written, or whether nothing is left to ask.
 */
function walkState(db: Db, session: PlacementRow, outline: CourseOutlineJson): { next: ReturnType<typeof nextCell>; waiting: boolean } {
  const setup = setupOf(db, session, outline);
  const answers = walkAnswers(session);
  const next = nextCell(setup, answers);
  if (next) return { next, waiting: false };
  const job = latestSkillJob(db, session.skillId);
  const writing = !!job && job.kind === 'placement.prepare' && ACTIVE_JOB.includes(job.status);
  if (!writing) return { next: null, waiting: false };
  // Would there be something to ask once the questions still on their way arrive? A cell may
  // still come when its batch is not written yet, or is written and awaiting its key check.
  const written = new Set(placementTargetsWritten(db, session));
  const unsolved = db.select({ id: contentVersions.id }).from(contentVersions).where(and(eq(contentVersions.ownerId, session.id), eq(contentVersions.status, 'checked'))).all().length > 0;
  const mayCome = cellsInReach(outline, session.guess)
    .map((c) => c.cellId)
    .filter((id) => !setup.available.includes(id) && (!written.has(id) || unsolved));
  const hoped = nextCell({ ...setup, available: [...setup.available, ...mayCome] }, answers);
  return { next: null, waiting: hoped !== null };
}

const walkAnswers = (session: PlacementRow) => session.answers.map((a) => ({ cellId: a.cellId, outcome: a.outcome }));

/** The answers that count: every one but those nothing could be measured from. */
const counted = (session: PlacementRow) => session.answers.filter((a) => a.outcome !== 'unmeasured');

/** The answer to this cell's doing question that could not be measured, if there was one. */
const unmeasuredFor = (session: PlacementRow, cellId: string) => session.answers.find((a) => a.cellId === cellId && a.outcome === 'unmeasured');

/**
 * Which of an item's questions is on screen. The doing question comes first. Once an answer to it
 * could not be measured, the typed question stands in for it: one try by doing, then in writing.
 */
function askedExercise(session: PlacementRow, item: PlacementItem): Exercise | DoingExercise {
  const doing = doingOf(item);
  return doing && !unmeasuredFor(session, item.target_id) ? doing : item.exercise;
}

/**
 * The cell to put in front of the learner. Once a question has been shown it stays the one being
 * asked, even if a batch that arrives later would have changed the order: an answer must always
 * be marked against the question the learner was looking at.
 */
function offer(db: Db, session: PlacementRow, outline: CourseOutlineJson): { cellId: string | null; waiting: boolean } {
  if (session.pending) return { cellId: session.pending.cellId, waiting: false };
  // A cell whose doing question could not be measured is not answered yet: its typed question is still to come.
  const answered = new Set(counted(session).map((a) => a.cellId));
  const askable = new Set(placementItems(db, session).map((i) => i.target_id));
  if (session.offeredCell && !answered.has(session.offeredCell) && askable.has(session.offeredCell)) return { cellId: session.offeredCell, waiting: false };
  const state = walkState(db, session, outline);
  const cellId = state.next?.cellId ?? null;
  if (cellId !== session.offeredCell) db.update(placementSessions).set({ offeredCell: cellId }).where(eq(placementSessions.id, session.id)).run();
  return { cellId, waiting: state.waiting };
}

/** Everything the placement screen may show now. Built field by field: no key or rubric is part of it. */
export function placementView(db: Db, session: PlacementRow): PlacementDto {
  const outline = placementOutline(db, session);
  const levelName = (key: string | null) => outline.levels.find((l) => l.id === key)?.name ?? null;
  const strandLabel = (id: string) => outline.strands.find((s) => s.id === id)?.label ?? id;
  const job = latestSkillJob(db, session.skillId);
  const suggested = outline.levels.find((l) => l.id === outline.start_level_id) ?? outline.levels[0]!;
  const dto: PlacementDto = {
    status: session.status,
    checklist: canDoStatements(outline),
    ratings: session.ratings,
    job: job && job.kind.startsWith('placement.') ? toJob(job) : null,
    suggestedStart: { key: suggested.id, name: suggested.name },
    question: null,
    pendingError: session.pending?.error ?? null,
    awaitingGrade: !!session.pending,
    waitingForQuestions: false,
    asked: counted(session).length,
    // Only while the checklist is up: that is where setting sound up is offered, once, before any question is written.
    soundTypes: session.status === 'checklist' ? placementSoundTypes(db, session.skillId) : [],
    result: null,
    summary: null,
  };
  if (session.status === 'walking') {
    const offered = offer(db, session, outline);
    dto.waitingForQuestions = offered.waiting;
    const item = offered.cellId ? placementItems(db, session).find((i) => i.target_id === offered.cellId) : undefined;
    const info = offered.cellId ? outlineCells(outline).find((c) => c.cellId === offered.cellId) : undefined;
    if (item && info) {
      const asked = askedExercise(session, item);
      const doing = doingOf(item);
      const unmeasured = doing && asked.id !== doing.id ? unmeasuredFor(session, item.target_id) : undefined;
      // Why the typed question is here in place of the one asked by doing. It says what could not be measured, never how an answer did.
      const reason = unmeasured?.receiptId ? db.select({ reason: receipts.ungradableReason }).from(receipts).where(eq(receipts.id, unmeasured.receiptId)).get()?.reason : null;
      dto.question = {
        number: counted(session).length + 1,
        levelName: info.levelName,
        strandLabel: info.strandLabel,
        // A character to write is a check from memory: nothing of it is sent, only whether this computer can check it.
        // The strokes to choose from are never sent in placement: the typed question is the other way through.
        exercise: publicExercise(asked, session.id, undefined, undefined, isStrokeExercise(asked) ? { data: strokeDataForExercises([asked]), check: 'memory', choosing: false } : undefined),
        standsInFor: doing && unmeasured ? { form: isAudioExercise(doing) ? 'sound' : isStrokeExercise(doing) ? 'writing' : 'picture', reason: reason ?? null } : null,
      };
    }
  }
  const result = session.result as PlacementResultJson | null;
  if (result) {
    const index = outline.levels.findIndex((l) => l.id === result.startLevelKey);
    const lower = index > 0 ? outline.levels[index - 1] : undefined;
    const first = outline.levels[0]!;
    dto.result = {
      startLevelKey: result.startLevelKey,
      startLevelName: levelName(result.startLevelKey) ?? result.startLevelKey,
      provisional: result.provisional,
      stoppedEarly: result.stoppedEarly,
      lowerLevel: lower ? { key: lower.id, name: lower.name } : null,
      firstLevel: { key: first.id, name: first.name },
      strands: result.strands.map((s) => ({ strand: s.strand, label: strandLabel(s.strand), status: s.status, levelName: levelName(s.levelKey), provisional: s.provisional })),
    };
  }
  if (session.summary) {
    dto.summary = {
      message_md: session.summary.learner_message_md,
      strandNotes: session.summary.strand_notes.map((n) => ({ label: strandLabel(n.strand), note: n.note })),
      selfAssessmentNote: session.summary.self_assessment_note,
    };
  }
  return dto;
}

export function registerPlacementJobs(s: Pick<Services, 'db' | 'jobs' | 'tasks' | 'pauseForRateLimit'>): void {
  const { db } = s;

  // Writes one question per reachable cell, in batches, each checked by a blind solver before it
  // may be asked. The walk opens as soon as the first batch (the guessed level) is ready; the
  // rest are written while the learner answers.
  s.jobs.register('placement.prepare', async (ctx) => {
    const sessionId = String(ctx.job.params.sessionId);
    const on = (kind: string, id: string, params?: Record<string, unknown>) => ({ profileId: ctx.job.profileId, ref: { kind, id }, params });
    const open = () => {
      const session = getPlacement(db, sessionId);
      if (session.status === 'preparing' && placementItems(db, session).length > 0) {
        db.update(placementSessions).set({ status: 'walking', updatedAt: Date.now() }).where(and(eq(placementSessions.id, sessionId), eq(placementSessions.status, 'preparing'))).run();
      }
    };
    const first = getPlacement(db, sessionId);
    if (first.status !== 'preparing' && first.status !== 'walking') return;
    const batches = batchesFor(placementOutline(db, first), first.guess);
    // What may be asked by doing was worked out when the questions were ordered, from the learner's own device as it was then.
    const offer = offerOf(ctx.job.params);
    const scoped = (i: number, id: string) => `b${i}_${id}`.slice(0, 24);
    for (const [i, cellIds] of batches.entries()) {
      const session = getPlacement(db, sessionId);
      // The learner finished, stopped or skipped while questions were still being written.
      if (session.status !== 'preparing' && session.status !== 'walking') return;
      const walking = session.status === 'walking';
      ctx.setStage(walking ? `Writing more questions while you answer (${i + 1} of ${batches.length})` : 'Writing your first questions', 5 + (i / batches.length) * 90);
      // A restart picks up where it stopped: batches already written are not written again.
      const written = new Set(placementTargetsWritten(db, session));
      const wanted = cellIds.filter((id) => !written.has(id));
      if (wanted.length > 0) {
        const out = await runJobTask(s, ctx, placementItemsTask, on('placement', sessionId, { cellIds: wanted, offer }), `${ctx.job.id}:items:${i}`);
        // IDs are scoped to one reply; a prefix keeps them apart across replies.
        const typedIds = new Set(out.items.map((item) => scoped(i, item.exercise.id)));
        const items: PlacementItem[] = out.items.map((item, n) => {
          const doing = doingOf(item);
          // A doing question is told from its typed one by its id alone, so its id is made here from its place in the
          // batch: two long ids that differ only at the end could otherwise be cut to the same 24 characters.
          const doingId = `b${i}_d${n}`;
          return {
            ...item,
            id: scoped(i, item.id),
            exercise: { ...item.exercise, id: scoped(i, item.exercise.id) },
            // The doing question names the typed one as its stand-in, so both ids move together. If a typed question
            // somehow carries the very id made for it, the cell is asked in writing only.
            doing: doing && !typedIds.has(doingId) ? { ...doing, id: doingId, ...('alternative_id' in doing ? { alternative_id: scoped(i, item.exercise.id) } : {}) } : null,
          };
        });
        db.transaction((tx) => storePlacementItems(tx, getPlacement(tx, sessionId), items, Date.now(), newId));
      }
      for (const version of db.select().from(contentVersions).where(and(eq(contentVersions.ownerId, sessionId), eq(contentVersions.status, 'checked'))).all()) {
        if (!walking) ctx.setStage('Checking the questions', 5 + ((i + 0.6) / batches.length) * 90);
        await runJobTask(s, ctx, placementSolveTask, on('content', version.id), `${ctx.job.id}:solve:${version.id}`);
      }
      open();
    }
    const session = getPlacement(db, sessionId);
    if (session.status === 'preparing') throw new Error('No usable questions could be written. You can try again, or skip this and start from the beginning.');
  });

  // Explains the result. If the explanation can't be written, the result stands without it.
  s.jobs.register('placement.summary', async (ctx) => {
    const sessionId = String(ctx.job.params.sessionId);
    ctx.setStage('Writing up where you are', 30);
    try {
      await runJobTask(s, ctx, placementSummaryTask, { profileId: ctx.job.profileId, ref: { kind: 'placement', id: sessionId } }, `${ctx.job.id}:summary`);
    } catch (e) {
      if (e instanceof JobPaused || e instanceof JobCancelled) throw e;
      const now = Date.now();
      db.update(placementSessions).set({ status: 'done', endedAt: now, updatedAt: now }).where(and(eq(placementSessions.id, sessionId), eq(placementSessions.status, 'summarizing'))).run();
      throw e;
    }
  });
}

export function registerPlacementRoutes(app: Hono, s: Services, activeProfileId: (c: Context) => string | null): void {
  const { db } = s;
  const ownSkill = (c: Context): SkillRow | undefined => {
    const profileId = activeProfileId(c);
    if (!profileId) return undefined;
    return db.select().from(skills).where(and(eq(skills.id, c.req.param('id') ?? ''), eq(skills.profileId, profileId))).get();
  };
  /** The skill's placement, while the skill is still being placed. */
  const active = (c: Context): { skill: SkillRow; session: PlacementRow } | undefined => {
    const skill = ownSkill(c);
    const session = skill && skill.status === 'placement' ? placementOf(db, skill.id) : undefined;
    return skill && session ? { skill, session } : undefined;
  };
  const notFound = (c: Context) => c.json({ error: 'There is no placement to take for this skill.' }, 404);
  const wrongStep = (c: Context, what: string) => c.json({ error: `${what} isn't possible at this point.` }, 409);
  const view = (c: Context, sessionId: string) => c.json(placementView(db, getPlacement(db, sessionId)));
  const enqueue = (skill: SkillRow, kind: string, sessionId: string, tasks: number, offer?: PlacementOffer) =>
    s.jobs.enqueue({ kind, profileId: skill.profileId, ref: { kind: 'skill', id: skill.id }, params: offer ? { sessionId, offer } : { sessionId }, priority: 5, reservedCalls: tasks * CALLS_PER_TASK });
  const deviceKeyField = z.string().max(64).nullish();
  const cancelJobs = (skillId: string): void => {
    const job = latestSkillJob(db, skillId);
    if (job && job.kind.startsWith('placement.') && ACTIVE_JOB.includes(job.status)) s.jobs.cancel(job.id);
  };

  /** Works out the result from the answers so far, and has it written up. */
  const finish = (skill: SkillRow, sessionId: string, stoppedEarly: boolean): void => {
    const session = getPlacement(db, sessionId);
    const setup = setupOf(db, session, placementOutline(db, session));
    const walk = walkResult(setup, walkAnswers(session));
    const result: PlacementResultJson = {
      startLevelKey: walk.startLevelKey,
      provisional: walk.provisional,
      strands: walk.strands.map((x) => ({ strand: x.strand, status: x.status, levelKey: x.levelKey, provisional: x.provisional })),
      asked: walk.asked,
      stoppedEarly,
      calibration: calibrationDirection(setup, walk),
    };
    const now = s.now();
    db.update(placementSessions).set({ result, status: 'summarizing', pending: null, offeredCell: null, updatedAt: now }).where(eq(placementSessions.id, session.id)).run();
    enqueue(skill, 'placement.summary', session.id, 1);
  };

  /** Grades the stored answer, records what it means for the walk, and ends the walk when nothing is left to ask. */
  const grade = async (skill: SkillRow, sessionId: string): Promise<void> => {
    const session = getPlacement(db, sessionId);
    const pending = session.pending;
    if (!pending) return;
    const item: PublishedPlacementItem | undefined = placementItems(db, session).find((i) => placementExercise(i, pending.itemId));
    const e = item ? placementExercise(item, pending.itemId) : undefined;
    const attempt = db.select().from(attempts).where(eq(attempts.id, pending.attemptId)).get();
    if (!item || !e || !attempt) {
      db.update(placementSessions).set({ pending: null, updatedAt: s.now() }).where(eq(placementSessions.id, session.id)).run();
      return;
    }
    const typed = e.id === item.exercise.id;
    // A typed question with a fixed key is decided here by code. Everything else is decided where a lesson's answer is:
    // a sound answer by code from what the device measured, a marked picture by code from its regions (neither takes
    // an AI call), and an answer in the learner's own words by the blind grader (a blank one by code).
    const code: DecidedByCode | null = typed && !isOpenType(item.exercise.type) ? { correct: !pending.idk && gradeDeterministic(item.exercise, attempt.response as ExerciseResponse).correct, line: '' } : null;
    const graded = await gradeExerciseAnswer(s, e, attempt.id, 'pretest', { code });
    if (graded.status === 'failed') {
      if (graded.reason === 'rate_limited') s.pauseForRateLimit(graded.resetsAt);
      db.update(placementSessions)
        .set({ pending: { ...pending, error: GRADING_FAILED[graded.reason] ?? GRADING_FAILED.failed! }, updatedAt: s.now() })
        .where(eq(placementSessions.id, session.id))
        .run();
      return;
    }
    // "I don't know" is never treated as a guess; part-right is not yet "already knows this level".
    // A doing answer that could not be measured is no evidence either way: never a miss, and the typed question is asked next.
    const outcome: PlacementOutcomeJson = pending.idk ? 'idk' : graded.judged.grade === 'recalled' ? 'shown' : graded.judged.grade === 'ungradable' ? (typed ? 'ungradable' : 'unmeasured') : 'not_shown';
    const answer: PlacementAnswerJson = { cellId: pending.cellId, itemId: pending.itemId, attemptId: pending.attemptId, receiptId: graded.receiptId, outcome };
    // The newest row is read again: the grader may have taken a while.
    const latest = getPlacement(db, session.id);
    if (latest.status !== 'walking' || latest.pending?.attemptId !== pending.attemptId) return;
    const answers = [...latest.answers, answer];
    // After an answer that could not be measured, the same cell stays on screen: its typed question is asked now.
    db.update(placementSessions).set({ answers, pending: null, offeredCell: outcome === 'unmeasured' ? latest.offeredCell : null, updatedAt: s.now() }).where(eq(placementSessions.id, session.id)).run();
    settle(skill, session.id);
  };

  /** Ends the walk once nothing is left to ask and no more questions are on their way. */
  const settle = (skill: SkillRow, sessionId: string): void => {
    const session = getPlacement(db, sessionId);
    if (session.status !== 'walking' || session.pending) return;
    const offered = offer(db, session, placementOutline(db, session));
    if (!offered.cellId && !offered.waiting) finish(skill, sessionId, false);
  };

  /** Leaves placement and has the course mapped from `startLevelKey` (or from the outline's own suggestion). */
  const leave = (skill: SkillRow, session: PlacementRow, status: 'done' | 'skipped', startLevelKey: string | null): void => {
    const now = s.now();
    db.transaction((tx) => {
      if (startLevelKey) tx.update(courseMaps).set({ startLevelKey, updatedAt: now }).where(eq(courseMaps.id, session.mapId)).run();
      tx.update(placementSessions).set({ status, pending: null, offeredCell: null, endedAt: session.endedAt ?? now, updatedAt: now }).where(eq(placementSessions.id, session.id)).run();
      tx.update(skills).set({ status: 'mapping', revision: sql`${skills.revision} + 1`, updatedAt: now }).where(eq(skills.id, skill.id)).run();
    });
    const levelKeys = levelsToMap(db, skill.id);
    if (levelKeys.length > 0) {
      s.jobs.enqueue({ kind: 'course.levels', profileId: skill.profileId, ref: { kind: 'skill', id: skill.id }, params: { levelKeys }, priority: 0, reservedCalls: levelKeys.length * CALLS_PER_TASK });
    }
  };

  app.get('/api/skills/:id/placement', (c) => {
    const skill = ownSkill(c);
    const session = skill ? placementOf(db, skill.id) : undefined;
    if (!skill || !session) return notFound(c);
    // A walk that was waiting for more questions ends here if none of them turned out askable.
    if (skill.status === 'placement') settle(skill, session.id);
    return view(c, session.id);
  });

  // The checklist sets where the walk starts, and gets its questions written.
  app.post('/api/skills/:id/placement/ratings', async (c) => {
    const parsed = z.object({ ratings: z.record(z.string().max(60), z.enum(['yes', 'sometimes', 'not_yet'])), deviceKey: deviceKeyField }).safeParse(await c.req.json().catch(() => null));
    const found = active(c);
    if (!found) return notFound(c);
    if (!parsed.success) return c.json({ error: 'Those answers aren\'t valid.' }, 400);
    if (found.session.status !== 'checklist') return wrongStep(c, 'Answering the checklist');
    const outline = placementOutline(db, found.session);
    const known = new Set(canDoStatements(outline).flatMap((l) => l.statements.map((x) => x.id)));
    const ratings = Object.fromEntries(Object.entries(parsed.data.ratings).filter(([id]) => known.has(id)));
    const guess = startingGuess(outline.levels.map((l) => ({ key: l.id, statements: l.can_do.length })), ratings);
    db.update(placementSessions).set({ ratings, guess, status: 'preparing', updatedAt: s.now() }).where(eq(placementSessions.id, found.session.id)).run();
    // Each batch is one call to write it and one to check it. The device the learner is on now decides whether any
    // question may be answered by sound; with no device named, none is.
    enqueue(found.skill, 'placement.prepare', found.session.id, batchesFor(outline, guess).length * 2, placementOfferFor(db, found.skill.id, parsed.data.deviceKey));
    return view(c, found.session.id);
  });

  // Writing the questions failed or was stopped: try again.
  app.post('/api/skills/:id/placement/retry', async (c) => {
    const parsed = z.object({ deviceKey: deviceKeyField }).safeParse(await c.req.json().catch(() => ({})));
    const found = active(c);
    if (!found) return notFound(c);
    const job = latestSkillJob(db, found.skill.id);
    if (job && ACTIVE_JOB.includes(job.status)) return c.json({ error: 'Already working on this.' }, 409);
    if (found.session.status === 'preparing') {
      // The device is looked at again when the page names it; otherwise what the stopped job was offered still holds.
      const deviceKey = parsed.success ? parsed.data.deviceKey : null;
      const offer = deviceKey ? placementOfferFor(db, found.skill.id, deviceKey) : job?.kind === 'placement.prepare' ? offerOf(job.params) : placementOfferFor(db, found.skill.id, null);
      enqueue(found.skill, 'placement.prepare', found.session.id, batchesFor(placementOutline(db, found.session), found.session.guess).length * 2, offer);
    }
    else if (found.session.status === 'summarizing') enqueue(found.skill, 'placement.summary', found.session.id, 1);
    else return wrongStep(c, 'Trying again');
    return view(c, found.session.id);
  });

  app.post('/api/skills/:id/placement/answer', async (c) => {
    // The body is read first; from here to the save nothing waits, so the state checked is the state changed.
    const parsed = z.object({ itemId: z.string().max(40), response: lessonResponseSchema.optional(), idk: z.boolean().optional() }).safeParse(await c.req.json().catch(() => null));
    const found = active(c);
    if (!found) return notFound(c);
    if (!parsed.success || (!parsed.data.idk && !parsed.data.response)) return c.json({ error: 'That answer isn\'t valid.' }, 400);
    const { skill, session } = found;
    if (session.status !== 'walking') return wrongStep(c, 'Answering');
    if (session.pending) return c.json({ error: 'Your last answer is still being checked.' }, 409);
    const outline = placementOutline(db, session);
    const cell = offer(db, session, outline);
    const item = cell.cellId ? placementItems(db, session).find((i) => i.target_id === cell.cellId) : undefined;
    if (!cell.cellId || !item) return wrongStep(c, 'Answering');
    // The answer must be for the question on screen: a repeated or late submission is refused, not re-aimed.
    // For a cell with two questions that is whichever is being asked now: the doing one, or the typed one standing in.
    const asked = askedExercise(session, item);
    if (parsed.data.itemId !== asked.id) return c.json({ error: 'That question has already been answered. Here is the next one.' }, 409);
    const cellId = cell.cellId;
    const doing = asked.id === item.exercise.id ? null : (asked as DoingExercise);
    const e: Exercise = item.exercise;
    const idk = parsed.data.idk === true;
    const blank: LessonResponse = doing
      ? blankDoingResponse(doing)
      : e.type === 'mcq' || e.type === 'multi_select'
        ? { type: e.type, option_ids: [] }
        : e.type === 'cloze'
          ? { type: 'cloze', blanks: [] }
          : e.type === 'ordering'
            ? { type: 'ordering', order: [] }
            : e.type === 'matching'
              ? { type: 'matching', pairs: [] }
              : e.type === 'worked_problem'
                ? { type: 'worked_problem', text: '', final: '' }
                : { type: e.type, text: '' };
    const response = idk ? blank : parsed.data.response!;
    if (response.type !== asked.type) return c.json({ error: 'That answer does not fit this question.' }, 400);
    // A picture to mark takes marks or a skip. It has no answer in words of its own: the typed question is that.
    if (doing?.type === 'draw_canvas' && isMediaResponse(response)) {
      const problem = mediaResponseProblem(doing, response);
      if (problem) return c.json({ error: problem }, 400);
    }
    // A character is written, skipped, or left as "I don't know". Its strokes are never offered as a list here, so choices are not an answer.
    if (doing && isStrokeExercise(doing) && isStrokeResponse(response)) {
      const mismatch = strokeModeRefusal(response, false);
      if (mismatch) return c.json({ error: mismatch }, 400);
    }
    // A numeric key is checked by code, and the grader is told the result rather than left to do sums.
    const key = !doing && e.type === 'worked_problem' ? parseNumericAnswer(e.answer.final_answer_md) : null;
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
          contentVersionId: item.versionId,
          itemId: asked.id,
          nodeKey: cellId,
          context: 'placement',
          response,
          result: numeric ? { numeric } : null,
          submittedAt: now,
        })
        .run();
      tx.update(placementSessions).set({ pending: { cellId, itemId: asked.id, attemptId, idk, error: null }, updatedAt: now }).where(eq(placementSessions.id, session.id)).run();
    });
    await grade(skill, session.id);
    return view(c, session.id);
  });

  // The last answer is stored but could not be checked: check it again.
  app.post('/api/skills/:id/placement/regrade', async (c) => {
    const found = active(c);
    if (!found) return notFound(c);
    if (found.session.status !== 'walking' || !found.session.pending) return wrongStep(c, 'Checking again');
    db.update(placementSessions).set({ pending: { ...found.session.pending, error: null }, updatedAt: s.now() }).where(eq(placementSessions.id, found.session.id)).run();
    await grade(found.skill, found.session.id);
    return view(c, found.session.id);
  });

  // Stopping early is always allowed: the result is worked out from what was shown so far.
  app.post('/api/skills/:id/placement/stop', (c) => {
    const found = active(c);
    if (!found) return notFound(c);
    if (found.session.status !== 'walking') return wrongStep(c, 'Stopping');
    finish(found.skill, found.session.id, true);
    return view(c, found.session.id);
  });

  // Skipping placement entirely: the course starts where its outline suggests.
  app.post('/api/skills/:id/placement/skip', (c) => {
    const found = active(c);
    if (!found) return notFound(c);
    if (found.session.status === 'done' || found.session.status === 'skipped') return wrongStep(c, 'Skipping');
    cancelJobs(found.skill.id);
    leave(found.skill, found.session, 'skipped', null);
    return c.json(skillDetail(db, db.select().from(skills).where(eq(skills.id, found.skill.id)).get()!));
  });

  // The learner accepts the result, or overrides it: one level lower, or from the very beginning.
  app.post('/api/skills/:id/placement/start', async (c) => {
    const parsed = z.object({ choice: z.enum(['placed', 'lower', 'zero']) }).safeParse(await c.req.json().catch(() => null));
    const found = active(c);
    if (!found) return notFound(c);
    if (!parsed.success) return c.json({ error: 'That choice isn\'t valid.' }, 400);
    const result = found.session.result as PlacementResultJson | null;
    if (!result || (found.session.status !== 'done' && found.session.status !== 'summarizing')) return wrongStep(c, 'Starting the course');
    const levels = placementOutline(db, found.session).levels;
    const index = Math.max(0, levels.findIndex((l) => l.id === result.startLevelKey));
    const start = parsed.data.choice === 'zero' ? levels[0]! : parsed.data.choice === 'lower' ? levels[Math.max(0, index - 1)]! : levels[index]!;
    cancelJobs(found.skill.id);
    leave(found.skill, found.session, 'done', start.id);
    return c.json(skillDetail(db, db.select().from(skills).where(eq(skills.id, found.skill.id)).get()!));
  });
}
