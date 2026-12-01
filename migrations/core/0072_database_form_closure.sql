-- Keep the last publication timestamp when a form is closed or restored.
ALTER TABLE database_forms ADD COLUMN closed_at TEXT;
