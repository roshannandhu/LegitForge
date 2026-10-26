import { validateCommercialTerms, type ServiceCommercialTerms } from './business-brain';
import { toMinor, rateBasisPoints } from './money';

/** Who acted, as the audit trail records it: the strict owner (founder) or any other active team admin. */
export type ActorRole = 'owner' | 'admin';

export interface ApprovedRateInput {
  service: string; component: string; name: string; amount: number; currency: string;
  rateType: 'fixed' | 'add_on' | 'monthly_subscription' | 'per_page' | 'per_screen';
  taxRate: number; source: string; effectiveFrom: string; reviewAt: string;
}

/** Callers supply an authenticated owner, never an identity taken from the submitted form. */
export async function publishBusinessRate(db: D1Database, actor: string, input: ApprovedRateInput, now = Date.now()) {
  if (!actor || !/^[a-z][a-z0-9_]{0,63}$/.test(input.component) || !input.name.trim() || input.name.length > 120 || !input.source.trim() || input.source.length > 500) throw new Error('A component, name and approval source are required.');
  if (!['fixed', 'add_on', 'monthly_subscription', 'per_page', 'per_screen'].includes(input.rateType)) throw new Error('Unsupported rate type.');
  if (!Number.isFinite(Date.parse(input.effectiveFrom)) || !Number.isFinite(Date.parse(input.reviewAt)) || Date.parse(input.reviewAt) <= now || Date.parse(input.reviewAt) <= Date.parse(input.effectiveFrom)) throw new Error('Set valid effective and future review dates.');
  rateBasisPoints(input.taxRate);
  const amount = toMinor(input.amount, input.currency);
  if (!await db.prepare('SELECT key FROM service_catalog WHERE key = ? AND is_active = 1').bind(input.service).first()) throw new Error('Choose an active service.');
  const id = `rate-${crypto.randomUUID()}`;
  await db.batch([
    db.prepare(`INSERT INTO pricing_rules (id,service_key,component_key,component_name,rate_type,base_amount,currency,tax_rate,version,approved_by,effective_from,approval_status,source_ref,review_at,amount_unit)
      SELECT ?,?,?,?,?,?,?,?,COALESCE(MAX(version),0)+1,?,?,'approved',?,?,'minor' FROM pricing_rules WHERE service_key = ? AND component_key = ?`)
      .bind(id,input.service,input.component,input.name.trim(),input.rateType,amount,input.currency,input.taxRate,actor,input.effectiveFrom,input.source.trim(),input.reviewAt,input.service,input.component),
    db.prepare("INSERT INTO audit_events (actor_identity,actor_role,action_type,target_id,after_state) VALUES (?,'owner','pricing_published',?,?)")
      .bind(actor,id,JSON.stringify({...input,amountMinor:amount})),
  ]);
  return id;
}

export async function publishBusinessTerms(db: D1Database, actor: string, service: string, input: Omit<ServiceCommercialTerms, 'id' | 'version' | 'approvedBy' | 'approvalStatus' | 'serviceKey'>, now = Date.now()) {
  if (!actor || !await db.prepare('SELECT key FROM service_catalog WHERE key = ? AND is_active = 1').bind(service).first()) throw new Error('Choose an active service.');
  const latest = await db.prepare('SELECT COALESCE(MAX(version),0) AS version FROM commercial_terms WHERE service_key = ?').bind(service).first<{version:number}>();
  const id = `terms-${crypto.randomUUID()}`;
  const terms: ServiceCommercialTerms = {...input,id,version:(latest?.version || 0)+1,approvedBy:actor,approvalStatus:'approved',serviceKey:service};
  validateCommercialTerms(terms,service,now);
  await db.batch([
    db.prepare("INSERT INTO commercial_terms (id,service_key,version,approval_status,terms_json) VALUES (?,?,?,'approved',?)").bind(id,service,terms.version!,JSON.stringify(terms)),
    db.prepare("INSERT INTO audit_events (actor_identity,actor_role,action_type,target_id,after_state) VALUES (?,'owner','terms_published',?,?)").bind(actor,id,JSON.stringify(terms)),
  ]);
  return id;
}

export async function assignTeamPermission(db: D1Database, actor: string, phone: string, role: string) {
  if (!actor || !/^\d{10,15}$/.test(phone) || !['admin','sales','pm','marketing','viewer'].includes(role)) throw new Error('Choose a valid phone and explicit role.');
  const before = await db.prepare('SELECT role FROM team_permissions WHERE whatsapp = ?').bind(phone).first<{role:string}>();
  await db.batch([
    db.prepare("INSERT INTO team_permissions (whatsapp,role,granted_by) VALUES (?,?,?) ON CONFLICT(whatsapp) DO UPDATE SET role=excluded.role,granted_by=excluded.granted_by,granted_at=datetime('now')").bind(phone,role,actor),
    db.prepare("INSERT INTO audit_events (actor_identity,actor_role,action_type,target_id,before_state,after_state) VALUES (?,'owner','team_permission_set',?,?,?)").bind(actor,phone,JSON.stringify(before),JSON.stringify({role})),
  ]);
}

export async function updateBusinessPackagePricing(
  db: D1Database,
  actor: string,
  packageId: string,
  minPrice: number,
  maxPrice: number,
  currency = 'INR',
  isPublished = 1,
  role: ActorRole = 'admin',
) {
  if (!actor) throw new Error('Actor identity is required for pricing update.');
  if (!Number.isFinite(minPrice) || minPrice < 0 || !Number.isFinite(maxPrice) || maxPrice < minPrice) {
    throw new Error('Valid min and max prices are required (max >= min >= 0).');
  }

  const existing = await db.prepare('SELECT * FROM service_packages WHERE id = ?').bind(packageId).first<Record<string, unknown>>();
  if (!existing) throw new Error(`Package not found: ${packageId}`);

  const before = { min_price: existing.min_price, max_price: existing.max_price, is_published: existing.is_published, version: existing.version };
  const nextVersion = Number(existing.version || 1) + 1;

  await db.batch([
    db.prepare(`UPDATE service_packages SET min_price = ?, max_price = ?, currency = ?, is_published = ?,
      version = ?, approved_by = ?, approval_status = 'approved', updated_at = datetime('now') WHERE id = ?`)
      .bind(minPrice, maxPrice, currency, isPublished ? 1 : 0, nextVersion, actor, packageId),
    db.prepare("INSERT INTO audit_events (actor_identity, actor_role, action_type, target_id, before_state, after_state) VALUES (?, ?, 'package_pricing_updated', ?, ?, ?)")
      .bind(actor, role, packageId, JSON.stringify(before), JSON.stringify({ min_price: minPrice, max_price: maxPrice, is_published: isPublished, version: nextVersion })),
  ]);

  return { packageId, minPrice, maxPrice, version: nextVersion };
}

export async function publishServicePackage(db: D1Database, actor: string, packageId: string, role: ActorRole = 'admin') {
  if (!actor) throw new Error('Actor identity is required to publish package.');
  const existing = await db.prepare('SELECT * FROM service_packages WHERE id = ?').bind(packageId).first<Record<string, unknown>>();
  if (!existing) throw new Error(`Package not found: ${packageId}`);
  const before = { is_published: existing.is_published, approval_status: existing.approval_status, version: existing.version };
  const nextVersion = Number(existing.version || 1) + 1;
  await db.batch([
    db.prepare(`UPDATE service_packages SET is_published = 1, approval_status = 'approved', approved_by = ?,
      version = ?, updated_at = datetime('now') WHERE id = ?`).bind(actor, nextVersion, packageId),
    db.prepare("INSERT INTO audit_events (actor_identity, actor_role, action_type, target_id, before_state, after_state) VALUES (?, ?, 'package_published', ?, ?, ?)")
      .bind(actor, role, packageId, JSON.stringify(before), JSON.stringify({ is_published: 1, approval_status: 'approved', version: nextVersion })),
  ]);
  return { packageId, is_published: 1, version: nextVersion };
}

export async function unpublishServicePackage(db: D1Database, actor: string, packageId: string, role: ActorRole = 'admin') {
  if (!actor) throw new Error('Actor identity is required to unpublish package.');
  const existing = await db.prepare('SELECT * FROM service_packages WHERE id = ?').bind(packageId).first<Record<string, unknown>>();
  if (!existing) throw new Error(`Package not found: ${packageId}`);
  const before = { is_published: existing.is_published, approval_status: existing.approval_status, version: existing.version };
  const nextVersion = Number(existing.version || 1) + 1;
  await db.batch([
    db.prepare(`UPDATE service_packages SET is_published = 0, approval_status = 'draft', approved_by = ?,
      version = ?, updated_at = datetime('now') WHERE id = ?`).bind(actor, nextVersion, packageId),
    db.prepare("INSERT INTO audit_events (actor_identity, actor_role, action_type, target_id, before_state, after_state) VALUES (?, ?, 'package_unpublished', ?, ?, ?)")
      .bind(actor, role, packageId, JSON.stringify(before), JSON.stringify({ is_published: 0, approval_status: 'draft', version: nextVersion })),
  ]);
  return { packageId, is_published: 0, version: nextVersion };
}

export async function updateCompanyWorkingHours(db: D1Database, actor: string, hours: string, role: ActorRole = 'admin') {
  if (!actor || !hours.trim()) throw new Error('Actor identity and valid hours are required.');
  const before = await db.prepare("SELECT value FROM bot_settings WHERE key = 'working_hours'").first<{ value: string }>().catch(() => null);
  const stmts = [
    db.prepare("INSERT INTO bot_settings (key, value, updated_at) VALUES ('working_hours', ?, datetime('now')) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
      .bind(hours.trim()),
    db.prepare("INSERT INTO audit_events (actor_identity, actor_role, action_type, target_id, before_state, after_state) VALUES (?, ?, 'working_hours_updated', 'working_hours', ?, ?)")
      .bind(actor, role, JSON.stringify(before), JSON.stringify({ working_hours: hours.trim() })),
  ];
  const companyRow = await db.prepare('SELECT data FROM company WHERE id = 1').first<{ data: string }>().catch(() => null);
  let compData = { legalName: 'Legit Forge', city: 'Calicut', country: 'India' } as any;
  if (companyRow?.data) {
    try { compData = JSON.parse(companyRow.data); } catch {}
  }
  compData.working_hours = hours.trim();
  stmts.push(db.prepare("INSERT INTO company (id, data, updated_at) VALUES (1, ?, datetime('now')) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at").bind(JSON.stringify(compData)));
  await db.batch(stmts);
  return { working_hours: hours.trim() };
}

export async function updateCompanyDescription(db: D1Database, actor: string, description: string, role: ActorRole = 'admin') {
  if (!actor || !description.trim()) throw new Error('Actor identity and valid description are required.');
  const before = await db.prepare("SELECT value FROM bot_settings WHERE key = 'company_description'").first<{ value: string }>().catch(() => null);
  const stmts = [
    db.prepare("INSERT INTO bot_settings (key, value, updated_at) VALUES ('company_description', ?, datetime('now')) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
      .bind(description.trim()),
    db.prepare("INSERT INTO audit_events (actor_identity, actor_role, action_type, target_id, before_state, after_state) VALUES (?, ?, 'company_description_updated', 'company_description', ?, ?)")
      .bind(actor, role, JSON.stringify(before), JSON.stringify({ company_description: description.trim() })),
  ];
  const companyRow = await db.prepare('SELECT data FROM company WHERE id = 1').first<{ data: string }>().catch(() => null);
  let compData = { legalName: 'Legit Forge', city: 'Calicut', country: 'India' } as any;
  if (companyRow?.data) {
    try { compData = JSON.parse(companyRow.data); } catch {}
  }
  compData.description = description.trim();
  stmts.push(db.prepare("INSERT INTO company (id, data, updated_at) VALUES (1, ?, datetime('now')) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at").bind(JSON.stringify(compData)));
  await db.batch(stmts);
  return { company_description: description.trim() };
}

export async function createDraftServicePackage(
  db: D1Database,
  actor: string,
  pkg: { id: string; service_key: string; name: string; tier: string; description: string; min_price: number; max_price: number; included_features?: string[] }
) {
  if (!actor || !pkg.id || !pkg.service_key || !pkg.name) throw new Error('Package ID, service key and name are required.');
  await db.batch([
    db.prepare(`INSERT INTO service_packages (id, service_key, name, tier, description, min_price, max_price, is_published, approval_status, included_features, approved_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'draft', ?, ?)`)
      .bind(pkg.id, pkg.service_key, pkg.name, pkg.tier || 'starter', pkg.description || '', pkg.min_price || 0, pkg.max_price || 0, JSON.stringify(pkg.included_features || []), actor),
    db.prepare("INSERT INTO audit_events (actor_identity, actor_role, action_type, target_id, after_state) VALUES (?, 'admin', 'package_draft_created', ?, ?)")
      .bind(actor, pkg.id, JSON.stringify(pkg)),
  ]);
  return pkg;
}

export async function assignLeadToStaff(db: D1Database, actor: string, leadId: string, assignedStaff: string) {
  if (!actor || !leadId) throw new Error('Actor and lead ID are required.');
  const before = await db.prepare('SELECT id, status, page FROM leads WHERE id = ?').bind(leadId).first<Record<string, unknown>>();
  await db.batch([
    db.prepare("UPDATE leads SET status = 'contacted', page = ? WHERE id = ?").bind(`assigned:${assignedStaff}`, leadId),
    db.prepare("INSERT INTO audit_events (actor_identity, actor_role, action_type, target_id, before_state, after_state) VALUES (?, 'admin', 'lead_assigned', ?, ?, ?)")
      .bind(actor, leadId, JSON.stringify(before), JSON.stringify({ assigned_to: assignedStaff, status: 'contacted' })),
  ]);
  return { leadId, assigned_to: assignedStaff };
}

