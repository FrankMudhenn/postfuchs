CREATE TABLE `analysis_run` (
	`id` integer PRIMARY KEY NOT NULL,
	`document_id` integer NOT NULL,
	`started_at` text NOT NULL,
	`finished_at` text,
	`outcome` text,
	`error_code` text,
	`stop_reason` text,
	`model` text,
	`input_tokens` integer,
	`output_tokens` integer,
	`cache_creation_input_tokens` integer,
	`cache_read_input_tokens` integer,
	FOREIGN KEY (`document_id`) REFERENCES `document`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `analysis_run_document_idx` ON `analysis_run` (`document_id`);--> statement-breakpoint
ALTER TABLE `case` ADD `invoice_number` text;--> statement-breakpoint
ALTER TABLE `case` ADD `dunning_level` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `contract` ADD `title` text;--> statement-breakpoint
ALTER TABLE `document` ADD `customer_number` text;--> statement-breakpoint
ALTER TABLE `document` ADD `contract_number` text;--> statement-breakpoint
ALTER TABLE `document` ADD `file_number` text;--> statement-breakpoint
ALTER TABLE `document` ADD `invoice_number` text;--> statement-breakpoint
ALTER TABLE `document` ADD `subject` text;--> statement-breakpoint
ALTER TABLE `document` ADD `uncertain_fields` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `document` ADD `analysis_attempts` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `document` ADD `analysis_next_attempt_at` text;--> statement-breakpoint
ALTER TABLE `document` ADD `analysis_error_code` text;--> statement-breakpoint
ALTER TABLE `document` ADD `analyzed_at` text;--> statement-breakpoint
CREATE INDEX `document_analysis_queue_idx` ON `document` (`analysis_status`,`analysis_next_attempt_at`);--> statement-breakpoint
ALTER TABLE `payment` ADD `principal_cents` integer;--> statement-breakpoint
ALTER TABLE `payment` ADD `status` text DEFAULT 'offen' NOT NULL;--> statement-breakpoint
ALTER TABLE `payment` ADD `invalid_iban` text;--> statement-breakpoint
UPDATE `payment` SET `status` = 'bezahlt' WHERE `paid_at` IS NOT NULL;