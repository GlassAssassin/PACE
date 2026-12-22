CREATE TABLE `review_cards` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`profile_id` text NOT NULL,
	`skill_id` text NOT NULL,
	`node_key` text NOT NULL,
	`content_version_id` text NOT NULL,
	`review_item_id` text NOT NULL,
	`source` text NOT NULL,
	`fsrs_json` text NOT NULL,
	`due_at` integer NOT NULL,
	`reviews_done` integer DEFAULT 0 NOT NULL,
	`suspended` integer DEFAULT false NOT NULL,
	`scheduler` text NOT NULL,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `review_cards_node` ON `review_cards` (`skill_id`,`node_key`);--> statement-breakpoint
CREATE INDEX `review_cards_due` ON `review_cards` (`profile_id`,`due_at`);--> statement-breakpoint
CREATE TABLE `review_logs` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`card_id` text NOT NULL,
	`skill_id` text NOT NULL,
	`receipt_id` text NOT NULL,
	`rating` text NOT NULL,
	`log_json` text NOT NULL,
	`reviewed_at` integer NOT NULL,
	`dose_capped` integer NOT NULL,
	`measured_ms` integer,
	FOREIGN KEY (`card_id`) REFERENCES `review_cards`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `review_logs_card` ON `review_logs` (`card_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `review_logs_receipt` ON `review_logs` (`receipt_id`);--> statement-breakpoint
CREATE TABLE `review_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`profile_id` text NOT NULL,
	`mode` text NOT NULL,
	`planned_minutes` integer NOT NULL,
	`card_ids_json` text NOT NULL,
	`state_json` text NOT NULL,
	`ended_at` integer,
	FOREIGN KEY (`profile_id`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `review_sessions_profile` ON `review_sessions` (`profile_id`);