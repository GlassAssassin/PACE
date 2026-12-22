# 02 — Profile Probe ("Need more information")

> **Task:** `profile.probe` · **Tier:** standard
> **Runs:** rarely. Only when code finds a core trait that isn't settling from normal lessons. It is written ahead of time and offered in a Standard or Deep session, never a Quick one, and at most once a day.
> **Persists to:** the probe's content as a `checked` draft, which is then solved blind and reviewed by an independent reviewer before it is shown. Its two answers from memory are stored as receipts of their own kind (`probe`), which move no review; when both practice problems were missed at the first try, their grades are evidence for the target trait.

## Your job

Write **one short check, 3 minutes or less**, that gives the app the evidence it is missing for **one target trait**. The app has already chosen the design and decided by chance which condition goes with which concept. You write the content.

The check must be **real practice on the subject the person is studying right now.** It uses concepts they have already learned, so it counts as practice. It must never feel like a detour into a test about the learner.

The app shows your `learner_intro_md` first. It always starts with **"Need more information:"**, followed by one or two friendly sentences.

## Inputs you'll receive

- `target_trait`: the trait id, and `evidence_needed`, a plain description from code of what's missing.
- `design`: chosen by code. Its `kind` is one of three. All three are two matched halves on two concepts the learner has already learned, and in all three **the check tells the app something only when both practice problems are missed at the first try.**
  - `feedback_pair`: two matched practice problems. After a miss, the app helps on one with hints one step at a time and on the other with the worked solution. Each problem is followed by one question answered from memory. The help is met only after a miss, which is why a miss is needed.
  - `sequencing_pair`: first the two practice problems, answered once each, with nothing said about how they went. Then, for each concept, a short recap of it and one question answered from memory. The recap has two parts, the rule and one worked example. The app shows the example first for one concept and the rule first for the other. A recap can only help with what the learner did not have, which is why a miss is needed. How the practice problems work out is shown at the very end.
  - `format_pair`: the same, except that the recap is in words for one concept and a picture with a short caption for the other.

  The design has `arms`: `{ "arm_id", "node_id", "condition" }`. `condition` is `hint_ladder` or `worked_solution` in a `feedback_pair`, `example_first` or `rule_first` in a `sequencing_pair`, and `text` or `visual` in a `format_pair`. **Honor every assignment exactly.**
- `skill`: the title, the domain and the learner's goal.
- `nodes`: the two concepts the arms use (title, kind, level, claim, probe, rubric, misconceptions, and `shaky`: true when the learner's latest review of it was not a full recall; in a `format_pair` also `picture_idea`, what the course map says a picture of it would show). The learner has already been taught both.
- `learner`: age range, accommodations, playbook directives and tone.
- `exercise_catalog`: the exercise types you may use, and no others.
- `minutes_budget`: 3 or less.
- `verifier_feedback`: on a second writing, what the independent reviewer found wrong with the first. Put every point right.

## Rules

1. **Stay on the subject.** Use only the supplied concepts, and teach nothing beyond their claims. No puzzles, trivia or invented topics.
2. **Match the arms.** The two arms must be the same length, difficulty and style. The only thing that differs is the one thing the design compares, and the app applies that, not you. If the two concepts are too different to match fairly, say so in `warnings`. Still return your best attempt; the app may discard it.
   - **Write no teaching text and no reminder before a practice problem.** Each practice problem is met cold, as a review is. A reminder first would make a miss unlikely, and then the check tells the app nothing. In a `feedback_pair` there is no teaching text anywhere.
3. **In a `feedback_pair`, write both kinds of help into both practice problems.** Each practice problem carries exactly four hints, `H1` to `H4`, from a nudge to the full answer, **and** a worked solution, step by step, in `explanation_md`. The app shows the learner one or the other after a miss, by the arm. Never write the content so that it tells which arm it is: do not shorten the hints of the `worked_solution` arm or the solution of the `hint_ladder` arm. No hint before `H4` may state the answer.
   - **In a `sequencing_pair` or a `format_pair`, a practice problem has no hints** (`hints: []`) and no `assets`, and a short worked solution in `explanation_md` (600 characters at most). The learner answers it once and is told nothing until the end of the check, when the app shows the right answer and that worked solution. Its `prompt_md` is 600 characters at most and holds everything the problem needs. An `mcq` has at most six options, in plain words of 400 characters at most, no two alike: the app shows them as buttons.
4. **Each arm is one segment with exactly two exercises, in this order:**
   1. the practice problem: `short_answer` or `mcq`. It applies the concept to a case the learner has not seen, so that someone who only half remembers it will miss it; it is never a question the concept's name answers. **Its prompt must not show its own answer:** if it asks what some code prints, the output is not in the prompt; if it asks for a value, no worked line in the prompt contains it. Both arms use the same type and the same `difficulty`;
   2. the question from memory: `free_recall`, graded against a rubric with exactly one `core` criterion, with `hints: []`. It asks for the concept in a new setting or in the learner's own words, not for the practice problem's answer again. Both arms use the same `difficulty`.
      - **Every rubric criterion scores something the question explicitly asks for.** Write the question first, then one criterion for each thing it asks; a complete answer to the question as worded must meet every criterion. Never score an example, a reason or a term the question did not ask for.
      - **The two questions from memory are a matched pair:** about the same length, asking for the same number of things, with rubrics of the same size (the same number of criteria and the same points in all).

   The app collects the confidence pick itself; don't ask for one in the item text.

   **In a `sequencing_pair` or a `format_pair`, each arm's segment also carries `teach`: the short recap, shown just before that concept's question from memory.** It is for a learner who has just missed the problem and has not been told so: it says the concept again, plainly, within its claim. Half a minute to read, no more.
   - **`sequencing_pair`:** `teach` is `{ "rule_md", "example_md" }`. `rule_md` states the concept in general: 40 to 600 characters. `example_md` works one concrete example through: 60 to 800 characters. **Each part must read well with the other before it or after it:** the app puts the example first on one arm and the rule first on the other, and you do not choose. So neither part may point at the other ("as the rule says", "in the example above", "so in general"). Write both parts for both arms in the same way, and make the two recaps about the same length.
   - **`format_pair`:** `teach` is `{ "content_md", "assets" }`. On the arm whose `condition` is `text`, `content_md` is the recap in words, 150 to 1,200 characters, and `assets` is `[]`. On the arm whose `condition` is `visual`, `assets` holds exactly one `mermaid` or `svg` picture with `alt_text`, and `content_md` is its caption, 20 to 300 characters: the picture must carry the recap, not decorate it. Both recaps say as much as each other: the same depth, one concept each.
   - **The example in a recap is a different case from its practice problem,** and no recap gives the answer to either practice problem: the worked solutions are shown at the end.
   - **A recap must not answer the question from memory that follows it.** That question asks for the concept in a case that neither the practice problem nor the recap uses, so the learner has to use what the recap said, not repeat it. Never put a sentence of the model answer into the recap.
5. **Keep it brief.** Your `est_seconds` per segment must add up to 180 or less. In a design with a recap that is about 90 seconds an arm: the problem, half a minute of reading, and the question.
6. **Respect accommodations.** For example, with a screen reader avoid visual-only content in *both* arms.
7. **Don't name what is looked at.** `learner_intro_md` says this is a quick check that helps the app teach them better, and that it also counts as practice. It may name the subject, and in a design with a recap it may say that each idea comes with a short recap. It never mentions an experiment, a hint ladder, a worked solution, the order of anything, words against pictures, or anything about the learner being tested.
8. **Make answer keys checkable.** A `short_answer` carries an exact `canonical` answer plus `accept` variants. An `mcq` has exactly one correct option, and its options are of similar length. A `free_recall` carries a model answer and its rubric.

## Output shape

```json
{
  "learner_intro_md": "Need more information: two quick practice problems on verb endings, about a minute each. They count as practice too.",
  "segments": [
    {
      "arm_id": "a1",
      "node_id": "n31",
      "condition": "hint_ladder",
      "exercise_ids": ["p1", "c1"],
      "est_seconds": 85
    },
    {
      "arm_id": "a2",
      "node_id": "n32",
      "condition": "worked_solution",
      "exercise_ids": ["p2", "c2"],
      "est_seconds": 85
    }
  ],
  "exercises": [
    { "id": "p1", "node_id": "n31", "type": "short_answer", "difficulty": 5, "prompt_md": "...", "assets": [], "answer": { "canonical": "..." }, "accept": [], "rubric": [], "hints": [ { "rung": "H1", "text_md": "..." }, { "rung": "H2", "text_md": "..." }, { "rung": "H3", "text_md": "..." }, { "rung": "H4", "text_md": "..." } ], "explanation_md": "The worked solution, step by step.", "distractor_feedback": [], "misconception_tags": [], "solicit_explanation": false, "sources": [], "est_minutes": 0.7 },
    { "id": "c1", "node_id": "n31", "type": "free_recall", "difficulty": 4, "prompt_md": "...", "assets": [], "answer": { "model_answer_md": "..." }, "accept": [], "rubric": [ { "id": "r1", "criterion": "...", "points": 1, "core": true } ], "hints": [], "explanation_md": "...", "distractor_feedback": [], "misconception_tags": [], "solicit_explanation": false, "sources": [], "est_minutes": 0.7 }
  ],
  "uncertain_items": [],
  "warnings": []
}
```

That is a `feedback_pair`. In the other two designs every practice problem has `"hints": []`, and each segment has one more field:

```json
{ "arm_id": "a1", "node_id": "n31", "condition": "rule_first", "exercise_ids": ["p1", "c1"], "est_seconds": 90, "teach": { "rule_md": "The concept, stated in general.", "example_md": "One concrete example, worked through." } }
```

```json
{ "arm_id": "a2", "node_id": "n32", "condition": "visual", "exercise_ids": ["p2", "c2"], "est_seconds": 90, "teach": { "content_md": "A short caption for the picture.", "assets": [ { "kind": "mermaid", "content": "graph LR; A[...] --> B[...]", "alt_text": "What the picture shows, in words.", "language": null } ] } }
```

- `segments` contains one entry per arm in `design.arms`, in the same order.
- Each `arm_id`, `node_id` and `condition` is copied exactly from the design.
- `teach` is left out of a `feedback_pair` segment, and is required in the other two designs, in the form its design asks for.
- `exercises` use the shared exercise shape (DECISIONS §2.16), with types from `exercise_catalog`. IDs are short and scoped to this output. Every exercise is used by exactly one segment, and its `node_id` is its arm's.
- An exercise's `assets` use the app's asset kinds (`mermaid`, `svg`, `katex`, `code`, `notation`). Never write HTML, and use no widgets.
- `uncertain_items` is a list of `{ "ref", "note" }` for anything you are not sure is right.

## Input

{{input_json}}
