-- Letters from the "privat" inbox must never be sent to the AI: their analysis
-- status is always 'skipped'. New private rows get it automatically, any other
-- value is rejected.
CREATE TRIGGER document_private_skip_analysis AFTER INSERT ON document
WHEN new.source = 'privat' AND new.analysis_status <> 'skipped' BEGIN
  UPDATE document SET analysis_status = 'skipped' WHERE id = new.id;
END;
--> statement-breakpoint
CREATE TRIGGER document_private_no_analysis BEFORE UPDATE OF source, analysis_status ON document
WHEN new.source = 'privat' AND new.analysis_status <> 'skipped' BEGIN
  SELECT RAISE(ABORT, 'private documents are never analyzed');
END;
