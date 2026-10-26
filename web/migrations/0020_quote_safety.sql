-- No legacy rate is considered approved without an explicit provenance review.
ALTER TABLE pricing_rules ADD COLUMN approval_status TEXT NOT NULL DEFAULT 'draft' CHECK (approval_status IN ('draft', 'approved', 'retired'));
ALTER TABLE pricing_rules ADD COLUMN source_ref TEXT;
ALTER TABLE pricing_rules ADD COLUMN review_at TEXT;
ALTER TABLE pricing_rules ADD COLUMN amount_unit TEXT NOT NULL DEFAULT 'major' CHECK (amount_unit IN ('major', 'minor'));

CREATE TABLE commercial_terms (
  id TEXT PRIMARY KEY,
  service_key TEXT NOT NULL REFERENCES service_catalog(key),
  version INTEGER NOT NULL CHECK (version > 0),
  approval_status TEXT NOT NULL DEFAULT 'draft' CHECK (approval_status IN ('draft', 'approved', 'retired')),
  terms_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (service_key, version)
);

ALTER TABLE quotations ADD COLUMN amount_unit TEXT NOT NULL DEFAULT 'major' CHECK (amount_unit IN ('major', 'minor'));
ALTER TABLE quotations ADD COLUMN content_hash TEXT;
ALTER TABLE quotations ADD COLUMN approved_content_hash TEXT;
ALTER TABLE quotations ADD COLUMN approved_version INTEGER;
ALTER TABLE quotations ADD COLUMN delivery_status TEXT NOT NULL DEFAULT 'pending' CHECK (delivery_status IN ('pending', 'sending', 'dispatched', 'failed', 'uncertain'));
ALTER TABLE quotations ADD COLUMN delivery_message_id TEXT;
ALTER TABLE quotations ADD COLUMN delivery_error TEXT;
ALTER TABLE quotations ADD COLUMN delivery_attempt_id TEXT;
ALTER TABLE quotations ADD COLUMN request_key TEXT;
CREATE UNIQUE INDEX idx_quotation_request ON quotations (request_key) WHERE request_key IS NOT NULL;

-- Issued snapshots are historical records. Revisions are new rows and require new approval.
CREATE TRIGGER quotations_immutable_snapshot BEFORE UPDATE OF project_id, customer_id, version, subtotal, tax_amount, total_amount, currency, scope_snapshot, pert_duration_days, expires_at, content_hash, amount_unit ON quotations
BEGIN
  SELECT RAISE(ABORT, 'Quotation snapshots are immutable; create a revised quotation');
END;

CREATE TRIGGER quotations_immutable_approval BEFORE UPDATE OF approved_by, approved_at, approved_content_hash, approved_version ON quotations
WHEN OLD.approved_content_hash IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'Quotation approval is immutable');
END;
