# Bundled assessment content

## Original nouns

`packages/core/src/profile/wordBank.ts` was written for PACE from the implementation author's own everyday English vocabulary. It was not copied from a published word list, corpus, norm set, website, or dataset. No SUBTLEX, wordfreq, Toronto Word Pool, IPIP, VARK, Grit, MSLQ, or MAI data is bundled here. No external content download or dependency was used.

The bank covers familiar foods, animals, plants, clothing, household objects, landscapes, transport, and play/craft objects. Words use ordinary lowercase noun meanings, not brand or proper-name meanings (for example, `apple` is the fruit). Body-part homographs such as `iris`, `palm`, and `trunk` were excluded. The vocabulary was screened for the requested sensitive categories; an explicit forbidden-vocabulary regression test supplements that semantic review. A finite blacklist cannot prove every possible cultural association harmless. The spelling, length, duplication, plural-partner, and edit-distance rules are exhaustively checked by code, including adjacent swaps. Every selected list also separates three-letter prefixes.

## Original glyphs

`packages/core/src/profile/glyphs.ts` procedurally authors abstract line constellations on a 3 by 3 lattice. There are no font files, character outlines, real-script templates, Omniglot samples, or third-party artwork. The algorithm uses four or five straight strokes; arcs and dots are unnecessary for this version. It rejects overlapping collinear strokes, requires diagonal/horizontal/vertical directions, and rejects symmetric shapes to discourage ordinary letter-like outlines. These originality constraints do not amount to an exhaustive comparison against every historical script.

All glyphs in a set differ by at least four stroke additions/deletions (at least two replacements for equal-size glyphs), including after any of the eight square symmetries. IDs encode canonical geometry rather than a display position. Tests use a strict anchored SVG allowlist: only the fixed SVG container and numeric lattice-line geometry are emitted. No text, script, stylesheets, references, or external assets are used.

## Deterministic protocol and metric choices

Plans use the existing `mulberry32-v1` seeded generator from `random.ts`, with versioned, part-specific seed namespaces. Both plans store `prng`; part 3 additionally stores a copy of `part2Words` so delayed recall can be scored independently. Retakes change the selected sets for the tested 50 seed pairs; finite content and a finite PRNG cannot guarantee disjoint sets or injectivity for every possible seed. Digit and spatial sequences are unique across all three tables within a plan.

Scoring tolerates one insertion, deletion, substitution, or adjacent swap only for targets of at least five letters. For free recall, exact matches take precedence, then ambiguous typos choose the first target in plan order. Each target receives one credit. Subsequent matches to it count as repeats; a repeated intrusion also counts as a repeat, so repeat and intrusion counts do not overlap. Unknown/duplicate pair IDs and adaptive-span attempts that do not match the next request are ignored. Missing pair answers are not failures: pair accuracy divides by the submitted unique valid answers. A submitted word recall trial, including an empty one, uses its full target list as the denominator.

`metrics.ts` exports all raw bounds as `METRIC_BOUNDS`:

- Accuracy and Brier: 0–1. Learning, confidence bias, and early/late accuracy differences: −1–1, mapped to 0–1, so 0.5 is no difference/bias. Brier retains its ordinary direction (smaller means closer confidence to correctness).
- Forward span: 3–9; backward and spatial: 2–8, clamped at the bounds. Raw spans, including below-floor results, remain in `raw`. Agreement shifts backward and spatial by +1, a protocol teaching heuristic reflecting their one-lower starting lengths, not a population norm. Raw adjusted spread ≤1 maps to 1; spread 1–7 declines linearly to 0. Fewer than two measured spans gives null.
- Energy: 1–5. Delay: 0–1440 minutes; actual uncapped minutes remain in `raw`. Later recall has separate `wordlist_delayed_later`, `pairs_delayed_later`, and delay measures, preserving the first delayed observation.
- RT variability: population coefficient of variation, 0–2, clamped and mapped to 0–1. Calculate it separately within each task with at least three positive finite durations, then average by observation count. Delayed answers have no RT field and cannot feed this measure.
- Early/late accuracy compares the first and last floor(n/3) observations within each task with at least three observations, pooling by the number compared. Tasks are the three word-list trials, each adaptive span, each pair cycle, and each delayed pair task, in recorded response order. Word recall has only trial-level timing/accuracy; it cannot provide item-level reaction times.

Calibration measures require five rated, unique answers (duplicates within a cycle do not add evidence). The trait's separate ten-item settling rule is outside this module. `n` records target opportunities for word recall, unique answered pairs for pair measures, accepted trials for spans, rated answers for calibration, and compared observations for early/late accuracy. Coverage counts source observations once per trait rather than summing overlapping derived measures. `not_taken` lists null-valued measures, including insufficient calibration samples.

Pauses and tab switches are available only at part level, so they conservatively flag measured tasks in that part. Task-level timeout counts flag word/pair measures; span timeouts use accepted attempts only. `extended_time` flags timing measures but not accuracy; other declared accommodations conservatively annotate task measures. Flag names are deduplicated and sorted. A skipped or never-attempted span stays null.

`recommendedChunkSize` equally averages available normalized forward/backward/spatial spans and word-list trial 1, then returns `round(2 + 5 * mean)`. Timeout-affected measures are omitted; no usable evidence returns 4. `spansAgree` is true exactly at agreement 1, including when only two spans were measured; callers can inspect coverage separately when requiring all three.

These choices set teaching defaults only. They are not clinical scores, percentiles, or validated norms. No questionnaire content, AI wording, UI, persistence, or trait-status logic is introduced by these modules.

## Intake questionnaire

`packages/core/src/profile/intake.ts` holds part 1 of the assessment: ten statements about how the learner likes to take things in (text, visual, audio, hands-on), the list of reasons for learning, and the accommodations. Every item was written for PACE. None is taken or adapted from VARK, Grit, MSLQ, MAI, IPIP or any other published instrument, and the answers are read only as what the learner says they prefer, never as a measure of what works for them.
