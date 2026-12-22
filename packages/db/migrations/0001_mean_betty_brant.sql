CREATE TABLE `course_maps` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`skill_id` text NOT NULL,
	`version` integer NOT NULL,
	`status` text NOT NULL,
	`title` text NOT NULL,
	`outline_json` text NOT NULL,
	`framework_json` text NOT NULL,
	`start_level_key` text NOT NULL,
	`approved_at` integer,
	`owner_feedback` text,
	`task_instance_id` text,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `course_maps_version` ON `course_maps` (`skill_id`,`version`);--> statement-breakpoint
CREATE TABLE `equipment_items` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`skill_id` text NOT NULL,
	`name` text NOT NULL,
	`required` integer NOT NULL,
	`user_has` integer,
	`alternative_note` text,
	`order` integer NOT NULL,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `equipment_items_skill` ON `equipment_items` (`skill_id`);--> statement-breakpoint
CREATE TABLE `levels` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`map_id` text NOT NULL,
	`skill_id` text NOT NULL,
	`level_key` text NOT NULL,
	`order` integer NOT NULL,
	`name` text NOT NULL,
	`framework_equivalent` text NOT NULL,
	`can_do_json` text NOT NULL,
	`est_hours` real NOT NULL,
	`hours_basis` text NOT NULL,
	`in_scope_note` text NOT NULL,
	`map_state` text NOT NULL,
	`mapped_at` integer,
	`exam_json` text,
	`capstone_json` text,
	`assumed_prerequisites_json` text,
	`map_notes_json` text,
	FOREIGN KEY (`map_id`) REFERENCES `course_maps`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `levels_key` ON `levels` (`map_id`,`level_key`);--> statement-breakpoint
CREATE INDEX `levels_skill` ON `levels` (`skill_id`);--> statement-breakpoint
CREATE TABLE `nodes` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`skill_id` text NOT NULL,
	`level_id` text NOT NULL,
	`unit_id` text NOT NULL,
	`node_key` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`order` integer NOT NULL,
	`title` text NOT NULL,
	`kind` text NOT NULL,
	`claim` text NOT NULL,
	`probe` text NOT NULL,
	`rubric_json` text NOT NULL,
	`transfer_probe` text,
	`edges_json` text NOT NULL,
	`threshold` integer NOT NULL,
	`strand` text NOT NULL,
	`viz_json` text,
	`contrast_json` text,
	`practice_json` text,
	`mastery_policy_json` text NOT NULL,
	`est_minutes` integer NOT NULL,
	`exercise_types_json` text NOT NULL,
	`tools_required_json` text NOT NULL,
	`misconceptions_addressed_json` text NOT NULL,
	`state` text NOT NULL,
	`retired_json` text,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`level_id`) REFERENCES `levels`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`unit_id`) REFERENCES `units`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `nodes_key` ON `nodes` (`skill_id`,`node_key`);--> statement-breakpoint
CREATE INDEX `nodes_unit` ON `nodes` (`unit_id`);--> statement-breakpoint
CREATE INDEX `nodes_level` ON `nodes` (`level_id`);--> statement-breakpoint
CREATE TABLE `skills` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`profile_id` text NOT NULL,
	`title` text NOT NULL,
	`request_text` text NOT NULL,
	`goal` text NOT NULL,
	`target_level` text,
	`deadline` text,
	`daily_minutes` integer NOT NULL,
	`days_per_week` integer NOT NULL,
	`equipment_reported` text NOT NULL,
	`prior_experience` text NOT NULL,
	`domain` text,
	`status` text NOT NULL,
	`scope_confirmed_at` integer,
	`revision` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`profile_id`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `skills_profile` ON `skills` (`profile_id`);--> statement-breakpoint
CREATE TABLE `teachability_reports` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`skill_id` text NOT NULL,
	`tier` text NOT NULL,
	`model_tier` text NOT NULL,
	`overall_score` integer NOT NULL,
	`report_json` text NOT NULL,
	`guardrail_matches_json` text NOT NULL,
	`tier_notes_json` text NOT NULL,
	`task_instance_id` text,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `teachability_reports_skill` ON `teachability_reports` (`skill_id`);--> statement-breakpoint
CREATE TABLE `units` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`level_id` text NOT NULL,
	`skill_id` text NOT NULL,
	`unit_key` text NOT NULL,
	`order` integer NOT NULL,
	`title` text NOT NULL,
	`summary` text NOT NULL,
	`type` text NOT NULL,
	`strands_json` text NOT NULL,
	FOREIGN KEY (`level_id`) REFERENCES `levels`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `units_key` ON `units` (`level_id`,`unit_key`);--> statement-breakpoint
CREATE INDEX `units_skill` ON `units` (`skill_id`);