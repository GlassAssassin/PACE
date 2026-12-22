# 7. The learner profile: "How you learn"

The profile is built **once, lightly**, then refined while the learner learns. Its job is to set teaching defaults (chunk size, review timing, examples-first or rules-first, format mix, hint style, session shape) and to change them only on evidence that code computes, with the learner's OK. The trait catalog and statuses are in DECISIONS §2.14. The assessment outline is in §2.15.

## 7.1 Principles

- **Tasks are deterministic UI built in code.** Timing, scoring and metrics are computed in code, with `performance.now()`. The model only words the summary and the playbook (`profile.analyze`).
- **Novel content** (an original word bank and invented symbols) keeps prior knowledge from skewing the memory tasks.
- **Seeded and reproducible.** Store the seed and the PRNG name with each session.
- **Interruptions are fine.** Pause and resume anywhere. Tab switches, timeouts and pauses are flagged so the metrics can discount them.
- **Accommodations** (extended time, larger targets, read-aloud, the Focus profile) are offered up front and recorded. When an accommodation changes what a task measures, the metrics mark that measure as affected, rather than reading it as a weakness.
- **Accessible equivalents:** every task has a keyboard path and a screen-reader path. If a learner can't do the spatial span, it is skipped, recorded as "not measured", and never scored as low.
- **Tone:** "There are no wrong answers about you. We're learning how to teach you." Never call it an IQ test or a clinical test, and never show scores or percentiles.

## 7.2 The three parts

| Part | Contents | Time | Feeds |
|---|---|---|---|
| 1 | Welcome and consent; intake questionnaire: goals, daily minutes, preferred tone (encouraging / neutral / blunt), about 10 **original** format-preference items (text / diagrams / audio / hands-on; never VARK), structure preference, motivation drivers, accommodations including the Focus profile | ≈6 min | motivation, structure_preference, feedback_style.tone, format_mix (stated), accommodations, session_shape (stated) |
| 2 | Word list A: 12 concrete nouns × 3 study/recall trials (typed or tapped); digit span forward and backward (adaptive; stop after 2 failures at a length); spatial tap-sequence span | ≈5 min | working_memory |
| 3 | Paired associates: 8 invented symbol → word pairs, 2 study/test cycles, with confidence picks; delayed recall of word list A and the pairs (the actual delay since part 2 is recorded); a 30-second reflection on energy, what felt easy, and what felt fun | ≈4 min | calibration, retention (an early hint only), working_memory (supporting) |
| Later | With the first review session: a 2-minute delayed recall of word list A and the pairs | 2 min | retention (early hint) |

**Lessons unlock after part 1.** Parts 2 and 3 are offered at the start of the next sessions ("2 short activities left to tune your profile: about 5 minutes"). They are never forced, and they disappear once done. A learner who skips them keeps safe defaults: chunk size 4, examples first for novices, a mixed format, a hint ladder, and desired retention 0.90.

## 7.3 Content to author and bundle

- **A word bank** of at least 300 common concrete nouns, **written by us**. Published word norms may be consulted offline to choose words, but SUBTLEX, wordfreq and Toronto Word Pool data are never shipped.
- **An invented-symbol generator:** procedural SVG glyphs, not taken from any real script (no Omniglot).
- **Format-preference and motivation items written by us,** or taken from the public-domain IPIP pool. No Grit, MSLQ or MAI items.
- **The origin of everything bundled** is recorded in `docs/CONTENT_SOURCES.md`.

## 7.4 Metrics computed in code (`assessment_metrics.metrics_json`)

Every metric is normalized to 0–1 with **explicit, documented bounds**, for example `span_norm = clamp((span − 3) / 6, 0, 1)` and `wordlist_t1 = correct / 12`. Accommodation and interruption flags are attached to each metric. The full list:

- **Word list:** the learning curve over trials 1–3; delayed recall with its actual delay.
- **Spans:** forward, backward and spatial, plus their agreement (how far apart they are).
- **Paired associates:** acquisition per cycle, delayed recall, and confidence-vs-accuracy (Brier score and bias).
- **Engagement:** reflection answers; early-vs-late accuracy and reaction-time variability.
- **Coverage:** the number of observations per trait, and the measures that were not taken.

## 7.5 Trait statuses and evidence rules

Code computes each trait's `status` after every relevant event, using the rules in DECISIONS §2.14:
- `waiting`: the evidence can only exist later, as with retention before any reviews.
- `unknown`: nothing measured yet.
- `early_hint`: some evidence, but the rule isn't met.
- `settled`: the rule is met.

Rules for the statuses:
- **A settled trait can drop back** to `early_hint` when later evidence contradicts it (for example, a refit that changes desired retention by more than 0.05). That creates an adaptation proposal (§7.8); it never silently changes the value.
- **"Profile complete"** means every core trait is `settled`. It is never shown as a percentage. The profile page shows each trait as "Settled", "Still learning about you" or "Waiting for your first reviews".
- **Thresholds are configurable** and are tuned with the synthetic-learner simulation (§7.10), not guessed.

## 7.6 Personal experiments (the plugin's protocol, adapted; spec in `docs/ADOPTED_FROM_ENGRAM_PLUGIN.md` §8)

- **Questions** (one active per skill domain at a time):
  - examples-first vs. rules-first (→ `sequencing`);
  - the primary format of explanations: text vs. visual vs. interactive (→ `format_mix`);
  - hint ladder vs. worked solution after a wrong attempt (→ `feedback_style.style`).
- **Assignment:**
  - When a lesson for new concept nodes is requested, code assigns each eligible node an arm, using **seeded permuted blocks within each stratum** (strata: knowledge kind × viz affordance × the skill's domain).
  - The assignment goes into the lesson's `teaching_plan` (DECISIONS §2.9): `sequencing` and `primary_format` for the first two questions, and `feedback_condition` for the third. The lesson builder must follow it.
  - The lesson player and the tutor apply `feedback_condition` after a wrong practice attempt on that node (next hint vs. the worked solution). The condition used is stored on the attempt as experiment evidence.
  - Ineligible nodes, such as those whose content dictates the format, get the current default.
- **Outcome:** first-review recall of the node (grade from the receipt). Retention at 7 days is optional, measured from the review 4–14 days after encoding.
- **Settling:**
  - Code runs a randomization test (10,000 label shuffles) once every arm has at least **15 observations**.
  - The verdicts are: *suggestive difference* (p < 0.05), *cannot tell* (which becomes `no_difference`), or *underpowered* (below the floor, no verdict).
  - An experiment is settled once; no peeking.
- **Cost to the learner:** none. Every concept has to be taught some way.

## 7.7 "Need more information" checks (`profile.probe`)

These are used only when a core trait can't settle from normal lessons. Examples: the current skill has too few comparable concepts for an experiment, or no confidence-rated items exist yet.

**Limits:**
- At most 1 per session and 3 per week.
- Never in a Quick session or in Focus mode.
- Under 3 minutes.
- Always on the **current skill's published content**.

**How it's presented:** "Need more information: a quick 2-minute check so I can teach you better." It has a Skip button. Skipping is recorded, and the same trait isn't asked about again for 7 days.

**Its items go through the content lifecycle** (spec/04 §4.7) like any other graded content.

## 7.8 The adaptation log (consented and reversible)

- **Proposals:**
  - Code proposes **at most 3 adaptations at a time**, each from a code-computed basis: an experiment verdict, a schedule fit, a behavior rule (for example a challenge rate or session shape), or self-report.
  - `profile.explain` turns each one into plain language: what changes, the evidence, and "why am I seeing this".
- **The learner:** applies it, declines it (suppressed for 60 days), or later undoes it. Undo writes a `reverted` row.
- **What is in effect** is computed: the latest applied, unreverted row per field.
- **Never logged as proposals:** safety and scope rules, and accommodations (which the learner sets directly).

## 7.9 The "How you learn" page

- A plain-language summary of 150–250 words (`profile.analyze`, refreshed when a trait settles).
- **"Your teaching playbook":** the defaults currently in effect, each with "why" and an undo where it came from an adaptation.
- **Trait cards:** status, evidence counts, and the experiment readout when one exists. Readouts use plain words and sample sizes, never p-values.
- **"You said X, and here's what we've seen":** shown only when code finds a settled experiment that disagrees with a stated preference (`mismatch_candidates`), worded kindly by the model. The preferred format keeps about 20% of the mix for enjoyment.
- **"That's not right"** on any trait records a dispute as evidence and opens a short note. It never directly overwrites a measured value, though the learner can always set accommodations and preferences.
- **History:** the full adaptation log, plus a **Retake assessment** button (new seed, new words and symbols).

## 7.10 Synthetic-learner simulation (Phase 2 deliverable)

A Vitest suite generates synthetic learners with known true parameters (chunk size, forgetting rate, a real or null format effect, calibration bias). It runs them through the assessment metrics and through simulated lessons and reviews, and reports:
- sessions until each core trait settles;
- false-settle rates;
- "Need more information" checks per week.

Use it to set the thresholds in §7.5. Record the chosen values and the report in `docs/DECISIONS.md`.
