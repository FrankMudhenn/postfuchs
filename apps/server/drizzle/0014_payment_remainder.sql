ALTER TABLE `payment` ADD `remainder_cents` integer;--> statement-breakpoint
ALTER TABLE `payment` ADD `remainder_basis_cents` integer;--> statement-breakpoint
ALTER TABLE `payment` ADD `remainder_confirmed_at` text;--> statement-breakpoint
ALTER TABLE `payment` ADD `remainder_confirmed_by_account_id` integer REFERENCES user_account(id);