CREATE TABLE `scanner_account` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`username` text NOT NULL,
	`password_hash` text NOT NULL,
	`disabled_at` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`created_by_account_id` integer,
	`last_attempt_at` text,
	`last_attempt_result` text,
	`last_attempt_refused` text,
	`last_file_at` text,
	`last_file_name` text,
	`last_file_folder` text,
	FOREIGN KEY (`created_by_account_id`) REFERENCES `user_account`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `scanner_account_username_unique` ON `scanner_account` (`username`);--> statement-breakpoint
CREATE TABLE `scanner_settings` (
	`id` integer PRIMARY KEY NOT NULL,
	`legacy_algorithms` integer DEFAULT false NOT NULL,
	`updated_at` text NOT NULL,
	`updated_by_account_id` integer,
	FOREIGN KEY (`updated_by_account_id`) REFERENCES `user_account`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "scanner_settings_single_row" CHECK("scanner_settings"."id" = 1)
);
