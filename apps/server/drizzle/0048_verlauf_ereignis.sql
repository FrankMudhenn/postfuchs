-- Verlauf in jeder Sprache (#133): entries PostFuchs writes itself also store
-- the event and its values. Only adds columns; existing rows keep NULL and
-- their German text, and the full-text search over text stays as it is.
ALTER TABLE `note` ADD `event` text;--> statement-breakpoint
ALTER TABLE `note` ADD `event_params` text;