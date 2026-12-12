CREATE TABLE `transfer` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`amount_cents` integer NOT NULL,
	`currency` text DEFAULT 'EUR' NOT NULL,
	`paid_at` text,
	`note` text,
	`iban` text,
	`sender_id` integer NOT NULL,
	`created_at` text NOT NULL,
	`created_by_account_id` integer,
	FOREIGN KEY (`sender_id`) REFERENCES `sender`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by_account_id`) REFERENCES `user_account`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `transfer_sender_idx` ON `transfer` (`sender_id`);--> statement-breakpoint
ALTER TABLE `payment` ADD `transfer_id` integer REFERENCES transfer(id);--> statement-breakpoint
CREATE INDEX `payment_transfer_idx` ON `payment` (`transfer_id`);