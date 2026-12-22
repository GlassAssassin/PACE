// The schedule-fit simulation (docs/SCHEDULE_FIT_SIMULATION.md). It runs the real optimizer a few
// thousand times, so it is opt-in: set PACE_FIT_SIM to a file path and the table is written there.
//
//   PACE_FIT_SIM=fit-sim.md pnpm vitest run apps/server/src/scheduleFit.sim
import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { candidateParams, DEFAULT_PARAMS, FIT_RULES, fitItems, lossGain, reviewLosses, splitByTime, tierFor, type CardHistory, type FitTier } from '@pace/core';
import { simulateHistories } from '../../../packages/core/src/scheduling/fitTesting';
import { optimizerFitter } from './scheduleFit';

const OUT = process.env.PACE_FIT_SIM;
const LEARNERS = Number(process.env.PACE_FIT_SIM_LEARNERS ?? 24);
const DAYS = Number(process.env.PACE_FIT_SIM_DAYS ?? 120);

const KINDS = [
  { name: 'Standard (the timing already fits)', stabilityFactor: 1, growthFactor: 1 },
  { name: 'New ideas fade fast (starting stability x0.35)', stabilityFactor: 0.35, growthFactor: 1 },
  { name: 'New ideas stick (starting stability x2.5)', stabilityFactor: 2.5, growthFactor: 1 },
  { name: 'Fades fast and reviews help less (x0.5, growth x0.6)', stabilityFactor: 0.5, growthFactor: 0.6 },
  { name: 'Sticks and reviews help more (x2, growth x1.6)', stabilityFactor: 2, growthFactor: 1.6 },
] as const;
/** [what the table calls it, standard errors required, held-out reviews that must have been forgotten]. */
const RULES: [string, number, number][] = [
  ['Any improvement (the test as the spec words it)', 0, 0],
  ['2 standard errors', 2, 0],
  ['2 standard errors, 3 forgotten', 2, 3],
  ['2.5 standard errors, 3 forgotten', 2.5, 3],
  [`${FIT_RULES.judgeStandardErrors} standard errors, ${FIT_RULES.minHeldOutForgotten} forgotten (in use)`, FIT_RULES.judgeStandardErrors, FIT_RULES.minHeldOutForgotten],
  ['3 standard errors, 5 forgotten', 3, 5],
];

/** What the learner had done by `until`: cards learned by then, with their reviews up to then. */
const upTo = (histories: readonly CardHistory[], until: number): CardHistory[] =>
  histories.filter((h) => h.learnedAt <= until).map((h) => ({ ...h, reviews: h.reviews.filter((r) => r.at <= until) }));

interface Look { usable: number; held: number; forgotten: number; tier: FitTier; gain: number; standardErrors: number }

describe.skipIf(!OUT)('schedule fit simulation', () => {
  it(
    'measures how often a fit passes, by rule and by kind of learner',
    async () => {
      const lines: string[] = [];
      const raw: { kind: string; learner: number; looks: Look[] }[] = [];
      for (const kind of KINDS) {
        const perLearner: Look[][] = [];
        // The standard learner sets the false-alarm rate, the number that matters most, so there are more of them.
        const learners = kind.stabilityFactor === 1 && kind.growthFactor === 1 ? LEARNERS : Math.ceil(LEARNERS / 2);
        for (let n = 0; n < learners; n++) {
          const histories = simulateHistories({ seed: `${kind.name}:${n}`, days: DAYS, stabilityFactor: kind.stabilityFactor, growthFactor: kind.growthFactor });
          const times = fitItems(histories).map((i) => i.at);
          const looks: Look[] = [];
          // A fit at 64 usable reviews, then after every 100 more, as the app does.
          for (let usable = FIT_RULES.minUsable; usable <= times.length; usable += FIT_RULES.refitEveryReviews) {
            const items = fitItems(upTo(histories, times[usable - 1]!));
            const { train, test } = splitByTime(items);
            const fitted = await optimizerFitter.fit(train);
            const before = reviewLosses(DEFAULT_PARAMS, test);
            const tiers: FitTier[] = tierFor(items.length) === 'full' ? ['full', 'starting_stability'] : ['starting_stability'];
            const best = tiers
              .map((tier) => ({ tier, losses: reviewLosses(candidateParams(tier, fitted), test) }))
              .map((c) => ({ ...c, loss: c.losses.reduce((a, b) => a + b, 0) / c.losses.length }))
              .sort((a, b) => a.loss - b.loss)[0]!;
            looks.push({ usable: items.length, held: test.length, forgotten: test.filter((t) => t.ratings.at(-1) === 1).length, tier: best.tier, ...lossGain(before, best.losses) });
          }
          perLearner.push(looks);
          raw.push({ kind: kind.name, learner: n, looks });
        }
        const share = (count: number): string => `${((100 * count) / learners).toFixed(0)}%`;
        const passes = (look: Look, z: number, forgotten: number): boolean => look.gain > FIT_RULES.minImprovement && look.standardErrors >= z && look.forgotten >= forgotten;
        const usable = perLearner.map((l) => l.at(-1)?.usable ?? 0);
        lines.push(`### ${kind.name}`, '', `${learners} learners, ${DAYS} days, ${Math.round(usable.reduce((a, b) => a + b, 0) / learners)} usable reviews on average, about ${perLearner[0]!.length} fits each.`, '');
        lines.push('| Rule | Passed at the first fit (64 reviews) | Passed by 264 reviews | Passed at any fit | Fits passed, of all fits |', '|---|---:|---:|---:|---:|');
        for (const [name, z, forgotten] of RULES) {
          const first = perLearner.filter((l) => l[0] && passes(l[0], z, forgotten)).length;
          const early = perLearner.filter((l) => l.slice(0, 3).some((x) => passes(x, z, forgotten))).length;
          const any = perLearner.filter((l) => l.some((x) => passes(x, z, forgotten))).length;
          const all = perLearner.flat();
          lines.push(`| ${name} | ${share(first)} | ${share(early)} | ${share(any)} | ${((100 * all.filter((x) => passes(x, z, forgotten)).length) / all.length).toFixed(1)}% |`);
        }
        const all = perLearner.flat();
        lines.push('', `Mean held-out gain over all fits: ${(all.reduce((a, b) => a + b.gain, 0) / all.length).toFixed(4)}. Fits where the full tier predicted better: ${all.filter((x) => x.tier === 'full').length} of ${all.length}.`, '');
      }
      writeFileSync(OUT!, lines.join('\n'));
      // Every fit as data, so a rule can be judged without running the optimizer again.
      writeFileSync(`${OUT!}.json`, JSON.stringify(raw));
      expect(lines.length).toBeGreaterThan(0);
    },
    3 * 60 * 60 * 1000,
  );
});
