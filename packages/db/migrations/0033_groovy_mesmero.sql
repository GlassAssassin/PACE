CREATE TABLE `material_passages` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`material_id` text NOT NULL,
	`skill_id` text NOT NULL,
	`key` text NOT NULL,
	`ordinal` integer NOT NULL,
	`label` text NOT NULL,
	`text` text NOT NULL,
	`chars` integer NOT NULL,
	`used_at` integer,
	FOREIGN KEY (`material_id`) REFERENCES `skill_materials`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `material_passages_material` ON `material_passages` (`material_id`,`ordinal`);--> statement-breakpoint
CREATE UNIQUE INDEX `material_passages_key` ON `material_passages` (`skill_id`,`key`);--> statement-breakpoint
CREATE TABLE `skill_materials` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`profile_id` text NOT NULL,
	`skill_id` text NOT NULL,
	`key` text NOT NULL,
	`title` text NOT NULL,
	`kind` text NOT NULL,
	`source` text NOT NULL,
	`file_name` text,
	`bytes` integer NOT NULL,
	`sha256` text NOT NULL,
	`chars` integer NOT NULL,
	`passages` integer NOT NULL,
	`pages` integer,
	`pages_without_text` integer,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `skill_materials_skill` ON `skill_materials` (`skill_id`);--> statement-breakpoint
CREATE INDEX `skill_materials_profile` ON `skill_materials` (`profile_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `skill_materials_key` ON `skill_materials` (`skill_id`,`key`);--> statement-breakpoint
ALTER TABLE `nodes` ADD `sources_json` text;--> statement-breakpoint
ALTER TABLE `skills` ADD `material_revision` integer DEFAULT 0 NOT NULL;