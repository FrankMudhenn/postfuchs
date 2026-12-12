ALTER TABLE `ai_settings` ADD `analysis_automatic` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `ai_settings` ADD `analysis_delay_minutes` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `document` ADD `analysis_released_at` text;--> statement-breakpoint
ALTER TABLE `document` ADD `analysis_sent_at` text;