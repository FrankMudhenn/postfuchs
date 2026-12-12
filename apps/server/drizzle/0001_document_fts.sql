CREATE VIRTUAL TABLE document_fts USING fts5(
  summary,
  ocr_text,
  original_file_name,
  content='document',
  content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);
--> statement-breakpoint
CREATE TRIGGER document_fts_insert AFTER INSERT ON document BEGIN
  INSERT INTO document_fts(rowid, summary, ocr_text, original_file_name)
  VALUES (new.id, new.summary, new.ocr_text, new.original_file_name);
END;
--> statement-breakpoint
CREATE TRIGGER document_fts_delete AFTER DELETE ON document BEGIN
  INSERT INTO document_fts(document_fts, rowid, summary, ocr_text, original_file_name)
  VALUES ('delete', old.id, old.summary, old.ocr_text, old.original_file_name);
END;
--> statement-breakpoint
CREATE TRIGGER document_fts_update AFTER UPDATE OF id, summary, ocr_text, original_file_name ON document BEGIN
  INSERT INTO document_fts(document_fts, rowid, summary, ocr_text, original_file_name)
  VALUES ('delete', old.id, old.summary, old.ocr_text, old.original_file_name);
  INSERT INTO document_fts(rowid, summary, ocr_text, original_file_name)
  VALUES (new.id, new.summary, new.ocr_text, new.original_file_name);
END;
--> statement-breakpoint
INSERT INTO document_fts(document_fts) VALUES ('rebuild');
