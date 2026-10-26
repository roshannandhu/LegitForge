/**
 * LegitForge AI Business OS — Phase 8: Multi-Project CRM & Isolation
 * 
 * Decouples Customers from Projects:
 *   1 Customer -> Many Projects -> Many Requirements -> Many Quotes
 * Ensures that deleting, resetting, or updating Project A never damages Project B
 * or wipes customer history.
 */

export interface Customer {
  id: string;
  wa_id: string;
  phone: string;
  display_name: string;
  preferred_lang: string;
  created_at: string;
  updated_at: string;
}

export interface CustomerProject {
  id: string;
  customer_id: string;
  service_key: string;
  title: string;
  status: 'discovery' | 'scoping' | 'estimating' | 'awaiting_approval' | 'quoted' | 'negotiation' | 'won' | 'lost' | 'in_delivery' | 'completed';
  brief_summary: string | null;
  budget_stated: string | null;
  timeline_stated: string | null;
  readiness_score: number;
  created_at: string;
  updated_at: string;
}

export interface ProjectRequirement {
  id: string;
  project_id: string;
  field_key: string;
  field_value: string;
  state: 'mentioned' | 'suggested' | 'requested' | 'confirmed' | 'rejected' | 'changed';
  confidence: number;
  source_wamid: string | null;
  created_at: string;
  updated_at: string;
}

export function generateCustomerId(counter = 1): string {
  return `LF-C-${String(counter).padStart(4, '0')}`;
}

export function generateProjectId(counter = 1): string {
  return `LF-P-${String(counter).padStart(4, '0')}`;
}

/**
 * Idempotently fetches an existing customer or creates a new one
 */
export async function getOrCreateCustomer(
  db: D1Database,
  phone: string,
  displayName?: string,
  preferredLang = 'en'
): Promise<Customer> {
  const normPhone = phone.replace(/\D/g, '');
  if (!/^[1-9]\d{9,14}$/.test(normPhone)) throw new Error('A valid customer phone is required.');

  const existing = await db.prepare(
    'SELECT * FROM customers WHERE wa_id = ? OR phone = ?'
  ).bind(normPhone, normPhone).first<Customer>();

  if (existing) {
    if (displayName && existing.display_name !== displayName) {
      await db.prepare(
        "UPDATE customers SET display_name = ?, updated_at = datetime('now') WHERE id = ?"
      ).bind(displayName, existing.id).run();
      existing.display_name = displayName;
    }
    return existing;
  }

  const nowIso = new Date().toISOString();
  const name = displayName || `Client ${normPhone.slice(-4)}`;

  // Allocate in the INSERT, so concurrent creates and deletion gaps cannot reuse an ID.
  const created = await db.prepare(`
    INSERT INTO customers (id, wa_id, phone, display_name, preferred_lang, created_at, updated_at)
    SELECT 'LF-C-' || printf('%04d', coalesce(max(CAST(substr(id, 6) AS INTEGER)), 0) + 1), ?, ?, ?, ?, ?, ?
    FROM customers WHERE id GLOB 'LF-C-[0-9]*'
    ON CONFLICT(wa_id) DO NOTHING
    RETURNING *
  `).bind(normPhone, normPhone, name, preferredLang, nowIso, nowIso).first<Customer>();
  if (created) return created;
  const winner = await db.prepare('SELECT * FROM customers WHERE wa_id = ?').bind(normPhone).first<Customer>();
  if (!winner) throw new Error('Customer creation did not persist.');
  return winner;
}

/**
 * Gets the active project for a customer (or optionally for a specific service)
 */
export async function getActiveProject(
  db: D1Database,
  customerId: string,
  serviceKey?: string
): Promise<CustomerProject | null> {
  const activeStatuses = "('discovery', 'scoping', 'estimating', 'awaiting_approval', 'quoted', 'negotiation', 'in_delivery')";

  let query = `SELECT * FROM customer_projects WHERE customer_id = ? AND status IN ${activeStatuses}`;
  const bindings: string[] = [customerId];

  if (serviceKey) {
    query += ' AND service_key = ?';
    bindings.push(serviceKey);
  }

  query += ' ORDER BY created_at DESC LIMIT 1';

  return db.prepare(query).bind(...bindings).first<CustomerProject>();
}

/**
 * Creates a new project for a customer without modifying existing ones
 */
export async function createCustomerProject(
  db: D1Database,
  customerId: string,
  serviceKey: string,
  title: string,
  briefSummary?: string
): Promise<CustomerProject> {
  const nowIso = new Date().toISOString();

  const project = await db.prepare(`
    INSERT INTO customer_projects (
      id, customer_id, service_key, title, status, brief_summary, readiness_score, created_at, updated_at
    ) SELECT 'LF-P-' || printf('%04d', coalesce(max(CAST(substr(id, 6) AS INTEGER)), 0) + 1), ?, ?, ?, 'discovery', ?, 0.0, ?, ?
      FROM customer_projects WHERE id GLOB 'LF-P-[0-9]*'
      RETURNING *
  `).bind(customerId, serviceKey, title, briefSummary || null, nowIso, nowIso).first<CustomerProject>();
  if (!project) throw new Error('Project creation did not persist.');
  return project;
}

/**
 * Archives or closes a project safely without touching customer record or other projects
 */
export async function closeCustomerProject(
  db: D1Database,
  projectId: string,
  status: 'won' | 'lost' | 'completed' = 'completed'
): Promise<boolean> {
  const nowIso = new Date().toISOString();
  const res = await db.prepare(
    'UPDATE customer_projects SET status = ?, updated_at = ? WHERE id = ?'
  ).bind(status, nowIso, projectId).run();
  return !!res.success && res.meta.changes === 1;
}

/**
 * Upserts a structured requirement for a project
 */
export async function saveProjectRequirement(
  db: D1Database,
  projectId: string,
  fieldKey: string,
  fieldValue: string,
  state: 'mentioned' | 'suggested' | 'requested' | 'confirmed' | 'rejected' | 'changed' = 'confirmed',
  confidence = 1.0,
  sourceWamid?: string
): Promise<void> {
  const id = `${projectId}_${fieldKey}`;
  const nowIso = new Date().toISOString();

  await db.prepare(`
    INSERT INTO project_requirements (
      id, project_id, field_key, field_value, state, confidence, source_wamid, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      field_value = excluded.field_value,
      state = excluded.state,
      confidence = excluded.confidence,
      source_wamid = coalesce(excluded.source_wamid, project_requirements.source_wamid),
      updated_at = excluded.updated_at
  `).bind(id, projectId, fieldKey, fieldValue, state, confidence, sourceWamid || null, nowIso, nowIso).run();
}

/**
 * Retrieves all requirements for a project as a clean key-value dictionary
 */
export async function getProjectRequirementsMap(
  db: D1Database,
  projectId: string
): Promise<Record<string, string>> {
  const rows = await db.prepare(
    "SELECT field_key, field_value FROM project_requirements WHERE project_id = ? AND state IN ('confirmed', 'requested')"
  ).bind(projectId).all<{ field_key: string; field_value: string }>();

  const out: Record<string, string> = {};
  for (const r of rows.results) {
    Object.defineProperty(out, r.field_key, { value: r.field_value, enumerable: true, configurable: true, writable: true });
  }
  return out;
}
