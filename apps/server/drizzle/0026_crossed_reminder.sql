ALTER TABLE `document` ADD `crossed_hint_dismissed_at` text;--> statement-breakpoint
ALTER TABLE `payment` ADD `crossed_opened_at` text;--> statement-breakpoint
ALTER TABLE `payment` ADD `crossed_opened_case_id` integer;