ALTER TABLE `backup_settings` ADD `webdav_host` text;--> statement-breakpoint
ALTER TABLE `backup_settings` ADD `webdav_port` integer;--> statement-breakpoint
ALTER TABLE `backup_settings` ADD `webdav_encryption` text;--> statement-breakpoint
ALTER TABLE `backup_settings` ADD `webdav_path` text;--> statement-breakpoint
ALTER TABLE `backup_settings` ADD `webdav_username` text;--> statement-breakpoint
ALTER TABLE `backup_settings` ADD `webdav_password_encrypted` text;--> statement-breakpoint
ALTER TABLE `backup_settings` ADD `webdav_allow_unencrypted` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `backup_settings` ADD `webdav_certificate_fingerprint` text;--> statement-breakpoint
ALTER TABLE `backup_settings` ADD `webdav_certificate_confirmed_at` text;--> statement-breakpoint
ALTER TABLE `backup_settings` ADD `webdav_certificate_confirmed_by_account_id` integer REFERENCES user_account(id);--> statement-breakpoint
ALTER TABLE `backup_settings` ADD `webdav_changed_certificate_fingerprint` text;--> statement-breakpoint
ALTER TABLE `backup_settings` ADD `webdav_changed_certificate_seen_at` text;--> statement-breakpoint
ALTER TABLE `backup_settings` ADD `ftp_host` text;--> statement-breakpoint
ALTER TABLE `backup_settings` ADD `ftp_port` integer;--> statement-breakpoint
ALTER TABLE `backup_settings` ADD `ftp_encryption` text;--> statement-breakpoint
ALTER TABLE `backup_settings` ADD `ftp_path` text;--> statement-breakpoint
ALTER TABLE `backup_settings` ADD `ftp_username` text;--> statement-breakpoint
ALTER TABLE `backup_settings` ADD `ftp_password_encrypted` text;--> statement-breakpoint
ALTER TABLE `backup_settings` ADD `ftp_allow_unencrypted` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `backup_settings` ADD `ftp_certificate_fingerprint` text;--> statement-breakpoint
ALTER TABLE `backup_settings` ADD `ftp_certificate_confirmed_at` text;--> statement-breakpoint
ALTER TABLE `backup_settings` ADD `ftp_certificate_confirmed_by_account_id` integer REFERENCES user_account(id);--> statement-breakpoint
ALTER TABLE `backup_settings` ADD `ftp_changed_certificate_fingerprint` text;--> statement-breakpoint
ALTER TABLE `backup_settings` ADD `ftp_changed_certificate_seen_at` text;