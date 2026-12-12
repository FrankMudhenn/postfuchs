ALTER TABLE `document` ADD `payment_dismissed_at` text;--> statement-breakpoint
ALTER TABLE `payment` ADD `user_fields` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `payment` ADD `iban_by_hand` integer DEFAULT false NOT NULL;