import test from 'node:test';
import assert from 'node:assert/strict';
import { businessDb } from './business-db';
import * as XLSX from 'xlsx';
import {
  getOrCreateCustomer,
  createCustomerProject,
  closeCustomerProject,
  saveProjectRequirement,
  getProjectRequirementsMap,
} from '../lib/crm';
import {
  sanitizeCellText,
  normalizePhone,
  parseSpreadsheetContacts,
  commitContactsToD1,
} from '../lib/excel-import';

test('CRM: Multi-Project Isolation for Single Customer', async (t) => {
  const db = await businessDb(t);

  // 1. Create Customer
  const customer = await getOrCreateCustomer(db, '+91 98470 12345', 'Rohan Raj');
  assert.equal(customer.wa_id, '919847012345');
  assert.equal(customer.display_name, 'Rohan Raj');

  // Fetching same phone returns existing customer without duplication
  const existing = await getOrCreateCustomer(db, '919847012345');
  assert.equal(existing.id, customer.id);

  // 2. Customer initiates Project A (Website)
  const projA = await createCustomerProject(db, customer.id, 'website', 'Hotel Booking Website');
  await saveProjectRequirement(db, projA.id, 'rooms_count', '25 rooms');
  await saveProjectRequirement(db, projA.id, 'payment_gateway', 'Razorpay');

  // 3. Customer initiates Project B (MR Signage)
  const projB = await createCustomerProject(db, customer.id, 'signage', 'Lobby Digital Signage');
  await saveProjectRequirement(db, projB.id, 'screen_count', '4 Android TVs');

  // Verify requirements isolation
  const reqsA = await getProjectRequirementsMap(db, projA.id);
  const reqsB = await getProjectRequirementsMap(db, projB.id);
  assert.deepEqual(reqsA, { rooms_count: '25 rooms', payment_gateway: 'Razorpay' });
  assert.deepEqual(reqsB, { screen_count: '4 Android TVs' });

  // 4. Close Project A (e.g. Completed)
  await closeCustomerProject(db, projA.id, 'completed');

  // Verify Project A is closed, Project B is still active and untouched
  const checkA = await db.prepare('SELECT status FROM customer_projects WHERE id = ?').bind(projA.id).first<any>();
  const checkB = await db.prepare('SELECT status FROM customer_projects WHERE id = ?').bind(projB.id).first<any>();
  assert.equal(checkA.status, 'completed');
  assert.equal(checkB.status, 'discovery');

  // Verify customer record still exists with full integrity
  const checkCust = await db.prepare('SELECT * FROM customers WHERE id = ?').bind(customer.id).first<any>();
  assert.ok(checkCust);
  assert.equal(checkCust.display_name, 'Rohan Raj');
});

test('Excel Import: Formula injection defense and phone normalization', () => {
  // Formula injection stripping
  assert.equal(sanitizeCellText("=CMD|' /C calc'!A0"), "CMD|' /C calc'!A0");
  assert.equal(sanitizeCellText("+123456"), '123456');
  assert.equal(sanitizeCellText('@SUM(A1:A10)'), 'SUM(A1:A10)');
  assert.equal(sanitizeCellText('   Normal Name   '), 'Normal Name');

  // Phone normalization
  assert.equal(normalizePhone('9847012345'), '919847012345', '10-digit Indian number gets 91 prefix');
  assert.equal(normalizePhone('09847012345'), '919847012345', '11-digit with leading 0 normalized');
  assert.equal(normalizePhone('+91 98470-12345'), '919847012345', 'Formatted string cleaned');
  assert.equal(normalizePhone('+1 (555) 234-5678'), '15552345678', 'US international number preserved');
  assert.equal(normalizePhone('12345'), null, 'Short invalid numbers rejected');
});

test('Excel Import: Spreadsheet parsing, deduplication & DPDP 2025 quarantine', async (t) => {
  const db = await businessDb(t);

  // Create an in-memory workbook with XLSX
  const testData = [
    { Name: 'Alice Johnson', Phone: '+91 98470 11111', Company: 'Apex Ltd', Notes: 'Met at trade show' },
    { Name: 'Bob Smith', Phone: '98470 22222', Company: 'Beta Corp', Notes: '=DANGEROUS_FORMULA()' },
    { Name: 'Duplicate Bob', Phone: '919847022222', Company: 'Beta Corp', Notes: 'Duplicate phone' },
    { Name: 'Invalid Phone', Phone: '1234', Company: 'Nowhere', Notes: 'Too short' },
  ];

  const ws = XLSX.utils.json_to_sheet(testData);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Contacts');
  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

  // Parse contacts
  const result = parseSpreadsheetContacts(buffer, {
    defaultConsent: 'missing', // DPDP 2025: strictly quarantined by default
    sourceEvidence: 'expo_oct_2026.xlsx',
  });

  assert.equal(result.totalRows, 4);
  assert.equal(result.validContacts, 2, 'Must extract 2 unique valid contacts');
  assert.equal(result.duplicateCount, 1, 'Must detect 1 duplicate phone number');
  assert.equal(result.invalidPhoneCount, 1, 'Must filter 1 invalid phone number');
  assert.equal(result.quarantinedCount, 2, 'All imported contacts must be quarantined');

  // Verify formula sanitization on Bob's notes
  const bob = result.contacts.find((c) => c.phoneNormalized === '919847022222');
  assert.ok(bob);
  assert.equal(bob.notes, 'DANGEROUS_FORMULA()', 'Formula trigger = must be stripped');

  // Commit to D1
  const commitRes = await commitContactsToD1(db, result);
  assert.equal(commitRes.insertedConsent, 2);
  assert.equal(commitRes.insertedCustomers, 2);

  // Verify in contact_consent table that status is missing (quarantined)
  const consentRows = await db.prepare(
    "SELECT * FROM contact_consent WHERE consent_status = 'missing'"
  ).all<any>();
  assert.equal(consentRows.results.length, 2);
});

test('CRM IDs survive deletion gaps and concurrent customer/project creation', async (t) => {
  const db = await businessDb(t);
  const first = await getOrCreateCustomer(db, '919847010001');
  const gap = await getOrCreateCustomer(db, '919847010002');
  const last = await getOrCreateCustomer(db, '919847010003');
  await db.prepare('DELETE FROM customers WHERE id = ?').bind(gap.id).run();
  const next = await getOrCreateCustomer(db, '919847010004');
  assert.notEqual(next.id, last.id);
  const concurrent = await Promise.all(Array.from({ length: 8 }, (_, index) => getOrCreateCustomer(db, `91984701100${index}`)));
  assert.equal(new Set(concurrent.map((customer) => customer.id)).size, 8);
  const same = await Promise.all(Array.from({ length: 4 }, () => getOrCreateCustomer(db, '919847099999')));
  assert.equal(new Set(same.map((customer) => customer.id)).size, 1);
  const projects = await Promise.all(Array.from({ length: 5 }, (_, index) => createCustomerProject(db, first.id, 'website', `Site ${index}`)));
  assert.equal(new Set(projects.map((project) => project.id)).size, 5);
  await db.prepare('DELETE FROM customer_projects WHERE id = ?').bind(projects[1].id).run();
  assert.ok(!projects.some((project) => project.id === (next as any).project_id));
  const more = await createCustomerProject(db, first.id, 'app', 'Next project');
  assert.ok(!projects.some((project) => project.id === more.id));
  assert.equal(await closeCustomerProject(db, 'missing-project'), false);
});

test('imports cannot grant consent, reset opt-outs, collide on phone suffixes or overcount duplicate commits', async (t) => {
  const db = await businessDb(t);
  const sheet = XLSX.utils.json_to_sheet([{ Name: 'A', Phone: '+91 98470 11111' }, { Name: 'B', Phone: '+1 555 7011111' }]);
  const workbook = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(workbook, sheet, 'Contacts');
  const result = parseSpreadsheetContacts(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }), { defaultConsent: 'consented' });
  assert.equal(result.quarantinedCount, 2);
  assert.ok(result.contacts.every((contact) => contact.consentStatus === 'missing'));
  result.contacts[0].consentStatus = 'consented';
  assert.deepEqual(await commitContactsToD1(db, result), { insertedConsent: 2, insertedCustomers: 2 });
  assert.equal((await db.prepare("SELECT count(*) AS c FROM contact_consent WHERE consent_status = 'consented'").first<any>()).c, 0);
  await db.prepare("UPDATE contact_consent SET consent_status = 'opted_out', consent_source = 'whatsapp_stop', evidence_ref = 'stop-1' WHERE phone_normalized = ?").bind(result.contacts[0].phoneNormalized).run();
  assert.deepEqual(await commitContactsToD1(db, result), { insertedConsent: 0, insertedCustomers: 0 });
  const optedOut = await db.prepare('SELECT consent_status, evidence_ref FROM contact_consent WHERE phone_normalized = ?').bind(result.contacts[0].phoneNormalized).first<any>();
  assert.equal(optedOut.consent_status, 'opted_out'); assert.equal(optedOut.evidence_ref, 'stop-1');
  assert.equal((await db.prepare('SELECT count(DISTINCT id) AS c FROM customers').first<any>()).c, 2);
});

test('spreadsheet input limits and invalid phone text fail before persistence', () => {
  assert.throws(() => parseSpreadsheetContacts(new Uint8Array(5 * 1024 * 1024 + 1)), /5 MB/);
  for (const phone of ['call 9847012345 please', '0000000000', '9.847012345e9']) assert.equal(normalizePhone(phone), null);
  const csv = new TextEncoder().encode('Name,Phone\nAlice,+91 98470 11111\nDuplicate,9847011111\n');
  const parsed = parseSpreadsheetContacts(csv);
  assert.equal(parsed.validContacts, 1); assert.equal(parsed.duplicateCount, 1);
});
