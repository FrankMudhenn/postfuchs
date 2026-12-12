ALTER TABLE `document` ADD `analysis_dispatch_provider` text;--> statement-breakpoint
ALTER TABLE `document` ADD `analysis_dispatch_model` text;--> statement-breakpoint
-- #212, once: older versions could leave a letter that had already reached
-- the provider waiting or due for a retry, so it would go out again by
-- itself. Every letter that was ever sent and would now go out by itself
-- waits for a click instead. Sent means a shipment time, a finished analysis
-- or a stored attempt that did not fail on the PDF itself (as the letter page
-- tells it). Left alone: private letters, finished analyses, and letters the
-- provider refused for sure before reading them (balance, key, model): their
-- retry is safe, and a balance hold or the key notice stays as it was.
UPDATE `document` SET
  `analysis_status` = 'error',
  `analysis_error_code` = 'request_interrupted',
  `analysis_next_attempt_at` = NULL,
  `analysis_released_at` = NULL,
  `analysis_dispatch` = NULL
WHERE `source` = 'scan'
  AND (
    `analysis_status` IN ('pending', 'running')
    OR (`analysis_status` = 'error' AND `analysis_next_attempt_at` IS NOT NULL)
  )
  AND coalesce(`analysis_error_code`, '') NOT IN (
    'billing', 'auth', 'model_unavailable'
  )
  AND (
    `analysis_sent_at` IS NOT NULL
    OR `analyzed_at` IS NOT NULL
    OR EXISTS (
      SELECT 1 FROM `analysis_run`
      WHERE `analysis_run`.`document_id` = `document`.`id`
        AND coalesce(`analysis_run`.`error_code`, '') NOT IN (
          'file_too_large', 'file_invalid', 'file_missing',
          'file_path_rejected', 'file_protected', 'file_integrity'
        )
    )
  );
