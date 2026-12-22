CREATE TABLE `tutor_notes` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`profile_id` text NOT NULL,
	`skill_id` text NOT NULL,
	`text` text NOT NULL,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `tutor_notes_profile` ON `tutor_notes` (`profile_id`);--> statement-breakpoint
CREATE TABLE `tutor_review_items` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`profile_id` text NOT NULL,
	`skill_id` text NOT NULL,
	`node_key` text NOT NULL,
	`lesson_id` text NOT NULL,
	`prompt_md` text NOT NULL,
	`rubric_json` text NOT NULL,
	`status` text NOT NULL,
	`reason` text,
	`card_id` text,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `tutor_review_items_profile` ON `tutor_review_items` (`profile_id`);--> statement-breakpoint
CREATE INDEX `tutor_review_items_skill` ON `tutor_review_items` (`skill_id`);--> statement-breakpoint
DROP INDEX `tutor_threads_lesson`;--> statement-breakpoint
ALTER TABLE `tutor_threads` ADD `review_key` text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `tutor_threads_place` ON `tutor_threads` (`lesson_id`,`review_key`);