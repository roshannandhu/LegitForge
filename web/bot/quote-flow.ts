import { conversationService } from './conversation';
import { evaluateQuoteReadiness, calculateServiceEstimate, loadApprovedCommercialTerms, loadApprovedPricing, type DiscoveryField } from '../lib/business-brain';
import { createQuotationDraft, type QuotationRecord } from '../lib/quotations';

/** Called only after the customer confirms their scoped project summary. No external I/O. */
export async function prepareConversationQuotation(db: D1Database, projectId: string, waId: string, now: number, options: {scopeConfirmed: boolean; requestKey?: string}): Promise<{ok: boolean; message: string; quotation?: QuotationRecord}> {
  if (!options.scopeConfirmed) return {ok:false,message:'Please confirm the requirements summary before preparing a quotation.'};
  const project = await db.prepare('SELECT p.*, c.wa_id FROM customer_projects p JOIN customers c ON c.id = p.customer_id WHERE p.id = ? AND c.wa_id = ?').bind(projectId,waId).first<{id:string;customer_id:string;service_key:string;title:string;brief_summary:string}>();
  if (!project) return {ok:false,message:'This project does not belong to the current customer.'};
  const requestKey = options.requestKey ? `${project.id}:${options.requestKey}` : undefined;
  if (requestKey) {
    const existing = await db.prepare('SELECT * FROM quotations WHERE request_key = ? AND project_id = ? AND customer_id = ?').bind(requestKey,project.id,project.customer_id).first<QuotationRecord>();
    if (existing) return {ok:true,message:`Quotation ${existing.id} v${existing.version} is already prepared for team review.`,quotation:existing};
  }
  const service = await conversationService(db,project.service_key);
  if (!service) return {ok:false,message:'This service is unavailable for quotation.'};
  const rows = (await db.prepare("SELECT field_key,field_value FROM project_requirements WHERE project_id = ? AND state = 'confirmed' ORDER BY updated_at ASC, rowid ASC").bind(projectId).all<{field_key:string;field_value:string}>()).results;
  const requirements = Object.fromEntries(rows.map(row => [row.field_key,row.field_value]));
  const readiness = evaluateQuoteReadiness(project.service_key,requirements,[service]);
  if (!readiness.isReady) return {ok:false,message:`Please confirm these scope details first: ${readiness.criticalMissing.map((field: DiscoveryField) => field.label).join(', ')}.`};
  const terms = await loadApprovedCommercialTerms(db,project.service_key,now);
  const rates = await loadApprovedPricing(db,project.service_key,now);
  if (!terms || !rates.length) return {ok:false,message:'The team needs to review and configure approved rates and commercial terms before a price or formal quotation can be prepared.'};
  try {
    const estimate = calculateServiceEstimate(project.service_key,requirements,rates,terms,now);
    const quotation = await createQuotationDraft(db,{projectId:project.id,customerId:project.customer_id,serviceKey:project.service_key,serviceTitle:project.title,summary:project.brief_summary || Object.entries(requirements).map(([key,value]) => `${key}: ${value}`).join('; '),features:Object.entries(requirements).map(([key,value]) => `${key}: ${value}`),lineItems:[...estimate.lineItems.map(item => ({key:item.componentKey,title:item.name,specification:item.description || '',units:1,unitPrice:item.amount,total:item.amount,billing:'one_time' as const})),...estimate.recurringLineItems.map(item => ({key:item.componentKey,title:item.name,specification:item.description || '',units:1,unitPrice:item.amount,total:item.amount,billing:'monthly' as const}))],pert:{optimistic:estimate.pertDays.optimistic,nominal:estimate.pertDays.likely,pessimistic:estimate.pertDays.pessimistic},commercialTerms:terms,currency:estimate.currency,amountUnit:'minor',pricingSnapshot:estimate.pricingSnapshot,assumptions:estimate.assumptions,now,requestKey});
    await db.batch([
      db.prepare("UPDATE customer_projects SET status = 'awaiting_approval', updated_at = ? WHERE id = ? AND customer_id = ?").bind(new Date(now).toISOString(),project.id,project.customer_id),
      db.prepare("INSERT INTO audit_events (actor_identity,actor_role,action_type,target_id,after_state) VALUES (?,'customer','quote_draft_created',?,?)").bind(waId,quotation.id,JSON.stringify({version:quotation.version,contentHash:quotation.content_hash})),
    ]);
    return {ok:true,message:`Your requirements have been saved as quotation ${quotation.id} v${quotation.version}. The team must review and approve this exact scope before an official PDF is sent.`,quotation};
  } catch (error) {
    if (error instanceof Error && /Approved rate missing|approved fixed scope|quantity/i.test(error.message)) return {ok:false,message:'The confirmed scope needs a custom team review because applicable approved component pricing is incomplete.'};
    throw error;
  }
}
