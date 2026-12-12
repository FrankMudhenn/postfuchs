CREATE TABLE `sender_alias` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`sender_id` integer NOT NULL,
	`name` text NOT NULL,
	`normalized_name` text NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`sender_id`) REFERENCES `sender`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sender_alias_normalized_name_unique` ON `sender_alias` (`normalized_name`);--> statement-breakpoint
CREATE INDEX `sender_alias_sender_idx` ON `sender_alias` (`sender_id`);--> statement-breakpoint
CREATE TABLE `sender_iban` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`sender_id` integer NOT NULL,
	`iban` text NOT NULL,
	`confirmed_at` text NOT NULL,
	`confirmed_by_account_id` integer,
	FOREIGN KEY (`sender_id`) REFERENCES `sender`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`confirmed_by_account_id`) REFERENCES `user_account`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sender_iban_unique` ON `sender_iban` (`sender_id`,`iban`);--> statement-breakpoint
CREATE TABLE `sender_reference` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`sender_id` integer NOT NULL,
	`kind` text NOT NULL,
	`value` text NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`sender_id`) REFERENCES `sender`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `sender_reference_sender_idx` ON `sender_reference` (`sender_id`);--> statement-breakpoint
CREATE TABLE `sender_suggestion_dismissed` (
	`sender_id` integer NOT NULL,
	`other_sender_id` integer NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	PRIMARY KEY(`sender_id`, `other_sender_id`),
	FOREIGN KEY (`sender_id`) REFERENCES `sender`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`other_sender_id`) REFERENCES `sender`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "sender_suggestion_dismissed_order" CHECK("sender_suggestion_dismissed"."sender_id" < "sender_suggestion_dismissed"."other_sender_id")
);
--> statement-breakpoint
CREATE INDEX `sender_suggestion_dismissed_other_idx` ON `sender_suggestion_dismissed` (`other_sender_id`);--> statement-breakpoint
ALTER TABLE `document` ADD `sender_name_read` text;--> statement-breakpoint
ALTER TABLE `document` ADD `creditor_id` integer REFERENCES sender(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE `document` ADD `creditor_name_read` text;--> statement-breakpoint
ALTER TABLE `sender` ADD `kind` text;--> statement-breakpoint
ALTER TABLE `sender` ADD `address` text;--> statement-breakpoint
ALTER TABLE `sender` ADD `phone` text;--> statement-breakpoint
ALTER TABLE `sender` ADD `email` text;--> statement-breakpoint
ALTER TABLE `sender` ADD `website` text;--> statement-breakpoint
ALTER TABLE `sender` ADD `notes` text;--> statement-breakpoint
ALTER TABLE `sender` ADD `user_fields` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `sender` ADD `detail_dates` text DEFAULT '{}' NOT NULL;--> statement-breakpoint
-- Letters analysed before #19: the spelling read is the sender's name (the
-- analysis matched the sender by exactly this normalised name). Letters whose
-- sender was set by hand keep none.
UPDATE `document` SET `sender_name_read` = (
  SELECT `name` FROM `sender` WHERE `sender`.`id` = `document`.`sender_id`
) WHERE `sender_id` IS NOT NULL
  AND 'sender' NOT IN (SELECT value FROM json_each(`document`.`user_fields`));
