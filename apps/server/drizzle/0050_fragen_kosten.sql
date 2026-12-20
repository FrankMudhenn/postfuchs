-- Questions about the letters: only what each question cost, never the
-- question, the answer or the letters that went along.
CREATE TABLE `question_run` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`started_at` text NOT NULL,
	`finished_at` text NOT NULL,
	`outcome` text NOT NULL,
	`error_code` text,
	`provider` text NOT NULL,
	`model` text,
	`requested_model` text NOT NULL,
	`input_tokens` integer,
	`output_tokens` integer,
	`cache_creation_input_tokens` integer,
	`cache_read_input_tokens` integer,
	`usage_partial` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE INDEX `question_run_started_idx` ON `question_run` (`started_at`);