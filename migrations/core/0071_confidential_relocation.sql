-- A move into a blocked space revokes the address, including for archived
-- pages. A later exception or move cannot silently republish that address.
CREATE TRIGGER confidential_relocation_revoke_public_link
AFTER UPDATE OF container_id ON pages
WHEN OLD.container_id <> NEW.container_id AND EXISTS (
  SELECT 1 FROM containers
  WHERE id=NEW.container_id AND workspace_id=NEW.workspace_id
    AND classification='confidential' AND confidential_public_links=0
)
BEGIN
  UPDATE public_exposures SET revoked_at=NEW.updated_at
  WHERE page_id=NEW.id AND revoked_at IS NULL;
END;
