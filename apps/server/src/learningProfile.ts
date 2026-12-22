// "How you learn" (spec/07): part 1 of the one-time assessment and the profile it starts. The
// profile is usable the moment the questionnaire is saved, with safe defaults set by code; one AI
// call then words the summary and the playbook. Nothing here gates a lesson.
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  ACCOMMODATIONS,
  activeProfile,
  adaptationViews,
  ACTIVITY_MARKS,
  basisStale,
  mergeBasis,
  mismatchCandidates,
  mismatchWords,
  summaryBasis,
  teachingChoices,
  ASSESSMENT_PRNG,
  buildLookback,
  buildPart2,
  buildPart3,
  checkIntake,
  codeReplyLines,
  computeMetrics,
  currentTraits,
  decideAdaptation,
  defaultPlaybook,
  DRIVERS,
  experimentViews,
  FIT_RULES,
  FOCUS_MINUTES,
  FORMAT_ITEMS,
  intakeSchema,
  JobCancelled,
  JobPaused,
  lookbackAsDelayed,
  markForWording,
  markReplyWriting,
  newestNotes,
  TRAIT_NOTE_MAX_CHARS,
  noteFacts,
  noteReplyJobParams,
  noteReplyTask,
  noteToAnswer,
  MAX_REPAIRS,
  awaitingWords,
  explainJobParams,
  explainsIn,
  profileExplainTask,
  refuseReply,
  refuseWording,
  replyAwaited,
  suggestionWaits,
  unmarkReply,
  lookbackResponsesSchema,
  lookbackState,
  LOOKBACK_MARKS,
  LOOKBACK_MINUTES,
  LOOKBACK_TITLE,
  part2ResponsesSchema,
  part3ResponsesSchema,
  profileAnalyzeTask,
  profileComplete,
  publicLookback,
  SESSION_RULES,
  statusLabel,
  TRAIT_RULES,
  TRAITS,
  traitsFromIntake,
  withAssessment,
  withLookback,
  type ActivityDto,
  type ActivityPart,
  type BehaviorEvidence,
  type AssessmentMetrics,
  type HowYouLearnDto,
  type LookbackPlan,
  type LookbackPutAway,
  type LookbackState,
  type NoteReplyDto,
  type NoteRow,
  type Part2Plan,
  type Part2Responses,
  type Part3Plan,
  type Part3Responses,
  type ProfileRow,
} from '@pace/core';
import { adaptations, and, assessments, desc, eq, inArray, generationJobs, learnerProfiles, newId, profiles, stamp, taskInstances, traitNotes, type Db, type IntakeJson, type JobStatus, type NoteFactsJson, type TraitId } from '@pace/db';
import type { Services } from './services';
import { CALLS_PER_TASK, runJobTask } from './skills';

/** A job that words this profile's suggestions and has not ended: queued, running, or waiting for a limit. */
const explainJob = (db: Db, profileId: string, states: JobStatus[] = ['queued', 'running', 'paused']): boolean =>
  db.select({ id: generationJobs.id }).from(generationJobs).where(and(eq(generationJobs.kind, 'profile.explain'), eq(generationJobs.profileId, profileId), inArray(generationJobs.status, states))).get() !== undefined;

/** The job kind that words the reply to a note. One is under way at a time for a profile; a note left meanwhile is answered next. */
const REPLY_JOB = 'profile.reply';
/** A reply job of this profile that has not ended, other than the one named. */
const replyJob = (db: Db, profileId: string, states: JobStatus[] = ['queued', 'running', 'paused'], except?: string): boolean =>
  db.select({ id: generationJobs.id }).from(generationJobs).where(and(eq(generationJobs.kind, REPLY_JOB), eq(generationJobs.profileId, profileId), inArray(generationJobs.status, states))).all().some((j) => j.id !== except);

/**
 * Has the engine word the reply to the next note that waits for one: one job, one note, one call.
 * Nothing is queued while a reply job of this profile is queued, running or waiting for a limit, for
 * a learner taught in a language other than English (the checks read English), or within an hour of
 * an attempt that ended without an answer. `except` is the job that is just ending and asks for the next.
 */
function queueReply(s: Pick<Services, 'db' | 'jobs' | 'now'>, profile: { id: string; instructionLanguage: string }, except?: string): void {
  if (!explainsIn(profile.instructionLanguage) || replyJob(s.db, profile.id, undefined, except)) return;
  const note = noteToAnswer(s.db, profile.id, s.now());
  if (!note) return;
  markReplyWriting(s.db, note, s.now());
  s.jobs.enqueue({ kind: REPLY_JOB, profileId: profile.id, ref: { kind: 'profile', id: profile.id }, params: { noteId: note.id }, priority: 0, reservedCalls: CALLS_PER_TASK });
}

/** A note's reply as the page shows it: the app's own lines, and the engine's words once they have passed the checks. */
function replyOf(note: NoteRow): NoteReplyDto | null {
  if (!note.reply) return null;
  const e = note.reply.engine;
  return { at: note.reply.at, lines: codeReplyLines(note.reply.facts), engine: e?.state === 'written' ? { read: e.read, yourSay: e.your_say } : null };
}

const NOT_WRITTEN = 'The summary couldn\'t be written this time. Your answers are saved and already shape your lessons; you can ask for the summary again.';
const FORM = {
  formatItems: FORMAT_ITEMS.map(({ id, text }) => ({ id, text })),
  drivers: DRIVERS.map(({ id, label }) => ({ id, label })),
  accommodations: ACCOMMODATIONS.map(({ id, label }) => ({ id, label })),
  focusMinutes: [...FOCUS_MINUTES],
};

const ACTIVITIES: { part: ActivityPart; title: string; minutes: number }[] = [
  { part: 'memory', title: 'Words and patterns', minutes: 5 },
  { part: 'pairs', title: 'Symbols and words', minutes: 4 },
];
type AssessmentRow = typeof assessments.$inferSelect;
/** The newest finished run of one activity. */
const latestDone = (db: Db, profileId: string, part: ActivityPart): AssessmentRow | undefined =>
  db.select().from(assessments).where(and(eq(assessments.profileId, profileId), eq(assessments.part, part), eq(assessments.status, 'done'))).orderBy(desc(assessments.endedAt), desc(assessments.id)).get();

/** Every look-back row of a profile: runs, and the ones put away from Today. */
const lookbackRows = (db: Db, profileId: string): AssessmentRow[] => db.select().from(assessments).where(and(eq(assessments.profileId, profileId), eq(assessments.part, 'delayed'))).all();

/** Where the later look-back stands for this profile's newest "Symbols and words" run. */
export function lookbackFor(db: Db, profileId: string, now: number): LookbackState {
  return lookbackState(latestDone(db, profileId, 'pairs'), lookbackRows(db, profileId), now);
}

/**
 * The metrics from the newest finished run of each activity, and from the look-back that belongs to
 * the newest "Symbols and words" run. A look-back at an earlier run is left out: its symbols are not these.
 */
function metricsNow(db: Db, profileId: string): AssessmentMetrics {
  const part2 = latestDone(db, profileId, 'memory');
  const part3 = latestDone(db, profileId, 'pairs');
  const later = part3
    ? lookbackRows(db, profileId)
        .filter((r) => r.status === 'done' && (r.plan as LookbackPlan).sourceId === part3.id)
        .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))[0]
    : undefined;
  return computeMetrics({
    ...(part2 ? { part2: { plan: part2.plan as Part2Plan, responses: part2.responses as Part2Responses } } : {}),
    ...(part3 ? { part3: { plan: part3.plan as Part3Plan, responses: part3.responses as Part3Responses } } : {}),
    ...(later ? { delayedLater: { plan: later.plan as LookbackPlan, responses: later.responses as Part3Responses } } : {}),
  });
}

/** What a trait's status rests on, as a count in plain words. */
function evidenceLine(id: TraitId, e: BehaviorEvidence): string | null {
  const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
  // Ten are needed before the app says anything; past that, it is the lean being clear that settles it, not a count.
  if (id === 'calibration') return e.rated ? `${count(e.rated, 'answer', 'answers')} with a “how sure” pick so far${e.rated < TRAIT_RULES.calibration_min_items ? `; it takes at least ${TRAIT_RULES.calibration_min_items}` : ''}.` : null;
  if (id === 'challenge') return e.encodedNodes ? `${count(e.encodedNodes, 'idea', 'ideas')} met in lessons so far; ${TRAIT_RULES.challenge_min_nodes} settle it.` : null;
  if (id === 'retention')
    return e.reviews ? `${count(e.reviews, 'review', 'reviews')} so far${e.usableReviews < FIT_RULES.minUsable ? `; ${e.usableReviews} of them came a day or more after the one before, and the timing check needs ${FIT_RULES.minUsable} of those` : ''}.` : null;
  if (id === 'session_shape') return e.sittings ? `${count(e.sittings, 'study session', 'study sessions')} so far${e.sittings < SESSION_RULES.minSittings ? `; ${SESSION_RULES.minSittings} settle it` : ''}.` : null;
  return null;
}

/** The facts a reply to a note on this trait rests on, as the trait stands now. */
function factsFor(db: Db, row: ProfileRow, traitId: TraitId): NoteFactsJson {
  const { traits, evidence } = currentTraits(db, row);
  const counted = experimentViews(db, row.profileId).find((x) => x.trait === traitId)?.line ?? evidenceLine(traitId, evidence);
  return noteFacts(TRAITS.find((t) => t.id === traitId)!, traits[traitId], counted, suggestionWaits(db, row.profileId, traitId));
}

function view(db: Db, profileId: string, now: number): HowYouLearnDto {
  const row = activeProfile(db, profileId);
  if (!row) return { assessed: false, form: FORM, intake: null, summary: { state: 'none', md: null, error: null }, playbook: [], traits: [], complete: false, proposals: [], changes: [], history: [], wordingUnderWay: false, replyUnderWay: false, mismatches: [], activities: [], lookBack: null };
  const look = lookbackFor(db, profileId, now);
  const { traits, evidence } = currentTraits(db, row);
  const trials = experimentViews(db, profileId);
  const notes = newestNotes(db, profileId);
  const log = adaptationViews(db, profileId);
  return {
    assessed: true,
    form: FORM,
    intake: row.intake,
    summary: { state: row.status === 'analyzing' ? 'writing' : row.status === 'failed' ? 'failed' : 'ready', md: row.summaryMd, error: row.error },
    playbook: [...row.playbook.directives.map((d) => d.text), ...row.playbook.accommodation_notes],
    traits: TRAITS.map((t) => ({
      id: t.id,
      title: t.title,
      core: t.core,
      status: traits[t.id].status,
      statusLabel: statusLabel(traits[t.id].status),
      plain: traits[t.id].plain_language,
      // An experiment's readout where there is one: sample sizes in words, never a p-value.
      evidence: trials.find((x) => x.trait === t.id)?.line ?? evidenceLine(t.id, evidence),
      note: ((n) => (n ? { text: n.note, at: n.createdAt, reply: replyOf(n) } : null))(notes.find((n) => n.traitId === t.id)),
    })),
    complete: profileComplete(traits),
    proposals: log.filter((a) => a.status === 'proposed'),
    changes: log.filter((a) => a.status === 'applied'),
    history: log,
    // Only while the words are really on their way. A job held back by a limit may wait for hours, and the page is not to keep asking.
    wordingUnderWay: explainJob(db, profileId, ['queued', 'running']) && db.select({ wording: adaptations.wording, status: adaptations.status }).from(adaptations).where(eq(adaptations.profileId, profileId)).all().some((a) => a.status === 'proposed' && a.wording?.state === 'writing'),
    // The same for the reply to a note: only while a job is really writing one.
    replyUnderWay: replyJob(db, profileId, ['queued', 'running']) && notes.some((n) => n.reply?.engine?.state === 'writing'),
    // A model's kinder wording where it has written one for this very disagreement; what it means for lessons is always code's, so it is true now.
    mismatches: mismatchCandidates(db, row).map((c) => {
      const words = mismatchWords(c, teachingChoices(db, profileId).primary_format);
      return { id: c.id, message: row.mismatches?.find((m) => m.candidate_id === c.id)?.message_md ?? words.message, implication: words.implication };
    }),
    activities: ACTIVITIES.map((a) => ({ ...a, done: latestDone(db, profileId, a.part) !== undefined })),
    lookBack: look.state === 'none' ? null : { state: look.state, opensAt: look.state === 'waiting' ? look.opensAt : null, title: LOOKBACK_TITLE, minutes: LOOKBACK_MINUTES },
  };
}

export function registerLearningProfileJobs(s: Pick<Services, 'db' | 'jobs' | 'tasks' | 'pauseForRateLimit' | 'now'>): void {
  // The engine words the reply to one note. Code's own reply is on the page meanwhile, and stays if this fails.
  s.jobs.register(REPLY_JOB, async (ctx) => {
    const profileId = ctx.job.profileId;
    const params = noteReplyJobParams.safeParse(ctx.job.params);
    const profile = profileId ? s.db.select().from(profiles).where(eq(profiles.id, profileId)).get() : undefined;
    if (!profile || !params.success) return;
    const { noteId } = params.data;
    // Replaced by a newer note, taken back, or its learner is no longer taught in English: no call. The next note is asked about.
    // A note is found only if it is this profile's: a job from an imported file cannot name anybody else's.
    const note = replyAwaited(s.db, profile.id, noteId);
    if (!note || !explainsIn(profile.instructionLanguage)) {
      unmarkReply(s.db, profile.id, noteId);
      queueReply(s, profile, ctx.job.id);
      return;
    }
    const key = `${ctx.job.id}:reply`;
    // The hour's wait after an attempt that got no answer runs from the attempt, not from when the job was queued:
    // a job may have waited hours for a limit before it gets here.
    markReplyWriting(s.db, note, s.now());
    try {
      await runJobTask(s, ctx, noteReplyTask, { profileId: profile.id, ref: { kind: 'profile', id: profile.id }, params: { noteId } }, key);
    } catch (e) {
      // Held back by the plan's limit or the daily cap: the job waits and is picked up again. Cancelled: it stops.
      if (e instanceof JobPaused || e instanceof JobCancelled) throw e;
      const run = s.db.select({ attempts: taskInstances.attempts }).from(taskInstances).where(eq(taskInstances.idempotencyKey, key)).get();
      // The engine could not be reached. That says nothing about the words: the note stays marked, nothing more is
      // asked for an hour (for this note or the next), and the learner sees no error. The reason is in the call log.
      // (`attempts` counts replies that came back and were checked. Two refused and then no answer is two, not three.)
      if ((run?.attempts ?? 0) <= MAX_REPAIRS) {
        const still = replyAwaited(s.db, profile.id, noteId);
        if (still) markReplyWriting(s.db, still, s.now());
        return;
      }
      // The model answered every time and the checks refused every answer: code's reply stays for good.
      refuseReply(s.db, profile.id, noteId);
    }
    // A note replaced while its reply was being written got none; its mark comes off. Then the next note that waits.
    unmarkReply(s.db, profile.id, noteId);
    queueReply(s, profile, ctx.job.id);
  });
  // The engine words the suggestions that are waiting. Code's own wording is on the page meanwhile, and stays if this fails.
  s.jobs.register('profile.explain', async (ctx) => {
    const profileId = ctx.job.profileId;
    const params = explainJobParams.safeParse(ctx.job.params);
    if (!profileId || !params.success) return;
    // Every suggestion it was for has been answered, taken back or replaced since: nothing to write, and no call.
    if (awaitingWords(s.db, params.data.rows).length === 0) return;
    const key = `${ctx.job.id}:explain`;
    try {
      await runJobTask(s, ctx, profileExplainTask, { profileId, ref: { kind: 'profile', id: profileId }, params: params.data }, key);
    } catch (e) {
      // Held back by the plan's limit or the daily cap: the job waits and is picked up again. Cancelled: it stops.
      if (e instanceof JobPaused || e instanceof JobCancelled) throw e;
      // The model answered every time and the checks refused every answer: code's wording stays for good.
      // Anything else (the engine was signed out, offline, timed out) says nothing about the words; the
      // suggestions stay marked, and are asked about again when somebody looks after an hour. Either
      // way the learner sees no error, and the real reason is in the call log.
      const run = s.db.select({ attempts: taskInstances.attempts }).from(taskInstances).where(eq(taskInstances.idempotencyKey, key)).get();
      if ((run?.attempts ?? 0) > MAX_REPAIRS) refuseWording(s.db, params.data.rows);
    }
  });
  s.jobs.register('profile.analyze', async (ctx) => {
    const id = ctx.job.refId;
    try {
      await runJobTask(s, ctx, profileAnalyzeTask, { profileId: ctx.job.profileId, ref: { kind: 'learner_profile', id } }, `${ctx.job.id}:analyze`);
    } catch (e) {
      if (e instanceof JobPaused) throw e;
      // The real reason can quote the learner's answers; it stays in the call log.
      s.db.update(learnerProfiles).set({ status: 'failed', error: NOT_WRITTEN, updatedAt: Date.now() }).where(and(eq(learnerProfiles.id, id), eq(learnerProfiles.status, 'analyzing'))).run();
      throw e;
    }
  });
}

export function registerLearningProfileRoutes(app: Hono, s: Services, activeProfileId: (c: Context) => string | null): void {
  const { db } = s;
  const person = (c: Context) => {
    const id = activeProfileId(c);
    return id ? db.select().from(profiles).where(eq(profiles.id, id)).get() : undefined;
  };
  const none = (c: Context) => c.json({ error: 'Pick a profile first.' }, 400);
  const analyze = (row: ProfileRow): void => {
    db.update(learnerProfiles).set({ summaryBasis: mergeBasis(row.summaryBasis, summaryBasis(db, row)) }).where(eq(learnerProfiles.id, row.id)).run();
    s.jobs.enqueue({ kind: 'profile.analyze', profileId: row.profileId, ref: { kind: 'learner_profile', id: row.id }, params: {}, priority: 0, reservedCalls: 3 });
  };

  app.get('/api/learning-profile', (c) => {
    const profile = person(c);
    if (!profile) return none(c);
    // The summary is written again when a trait has settled, or an experiment has reached a verdict, since it was
    // last written (spec/07 §7.9). It happens here, when the learner looks, so a change nobody reads costs no AI call.
    const row = activeProfile(db, profile.id);
    if (row && row.status === 'active') {
      const basis = summaryBasis(db, row);
      // A summary from before this was tracked is taken as up to date, rather than rewritten for every profile at once.
      if (row.summaryBasis === null) db.update(learnerProfiles).set({ summaryBasis: basis }).where(eq(learnerProfiles.id, row.id)).run();
      else if (basisStale(row.summaryBasis, basis)) {
        db.update(learnerProfiles).set({ status: 'analyzing', error: null, updatedAt: s.now() }).where(eq(learnerProfiles.id, row.id)).run();
        analyze(row);
      }
    }
    // A suggestion waiting with no words of the engine's gets them now that somebody is looking: one job for all
    // of them, never a second while one is queued, running or waiting for a limit, and never again for one that
    // has them or whose words were refused. Only for a learner taught in English: the checks on the words read English.
    if (row && explainsIn(profile.instructionLanguage) && !explainJob(db, profile.id)) {
      const words = markForWording(db, profile.id, s.now());
      if (words) s.jobs.enqueue({ kind: 'profile.explain', profileId: profile.id, ref: { kind: 'profile', id: profile.id }, params: words, priority: 0, reservedCalls: CALLS_PER_TASK });
    }
    if (row) {
      // A note from before replies existed, or from an imported file (whose replies are dropped), gets the app's own
      // reply now, from what the app has recorded today. Then the engine is asked about the next note that waits.
      for (const note of newestNotes(db, profile.id)) if (!note.reply) db.update(traitNotes).set({ reply: { at: s.now(), facts: factsFor(db, row, note.traitId), engine: null } }).where(eq(traitNotes.id, note.id)).run();
      queueReply(s, profile);
    }
    return c.json(view(db, profile.id, s.now()));
  });

  // Part 1: the questionnaire. Saving it again later makes a new version; nothing else is lost.
  app.post('/api/learning-profile/intake', async (c) => {
    const parsed = z.object({ intake: intakeSchema }).safeParse(await c.req.json().catch(() => null));
    const profile = person(c);
    if (!profile) return none(c);
    if (!parsed.success) return c.json({ error: 'Some answers are missing or out of range.', issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).slice(0, 10) }, 400);
    const intake: IntakeJson = parsed.data.intake;
    const issues = checkIntake(intake);
    if (issues.length > 0) return c.json({ error: 'Some answers are missing.', issues }, 400);
    const previous = activeProfile(db, profile.id);
    if (previous?.status === 'analyzing') return c.json({ error: 'Your summary is still being written. Change your answers once it is ready.' }, 409);
    const now = s.now();
    const traits = traitsFromIntake(intake);
    const meta = stamp(now);
    db.transaction((tx) => {
      tx.insert(assessments).values({ ...stamp(now), profileId: profile.id, part: 'intake', status: 'done', responses: intake, endedAt: now }).run();
      tx.insert(learnerProfiles)
        .values({ ...meta, profileId: profile.id, version: (previous?.version ?? 0) + 1, status: 'analyzing', intake, metrics: previous?.metrics ?? null, traits, playbook: defaultPlaybook(traits), summaryMd: null, error: null })
        .run();
      // Accommodations are the learner's to set: they take effect at once, everywhere (spec/07 §7.8).
      const has = (id: string): boolean => intake.accommodations.includes(id);
      tx.update(profiles)
        .set({
          settings: {
            ...profile.settings,
            extendedTime: has('extended_time'),
            dyslexiaFont: has('dyslexia_friendly_font'),
            reducedMotion: has('reduced_motion'),
            focusProfile: has('focus_profile'),
            momentumLines: intake.momentum_lines,
            // Unticking it undoes what ticking it did; a size chosen in Settings without it is left alone.
            textScale: has('larger_text') ? Math.max(profile.settings.textScale ?? 1, 1.15) : previous?.intake.accommodations.includes('larger_text') ? 1 : profile.settings.textScale,
          },
          dailyMinutesDefault: intake.daily_minutes,
          revision: profile.revision + 1,
          updatedAt: now,
        })
        .where(eq(profiles.id, profile.id))
        .run();
    });
    analyze(activeProfile(db, profile.id)!);
    return c.json(view(db, profile.id, s.now()), 201);
  });

  // Parts 2 and 3: a short memory activity, run in the browser from a plan made here. Starting one
  // again (after leaving the page, or as a retake) always makes new content from a new seed.
  app.post('/api/learning-profile/activities/:part/start', (c) => {
    const profile = person(c);
    if (!profile) return none(c);
    const part = c.req.param('part');
    if (part !== 'memory' && part !== 'pairs' && part !== 'delayed') return c.json({ error: 'No such activity.' }, 404);
    if (!activeProfile(db, profile.id)) return c.json({ error: 'Answer the questions first; the activities come after.' }, 409);
    const now = s.now();
    // The later look-back: only once it has opened, and once for each run of "Symbols and words".
    const look = part === 'delayed' ? lookbackFor(db, profile.id, now) : null;
    if (look && look.state !== 'ready') {
      return c.json({ error: look.state === 'done' ? 'You have already done this look back.' : look.state === 'waiting' ? 'This look back opens about a day after “Symbols and words”. It is not time yet.' : 'Do “Symbols and words” first; the look back comes a day after it.' }, 409);
    }
    db.update(assessments)
      .set({ status: 'skipped', endedAt: now, updatedAt: now })
      .where(and(eq(assessments.profileId, profile.id), eq(assessments.part, part), eq(assessments.status, 'in_progress')))
      .run();
    const seed = newId();
    const memory = latestDone(db, profile.id, 'memory');
    const meta = stamp(now);
    const slow = profile.settings.extendedTime === true;
    if (part === 'delayed') {
      // Nothing is studied again: the plan is the one the learner met, kept here with the answers. The browser gets the symbols only.
      const source = latestDone(db, profile.id, 'pairs')!;
      const plan = buildLookback(seed, source.id, source.plan as Part3Plan);
      db.insert(assessments).values({ ...meta, profileId: profile.id, part, status: 'in_progress', seed, prng: ASSESSMENT_PRNG, plan, responses: null, endedAt: null }).run();
      const dto: ActivityDto = { id: meta.id, part, plan: publicLookback(plan), slow };
      return c.json(dto, 201);
    }
    const plan = part === 'memory' ? buildPart2(seed) : buildPart3(seed, (memory?.plan as Part2Plan | undefined)?.words ?? []);
    db.insert(assessments).values({ ...meta, profileId: profile.id, part, status: 'in_progress', seed, prng: ASSESSMENT_PRNG, plan, responses: null, endedAt: null }).run();
    const dto: ActivityDto = part === 'memory' ? { id: meta.id, part, plan: plan as Part2Plan, slow } : { id: meta.id, part, plan: plan as Part3Plan, slow, askWordList: memory !== undefined };
    return c.json(dto, 201);
  });

  // A milestone of a run, timed here: the delays for the look-backs come from these, never from the browser.
  // The first report of a milestone stands, so a request sent twice cannot move it.
  app.post('/api/learning-profile/activities/:id/marks/:mark', (c) => {
    const profile = person(c);
    if (!profile) return none(c);
    const row = db.select().from(assessments).where(eq(assessments.id, c.req.param('id') ?? '')).get();
    if (!row || row.profileId !== profile.id || (row.part !== 'memory' && row.part !== 'pairs' && row.part !== 'delayed')) return c.json({ error: 'No such activity.' }, 404);
    const mark = (row.part === 'delayed' ? LOOKBACK_MARKS : ACTIVITY_MARKS[row.part]).find((m) => m === c.req.param('mark'));
    if (!mark) return c.json({ error: 'No such milestone.' }, 404);
    if (row.status !== 'in_progress') return c.json({ error: 'That activity is over.' }, 409);
    const now = s.now();
    if (row.marks?.[mark] === undefined) db.update(assessments).set({ marks: { ...row.marks, [mark]: now }, updatedAt: now }).where(eq(assessments.id, row.id)).run();
    return c.json({ ok: true });
  });

  // The activity is over: score it in code, work out the metrics, and make a new profile version.
  app.post('/api/learning-profile/activities/:id/finish', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { responses?: unknown } | null;
    const profile = person(c);
    if (!profile) return none(c);
    const row = db.select().from(assessments).where(eq(assessments.id, c.req.param('id') ?? '')).get();
    if (!row || row.profileId !== profile.id || (row.part !== 'memory' && row.part !== 'pairs' && row.part !== 'delayed')) return c.json({ error: 'No such activity.' }, 404);
    if (row.status !== 'in_progress') return c.json({ error: 'That activity has already been saved, or was left unfinished. Start it again to redo it.' }, 409);
    const previous = activeProfile(db, profile.id);
    if (!previous) return c.json({ error: 'Answer the questions first; the activities come after.' }, 409);
    const parsed = row.part === 'memory' ? part2ResponsesSchema.safeParse(body?.responses) : row.part === 'pairs' ? part3ResponsesSchema.safeParse(body?.responses) : lookbackResponsesSchema.safeParse(body?.responses);
    if (!parsed.success) return c.json({ error: 'Those answers could not be read.', issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).slice(0, 10) }, 400);
    const now = s.now();
    const memory = latestDone(db, profile.id, 'memory');
    const between = (from: number | undefined | null, to: number | undefined | null): number | null => (from == null || to == null ? null : Math.max(0, to - from));
    let responses: Part2Responses | Part3Responses;
    if (row.part === 'delayed') {
      // Each delay runs from the end of its own learning to the moment its look-back began, by the app's own clock.
      // A look-back whose start was not timed counts from when the run was opened. A delay that cannot be known stays unknown.
      const plan = row.plan as LookbackPlan;
      const source = db.select().from(assessments).where(eq(assessments.id, plan.sourceId)).get();
      const listed = JSON.stringify(plan.part2Words);
      const wordRun = db
        .select()
        .from(assessments)
        .where(and(eq(assessments.profileId, profile.id), eq(assessments.part, 'memory'), eq(assessments.status, 'done')))
        .orderBy(desc(assessments.endedAt), desc(assessments.id))
        .all()
        .find((r) => JSON.stringify((r.plan as Part2Plan).words) === listed);
      const given = parsed.data as z.infer<typeof lookbackResponsesSchema>;
      responses = lookbackAsDelayed({ ...given, flags: { ...given.flags, accommodations: previous.intake.accommodations } }, plan, {
        wordDelayMs: between(wordRun?.marks?.words_done, row.marks?.words_recall ?? row.createdAt),
        pairDelayMs: between(source?.marks?.pairs_done ?? source?.endedAt, row.marks?.pairs_recall ?? row.createdAt),
      });
    } else {
      // What was declared comes from the profile, and the delays from the app's own clock, not from the browser.
      const given = parsed.data as Part2Responses | Part3Responses;
      responses = { ...given, flags: { ...given.flags, accommodations: previous.intake.accommodations } } as Part2Responses | Part3Responses;
    }
    if (row.part !== 'delayed' && 'delayed' in responses && responses.delayed) {
      // Each delay runs from the end of its own learning to the start of its own look-back. One that was not
      // timed stays unknown rather than being guessed.
      responses.delayed = {
        ...responses.delayed,
        words: memory ? responses.delayed.words : [],
        wordDelayMs: memory ? between(memory.marks?.words_done, row.marks?.words_recall) : null,
        pairDelayMs: between(row.marks?.pairs_done, row.marks?.pairs_recall),
      };
    }
    db.update(assessments).set({ responses, status: 'done', endedAt: now, updatedAt: now }).where(eq(assessments.id, row.id)).run();

    const metrics = metricsNow(db, profile.id);
    // The look-back adds an early hint to "When to review", and only while the learner's own reviews have not settled it.
    const traits = withLookback(withAssessment(previous.traits, metrics, previous.intake), row.part === 'delayed' ? metrics : null);
    const sameChunk = traits.working_memory.value.recommended_chunk_size === previous.traits.working_memory.value.recommended_chunk_size;
    const meta = stamp(now);
    db.transaction((tx) => {
      tx.insert(learnerProfiles)
        .values({
          ...meta,
          profileId: profile.id,
          version: previous.version + 1,
          status: 'analyzing',
          intake: previous.intake,
          metrics,
          traits,
          // The playbook's wording follows the summary; until then its first rule must not contradict the new chunk size.
          playbook: sameChunk ? previous.playbook : defaultPlaybook(traits),
          summaryMd: previous.summaryMd,
          error: null,
        })
        .run();
      tx.update(profiles).set({ revision: profile.revision + 1, updatedAt: now }).where(eq(profiles.id, profile.id)).run();
    });
    analyze(activeProfile(db, profile.id)!);
    return c.json(view(db, profile.id, s.now()));
  });

  // "Not now" on Today's line for the look-back: it leaves Today for good. The "How you learn" page still offers it.
  app.post('/api/learning-profile/look-back/later', (c) => {
    const profile = person(c);
    if (!profile) return none(c);
    const now = s.now();
    const look = lookbackFor(db, profile.id, now);
    if (look.state !== 'ready') return c.json({ error: 'There is no look back to put away.' }, 409);
    if (!look.putAway) {
      const plan: LookbackPutAway = { sourceId: latestDone(db, profile.id, 'pairs')!.id, putAway: true };
      db.insert(assessments).values({ ...stamp(now), profileId: profile.id, part: 'delayed', status: 'skipped', seed: null, prng: null, plan, responses: null, endedAt: now }).run();
    }
    return c.json({ ok: true });
  });

  // A suggested change: apply it, leave it (it stays away for 60 days), or undo one that is in effect.
  app.post('/api/learning-profile/adaptations/:id', async (c) => {
    const parsed = z.object({ decision: z.enum(['apply', 'decline', 'undo']) }).safeParse(await c.req.json().catch(() => null));
    const profile = person(c);
    if (!profile) return none(c);
    const row = db.select().from(adaptations).where(eq(adaptations.id, c.req.param('id') ?? '')).get();
    if (!row || row.profileId !== profile.id) return c.json({ error: 'No such suggestion.' }, 404);
    if (!parsed.success) return c.json({ error: 'Choose to apply it, leave it, or undo it.' }, 400);
    const problem = db.transaction((tx) => {
      const refused = decideAdaptation(tx, row, parsed.data.decision, s.now());
      // Tasks that read the profile must see the change.
      if (!refused) tx.update(profiles).set({ revision: profile.revision + 1, updatedAt: s.now() }).where(eq(profiles.id, profile.id)).run();
      return refused;
    });
    if (problem) return c.json({ error: problem }, 409);
    return c.json(view(db, profile.id, s.now()));
  });

  // "That's not right": the learner's own note on a trait. It is kept as evidence and shown back;
  // it never overwrites a measured value (spec/07 §7.9).
  app.post('/api/learning-profile/traits/:id/note', async (c) => {
    const parsed = z.object({ note: z.string().trim().min(1).max(TRAIT_NOTE_MAX_CHARS) }).safeParse(await c.req.json().catch(() => null));
    const profile = person(c);
    if (!profile) return none(c);
    const traitId = TRAITS.find((t) => t.id === c.req.param('id'))?.id;
    const row = activeProfile(db, profile.id);
    if (!traitId || !row) return c.json({ error: 'No such trait.' }, 404);
    if (!parsed.success) return c.json({ error: 'Write a sentence or two, up to 500 characters.' }, 400);
    // The app's own reply is written here, from what it has recorded at this moment, and is on the page at once.
    // The engine is then asked to word it; a note left while another is being answered is answered next.
    const now = s.now();
    db.insert(traitNotes).values({ ...stamp(now), profileId: profile.id, traitId, note: parsed.data.note, reply: { at: now, facts: factsFor(db, row, traitId), engine: null } }).run();
    queueReply(s, profile);
    return c.json(view(db, profile.id, s.now()), 201);
  });

  // The learner takes back what they said about a trait: every note of theirs on it goes, and its reply with it.
  // A reply still being written is dropped when it arrives.
  app.delete('/api/learning-profile/traits/:id/note', (c) => {
    const profile = person(c);
    if (!profile) return none(c);
    const traitId = TRAITS.find((t) => t.id === c.req.param('id'))?.id;
    if (!traitId || !activeProfile(db, profile.id)) return c.json({ error: 'No such trait.' }, 404);
    db.delete(traitNotes).where(and(eq(traitNotes.profileId, profile.id), eq(traitNotes.traitId, traitId))).run();
    return c.json(view(db, profile.id, s.now()));
  });

  // The summary could not be written, or the learner wants it written afresh. The traits were never in doubt.
  app.post('/api/learning-profile/summary', (c) => {
    const profile = person(c);
    if (!profile) return none(c);
    const row = activeProfile(db, profile.id);
    if (!row) return c.json({ error: 'Answer the questions first.' }, 409);
    // Also on request: after a trait has settled or a note was left, the learner can have it written afresh.
    if (row.status === 'analyzing') return c.json({ error: 'Your summary is already being written.' }, 409);
    db.update(learnerProfiles).set({ status: 'analyzing', error: null, updatedAt: s.now() }).where(eq(learnerProfiles.id, row.id)).run();
    analyze(row);
    return c.json(view(db, profile.id, s.now()));
  });
}
