CREATE TABLE `session` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` integer NOT NULL,
	`data` text NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `user_account`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `session_account_idx` ON `session` (`account_id`);--> statement-breakpoint
CREATE INDEX `session_expiry_idx` ON `session` (`expires_at`);--> statement-breakpoint
DROP INDEX `user_account_username_unique`;--> statement-breakpoint
ALTER TABLE `user_account` ADD `deleted_at` text;--> statement-breakpoint
-- Login compares lowercase usernames. Earlier versions could not create accounts,
-- so a collision here cannot come from PostFuchs itself and stops the migration.
UPDATE `user_account` SET `username` = lower(`username`) WHERE `username` <> lower(`username`);--> statement-breakpoint
CREATE UNIQUE INDEX `user_account_active_username_unique` ON `user_account` (`username`) WHERE "user_account"."deleted_at" IS NULL;