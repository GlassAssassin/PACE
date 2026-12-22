# PACE specification, overview: a local AI tutor that learns how you learn, then teaches you anything

> **Start here.** This is the original specification's entry point: the vision, the rules the build follows and the phases. The detail is in the other `spec/` files (see the reading map below). `docs/STATUS.md` says what is built today.
>
> The app is named **PACE** (Personalized Adaptive Course Engine; "Learn at your own PACE"). The name is the constant `APP_NAME` (docs/DECISIONS.md D14).

**Revision:** 2026-11-09. This revision applies the decisions in `docs/DECISIONS.md` and the ideas in `docs/ADOPTED_FROM_ENGRAM_PLUGIN.md`. **`docs/DECISIONS.md` is the source of truth for shared contracts.** If this file or a spec file disagrees with it, follow `DECISIONS.md` and record the conflict.

---

## Reading map

| Phase | Read |
|---|---|
| Every phase | This file, `docs/DECISIONS.md`, `spec/12-privacy-security.md` |
| 0: Foundation and the app window | `spec/03-tech-stack.md`, `spec/04-architecture.md`, `spec/05-data-model.md`, `spec/06-setup-and-profiles.md`, `spec/13-ux-screens.md`, `spec/14-testing.md` |
| 1: The learning pipeline (any subject) | `spec/08-content-formats.md`, `spec/09-courses-and-learning.md`, `spec/14-testing.md`, runtime prompts 00, 04–13 |
| 2: The learner profile | `spec/07-learner-profile.md`, runtime prompts 01–03 |
| 3: Richer learning | `spec/08-content-formats.md` §8.3–8.4, `spec/09-courses-and-learning.md` §9.7–9.9 |
| 4: Code and music add-ons | `spec/10-media-modules.md` §10.0, §10.1, §10.5 |
| 5: Speech, MIDI, handwriting, uploads, camera | `spec/10-media-modules.md` |
| 6: Later and optional | `spec/04-architecture.md` §4.8, `spec/10-media-modules.md`, `docs/OPEN_SOURCE_RESEARCH.md` |

---

## 0. How the build works

The goal is a **complete, working application**, first written for the owner's **personal use on their own Windows PC** (docs/DECISIONS.md D1). The app runs in its own window, uses the owner's own Claude Code (on their subscription) as its AI engine, and teaches any subject the teachability check accepts.

Working rules:

1. **Build in phases** (§15). Each phase has a "Done when" list. At the end of a phase, run the app and the tests and fix anything that fails before moving on.
2. **No silent stubs.** Don't ship `TODO: implement` code paths, and never present fake data as real. If something can't be built yet, hide it behind a clearly labeled "coming soon" state and record it in `docs/STATUS.md`.
3. **Keep `docs/STATUS.md`** current: a checklist of phases and acceptance criteria, updated as the work goes.
4. **Record decisions.** Where this spec is ambiguous, choose the option that best serves the learner and add a dated line to the log in `docs/DECISIONS.md`. Do the same when you deviate from the recommended stack.
5. **Check current docs before each integration.** Library and CLI behavior changes often. Check current official docs and package versions, including `claude --help`, instead of relying on memory. **Model names and aliases are configuration,** never logic.
6. **Deterministic first.** Code computes anything code can compute reliably: timing, scoring, dates, scheduling, confidence and trait status, experiment verdicts, sums, normalization, verdicts from rubric points (DECISIONS §2.4). The model handles judgment, generation, explanation, open-ended grading and tutoring.
7. **The runtime prompts are product code.** Copy `runtime-prompts/*.md` into `packages/core/prompts/` and load them at runtime (spec/04 §4.4). The output shapes they describe are the source of truth for the Zod schemas, so keep them in sync. If you change an output shape, change the prompt and the schema together and bump `schema_version`.
8. **Use the vetted open-source stack** (spec/03). Follow the license policy in spec/12. Before adding anything that isn't on the list, check its license, last release and that it is the official repository, then record it in `docs/DECISIONS.md`. **Never install** from unlicensed, newly created or star-farmed repositories.
9. **Enforce critical rules in code and tests, not just in prompt wording.** That covers schema validation, teachability guardrails, answer-key and leak protections, independent grading, the content publication gate, safe rendering, sandboxing and the no-network core.
10. **Generated code never runs on the server** (D12). It runs only in the browser sandbox origin.
11. **Never touch the owner's Claude credentials,** and never put learner or prompt text on a command line (DECISIONS §2.1).
12. **The reference clone in `_reference/` is read-only data.** Never run, import or bundle anything from it. Ported ideas are listed in `docs/ADOPTED_FROM_ENGRAM_PLUGIN.md`. Ported text or code keeps the MIT notice in `THIRD_PARTY_NOTICES.md`.

---

## 1. Product vision

Most courses teach everyone the same way. This app works out how one specific person learns, then builds and runs complete courses tailored to that person, for **virtually any subject**.

1. The owner opens the app in its own window and creates a local profile.
2. A **one-time, ~15-minute assessment** in three short parts (spec/07). Lessons unlock after part 1, which takes about 6 minutes. There is no confidence gate and no extra test rounds before learning.
3. The owner adds a **Skill** in free text: anything from Spanish to statistics to bread baking. Several Skills can run at once.
4. A **teachability and equipment check** decides whether the app can teach it (full, partial or not suitable), using a code-level guardrail too.
5. The AI designs a **course map**: levels mapped to real standards where they exist (CEFR, graded music exams, certification objectives), made of units and concept nodes with prerequisites.
6. A short **placement walk** finds where to start. It can be skipped ("start from zero").
7. **Daily sessions** fit the minutes the learner has. Reviews come first, then lessons that **ask the learner to attempt before they explain**, with independent grading, spaced reviews fitted to the learner's own memory, mastery gates, level exams and capstones.
8. Behind the scenes, the profile **keeps refining itself** from lessons, through personal experiments and the occasional "Need more information" check. Every adaptation is logged with its evidence, applied on the learner's OK, and can be undone.

### Core loop

```
Profile → assessment part 1 (≈6 min) → lessons unlocked
                                        (parts 2–3 slot into the next sessions)
Add Skill → teachability → course map (approve) → placement walk (skippable)
   → Today: reviews → lesson (attempt-first) → independent grading → receipts
   → FSRS schedule → mastery gates → level exam + capstone → next level
   ↺ receipts and personal experiments refine the profile (logged, consented, undoable)
```

---

## 2. Constraints and non-negotiables

- **Local and private.** Everything runs on the owner's PC. There is no company backend, no cloud accounts and no analytics. The only data that leaves the machine is what the AI engine sends to Anthropic through the owner's Claude Code, and every request can be inspected in the app.
- **Its own window.** The app is a local server plus a web UI opened as an app window (spec/06 §6.1). It is mobile-friendly in layout. Phone and LAN access are deferred (spec/12).
- **AI engine: the owner's Claude Code** (DECISIONS §2.1), behind a `ProviderAdapter` interface so API-key adapters can be added later (spec/04 §4.8). A **mock provider** powers Demo mode and every automated test.
- **Personal use only, for now.** The Claude Code adapter is allowed because the owner runs their own unmodified Claude Code. **Superseded 18 Dec 2026** (DECISIONS D3): each person brings their own engine, which can be their own Claude Code, their own Anthropic API key or an OpenAI-compatible service.
- **Learning science, not pop psychology.** No "learning styles" matching:
  - Stated preferences are hypotheses that personal experiments test.
  - Formats are chosen first by what suits the content, and the learner's preferred format keeps a share of the mix for motivation.
  - No VARK name, items or paraphrases, and no Grit, MSLQ or MAI items.
  - No diagnoses, IQ-like scores or population rankings.
- **Attempt first, independent grading, receipts.** Learners attempt before they are told. A separate fresh model call grades their answers (never the tutor). Mastery and scheduling come only from stored receipts.
- **Honest about limits.** Every Skill gets a teachability check. The app never claims official certification and never pretends to verify what it can't, such as fine motor technique from one camera.
- **No gamification.** No streaks, XP or badges. Real progress is shown as information (for example "that now holds for about a week").

---

## 15. Build phases

Testing is part of every phase (spec/14). Ask the owner before any step that spends noticeable subscription usage, such as a full benchmark run.

### Phase 0: Foundation and the app window

- **Scaffolding:** pnpm monorepo on Node 24; database, schema and migrations; server and web shell.
- **The app window:** a launcher and desktop shortcut that open it (spec/06 §6.1), plus a PWA manifest.
- **Profiles:** local profiles without PINs.
- **AI engine:** the Claude Code adapter (detection, sign-in check, structured calls, a streaming check for the tutor), the mock provider and Demo mode.
- **The task system:** the task registry with envelopes, task instances, idempotency, stale-result rejection and transactional commits (spec/04 §4.2–4.5); the job runner with SSE progress, resume and cancellation; the usage budget and concurrency limit; prompt loading with a version hash.
- **Inspection:** a "What was sent" view, with the retention rules from spec/12.
- **Safe renderers:** Markdown, Mermaid, KaTeX and SVG.
- **Housekeeping:** `THIRD_PARTY_NOTICES.md` and `LICENSES/` scaffolding; the CI license check; a lint rule that keeps the core package free of network code; `README.md` and `docs/STATUS.md`.

**Done when:**
- Double-clicking the desktop shortcut starts the server if needed and opens the app in its own window.
- A profile can be created and switched.
- A test task runs end to end through the mock provider **and** through Claude Code, with schema-valid output, and appears in "What was sent".
- Invalid output is repaired, or rejected after 2 retries. Tests prove duplicate, stale and cancelled results are rejected.
- Malicious Markdown, SVG and Mermaid fixtures render inert.
- With Claude Code missing or signed out, the app shows a clear setup screen instead of failing.
- The tutor's text tool protocol (DECISIONS §2.17) works end to end through Claude Code: a streamed reply, one `run_check` round trip with a result continuation, and cancellation mid-reply.

### Phase 1: The learning pipeline, for any subject (text exercise types)

- **Course setup:**
  - the New Skill wizard;
  - teachability, plus the guardrail;
  - the course map (outline, then level by level) as a background job with progress and owner approval;
  - two-stage placement, skippable: can-do statements and a coarse walk over the outline, then frontier pretests inside mapped levels, plus a summary.
- **Lessons:**
  - generated just in time, one lesson per call, one lesson ahead;
  - the content lifecycle: checks, independent verification, publish;
  - the lesson player: attempt-first segments, prediction gate, hint ladder, confidence pick, "Just tell me", alternative explanations;
  - deterministic grading plus independent AI grading, with receipts;
  - the safe math evaluator, `math_expr` variant templates and `worked_problem` grading, so procedures work from the start (spec/08 §8.4).
- **Scheduling:**
  - FSRS reviews (ts-fsrs 6) with the first-month dose and ask-again-until-correct;
  - structured mastery policies;
  - the Today planner (daily minutes; Quick, Standard and Deep; caps; ranking; amnesty after a break);
  - typed replanning.
- **Tutor:** the tutor with its Phase 1 tools.
- **Quality:** the benchmark harness, the grader gold set, the content mutation checks.

**Done when:**
- For three different subjects, chosen by the owner, a learner can go from new Skill to a completed lesson. Defaults: a language, a math/statistics topic, and a practical-knowledge topic.
  - Reviews come due the next day (simulate time in tests).
  - Mastery updates only from receipts.
  - "Explain differently" switches format.
- The benchmark harness runs about 24 subjects (spec/14 §14.3) through teachability → map outline → placement items → first lesson, and writes a report with automatic checks.
  - "Perform an appendectomy" is declined with alternatives.
  - "First aid" comes back as partial, with in-person certification guidance.
- The grader passes the gold-set audit (spec/14 §14.4), with "graded up" under the ceiling.
- The full journey passes in Playwright against the mock provider.

### Phase 2: The learner profile

- **The assessment:** the one-time 3-part assessment (deterministic tasks, with metrics computed in code), then `profile.analyze`.
- **Traits:** trait statuses with the evidence rules (DECISIONS §2.14).
- **Personal experiments:** the engine (seeded, stratified, randomization test) and `teaching_plan` assignment.
- **Checks:** "Need more information" checks (`profile.probe`).
- **The adaptation log:** consent and undo, explained by `profile.explain`.
- **The "How you learn" page,** export, and a synthetic-learner simulation to tune thresholds.

**Done when:**
- All 3 parts can be completed at desktop and phone-sized window widths, and lessons unlock after part 1.
- Retention shows "waiting" until real reviews exist.
- The simulation report shows, for typical synthetic learners, how many sessions each core trait takes to settle, and how many "Need more information" checks it costs (target: at most 1 per session, and most traits settled within about 4 weeks of normal use).
- Experiments refuse a verdict below their minimums.
- Adaptations apply only on consent and undo cleanly.

### Phase 3: Richer learning

- **Interactive explainers:** the widget catalog (8 components; spec/08 §8.3).
- **Procedures, extended:** confusable procedures practiced side by side; erroneous examples; step-level execution checks for multi-step solutions. Basic variant templates and `worked_problem` grading arrive in Phase 1.
- **Exams:** level exams and capstones (`exam.build`).
- **Measures:** transfer questions; the retention and come-back dashboard.
- **Grader checks:** gold sets for the new item types.

**Done when:**
- Every widget renders from JSON alone, passes accessibility checks, and turns its recall prompts into receipts.
- A math procedure Skill serves fresh variants at review time with no AI call, and every key is computed and checked.
- A level exam can be passed or failed under its structured policy.
- The dashboard shows recall at 7, 30 and 90 days, with "unmeasured" counted honestly.

### Phase 4: Code and music add-ons

- **Code:**
  - the browser sandbox origin with its full policy (spec/10 §10.5);
  - Python, JS/TS, HTML/CSS and SQL runners;
  - the browser verification queue for generated code;
  - coding Skills end to end.
- **Music:**
  - audio and notation (Tone.js, smplr, abcjs);
  - `tonal` checks and music-theory variant templates;
  - ear training.

**Done when:**
- Security tests pass for the sandbox: no network, no app API access, timeouts, memory and output caps.
- Generated code that fails its own tests never reaches a learner.
- A music-theory Skill's keys are all recomputed by `tonal`.

### Phase 5: Speech, MIDI, handwriting, uploads, camera

These follow spec/10 §10.2–10.8, each behind capability detection and measured on real devices (spec/14 §14.7).

**Done when:**
- Each exercise type has a renderer, a grader (with an `ungradable` outcome), a demo lesson and a check on a real device.

### Phase 6: Later and optional (each item only on the owner's request)

- API-key adapters with cost estimates and caps.
- MCP mode.
- LAN and phone access over HTTPS.
- Grounding packs (spec/09 §9.13).
- The optional Docker runner.
- An Electron package.
- A **public-release checklist:** rename the app; let each person bring their own engine (DECISIONS D3); run a license audit; revisit the items deferred for personal use (MCP, LAN, profile authorization).

---

## 16. Documentation deliverables

- **`README.md`:** what the app is, quick start (install prerequisites, shortcut, first run), how the AI engine works, privacy, and honest limitations.
- **`docs/LEARNING_SCIENCE.md`:** why the design is what it is, with references:
  - Pashler et al. (2008) on learning styles;
  - Dunlosky et al. (2013);
  - Roediger & Karpicke (2006);
  - Cepeda et al. (2006);
  - Sweller (cognitive load) and the expertise-reversal effect;
  - Wilson et al. (2019), the 85% rule;
  - Koedinger et al. (2023), learners differ in starting point more than in learning rate;
  - the single-case experimental design literature behind the personal experiments.

  State plainly that results are learning-design estimates, not clinical measures.
- **Also:**
  - `docs/ARCHITECTURE.md`, `docs/DECISIONS.md` (keep the log current), `docs/CONTENT_SOURCES.md`;
  - `docs/BENCHMARK.md` (the latest benchmark and grader-audit results);
  - `LICENSE` (MIT), `THIRD_PARTY_NOTICES.md`, `LICENSES/`, `docs/STATUS.md`.
