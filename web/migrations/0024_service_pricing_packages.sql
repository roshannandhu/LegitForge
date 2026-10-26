-- Migration 0024: LegitForge V2 Structured Service Packages, Pricing Engine & Conversation Sessions
-- Explicitly starts in unpublished draft state (is_published = 0) awaiting owner approval.

-- 1. Structured Service Package Tiers
CREATE TABLE IF NOT EXISTS service_packages (
  id TEXT PRIMARY KEY,                          -- e.g. "LF-PKG-WEB-STATIC"
  service_key TEXT NOT NULL REFERENCES service_catalog(key),
  name TEXT NOT NULL,
  tier TEXT NOT NULL CHECK (tier IN ('starter', 'business', 'pro', 'enterprise', 'custom')),
  description TEXT NOT NULL,
  min_price INTEGER NOT NULL,                   -- In whole INR
  max_price INTEGER NOT NULL,                   -- In whole INR
  currency TEXT NOT NULL DEFAULT 'INR',
  included_features TEXT NOT NULL DEFAULT '[]', -- JSON array of strings
  excluded_features TEXT NOT NULL DEFAULT '[]', -- JSON array of strings
  is_published INTEGER NOT NULL DEFAULT 0,      -- DRAFT by default; owner approval required to publish
  version INTEGER NOT NULL DEFAULT 1,
  approved_by TEXT NOT NULL DEFAULT 'system',
  approval_status TEXT NOT NULL DEFAULT 'draft' CHECK (approval_status IN ('draft', 'approved', 'retired')),
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_service_packages_service ON service_packages(service_key, is_published, approval_status);

-- 2. Draft Template Packages (Unpublished, requiring owner review & pricing approval)
INSERT OR IGNORE INTO service_packages (id, service_key, name, tier, description, min_price, max_price, is_published, approval_status, notes, included_features, excluded_features) VALUES
('LF-PKG-WEB-STATIC', 'website', 'Static Website', 'starter', 'Fast responsive business website with up to 5 static pages and contact form', 15000, 25000, 0, 'draft', 'Draft proposal awaiting owner approval', '["Up to 5 Pages", "Mobile Responsive", "Contact Form", "Basic SEO", "Fast Hosting Setup"]', '["Custom CMS", "User Logins", "Payment Gateway"]'),
('LF-PKG-WEB-ANIMATED', 'website', 'Animated Business Website', 'business', 'Custom interactive website with animations, 5-8 pages, and CMS', 25000, 45000, 0, 'draft', 'Draft proposal awaiting owner approval', '["5-8 Pages", "Framer Motion Animations", "CMS Content Editing", "WhatsApp Integration", "Google Maps SEO"]', '["E-commerce Catalog", "Custom SaaS Database"]'),
('LF-PKG-WEB-ECOMMERCE', 'website', 'E-Commerce Website', 'pro', 'Online store with product catalog, payments, and order tracking', 40000, 75000, 0, 'draft', 'Draft proposal awaiting owner approval', '["Product Catalog", "Cart & Checkout", "Razorpay Payment Integration", "Order Notifications", "Admin Dashboard"]', '["Multi-vendor Marketplace"]'),
('LF-PKG-APP-CUSTOM', 'app', 'Custom Web Application', 'pro', 'Bespoke web applications, SaaS dashboards, customer portals, and internal workflows', 60000, 150000, 0, 'draft', 'Draft proposal awaiting owner approval', '["User Authentication", "Database Architecture", "Role-based Access", "API Integrations", "Analytics Dashboard"]', '[]'),
('LF-PKG-WA-AUTO', 'whatsapp', 'WhatsApp Business Automation', 'business', 'Intelligent customer enquiry flows, FAQs, lead routing, and native polls', 20000, 45000, 0, 'draft', 'Draft proposal awaiting owner approval', '["Inquiry Automation", "Interactive Polls", "CRM Lead Logging", "Team Escalation Alerts", "Audio Note Transcription"]', '[]'),
('LF-PKG-N8N-AUTO', 'n8n', 'n8n Workflow Automation', 'business', 'Integration pipelines between forms, CRMs, WhatsApp, sheets, and webhooks', 15000, 35000, 0, 'draft', 'Draft proposal awaiting owner approval', '["Multi-app Integration", "Automated Triggers", "Error Handling & Retries", "Self-hosted Deployment"]', '[]'),
('LF-PKG-SEO-LOCAL', 'seo', 'Search Engine Optimization', 'starter', 'Technical SEO audit, Google Business Profile ranking, and keyword optimization', 12000, 25000, 0, 'draft', 'Draft proposal awaiting owner approval', '["Google Business Profile Audit", "Local Search Optimization", "Speed Optimization", "Keyword Research"]', '[]'),
('LF-PKG-NFC-CARDS', 'nfc', 'Smart NFC Solutions', 'starter', 'Custom-branded NFC smart business cards and review counter tags with web profile', 1999, 4999, 0, 'draft', 'Draft proposal awaiting owner approval', '["Physical NFC Card / Tag", "Custom Landing Profile", "Tap-to-Connect", "Google Review Shortcut"]', '[]'),
('LF-PKG-SIGNAGE-MR', 'signage', 'MR Signage Cloud Solution', 'business', 'Cloud-managed digital signage for Android TVs, tablets, and commercial displays', 1500, 3000, 0, 'draft', 'Draft proposal awaiting owner approval', '["Cloud CMS Access", "Android TV App", "Remote Playlist Scheduling", "Multi-screen Management"]', '["Display Hardware Included"]');

-- 3. Persistent Conversation Sessions
CREATE TABLE IF NOT EXISTS conversation_sessions (
  wa_id TEXT PRIMARY KEY,
  role TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'owner', 'admin', 'team')),
  current_lang TEXT NOT NULL DEFAULT 'en',     -- 9 dialect codes: en, ml, mg, hi, hg, kn, kg, ta, tg
  current_goal TEXT,                           -- e.g. 'meeting_scheduling', 'pricing_inquiry', 'project_scoping'
  active_project_id TEXT,
  last_intent TEXT,
  pending_action TEXT,                         -- e.g. 'awaiting_price_confirm', 'awaiting_meeting_time'
  pending_payload TEXT,                        -- JSON data for pending action
  entities TEXT NOT NULL DEFAULT '{}',         -- JSON tracked entities (names, services, amounts)
  recent_turns TEXT NOT NULL DEFAULT '[]',     -- JSON array of last 8 turns: [{role, text, at}]
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_conv_sessions_updated ON conversation_sessions(updated_at);
