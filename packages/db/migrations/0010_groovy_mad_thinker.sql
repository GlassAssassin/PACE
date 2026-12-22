CREATE TABLE `assessments` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`profile_id` text NOT NULL,
	`part` text NOT NULL,
	`status` text NOT NULL,
	`seed` text,
	`prng` text,
	`plan_json` text,
	`responses_json` text,
	`ended_at` integer,
	FOREIGN KEY (`profile_id`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `assessments_profile` ON `assessments` (`profile_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `learner_profiles` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`profile_id` text NOT NULL,
	`version` integer NOT NULL,
	`status` text NOT NULL,
	`intake_json` text NOT NULL,
	`metrics_json` text,
	`traits_json` text NOT NULL,
	`playbook_json` text NOT NULL,
	`summary_md` text,
	`error` text,
	FOREIGN KEY (`profile_id`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `learner_profiles_version` ON `learner_profiles` (`profile_id`,`version`);