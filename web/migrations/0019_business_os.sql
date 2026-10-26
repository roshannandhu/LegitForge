-- Migration 0019: LegitForge AI Business OS - Central Business Brain, Multi-Project CRM, Quotations, Meetings & Governance
-- Cloudflare D1 additive schema for services, pricing rules, customer multi-projects, quotations, scheduling and consent.

-- 1. Authoritative Service Catalog
CREATE TABLE IF NOT EXISTS service_catalog (
  key TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  pricing_model TEXT NOT NULL CHECK (pricing_model IN ('fixed_package', 'component_estimate', 'custom_quote')),
  discovery_schema TEXT NOT NULL DEFAULT '{}',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 2. Approved Pricing Rules & Rate Cards
CREATE TABLE IF NOT EXISTS pricing_rules (
  id TEXT PRIMARY KEY,
  service_key TEXT NOT NULL REFERENCES service_catalog(key),
  component_key TEXT NOT NULL,
  component_name TEXT NOT NULL,
  rate_type TEXT NOT NULL CHECK (rate_type IN ('fixed', 'per_page', 'per_screen', 'monthly_subscription', 'add_on')),
  base_amount INTEGER NOT NULL,                 -- Amount in whole INR
  currency TEXT NOT NULL DEFAULT 'INR',
  tax_rate REAL NOT NULL DEFAULT 0,             -- Applicability requires separately approved terms
  is_active INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 1,
  approved_by TEXT NOT NULL DEFAULT '',
  notes TEXT,
  effective_from TEXT NOT NULL DEFAULT (datetime('now')),
  effective_until TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_pricing_rules_active ON pricing_rules (service_key, is_active, version);

-- 3. Customers (1 Customer -> Many Projects)
CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,                          -- "LF-C-XXXX"
  wa_id TEXT UNIQUE NOT NULL,                   -- Normalized WhatsApp ID
  phone TEXT,
  display_name TEXT,
  preferred_lang TEXT NOT NULL DEFAULT 'en',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers (phone);

-- 4. Customer Projects (Multi-Project Support)
CREATE TABLE IF NOT EXISTS customer_projects (
  id TEXT PRIMARY KEY,                          -- "LF-P-XXXX"
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  service_key TEXT NOT NULL REFERENCES service_catalog(key),
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'discovery'
    CHECK (status IN ('discovery', 'scoping', 'estimating', 'awaiting_approval', 'quoted', 'negotiation', 'won', 'lost', 'in_delivery', 'completed')),
  brief_summary TEXT,
  budget_stated TEXT,
  timeline_stated TEXT,
  readiness_score REAL NOT NULL DEFAULT 0.0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_customer_projects_status ON customer_projects (customer_id, status);

-- 5. Structured Project Requirements
CREATE TABLE IF NOT EXISTS project_requirements (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES customer_projects(id) ON DELETE CASCADE,
  field_key TEXT NOT NULL,
  field_value TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'confirmed'
    CHECK (state IN ('mentioned', 'suggested', 'requested', 'confirmed', 'rejected', 'changed')),
  confidence REAL NOT NULL DEFAULT 1.0,
  source_wamid TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_project_requirements_proj ON project_requirements (project_id, field_key);

-- 6. Formal Quotations & Approval Versions
CREATE TABLE IF NOT EXISTS quotations (
  id TEXT PRIMARY KEY,                          -- "LF-Q-YYYY-XXXX"
  project_id TEXT NOT NULL REFERENCES customer_projects(id) ON DELETE RESTRICT,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'awaiting_approval', 'approved', 'rejected', 'pdf_ready', 'sent', 'accepted', 'declined', 'expired')),
  subtotal INTEGER NOT NULL,
  tax_amount INTEGER NOT NULL,
  total_amount INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  scope_snapshot TEXT NOT NULL DEFAULT '{}',
  pert_duration_days INTEGER,
  pdf_r2_key TEXT,
  approved_by TEXT,
  approved_at TEXT,
  sent_at TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_quotations_proj ON quotations (project_id, version);
CREATE INDEX IF NOT EXISTS idx_quotations_status ON quotations (status);

-- 7. Meeting Reservations & Availability
CREATE TABLE IF NOT EXISTS meeting_reservations (
  id TEXT PRIMARY KEY,                          -- "LF-M-XXXX"
  project_id TEXT REFERENCES customer_projects(id),
  customer_id TEXT NOT NULL REFERENCES customers(id),
  format TEXT NOT NULL DEFAULT 'google_meet'
    CHECK (format IN ('google_meet', 'phone_call', 'whatsapp_call')),
  assigned_team_member TEXT NOT NULL,
  start_at TEXT NOT NULL,
  end_at TEXT NOT NULL,
  google_event_id TEXT,
  meet_link TEXT,
  status TEXT NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested', 'team_polling', 'offered_to_client', 'confirmed', 'cancelled', 'completed', 'no_show')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_meeting_res_time ON meeting_reservations (start_at, status);

-- 8. Marketing Consent & Suppression Ledger
CREATE TABLE IF NOT EXISTS contact_consent (
  id TEXT PRIMARY KEY,
  phone_normalized TEXT UNIQUE NOT NULL,
  consent_status TEXT NOT NULL DEFAULT 'missing'
    CHECK (consent_status IN ('consented', 'missing', 'opted_out', 'suppressed')),
  consent_source TEXT NOT NULL DEFAULT 'import',
  consent_scope TEXT NOT NULL DEFAULT 'all',
  consented_at TEXT,
  opted_out_at TEXT,
  evidence_ref TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_contact_consent_phone ON contact_consent (phone_normalized, consent_status);

-- 9. Marketing Campaigns
CREATE TABLE IF NOT EXISTS marketing_campaigns (
  id TEXT PRIMARY KEY,                          -- "LF-CAM-XXXX"
  title TEXT NOT NULL,
  service_key TEXT NOT NULL REFERENCES service_catalog(key),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'approved', 'scheduled', 'sending', 'completed', 'paused', 'cancelled')),
  target_scope TEXT NOT NULL DEFAULT 'all',
  asset_r2_key TEXT,
  message_template TEXT NOT NULL,
  send_count INTEGER NOT NULL DEFAULT 0,
  optout_count INTEGER NOT NULL DEFAULT 0,
  approved_by TEXT,
  scheduled_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 10. Append-Only Security & Operations Audit Log
CREATE TABLE IF NOT EXISTS audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_identity TEXT NOT NULL,
  actor_role TEXT NOT NULL DEFAULT 'system',
  action_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  before_state TEXT,
  after_state TEXT,
  ip_address TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_audit_events_action ON audit_events (action_type, created_at);

-- Initial Seed Data: Service Catalog
INSERT OR IGNORE INTO service_catalog (key, title, category, description, pricing_model, sort_order) VALUES
('website', 'Website Development', 'Development', 'Business websites, landing pages and editable content', 'component_estimate', 1),
('app', 'Web Applications', 'Development', 'Custom web apps, portals, booking systems and internal dashboards', 'component_estimate', 2),
('quote', 'Quotation & Warranty Systems', 'Software', 'Quotation generators, digital quote links and QR warranty lookup', 'component_estimate', 3),
('whatsapp', 'WhatsApp Automation', 'Automation', 'Intelligent customer enquiry flows, FAQs and booking bots', 'component_estimate', 4),
('n8n', 'n8n Workflow Automation', 'Automation', 'Integration pipelines between forms, sheets, CRMs and business apps', 'component_estimate', 5),
('seo', 'Search Engine Optimization', 'Marketing', 'Local Google Maps optimization, technical SEO and search visibility', 'custom_quote', 6),
('nfc', 'NFC Cards & Tags', 'Hardware', 'Smart NFC business cards and counter review tags', 'fixed_package', 7),
('signage', 'MR Signage (Digital Signage)', 'Digital Signage', 'Cloud digital signage subscription for Android TV and tablets', 'fixed_package', 8);

-- Commercial pricing must be created and explicitly approved with provenance; no rate seeds.
