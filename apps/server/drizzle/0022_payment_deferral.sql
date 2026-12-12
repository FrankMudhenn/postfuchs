ALTER TABLE `payment` ADD `deferred_until` text;--> statement-breakpoint
ALTER TABLE `payment` ADD `deferred_deadline_cleared` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `payment` ADD `deferred_at` text;--> statement-breakpoint
ALTER TABLE `payment` ADD `deferred_by_account_id` integer REFERENCES user_account(id);--> statement-breakpoint
ALTER TABLE `payment` ADD `deferred_note_id` integer;--> statement-breakpoint
ALTER TABLE `payment` ADD `deferred_previous` text;