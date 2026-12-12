-- Sprache des Haushalts (#133): at most one row with the language the
-- analysis writes summaries, subjects, keywords and task titles in.
-- Without a row the language is German, as before.
CREATE TABLE `household_settings` (
	`id` integer PRIMARY KEY NOT NULL,
	`language` text DEFAULT 'de' NOT NULL,
	CONSTRAINT "household_settings_single_row" CHECK("household_settings"."id" = 1)
);
