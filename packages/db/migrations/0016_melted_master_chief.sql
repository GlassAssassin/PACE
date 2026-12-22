CREATE TABLE `profile_checks` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`profile_id` text NOT NULL,
	`trait_id` text NOT NULL,
	`outcome` text NOT NULL,
	`session_id` text,
	FOREIGN KEY (`profile_id`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `profile_checks_profile` ON `profile_checks` (`profile_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `review_sessions` ADD `purpose` text;