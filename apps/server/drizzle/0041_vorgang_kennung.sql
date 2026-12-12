ALTER TABLE `case` ADD `create_request_id` text;--> statement-breakpoint
CREATE UNIQUE INDEX `case_create_request_id_unique` ON `case` (`create_request_id`);