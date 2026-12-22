ALTER TABLE `exam_attempts` ADD `started_at` integer;--> statement-breakpoint
ALTER TABLE `exam_attempts` ADD `deadline_at` integer;--> statement-breakpoint
ALTER TABLE `exam_attempts` ADD `timing_json` text;--> statement-breakpoint
ALTER TABLE `exam_attempts` ADD `draft_json` text;--> statement-breakpoint
ALTER TABLE `exam_attempts` ADD `ended_by` text;--> statement-breakpoint
ALTER TABLE `exam_attempts` ADD `result_unread` integer;--> statement-breakpoint
ALTER TABLE `nodes` ADD `transfer_skipped_at` integer;