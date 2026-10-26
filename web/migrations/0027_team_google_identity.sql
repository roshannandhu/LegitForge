-- Migration 0027: the Google account behind each Admin -> Team member (Website Admin sign-in).
-- A person may sign in to /admin when an ACTIVE team_members row has their (lower-cased) Google email. The first
-- sign-in binds the account's stable Google id (google_sub); a different account with the same email is refused
-- after that. Changing the email clears google_sub and google_linked_at. Separate from the WhatsApp verification
-- of migration 0026 on purpose. The ADMIN_EMAILS secret stays as break-glass access; D1 admin_emails (0006) no
-- longer grants sign-in (its rows stay, legacy, delete only).
ALTER TABLE team_members ADD COLUMN google_email TEXT;
ALTER TABLE team_members ADD COLUMN google_sub TEXT;
ALTER TABLE team_members ADD COLUMN google_linked_at TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_team_members_google_email ON team_members(lower(google_email)) WHERE google_email IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_team_members_google_sub ON team_members(google_sub) WHERE google_sub IS NOT NULL;
