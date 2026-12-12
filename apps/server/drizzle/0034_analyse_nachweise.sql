ALTER TABLE `analysis_run` ADD `requested_model` text;--> statement-breakpoint
ALTER TABLE `document` ADD `ocr_sha256` text;--> statement-breakpoint
ALTER TABLE `document` ADD `analysis_dispatch` text;--> statement-breakpoint
UPDATE `analysis_run` SET `usage_partial` = 1
WHERE `input_tokens` IS NULL AND `output_tokens` IS NULL
  AND COALESCE(`error_code`, '') NOT IN (
    'file_too_large', 'file_invalid', 'file_missing', 'file_path_rejected',
    'file_protected', 'file_integrity', 'file_private',
    'auth', 'rate_limit', 'request_format'
  );--> statement-breakpoint
UPDATE `deleted_analysis_run` SET `usage_partial` = 1
WHERE `input_tokens` IS NULL AND `output_tokens` IS NULL;
