CREATE TABLE `filing_rule` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`sender_id` integer,
	`contract_id` integer,
	`doc_type` text,
	`tag_id` integer NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`last_filed_at` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`sender_id`) REFERENCES `sender`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`contract_id`) REFERENCES `contract`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`tag_id`) REFERENCES `tag`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "filing_rule_one_condition" CHECK(("filing_rule"."sender_id" IS NOT NULL) + ("filing_rule"."contract_id" IS NOT NULL) + ("filing_rule"."doc_type" IS NOT NULL) = 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `filing_rule_sender_unique` ON `filing_rule` (`sender_id`,`tag_id`) WHERE "filing_rule"."sender_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `filing_rule_contract_unique` ON `filing_rule` (`contract_id`,`tag_id`) WHERE "filing_rule"."contract_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `filing_rule_doc_type_unique` ON `filing_rule` (`doc_type`,`tag_id`) WHERE "filing_rule"."doc_type" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `filing_rule_tag_idx` ON `filing_rule` (`tag_id`);--> statement-breakpoint
CREATE TABLE `folder_removal` (
	`document_id` integer NOT NULL,
	`tag_id` integer NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	PRIMARY KEY(`document_id`, `tag_id`),
	FOREIGN KEY (`document_id`) REFERENCES `document`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`tag_id`) REFERENCES `tag`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `folder_removal_tag_idx` ON `folder_removal` (`tag_id`);--> statement-breakpoint
CREATE TABLE `folder_suggestion` (
	`document_id` integer NOT NULL,
	`tag_id` integer NOT NULL,
	PRIMARY KEY(`document_id`, `tag_id`),
	FOREIGN KEY (`document_id`) REFERENCES `document`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`tag_id`) REFERENCES `tag`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `folder_suggestion_tag_idx` ON `folder_suggestion` (`tag_id`);--> statement-breakpoint
CREATE TABLE `shelf` (
	`id` integer PRIMARY KEY NOT NULL,
	`set_up_at` text,
	CONSTRAINT "shelf_single_row" CHECK("shelf"."id" = 1)
);
--> statement-breakpoint
ALTER TABLE `document_tag` ADD `filed_by` text;--> statement-breakpoint
ALTER TABLE `document_tag` ADD `rule_id` integer REFERENCES filing_rule(id) ON DELETE cascade;--> statement-breakpoint
CREATE INDEX `document_tag_rule_idx` ON `document_tag` (`rule_id`);--> statement-breakpoint
ALTER TABLE `sender` ADD `folder_rule_declined_at` text;--> statement-breakpoint
ALTER TABLE `tag` ADD `shelf_position` integer;--> statement-breakpoint
ALTER TABLE `tag` ADD `color` text;--> statement-breakpoint
ALTER TABLE `tag` ADD `ai_filing` integer DEFAULT false NOT NULL;