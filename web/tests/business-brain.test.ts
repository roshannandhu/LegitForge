import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import {
  DEFAULT_SERVICES,
  DEFAULT_PRICING_RULES,
  evaluateQuoteReadiness,
  calculateServiceEstimate,
  calculatePertDuration,
  loadApprovedPricing,
  loadApprovedCommercialTerms,
  validateCommercialTerms,
} from '../lib/business-brain';
import { TEST_NOW, TEST_TERMS, TEST_PRICING, quotationFixture, seedApprovedTestPricing } from './quotation-fixtures';

test('Business Brain: Service Catalog & Discovery Schema', () => {
  assert.ok(DEFAULT_SERVICES.length >= 4, 'Includes core services');
  const website = DEFAULT_SERVICES.find((s) => s.key === 'website');
  assert.ok(website, 'Website service exists');
  assert.equal(website?.pricingModel, 'component_estimate');
  const critical = website?.discoverySchema.filter((f) => f.isCritical);
  assert.ok(critical && critical.length >= 2, 'Website has required critical fields');
});

test('Business Brain: Quote Readiness Scoring', () => {
  // 1. Missing all fields
  const empty = evaluateQuoteReadiness('website', {});
  assert.equal(empty.isReady, false);
  assert.equal(empty.score, 0);
  assert.ok(empty.criticalMissing.length >= 2, 'Flags missing critical fields');

  // 2. Critical fields provided
  const ready = evaluateQuoteReadiness('website', {
    business_type: 'Travel Agency',
    site_goal: 'enquiries',
  });
  assert.equal(ready.isReady, true, 'Ready when all critical fields are satisfied');
  assert.ok(ready.score > 0 && ready.score < 1, 'Partial completeness score calculated');
});

test('Business Brain: pricing has no unapproved fallback and uses integer paise with explicit tax policy', () => {
  assert.deepEqual(DEFAULT_PRICING_RULES,{});
  assert.throws(() => calculateServiceEstimate('website',{}),/Approved versioned commercial terms/);
  assert.throws(() => calculateServiceEstimate('website',{},[],TEST_TERMS,TEST_NOW),/Approved pricing rules/);
  const base = calculateServiceEstimate('website',{site_goal:'enquiries'},TEST_PRICING,TEST_TERMS,TEST_NOW);
  assert.equal(base.subtotal,1500000); assert.equal(base.taxAmount,0); assert.equal(base.totalAmount,1500000); assert.equal(base.amountUnit,'minor');
  const full = calculateServiceEstimate('website',{site_goal:'online_booking',booking_workflow:'true',payment_gateway:'true'},TEST_PRICING,{...TEST_TERMS,taxApplicable:true,taxRate:0.18},TEST_NOW);
  assert.equal(full.subtotal,2900000); assert.equal(full.taxAmount,522000); assert.equal(full.totalAmount,3422000); assert.equal(full.lineItems.length,3); assert.equal(full.pricingSnapshot.length,3);
  const noPayment = calculateServiceEstimate('website',{booking_workflow:'true',payment_gateway:'false'},TEST_PRICING,TEST_TERMS,TEST_NOW); assert.equal(noPayment.lineItems.length,2);
  assert.throws(() => calculateServiceEstimate('website',{booking_workflow:'true'},[TEST_PRICING[0]],TEST_TERMS,TEST_NOW),/rate missing/);
  assert.throws(() => calculateServiceEstimate('website',{},[{...TEST_PRICING[0],approvalStatus:'draft'}],TEST_TERMS,TEST_NOW),/Unapproved/);
  assert.throws(() => calculateServiceEstimate('website',{},[{...TEST_PRICING[0],effectiveFrom:'2099-01-01'}],TEST_TERMS,TEST_NOW),/effective/);
  assert.throws(() => calculateServiceEstimate('website',{},[{...TEST_PRICING[0],reviewAt:'2025-01-01'}],TEST_TERMS,TEST_NOW),/effective/);
  assert.throws(() => calculateServiceEstimate('website',{},[TEST_PRICING[0],{...TEST_PRICING[1],currency:'USD'}],TEST_TERMS,TEST_NOW),/Mixed/);
  assert.throws(() => validateCommercialTerms({...TEST_TERMS,paymentMilestones:[{percent:40,title:'test',description:''}]},'website',TEST_NOW),/100 percent/);
});

test('Business Brain: the clinic wording the bot stores (patient_appointment_booking) prices the booking engine like "true"', () => {
  const booked = calculateServiceEstimate('website',{booking_workflow:'patient_appointment_booking'},TEST_PRICING,TEST_TERMS,TEST_NOW);
  assert.equal(booked.lineItems.length,2); assert.ok(booked.lineItems.some((item) => item.componentKey === 'booking_engine'));
  assert.equal(booked.subtotal,calculateServiceEstimate('website',{booking_workflow:'true'},TEST_PRICING,TEST_TERMS,TEST_NOW).subtotal);
  assert.equal(calculateServiceEstimate('website',{booking_workflow:'false'},TEST_PRICING,TEST_TERMS,TEST_NOW).lineItems.length,1,'a declined booking stays unpriced');
});

test('Business Brain: recurring charges are separated and quantity is validated', () => {
  const terms = {...TEST_TERMS,id:'test-signage-policy',serviceKey:'signage'};
  const rate = {...TEST_PRICING[0],serviceKey:'signage',componentKey:'screen_monthly',rateType:'monthly_subscription' as const,baseAmount:10000};
  const estimate = calculateServiceEstimate('signage',{screen_count:'3'},[rate],terms,TEST_NOW);
  assert.equal(estimate.subtotal,0); assert.equal(estimate.recurringLineItems[0].amount,30000);
  assert.throws(() => calculateServiceEstimate('signage',{screen_count:'-3'},[rate],terms,TEST_NOW),/quantity/);
});

test('Business Brain: current approved D1 rates and policies are retrieved; draft and expired prices are withheld', async t => {
  const {mf,db} = await quotationFixture(); t.after(() => mf.dispose());
  assert.deepEqual(await loadApprovedPricing(db,'website',TEST_NOW),[]);
  await seedApprovedTestPricing(db);
  assert.equal((await loadApprovedPricing(db,'website',TEST_NOW)).length,3);
  assert.equal((await loadApprovedCommercialTerms(db,'website',TEST_NOW))?.id,TEST_TERMS.id);
  await db.prepare("UPDATE pricing_rules SET approval_status = 'draft' WHERE component_key = 'base_site'").run();
  assert.equal((await loadApprovedPricing(db,'website',TEST_NOW)).length,2);
  await db.prepare("UPDATE pricing_rules SET effective_until = '2020-01-01'").run();
  assert.deepEqual(await loadApprovedPricing(db,'website',TEST_NOW),[]);
});

test('Business Brain: PERT Delivery Duration Model', () => {
  const duration = calculatePertDuration('website', 2);
  assert.ok(duration.optimistic <= duration.likely, 'Optimistic <= Likely');
  assert.ok(duration.likely <= duration.pessimistic, 'Likely <= Pessimistic');
  const expectedFormula = Math.round((duration.optimistic + 4 * duration.likely + duration.pessimistic) / 6);
  assert.equal(duration.expected, expectedFormula, 'Expected matches PERT weighted formula');
});

test('Business Brain: D1 Database Migration 0019 Schema Verification', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: 'export default { fetch() { return new Response("ok"); } }',
    compatibilityDate: '2026-09-25',
    d1Databases: ['DB'],
  }));

  const db = await mf.getD1Database('DB');
  const files = (await readdir('migrations')).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    const sql = (await readFile(`migrations/${file}`, 'utf8')).replace(/--[^\n]*/g, '').replace(/\r?\n/g, ' ');
    await db.exec(sql);
  }

  // Verify service_catalog seeded rows
  const services = await db.prepare('SELECT * FROM service_catalog WHERE is_active = 1').all();
  assert.ok(services.results.length >= 8, 'All 8 core services seeded in D1');

  // Verify pricing_rules: zero unapproved default seeds exist in migration
  const rules = await db.prepare('SELECT * FROM pricing_rules WHERE is_active = 1').all();
  assert.equal(rules.results.length, 0, 'No invented production prices are seeded');

  // Verify pricing_rules schema supports approved rate card with provenance
  await db.prepare(`
    INSERT INTO pricing_rules (id, service_key, component_key, component_name, rate_type, base_amount, currency, tax_rate, is_active, version, approved_by, notes)
    VALUES ('PR-TEST-1', 'signage', 'screen_sub', 'MR Signage Screen Subscription', 'monthly_subscription', 2499, 'INR', 0, 1, 1, 'admin@legitforge.com', 'Approved by admin')
  `).run();

  const signageRule = await db.prepare("SELECT * FROM pricing_rules WHERE service_key = 'signage'").first<any>();
  assert.equal(signageRule.base_amount, 2499, 'Approved pricing rule stores base amount');
  assert.equal(signageRule.approved_by, 'admin@legitforge.com', 'Provenance is recorded');

  // Verify Multi-Project table structure
  await db.prepare("INSERT INTO customers (id, wa_id, phone, display_name) VALUES ('LF-C-001', '919876543210', '919876543210', 'Alice')").run();
  await db.prepare("INSERT INTO customer_projects (id, customer_id, service_key, title) VALUES ('LF-P-001', 'LF-C-001', 'website', 'Travel Website')").run();
  await db.prepare("INSERT INTO customer_projects (id, customer_id, service_key, title) VALUES ('LF-P-002', 'LF-C-001', 'signage', 'Office Screens')").run();

  const customerProjects = await db.prepare("SELECT * FROM customer_projects WHERE customer_id = 'LF-C-001'").all();
  assert.equal(customerProjects.results.length, 2, 'Customer can have multiple independent projects');

  // Clean teardown
  await mf.dispose();
});
