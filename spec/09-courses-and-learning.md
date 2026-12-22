# 9. Skills, courses and learning

Everything in this file is **subject-agnostic** (DECISIONS D4, D15). Subject add-ons only add exercise types, widgets and checkers.

## 9.1 New Skill wizard

The wizard collects:
- what the learner wants to learn, in free text;
- why: the goal ("order food in Japan", "pass my stats exam", "bake sourdough at home");
- target level (optional);
- an optional deadline;
- daily or weekly minutes for this skill (defaulting to the profile's);
- equipment or software they already have;
- prior experience.

## 9.2 Teachability and equipment check (`skill.teachability`)

- **Tiers:**
  - **Full:** a full course.
  - **Partial:** teach what works remotely, and spell out what needs in-person training, a licensed instructor or equipment.
  - **Not suitable:** decline kindly and offer 2–4 safer adjacent alternatives.
- **The report** also contains dimension scores, in-scope and out-of-scope lists, required and recommended equipment (with free alternatives that really exist), safety notes, a realistic ceiling, the add-ons it would use, and the expected knowledge kinds.
- **Code-level guardrail:** a configurable category list forces at most **Partial (theory only)** or **Not suitable**, whatever the model says. Examples: performing medical or surgical procedures on people, manufacturing weapons or explosives, high-voltage electrical work, and operating vehicles or heavy machinery.
- **UI:**
  - a result card in plain language;
  - an equipment checklist ("I have this" / "I'll get it"); a missing required item blocks only the hands-on parts;
  - for a Partial tier, the learner confirms the scope before continuing.

## 9.3 Course map (`course.map`, background job, deep tier)

The map is built in two kinds of call, so no single output gets too large (DECISIONS §2.2):

1. **`mode: "outline"`** produces the framework, the strands, and the levels. Each level has a framework equivalent, can-do statements, `est_hours`, and its list of units with titles and types.
   - The learner **reviews the outline**: Approve, or "change it" in natural language. Changing it regenerates the outline with that feedback.
2. **`mode: "level"`** runs once per level. It produces the concept nodes (DECISIONS §2.6), the level exam spec and the capstone brief. The order:
   1. **The starting level first,** chosen by placement (§9.4), or the first level with no placement.
   2. **Then forward,** keeping the current level plus the next one mapped. Later levels are mapped when the learner gets close to them, so they reflect what actually happened.
   3. **Earlier levels are backfilled only when triggered:** when a strand was placed below the starting level, or when a stage-B pretest finds a gap in an `assumed_prerequisites` entry. Until then they stay unmapped and are passed to the architect as `unmapped_earlier_levels`.

**Framework mapping:**
- Use recognized standards where they exist: CEFR for languages; graded music exams (ABRSM, Trinity, RCM) as references; published certification objectives for software tools; O*NET or DigComp levels for job and digital skills.
- For other subjects, build a competency ladder and **say that it is not an official standard**.
- Never claim certification. Phrase results as "≈ CEFR A2".
- **Copyrighted frameworks are paraphrased and linked, never reproduced.** Store level codes plus our own "I can…" statements.

**Code checks on every map:**
- the graph has no cycles, and `requires` edges point to the same or earlier units;
- IDs are unique;
- knowledge kinds and policies are valid;
- every node's `exercise_types` are in the catalog and supported by `capabilities`;
- every procedure node has a `practice` block.

**Time estimates:** the model gives `est_hours` per level and `est_minutes` per node. **Code** adds them up, computes the calendar estimate from the learner's minutes per day, and flags an unrealistic deadline. The learner then sees the model's scoped-down suggestion.

**Personalization:** the map receives the profile defaults currently in effect (chunk size, session shape, format mix) and the learner's goal, so it can choose goal-relevant contexts. The *per-concept* teaching method is decided later, by `teaching_plan` (§9.5).

## 9.4 Placement walk (`placement.items` + code + `placement.summary`)

This replaces the fixed 24–36-item bank, per `docs/ADOPTED_FROM_ENGRAM_PLUGIN.md` §13.

Placement happens in **two stages**, because detailed concept nodes exist only for the levels already mapped (§9.3), while the outline covers every level.

1. **Can-do self-assessment:** a checklist of the outline's "I can…" statements, answered yes / sometimes / not yet. It sets a starting guess per strand.
2. **Stage A: the coarse walk over the outline, run by code.**
   - A **cell** is one strand at one level, described by that level's can-do statements and unit titles for that strand.
   - For each strand, start at the cell for the guessed level and ask for **1–2 items** for it (`placement.items` with cell targets, generated on demand and verified like all content).
   - Correct → move up one level on that strand. Wrong or "I don't know" → move down one level.
   - Stop a strand when it is bracketed (a level handled, with failure or "I don't know" one level up), at the per-strand cap (default 4 items), or at the overall cap (default 20 items).
   - **"I don't know"** is always offered and is treated as not-yet-known, never as a guess.
3. **Stage A results, computed in code, per strand:**

   | Result | Meaning |
   |---|---|
   | `placed` | The level was bracketed |
   | `floor` | Wrong or "I don't know" even at the lowest level |
   | `ceiling` | Correct at the highest level tested |
   | `not_enough_evidence` | The cap was reached before the strand was bracketed |
   | `not_tested` | No items reached this strand |

   A strand that is `not_enough_evidence` or `not_tested` starts at the lower bound and is **labeled provisional**. Every placement claim cites the receipts behind it.
4. **The summary:** `placement.summary` writes the learner message, strengths, gaps, misconceptions with evidence, and consolidation topics. **It cannot change the levels.**
5. **Mapping the start:** code picks the starting level (the lowest placed level across core strands). `course.map mode: "level"` then maps that level and the next. If a strand was placed below the starting level, the level beneath is mapped too. **The highest level mapped so far is not the course ceiling;** the ceiling comes from the teachability check and the outline.
6. **Stage B: frontier pretests inside a mapped level** (the plugin's approach). At the start of each unit, code finds that unit's nodes whose `requires` have no receipts yet, deepest first, and asks for 1 item each (`placement.items` with node targets).
   - A correct answer writes a `pretest` receipt, and the node is taught briefly or skipped to review.
   - A miss marks the node as the next one to teach.
   - At most 5 pretest items per unit, and never in Quick sessions.
7. **Overrides:** "Start from zero", "I'm rusty, start lower", or skipping placement entirely.
8. **Credit:** a correct stage-B pretest answer writes a `pretest` receipt and starts a light review schedule. Stage-A cell answers only set the starting point; they never credit a node. Placement never credits mastery on its own.

## 9.5 Lesson generation (`lesson.build`, one lesson per call)

- **Grouping:** code groups the frontier nodes of the current unit into lessons that fit `session_shape.session_minutes`, using `est_minutes` and the chunk size.
- **The teaching plan:** for each lesson, code writes a `teaching_plan` per node (DECISIONS §2.9):
  - `sequencing` and `primary_format` come from the experiment assignment, when the node is in an active experiment, or from the current default;
  - `ladder_start` comes from prior-knowledge signals: L1 after a failed pretest or weak prerequisites, L3 with prior exposure, **one rung lower when unsure**.
- **Generating ahead:** keep the current lesson and the next one generated. A lesson moves through the lifecycle in spec/04 §4.7 and is served only once `published`.
- **The builder's input:**
  - the nodes, with their claims, probes, rubrics and edges;
  - the teaching plan and the playbook in effect;
  - recent performance and open misconceptions;
  - capabilities;
  - the exercise and widget catalogs;
  - grounding excerpts, when packs exist.

## 9.6 Lesson anatomy: attempt first, then teach

The segment order for each concept node is in DECISIONS §2.9. In the lesson player:

- **Prediction gate:** the `predict` segment shows an answer box (or a widget's prediction gate). The `resolve` content stays hidden until the learner submits an attempt or taps "I have no idea", which counts as a commitment.
- **Struggle:** the hint ladder rungs H1–H4 appear one at a time, each after a real attempt. The default budget is 2 rungs, after which the lesson resolves. The budget comes from `challenge`.
- **Resolve:**
  - "Explain differently" switches to the next `alt_explanations` entry, which is in a different format. It is logged as an observation.
  - After a committed attempt, the explanation refers back to what the learner wrote.
- **Verify:**
  - The learner answers a cold free-recall item.
  - Then the **confidence row** (Certain · Pretty sure · Half unsure · Just guessing · Skip) appears **before any feedback.** Nothing on screen signals correctness until it is picked or skipped.
  - The answer is stored before grading, and grading is independent (§9.7).
- **"Just tell me":** depends on the item's `assistance` state (DECISIONS §2.18).
  - `open` (teaching segments and practice): it reveals the resolution at once, with no lecture, and marks the attempt `told`. The node is rated conservatively (hard at best) and comes back for review sooner.
  - `after_grading` (verify and review): the button reads "Show me after I answer". "I don't know" submits the item, and the explanation follows grading.
  - `closed` (placement and exams): the button is hidden.
- **A consequence-only answer** (the learner names *what* without *how*) gets exactly one follow-up: "and how does it work?". Whatever they answer then is graded as given.
- **High-confidence errors** (Certain or Pretty sure, then lapsed) get hypercorrection: the two ideas side by side, a re-derivation, and an open misconception logged.
- **Every node kind opens with a prediction or attempt.** Nothing is explained before the learner has tried, and "I have no idea" counts.
- **Fact nodes** open with a quick guess ("take a guess, 'no idea' is fine"), then skip derivation. They get a memory hook (a mnemonic or vivid association) plus retrieval.
- **Procedure nodes** open with an attempt at the first move, then climb the ladder: L1 worked example with step predictions, L2 completion, L3 faded (the key step blank), L4 cold solve. A lapse drops one rung for the next instance, and a clean solve climbs one. The verify item is a **fresh variant**, never the worked instance. Confusable procedures are practiced side by side, starting with "which technique applies, and why?". After a second lapse comes an erroneous example (find → explain → fix).
- **Probe/rubric fairness:** a code check plus the verifier flag rubric criteria that the probe never asked for. A flagged node goes back for repair. Grades still follow the rubric as written (spec/14 §14.4).

## 9.7 Grading, receipts and mastery

- **Grading order:**
  1. **Deterministic grading first:** exact answers, `accept` variants, the math evaluator, `tonal` and code tests (Phase 4).
  2. **Independent AI grading** (`answer.grade`) for open answers, as a **separate fresh call** that sees only the item, rubric or key, the learner's answer, the confidence and any tool results. Never the lesson or the tutor chat.
- **A second grader** (another fresh call) handles every mastery gate, every level-exam open component, and every `partial` within one rubric point of a boundary. If the two disagree, take the **lower** grade and flag the item for audit.
- **Receipts** (DECISIONS §2.8):
  - Code turns rubric points into the score and the grade, and the grade into the FSRS rating.
  - An idempotency key ensures a retried grade applies once.
  - `ungradable` (unreadable upload, noisy audio, missing landmarks) never lowers mastery and never changes the schedule.
- **Appeals:** one per receipt. The learner's argument goes to a fresh grader call together with the original answer. The result is a new receipt that links to the first.
- **Mastery:**
  - A node is `mastered` when its structured policy is met (DECISIONS §2.7): by default a score of at least 0.85 on 2 or more separate local days, including one at least 3 days after encoding; hinted or told attempts don't count; a performance task is required where the policy says so.
  - The end-of-concept verify item writes an `encode` receipt, which counts toward the policy (DECISIONS §2.7).
  - A lapse on review moves a mastered node to `decaying`. The node returns to `mastered` only when the policy is met again **using receipts after that lapse**: by default, 2 successful reviews on separate days, the later at least 3 days after the lapse. Older receipts never restore mastery.
- **Misconceptions:** tracked per skill (open → resolved). They feed later lessons, remediation and the replanner.
- **Level completion:**
  - The learner passes the level exam under its structured policy: component minimums and an overall threshold, with scores computed in code. The learner must also complete the capstone, graded by its rubric through independent grading.
  - The result reads "Level achieved ≈ CEFR A2". If essential evidence is missing (for example, no speaking component was possible), the claim is **deferred**, with the reason shown.
- **Transfer questions** (a node's `transfer_probe`):
  - offered only after the memory has been stable for more than 21 days with 3+ successful recalls, at most once every 30 days per node;
  - a separate measure that never changes the schedule;
  - a miss is framed honestly: "you remember it; it just doesn't fire in a new setting yet".

## 9.8 Spaced repetition

- **The scheduler:** `ts-fsrs` 6 with the `DefaultScheduler` (FSRS-7), one per profile. Desired retention comes from the `retention` trait, default 0.90.
- **First-month dose:** the first review is booked at most 3 days after encoding, and the second at most 9 days after the first. This is `due = min(fsrsDue, last + cap)`; stability is untouched. It guarantees about three spaced sessions in the first month.
- **Ask again until correct** (concept and fact nodes only):
  1. After a lapse, re-teach the gap.
  2. Put another item in between.
  3. Ask again, up to 3 attempts in total, stopping at the first correct recall.

  The re-asks are `relearn` receipts. Code checks they happen the same day, and they never touch the schedule or the fit.
- **Fresh variants** for procedure reviews come from variant templates (spec/08 §8.4).
- **Interleaving:** reviews are interleaved across skills by default.
- **Fitting the schedule to the learner:**
  - Run the optimizer (`@open-spaced-repetition/binding`) once there are at least 64 usable reviews.
  - Accept new parameters **only if log loss on held-out reviews improves** (a time split; the last 20% are held out).
  - Otherwise record "computed and refused".
  - Refit monthly, or every 100 new reviews.

## 9.9 The Today planner (deterministic code)

- **The time budget:** today's minutes, defaulting from the profile and adjustable per day. Mode buttons: **Quick** (about 5 minutes, reviews only), **Standard**, and **Deep** (a longer lesson block or a capstone). A 2-minute session is a full session.
- **The plan, in order:**
  1. Due reviews, capped: Quick 5 items, Standard 12, scaled by minutes. They are ranked by **expected 30-day recall saved per expected minute** (taken from the plugin's engine). For each due card, computed with ts-fsrs:
     - `R_now` = the chance of recall today;
     - `R_skip` = the chance of recall 30 days from now if it isn't reviewed today;
     - `R_review` = the chance of recall 30 days after a review today, **assuming a `Good` rating** (simulate it with the scheduler's `repeat`);
     - `saved = R_review − R_skip`;
     - `minutes` = the learner's median measured time for that item type once at least 5 exist; otherwise a default by `R_now` (≥ 0.70 → 0.6 min, ≥ 0.30 → 1.0 min, else 2.0 min);
     - `rank = saved / minutes`.

     Cards with `R_now < 0.10` are flagged "relearn" and sorted last. Ties go to the most overdue, then the lowest node ID. A unit-test fixture of 6 cards pins the expected order.
  2. The lesson in progress.
  3. New lessons, across active skills.
  4. At most 1 "Need more information" check (spec/07 §7.7), never in Quick mode.
- **Coming back after a break** (7+ days away, or due reviews over 2× the cap):
  1. One calm line: "Welcome back. Nothing's owed."
  2. One honest line about what forgetting costs, shown only when the average chance of recall of due items is below 0.90.
  3. Then a choice: a capped set (recommended), a longer catch-up, or one skill.

  **The full overdue pile is never shown.**
- **If-then plan:** at the end of the first lesson of a skill, an optional "When ___, I'll ___" plan in the learner's own words. It is shown back at the moment it names, and never enforced.
- **Growth lines:** shown only as milestones: a memory crossing about a week or a month, or roughly doubling. For example "that now holds for about a week". **No streaks, XP or badges** (they are removed from the original spec). The learner can turn growth lines off.
- **Nudges:** a local notification when reviews are due, if permitted, at a time the learner picks. It is silent when nothing is due.

## 9.10 The tutor (`tutor.chat`)

- **Where it appears:** a side panel on desktop and a bottom sheet in narrow windows, available in every lesson and review.
- **Context:**
  - the lesson, node and segment;
  - the exercise state;
  - open misconceptions;
  - the playbook in effect;
  - the teachability scope;
  - the session state;
  - recent attempts.

  - **Each item's `assistance` state** (DECISIONS §2.18): `open` for practice and anything graded; `after_grading` for verify and review items until graded; `closed` for placement and exams, where the tutor isn't available.
  - **In `after_grading`, the context omits the key, the explanation and the claim.** The tutor may only clarify the question and encourage, and "Just tell me" waits until the item is graded. The server enforces this on the context and on every tool call.
- **Behavior** (from `13_tutor.md`):
  - never resolve before the learner commits;
  - one hint rung at a time, and after a wrong practice attempt, the node's `feedback_condition` from the teaching plan decides between the next rung and the worked solution;
  - ask for reasoning before confirming an answer;
  - the confidence pick comes before any signal of correctness;
  - "just tell me" is honored at once in `open` items, and after grading in `after_grading` items;
  - high-confidence errors get hypercorrection;
  - "Explain differently" switches format.

  It uses the mentor register: struggle is named as how memory forms, lapses get absolution rather than pity, and goal-links are asked for, not preached. Replies are short.
- **Buttons:** Explain differently · I'm confused · Too easy · Give me an example · Just tell me.
- **Tools** use the text tag protocol (DECISIONS §2.17), are validated by Zod and checked against `assistance`, and are rendered by the app. The Phase 1 subset comes first: `show_widget`, `run_check` (math evaluator; music and code in Phase 4), `confidence_pick`, `add_review_item`, `log_observation` (observations only; code decides what they mean), `suggest_break`, `mark_told`. Phase 4+ adds `play_notation`, `speak` and `open_sandbox`.
- **Leak protection, in layers:**
  1. The context omits protected keys.
  2. The prompt rules.
  3. A **buffered** code filter: streamed text is held back in sentence-sized chunks and checked before display. It looks for answer-stating patterns ("the answer is…", the option letter for a multiple-choice item, the exact key) and ignores answers already visible on screen. Matching uses word boundaries, so short keys like "4" or "ser" don't trigger false alarms.
  4. Tool arguments are checked too.

  A blocked chunk is replaced by a hint request and logged as `leak_blocked`.
- **Notes:** the tutor may keep up to 50 short `tutor_notes`, which the learner can see and delete.
- **Distress:** a brief, warm reply, a suggested break, and no acting as a therapist.

## 9.11 Replanning (`course.replan`)

- **When it runs:** after each unit, or when misconceptions persist.
- **Typed actions** (from `10_replanner.md`):
  - `skip_with_proof`: the proof items are real gradable items, and skipping requires passing them;
  - `compress`;
  - `insert_remediation`: new nodes in the DECISIONS §2.6 shape;
  - `reorder`: `requires` edges must stay valid;
  - `adjust_pacing`: a suggestion that code applies.
- **Eligibility:** the replanner may only touch nodes and lessons with unstarted content. The input lists which ones qualify. Started content is never changed.
- **When accepted:**
  - unstarted drafts are invalidated;
  - references and prerequisite order are re-validated in code;
  - the learner sees a 1–3 sentence explanation.

## 9.12 Content quality

- **External links** come only from an editable allowlist. Otherwise the content gives a suggested search query. **No invented URLs.** Seed the allowlist with:
  - official language and tool documentation, MDN, Wikipedia and Wiktionary;
  - coe.int, Exercism, Open Music Theory and the music exam boards' official pages;
  - the Blender manual, GIMP docs, O*NET and DigComp.
- **Every lesson, item and review card has "Report a problem".** A report logs the problem, regenerates the item through the full lifecycle, and adds a **de-identified** case to the eval set (the learner's own text is removed unless they tick "include my answer").
- **Uncertain items** flagged by the generator (regional usage, an unsure idiom) show a subtle "AI-generated, may contain errors" note.
- **Provenance:** every generated item carries `sources[]` (pack ID and version, or "model knowledge"). Exports include the attribution for any pack data they contain.

## 9.13 Grounding packs (deferred to Phase 6; design kept)

The design is unchanged from the original spec. It is copied below, and only the phase moves.

AI-generated courses are more accurate when they are grounded in real reference data. Grounding packs provide that data.

**How packs work:**
- Packs are **optional downloads** stored in `%USERPROFILE%\.pace\packs\`. They are **not committed** to the MIT repository, because many are share-alike.
- Each pack has a `manifest.json` with its name, version, source URL, license, attribution text, any display obligations, and a checksum.
- A **Credits screen** lists every installed pack with its attribution. Some licenses require more: JMdict and KANJIDIC require an acknowledgement on screens that show their data.

**How the app uses them:**
- Pack lookups feed placement generation, roadmap design, the unit builder (as `grounding` excerpts in the input) and deterministic verification (9.5).
- The tutor and generators must prefer pack data over their own recall for vocabulary, readings, stroke order and test cases.

**Initial packs.** Confirm each license before shipping its downloader; `OPEN_SOURCE_RESEARCH.md` lists the open checks.

| Pack | Source | License | Use |
|---|---|---|---|
| English levels | CEFR-J Wordlist + Grammar Profile (A1–B2) | Free with citation (C1/C2 extension is CC BY-SA) | Level-appropriate vocabulary and grammar |
| Japanese | JMdict + KANJIDIC2 (via jmdict-simplified), Waller JLPT lists | CC BY-SA 4.0; CC BY | Dictionary, readings, JLPT levels |
| Chinese | CC-CEDICT, HSK 3.0 lists | CC BY-SA; MIT repos (note provenance) | Dictionary, HSK levels |
| Example sentences | Tatoeba (text only; audio is licensed per recording) | CC BY 2.0 FR | Natural example sentences and translations |
| Multilingual lexicon | kaikki.org / wiktextract | CC BY-SA (confirm) | Definitions, inflections, IPA |
| Stroke data | hanzi-writer-data, AnimCJK-derived Japanese data, optional KanjiVG | Arphic / LGPL / CC BY-SA 3.0 | Stroke-order exercises (keep in separate folders with license files) |
| Coding exercises | Exercism problem-specifications (`canonical-data.json` test cases) | MIT | Seed and verify coding exercises and tests |
| Web docs | MDN content | CC BY-SA 2.5 prose; CC0 code samples | Grounding for web-development lessons |
| Music theory | Open Music Theory v2 | CC BY-SA 4.0 | Grounding for theory lessons |
| Digital skills | DigComp 3.0 (JSON) | CC BY 4.0 | Levels for software-tool skills |
| Job skills | O*NET database downloads | CC BY 4.0 | Competency ladders for career goals |

**Reference only (link, don't bundle):**
- **CEFR descriptor scales:** Council of Europe permission needed.
- **Music exam syllabi:** ABRSM, Trinity and RCM.
- **Coding curricula and roadmaps:** freeCodeCamp, The Odin Project, CS50, roadmap.sh.
- **Other books and docs:** OpenStax Python, GIMP docs.
- **Other vocabulary lists:** Kelly lists, English Vocabulary Profile.

Their terms restrict redistribution or are non-commercial.
