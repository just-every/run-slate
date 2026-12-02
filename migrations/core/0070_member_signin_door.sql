-- rer's member door (`rer signin --as operator|EMAIL`). Slate keys its own email
-- links, so rer cannot write one: with the deployment's Cloudflare credentials it
-- writes one single-use grant naming an email here instead (token_hash is the
-- SHA-256 of the link token; the token itself is never stored), and Slate consumes
-- it natively at /auth/member-signin. Members stay in members; this is no account
-- or session table, only the grant.
CREATE TABLE oa_member_signins (
 id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, email TEXT NOT NULL,
 created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, consumed_at INTEGER
);
