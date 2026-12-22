// The adaptation log (spec/07 §7.8). Code proposes a change to how the learner is taught, from
// evidence it computed itself; nothing changes until the learner applies it, and anything applied
// can be undone. At most three proposals wait at a time, and a declined one stays away for 60 days.
import { adaptations, and, desc, eq, stamp, type Tx } from '@pace/db';
import type { DbLike } from '../tasks/types';
import { readoutLine, type ExperimentId, type ExperimentReadout } from './experiments';

export type AdaptationRow = typeof adaptations.$inferSelect;
export type AdaptationField = AdaptationRow['field'];

export const MAX_OPEN_PROPOSALS = 3;
export const DECLINE_SUPPRESS_DAYS = 60;
const DAY = 86_400_000;

const FIELD: Record<ExperimentId, AdaptationField> = { sequencing: 'sequencing', feedback: 'feedback_condition', format: 'primary_format' };
/** What a field is when nothing has been applied. The format has no single default: it follows each concept. */
const DEFAULT: Record<AdaptationField, string> = { sequencing: 'example_first', feedback_condition: 'hint_ladder', primary_format: 'by_concept', session_minutes: 'as_stated', review_timing: 'standard' };

const TITLE: Record<string, string> = {
  example_first: 'Start new ideas with an example, then the rule',
  rule_first: 'Start new ideas with the rule, then an example',
  hint_ladder: 'After a miss, give hints one step at a time',
  worked_solution: 'After a miss, show the worked solution',
  text: 'Explain in words first, even where an idea has a picture',
  visual: 'Lead with the picture wherever an idea has one',
  by_concept: 'Choose words or a picture idea by idea',
  as_stated: 'Plan sessions at the length you said',
  standard: 'Time reviews the standard way',
};

/** A change's name. Session lengths and fits are not a fixed list, so their names are made from the value. */
export const changeTitle = (field: AdaptationField, value: string): string => titleOf(field, value);
/** What a wording was written for. A suggestion that is changed while it waits (a newer reading) needs new words. */
export const wordingKey = (row: Pick<AdaptationRow, 'fromValue' | 'toValue' | 'basis'>): string => `${row.fromValue}>${row.toValue}|${row.basis.line}`;
/** What applying a change to this field would do, and what it would leave alone. */
export const changeEffect = (field: AdaptationField): string => EFFECT[field];

function titleOf(field: AdaptationField, value: string): string {
  if (field === 'session_minutes' && /^\d+$/.test(value)) return `Plan sessions of about ${value} minutes`;
  if (field === 'review_timing' && value.startsWith('fit:')) return 'Time reviews from your own results';
  return TITLE[value] ?? value;
}

/** What applying a change would do, and what it would leave alone. */
const EFFECT: Record<AdaptationField, string> = {
  sequencing: 'Lessons written from now on would do this; lessons already written stay as they are.',
  feedback_condition: 'Lessons written from now on would do this; lessons already written stay as they are.',
  primary_format: 'Lessons written from now on would do this; lessons already written stay as they are.',
  session_minutes:
    'This is what was seen, not why: the later questions in a session can also simply be the harder ones. Lessons planned from now on would be sized for the shorter length; lessons already planned stay as they are, and you can still study for as long as you like on any day.',
  review_timing: 'Reviews booked from now on would use it; reviews already booked keep their dates.',
};

export interface TeachingChoices {
  sequencing: 'example_first' | 'rule_first';
  feedback_condition: 'hint_ladder' | 'worked_solution';
  /** Null: each concept keeps the format its own shape suggests. */
  primary_format: 'text' | 'visual' | null;
}

/** What is in effect: for each field, its newest applied change, or the default. */
export function teachingChoices(db: DbLike, profileId: string): TeachingChoices {
  const applied = db.select().from(adaptations).where(and(eq(adaptations.profileId, profileId), eq(adaptations.status, 'applied'))).orderBy(desc(adaptations.decidedAt), desc(adaptations.id)).all();
  const value = (field: AdaptationField): string => applied.find((a) => a.field === field)?.toValue ?? DEFAULT[field];
  const format = value('primary_format');
  return {
    sequencing: value('sequencing') as TeachingChoices['sequencing'],
    feedback_condition: value('feedback_condition') as TeachingChoices['feedback_condition'],
    primary_format: format === 'text' || format === 'visual' ? format : null,
  };
}

/**
 * Called once, when an experiment settles on a difference: if the better way is not already the
 * one in use, propose it. "Cannot tell" proposes nothing; the default simply stays.
 */
export function proposeFromExperiment(tx: Tx, profileId: string, experiment: ExperimentId, readout: ExperimentReadout, now: number): void {
  if (readout.status !== 'suggestive_difference') return;
  const field = FIELD[experiment];
  const rows = tx.select().from(adaptations).where(eq(adaptations.profileId, profileId)).all();
  const applied = rows.filter((a) => a.field === field && a.status === 'applied').sort((a, b) => (b.decidedAt ?? 0) - (a.decidedAt ?? 0))[0];
  const current = applied?.toValue ?? DEFAULT[field];
  if (current === readout.betterArm) return;
  const open = rows.filter((a) => a.status === 'proposed');
  if (open.length >= MAX_OPEN_PROPOSALS || open.some((a) => a.field === field)) return;
  if (rows.some((a) => a.field === field && a.toValue === readout.betterArm && a.status === 'declined' && (a.suppressedUntil ?? 0) > now)) return;
  tx.insert(adaptations)
    .values({ ...stamp(now), profileId, field, fromValue: current, toValue: readout.betterArm, basis: { kind: 'experiment', experiment, line: readoutLine(readout) }, status: 'proposed', decidedAt: null, suppressedUntil: null })
    .run();
}

/** The value of a field that is in effect: its newest applied change, or null when nothing has been applied. */
export function appliedValue(db: DbLike, profileId: string, field: AdaptationField): string | null {
  return (
    db
      .select({ toValue: adaptations.toValue })
      .from(adaptations)
      .where(and(eq(adaptations.profileId, profileId), eq(adaptations.field, field), eq(adaptations.status, 'applied')))
      .orderBy(desc(adaptations.decidedAt), desc(adaptations.id))
      .get()?.toValue ?? null
  );
}

/** Whether a suggestion for this field is waiting for the learner's answer. */
export function hasOpenProposal(db: DbLike, profileId: string, field: AdaptationField): boolean {
  return db.select({ id: adaptations.id }).from(adaptations).where(and(eq(adaptations.profileId, profileId), eq(adaptations.field, field), eq(adaptations.status, 'proposed'))).get() !== undefined;
}

/**
 * Offers a change that rests on something code measured (a session-shape reading, a schedule fit).
 * The same limits as an experiment's proposal apply: at most three wait at a time, and a field the
 * learner declined is left alone for 60 days. A newer suggestion for the same field replaces one
 * still waiting, so the learner is never asked to choose between two readings of the same thing.
 * Returns whether a suggestion is now waiting.
 */
export function proposeChange(tx: Tx, profileId: string, change: { field: 'session_minutes' | 'review_timing'; from: string; to: string; basis: AdaptationRow['basis'] }, now: number): boolean {
  if (change.from === change.to) return false;
  const rows = tx.select().from(adaptations).where(eq(adaptations.profileId, profileId)).all();
  if (rows.some((a) => a.field === change.field && a.status === 'declined' && (a.suppressedUntil ?? 0) > now)) return false;
  const open = rows.filter((a) => a.status === 'proposed');
  const waiting = open.find((a) => a.field === change.field);
  if (waiting) {
    tx.update(adaptations).set({ fromValue: change.from, toValue: change.to, basis: change.basis, updatedAt: now }).where(eq(adaptations.id, waiting.id)).run();
    return true;
  }
  if (open.length >= MAX_OPEN_PROPOSALS) return false;
  tx.insert(adaptations).values({ ...stamp(now), profileId, field: change.field, fromValue: change.from, toValue: change.to, basis: change.basis, status: 'proposed', decidedAt: null, suppressedUntil: null }).run();
  return true;
}

/**
 * Takes back a suggestion the learner has not answered, when a newer measurement no longer supports it.
 * Nothing the learner decided is ever removed: only a row still waiting.
 */
export function withdrawProposal(tx: Tx, profileId: string, field: 'session_minutes' | 'review_timing'): void {
  tx.delete(adaptations).where(and(eq(adaptations.profileId, profileId), eq(adaptations.field, field), eq(adaptations.status, 'proposed'))).run();
}

export type AdaptationDecision = 'apply' | 'decline' | 'undo';

/** The learner's decision on one row. Returns why it could not be done, or null. */
export function decideAdaptation(tx: Tx, row: AdaptationRow, decision: AdaptationDecision, now: number): string | null {
  if (decision === 'undo') {
    if (row.status !== 'applied') return 'Only a change that is in effect can be undone.';
    tx.update(adaptations).set({ status: 'reverted', decidedAt: now, updatedAt: now }).where(eq(adaptations.id, row.id)).run();
    return null;
  }
  if (row.status !== 'proposed') return 'That suggestion has already been decided.';
  if (decision === 'apply') tx.update(adaptations).set({ status: 'applied', decidedAt: now, updatedAt: now }).where(eq(adaptations.id, row.id)).run();
  else tx.update(adaptations).set({ status: 'declined', decidedAt: now, suppressedUntil: now + DECLINE_SUPPRESS_DAYS * DAY, updatedAt: now }).where(eq(adaptations.id, row.id)).run();
  return null;
}

export interface AdaptationView {
  id: string;
  status: AdaptationRow['status'];
  /** What would change, or did. */
  title: string;
  /** What it rests on, and what it means for lessons, in plain words. */
  explanation: string;
  decidedAt: number | null;
  /** The AI engine's wording of the same suggestion, once written and checked. Code's wording above is always there. */
  wording: { headline: string; whatChanges: string; why: string; whySeeing: string; undoNote: string } | null;
}

export function adaptationViews(db: DbLike, profileId: string): AdaptationView[] {
  return db
    .select()
    .from(adaptations)
    .where(eq(adaptations.profileId, profileId))
    .orderBy(desc(adaptations.createdAt), desc(adaptations.id))
    .all()
    .map((a) => ({
      id: a.id,
      status: a.status,
      title: titleOf(a.field, a.toValue),
      explanation: `${a.basis.line} ${EFFECT[a.field]} Until now: ${titleOf(a.field, a.fromValue).toLowerCase()}.`,
      decidedAt: a.decidedAt,
      // Only words written for this suggestion as it stands.
      wording:
        a.wording?.state === 'written' && a.wording.for === wordingKey(a)
          ? { headline: a.wording.headline, whatChanges: a.wording.what_changes_md, why: a.wording.why_md, whySeeing: a.wording.why_seeing, undoNote: a.wording.undo_note }
          : null,
    }));
}
