CREATE TABLE database_forms (
  id TEXT PRIMARY KEY NOT NULL,
  database_id TEXT NOT NULL UNIQUE REFERENCES databases(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  publisher_member_id TEXT NOT NULL REFERENCES members(id),
  title TEXT NOT NULL,
  audience TEXT NOT NULL CHECK (audience IN ('members', 'guests', 'anonymous')),
  guest_ids_json TEXT NOT NULL CHECK (json_valid(guest_ids_json)),
  questions_json TEXT NOT NULL CHECK (json_valid(questions_json)),
  published_at TEXT,
  revision_id TEXT NOT NULL
);

CREATE TRIGGER import_native_database_forms_insert AFTER INSERT ON database_forms
BEGIN INSERT INTO import_native_epoch(id,revision,seal) VALUES(1,1,NULL) ON CONFLICT(id) DO UPDATE SET revision=revision+1,seal=NULL; END;
CREATE TRIGGER import_native_database_forms_update AFTER UPDATE ON database_forms
BEGIN INSERT INTO import_native_epoch(id,revision,seal) VALUES(1,1,NULL) ON CONFLICT(id) DO UPDATE SET revision=revision+1,seal=NULL; END;
CREATE TRIGGER import_native_database_forms_delete AFTER DELETE ON database_forms
BEGIN INSERT INTO import_native_epoch(id,revision,seal) VALUES(1,1,NULL) ON CONFLICT(id) DO UPDATE SET revision=revision+1,seal=NULL; END;
