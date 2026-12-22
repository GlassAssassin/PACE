CREATE TABLE `content_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`skill_id` text NOT NULL,
	`kind` text NOT NULL,
	`owner_id` text NOT NULL,
	`version` integer NOT NULL,
	`status` text NOT NULL,
	`body_json` text NOT NULL,
	`checks_json` text,
	`verification_json` text NOT NULL,
	`created_by_task_instance` text,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `content_versions_owner` ON `content_versions` (`owner_id`,`version`);--> statement-breakpoint
CREATE INDEX `content_versions_skill` ON `content_versions` (`skill_id`);--> statement-breakpoint
CREATE TABLE `lessons` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`skill_id` text NOT NULL,
	`level_id` text NOT NULL,
	`unit_id` text NOT NULL,
	`lesson_key` text NOT NULL,
	`order` integer NOT NULL,
	`purpose` text NOT NULL,
	`node_keys_json` text NOT NULL,
	`title` text,
	`target_minutes` integer NOT NULL,
	`est_minutes` real,
	`teaching_plan_json` text NOT NULL,
	`current_version_id` text,
	`status` text NOT NULL,
	`failure` text,
	`run` integer DEFAULT 0 NOT NULL,
	`revision` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`level_id`) REFERENCES `levels`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`unit_id`) REFERENCES `units`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `lessons_key` ON `lessons` (`skill_id`,`lesson_key`);--> statement-breakpoint
CREATE INDEX `lessons_level` ON `lessons` (`level_id`);