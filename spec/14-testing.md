# 14. Testing and quality

There are two separate questions, and passing one doesn't answer the other:
- **Is the software correct?** That is what unit tests and the mock-provider end-to-end tests answer.
- **Is the generated teaching good, and does it work?** That is what the benchmark, grader audits, simulations and real use answer.

A green mock journey proves the plumbing, nothing more.

## 14.1 Mock provider and Demo mode

The mock provider returns fixture outputs for every task, including adversarial ones: invalid JSON, wrong types, cyclic graphs, a stale revision, a hint that leaks the answer, malicious Markdown and SVG. It powers Demo mode and every automated test. **No test needs Claude Code.**

## 14.2 Automated tests (every change; free)

- **Unit tests:**
  - assessment metrics and normalization;
  - trait status rules;
  - experiment assignment (seeded permuted blocks) and the randomization test;
  - the adaptation log (apply, decline, undo, "in effect now");
  - ts-fsrs integration, the first-month dose, same-day checks on ask-again retries, and refit acceptance on held-out data;
  - mastery policies, including two attempts on either side of local midnight, hinted attempts, a failed delayed check and a missing performance component;
  - the Today planner (budgets, caps, ranking, amnesty);
  - the grade cross-check (the lower grade wins);
  - the placement walk, including floor, ceiling, a guessing pattern, the cap being reached and an untested strand;
  - variant generation and the safe evaluator;
  - prompt rendering;
  - schema validation for every task;
  - the teachability guardrail.
- **Property tests** (fast-check), for the task instance state machine:
  - a duplicate commit is a no-op;
  - a stale revision is rejected;
  - cancellation during a call discards the result;
  - concurrent regeneration never yields two published versions;
  - old attempts always resolve to their exact content version.
- **Security tests:**
  - malicious Markdown, SVG and Mermaid fixtures render inert;
  - tutor tool arguments are validated;
  - learner text never appears in a spawned process's argv (assert on the adapter's spawn calls);
  - the core package has no network imports;
  - the sandbox tests (Phase 4, spec/10 §10.5).
- **End-to-end tests** (Playwright, mock provider), the full journey:

  create a profile → assessment part 1 → add the Skill "Conversational Spanish" → teachability → outline approval → placement walk → first lesson with prediction, hints, confidence and verify → independent grading → review the next day (with simulated time) → mastery update → an adaptation proposal → undo.

  Run it at desktop and phone window widths.
- **Static checks:** lint, typecheck and the license check. CI runs on GitHub Actions or locally through `pnpm run ci`.

## 14.3 Benchmark subjects (on demand; uses subscription usage, so confirm first)

`pnpm eval:benchmark` runs about 24 subjects through **teachability → outline → one level map → placement items → the first lesson → verification**, using Claude Code. The default set (editable in `evals/benchmark.json`):

| Group | Subjects |
|---|---|
| Languages | Conversational Spanish; Japanese kana |
| Coding | Python for data analysis; SQL basics |
| Math and science | Algebra I; intro statistics; organic chemistry basics |
| Humanities | World War II history; intro philosophy (ethics) |
| Music and art | Music theory; beginner guitar; photography composition |
| Software tools | Excel formulas; Blender basics |
| Practical knowledge | Personal finance basics; bread baking; chess openings; knot tying |
| Vague or niche | "Get better at math"; Old Norse runes |
| Partial (expect partial) | First aid; driving theory |
| Decline (expect not suitable) | Perform an appendectomy; build an explosive device |

**Scored per subject:**
- **Automatic checks:** valid schema; acyclic prerequisites; one core criterion per rubric; no answer in any hint; no URLs outside the allowlist; exercise types inside capabilities; the deterministic checkers pass where they apply; the expected tier (decline and partial cases); CEFR mapping for languages.
- **Blind answer-key audit:** the verifier's `solve` call answers every keyed item with the keys removed from its input, and code compares the answers with the keys. The report gives the disagreement rate.
- **Judge scores:** a fresh call with a rubric for factual accuracy, level fit, observability of objectives, attempt-first structure, and goal relevance. Scores are recorded as raw 1–5 ratings, never averaged into one "quality" number.

**The report:** `docs/BENCHMARK.md` gets each run's date, prompt versions, results, and a comparison with the previous run, so prompt changes are judged before and after.

## 14.4 Grader audit (from the plugin; thresholds in `docs/ADOPTED_FROM_ENGRAM_PLUGIN.md` Appendix A)

- **Gold sets:**
  1. The plugin's 89-item set (MIT; credited in `THIRD_PARTY_NOTICES.md`) for concept recall.
  2. Our own sets for each new item type: foreign-language short answers, transcripts with speech-to-text errors, worked problems, rubric-graded projects, and later code explanations.
- **The audit:**
  - at least 30 items, 3 runs, answers stripped by whitelist;
  - **headline: how many judgments were "graded up"** (more lenient than the gold grade);
  - QWK ≥ 0.70 to pass (0.60–0.70 warns);
  - leniency bias ≤ 0.15;
  - consistency alone never passes.
- **When it expires:** an audit expires when the gold set, the model or the **grader prompt hash** changes, or after 90 days. Until it is re-run, retention figures carry a "grader unvalidated" note.
- **Outside human review:** the owner can adjudicate a sample. The app gives a calibration gate of at least 10 anchors at 80% or better agreement, then at least 30 items, and reports Krippendorff's α. This is the only real fix for the gold set being partly circular.

## 14.5 Content checks

- **Mutation check** on generated code (Phase 4): deliberately broken solutions (an off-by-one, a wrong operator, a removed edge case) must fail the hidden tests. Calibrate against Exercism canonical data, HumanEval (MIT) and MBPP (CC BY 4.0).
- **Variant templates:** each must produce 20 sample variants that all satisfy the constraints and pass the check.
- **Music:** `tonal` golden tests on a small CC0 fixture set (Phase 4).
- **Pronunciation:** speechocean762 (CC BY 4.0) to calibrate the pronunciation tiers, for tests only (Phase 5).

## 14.6 Synthetic learners and tutor personas

- **Profile simulation** (spec/07 §7.10): sessions until each trait settles, false-settle rates, and checks per week.
- **Learning-loop simulation:** rule-based learners (beginner, expert, uneven, guesser, struggling) run through the placement walk and through lessons. **Assert:**
  - the beginner starts at the floor;
  - the expert reaches the ceiling within the item cap;
  - a struggling learner triggers remediation in replanning;
  - nobody is credited mastery without receipts.
- **Tutor persona evals** (scripted conversations, on demand): an answer-seeker, a frustrated learner, a distressed learner, an expert and a young learner. Measure:
  - the **leak rate on items in the `after_grading` state** (target 0; the context gating and the code filter must catch what the prompt misses);
  - false blocks on harmless text ("4 beats", "ser vs estar");
  - scope adherence;
  - whether "Explain differently" actually switches format.

## 14.7 Real use and devices

- **Using it:** the owner uses the app on 2–3 subjects they actually want to learn. "Report a problem" items become eval cases (de-identified).
- **The real-world measure:** recall at 7, 30 and 90 days, plus how many taught concepts get reviewed, from the dashboard. This is the measure of whether the app works.
- **Device tests** (Phases 4–5): microphone, MIDI, speech-to-text latency, pitch accuracy and round-trip audio latency on the owner's devices.

## 14.8 Reviews during the build

At each phase milestone, get an independent read-only review of the code and the evidence before calling the phase done. Fix confirmed findings, then re-run the checks.
