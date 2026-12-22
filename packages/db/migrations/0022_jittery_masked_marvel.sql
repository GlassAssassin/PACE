CREATE TABLE `fsrs_params` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`profile_id` text NOT NULL,
	`params_json` text NOT NULL,
	`tier` text NOT NULL,
	`n_usable` integer NOT NULL,
	`loss_before` real NOT NULL,
	`loss_after` real NOT NULL,
	`holdout_json` text NOT NULL,
	`status` text NOT NULL,
	FOREIGN KEY (`profile_id`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `fsrs_params_profile` ON `fsrs_params` (`profile_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `session_readings` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`profile_id` text NOT NULL,
	`sittings` integer NOT NULL,
	`readout_json` text NOT NULL,
	FOREIGN KEY (`profile_id`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `session_readings_look` ON `session_readings` (`profile_id`,`sittings`);