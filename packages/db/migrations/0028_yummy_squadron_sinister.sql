CREATE TABLE `profile_probes` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`profile_id` text NOT NULL,
	`skill_id` text NOT NULL,
	`trait_id` text NOT NULL,
	`design_json` text NOT NULL,
	`status` text NOT NULL,
	`current_version_id` text,
	`failure` text,
	`seed` text NOT NULL,
	`step_index` integer DEFAULT 0 NOT NULL,
	`state_json` text,
	`started_at` integer,
	`completed_at` integer,
	`outcomes_json` text,
	`outcome_at` integer,
	FOREIGN KEY (`profile_id`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `profile_probes_profile` ON `profile_probes` (`profile_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `profile_checks` ADD `probe_id` text;