-- Trash (#81): a deleted letter goes to the trash first and keeps everything
-- there; only deleting it for good removes its files and rows.
--
-- A paid payment outlives its letter, so payment.document_id becomes
-- nullable, and the payment keeps a copy of the letter's details. Deleting a
-- letter for good removes the letter row itself and also senders and tags
-- only the AI created for it; their numbers appear in addresses, requests
-- and the full-text index, so like contracts, cases and payments (0010) they
-- are never handed out again (AUTOINCREMENT, which needs rebuilt tables).
-- Letters and tags were never deleted before, so their counters start at
-- the highest number in use. Merging senders (#19, 0015) deletes the one
-- merged away, and the numbers deleted are recorded nowhere, so a database in
-- use continues the sender counter 1000 numbers further on (more than a
-- household merges before this update; 0010 used 100 for rarer deletions). The payment counter keeps its value from 0010
-- (numbers deleted since then stay used). Rebuilding "document" drops its
-- triggers (full-text index, "privat"); they are created again unchanged.
-- The tables of the sender directory (#19) refer to "sender" with ON DELETE
-- CASCADE; with enforcement off, dropping the old table takes nothing along.
--
-- migrateDatabase runs this with foreign key enforcement off (see 0010);
-- with it on, dropping "sender" would fail. This migration refuses to run
-- that way, and stops rather than lose indexes or triggers added by hand.
CREATE TEMP TABLE `migration_0016_guard` (
	`ok` integer NOT NULL,
	CONSTRAINT `migration_0016_needs_foreign_keys_off` CHECK(`ok` = 1)
);
--> statement-breakpoint
INSERT INTO `migration_0016_guard` SELECT `foreign_keys` = 0 FROM pragma_foreign_keys;--> statement-breakpoint
CREATE TEMP TABLE `migration_0016_schema` (
	`ok` integer NOT NULL,
	CONSTRAINT `migration_0016_unexpected_index_or_trigger` CHECK(`ok` = 1)
);
--> statement-breakpoint
INSERT INTO `migration_0016_schema` SELECT count(*) = 0 FROM sqlite_master
WHERE `type` IN ('index', 'trigger')
	AND `tbl_name` IN ('document', 'payment', 'sender', 'tag')
	AND `name` NOT IN ('document_sha256_unique', 'document_sender_idx', 'document_case_idx', 'document_analysis_queue_idx', 'payment_case_idx', 'payment_document_idx', 'payment_due_date_idx', 'sender_normalized_name_unique', 'tag_name_unique', 'document_fts_insert', 'document_fts_delete', 'document_fts_update', 'document_private_skip_analysis', 'document_private_no_analysis')
	AND `name` NOT LIKE 'sqlite_autoindex_%';--> statement-breakpoint
CREATE TEMP TABLE `migration_0016_sequence` AS
SELECT `seq` FROM sqlite_sequence WHERE `name` = 'payment';--> statement-breakpoint
CREATE TABLE `__new_document` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`sha256` text NOT NULL,
	`source` text NOT NULL,
	`legacy` integer DEFAULT false NOT NULL,
	`original_file_name` text NOT NULL,
	`original_path` text NOT NULL,
	`ocr_path` text,
	`page_count` integer,
	`received_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`letter_date` text,
	`doc_type` text,
	`sender_id` integer,
	`sender_name_read` text,
	`creditor_id` integer,
	`creditor_name_read` text,
	`case_id` integer,
	`summary` text,
	`customer_number` text,
	`contract_number` text,
	`file_number` text,
	`invoice_number` text,
	`subject` text,
	`uncertain_fields` text DEFAULT '[]' NOT NULL,
	`ocr_text` text,
	`ocr_status` text DEFAULT 'pending' NOT NULL,
	`processing_error` text,
	`quality_warning` text,
	`analysis_status` text DEFAULT 'pending' NOT NULL,
	`analysis_attempts` integer DEFAULT 0 NOT NULL,
	`analysis_next_attempt_at` text,
	`analysis_error_code` text,
	`analyzed_at` text,
	`origin` text DEFAULT 'ai' NOT NULL,
	`user_fields` text DEFAULT '[]' NOT NULL,
	`deleted_at` text,
	`deleted_by_account_id` integer,
	`purge_started_at` text,
	`rescanned_at` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`sender_id`) REFERENCES `sender`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`creditor_id`) REFERENCES `sender`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`case_id`) REFERENCES `case`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`deleted_by_account_id`) REFERENCES `user_account`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_document`("id", "sha256", "source", "legacy", "original_file_name", "original_path", "ocr_path", "page_count", "received_at", "letter_date", "doc_type", "sender_id", "sender_name_read", "creditor_id", "creditor_name_read", "case_id", "summary", "customer_number", "contract_number", "file_number", "invoice_number", "subject", "uncertain_fields", "ocr_text", "ocr_status", "processing_error", "quality_warning", "analysis_status", "analysis_attempts", "analysis_next_attempt_at", "analysis_error_code", "analyzed_at", "origin", "user_fields", "created_at", "updated_at") SELECT "id", "sha256", "source", "legacy", "original_file_name", "original_path", "ocr_path", "page_count", "received_at", "letter_date", "doc_type", "sender_id", "sender_name_read", "creditor_id", "creditor_name_read", "case_id", "summary", "customer_number", "contract_number", "file_number", "invoice_number", "subject", "uncertain_fields", "ocr_text", "ocr_status", "processing_error", "quality_warning", "analysis_status", "analysis_attempts", "analysis_next_attempt_at", "analysis_error_code", "analyzed_at", "origin", "user_fields", "created_at", "updated_at" FROM `document`;--> statement-breakpoint
DROP TABLE `document`;--> statement-breakpoint
ALTER TABLE `__new_document` RENAME TO `document`;--> statement-breakpoint
CREATE UNIQUE INDEX `document_sha256_unique` ON `document` (`sha256`);--> statement-breakpoint
CREATE INDEX `document_sender_idx` ON `document` (`sender_id`);--> statement-breakpoint
CREATE INDEX `document_case_idx` ON `document` (`case_id`);--> statement-breakpoint
CREATE INDEX `document_deleted_idx` ON `document` (`deleted_at`);--> statement-breakpoint
CREATE INDEX `document_analysis_queue_idx` ON `document` (`analysis_status`,`analysis_next_attempt_at`);--> statement-breakpoint
-- The full-text index (0001) and the separation of "privat" (0002) as before;
-- DROP TABLE took their triggers with it. The index keeps the same numbers.
CREATE TRIGGER document_fts_insert AFTER INSERT ON document BEGIN
  INSERT INTO document_fts(rowid, summary, ocr_text, original_file_name)
  VALUES (new.id, new.summary, new.ocr_text, new.original_file_name);
END;
--> statement-breakpoint
CREATE TRIGGER document_fts_delete AFTER DELETE ON document BEGIN
  INSERT INTO document_fts(document_fts, rowid, summary, ocr_text, original_file_name)
  VALUES ('delete', old.id, old.summary, old.ocr_text, old.original_file_name);
END;
--> statement-breakpoint
CREATE TRIGGER document_fts_update AFTER UPDATE OF id, summary, ocr_text, original_file_name ON document BEGIN
  INSERT INTO document_fts(document_fts, rowid, summary, ocr_text, original_file_name)
  VALUES ('delete', old.id, old.summary, old.ocr_text, old.original_file_name);
  INSERT INTO document_fts(rowid, summary, ocr_text, original_file_name)
  VALUES (new.id, new.summary, new.ocr_text, new.original_file_name);
END;
--> statement-breakpoint
CREATE TRIGGER document_private_skip_analysis AFTER INSERT ON document
WHEN new.source = 'privat' AND new.analysis_status <> 'skipped' BEGIN
  UPDATE document SET analysis_status = 'skipped' WHERE id = new.id;
END;
--> statement-breakpoint
CREATE TRIGGER document_private_no_analysis BEFORE UPDATE OF source, analysis_status ON document
WHEN new.source = 'privat' AND new.analysis_status <> 'skipped' BEGIN
  SELECT RAISE(ABORT, 'private documents are never analyzed');
END;
--> statement-breakpoint
CREATE TABLE `__new_payment` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`case_id` integer NOT NULL,
	`document_id` integer,
	`amount_cents` integer NOT NULL,
	`principal_cents` integer,
	`status` text DEFAULT 'offen' NOT NULL,
	`currency` text DEFAULT 'EUR' NOT NULL,
	`recipient` text NOT NULL,
	`iban` text,
	`invalid_iban` text,
	`reference_text` text,
	`due_date` text,
	`dunning_level` integer DEFAULT 0 NOT NULL,
	`paid_at` text,
	`paid_by_account_id` integer,
	`settled_at` text,
	`note` text,
	`legacy_opened_at` text,
	`remainder_cents` integer,
	`remainder_basis_cents` integer,
	`remainder_confirmed_at` text,
	`remainder_confirmed_by_account_id` integer,
	`origin` text DEFAULT 'ai' NOT NULL,
	`letter_deleted_at` text,
	`deleted_letter_date` text,
	`deleted_letter_occasion` text,
	`deleted_letter_invoice_number` text,
	`deleted_letter_doc_type` text,
	`deleted_letter_sender_id` integer,
	`deleted_letter_creditor_id` integer,
	FOREIGN KEY (`case_id`) REFERENCES `case`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`document_id`) REFERENCES `document`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`paid_by_account_id`) REFERENCES `user_account`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`remainder_confirmed_by_account_id`) REFERENCES `user_account`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`deleted_letter_sender_id`) REFERENCES `sender`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`deleted_letter_creditor_id`) REFERENCES `sender`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_payment`("id", "case_id", "document_id", "amount_cents", "principal_cents", "status", "currency", "recipient", "iban", "invalid_iban", "reference_text", "due_date", "dunning_level", "paid_at", "paid_by_account_id", "settled_at", "note", "legacy_opened_at", "remainder_cents", "remainder_basis_cents", "remainder_confirmed_at", "remainder_confirmed_by_account_id", "origin") SELECT "id", "case_id", "document_id", "amount_cents", "principal_cents", "status", "currency", "recipient", "iban", "invalid_iban", "reference_text", "due_date", "dunning_level", "paid_at", "paid_by_account_id", "settled_at", "note", "legacy_opened_at", "remainder_cents", "remainder_basis_cents", "remainder_confirmed_at", "remainder_confirmed_by_account_id", "origin" FROM `payment`;--> statement-breakpoint
DROP TABLE `payment`;--> statement-breakpoint
ALTER TABLE `__new_payment` RENAME TO `payment`;--> statement-breakpoint
CREATE INDEX `payment_case_idx` ON `payment` (`case_id`);--> statement-breakpoint
CREATE INDEX `payment_document_idx` ON `payment` (`document_id`);--> statement-breakpoint
CREATE INDEX `payment_due_date_idx` ON `payment` (`due_date`);--> statement-breakpoint
-- The rebuilt table counts from its highest row; keep the higher counter.
UPDATE sqlite_sequence SET `seq` = max(`seq`, (SELECT coalesce(max(`seq`), 0) FROM temp.`migration_0016_sequence`))
WHERE `name` = 'payment';--> statement-breakpoint
INSERT INTO sqlite_sequence (`name`, `seq`)
SELECT 'payment', `seq` FROM temp.`migration_0016_sequence`
WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE `name` = 'payment');--> statement-breakpoint
CREATE TABLE `__new_sender` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`normalized_name` text NOT NULL,
	`origin` text DEFAULT 'ai' NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`kind` text,
	`address` text,
	`phone` text,
	`email` text,
	`website` text,
	`notes` text,
	`user_fields` text DEFAULT '[]' NOT NULL,
	`detail_dates` text DEFAULT '{}' NOT NULL,
	`iban_anchor_fixed` integer DEFAULT false NOT NULL,
	`iban_anchor` text
);
--> statement-breakpoint
INSERT INTO `__new_sender`("id", "name", "normalized_name", "origin", "created_at", "kind", "address", "phone", "email", "website", "notes", "user_fields", "detail_dates") SELECT "id", "name", "normalized_name", "origin", "created_at", "kind", "address", "phone", "email", "website", "notes", "user_fields", "detail_dates" FROM `sender`;--> statement-breakpoint
DROP TABLE `sender`;--> statement-breakpoint
ALTER TABLE `__new_sender` RENAME TO `sender`;--> statement-breakpoint
CREATE UNIQUE INDEX `sender_normalized_name_unique` ON `sender` (`normalized_name`);--> statement-breakpoint
UPDATE sqlite_sequence SET `seq` = `seq` + 1000
WHERE `name` = 'sender' AND EXISTS (SELECT 1 FROM `sender`);--> statement-breakpoint
CREATE TABLE `__new_tag` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`origin` text DEFAULT 'ai' NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_tag`("id", "name", "origin") SELECT "id", "name", "origin" FROM `tag`;--> statement-breakpoint
DROP TABLE `tag`;--> statement-breakpoint
ALTER TABLE `__new_tag` RENAME TO `tag`;--> statement-breakpoint
CREATE UNIQUE INDEX `tag_name_unique` ON `tag` (`name`);--> statement-breakpoint
DROP TABLE temp.`migration_0016_guard`;--> statement-breakpoint
DROP TABLE temp.`migration_0016_schema`;--> statement-breakpoint
DROP TABLE temp.`migration_0016_sequence`;
