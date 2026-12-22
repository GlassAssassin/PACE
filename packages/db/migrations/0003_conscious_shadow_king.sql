CREATE TABLE `attempts` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`profile_id` text NOT NULL,
	`skill_id` text NOT NULL,
	`lesson_id` text,
	`content_version_id` text NOT NULL,
	`item_id` text NOT NULL,
	`node_key` text NOT NULL,
	`context` text NOT NULL,
	`response_json` text NOT NULL,
	`variant_json` text,
	`hints_used` integer DEFAULT 0 NOT NULL,
	`told` integer DEFAULT false NOT NULL,
	`time_ms` integer,
	`confidence` integer,
	`result_json` text,
	`submitted_at` integer NOT NULL,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `attempts_lesson` ON `attempts` (`lesson_id`);--> statement-breakpoint
CREATE INDEX `attempts_skill` ON `attempts` (`skill_id`);--> statement-breakpoint
CREATE TABLE `lesson_progress` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`lesson_id` text NOT NULL,
	`skill_id` text NOT NULL,
	`profile_id` text NOT NULL,
	`content_version_id` text NOT NULL,
	`seed` text NOT NULL,
	`step_index` integer DEFAULT 0 NOT NULL,
	`state_json` text NOT NULL,
	`completed_at` integer,
	FOREIGN KEY (`lesson_id`) REFERENCES `lessons`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `lesson_progress_lesson` ON `lesson_progress` (`lesson_id`);--> statement-breakpoint
CREATE INDEX `lesson_progress_skill` ON `lesson_progress` (`skill_id`);--> statement-breakpoint
CREATE TABLE `receipts` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`idempotency_key` text NOT NULL,
	`profile_id` text NOT NULL,
	`skill_id` text NOT NULL,
	`attempt_id` text NOT NULL,
	`node_key` text NOT NULL,
	`content_version_id` text NOT NULL,
	`item_id` text NOT NULL,
	`kind` text NOT NULL,
	`production` text NOT NULL,
	`confidence` integer,
	`grade` text NOT NULL,
	`model_grade` text NOT NULL,
	`rating` text,
	`score` real NOT NULL,
	`error_class` text,
	`criteria_json` text NOT NULL,
	`misconceptions_json` text NOT NULL,
	`rubric_notes` text NOT NULL,
	`probe_gap_json` text NOT NULL,
	`feedback_line` text NOT NULL,
	`ungradable_reason` text,
	`grader_identity` text NOT NULL,
	`flags_json` text NOT NULL,
	`hints_used` integer DEFAULT 0 NOT NULL,
	`told` integer DEFAULT false NOT NULL,
	`attempt_no` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `receipts_idem` ON `receipts` (`idempotency_key`);--> statement-breakpoint
CREATE INDEX `receipts_node` ON `receipts` (`skill_id`,`node_key`);--> statement-breakpoint
CREATE INDEX `receipts_attempt` ON `receipts` (`attempt_id`);