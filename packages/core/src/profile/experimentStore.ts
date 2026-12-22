// Personal experiments in the app (spec/07 §7.6): which arm each new concept is taught under,
// the outcome from its first review, and the one verdict. The statistics live in `experiments.ts`;
// this file is the bookkeeping around them. Nothing here costs the learner anything: every
// concept has to be taught some way.
import { and, asc, desc, eq, experimentObservations, experiments, isNotNull, learnerProfiles, lessons, nodes, profileProbes, receipts, skills, stamp, type TeachingPlanEntryJson, type TraitId, type TraitJson, type Tx } from '@pace/db';
import type { DbLike } from '../tasks/types';
import { proposeFromExperiment, teachingChoices } from './adaptations';
import { enjoymentFormat, keepsFavorite } from './mismatch';
import { assignArm, evaluate, EXPERIMENTS, readoutLine, settle, type ExperimentId, type ExperimentReadout, type Observation } from './experiments';
import { PROBE_RULES, probeStratum, type ProbeQuestion } from './probe';

export type ExperimentRow = typeof experiments.$inferSelect;
type NodeRow = typeof nodes.$inferSelect;

/** One question at a time, in this order: each needs about thirty concepts, so they cannot share them. */
export const EXPERIMENT_ORDER: ExperimentId[] = ['sequencing', 'feedback', 'format'];

/** Which concepts a question can be asked of. The format question needs a concept that has a visual shape. */
const eligible = (experiment: ExperimentId, node: Pick<NodeRow, 'viz'>): boolean => experiment !== 'format' || node.viz !== null;

/** Where an arm goes in a concept's teaching plan (DECISIONS §2.9). */
function withArm(entry: TeachingPlanEntryJson, experiment: ExperimentId, arm: string): TeachingPlanEntryJson {
  if (experiment === 'sequencing') return { ...entry, sequencing: arm as TeachingPlanEntryJson['sequencing'] };
  if (experiment === 'format') return { ...entry, primary_format: arm as TeachingPlanEntryJson['primary_format'] };
  return { ...entry, feedback_condition: arm as TeachingPlanEntryJson['feedback_condition'] };
}

/** The question now being settled for a learner; the first in order that has no verdict. Made on first use. */
function runningExperiment(tx: Tx, profileId: string, now: number): ExperimentRow | undefined {
  const rows = tx.select().from(experiments).where(eq(experiments.profileId, profileId)).all();
  for (const id of EXPERIMENT_ORDER) {
    const row = rows.find((r) => r.experiment === id);
    if (row?.status === 'settled') continue;
    if (row) return row;
    const meta = stamp(now);
    tx.insert(experiments).values({ ...meta, profileId, experiment: id, seed: meta.id, status: 'running', readout: null, settledAt: null }).run();
    return tx.select().from(experiments).where(eq(experiments.id, meta.id)).get();
  }
  return undefined;
}

/**
 * Called when a lesson is about to be written: each of its concepts that is not yet in an
 * experiment is given an arm of the running one (seeded permuted blocks within its stratum), and
 * the lesson's teaching plan is made to say what was assigned. A concept keeps its arm for good,
 * so a lesson that is written again, merged or reordered teaches it the same way.
 */
export function assignExperimentArms(tx: Tx, lessonId: string, now: number): void {
  const lesson = tx.select().from(lessons).where(eq(lessons.id, lessonId)).get();
  const skill = lesson ? tx.select().from(skills).where(eq(skills.id, lesson.skillId)).get() : undefined;
  if (!lesson || !skill) return;
  // Experiments belong to the profile, and start once the learner has said how they want to be taught.
  const profile = tx.select().from(learnerProfiles).where(eq(learnerProfiles.profileId, skill.profileId)).orderBy(desc(learnerProfiles.version)).get();
  if (!profile) return;
  const running = runningExperiment(tx, skill.profileId, now);
  const all = tx.select().from(experiments).where(eq(experiments.profileId, skill.profileId)).all();
  // Start from the choices the learner has applied; the concept's experiment arm, if it has one, goes on top.
  const choices = teachingChoices(tx, skill.profileId);
  // What the learner said they enjoy keeps about one idea in five, even when their results favor the other way.
  const enjoyed = enjoymentFormat(tx, profile);
  let plan = lesson.teachingPlan;
  for (const nodeKey of lesson.nodeKeys) {
    const node = tx.select().from(nodes).where(and(eq(nodes.skillId, skill.id), eq(nodes.nodeKey, nodeKey))).get();
    if (!node) continue;
    plan = plan.map((entry) =>
      entry.node_id !== nodeKey
        ? entry
        : { ...entry, sequencing: choices.sequencing, feedback_condition: choices.feedback_condition, primary_format: choices.primary_format && node.viz ? (enjoyed && keepsFavorite(skill.id, nodeKey) ? enjoyed : choices.primary_format) : entry.primary_format },
    );
    let seen = tx.select().from(experimentObservations).where(and(eq(experimentObservations.skillId, skill.id), eq(experimentObservations.nodeKey, nodeKey))).get();
    if (!seen && running && eligible(running.experiment, node)) {
      const stratum = `${node.kind}|${node.viz ? 'visual' : 'plain'}|${skill.domain ?? 'general'}`;
      const before = tx.select({ id: experimentObservations.id }).from(experimentObservations).where(and(eq(experimentObservations.experimentId, running.id), eq(experimentObservations.stratum, stratum))).all().length;
      const meta = stamp(now);
      tx.insert(experimentObservations)
        .values({ ...meta, experimentId: running.id, profileId: skill.profileId, skillId: skill.id, nodeKey, stratum, arm: assignArm(running.experiment, running.seed, stratum, before), outcome: null, outcomeAt: null })
        .run();
      seen = tx.select().from(experimentObservations).where(eq(experimentObservations.id, meta.id)).get();
    }
    const of = seen ? all.find((e) => e.id === seen.experimentId) ?? (running?.id === seen.experimentId ? running : undefined) : undefined;
    if (seen && of) plan = plan.map((entry) => (entry.node_id === nodeKey ? withArm(entry, of.experiment, seen.arm) : entry));
  }
  if (JSON.stringify(plan) !== JSON.stringify(lesson.teachingPlan)) tx.update(lessons).set({ teachingPlan: plan, updatedAt: now }).where(eq(lessons.id, lesson.id)).run();
}

/**
 * What the written checks (`profile.probe`) found for a question: each finished check is two results, one under
 * each arm, in a stratum of their own, so the test compares them with each other and with nothing else.
 */
function probeResults(db: DbLike, row: Pick<ExperimentRow, 'profileId' | 'experiment'>): { at: number; id: string; observation: Observation }[] {
  return db
    .select()
    .from(profileProbes)
    .where(and(eq(profileProbes.profileId, row.profileId), isNotNull(profileProbes.outcomeAt)))
    .all()
    .filter((p) => p.design.experiment === row.experiment && p.outcomes)
    .flatMap((p) =>
      p.design.arms
        .filter((arm) => typeof p.outcomes![arm.arm_id] === 'number')
        .map((arm) => ({ at: p.outcomeAt!, id: `${p.id}:${arm.arm_id}`, observation: { nodeId: `${probeStratum(p.id)}:${arm.arm_id}`, stratum: probeStratum(p.id), arm: arm.condition, outcome: p.outcomes![arm.arm_id]! } })),
    );
}

/** A running experiment's observations, in the order their results arrived (those with none yet last). */
function observationsOf(db: DbLike, row: Pick<ExperimentRow, 'id' | 'profileId' | 'experiment'>): Observation[] {
  const taught = db
    .select()
    .from(experimentObservations)
    .where(eq(experimentObservations.experimentId, row.id))
    .orderBy(asc(experimentObservations.outcomeAt), asc(experimentObservations.id))
    .all()
    .map((o) => ({ at: o.outcomeAt, id: o.id, observation: { nodeId: `${o.skillId}:${o.nodeKey}`, stratum: o.stratum, arm: o.arm, outcome: o.outcome } }));
  return [...taught, ...probeResults(db, row)]
    .sort((a, b) => (a.at === null ? 1 : 0) - (b.at === null ? 1 : 0) || (a.at ?? 0) - (b.at ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((x) => x.observation);
}

/** Settles a question once every arm has enough results, and puts what it found to the learner. Once only. */
function settleIfReady(tx: Tx, row: ExperimentRow, at: number): void {
  const readout = evaluate(row.experiment, observationsOf(tx, row), row.seed);
  if (!settle(readout).settled) return;
  tx.update(experiments).set({ status: 'settled', readout, settledAt: at, updatedAt: at }).where(eq(experiments.id, row.id)).run();
  // A difference is put to the learner as a suggestion; nothing about their lessons changes by itself.
  proposeFromExperiment(tx, row.profileId, row.experiment, readout, at);
}

/** A question's row, made if the learner has none yet. A question a check is for may still be waiting its turn in lessons. */
export function ensureExperiment(tx: Tx, profileId: string, experiment: ExperimentId, now: number): ExperimentRow {
  const have = tx.select().from(experiments).where(and(eq(experiments.profileId, profileId), eq(experiments.experiment, experiment))).get();
  if (have) return have;
  const meta = stamp(now);
  tx.insert(experiments).values({ ...meta, profileId, experiment, seed: meta.id, status: 'running', readout: null, settledAt: null }).run();
  return tx.select().from(experiments).where(eq(experiments.id, meta.id)).get()!;
}

/**
 * Where a question stands and how fast lessons are settling things, for deciding whether a written check is worth
 * having (`probe.ts`). Read-only: looking makes no row.
 */
export function probeQuestion(db: DbLike, profileId: string, experiment: ExperimentId, now: number): ProbeQuestion {
  const rows = db.select().from(experiments).where(eq(experiments.profileId, profileId)).all();
  // The question lessons are settling now: the first in order with no verdict. It may have no row yet.
  const runningId = EXPERIMENT_ORDER.find((id) => rows.find((r) => r.experiment === id)?.status !== 'settled');
  const running = rows.find((r) => r.experiment === runningId);
  const since = now - PROBE_RULES.slowDays * 86_400_000;
  const recent = running
    ? db.select({ at: experimentObservations.outcomeAt }).from(experimentObservations).where(eq(experimentObservations.experimentId, running.id)).all().filter((o) => o.at !== null && o.at >= since).length +
      probeResults(db, running).filter((p) => p.at >= since).length
    : 0;
  const first = db.select({ at: receipts.createdAt }).from(receipts).where(and(eq(receipts.profileId, profileId), eq(receipts.kind, 'encode'))).orderBy(asc(receipts.createdAt)).get();
  return { settled: rows.find((r) => r.experiment === experiment)?.status === 'settled', studyingSince: first?.at ?? null, recentOutcomes: recent };
}

/**
 * Called when both of a check's questions from memory have been graded: the two grades become that check's
 * results, and the question is settled if it now can be. A check that finishes after the verdict adds nothing to it.
 */
export function recordProbeOutcome(tx: Tx, probeId: string, outcomes: Record<string, number>, now: number): void {
  const probe = tx.select().from(profileProbes).where(eq(profileProbes.id, probeId)).get();
  if (!probe || probe.outcomeAt !== null) return;
  const row = ensureExperiment(tx, probe.profileId, probe.design.experiment, now);
  if (row.status === 'settled') return;
  tx.update(profileProbes).set({ outcomes, outcomeAt: now, updatedAt: now }).where(eq(profileProbes.id, probeId)).run();
  settleIfReady(tx, row, now);
}

/**
 * Called with a concept's first graded review: it becomes that concept's outcome, and if every
 * arm now has enough of them the experiment is settled, once. Later reviews change nothing.
 */
export function recordExperimentOutcome(tx: Tx, receipt: { skillId: string; nodeKey: string; grade: string; createdAt: number }): void {
  if (receipt.grade === 'ungradable') return;
  const seen = tx.select().from(experimentObservations).where(and(eq(experimentObservations.skillId, receipt.skillId), eq(experimentObservations.nodeKey, receipt.nodeKey))).get();
  if (!seen || seen.outcome !== null) return;
  const row = tx.select().from(experiments).where(eq(experiments.id, seen.experimentId)).get();
  // An outcome that arrives after the verdict is not added to it: no peeking, and no re-testing.
  if (!row || row.status === 'settled') return;
  tx.update(experimentObservations)
    .set({ outcome: receipt.grade === 'recalled' ? 1 : receipt.grade === 'partial' ? 0.5 : 0, outcomeAt: receipt.createdAt, updatedAt: receipt.createdAt })
    .where(eq(experimentObservations.id, seen.id))
    .run();
  settleIfReady(tx, row, receipt.createdAt);
}

export interface ExperimentView {
  experiment: ExperimentId;
  trait: TraitId;
  status: 'running' | 'settled';
  readout: ExperimentReadout;
  /** One or two sentences for the learner: counts in words, never a p-value. */
  line: string;
}

/** Every experiment a learner has, with where it stands. */
export function experimentViews(db: DbLike, profileId: string): ExperimentView[] {
  return db
    .select()
    .from(experiments)
    .where(eq(experiments.profileId, profileId))
    .all()
    .map((row) => {
      // A settled experiment shows the verdict it settled with; a running one is only ever "collecting".
      const readout = row.status === 'settled' && row.readout ? (row.readout as ExperimentReadout) : evaluate(row.experiment, observationsOf(db, row), row.seed, { minPerArm: Number.MAX_SAFE_INTEGER });
      return { experiment: row.experiment, trait: EXPERIMENTS[row.experiment].trait, status: row.status, readout, line: experimentLine(row.status, readout, row.status === 'settled' ? 0 : probeResults(db, row).length) };
    });
}

/** `fromChecks`: how many of a running question's results came from written checks rather than first reviews. */
function experimentLine(status: 'running' | 'settled', readout: ExperimentReadout, fromChecks = 0): string {
  if (status === 'settled') return readoutLine(readout);
  const total = readout.arms[0].count + readout.arms[1].count;
  if (fromChecks > 0) {
    const reviews = total - fromChecks;
    const checks = fromChecks / 2;
    const added = `${checks === 1 ? 'One quick check has' : `${checks} quick checks have`} added ${fromChecks} results`;
    return `${reviews === 0 ? `${added}.` : `${reviews} ${reviews === 1 ? 'idea has' : 'ideas have'} had a first review so far, and ${added[0]!.toLowerCase()}${added.slice(1)}.`} It takes about thirty results before the app can tell.`;
  }
  return total === 0 ? 'Your lessons are trying both ways. The first results come with your first reviews.' : `${total} ${total === 1 ? 'idea has' : 'ideas have'} had a first review so far. It takes about thirty before the app can tell.`;
}

/** Applies what the experiments have found to the three traits they settle (DECISIONS §2.14). */
export function withExperiments(traits: Record<TraitId, TraitJson>, views: ExperimentView[]): Record<TraitId, TraitJson> {
  const out = { ...traits };
  for (const view of views) {
    const trait = out[view.trait];
    if (view.status !== 'settled') continue;
    const verdict = settle(view.readout).value;
    out[view.trait] = { ...trait, status: 'settled', needs_evidence: false, value: { ...trait.value, experiment: verdict }, evidence_refs: [...new Set([...trait.evidence_refs, `experiments.${view.experiment}`])] };
  }
  return out;
}
