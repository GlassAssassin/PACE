# Personal-experiment threshold simulation

Run on 12 November 2026 with Node 24.22.2 and Vitest 5.1.0. The simulation uses the production assignment and evaluation functions, with **1,000 shuffles per test** instead of the production 10,000; `EXPERIMENT_RULES` remains **15 per arm, 10,000 shuffles, alpha 0.05**. The combined engine and simulation test run took 7.70 seconds; the separately printed simulation took 6.89 seconds, below the 60-second budget.

There are 300 learners for each of five effects at each of four thresholds (6,000 experiment runs). Each learner takes one lesson of 2–4 new concepts per weekday, five lessons a week, with no missed lessons. Four equally likely strata have baseline recall probabilities 0.55, 0.65, 0.75 and 0.85, averaging 0.70. The true gap is split evenly around each baseline: examples-first gains half the gap and rules-first loses half. Outcomes are binary recalled/missed; unit tests also cover part-right scores.

First reviews are due 1–3 calendar days after teaching, independently of arm and outcome; weekend-due reviews wait until Monday. Reviews happen before the new lesson, ordered by due date with a seeded tie order. Each learner is tested exactly once, at the first graded review bringing both arms to the floor. All graded reviews available at that moment are included, including the faster arm's surplus; pending reviews do not count. Counts of concepts taught include concepts still waiting for review. Weeks are elapsed calendar days, including the settling day, divided by seven. These figures describe one active experiment with every new concept eligible.

The seed family is `experiment-simulation-v1:<learner>`, using `mulberry32-v1` from `random.ts` for every draw. The same learners' course, assignment, delay and outcome draws are reused across effect sizes and thresholds to make their comparisons less noisy; those cells are therefore correlated. Correct/wrong rates use all 300 learners as the denominator. At a true gap of zero, neither arm is correct or wrong: false settle counts either named arm. “Settles” includes `cannot_tell`; the app never keeps testing until a difference appears. P90 is the nearest-rank 90th percentile.

Output copied from the suite:

| Min/arm | True recall gap | Concepts taught mean / p90 | Reviews used mean | Weeks mean / p90 | Correct arm | Wrong arm | False settle |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10 | 0.0% | 24.4 / 27 | 20.7 | 1.62 / 1.71 | n/a | n/a | 0.3% |
| 10 | 5.0% | 24.4 / 27 | 20.7 | 1.62 / 1.71 | 1.3% | 0.0% | n/a |
| 10 | 10.0% | 24.4 / 27 | 20.7 | 1.62 / 1.71 | 2.7% | 0.0% | n/a |
| 10 | 20.0% | 24.4 / 27 | 20.7 | 1.62 / 1.71 | 8.3% | 0.0% | n/a |
| 10 | 30.0% | 24.4 / 27 | 20.7 | 1.62 / 1.71 | 22.0% | 0.0% | n/a |
| 15 | 0.0% | 33.5 / 37 | 30.7 | 2.31 / 2.57 | n/a | n/a | 2.3% |
| 15 | 5.0% | 33.5 / 37 | 30.7 | 2.31 / 2.57 | 3.0% | 0.3% | n/a |
| 15 | 10.0% | 33.5 / 37 | 30.7 | 2.31 / 2.57 | 4.3% | 0.3% | n/a |
| 15 | 20.0% | 33.5 / 37 | 30.7 | 2.31 / 2.57 | 13.0% | 0.0% | n/a |
| 15 | 30.0% | 33.5 / 37 | 30.7 | 2.31 / 2.57 | 34.0% | 0.0% | n/a |
| 20 | 0.0% | 43.9 / 46 | 40.7 | 2.99 / 3.14 | n/a | n/a | 1.7% |
| 20 | 5.0% | 43.9 / 46 | 40.7 | 2.99 / 3.14 | 2.3% | 1.0% | n/a |
| 20 | 10.0% | 43.9 / 46 | 40.7 | 2.99 / 3.14 | 6.0% | 0.7% | n/a |
| 20 | 20.0% | 43.9 / 46 | 40.7 | 2.99 / 3.14 | 19.3% | 0.3% | n/a |
| 20 | 30.0% | 43.9 / 46 | 40.7 | 2.99 / 3.14 | 47.7% | 0.0% | n/a |
| 30 | 0.0% | 63.7 / 67 | 60.8 | 4.32 / 4.71 | n/a | n/a | 2.0% |
| 30 | 5.0% | 63.7 / 67 | 60.8 | 4.32 / 4.71 | 3.3% | 0.7% | n/a |
| 30 | 10.0% | 63.7 / 67 | 60.8 | 4.32 / 4.71 | 11.0% | 0.3% | n/a |
| 30 | 20.0% | 63.7 / 67 | 60.8 | 4.32 / 4.71 | 33.3% | 0.0% | n/a |
| 30 | 30.0% | 63.7 / 67 | 60.8 | 4.32 / 4.71 | 67.7% | 0.0% | n/a |

At 15 per arm, a verdict takes about 33.5 taught concepts and 2.31 weeks, but detects only 13.0% of true 20-point gaps and 34.0% of true 30-point gaps, so **15 does not look sufficient if the goal is to find moderate teaching benefits reliably**. Wrong-arm choices stay below 2% for effects of at least 20 points at every threshold, while false differences occur in 0.3–2.3% of null learners, below the nominal 5% level and the required 8% ceiling; with small binary samples, discrete outcomes and counting all ties make this test conservative, so these rates are not evidence of calibration close to exactly 5%. Raising the floor to 30 roughly doubles the wait to 4.32 weeks and improves detection to 33.3% and 67.7% for 20- and 30-point gaps, respectively; keep the required default unchanged here, then choose an acceptable miss rate before revising the threshold, and treat `no_difference` as insufficient evidence to change teaching rather than proof that the methods are equal.

Limits: this is one binary-outcome model, one seed family, 300 learners per cell, full eligibility, regular attendance and arm-independent review delays; it does not model dropout, selective missing reviews, partial credit frequencies, changing effects, or multiple concurrent experiments. A single learner changes a rate by 0.33 percentage points, and the 1,000-shuffle estimate has Monte Carlo variation near the cutoff. A follow-up threshold decision should use more learners, realistic eligibility and review patterns, and the production shuffle count.

Reproduce from the workspace root with the project's `.tools\node` first on `PATH`:

```powershell
pnpm exec vitest run packages/core/src/profile/experiments.test.ts packages/core/src/profile/experiments.sim.test.ts
pnpm --filter @pace/core typecheck
pnpm exec eslint packages/core/src/profile
```

For visible tables with this Vitest reporter, run `pnpm exec vitest run packages/core/src/profile/experiments.sim.test.ts --reporter=verbose --disableConsoleIntercept`.

Integration contract: `evaluate` accepts optional rule overrides for this simulation and otherwise uses the production rules. `usableForVerdict` returns an empty array before both arms qualify and requires observations in **first-review arrival order**, with one row per concept; a snapshot sorted by teaching time cannot reconstruct when the minimum was first reached. Keep that order when pending outcomes are graded, persist the first `settle` result, and do not evaluate that experiment again. No database, UI, public barrel export or teaching-plan integration is part of this change.
