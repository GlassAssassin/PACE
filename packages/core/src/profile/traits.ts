// The trait catalog and its evidence rules (DECISIONS §2.14; spec/07 §7.5). Code decides how
// settled each trait is and what the safe defaults are; a model only words them.
import { and, desc, eq, inArray, learnerProfiles, profiles, receipts, type IntakeJson, type PlaybookJson, type TraitId, type TraitJson, type TraitStatus } from '@pace/db';
import type { DbLike } from '../tasks/types';
import { FIT_RULES } from '../scheduling/fit';
import { fitInEffect, latestFit, usableReviews } from '../scheduling/fitStore';
import { hasOpenProposal, teachingChoices } from './adaptations';
import { experimentViews, withExperiments } from './experimentStore';
import { statedFormats, type StatedFormat as Format } from './intake';
import { recommendedChunkSize, spansAgree, type AssessmentMetrics } from './metrics';
import { SESSION_RULES, sessionShapeLine, type SessionShapeReadout } from './sessionShape';
import { appliedSessionMinutes, latestReading, sittingCount } from './sessionShapeStore';

export type ProfileRow = typeof learnerProfiles.$inferSelect;

export const TRAITS: { id: TraitId; title: string; core: boolean }[] = [
  { id: 'working_memory', title: 'How much at once', core: true },
  { id: 'retention', title: 'When to review', core: true },
  { id: 'sequencing', title: 'Examples first, or the rule first', core: true },
  { id: 'format_mix', title: 'How ideas are shown', core: true },
  { id: 'feedback_style', title: 'Help after a miss', core: true },
  { id: 'session_shape', title: 'Session length and breaks', core: true },
  { id: 'calibration', title: 'How sure you are, against how you do', core: true },
  { id: 'challenge', title: 'How hard to make it', core: false },
  { id: 'motivation', title: 'What you are learning for', core: false },
  { id: 'structure_preference', title: 'Led step by step, or left to explore', core: false },
  { id: 'accommodations', title: 'Your accommodations', core: false },
];

/** The safe defaults a learner keeps until there is evidence (spec/07 §7.2). */
export const PROFILE_DEFAULTS = {
  chunk_size: 4,
  desired_retention: 0.9,
  sequencing: 'example_first',
  feedback_style: 'hint_ladder',
  tone: 'encouraging',
  target_success_rate: 0.82,
  session_minutes: 25,
} as const;

/** Evidence thresholds. The synthetic-learner simulation tunes these (spec/07 §7.10). */
export const TRAIT_RULES = { calibration_min_items: 10, challenge_min_nodes: 12, retention_fit_reviews: FIT_RULES.minUsable } as const;

const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, n));

/** What lessons lead with until an experiment says otherwise: a balanced mix, never one format. */
export const DEFAULT_PRIMARY_FORMATS = ['text', 'visual', 'interactive'] as const;

/**
 * The longest session the learner's own answers allow: inside their day, ending before the point
 * they said they lose focus, and no more than 15 minutes with the Focus profile.
 */
export function sessionCap(intake: Pick<IntakeJson, 'daily_minutes' | 'focus_minutes' | 'accommodations'>): number {
  return clamp(Math.min(intake.daily_minutes, intake.focus_minutes, intake.accommodations.includes('focus_profile') ? 15 : 60), 5, 60);
}

/** What the receipts say so far: counted here, never estimated by a model. */
export interface BehaviorEvidence {
  rated: number;
  /** Mean of (confidence − outcome), −1 to 1. Positive: surer than right. */
  bias: number | null;
  brier: number | null;
  encodedNodes: number;
  firstTrySuccess: number | null;
  reviews: number;
  /** First review answers given without a "how sure" pick. Every review asks for one, so these were passed up. */
  unratedReviews: number;
  /** Reviews a schedule fit can use: those that came a day or more after the one before (`scheduling/fit.ts`). */
  usableReviews: number;
  /** Study sittings that count towards the session-shape rule (`profile/sessionShape.ts`). */
  sittings: number;
}

export function behaviorEvidence(db: DbLike, profileId: string): BehaviorEvidence {
  const rows = db
    .select({ kind: receipts.kind, grade: receipts.grade, confidence: receipts.confidence, nodeKey: receipts.nodeKey, skillId: receipts.skillId, attemptNo: receipts.attemptNo })
    .from(receipts)
    .where(and(eq(receipts.profileId, profileId), inArray(receipts.kind, ['encode', 'review'])))
    .all()
    .filter((r) => r.grade !== 'ungradable' && r.attemptNo === 1);
  const rated = rows.filter((r) => r.confidence !== null);
  const outcome = (grade: string): number => (grade === 'recalled' ? 1 : grade === 'partial' ? 0.5 : 0);
  const mean = (values: number[]): number | null => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
  const encodes = rows.filter((r) => r.kind === 'encode');
  const round = (n: number | null): number | null => (n === null ? null : Math.round(n * 1000) / 1000);
  return {
    rated: rated.length,
    bias: round(mean(rated.map((r) => r.confidence! / 100 - outcome(r.grade)))),
    brier: round(mean(rated.map((r) => (r.confidence! / 100 - outcome(r.grade)) ** 2))),
    encodedNodes: new Set(encodes.map((r) => `${r.skillId}:${r.nodeKey}`)).size,
    firstTrySuccess: round(mean(encodes.map((r) => (r.grade === 'recalled' ? 1 : 0)))),
    reviews: rows.filter((r) => r.kind === 'review').length,
    unratedReviews: rows.filter((r) => r.kind === 'review' && r.confidence === null).length,
    usableReviews: usableReviews(db, profileId),
    sittings: sittingCount(db, profileId),
  };
}

const trait = (value: Record<string, unknown>, status: TraitStatus, plain: string, refs: string[], needs = status !== 'settled'): TraitJson => ({ value, status, plain_language: plain, evidence_refs: refs, needs_evidence: needs });

/**
 * Every trait as code sets it from what the learner said: a usable profile the moment part 1 is
 * done, before any model has run. The memory tasks, lessons and reviews refine it later.
 */
export function traitsFromIntake(intake: IntakeJson): Record<TraitId, TraitJson> {
  const { favorites } = statedFormats(intake);
  const focus = intake.accommodations.includes('focus_profile');
  const session = sessionCap(intake);
  const primary: Format[] = [...DEFAULT_PRIMARY_FORMATS];
  return {
    working_memory: trait({ recommended_chunk_size: focus ? 3 : PROFILE_DEFAULTS.chunk_size }, 'unknown', 'Lessons introduce about four new ideas at a time until the short memory activities show what suits you.', []),
    retention: trait({ desired_retention: PROFILE_DEFAULTS.desired_retention }, 'waiting', 'Reviews are timed for the average learner until your own reviews show how fast things fade for you.', []),
    sequencing: trait({ default: PROFILE_DEFAULTS.sequencing }, 'unknown', 'New ideas start with an example. Your lessons will show whether examples or rules first works better for you.', []),
    format_mix: trait({ primary, keep_for_engagement: favorites }, 'early_hint', 'Lessons lead with a mix of text, pictures and things to try. What you said you enjoy stays in the mix.', ['intake.format_items']),
    feedback_style: trait({ style: PROFILE_DEFAULTS.feedback_style, tone: intake.tone }, 'early_hint', 'After a miss you get hints one step at a time, in the tone you asked for.', ['intake.tone']),
    session_shape: trait({ session_minutes: session, break_every_minutes: session }, 'early_hint', `Sessions are planned at about ${session} minutes, from what you said about your time and focus.`, ['intake.daily_minutes', 'intake.focus_minutes']),
    calibration: trait({ bias: null, brier: null }, 'unknown', 'Once you have rated how sure you are on a few answers, the app will see whether you tend to be surer or less sure than you turn out to be.', []),
    challenge: trait({ target_success_rate: PROFILE_DEFAULTS.target_success_rate }, 'unknown', 'Lessons aim for you to get about four in five first tries right: hard enough to stick, not so hard it stalls.', []),
    motivation: trait({ drivers: intake.drivers, goal_orientation: intake.goal_orientation, momentum_lines: intake.momentum_lines }, 'settled', 'Examples and goals are chosen with what you are learning for in mind.', ['intake.goals', 'intake.drivers', 'intake.goal_orientation']),
    structure_preference: trait({ style: intake.structure, big_picture_first: intake.big_picture_first }, 'early_hint', 'Lessons follow the amount of guidance you asked for, and adjust if how you study says otherwise.', ['intake.structure', 'intake.big_picture_first']),
    accommodations: trait({ list: intake.accommodations, focus_profile: focus }, 'settled', intake.accommodations.length ? 'Your accommodations are applied everywhere.' : 'No accommodations are set. You can add them at any time.', ['intake.accommodations']),
  };
}

/** The rules a lesson builder follows until a model has written a fuller playbook. */
export function defaultPlaybook(traits: Record<TraitId, TraitJson>): PlaybookJson {
  const chunk = Number(traits.working_memory.value.recommended_chunk_size ?? PROFILE_DEFAULTS.chunk_size);
  const directives = [
    { text: `Introduce at most ${chunk} new ideas before a recall check.`, based_on: ['traits.working_memory'] },
    { text: 'Start each new idea with a worked example before the rule.', based_on: ['traits.sequencing'] },
    { text: 'After a wrong attempt, give hints one step at a time before any full solution.', based_on: ['traits.feedback_style'] },
    { text: `Write feedback in a${traits.feedback_style.value.tone === 'encouraging' ? 'n encouraging' : ` ${String(traits.feedback_style.value.tone)}`} tone.`, based_on: ['traits.feedback_style'] },
    { text: 'Lead with a mix of text, pictures and things to try; do not favor one format yet.', based_on: ['traits.format_mix'] },
  ];
  const notes = (traits.accommodations.value.list as string[] | undefined)?.includes('extended_time') ? ['Offer extended time on any timed item.'] : [];
  return { directives, accommodation_notes: notes };
}

/** The confidence picks made in the paired-symbols activity, on the same scale as the receipts'. */
export function assessmentCalibration(metrics: unknown): { rated: number; bias: number; brier: number } | null {
  const m = metrics as AssessmentMetrics | null;
  if (!m || m.calibration_bias?.value === null || m.calibration_bias?.value === undefined || m.calibration_brier.value === null) return null;
  // The stored bias is mapped to 0..1 with 0.5 meaning none; undo that.
  return { rated: m.calibration_bias.n, bias: m.calibration_bias.value * 2 - 1, brier: m.calibration_brier.value };
}

/** The receipts' evidence with the assessment's confidence picks counted in. */
export function withAssessedCalibration(e: BehaviorEvidence, metrics: unknown): BehaviorEvidence {
  const a = assessmentCalibration(metrics);
  if (!a || a.rated === 0) return e;
  const rated = e.rated + a.rated;
  const blend = (mine: number | null, theirs: number): number => Math.round((((mine ?? 0) * e.rated + theirs * a.rated) / rated) * 1000) / 1000;
  return { ...e, rated, bias: blend(e.bias, a.bias), brier: blend(e.brier, a.brier) };
}

/**
 * What the memory activities say about how much to bring in at once (DECISIONS §2.14): a chunk
 * size from the spans and the first word-list trial, settled when the spans agree with each other.
 */
export function withAssessment(traits: Record<TraitId, TraitJson>, metrics: AssessmentMetrics | null, intake: IntakeJson): Record<TraitId, TraitJson> {
  if (!metrics || (metrics.span_forward.value === null && metrics.span_backward.value === null && metrics.wordlist_trial1.value === null)) return traits;
  const focus = intake.accommodations.includes('focus_profile');
  const size = Math.min(recommendedChunkSize(metrics), focus ? 3 : 7);
  const settled = spansAgree(metrics);
  return {
    ...traits,
    working_memory: trait(
      { recommended_chunk_size: size },
      settled ? 'settled' : 'early_hint',
      settled
        ? `Lessons introduce about ${size} new ideas at a time, then stop for a quick check from memory.`
        : `Lessons introduce about ${size} new ideas at a time for now. The memory activities did not all point the same way, so your lessons will refine it.`,
      ['metrics.span_forward', 'metrics.span_backward', 'metrics.span_spatial', 'metrics.wordlist_trial1'],
    ),
  };
}

/**
 * When to review (DECISIONS §2.14): settled once a fit of the schedule to the learner's own reviews has been
 * worked out and judged, whichever way it went. A refused fit settles it the way an experiment's "cannot tell"
 * settles its trait: the question was asked with the evidence the rule calls for, nothing clear came back, and the
 * default stands. It does not show that the standard timing is right for this learner, and the wording does not
 * say so. While a suggestion from a fit waits for the learner's answer the trait is not settled (spec/07 §7.5):
 * the app has something to ask.
 */
export function withScheduleFit(
  traits: Record<TraitId, TraitJson>,
  fit: { judged: boolean; tierInEffect: string | null; lastPassed: boolean; waiting: boolean },
  e: Pick<BehaviorEvidence, 'usableReviews'>,
): Record<TraitId, TraitJson> {
  if (!fit.judged) return traits;
  const plain = fit.waiting
    ? 'Your reviews so far point to timing of your own. A suggestion is waiting for you on this page.'
    : fit.tierInEffect
      ? 'Reviews are timed from your own results. The app checks again as you review more.'
      : fit.lastPassed
        ? 'Reviews are timed the standard way, as you chose. The app checks again as you review more.'
        : 'The app checked your reviews against the standard timing and found no clear reason to change it, so it stays. It checks again as you review more.';
  return {
    ...traits,
    retention: {
      ...traits.retention,
      value: { ...traits.retention.value, fit_tier: fit.tierInEffect ?? 'default', usable_reviews: e.usableReviews },
      status: fit.waiting ? 'early_hint' : 'settled',
      needs_evidence: false,
      plain_language: plain,
      evidence_refs: ['receipts.review', 'fsrs_params'],
    },
  };
}

/**
 * Session length and breaks (DECISIONS §2.14): settled once ten sittings are over and the app has looked at whether
 * answers fade late in them. The length in effect is what the learner said, or a shorter one they applied.
 */
export function withSessionShape(
  traits: Record<TraitId, TraitJson>,
  shape: { reading: SessionShapeReadout | undefined; appliedMinutes: number | null; waiting: boolean },
  e: Pick<BehaviorEvidence, 'sittings'>,
): Record<TraitId, TraitJson> {
  const stated = Number(traits.session_shape.value.session_minutes ?? 0) || PROFILE_DEFAULTS.session_minutes;
  const minutes = shape.appliedMinutes ?? stated;
  const judged = shape.reading !== undefined && shape.reading.status !== 'collecting';
  const needed = Math.max(0, SESSION_RULES.minSittings - e.sittings);
  const seen = judged
    ? sessionShapeLine(shape.reading!)
    : e.sittings === 0
      ? null
      : needed > 0
        ? `After ${needed} more study ${needed === 1 ? 'session' : 'sessions'} the app can tell whether that length suits you.`
        : 'At your next study session the app will look at whether that length suits you.';
  const from = shape.appliedMinutes === null ? 'from what you said about your time and focus' : 'as you chose';
  return {
    ...traits,
    session_shape: {
      ...traits.session_shape,
      value: { ...traits.session_shape.value, session_minutes: minutes, break_every_minutes: Math.min(minutes, Number(traits.session_shape.value.break_every_minutes ?? minutes) || minutes), sittings: e.sittings },
      status: judged && !shape.waiting ? 'settled' : 'early_hint',
      needs_evidence: !judged,
      plain_language: `Sessions are planned at about ${minutes} minutes, ${from}.${seen ? ` ${seen}` : ''}${shape.waiting ? ' A suggestion is waiting for you on this page.' : ''}`,
      evidence_refs: judged ? ['receipts.encode', 'receipts.review', 'session_readings'] : traits.session_shape.evidence_refs,
    },
  };
}

/** A stored profile's traits with everything counted from receipts and the assessment applied. */
export function currentTraits(db: DbLike, row: ProfileRow): { traits: Record<TraitId, TraitJson>; evidence: BehaviorEvidence } {
  const evidence = withAssessedCalibration(behaviorEvidence(db, row.profileId), row.metrics);
  const fit = latestFit(db, row.profileId);
  const scheduled = withScheduleFit(
    withBehavior(row.traits, evidence),
    { judged: fit !== undefined, tierInEffect: fitInEffect(db, row.profileId)?.tier ?? null, lastPassed: fit?.status === 'passed', waiting: hasOpenProposal(db, row.profileId, 'review_timing') },
    evidence,
  );
  const shaped = withSessionShape(
    scheduled,
    { reading: latestReading(db, row.profileId), appliedMinutes: appliedSessionMinutes(db, row.profileId), waiting: hasOpenProposal(db, row.profileId, 'session_minutes') },
    evidence,
  );
  return { traits: withExperiments(shaped, experimentViews(db, row.profileId)), evidence };
}

/**
 * Before the app says which way a learner leans, the lean (the mean of confidence minus outcome) must be more than
 * `margin` from even and at least `standardErrors` standard errors from zero. Ten answers alone are too noisy: the
 * profile simulation (docs/PROFILE_SIMULATION.md) found a count-only rule told 47% of even learners they lean.
 */
export const CALIBRATION_LEAN = { margin: 0.1, standardErrors: 3 } as const;
export type CalibrationLean = 'surer' | 'less_sure' | 'even' | 'unclear';

export function calibrationLean(e: Pick<BehaviorEvidence, 'rated' | 'bias' | 'brier'>): CalibrationLean {
  const bias = e.bias ?? 0;
  if (Math.abs(bias) <= CALIBRATION_LEAN.margin) return 'even';
  // The spread of (confidence − outcome) from answer to answer is the mean square minus the squared mean.
  const standardError = Math.sqrt(Math.max(0, (e.brier ?? 0) - bias ** 2) / Math.max(1, e.rated));
  if (Math.abs(bias) < CALIBRATION_LEAN.standardErrors * standardError) return 'unclear';
  return bias > 0 ? 'surer' : 'less_sure';
}

/** Applies the evidence rules that depend on receipts (DECISIONS §2.14) to a stored set of traits. */
export function withBehavior(traits: Record<TraitId, TraitJson>, e: BehaviorEvidence): Record<TraitId, TraitJson> {
  const out = { ...traits };
  if (e.rated > 0) {
    const enough = e.rated >= TRAIT_RULES.calibration_min_items;
    const lean = calibrationLean(e);
    // Enough answers, and a lean that is either clear or absent. A lean the app cannot tell from noise is not settled.
    const settled = enough && lean !== 'unclear';
    out.calibration = {
      ...traits.calibration,
      value: { bias: e.bias, brier: e.brier, rated_items: e.rated },
      status: settled ? 'settled' : 'early_hint',
      needs_evidence: !settled,
      plain_language: !enough
        ? 'A few more answers with a "how sure" pick, and the app will know how your confidence lines up with your results.'
        : lean === 'unclear'
          ? 'Your answers so far lean one way, but not clearly enough to say which. More answers with a "how sure" pick will tell.'
          : lean === 'surer'
            ? 'You tend to be surer than your results. Checks from memory come a little more often, and confident misses get extra care.'
            : lean === 'less_sure'
              ? 'You tend to know more than you think. The app says so when it sees it.'
              : 'How sure you feel lines up well with how you do.',
      evidence_refs: ['receipts.confidence', 'metrics.calibration_bias'],
    };
  }
  if (e.encodedNodes > 0) {
    const settled = e.encodedNodes >= TRAIT_RULES.challenge_min_nodes;
    out.challenge = { ...traits.challenge, value: { ...traits.challenge.value, first_try_success: e.firstTrySuccess, encoded_nodes: e.encodedNodes }, status: settled ? 'settled' : 'early_hint', needs_evidence: !settled, evidence_refs: ['receipts.encode'] };
  }
  // Retention needs a schedule fit over many reviews; until that exists, reviews only move it off "waiting".
  if (e.reviews > 0 && traits.retention.status === 'waiting') out.retention = { ...traits.retention, status: 'early_hint', value: { ...traits.retention.value, reviews: e.reviews }, evidence_refs: ['receipts.review'] };
  return out;
}

/** The profile in effect: the newest version, whatever its summary's state. */
export function activeProfile(db: DbLike, profileId: string | null): ProfileRow | undefined {
  if (!profileId) return undefined;
  return db.select().from(learnerProfiles).where(eq(learnerProfiles.profileId, profileId)).orderBy(desc(learnerProfiles.version)).get();
}

/** "Profile complete" means every core trait is settled. Never shown as a percentage (spec/07 §7.5). */
export const profileComplete = (traits: Record<TraitId, TraitJson>): boolean => TRAITS.filter((t) => t.core).every((t) => traits[t.id].status === 'settled');

export const statusLabel = (status: TraitStatus): string => (status === 'settled' ? 'Settled' : status === 'waiting' ? 'Waiting for your first reviews' : 'Still learning about you');

export interface TeachingDefaults {
  chunk_size: number;
  feedback_style: string;
  tone: string;
  target_success_rate: number;
  keep_for_engagement: string[];
  session_minutes: number | null;
}

/** The values lesson writing uses: the profile's where it has them, the safe defaults otherwise. */
export function teachingDefaults(db: DbLike, profileId: string | null): TeachingDefaults {
  const traits = activeProfile(db, profileId)?.traits;
  const exists = profileId ? db.select({ id: profiles.id }).from(profiles).where(eq(profiles.id, profileId)).get() : undefined;
  if (!traits || !exists) return { chunk_size: PROFILE_DEFAULTS.chunk_size, feedback_style: PROFILE_DEFAULTS.feedback_style, tone: 'warm and plain', target_success_rate: PROFILE_DEFAULTS.target_success_rate, keep_for_engagement: [], session_minutes: null };
  const tone = String(traits.feedback_style.value.tone ?? PROFILE_DEFAULTS.tone);
  return {
    chunk_size: clamp(Math.round(Number(traits.working_memory.value.recommended_chunk_size ?? PROFILE_DEFAULTS.chunk_size)), 2, 7),
    // An applied change outranks the profile's starting value.
    feedback_style: teachingChoices(db, profileId!).feedback_condition,
    tone: tone === 'encouraging' ? 'warm and plain' : tone === 'blunt' ? 'direct and plain' : 'even and plain',
    target_success_rate: clamp(Number(traits.challenge.value.target_success_rate ?? PROFILE_DEFAULTS.target_success_rate), 0.6, 0.95),
    keep_for_engagement: (traits.format_mix.value.keep_for_engagement as string[] | undefined) ?? [],
    // A shorter session the learner applied outranks what they said at the start.
    session_minutes: appliedSessionMinutes(db, profileId!) ?? (Number(traits.session_shape.value.session_minutes ?? 0) || null),
  };
}
