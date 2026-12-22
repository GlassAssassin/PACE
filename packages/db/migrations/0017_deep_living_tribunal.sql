CREATE TABLE `capstone_submissions` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`profile_id` text NOT NULL,
	`skill_id` text NOT NULL,
	`level_id` text NOT NULL,
	`exam_id` text NOT NULL,
	`brief_version_id` text NOT NULL,
	`submission_ref` text NOT NULL,
	`status` text NOT NULL,
	`receipt_ids_json` text NOT NULL,
	`score` real,
	`passed` integer,
	`error` text,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`level_id`) REFERENCES `levels`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `capstone_submissions_exam` ON `capstone_submissions` (`exam_id`);--> statement-breakpoint
CREATE INDEX `capstone_submissions_skill` ON `capstone_submissions` (`skill_id`);--> statement-breakpoint
CREATE TABLE `exam_attempts` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`profile_id` text NOT NULL,
	`skill_id` text NOT NULL,
	`level_id` text NOT NULL,
	`exam_id` text NOT NULL,
	`exam_version_id` text NOT NULL,
	`status` text NOT NULL,
	`answers_json` text NOT NULL,
	`policy_json` text NOT NULL,
	`component_scores_json` text,
	`result_json` text,
	`passed` integer,
	`submitted_at` integer,
	`graded_at` integer,
	`error` text,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`level_id`) REFERENCES `levels`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `exam_attempts_exam` ON `exam_attempts` (`exam_id`);--> statement-breakpoint
CREATE INDEX `exam_attempts_skill` ON `exam_attempts` (`skill_id`);--> statement-breakpoint
CREATE TABLE `exams` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`profile_id` text NOT NULL,
	`skill_id` text NOT NULL,
	`level_id` text NOT NULL,
	`mode` text NOT NULL,
	`status` text NOT NULL,
	`current_version_id` text,
	`failure` text,
	`run` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`level_id`) REFERENCES `levels`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `exams_level` ON `exams` (`level_id`,`mode`);--> statement-breakpoint
CREATE INDEX `exams_skill` ON `exams` (`skill_id`);