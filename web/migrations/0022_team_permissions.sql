-- Explicit operational permissions are separate from public job titles and alert recipients.
CREATE TABLE IF NOT EXISTS team_permissions (
  whatsapp TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('admin', 'sales', 'pm', 'marketing', 'viewer')),
  granted_by TEXT NOT NULL,
  granted_at TEXT NOT NULL DEFAULT (datetime('now'))
);
