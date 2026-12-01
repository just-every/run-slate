ALTER TABLE workspaces ADD COLUMN public_publishing_roles TEXT NOT NULL DEFAULT 'members' CHECK (public_publishing_roles IN ('members','owners'));
ALTER TABLE workspaces ADD COLUMN readable_export_roles TEXT NOT NULL DEFAULT 'members' CHECK (readable_export_roles IN ('members','owners'));
ALTER TABLE workspaces ADD COLUMN ai_roles TEXT NOT NULL DEFAULT 'members' CHECK (ai_roles IN ('members','owners'));
ALTER TABLE workspaces ADD COLUMN guest_invitation_roles TEXT NOT NULL DEFAULT 'members' CHECK (guest_invitation_roles IN ('members','owners'));

ALTER TABLE containers ADD COLUMN classification TEXT NOT NULL DEFAULT 'standard' CHECK (classification IN ('standard','confidential'));
ALTER TABLE containers ADD COLUMN confidential_public_links INTEGER NOT NULL DEFAULT 0 CHECK (confidential_public_links IN (0,1));
ALTER TABLE containers ADD COLUMN confidential_ai INTEGER NOT NULL DEFAULT 0 CHECK (confidential_ai IN (0,1));

CREATE TRIGGER core_acl_container_governance_update
AFTER UPDATE OF classification,confidential_public_links,confidential_ai ON containers
BEGIN UPDATE core_acl_epoch SET epoch=epoch+1 WHERE id=1; END;
