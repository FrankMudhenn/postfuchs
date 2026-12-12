ALTER TABLE `backup_settings` ADD `smb_host` text;--> statement-breakpoint
ALTER TABLE `backup_settings` ADD `smb_share` text;--> statement-breakpoint
ALTER TABLE `backup_settings` ADD `smb_path` text;--> statement-breakpoint
ALTER TABLE `backup_settings` ADD `smb_username` text;--> statement-breakpoint
ALTER TABLE `backup_settings` ADD `smb_password_encrypted` text;--> statement-breakpoint
ALTER TABLE `backup_settings` ADD `smb_allow_unencrypted` integer DEFAULT false NOT NULL;