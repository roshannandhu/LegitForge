-- Keep non-identifying commercial totals when an enquiry and its personal records are erased.
-- This is not an invoice or a substitute for a separately required accounting record.
CREATE TABLE IF NOT EXISTS erased_quote_totals (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  subtotal INTEGER NOT NULL,
  tax_amount INTEGER NOT NULL,
  total_amount INTEGER NOT NULL,
  currency TEXT NOT NULL,
  amount_unit TEXT NOT NULL,
  approved_at TEXT,
  sent_at TEXT,
  erased_at TEXT NOT NULL
);

-- A short-lived, retryable queue prevents R2 deletion from preceding a failed D1 transaction.
CREATE TABLE IF NOT EXISTS erasure_file_queue (
  r2_key TEXT PRIMARY KEY,
  phone_normalized TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_erasure_file_queue_phone ON erasure_file_queue(phone_normalized);

-- The admin validates phone numbers; the database also prevents a race from assigning
-- one WhatsApp identity to two public team members. Existing missing numbers remain editable.
CREATE UNIQUE INDEX IF NOT EXISTS idx_team_members_whatsapp_identity
  ON team_members(REPLACE(whatsapp, '+', ''))
  WHERE whatsapp IS NOT NULL AND trim(whatsapp) != '';
