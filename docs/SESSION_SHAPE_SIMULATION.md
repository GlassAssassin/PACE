# Session-shape threshold simulation

Run on 15 November 2026 with Node 24.22.2 and Vitest 5.1.0. The two simulation tests took **3.54 + 5.74 = 9.28 seconds**; the combined module/unit/simulation run passed all 29 tests in 9.57 seconds. The simulation uses the production functions with **1,023 shuffles per test**, versus **10,000 in production**. There are no dependencies, database changes, public barrel exports or integration changes in this work.

> **Changed at integration (15 November 2026).** Three things differ from the module as first delivered, and every table below is from a rerun with them in place: the gap that starts a new sitting is 20 minutes (was 10), a sitting counts from 4 answers (was 6), and the cut named in a fade is the one with the largest fall (was the earliest that passed). The first two do not change the simulated histories (their sittings are on separate days and almost always hold more than six answers); the tables differ slightly from the first run because the rule set named "Selected" is the new default.

## Selected rules and test

| Rule | Default | Reason |
| --- | --- | --- |
| `gapMinutes` | 20 | A gap strictly over twenty minutes starts another sitting; an exact twenty-minute gap stays together. A design choice: a lesson can hold more than ten minutes of reading between two graded answers. |
| `minAnswers` | 4 | Exclude sittings with very little graded evidence. A design choice: a quick review of five questions, or a short lesson, is a study session too. |
| `minSittings` | 10 | Required by DECISIONS section 2.14. |
| `cuts` | 10, 15, 20, 25, 30, 35 | Five-minute grid covering practical session lengths without too many late, sparse tests. |
| `minSittingsPerCut` | 6 | Permit the first look to use longer sittings even when several of the ten are too short for a cut. |
| `minAnswersPerSide` | 2 | Better early detection of a 0.20 drop than the tested three- and four-answer floors. Each side still needs more than one answer. |
| `minDrop` | 0.10 | Retain moderate drops that are diluted at a nearby cut; 0.15 lost detection after minute 25. |
| `alpha` | 0.05 | A budget for the entire cut family and all scheduled looks, not 0.05 per test. |
| `shuffles` | 10,000 | Finer Monte Carlo resolution than the simulation, including the smaller later-look allowances. |

For each cut, a sitting contributes only if it has enough answers strictly before the cut and at or after it. Compute its mean-before minus mean-after drop. Sittings have equal weight, so a dense sitting cannot dominate a sparse one. The displayed `before` and `after` values are also means of sitting means over the same participating sittings. A cut requires at least six such sittings.

The statistic is `sum(drop) / sqrt(sum(drop * drop))`, or zero for all-zero differences. This standardizes cuts with different numbers and variances of differences; the denominator stays fixed under sign flips. Every shuffle flips one sign per counted sitting, **sharing that sign across all eligible cuts**, including cuts that cannot pass the observed minimum-drop threshold. The null statistic is the maximum across cuts. A cut's family-adjusted p-value is `(1 + shuffles at least as extreme) / (1 + shuffles)`; ties include a small roundoff tolerance. Requiring the observed minimum drop is an additional filter. The earliest passing cut is reported, not the cut with the smallest p-value or largest drop.

At counted sittings 10, 20, 40, 80, the allowances are **0.025, 0.0125, 0.00625, 0.003125**. At look index `k`, starting at zero, use `alpha / 2^(k+1)`. These sum to 0.05 over all future doublings. Under jointly sign-symmetric null differences, the maximum test controls the cuts within a look and the union bound controls all looks without requiring independence between them. Equal expected accuracy alone does not guarantee sign symmetry: unequal early/late answer counts and skewed binary outcomes can violate it. The empirical null simulation below checks this more realistic case; it does not establish a universal mathematical guarantee for arbitrary learner histories.

Production's minimum possible p-value is `1/10001`. At looks of 2,560 sittings and beyond the allocated allowance falls below that resolution, so fixed defaults cannot issue a new fade verdict there. This is conservative; a caller wanting such late detection needs a separately validated shuffle budget. Simulation's minimum is `1/1024`; every tested allowance, including alpha 0.025 at 80 sittings in the alternatives, is above it.

## Synthetic learners

There are **200 histories per case**, eight cases, with looks at exactly 10, 20, 40 and 80 **counted** sittings. Each sitting starts on a separate day. Its planned duration is uniform from **8 to 50 minutes**. The first answer is at minute zero; subsequent spacing is independently uniform from **0.5 to 3 minutes**, stopping before the planned end. Actual first-to-last duration can therefore be almost three minutes shorter. Times are rounded to epoch milliseconds. Sittings with fewer than six answers remain in the input but do not advance the counted-sitting prefix. Simulation continues until 80 counted sittings are available.

Each learner's baseline accuracy is uniform from **0.55 to 0.90**, with an independent daily offset uniform from **-0.08 to +0.08**. Outcomes are Bernoulli right/wrong; unit tests also exercise half credit. Fade subtracts a fixed **0.10, 0.20 or 0.30** from accuracy at and after **15 or 25 minutes**. The no-fade model has no within-sitting trend. The confounded model also has no fatigue, but answers at and after minute 20 are **0.10 harder**, representing reviews first and new material later.

All draws use `createRng` (`mulberry32-v1`). The seed family is `session-shape-simulation-v1:<learner>:answers`; the test seed ends in `:test`, with the module adding its version and counted-sitting number. Baselines, timing, day effects, outcome uniforms and test signs are shared across scenarios and rule alternatives to reduce comparison noise. Histories continue unchanged after a fade report: proposals are not applied in this simulation. Cases and looks are therefore correlated, and repeated reports are not independent observations.

## Alternatives

The bounded tuning sweep used the first **64 learners**, common histories and 1,023 shuffles per test. Its table is copied from test output. The main 200-learner table includes these 64; it is a larger calibration run, not an independent holdout.

| Rules | No fade called fade by 80 | 0.20 after 15 detected by 20 / 80 | 0.20 after 25 detected by 20 / 80 |
| --- | ---: | ---: | ---: |
| Selected | 3.1% | 79.7% / 100.0% | 51.6% / 100.0% |
| 3 answers/side | 3.1% | 76.6% / 100.0% | 48.4% / 98.4% |
| 4 answers/side | 1.6% | 71.9% / 100.0% | 40.6% / 98.4% |
| Minimum drop 0.15 | 1.6% | 79.7% / 100.0% | 45.3% / 96.9% |
| Cuts 10/20/30 | 3.1% | 60.9% / 96.9% | 39.1% / 87.5% |
| Whole-sequence alpha 0.025 | 1.6% | 62.5% / 100.0% | 31.3% / 93.8% |

The selected settings had the best early detection of a 0.20 drop among these alternatives while meeting the requested empirical ceiling. Raising the answer floor reduced false alarms but delayed detection, especially at minute 25. The coarser grid missed the true points and lost power. Raising the effect floor or halving the error budget also lost detection. The main run found 0.20 drops by 20 sittings in **80.0% / 45.0%** of histories for true points 15 / 25, rising to **100.0% / 98.5%** by any look through 80. Three answers per side, tried during the initial main run, gave 79.0% / 41.5% by 20 and 100.0% / 99.0% by 80, with 2.5% null false alarms; the selected two-answer floor trades some extra false alarms for earlier detection. These small differences do not establish an optimum beyond the tested models and seeds.

## Main output

Table copied from the test's output. Every percentage uses all 200 histories as its denominator. "At this look" counts only the current verdict; "by any look so far" counts a history once if any scheduled look through that row reported fade. Thus the 80-sitting cumulative column is the requested **any-look-through-80** rate, even if an earlier report later disappears. Cut error and compared-sitting means use only fade reports at that row; `-` means no reports or no true fade point. The confounded case has no physiological fade point to localize.

| Case | Counted sittings | Fade at this look | Fade by any look so far | Mean absolute cut error (min) | Mean compared sittings (fade reports) |
| --- | ---: | ---: | ---: | ---: | ---: |
| No fade | 10 | 1.5% | 1.5% | - | 8.3 |
| No fade | 20 | 0.5% | 2.0% | - | 12.0 |
| No fade | 40 | 0.5% | 2.5% | - | 35.0 |
| No fade | 80 | 0.0% | 2.5% | - | - |
| 0.10 after 15 | 10 | 11.5% | 11.5% | 3.5 | 8.3 |
| 0.10 after 15 | 20 | 20.5% | 26.0% | 2.3 | 15.1 |
| 0.10 after 15 | 40 | 30.0% | 42.0% | 1.9 | 30.9 |
| 0.10 after 15 | 80 | 47.5% | 59.5% | 1.4 | 59.4 |
| 0.10 after 25 | 10 | 3.0% | 3.0% | 10.0 | 8.0 |
| 0.10 after 25 | 20 | 9.0% | 10.5% | 4.7 | 13.0 |
| 0.10 after 25 | 40 | 12.0% | 19.0% | 2.9 | 22.4 |
| 0.10 after 25 | 80 | 25.5% | 32.5% | 1.4 | 41.6 |
| 0.20 after 15 | 10 | 38.5% | 38.5% | 2.6 | 8.3 |
| 0.20 after 15 | 20 | 74.5% | 78.5% | 1.9 | 15.1 |
| 0.20 after 15 | 40 | 92.5% | 93.5% | 1.3 | 29.4 |
| 0.20 after 15 | 80 | 100.0% | 100.0% | 0.9 | 59.4 |
| 0.20 after 25 | 10 | 15.5% | 15.5% | 7.7 | 7.7 |
| 0.20 after 25 | 20 | 36.5% | 43.5% | 2.1 | 12.5 |
| 0.20 after 25 | 40 | 71.0% | 77.5% | 1.5 | 20.8 |
| 0.20 after 25 | 80 | 96.5% | 97.5% | 1.7 | 39.5 |
| 0.30 after 15 | 10 | 63.5% | 63.5% | 1.3 | 8.0 |
| 0.30 after 15 | 20 | 96.0% | 96.0% | 0.8 | 15.0 |
| 0.30 after 15 | 40 | 100.0% | 100.0% | 0.5 | 29.8 |
| 0.30 after 15 | 80 | 100.0% | 100.0% | 0.0 | 61.3 |
| 0.30 after 25 | 10 | 29.0% | 29.0% | 5.9 | 7.5 |
| 0.30 after 25 | 20 | 69.0% | 73.0% | 1.5 | 11.7 |
| 0.30 after 25 | 40 | 95.5% | 97.0% | 1.3 | 19.7 |
| 0.30 after 25 | 80 | 100.0% | 100.0% | 1.0 | 40.3 |
| No fade; later 0.10 harder | 10 | 7.0% | 7.0% | - | 8.0 |
| No fade; later 0.10 harder | 20 | 14.0% | 18.5% | - | 13.9 |
| No fade; later 0.10 harder | 40 | 17.0% | 28.5% | - | 26.6 |
| No fade; later 0.10 harder | 80 | 42.0% | 52.5% | - | 50.5 |
| No fade; very accurate (0.92 to 0.98) | 10 | 1.0% | 1.0% | - | 8.0 |
| No fade; very accurate (0.92 to 0.98) | 20 | 0.0% | 1.0% | - | - |
| No fade; very accurate (0.92 to 0.98) | 40 | 0.0% | 1.0% | - | - |
| No fade; very accurate (0.92 to 0.98) | 80 | 0.0% | 1.0% | - | - |
| No fade; very accurate, short sittings (12 to 22 min) | 10 | 0.0% | 0.0% | - | - |
| No fade; very accurate, short sittings (12 to 22 min) | 20 | 0.5% | 0.5% | - | 18.0 |
| No fade; very accurate, short sittings (12 to 22 min) | 40 | 0.0% | 0.5% | - | - |
| No fade; very accurate, short sittings (12 to 22 min) | 80 | 0.0% | 0.5% | - | - |

The ordinary no-fade model reports fade in **2.5% of 200 histories at any look through 80**, meeting the required at-most-5% simulation criterion. One history changes this rate by 0.5 percentage points; 200 histories cannot prove that a population rate is below 5%. Results also have Monte Carlo error from the reduced shuffle count. The suite asserts the null ceiling and detection above 65% for both 0.20 cases.

The confounded case reports fade in **52.5% of 200 histories** despite no fatigue. A real accuracy decline is present, but its cause is task order/difficulty. This module has no question-type or difficulty information and cannot distinguish that from tiring. It must remain a description of later answers and a proposal for the learner to consider, not a diagnosis or an automatic teaching change.

Of the cuts that pass, the one where answers fall the most is reported (the earlier on a tie). The first version of this module reported the earliest passing cut, which is not a consistent estimate of where a fade begins: a later decline drags down everything after an earlier cut, so that cut passes too. With a true 0.30 decline after minute 25 its mean absolute error reached 9.3 minutes at 80 sittings. Choosing the largest fall changes only which cut is named, never whether a fade is reported; the "Mean absolute cut error" column above is for this rule.

Other limits: no dropout, adaptive session lengths, answer-dependent stopping, serially correlated day effects, task mixtures beyond the one confound, missing grades or gradual fades. All-day baseline differences are handled by within-sitting comparisons, but these additional mechanisms need separate validation. Only the stated candidate grid is tested; there is no claim about fades outside it. The gap and answer-count choices are operational definitions, not clinically established thresholds.

## The assumption behind the test, and two cases that press on it

The sign-randomization test is exact only if, with no fade, a sitting's before-minus-after difference is as likely to fall on either side of zero **with the same sizes** (sign symmetry). Equal expected accuracy before and after a cut does not guarantee that. With accuracy near 1 and only a few answers before a cut, the difference is lopsided: usually a small positive number (every early answer right, one late answer wrong) and occasionally a large negative one. An independent review (15 November 2026) pointed this out with a worked counterexample in which ten such sittings pass the first look about one time in six.

Two cases were added to the simulation for it: learners with no fade whose accuracy is between 0.92 and 0.98, with ordinary sittings and with short ones (12 to 22 minutes). They are the last eight rows of the table above. Fade was reported in **1.0%** and **0.5%** of those histories at any look through 80 sittings, lower than for the ordinary no-fade learner. The floor on the size of a fall (`minDrop`, 0.10) is what protects here: the lopsided differences that mislead the test are small ones.

So the 5% ceiling is an **empirical** result for the learners simulated, not a guarantee from the test's mathematics. A pattern of answers outside those simulated could exceed it. That is one more reason a fade is only ever reported as what was seen, and a shorter session only offered.

## Caller contract and reproduction

Supply only graded first attempts and keep rules and the learner's test seed fixed across scheduled looks. `sittingsFrom` accepts any answer order, copies before sorting, validates even dropped sittings, and uses strictly greater gaps. `typicalMinutes` is the rounded median of counted first-to-last durations, including short durations; it is not the requested session length.

Below ten counted sittings, `readSessionShape` returns `collecting` with the exact deficit. At ten the trait can settle even if no cut qualifies. Thereafter **call only when `isLook(count)` is true**, retaining the last persisted verdict between looks. If a caller catches up after several completed looks, process their corresponding historical prefixes; do not spend a look's allowance repeatedly on different snapshots. Off-schedule evaluation is not another valid look. The module remains stateless and does not enforce caller persistence or prevent seed fishing or changing rules after seeing outcomes.

`proposedSessionMinutes` accepts only a fade readout, rounds its cut to whole minutes, rejects a raw cut below five, and returns it only if the rounded value is at least five and strictly below the finite current session length. Default cuts are already whole minutes. Other statuses never propose a change, and this module never proposes a longer session. The learner must still apply or decline the proposal under spec section 7.8. Storage, basis/proposal records, break scheduling and UI are outside this assignment.

From the workspace root in PowerShell:

```powershell
$env:PATH = "$PWD\.tools\node;" + $env:PATH
pnpm vitest run packages/core/src/profile/sessionShape --reporter=verbose --disableConsoleIntercept
pnpm exec eslint packages/core/src/profile/sessionShape.ts packages/core/src/profile/sessionShape.test.ts packages/core/src/profile/sessionShape.sim.test.ts
pnpm --filter @pace/core typecheck
```

The verbose reporter with console interception disabled prints the exact Markdown tables above. Each simulation test has a 90-second limit of its own: with ten cases the main one takes about 8 seconds alone, and it exceeded the suite's 20 seconds once when the whole suite ran under load.
