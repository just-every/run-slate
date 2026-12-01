-- A version owns its R2 object. The first file keeps its existing ID and URL.
ALTER TABLE files ADD COLUMN attachment_id TEXT;
ALTER TABLE files ADD COLUMN attachment_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE files ADD COLUMN content_sha256 TEXT;
ALTER TABLE files ADD COLUMN uploaded_by_member_id TEXT;
ALTER TABLE files ADD COLUMN version_note TEXT;

CREATE UNIQUE INDEX files_attachment_version_idx ON files(COALESCE(attachment_id,id),attachment_version);
CREATE INDEX files_page_name_idx ON files(workspace_id,page_id,original_name) WHERE deleted_at IS NULL;

-- Omitted entries denote version one, including in pre-upgrade snapshots.
ALTER TABLE page_revisions ADD COLUMN attachment_versions_json TEXT NOT NULL DEFAULT '{}';
