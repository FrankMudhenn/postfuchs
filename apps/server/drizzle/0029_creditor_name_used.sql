ALTER TABLE `document` ADD `creditor_name_used` integer DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE `document` SET `creditor_name_used` = 1 WHERE `creditor_id` IS NOT NULL;
