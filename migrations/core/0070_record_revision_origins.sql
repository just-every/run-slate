ALTER TABLE record_revisions ADD COLUMN origin TEXT;
ALTER TABLE structured_revisions ADD COLUMN origin TEXT;
CREATE INDEX structured_revisions_workspace_entity_time_idx
  ON structured_revisions(workspace_id, entity_kind, entity_id, created_at DESC, id DESC);
