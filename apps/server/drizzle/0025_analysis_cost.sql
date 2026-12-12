CREATE TABLE `deleted_analysis_run` (
	`id` integer PRIMARY KEY NOT NULL,
	`month` text NOT NULL,
	`provider` text,
	`model` text,
	`input_tokens` integer,
	`output_tokens` integer,
	`cache_creation_input_tokens` integer,
	`cache_read_input_tokens` integer,
	`usage_partial` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE INDEX `deleted_analysis_run_month_idx` ON `deleted_analysis_run` (`month`);--> statement-breakpoint
ALTER TABLE `analysis_run` ADD `usage_partial` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX `analysis_run_started_idx` ON `analysis_run` (`started_at`);