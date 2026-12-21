-- Questions, stage 2: the local history of questions per account (with the
-- letters each entry names, so that purging a letter or making it private
-- removes the entries), and the step of each request to the provider.
CREATE TABLE `question_history` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`account_id` integer NOT NULL,
	`asked_at` text NOT NULL,
	`question` text NOT NULL,
	`outcome` text NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `user_account`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `question_history_account_idx` ON `question_history` (`account_id`,`id`);--> statement-breakpoint
CREATE TABLE `question_history_document` (
	`history_id` integer NOT NULL,
	`document_id` integer NOT NULL,
	PRIMARY KEY(`history_id`, `document_id`),
	FOREIGN KEY (`history_id`) REFERENCES `question_history`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `question_history_document_idx` ON `question_history_document` (`document_id`);--> statement-breakpoint
ALTER TABLE `question_run` ADD `step` text DEFAULT 'answer' NOT NULL;--> statement-breakpoint
ALTER TABLE `question_run` ADD `question_id` text;