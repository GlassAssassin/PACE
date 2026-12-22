CREATE TABLE `paired_devices` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`name` text NOT NULL,
	`secret_hash` text NOT NULL,
	`last_seen_at` integer
);
--> statement-breakpoint
CREATE TABLE `remote_access` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`enabled` integer DEFAULT false NOT NULL,
	`host` text
);
