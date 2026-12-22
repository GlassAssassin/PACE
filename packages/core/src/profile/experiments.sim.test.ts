import { describe, expect, it } from 'vitest';
import { createRng } from '../random';
import { assignArm, evaluate, type ExperimentReadout, type Observation } from './experiments';

const LEARNERS = 300;
const SHUFFLES = 1000;
const EFFECTS = [0, 0.05, 0.10, 0.20, 0.30];
const FLOORS = [10, 15, 20, 30];
// Equal shares have mean difficulty 0.7; +/- effect/2 stays within [0, 1].
const STRATA = [
  { name: 'fact:none:math', recall: 0.55 },
  { name: 'concept:visual:math', recall: 0.65 },
  { name: 'procedure:none:math', recall: 0.75 },
  { name: 'procedure:visual:math', recall: 0.85 },
];
interface PendingReview { observation: Observation; grade: number; dueDay: number; tieOrder: number }
interface LearnerResult { taught: number; reviewed: number; weeks: number; readout: ExperimentReadout }
interface Summary {
  minPerArm: number; effect: number; taught: number; taughtP90: number; reviewed: number;
  weeks: number; weeksP90: number; found: number; wrong: number; falseSettle: number | null;
}

function simulate(learner: number, effect: number, minPerArm: number): LearnerResult {
  // Common course/random draws across thresholds and effects make comparisons less noisy.
  const seed = `experiment-simulation-v1:${learner}`;
  const rng = createRng(`${seed}:lessons`);
  const assigned = new Map<string, number>();
  const counts = new Map<string, number>();
  let pending: PendingReview[] = [];
  const evidence: Observation[] = [];
  let taught = 0;
  for (let day = 0; day < 365; day++) {
    if (day % 7 >= 5) continue;
    // Reviews happen before the new lesson. Weekend-due reviews wait until Monday.
    const due = pending.filter((review) => review.dueDay <= day)
      .sort((a, b) => a.dueDay - b.dueDay || a.tieOrder - b.tieOrder);
    pending = pending.filter((review) => review.dueDay > day);
    for (const review of due) {
      const observation = { ...review.observation, outcome: review.grade };
      evidence.push(observation);
      counts.set(observation.arm, (counts.get(observation.arm) ?? 0) + 1);
      if ((counts.get('example_first') ?? 0) >= minPerArm && (counts.get('rule_first') ?? 0) >= minPerArm) {
        // Exactly one test, at the first qualifying review; never wait for a smaller p-value.
        const readout = evaluate('sequencing', evidence, `${seed}:test`, { minPerArm, shuffles: SHUFFLES });
        if (readout.status === 'collecting') throw new Error('The first eligible verdict must settle.');
        return { taught, reviewed: evidence.length, weeks: (day + 1) / 7, readout };
      }
    }
    const concepts = rng.int(2, 4);
    for (let concept = 0; concept < concepts; concept++) {
      const stratum = rng.pick(STRATA);
      const inStratum = assigned.get(stratum.name) ?? 0;
      const arm = assignArm('sequencing', seed, stratum.name, inStratum);
      assigned.set(stratum.name, inStratum + 1);
      const probability = stratum.recall + (arm === 'example_first' ? effect / 2 : -effect / 2);
      pending.push({
        observation: { nodeId: `concept-${taught++}`, stratum: stratum.name, arm, outcome: null },
        grade: Number(rng.next() < probability), dueDay: day + rng.int(1, 3), tieOrder: rng.next(),
      });
    }
  }
  throw new Error('A synthetic learner did not settle within a year.');
}

function mean(values: number[]): number { return values.reduce((sum, n) => sum + n, 0) / values.length; }
function p90(values: number[]): number { return [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.9) - 1]!; }
const percent = (rate: number): string => `${(rate * 100).toFixed(1)}%`;

describe('personal-experiment threshold simulation', () => {
  it('reports settlement time, false differences, power and wrong-arm choices for 300 learners per cell', () => {
    const summaries: Summary[] = [];
    for (const minPerArm of FLOORS) {
      for (const effect of EFFECTS) {
        const learners = Array.from({ length: LEARNERS }, (_, learner) => simulate(learner, effect, minPerArm));
        const differences = learners.filter((r) => r.readout.status === 'suggestive_difference');
        const found = differences.filter((r) => r.readout.status === 'suggestive_difference' && r.readout.betterArm === 'example_first').length / LEARNERS;
        const wrong = differences.filter((r) => r.readout.status === 'suggestive_difference' && r.readout.betterArm === 'rule_first').length / LEARNERS;
        const falseSettle = effect === 0 ? differences.length / LEARNERS : null;
        summaries.push({
          minPerArm, effect, taught: mean(learners.map((r) => r.taught)), taughtP90: p90(learners.map((r) => r.taught)),
          reviewed: mean(learners.map((r) => r.reviewed)), weeks: mean(learners.map((r) => r.weeks)),
          weeksP90: p90(learners.map((r) => r.weeks)), found, wrong, falseSettle,
        });
      }
    }
    console.log(`Seed: experiment-simulation-v1; ${LEARNERS} learners/cell; ${SHUFFLES} shuffles/test; 5 weekday lessons/week; 2-4 concepts/lesson; first review due 1-3 calendar days later.`);
    console.log([
      '| Min/arm | True recall gap | Concepts taught mean / p90 | Reviews used mean | Weeks mean / p90 | Correct arm | Wrong arm | False settle |',
      '| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
      ...summaries.map((s) => `| ${s.minPerArm} | ${percent(s.effect)} | ${s.taught.toFixed(1)} / ${s.taughtP90} | ${s.reviewed.toFixed(1)} | ${s.weeks.toFixed(2)} / ${s.weeksP90.toFixed(2)} | ${s.effect === 0 ? 'n/a' : percent(s.found)} | ${s.effect === 0 ? 'n/a' : percent(s.wrong)} | ${s.falseSettle === null ? 'n/a' : percent(s.falseSettle)} |`),
    ].join('\n'));
    for (const summary of summaries) {
      if (summary.falseSettle !== null) expect(summary.falseSettle, `false settle at min/arm=${summary.minPerArm}`).toBeLessThan(0.08);
      if (summary.effect >= 0.20) expect(summary.wrong, `wrong arm at min/arm=${summary.minPerArm}, effect=${summary.effect}`).toBeLessThan(0.02);
    }
  }, 55_000);
});
