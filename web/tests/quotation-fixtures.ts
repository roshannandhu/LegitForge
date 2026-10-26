/** Isolated commercial examples; never production policy or live customer data. */
import { readFile } from 'node:fs/promises';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import type { PricingRule, ServiceCommercialTerms } from '../lib/business-brain';
import type { QuotationDraftParams } from '../lib/quotations';
export const TEST_NOW = Date.parse('2026-10-21T10:00:00Z');
export const TEST_TERMS: ServiceCommercialTerms = {id:'TEST-POLICY-WEBSITE',serviceKey:'website',version:1,approvalStatus:'approved',approvedBy:'Isolated Test Owner',source:'Isolated test fixture - not LegitForge policy',effectiveFrom:'2026-01-01T00:00:00Z',reviewAt:'2099-01-01T00:00:00Z',taxApplicable:false,taxRate:0,taxLabel:'Test tax',validityDays:7,paymentMilestones:[],termsAndConditions:['ISOLATED SAMPLE - These are test terms, not an offer or business policy.']};
export const TEST_PRICING: PricingRule[] = [
  {id:'test-base',serviceKey:'website',componentKey:'base_site',componentName:'Test travel agency website',rateType:'fixed',baseAmount:1500000,currency:'INR',taxRate:0,version:1,approvedBy:'Test Owner',effectiveFrom:'2026-01-01',reviewAt:'2099-01-01',approvalStatus:'approved',source:'Isolated test fixture',amountUnit:'minor'},
  {id:'test-booking',serviceKey:'website',componentKey:'booking_engine',componentName:'Test online booking',rateType:'add_on',baseAmount:800000,currency:'INR',taxRate:0,version:1,approvedBy:'Test Owner',effectiveFrom:'2026-01-01',reviewAt:'2099-01-01',approvalStatus:'approved',source:'Isolated test fixture',amountUnit:'minor'},
  {id:'test-payment',serviceKey:'website',componentKey:'payment_gateway',componentName:'Test online payments',rateType:'add_on',baseAmount:600000,currency:'INR',taxRate:0,version:1,approvedBy:'Test Owner',effectiveFrom:'2026-01-01',reviewAt:'2099-01-01',approvalStatus:'approved',source:'Isolated test fixture',amountUnit:'minor'},
];
export async function quotationFixture() {
  const mf = new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("isolated test");}}',d1Databases:['DB'],r2Buckets:['MEDIA']}));
  const db = await mf.getD1Database('DB');
  for (const file of ['0019_business_os.sql','0020_quote_safety.sql']) { const sql = (await readFile(`migrations/${file}`,'utf8')).replace(/--[^\n]*/g,'').replace(/\r?\n/g,' '); await db.exec(sql); }
  await db.prepare("INSERT INTO customers (id,wa_id,phone,display_name) VALUES ('test-customer','919000000001','919000000001','Isolated Travel Customer')").run();
  await db.prepare("INSERT INTO customer_projects (id,customer_id,service_key,title,brief_summary) VALUES ('test-project','test-customer','website','ISOLATED SAMPLE Travel Website','Tour packages, WhatsApp enquiries and online booking')").run();
  return {mf,db,bucket:await mf.getR2Bucket('MEDIA')};
}
export const draftParams = (overrides: Partial<QuotationDraftParams> = {}): QuotationDraftParams => ({projectId:'test-project',customerId:'test-customer',serviceKey:'website',serviceTitle:'Travel website',summary:'ISOLATED SAMPLE - tour packages, WhatsApp enquiry and booking.',features:['Tour packages','WhatsApp enquiry','Online booking'],lineItems:[{key:'base',title:'Test website',specification:'Tour package pages and enquiry workflow',units:1,unitPrice:15000,total:15000},{key:'booking',title:'Test booking',specification:'Online booking requests without online payment',units:1,unitPrice:8000,total:8000}],pert:{optimistic:10,nominal:14,pessimistic:21},commercialTerms:structuredClone(TEST_TERMS),now:TEST_NOW,...overrides});
export async function seedApprovedTestPricing(db: D1Database) {
  await db.prepare("INSERT INTO commercial_terms (id,service_key,version,approval_status,terms_json) VALUES (?,?,?,'approved',?)").bind(TEST_TERMS.id!,'website',1,JSON.stringify(TEST_TERMS)).run();
  for (const r of TEST_PRICING) await db.prepare("INSERT INTO pricing_rules (id,service_key,component_key,component_name,rate_type,base_amount,currency,tax_rate,version,approved_by,effective_from,approval_status,source_ref,review_at,amount_unit) VALUES (?,?,?,?,?,?,?,?,?,?,?,'approved',?,?,?)").bind(r.id,r.serviceKey,r.componentKey,r.componentName,r.rateType,r.baseAmount,r.currency,r.taxRate,r.version,r.approvedBy,r.effectiveFrom,r.source!,r.reviewAt!,r.amountUnit!).run();
}
