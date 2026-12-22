// Today's plan and review sittings: the routes the Today page and the review player talk to.
// The rules live in packages/core (`reviews/planner.ts`, `reviews/session.ts`); this file loads
// and saves, stores each answer before it is graded, and runs the grader.
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  activeProfile,
  actReview,
  applyReviewGrade,
  CHECK_RULES,
  checkBlocked,
  currentReviewItem,
  heldForGap,
  currentTraits,
  DOSE_CAPS_DAYS,
  entryExercise,
  exerciseSecrets,
  expectedReviewMinutes,
  growthLine,
  initialReview,
  isAddedCardKey,
  isAudioExercise,
  isStrokeExercise,
  lessonResponseSchema,
  localDay,
  medianMinutes,
  needsImageCall,
  planReviews,
  reviewCap,
  reviewExercise,
  reviewFormOf,
  reviewFormOfAnswer,
  reviewItemsOf,
  stepEntriesSchema,
  strokeDataForExercises,
  strokeDataReady,
  viewReview,
  type GradeAttemptResult,
  type LessonExercise,
  type LessonOutput,
  type PlanCard,
  type ReviewCardInfo,
  type ReviewContext,
  type ReviewForm,
  type ReviewItem,
  type ReviewPlan,
  type ReviewPlayDto,
  type ReviewScope,
  type ReviewState,
  type TodayDto,
  type TodayLessonDto,
  scheduleParams,
} from '@pace/core';
import {
  and,
  asc,
  attempts,
  contentVersions,
  desc,
  eq,
  inArray,
  isNull,
  lessons,
  levels,
  newId,
  nodes,
  profileChecks,
  profiles,
  receipts,
  replans,
  reviewCards,
  reviewLogs,
  reviewSessions,
  skills,
  sql,
  stamp,
  type Db,
  type SessionMode,
} from '@pace/db';
import { examsToday } from './exams';
import { lookbackFor } from './learningProfile';
import { probeToday, probeUnderWay } from './probes';
import { gradeExerciseAnswer } from './gradeAnswer';
import { attachAnswerMedia, takeUpload, uploadRefused } from './media';
import { fitScheduleSoon } from './scheduleFit';
import type { Services } from './services';
import { unitChecksToday, writeTaughtAfterAll } from './unitChecks';

type SessionRow = typeof reviewSessions.$inferSelect;
type CardRow = typeof reviewCards.$inferSelect;

/** Skills in these states take no part in today's plan. */
const INACTIVE = ['paused', 'retired', 'declined'];
const MODES = ['quick', 'standard', 'deep'] as const;

const modeOf = (value: string | undefined): SessionMode => (MODES as readonly string[]).includes(value ?? '') ? (value as SessionMode) : 'standard';
const minutesOf = (value: unknown, fallback: number): number => {
  const n = Number(value);
  return Number.isFinite(n) && n >= 1 ? Math.min(240, Math.round(n)) : fallback;
};

interface Due {
  cards: PlanCard[];
  skills: Map<string, string>;
}

const bodyOf = (db: Db, versionId: string): LessonOutput | undefined => db.select().from(contentVersions).where(eq(contentVersions.id, versionId)).get()?.body as LessonOutput | undefined;

/**
 * The review item a card asks in a sitting that starts now. It is the item the card names, with one
 * exception: a card that names a sound-input, picture or stroke-order exercise, and whose last review
 * could not be measured (no microphone, a skip, a picture nobody could judge), asks its typed item this
 * time. So a card can never be stuck behind a sensor the learner does not have. The card itself is not
 * changed. A character to write is asked only while the installed stroke data has it: without the data
 * the card asks its typed item.
 *
 * `pinned` is the item a sitting already under way fixed for the card; it is used as it is.
 */
function askedItem(db: Db, card: CardRow, body: LessonOutput | undefined, pinned?: string): ReviewItem | undefined {
  const items = body?.review_items ?? [];
  const fixed = pinned ? items.find((r) => r.id === pinned) : undefined;
  if (fixed) return fixed;
  const named = items.find((r) => r.id === card.reviewItemId);
  const typed = reviewItemsOf(body, card.nodeKey).typed;
  if (named?.source !== 'exercise' || !typed) return named;
  // An item that points at nothing that can be asked falls back to the typed one.
  const exercise = reviewExercise(body, named);
  if (!exercise) return typed;
  // Stroke order is checked against stroke data and against nothing else: with the data gone, the form is not offered.
  if (isStrokeExercise(exercise) && !strokeDataReady(exercise)) return typed;
  const last = db
    .select({ grade: receipts.grade })
    .from(receipts)
    .where(and(eq(receipts.skillId, card.skillId), eq(receipts.nodeKey, card.nodeKey), eq(receipts.kind, 'review')))
    .orderBy(desc(receipts.createdAt), desc(receipts.id))
    .get();
  return last?.grade === 'ungradable' ? typed : named;
}

/** Every live review card of a profile, with the learner's measured pace where there is enough of it. */
function liveCards(db: Db, profileId: string, skillId?: string): Due {
  const owned = db.select().from(skills).where(eq(skills.profileId, profileId)).all().filter((s) => !INACTIVE.includes(s.status) && (!skillId || s.id === skillId));
  const titles = new Map(owned.map((s) => [s.id, s.title]));
  if (owned.length === 0) return { cards: [], skills: titles };
  const ids = owned.map((s) => s.id);
  const rows = db.select().from(reviewCards).where(and(eq(reviewCards.profileId, profileId), inArray(reviewCards.skillId, ids), eq(reviewCards.suspended, false))).all();
  const retired = new Set(
    db.select({ skillId: nodes.skillId, nodeKey: nodes.nodeKey }).from(nodes).where(and(inArray(nodes.skillId, ids), eq(nodes.state, 'retired'))).all().map((n) => `${n.skillId}:${n.nodeKey}`),
  );
  // The learner's own pace per kind of item, across all their skills. A card can ask a typed question at one
  // review and a sound or picture question at the next, so each timed review counts under the form it was
  // answered in (read from the stored answer), not under what its card asks now.
  const timed = db
    .select({
      ms: reviewLogs.measuredMs,
      type: sql<string | null>`json_extract(${attempts.response}, '$.type')`,
      mode: sql<string | null>`json_extract(${attempts.result}, '$.media.mode')`,
      stroke: sql<string | null>`json_extract(${attempts.result}, '$.stroke.mode')`,
    })
    .from(reviewLogs)
    .innerJoin(reviewCards, eq(reviewLogs.cardId, reviewCards.id))
    .innerJoin(receipts, eq(reviewLogs.receiptId, receipts.id))
    .innerJoin(attempts, eq(receipts.attemptId, attempts.id))
    .where(eq(reviewCards.profileId, profileId))
    .all();
  const times = new Map<ReviewForm, number[]>();
  for (const t of timed) {
    const form = reviewFormOfAnswer(t.type, t.mode, t.stroke);
    if (form && t.ms !== null) times.set(form, [...(times.get(form) ?? []), t.ms]);
  }
  const pace = (form: ReviewForm): number | undefined => medianMinutes(times.get(form) ?? []);
  const bodies = new Map<string, LessonOutput | undefined>();
  return {
    skills: titles,
    cards: rows
      .filter((c) => !retired.has(`${c.skillId}:${c.nodeKey}`))
      .map((c): PlanCard => {
        const base = { id: c.id, skillId: c.skillId, nodeKey: c.nodeKey, card: c.fsrs, dueAt: c.dueAt };
        if (c.source !== 'exercise') return { ...base, measuredMinutes: pace(c.source) };
        // A card that asks a sound-input, picture or stroke-order exercise is counted at that exercise's own length,
        // and says whether judging it takes an AI call (a character to write never does). What it asks is worked out
        // as a sitting would (`askedItem`).
        if (!bodies.has(c.contentVersionId)) bodies.set(c.contentVersionId, bodyOf(db, c.contentVersionId));
        const body = bodies.get(c.contentVersionId);
        const item = askedItem(db, c, body);
        const exercise = reviewExercise(body, item);
        if (!item || !exercise) return { ...base, measuredMinutes: pace(item?.source === 'variant_template' ? 'variant_template' : 'prompt') };
        return { ...base, measuredMinutes: pace(reviewFormOf(exercise)), expectedMinutes: expectedReviewMinutes(exercise), imageCall: needsImageCall(exercise) };
      }),
  };
}

/** How many more pictures could be judged today, up to `wanted`, under the daily limit on AI calls. */
function imageCallsLeft(s: Pick<Services, 'budget'>, wanted: number): number {
  let n = 0;
  while (n < wanted && s.budget.check(n + 1).ok) n++;
  return n;
}

const lastActiveAt = (db: Db, profileId: string): number | null =>
  db.select({ at: attempts.submittedAt }).from(attempts).where(eq(attempts.profileId, profileId)).orderBy(desc(attempts.submittedAt)).get()?.at ?? null;

function plan(s: Pick<Services, 'db' | 'budget'>, profileId: string, now: number, mode: SessionMode, minutes: number, scope: ReviewScope = 'capped', skillId?: string): { plan: ReviewPlan; due: Due } {
  const { db } = s;
  const due = liveCards(db, profileId, skillId);
  // A picture card is planned only while an AI call is left today to judge it. The limit is only read when one is due.
  const pictures = due.cards.filter((c) => c.imageCall && c.dueAt <= now).length;
  const imageCalls = pictures > 0 ? imageCallsLeft(s, pictures) : undefined;
  return { due, plan: planReviews(due.cards, now, { cap: reviewCap(mode, minutes), scope, lastActiveAt: lastActiveAt(db, profileId), params: scheduleParams(db, profileId), imageCalls }) };
}

/** Would Today offer this profile reviews right now, on a day of its usual length? The daily reminder asks (`desktop.ts`). */
export function reviewsReadyNow(s: Pick<Services, 'db' | 'budget'>, profileId: string, now: number): boolean {
  const profile = s.db.select({ minutes: profiles.dailyMinutesDefault }).from(profiles).where(eq(profiles.id, profileId)).get();
  if (!profile) return false;
  return plan(s, profileId, now, 'standard', profile.minutes).plan.cardIds.length > 0;
}

/**
 * What a sitting needs to know about its cards, read from the lesson version each came from.
 * `pins` holds the review item a sitting already under way fixed for a card (`ReviewEntry.itemId`).
 */
function cardInfos(db: Db, cardIds: readonly string[], pins: ReadonlyMap<string, string> = new Map()): ReviewCardInfo[] {
  if (cardIds.length === 0) return [];
  const rows = db.select().from(reviewCards).where(inArray(reviewCards.id, [...new Set(cardIds)])).all();
  const infos: ReviewCardInfo[] = [];
  for (const card of rows) {
    // A card set aside by "Report a problem" is not asked, even in a sitting that already held it.
    if (card.suspended) continue;
    const skill = db.select().from(skills).where(eq(skills.id, card.skillId)).get();
    const body = db.select().from(contentVersions).where(eq(contentVersions.id, card.contentVersionId)).get()?.body as LessonOutput | undefined;
    // A question the learner added through the tutor has a card of its own; the concept it is about is named in the question.
    const nodeKey = isAddedCardKey(card.nodeKey) ? (body?.review_items[0]?.node_id ?? '') : card.nodeKey;
    const node = db.select().from(nodes).where(and(eq(nodes.skillId, card.skillId), eq(nodes.nodeKey, nodeKey))).get();
    const item = askedItem(db, card, body, pins.get(card.id));
    if (!skill || !node || !body || !item) continue;
    const template = node.practice?.variant_template ?? body.variant_templates.find((t) => t.node_id === card.nodeKey)?.template ?? null;
    // One of the lesson's own sound-input, picture or stroke-order exercises, asked again as it stands, with its typed stand-in when it names one.
    const exercise = reviewExercise(body, item);
    const alternative = exercise && isAudioExercise(exercise) && exercise.alternative_id ? (body.exercises.find((e) => e.id === exercise.alternative_id) ?? null) : null;
    // A generated problem needs its template, an exercise item its exercise, a recall item its question; without it the card can't be asked.
    if (item.source === 'variant_template' ? !template : item.source === 'exercise' ? !exercise : !item.prompt_md?.trim()) continue;
    const resolve = body.segments.find((s) => s.kind === 'resolve' && s.node_id === card.nodeKey);
    infos.push({
      cardId: card.id,
      skillId: card.skillId,
      skillTitle: skill.title,
      nodeKey: card.nodeKey,
      nodeTitle: node.title,
      kind: node.kind,
      contentVersionId: card.contentVersionId,
      itemId: item.id,
      source: item.source,
      prompt_md: exercise ? exercise.prompt_md : item.prompt_md,
      rubric: exercise ? exercise.rubric : item.rubric,
      template,
      ...(exercise ? { exercise, alternative, secrets: exerciseSecrets(exercise, alternative, isStrokeExercise(exercise) ? strokeDataForExercises([exercise]) : undefined) } : {}),
      reteach_md: resolve?.kind === 'resolve' ? resolve.content_md : null,
      reteach_assets: resolve?.kind === 'resolve' ? resolve.assets : [],
      memory_hook_md: resolve?.kind === 'resolve' ? resolve.memory_hook_md : null,
    });
  }
  return infos;
}

interface StoredState {
  entries: ReviewState['entries'];
  index: number;
  completed: boolean;
}

/** The sitting's state, with entries for cards that no longer exist (a deleted skill) taken out. */
export function stateOf(row: SessionRow, ctx: ReviewContext): ReviewState {
  const stored = row.state as Partial<StoredState>;
  const all = stored.entries ?? [];
  const known = new Set(ctx.cards.map((c) => c.cardId));
  const before = all.slice(0, stored.index ?? 0).filter((e) => known.has(e.cardId)).length;
  const entries = all.filter((e) => known.has(e.cardId));
  return { entries, index: Math.min(before, Math.max(0, entries.length - 1)), completed: row.endedAt !== null || stored.completed === true || before >= entries.length };
}

export function contextOf(db: Db, row: SessionRow, extra: Pick<ReviewContext, 'noImageCall'> = {}): ReviewContext {
  const entries = (row.state as Partial<StoredState>).entries;
  // A sitting asks what it was planned with: each entry keeps the review item it asks.
  const pins = new Map((entries ?? []).filter((e) => e.itemId).map((e) => [e.cardId, e.itemId!]));
  const cards = cardInfos(db, entries?.map((e) => e.cardId) ?? row.cardIds, pins);
  // The strokes of every character a card asks to be written, from the installed stroke data. They stay on the server until the card is graded.
  const strokes = cards.map((card) => card.exercise).filter((e): e is LessonExercise => !!e && isStrokeExercise(e));
  return { cards, seed: row.id, requireConfidence: row.purpose === 'check', ...(strokes.length > 0 ? { strokeData: strokeDataForExercises(strokes) } : {}), ...extra };
}

export function saveState(db: Db, row: SessionRow, state: ReviewState, now: number): void {
  db.update(reviewSessions)
    .set({ state: { entries: state.entries, index: state.index, completed: state.completed }, endedAt: state.completed ? (row.endedAt ?? now) : row.endedAt, updatedAt: now })
    .where(eq(reviewSessions.id, row.id))
    .run();
}

export function play(db: Db, row: SessionRow, now: number, extra: Pick<ReviewContext, 'noImageCall'> = {}): ReviewPlayDto {
  const ctx = contextOf(db, row, extra);
  const state = stateOf(row, ctx);
  return { id: row.id, now, mode: row.mode, ended: row.endedAt !== null || state.completed, view: viewReview(ctx, state), check: row.purpose === 'check' };
}

const GRADING_FAILED: Record<string, string> = {
  rate_limited: 'Your Claude plan\'s limit was reached, so this couldn\'t be graded yet. Your answer is saved. Try again once the limit resets.',
  budget: 'Today\'s limit on AI calls is used up, so this couldn\'t be graded yet. Your answer is saved.',
  cancelled: 'Grading was stopped. Your answer is saved.',
  failed: 'Grading didn\'t finish. Your answer is saved; try again.',
};

/**
 * Lessons for today: the ones under way, then the next ready one of each skill that has none under way.
 *
 * "Next" follows the order the learner meets the lessons in: level by level, then by place in the level. So a
 * lesson that goes over something from an earlier level comes before the lessons of the level the learner is in.
 * A lesson that waits for such a lesson is not offered ahead of it, also when it was written first (`gapHold`).
 */
function todayLessons(db: Db, profileId: string): { inProgress: TodayLessonDto[]; next: TodayLessonDto[] } {
  const inProgress: TodayLessonDto[] = [];
  const next: TodayLessonDto[] = [];
  for (const skill of db.select().from(skills).where(eq(skills.profileId, profileId)).orderBy(desc(skills.updatedAt)).all()) {
    if (INACTIVE.includes(skill.status)) continue;
    const levelAt = new Map(db.select({ id: levels.id, order: levels.order }).from(levels).where(eq(levels.skillId, skill.id)).all().map((l) => [l.id, l.order]));
    const rows = db
      .select()
      .from(lessons)
      .where(eq(lessons.skillId, skill.id))
      .orderBy(asc(lessons.order))
      .all()
      .sort((a, b) => (levelAt.get(a.levelId) ?? 0) - (levelAt.get(b.levelId) ?? 0) || a.order - b.order);
    const row = (l: (typeof rows)[number], started: boolean): TodayLessonDto => ({ lessonId: l.id, skillId: skill.id, skillTitle: skill.title, title: l.title ?? 'Lesson', estMinutes: l.estMinutes, started });
    const started = rows.filter((l) => l.status === 'started');
    inProgress.push(...started.map((l) => row(l, true)));
    const ready = rows.find((l) => l.status === 'ready' && !heldForGap(db, l));
    if (started.length === 0 && ready) next.push(row(ready, false));
  }
  return { inProgress, next };
}

export function registerReviewRoutes(app: Hono, s: Services, activeProfileId: (c: Context) => string | null): void {
  const { db } = s;
  const timezoneOf = (profileId: string): string => db.select({ tz: profiles.timezone }).from(profiles).where(eq(profiles.id, profileId)).get()?.tz ?? 'UTC';
  /** A sitting belongs to the day it began: re-asks must happen the same day (spec/09 §9.8). */
  const sameDay = (row: SessionRow, now: number): boolean => {
    const tz = timezoneOf(row.profileId);
    return localDay(row.createdAt, tz) === localDay(now, tz);
  };
  /** The profile's unfinished sitting from today. An older one is closed; its cards are simply still due. */
  const openSession = (profileId: string, now: number): SessionRow | undefined => {
    const open = db.select().from(reviewSessions).where(and(eq(reviewSessions.profileId, profileId), isNull(reviewSessions.endedAt))).orderBy(desc(reviewSessions.createdAt)).all();
    let current: SessionRow | undefined;
    for (const row of open) {
      if (!current && sameDay(row, now) && !stateOf(row, contextOf(db, row)).completed) current = row;
      else db.update(reviewSessions).set({ endedAt: now, updatedAt: now }).where(eq(reviewSessions.id, row.id)).run();
    }
    return current;
  };
  const ownSession = (c: Context): SessionRow | undefined => {
    const profileId = activeProfileId(c);
    const row = db.select().from(reviewSessions).where(eq(reviewSessions.id, c.req.param('id') ?? '')).get();
    return profileId && row?.profileId === profileId ? row : undefined;
  };
  const momentumLines = (profileId: string): boolean => db.select({ settings: profiles.settings }).from(profiles).where(eq(profiles.id, profileId)).get()?.settings.momentumLines !== false;
  const notFound = (c: Context) => c.json({ error: 'No such review session.' }, 404);

  /**
   * "Need more information" (spec/07 §7.7): the check on offer now, if any. It is made of reviews that are due
   * anyway in the skill the learner worked on last, so it is practice on their own published content.
   */
  const checkOffer = (profileId: string, now: number, mode: SessionMode): { skillTitle: string; cardIds: string[]; asks: Record<string, string> } | null => {
    const profile = db.select().from(profiles).where(eq(profiles.id, profileId)).get();
    const row = activeProfile(db, profileId);
    if (!profile) return null;
    const tz = profile.timezone;
    const current = row ? currentTraits(db, row) : null;
    const history = db.select().from(profileChecks).where(eq(profileChecks.profileId, profileId)).all();
    const blocked = checkBlocked({
      mode,
      focusProfile: profile.settings.focusProfile === true,
      calibration: current?.traits.calibration.status ?? null,
      unrated: current?.evidence.unratedReviews ?? 0,
      history: history.map((h) => ({ traitId: h.traitId, outcome: h.outcome, at: h.createdAt, today: localDay(h.createdAt, tz) === localDay(now, tz) })),
      now,
    });
    if (blocked) return null;
    const due = liveCards(db, profileId);
    // A check is a few quick typed recalls and their "how sure" picks: a sound or picture question is left for an ordinary sitting.
    const infos = cardInfos(db, due.cards.filter((card) => card.dueAt <= now).map((card) => card.id)).filter((info) => info.source !== 'exercise');
    const askable = new Set(infos.map((info) => info.cardId));
    const ready = due.cards.filter((card) => askable.has(card.id)).sort((a, b) => a.dueAt - b.dueAt);
    // Always the skill they are studying now: the one they answered in last. If it has too little due, there is no check today.
    const skillId = db.select({ skillId: attempts.skillId }).from(attempts).where(eq(attempts.profileId, profileId)).orderBy(desc(attempts.submittedAt), desc(attempts.id)).get()?.skillId;
    const mine = ready.filter((card) => card.skillId === skillId);
    if (!skillId || mine.length < CHECK_RULES.items) return null;
    const cardIds = mine.slice(0, CHECK_RULES.items).map((card) => card.id);
    return { skillTitle: due.skills.get(skillId) ?? '', cardIds, asks: asksOf(infos.filter((info) => cardIds.includes(info.cardId))) };
  };
  const fresh = (id: string): SessionRow => db.select().from(reviewSessions).where(eq(reviewSessions.id, id)).get()!;
  /**
   * The cards whose character is answered by choosing its strokes from the start of a new sitting. The last time such a
   * card was on screen the learner asked for the list and then gave no answer (the sitting was ended or left), so the
   * shape of the character has been seen and the square is not offered again until the card has been answered.
   */
  const stillChoosing = (profileId: string, infos: readonly ReviewCardInfo[]): Set<string> => {
    const asked = infos.filter((info) => info.exercise && isStrokeExercise(info.exercise));
    if (asked.length === 0) return new Set();
    const earlier = db.select().from(reviewSessions).where(eq(reviewSessions.profileId, profileId)).orderBy(desc(reviewSessions.createdAt), desc(reviewSessions.id)).limit(60).all();
    const out = new Set<string>();
    for (const info of asked) {
      for (const row of earlier) {
        const last = ((row.state as Partial<StoredState>).entries ?? []).find((e) => e.cardId === info.cardId && e.attemptNo === 1);
        if (!last) continue;
        if (last.alt === true && !last.result && (last.itemId ?? info.itemId) === info.itemId) out.add(info.cardId);
        break;
      }
    }
    return out;
  };
  /** The review item each of these cards asks in a sitting that starts now, by card. */
  const asksOf = (infos: readonly ReviewCardInfo[]): Record<string, string> => Object.fromEntries(infos.map((info) => [info.cardId, info.itemId]));
  /** A sitting as its screen needs it. It also says, before a picture is drawn, when no AI call is left today to judge one. */
  const show = (row: SessionRow, now: number): ReviewPlayDto => play(db, row, now, { noImageCall: !s.budget.check(1).ok });

  app.get('/api/today', (c) => {
    const profileId = activeProfileId(c);
    const profile = profileId ? db.select().from(profiles).where(eq(profiles.id, profileId)).get() : undefined;
    if (!profile) return c.json({ error: 'Pick a profile first.' }, 400);
    const now = s.now();
    const mode = modeOf(c.req.query('mode'));
    const minutes = minutesOf(c.req.query('minutes'), profile.dailyMinutesDefault);
    const { plan: p, due } = plan(s, profile.id, now, mode, minutes);
    const open = openSession(profile.id, now);
    const openView = open ? viewReview(contextOf(db, open), stateOf(open, contextOf(db, open))) : null;
    const dueNow = due.cards.filter((card) => card.dueAt <= now);
    const upcoming = due.cards.filter((card) => card.dueAt > now).map((card) => card.dueAt);
    const body: TodayDto = {
      now,
      mode,
      minutes,
      reviews: {
        count: p.cardIds.length,
        minutes: Math.max(1, Math.ceil(p.minutes)),
        more: p.more,
        session: open && openView ? { id: open.id, position: openView.position, total: openView.total } : null,
        nextDueAt: dueNow.length === 0 && upcoming.length > 0 ? Math.min(...upcoming) : null,
        hasCards: due.cards.length > 0,
        heldForCalls: p.heldForCalls,
      },
      welcomeBack: p.welcomeBack
        ? {
            // Said only when it is true, and never as a count of what is overdue.
            costLine:
              p.averageRecall !== null && p.averageRecall < 0.9
                ? `Right now you would recall about ${Math.max(1, Math.round(p.averageRecall * 10))} in 10 of what is due. A short session is the cheapest way to keep the rest.`
                : null,
            skills: [...new Set(dueNow.map((card) => card.skillId))].map((id) => ({ id, title: due.skills.get(id) ?? '' })),
          }
        : null,
      // Quick is reviews only.
      ...(mode === 'quick' ? { inProgress: [], next: [] } : todayLessons(db, profile.id)),
      planChecks: db
        .select({ skillId: skills.id, skillTitle: skills.title })
        .from(replans)
        .innerJoin(skills, eq(replans.skillId, skills.id))
        .where(and(eq(replans.profileId, profile.id), eq(replans.status, 'proposed')))
        .all()
        .filter((row, i, all) => all.findIndex((x) => x.skillId === row.skillId) === i),
      // Never beside a sitting that is under way: one thing at a time.
      check: null,
      quickCheck: null,
      exams: examsToday(s, profile.id, mode),
      // Quick is reviews only. A look back that was put away stays on the "How you learn" page.
      lookBack: mode !== 'quick' && ((look) => look.state === 'ready' && !look.putAway)(lookbackFor(db, profile.id, now)),
      // Quick is reviews only: a quick check at the start of a unit waits for a longer session.
      unitChecks: mode === 'quick' ? [] : unitChecksToday(s, profile.id),
    };
    // "Need more information": never beside a sitting that is under way (one thing at a time), and one kind at a time.
    // The kind made of reviews that are due anyway comes first: it costs nothing to make.
    // A written check that was started and left is carried on with before any other is offered.
    const offer = open || probeUnderWay(db, profile.id) ? null : checkOffer(profile.id, now, mode);
    body.check = offer ? { skillTitle: offer.skillTitle, items: offer.cardIds.length } : null;
    body.quickCheck = open || offer ? null : probeToday(s, profile.id, now, mode);
    return c.json(body);
  });

  // "Need more information": start the check on offer, as a short sitting of its own.
  app.post('/api/checks/start', async (c) => {
    const parsed = z.object({ mode: z.enum(MODES) }).safeParse(await c.req.json().catch(() => null));
    const profileId = activeProfileId(c);
    if (!profileId) return c.json({ error: 'Pick a profile first.' }, 400);
    if (!parsed.success) return c.json({ error: 'That request isn\'t valid.' }, 400);
    const now = s.now();
    const offer = openSession(profileId, now) || probeUnderWay(db, profileId) ? null : checkOffer(profileId, now, parsed.data.mode);
    if (!offer) return c.json({ error: 'There is no check to do right now.' }, 409);
    const meta = stamp(now);
    db.transaction((tx) => {
      tx.insert(reviewSessions).values({ ...meta, profileId, mode: parsed.data.mode, plannedMinutes: 2, cardIds: offer.cardIds, state: { ...initialReview(offer.cardIds, offer.asks) }, purpose: 'check' }).run();
      tx.insert(profileChecks).values({ ...stamp(now), profileId, traitId: 'calibration', outcome: 'started', sessionId: meta.id }).run();
    });
    return c.json(show(fresh(meta.id), now), 201);
  });

  // Skipping is recorded, and the same thing is not asked about again for a week.
  app.post('/api/checks/skip', async (c) => {
    const parsed = z.object({ mode: z.enum(MODES) }).safeParse(await c.req.json().catch(() => null));
    const profileId = activeProfileId(c);
    if (!profileId) return c.json({ error: 'Pick a profile first.' }, 400);
    if (!parsed.success) return c.json({ error: 'That request isn\'t valid.' }, 400);
    const now = s.now();
    // Only an offer the learner could see can be skipped: none is shown beside a sitting that is under way.
    if (openSession(profileId, now) || probeUnderWay(db, profileId) || !checkOffer(profileId, now, parsed.data.mode)) return c.json({ error: 'There is no check to skip right now.' }, 409);
    db.insert(profileChecks).values({ ...stamp(now), profileId, traitId: 'calibration', outcome: 'skipped', sessionId: null }).run();
    return c.json({ ok: true });
  });

  app.post('/api/reviews/start', async (c) => {
    const parsed = z
      .object({ mode: z.enum(MODES), minutes: z.number().min(1).max(240), scope: z.enum(['capped', 'catch_up']).optional(), skillId: z.string().max(64).optional() })
      .safeParse(await c.req.json().catch(() => null));
    const profileId = activeProfileId(c);
    if (!profileId) return c.json({ error: 'Pick a profile first.' }, 400);
    if (!parsed.success) return c.json({ error: 'That request isn\'t valid.' }, 400);
    const now = s.now();
    // One sitting at a time: an unfinished one from today is picked up where it stopped.
    const open = openSession(profileId, now);
    if (open) return c.json(show(open, now));
    const { mode, minutes, scope, skillId } = parsed.data;
    const { plan: p } = plan(s, profileId, now, mode, Math.round(minutes), scope, skillId);
    // Only cards that can be asked make it into the sitting.
    const infos = cardInfos(db, p.cardIds);
    const askable = new Set(infos.map((info) => info.cardId));
    const cardIds = p.cardIds.filter((id) => askable.has(id));
    if (cardIds.length === 0) return c.json({ error: p.heldForCalls ? 'A picture review is due, but today\'s limit on AI calls is used up and a picture needs one to be judged. It will be offered again tomorrow.' : 'Nothing is due right now.' }, 409);
    const meta = stamp(now);
    // Each card's question is fixed for the sitting, so a review that moves the card on can't change what is on screen.
    db.insert(reviewSessions)
      .values({ ...meta, profileId, mode, plannedMinutes: Math.max(1, Math.ceil(p.minutes)), cardIds, state: { ...initialReview(cardIds, asksOf(infos), stillChoosing(profileId, infos)) } })
      .run();
    return c.json(show(fresh(meta.id), now), 201);
  });

  /** Closes a sitting left open from an earlier local day, so it can't be shown as answerable. */
  const closeIfStale = (row: SessionRow, now: number): SessionRow => {
    if (row.endedAt !== null || sameDay(row, now)) return row;
    db.update(reviewSessions).set({ endedAt: now, updatedAt: now }).where(eq(reviewSessions.id, row.id)).run();
    return fresh(row.id);
  };

  app.get('/api/reviews/:id', (c) => {
    const row = ownSession(c);
    if (!row) return notFound(c);
    const now = s.now();
    return c.json(show(closeIfStale(row, now), now));
  });

  // A picture for a review card that asks an upload question again. The body is the file itself; which
  // question it answers is in the address, as an id, and must be the one on screen in this sitting.
  app.post('/api/reviews/:id/uploads', async (c) => {
    const row = ownSession(c);
    if (!row) return notFound(c);
    const now = s.now();
    const ctx = contextOf(db, closeIfStale(row, now));
    const state = stateOf(fresh(row.id), ctx);
    const at = fresh(row.id).endedAt === null ? currentReviewItem(ctx, state) : null;
    const exercise = at && at.entry.response === null ? entryExercise(at.card, at.entry) : null;
    if (!at || exercise?.type !== 'upload_critique' || exercise.id !== c.req.query('item')) return c.json({ error: 'There is no question here that takes a picture.' }, 400);
    // Kept with the lesson the question came from, like a picture uploaded in the lesson itself.
    const lessonId = db.select({ ownerId: contentVersions.ownerId }).from(contentVersions).where(eq(contentVersions.id, at.card.contentVersionId)).get()?.ownerId;
    if (!lessonId) return c.json({ error: 'There is no question here that takes a picture.' }, 400);
    const taken = await takeUpload(s, { profileId: row.profileId, skillId: at.card.skillId, lessonId, itemId: exercise.id }, new Uint8Array(await c.req.arrayBuffer()));
    return taken.ok ? c.json(taken.picture, 201) : uploadRefused(c, taken.refusal);
  });

  // Stopping early is always allowed. What wasn't reviewed is simply still due.
  app.post('/api/reviews/:id/end', (c) => {
    const row = ownSession(c);
    if (!row) return notFound(c);
    const now = s.now();
    if (row.endedAt === null) db.update(reviewSessions).set({ endedAt: now, updatedAt: now }).where(eq(reviewSessions.id, row.id)).run();
    return c.json(show(fresh(row.id), now));
  });

  app.post('/api/reviews/:id/act', async (c) => {
    // The body is read first; from here to the save nothing waits, so the state checked is the state changed.
    const parsed = z
      .object({
        action: z.discriminatedUnion('type', [
          z.object({ type: z.literal('answer'), text: z.string().max(8000), skipped: z.boolean().optional(), steps: stepEntriesSchema.optional() }),
          // A sound-input or picture question asked again (or its typed stand-in): the answer in the shape that exercise takes in a lesson.
          z.object({ type: z.literal('respond'), response: lessonResponseSchema }),
          z.object({ type: z.literal('retry') }),
          z.object({ type: z.literal('alternative') }),
          z.object({ type: z.literal('confidence'), value: z.union([z.literal(90), z.literal(70), z.literal(50), z.literal(25), z.null()]) }),
          z.object({ type: z.literal('regrade') }),
          z.object({ type: z.literal('continue') }),
        ]),
        /** How long the learner took to answer, as the page measured it. */
        timeMs: z.number().int().min(0).max(3_600_000).optional(),
      })
      .safeParse(await c.req.json().catch(() => null));
    const row = ownSession(c);
    if (!row) return notFound(c);
    if (!parsed.success) return c.json({ error: 'That action isn\'t valid.' }, 400);
    const now = s.now();
    if (row.endedAt !== null) return c.json({ error: 'This session is finished.' }, 409);
    if (closeIfStale(row, now).endedAt !== null) return c.json({ error: 'This session is from an earlier day. Start a new one from Today.' }, 409);

    const ctx = contextOf(db, row);
    const result = actReview(ctx, stateOf(row, ctx), parsed.data.action, newId);
    if (!result.ok) return c.json({ error: result.error }, 409);
    db.transaction((tx) => {
      const a = result.attempt;
      if (a) {
        tx.insert(attempts)
          .values({
            id: a.attemptId,
            createdAt: now,
            updatedAt: now,
            profileId: row.profileId,
            skillId: a.skillId,
            lessonId: null,
            contentVersionId: a.contentVersionId,
            itemId: a.itemId,
            nodeKey: a.nodeKey,
            context: 'review',
            response: a.response,
            variant: a.variant,
            timeMs: parsed.data.timeMs ?? null,
            result: a.result,
            submittedAt: now,
          })
          .run();
      }
      if (result.confidenceFor) {
        tx.update(attempts).set({ confidence: result.confidenceFor.confidence, updatedAt: now }).where(eq(attempts.id, result.confidenceFor.attemptId)).run();
      }
      saveState(tx as unknown as Db, row, result.state, now);
    });
    // An uploaded picture now belongs to the answer that names it.
    attachAnswerMedia(db, row.profileId, result.attempt, now);

    if (result.grade) {
      const g = result.grade;
      const info = ctx.cards.find((card) => `${card.cardId}.${g.attemptNo}` === g.entryId);
      const cardBefore: CardRow | undefined = info ? db.select().from(reviewCards).where(eq(reviewCards.id, info.cardId)).get() : undefined;
      // The lesson's own exercise that was answered, for a card that asks one: the sound or picture question, or its typed stand-in.
      const asked: LessonExercise | undefined = g.exerciseId ? [info?.exercise, info?.alternative].find((e) => e?.id === g.exerciseId) ?? undefined : undefined;
      // Who grades it is decided in one place (`gradeAnswer.ts`), shared with the lesson player: a sound answer by code from what
      // the device measured, a picture by `gradeMedia`, a generated problem by the key code computed, everything else by the blind grader.
      const graded: GradeAttemptResult = await gradeExerciseAnswer(s, asked, g.attemptId, g.kind, {
        attemptNo: g.attemptNo,
        code: g.code ? { correct: g.code.correct, line: g.code.line ?? (g.code.correct ? 'Right.' : 'Not this time. The answer and how to check it are below.'), notes: g.code.notes, notMeasured: g.code.notMeasured } : null,
      });
      if (graded.status === 'failed' && graded.reason === 'rate_limited') s.pauseForRateLimit(graded.resetsAt);
      // Enough reviews of their own, and the learner's timing is checked against them in the background.
      if (graded.status === 'graded' && g.kind === 'review') void fitScheduleSoon(s, row.profileId);
      // A review of a concept that a quick check had found already known did not go fully right: the lesson that teaches it after all gets written.
      if (graded.status === 'graded' && g.kind === 'review' && graded.judged.grade !== 'recalled' && info) writeTaughtAfterAll(s, info.skillId, row.profileId);
      // Other requests may have been saved while the grader ran, so the result is applied to the newest state.
      const latest = db.select().from(reviewSessions).where(eq(reviewSessions.id, row.id)).get();
      if (latest) {
        const latestCtx = contextOf(db, latest);
        const before = stateOf(latest, latestCtx);
        let after: ReviewState;
        if (graded.status === 'graded') {
          const cardAfter = info ? db.select().from(reviewCards).where(eq(reviewCards.id, info.cardId)).get() : undefined;
          const receipt = graded.receiptId ? db.select().from(receipts).where(eq(receipts.id, graded.receiptId)).get() : undefined;
          // Only a review that carried a rating moved the schedule.
          const moved = g.kind === 'review' && !!receipt?.rating && !!cardBefore && !!cardAfter;
          after = applyReviewGrade(latestCtx, before, g.entryId, {
            receiptId: graded.receiptId ?? '',
            result: {
              grade: graded.judged.grade,
              feedbackLine: graded.feedbackLine,
              criteria: graded.judged.criteria.map((x) => ({ criterion: (asked?.rubric ?? info?.rubric ?? []).find((r) => r.id === x.criterion_id)?.criterion ?? x.criterion_id, status: x.status })),
              ungradableReason: graded.ungradableReason,
              nextDueAt: moved ? cardAfter.dueAt : null,
              // A milestone line, unless the learner has turned them off. Not during the first two
              // reviews: until then the estimate rests on the scheduler's defaults, not on this learner.
              growthLine:
                moved && graded.judged.grade === 'recalled' && cardAfter.reviewsDone > DOSE_CAPS_DAYS.length - 1 && momentumLines(row.profileId)
                  ? growthLine(cardBefore.fsrs.stability, cardAfter.fsrs.stability)
                  : null,
            },
          }, g.attemptId);
        } else {
          // Either way the outcome belongs to the answer that was graded: if the question has been answered again since, it is dropped.
          after = applyReviewGrade(latestCtx, before, g.entryId, { error: GRADING_FAILED[graded.reason] ?? GRADING_FAILED.failed! }, g.attemptId);
        }
        saveState(db, latest, after, s.now());
      }
    }
    return c.json(show(fresh(row.id), s.now()));
  });
}
