/**
 * LegitForge AI Business OS - Central Business Brain
 * Single authoritative access layer for Services, Pricing Rules, Estimates, and Quotation Readiness.
 * Reads from Cloudflare D1 with high-performance local fallbacks.
 */

import { assertMinor, currencyExponent, rateBasisPoints, sumMinor, taxMinor, toMinor } from './money';

export interface ServiceDefinition {
  key: string;
  title: string;
  category: string;
  description: string;
  pricingModel: 'fixed_package' | 'component_estimate' | 'custom_quote';
  isActive: boolean;
  discoverySchema: DiscoveryField[];
}

export interface DiscoveryField {
  key: string;
  label: string;
  prompt: string;
  isCritical: boolean;          // Must be satisfied or assumed before quotation
  fieldType: 'text' | 'boolean' | 'choice' | 'number';
  options?: string[];
  pricingImpact: boolean;
  timelineImpact: boolean;
}

export interface PricingRule {
  id: string;
  serviceKey: string;
  componentKey: string;
  componentName: string;
  rateType: 'fixed' | 'per_page' | 'per_screen' | 'monthly_subscription' | 'add_on';
  baseAmount: number;           // INR
  currency: string;
  taxRate: number;              // e.g. 0.18 for 18% GST
  version: number;
  approvedBy: string;
  effectiveFrom: string;
  effectiveUntil?: string | null;
  approvalStatus?: 'draft' | 'approved' | 'retired';
  source?: string;
  reviewAt?: string;
  amountUnit?: 'major' | 'minor';
}

export interface ServiceCommercialTerms {
  taxRate: number;
  taxLabel?: string;
  taxApplicable?: boolean;
  validityDays: number;
  warrantyDays?: number;
  paymentMilestones: { percent: number; title: string; description: string }[];
  termsAndConditions: string[];
  id?: string;
  serviceKey?: string;
  version?: number;
  approvalStatus?: 'draft' | 'approved' | 'retired';
  approvedBy?: string;
  source?: string;
  effectiveFrom?: string;
  effectiveUntil?: string | null;
  reviewAt?: string;
}

export interface QuoteEstimate {
  serviceKey: string;
  baseAmount: number;
  lineItems: { componentKey: string; name: string; amount: number; description?: string }[];
  subtotal: number;
  taxAmount: number;
  totalAmount: number;
  taxRate: number;
  currency: string;
  pertDays: { optimistic: number; likely: number; pessimistic: number; expected: number };
  assumptions: string[];
  commercialTerms: ServiceCommercialTerms;
  amountUnit: 'minor';
  status: 'preliminary';
  pricingSnapshot: PricingRule[];
  recurringLineItems: QuoteEstimate['lineItems'];
}

export type PertEstimate = QuoteEstimate['pertDays'];

export interface QuoteReadiness {
  isReady: boolean;
  score: number;                // 0.0 to 1.0
  criticalMissing: DiscoveryField[];
  optionalMissing: DiscoveryField[];
  confirmedFields: Record<string, string>;
}

export interface ServicePackage {
  id: string;
  serviceKey: string;
  name: string;
  tier: 'starter' | 'business' | 'pro' | 'enterprise' | 'custom';
  description: string;
  minPrice: number;
  maxPrice: number;
  currency: string;
  includedFeatures: string[];
  excludedFeatures: string[];
  isPublished: boolean;
  version: number;
  approvedBy: string;
  approvalStatus: 'draft' | 'approved' | 'retired';
  notes?: string;
}

function safeJsonArray(val: unknown): string[] {
  if (Array.isArray(val)) return val.map(String);
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {}
  }
  return [];
}

export async function loadServicePackages(
  db: D1Database,
  serviceKey?: string,
  includeUnpublished = false
): Promise<ServicePackage[]> {
  let query = 'SELECT * FROM service_packages';
  const params: unknown[] = [];
  const whereClauses: string[] = [];

  if (!includeUnpublished) {
    whereClauses.push("is_published = 1 AND approval_status = 'approved'");
  }
  if (serviceKey) {
    whereClauses.push('service_key = ?');
    params.push(serviceKey);
  }

  if (whereClauses.length) {
    query += ' WHERE ' + whereClauses.join(' AND ');
  }
  query += ' ORDER BY min_price ASC';

  const rows = await db.prepare(query).bind(...params).all<Record<string, unknown>>().catch(() => ({ results: [] }));
  return (rows.results || []).map((row) => ({
    id: String(row.id),
    serviceKey: String(row.service_key),
    name: String(row.name),
    tier: row.tier as ServicePackage['tier'],
    description: String(row.description),
    minPrice: Number(row.min_price),
    maxPrice: Number(row.max_price),
    currency: String(row.currency || 'INR'),
    includedFeatures: safeJsonArray(row.included_features),
    excludedFeatures: safeJsonArray(row.excluded_features),
    isPublished: Boolean(row.is_published),
    version: Number(row.version || 1),
    approvedBy: String(row.approved_by || ''),
    approvalStatus: (row.approval_status as ServicePackage['approvalStatus']) || 'draft',
    notes: row.notes ? String(row.notes) : undefined,
  }));
}

export function formatIndicativePricing(packages: ServicePackage[], lang = 'en'): string {
  if (!packages.length) {
    return 'Pricing depends on project scope, required features, and integrations. Our team provides custom quotes after understanding your requirements.';
  }

  const lines = packages.map((pkg) => {
    const range = pkg.minPrice === pkg.maxPrice
      ? `₹${pkg.minPrice.toLocaleString('en-IN')}`
      : `₹${pkg.minPrice.toLocaleString('en-IN')} – ₹${pkg.maxPrice.toLocaleString('en-IN')}`;
    const feat = pkg.includedFeatures.slice(0, 3).join(', ');
    const statusNote = pkg.isPublished ? '' : ' _(Draft/Indicative)_';
    return `• *${pkg.name}* (${pkg.tier.toUpperCase()}): ${range} ${pkg.currency}${statusNote}\n  ${pkg.description}${feat ? `\n  Includes: ${feat}` : ''}`;
  });

  return `💼 *Service Packages & Indicative Pricing*:\n\n${lines.join('\n\n')}\n\n_Note: Exact investment is confirmed after assessing specific pages, features, and third-party integrations._`;
}

/** Service discovery is shared by the actual conversation engine and estimate readiness. */
import { SERVICE_DISCOVERY } from './service-discovery';
export const DEFAULT_SERVICES: ServiceDefinition[] = SERVICE_DISCOVERY;

/** No production rates are implied by source code. Load reviewed, approved D1 records. */
export const DEFAULT_PRICING_RULES: Record<string, PricingRule[]> = {};

/**
 * Assesses whether a project has captured enough critical information to prepare an estimate.
 */
export function evaluateQuoteReadiness(
  serviceKey: string,
  confirmedRequirements: Record<string, string>,
  catalog: ServiceDefinition[] = DEFAULT_SERVICES
): QuoteReadiness {
  const service = catalog.find((s) => s.key === serviceKey);
  if (!service) {
    return { isReady: false, score: 0.0, criticalMissing: [], optionalMissing: [], confirmedFields: confirmedRequirements };
  }

  const criticalFields = service.discoverySchema.filter((f) => f.isCritical);
  const optionalFields = service.discoverySchema.filter((f) => !f.isCritical);

  const criticalMissing = criticalFields.filter((f) => !confirmedRequirements[f.key]?.trim());
  const optionalMissing = optionalFields.filter((f) => !confirmedRequirements[f.key]?.trim());

  const totalFields = service.discoverySchema.length || 1;
  const satisfiedCount = service.discoverySchema.filter((f) => Boolean(confirmedRequirements[f.key]?.trim())).length;
  const score = Math.round((satisfiedCount / totalFields) * 100) / 100;

  return {
    isReady: criticalMissing.length === 0,
    score,
    criticalMissing,
    optionalMissing,
    confirmedFields: confirmedRequirements,
  };
}

/** Deliberately empty: commercial policies require explicit owner approval and provenance. */
export const DEFAULT_COMMERCIAL_TERMS: Record<string, ServiceCommercialTerms> = {};

function validDate(value?: string | null): number {
  const timestamp = value ? Date.parse(value) : NaN;
  if (!Number.isFinite(timestamp)) throw new Error('Missing or invalid commercial effective/review date');
  return timestamp;
}

export function validateCommercialTerms(terms: ServiceCommercialTerms | undefined, serviceKey: string, now = Date.now()): ServiceCommercialTerms {
  if (!terms || terms.approvalStatus !== 'approved' || !terms.id || !terms.version || !terms.approvedBy?.trim() || !terms.source?.trim() || terms.serviceKey !== serviceKey) {
    throw new Error('Approved versioned commercial terms with provenance are required');
  }
  if (validDate(terms.effectiveFrom) > now || validDate(terms.reviewAt) < now || (terms.effectiveUntil && validDate(terms.effectiveUntil) <= now)) throw new Error('Commercial terms are not currently effective');
  if (!Number.isInteger(terms.validityDays) || terms.validityDays < 1 || terms.validityDays > 365) throw new Error('Invalid quotation validity');
  if (typeof terms.taxApplicable !== 'boolean') throw new Error('Tax applicability must be explicitly approved');
  rateBasisPoints(terms.taxRate);
  if (!terms.taxApplicable && terms.taxRate !== 0) throw new Error('Non-applicable tax must have zero rate');
  if (terms.warrantyDays !== undefined && (!Number.isInteger(terms.warrantyDays) || terms.warrantyDays < 0)) throw new Error('Invalid warranty');
  if (!Array.isArray(terms.paymentMilestones) || !Array.isArray(terms.termsAndConditions)) throw new Error('Invalid commercial terms');
  if (terms.paymentMilestones.length && terms.paymentMilestones.reduce((sum, milestone) => sum + milestone.percent, 0) !== 100) throw new Error('Payment milestones must total 100 percent');
  for (const milestone of terms.paymentMilestones) if (!Number.isFinite(milestone.percent) || milestone.percent <= 0 || !milestone.title.trim()) throw new Error('Invalid payment milestone');
  return structuredClone(terms);
}

export async function loadApprovedCommercialTerms(db: D1Database, serviceKey: string, now = Date.now()): Promise<ServiceCommercialTerms | undefined> {
  const rows = (await db.prepare("SELECT terms_json FROM commercial_terms WHERE service_key = ? AND approval_status = 'approved' ORDER BY version DESC").bind(serviceKey).all<{terms_json: string}>()).results;
  for (const row of rows) {
    try { return validateCommercialTerms(JSON.parse(row.terms_json), serviceKey, now); } catch { /* Ignore expired/unreviewed records. */ }
  }
  return undefined;
}

export async function loadApprovedPricing(db: D1Database, serviceKey: string, now = Date.now()): Promise<PricingRule[]> {
  const rows = (await db.prepare("SELECT * FROM pricing_rules WHERE service_key = ? AND is_active = 1 AND approval_status = 'approved' ORDER BY version DESC").bind(serviceKey).all<Record<string, unknown>>()).results;
  const rules: PricingRule[] = [];
  const selected = new Set<string>();
  for (const row of rows) {
    const rule: PricingRule = { id: String(row.id), serviceKey: String(row.service_key), componentKey: String(row.component_key), componentName: String(row.component_name), rateType: row.rate_type as PricingRule['rateType'], baseAmount: Number(row.base_amount), currency: String(row.currency), taxRate: Number(row.tax_rate), version: Number(row.version), approvedBy: String(row.approved_by || ''), effectiveFrom: String(row.effective_from), effectiveUntil: row.effective_until ? String(row.effective_until) : null, approvalStatus: row.approval_status as 'approved', source: String(row.source_ref || ''), reviewAt: String(row.review_at || ''), amountUnit: row.amount_unit as 'major' | 'minor' };
    try { validatePricingRule(rule, serviceKey, now); } catch { continue; }
    if (!selected.has(rule.componentKey)) { rules.push(rule); selected.add(rule.componentKey); }
  }
  return rules;
}

function validatePricingRule(rule: PricingRule, serviceKey: string, now: number) {
  if (rule.serviceKey !== serviceKey || rule.approvalStatus !== 'approved' || !rule.approvedBy.trim() || !rule.source?.trim() || !Number.isInteger(rule.version) || rule.version < 1) throw new Error('Unapproved pricing rule');
  if (validDate(rule.effectiveFrom) > now || validDate(rule.reviewAt) < now || (rule.effectiveUntil && validDate(rule.effectiveUntil) <= now)) throw new Error('Pricing rule is not currently effective');
  currencyExponent(rule.currency);
  rule.amountUnit === 'minor' ? assertMinor(rule.baseAmount) : toMinor(rule.baseAmount, rule.currency);
}

/** Uses approved inputs only. Amounts returned are integer minor units (paise for INR). */
export function calculateServiceEstimate(serviceKey: string, requirements: Record<string, string>, customPricing?: PricingRule[], customTerms?: Partial<ServiceCommercialTerms>, now = Date.now()): QuoteEstimate {
  const commercialTerms = validateCommercialTerms(customTerms as ServiceCommercialTerms | undefined, serviceKey, now);
  const rules = customPricing || [];
  if (!rules.length) throw new Error('Approved pricing rules are required; a team quotation is needed');
  rules.forEach(rule => validatePricingRule(rule, serviceKey, now));
  if (new Set(rules.map(rule => rule.componentKey)).size !== rules.length) throw new Error('Conflicting pricing rule versions');
  const currencies = new Set(rules.map(rule => rule.currency));
  if (currencies.size !== 1) throw new Error('Mixed quotation currencies are not allowed');
  const currency = rules[0].currency;
  const lineItems: QuoteEstimate['lineItems'] = [];
  const recurringLineItems: QuoteEstimate['lineItems'] = [];
  const selected: PricingRule[] = [];
  const add = (key: string, quantity = 1) => {
    const rule = rules.find(rule => rule.componentKey === key);
    if (!rule) throw new Error(`Approved rate missing for ${key}`);
    if (!Number.isSafeInteger(quantity) || quantity < 1) throw new Error('Invalid price quantity');
    const price = rule.amountUnit === 'minor' ? assertMinor(rule.baseAmount) : toMinor(rule.baseAmount, currency);
    const amount = assertMinor(price * quantity);
    const item = { componentKey: key, name: rule.componentName, amount, description: quantity > 1 ? `Quantity: ${quantity}` : undefined };
    (rule.rateType === 'monthly_subscription' ? recurringLineItems : lineItems).push(item);
    selected.push(structuredClone(rule));
  };
  if (serviceKey === 'website') {
    add('base_site');
    if (requirements.booking_workflow === 'true' || requirements.booking_workflow === 'patient_appointment_booking' || /book/i.test(requirements.site_goal || '')) add('booking_engine');   // the bot stores the clinic wording as 'patient_appointment_booking'
    if (requirements.payment_gateway === 'true') add('payment_gateway');
  } else if (serviceKey === 'signage') {
    if (!/^\d+$/.test(requirements.screen_count || '')) throw new Error('Screen quantity must be confirmed');
    add('screen_monthly', Number(requirements.screen_count));
  } else {
    const base = rules.find(rule => rule.rateType === 'fixed');
    if (!base) throw new Error('An approved fixed scope or custom team quotation is required');
    add(base.componentKey);
  }
  const subtotal = sumMinor(lineItems.map(item => item.amount));
  const taxRate = commercialTerms.taxRate;
  const taxAmount = taxMinor(subtotal, rateBasisPoints(taxRate));
  return { serviceKey, baseAmount: lineItems[0]?.amount || 0, lineItems, subtotal, taxAmount, totalAmount: sumMinor([subtotal, taxAmount]), taxRate, currency, pertDays: calculatePertDuration(serviceKey, selected.length), assumptions: ['Preliminary estimate; scope and delivery duration require team review.', ...(recurringLineItems.length ? ['Recurring charges are listed separately from the one-time total.'] : [])], commercialTerms, amountUnit: 'minor', status: 'preliminary', pricingSnapshot: selected, recurringLineItems };
}

/**
 * Calculates PERT delivery days based on scope complexity.
 * E = (Optimistic + 4*Likely + Pessimistic) / 6
 */
export function calculatePertDuration(serviceKey: string, complexityFactor: number): QuoteEstimate['pertDays'] {
  let optimistic = 7;
  let likely = 14;
  let pessimistic = 21;

  if (serviceKey === 'website') {
    if (complexityFactor <= 1) {
      optimistic = 5; likely = 10; pessimistic = 14;
    } else if (complexityFactor === 2) {
      optimistic = 10; likely = 14; pessimistic = 21;
    } else {
      optimistic = 14; likely = 21; pessimistic = 30;
    }
  } else if (serviceKey === 'app') {
    optimistic = 21; likely = 35; pessimistic = 56;
  } else if (serviceKey === 'signage') {
    optimistic = 1; likely = 2; pessimistic = 5;
  }

  const expected = Math.round((optimistic + 4 * likely + pessimistic) / 6);
  return { optimistic, likely, pessimistic, expected };
}
