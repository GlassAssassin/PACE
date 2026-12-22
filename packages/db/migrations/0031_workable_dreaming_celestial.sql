CREATE TABLE `course_imports` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`profile_id` text NOT NULL,
	`skill_id` text NOT NULL,
	`format_version` integer NOT NULL,
	`exported_at` text NOT NULL,
	`source_app_version` text NOT NULL,
	`summary_json` text NOT NULL,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `course_imports_skill` ON `course_imports` (`skill_id`);