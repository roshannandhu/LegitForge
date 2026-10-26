-- Migration 0026: columns for WhatsApp ownership verification (RETIRED before release).
-- The owner removed the VERIFY <code> step on 2026-10-26: WhatsApp staff are now the active Admin -> Team members, matched by the
-- sender's number (lib/staff-verification.ts). Nothing reads or writes these columns any more; the migration stays so the planned
-- sequence 0025-0027 (and the backup taken for it) is unchanged. Dropping them is a later, separate cleanup.
ALTER TABLE team_members ADD COLUMN whatsapp_verified_at TEXT;
ALTER TABLE team_members ADD COLUMN whatsapp_verify_hash TEXT;
ALTER TABLE team_members ADD COLUMN whatsapp_verify_expires TEXT;
ALTER TABLE team_members ADD COLUMN whatsapp_verify_attempts INTEGER NOT NULL DEFAULT 0;
