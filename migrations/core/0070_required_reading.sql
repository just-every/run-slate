CREATE TABLE required_reading_assignments (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  page_id TEXT NOT NULL REFERENCES pages(id),
  sender_member_id TEXT REFERENCES members(id),
  group_id TEXT NOT NULL,
  group_name TEXT NOT NULL,
  due_at TEXT NOT NULL,
  reminders_paused INTEGER NOT NULL DEFAULT 0 CHECK (reminders_paused IN (0, 1))
);
CREATE INDEX required_reading_workspace_due ON required_reading_assignments(workspace_id, due_at, id);
CREATE INDEX required_reading_page ON required_reading_assignments(page_id);

CREATE TABLE required_reading_recipients (
  assignment_id TEXT NOT NULL REFERENCES required_reading_assignments(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id),
  acknowledgment_revision_id TEXT,
  reminder_handled INTEGER NOT NULL DEFAULT 0 CHECK (reminder_handled IN (0, 1)),
  PRIMARY KEY (assignment_id, member_id)
);
CREATE INDEX required_reading_member ON required_reading_recipients(member_id);
