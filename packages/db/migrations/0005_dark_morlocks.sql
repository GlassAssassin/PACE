CREATE TABLE `placement_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`profile_id` text NOT NULL,
	`skill_id` text NOT NULL,
	`map_id` text NOT NULL,
	`status` text NOT NULL,
	`ratings_json` text NOT NULL,
	`guess` integer DEFAULT 0 NOT NULL,
	`content_version_id` text,
	`answers_json` text NOT NULL,
	`pending_json` text,
	`result_json` text,
	`summary_json` text,
	`ended_at` integer,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `placement_sessions_skill` ON `placement_sessions` (`skill_id`);