-- Migration 0025: Team Staff Active Authorization
-- Decouples staff authorization (is_active) from public website display (is_published).
-- All active, verified team members listed under Admin -> Team receive Business Admin AI.

ALTER TABLE team_members ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1;

-- Seed team_permissions for all currently verified active team members
INSERT INTO team_permissions (whatsapp, role, granted_by, granted_at)
SELECT REPLACE(whatsapp, '+', ''), 'admin', 'system_bootstrap', datetime('now')
FROM team_members
WHERE whatsapp IS NOT NULL AND TRIM(whatsapp) != ''
  -- never the studio's own WhatsApp line (Admin -> Company), compared in digits only
  AND REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(whatsapp, '+', ''), ' ', ''), '-', ''), '(', ''), ')', '') != COALESCE((
    SELECT REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(json_extract(data, '$.whatsapp'), '+', ''), ' ', ''), '-', ''), '(', ''), ')', '')
    FROM company WHERE id = 1 AND json_valid(data)), '')
ON CONFLICT(whatsapp) DO UPDATE SET role = 'admin', granted_by = 'system_bootstrap', granted_at = datetime('now');

