CREATE TABLE automation_webhook_rejections (
  rule_id TEXT NOT NULL REFERENCES automation_rules(id),
  hour TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('unsigned', 'invalid-signature', 'replayed')),
  last_at TEXT NOT NULL,
  count INTEGER NOT NULL CHECK (count > 0),
  PRIMARY KEY (rule_id, hour, reason)
);
CREATE INDEX automation_webhook_rejections_hour ON automation_webhook_rejections(hour);
