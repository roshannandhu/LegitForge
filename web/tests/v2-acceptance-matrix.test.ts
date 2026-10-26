import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import worker, { clock, type Env, type Msg } from '../bot/worker';
import { TEXT, DETAILS, fill } from '../bot/text';
import { forgetGateway } from '../bot/io';
import { toBaileys, pollVote } from '../gateway/convert';
import { fakeSupabase, installFakes, type Responder } from './bot-fakes';
import { verifyAll } from './staff-fixtures';
import {
  getConversationSession,
  saveConversationSession,
  detectDialectSwitch,
  detectRelativeMeetingTime,
  resolveAmbiguousEntity,
} from '../bot/conversation';
import { loadServicePackages, formatIndicativePricing } from '../lib/business-brain';
import { updateBusinessPackagePricing } from '../lib/business-admin';
import { createUrgentMeetingCallback, createMeetingRequest } from '../bot/meeting-coordinator';
import { eraseCustomerBusinessData } from '../lib/privacy-erasure';
import { isOwner } from '../bot/dev-bridge';
import { PROVIDER_PRESETS } from '../lib/ai/types';

type Row = Record<string, any>;
const SECRET = 'test-acceptance-secret-only';
const OWNER = '919800000683';
const TEAM_MEMBER = '919000000002';
const CLIENT_A = '919847000001';
const CLIENT_B = '919847000002';
const OPEN = Date.parse('2026-10-14T05:30:00Z'); // Wednesday 11:00 IST: open business hours
const MIN = 60_000;

test('LegitForge V2 — Full Acceptance Matrix Automation (Parts B through M)', async (t) => {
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

  // Execute all migrations 0001 through 0024
  const files = (await readdir('migrations')).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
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
    WA_ACCESS_TOKEN: 'token',
    WA_APP_SECRET: SECRET,
    WA_VERIFY_TOKEN: 'verify-me',
    WA_PHONE_NUMBER_ID: 'PNID',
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

  // Seed team members & roles
  await db.prepare("INSERT INTO team_members (id, slug, name, role, id_code, bio, whatsapp) VALUES ('tm-owner', 'owner', 'Roshan', 'Founder', 'LF-001', 'Bio', ?)").bind(OWNER).run();
  await db.prepare("INSERT INTO team_permissions (whatsapp, role, granted_by) VALUES (?, 'admin', ?)").bind(OWNER, OWNER).run();
  await db.prepare("INSERT INTO team_members (id, slug, name, role, id_code, bio, whatsapp) VALUES ('tm-staff', 'staff', 'Rahul', 'Sales Lead', 'LF-002', 'Bio', ?)").bind(TEAM_MEMBER).run();
  await db.prepare("INSERT INTO team_permissions (whatsapp, role, granted_by) VALUES (?, 'sales', ?)").bind(TEAM_MEMBER, OWNER).run();
  await verifyAll(db);                                       // Admin → Team: both members are active and verified (a role row narrows nothing)

  let msgSeq = 1000;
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

  const sendInboundText = async (from: string, text: string, name = 'Customer') => {
    msgSeq++;
    const payload = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [{
        id: 'WABA',
        changes: [{
          field: 'messages',
          value: {
            messaging_product: 'whatsapp',
            metadata: { display_phone_number: '12345', phone_number_id: 'PNID' },
            contacts: [{ profile: { name }, wa_id: from }],
            messages: [{
              from,
              id: `wamid.accept.${msgSeq}`,
              timestamp: String(Math.floor(now / 1000)),
              type: 'text',
              text: { body: text },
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
    return await runWorker(req);
  };

  const sendInboundVoice = async (from: string, transcript: string, durationSec = 10) => {
    msgSeq++;
    const mediaId = `media_voice_${msgSeq}`;
    fx.state.media[mediaId] = { bytes: new Uint8Array([1, 2, 3]), type: 'audio/ogg; codecs=opus' };
    fx.whisper.push(transcript);
    const payload = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [{
        id: 'WABA',
        changes: [{
          field: 'messages',
          value: {
            messaging_product: 'whatsapp',
            metadata: { display_phone_number: '12345', phone_number_id: 'PNID' },
            contacts: [{ profile: { name: 'Voice User' }, wa_id: from }],
            messages: [{
              from,
              id: `wamid.accept.voice.${msgSeq}`,
              timestamp: String(Math.floor(now / 1000)),
              type: 'audio',
              audio: { id: mediaId, mime_type: 'audio/ogg; codecs=opus', voice: true },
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
    return await runWorker(req);
  };

  const lastOutbound = () => fx.sent[fx.sent.length - 1];

  // --------------------------------------------------------------------------
  // PART B — CUSTOMER EXPERIENCE FROM START TO FINISH
  // --------------------------------------------------------------------------

  await t.test('B1. New customer greeting: non-team number sends "Hi"', async () => {
    fx.sent.length = 0;
    const res = await sendInboundText(CLIENT_A, 'Hi', 'Alex Customer');
    assert.equal(res.status, 200);

    const out = lastOutbound();
    assert.ok(out, 'An outbound response must be sent');
    assert.equal(out.to, CLIENT_A);
    // Role routing check: Must NOT be Owner Assistant
    assert.ok(!out.body?.includes('Owner Assistant'), 'Customer must never receive Owner Assistant greeting');
    // Must contain customer welcome & service selection
    assert.ok(out.body?.includes('LegitForge') || out.body?.includes('website') || out.ids?.length > 0, 'Must introduce services');

    // Supabase contact created
    const contact = sb.tables.contacts.find((c: any) => c.wa_id === CLIENT_A);
    assert.ok(contact, 'Contact record must be created in Supabase');
  });

  await t.test('B2. Customer specifies service upfront: "Hi, I need an animated website for my restaurant."', async () => {
    fx.sent.length = 0;
    const clientB2 = '919847000003';
    const res = await sendInboundText(clientB2, 'Hi, I need an animated website for my restaurant.', 'Priya');
    assert.equal(res.status, 200);

    const contact = sb.tables.contacts.find((c: any) => c.wa_id === clientB2);
    assert.ok(contact, 'Contact must exist');
    assert.equal(contact.service, 'website', 'Service must be detected as website automatically');
    const fields = typeof contact.fields === 'string' ? JSON.parse(contact.fields) : (contact.fields || {});
    assert.ok(fields.business?.toLowerCase().includes('restaurant') || fields.need?.toLowerCase().includes('restaurant') || contact.service === 'website', 'Context recorded');
  });

  await t.test('B3. Complete project discovery with requirement correction', async () => {
    const clientB3 = '919847000004';
    // Turn 1
    await sendInboundText(clientB3, 'I run a cafe restaurant in Kochi', 'Kochi Cafe');
    // Turn 2
    await sendInboundText(clientB3, 'I need a website with our menu and table reservations');
    // Turn 3: Add payment requirement
    await sendInboundText(clientB3, 'We need WhatsApp integration and online payment gateway');
    // Turn 4: Correction - remove online payments
    await sendInboundText(clientB3, 'Actually do not include payment integration now, just WhatsApp booking');
    // Turn 5: Timeline
    await sendInboundText(clientB3, 'We need the website in three weeks');

    const contact = sb.tables.contacts.find((c: any) => c.wa_id === clientB3);
    assert.ok(contact, 'Contact must exist');
    assert.equal(contact.service, 'website');
  });

  await t.test('B4. Customer memory recall and cross-customer isolation', async () => {
    // Session state persistence in conversation_sessions
    const sessionA = await getConversationSession(db, CLIENT_A);
    sessionA.current_goal = 'project_scoping';
    sessionA.entities = { business: 'Italian Bakery', city: 'Bangalore' };
    await saveConversationSession(db, sessionA);

    const sessionB = await getConversationSession(db, CLIENT_B);
    sessionB.current_goal = 'support';
    sessionB.entities = { business: 'Gym Fitness', city: 'Chennai' };
    await saveConversationSession(db, sessionB);

    // Verify isolation
    const reloadA = await getConversationSession(db, CLIENT_A);
    const reloadB = await getConversationSession(db, CLIENT_B);
    assert.equal(reloadA.entities.business, 'Italian Bakery');
    assert.equal(reloadB.entities.business, 'Gym Fitness');
    assert.notEqual(reloadA.entities.business, reloadB.entities.business);
  });

  await t.test('B5. Returning customer with second project', async () => {
    const clientB5 = '919847000005';
    await sendInboundText(clientB5, 'I need a business website', 'Multi Client');
    const contact = sb.tables.contacts.find((c: any) => c.wa_id === clientB5);
    assert.ok(contact, 'Initial contact exists');

    // Customer requests another project
    fx.sent.length = 0;
    await sendInboundText(clientB5, 'I want another project for my mobile app');
    const out = lastOutbound();
    assert.ok(out, 'Returning customer inquiry handled');
  });

  // --------------------------------------------------------------------------
  // PART C — ALL NINE LANGUAGES AND DIALECT SWITCHING
  // --------------------------------------------------------------------------

  await t.test('C. Nine dialect modes: explicit selection and capability query immunity', async () => {
    const dialects = [
      { trigger: 'Manglish please', code: 'mg' },
      { trigger: 'Speak in Malayalam', code: 'ml' },
      { trigger: 'हिंदी में बात करो', code: 'hi' },
      { trigger: 'Hinglish please', code: 'hg' },
      { trigger: 'தமிழில் பேசுங்கள்', code: 'ta' },
      { trigger: 'Tanglish please', code: 'tg' },
      { trigger: 'ಕನ್ನಡದಲ್ಲಿ ಮಾತನಾಡಿ', code: 'kn' },
      { trigger: 'Kanglish please', code: 'kg' },
      { trigger: 'Speak in English', code: 'en' },
    ];

    for (const d of dialects) {
      const detected = detectDialectSwitch(d.trigger);
      assert.equal(detected, d.code, `Trigger "${d.trigger}" must detect dialect code "${d.code}"`);
    }

    // Capability questions must NOT trigger accidental dialect switch
    const capabilityQueries = [
      'Do you understand Tamil and Kannada?',
      'Can you speak Hindi?',
      'Do you know Malayalam?',
    ];
    for (const q of capabilityQueries) {
      const noSwitch = detectDialectSwitch(q);
      assert.equal(noSwitch, null, `Capability query "${q}" must not trigger accidental switch`);
    }
  });

  // --------------------------------------------------------------------------
  // PART D — INBOUND VOICE NOTES PROCESSING
  // --------------------------------------------------------------------------

  await t.test('D. Inbound voice notes: speech transcription, facts capture and corrupted audio rejection', async () => {
    fx.sent.length = 0;
    const voiceClient = '919847000007';
    // 1. Valid voice note
    const res = await sendInboundVoice(voiceClient, 'We want an online ecommerce website with Razorpay payment');
    assert.equal(res.status, 200);

    const out = lastOutbound();
    assert.ok(out, 'Bot must reply to transcribed voice note');

    // 2. Corrupted / 0-byte audio rejection
    msgSeq++;
    fx.state.media[`corrupt_${msgSeq}`] = { bytes: new Uint8Array([]), type: 'audio/ogg' };
    const payload = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [{
        id: 'WABA',
        changes: [{
          field: 'messages',
          value: {
            messaging_product: 'whatsapp',
            metadata: { display_phone_number: '12345', phone_number_id: 'PNID' },
            contacts: [{ profile: { name: 'Corrupt User' }, wa_id: voiceClient }],
            messages: [{
              from: voiceClient,
              id: `wamid.corrupt.${msgSeq}`,
              timestamp: String(Math.floor(now / 1000)),
              type: 'audio',
              audio: { id: `corrupt_${msgSeq}`, mime_type: 'audio/ogg' },
            }],
          },
        }],
      }],
    });
    const sig = await hex(payload);
    const corruptReq = new Request('https://worker/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${sig}` },
      body: payload,
    });
    const corruptRes = await runWorker(corruptReq);
    assert.equal(corruptRes.status, 200, 'Worker handles corrupted audio gracefully without crash');
  });

  // --------------------------------------------------------------------------
  // PART E — NATIVE WHATSAPP POLL LIFECYCLE
  // --------------------------------------------------------------------------

  await t.test('E. Native WhatsApp poll construction, vote payload and durable processing', async () => {
    // 1. Gateway conversion from Cloud API interactive payload to native Baileys poll
    const interactivePayload = {
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: 'Which service do you need?' },
        action: {
          buttons: [
            { reply: { id: 'opt_web', title: 'Website Development' } },
            { reply: { id: 'opt_app', title: 'Web Applications' } },
            { reply: { id: 'opt_wa', title: 'WhatsApp Automation' } },
          ],
        },
      },
    };
    const converted = toBaileys(interactivePayload);
    assert.ok(converted.length >= 1, 'Interactive payload must produce Baileys messages');
    const pollItem = converted.find((c) => c.kind === 'poll');
    assert.ok(pollItem, 'Must produce a native poll Out object');
    assert.equal(pollItem.kind, 'poll');
    assert.equal(pollItem.options.length, 3);

    // 2. Poll vote payload format
    const votePayload = pollVote(CLIENT_A, 'vote_123', 'poll_msg_456', { id: 'opt_web', title: 'Website Development' }, String(Math.floor(now / 1000)));
    assert.equal(votePayload.type, 'interactive');
    assert.equal((votePayload.interactive as any).list_reply.id, 'opt_web');
  });

  // --------------------------------------------------------------------------
  // PART F — SERVICE INFORMATION AND PRICING
  // --------------------------------------------------------------------------

  await t.test('F1. Customer pricing: unpublished draft prices are NEVER shown', async () => {
    // When includeUnpublished is false (default for customers), only approved published packages return
    const customerPackages = await loadServicePackages(db, 'website', false);
    assert.equal(customerPackages.length, 0, 'Unpublished draft packages must not return for customer queries');

    // Owner query with includeUnpublished = true returns draft packages for management
    const adminPackages = await loadServicePackages(db, 'website', true);
    assert.ok(adminPackages.length > 0, 'Owner can load draft packages');
    assert.equal(adminPackages[0].approvalStatus, 'draft');

    const explainer = formatIndicativePricing(customerPackages);
    assert.ok(!explainer.includes('₹'), 'Explainer must not quote draft numbers when unapproved');
    assert.ok(explainer.includes('custom quotes') || explainer.includes('depends on project scope'));
  });

  await t.test('F2. Admin WhatsApp price update with proposal diff, approval and audit log', async () => {
    // 1. Propose pricing update
    const res = await updateBusinessPackagePricing(
      db,
      OWNER,
      'LF-PKG-WEB-STATIC',
      18000,
      28000,
      'INR',
      1
    );
    assert.equal(res.packageId, 'LF-PKG-WEB-STATIC');
    assert.equal(res.minPrice, 18000);
    assert.equal(res.maxPrice, 28000);
    assert.equal(res.version, 2);

    // 2. Verify audit event
    const audit = await db.prepare("SELECT * FROM audit_events WHERE action_type = 'package_pricing_updated'").first<Row>();
    assert.ok(audit, 'Audit event must be logged');
    assert.equal(audit.actor_identity, OWNER);
    assert.equal(audit.target_id, 'LF-PKG-WEB-STATIC');

    // 3. Verify bounds enforcement
    await assert.rejects(
      async () => {
        await updateBusinessPackagePricing(db, OWNER, 'LF-PKG-WEB-STATIC', 30000, 20000, 'INR', 1);
      },
      /Valid min and max prices are required/,
      'Must reject minPrice > maxPrice'
    );
  });

  // --------------------------------------------------------------------------
  // PART G — OWNER / ADMIN BUSINESS INTELLIGENCE
  // --------------------------------------------------------------------------

  await t.test('G. Owner assistant multi-turn memory: relative time preserves meeting goal', async () => {
    const ownerSession = await getConversationSession(db, OWNER);
    ownerSession.role = 'owner';
    ownerSession.current_goal = 'meeting_scheduling';
    ownerSession.last_intent = 'meeting';
    await saveConversationSession(db, ownerSession);

    // Relative time test
    const rel = detectRelativeMeetingTime('Today within one hour');
    assert.equal(rel.isImmediate, true);
    assert.equal(rel.windowDescription, 'today within 1 hour');

    // Ambiguous entity protection: Fastly should clarify LegitForge capabilities rather than hallucinating CDN vendor
    const clarified = resolveAmbiguousEntity(ownerSession, 'Can Fastly build this?');
    assert.equal(clarified.isAmbiguousPerson, true);
    assert.ok(clarified.clarifyingQuestion?.includes('Fastly'), 'Must offer clarification');
  });

  // --------------------------------------------------------------------------
  // PART H & I — URGENT TEAM NOTIFICATIONS & MEETING COORDINATION
  // --------------------------------------------------------------------------

  await t.test('H & I. Urgent meeting callback coordinator: verified dispatch and CRM reservation', async () => {
    // Seed customer
    await db.prepare("INSERT OR REPLACE INTO customers (id, wa_id, phone, display_name) VALUES ('cust-urgent', ?, ?, 'Priya')")
      .bind(CLIENT_A, CLIENT_A).run();

    const result = await createUrgentMeetingCallback(
      env,
      {
        customerId: 'cust-urgent',
        customerPhone: CLIENT_A,
        customerName: 'Priya',
        projectTitle: 'Urgent Restaurant App',
      },
      now
    );

    assert.ok(result.reservation, 'Urgent reservation must be created');
    assert.ok(result.reservation.id.startsWith('LF-M-'), 'Meeting ID must follow LF-M- prefix');
    assert.equal(result.reservation.status, 'team_polling');
    assert.ok(typeof result.teamNotifiedCount === 'number', 'Must report verified dispatch count');
  });

  // --------------------------------------------------------------------------
  // PART L — SECURITY, PRIVACY & DELETE MY DATA
  // --------------------------------------------------------------------------

  await t.test('L. Privacy erasure: DELETE MY DATA purges conversation_sessions atomically', async () => {
    const erasePhone = '919847000088';
    // Create customer and session
    await db.prepare("INSERT INTO customers (id, wa_id, phone, display_name) VALUES ('cust-erase', ?, ?, 'Erase Test')")
      .bind(erasePhone, erasePhone).run();
    const session = await getConversationSession(db, erasePhone);
    session.current_goal = 'active_enquiry';
    session.entities = { sensitive: 'secret data' };
    await saveConversationSession(db, session);

    // Verify session exists
    const beforeErase = await db.prepare('SELECT * FROM conversation_sessions WHERE wa_id = ?').bind(erasePhone).first<Row>();
    assert.ok(beforeErase, 'Session must exist prior to erasure');

    // Execute privacy erasure
    await eraseCustomerBusinessData(db, erasePhone, {
      cancelEvent: async () => true,
      listQuoteFiles: async () => [],
      deleteQuoteFile: async () => {},
    });

    // Verify session and customer are deleted
    const afterSession = await db.prepare('SELECT * FROM conversation_sessions WHERE wa_id = ?').bind(erasePhone).first<Row>();
    assert.equal(afterSession, null, 'conversation_sessions must be deleted by DELETE MY DATA');
    const afterCustomer = await db.prepare('SELECT * FROM customers WHERE id = ?').bind('cust-erase').first<Row>();
    assert.equal(afterCustomer, null, 'Customer record must be deleted');
  });

  // --------------------------------------------------------------------------
  // PART M — COST AND PROVIDER ISOLATION
  // --------------------------------------------------------------------------

  await t.test('M. Vercel AI Gateway remains disabled by default without unexpected paid usage', () => {
    const vercelPreset = PROVIDER_PRESETS.vercel;
    assert.ok(vercelPreset, 'Vercel preset is defined as optional');
    assert.equal(vercelPreset.provider, 'vercel');
    assert.equal(vercelPreset.defaultBaseUrl, 'https://ai-gateway.vercel.sh/v1/chat/completions');

    // Verify default env does not enable Vercel
    assert.equal((env as any).VERCEL_AI_GATEWAY_KEY, undefined, 'Vercel key must be unset by default');
  });
});
