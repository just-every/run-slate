ALTER TABLE pages ADD COLUMN is_card INTEGER NOT NULL DEFAULT 0
  CHECK (is_card = 0 OR (is_card = 1 AND page_kind = 'page'));
