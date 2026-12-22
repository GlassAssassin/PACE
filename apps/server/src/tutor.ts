// The tutor beside a lesson and beside a review question (spec/09 §9.10). The rules live in
// packages/core (`tutor/`): what the tutor may be told, which tools it may use, and the filter that
// holds back a reply that would give an answer away. This file keeps the conversation, streams the
// reply, carries out the tools and records every turn.
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  act,
  activeProfile,
  addedItemReviewTask,
  addedItemVersion,
  answerText,
  applyWidgetInput,
  buildSteps,
  checkAddedItem,
  currentReviewItem,
  formatToolResult,
  JobPaused,
  latestReport,
  newWidgetState,
  notationView,
  NOTE_CAP,
  publicWidget,
  removeAddedItem,
  reviewAssistance,
  reviewLeakRules,
  reviewTutorContext,
  runMusicCheck,
  runResultForModel,
  safeToShow,
  signalsCorrectness,
  storeAddedItem,
  tutorNotationProblems,
  tutorRunSchema,
  tutorWidgetAsset,
  viewReview,
  widgetInputSchema,
  widgetWithheld,
  type WidgetState,
  promptVersion,
  renderPrompt,
  localDate,
  APP_NAME,
  runCheck,
  runTutorTurn,
  teachingDefaults,
  TUTOR_BUTTONS,
  tutorAssistance,
  tutorContext,
  tutorLeakRules,
  viewLesson,
  type Assistance,
  type LeakRules,
  type LessonRow,
  type MinimapNode,
  type StepView,
  type ToolArgs,
  type ToolOutcome,
  type TurnRecord,
  type TutorAskDto,
  type TutorButton,
  type TutorCardDto,
  type TutorEvent,
  type TutorRun,
  type TutorThreadDto,
  type TutorToolCall,
  type TutorTurnInput,
} from '@pace/core';
import {
  and,
  asc,
  contentVersions,
  desc,
  eq,
  inArray,
  lessonProgress,
  lessons,
  newId,
  nodes,
  observations,
  profiles,
  reviewSessions,
  skills,
  stamp,
  tutorMessages,
  tutorNotes,
  tutorReviewItems,
  tutorThreads,
  type Db,
} from '@pace/db';
import { progressOf, saveProgress, sessionContext } from './lessonPlay';
import { contextOf, stateOf } from './reviews';
import type { Services } from './services';
import { runJobTask } from './skills';
import { ASK_TTL_MS, SITTING_GAP_MS, type LiveTutor } from './tutorSessions';

const PROMPT_FILE = '13_tutor.md';
type ProgressRow = typeof lessonProgress.$inferSelect;
type ThreadRow = typeof tutorThreads.$inferSelect;
type MessageRow = typeof tutorMessages.$inferSelect;
type SessionRow = typeof reviewSessions.$inferSelect;
type StoredTool = MessageRow['tools'][number];

/** What a quick button says on the learner's behalf. */
const BUTTON_TEXT: Record<TutorButton, string> = {
  explain_differently: 'Explain it differently.',
  confused: 'I’m confused.',
  too_easy: 'This is too easy.',
  example: 'Give me an example.',
  just_tell_me: 'Just tell me.',
};
/** The app's four bands, as the learner sees them (the same words the lesson and the review use). */
const CONFIDENCE_WORDS: Record<number, string> = { 90: 'Certain', 70: 'Pretty sure', 50: 'Half unsure', 25: 'Just guessing' };
/** How many of the learner's notes go into one turn's input. */
const NOTES_IN_CONTEXT = 20;

interface Turn {
  input: TutorTurnInput;
  view: StepView;
}

/**
 * Where the tutor is being asked: the lesson step or the review question in front of the learner,
 * with everything the rules need and nothing they must not pass on.
 */
interface Place {
  kind: 'lesson' | 'review';
  profileId: string;
  skillId: string;
  /** The lesson the conversation hangs on, and the review sitting ('' beside the lesson itself). */
  lessonId: string;
  reviewKey: string;
  /** The lesson step, or the review entry. Every message is filed under it. */
  stepId: string;
  assistance: Assistance;
  node: { key: string; title: string };
  rules: LeakRules | null;
  context(button: TutorButton | null, notes: string[]): Record<string, unknown>;
  /** The names the model may use for the item in front of the learner. */
  itemIds: string[];
  /** True while the learner could still be asked how sure they are: a practice item the app has not judged or told. */
  unjudged: boolean;
}

/** The step in front of the learner and everything the tutor's rules need to know about it. */
function currentTurn(db: Db, lesson: LessonRow, progress: ProgressRow, minutesElapsed: number): Turn | null {
  const ctx = sessionContext(db, lesson, progress);
  const lessonView = viewLesson(ctx, progressOf(progress));
  const view = lessonView.steps.find((s) => s.current) ?? lessonView.steps.at(-1);
  const step = view ? buildSteps(ctx.lesson).find((s) => s.id === view.id) : undefined;
  if (!view || !step) return null;
  const segment = ctx.lesson.segments.find((s) => s.id === step.segmentId);
  const resolve = ctx.lesson.segments.find((s) => s.kind === 'resolve' && s.node_id === step.nodeKey);
  const node = db.select().from(nodes).where(and(eq(nodes.skillId, lesson.skillId), eq(nodes.nodeKey, step.nodeKey))).get();
  const report = latestReport(db, lesson.skillId)?.report;
  const teach = teachingDefaults(db, progress.profileId);
  // The exercise being asked: the step's own, or the stand-in a sound-input question declared (the view names it).
  const askedId = view.type === 'exercise' || view.type === 'verify' ? view.exercise.id : 'exerciseId' in step ? step.exerciseId : null;
  const exercise = askedId ? (ctx.lesson.exercises.find((e) => e.id === askedId) ?? null) : null;
  // Everything this step keeps back until the learner has tried, for the filter on the tutor's replies.
  const withheld: string[] = [];
  if (resolve?.kind === 'resolve') withheld.push(resolve.content_md, ...resolve.alt_explanations.map((a) => a.content_md), resolve.memory_hook_md ?? '');
  if (segment?.kind === 'self_explain') withheld.push(segment.model_answer_md);
  if (segment?.kind === 'connect' && segment.analogy) withheld.push(segment.analogy.principle_md);
  if (exercise) withheld.push(answerText(exercise), exercise.explanation_md);
  // A widget keeps back whatever the learner has not reached yet: later steps, real values, reasons.
  const widget = step.type === 'widget' && segment?.kind === 'resolve' ? segment.widget : undefined;
  if (widget) withheld.push(...widgetWithheld(widget, { ...newWidgetState(), ...(progressOf(progress).steps[step.id] as Partial<WidgetState> | undefined) }));
  return {
    view,
    input: {
      lessonTitle: ctx.lesson.title,
      view,
      segmentKind: segment?.kind ?? step.type,
      node: { key: step.nodeKey, title: node?.title ?? view.nodeTitle, kind: node?.kind ?? 'concept', claim: node?.claim ?? '' },
      explanations: resolve?.kind === 'resolve' ? [{ format: resolve.format, content_md: resolve.content_md }, ...resolve.alt_explanations.map((a) => ({ format: a.format, content_md: a.content_md }))] : [],
      exercise,
      withheld,
      feedbackCondition: lesson.teachingPlan.find((p) => p.node_id === step.nodeKey)?.feedback_condition ?? 'hint_ladder',
      scope: { in_scope: report?.in_scope ?? [], out_of_scope: (report?.out_of_scope ?? []).map((o) => o.item) },
      minutesElapsed,
      // The tone the learner asked for applies to the tutor as it does to lessons.
      playbook: { chunk_size: teach.chunk_size, tone: teach.tone, profile_status: activeProfile(db, progress.profileId) ? 'assessed' : 'not_assessed' },
    },
  };
}

function lessonPlace(db: Db, lesson: LessonRow, progress: ProgressRow, minutesElapsed: number): Place | null {
  const turn = currentTurn(db, lesson, progress, minutesElapsed);
  if (!turn) return null;
  const { view, input } = turn;
  return {
    kind: 'lesson',
    profileId: progress.profileId,
    skillId: lesson.skillId,
    lessonId: lesson.id,
    reviewKey: '',
    stepId: view.id,
    assistance: tutorAssistance(view),
    node: { key: input.node.key, title: input.node.title },
    rules: tutorLeakRules(input),
    context: (button, notes) => tutorContext({ ...input, notes }, button),
    itemIds: [view.id, ...(input.exercise ? [input.exercise.id] : [])],
    unjudged: view.type === 'exercise' && view.attempts.length === 0 && !view.told,
  };
}

/** The review question in front of the learner. Null when the sitting is over or between questions. */
function reviewPlace(db: Db, row: SessionRow, minutesElapsed: number): Place | null {
  if (row.endedAt !== null) return null;
  const ctx = contextOf(db, row);
  const state = stateOf(row, ctx);
  const now = currentReviewItem(ctx, state);
  const item = viewReview(ctx, state).current;
  if (!now || !item) return null;
  const { card, variant } = now;
  // The conversation hangs on the lesson the question came from: its own, or the one a question the learner added was asked in.
  const version = db.select({ kind: contentVersions.kind, ownerId: contentVersions.ownerId }).from(contentVersions).where(eq(contentVersions.id, card.contentVersionId)).get();
  const added = version?.kind === 'review_item' ? db.select().from(tutorReviewItems).where(eq(tutorReviewItems.id, version.ownerId)).get() : undefined;
  const lessonId = version?.kind === 'review_item' ? added?.lessonId : version?.ownerId;
  if (!lessonId || !db.select({ id: lessons.id }).from(lessons).where(eq(lessons.id, lessonId)).get()) return null;
  const node = db.select().from(nodes).where(and(eq(nodes.skillId, card.skillId), eq(nodes.nodeKey, added?.nodeKey ?? card.nodeKey))).get();
  const report = latestReport(db, card.skillId)?.report;
  const teach = teachingDefaults(db, row.profileId);
  const input = {
    item,
    card,
    variant,
    node: { key: node?.nodeKey ?? card.nodeKey, title: node?.title ?? card.nodeTitle, kind: node?.kind ?? card.kind, claim: node?.claim ?? '' },
    scope: { in_scope: report?.in_scope ?? [], out_of_scope: (report?.out_of_scope ?? []).map((o) => o.item) },
    minutesElapsed,
    playbook: { chunk_size: teach.chunk_size, tone: teach.tone, profile_status: activeProfile(db, row.profileId) ? ('assessed' as const) : ('not_assessed' as const) },
  };
  return {
    kind: 'review',
    profileId: row.profileId,
    skillId: card.skillId,
    lessonId,
    reviewKey: row.id,
    stepId: item.id,
    assistance: reviewAssistance(item),
    node: { key: input.node.key, title: input.node.title },
    rules: reviewLeakRules(input),
    context: (button, notes) => reviewTutorContext({ ...input, notes }, button),
    itemIds: [item.id, card.itemId],
    // A review asks "how sure" itself, before it grades; once it has graded, the result is on screen.
    unjudged: false,
  };
}

/** A pending question is answered by the step it was asked on, while that step is still open to help, and not after a while. */
const askOpen = (ask: NonNullable<LiveTutor['ask']>, place: Place | null): boolean =>
  !!place && ask.stepId === place.stepId && place.assistance === 'open' && Date.now() - ask.at <= ASK_TTL_MS && (ask.tool !== 'confidence_pick' || place.unjudged);

// ---- What the app drew in a conversation ----

/** A widget the tutor showed, as it is kept with the turn: where it was shown, the learner's prediction, and what they did in it. */
interface WidgetRecord {
  id: string;
  nodeKey: string;
  prediction: string | null;
  state: WidgetState;
}

const minimap = (db: Db, skillId: string): MinimapNode[] =>
  db
    .select({ key: nodes.nodeKey, title: nodes.title, state: nodes.state, edges: nodes.edges })
    .from(nodes)
    .where(eq(nodes.skillId, skillId))
    .orderBy(asc(nodes.order))
    .all()
    .map((n) => ({ key: n.key, title: n.title, state: n.state, requires: n.edges.requires }));

/** What the browser may see of a tutor's widget now. Nothing of the widget before the learner has answered its question. */
function widgetCard(db: Db, skillId: string, args: ToolArgs<'show_widget'>, record: WidgetRecord): TutorCardDto | null {
  const built = tutorWidgetAsset(args, record.nodeKey);
  if (!built.ok) return null;
  const { asset } = built;
  const predicted = record.prediction !== null;
  return {
    kind: 'widget',
    id: record.id,
    widget: asset.widget,
    prediction_gate: asset.prediction_gate,
    prediction: record.prediction,
    view: predicted ? publicWidget(asset, record.state, record.id, asset.widget === 'concept_minimap' ? minimap(db, skillId) : []) : null,
    text_alternative: predicted ? asset.text_alternative : null,
    explain_prompt: predicted ? asset.explain_prompt : null,
    retrieval_prompts: predicted ? args.retrieval_prompts : [],
  };
}

/** Said in place of an earlier reply that would give away the step now on screen. */
const HIDDEN_REPLY = 'Hidden for now: this part of the conversation comes back once you have answered the question on screen.';
/** Why an added question was turned down, unless saying so would give away the step on screen. */
const reasonFor = (reason: string | null, prompt: string, rules: LeakRules | null): string | null => (reason && safeToShow(prompt, rules) && safeToShow(reason, rules) ? reason : null);

/**
 * The cards of one stored turn, as they stand now. While the step on screen is the learner's to try
 * first, a widget or a notation drawn earlier is left out: either could show what the step asks for.
 */
function cardsOf(db: Db, skillId: string, tools: StoredTool[], rules: LeakRules | null): TutorCardDto[] {
  const cards: TutorCardDto[] = [];
  for (const tool of tools) {
    if (!tool.ok || !tool.result) continue;
    // Code to run could work the step's answer out, so it is left out as well.
    if (rules !== null && (tool.name === 'show_widget' || tool.name === 'play_notation' || tool.name === 'open_sandbox')) continue;
    if (tool.name === 'show_widget') {
      const card = widgetCard(db, skillId, tool.args as ToolArgs<'show_widget'>, tool.result as WidgetRecord);
      if (card) cards.push(card);
    } else if (tool.name === 'play_notation') {
      const args = tool.args as ToolArgs<'play_notation'>;
      cards.push({ kind: 'notation', id: (tool.result as { id: string }).id, caption: args.caption, view: notationView(args.notation) });
    } else if (tool.name === 'speak') {
      // Words to hear are words to read: they are shown again only where an earlier reply saying them would be.
      const args = tool.args as ToolArgs<'speak'>;
      if (safeToShow(args.text, rules)) cards.push({ kind: 'speech', id: (tool.result as { id: string }).id, text: args.text, language: args.language_code, rate: args.rate });
    } else if (tool.name === 'open_sandbox') {
      const args = tool.args as ToolArgs<'open_sandbox'>;
      cards.push({ kind: 'sandbox', id: (tool.result as { id: string }).id, language: args.language, code: args.code, instructions_md: args.instructions_md });
    } else if (tool.name === 'add_review_item') {
      const { id } = tool.result as { id: string };
      const row = db.select().from(tutorReviewItems).where(eq(tutorReviewItems.id, id)).get();
      const prompt = (tool.args as ToolArgs<'add_review_item'>).prompt_md;
      cards.push({ kind: 'review_item', id, prompt_md: safeToShow(prompt, rules) ? prompt : null, status: row?.status ?? 'removed', reason: reasonFor(row?.reason ?? null, prompt, rules) });
    }
  }
  return cards;
}

/** What the learner said by answering a pending question, as it is kept in the conversation. */
const runNote = (language: string, run: TutorRun): string =>
  run.status === 'unavailable'
    ? `The ${language} snippet could not be run in this window.`
    : run.status === 'crashed'
      ? `The ${language} snippet stopped the runner before it finished.`
      : `Ran the ${language} snippet${run.status === 'ok' ? '' : run.status === 'timeout' ? ' (stopped at the time limit)' : ' (stopped at the memory limit)'}: ${run.stdout.trim() ? `it printed ${run.stdout.trim().slice(0, 200)}` : run.stderr.trim() ? `it raised ${run.stderr.trim().split('\n').at(-1)!.slice(0, 200)}` : 'it printed nothing'}`;

const turnBody = z.object({
  text: z.string().trim().max(2000).optional(),
  button: z.enum(TUTOR_BUTTONS).optional(),
  /** The answer to the question the tutor's last turn ended on. */
  answer: z.union([z.strictObject({ id: z.string().min(1).max(40), confidence: z.union([z.literal(90), z.literal(70), z.literal(50), z.literal(25), z.null()]) }), z.strictObject({ id: z.string().min(1).max(40), run: tutorRunSchema })]).optional(),
});
type TurnBody = z.infer<typeof turnBody>;

/** The background check of a question the learner asked to have brought back in reviews. */
export function registerTutorJobs(s: Pick<Services, 'db' | 'jobs' | 'tasks' | 'pauseForRateLimit'>): void {
  s.jobs.register('tutor.review_item', async (ctx) => {
    const version = addedItemVersion(s.db, ctx.job.refId);
    if (!version || version.status !== 'checked') return;
    ctx.setStage('Checking a review question independently', 30);
    try {
      await runJobTask(s, ctx, addedItemReviewTask, { profileId: ctx.job.profileId, ref: { kind: 'content', id: version.id } }, `${ctx.job.id}:review:${version.id}`);
    } catch (e) {
      // Waiting (a plan limit, the daily cap) is not failing: the question stays "being checked" and the job carries on later.
      if (e instanceof JobPaused) throw e;
      // A check that cannot be made is not a pass. The question is turned down, and the learner can ask again.
      const now = Date.now();
      s.db.transaction((tx) => {
        const item = tx.select().from(tutorReviewItems).where(eq(tutorReviewItems.id, ctx.job.refId)).get();
        if (item?.status !== 'checking') return;
        tx.update(tutorReviewItems).set({ status: 'rejected', reason: 'It could not be checked, so it was not added. Ask again to try once more.', updatedAt: now }).where(eq(tutorReviewItems.id, item.id)).run();
        tx.update(contentVersions).set({ status: 'rejected', updatedAt: now }).where(eq(contentVersions.id, version.id)).run();
      });
      throw e;
    }
  });
}

export function registerTutorRoutes(app: Hono, s: Services, activeProfileId: (c: Context) => string | null): void {
  const { db } = s;
  /** The lesson in the URL, if its skill belongs to the profile this window is using. */
  const ownLesson = (c: Context): { lesson: LessonRow; profileId: string } | undefined => {
    const profileId = activeProfileId(c);
    const lesson = db.select().from(lessons).where(eq(lessons.id, c.req.param('lessonId') ?? '')).get();
    if (!profileId || !lesson) return undefined;
    return db.select({ id: skills.id }).from(skills).where(and(eq(skills.id, lesson.skillId), eq(skills.profileId, profileId))).get() ? { lesson, profileId } : undefined;
  };
  /** The review sitting in the URL, if it belongs to the profile this window is using. */
  const ownSitting = (c: Context): SessionRow | undefined => {
    const profileId = activeProfileId(c);
    const row = db.select().from(reviewSessions).where(eq(reviewSessions.id, c.req.param('id') ?? '')).get();
    return profileId && row?.profileId === profileId ? row : undefined;
  };
  const noLesson = (c: Context) => c.json({ error: 'No such lesson.' }, 404);
  const noSitting = (c: Context) => c.json({ error: 'No such review session.' }, 404);
  const progressOfLesson = (lessonId: string) => db.select().from(lessonProgress).where(eq(lessonProgress.lessonId, lessonId)).get();
  const threadAt = (lessonId: string, reviewKey: string): ThreadRow | undefined => db.select().from(tutorThreads).where(and(eq(tutorThreads.lessonId, lessonId), eq(tutorThreads.reviewKey, reviewKey))).get();
  const lessonNow = (lesson: LessonRow, minutes = 0): Place | null => {
    const progress = progressOfLesson(lesson.id);
    return progress ? lessonPlace(db, lesson, progress, minutes) : null;
  };
  const sittingNow = (id: string, minutes = 0): Place | null => {
    const row = db.select().from(reviewSessions).where(eq(reviewSessions.id, id)).get();
    return row ? reviewPlace(db, row, minutes) : null;
  };

  /** The learner's notes, this skill's first and then the newest first. */
  const notesOf = (profileId: string, skillId?: string) => {
    const rows = db.select().from(tutorNotes).where(eq(tutorNotes.profileId, profileId)).orderBy(desc(tutorNotes.createdAt), desc(tutorNotes.id)).all();
    return skillId ? [...rows.filter((n) => n.skillId === skillId), ...rows.filter((n) => n.skillId !== skillId)] : rows;
  };

  /**
   * The conversation as the window may see it. Beside a review question that is only what was said
   * about that question: an explanation given after an earlier one (or after this one was missed
   * the first time) is not on screen while it is asked from memory.
   */
  function threadDto(profileId: string, thread: ThreadRow | undefined, place: Place | null, review: boolean): TutorThreadDto {
    const all = thread ? db.select().from(tutorMessages).where(eq(tutorMessages.threadId, thread.id)).orderBy(asc(tutorMessages.createdAt), asc(tutorMessages.id)).all() : [];
    const rows = review ? (place ? all.filter((m) => m.stepId === place.stepId) : []) : all;
    const rules = place?.rules ?? null;
    const live = thread ? s.tutor.get(thread.id) : undefined;
    const titles = new Map(db.select({ id: skills.id, title: skills.title }).from(skills).where(eq(skills.profileId, profileId)).all().map((x) => [x.id, x.title]));
    return {
      available: place !== null,
      assistance: place?.assistance ?? 'open',
      // What the tutor said on an earlier, open step is not shown again while it would give this step away.
      messages: rows.map((m) => ({
        id: m.id,
        role: m.role,
        text: m.role === 'tutor' && !safeToShow(m.text, rules) ? HIDDEN_REPLY : m.text,
        button: m.button,
        notes: m.notes.filter((n) => safeToShow(n, rules)),
        blocked: m.leakBlocked > 0,
        cards: m.role === 'tutor' ? cardsOf(db, m.skillId, m.tools, rules) : [],
      })),
      ask: live?.ask && !live.busy && askOpen(live.ask, place) ? live.ask.dto : null,
      // A note or an added question that would give away the question on screen is listed without its words.
      notes: notesOf(profileId).map((n) => ({ id: n.id, text: safeToShow(n.text, rules) ? n.text : null, skillTitle: titles.get(n.skillId) ?? '', createdAt: n.createdAt })),
      reviewItems: db
        .select()
        .from(tutorReviewItems)
        .where(eq(tutorReviewItems.profileId, profileId))
        .orderBy(desc(tutorReviewItems.createdAt), desc(tutorReviewItems.id))
        .all()
        .filter((r) => r.status !== 'removed')
        .map((r) => ({ kind: 'review_item' as const, id: r.id, prompt_md: safeToShow(r.promptMd, rules) ? r.promptMd : null, status: r.status, reason: reasonFor(r.reason, r.promptMd, rules) })),
    };
  }

  /** "Just tell me" beside a lesson: the answer is shown there, and this try doesn't count as recalled. */
  function markTold(lesson: LessonRow, place: Place, args: ToolArgs<'mark_told'>): ToolOutcome {
    const row = progressOfLesson(lesson.id);
    // A reply takes a while, and the learner may have moved on: only the item this turn was about may be told.
    const fresh = row ? lessonPlace(db, lesson, row, 0) : null;
    if (!row || !fresh || fresh.stepId !== place.stepId || fresh.assistance !== 'open') return { note: '', refused: 'the learner has moved on from that item, so nothing was marked.' };
    const named = args.item_id;
    if (named && !place.itemIds.includes(named)) return { note: '', refused: `"${named}" is not the item in front of the learner.` };
    const result = act(sessionContext(db, lesson, row), progressOf(row), { type: 'tell' }, newId);
    if (!result.ok) return { note: '', refused: 'there is nothing to tell on this step.' };
    saveProgress(db, row, result.progress, s.now());
    return { note: 'Marked as told. It will come back for review a bit sooner.' };
  }

  /**
   * One turn: a message or a button, or the answer to the question the last turn ended on. The
   * reply streams back as lines of JSON, one event per line. `again` reads the place afresh, for
   * the tools that must not act on a step the learner has since left.
   */
  function runTurn(c: Context, place: Place, body: TurnBody, again: () => Place | null, glance: () => string, lesson: LessonRow | null): Response {
    const { profileId } = place;
    // What the lesson or sitting looked like when this place was read. Nothing has waited since, so it is the same moment.
    let seen = glance();
    const now = s.now();
    let thread = threadAt(place.lessonId, place.reviewKey);
    if (!thread) {
      db.insert(tutorThreads).values({ ...stamp(now), profileId, skillId: place.skillId, lessonId: place.lessonId, reviewKey: place.reviewKey }).run();
      thread = threadAt(place.lessonId, place.reviewKey)!;
    }
    const threadId = thread.id;
    const prompts = { dir: s.promptsDir, overridesDir: s.paths.promptOverrides };
    const profile = db.select().from(profiles).where(eq(profiles.id, profileId)).get();
    const rendered = renderPrompt(prompts, PROMPT_FILE, { appName: APP_NAME, instructionLanguage: profile?.instructionLanguage ?? 'English', today: localDate(now) });
    let existing = s.tutor.get(threadId);
    if (existing?.busy) return c.json({ error: 'The tutor is still answering.' }, 409);

    // The question the last turn ended on, if the model is still waiting to hear its answer.
    const pending = existing?.ask ?? null;
    const answer = body.answer;
    if (answer) {
      // Answered already, never asked, or the conversation it belonged to has closed: there is nothing to give it to.
      if (!existing || !pending || pending.dto.id !== answer.id) return c.json({ error: 'The tutor is not waiting for that. It may have been answered already.' }, 409);
      if (!askOpen(pending, place)) {
        // The model is waiting for something it can no longer be told. That conversation is over; the next message starts a new one.
        s.tutor.close(threadId);
        return c.json({ error: 'That came too late: the step it belonged to has moved on.' }, 409);
      }
      if (('confidence' in answer) !== (pending.dto.kind === 'confidence')) return c.json({ error: 'That is not an answer to what the tutor asked.' }, 400);
    } else if (pending) {
      if (askOpen(pending, place)) return c.json({ error: pending.dto.kind === 'confidence' ? 'Pick how sure you are first, or skip it.' : 'The tutor is waiting for the snippet to run in this window.' }, 409);
      s.tutor.close(threadId);
      existing = undefined;
    }

    // How long this sitting has lasted, not how long ago the lesson was first opened.
    const sittingStart = existing && Date.now() - existing.lastUsed <= SITTING_GAP_MS ? existing.sittingStart : Date.now();
    const button = answer ? null : (body.button ?? null);
    const { assistance } = place;
    // The engine remembers everything a conversation was told. One that has been given an idea or an
    // answer key is not carried into a step the learner must try first: that step starts a fresh one.
    const carryOn = existing && !(assistance === 'after_grading' && existing.sawOpen) ? existing : undefined;
    const live = carryOn ?? s.tutor.open(threadId, s.getAdapter().openChat({ tier: 'standard', systemPrompt: rendered.system }));
    live.sittingStart = sittingStart;

    // What goes to the model, and what the learner is recorded as having said.
    let message: string;
    let payload: Record<string, unknown>;
    let said: string | null;
    const notes: string[] = [];
    if (answer && pending) {
      const result = 'confidence' in answer ? (answer.confidence === null ? { skipped: true } : { confidence: answer.confidence }) : runResultForModel(answer.run);
      message = formatToolResult(pending.tool, result);
      payload = { tool_result: { name: pending.tool, result } };
      said = 'confidence' in answer ? (answer.confidence === null ? 'Skipped.' : CONFIDENCE_WORDS[answer.confidence]!) : null;
      if ('run' in answer && pending.dto.kind === 'code') notes.push(runNote(pending.dto.language, answer.run));
    } else {
      // What the tutor has kept about this learner, less anything that would give this step away.
      const kept = notesOf(profileId, place.skillId).filter((n) => safeToShow(n.text, place.rules)).slice(0, NOTES_IN_CONTEXT).map((n) => n.text);
      said = button ? BUTTON_TEXT[button] : body.text!;
      payload = { ...place.context(button, kept), learner_message: said, ...(live.toolErrors.length ? { tool_errors: live.toolErrors } : {}) };
      message = JSON.stringify(payload);
    }
    const call = s.tasks.beginChatTurn({
      profileId,
      taskId: 'tutor.chat',
      promptVersion: promptVersion(prompts, PROMPT_FILE),
      // The instructions are sent once, when the conversation opens; later turns send only the input.
      request: live.turns === 0 ? { system: rendered.system, input: payload } : { system: '(sent when this conversation began)', input: payload },
    });
    if ('refused' in call) return c.json({ error: call.refused }, 429);

    live.busy = true;
    live.lastUsed = Date.now();
    live.turns++;
    // Answered now, whatever comes of the turn: the same answer cannot be sent again.
    live.ask = null;
    if (!answer) live.toolErrors = [];
    if (assistance === 'open') live.sawOpen = true;
    if (said !== null) {
      db.insert(tutorMessages)
        .values({ ...stamp(now), threadId, skillId: place.skillId, role: 'learner', text: said, button, stepId: place.stepId, assistance, tools: [], notes: [], leakBlocked: 0, ended: 'done' })
        .run();
    }

    /** True once the learner has left the step this turn is about, or it has stopped being open to help. */
    const moved = (): boolean => {
      const fresh = again();
      return !fresh || fresh.stepId !== place.stepId || (assistance === 'open' && fresh.assistance !== 'open');
    };
    // Asked before every piece of the reply is shown. Reading one row says whether anything about the lesson or
    // sitting has changed since the last look; only then is the place worked out again.
    let there = true;
    const stillThere = (): boolean => {
      if (!there) return false;
      const now = glance();
      if (now !== seen) {
        seen = now;
        there = !moved();
      }
      return there;
    };
    const tutorTurnsHere = (): MessageRow[] => db.select().from(tutorMessages).where(and(eq(tutorMessages.threadId, threadId), eq(tutorMessages.role, 'tutor'))).all().filter((m) => m.stepId === place.stepId);
    const execute = (toolCall: TutorToolCall, so: { shown: string }): ToolOutcome => {
      // A reply takes a while. A tool that shows, works out or keeps something is for the step it was asked on:
      // if the learner has since moved to another (which may be theirs to try first), it is not carried out.
      if (toolCall.name !== 'log_observation' && toolCall.name !== 'suggest_break' && toolCall.name !== 'mark_told' && moved()) {
        there = false;
        return { note: '', refused: 'the learner has moved on from that step, so it was not carried out.' };
      }
      switch (toolCall.name) {
        case 'run_check': {
          const args = toolCall.args;
          if (args.kind === 'math') {
            const checked = runCheck(args);
            return checked.ok ? { note: `Checked: ${args.expression} = ${checked.value}`, result: { value: checked.value } } : { note: '', result: { error: checked.error } };
          }
          if (args.kind === 'music_theory') {
            const checked = runMusicCheck(args.call);
            return checked.ok ? { note: `Checked: ${args.call} gives ${checked.value}`, result: { value: checked.value } } : { note: '', result: { error: checked.error } };
          }
          // The server never runs code. The snippet goes to the sandbox of the window that is asking, and the turn waits for what it printed.
          return { note: '', wait: { id: newId(), kind: 'code', language: args.language, code: args.code } };
        }
        case 'confidence_pick': {
          const fresh = again();
          if (!fresh || fresh.stepId !== place.stepId || !fresh.unjudged) return { note: '', refused: 'the learner has already seen how this item went (or has left it), so asking how sure they are would measure nothing.' };
          const named = toolCall.args.item_id;
          if (named && !place.itemIds.includes(named)) return { note: '', refused: `"${named}" is not the item in front of the learner.` };
          const earlier = tutorTurnsHere();
          if (earlier.some((m) => m.tools.some((t) => t.name === 'confidence_pick' && t.ok))) return { note: '', refused: 'the learner has already been asked how sure they are on this item.' };
          // Everything the learner has read on this item counts: the replies, and the notes the app put under them.
          // `notes` holds what the app has put under this turn so far, a snippet's output included.
          if (signalsCorrectness([...notes, so.shown].join('\n')) || earlier.some((m) => signalsCorrectness([m.text, ...m.notes].join('\n')))) {
            return { note: '', refused: 'you had already signaled how the answer did. Confidence collected after that is worthless, so the picker was not shown.' };
          }
          return { note: '', wait: { id: newId(), kind: 'confidence' } };
        }
        case 'show_widget': {
          const built = tutorWidgetAsset(toolCall.args, place.node.key);
          if (!built.ok) return { note: '', refused: built.error };
          const record: WidgetRecord = { id: `${threadId}.${newId()}`, nodeKey: place.node.key, prediction: null, state: newWidgetState() };
          return { note: '', result: record, show: widgetCard(db, place.skillId, toolCall.args, record)! };
        }
        case 'play_notation': {
          const problems = tutorNotationProblems(toolCall.args);
          if (problems.length > 0) return { note: '', refused: problems.slice(0, 3).join('; ') };
          const id = newId();
          return { note: '', result: { id }, show: { kind: 'notation', id, caption: toolCall.args.caption, view: notationView(toolCall.args.notation) } };
        }
        case 'speak': {
          // The server says nothing aloud and sends the words nowhere: the learner's window picks a voice on their own device.
          const id = newId();
          return { note: '', result: { id }, show: { kind: 'speech', id, text: toolCall.args.text, language: toolCall.args.language_code, rate: toolCall.args.rate } };
        }
        case 'open_sandbox': {
          // The server never runs code. The learner runs it, changed or not, in their window's sandbox; nothing comes back.
          const id = newId();
          return { note: '', result: { id }, show: { kind: 'sandbox', id, language: toolCall.args.language, code: toolCall.args.code, instructions_md: toolCall.args.instructions_md } };
        }
        case 'add_review_item': {
          const args = toolCall.args;
          if (args.node_id && args.node_id !== place.node.key) return { note: '', refused: `"${args.node_id}" is not the idea in front of the learner.` };
          const existingItems = db.select({ promptMd: tutorReviewItems.promptMd, status: tutorReviewItems.status }).from(tutorReviewItems).where(eq(tutorReviewItems.skillId, place.skillId)).all();
          const problems = checkAddedItem(args, existingItems);
          if (problems.length > 0) return { note: '', refused: problems.slice(0, 3).join('; ') };
          const id = db.transaction((tx) => storeAddedItem(tx, { profileId, skillId: place.skillId, nodeKey: place.node.key, lessonId: place.lessonId }, args, s.now(), newId));
          // Nothing is scheduled here. The question waits for its independent review, which decides.
          s.jobs.enqueue({ kind: 'tutor.review_item', profileId, ref: { kind: 'review_item', id }, params: { skillId: place.skillId }, priority: 3, reservedCalls: 1 });
          return { note: '', result: { id }, show: { kind: 'review_item', id, prompt_md: args.prompt_md, status: 'checking', reason: null } };
        }
        case 'save_note': {
          const text = toolCall.args.note;
          db.transaction((tx) => {
            tx.insert(tutorNotes).values({ ...stamp(s.now()), profileId, skillId: place.skillId, text }).run();
            // At most 50 a profile: the oldest make room.
            const extra = tx.select({ id: tutorNotes.id }).from(tutorNotes).where(eq(tutorNotes.profileId, profileId)).orderBy(desc(tutorNotes.createdAt), desc(tutorNotes.id)).all().slice(NOTE_CAP).map((n) => n.id);
            if (extra.length > 0) tx.delete(tutorNotes).where(inArray(tutorNotes.id, extra)).run();
          });
          return { note: `Noted for next time: “${text}”` };
        }
        case 'log_observation':
          db.insert(observations)
            .values({ ...stamp(s.now()), profileId, skillId: place.skillId, nodeKey: place.node.key, lessonId: place.lessonId, kind: toolCall.args.observation, detail: toolCall.args.detail, source: 'tutor' })
            .run();
          return { note: '' };
        case 'suggest_break':
          return { note: `A break of about ${toolCall.args.minutes} ${toolCall.args.minutes === 1 ? 'minute' : 'minutes'} might help.` };
        case 'mark_told':
          // A review question is told nothing: once it is graded its answer is already on screen.
          return lesson ? markTold(lesson, place, toolCall.args) : { note: '', refused: 'there is nothing to mark beside a review question.' };
      }
    };

    const abort = new AbortController();
    c.req.raw.signal.addEventListener('abort', () => abort.abort(), { once: true });
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (event: TutorEvent) => {
          try {
            controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
          } catch {
            /* the window went away; the turn still finishes and is stored */
          }
        };
        let record: TurnRecord | null = null;
        let asked: TutorAskDto | null = null;
        try {
          for (const note of notes) send({ type: 'tool', name: 'run_check', note });
          const run = runTutorTurn({ chat: live.chat, message, assistance, rules: place.rules, execute, stillThere, signal: abort.signal });
          let next = await run.next();
          while (!next.done) {
            if (next.value.type === 'tool') notes.push(next.value.note);
            if (next.value.type === 'error' && next.value.kind === 'rate_limited') s.pauseForRateLimit(next.value.resetsAt);
            // The question is put to the window once the turn is stored, so its answer always has a turn to follow.
            if (next.value.type === 'ask') asked = next.value.ask;
            else send(next.value);
            next = await run.next();
          }
          record = next.value;
        } catch (e) {
          send({ type: 'error', kind: 'process', message: e instanceof Error ? e.message : 'The tutor stopped unexpectedly.' });
        } finally {
          live.busy = false;
          live.lastUsed = Date.now();
          const ended = record?.ended ?? 'error';
          if (record) live.toolErrors = [...(answer ? live.toolErrors : []), ...record.toolErrors];
          // A conversation that failed is not reused: the next message starts a fresh one.
          if (ended !== 'done') s.tutor.close(threadId);
          else if (record?.awaiting) live.ask = { dto: record.awaiting, tool: record.awaiting.kind === 'confidence' ? 'confidence_pick' : 'run_check', stepId: place.stepId, at: Date.now() };
          if (db.select({ id: tutorThreads.id }).from(tutorThreads).where(eq(tutorThreads.id, threadId)).get()) {
            db.insert(tutorMessages)
              .values({ ...stamp(s.now()), threadId, skillId: place.skillId, role: 'tutor', text: record?.text ?? '', button: null, stepId: place.stepId, assistance, tools: record?.tools ?? [], notes, leakBlocked: record?.blocked ?? 0, ended })
              .run();
          }
          call.finish({
            status: ended === 'done' ? 'ok' : ended === 'cancelled' ? 'cancelled' : 'adapter_error',
            model: record?.model ?? null,
            usage: record ? { inputTokens: record.usage.inputTokens, outputTokens: record.usage.outputTokens } : null,
            response: { text: record?.text ?? '', tools: record?.tools ?? [], leak_blocked: record?.blocked ?? 0 },
            error: ended === 'done' ? null : `The turn ended: ${ended}.`,
          });
          if (asked && ended === 'done') send({ type: 'ask', ask: asked });
          controller.close();
        }
      },
      cancel() {
        abort.abort();
      },
    });
    return new Response(stream, { headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' } });
  }

  const readTurn = async (c: Context): Promise<TurnBody | null> => {
    const parsed = turnBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return null;
    const given = [parsed.data.text ? 1 : 0, parsed.data.button ? 1 : 0, parsed.data.answer ? 1 : 0].reduce((a, b) => a + b, 0);
    return given === 1 ? parsed.data : null;
  };
  const badTurn = (c: Context) => c.json({ error: 'Say something, or pick one of the buttons.' }, 400);

  // ---- Beside a lesson ----

  app.get('/api/lessons/:lessonId/tutor', (c) => {
    const own = ownLesson(c);
    if (!own) return noLesson(c);
    return c.json(threadDto(own.profileId, threadAt(own.lesson.id, ''), lessonNow(own.lesson), false));
  });

  // Starting over: the conversation and its messages go; observations it logged stay.
  app.delete('/api/lessons/:lessonId/tutor', (c) => {
    const own = ownLesson(c);
    if (!own) return noLesson(c);
    const thread = threadAt(own.lesson.id, '');
    if (thread) {
      if (s.tutor.get(thread.id)?.busy) return c.json({ error: 'The tutor is still answering.' }, 409);
      s.tutor.close(thread.id);
      db.delete(tutorThreads).where(eq(tutorThreads.id, thread.id)).run();
    }
    return c.json(threadDto(own.profileId, undefined, lessonNow(own.lesson), false));
  });

  app.post('/api/lessons/:lessonId/tutor', async (c) => {
    const body = await readTurn(c);
    const own = ownLesson(c);
    if (!own) return noLesson(c);
    if (!body) return badTurn(c);
    const { lesson } = own;
    const thread = threadAt(lesson.id, '');
    const live = thread ? s.tutor.get(thread.id) : undefined;
    const place = lessonNow(lesson, live && Date.now() - live.lastUsed <= SITTING_GAP_MS ? (Date.now() - live.sittingStart) / 60_000 : 0);
    if (!place) return c.json({ error: 'Start the lesson first.' }, 409);
    const glance = (): string => {
      const row = progressOfLesson(lesson.id);
      return row ? `${row.stepIndex}:${row.updatedAt}:${row.completedAt}:${JSON.stringify(row.state)}` : '';
    };
    return runTurn(c, place, body, () => lessonNow(lesson), glance, lesson);
  });

  // ---- Beside a review question ----

  app.get('/api/reviews/:id/tutor', (c) => {
    const row = ownSitting(c);
    if (!row) return noSitting(c);
    const place = reviewPlace(db, row, 0);
    return c.json(threadDto(row.profileId, place ? threadAt(place.lessonId, place.reviewKey) : undefined, place, true));
  });

  // Starting over beside a review question: what was said about this question goes.
  app.delete('/api/reviews/:id/tutor', (c) => {
    const row = ownSitting(c);
    if (!row) return noSitting(c);
    const place = reviewPlace(db, row, 0);
    const thread = place ? threadAt(place.lessonId, place.reviewKey) : undefined;
    if (place && thread) {
      if (s.tutor.get(thread.id)?.busy) return c.json({ error: 'The tutor is still answering.' }, 409);
      s.tutor.close(thread.id);
      db.delete(tutorMessages).where(and(eq(tutorMessages.threadId, thread.id), eq(tutorMessages.stepId, place.stepId))).run();
    }
    return c.json(threadDto(row.profileId, thread, place, true));
  });

  app.post('/api/reviews/:id/tutor', async (c) => {
    const body = await readTurn(c);
    const row = ownSitting(c);
    if (!row) return noSitting(c);
    if (!body) return badTurn(c);
    const first = reviewPlace(db, row, 0);
    if (!first) return c.json({ error: 'There is no review question on screen to ask about.' }, 409);
    const thread = threadAt(first.lessonId, first.reviewKey);
    const live = thread ? s.tutor.get(thread.id) : undefined;
    const place = live && Date.now() - live.lastUsed <= SITTING_GAP_MS ? (reviewPlace(db, row, (Date.now() - live.sittingStart) / 60_000) ?? first) : first;
    const glance = (): string => {
      const now = db.select({ state: reviewSessions.state, endedAt: reviewSessions.endedAt, updatedAt: reviewSessions.updatedAt }).from(reviewSessions).where(eq(reviewSessions.id, row.id)).get();
      return now ? `${now.updatedAt}:${now.endedAt}:${JSON.stringify(now.state)}` : '';
    };
    return runTurn(c, place, body, () => sittingNow(row.id), glance, null);
  });

  // ---- What the tutor keeps, and what it drew ----

  app.delete('/api/tutor/notes/:id', (c) => {
    const profileId = activeProfileId(c);
    const note = db.select().from(tutorNotes).where(eq(tutorNotes.id, c.req.param('id') ?? '')).get();
    if (!profileId || note?.profileId !== profileId) return c.json({ error: 'No such note.' }, 404);
    db.delete(tutorNotes).where(eq(tutorNotes.id, note.id)).run();
    return c.json({ ok: true });
  });

  app.delete('/api/tutor/review-items/:id', (c) => {
    const profileId = activeProfileId(c);
    const item = db.select().from(tutorReviewItems).where(eq(tutorReviewItems.id, c.req.param('id') ?? '')).get();
    if (!profileId || item?.profileId !== profileId || item.status === 'removed') return c.json({ error: 'No such review question.' }, 404);
    db.transaction((tx) => removeAddedItem(tx, item, s.now()));
    return c.json({ ok: true });
  });

  // What the learner did inside a widget the tutor showed: the prediction first, then the widget's own inputs.
  app.post('/api/tutor/widgets/:id', async (c) => {
    const parsed = z.union([z.strictObject({ prediction: z.string().trim().max(600) }), z.strictObject({ input: widgetInputSchema })]).safeParse(await c.req.json().catch(() => null));
    const profileId = activeProfileId(c);
    const id = c.req.param('id') ?? '';
    const thread = db.select().from(tutorThreads).where(eq(tutorThreads.id, id.split('.')[0] ?? '')).get();
    const none = () => c.json({ error: 'No such widget.' }, 404);
    if (!profileId || thread?.profileId !== profileId) return none();
    if (!parsed.success) return c.json({ error: 'That does not fit this widget.' }, 400);
    // A widget drawn on an earlier step stays shut while the step on screen is the learner's to try first.
    const lessonRow = thread.reviewKey ? undefined : db.select().from(lessons).where(eq(lessons.id, thread.lessonId)).get();
    const here = thread.reviewKey ? sittingNow(thread.reviewKey) : lessonRow ? lessonNow(lessonRow) : null;
    if (here?.assistance === 'after_grading') return c.json({ error: 'This opens again once you have answered the question on screen.' }, 409);
    for (const m of db.select().from(tutorMessages).where(eq(tutorMessages.threadId, thread.id)).all()) {
      const at = m.tools.findIndex((t) => t.ok && t.name === 'show_widget' && (t.result as WidgetRecord | undefined)?.id === id);
      if (at === -1) continue;
      const tool = m.tools[at]!;
      const args = tool.args as ToolArgs<'show_widget'>;
      const record = tool.result as WidgetRecord;
      const built = tutorWidgetAsset(args, record.nodeKey);
      if (!built.ok) return none();
      let next: WidgetRecord;
      if ('prediction' in parsed.data) {
        if (record.prediction !== null) return c.json({ error: 'Your prediction is already in.' }, 409);
        next = { ...record, prediction: parsed.data.prediction };
      } else {
        // Nothing of the widget exists for the learner until they have answered its question.
        if (record.prediction === null) return c.json({ error: 'Say what you expect first.' }, 409);
        const result = applyWidgetInput(built.asset, record.state, parsed.data.input);
        if (!result.ok) return c.json({ error: result.error }, 409);
        next = { ...record, state: result.state };
      }
      db.update(tutorMessages).set({ tools: m.tools.map((t, i) => (i === at ? { ...t, result: next } : t)), updatedAt: s.now() }).where(eq(tutorMessages.id, m.id)).run();
      return c.json(widgetCard(db, m.skillId, args, next));
    }
    return none();
  });
}
