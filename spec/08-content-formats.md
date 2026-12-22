# 8. Shared content formats

Field names follow DECISIONS §2.6–2.12. The runtime prompts show the full output shapes. This file defines what the app renders and grades.

## 8.1 Exercise schema (Zod; the lesson builder receives it as `exercise_catalog`)

**The exercise shape is defined once, in DECISIONS §2.16, and every generator uses it:** the lesson builder, probe, placement items, replanner proof items and the exam builder. In summary:
- `id`, `node_id` (null for placement cells), `type`, `difficulty` (1–10), `prompt_md`, `assets`;
- `answer` as a union keyed on `type`, never `unknown`;
- `accept`;
- `rubric` as criterion objects `{ id, criterion, points, core }` with exactly one core criterion, for open types;
- `hints` as exactly 4 `{ rung, text_md }` on practice items, and `[]` on every protected item;
- `explanation_md`, `distractor_feedback`, `misconception_tags`, `solicit_explanation`, `sources`, `est_minutes`.

Code adds `protected` (from the item's context) and `variant_template_id` (for procedure items served as fresh variants). The model never writes them.

Every type has a **renderer** and a **grader**:
- Deterministic graders handle `mcq`, `multi_select`, `ordering`, `matching`, `cloze` and `short_answer` (normalized match against `accept`, with fuzzy rules per language).
- `answer.grade` handles `free_recall`, `free_response` and the method part of `worked_problem`.
- Procedure arithmetic is checked by the math evaluator before the grader runs, and passed to it as `tool_results`.

## 8.2 The capabilities object

Every generation task receives `capabilities`, so the model only designs what the device can run:
- enabled add-ons;
- exercise types and widgets supported;
- code runtimes (Phase 4+);
- audio, MIDI, mic, camera and speech engines (Phase 5+);
- **local** TTS voices per language.

Capabilities are also **re-checked when an activity runs** (spec/10 §10.0). If something is no longer available, such as a revoked microphone permission or a deleted model, the app offers the activity's declared alternative or postpones it, and **never** counts it as a failure. It records an `ungradable` receipt with the reason, or no receipt at all.

## 8.3 Widgets (the asset kind `widget`; catalog in DECISIONS §2.11)

Each widget is a React component in `apps/web/widgets/` with a **Zod params schema** in `packages/core/widgets/`. The model only emits params, and the app validates them, so the model never writes UI code.

| Widget | What the learner does | Typical use |
|---|---|---|
| `parameter_slider` | Drags 1–3 sliders; a plot or diagram responds | A cause and its visible effect |
| `feature_navigator` | Moves several dimension sliders and watches one whole output morph | Concepts about features or dimensions |
| `predict_reveal_plot` | Commits a value or sketch, then sees reality overlaid | Intuition checks |
| `drag_to_order` | Rebuilds a causal chain or a derivation order | Sequences, steps of reasoning |
| `contrast_toggle` | Flips one dimension and sees what changes | Variation theory, contrast pairs |
| `worked_example_stepper` | Steps through a solution, predicting "what happens next?" at each gate | Procedures (L1), the demonstrated run for novices |
| `state_stepper` | Steps a small state machine or process | Systems, algorithms, rules |
| `concept_minimap` | Sees where this concept sits, colored by mastery | Orientation |

**Rules for every widget** (from the plugin's Explorable Contract):
- a `prediction_gate` before anything is revealed;
- predict → act → explain, with `explain_prompt`;
- novice learners get a demonstrated run first (`worked_example_stepper` or the widget's demo mode);
- at least 2 `retrieval_prompts`, whose answers become receipts automatically;
- no decoration, and no text over motion;
- keyboard and screen-reader paths, with a text description of the state;
- light and dark themes.

**Adding widgets:** a new widget needs a component, a params schema, a test fixture and an entry in the catalog the prompts receive.

## 8.4 Variant templates (procedure nodes; DECISIONS §2.10)

- **Storage:** a template is stored as a content version, and goes through `checked` and `verified` once.
- **Checking a template:**
  - **Generate 20 sample variants.** Every one must satisfy the constraints, produce a computable answer and pass its `check`.
  - **Keep difficulty steady.** Parameter ranges can't stray outside the bounds the node's difficulty allows.
- **At review time:** code draws fresh parameters (seeded and recorded), renders the stem, computes the key, and serves it. **No AI call.**
- **Answer kinds and their evaluators:**
  - `math_expr` (**Phase 1**): the safe evaluator, with a whitelist of arithmetic, algebra and rounding functions; no function definitions, imports or unit creation. Phase 1 needs it for `worked_problem` grading, procedure variants and `run_check`.
  - `music_theory`: a whitelist of `tonal` calls (Phase 4).
  - `code_tests`: the browser sandbox (Phase 4).
- **If no template is possible,** `lesson.build` returns `variant_template: null`. Reviews then use model-written variants, generated in batches of 10 in the background and checked like any other content.

## 8.5 Reveal and assistance policies

| Context | Before the first attempt | After a wrong attempt | Retries | Tutor |
|---|---|---|---|---|
| Practice | Hints H1–H4 on request | Next hint (hint-ladder style), or the worked solution (worked-solution style) | Unlimited | Full help after an attempt |
| Verify (end of concept) | No hints | Feedback after grading; explanation offered | Ask-again-until-correct loop (spec/09 §9.8) | Help only after grading |
| Placement | No hints | No feedback until the end | None | Off |
| Review | No hints | Feedback after grading | Ask-again-until-correct for concepts and facts | Help after grading |
| Level exam | No hints | Nothing until the exam is submitted | As the exam policy allows | Off |

- **What the browser receives:** a protected item (verify, placement, exam) arrives **without its answer key or explanation**, until its policy allows reveal.
- **What the tutor sees:** code turns this table into an `assistance` state per item (DECISIONS §2.18):
  - `open` for practice items and anything already graded;
  - `after_grading` for verify and review items until they are graded;
  - `closed` for placement and exams.

  The tutor never receives the key, explanation or claim of an item in `after_grading`. The server rejects any tutor tool call that would reveal content in that state (spec/09 §9.10).
- **The code leak filter** (spec/09 §9.10) is a second layer, not the guarantee.
