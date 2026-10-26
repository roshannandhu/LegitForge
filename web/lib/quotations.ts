/** Immutable quotations and acknowledged private document dispatch. */
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { validateCommercialTerms, type PertEstimate, type PricingRule, type ServiceCommercialTerms } from './business-brain';
import { assertMinor, currencyExponent, formatCurrency, rateBasisPoints, sumMinor, taxMinor, toMinor } from './money';
// formatCurrency lives in money.ts so web pages need not bundle pdf-lib; re-exported for existing importers.
export { formatCurrency };

export interface QuotationLineItem { key: string; title: string; specification: string; units: number; unitPrice: number; total: number; billing?: 'one_time' | 'monthly' | 'third_party' }
export interface CustomerDetails { id: string; name: string; phone: string; company?: string; email?: string }
export interface ProjectDetails { id: string; title: string; brief_summary?: string }
export interface ScopeSnapshot {
  service_key: string; title: string; summary: string; features: string[]; integrations: string[];
  pert: PertEstimate; lineItems: QuotationLineItem[]; taxRate: number; taxLabel: string;
  paymentTerms: string[]; deliveryMilestones: {title: string; days: number; description: string}[];
  termsAndConditions: string[]; warrantyDays?: number; commercialTerms: ServiceCommercialTerms;
  amountUnit: 'minor'; pricingSnapshot: PricingRule[]; customer: CustomerDetails; project: ProjectDetails;
  assumptions: string[]; exclusions: string[];
}
export interface QuotationRecord {
  id: string; project_id: string; customer_id: string; version: number;
  status: 'draft' | 'awaiting_approval' | 'approved' | 'rejected' | 'pdf_ready' | 'sent' | 'accepted' | 'declined' | 'expired';
  subtotal: number; tax_amount: number; total_amount: number; currency: string; scope_snapshot: string;
  pert_duration_days: number; pdf_r2_key: string | null; approved_by: string | null; approved_at: string | null;
  sent_at: string | null; expires_at: string; created_at: string; updated_at: string;
  amount_unit?: 'major' | 'minor'; content_hash?: string; approved_content_hash?: string | null; approved_version?: number | null;
  delivery_status?: 'pending' | 'sending' | 'dispatched' | 'failed' | 'uncertain';
  delivery_message_id?: string | null; delivery_error?: string | null; delivery_attempt_id?: string | null; request_key?: string | null;
}
export const quoteAmount = (quote: QuotationRecord, amount: number) => formatCurrency(amount, quote.currency, quote.amount_unit || 'major');
export function generateQuotationId(counter = 1, now = new Date()): string {
  return `LF-Q-${now.toISOString().slice(0, 7).replace('-', '')}-${String(counter).padStart(4, '0')}`;
}
export function calculatePertFromValues(optimistic: number, likely: number, pessimistic: number): PertEstimate {
  if (![optimistic, likely, pessimistic].every(v => Number.isSafeInteger(v) && v >= 0 && v <= 3650) || optimistic > likely || likely > pessimistic) throw new Error('Invalid ordered PERT duration');
  return { optimistic, likely, pessimistic, expected: Math.round((optimistic + 4 * likely + pessimistic) / 6) };
}
export async function quotationContentHash(quote: Pick<QuotationRecord, 'id' | 'project_id' | 'customer_id' | 'subtotal' | 'tax_amount' | 'total_amount' | 'currency' | 'scope_snapshot' | 'expires_at' | 'pert_duration_days' | 'amount_unit'>): Promise<string> {
  const content = JSON.stringify([quote.id, quote.project_id, quote.customer_id, quote.subtotal, quote.tax_amount, quote.total_amount, quote.currency, quote.scope_snapshot, quote.expires_at, quote.pert_duration_days, quote.amount_unit]);
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content))), b => b.toString(16).padStart(2, '0')).join('');
}
export interface QuotationDraftParams {
  projectId: string; customerId: string; serviceKey: string; serviceTitle: string; summary: string;
  features?: string[]; integrations?: string[]; lineItems: QuotationLineItem[];
  pert: { optimistic: number; nominal: number; pessimistic: number }; validDays?: number; requiresApproval?: boolean;
  commercialTerms?: ServiceCommercialTerms; currency?: string; amountUnit?: 'major' | 'minor';
  pricingSnapshot?: PricingRule[]; assumptions?: string[]; exclusions?: string[]; now?: number; requestKey?: string;
}
export async function createQuotationDraft(db: D1Database, params: QuotationDraftParams): Promise<QuotationRecord> {
  const now = params.now ?? Date.now();
  const terms = validateCommercialTerms(params.commercialTerms, params.serviceKey, now);
  if (params.validDays !== undefined && params.validDays !== terms.validityDays) throw new Error('Quotation validity must match approved commercial terms');
  const project = await db.prepare('SELECT id, customer_id, service_key, title, brief_summary FROM customer_projects WHERE id = ? AND customer_id = ?').bind(params.projectId, params.customerId).first<{ id: string; customer_id: string; service_key: string; title: string; brief_summary?: string }>();
  if (!project || project.service_key !== params.serviceKey) throw new Error('Project/customer/service isolation check failed');
  const customer = await db.prepare('SELECT id, display_name, phone FROM customers WHERE id = ?').bind(params.customerId).first<{id: string; display_name: string; phone: string}>();
  if (!customer) throw new Error('Customer not found');
  const currency = params.currency || 'INR'; currencyExponent(currency);
  if (!params.lineItems.length || params.lineItems.length > 200) throw new Error('Quotation requires 1 to 200 line items');
  const lineItems = params.lineItems.map(item => {
    if (!Number.isSafeInteger(item.units) || item.units < 1 || !item.key || !item.title.trim()) throw new Error('Invalid line item');
    const unitPrice = params.amountUnit === 'minor' ? assertMinor(item.unitPrice) : toMinor(item.unitPrice, currency);
    const total = assertMinor(unitPrice * item.units);
    const suppliedTotal = params.amountUnit === 'minor' ? assertMinor(item.total) : toMinor(item.total, currency);
    if (suppliedTotal !== total) throw new Error('Line item total does not match units times unit price');
    return { ...item, unitPrice, total, billing: item.billing || 'one_time' as const };
  });
  const subtotal = sumMinor(lineItems.filter(item => item.billing !== 'monthly' && item.billing !== 'third_party').map(item => item.total));
  const taxAmount = taxMinor(subtotal, rateBasisPoints(terms.taxRate));
  const pert = calculatePertFromValues(params.pert.optimistic, params.pert.nominal, params.pert.pessimistic);
  const snapshot: ScopeSnapshot = {
    service_key: params.serviceKey, title: params.serviceTitle, summary: params.summary, features: params.features || [], integrations: params.integrations || [],
    pert, lineItems, taxRate: terms.taxRate, taxLabel: terms.taxLabel || 'Tax', paymentTerms: terms.paymentMilestones.map(m => `${m.percent}% ${m.title}: ${m.description}`),
    deliveryMilestones: [], termsAndConditions: terms.termsAndConditions, warrantyDays: terms.warrantyDays, commercialTerms: terms,
    amountUnit: 'minor', pricingSnapshot: params.pricingSnapshot || [], customer: { id: customer.id, name: customer.display_name || 'Client', phone: customer.phone || '' },
    project: {id: project.id, title: project.title, brief_summary: project.brief_summary}, assumptions: params.assumptions || [], exclusions: params.exclusions || [],
  };
  const iso = new Date(now).toISOString();
  const quote: QuotationRecord = { id: `LF-Q-${iso.slice(0, 7).replace('-', '')}-${crypto.randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`, project_id: project.id, customer_id: customer.id, version: 1,
    status: params.requiresApproval === false ? 'draft' : 'awaiting_approval', subtotal, tax_amount: taxAmount, total_amount: sumMinor([subtotal, taxAmount]), currency,
    scope_snapshot: JSON.stringify(snapshot), pert_duration_days: pert.expected, pdf_r2_key: null, approved_by: null, approved_at: null, sent_at: null,
    expires_at: new Date(now + terms.validityDays * 86400000).toISOString(), created_at: iso, updated_at: iso, amount_unit: 'minor', delivery_status: 'pending' };
  quote.content_hash = await quotationContentHash(quote);
  // Allocate the next project version within the INSERT to serialize concurrent writers.
  const saved = await db.prepare(`INSERT INTO quotations (id, project_id, customer_id, version, status, subtotal, tax_amount, total_amount, currency, scope_snapshot, pert_duration_days, expires_at, created_at, updated_at, amount_unit, content_hash, request_key)
    SELECT ?, ?, ?, COALESCE(MAX(version), 0) + 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'minor', ?, ? FROM quotations WHERE project_id = ? RETURNING *`)
    .bind(quote.id, quote.project_id, quote.customer_id, quote.status, quote.subtotal, quote.tax_amount, quote.total_amount, quote.currency, quote.scope_snapshot, quote.pert_duration_days, quote.expires_at, iso, iso, quote.content_hash, params.requestKey || null, quote.project_id).first<QuotationRecord>();
  if (!saved) throw new Error('Quotation draft was not persisted');
  return saved;
}
export async function approveQuotation(db: D1Database, quoteId: string, approverIdentity: string, approverRole: string, expected?: { version: number; contentHash: string }, now = Date.now()): Promise<{ok: boolean; error?: string; quotation?: QuotationRecord}> {
  if (!['owner', 'admin'].includes(approverRole) || !approverIdentity.trim()) return {ok: false, error: 'Role is not authorized to approve official quotations.'};
  if (!expected || !Number.isSafeInteger(expected.version) || !/^[a-f0-9]{64}$/.test(expected.contentHash)) return {ok: false, error: 'Exact quotation version and full content hash are required.'};
  const quote = await db.prepare('SELECT * FROM quotations WHERE id = ?').bind(quoteId).first<QuotationRecord>();
  if (!quote) return {ok: false, error: 'Quotation not found.'};
  if (quote.version !== expected.version || quote.content_hash !== expected.contentHash || await quotationContentHash(quote) !== expected.contentHash) return {ok: false, error: 'Quotation version or content hash changed; review this exact snapshot again.'};
  if (Date.parse(quote.expires_at) <= now) return {ok: false, error: 'Quotation has expired.'};
  try { const snapshot = JSON.parse(quote.scope_snapshot) as ScopeSnapshot; validateCommercialTerms(snapshot.commercialTerms, snapshot.service_key, Date.parse(quote.created_at)); } catch { return {ok: false, error: 'Quotation has no verified approved commercial terms; create a reviewed revision.'}; }
  if (quote.approved_content_hash === expected.contentHash && quote.approved_version === expected.version) return {ok: true, quotation: quote};
  if (!['draft', 'awaiting_approval'].includes(quote.status)) return {ok: false, error: `Quotation status ${quote.status} cannot be approved.`};
  const stamp = new Date(now).toISOString();
  const results = await db.batch([
    db.prepare("UPDATE quotations SET status = 'approved', approved_by = ?, approved_at = ?, approved_version = ?, approved_content_hash = ?, updated_at = ? WHERE id = ? AND version = ? AND content_hash = ? AND status IN ('draft', 'awaiting_approval')")
      .bind(approverIdentity, stamp, expected.version, expected.contentHash, stamp, quote.id, expected.version, expected.contentHash),
    db.prepare("INSERT INTO audit_events (actor_identity, actor_role, action_type, target_id, after_state) SELECT ?, ?, 'quote_approved', ?, ? WHERE changes() = 1")
      .bind(approverIdentity, approverRole, quote.id, JSON.stringify({version: quote.version, contentHash: quote.content_hash})),
  ]);
  if (results[0].meta.changes !== 1) return {ok: false, error: 'Quotation changed during approval; review again.'};
  return {ok: true, quotation: {...quote, status: 'approved', approved_by: approverIdentity, approved_at: stamp, approved_version: quote.version, approved_content_hash: quote.content_hash}};
}
function snapshotFor(quote: QuotationRecord, customer: CustomerDetails, project: ProjectDetails): ScopeSnapshot {
  if (customer.id !== quote.customer_id || project.id !== quote.project_id) throw new Error('Quotation document context mismatch');
  const snapshot = JSON.parse(quote.scope_snapshot) as ScopeSnapshot;
  if (snapshot.amountUnit !== 'minor' || !snapshot.customer || !snapshot.project) throw new Error('Legacy quotation requires a reviewed revision');
  return snapshot;
}
const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]!));
const official = (quote: QuotationRecord) => Boolean(quote.approved_by && quote.approved_at && quote.approved_version === quote.version && quote.approved_content_hash === quote.content_hash);
export function generateQuotationHtml(quote: QuotationRecord, customer: CustomerDetails, project: ProjectDetails): string {
  const s = snapshotFor(quote, customer, project);
  const list = (values: string[]) => values.length ? `<ul>${values.map(v => `<li>${escapeHtml(v)}</li>`).join('')}</ul>` : '<p>None specified in this approved scope.</p>';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(quote.id)}</title><style>body{font:15px Arial,sans-serif;color:#171717;margin:40px;line-height:1.6}header{background:#0c0c0c;color:#dfb564;padding:24px}table{border-collapse:collapse;width:100%;margin-top:20px}th,td{text-align:left;padding:10px;border-bottom:1px solid #ddd}h2{color:#806027}footer{margin-top:30px;border-top:1px solid #ccc;font-size:12px}.draft{font-size:20px;font-weight:bold}</style></head><body><header><h1>LEGITFORGE</h1><div class="draft">${official(quote) ? 'APPROVED QUOTATION' : 'DRAFT - NOT AN OFFICIAL OFFER'}</div><p>${escapeHtml(quote.id)} | Version ${quote.version}</p></header><p>Prepared for: ${escapeHtml(s.customer.name)} | ${escapeHtml(s.customer.phone)}</p><h2>${escapeHtml(s.project.title)}</h2><p>${escapeHtml(s.summary)}</p><h2>Scope</h2>${list(s.features)}<h2>Integrations</h2>${list(s.integrations)}<table><thead><tr><th>Deliverable / specification</th><th>Quantity</th><th>Unit price</th><th>Amount / billing</th></tr></thead><tbody>${s.lineItems.map(i => `<tr><td>${escapeHtml(i.title)}<br>${escapeHtml(i.specification)}</td><td>${i.units}</td><td>${quoteAmount(quote, i.unitPrice)}</td><td>${quoteAmount(quote, i.total)} / ${escapeHtml(i.billing || 'one_time')}</td></tr>`).join('')}</tbody></table><p>One-time subtotal: ${quoteAmount(quote, quote.subtotal)}<br>${escapeHtml(s.taxLabel)} (${s.taxRate * 100}%): ${quoteAmount(quote, quote.tax_amount)}<br><strong>One-time total: ${quoteAmount(quote, quote.total_amount)}</strong></p><p>Recurring and third-party charges, where listed, are separate from the one-time total.</p><h2>Estimated delivery</h2><p>${s.pert.expected} working days (PERT ${s.pert.optimistic} / ${s.pert.likely} / ${s.pert.pessimistic}). Subject to the approved scope and assumptions.</p><h2>Assumptions</h2>${list(s.assumptions)}<h2>Exclusions</h2>${list(s.exclusions)}<h2>Payment terms</h2>${list(s.paymentTerms)}<h2>Terms</h2>${list(s.termsAndConditions)}${s.warrantyDays !== undefined ? `<p>Approved warranty: ${s.warrantyDays} days.</p>` : ''}<p>Valid until ${escapeHtml(quote.expires_at.slice(0,10))}.</p><footer>Approved by: ${escapeHtml(quote.approved_by || 'Pending team review')}<br>Commercial policy: ${escapeHtml(s.commercialTerms.id)} v${s.commercialTerms.version}<br>Snapshot: ${escapeHtml(quote.content_hash)}</footer></body></html>`;
}

/** A4 text wraps and paginates without truncating scope, deliverables or terms. */
export async function generateQuotationPdf(quote: QuotationRecord, customer: CustomerDetails, project: ProjectDetails): Promise<Uint8Array> {
  const s = snapshotFor(quote, customer, project);
  if (quote.content_hash !== await quotationContentHash(quote)) throw new Error('Quotation content integrity check failed');
  const doc = await PDFDocument.create();
  doc.setTitle(`${quote.id} v${quote.version}`); doc.setSubject(official(quote) ? 'Approved quotation snapshot' : 'Draft quotation - not an official offer');
  const font = await doc.embedFont(StandardFonts.Helvetica); const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const gold = rgb(0.54, 0.39, 0.15); const ink = rgb(0.10, 0.10, 0.10);
  let page = doc.addPage([595.28, 841.89]); let y = 0;
  const newPage = (first = false) => {
    if (!first) page = doc.addPage([595.28, 841.89]);
    page.drawRectangle({x:0,y:751.89,width:595.28,height:90,color:rgb(0.04,0.04,0.04)});
    page.drawText('LEGITFORGE', {x:40,y:804,size:21,font:bold,color:rgb(0.88,0.70,0.38)});
    page.drawText(official(quote) ? 'APPROVED QUOTATION' : 'DRAFT - NOT AN OFFICIAL OFFER', {x:40,y:782,size:10,font:bold,color:rgb(0.9,0.9,0.9)});
    page.drawText(`${quote.id} | v${quote.version}`, {x:40,y:765,size:9,font,color:rgb(0.9,0.9,0.9)}); y = 724;
  };
  newPage(true);
  const text = (value: string, heading = false, size = heading ? 11 : 9) => {
    const clean = value.replace(/₹/g, 'INR ').replace(/[\u2010-\u2015]/g, '-').replace(/\r/g, '');
    const usedFont = heading ? bold : font; let line = '';
    const draw = () => {
      if (y < 70) newPage();
      try { page.drawText(line, {x:40,y,size,font:usedFont,color:heading ? gold : ink}); }
      catch { throw new Error('Quotation contains characters unsupported by the configured PDF font; provide a reviewed supported-language scope or configure a Unicode font.'); }
      y -= size + 5; line = '';
    };
    for (const paragraph of clean.split('\n')) {
      for (const word of paragraph.split(/\s+/)) {
        // Prefer wrapping at spaces; split a very long token only when necessary.
        let proposed: number;
        try { proposed = usedFont.widthOfTextAtSize(line + word + ' ', size); } catch { throw new Error('Quotation contains characters unsupported by the configured PDF font.'); }
        if (proposed > 510 && line.trim()) draw();
        for (const char of `${word} `) {
          if (usedFont.widthOfTextAtSize(line + char, size) > 510) draw();
          line += char;
        }
      }
      draw();
    }
    y -= heading ? 4 : 2;
  };
  const section = (title: string, values: string[]) => { text(title, true); values.length ? values.forEach(v => text(v)) : text('None specified in this approved scope.'); };
  text(`Prepared for: ${s.customer.name}${s.customer.company ? ` | ${s.customer.company}` : ''}`);
  text(`Contact: ${s.customer.phone}${s.customer.email ? ` | ${s.customer.email}` : ''}`);
  text(s.project.title, true, 14); text(s.summary);
  section('SCOPE', s.features); section('INTEGRATIONS', s.integrations); text('DELIVERABLES AND PRICING', true);
  for (const item of s.lineItems) { text(item.title, true, 10); text(item.specification); text(`${item.units} x ${quoteAmount(quote, item.unitPrice)} = ${quoteAmount(quote, item.total)} | ${item.billing || 'one_time'}`); }
  text(`One-time subtotal: ${quoteAmount(quote, quote.subtotal)}`); text(`${s.taxLabel} (${s.taxRate * 100}%): ${quoteAmount(quote, quote.tax_amount)}`);
  text(`ONE-TIME TOTAL: ${quoteAmount(quote, quote.total_amount)}`, true, 12); text('Recurring and third-party charges, where listed, are separate from the one-time total.');
  text('ESTIMATED DELIVERY', true); text(`${s.pert.expected} working days; PERT optimistic ${s.pert.optimistic}, likely ${s.pert.likely}, pessimistic ${s.pert.pessimistic}. Subject to approved scope and assumptions.`);
  section('ASSUMPTIONS', s.assumptions); section('EXCLUSIONS', s.exclusions); section('PAYMENT TERMS', s.paymentTerms); section('TERMS', s.termsAndConditions);
  if (s.warrantyDays !== undefined) text(`Approved warranty: ${s.warrantyDays} days.`);
  text(`Valid until: ${quote.expires_at.slice(0,10)}`); text(`Approved by: ${quote.approved_by || 'Pending team review'}`);
  text(`Commercial policy: ${s.commercialTerms.id} v${s.commercialTerms.version}`); text(`Snapshot: ${quote.content_hash}`, false, 7);
  const pages = doc.getPages(); pages.forEach((p,i) => { p.drawLine({start:{x:40,y:48},end:{x:555,y:48},thickness:0.5,color:gold}); p.drawText(`LegitForge | Confidential | Page ${i+1} of ${pages.length}`, {x:40,y:34,size:8,font,color:gold}); });
  return doc.save();
}
export interface QuotationDeliveryDependencies {
  /** Private bucket binding; no public quotation URLs are created. */
  bucket: Pick<R2Bucket, 'put'>;
  send: (to: string, document: {buffer: Uint8Array; filename: string; caption: string}, idempotencyKey: string) => Promise<string | null>;
}
export async function deliverApprovedQuotation(db: D1Database, quoteId: string, deps: QuotationDeliveryDependencies, now = Date.now()): Promise<{ok: boolean; status: string; error?: string}> {
  const quote = await db.prepare('SELECT * FROM quotations WHERE id = ?').bind(quoteId).first<QuotationRecord>();
  if (!quote || !official(quote) || await quotationContentHash(quote) !== quote.content_hash) return {ok:false,status:'blocked',error:'Exact-version approval required.'};
  if (quote.delivery_status === 'dispatched') return {ok:true,status:'dispatched'};
  if (!['approved','pdf_ready'].includes(quote.status) || Date.parse(quote.expires_at) <= now) return {ok:false,status:'blocked',error:'Quotation cannot be dispatched in its current status or after expiry.'};
  // Interrupted external sends require reconciliation, never an automatic duplicate retry.
  const attempt = crypto.randomUUID();
  const claim = await db.prepare("UPDATE quotations SET delivery_status = 'sending', delivery_attempt_id = ?, delivery_error = NULL WHERE id = ? AND delivery_status IN ('pending','failed')").bind(attempt,quoteId).run();
  if (claim.meta.changes !== 1) return {ok:false,status:quote.delivery_status || 'sending',error:'An existing dispatch must be reconciled before retry.'};
  let transportStarted = false;
  try {
    const s = JSON.parse(quote.scope_snapshot) as ScopeSnapshot;
    if (!/^\d{7,15}$/.test(s.customer.phone)) throw new Error('Customer has no valid document recipient');
    const pdf = await generateQuotationPdf(quote,s.customer,s.project); const key = `quotations/${quote.id}/v${quote.version}-${quote.content_hash}.pdf`;
    const stored = await deps.bucket.put(key,pdf,{httpMetadata:{contentType:'application/pdf',cacheControl:'private, no-store'},customMetadata:{quotationId:quote.id,version:String(quote.version),contentHash:quote.content_hash!}});
    if (!stored) throw new Error('Private PDF storage did not confirm upload');
    await db.prepare("UPDATE quotations SET pdf_r2_key = ?, status = 'pdf_ready' WHERE id = ? AND delivery_attempt_id = ?").bind(key,quoteId,attempt).run();
    transportStarted = true;
    const messageId = await deps.send(s.customer.phone,{buffer:pdf,filename:`${quote.id}-v${quote.version}.pdf`,caption:`LegitForge approved quotation ${quote.id} v${quote.version}. One-time total: ${quoteAmount(quote,quote.total_amount)}. Please review the attached scope, separate recurring charges and terms.`},`quote:${quote.id}:v${quote.version}:${quote.content_hash}`);
    if (!messageId) throw new Error('WhatsApp transport did not confirm a message ID; delivery outcome requires reconciliation');
    const stamp = new Date(now).toISOString();
    await db.batch([
      db.prepare("UPDATE quotations SET status = 'sent', delivery_status = 'dispatched', delivery_message_id = ?, sent_at = ?, updated_at = ? WHERE id = ? AND delivery_attempt_id = ?").bind(messageId,stamp,stamp,quoteId,attempt),
      db.prepare("INSERT INTO audit_events (actor_identity,actor_role,action_type,target_id,after_state) VALUES ('quotation_dispatch','system','quote_dispatched',?,?)").bind(quoteId,JSON.stringify({version:quote.version,contentHash:quote.content_hash,messageId})),
    ]);
    return {ok:true,status:'dispatched'};
  } catch (error) {
    const status = transportStarted ? 'uncertain' : 'failed'; const message = error instanceof Error ? error.message : 'Quotation dispatch failed';
    await db.prepare('UPDATE quotations SET delivery_status = ?, delivery_error = ? WHERE id = ? AND delivery_attempt_id = ?').bind(status,message.slice(0,300),quoteId,attempt).run();
    return {ok:false,status,error:message};
  }
}
