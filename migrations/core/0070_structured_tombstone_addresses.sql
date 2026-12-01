-- Keep only the opaque URL components that disappear with the structured rows.
ALTER TABLE content_tombstones ADD COLUMN database_id TEXT;
ALTER TABLE content_tombstones ADD COLUMN record_database_id TEXT;
CREATE UNIQUE INDEX content_tombstones_database_address ON content_tombstones(workspace_id, database_id)
  WHERE database_id IS NOT NULL;
