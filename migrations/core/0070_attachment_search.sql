-- Attachment payloads share the derived search index. The reader's current
-- page revision determines whether an indexed file is still attached.
CREATE VIEW searchable_attachment_files AS
 SELECT * FROM files WHERE page_id IS NOT NULL AND deleted_at IS NULL AND content_type IN (
  'text/plain', 'text/markdown', 'text/csv', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
 );

INSERT INTO search_dirty(key,workspace_id,generation)
 SELECT 'attachment:'||id,workspace_id,hex(randomblob(16)) FROM searchable_attachment_files;

CREATE TRIGGER search_attachment_insert AFTER INSERT ON files
WHEN EXISTS(SELECT 1 FROM searchable_attachment_files WHERE id=NEW.id)
BEGIN
 INSERT INTO search_dirty VALUES('attachment:'||NEW.id,NEW.workspace_id,hex(randomblob(16)))
 ON CONFLICT(key) DO UPDATE SET workspace_id=excluded.workspace_id,generation=excluded.generation;
END;

CREATE TRIGGER search_attachment_update AFTER UPDATE OF page_id,workspace_id,storage_key,original_name,content_type,size_bytes,deleted_at ON files
BEGIN
 DELETE FROM search_text WHERE key='attachment:'||OLD.id;
 DELETE FROM search_dirty WHERE key='attachment:'||OLD.id;
 INSERT INTO search_dirty SELECT 'attachment:'||id,workspace_id,hex(randomblob(16)) FROM searchable_attachment_files WHERE id=NEW.id;
END;

CREATE TRIGGER search_attachment_delete AFTER DELETE ON files
BEGIN
 DELETE FROM search_text WHERE key='attachment:'||OLD.id;
 DELETE FROM search_dirty WHERE key='attachment:'||OLD.id;
END;
