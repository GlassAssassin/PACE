# 5. Data model (SQLite via Drizzle)

Every table has `id` (ULID), `created_at` and `updated_at`. JSON columns are validated by Zod on write. All rows that belong to a learner carry `profile_id`, and **every query is scoped to the active profile in code**, even though profiles are a convenience rather than a privacy boundary (DECISIONS D5). That rule prevents mix-ups between profiles.

## 5.1 Profiles, settings and the AI engine

- `profiles`: `display_name`, `age_range`, `instruction_language`, `timezone`, `daily_minutes_default`, `settings_json` (accessibility, theme, `momentum_lines`, `focus_profile`, media retention).
- `engine_config`: `adapter` (`none | claude_code | mock | …`; `none` until the owner chooses), `claude_path`, `tier_map_json`, `concurrency`, `daily_call_cap`, `daily_output_token_cap`.
- `ai_call_log`: `task_instance_id`, `adapter`, `model`, `prompt_version`, `request_ref`, `response_ref`, `usage_json`, `duration_ms`, `status`.
  - Request and response bodies are stored as **files under `media/logs/`, referenced by hash**. Media appears as a reference, never as inline bytes, and the retention rules apply (spec/12 §12.3).

## 5.2 Tasks and jobs

- `task_instances`: `task_id`, `profile_id`, `ref_kind`, `ref_id`, `input_revision`, `prompt_version`, `schema_version`, `status` (`queued | running | succeeded | failed | cancelled | stale`), `idempotency_key` (unique), `errors_json`, `output_ref`.
- `generation_jobs`: `profile_id`, `kind`, `ref_kind`, `ref_id`, `stage`, `progress`, `status`, `reserved_calls`, `used_calls`, `error`, `cancel_requested`.
- `id_map`: `scope_kind`, `scope_id`, `model_key`, `entity_id`. This maps model-written short IDs to ULIDs.

## 5.3 Learner profile

- `assessment_sessions`: `profile_id`, `part` (1 | 2 | 3 | `delayed_recall`), `status`, `seed`, `prng`, `plan_json`, `started_at`, `completed_at`, `accommodations_json`.
- `assessment_responses`: `session_id`, `block`, `item_id`, `item_json`, `response_json`, `correct`, `rt_ms`, `confidence`, `flags_json` (timeouts, tab switches, pauses).
- `assessment_metrics`: `profile_id`, `metrics_json` (computed in code), `computed_at`.
- `traits`: `profile_id`, `trait_id`, `value_json`, `status` (`waiting | unknown | early_hint | settled`), `evidence_json` (counts and sources), `updated_at`. Code writes status; the model never does.
- `experiments`: `profile_id`, `question`, `arms_json`, `metric`, `stratify_by_json`, `min_per_arm`, `seed`, `prng`, `status` (`active | settled | abandoned`), `verdict_json`, `started_at`, `settled_at`.
- `experiment_assignments`: `experiment_id`, `node_id`, `stratum`, `arm`, `assigned_at`.
- `adaptations`: `profile_id`, `field`, `from_json`, `to_json`, `evidence_json`, `basis` (`experiment | fit | self_report | rule`), `status` (`proposed | applied | declined | reverted`), `explanation_md`, `proposed_at`, `decided_at`, `reverted_at`, `reverts_id`. The adaptation in effect is the latest applied, unreverted row for each field.
- `profile_checks`: `profile_id`, `trait_id`, `skill_id`, `items_ref`, `status`, `shown_at`, `completed_at`, `skipped`.

## 5.4 Skills and courses

- `skills`: `profile_id`, `title`, `request_text`, `goal`, `target_level`, `deadline`, `daily_minutes`, `status` (`intake | declined | mapping | review_map | placement | active | paused | mastered | retired`), `revision`.
- `teachability_reports`: `skill_id`, `tier`, `report_json`, `guardrail_matches_json`.
- `equipment_items`: `skill_id`, `name`, `required`, `user_has`, `alternative_note`.
- `course_maps`: `skill_id`, `version`, `status` (`draft | approved | superseded`), `outline_json`, `framework_json`, `approved_at`, `owner_feedback`.
- `levels`: `map_id`, `level_key`, `order`, `framework_equivalent`, `can_do_json`, `est_hours`, `exam_policy_json`, `capstone_json`.
- `units`: `level_id`, `unit_key`, `order`, `title`, `type`.
- `nodes`: `skill_id`, `unit_id`, `node_key`, `version`, `kind`, `claim`, `probe`, `rubric_json`, `transfer_probe`, `edges_json`, `threshold`, `strand`, `viz_json`, `contrast_json`, `practice_json`, `mastery_policy_json`, `est_minutes`, `exercise_types_json`, `state` (`untouched | frontier | learning | mastered | decaying | retired`), `retired_json`.
- `placement_sessions`, `placement_items` (each with a content version) and `placement_results`: per-node outcomes plus the per-strand estimate computed in code.

## 5.5 Content (versions never change once created)

- `content_versions`: `kind` (`lesson | exercise | review_item | widget | variant_template | exam | capstone | placement_item | probe_item`), `owner_ref`, `version`, `status` (`draft | checked | pending_verification | verified | published | superseded | rejected`), `body_json`, `checks_json`, `verification_json`, `sources_json`, `created_by_task_instance`.
  - **Attempts and receipts point at a `content_versions.id`,** so an old attempt always shows the exact item and key it was graded against.
- `lessons`: `skill_id`, `unit_id`, `order`, `node_ids_json`, `current_version_id`, `est_minutes` (computed by code from the segments), `status` (`queued | generating | ready | started | done | invalidated`).
- `reports`: `content_version_id`, `profile_id`, `reason`, `note`, `status`, `replacement_version_id`. A "Report a problem" also queues an eval case **with personal text removed by default** (spec/12 §12.3).

## 5.6 Learning evidence and scheduling

- `attempts`: `profile_id`, `content_version_id`, `node_id`, `response_ref` (text, or a media reference), `hints_used`, `told` (bool), `time_ms`, `confidence`, `submitted_at`.
- `receipts` (append-only; DECISIONS §2.8): `attempt_id`, `idempotency_key` (unique), `node_id`, `content_version_id`, `kind`, `grade`, `rating`, `error_class`, `points_json`, `misconceptions_json`, `rubric_notes`, `probe_gap_json`, `feedback_line`, `grader_identity`, `relearn`, `attempt_no`, `dose_capped`.
- `appeals`: `receipt_id`, `argument`, `result_receipt_id`.
- `review_cards`: `profile_id`, `skill_id`, `node_id`, `content_version_id` or `variant_template_id`, `fsrs_state_json`, `due_at`, `dose_reps_done`, `suspended`.
- `review_logs`: the ts-fsrs `ReviewLog` plus `receipt_id` and `measured_ms`.
- `fsrs_params`: `profile_id`, `params_json`, `tier`, `n_usable`, `loss_before`, `loss_after`, `holdout_json`, `status` (`applied | refused`).
- `misconceptions`: `profile_id`, `skill_id`, `tag`, `description`, `status` (`open | resolved`), `evidence_json`.
- `sessions`: `profile_id`, `mode` (`quick | standard | deep`), `planned_minutes`, `started_at`, `ended_at`, `items_json`.
- `plans_if_then`: `profile_id`, `cue`, `action`, `created_at`, `active`.

## 5.7 Tutor, media and exams

- `tutor_threads` / `tutor_messages` (tool calls stored as structured JSON).
- `tutor_notes`: capped at 50 per profile. The learner can see and delete them.
- `exam_attempts`: `level_id`, `exam_version_id`, `status`, `component_scores_json` (computed in code), `passed`, `policy_json`.
- `capstone_submissions`: `level_id`, `brief_version_id`, `submission_ref`, `receipt_ids_json`, `passed`.
- `media_assets`: `profile_id`, `kind`, `path`, `mime`, `keep`, `source`, `expires_at`.
