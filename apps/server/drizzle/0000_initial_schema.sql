CREATE TABLE `case` (
	`id` integer PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`sender_id` integer,
	`customer_number` text,
	`contract_number` text,
	`file_number` text,
	`status` text DEFAULT 'offen' NOT NULL,
	`origin` text DEFAULT 'ai' NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`sender_id`) REFERENCES `sender`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `case_sender_idx` ON `case` (`sender_id`);--> statement-breakpoint
CREATE TABLE `contract_document` (
	`contract_id` integer NOT NULL,
	`document_id` integer NOT NULL,
	`origin` text DEFAULT 'ai' NOT NULL,
	PRIMARY KEY(`contract_id`, `document_id`),
	FOREIGN KEY (`contract_id`) REFERENCES `contract`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`document_id`) REFERENCES `document`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `contract_document_document_idx` ON `contract_document` (`document_id`);--> statement-breakpoint
CREATE TABLE `contract` (
	`id` integer PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`provider_id` integer NOT NULL,
	`contract_number` text,
	`premium_cents` integer,
	`premium_interval` text,
	`notes` text,
	`origin` text DEFAULT 'ai' NOT NULL,
	FOREIGN KEY (`provider_id`) REFERENCES `sender`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `contract_provider_idx` ON `contract` (`provider_id`);--> statement-breakpoint
CREATE TABLE `document_tag` (
	`document_id` integer NOT NULL,
	`tag_id` integer NOT NULL,
	`origin` text DEFAULT 'ai' NOT NULL,
	PRIMARY KEY(`document_id`, `tag_id`),
	FOREIGN KEY (`document_id`) REFERENCES `document`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`tag_id`) REFERENCES `tag`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `document_tag_tag_idx` ON `document_tag` (`tag_id`);--> statement-breakpoint
CREATE TABLE `document` (
	`id` integer PRIMARY KEY NOT NULL,
	`sha256` text NOT NULL,
	`source` text NOT NULL,
	`original_file_name` text NOT NULL,
	`original_path` text NOT NULL,
	`ocr_path` text,
	`page_count` integer,
	`received_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`letter_date` text,
	`doc_type` text,
	`sender_id` integer,
	`case_id` integer,
	`summary` text,
	`ocr_text` text,
	`ocr_status` text DEFAULT 'pending' NOT NULL,
	`analysis_status` text DEFAULT 'pending' NOT NULL,
	`origin` text DEFAULT 'ai' NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`sender_id`) REFERENCES `sender`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`case_id`) REFERENCES `case`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `document_sha256_unique` ON `document` (`sha256`);--> statement-breakpoint
CREATE INDEX `document_sender_idx` ON `document` (`sender_id`);--> statement-breakpoint
CREATE INDEX `document_case_idx` ON `document` (`case_id`);--> statement-breakpoint
CREATE TABLE `payment` (
	`id` integer PRIMARY KEY NOT NULL,
	`case_id` integer NOT NULL,
	`document_id` integer NOT NULL,
	`amount_cents` integer NOT NULL,
	`currency` text DEFAULT 'EUR' NOT NULL,
	`recipient` text NOT NULL,
	`iban` text,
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
CREATE INDEX `payment_case_idx` ON `payment` (`case_id`);--> statement-breakpoint
CREATE INDEX `payment_document_idx` ON `payment` (`document_id`);--> statement-breakpoint
CREATE INDEX `payment_due_date_idx` ON `payment` (`due_date`);--> statement-breakpoint
CREATE TABLE `sender` (
	`id` integer PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`normalized_name` text NOT NULL,
	`origin` text DEFAULT 'ai' NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sender_normalized_name_unique` ON `sender` (`normalized_name`);--> statement-breakpoint
CREATE TABLE `tag` (
	`id` integer PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`origin` text DEFAULT 'ai' NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tag_name_unique` ON `tag` (`name`);--> statement-breakpoint
CREATE TABLE `user_account` (
	`id` integer PRIMARY KEY NOT NULL,
	`username` text NOT NULL,
	`password_hash` text NOT NULL,
	`display_name` text NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_account_username_unique` ON `user_account` (`username`);