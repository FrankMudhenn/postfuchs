CREATE TABLE `task` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`document_id` integer NOT NULL,
	`source` text NOT NULL,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`due_on` text,
	`due_time` text,
	`place` text,
	`due_uncertain` integer DEFAULT false NOT NULL,
	`status` text DEFAULT 'offen' NOT NULL,
	`done_at` text,
	`done_by_account_id` integer,
	`read_key` text,
	`note_id` integer,
	`created_at` text NOT NULL,
	`created_by_account_id` integer,
	`user_changed_at` text,
	`user_changed_by_account_id` integer,
	`deleted_at` text,
	FOREIGN KEY (`document_id`) REFERENCES `document`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`done_by_account_id`) REFERENCES `user_account`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`note_id`) REFERENCES `note`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by_account_id`) REFERENCES `user_account`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_changed_by_account_id`) REFERENCES `user_account`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `task_document_idx` ON `task` (`document_id`);--> statement-breakpoint
CREATE INDEX `task_due_idx` ON `task` (`due_on`);--> statement-breakpoint
CREATE INDEX `task_note_idx` ON `task` (`note_id`);--> statement-breakpoint
ALTER TABLE `note` ADD `related_task_id` integer REFERENCES task(id);--> statement-breakpoint
-- Follow-ups of notes (#87) become tasks of the kind "wiedervorlage" (#104),
-- done or not, with the note they belong to. All migrations run in one
-- transaction (database.ts), so a failure leaves nothing half moved.
INSERT INTO `task` (`document_id`, `source`, `kind`, `title`, `due_on`,
  `status`, `done_at`, `done_by_account_id`, `note_id`, `created_at`,
  `created_by_account_id`)
SELECT `document_id`, 'nutzer', 'wiedervorlage', '', `follow_up_on`,
  CASE WHEN `follow_up_done_at` IS NULL THEN 'offen' ELSE 'erledigt' END,
  `follow_up_done_at`, `follow_up_done_by_account_id`, `id`, `created_at`,
  `created_by_account_id`
FROM `note`
WHERE `follow_up_on` IS NOT NULL AND `kind` NOT IN ('wiedervorlage', 'aufgabe')
ORDER BY `id`;
--> statement-breakpoint
UPDATE `note` SET `follow_up_on` = NULL, `follow_up_done_at` = NULL,
  `follow_up_done_by_account_id` = NULL;
