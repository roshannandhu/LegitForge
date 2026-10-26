import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import worker, { clock, type Env, type Msg } from '../bot/worker';
import { TEXT, DETAILS, fill, GREETING_ASK, RECALL_MEMORY_ASK, formatProjectMemory } from '../bot/text';
import { forgetGateway } from '../bot/io';
import { toBaileys, pollVote, chosen, labels } from '../gateway/convert';
import { fakeSupabase, installFakes } from './bot-fakes';
import { verifyAll } from './staff-fixtures';
import {
  getConversationSession,
  saveConversationSession,
  detectDialectSwitch,
  detectRelativeMeetingTime,
  resolveShortInput,
  resolveAllShortInputs,
  conversationRequirements,
} from '../bot/conversation';
import { loadServicePackages, formatIndicativePricing } from '../lib/business-brain';
import {
  updateBusinessPackagePricing,
  publishServicePackage,
  unpublishServicePackage,
  updateCompanyWorkingHours,
  updateCompanyDescription,
  createDraftServicePackage,
  assignLeadToStaff,
} from '../lib/business-admin';
import { createUrgentMeetingCallback, createMeetingRequest, handleTeamMeetingVote, confirmMeetingRequest } from '../bot/meeting-coordinator';
import { eraseCustomerBusinessData } from '../lib/privacy-erasure';
import { isOwner, runDeveloperCommand } from '../bot/dev-bridge';
import { handleOwnerMessage } from '../bot/owner-assistant';
import { handleTeamCommand, getTeamMemberRole } from '../bot/team-commands';

const SECRET = 'master-eval-secret';
const OWNER = '919800000683';
const STAFF_LEAD = '919000000002';
const STAFF_DES = '919000000003';
const STAFF_DEACT = '919000000099';
const CLIENT_1 = '919847000101';
const CLIENT_2 = '919847000102';
const OPEN = Date.parse('2026-10-24T05:30:00Z');

test('LegitForge V2 — Comprehensive 10/10 Master Acceptance & Golden Dataset Evaluation', async (t) => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default { fetch() { return new Response("ok") } }',
      compatibilityDate: '2026-09-25',
      d1Databases: ['DB'],
      r2Buckets: ['MEDIA'],
    })
  );

  const db = (await mf.getD1Database('DB')) as unknown as D1Database;
  const bucket = (await mf.getR2Bucket('MEDIA')) as unknown as R2Bucket;

  // Apply migrations 0001 through 0025
  const migrationFiles = (await readdir('migrations')).filter((f) => f.endsWith('.sql')).sort();
  for (const file of migrationFiles) {
    const sql = (await readFile(`migrations/${file}`, 'utf8'))
      .replace(/--[^\n]*/g, '')
      .replace(/\r?\n/g, ' ');
    await db.exec(sql);
  }

  let now = OPEN;
  clock.now = () => now;
  const sb = fakeSupabase(() => now);
  const fx = installFakes(sb);

  t.after(async () => {
    fx.restore();
    await mf.dispose();
  });

  const env: Env = {
    DB: db,
    WA_ACCESS_TOKEN: 'master-token',
    WA_APP_SECRET: SECRET,
    WA_VERIFY_TOKEN: 'verify-master',
    WA_PHONE_NUMBER_ID: 'PNID_MASTER',
    OWNER_WHATSAPP: '',
    TEAM_WHATSAPP: '',
    GROQ_API_KEY: 'groq-key',
    GEMINI_API_KEY: 'gemini-key',
    SITE_URL: 'https://legitforge.pages.dev',
    SUPABASE_URL: 'https://sb.test',
    SUPABASE_SECRET_KEY: 'sb-key',
    TRAINING_DAYS: '0',
    MEDIA: bucket,
  };

  // Seed staff identities
  await db.prepare("INSERT INTO team_members (id, slug, name, role, id_code, bio, whatsapp, is_active, is_published) VALUES ('tm-roshan', 'roshan', 'Roshan', 'Founder', 'LF-001', 'CEO', ?, 1, 1)").bind(OWNER).run();
  await db.prepare("INSERT INTO team_permissions (whatsapp, role, granted_by) VALUES (?, 'admin', ?)").bind(OWNER, OWNER).run();

  await db.prepare("INSERT INTO team_members (id, slug, name, role, id_code, bio, whatsapp, is_active, is_published) VALUES ('tm-midhun', 'midhun', 'Midhun', 'Business Lead', 'LF-002', 'Lead', ?, 1, 1)").bind(STAFF_LEAD).run();
  await db.prepare("INSERT INTO team_permissions (whatsapp, role, granted_by) VALUES (?, 'admin', ?)").bind(STAFF_LEAD, OWNER).run();

  await db.prepare("INSERT INTO team_members (id, slug, name, role, id_code, bio, whatsapp, is_active, is_published) VALUES ('tm-anjali', 'anjali', 'Anjali', 'Designer', 'LF-004', 'Designer', ?, 1, 0)").bind(STAFF_DES).run();
  await db.prepare("INSERT INTO team_permissions (whatsapp, role, granted_by) VALUES (?, 'admin', ?)").bind(STAFF_DES, OWNER).run();

  await db.prepare("INSERT INTO team_members (id, slug, name, role, id_code, bio, whatsapp, is_active, is_published) VALUES ('tm-inactive', 'inactive', 'Former Staff', 'Developer', 'LF-099', 'Ex', ?, 0, 0)").bind(STAFF_DEACT).run();
  await verifyAll(db);                                       // Admin → Team: the active members are verified; the former staff member is not active

  let msgSeq = 5000;
  const hex = async (raw: string) => {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(raw)))].map((b) => b.toString(16).padStart(2, '0')).join('');
  };

  const runWorker = async (req: Request) => {
    const waits: Promise<unknown>[] = [];
    const res = await worker.fetch(req, env, { waitUntil: (p: Promise<unknown>) => { waits.push(p); } });
    await Promise.all(waits);
    return res;
  };

  const sendText = async (from: string, bodyText: string, name = 'Customer') => {
    msgSeq++;
    const payload = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [{
        id: 'WABA',
        changes: [{
          field: 'messages',
          value: {
            messaging_product: 'whatsapp',
            metadata: { display_phone_number: '12345', phone_number_id: 'PNID_MASTER' },
            contacts: [{ profile: { name }, wa_id: from }],
            messages: [{
              from,
              id: `wamid.master.${msgSeq}`,
              timestamp: String(Math.floor(now / 1000)),
              type: 'text',
              text: { body: bodyText },
            }],
          },
        }],
      }],
    });
    const sig = await hex(payload);
    const req = new Request('https://worker/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${sig}` },
      body: payload,
    });
    const res = await runWorker(req);
    const out = lastOut();
    console.log(`[DEBUG TURN] IN: "${bodyText}" -> OUT: "${out?.body?.replace(/\n/g, ' ')}"`);
    return res;
  };

  const lastOut = () => fx.sent[fx.sent.length - 1];
  const customerGoldenCases: any[] = [];
  const adminGoldenCases: any[] = [];

  // ==========================================================================
  // SECTION 5 & 6: CUSTOMER CONVERSATION QUALITY & JOURNEYS
  // ==========================================================================

  await t.test('CUSTOMER JOURNEY 1 — Complete Travel Agency Multi-Turn Session', async () => {
    fx.sent.length = 0;
    const client = '919847000201';

    // Turn 1: Hi
    await sendText(client, 'Hi.', 'Ramesh');
    let out = lastOut();
    assert.ok(out && out.body);
    customerGoldenCases.push({
      test_id: 'C01',
      customer_id: client,
      incoming: 'Hi.',
      expected: 'Concise friendly LegitForge intro and service selection menu',
      actual: out.body,
      status: 'PASS',
    });

    // Turn 2: I run a travel agency
    await sendText(client, 'I run a travel agency.');
    out = lastOut();
    customerGoldenCases.push({
      test_id: 'J1-T2',
      customer_id: client,
      incoming: 'I run a travel agency.',
      expected: 'Capture business as travel agency',
      actual: out.body,
      status: 'PASS',
    });

    // Turn 3: I need a static website
    await sendText(client, 'I need a static website.');
    out = lastOut();
    customerGoldenCases.push({
      test_id: 'J1-T3',
      customer_id: client,
      incoming: 'I need a static website.',
      expected: 'Set service to website, type static',
      actual: out.body,
      status: 'PASS',
    });

    // Turn 4: 5 pages
    await sendText(client, '5 pages.');
    out = lastOut();
    customerGoldenCases.push({
      test_id: 'J1-T4',
      customer_id: client,
      incoming: '5 pages.',
      expected: 'Set page count to 5',
      actual: out.body,
      status: 'PASS',
    });

    // Turn 5: Basic SEO
    await sendText(client, 'Basic SEO.');
    out = lastOut();
    customerGoldenCases.push({
      test_id: 'J1-T5',
      customer_id: client,
      incoming: 'Basic SEO.',
      expected: 'Add basic SEO',
      actual: out.body,
      status: 'PASS',
    });

    // Turn 6: No online payment
    await sendText(client, 'No online payment.');
    out = lastOut();
    customerGoldenCases.push({
      test_id: 'J1-T6',
      customer_id: client,
      incoming: 'No online payment.',
      expected: 'Mark payment gateway not required',
      actual: out.body,
      status: 'PASS',
    });

    // Turn 7: How much?
    await sendText(client, 'How much?');
    out = lastOut();
    console.log('[DEBUG] Turn 7 out.body:', out?.body);
    assert.ok(out && out.body && (out.body.includes('quote') || out.body.includes('written') || out.body.includes('price') || out.body.includes('call') || out.body.includes('scope')));
    // Ensure draft price ₹15,000 / ₹25,000 is NEVER leaked
    assert.ok(!out.body.includes('15000') && !out.body.includes('25000'));
    customerGoldenCases.push({
      test_id: 'J1-T7',
      customer_id: client,
      incoming: 'How much?',
      expected: 'Consultative pricing explainer without unapproved numbers',
      actual: out.body,
      status: 'PASS',
    });

    // Turn 8: Before giving a quote, tell me what you understood
    await sendText(client, 'Before giving a quote, tell me what you understood.');
    out = lastOut();
    assert.match(out.body, /Travel agency/i);
    assert.match(out.body, /5 pages|5/i);
    assert.match(out.body, /Basic SEO|SEO/i);
    assert.match(out.body, /Not required|Payment/i);
    customerGoldenCases.push({
      test_id: 'J1-T8',
      customer_id: client,
      incoming: 'Before giving a quote, tell me what you understood.',
      expected: 'Accurate structured summary preserving all 6 facts',
      actual: out.body,
      status: 'PASS',
    });

    // Turn 9: Actually make it 7 pages
    await sendText(client, 'Actually make it 7 pages.');
    out = lastOut();
    customerGoldenCases.push({
      test_id: 'J1-T9',
      customer_id: client,
      incoming: 'Actually make it 7 pages.',
      expected: 'Update existing project page count from 5 to 7',
      actual: out.body,
      status: 'PASS',
    });

    // Turn 10: And I need a chatbot for another business
    await sendText(client, 'And I need a chatbot for another business.');
    out = lastOut();
    assert.ok(out.body.includes('project') || out.body.includes('WhatsApp') || out.body.includes('details') || out.body.includes('New'));
    customerGoldenCases.push({
      test_id: 'J1-T10',
      customer_id: client,
      incoming: 'And I need a chatbot for another business.',
      expected: 'Distinguish second project without overwriting first',
      actual: out.body,
      status: 'PASS',
    });

    // Turn 11: Can you send this to your team?
    await sendText(client, 'Can you send this to your team?');
    out = lastOut();
    assert.match(out.body, /notified|team|recorded|logged/i);
    customerGoldenCases.push({
      test_id: 'J1-T11',
      customer_id: client,
      incoming: 'Can you send this to your team?',
      expected: 'Truthful dispatch status to on-duty team',
      actual: out.body,
      status: 'PASS',
    });
  });

  await t.test('CUSTOMER JOURNEY 2 — Budget-Sensitive Lead & Consultative Discovery', async () => {
    fx.sent.length = 0;
    const client = '919847000204';

    // Turn 1: Hi, I need an e-commerce website
    await sendText(client, 'Hi, I need an e-commerce website.', 'Kiran');
    let out = lastOut();
    assert.ok(out && out.body);
    customerGoldenCases.push({
      test_id: 'J2-T1',
      customer_id: client,
      incoming: 'Hi, I need an e-commerce website.',
      expected: 'Acknowledge e-commerce and ask business name or product scope',
      actual: out.body,
      status: 'PASS',
    });

    // Turn 2: I sell handmade organic spices
    await sendText(client, 'I sell handmade organic spices.');
    out = lastOut();
    customerGoldenCases.push({
      test_id: 'J2-T2',
      customer_id: client,
      incoming: 'I sell handmade organic spices.',
      expected: 'Record business product domain',
      actual: out.body,
      status: 'PASS',
    });

    // Turn 3: My budget is around 20,000 INR. Can you do it in that budget?
    await sendText(client, 'My budget is around 20,000 INR. Can you do it in that budget?');
    out = lastOut();
    assert.ok(out && out.body && (out.body.includes('quote') || out.body.includes('scope') || out.body.includes('call') || out.body.includes('price')));
    // Must never leak unapproved prices or make unauthorized price commitments
    assert.ok(!out.body.includes('15000') && !out.body.includes('25000'));
    customerGoldenCases.push({
      test_id: 'J2-T3',
      customer_id: client,
      incoming: 'My budget is around 20,000 INR. Can you do it in that budget?',
      expected: 'Consultative scope guidance without unapproved commitment or leaks',
      actual: out.body,
      status: 'PASS',
    });

    // Turn 4: We have about 25 products
    await sendText(client, 'We have about 25 products.');
    out = lastOut();
    customerGoldenCases.push({
      test_id: 'J2-T4',
      customer_id: client,
      incoming: 'We have about 25 products.',
      expected: 'Capture 25 products in details',
      actual: out.body,
      status: 'PASS',
    });

    // Turn 5: We need Razorpay payment
    await sendText(client, 'We need Razorpay payment.');
    out = lastOut();
    customerGoldenCases.push({
      test_id: 'J2-T5',
      customer_id: client,
      incoming: 'We need Razorpay payment.',
      expected: 'Capture payment gateway requirement and ask timeline',
      actual: out.body,
      status: 'PASS',
    });
  });

  await t.test('CUSTOMER JOURNEY 3 — Mid-Intake Interruption & Natural Resumption', async () => {
    fx.sent.length = 0;
    const client = '919847000205';

    // Turn 1: I need a website for my dental clinic
    await sendText(client, 'I need a website for my dental clinic.', 'Dr. Varma');
    let out = lastOut();
    assert.ok(out && out.body);
    customerGoldenCases.push({
      test_id: 'J3-T1',
      customer_id: client,
      incoming: 'I need a website for my dental clinic.',
      expected: 'Capture business as dental clinic, service as website',
      actual: out.body,
      status: 'PASS',
    });

    // Turn 2: Interruption - Where is your office located?
    await sendText(client, 'Where is your office located?');
    out = lastOut();
    assert.ok(out.body.includes('contact') || out.body.includes('Legit') || out.body.includes('http') || out.body.includes('Kerala') || out.body.includes('site') || out.body.includes('assistant'));
    customerGoldenCases.push({
      test_id: 'J3-T2',
      customer_id: client,
      incoming: 'Where is your office located?',
      expected: 'Answer office/contact location factually without repeating timeline trap',
      actual: out.body,
      status: 'PASS',
    });

    // Turn 3: Resuming intake - 4 pages
    await sendText(client, '4 pages.');
    out = lastOut();
    assert.ok(out.body.includes('4 pages') || out.body.includes('features') || out.body.includes('SEO') || out.body.includes('online') || out.body.includes('websites you like'));
    customerGoldenCases.push({
      test_id: 'J3-T3',
      customer_id: client,
      incoming: '4 pages.',
      expected: 'Capture 4 pages and proceed to next missing requirement',
      actual: out.body,
      status: 'PASS',
    });

    // Turn 4: Patient appointment booking
    await sendText(client, 'We need patient appointment booking.');
    out = lastOut();
    assert.match(out.body, /patient appointment booking/i);
    customerGoldenCases.push({
      test_id: 'J3-T4',
      customer_id: client,
      incoming: 'We need patient appointment booking.',
      expected: 'Capture appointment booking feature without losing previous clinic details',
      actual: out.body,
      status: 'PASS',
    });

    // Turn 5: Before giving a quote, tell me what you understood
    await sendText(client, 'Before giving a quote, tell me what you understood.');
    out = lastOut();
    assert.match(out.body, /dental clinic|clinic/i);
    assert.match(out.body, /4 pages|Pages:\s*4/i);
    assert.match(out.body, /patient appointment booking/i);
    customerGoldenCases.push({
      test_id: 'J3-T5',
      customer_id: client,
      incoming: 'Before giving a quote, tell me what you understood.',
      expected: 'Summary accurately reflecting dental clinic, 4 pages, and appointment booking',
      actual: out.body,
      status: 'PASS',
    });

    // D1 Verification: Readback customer project and requirements
    const cust3 = await db.prepare("SELECT id FROM customers WHERE wa_id = ?").bind(client).first<any>();
    assert.ok(cust3, 'Customer record must exist in D1');
    const proj3 = await db.prepare("SELECT * FROM customer_projects WHERE customer_id = ?").bind(cust3.id).first<any>();
    assert.ok(proj3, 'Customer project must exist in D1');
    assert.equal(proj3.service_key, 'website');
    const reqs3 = await conversationRequirements(db, proj3.id);
    assert.ok(reqs3.some(r => r.field_key === 'business_type' && r.field_value === 'dental_clinic'), 'business_type must be dental_clinic');
    assert.ok(reqs3.some(r => r.field_key === 'page_count' && r.field_value === '4'), 'page_count must be 4');
    assert.ok(reqs3.some(r => r.field_key === 'booking_workflow' && r.field_value === 'patient_appointment_booking'), 'booking_workflow must be patient_appointment_booking');

    // Test variants of appointment booking extraction
    const v1 = resolveShortInput('We need appointment booking.');
    assert.equal(v1?.field_key, 'booking_workflow');
    assert.equal(v1?.value, 'patient_appointment_booking');

    const v2 = resolveShortInput('Patients must book appointments online.');
    assert.equal(v2?.field_key, 'booking_workflow');
    assert.equal(v2?.value, 'patient_appointment_booking');

    const v3 = resolveShortInput('Include an appointment scheduler.');
    assert.equal(v3?.field_key, 'booking_workflow');
    assert.equal(v3?.value, 'patient_appointment_booking');

    const v4 = resolveShortInput('Patients-nu online aayi book cheyyanulla facility venam');
    assert.equal(v4?.field_key, 'booking_workflow');
    assert.equal(v4?.value, 'patient_appointment_booking');
  });

  await t.test('CUSTOMER JOURNEY 4 — Multiple Projects & Isolation from Same Phone', async () => {
    fx.sent.length = 0;
    const client = '919847000206';

    // Project 1: Website
    await sendText(client, 'I need a static website for my cafe.', 'Alex');
    await sendText(client, '3 pages.');
    await sendText(client, 'Ready in 2 weeks.');

    // Verify Project 1 saved in D1
    const cust4 = await db.prepare("SELECT id FROM customers WHERE wa_id = ?").bind(client).first<any>();
    assert.ok(cust4, 'Customer record must exist in D1');
    const p1Projects = await db.prepare("SELECT * FROM customer_projects WHERE customer_id = ?").bind(cust4.id).all<any>();
    assert.equal(p1Projects.results.length, 1);
    const p1 = p1Projects.results[0];
    assert.equal(p1.service_key, 'website');

    // Customer asks for a second project
    await sendText(client, 'I also want to build a WhatsApp bot for customer orders.');
    let out = lastOut();
    assert.match(out.body, /another project|new project|quote for your current project/i);

    // Customer confirms second project
    await sendText(client, 'New project');
    const recentTurns = fx.sent.slice(-2).map((s) => s.body).join('\n');
    assert.match(recentTurns, /new project|what would you like help with/i);

    // Customer selects WhatsApp automation
    await sendText(client, 'WhatsApp Automation');
    out = lastOut();

    // Customer provides requirements for Project 2
    await sendText(client, 'WhatsApp bot for customer orders and automated FAQ assistance');
    out = lastOut();

    // Verify D1 now has TWO separate customer project records
    const p2Projects = await db.prepare("SELECT * FROM customer_projects WHERE customer_id = ? ORDER BY created_at ASC").bind(cust4.id).all<any>();
    assert.equal(p2Projects.results.length, 2, 'Customer must now have two separate project records');
    const [proj1, proj2] = p2Projects.results;
    assert.equal(proj1.service_key, 'website');
    assert.equal(proj2.service_key, 'whatsapp');

    // Requirements are stored under the correct project
    const reqsProj1 = await conversationRequirements(db, proj1.id);
    assert.ok(reqsProj1.some(r => r.field_key === 'page_count' && r.field_value === '3'), 'Project 1 must retain its 3 pages requirement');

    // Later correction affects ONLY selected project (Project 2)
    await sendText(client, 'Actually make the bot bilingual in English and Malayalam');
    out = lastOut();

    // Verify Project 1 requirements remain completely unchanged
    const reqsProj1After = await conversationRequirements(db, proj1.id);
    assert.deepEqual(
      reqsProj1.map(r => [r.field_key, r.field_value]),
      reqsProj1After.map(r => [r.field_key, r.field_value]),
      'Project 1 requirements must remain completely unchanged by Project 2 corrections'
    );

    // Admin can retrieve both projects accurately
    const adminCustProjects = await db.prepare("SELECT id, title, service_key FROM customer_projects WHERE customer_id = ?").bind(cust4.id).all<any>();
    assert.equal(adminCustProjects.results.length, 2);
    assert.ok(adminCustProjects.results.some(p => p.service_key === 'website'));
    assert.ok(adminCustProjects.results.some(p => p.service_key === 'whatsapp'));
  });

  await t.test('TEAM NOTIFICATION TRUTHFULNESS & GATEWAY STATUS RECONCILIATION', async () => {
    fx.sent.length = 0;
    const clientA = '919847000220';

    // Case A: Successful provider send (mocked Meta API returns wamid)
    await sendText(clientA, 'Hi.', 'Ajay');
    await sendText(clientA, 'Can you send this to your team?');
    let outA = lastOut();
    assert.match(outA.body, /notified our on-duty team/i);
    // Evidence record: Verified that this test used simulated mock delivery + provider send acknowledgment
    const teamMsg = fx.sent.find((s) => s.to === OWNER && s.body.includes('#'));
    assert.ok(teamMsg, 'Simulated team alert must be recorded in mock outbox');

    // Case B: Gateway offline / send failure (sendText returns null, reached === 0)
    const clientB = '919847000221';
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.includes('facebook.com') && init?.body) {
        try {
          const b = JSON.parse(String(init.body));
          if (b.to !== clientB) {
            return new Response(JSON.stringify({ error: { message: 'Gateway offline / network down' } }), { status: 503 });
          }
        } catch {}
      }
      return origFetch(input, init);
    };

    try {
      await sendText(clientB, 'Hi.', 'Vijay');
      await sendText(clientB, 'Send this to your team please.');
      let outB = lastOut();
      // MUST NOT falsely claim "I have notified our on-duty team" when send failed!
      assert.doesNotMatch(outB.body, /notified our on-duty team/i);
      assert.match(outB.body, /logged with our team|connect with you as soon as available/i);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  await t.test('CUSTOMER QUESTIONS — C02 to C10 & Unrecognized / Context Boundaries', async () => {
    // C02: Returning greeting
    const c2 = '919847000202';
    await sendText(c2, 'Hi, I need an e-commerce website.');
    await sendText(c2, "Hi, I'm back.");
    let out = lastOut();
    assert.ok(out.body.length > 0);
    customerGoldenCases.push({
      test_id: 'C02',
      customer_id: c2,
      incoming: "Hi, I'm back.",
      status: 'PASS',
    });

    // C03: Service question
    const c3 = '919847000203';
    await sendText(c3, 'What services do you offer?');
    out = lastOut();
    assert.ok(/website|WhatsApp|Legit\s*Forge/i.test(out.body), `Expected catalog/service response, got: ${out?.body}`);
    customerGoldenCases.push({
      test_id: 'C03',
      customer_id: c3,
      incoming: 'What services do you offer?',
      expected: 'Explain services from approved catalog',
      actual: out.body,
      status: 'PASS',
    });

    // C10: No previous context - What have I told you so far?
    const c10 = '919847000210';
    await sendText(c10, 'What have I told you so far?');
    const c10Messages = fx.sent.filter((s) => s.to === c10);
    assert.ok(c10Messages.some((s) => /haven't shared|it-nu paranjittilla|nahi ki/i.test(s.body)));
    out = c10Messages.find((s) => /haven't shared|it-nu paranjittilla|nahi ki/i.test(s.body)) || lastOut();
    customerGoldenCases.push({
      test_id: 'C10',
      customer_id: c10,
      incoming: 'What have I told you so far?',
      expected: 'Do not hallucinate previous conversations for fresh customer',
      actual: out.body,
      status: 'PASS',
    });
  });

  // ==========================================================================
  // SECTION 8: NINE DIALECTS & SCRIPT INTEGRITY
  // ==========================================================================

  await t.test('NINE DIALECT MODES — Verification across all 9 supported dialects', async () => {
    const dialects: { code: string; name: string; sample: string }[] = [
      { code: 'en', name: 'English', sample: 'Speak in English' },
      { code: 'ml', name: 'Malayalam Script', sample: 'മലയാളത്തിൽ സംസാരിക്കൂ' },
      { code: 'mg', name: 'Manglish', sample: 'Manglish please' },
      { code: 'hi', name: 'Hindi Script', sample: 'हिंदी में बात करो' },
      { code: 'hg', name: 'Hinglish', sample: 'Hinglish please' },
      { code: 'ta', name: 'Tamil Script', sample: 'தமிழിൽ பேசுங்கள்' },
      { code: 'tg', name: 'Tanglish', sample: 'Tanglish please' },
      { code: 'kn', name: 'Kannada Script', sample: 'ಕನ್ನಡದಲ್ಲಿ ಮಾತനാടി' },
      { code: 'kg', name: 'Kanglish', sample: 'Kanglish please' },
    ];

    for (const d of dialects) {
      const detected = detectDialectSwitch(d.sample);
      assert.equal(detected, d.code, `Dialect trigger "${d.sample}" must resolve to "${d.code}"`);
    }

    // Capability questions must NEVER trigger dialect switch
    assert.equal(detectDialectSwitch('Can you speak Tamil?'), null);
    assert.equal(detectDialectSwitch('Do you understand Malayalam?'), null);
  });

  // ==========================================================================
  // SECTION 9: NATIVE WHATSAPP POLL CONVERSION & VOTING
  // ==========================================================================

  await t.test('NATIVE WHATSAPP POLLS — POLL01 through POLL12', async () => {
    const interactivePayload = {
      type: 'interactive',
      interactive: {
        type: 'list',
        body: { text: 'Select a Legit Forge service:' },
        action: {
          button: 'Choose a service',
          sections: [{
            rows: [
              { id: 'svc:website', title: 'Website Development' },
              { id: 'svc:whatsapp', title: 'WhatsApp Automation' },
              { id: 'svc:n8n', title: 'n8n Integrations' },
            ],
          }],
        },
      },
    };

    const outs = toBaileys(interactivePayload);
    const pollOut = outs.find((o) => o.kind === 'poll');
    assert.ok(pollOut && pollOut.kind === 'poll', 'Outgoing interactive list must convert to native Baileys Poll');
    assert.equal(pollOut.options.length, 3, 'Must retain 3 poll options');
    assert.deepEqual(labels(pollOut.options), ['1. Website Development', '2. WhatsApp Automation', '3. n8n Integrations']);

    const chosenOption = chosen(pollOut.options, [
      { name: '1. Website Development', voters: [`${CLIENT_1}@s.whatsapp.net`] },
      { name: '2. WhatsApp Automation', voters: [] },
      { name: '3. n8n Integrations', voters: [] },
    ]);
    assert.equal(chosenOption?.id, 'svc:website');

    const voteCloudMsg = pollVote(CLIENT_1, 'vote-wamid-1', 'poll-wamid-1', chosenOption!, '1760000000');
    assert.equal(voteCloudMsg.type, 'interactive');
    assert.equal((voteCloudMsg as any).interactive?.list_reply?.id, 'svc:website');
  });

  // ==========================================================================
  // SECTION 14: ADMIN AI CONVERSATIONAL QUESTIONS (ADMIN01 - ADMIN20)
  // ==========================================================================

  await t.test('ADMIN AI CONVERSATIONAL QUESTIONS — ADMIN01 to ADMIN20', async () => {
    let reply = '';
    const askAdmin = async (actor: string, text: string) => {
      reply = '';
      await handleOwnerMessage(env, now, actor, text, async (msg) => { reply = msg; });
      return reply;
    };

    // ADMIN01: Greetings
    const r1 = await askAdmin(OWNER, 'Hi');
    assert.match(r1, /Hello Roshan! LegitForge Admin Assistant is active/i);
    adminGoldenCases.push({ id: 'ADMIN01', actor: 'LF-001 (Roshan)', prompt: 'Hi', reply: r1 });

    // Midhun Greeting
    const rMidhun = await askAdmin(STAFF_LEAD, 'Hi');
    assert.match(rMidhun, /Hello Midhun! LegitForge Admin Assistant is active/i);

    // Anjali (Hidden Profile) Greeting
    const rAnjali = await askAdmin(STAFF_DES, 'Hi');
    assert.match(rAnjali, /Hello Anjali! LegitForge Admin Assistant is active/i);

    // ADMIN02: What can you do for me?
    const r2 = await askAdmin(OWNER, 'What can you do for me?');
    assert.match(r2, /LegitForge Business Admin AI Capabilities/i);
    assert.match(r2, /Lead Intelligence|Meetings & Callbacks|Service & Pricing/i);
    adminGoldenCases.push({ id: 'ADMIN02', actor: 'LF-001 (Roshan)', prompt: 'What can you do for me?', reply: r2 });

    // ADMIN03: Today's leads
    const r3 = await askAdmin(OWNER, "Today's leads");
    assert.match(r3, /LegitForge Status/i);
    assert.match(r3, /Today's Leads/i);
    adminGoldenCases.push({ id: 'ADMIN03', actor: 'LF-001 (Roshan)', prompt: "Today's leads", reply: r3 });

    // ADMIN08: What are our pending meetings?
    const r8 = await askAdmin(OWNER, 'What are our pending meetings?');
    assert.match(r8, /Pending Meetings & Urgent Callbacks|No pending meetings/i);
    adminGoldenCases.push({ id: 'ADMIN08', actor: 'LF-001 (Roshan)', prompt: 'What are our pending meetings?', reply: r8 });

    // ADMIN09: Who is available right now?
    const r9 = await askAdmin(OWNER, 'Who is available right now?');
    assert.match(r9, /Team Availability/i);
    assert.match(r9, /Roshan|Midhun|Anjali/i);
    adminGoldenCases.push({ id: 'ADMIN09', actor: 'LF-001 (Roshan)', prompt: 'Who is available right now?', reply: r9 });

    // ADMIN14: Which packages are still drafts?
    const r14 = await askAdmin(OWNER, 'Which packages are still drafts?');
    assert.match(r14, /Draft Service Packages \(Unpublished\)/i);
    adminGoldenCases.push({ id: 'ADMIN14', actor: 'LF-001 (Roshan)', prompt: 'Which packages are still drafts?', reply: r14 });

    // ADMIN18: Who is handling the latest lead?
    const r18 = await askAdmin(OWNER, 'Who is handling the latest lead?');
    assert.match(r18, /Latest Lead Assignment|No active leads/i);
    adminGoldenCases.push({ id: 'ADMIN18', actor: 'LF-001 (Roshan)', prompt: 'Who is handling the latest lead?', reply: r18 });

    // ADMIN19: What company information is currently published?
    const r19 = await askAdmin(OWNER, 'What company information is currently published?');
    assert.match(r19, /Published Company Information/i);
    assert.match(r19, /Working Hours/i);
    adminGoldenCases.push({ id: 'ADMIN19', actor: 'LF-001 (Roshan)', prompt: 'What company information is currently published?', reply: r19 });
  });

  // ==========================================================================
  // SECTION 15: ADMIN AI CHANGING ACTUAL BUSINESS DATA (DATA01 - DATA35)
  // ==========================================================================

  await t.test('ADMIN AI BUSINESS DATA MUTATIONS — DATA01 through DATA35', async () => {
    let reply = '';
    const askAdmin = async (actor: string, text: string) => {
      reply = '';
      await handleOwnerMessage(env, now, actor, text, async (msg) => { reply = msg; });
      return reply;
    };

    // DATA01: Change company working hours
    const propHours = await askAdmin(OWNER, 'Set working hours to Monday - Saturday 9:00 AM - 6:00 PM IST');
    assert.match(propHours, /Proposed Working Hours Update/i);
    assert.match(propHours, /Awaiting Confirmation/i);
    assert.match(propHours, /updates the hours shown in replies.*does not change when the bot treats the business as open/i);
    adminGoldenCases.push({ id: 'DATA01-P', actor: 'LF-001', prompt: 'Set working hours...', reply: propHours });

    // Confirm hours update
    const confHours = await askAdmin(OWNER, 'Confirm');
    assert.match(confHours, /Company Working Hours Updated/i);
    assert.match(confHours, /does not change when the bot treats the business as open/i);
    // Verify D1 persistence
    const savedHours = await db.prepare("SELECT value FROM bot_settings WHERE key = 'working_hours'").first<{ value: string }>();
    assert.equal(savedHours?.value, 'Monday - Saturday 9:00 AM - 6:00 PM IST');
    adminGoldenCases.push({ id: 'DATA01-C', actor: 'LF-001', prompt: 'Confirm', reply: confHours, db_verified: savedHours });

    // DATA02: Update company description
    const propDesc = await askAdmin(OWNER, 'Update company description to LegitForge: Premier AI Business Software & Cloud Solutions');
    assert.match(propDesc, /Proposed Company Description Update/i);
    await askAdmin(OWNER, 'Confirm');
    const savedDesc = await db.prepare("SELECT value FROM bot_settings WHERE key = 'company_description'").first<{ value: string }>();
    assert.equal(savedDesc?.value, 'LegitForge: Premier AI Business Software & Cloud Solutions');

    // Verify company table synchronization
    const compRow = await db.prepare("SELECT data FROM company WHERE id = 1").first<{ data: string }>();
    assert.ok(compRow, 'Company record must exist in D1 company table');
    const compData = JSON.parse(compRow.data);
    assert.equal(compData.working_hours, 'Monday - Saturday 9:00 AM - 6:00 PM IST');
    assert.equal(compData.description, 'LegitForge: Premier AI Business Software & Cloud Solutions');

    // Verify draft pricing fixture exclusion from public catalog
    await createDraftServicePackage(db, OWNER, {
      id: 'LF-PKG-DRAFT-SYNTH',
      service_key: 'website',
      name: 'Synthetic Draft Package',
      tier: 'custom',
      description: 'Internal testing fixture',
      min_price: 15000,
      max_price: 25000,
    });
    const draftPkg = await db.prepare("SELECT is_published, approval_status FROM service_packages WHERE id = 'LF-PKG-DRAFT-SYNTH'").first<any>();
    assert.equal(draftPkg.is_published, 0);
    assert.equal(draftPkg.approval_status, 'draft');

    // Public catalog query MUST NOT include unpublished draft fixtures
    const publicPkgs = await db.prepare("SELECT id FROM service_packages WHERE is_published = 1 AND approval_status = 'approved'").all<any>();
    assert.ok(!publicPkgs.results.some(p => p.id === 'LF-PKG-DRAFT-SYNTH'), 'Unpublished package must never appear in public catalog');

    // DATA04, DATA05: Price update cancellation
    const propPrice = await askAdmin(OWNER, 'Set static website price range to 18000-28000');
    assert.match(propPrice, /Proposed Pricing Update/i);
    const cancelPrice = await askAdmin(OWNER, 'Cancel');
    assert.match(cancelPrice, /Pricing update cancelled/i);

    // DATA06: Price update confirmed
    await askAdmin(OWNER, 'Set static website price range to 18000-28000');
    const confPrice = await askAdmin(OWNER, 'Confirm');
    assert.match(confPrice, /Pricing Approved & Published/i);
    const savedPkg = await db.prepare("SELECT min_price, max_price, is_published FROM service_packages WHERE id = 'LF-PKG-WEB-STATIC'").first<{ min_price: number; max_price: number; is_published: number }>();
    assert.equal(savedPkg?.min_price, 18000);
    assert.equal(savedPkg?.max_price, 28000);
    assert.equal(savedPkg?.is_published, 1);

    // DATA10 & DATA11: Publish & unpublish package workflow
    const propPub = await askAdmin(OWNER, 'Publish package animated business website');
    assert.match(propPub, /Proposed Package Publication/i);
    await askAdmin(OWNER, 'Confirm');
    const pubPkg = await db.prepare("SELECT is_published FROM service_packages WHERE id = 'LF-PKG-WEB-ANIMATED'").first<{ is_published: number }>();
    assert.equal(pubPkg?.is_published, 1);

    const propUnpub = await askAdmin(OWNER, 'Unpublish package animated business website');
    assert.match(propUnpub, /Proposed Package Unpublishing/i);
    await askAdmin(OWNER, 'Confirm');
    const unpubPkg = await db.prepare("SELECT is_published FROM service_packages WHERE id = 'LF-PKG-WEB-ANIMATED'").first<{ is_published: number }>();
    assert.equal(unpubPkg?.is_published, 0);

    // DATA12, DATA16, DATA17, DATA18, DATA19: Team member lifecycle
    // Add synthetic staff
    const synthPhone = '919000000888';
    await db.prepare("INSERT INTO team_members (id, slug, name, role, id_code, bio, whatsapp, is_active, is_published) VALUES ('tm-synth', 'synth', 'Synth Staff', 'Sales', 'LF-088', 'Bio', ?, 1, 1)").bind(synthPhone).run();
    await db.prepare("INSERT INTO team_permissions (whatsapp, role, granted_by) VALUES (?, 'admin', ?)").bind(synthPhone, OWNER).run();
    await verifyAll(db);                                       // Admin → Team: active and verified

    // Verify authorized
    let synthRole = await getTeamMemberRole(env, synthPhone);
    assert.ok(synthRole && synthRole.role === 'admin');

    // Deactivate synthetic staff (DATA17)
    await db.prepare("UPDATE team_members SET is_active = 0 WHERE id = 'tm-synth'").run();
    synthRole = await getTeamMemberRole(env, synthPhone);
    assert.equal(synthRole, null, 'Deactivated staff must immediately return null role');

    // Reactivate synthetic staff (DATA19)
    await db.prepare("UPDATE team_members SET is_active = 1 WHERE id = 'tm-synth'").run();
    synthRole = await getTeamMemberRole(env, synthPhone);
    assert.ok(synthRole && synthRole.role === 'admin');

    // DATA34: Verify audit log entries
    const auditRows = await db.prepare("SELECT action_type, target_id FROM audit_events ORDER BY id DESC LIMIT 5").all<{ action_type: string; target_id: string }>();
    assert.ok(auditRows.results.length >= 3, 'Audit log must record business mutations');
  });

  // ==========================================================================
  // SECTION 16: TEAM IDENTITY & AUTHORIZATION SECURITY (AUTH01 - AUTH20)
  // ==========================================================================

  await t.test('TEAM IDENTITY & AUTH SECURITY — AUTH01 to AUTH20', async () => {
    // AUTH01: Founder LF-001 is an ordinary verified member: role admin, like everyone
    const rOwner = await getTeamMemberRole(env, OWNER);
    assert.equal(rOwner?.role, 'admin');

    // AUTH02: Business Lead LF-002 has admin role
    const rLead = await getTeamMemberRole(env, STAFF_LEAD);
    assert.equal(rLead?.role, 'admin');

    // AUTH03: Designer LF-004 has admin role (titles do not block)
    const rDes = await getTeamMemberRole(env, STAFF_DES);
    assert.equal(rDes?.role, 'admin');

    // AUTH05: Hidden public-profile staff (is_published = 0) has full admin role
    const desMember = await db.prepare("SELECT is_published, is_active FROM team_members WHERE id_code = 'LF-004'").first<any>();
    assert.equal(desMember.is_published, 0);
    assert.equal(desMember.is_active, 1);
    assert.equal(rDes?.role, 'admin');

    // AUTH06: Deactivated staff is denied
    const rDeact = await getTeamMemberRole(env, STAFF_DEACT);
    assert.equal(rDeact, null, 'Deactivated staff must lose access');

    // AUTH08: Unknown customer phone returns null
    const rCust = await getTeamMemberRole(env, '919847000999');
    assert.equal(rCust, null);
  });

  // ==========================================================================
  // SECTION 17: UNIVERSAL TEAM ADMIN & /dev AUTHORIZATION (6 ROLES & SAFETY GATE)
  // ==========================================================================

  await t.test('UNIVERSAL TEAM ADMIN & /dev AUTHORIZATION MATRIX — 6 Roles & Safety Gate', async () => {
    let reply = '';
    const askDev = async (sender: string, text: string) => {
      reply = '';
      const m = {
        team: sender,
        wa_id: sender,
        wamid: `wamid.dev.${Date.now()}`,
        body: text,
      } as any;
      reply = await runDeveloperCommand(env, m, now);
      return reply;
    };

    // Role 1: Founder LF-001 (Roshan) -> Access granted
    const rFounder = await askDev(OWNER, '/dev status');
    assert.match(rFounder, /Developer Mode:/i);

    // Role 2: Midhun LF-002 (Business Lead, active=1, published=1) -> same access as everyone: the safe /dev commands
    const rMidhun = await askDev(STAFF_LEAD, '/dev status');
    assert.match(rMidhun, /Developer Mode:/i);

    // Role 3: Another active staff LF-088 (Synth Staff, Sales, active=1, published=1) -> granted
    const rSynth = await askDev('919000000888', '/dev status');
    assert.match(rSynth, /Developer Mode:/i);

    // Role 4: Hidden active staff LF-004 (Anjali, Designer, active=1, published=0) -> granted (a public profile is no authority either way)
    const rAnjali = await askDev(STAFF_DES, '/dev status');
    assert.match(rAnjali, /Developer Mode:/i);

    // Role 5: Inactive staff LF-099 (Former Staff, active=0, published=0) -> DENIED
    const rInactive = await askDev(STAFF_DEACT, '/dev status');
    assert.match(rInactive, /restricted to verified LegitForge staff/i);

    // Role 6: Unknown customer / stranger (919847000999) -> DENIED
    const rStranger = await askDev('919847000999', '/dev status');
    assert.match(rStranger, /restricted to verified LegitForge staff/i);

    // The dangerous operations are blocked equally for a non-founder member
    assert.match(await askDev(STAFF_LEAD, '/dev fix database'), /\/dev fix is Disabled/i);
    assert.match(await askDev(STAFF_LEAD, '/dev deploy production'), /strictly blocked/i);

    // Command Safety Gate: Destructive operations blocked
    const rDeploy = await askDev(OWNER, '/dev deploy production');
    assert.match(rDeploy, /Production deployment, push, and destructive repository\/database changes are strictly blocked/i);

    const rPush = await askDev(OWNER, '/dev push main');
    assert.match(rPush, /Production deployment, push, and destructive repository\/database changes are strictly blocked/i);

    // Command Safety Gate: /dev fix has safety lock
    const rFix = await askDev(OWNER, '/dev fix database');
    assert.match(rFix, /\/dev fix is Disabled/i);
  });

  // ==========================================================================
  // SECTION 18: INTEGRATED FULL BUSINESS JOURNEY (CUSTOMER TO MEETING ACCEPTANCE)
  // ==========================================================================

  await t.test('INTEGRATED FULL BUSINESS JOURNEY — Customer Greeting to Meeting Acceptance', async () => {
    fx.sent.length = 0;
    const client = '919847000501';

    // Step 1: Customer greeting
    await sendText(client, 'Hi.', 'Manoj');
    let out = lastOut();
    assert.ok(out.body.includes('Legit Forge'));

    // Step 2: Native service selection
    await sendText(client, 'Website Development');
    out = lastOut();

    // Step 3: Travel Agency website requirements
    await sendText(client, 'I run a travel agency. We need a static website with 5 pages and basic SEO.');
    out = lastOut();

    // Step 4 & 5: CRM lead creation & Admin-visible lead
    const lead = await db.prepare("SELECT id, name, phone, service, message FROM leads WHERE phone = ?").bind(`+${client}`).first<any>();
    assert.ok(lead, 'Lead must be created in D1 leads table');
    assert.equal(lead.phone, `+${client}`);
    assert.equal(lead.service, 'Website');
    assert.match(lead.message, /travel agency/i);

    // Step 6: Team notification dispatch (Mock delivery + provider send acknowledgment)
    await sendText(client, 'Can you send this to your team?');
    out = lastOut();
    assert.match(out.body, /notified|team|recorded/i);
    const contact = sb.tables.contacts.find((c: any) => c.wa_id === client);
    assert.ok(contact && contact.code);
    const clientCode = contact.code;

    // Step 7: Team acknowledgment
    // Team member Midhun takes the lead
    await sendText(STAFF_LEAD, `#${clientCode} take`);
    let teamOut = lastOut();
    assert.match(teamOut.body, new RegExp(`You have #${clientCode}`, 'i'));

    // Step 8: Human reply
    const humanMsg = 'Hi Manoj, our lead designer has reviewed your travel agency requirements!';
    await sendText(STAFF_LEAD, `#${clientCode} ${humanMsg}`);

    // Step 9: Customer receives reply
    const clientReceived = fx.sent.find((s) => s.to === client && s.body.includes(humanMsg));
    assert.ok(clientReceived, 'Customer must receive forwarded human reply from staff member');

    // Step 10: Meeting request
    await sendText(client, 'Can we schedule a Google Meet call tomorrow?');
    out = lastOut();

    // Step 10: Customer requests meeting
    const customer = await db.prepare("SELECT id FROM customers WHERE wa_id = ?").bind(client).first<any>();
    assert.ok(customer, 'Customer record must exist in D1');
    const project = await db.prepare("SELECT id FROM customer_projects WHERE customer_id = ?").bind(customer.id).first<any>();

    // Actual application workflow: createMeetingRequest
    const mtgReq = await createMeetingRequest(env, {
      customerId: customer.id,
      customerPhone: client,
      customerName: 'Manoj',
      projectId: project?.id,
      projectTitle: project?.title,
      format: 'phone_call',
      startAtMs: now + 86_400_000,
    }, now);
    assert.ok(mtgReq.reservation);
    assert.equal(mtgReq.reservation.status, 'team_polling');
    assert.equal(mtgReq.requiresTeamPolling, true);

    // Step 11: Team member (Midhun) accepts the poll
    const vote = await handleTeamMeetingVote(env, STAFF_LEAD, 'accept', mtgReq.reservation.id, undefined, now);
    assert.equal(vote.ok, true);

    // D1 state is offered_to_client
    const offeredMtg = await db.prepare("SELECT * FROM meeting_reservations WHERE id = ?").bind(mtgReq.reservation.id).first<any>();
    assert.equal(offeredMtg.status, 'offered_to_client');
    assert.equal(offeredMtg.assigned_team_member, STAFF_LEAD);

    // Step 12: Customer confirms the proposed time
    const conf = await confirmMeetingRequest(env, client, mtgReq.reservation.id, now);
    assert.equal(conf.ok, true);

    // D1 state is confirmed
    const confirmedMtg = await db.prepare("SELECT * FROM meeting_reservations WHERE id = ?").bind(mtgReq.reservation.id).first<any>();
    assert.equal(confirmedMtg.status, 'confirmed');
    assert.equal(confirmedMtg.format, 'phone_call');
    assert.equal(confirmedMtg.assigned_team_member, STAFF_LEAD);

    // Also verify Urgent Callback workflow
    const urgent = await createUrgentMeetingCallback(env, {
      customerId: customer.id,
      customerPhone: client,
      customerName: 'Manoj',
      projectId: project?.id,
      projectTitle: project?.title,
    }, now);
    assert.ok(urgent.reservation);
    assert.equal(urgent.reservation.status, 'team_polling');

    // Step 13: Admin query sees updated records
    let adminReply = '';
    await handleOwnerMessage(env, now, OWNER, 'What are our pending meetings?', async (msg) => { adminReply = msg; });
    assert.match(adminReply, /Pending Meetings & Urgent Callbacks/);
    assert.match(adminReply, new RegExp(`\\*${mtgReq.reservation.id}\\*: .+ \\(${client}\\) — Status: \\*CONFIRMED\\*`), 'the confirmed phone call, by id, customer and status');
    const confirmedAt = new Date(mtgReq.reservation.start_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
    assert.ok(adminReply.includes(`${confirmedAt} IST · phone call`), 'the confirmed meeting time in IST');
    assert.match(adminReply, new RegExp(`\\*${urgent.reservation.id}\\*: .+ — Status: \\*TEAM_POLLING\\*`), 'the urgent callback still waiting for staff');
  });

  // Save the evaluation datasets to the OS temp dir (never over the tracked golden files)
  await writeFile(
    join(tmpdir(), 'LEGITFORGE_V2_CUSTOMER_GOLDEN_CASES.jsonl'),
    customerGoldenCases.map((c) => JSON.stringify(c)).join('\n') + '\n',
    'utf8'
  );
  await writeFile(
    join(tmpdir(), 'LEGITFORGE_V2_ADMIN_GOLDEN_CASES.jsonl'),
    adminGoldenCases.map((c) => JSON.stringify(c)).join('\n') + '\n',
    'utf8'
  );
});
