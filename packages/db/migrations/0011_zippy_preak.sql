CREATE TABLE `experiment_observations` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`experiment_id` text NOT NULL,
	`profile_id` text NOT NULL,
	`skill_id` text NOT NULL,
	`node_key` text NOT NULL,
	`stratum` text NOT NULL,
	`arm` text NOT NULL,
	`outcome` real,
	`outcome_at` integer,
	FOREIGN KEY (`experiment_id`) REFERENCES `experiments`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `experiment_observations_node` ON `experiment_observations` (`skill_id`,`node_key`);--> statement-breakpoint
CREATE INDEX `experiment_observations_experiment` ON `experiment_observations` (`experiment_id`);--> statement-breakpoint
CREATE TABLE `experiments` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`profile_id` text NOT NULL,
	`experiment` text NOT NULL,
	`seed` text NOT NULL,
	`status` text NOT NULL,
	`readout_json` text,
	`settled_at` integer,
	FOREIGN KEY (`profile_id`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `experiments_one` ON `experiments` (`profile_id`,`experiment`);