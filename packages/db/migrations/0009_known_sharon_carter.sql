CREATE TABLE `replans` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`profile_id` text NOT NULL,
	`skill_id` text NOT NULL,
	`trigger` text NOT NULL,
	`learner_request` text,
	`status` text NOT NULL,
	`proposal_json` text,
	`decisions_json` text NOT NULL,
	`error` text,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `replans_skill` ON `replans` (`skill_id`,`created_at`);