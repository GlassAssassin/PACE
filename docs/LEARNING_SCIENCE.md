# Learning science behind PACE

This document says why PACE is built the way it is, which research each design choice leans on, and how far the app's own evidence goes. It was written on 12 November 2026 against the code as it stood then. `docs/DECISIONS.md` is the source of truth for contracts. `docs/STATUS.md` says what is built.

## What the app's numbers are, and are not

- **They are learning-design estimates.** The app counts answers, times reviews and compares two ways of teaching. It uses those counts to choose how to teach one person. They are not clinical measures. PACE does not diagnose anything, does not give IQ-like scores, and does not rank anyone against a population.
- **The memory activities are the app's own.** The word list, the digit and square spans and the paired symbols (`packages/core/src/profile/`) look like common memory tasks. They have no norms. The scale that turns them into a "how much at once" figure is the app's own (`recommendedChunkSize`, bounds in `docs/CONTENT_SOURCES.md`). I did not find a source showing that this figure improves learning, and I cite none.
- **No outcome study exists.** Nothing in the repository shows that people taught by PACE learn more than people taught some other way. The research below supports the design. It does not show the app works.
- **Most checks so far are simulations or one-off runs.** The simulations (`docs/EXPERIMENT_SIMULATION.md`, `docs/PROFILE_SIMULATION.md`) use made-up learners. They test whether the app's rules behave sensibly. They are not evidence about real learners. See "Where the app's own evidence is weak", below.

## How the references were checked

Each source below was looked up by web search on 12 November 2026. For each I confirmed the authors, year, title, venue and the finding as summarised here. For most of them I saw the abstract, a publisher or PubMed record, or a summary of the paper, not the full text. I say so where a detail rests only on a secondary summary. DOIs and links are given only where the search returned them. Where a source or a claim could not be confirmed, it is marked **not verified** and is not used to support anything.

The list in `spec/00-overview.md` §16 names eight areas. They are covered in the same order, followed by two extra sources that the attempt-first lesson design needs, and a list of what could not be checked.

---

## 1. Learning styles (Pashler et al., 2008)

**Reference.** Pashler, H., McDaniel, M., Rohrer, D., & Bjork, R. (2008). Learning styles: Concepts and evidence. *Psychological Science in the Public Interest*, 9(3), 105–119. DOI 10.1111/j.1539-6053.2009.01038.x. Record: <https://digitalcommons.usf.edu/psy_facpub/1765/>.

**What it found.** The authors reviewed the idea that people learn best when teaching matches their preferred style. They said that testing it needs a particular design: sort people by style, assign them at random to different teaching, give everyone the same test, and look for a crossover (each group does better with its own style). They found almost no studies that used such a design, and some that did contradicted the idea. They concluded there was not enough evidence to justify using learning-style tests in ordinary teaching.

**Often overstated.** The review does not prove that styles do not exist. The authors say the negative results are not conclusive and that many versions of the idea have not been tested at all. A 2018 mini-review and a 2023 review, both found through search and not read in full, report the same pattern: studies that meet the design show little or no matching benefit. A fair summary is "no good evidence for matching, and some against", not "disproved".

**What the app does because of it.**

- **No style questionnaire.** There is no VARK-style quiz, and no VARK items or paraphrases (`spec/00-overview.md` §2; `docs/DECISIONS.md`, part 2a).
- **Stated preferences are kept apart from measurements.** The questionnaire has ten format statements written for this app (`packages/core/src/profile/intake.ts`). A format is a "stated favorite" when its statements average 4 or more out of 5 (`statedFormats`, same file). That is recorded as a preference, not as something that works.
- **The preference is tested on the learner.** One of the three personal experiments compares text with a visual lead (`EXPERIMENTS.format` in `packages/core/src/profile/experiments.ts`). It can only run on concepts that have a visual form.
- **The learner's favorite keeps a share.** When an applied change leads lessons with the other format, about one concept in five still leads with the favorite, for enjoyment (`ENJOYMENT_EVERY = 5`, `keepsFavorite` in `packages/core/src/profile/mismatch.ts`).
- **Disagreements are shown, not hidden.** If the experiment settles on a difference and the learner's favorite did worse, "How you learn" says so (`mismatchCandidates`, same file).
- **The AI is told not to use styles.** `runtime-prompts/00_shared_principles.md`, item 9, says matching to styles is unsupported and forbids labels such as "visual learner".

**Limit that matters.** The format experiment is, in effect, a test of the matching idea on one person. At 15 concepts per way it finds a real 20-point gap in recall about 13% of the time (see section 10). So it will mostly say "no clear difference". It cannot show that styles matter or that they do not.

---

## 2. Which study techniques work (Dunlosky et al., 2013)

**Reference.** Dunlosky, J., Rawson, K. A., Marsh, E. J., Nathan, M. J., & Willingham, D. T. (2013). Improving students' learning with effective learning techniques: Promising directions from cognitive and educational psychology. *Psychological Science in the Public Interest*, 14(1), 4–58. DOI 10.1177/1529100612453266.

**What it found.** The authors rated ten techniques. Practice testing and distributed practice got the top rating ("high utility"). Interleaved practice, elaborative interrogation and self-explanation were rated "moderate". Summarisation, highlighting, the keyword mnemonic, imagery for text and rereading were rated "low".

**What the app does because of it.**

| Technique | In the app | Where to look |
|---|---|---|
| Practice testing | Every concept ends with a cold free-recall item. Verify and review items are never multiple choice and carry no hints. | `packages/core/src/lessons/checks.ts` (verify items: `free_recall`, or `worked_problem` for procedures; no hints), `reviews/session.ts` |
| Distributed practice | Each learned concept gets a review card on a spaced schedule. | `packages/core/src/scheduling/fsrs.ts`, `reviews/cards.ts` |
| Interleaving | A review sitting mixes cards from different skills. | `reviews/planner.ts`, function `interleave` |
| Self-explanation | A `self_explain` segment follows the explanation in each concept. | `lessons/checks.ts` (segment order), `lessons/session.ts` |
| Rereading, highlighting, summarising | Not offered. | — |

**Limits.**

- **The interleaving is weaker than the research.** As I understand the interleaving literature, it concerns mixing problem types inside one subject, such as maths. PACE mixes review cards across different skills. That is a different thing, and I did not verify that it carries the same benefit. Practising confusable procedures side by side is in the spec (`spec/09`, §9.6) and is **not built**.
- **A rating is a summary.** The monograph rates how much evidence supports each technique. It does not say how large the benefit is for any one learner or subject.

---

## 3. Testing as learning (Roediger & Karpicke, 2006)

**Reference.** Roediger, H. L., & Karpicke, J. D. (2006). Test-enhanced learning: Taking memory tests improves long-term retention. *Psychological Science*, 17(3), 249–255. Record: <https://www.psychologicalscience.org/journals/psychological-science/j.1467-9280.2006.01693.x/>.

**What it found.** Students studied prose passages, then either studied them again or took a recall test. On a final test five minutes later, restudying did better. On final tests two days and one week later, the tested students remembered more, even though they got no feedback on the first test. The authors call this the testing effect.

**What the app does because of it.**

- A review sitting asks for recall first, then "how sure", then grades (`reviews/session.ts`).
- Mastery needs answers on separate days, not one good session (`packages/core/src/mastery/policy.ts`; `docs/DECISIONS.md` §2.7). This follows from the finding that performance right after study can overstate what lasts.
- After a miss in a review, the idea is asked again later in the same sitting, up to three attempts (`reviews/session.ts`). These re-asks write `relearn` receipts that never move the schedule (`grading/receipts.ts`, `writeReceipt`).

**Limits.**

- The study used short prose passages and students in a laboratory. The re-ask loop is the app's own design. The paper tested a single initial test against restudy and did not test repeated re-asking.
- The tested students in that study got no feedback. PACE always shows feedback after grading.

---

## 4. Spacing (Cepeda et al., 2006)

**Reference.** Cepeda, N. J., Pashler, H., Vul, E., Wixted, J. T., & Rohrer, D. (2006). Distributed practice in verbal recall tasks: A review and quantitative synthesis. *Psychological Bulletin*, 132(3), 354–380. DOI 10.1037/0033-2909.132.3.354. PubMed: <https://pubmed.ncbi.nlm.nih.gov/16719566/>.

**What it found.** A meta-analysis of 839 assessments of distributed practice, in 317 experiments from 184 articles. Spreading study over time helped, and the gap between study sessions that gave the best retention grew as the time until the final test grew.

**What the app does because of it.**

- Reviews are scheduled by `ts-fsrs` 6.0.0 (`packages/core/src/scheduling/fsrs.ts`; the scheduler ID `ts-fsrs-6.0.0/long-term` is stored on every card).
- The first two reviews are capped: the first at most 3 days after learning, the second at most 9 days after the first (`DOSE_CAPS_DAYS = [3, 9]`). The aim is about three spaced meetings with an idea in its first month.

**Limits.**

- The meta-analysis supports spacing and "longer gaps for longer retention". It does not give the 3-day and 9-day figures. Those are the app's own choices (`spec/09` §9.8).
- Its title says verbal recall tasks. It says nothing I verified about procedures or concepts.
- **The schedule starts from standard settings.** The scheduler aims at 0.90 recall (`DEFAULT_RETENTION`). Fitting it to the learner's own reviews was added on 15 Nov 2026; it asks for strong evidence, so most learners will keep the standard timing (see the simulation notes below).
- I did not look for a paper on the FSRS algorithm itself and cite none.

---

## 5. Cognitive load, worked examples and expertise reversal (Sweller; Kalyuga et al.; Renkl & Atkinson)

**References.**

- Sweller, J. (1988). Cognitive load during problem solving: Effects on learning. *Cognitive Science*, 12(2), 257–285. Record: <https://dc2.philarchive.org/rec/SWECLD>. Search results gave two different DOIs for this paper, so none is given here.
- Kalyuga, S., Ayres, P., Chandler, P., & Sweller, J. (2003). The expertise reversal effect. *Educational Psychologist*, 38(1), 23–31. Record: <https://ro.uow.edu.au/edupapers/136>. One repository lists the authors in a different order; the order above is the one most sources give.
- Renkl, A., & Atkinson, R. K. (2003). Structuring the transition from example study to problem solving in cognitive skill acquisition: A cognitive load perspective. *Educational Psychologist*, 38(1), 15–22. DOI 10.1207/S15326985EP3801_3.

**What they found.** These come from summaries and abstracts; I did not read the full texts.

- Sweller (1988): for novices, solving problems by searching for a way through can use up working-memory capacity that would otherwise go into building understanding. Worked examples and goal-free problems were proposed as better for novices.
- Kalyuga et al. (2003): teaching methods that work well for beginners can lose their benefit, or reverse, for people with more experience. It is described as an instance of an interaction between learner and method.
- Renkl & Atkinson (2003): a way to move from studying examples to solving problems is to fade the example, adding problem-solving steps a few at a time until the learner solves alone. A companion study, as reported in a search summary, found fading helped near-transfer tasks but not reliably far-transfer ones.

**What the app does because of it.**

- **Small chunks.** A lesson holds at most 4 concepts and is sized to the learner's session minutes (`MAX_NODES_PER_LESSON = 4`, `OVERRUN = 1.15` in `packages/core/src/lessons/plan.ts`). The "how much at once" figure from the memory activities (2 to 7) is passed to lesson writing and the lesson checker (`teachingDefaults` in `profile/traits.ts`).
- **A faded worked-example ladder for procedures.** The player has four rungs. L1 reveals a worked example one step at a time. L2 shows it whole. L3 hides the step that carries the idea. L4 is a cold solve. A clean solve climbs a rung and a miss drops one, never below L2 (`packages/core/src/lessons/session.ts`; `docs/DECISIONS.md`, part 3).
- **Start where the learner is.** Placement finds a starting level (`packages/core/src/placement/walk.ts`). "I already know this" offers a skip, but only after proof questions are answered correctly (`replan/apply.ts`). When a replan covers topics in fewer lessons (`compress`), procedures in them start the ladder at L3 (`replan/apply.ts`, the `strong` flag).
- **The AI is told about expertise reversal.** `runtime-prompts/00_shared_principles.md`, item 1.

**Limits.**

- **The ladder's start rung is not yet tuned to prior knowledge in general.** The default for a procedure is L1 (`defaultTeachingPlan` in `lessons/plan.ts`). The spec's rule "L3 with prior exposure" is built only for the shortened-lesson case.
- **The chunk size is a heuristic.** Nothing I found shows that a learner's span scores predict the best number of new ideas per lesson. The simulation sets its "true" chunk size on the app's own scale, so its zero error is not outside evidence (`docs/PROFILE_SIMULATION.md`, limits).
- **Working memory is measured by three short tasks.** The span rule leaves 36% of simulated learners at "still learning about you" until they redo an activity. It cannot tell a bad day from a low span (section 10).

---

## 6. The "85% rule" (Wilson et al., 2019)

**Reference.** Wilson, R. C., Shenhav, A., Straccia, M., & Cohen, J. D. (2019). The Eighty Five Percent Rule for optimal learning. *Nature Communications*, 10, 4646. DOI 10.1038/s41467-019-12552-4. Open access: <https://pmc.ncbi.nlm.nih.gov/articles/PMC6831579>.

**What it found.** For a broad class of learning algorithms trained by gradient descent on binary classification tasks, learning is fastest when training accuracy is about 85%. For Gaussian noise the optimal error rate is 15.87%. The authors tested the idea on artificial neural networks, on a moving-dots decision task and on classifying handwritten digits.

**Often overstated.** The result is about simple two-choice tasks with a clear right and wrong answer. In press coverage found through search, the lead author said it probably does not apply directly to students, that the exact numbers matter less than the existence of a best difficulty, and that he would not recommend students aim for a particular grade average. I found no independent test of the rule on school learning. "Keep students at 85% and they learn fastest" is not what the paper shows.

**What the app does, and does not do, because of it.**

- **A target is passed to the AI.** The default target success rate is 0.82 (`PROFILE_DEFAULTS.target_success_rate` in `profile/traits.ts`). It is sent to the lesson builder, the lesson reviewer and the replanner (`lessons/tasks.ts`, `replan/plan.ts`). `runtime-prompts/00_shared_principles.md`, item 8, tells the model to "aim for about 80–85% success in practice".
- **The ladder adapts.** A clean solve climbs a rung and a miss drops one. That is a simple staircase. It is not tuned to any success rate.
- **The app counts, but does not steer.** The `challenge` trait records the share of concepts recalled on the first lesson check (`behaviorEvidence` in `profile/traits.ts`). Nothing uses that figure to change difficulty. A model writes the lessons and is only told the target. **No code checks that lessons actually land near 82%.**
- **The struggle budget is fixed at 2 hints** (`STRUGGLE_HINT_BUDGET` in `lessons/session.ts`). The spec says it should come from the `challenge` trait (`spec/09` §9.6). It does not.
- **The origin of 0.82 is not recorded.** `docs/DECISIONS.md` §2.14 lists 0.82 as the default but does not say where it comes from. I found no source for it. It sits between the paper's 0.85 and the prompt's "80–85%".

---

## 7. Learners differ in starting point more than in learning rate (Koedinger et al., 2023)

**Reference.** Koedinger, K. R., Carvalho, P. F., Liu, R., & McLaughlin, E. A. (2023). An astonishing regularity in student learning rate. *Proceedings of the National Academy of Sciences*, DOI 10.1073/pnas.2221311120. Volume and issue were not confirmed in the results I saw.

**What it found.** The authors modelled student performance in 27 datasets, about 1.3 million observations, from online practice systems in maths, science and language courses. Students differed a great deal in what they knew at the start. They were far more alike in how much each practice opportunity improved them, about 0.1 log odds, or roughly 2.5 percentage points of accuracy, per opportunity. Learning rates were steadiest in maths and science and varied more in the six language datasets. Students who started lower needed more practice opportunities to reach the same level.

**Caveats found by search.**

- The data came from interactive practice systems, so the finding may not carry over to other kinds of learning.
- A 2024 replication on other data (Simpson, Norberg and Fancsali, Educational Data Mining 2024) is reported to support the main claim: <https://educationaldatamining.org/EDM2024/proceedings/2024.EDM-short-papers.40/index.html>.
- A 2026 arXiv paper (Lee, Lichand and co-authors, accepted for ACM Learning at Scale 2026) argues that the estimated spread in learning rates depends on how long each student's practice sequence is. Capping sequences at ten opportunities raised the estimated spread by 75%, at five by 205%. I saw only a summary: <https://arxiv.org/abs/2605.01690>. This is a challenge to the strength of the claim, not a refutation.

**What the app does because of it.**

- **There is no "learning rate" trait.** `new_learning_rate` was dropped from the trait catalog because learners differ more in where they start than in how fast they learn, and FSRS covers forgetting per card (`docs/DECISIONS.md` §2.14, "Dropped as traits").
- **Effort goes into the starting point.** Placement (`placement/walk.ts`), the "I already know this" skip with proof (`replan/apply.ts`), and the pacing change (`adjust_pacing`) all respond to where someone starts and how much time they have.

**Limits.**

- The finding is about improvement per practice opportunity. Forgetting speed is a different quantity. PACE can fit forgetting to a learner (the `retention` trait) when their own reviews give strong evidence. That is not in conflict with the paper, but I know of no source on how much people differ in forgetting.
- The app has no measure of whether its placement or skipping rules work better than the alternative.

---

## 8. Personal experiments: the single-case design literature

**References.**

- Kratochwill, T. R., Hitchcock, J., Horner, R. H., Levin, J. R., Odom, S. L., Rindskopf, D. M., & Shadish, W. R. (2010). *Single-case designs technical documentation.* What Works Clearinghouse. <https://ies.ed.gov/ncee/WWC/Docs/ReferenceResources/wwc_scd.pdf>. The copy I saw was labelled Version 1.0 (Pilot). I did not check whether later versions exist.
- Kratochwill, T. R., & Levin, J. R. (2010). Enhancing the scientific credibility of single-case intervention research: Randomization to the rescue. *Psychological Methods*, 15(2), 122–144. DOI 10.1037/a0017736.
- Onghena, P., & Edgington, E. (1994). Randomization tests for restricted alternating treatments designs. *Behaviour Research and Therapy*. PubMed: <https://pubmed.ncbi.nlm.nih.gov/7980365/>. The volume and pages were not confirmed.
- Edgington, E., & Onghena, P. (2007). *Randomization tests* (4th ed.). Chapman & Hall/CRC. I confirmed that this edition exists. I did not verify its contents and rely on it only as the standard text on the method.
- Guyatt, G., Sackett, D., Taylor, D. W., Chong, J., Roberts, R., & Pugsley, S. (1986). Determining optimal therapy: Randomized trials in individual patients. *New England Journal of Medicine*, 314(14), 889–892. DOI 10.1056/NEJM198604033141406.

**What they found, as far as I could verify.**

- The What Works Clearinghouse document sets standards for judging single-case studies. A secondary source names the three design families that can meet them: reversal (ABAB), multiple baseline and alternating treatments.
- Kratochwill & Levin (2010) review single-case designs and recommend building randomised assignment into them where conditions allow.
- Onghena & Edgington (1994) describe an alternating-treatments design with restricted randomisation and the matching randomisation test.
- Guyatt et al. (1986) is cited in the medical literature as the origin of randomised trials in single patients ("N-of-1 trials"), with a first case of asthma treatment. That comes from the James Lind Library history found by search.

**What the app does because of it.** The personal experiments (`packages/core/src/profile/experiments.ts`, `experimentStore.ts`):

- Three questions, asked one at a time: examples first or rule first; hints one step at a time or the worked solution; text or a visual lead.
- Each new concept is assigned a way by seeded permuted blocks within a stratum (`kind|visual or plain|domain`). The assignment is fixed for good and written into the lesson's teaching plan.
- The outcome is the concept's first graded review (recalled 1, part-right 0.5, missed 0).
- When each way has 15 outcomes, a randomisation test runs once (10,000 shuffles within strata, alpha 0.05). The verdict is stored and the experiment is never tested again.
- A verdict for one way becomes a suggestion the learner can apply, leave or undo (`adaptations.ts`). "Cannot tell" changes nothing.

**How this differs from the literature.**

- Classic single-case designs follow one person over time through phases and look at the trend. PACE randomises **concepts** to two ways. The unit is the concept, not a time point. There is no baseline phase and no visual analysis.
- The randomisation test is valid because assignment was random. That is the point of the Kratochwill and Levin recommendation. But the outcome is one first review per concept, which is a noisy single item.
- One learner gives no replication across people. I do not claim the experiments meet single-case standards.
- Spacing and the time between teaching and review vary by concept. The design relies on randomisation to spread that evenly across the two ways, and the simulation assumes review delays are the same for both (see section 10).
- The 2005 paper "Customization of pain treatments: single-case design and analysis" (Onghena) was named in a search result's reference list, but I could not confirm its authors, year or volume, so **it is not cited**.

---

## 9. Attempt before explanation (Kornell, Hays & Bjork, 2009)

The build prompt does not list this source, but the attempt-first lesson design rests on it.

**Reference.** Kornell, N., Hays, M. J., & Bjork, R. A. (2009). Unsuccessful retrieval attempts enhance subsequent learning. *Journal of Experimental Psychology: Learning, Memory, and Cognition*, 35(4), 989–998. DOI 10.1037/a0015729. PubMed: <https://pubmed.ncbi.nlm.nih.gov/19586265/>.

**What it found.** In experiments with two kinds of materials, including weakly related word pairs, guessing an answer before seeing it, even wrongly, led to better memory of the answer than studying it directly. I saw the abstract and summaries, not the full paper.

**What the app does because of it.** Every concept opens with a prediction step. The explanation stays hidden until the learner commits to an attempt, and "I have no idea" counts as an attempt (`lessons/checks.ts`; `lessons/session.ts`; `spec/09` §9.6). The server does not send the explanation before that point (`viewLesson`, `docs/DECISIONS.md` part 3). A hint follows a real attempt, at most two before the lesson resolves.

**Limits.**

- The materials in these experiments were short and simple. A follow-up with essay text is reported in a search summary, and another study (Grimaldi & Karpicke, 2012, mentioned in a summary; **not checked**) is said to have found no benefit when a delay came between the failed attempt and the answer.
- `runtime-prompts/00_shared_principles.md`, item 2, says "even a wrong attempt makes the explanation stick better". That is stated more broadly than the evidence I checked.
- The spec also calls for "hypercorrection" (side-by-side correction after a confident miss). It is **not built**. I did not look up a source for it.

---

## 10. Where the app's own evidence is weak

These are the app's own simulations and runs. They test the rules. They are models, not people.

### Personal experiments have little power at 15 per way

Source: `docs/EXPERIMENT_SIMULATION.md`. 300 simulated learners per case. A model with two ways of teaching, binary recall outcomes, four strata with baseline recall of 0.55 to 0.85, lessons of 2 to 4 concepts on weekdays, and regular attendance. It used 1,000 shuffles per test, not the production 10,000.

| Way difference in recall | Real difference found at 15 per way | Wrong way named | At 30 per way found |
|---|---|---|---|
| 0 (no difference) | — | "False settle": a way named when there is none, 2.3% | 2.0% |
| 5 points | 3.0% | 0.3% | 3.3% |
| 10 points | 4.3% | 0.3% | 11.0% |
| 20 points | **13.0%** | 0.0% | 33.3% |
| 30 points | **34.0%** | 0.0% | 67.7% |

- At 15 per way, a verdict takes about 33.5 taught concepts and 2.3 weeks of weekday lessons (90th percentile 2.6 weeks). At 30 per way, about 4.3 weeks.
- The report's own conclusion is that 15 does not look sufficient to find moderate benefits reliably. The threshold was kept at 15 because the spec names it. `docs/DECISIONS.md` records this.
- **So most experiments will end in "no clear difference".** The app then keeps the default. That is the honest outcome at this sample size. It is not evidence that the two ways are equal.
- The false-positive rate is low (0.3% to 2.3% in the null cases, below the 5% nominal level). The report says the test is conservative with small discrete samples, so these figures do not show calibration at exactly 5%.
- **Limits stated in the report:** one outcome model, one seed family, full attendance, no dropout, review delays that do not depend on the way taught, no changing effects, no overlapping experiments.
- **Time cost across all three questions.** In the whole-profile simulation (`docs/PROFILE_SIMULATION.md`), for a learner studying five days a week, the three verdicts take a mean of 2.3, 4.5 and 8.8 weeks, one after another. For a learner studying two days a week, hints take about 10.7 weeks, 6.3% do not settle in 12 weeks, and the format question does not settle for anyone in 12 weeks. For a learner with few visual concepts and who skips the activities, the format question never settles in 12 weeks.
- **No real learner has been taken to a verdict.** The real-engine checks (`docs/REAL_CHECK.md`) test that features work, not learning outcomes, and where they needed an experiment's disagreement they prepared it. There is no record of an experiment run to a verdict on real review data.

### Profile settling

Source: `docs/PROFILE_SIMULATION.md`. 300 learners per case, 12 weeks, made-up true values.

- **Calibration wording.** A first version named a lean ("surer than your results") after ten rated answers. The simulation found that told 47.0% of learners with no lean that they had one. The app was changed to name a lean only when it is also three standard errors from zero. That brought it to 7.3% for learners with no lean, with 0.3% told the opposite direction at a true lean of 0.20. A learner whose true lean is just inside the margin (±0.08) is told they lean 12% to 15% of the time, in the direction they do lean.
- **"How much at once."** The span rule left 36.3% of learners unsettled for the whole 12 weeks. When a shared bad day lowered every task, the rule settled 73.3% of learners and half of those had a chunk size two or more off. The report concludes agreement among the tasks can confirm a shared error. It was not changed.
- **Retention and session shape now have settling rules** (15 Nov 2026), each with its own simulation; the whole-profile simulation above still does not model them. The schedule fit's simulation (`docs/SCHEDULE_FIT_SIMULATION.md`) found that on a few hundred reviews a learner's own memory parameters can rarely be told from the standard ones by how well they predict the next reviews: the test "better on held-out reviews" offered a change to 85% of learners whose timing was already right. The app therefore asks for much stronger evidence, and most learners will be told the standard timing fits. The session-shape simulation (`docs/SESSION_SHAPE_SIMULATION.md`) found the rule cannot tell tiring from later questions simply being harder; a fade is reported as what was seen, and a shorter session is only offered.
- **The simulation is not people.** Its "true" chunk size is defined on the app's own scale, so its zero error for that trait is not outside evidence. The report says so.

### Grading, content and the benchmark

- **The grader audit.** `docs/GRADER_AUDIT.md`: a seeded sample of 36 of the 89 gold answers, three runs, 108 calls. Agreement with the gold grades (QWK) was 0.974 on the undisputed items, nothing was graded up, and four were graded down. The gold set was written by the same model family that grades it, so the agreement is partly circular. The gold set came from the unrelated MIT plugin (`docs/ADOPTED_FROM_ENGRAM_PLUGIN.md`). It covers English recall and worked problems. It does not cover language answers, speech or projects.
- **The benchmark.** `docs/BENCHMARK.md` holds only the teachability check on 24 subjects (23 matched; "Driving theory" came back fully teachable where partial was expected). One subject, Conversational Spanish, was taken as far as a published first lesson; that run's report is not kept in this repository. The other 23 subjects have not been run past the check, and no judge scores exist.
- **Lessons are checked by AI.** The builder and the reviewer use the same model tier, as separate calls (`packages/core/src/lessons/tasks.ts`). The blind solver agreed with every key code could compare in the one full run. Answers in words need judgment and are left to the reviewer.

---

## Sources I could not verify, and what I did not cite

| Item | Status |
|---|---|
| Onghena (2005), "Customization of pain treatments: single-case design and analysis", *Clinical Journal of Pain* | Appeared only in a reference list. Authors, year and volume not confirmed. **Not cited.** |
| Sweller (1988), DOI | Two different DOIs in search results. **None given.** |
| Onghena & Edgington (1994), volume and pages | Journal and PubMed record confirmed. Volume and pages not confirmed. |
| Edgington & Onghena (2007), contents | Edition confirmed to exist. Contents not read. |
| Koedinger et al. (2023), volume and pages | DOI confirmed. Volume and pages not confirmed. |
| Grimaldi & Karpicke (2012) | Named in a search summary only. **Not checked.** |
| A source for the 0.82 target | None found. |
| A source for FSRS itself | Not searched. |
| A source that span-task scores predict the best number of new ideas per lesson | None found. |
| A source for hypercorrection (spec; not built) | Not searched. |
| Calibration (confidence against accuracy) | No source cited; the app's measure is its own. |
| Full texts of every paper above | Not read. Findings come from abstracts, publisher or PubMed records, and secondary summaries. |
