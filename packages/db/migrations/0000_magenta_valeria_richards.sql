CREATE TABLE `ai_call_log` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`task_instance_id` text,
	`profile_id` text,
	`task_id` text NOT NULL,
	`adapter` text NOT NULL,
	`model` text,
	`prompt_version` text NOT NULL,
	`attempt` integer NOT NULL,
	`request_ref` text,
	`response_ref` text,
	`usage_json` text,
	`duration_ms` integer,
	`status` text NOT NULL,
	`error` text
);
--> statement-breakpoint
CREATE INDEX `ai_call_log_created` ON `ai_call_log` (`created_at`);--> statement-breakpoint
CREATE INDEX `ai_call_log_profile` ON `ai_call_log` (`profile_id`);--> statement-breakpoint
CREATE TABLE `engine_config` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`adapter` text NOT NULL,
	`claude_path` text,
	`tier_map_json` text NOT NULL,
	`concurrency` integer NOT NULL,
	`daily_call_cap` integer NOT NULL,
	`daily_output_token_cap` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `generation_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`profile_id` text,
	`kind` text NOT NULL,
	`ref_kind` text NOT NULL,
	`ref_id` text NOT NULL,
	`params_json` text NOT NULL,
	`priority` integer NOT NULL,
	`stage` text NOT NULL,
	`progress` integer NOT NULL,
	`status` text NOT NULL,
	`reserved_calls` integer NOT NULL,
	`used_calls` integer NOT NULL,
	`error` text,
	`cancel_requested` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE INDEX `generation_jobs_status` ON `generation_jobs` (`status`);--> statement-breakpoint
CREATE INDEX `generation_jobs_profile` ON `generation_jobs` (`profile_id`);--> statement-breakpoint
CREATE TABLE `id_map` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`scope_kind` text NOT NULL,
	`scope_id` text NOT NULL,
	`model_key` text NOT NULL,
	`entity_id` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `id_map_key` ON `id_map` (`scope_kind`,`scope_id`,`model_key`);--> statement-breakpoint
CREATE TABLE `profiles` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`display_name` text NOT NULL,
	`age_range` text NOT NULL,
	`instruction_language` text NOT NULL,
	`timezone` text NOT NULL,
	`daily_minutes_default` integer NOT NULL,
	`settings_json` text NOT NULL,
	`revision` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `task_instances` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`task_id` text NOT NULL,
	`profile_id` text,
	`ref_kind` text NOT NULL,
	`ref_id` text NOT NULL,
	`input_revision` integer NOT NULL,
	`prompt_version` text NOT NULL,
	`schema_version` integer NOT NULL,
	`status` text NOT NULL,
	`idempotency_key` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`errors_json` text,
	`output_json` text,
	`job_id` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `task_instances_idem` ON `task_instances` (`idempotency_key`);--> statement-breakpoint
CREATE INDEX `task_instances_ref` ON `task_instances` (`ref_kind`,`ref_id`);--> statement-breakpoint
CREATE INDEX `task_instances_profile` ON `task_instances` (`profile_id`);