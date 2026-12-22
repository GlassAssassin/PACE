ALTER TABLE `capstone_submissions` ADD `result_unread` integer;--> statement-breakpoint
ALTER TABLE `exam_attempts` ADD `paused_at` integer;--> statement-breakpoint
ALTER TABLE `exam_attempts` ADD `pause_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `exam_attempts` ADD `paused_ms` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `exam_attempts` ADD `retake_offer_closed_at` integer;