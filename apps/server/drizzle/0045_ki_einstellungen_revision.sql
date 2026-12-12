-- KI-Einstellungen mit Änderungsstand (#297): a revision counted up by every
-- change of the AI settings, and one per provider for its key.
--
-- "Erneut versuchen" names the run of the hold. Deleting a letter for good
-- deletes its runs, and without AUTOINCREMENT the highest freed number went
-- to the next run, perhaps of another letter; so "analysis_run" is rebuilt
-- and its numbers are never handed out again. Copying the rows sets the
-- counter to the highest number in use; only pages of this version know run
-- numbers, so none deleted before can be named. Nothing refers to
-- "analysis_run"; migrateDatabase runs this with foreign key enforcement off.
CREATE TABLE `ai_settings_revision` (
	`id` integer PRIMARY KEY NOT NULL,
	`revision` integer NOT NULL,
	CONSTRAINT "ai_settings_revision_single_row" CHECK("ai_settings_revision"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE `__new_analysis_run` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`document_id` integer NOT NULL,
	`started_at` text NOT NULL,
	`finished_at` text,
	`outcome` text,
	`provider` text,
	`error_code` text,
	`stop_reason` text,
	`model` text,
	`requested_model` text,
	`input_tokens` integer,
	`output_tokens` integer,
	`cache_creation_input_tokens` integer,
	`cache_read_input_tokens` integer,
	`usage_partial` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`document_id`) REFERENCES `document`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_analysis_run`("id", "document_id", "started_at", "finished_at", "outcome", "provider", "error_code", "stop_reason", "model", "requested_model", "input_tokens", "output_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "usage_partial") SELECT "id", "document_id", "started_at", "finished_at", "outcome", "provider", "error_code", "stop_reason", "model", "requested_model", "input_tokens", "output_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "usage_partial" FROM `analysis_run`;--> statement-breakpoint
DROP TABLE `analysis_run`;--> statement-breakpoint
ALTER TABLE `__new_analysis_run` RENAME TO `analysis_run`;--> statement-breakpoint
CREATE INDEX `analysis_run_document_idx` ON `analysis_run` (`document_id`);--> statement-breakpoint
CREATE INDEX `analysis_run_started_idx` ON `analysis_run` (`started_at`);--> statement-breakpoint
ALTER TABLE `ai_provider_settings` ADD `key_revision` integer DEFAULT 0 NOT NULL;