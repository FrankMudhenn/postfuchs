ALTER TABLE `contract` ADD `category` text DEFAULT 'sonstiges' NOT NULL;--> statement-breakpoint
ALTER TABLE `contract` ADD `end_date` text;--> statement-breakpoint
ALTER TABLE `contract` ADD `notice_period` text;--> statement-breakpoint
ALTER TABLE `contract` ADD `next_premium_change` text;--> statement-breakpoint
ALTER TABLE `contract` ADD `ended_on` text;--> statement-breakpoint
ALTER TABLE `contract` ADD `user_fields` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `contract` ADD `uncertain_fields` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
UPDATE `contract` SET `category` = 'versicherung' WHERE `kind` = 'versicherung';
