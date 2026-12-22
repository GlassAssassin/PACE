CREATE TABLE `media_assets` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`profile_id` text NOT NULL,
	`skill_id` text NOT NULL,
	`lesson_id` text,
	`item_id` text,
	`attempt_id` text,
	`kind` text NOT NULL,
	`mime` text NOT NULL,
	`bytes` integer NOT NULL,
	`width` integer NOT NULL,
	`height` integer NOT NULL,
	`sha256` text NOT NULL,
	`source` text NOT NULL,
	`keep` integer DEFAULT true NOT NULL,
	`expires_at` integer,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `media_assets_skill` ON `media_assets` (`skill_id`);--> statement-breakpoint
CREATE INDEX `media_assets_attempt` ON `media_assets` (`attempt_id`);--> statement-breakpoint
CREATE INDEX `media_assets_profile` ON `media_assets` (`profile_id`);