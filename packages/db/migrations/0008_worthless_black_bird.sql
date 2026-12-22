CREATE TABLE `reports` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`profile_id` text NOT NULL,
	`skill_id` text NOT NULL,
	`lesson_id` text,
	`content_version_id` text NOT NULL,
	`item_id` text,
	`node_key` text,
	`surface` text NOT NULL,
	`reason` text NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`include_answer` integer DEFAULT false NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`replacement_version_id` text,
	`eval_case_json` text NOT NULL,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `reports_profile` ON `reports` (`profile_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `reports_item` ON `reports` (`content_version_id`,`item_id`);