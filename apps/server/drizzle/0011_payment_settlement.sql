ALTER TABLE `payment` ADD `settled_at` text;--> statement-breakpoint
ALTER TABLE `payment` ADD `note` text;--> statement-breakpoint
UPDATE `case` SET `status` = 'erledigt'
WHERE `origin` = 'ai'
  AND EXISTS (SELECT 1 FROM `payment` p WHERE p.`case_id` = `case`.`id`)
  AND NOT EXISTS (
    SELECT 1 FROM `payment` p WHERE p.`case_id` = `case`.`id` AND p.`status` = 'offen'
  );
