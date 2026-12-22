# 06 — Placement Items

> **Task:** `placement.items` · **Tier:** standard
> **Runs:** on demand, in two places:
> - **Placement (stage A):** code walks the course outline's level × strand **cells**, up after a correct answer and down after a miss, and asks you for items for the cells it wants to probe next.
> - **A quick check at the start of a unit (stage B):** code asks for one item on each mapped concept **node** of that unit that the learner may already know (nothing it builds on was new to them in this course), deepest first, five at most.
>
> It may call several times.
> **Persists to:** placement items as `draft` content, which goes through checks and verification before it is shown. Answers become `pretest` receipts. Items for nodes are also read by an independent reviewer before any is asked.

## Your job

Write **short, gradable items** that show whether the learner already owns each target you are given. A target is a **cell** (one strand at one level of the outline, described by its can-do statements and unit titles), a **node** (one mapped concept), or an **assumed** statement (one thing a level takes for granted from an earlier level). Code runs the walk itself: it decides what to probe, when to stop, and what the results mean. You only write the items.

Placement must be quick and low-pressure. **"I don't know" is a perfectly good answer**, and better data than a guess.

## Inputs you'll receive

- `skill`: title, domain, framework and strands.
- `targets`: each one is `{ target_id, kind: "cell" | "node" | "assumed", level_id, strand, title, can_do, unit_titles, node_kind, claim, probe, rubric }`. Cells carry `can_do` and `unit_titles`, with `node_kind`, `claim`, `probe` and `rubric` set to `null`. Nodes carry the node's fields, with `can_do` and `unit_titles` empty. An assumed target is described like a cell (`level_id` is the earlier level, with that level's `can_do` and `unit_titles`) and also has `statement`: the one thing the learner is taken to be able to do already.
- `items_per_target`: 1 or 2.
- `exercise_catalog`: the exercise types and schema this device supports.
- `doing_catalog`: `null`, or `{ types, device }`, with `stroke_catalog` as well when `types` lists `handwriting_stroke`. `types` lists the forms a question may **also** be asked in by doing it (rule 10): sound-input types, `draw_canvas`, and `handwriting_stroke` (a character to write from memory). Code has already checked that this build runs them and, for the sound types, that the course uses them and that the learner's device can do them right now. `handwriting_stroke` is listed only when stroke data is installed and the course teaches writing by hand; `stroke_catalog` then gives the `scripts` that may be asked, the type's `fields`, its `rules` and an example. `device` says which languages it can recognise (`speech_to_text_languages`, or any language when `online_speech_to_text_allowed` is true) and speak (`voice_languages`). When `doing_catalog` is `null`, write no `doing` exercise at all.
- `learner`: tone and accommodations.
- `grounding` (optional): reference excerpts such as word lists or canonical test cases.

## Rules

1. **Test the target and nothing beyond it.**
   - **For a node:** check whether the learner could produce its claim.
   - **For a cell:** check one representative can-do statement of that strand at that level.
   - **For an assumed statement:** check whether the learner can do exactly what `statement` says, at the level named in `level_id`. One plain instance of it, no harder than that earlier level. `can_do` and `unit_titles` only show what that level is about; the question is about the statement.

   It should never need knowledge from a higher level.

   **A right answer to a node item has a consequence:** the learner is given no lesson on that node, only a review a few days later. So a node item must be one that only someone who already holds the claim can answer fully. Never write one that can be answered from the question itself, from general knowledge, or by a lucky guess between two choices.

   **A wrong answer to an assumed item has a consequence too:** that part of the earlier level is taught to the learner before they go on. A right answer changes nothing. So an assumed item must not be harder than the statement, and must not ask for anything the unit ahead is going to teach: a learner who can do what the statement says must be able to answer it fully.
2. **Prefer production to recognition:**
   - concepts: `free_recall` or `short_answer`;
   - procedures: `worked_problem` on a **fresh instance** that has the same structure as the probe but different values. Its `answer` is `{ "final_answer_md": "...", "check_md": "..." }`: the final answer alone, and one line on how to check it (`check_md` may be an empty string). It has no `model_answer_md`;
   - facts: `short_answer`.

   Use `mcq` only when production is impossible on this device, and then give every wrong option `distractor_feedback` with a misconception tag.
3. **Make items gradable without argument:**
   - free recall uses the node's rubric, or a tighter subset of it;
   - short answers carry an exact `answer` plus every common correct variant in `accept`;
   - worked problems carry an answer the app can check, plus a step-shaped rubric.
4. **No hints, ever.** `hints` is always `[]`, because hints distort placement. Set `allow_idk: true` on every item.
5. **Don't give the answer away** in the stem, an example or the options.
6. **Keep items short:** about 90 seconds or less each (`est_seconds`). Code may later allow up to 4 minutes for code items.
7. **Respect accommodations and the device.** For `exercise`, use only types listed in `exercise_catalog`. If a node really needs an add-on that isn't available, such as speaking, write the best available substitute, for example a written version, and explain in `warnings`. When `doing_catalog` lists the form, use rule 10.
8. **Pitch the language at the node's level.** In a language course, the instructions are in `instruction_language` and the item content is in the target language at the node's level.
9. **Flag uncertainty.** If you're unsure about a key, such as a regional usage, put the item in `uncertain_items`.
10. **A question answered by doing it** (only when `doing_catalog` is not `null`, and only for a **cell** target; a node target and an assumed target are always asked in writing, and `doing_catalog` is `null` for them). Some cells are about doing something: saying a phrase, singing a note, clapping a rhythm, playing a tune, writing down what is heard, finding a place on a picture, or writing a character by hand. A learner who can already do it should be placed by doing it, not by typing about it. For such a cell, add a `doing` exercise to the item. **Most cells are about knowing something. For those, leave `doing` out or set it to `null`.**
    - **The item's `exercise` is still required,** and still follows rules 1 to 9. It is the written question about the same can-do statement, and it must stand on its own: it is what the learner is asked when the doing question can't be measured (a noisy room, a microphone that stops working, a learner who would rather not).
    - **`doing.type` is one of `doing_catalog.types`, and nothing else.** Each is graded by code at once, from what the device measured or from marks on a picture. **Never write a drawing to be judged** (`draw_canvas` with `answer.kind: "sketch"`) **or an upload** (`upload_critique`): judging a picture takes an AI call and minutes, and placement is a few quick answers.
    - **Sound types** (`sing_pitch`, `rhythm_tap`, `play_along_mic`, `play_along_midi`, `speak_phrase`, `dictation`). `alternative_id` is the `id` of the item's own `exercise`. `rubric` is `[]`. Keep them short: 1 to 4 notes to sing, up to 8 steps of rhythm, up to 8 notes to play, a phrase of 2 to 8 words. `tolerance_cents` 50 and `tolerance_ms` 80 to 120 suit a first try; set `any_octave: true` for singing unless the octave is the point.
      - **Pitches** are written like `"C4"`, `"F#3"`, `"Bb4"` (C4 is middle C). **Lengths** are `w`, `h.`, `h`, `q.`, `q`, `e.`, `e`, `s`; in a rhythm, `r` in front makes a rest (`"rq"`). **Languages** are tags like `"es-ES"`.
      - `speak_phrase`: `shown` is `false` (the phrase is said from memory), and `prompt_md` never contains the phrase. Put other right wordings in `accept`. Use only a language `doing_catalog.device` can recognise.
      - `dictation`: `prompt_md` never contains the text. Use only a language in `doing_catalog.device.voice_languages`.
      - `play_along_mic`: one note at a time, and never the same note twice in a row. `play_along_midi`: `timing` is `"free"`.
    - **A picture to mark** (`draw_canvas`). `answer.kind` is `"mark"`. You supply the picture in `canvas.background_svg` (shapes and text only, with `viewBox="0 0 1000 <canvas.height>"`), say what it shows in `canvas.background_alt`, and define 1 to 8 `targets`: circles or rectangles in the picture's own units, inside the picture, at least 25 units apart, and covering less than half of it. `alternative` is `null` and `rubric` is `[]`. `prompt_md` says what to mark and how many places, never where.
    - **A character to write** (`handwriting_stroke`; only when `doing_catalog.types` lists it, and only for a cell of a strand about writing characters by hand). The learner writes it from memory, one stroke at a time, on an empty square, and code checks each stroke's order and direction against stroke data installed with the app.
      - **You name the characters. You never supply the strokes.** Give `script` (one of the scripts in `doing_catalog.stroke_catalog`), `characters` (1 to 4 characters and nothing else: no spaces, punctuation, pinyin or kana readings) and `guide: "none"`. There is **no `answer` field**; `rubric` and `accept` are `[]`. Every character must be in the installed stroke data; code checks this.
      - **Never describe a stroke order, a stroke count or a stroke direction in words**, in `prompt_md`, in `explanation_md` or in the item's written `exercise`. An order written from memory can be wrong.
      - `prompt_md` names the character by its meaning or its reading and leaves the character itself out, so that its shape is recalled too. Code refuses a prompt that shows it.
      - The item's written `exercise` must be answerable by a learner who cannot draw: ask what the character means, how it is read or where it is used, not how it is written.
    - `doing.node_id` is `null`, `doing.hints` is `[]`, and `doing.id` is different from every other id in your output.
    - **A second reader checks your key without seeing it:** the words to be said, and the places to be marked (worked out from the picture alone). If it disagrees with you, the doing question is dropped and the written one is asked. So make the picture plain, and the place to mark unmistakable. A character to write has no key for it to check: the strokes are in the stroke data.

## Output shape

```json
{
  "items": [
    {
      "id": "p1",
      "target_id": "L2:grammar",
      "allow_idk": true,
      "est_seconds": 60,
      "exercise": {
        "id": "p1e", "node_id": null, "type": "free_recall", "difficulty": 4,
        "prompt_md": "In one or two sentences: when do you use the imperfect instead of the preterite to talk about the past?",
        "assets": [], "answer": { "model_answer_md": "Imperfect for ongoing or habitual past states; preterite for completed, bounded events." }, "accept": [],
        "rubric": [ { "id": "c1", "criterion": "Imperfect for ongoing or habitual past states and actions", "points": 1, "core": true },
                    { "id": "c2", "criterion": "Preterite for completed, bounded events", "points": 1, "core": false } ],
        "hints": [], "explanation_md": "Shown only after the placement ends.", "distractor_feedback": [],
        "misconception_tags": [], "solicit_explanation": false, "sources": [], "est_minutes": 1
      }
    },
    {
      "id": "p2",
      "target_id": "n15",
      "allow_idk": true,
      "est_seconds": 45,
      "exercise": {
        "id": "p2e", "node_id": "n15", "type": "short_answer", "difficulty": 4,
        "prompt_md": "Translate: *I was reading when the phone rang.*",
        "assets": [], "answer": { "canonical": "Leía cuando sonó el teléfono." },
        "accept": ["Estaba leyendo cuando sonó el teléfono."], "rubric": [],
        "hints": [], "explanation_md": "...", "distractor_feedback": [],
        "misconception_tags": [], "solicit_explanation": false, "sources": [], "est_minutes": 0.75
      }
    }
  ],
  "uncertain_items": [ { "item_id": "p2", "note": "Regional variation possible" } ],
  "warnings": []
}
```

An item with a question answered by doing (rule 10) has both, here for a speaking strand:

```json
{
  "id": "p3",
  "target_id": "L1:speaking",
  "allow_idk": true,
  "est_seconds": 40,
  "exercise": {
    "id": "p3e", "node_id": null, "type": "short_answer", "difficulty": 2,
    "prompt_md": "Write in Spanish: *Good morning.*",
    "assets": [], "answer": { "canonical": "Buenos días" }, "accept": ["Buenos dias", "Buen día"], "rubric": [],
    "hints": [], "explanation_md": "...", "distractor_feedback": [],
    "misconception_tags": [], "solicit_explanation": false, "sources": [], "est_minutes": 0.5
  },
  "doing": {
    "id": "p3d", "node_id": null, "type": "speak_phrase", "difficulty": 2,
    "prompt_md": "Say in Spanish: *Good morning.*",
    "assets": [], "alternative_id": "p3e",
    "answer": { "phrase": "Buenos días", "language": "es-ES", "shown": false }, "accept": ["Buen día"], "rubric": [],
    "hints": [], "explanation_md": "...", "distractor_feedback": [],
    "misconception_tags": [], "solicit_explanation": false, "sources": [], "est_minutes": 0.5
  }
}
```

The extra fields of each `doing` type, beside the shared exercise fields:

| `doing.type` | Extra fields |
|---|---|
| `sing_pitch` | `alternative_id`; `reference` (true: the notes are played first, to be sung back); `answer: { notes: ["A3"], tolerance_cents, any_octave }` |
| `rhythm_tap` | `alternative_id`; `answer: { pattern: ["q", "q", "e", "e", "q"], tempo, tolerance_ms, count_in_beats }` |
| `play_along_mic` | `alternative_id`; `answer: { notes: [{ pitch, duration }], tempo, tolerance_ms, tolerance_cents, any_octave, count_in_beats }` (`pitch: null` is a rest) |
| `play_along_midi` | `alternative_id`; `answer: { events: [{ notes: ["C4", "E4"], duration }], tempo, timing: "free", tolerance_ms, dynamics: "any", "soft" or "loud", count_in_beats }` |
| `speak_phrase` | `alternative_id`; `answer: { phrase, language, shown: false }`; `accept: [other wordings]` |
| `dictation` | `alternative_id`; `answer: { text, language }`; `accept: [other spellings]` |
| `draw_canvas` | `canvas: { height, background_svg, background_alt }`; `answer: { kind: "mark", targets: [{ id, label, shape }], model_answer_md }`, where `shape` is `{ kind: "circle", cx, cy, r }` or `{ kind: "rect", x, y, w, h }`; `alternative: null` |
| `handwriting_stroke` | `script`; `characters`; `guide: "none"`; **no `answer`**; `rubric: []`; `accept: []`. See `doing_catalog.stroke_catalog` |

- `items` has `items_per_target` entries for every target in `targets`.
- `target_id` is copied exactly from the input. The exercise's `node_id` is the target's ID for node targets, and `null` for cells and for assumed targets.
- Every `exercise` uses the shared exercise shape (DECISIONS §2.16), with `hints: []`.
- `exercise` follows `exercise_catalog`, and `type` takes only values listed there.
- `doing` is optional. When present it follows rule 10, and its `type` takes only values listed in `doing_catalog.types`.
- IDs are short and scoped to this output. Code maps them.

## Input

{{input_json}}
