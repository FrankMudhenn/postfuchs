CREATE TABLE `backup_damaged_copy` (
	`target` text NOT NULL,
	`sha256` text NOT NULL,
	`found_at` text NOT NULL,
	PRIMARY KEY(`target`, `sha256`)
);
--> statement-breakpoint
CREATE TABLE `backup_read_back` (
	`target` text PRIMARY KEY NOT NULL,
	`prefix` text NOT NULL,
	`repaired_copies` integer DEFAULT 0 NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `backup_run` ADD `damaged_copies` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `backup_run` ADD `repaired_copies` integer DEFAULT 0 NOT NULL;