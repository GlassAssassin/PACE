CREATE TABLE `level_gaps` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`profile_id` text NOT NULL,
	`skill_id` text NOT NULL,
	`assumed_id` text NOT NULL,
	`level_key` text NOT NULL,
	`below_level_key` text NOT NULL,
	`strand` text NOT NULL,
	`statement` text NOT NULL,
	`check_id` text NOT NULL,
	`unit_id` text NOT NULL,
	`status` text NOT NULL,
	`reason` text,
	`node_keys_json` text NOT NULL,
	`ended_at` integer,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`unit_id`) REFERENCES `units`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `level_gaps_statement` ON `level_gaps` (`skill_id`,`assumed_id`);--> statement-breakpoint
CREATE INDEX `level_gaps_unit` ON `level_gaps` (`unit_id`);--> statement-breakpoint
ALTER TABLE `levels` ADD `assumed_cover_json` text;--> statement-breakpoint
ALTER TABLE `unit_checks` ADD `assumed_json` text;