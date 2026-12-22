CREATE TABLE `observations` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`profile_id` text NOT NULL,
	`skill_id` text NOT NULL,
	`node_key` text,
	`lesson_id` text,
	`kind` text NOT NULL,
	`detail` text NOT NULL,
	`source` text NOT NULL,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `observations_skill` ON `observations` (`skill_id`);--> statement-breakpoint
CREATE TABLE `tutor_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`thread_id` text NOT NULL,
	`skill_id` text NOT NULL,
	`role` text NOT NULL,
	`text` text NOT NULL,
	`button` text,
	`step_id` text,
	`assistance` text,
	`tools_json` text NOT NULL,
	`notes_json` text NOT NULL,
	`leak_blocked` integer DEFAULT 0 NOT NULL,
	`ended` text,
	FOREIGN KEY (`thread_id`) REFERENCES `tutor_threads`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `tutor_messages_thread` ON `tutor_messages` (`thread_id`);--> statement-breakpoint
CREATE TABLE `tutor_threads` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`profile_id` text NOT NULL,
	`skill_id` text NOT NULL,
	`lesson_id` text NOT NULL,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tutor_threads_lesson` ON `tutor_threads` (`lesson_id`);