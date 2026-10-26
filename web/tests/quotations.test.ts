import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { createQuotationDraft, approveQuotation, generateQuotationHtml, generateQuotationPdf, formatCurrency, deliverApprovedQuotation, calculatePertFromValues, type QuotationRecord } from '../lib/quotations';
import { prepareConversationQuotation } from '../bot/quote-flow';
import { quotationFixture, draftParams, TEST_NOW, seedApprovedTestPricing } from './quotation-fixtures';

const expectation = (q: QuotationRecord) => ({version:q.version,contentHash:q.content_hash!});
test('Quotation money uses exact minor units and validates currency precision, quantities, totals and PERT', async t => {
  const {mf,db} = await quotationFixture(); t.after(() => mf.dispose());
  assert.equal(formatCurrency(4500001,'INR','minor'),'₹45,000.01');
  const q = await createQuotationDraft(db,draftParams({lineItems:[{key:'fraction',title:'Fraction test',specification:'Test only',units:3,unitPrice:0.1,total:0.3}],commercialTerms:{...draftParams().commercialTerms!,taxApplicable:true,taxRate:0.18}}));
  assert.equal(q.subtotal,30); assert.equal(q.tax_amount,5); assert.equal(q.total_amount,35); assert.equal(q.amount_unit,'minor');
  await assert.rejects(createQuotationDraft(db,draftParams({lineItems:[{key:'bad',title:'Bad',specification:'',units:2,unitPrice:100,total:100}]})),/does not match/);
  await assert.rejects(createQuotationDraft(db,draftParams({lineItems:[{key:'bad',title:'Bad',specification:'',units:1,unitPrice:0.001,total:0.001}]})),/precision/);
  await assert.rejects(createQuotationDraft(db,draftParams({commercialTerms:undefined})),/Approved versioned commercial/);
  await assert.rejects(createQuotationDraft(db,draftParams({customerId:'another-customer'})),/isolation/);
  assert.throws(() => calculatePertFromValues(14,10,20),/PERT/);
});

test('Quotation approval requires owner/admin, exact version/hash, unexpired reviewed terms and immutable snapshots', async t => {
  const {mf,db} = await quotationFixture(); t.after(() => mf.dispose());
  const q = await createQuotationDraft(db,draftParams());
  assert.equal((await approveQuotation(db,q.id,'sales','sales',expectation(q),TEST_NOW)).ok,false);
  assert.equal((await approveQuotation(db,q.id,'owner','owner',undefined,TEST_NOW)).ok,false);
  assert.equal((await approveQuotation(db,q.id,'owner','owner',{...expectation(q),version:2},TEST_NOW)).ok,false);
  assert.equal((await approveQuotation(db,q.id,'owner','owner',{version:1,contentHash:'0'.repeat(64)},TEST_NOW)).ok,false);
  assert.equal((await approveQuotation(db,q.id,'owner','owner',expectation(q),TEST_NOW+8*86400000)).ok,false);
  const approved = await approveQuotation(db,q.id,'test-owner','owner',expectation(q),TEST_NOW); assert.equal(approved.ok,true);
  assert.equal(approved.quotation?.approved_version,1); assert.equal(approved.quotation?.approved_content_hash,q.content_hash);
  await assert.rejects(db.prepare("UPDATE quotations SET scope_snapshot = '{}' WHERE id = ?").bind(q.id).run(),/immutable/);
  await assert.rejects(db.prepare("UPDATE quotations SET total_amount = 1 WHERE id = ?").bind(q.id).run(),/immutable/);
  await assert.rejects(db.prepare("UPDATE quotations SET approved_by = 'someone' WHERE id = ?").bind(q.id).run(),/immutable/);
  const audits = await db.prepare("SELECT * FROM audit_events WHERE target_id = ? AND action_type = 'quote_approved'").bind(q.id).all(); assert.equal(audits.results.length,1);
  assert.equal((await approveQuotation(db,q.id,'test-owner','owner',expectation(q),TEST_NOW)).ok,true);
});

test('HTML escapes customer content; PDF retains long scope and all line items across pages, draft is labelled', async t => {
  const {mf,db} = await quotationFixture(); t.after(() => mf.dispose());
  const items = Array.from({length:18},(_,i) => ({key:`item-${i}`,title:`Deliverable ${i+1}`,specification:'Long approved test specification covering workflow, customer roles, content and acceptance criteria. '.repeat(3),units:1,unitPrice:10,total:10}));
  const q = await createQuotationDraft(db,draftParams({summary:'<script>alert(1)</script> & approved sample',lineItems:items}));
  const s = JSON.parse(q.scope_snapshot);
  const html = generateQuotationHtml(q,s.customer,s.project);
  assert.ok(html.includes('&lt;script&gt;')); assert.ok(!html.includes('<script>')); assert.ok(!html.includes('50%')); assert.ok(!html.includes('30 days')); assert.ok(html.includes('DRAFT - NOT AN OFFICIAL OFFER'));
  const pdf = await generateQuotationPdf(q,s.customer,s.project); assert.equal(new TextDecoder().decode(pdf.slice(0,5)),'%PDF-');
  assert.ok((await PDFDocument.load(pdf)).getPageCount() >= 3);
  await assert.rejects(generateQuotationPdf({...q,total_amount:1},s.customer,s.project),/integrity/);
  await assert.rejects(generateQuotationPdf(q,{...s.customer,id:'other'},s.project),/context mismatch/);
});

test('Private R2 upload and acknowledged transport transition sent only after message ID; repeat send is suppressed', async t => {
  const {mf,db,bucket} = await quotationFixture(); t.after(() => mf.dispose());
  const q = await createQuotationDraft(db,draftParams()); await approveQuotation(db,q.id,'test-owner','owner',expectation(q),TEST_NOW);
  let sends = 0;
  const send = async (to:string,document:{buffer:Uint8Array;filename:string},key:string) => { sends++; assert.equal(to,'919000000001'); assert.ok(document.buffer.length>1000); assert.ok(key.includes(q.content_hash!)); const current = await db.prepare('SELECT * FROM quotations WHERE id = ?').bind(q.id).first<QuotationRecord>(); assert.equal(current?.status,'pdf_ready'); assert.equal(current?.sent_at,null); return 'test-message-id'; };
  const result = await deliverApprovedQuotation(db,q.id,{bucket: bucket as any,send},TEST_NOW); assert.equal(result.ok,true);
  const saved = await db.prepare('SELECT * FROM quotations WHERE id = ?').bind(q.id).first<QuotationRecord>(); assert.equal(saved?.status,'sent'); assert.equal(saved?.delivery_status,'dispatched'); assert.equal(saved?.delivery_message_id,'test-message-id');
  assert.match(saved?.pdf_r2_key || '',new RegExp(`/v1-${q.content_hash}.pdf$`)); assert.ok(await bucket.get(saved!.pdf_r2_key!));
  await deliverApprovedQuotation(db,q.id,{bucket: bucket as any,send},TEST_NOW); assert.equal(sends,1);
  const revised = await createQuotationDraft(db,draftParams({features:['WhatsApp enquiry only']})); assert.equal(revised.version,2); assert.equal(revised.status,'awaiting_approval');
  const original = await db.prepare('SELECT * FROM quotations WHERE id = ?').bind(q.id).first<QuotationRecord>(); assert.equal(original?.scope_snapshot,q.scope_snapshot); assert.equal(original?.status,'sent');
});

test('R2 failure stops transport, and missing transport acknowledgement stays uncertain without sent timestamp', async t => {
  const {mf,db,bucket} = await quotationFixture(); t.after(() => mf.dispose());
  const q = await createQuotationDraft(db,draftParams()); await approveQuotation(db,q.id,'test-owner','owner',expectation(q),TEST_NOW);
  let sends = 0; const send = async () => {sends++; return null;};
  const failed = await deliverApprovedQuotation(db,q.id,{bucket:{put:async()=>{throw new Error('isolated storage failure');}} as any,send},TEST_NOW); assert.equal(failed.status,'failed'); assert.equal(sends,0);
  const uncertain = await deliverApprovedQuotation(db,q.id,{bucket: bucket as any,send},TEST_NOW); assert.equal(uncertain.status,'uncertain'); assert.equal(sends,1);
  const row = await db.prepare('SELECT * FROM quotations WHERE id = ?').bind(q.id).first<QuotationRecord>(); assert.equal(row?.sent_at,null); assert.equal(row?.status,'pdf_ready');
  await deliverApprovedQuotation(db,q.id,{bucket: bucket as any,send},TEST_NOW); assert.equal(sends,1,'uncertain external dispatch must be reconciled, never blindly retried');
});

test('Confirmed customer scope to estimate/draft rejects missing approval and cross-customer projects', async t => {
  const {mf,db} = await quotationFixture(); t.after(() => mf.dispose());
  assert.equal((await prepareConversationQuotation(db,'test-project','919000000001',TEST_NOW,{scopeConfirmed:false})).ok,false);
  assert.equal((await prepareConversationQuotation(db,'test-project','another-customer',TEST_NOW,{scopeConfirmed:true})).ok,false);
  for (const [key,value] of Object.entries({business_type:'Travel agency',site_goal:'online_booking',booking_workflow:'true',payment_gateway:'false'})) await db.prepare("INSERT INTO project_requirements (id,project_id,field_key,field_value,state) VALUES (?,'test-project',?,?,'confirmed')").bind(`test-${key}`,key,value).run();
  const missing = await prepareConversationQuotation(db,'test-project','919000000001',TEST_NOW,{scopeConfirmed:true}); assert.equal(missing.ok,false); assert.match(missing.message,/approved rates/);
  await seedApprovedTestPricing(db);
  const result = await prepareConversationQuotation(db,'test-project','919000000001',TEST_NOW,{scopeConfirmed:true}); assert.equal(result.ok,true); assert.equal(result.quotation?.subtotal,2300000); assert.equal(result.quotation?.tax_amount,0); assert.equal(result.quotation?.status,'awaiting_approval');
});
