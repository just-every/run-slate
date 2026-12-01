-- Card pages keep source verification outside Slate's revision attestations.
ALTER TABLE pages ADD COLUMN guru_card_json TEXT CHECK (guru_card_json IS NULL OR (page_kind = 'page' AND json_valid(guru_card_json)));
