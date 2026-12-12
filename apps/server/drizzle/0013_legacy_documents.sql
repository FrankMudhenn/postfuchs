ALTER TABLE `document` ADD `legacy` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `payment` ADD `legacy_opened_at` text;