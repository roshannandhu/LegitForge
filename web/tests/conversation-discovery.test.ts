import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { DEFAULT_SERVICES } from '../lib/business-brain';
import {
  conversationRequirements, conversationService, customerIntents, discoveryContext, ensureConversationProject,
  nextDiscoveryQuestion, persistConversationRequirements, validatedRequirements,
} from '../bot/conversation';
import { EXTRACT_SCHEMA, FACTS, answerPrompt, extractPrompt } from '../bot/text';

test('Discovery vocabulary covers every published service and custom enquiries, with MR Signage last', () => {
  assert.deepEqual(new Set(DEFAULT_SERVICES.map((service) => service.key)), new Set(['website', 'app', 'quote', 'whatsapp', 'n8n', 'seo', 'nfc', 'other', 'signage']));
  assert.equal(DEFAULT_SERVICES.at(-1)?.key, 'signage');
  for (const service of DEFAULT_SERVICES) {
    assert.ok(service.discoverySchema.some((field) => field.isCritical), `${service.key} has critical scope`);
    assert.equal(new Set(service.discoverySchema.map((field) => field.key)).size, service.discoverySchema.length);
    assert.ok(service.discoverySchema.every((field) => field.prompt.length > 0));
  }
  for (const [service, keys] of Object.entries({
    website: ['booking_workflow', 'payment_gateway', 'admin_dashboard', 'domain_hosting', 'content'],
    whatsapp: ['messaging_consent', 'human_handoff', 'crm_integration'],
    n8n: ['workflow_trigger', 'connected_apps', 'workflow_actions', 'error_handling'],
    seo: ['website_url', 'target_locations', 'competitors'],
    nfc: ['quantity', 'linked_destinations', 'fulfilment'],
    quote: ['approval_workflow', 'warranty_terms', 'claims_process'],
    signage: ['screen_count', 'device_models', 'scheduling'],
  })) {
    const actual = new Set(DEFAULT_SERVICES.find((item) => item.key === service)!.discoverySchema.map((field) => field.key));
    for (const key of keys) assert.ok(actual.has(key), `${service} discovers ${key}`);
  }
});

test('NLU schema preserves secondary pricing and meeting intent and never supplies unapproved policy defaults', () => {
  for (const key of ['intents', 'requirements', 'meeting_preference', 'next_field']) assert.ok(EXTRACT_SCHEMA.required.includes(key));
  assert.deepEqual(customerIntents({ kind: 'answer', price: true, intents: ['requirements', 'meeting', 'run_shell', 'meeting'] }), ['requirements', 'meeting', 'pricing']);
  const prompt = extractPrompt('need');
  assert.match(prompt, /EVERY applicable intent/);
  assert.match(prompt, /Tomorrow.*not the project delivery timeline/);
  assert.match(prompt, /exact short excerpt/);
  assert.doesNotMatch(FACTS, /30 days|1–2 weeks|3–6 weeks|100%|within 2 hours/);
  assert.match(answerPrompt('en'), /only current facts and approved answers/);
});

test('Requirement validation rejects suggestions, unknown fields, unsupported values and missing evidence', () => {
  const service = DEFAULT_SERVICES.find((item) => item.key === 'website')!;
  const text = 'Packages and booking please; no online payment. Maybe a dashboard later.';
  const rows = validatedRequirements({ requirements: [
    { field_key: 'package_listings', value: 'true', state: 'requested', evidence: 'Packages' },
    { field_key: 'booking_workflow', value: 'true', state: 'requested', evidence: 'booking please' },
    { field_key: 'payment_gateway', value: 'false', state: 'rejected', evidence: 'no online payment' },
    { field_key: 'admin_dashboard', value: 'dashboard', state: 'mentioned', evidence: 'Maybe a dashboard later' },
    { field_key: 'customer_login', value: 'true', state: 'suggested', evidence: 'Packages' },
    { field_key: 'source_wamid', value: 'other', state: 'requested', evidence: 'Packages' },
    { field_key: 'booking_workflow', value: 'yes', state: 'requested', evidence: 'booking please' },
    { field_key: 'languages', value: 'Spanish', state: 'requested', evidence: 'Spanish' },
    { field_key: 'site_goal', value: 'invented-choice', state: 'requested', evidence: 'Packages' },
  ] }, text, service);
  assert.deepEqual(rows.map((row) => [row.field_key, row.state]), [
    ['package_listings', 'requested'], ['booking_workflow', 'requested'], ['payment_gateway', 'rejected'], ['admin_dashboard', 'mentioned'],
  ]);
  const nfc = DEFAULT_SERVICES.find((item) => item.key === 'nfc')!;
  assert.equal(validatedRequirements({ requirements: [{ field_key: 'quantity', value: '-2', state: 'requested', evidence: '2' }] }, '2', nfc).length, 0);
});

test('Real local D1: current admin schemas, pinned projects, corrections, replay safety and owner isolation', async (t) => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', compatibilityDate: '2026-09-25', d1Databases: ['DB'] }));
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB') as unknown as D1Database;
  for (const file of (await readdir('migrations')).filter((file) => file.endsWith('.sql')).sort()) {
    await db.exec((await readFile(`migrations/${file}`, 'utf8')).replace(/--[^\n]*/g, '').replace(/\r?\n/g, ' '));
  }
  const customer = { waId: '919811111111', phone: '919811111111', name: 'Ravi', lang: 'en', serviceKey: 'website', brief: 'Travel agency website' };
  const projectA = (await ensureConversationProject(db, { ...customer, leadId: 'legacy_A' }))!;
  const replay = (await ensureConversationProject(db, { ...customer, leadId: 'legacy_A' }))!;
  const projectB = (await ensureConversationProject(db, { ...customer, leadId: 'legacy_B' }))!;
  assert.equal(projectA.id, replay.id, 'retry pins the original project');
  assert.notEqual(projectA.id, projectB.id, 'same-service enquiry is an independent project');
  assert.equal(projectA.customer_id, projectB.customer_id);
  assert.equal(await ensureConversationProject(db, { ...customer, waId: 'web:unverified', leadId: 'unverified' }), null, 'typed website phone cannot impersonate WhatsApp');
  await assert.rejects(() => ensureConversationProject(db, { ...customer, waId: '919822222222', phone: '919822222222', leadId: 'legacy_A' }), /identity does not match/);

  const service = (await conversationService(db, 'website'))!;
  const firstMessage = 'I need online payments and online booking.';
  const first = validatedRequirements({ requirements: [
    { field_key: 'payment_gateway', value: 'true', state: 'requested', evidence: 'online payments' },
    { field_key: 'booking_workflow', value: 'true', state: 'requested', evidence: 'online booking' },
  ] }, firstMessage, service);
  await persistConversationRequirements(db, projectA, customer.waId, 'wamid.first', first);
  await persistConversationRequirements(db, projectA, customer.waId, 'wamid.first', first);
  const audit = await db.prepare("SELECT * FROM audit_events WHERE action_type = 'requirement_update'").all();
  assert.equal(audit.results.length, 2, 'message replay does not duplicate requirement history');
  await persistConversationRequirements(db, projectB, customer.waId, 'wamid.second-project', first);

  const correctionMessage = 'Actually remove online payment, only WhatsApp enquiries.';
  const correction = validatedRequirements({ requirements: [
    { field_key: 'payment_gateway', value: 'false', state: 'rejected', evidence: 'remove online payment' },
    { field_key: 'enquiry_channel', value: 'WhatsApp', state: 'requested', evidence: 'only WhatsApp enquiries' },
  ] }, correctionMessage, service);
  await persistConversationRequirements(db, projectA, customer.waId, 'wamid.correction', correction);
  await persistConversationRequirements(db, projectA, customer.waId, 'wamid.first', first);
  const a = await conversationRequirements(db, projectA.id);
  const b = await conversationRequirements(db, projectB.id);
  assert.equal(a.find((row) => row.field_key === 'payment_gateway')?.field_value, 'false', 'a replay of an older message cannot undo a correction');
  assert.equal(a.find((row) => row.field_key === 'payment_gateway')?.state, 'rejected');
  assert.equal(b.find((row) => row.field_key === 'payment_gateway')?.field_value, 'true', 'other project is untouched');
  const paymentHistory = await db.prepare("SELECT * FROM audit_events WHERE target_id = ? ORDER BY id").bind(`${projectA.id}_payment_gateway`).all<{ before_state: string; after_state: string }>();
  assert.equal(paymentHistory.results.length, 2);
  assert.equal(JSON.parse(paymentHistory.results[1].before_state).value, 'true', 'prior requirement remains in immutable audit');
  assert.equal(JSON.parse(paymentHistory.results[1].after_state).value, 'false');
  await assert.rejects(() => persistConversationRequirements(db, projectA, '919822222222', 'wamid.attack', correction), /does not own/);
  assert.equal(nextDiscoveryQuestion(service, a, 'payment_gateway')?.key, 'business_type', 'AI cannot re-ask rejected fields or skip missing critical scope');
  assert.match(discoveryContext(service, a), /"state":"rejected"/);

  const customField = { key: 'branches', label: 'Branches', prompt: 'How many branches need this website?', fieldType: 'number', isCritical: true, pricingImpact: true, timelineImpact: true };
  await db.prepare('UPDATE service_catalog SET discovery_schema = ? WHERE key = ?').bind(JSON.stringify([customField]), 'website').run();
  const updated = (await conversationService(db, 'website'))!;
  assert.equal(updated.discoverySchema.find((row) => row.key === 'branches')?.prompt, customField.prompt);
  assert.ok(updated.discoverySchema.some((row) => row.key === 'payment_gateway'), 'shared scope survives admin extension');
  await db.prepare('UPDATE service_catalog SET is_active = 0 WHERE key = ?').bind('website').run();
  assert.equal(await conversationService(db, 'website'), null, 'disabled service does not fall back to active');
  await assert.rejects(() => ensureConversationProject(db, { ...customer, leadId: 'disabled' }), /unavailable/);
});
