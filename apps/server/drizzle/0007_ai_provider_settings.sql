CREATE TABLE `ai_provider_settings` (
	`provider` text PRIMARY KEY NOT NULL,
	`model` text,
	`encrypted_key` text,
	`key_hint` text,
	`key_updated_at` text,
	`key_updated_by_account_id` integer,
	FOREIGN KEY (`key_updated_by_account_id`) REFERENCES `user_account`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `ai_settings` (
	`id` integer PRIMARY KEY NOT NULL,
	`active_provider` text NOT NULL,
	`updated_at` text NOT NULL,
	`updated_by_account_id` integer,
	FOREIGN KEY (`updated_by_account_id`) REFERENCES `user_account`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "ai_settings_single_row" CHECK("ai_settings"."id" = 1)
);
--> statement-breakpoint
ALTER TABLE `analysis_run` ADD `provider` text;--> statement-breakpoint
UPDATE `analysis_run` SET `provider` = 'anthropic';
