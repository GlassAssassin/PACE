CREATE TABLE `adaptations` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`profile_id` text NOT NULL,
	`field` text NOT NULL,
	`from_value` text NOT NULL,
	`to_value` text NOT NULL,
	`basis_json` text NOT NULL,
	`status` text NOT NULL,
	`decided_at` integer,
	`suppressed_until` integer,
	FOREIGN KEY (`profile_id`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `adaptations_profile` ON `adaptations` (`profile_id`,`created_at`);