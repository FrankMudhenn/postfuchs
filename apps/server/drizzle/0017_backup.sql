CREATE TABLE `backup_file_hash` (
	`path` text PRIMARY KEY NOT NULL,
	`size` integer NOT NULL,
	`mtime_ns` text NOT NULL,
	`identity` text NOT NULL,
	`sha256` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `backup_run` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`target` text NOT NULL,
	`trigger` text NOT NULL,
	`status` text NOT NULL,
	`error_kind` text,
	`stand` text,
	`started_at` text NOT NULL,
	`finished_at` text,
	`files` integer DEFAULT 0 NOT NULL,
	`uploaded_files` integer DEFAULT 0 NOT NULL,
	`uploaded_bytes` integer DEFAULT 0 NOT NULL,
	`skipped_files` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE INDEX `backup_run_started_at` ON `backup_run` (`started_at`);--> statement-breakpoint
CREATE TABLE `backup_settings` (
	`id` integer PRIMARY KEY NOT NULL,
	`enabled` integer DEFAULT false NOT NULL,
	`enabled_at` text,
	`target` text,
	`sftp_host` text,
	`sftp_port` integer,
	`sftp_username` text,
	`sftp_path` text,
	`sftp_password_encrypted` text,
	`host_key_algorithm` text,
	`host_key` text,
	`host_key_fingerprint` text,
	`host_key_confirmed_at` text,
	`host_key_confirmed_by_account_id` integer,
	`changed_host_key_algorithm` text,
	`changed_host_key_fingerprint` text,
	`changed_host_key_seen_at` text,
	`schedule_hour` integer DEFAULT 3 NOT NULL,
	`keep_count` integer DEFAULT 14 NOT NULL,
	`warn_after_days` integer DEFAULT 3 NOT NULL,
	`access_changed_at` text,
	`updated_at` text NOT NULL,
	`updated_by_account_id` integer,
	FOREIGN KEY (`host_key_confirmed_by_account_id`) REFERENCES `user_account`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`updated_by_account_id`) REFERENCES `user_account`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "backup_settings_single_row" CHECK("backup_settings"."id" = 1),
	CONSTRAINT "backup_settings_schedule_hour" CHECK("backup_settings"."schedule_hour" BETWEEN 0 AND 23),
	CONSTRAINT "backup_settings_keep_count" CHECK("backup_settings"."keep_count" >= 1),
	CONSTRAINT "backup_settings_warn_after" CHECK("backup_settings"."warn_after_days" >= 1)
);
