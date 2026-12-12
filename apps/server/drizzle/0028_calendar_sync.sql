CREATE TABLE `calendar_entry` (
	`task_id` integer PRIMARY KEY NOT NULL,
	`calendar_url` text NOT NULL,
	`href` text NOT NULL,
	`etag` text,
	`content_hash` text,
	`failed_hash` text,
	`failures` integer DEFAULT 0 NOT NULL,
	`retry_at` text,
	`last_error_code` text
);
--> statement-breakpoint
CREATE TABLE `calendar_settings` (
	`id` integer PRIMARY KEY NOT NULL,
	`installation_key` text NOT NULL,
	`enabled` integer DEFAULT false NOT NULL,
	`server_url` text DEFAULT '' NOT NULL,
	`username` text DEFAULT '' NOT NULL,
	`password_encrypted` text,
	`calendar_url` text DEFAULT '' NOT NULL,
	`calendar_name` text DEFAULT '' NOT NULL,
	`allow_home_network` integer DEFAULT false NOT NULL,
	`include_private` integer DEFAULT false NOT NULL,
	`kinds` text DEFAULT '["termin","frist","einreichen","wiedervorlage"]' NOT NULL,
	`reminder_termin_days` integer DEFAULT 1 NOT NULL,
	`reminder_frist_days` integer DEFAULT 3 NOT NULL,
	`stopped_reason` text,
	`retry_at` text,
	`retry_count` integer DEFAULT 0 NOT NULL,
	`last_error_code` text,
	`last_error_at` text,
	`last_success_at` text,
	`last_sweep_at` text,
	`updated_at` text NOT NULL,
	`updated_by_account_id` integer,
	FOREIGN KEY (`updated_by_account_id`) REFERENCES `user_account`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "calendar_settings_single_row" CHECK("calendar_settings"."id" = 1),
	CONSTRAINT "calendar_settings_reminders" CHECK("calendar_settings"."reminder_termin_days" BETWEEN 0 AND 14 AND "calendar_settings"."reminder_frist_days" BETWEEN 0 AND 14)
);
