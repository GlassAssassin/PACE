# Whole-learner profile simulation

Run on 12 November 2026 with Node 24.22.2 and Vitest 5.1.0. The standalone suite takes about 6 seconds, below the 60-second budget.

**This report has two parts in time.** The suite and the first version of this report were written against the app as it was, changing no production code. That version found the calibration rule unreliable (below). That one rule was then changed in the app, adjusted the suite where it depended on the old rule, and reran it. Every table here is from the rerun; the first version's calibration figures are quoted where they are the reason for the change. Nothing else in the app was changed because of this report.

**The rule that changed.** Calibration used to settle on a count alone: ten answers with a "how sure" pick, then wording by whether the mean of confidence minus outcome was beyond ±0.10. It now settles at ten answers only when the lean is either absent (within ±0.10) or clear: beyond ±0.10 **and** at least three standard errors from zero (`CALIBRATION_LEAN` in `traits.ts`). A lean the app cannot tell from noise is "Still learning about you", with wording that names no direction. The suite exercises the production assessment plans, adaptive trials, scoring through `computeMetrics`, chunk recommendation, trait rules, experiment assignment/evaluation/settlement, and check blocking rules. It constructs plain evidence; it never reads a database.

There are **300 learners per case**, followed for 12 calendar weeks. Regular learners study Monday–Friday; sparse learners study Monday and Thursday. Both take each offered memory activity with probability 0.80. The reluctant/few-visuals case studies Monday–Friday, takes each offered activity with probability 0.03, and has fewer concepts eligible for the format experiment. Part 2 is offered from session 2; part 3 from session 3, after part 2 and on a later session. A declined activity is offered again next session; a completed activity is never repeated. Assessments happen at the start of the session, before ordinary practice. There is no dropout, Quick session, Focus profile, accommodation, interruption, automatic retake, or lesson-length adjustment from the measured chunk size.

Every session completes all due reviews before one lesson of 2–4 new concepts, uniformly drawn. First reviews are due 1–3 calendar days after teaching; subsequent reviews follow gaps of 4, 8, 16 and 32 days. Reviews falling on non-study days wait for the next session. Due date and seeded tie order determine arrival order. Every answer is a first attempt; there are no retries. A review resets the forgetting clock even after a miss. A learner's per-day forgetting rate is uniform on [0.025, 0.080). Each concept's initial expected score is equally likely to be 0.55, 0.60, 0.65 or 0.70. Review expected score is `clamp(initial * exp(-rate * elapsedDays), 0.50, 0.65)`, plus its assigned teaching effect. Scores are recalled (1), part-right (0.5), or missed (0), with probabilities `expected - 0.10`, 0.20, and `0.90 - expected`. This floor represents recovery from repeated teaching/review; it is a modeling assumption, not a production scheduling rule.

Each learner has a true forward span uniform on the integers 3–9. True backward and spatial spans are forward minus one plus independent uniform integer offsets -1, 0 or 1, clipped to 2–8. Word-list ability is `(forward - 3) / 6` plus uniform noise in [-0.10, 0.10), clipped to [0, 1]. The true chunk target is the rounded noise-free equal-weight mean of normalized forward, backward, spatial and word-list ability, mapped to 2–7. This stipulates a target on the app's heuristic scale; it does not validate that scale against real learning outcomes.

Responses use the actual `buildPart2`/`buildPart3` words, pairs and sequences. A requested span trial succeeds with probability 0.97 below the true span, 0.80 at it, 0.25 one above, and 0.02 further above. A failure submits an empty response, without a timeout flag. `nextSpanTrial` controls all stopping. Word recall is independent per target with probability word ability plus 0.12 per additional study trial, clipped to [0, 1]. Pair acquisition accuracy is 0.50 then 0.65; delayed responses use the forgetting model with the recorded 8-minute word and 2-minute pair delays. All metrics come from these responses. The separate common-lapse stress case subtracts three from every true span for this assessment and 0.45 from word-recall probability. It assumes an unflagged common bad day for **every** learner in that case; it is not a population prevalence estimate.

Learner calibration bias is equally likely to be -0.20, -0.08, 0, +0.08 or +0.20; confidence-pick skipping is equally likely to be 0%, 25%, 50% or 90%. Picks use the real 25/50/70/90 scale. Stochastic interpolation between adjacent picks makes expected confidence equal expected score plus the learner's true bias. The model's score bounds ensure this needs no clipping. Pick skipping is independent of outcome, bias and difficulty. Assessment picks are combined with receipt evidence through `withAssessedCalibration`; assessment calibration with fewer than five picks is unavailable, as in production.

The three experiments run one at a time in production `EXPERIMENT_ORDER`: sequencing (examples/rules), feedback (hints/worked solution), then format (text/visual). Each learner independently has a true signed expected-score gap of 0, +0.10 or -0.10 for each question, equally likely; half the gap is added to the first arm and subtracted from the second. Effects remain fixed. Every new concept is eligible for sequencing and feedback; 50% are visual in regular/sparse cases and 15% in the reluctant case. Kind is equally likely fact/concept/procedure; strata are kind × visual affordance × one math domain. `assignArm` assigns within strata. Only a concept's first-ever review contributes to its experiment. The first arrival bringing both arms to 15 observations triggers exactly one `evaluate` and `settle`, including the faster arm's surplus. `cannot_tell` counts as settled; there is no repeated testing. The next question can begin in that day's lesson.

The seed family is `profile-simulation-v1:<learner>`, with separate parameter, assessment, course/case and activity-attendance streams. Every draw, including production assignment and randomization draws, uses `createRng` (`mulberry32-v1`). The same learners and assessment responses are reused across attendance cases. Threshold comparisons reuse the same 300 courses, answer outcomes, confidence uniforms and check-acceptance draws; their cells are correlated. P90 is the nearest-rank 90th percentile. Settlement means the **first** settled event. Sessions/weeks summaries condition on settlement; the last column retains all 300 learners and exposes censoring. Weeks include the settling day and equal `(day + 1) / 7`.

**When this simulation was run, retention and session shape had no settling rule in the app, and they are not simulated here as settling traits.** Both rules were added on 15 November 2026, each with a simulation of its own (`docs/SCHEDULE_FIT_SIMULATION.md`, `docs/SESSION_SHAPE_SIMULATION.md`). The rest of this paragraph is as written at the time. The presence of a retention review-count constant does not implement a fit or settlement rule. This report therefore cannot claim that the whole profile becomes complete. Delayed assessment recall is scored, but no retention-trait estimate is inferred.

Output copied from the suite:

| Case | Trait | Sessions mean / p90 | Weeks mean / p90 | Never in 12 weeks |
| --- | --- | --- | --- | --- |
| Regular | How much at once | 2.24 / 3.00 | 0.32 / 0.43 | 36.3% |
| Regular | Calibration | 8.11 / 16.00 | 1.45 / 3.14 | 0.3% |
| Regular | sequencing | 12.09 / 14.00 | 2.30 / 2.57 | 0.0% |
| Regular | feedback | 23.37 / 26.00 | 4.53 / 5.14 | 0.0% |
| Regular | format | 44.93 / 50.00 | 8.83 / 9.71 | 0.0% |
| Sparse | How much at once | 2.19 / 3.00 | 0.68 / 1.14 | 36.3% |
| Sparse | Calibration | 6.47 / 14.00 | 2.86 / 6.57 | 2.0% |
| Sparse | sequencing | 11.63 / 13.00 | 5.42 / 6.14 | 0.0% |
| Sparse | feedback | 22.15 / 24.00 | 10.68 / 11.57 | 6.3% |
| Sparse | format | n/a | n/a | 100.0% |
| Reluctant / few visuals | How much at once | 21.46 / 44.00 | 4.12 / 8.57 | 48.0% |
| Reluctant / few visuals | Calibration | 8.70 / 16.00 | 1.56 / 3.14 | 0.3% |
| Reluctant / few visuals | sequencing | 12.26 / 14.00 | 2.32 / 2.57 | 0.0% |
| Reluctant / few visuals | feedback | 23.54 / 26.00 | 4.56 / 5.14 | 0.0% |
| Reluctant / few visuals | format | n/a | n/a | 100.0% |

Working-memory false settlement means a settled recommendation at least two ideas away from the true chunk target. Both denominators are shown; never settling is not counted as a false settlement.

| Case | Activity taken | Chunk settled | Wrong chunk / all | Wrong chunk / settled |
| --- | --- | --- | --- | --- |
| Regular | 100.0% | 63.7% | 0.0% | 0.0% |
| Sparse | 100.0% | 63.7% | 0.0% | 0.0% |
| Reluctant / few visuals | 81.0% | 52.0% | 0.0% | 0.0% |

| Memory noise | Settled | Wrong chunk / all | Wrong chunk / settled |
| --- | --- | --- | --- |
| Independent trial noise | 63.7% | 0.0% | 0.0% |
| Shared -3 span / -0.45 word lapse | 73.3% | 36.7% | 50.0% |

The null-experiment case has **300 learners for each question**, all true effects zero. It reuses the binary-outcome assumptions of [the earlier experiment simulation](EXPERIMENT_SIMULATION.md): four equally likely strata with recall probabilities 0.55/0.65/0.75/0.85, weekday lessons, 2–4 concepts, independent 1–3-day first reviews, permuted blocks and 1,000 shuffles. In this reference case first-review probability is fixed by stratum, overriding the whole-profile forgetting/partial-credit model. The additions are serial activation of the three questions and visual-only format eligibility (so format sees the two visual strata). Production remains at 10,000 shuffles. These are per-question false naming rates, not the probability of any false recommendation across a whole profile. The earlier report's power/threshold tables are not repeated here.

| Case | Question | Settled null learners | Named arm / settled null |
| --- | --- | --- | --- |
| All-null regular (binary reference) | sequencing | 300 | 4.0% |
| All-null regular (binary reference) | feedback | 300 | 2.0% |
| All-null regular (binary reference) | format | 300 | 2.7% |

Calibration threshold comparisons isolate ordinary study: regular attendance, 50% skipped picks, no assessment and no checks. There are 300 learners for **each** true bias and floor, with common courses across biases/floors. False settlement is directional wording on the wrong side of the true ±0.10 wording boundary: saying “surer” when truth is ≤+0.10, or “know more” when truth is ≥-0.10. Neutral wording for a truly directional learner is a missed signal and is not included in this error measure. Thus the low error for ±0.20 does not establish high detection power. The last column is the share who had not settled in 12 weeks. The error is measured at the first moment the trait settles; the app keeps counting after that, and the wording follows the evidence. The pooled rate gives each of the five true-bias groups equal weight.

`withBehavior` has no rule-override argument. For a candidate floor N the suite passes `floor(actualRated * 10 / N)` as its evidence count, retaining the actual-N bias. Because production now works out a standard error from the count it is given, the suite also scales the mean square it passes so that the standard error is the one the actual count would give. This makes the unchanged production gate first fire at N; production still supplies status and all wording. Counts displayed above the model remain actual counts. For N=10 this is the production count without adjustment. No production constant is mutated or mocked.

| Rated floor | Sessions mean / p90 | Weeks mean / p90 | False at -0.20 | False at -0.08 | False at 0 | False at +0.08 | False at +0.20 | False pooled | Never in 12 weeks |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 6 | 4.90 / 8.00 | 0.79 / 1.43 | 1.0% | 17.3% | 13.7% | 16.3% | 2.0% | 10.1% | 0.0% |
| 10 | 6.35 / 11.00 | 1.09 / 2.14 | 0.3% | 15.3% | 7.3% | 11.7% | 0.3% | 7.0% | 0.0% |
| 15 | 7.52 / 11.00 | 1.38 / 2.14 | 0.3% | 16.7% | 4.7% | 11.7% | 0.0% | 6.7% | 0.0% |
| 20 | 8.45 / 12.00 | 1.56 / 2.29 | 0.0% | 15.7% | 2.3% | 12.7% | 0.0% | 6.1% | 0.0% |

Checks also isolate regular study without assessments. For each skip rate, 300 learners use the same complete courses with and without checks. A check can be offered only at session start with at least four reviews due and production `checkBlocked` returning no block. Unrated evidence counts all first-attempt review answers, including later scheduled reviews, exactly as receipt evidence does; experiment evidence still uses only the first-ever review of a concept. The learner accepts an offer with probability **0.75**, independent of all answers, and then supplies confidence on the first four due answers instead of potentially skipping those picks. These are the same reviews/outcomes as the control, not four extra answers. Skips invoke the production seven-day cooldown; accepted checks count against its sliding seven-day limit of three, and one offer is possible per session. A learner who has not settled in 12 weeks is counted as settling at 12 weeks, so "weeks saved" is a lower bound for them. Under the new rule a settled learner can become unclear again, and offers can then resume.

The candidate unrated gate U uses actual unrated count plus `CHECK_RULES.unratedMin - U` when calling `checkBlocked`. Only that counterfactual gate moves; the production daily limit, weekly limit, skip cooldown, mode restrictions and status gate remain intact. Offers/taken per week are total counts divided by **all 12 weeks**, including settled weeks with no checks, not by time before settlement. Weeks saved is the mean paired difference in settlement day, divided by seven; this column uses unrounded times.

| Skip pick | Unrated gate | Offers / week | Taken / week | Weeks saved | Weeks without checks mean / p90 | Weeks with checks mean / p90 |
| --- | --- | --- | --- | --- | --- | --- |
| 0.0% | 4 | 0.000 | 0.000 | 0.000 | 0.60 / 1.14 | 0.60 / 1.14 |
| 0.0% | 6 | 0.000 | 0.000 | 0.000 | 0.60 / 1.14 | 0.60 / 1.14 |
| 0.0% | 10 | 0.000 | 0.000 | 0.000 | 0.60 / 1.14 | 0.60 / 1.14 |
| 25.0% | 4 | 0.019 | 0.013 | 0.000 | 0.79 / 1.29 | 0.79 / 1.29 |
| 25.0% | 6 | 0.010 | 0.007 | 0.002 | 0.79 / 1.29 | 0.79 / 1.29 |
| 25.0% | 10 | 0.004 | 0.002 | 0.000 | 0.79 / 1.29 | 0.79 / 1.29 |
| 50.0% | 4 | 0.068 | 0.049 | 0.027 | 1.09 / 1.71 | 1.07 / 1.71 |
| 50.0% | 6 | 0.045 | 0.034 | 0.032 | 1.09 / 1.71 | 1.06 / 1.71 |
| 50.0% | 10 | 0.031 | 0.024 | 0.011 | 1.09 / 1.71 | 1.08 / 1.71 |
| 90.0% | 4 | 0.272 | 0.198 | 1.341 | 3.57 / 6.71 | 2.23 / 3.71 |
| 90.0% | 6 | 0.251 | 0.183 | 1.377 | 3.57 / 6.71 | 2.20 / 3.43 |
| 90.0% | 10 | 0.258 | 0.192 | 1.114 | 3.57 / 6.71 | 2.46 / 4.14 |

**`calibration_min_items = 10`, with the count-only rule: not supported. With the rule as it now is: supported.** Under the count-only rule, the first version of this simulation found that 31.6% of this balanced population received false directional wording at ten picks, including 47.0% of truly even learners; raising the count to twenty only brought that to 24.0%. The count was not the problem: ten answers have a standard error of about 0.15, larger than the 0.10 margin the wording turned on. With the lean also required to be three standard errors clear of zero, false directional wording at ten picks is 7.0% pooled and 7.3% for truly even learners, and a learner who truly leans by 0.20 is told the opposite 0.3% of the time. The cost is time: a mean of 1.09 weeks to settle against 0.75 before, and a 90th percentile of 2.14 weeks. Two and two-and-a-half standard errors were also tried: 20.0% and 12.3% of even learners were told they lean. Raising the count on top of the new rule buys little (6.1% pooled at twenty, for 0.47 more weeks), so it stays at ten. What remains is the learner whose true lean is just inside the margin (±0.08): 12% to 15% of them are told they lean, in the direction they do lean. That is a wording boundary, not a wrong direction.

**`CHECK_RULES.unratedMin = 6`: supported as a low-burden compromise in this model, not as an established optimum.** For a learner who skips 90% of picks it brings settlement forward by 1.38 weeks (from 3.57 to 2.20), with 0.25 offers and 0.18 checks taken per week over 12 weeks. A gate of four saves no more (1.34 weeks) and offers slightly more often; a gate of ten saves less (1.11 weeks). Learners who skip half their picks or fewer are rarely offered one (0.05 a week at most) and gain almost nothing, because their ordinary answers get there first. Checks speed up settlement; they do not make its wording more accurate.

**Span agreement (offset-adjusted spread ≤1): useful for filtering independent noise, insufficient as a reliability guarantee.** It produces no ≥2-idea errors among 191 settled regular learners, but leaves 36.3% unsettled indefinitely without a retake/refinement rule. The same criterion settles 73.3% after a shared bad-day lapse and gives half of those settled learners a chunk at least two away from truth. Agreement can confirm a shared measurement error. This does not support calling agreement alone robust settlement. Tightening agreement would cost additional unresolved learners and cannot detect perfectly shared errors; loosening it would admit more discordant spans. Repeated independent assessments would cost learner time. Those alternatives are not quantified here, and no span rule changes.

Limits: the true chunk target is deliberately aligned with the existing heuristic; its zero ordinary-error result is not external validation. The lapse case is a sensitivity test, not an estimate of how often such days occur. Fixed ability, independent skipped picks, complete attendance on scheduled days, unlimited review workload, immediate reset after review and the score floor simplify real learning. There is one domain, abundant published concepts and no content availability failures. The main settlement table excludes checks to distinguish ordinary profile formation from the isolated check intervention. A trait's first settlement is not evidence that its wording remains stable: calibration keeps changing with cumulative evidence while its count-based status remains settled. No long-run wording accuracy or reversal rate is claimed. All three serial experiment verdicts can include `no_difference`; see the earlier report for the low detection power at 15 per arm. Null rates use 1,000 rather than 10,000 shuffles. A learner changes a 300-person cell by 0.33 percentage points; zero observed errors among 191 settlements still allows an approximate 95% upper error bound of 1.6%. Shared draws reduce comparison noise but do not create independent replications. These are threshold diagnostics, not measured user outcomes or implementation defects.

The suite asserts the main observations with bounds: ordinary memory settlement between 55% and 75% for regular/sparse learners, low ordinary chunk error, over 40% conditional chunk error in the common-lapse case, serial-experiment availability/censoring, null naming below 8% per question, calibration settling for over 95% of learners in 12 weeks, false calibration wording at ten below 10% pooled and below 10% for even learners, a learner who truly leans told the opposite under 2% of the time, and 1.0–1.7 weeks saved by the current check gate for 90% skippers. It also checks no offers with zero skipped picks and the production weekly cap. A change to the calibration rule that brings the old error rates back fails the suite. The simulation test timeout is 55 seconds.

Reproduce from the workspace root with the project's `.tools\node` first on `PATH`:

```powershell
$env:PATH = "$PWD\.tools\node;" + $env:PATH
pnpm vitest run packages/core/src/profile/profile.sim.test.ts
pnpm --filter @pace/core typecheck
pnpm eslint packages/core/src/profile/profile.sim.test.ts
pnpm test
```

For visible tables with this Vitest reporter, use `pnpm vitest run packages/core/src/profile/profile.sim.test.ts --reporter=verbose --disableConsoleIntercept`.

Final verification, after the rule change: the suite passes on its own and inside the full run (`pnpm run ci`).
