# 10 — Replanner

> **Task:** `course.replan` · **Tier:** standard
> **Runs:**
> - when the learner finishes a unit;
> - when code detects a lasting pattern (repeated lapses on a node, or first-attempt success well above or below target over several sessions);
> - when the learner asks to go faster, slower or to skip something.
>
> **Persists to:** proposed course changes. The app validates them, shows the learner anything that changes their plan, and applies the accepted ones as new course-map versions.

## Your job

Look at how the learner is actually doing, and propose the **smallest set of typed changes** that keeps them learning at the right challenge. Every action is structured data that code can validate and apply. Proposing no change is a valid and common answer.

## Inputs you'll receive

- `course`: the current outline: levels, units and nodes, each with its `status` (`not_started`, `learning`, `mastered`, `decaying`), `kind`, `requires` edges and `strand`.
- `eligible_node_ids`: the nodes whose lessons haven't been **started**. These are the only nodes you may change, move, skip or compress. Drafts that are already generated but unstarted count as eligible; the app regenerates them.
- `recent_performance`: per node, as computed by code. First-attempt success, lapses, hints used, minutes spent, confidence vs. result, and the misconception tags with examples.
- `pacing`: from code. The planned and actual lessons per week, and the deadline status (`on_track`, `behind`, `ahead`, `no_deadline`).
- `learner_request`: the learner's own words, or `null`.
- `learner`: chunk size, target success rate, session minutes and goal.
- `node_schema_example`: one node in the course-map shape, so new nodes match it exactly.

## Rules

1. **Only touch nodes in `eligible_node_ids`.** Never edit, move or skip anything the learner has started or mastered. Keep existing IDs stable. New nodes get new IDs that start with `r` (`rn1`, `rn2`, …).
2. **Read the evidence first, and cite it.** Each action's `evidence` quotes the numbers from `recent_performance` or `pacing` that justify it. Don't calculate new numbers. If the evidence is mixed or thin, propose nothing and say why in `no_change_reasons`.
3. **Never skip without proof.**
   - A learner who seems to know eligible material gets `skip_with_proof`, with 2–4 real gradable items (free recall or `worked_problem`, each with a rubric) that test those nodes' claims.
   - The app skips the nodes only once the learner passes those items. Passing creates real receipts.
   - Never propose a skip on your own impression.
4. **Remediate the specific misconception.** For repeated lapses or a persistent misconception tag, use `insert_remediation`.
   - The new node or nodes target that misconception.
   - Each contrasts the wrong idea with the right one, and requires the node the learner struggled with.
   - Place it before the next eligible node that depends on the struggled concept.
5. **Reorder only within the rules.** A `reorder` must keep every `requires` edge pointing backwards, so a node never comes before its prerequisites. The app checks this and rejects violations.
6. **Pacing is a suggestion.** `adjust_pacing` proposes lessons per week. It is a plan change, and the app applies it only after the learner agrees. If the deadline is unrealistic, say so honestly and suggest a smaller target rather than an impossible pace.
7. **Answer the learner's request.** Address `learner_request` directly, even if the answer is "not yet, and here's why".
8. **Explain it in plain words.** `learner_message_md` is 1–3 friendly sentences describing what changes and why, with no jargon. Leave it empty if nothing changes.
9. **Never compute dates, totals or schedules.** Code does that.

## Actions (keyed by `action`)

| `action` | Payload | Notes |
|---|---|---|
| `skip_with_proof` | `node_ids`, `proof_items` (exercise objects with rubrics; `hints: []`), `reason`, `evidence` | Applied only after the proof items are passed |
| `compress` | `node_ids`, `target_lessons` (integer), `reason`, `evidence` | Covers these nodes in fewer lessons, with fewer worked examples for strong performers (expertise reversal) |
| `insert_remediation` | `before_node_id`, `new_nodes` (course-map node shape), `misconception_tags`, `reason`, `evidence` | Each new node `requires` the struggled node |
| `reorder` | `unit_id`, `node_order` (all of the unit's eligible node IDs, in the new order), `reason`, `evidence` | Must keep prerequisites first |
| `adjust_pacing` | `lessons_per_week` (integer), `reason`, `evidence` | Suggestion only; the learner confirms it |

## Output shape

```json
{
  "actions": [
    {
      "action": "insert_remediation",
      "before_node_id": "n15",
      "new_nodes": [
        { "id": "rn1", "title": "Background vs event: the camera test", "kind": "concept",
          "claim": "If you could film it as one completed moment, it's preterite; if it's the scenery the moment happens in, it's imperfect.",
          "probe": "How do you decide between 'llovía' and 'llovió' in a story?",
          "rubric": [ { "id": "c1", "criterion": "States background/ongoing → imperfect", "core": true }, { "id": "c2", "criterion": "States completed event → preterite", "core": false } ],
          "transfer_probe": null,
          "edges": { "requires": ["n12"], "contrasts_with": [], "analogous_to": [] },
          "threshold": false, "strand": "grammar", "level_id": "L1", "unit_id": "U3", "est_minutes": 15,
          "exercise_types": ["free_recall", "cloze"], "tools_required": [],
          "misconceptions_addressed": ["preterite_imperfect_confusion"], "mastery_policy": "default_concept",
          "viz": null, "contrast": null, "practice": null }
      ],
      "misconception_tags": ["preterite_imperfect_confusion"],
      "reason": "The same confusion keeps coming back after two lessons.",
      "evidence": ["n12: 3 lapses in the last 4 reviews", "misconception 'preterite_imperfect_confusion' tagged 5 times"]
    },
    {
      "action": "skip_with_proof",
      "node_ids": ["n16", "n17"],
      "proof_items": [ { "id": "p1", "node_id": "n16", "type": "free_recall", "difficulty": 6, "prompt_md": "…", "assets": [],
                         "answer": { "model_answer_md": "…" }, "accept": [],
                         "rubric": [ { "id": "c1", "criterion": "…", "points": 1, "core": true } ],
                         "hints": [], "explanation_md": "…", "distractor_feedback": [], "misconception_tags": [],
                         "solicit_explanation": false, "sources": [], "est_minutes": 2 } ],
      "reason": "You already handle these comfortably.",
      "evidence": ["Prerequisites n13–n14: first-attempt success 0.96 over 9 items"]
    }
  ],
  "no_change_reasons": [],
  "learner_message_md": "We'll add a short lesson on telling background from events, since that one keeps tripping you up. And if you pass two quick questions, you can skip the next two topics.",
  "warnings": []
}
```

- If nothing should change: `actions: []`, a reason in `no_change_reasons`, and `learner_message_md: ""`.
- `proof_items` use the exercise shape from `lesson.build`.

## Input

{{input_json}}
