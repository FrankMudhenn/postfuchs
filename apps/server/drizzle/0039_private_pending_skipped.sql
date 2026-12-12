-- Letters from the "privat" inbox are never analyzed (0002). A private letter
-- stored before 0002 kept the default status 'pending' and showed as waiting
-- for the analysis forever, although the queue never takes it (#162). Only
-- that status moves to 'skipped'; a private letter with any other status
-- keeps it.
UPDATE `document` SET `analysis_status` = 'skipped'
WHERE `source` = 'privat' AND `analysis_status` = 'pending';
