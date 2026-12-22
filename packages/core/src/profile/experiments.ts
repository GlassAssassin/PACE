import { createRng } from '../random';

export const EXPERIMENTS = {
  sequencing: { trait: 'sequencing', arms: ['example_first', 'rule_first'] },
  format: { trait: 'format_mix', arms: ['text', 'visual'] },
  feedback: { trait: 'feedback_style', arms: ['hint_ladder', 'worked_solution'] },
} as const;
export type ExperimentId = keyof typeof EXPERIMENTS;
export const EXPERIMENT_RULES = { minPerArm: 15, shuffles: 10_000, alpha: 0.05 } as const;

/** One concept taught under an arm; null until its first review is graded. */
export interface Observation { nodeId: string; stratum: string; arm: string; outcome: number | null }
export interface ExperimentRules { minPerArm: number; shuffles: number; alpha: number }
export interface ArmProgress { arm: string; count: number; needed: number }
export interface ArmSummary { arm: string; count: number; mean: number }
interface ReadoutBase { experiment: ExperimentId; trait: typeof EXPERIMENTS[ExperimentId]['trait'] }
interface TestedReadout extends ReadoutBase {
  arms: [ArmSummary, ArmSummary];
  /** Absolute difference of the two arm means, on the outcome's 0..1 scale. */
  difference: number;
  pValue: number;
}
export type ExperimentReadout =
  | (ReadoutBase & { status: 'collecting'; arms: [ArmProgress, ArmProgress] })
  | (TestedReadout & { status: 'suggestive_difference'; betterArm: string })
  | (TestedReadout & { status: 'cannot_tell' });

function positiveInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`${name} must be a positive safe integer.`);
}

/** Each independently seeded block is reproducible without replaying earlier calls. */
export function assignArm(experiment: ExperimentId, seed: string, stratum: string, assignedInStratum: number): string {
  if (!Number.isSafeInteger(assignedInStratum) || assignedInStratum < 0) {
    throw new RangeError('assignedInStratum must be a nonnegative safe integer.');
  }
  const arms: string[] = [...EXPERIMENTS[experiment].arms];
  const block = Math.floor(assignedInStratum / arms.length);
  // Encode the tuple so caller-supplied separators cannot collide with seed boundaries.
  const rng = createRng(JSON.stringify(['experiment-assignment-v1', experiment, seed, stratum, block]));
  for (let i = arms.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [arms[i], arms[j]] = [arms[j]!, arms[i]!];
  }
  return arms[assignedInStratum % arms.length]!;
}

function validateObservations(observations: Observation[]): void {
  const nodes = new Set<string>();
  for (const observation of observations) {
    if (nodes.has(observation.nodeId)) throw new RangeError('A concept may contribute only one first review.');
    nodes.add(observation.nodeId);
    if (observation.outcome !== null && (!Number.isFinite(observation.outcome) || observation.outcome < 0 || observation.outcome > 1)) {
      throw new RangeError('Outcomes must be null or finite numbers from 0 to 1.');
    }
  }
}

/**
 * Input order is first-review arrival order, not teaching order. Return all usable rows through
 * the first arrival that brings both arms to the floor, including any surplus on the faster arm.
 * Return [] until both arms qualify. Null rows do not count; their positions carry no review time.
 * A teaching-ordered snapshot cannot reconstruct that moment: callers must retain arrival order.
 */
export function usableForVerdict(observations: Observation[], minPerArm: number): Observation[] {
  positiveInteger(minPerArm, 'minPerArm');
  validateObservations(observations);
  const counts = new Map([...new Set(observations.map((o) => o.arm))].map((arm) => [arm, 0]));
  if (counts.size > 2) throw new RangeError('An experiment must have two arms.');
  if (counts.size < 2) return [];
  const usable: Observation[] = [];
  for (const observation of observations) {
    if (observation.outcome === null) continue;
    usable.push(observation);
    counts.set(observation.arm, counts.get(observation.arm)! + 1);
    if ([...counts.values()].every((count) => count >= minPerArm)) return usable;
  }
  return [];
}

function randomizationP(usable: Observation[], arms: [ArmSummary, ArmSummary], seed: string, shuffles: number): number {
  const strata = new Map<string, { labels: number[]; outcomes: number[] }>();
  let total = 0;
  for (const observation of usable) {
    let stratum = strata.get(observation.stratum);
    if (!stratum) {
      stratum = { labels: [], outcomes: [] };
      strata.set(observation.stratum, stratum);
    }
    stratum.labels.push(Number(observation.arm === arms[0].arm));
    stratum.outcomes.push(observation.outcome!);
    total += observation.outcome!;
  }
  const groups = [...strata.values()];
  const rng = createRng(seed);
  const observed = Math.abs(arms[0].mean - arms[1].mean);
  let extreme = 0;
  for (let shuffle = 0; shuffle < shuffles; shuffle++) {
    let firstSum = 0;
    for (const { labels, outcomes } of groups) {
      for (let i = labels.length - 1; i > 0; i--) {
        const j = rng.int(0, i);
        [labels[i], labels[j]] = [labels[j]!, labels[i]!];
      }
      for (let i = 0; i < labels.length; i++) firstSum += labels[i]! * outcomes[i]!;
    }
    const statistic = Math.abs(firstSum / arms[0].count - (total - firstSum) / arms[1].count);
    // Include ties despite roundoff when fractional outcomes are summed in a different order.
    if (statistic + 1e-12 >= observed) extreme++;
  }
  return (extreme + 1) / (shuffles + 1);
}

/**
 * Evaluate once the floor is met. The caller stores the first settled verdict and stops calling.
 * Optional rule overrides support threshold simulation; production uses EXPERIMENT_RULES.
 */
export function evaluate(
  experiment: ExperimentId, observations: Observation[], seed: string,
  overrides: Partial<ExperimentRules> = {},
): ExperimentReadout {
  const rules = { ...EXPERIMENT_RULES, ...overrides };
  positiveInteger(rules.minPerArm, 'minPerArm');
  positiveInteger(rules.shuffles, 'shuffles');
  if (!Number.isFinite(rules.alpha) || rules.alpha <= 0 || rules.alpha >= 1) throw new RangeError('alpha must be between 0 and 1.');
  validateObservations(observations);
  const definition = EXPERIMENTS[experiment];
  const armNames: readonly string[] = definition.arms;
  const counts = [0, 0];
  for (const observation of observations) {
    const index = armNames.indexOf(observation.arm);
    if (index < 0) throw new RangeError(`Unknown arm for ${experiment}: ${observation.arm}`);
    if (observation.outcome !== null) counts[index] = counts[index]! + 1;
  }
  const base: ReadoutBase = { experiment, trait: definition.trait };
  const progress = definition.arms.map((arm, i) => ({ arm, count: counts[i]!, needed: Math.max(0, rules.minPerArm - counts[i]!) })) as [ArmProgress, ArmProgress];
  if (progress.some((arm) => arm.needed > 0)) return { ...base, status: 'collecting', arms: progress };

  const usable = usableForVerdict(observations, rules.minPerArm);
  const summaries = definition.arms.map((arm) => {
    const rows = usable.filter((o) => o.arm === arm);
    return { arm, count: rows.length, mean: rows.reduce((sum, o) => sum + o.outcome!, 0) / rows.length };
  }) as [ArmSummary, ArmSummary];
  const pValue = randomizationP(usable, summaries, JSON.stringify(['experiment-test-v1', experiment, seed]), rules.shuffles);
  const tested = { ...base, arms: summaries, difference: Math.abs(summaries[0].mean - summaries[1].mean), pValue };
  return pValue < rules.alpha
    ? { ...tested, status: 'suggestive_difference', betterArm: summaries[summaries[0].mean > summaries[1].mean ? 0 : 1].arm }
    : { ...tested, status: 'cannot_tell' };
}

/** Store this result on the first settled readout; do not repeatedly test later reviews. */
export function settle(readout: ExperimentReadout): { settled: boolean; value: string | null } {
  if (readout.status === 'collecting') return { settled: false, value: null };
  return { settled: true, value: readout.status === 'cannot_tell' ? 'no_difference' : readout.betterArm };
}

const ARM_WORDS: Record<string, string> = {
  example_first: 'an example first', rule_first: 'the rule first', text: 'text', visual: 'pictures',
  hint_ladder: 'hints one step at a time', worked_solution: 'a worked solution',
};
const DEFAULT_WORDS: Record<ExperimentId, string> = {
  sequencing: 'lessons keep starting with an example',
  format: 'lessons keep using a mix of ways to explain things',
  feedback: 'you keep getting hints one step at a time after a miss',
};

/** Learner-facing wording includes counts, never significance jargon or p-values. */
export function readoutLine(readout: ExperimentReadout): string {
  const total = readout.arms[0].count + readout.arms[1].count;
  if (readout.status === 'collecting') {
    const needed = readout.arms[0].needed + readout.arms[1].needed;
    return `So far, ${total} ${total === 1 ? 'idea has' : 'ideas have'} had a first review. At least ${needed} more ${needed === 1 ? 'idea needs' : 'ideas need'} a first review before the app can tell.`;
  }
  if (readout.status === 'cannot_tell') {
    return `Over ${total} ideas (${readout.arms[0].count} and ${readout.arms[1].count} taught each way), there was no clear difference, so ${DEFAULT_WORDS[readout.experiment]}.`;
  }
  const better = readout.arms.find((arm) => arm.arm === readout.betterArm)!;
  const other = readout.arms.find((arm) => arm.arm !== readout.betterArm)!;
  return `Over ${total} ideas, you remembered those taught with ${ARM_WORDS[better.arm]} better: ${Math.round(better.mean * 100)}% across ${better.count} ideas against ${Math.round(other.mean * 100)}% across ${other.count} taught with ${ARM_WORDS[other.arm]}.`;
}
