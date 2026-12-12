-- Numbers of deleted contracts, cases and payments must never be handed out
-- again: an old link (/vertraege/12) or a stale click must not reach a
-- different entry. SQLite only guarantees that with AUTOINCREMENT, which
-- needs a rebuilt table. Numbers deleted before this migration are not
-- recorded anywhere. Until now SQLite handed out the highest number plus
-- one, so the highest number ever used is at most as far above the highest
-- remaining one as entries were deleted from the top in a row; in a
-- database already in use the counters therefore continue 100 further on.
--
-- migrateDatabase runs all pending migrations in one transaction with
-- foreign key enforcement off and checks every reference before the commit,
-- so a failure leaves the database as it was. With enforcement on, dropping
-- "contract" would delete every contract_document row and dropping "case"
-- would fail; this migration refuses to run that way (drizzle's own
-- migrator leaves enforcement as it is).
CREATE TEMP TABLE `migration_0010_guard` (
	`ok` integer NOT NULL,
	CONSTRAINT `migration_0010_needs_foreign_keys_off` CHECK(`ok` = 1)
);
--> statement-breakpoint
INSERT INTO `migration_0010_guard` SELECT `foreign_keys` = 0 FROM pragma_foreign_keys;--> statement-breakpoint
-- DROP TABLE also drops indexes and triggers added by hand; rather than lose
-- them, the migration stops.
CREATE TEMP TABLE `migration_0010_schema` (
	`ok` integer NOT NULL,
	CONSTRAINT `migration_0010_unexpected_index_or_trigger` CHECK(`ok` = 1)
);
--> statement-breakpoint
INSERT INTO `migration_0010_schema` SELECT count(*) = 0 FROM sqlite_master
WHERE `type` IN ('index', 'trigger')
	AND `tbl_name` IN ('case', 'contract', 'payment')
	AND `name` NOT IN ('case_sender_idx', 'contract_provider_idx', 'payment_case_idx', 'payment_document_idx', 'payment_due_date_idx')
	AND `name` NOT LIKE 'sqlite_autoindex_%';--> statement-breakpoint
CREATE TABLE `__new_case` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`title` text NOT NULL,
	`sender_id` integer,
	`customer_number` text,
	`contract_number` text,
	`file_number` text,
	`invoice_number` text,
	`dunning_level` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'offen' NOT NULL,
	`origin` text DEFAULT 'ai' NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`sender_id`) REFERENCES `sender`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_case`("id", "title", "sender_id", "customer_number", "contract_number", "file_number", "invoice_number", "dunning_level", "status", "origin", "created_at") SELECT "id", "title", "sender_id", "customer_number", "contract_number", "file_number", "invoice_number", "dunning_level", "status", "origin", "created_at" FROM `case`;--> statement-breakpoint
DROP TABLE `case`;--> statement-breakpoint
ALTER TABLE `__new_case` RENAME TO `case`;--> statement-breakpoint
CREATE INDEX `case_sender_idx` ON `case` (`sender_id`);--> statement-breakpoint
CREATE TABLE `__new_contract` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`kind` text NOT NULL,
	`title` text,
	`provider_id` integer NOT NULL,
	`contract_number` text,
	`premium_cents` integer,
	`premium_interval` text,
	`category` text DEFAULT 'sonstiges' NOT NULL,
	`end_date` text,
	`notice_period` text,
	`next_premium_change` text,
	`ended_on` text,
	`notes` text,
	`user_fields` text DEFAULT '[]' NOT NULL,
	`uncertain_fields` text DEFAULT '[]' NOT NULL,
	`origin` text DEFAULT 'ai' NOT NULL,
	FOREIGN KEY (`provider_id`) REFERENCES `sender`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_contract`("id", "kind", "title", "provider_id", "contract_number", "premium_cents", "premium_interval", "category", "end_date", "notice_period", "next_premium_change", "ended_on", "notes", "user_fields", "uncertain_fields", "origin") SELECT "id", "kind", "title", "provider_id", "contract_number", "premium_cents", "premium_interval", "category", "end_date", "notice_period", "next_premium_change", "ended_on", "notes", "user_fields", "uncertain_fields", "origin" FROM `contract`;--> statement-breakpoint
DROP TABLE `contract`;--> statement-breakpoint
ALTER TABLE `__new_contract` RENAME TO `contract`;--> statement-breakpoint
CREATE INDEX `contract_provider_idx` ON `contract` (`provider_id`);--> statement-breakpoint
CREATE TABLE `__new_payment` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`case_id` integer NOT NULL,
	`document_id` integer NOT NULL,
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
	`origin` text DEFAULT 'ai' NOT NULL,
	FOREIGN KEY (`case_id`) REFERENCES `case`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`document_id`) REFERENCES `document`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`paid_by_account_id`) REFERENCES `user_account`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_payment`("id", "case_id", "document_id", "amount_cents", "principal_cents", "status", "currency", "recipient", "iban", "invalid_iban", "reference_text", "due_date", "dunning_level", "paid_at", "paid_by_account_id", "origin") SELECT "id", "case_id", "document_id", "amount_cents", "principal_cents", "status", "currency", "recipient", "iban", "invalid_iban", "reference_text", "due_date", "dunning_level", "paid_at", "paid_by_account_id", "origin" FROM `payment`;--> statement-breakpoint
DROP TABLE `payment`;--> statement-breakpoint
ALTER TABLE `__new_payment` RENAME TO `payment`;--> statement-breakpoint
CREATE INDEX `payment_case_idx` ON `payment` (`case_id`);--> statement-breakpoint
CREATE INDEX `payment_document_idx` ON `payment` (`document_id`);--> statement-breakpoint
CREATE INDEX `payment_due_date_idx` ON `payment` (`due_date`);--> statement-breakpoint
-- See the top: a database in use continues 100 numbers further on.
DELETE FROM sqlite_sequence
WHERE `name` IN ('case', 'contract', 'payment')
	AND (EXISTS (SELECT 1 FROM `document`) OR EXISTS (SELECT 1 FROM `sender`) OR EXISTS (SELECT 1 FROM `case`));--> statement-breakpoint
INSERT INTO sqlite_sequence (`name`, `seq`)
SELECT `name`, `seq` + 100 FROM (
	SELECT 'case' AS `name`, (SELECT coalesce(max(`id`), 0) FROM `case`) AS `seq`
	UNION ALL SELECT 'contract', (SELECT coalesce(max(`id`), 0) FROM `contract`)
	UNION ALL SELECT 'payment', (SELECT coalesce(max(`id`), 0) FROM `payment`)
)
WHERE EXISTS (SELECT 1 FROM `document`) OR EXISTS (SELECT 1 FROM `sender`) OR EXISTS (SELECT 1 FROM `case`);--> statement-breakpoint
DROP TABLE temp.`migration_0010_guard`;--> statement-breakpoint
DROP TABLE temp.`migration_0010_schema`;
