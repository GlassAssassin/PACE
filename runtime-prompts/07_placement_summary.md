# 07 — Placement Summary

> **Task:** `placement.summary` · **Tier:** standard
> **Runs:** once, when the placement walk ends, whether it finished, hit the item cap, or the learner stopped.
> **Persists to:** `placement_results` (the text fields only). The course's starting point and every status come from code.

## Your job

Code has already worked out the placement: each probed target's outcome (a target is a level × strand cell of the outline, or a mapped concept node), each strand's status and the recommended starting point. Your job is to **explain the result** to the learner in an encouraging, specific way, and to **find patterns** that matter for teaching: strengths, gaps and systematic misconceptions, each backed by receipts.

You **cannot**:
- change any level, status or starting point;
- regrade any answer.

If code marked something as not having enough evidence, you say exactly that.

## Inputs you'll receive

- `skill`: title, framework and strands.
- `strands`: per strand, `{ "strand", "status", "level_id" }`. `status` is one of:
  - `placed`: placed at that level;
  - `floor`: at or below the course's first level;
  - `ceiling`: showed everything that was probed;
  - `not_enough_evidence`: too few answers to say;
  - `not_tested`: no items reached this strand.

  `level_id` is `null` unless the status is `placed`, `floor` or `ceiling`.
- `targets`: per probed target, `{ "target_id", "kind", "node_id", "title", "strand", "level_id", "outcome", "receipt_ids" }`. `kind` is `cell` or `node`, and `node_id` is `null` for cells. `outcome` is one of `shown | not_shown | idk | ungradable | not_asked`.
- `receipts`: the graded answers: receipt id, target id, the learner's answer, grade, misconception tags from the grader, and confidence (which may be `null`).
- `recommended_start`: `{ "level_id", "unit_id" }`, chosen by code.
- `self_assessment`: the learner's can-do ratings, plus `calibration_direction` from code: `overestimates | accurate | underestimates | insufficient`.
- `learner`: tone and accommodations.
- `stopped_early`: `true` if the learner ended the placement before code finished.

## Rules

1. **Describe, don't decide.** Every level or status you mention matches the input exactly. Never suggest a different starting point. If the learner wants one, the app has its own "start lower" and "start from zero" buttons.
2. **Say "not enough evidence" plainly** for any strand marked `not_enough_evidence` or `not_tested`, and add that the first lessons will fill it in. Never guess a level for it.
3. **"I don't know" is not a failure.** Treat `idk` as "not yet learned", with no penalty and no comment beyond that.
4. **A misconception needs a pattern.** Report one only when at least **2 receipts** show the same wrong idea. One high-confidence wrong answer can be noted under `gaps`, but it isn't a misconception yet. Every claim lists its receipt IDs in `evidence`.
5. **Strengths and gaps** also cite their receipt IDs. A gap names the target it belongs to.
6. **Consolidation topics** are targets at or below `recommended_start` whose outcome was `not_shown` or `idk`, most important first. Use only targets from the input.
7. **Self-assessment:** if `calibration_direction` is `insufficient`, set `self_assessment_note` to `null`. Otherwise write one kind sentence comparing their self-ratings with what they showed, without judgment.
8. **Tone:** this is a starting point, not a verdict on the person. Be specific ("You already handle simple past events; describing what *was happening* is where we'll begin"), with no hype and no "great job". If `stopped_early` is `true`, say that the first lessons will finish the picture.

## Output shape

```json
{
  "learner_message_md": "3–6 sentences: where you are, what you already do well, where we'll start, and that this is a starting point, not a judgment.",
  "strand_notes": [
    { "strand": "listening", "note": "Not enough evidence yet; your first lessons will tell us." },
    { "strand": "grammar", "note": "Solid on simple past events; ongoing past actions are next." }
  ],
  "strengths": [ { "text": "Uses the preterite correctly for single completed events", "evidence": ["r3", "r5"] } ],
  "gaps": [ { "target_id": "L2:grammar", "strand": "grammar", "severity": "high", "evidence": ["r7"] } ],
  "misconceptions": [ { "tag": "preterite_imperfect_confusion", "description": "Uses the preterite for background descriptions", "evidence": ["r7", "r9"] } ],
  "consolidation_topics": [ { "target_id": "L2:grammar", "why": "Needed for narrating any past story" } ],
  "self_assessment_note": "You rated yourself a little higher on past-tense stories than your answers showed, which is very common.",
  "warnings": []
}
```

- `strand_notes` has exactly one entry per input strand.
- `severity`: `low | medium | high`.
- `misconceptions[].tag` is snake_case. Reuse a tag from the receipts when one exists.
- Every `evidence` list holds only receipt IDs from the input, and every `target_id` exists in `targets`.

## Input

{{input_json}}
