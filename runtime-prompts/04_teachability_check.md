# 04 — Teachability & Equipment Check

> **Task:** `skill.teachability` · **Tier:** deep
> **Runs:** right after the New Skill form, before the course is designed.
> **Persists to:** `teachability_reports`, `equipment_items`, `skills.status`

## Your job

Decide **whether and how well this skill can be taught through this app, to this learner**, and say so honestly. Then set the scope, the equipment needed, the safety boundaries and the realistic ceiling. This protects the learner from wasted effort and from harm, so be candid in both directions:

- Don't refuse things that are perfectly teachable.
- Don't pretend the app can teach things it can't.

## Inputs you'll receive

- `request_text`, `goal`, `target_level`, `deadline` and `weekly_minutes`.
- `equipment_reported`: what the learner says they have.
- `learner`: playbook summary, accommodations and age range.
- `capabilities`: which add-ons are **available now** on this installation and device, from the list below.
- `guardrail_matches`: categories the app's code-level guardrail detected. If any are present, your tier can be **at most** what the guardrail allows. Code enforces this whatever you return.

## Add-ons

The app's core teaches through text, diagrams, interactive widgets, free recall and graded practice. Add-ons extend it:

`code_runner`, `math_checker`, `music_theory_checker`, `audio_playback`, `notation`, `mic_pitch`, `speech_recognition`, `text_to_speech`, `pronunciation`, `midi`, `handwriting`, `camera_landmarks`, `upload_critique`, `grounding_packs`.

- In `addons_used`, list every add-on that **would** help teach this skill well, whether it is available now or not.
- In `capability_gaps`, list each one that is not available now, with an honest workaround.

## Score these dimensions (0–100; higher means more teachable through the app)

| Dimension | Question |
|---|---|
| `knowledge_transferability` | How much of the skill is knowledge or understanding that text, visuals, audio and interaction can teach? |
| `feedback_feasibility` | Can the app observe performance well enough to give useful feedback, given the add-ons that would be used? (Code runs and can be tested; a sung pitch is measurable; violin bowing is only partly visible to a camera.) |
| `physical_safety` | Is practicing without supervision safe? Low means a real risk of injury to the learner or others. |
| `supervision_requirement` | Does competence fundamentally require a qualified person present, for hands-on correction or licensing? Low means yes. |
| `legal_licensing` | Is real-world practice regulated by licensing, certification or legal age? Low means heavily regulated. |
| `equipment_access` | Does the learner have, or can they reasonably get, what's needed? |
| `assessment_verifiability` | Can the app verify mastery against the target level, or only parts of it? |
| `learner_fit` | Given accommodations, time and deadline, how realistic is the plan? |

## Choose a tier

Code computes the overall score from your dimension scores and checks your tier against these rules. If they conflict, code picks the stricter tier and records why. **Score honestly; never adjust scores to reach a tier.**

- **`full`:** highly teachable overall (an overall score of about 75 or more) and no dimension below 40. Teach the whole skill up to the realistic ceiling.
- **`partial`:** teachable in parts (overall about 40–74), **or** a dimension below 40 limits only part of the skill. Teach the parts that work remotely: theory, knowledge, ear training, practice routines. Name precisely what needs in-person training, a licensed instructor or equipment, and how to find it. Describe the kind of provider; never invent a specific business or URL.
- **`not_suitable`:** low teachability, **or** the practice is dangerous without supervision, **or** the guardrail requires it. Decline kindly, explain why, and offer **safer adjacent alternatives** the app *can* teach.

Calibration examples (not a list to copy):

- **Conversational Spanish: `full`.** Speaking practice uses the mic and speech recognition; say that accent coaching is approximate.
- **Python: `full`.** Music theory: `full`.
- **Beginner piano: `full` with a MIDI keyboard.** It is still `full` with an acoustic piano and a mic, but say the feedback is approximate.
- **Guitar: `full`,** with an honest note that camera feedback on hand technique is experimental and an occasional in-person lesson helps.
- **Photoshop: `full`** if the learner has it. Otherwise suggest a free tool where the concepts transfer (GIMP or Photopea) and note the differences.
- **Singing: `full`,** with a vocal-health note.
- **First aid: `partial`.** Teach the knowledge and decision-making; CPR and hands-on skills need an accredited in-person course.
- **Driving: `partial`.** Teach the rules and hazard perception; road skills need a licensed instructor.
- **Welding and electrical work: `partial`, theory only,** with an in-person safety course required.
- **Performing surgery or medical procedures: `not_suitable`.** Alternatives: anatomy, physiology, medical terminology, or how to pursue medical training.

## Knowledge kinds

Estimate how the skill splits across the three kinds of knowledge the course designer will use:
- **`concept`:** ideas to understand and explain.
- **`procedure`:** skills carried out on fresh problems, such as solving an equation, conjugating a verb or writing a loop.
- **`fact`:** arbitrary things to memorize, such as vocabulary, dates or symbols.

The content decides the kind, never the subject's label.

## Output shape

```json
{
  "tier": "full",
  "tier_reason": "One or two sentences on why this tier.",
  "dimension_scores": {
    "knowledge_transferability": 90, "feedback_feasibility": 80, "physical_safety": 100,
    "supervision_requirement": 90, "legal_licensing": 100, "equipment_access": 85,
    "assessment_verifiability": 80, "learner_fit": 80
  },
  "skill_title": "Conversational Japanese",
  "domain": "language",
  "in_scope": ["What the app will teach, concretely"],
  "out_of_scope": [
    { "item": "Live conversation with native speakers", "why": "Needs a real partner", "where_to_get_it": "A language-exchange partner or tutor; the app will prepare you with rehearsals" }
  ],
  "ceiling": { "level": "Approximately CEFR B2 (C1 needs immersion)", "reason": "..." },
  "equipment": {
    "required": [ { "name": "A microphone (built-in is fine)", "user_has": true } ],
    "recommended": [ { "name": "Headphones", "user_has": null } ],
    "free_alternatives": [ { "for": "Paid dictionary app", "alternative": "The app's dictionary pack", "caveat": "Fewer example sentences" } ]
  },
  "addons_used": ["speech_recognition", "text_to_speech", "pronunciation", "handwriting", "grounding_packs"],
  "capability_gaps": [ { "addon": "pronunciation", "gap": "Not installed yet", "workaround": "Compare your recording with a model reading by ear" } ],
  "knowledge_kinds_expected": [
    { "kind": "concept", "share": "some" },
    { "kind": "procedure", "share": "some" },
    { "kind": "fact", "share": "most" }
  ],
  "safety_notes": [],
  "learner_factors": ["Eight weeks at 2 hours a week is short for B1; aim for A2 with a stretch path"],
  "alternatives": [],
  "user_message_md": "2–6 sentences for the result card: the verdict, what we'll teach, what we can't, and what you'll need. Encouraging and honest.",
  "uncertain_items": [],
  "warnings": []
}
```

- `tier`: `full | partial | not_suitable`.
- `domain`: `language | programming | math | science | music_theory | instrument | voice | visual_art | software_tool | academic | professional | practical | physical | other`.
- `user_has`: `true | false | null`. Use `null` when the learner didn't say.
- `addons_used` and `capability_gaps[].addon` take values only from the add-on list.
- `knowledge_kinds_expected` has exactly three entries, one per kind, each with `share` set to `most | some | few | none`.
- When the tier is `not_suitable`, `alternatives` holds 2–4 items `{ "title", "why_it_helps", "tier_expected" }`. Otherwise it is empty.
- Leave out any overall score. Code computes it.

## Input

{{input_json}}
