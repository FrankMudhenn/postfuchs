CREATE TABLE `note` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`document_id` integer NOT NULL,
	`kind` text NOT NULL,
	`text` text NOT NULL,
	`contact_name` text,
	`contact_phone` text,
	`occurred_at` text NOT NULL,
	`created_at` text NOT NULL,
	`created_by_account_id` integer,
	`updated_at` text,
	`updated_by_account_id` integer,
	`follow_up_on` text,
	`follow_up_done_at` text,
	`follow_up_done_by_account_id` integer,
	`related_note_id` integer,
	FOREIGN KEY (`document_id`) REFERENCES `document`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by_account_id`) REFERENCES `user_account`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`updated_by_account_id`) REFERENCES `user_account`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`follow_up_done_by_account_id`) REFERENCES `user_account`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`related_note_id`) REFERENCES `note`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `note_document_idx` ON `note` (`document_id`);--> statement-breakpoint
CREATE INDEX `note_follow_up_idx` ON `note` (`follow_up_on`);--> statement-breakpoint
CREATE INDEX `note_related_idx` ON `note` (`related_note_id`);--> statement-breakpoint
-- Full-text search over the history (#87), kept apart from document_fts:
-- notes are never part of a letter's text.
CREATE VIRTUAL TABLE note_fts USING fts5(
  text,
  contact_name,
  contact_phone,
  content='note',
  content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);
--> statement-breakpoint
CREATE TRIGGER note_fts_insert AFTER INSERT ON note BEGIN
  INSERT INTO note_fts(rowid, text, contact_name, contact_phone)
  VALUES (new.id, new.text, new.contact_name, new.contact_phone);
END;
--> statement-breakpoint
CREATE TRIGGER note_fts_delete AFTER DELETE ON note BEGIN
  INSERT INTO note_fts(note_fts, rowid, text, contact_name, contact_phone)
  VALUES ('delete', old.id, old.text, old.contact_name, old.contact_phone);
END;
--> statement-breakpoint
CREATE TRIGGER note_fts_update AFTER UPDATE OF id, text, contact_name, contact_phone ON note BEGIN
  INSERT INTO note_fts(note_fts, rowid, text, contact_name, contact_phone)
  VALUES ('delete', old.id, old.text, old.contact_name, old.contact_phone);
  INSERT INTO note_fts(rowid, text, contact_name, contact_phone)
  VALUES (new.id, new.text, new.contact_name, new.contact_phone);
END;
