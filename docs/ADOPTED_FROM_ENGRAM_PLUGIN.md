# What we take from the Engram learning plugin, and how we improve it

**Source:** [github.com/nagisanzenin/engram](https://github.com/nagisanzenin/engram), commit `0590eb8` (27 Aug 2026), v1.15.1. MIT License, © 2026 nagisanzenin.
**Reference copy:** read for ideas only. It is not in this repository and is never run, imported or bundled.
**Use:** we use their ideas freely. Any text or code we port keeps their MIT notice in `THIRD_PARTY_NOTICES.md`, plus a comment at the port site.
**Status:** written before the build, as design input for the spec. `STATUS.md` says what is built.

To avoid confusion, this document calls their project **"the plugin"**.

---

## How the two projects fit together

The plugin is a strong *core*: a tutor that makes you think first, a separate grader that is itself tested, a deterministic scheduler, and evidence ("receipts") behind every claim. It runs in a terminal and teaches concepts and procedures through chat.

Our app keeps that core and adds:
- its own app window;
- structured courses with levels, exams and standards;
- practice skills (speaking, instruments, code, handwriting);
- the teachability check;
- a one-time profile.

The sections below follow the core's parts, and each one says:
- **They:** what the plugin does;
- **We take:** what we adopt;
- **We improve:** what we change or add;
- **Lands in:** where it goes in our spec.

---

## 1. The teacher never grades itself

**They:** the tutor teaches and the assessor grades. On first exposure the assessor works from a fresh context and sees only the item, the rubric, the learner's answer and their confidence, never the lesson. At reviews the tutor grades itself, and a sample of those grades is audited. Every grade becomes a receipt. Without receipts, the plugin makes no mastery claim.

**We take:** every grade that affects mastery or scheduling is a stored receipt, and no receipt means no mastery.

**We improve:**
- **Every grade is independent, with no self-grading path.** Our app makes its own model calls, so each grade is a separate fresh call that receives only `{item, rubric, answer, confidence}`.
- **Code grades first wherever it can:** exact answers, code tests, music-theory checks.
- **A second grader for high-stakes decisions:** mastery gates, level exams, and any `partial` close to a boundary.

**Lands in:** §9.7, `10_answer_grader.md`, the data model (receipts reference immutable item versions).

## 2. Grading rules worth copying almost word for word

From the plugin's assessor and problem grammar:

- **Be a skeptic first:** list what is missing before crediting what is present.
- **Meaning over wording:** a paraphrase that keeps the mechanism counts as recalled.
- **A cap is a ceiling, never a floor.** Zero rubric criteria met is `lapsed`, always.
- **When torn, round down** and quote the criterion that failed.
- **Fluency and confidence are not evidence.** Confident and wrong is still `lapsed`, and it is the most valuable case to catch.
- **Right answer with a wrong or missing method** is at best `partial`. A wrong core is `lapsed` however many peripheral criteria were met.
- **Slip vs. conceptual error:** method right with one execution slip → `partial` + `slip`; method wrong → `lapsed` + `conceptual`. When torn, choose `conceptual`; "you just slipped" is the flattering direction.
- **Check by running, not by reading:** verify arithmetic, algebra and code by executing it. Learner-written expressions reach the executor as data, never pasted into a command.
- **Confidence may be null.** Pass it through; never invent one.
- **Tutor notes inside an answer are not the learner's words.**
- **`probe_gap`:** flag rubric criteria that the question never actually asked for. Judge this from the question alone. It never changes the grade; it flags the rubric for repair.
- **Appeals** are judged on the merits only. "Sympathy is not a criterion."

**Grade scale:** `recalled | partial | lapsed`, mapped *by code* to the FSRS rating:

| Grade | Rating |
|---|---|
| recalled, complete, precise, confidence ≥ 70 | `easy` |
| recalled (otherwise) | `good` |
| partial | `hard` |
| lapsed | `again` |

Rubric items still get points, but code derives the verdict from the points, not the other way round.

**Lands in:** `10_answer_grader.md`, `09_content_verifier.md` (probe_gap becomes a content-quality flag), §9.7.

## 3. Testing the grader

**They:**
- An adversarial gold set of 89 learner answers with agreed grades. Case types include fluent-but-empty, terse-but-correct, confident-and-wrong, right-answer-wrong-reason, paraphrase, partial-credit boundary, slip-vs-conceptual, right-answer-wrong-method and alignment traps.
- Three independent runs.
- The headline number is **how often the grader grades too high** ("graded up"), because a lenient grader makes you stop reviewing things you don't know. Agreement statistics are secondary.
- The engine refuses to certify a grader on consistency alone.
- The badge expires when the grader model or the gold set changes.
- There is a procedure for an outside human to adjudicate the set.
- They openly state the weakness: the gold set was written by the same model family that grades it, so agreement is partly circular.

**We take:** all of it, and their gold set itself (MIT) as our first grader test.

**We improve:**
- **Gold sets for our own exercise types:** foreign-language short answers (accent and typo variants), spoken answers with speech-to-text errors, code explanations, music-theory answers and rubric-graded projects. Each reports its own "graded up" number.
- **Re-run on every grader prompt change and every model change.**
- **You can be the outside adjudicator** for a sample, which is the one thing the plugin says it is missing.

**Lands in:** §14 (evals), `pnpm eval`.

## 4. Lesson flow: attempt first, then teach

**They**, eight steps per concept:
1. **Open a gap:** frame the concept as a question tied to the learner's goal.
2. **Predict or attempt** before any content. "I have no idea" counts as a commitment.
3. **Struggle within a hint budget,** one rung at a time: orient → point at the prerequisite → give the skeleton → do one worked step. The default budget is 2 rungs.
4. **Resolve:** a novice gets a concrete example first, then the general rule, with each step from concrete to abstract made explicit. A learner with prior knowledge gets the rule first. After the learner has made attempts, the explanation is **built from those attempts** and quotes them.
5. **Self-explain:** "why must this be true?" in their own words.
6. **Connect:** one link to another idea. An analogy is served as a compared pair, asking what corresponds before stating the shared principle.
7. **Verify:** a cold free-recall question, then a confidence pick (Certain / Pretty sure / Half unsure / Just guessing = 90 / 70 / 50 / 25) **before any feedback at all**.
8. **Close the loop:** one line that opens the next question.

Plus:
- **"Just tell me"** is honored at once. The concept is marked as told and reviewed sooner.
- **A consequence-only answer** gets exactly one "and the mechanism?" follow-up.
- **A high-confidence error** gets the hypercorrection treatment: spotlight it, contrast the two ideas, have the learner re-derive it.

**We take:** this replaces our spec's presentation-first lesson outline (§9.6: hook → warm-up → new material → worked example → practice).

**We improve:**
- **The steps become app screens, not just chat:**
  - a prediction box that keeps the explanation hidden until the learner commits;
  - a one-tap confidence row;
  - hint-ladder buttons;
  - a "Just tell me" button.
- **Examples-first or rules-first** starts from prior knowledge (their rule), then is tuned per person by the personal experiments in §8. That is our "sequencing" trait, done properly.

**Lands in:** §9.6, `08_unit_builder.md`, `11_tutor.md`, the lesson player (§13).

## 5. Three kinds of knowledge

**They:** every node is a `concept`, a `procedure` or a `fact`, decided by the content, not the subject.
- **Facts** get memory hooks plus retrieval.
- **Procedures** climb a worked-example ladder:
  - L1: study a worked example, predicting each step;
  - L2: finish a partly solved problem;
  - L3: solve with the key step left blank;
  - L4: solve cold.

  A lapse drops one rung, and a clean solve climbs one. When unsure, start a rung lower.
- **Reviews of procedures use fresh variants:** new numbers, same structure.
- **Confusable procedures** are practiced side by side, starting with "which technique applies here, and why?"
- **After a second lapse,** an erroneous example: find the error, explain it, fix it.

**We take:** a knowledge kind on every objective, the ladder, fresh variants, confusable pairs and erroneous examples.

**We improve: variants are generated by code, not by the model each time.**
- **One-time setup:** the model writes a variant template once: which values vary and within what bounds, plus a checker in a safe form. The checker is an expression for a math library, a call to the music-theory library, or a function backed by tests that runs in the sandbox.
- **Review time:** code produces unlimited fresh variants with answer keys computed and checked every time.
- **Why it matters:**
  - reviews need no AI calls, which matters on a subscription's usage limits;
  - the wrong-answer-key risk disappears;
  - variants are free.
- **Fallback:** where no template is possible, the model writes the variant and the app checks it by running it.

**Lands in:** `07_curriculum_architect.md` (objective fields), `08_unit_builder.md`, a new `packages/core/variants`.

## 6. Ask again until one correct recall, and front-load the first month

**They:**
- **After a wrong recall, the session isn't over.** Re-teach, put another item in between, then ask again. Up to 3 attempts; stop at the first correct recall.
- **The re-asks don't touch the schedule.**
- **Procedures are excluded,** because the evidence for them is weak.
- **Early intervals are capped** so that at least three spaced sessions happen in the first month.

**We take:** as is. Exact engine numbers: *see Appendix A*.

**We improve:** the re-ask fits inside the day's time budget. ts-fsrs 6 (FSRS-7) models same-day reviews natively, so the cap becomes a small policy layer on top of it.

**Lands in:** §9.8.

## 7. Sessions, habit and coming back

**They:**
- **Session sizes:** Sprint (~1 concept), Standard (2–3), Deep (4–5 or a project).
- **Review caps:** quick 5, standard about 12.
- **Which reviews fill a capped session:** ranked by *expected 30-day retention saved per minute*. Items too far gone are flagged as "relearn" and sorted last.
- **Coming back after a break** (due > 2× the cap, or 7+ days away): one calm line saying nothing is owed, one honest line about what forgetting costs, then a choice of a capped set. Never show the overdue pile.
- **A two-minute session is a full session.**
- **An optional "when X, I'll do Y" plan,** written once in the learner's words and shown back at the moment it names.
- **Headline metrics:** recall at 7, 30 and 90 days, with "unmeasured" counted honestly, plus how many taught concepts the learner came back for.
- **Topics can be retired:** reversible, and still counted in the statistics.
- **Growth is shown as milestones** (a memory crosses about a week or a month, or doubles), never as streaks, points or badges.

**We take:** all of it. The spec's optional streaks are removed, per their evidence.

**We improve:**
- **Planning spans several subjects at once:** the Today planner splits the learner's daily minutes across all of them.
- **The home screen offers three buttons:** Quick (≈5 min), Standard and Deep.
- **The retention and come-back numbers double as our real-world measure** of whether the app works.

**Lands in:** §9.10, §13 (Today screen), §14.

## 8. Personal experiments: the "need more information" engine

**They:** single-learner experiments:
- strategies alternate across comparable concepts;
- the assignment is randomized from a recorded seed;
- concepts are stratified by type so material can't masquerade as method;
- about 15 per arm;
- the question, arms and metric are written down before any data exists;
- a randomization test is computed in code;
- below the minimum, the verdict is "underpowered".

**We take:** the protocol. Exact numbers: *see Appendix A*.

**We improve:**
- **It runs silently inside normal lessons.** Every new concept has to be taught *some* way, so randomizing which way costs no extra time. The learner sees "Need more information: quick check" only when a dedicated check is truly needed: at most one per session, under 3 minutes, on the subject they're learning.
- **Questions it answers:** examples-first vs. rules-first; diagram vs. text vs. interactive; hints vs. worked solutions; session length.
- **Results are stratified by subject area and knowledge kind.**
- **This replaces the "95%" formula.** A trait is *settled* when its experiment reaches a verdict or its fitted parameter passes. Retention shows "waiting" until real reviews exist.

**Lands in:** §7.5–7.8 (profile), `03_profile_refiner.md`, a new `packages/core/experiments`.

## 9. Every adaptation is shown, consented to and reversible

**They:**
- The system proposes at most 3 adaptations at a time, each with its evidence.
- An adaptation applies only on a yes, goes into an append-only log and can be reversed.
- The list of things allowed to adapt is closed: help level from demonstrated prior knowledge, schedule from fitted forgetting, one fading self-check prompt, and small real choices.

**We take:** the log, consent, reversibility, and the closed list as a principle.

**We improve:**
- **Our list is a little longer:** format mix, sequencing, feedback style, session length, and chunk size (a starting default from the one-time assessment). Each entry still needs a code-computed verdict from §8, or a fit from §6.
- **Every adapted element has "Why am I seeing this?"** with one-tap undo.
- **The profile page *is* this log,** in plain language.

**Lands in:** §7.7–7.8, the data model (`profile_changes` gains `consented_at` and `reverted_at`).

## 10. Interactive explainers

**They:** the "Explorable Contract" for generated HTML:
1. a prediction gate before content unlocks;
2. a guided model the learner manipulates (predict → act → explain), with a demonstrated run first for novices;
3. at least 2 built-in recall questions;
4. no decoration and no text running over motion;
5. a self-contained file in both themes;
6. an ending where the learner rebuilds the argument from a blank page;
7. versioned, and regenerated rather than patched.

Their widget list: parameter slider, feature-space navigator, predict-then-reveal plot, drag-to-order chain, contrast-pair toggle, worked-example stepper, and a concept mini-map. Explainers are triggered by the content's own structure, never by a "visual learner" label.

**We take:** the seven clauses as rules for our widget components, and their list as our starting catalog.

**We improve:**
- **The model writes JSON settings for our own built-in components, not HTML.** No model-written code runs in the app.
- **The components are consistent, accessible, themed and phone-friendly,** and they can be tested.
- **Built-in recall answers become graded receipts automatically.** The plugin needs the learner to paste them back.
- **The same components power the one-time assessment's interactive mini-lessons,** which keeps Phase 1's workload down.

**Lands in:** §8.1 (asset kind `widget`), §10, a new `apps/web/widgets`.

## 11. Tone

**They:**
- **Feedback is about the work.** Growth is reported like a lab result, never with "keep it up!"
- **After a lapse:** absolution plus a high standard, never pity.
- **When motivation sags,** *ask* how this connects to the learner's goal; don't lecture them about relevance.
- **Warmth is not extra help.**
- **No gamification.**
- **An opt-in Focus profile:** one concept per session, growth shown at every review, always amnesty.

**We take:** these as tutor and grader tone rules; Focus profile as an accommodation toggle.

**Lands in:** `00_shared_principles.md`, `11_tutor.md`, §12 (wellbeing).

## 12. Engineering habits

**They:**
- Code computes every date.
- 315 self-tests.
- A test that parses the engine's own code to prove it has no network access.
- Learner answers are saved before grading, so a crash can't lose them.
- Every grade carries a settle ID, so it applies once even if retried.
- Learner text never goes into a shell command.
- Corrupt files are quarantined, not deleted.

**We take:**
- **An idempotency key on every grade** (matches review R06).
- **Answers stored before grading.**
- **A CI check proving `packages/core` has no network imports.** Only the provider adapter may talk to the network.
- **No learner text on a command line.** This is directly relevant to the Claude Code adapter: prompts and answers go through files or stdin.

**We improve:** database transactions instead of JSON files.

## 13. Placement as a walk back through prerequisites, and transfer as its own measure

**They:**
- **Pretest:** the pretest starts at a target concept and walks back through prerequisites the learner hasn't shown evidence for, deepest first. Skipping ahead never credits anything, and every concept still has to earn its own receipt.
- **Transfer questions** (using an idea in an unfamiliar setting) are a separate measure:
  - asked only for well-established memories;
  - never pooled with retention;
  - a miss doesn't change the schedule. "You remember it fine — it just doesn't fire yet."

**We take:** both.

**We improve:** placement for any subject becomes a walk over the course's concept map instead of a fixed bank of 24–36 items. The fixed bank was too small to place the learner on every skill area. Questions are generated per concept as needed and checked like any other content. Standards-based levels such as CEFR are mapped onto the concept map, so placement can still report "≈ A2".

**Lands in:** §9.3, `05_placement_generator.md`, `06_placement_scorer.md`.

---

## What we leave behind

- Their platform adapters, installers and Python engine (we're TypeScript), and their FSRS-4.5 (we use ts-fsrs 6 / FSRS-7).
- Chat-only delivery.
- **"No profile at all."** We keep a light one-time profile because the product asks for one. But every adaptation still needs code-computed evidence and the learner's OK (§9), which keeps their core safeguard.
- Web search inside course design: possibly later, off by default, for privacy.
- The opt-in public data-sharing "commons": possibly later.

## Open problem we inherit

**The grader-circularity problem.** A gold set written by the same model family that grades it cannot fully validate that grader. Only outside human adjudication fixes it. We plan for the user to adjudicate a sample.

## Appendix A: the engine's numbers, and the defects we don't copy

These come from `scripts/engram.py` at commit `0590eb8`, with line numbers in parentheses. A research pass read the code but did not run it.

### Numbers we adopt as starting defaults

| Mechanism | Their value | Our use |
|---|---|---|
| First-month dose | Review 1 booked at most 3 days out, review 2 at most 9 days; stability is untouched (L1234, L2009) | The same, as `due = min(fsrsDue, lastReview + cap)` layered on ts-fsrs |
| Ask again until correct | Up to 3 attempts, stop at 1 correct recall. Only the day's first attempt updates the schedule. Never used on procedures (L1236, L1908) | The same, and code also checks that retries happen the same day: their docs say so, but their code doesn't check |
| Review caps | Quick 5, standard 12 (L5637) | Starting defaults; our planner turns minutes into items |
| Coming back after a break | Amnesty after 7+ days away, or when due reviews exceed 2× the cap. The "what it costs" line appears only when the average chance of recall is below 0.90 (L1238, L5637) | The same |
| Which reviews go first | Expected 30-day recall saved by reviewing today ÷ expected minutes. Items with under a 10% chance of recall go last, as "relearn" (L1250–1302) | The same formula through ts-fsrs, but minutes come from measured per-item times instead of their fixed 0.6 / 1.0 / 2.0 table |
| Fitting the schedule to you | A simple multiplier at 50+ reviews, starting stabilities at 64+, a full fit at 400+. A fit is refused unless log loss improves by more than 0.0001 (L6178–6285) | Keep the floors. Fit with the official FSRS optimizer, and judge "improves" on reviews held out from the fit |
| Personal experiments | Seeded random assignment in balanced blocks within each concept type. Minimums: 15 per arm for recall, 8 for transfer, 10 for slip share. A 10,000-shuffle randomization test. Settled only once, so no peeking until it looks good. One experiment at a time (L2431–2849) | The same, with a seedable random generator whose name is stored. "Suggestive" at p < 0.05; "underpowered" below the minimum |
| Grader audit | At least 30 items and 3 runs. Fails if agreement (QWK) is below 0.60 or leniency exceeds 0.15; warns below 0.70. Expires when the gold set or the model changes, or after 90 days. A 15-item quick canary check (L3531–4284) | The same, but a grader's identity is provider + model + prompt hash, so editing the grading prompt also expires the result. Both inflations they measured came from ambiguous grading instructions, not the model |
| Outside human review | 10+ anchor items at 80%+ agreement, then 30+ items; Krippendorff's α ≥ 0.80 counts as corroborated (L4492) | The same procedure, with you as the outside reviewer |
| Calibration (how sure vs. how right) | Brier score and bias from confidence picks; needs 10+ rated items (L2914) | The same; this becomes our `metacognitive_calibration` trait |
| Transfer questions | Only after a memory has been stable for over 21 days with 3+ successful recalls, at most once every 30 days. Never pooled with retention, and a miss doesn't touch the schedule (L3506, L1998) | The same |
| Retention headline | Grouped by days since learning: 4–14, 15–59 (the headline), 60–179. "Partial" counts as retained. Reviews that were due but never done are always shown (L5129–5137) | The same, plus a strict-recall figure |
| Minimum sample sizes | Calibration 10, transfer 5, relearning 5, self-grading 20, format comparison 15 | The same rule: below the minimum, show counts, never percentages |

### Defects in their engine that we won't copy

1. **Their schedule fit can't move most of its parameters.** For later reviews the loss uses recorded stability, so only the 4 starting-stability values of 17 ever affect it, and "better" is judged on the same data used for fitting. → We use the official optimizer and check improvement on held-out data.
2. **Same-day retries aren't enforced.** The docs say retries must be on the same day, but the code only checks that an earlier grade exists. → We enforce it.
3. **The adaptation log has no undo.** Reversing a change means writing another change, and nothing computes which changes are currently in effect. → We add a real undo and an "in effect now" view.
4. **Time per review is a guess,** a fixed table. → We log real times.
5. **"Partial" counts as retained** in the headline figure. → We also show strict recall.
6. **Several rules exist only as prompt text,** not code: the procedure ladder, hypercorrection, appeals and execution checks. → We implement them in code.
