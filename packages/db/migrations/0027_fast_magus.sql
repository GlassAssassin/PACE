CREATE TABLE `unit_checks` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`profile_id` text NOT NULL,
	`skill_id` text NOT NULL,
	`unit_id` text NOT NULL,
	`status` text NOT NULL,
	`targets_json` text NOT NULL,
	`answers_json` text NOT NULL,
	`pending_json` text,
	`result_json` text,
	`ended_at` integer,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`unit_id`) REFERENCES `units`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `unit_checks_unit` ON `unit_checks` (`unit_id`);--> statement-breakpoint
CREATE INDEX `unit_checks_skill` ON `unit_checks` (`skill_id`);