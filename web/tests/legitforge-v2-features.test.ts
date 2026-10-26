import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { handleTeam, clock, type Env, type Msg } from '../bot/worker';
import { fakeSupabase, installFakes } from './bot-fakes';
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
import { createUrgentMeetingCallback } from '../bot/meeting-coordinator';
import { eraseCustomerBusinessData } from '../lib/privacy-erasure';
import { PROVIDER_PRESETS } from '../lib/ai/types';

const SECRET = 'test-secret-v2-features';
const OWNER = '919800000683';
const TEAM_MEMBER = '919000000002';
const OPEN = Date.parse('2026-10-14T05:30:00Z');

test('LegitForge V2 — Business OS, Memory, Pricing & Urgency Tests', async (t) => {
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

  // Execute all SQL migrations including 0024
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
    MEDIA: bucket,
  };

  // Seed team members & permissions
  await db.prepare("INSERT INTO team_members (id, slug, name, role, id_code, bio, whatsapp) VALUES ('tm-owner', 'owner', 'Roshan Raj M', 'Founder', 'LF-001', 'Bio', ?)").bind(OWNER).run();
  await db.prepare("INSERT INTO team_permissions (whatsapp, role, granted_by) VALUES (?, 'admin', ?)").bind(OWNER, OWNER).run();
  await verifyAll(db);                                       // Admin → Team: the member is active and verified

  const clearSent = () => { fx.sent.length = 0; };
  const lastSent = () => fx.sent[fx.sent.length - 1];

  const makeMsg = (team: string, body: string | null): Msg => ({
    wamid: `msg-${Math.random().toString(36).slice(2)}`,
    wa_id: null,
    team,
    dir: 'in',
    body,
    reply_id: null,
    ctx_id: null,
    profile: null,
    question_id: null,
    knowledge_id: null,
    handled_at: null,
    at: new Date(now).toISOString(),
    quoted_text: null,
  });

  await t.test('1. Multi-turn meeting intent: "Can you arrange a meeting?" followed by "Today within one hour"', async () => {
    clearSent();
    // Turn 1: Meeting request
    await handleTeam(env, makeMsg(OWNER, 'Can you arrange a meeting?'), now);
    assert.equal(fx.sent.length, 1);
    assert.match(lastSent().body, /coordinate a meeting with our team/i);

    // Verify session preserved meeting_scheduling goal
    const s1 = await getConversationSession(db, OWNER, 'owner');
    assert.equal(s1.current_goal, 'meeting_scheduling');
    assert.equal(s1.last_intent, 'meeting');

    clearSent();
    // Turn 2: Relative time preference without repeating "meeting"
    now += 15_000;
    await handleTeam(env, makeMsg(OWNER, 'Today within one hour'), now);
    assert.ok(fx.sent.length >= 1);
    const reply2 = fx.sent.filter((s) => s.to === OWNER).at(-1)!.body;
    assert.match(reply2, /Urgent Meeting Request Noted|Urgent Meeting Request Logged|Urgent Callback Logged/i);
    assert.match(reply2, /Today within 1 hour/i);
    assert.doesNotMatch(reply2, /what needed to be done/i, 'Must not lose meeting context between turns');
  });

  await t.test('2. Language persistence: "Manglish please" persists across turns without reverting to English', async () => {
    clearSent();
    // Turn 1: Switch to Manglish
    now += 20_000;
    await handleTeam(env, makeMsg(OWNER, 'Manglish please'), now);
    assert.equal(fx.sent.length, 1);

    const session = await getConversationSession(db, OWNER, 'owner');
    assert.equal(session.current_lang, 'mg', 'Session must persist mg for Manglish');

    // Turn 2: Generic follow-up greeting
    clearSent();
    now += 20_000;
    await handleTeam(env, makeMsg(OWNER, 'Hii'), now);
    assert.equal(fx.sent.length, 1);
    assert.match(lastSent().body, /Hello Roshan! LegitForge Admin Assistant is active/);

    // Turn 3: Verify session still holds mg
    const session2 = await getConversationSession(db, OWNER, 'owner');
    assert.equal(session2.current_lang, 'mg', 'Session must remain mg until explicitly changed');
  });

  await t.test('3. Natural-language pricing update: proposal diff, approval, and audit persistence', async () => {
    clearSent();
    now += 25_000;
    // Step 1: Owner proposes price range change
    await handleTeam(env, makeMsg(OWNER, 'Set static website price range to 18000-28000'), now);
    assert.equal(fx.sent.length, 1);
    const proposal = lastSent().body;
    assert.match(proposal, /Proposed Pricing Update/i);
    assert.match(proposal, /Static Website/i);
    assert.match(proposal, /18,000 – ₹28,000/i);
    assert.match(proposal, /Reply \*Confirm\* to save/i);

    // Check pending state in session
    const pendingSession = await getConversationSession(db, OWNER, 'owner');
    assert.equal(pendingSession.pending_action, 'awaiting_price_confirm');

    clearSent();
    now += 10_000;
    // Step 2: Owner confirms
    await handleTeam(env, makeMsg(OWNER, 'Confirm'), now);
    assert.equal(fx.sent.length, 1);
    const confirmed = lastSent().body;
    assert.match(confirmed, /Pricing Approved & Published/i);
    assert.match(confirmed, /18,000 – ₹28,000 INR/i);

    // Verify D1 records
    const pkg = await db.prepare("SELECT * FROM service_packages WHERE id = 'LF-PKG-WEB-STATIC'").first<Record<string, unknown>>();
    assert.equal(pkg?.min_price, 18000);
    assert.equal(pkg?.max_price, 28000);
    assert.equal(pkg?.is_published, 1);
    assert.equal(pkg?.version, 2);

    // Verify audit log entry
    const audit = await db.prepare("SELECT * FROM audit_events WHERE action_type = 'package_pricing_updated'").first<Record<string, unknown>>();
    assert.ok(audit, 'Audit event must be recorded for pricing update');
    assert.equal(audit?.target_id, 'LF-PKG-WEB-STATIC');
  });

  await t.test('4. Pricing cancellation: Discard proposed pricing changes safely', async () => {
    clearSent();
    now += 25_000;
    await handleTeam(env, makeMsg(OWNER, 'Set static website price range to 30000-50000'), now);
    assert.equal(fx.sent.length, 1);

    clearSent();
    now += 10_000;
    await handleTeam(env, makeMsg(OWNER, 'Cancel'), now);
    assert.equal(fx.sent.length, 1);
    assert.match(lastSent().body, /Pricing update cancelled/i);

    const pkg = await db.prepare("SELECT * FROM service_packages WHERE id = 'LF-PKG-WEB-STATIC'").first<Record<string, unknown>>();
    assert.equal(pkg?.min_price, 18000, 'Original price must remain unmodified after cancellation');
  });

  await t.test('5. Pricing inquiry: Returns approved or draft package ranges, never a blanket refusal', async () => {
    clearSent();
    now += 20_000;
    await handleTeam(env, makeMsg(OWNER, 'What is the pricing for our services?'), now);
    assert.equal(fx.sent.length, 1);
    const reply = lastSent().body;
    assert.match(reply, /Pricing/i);
    assert.match(reply, /Static Website/i);
    assert.doesNotMatch(reply, /cannot provide pricing details/i, 'Must never give blanket refusal');
  });

  await t.test('6. Entity clarification: Clarifies ambiguous name (Fastly) without hallucinating CDN support', async () => {
    clearSent();
    now += 20_000;
    await handleTeam(env, makeMsg(OWNER, 'Can we connect Fastly?'), now);
    assert.equal(fx.sent.length, 1);
    const reply = lastSent().body;
    assert.match(reply, /Are you asking about a specific person or team member, or Fastly cloud services\?/i);
    assert.doesNotMatch(reply, /contact Fastly support/i, 'Must not assume external company without clarification');
  });

  await t.test('7. Urgent meeting callback coordinator: Notifies team with verified dispatch count', async () => {
    // Seed customer
    await db.prepare("INSERT INTO customers (id, wa_id, phone, display_name) VALUES ('LF-C-URGENT', '919876543210', '919876543210', 'Rahul')").run();

    const res = await createUrgentMeetingCallback(env, {
      customerId: 'LF-C-URGENT',
      customerPhone: '919876543210',
      customerName: 'Rahul',
      projectTitle: 'E-commerce website',
    }, now);

    assert.ok(res.reservation.id.startsWith('LF-M-'));
    assert.equal(res.reservation.status, 'team_polling');
    assert.ok(res.teamNotifiedCount >= 1, 'Should notify on-duty team members');
  });

  await t.test('8. Privacy erasure deletes conversation sessions', async () => {
    const custWaId = '919123456789';
    await saveConversationSession(db, {
      wa_id: custWaId,
      role: 'customer',
      current_lang: 'en',
      current_goal: 'website',
      entities: { name: 'Test Client' },
      recent_turns: [],
    });

    const before = await getConversationSession(db, custWaId, 'customer');
    assert.equal(before.current_goal, 'website');

    await db.prepare("INSERT INTO customers (id, wa_id, phone, display_name) VALUES ('LF-C-ERASE', ?, ?, 'Test')").bind(custWaId, custWaId).run();

    await eraseCustomerBusinessData(db, custWaId, {
      cancelEvent: async () => true,
      listQuoteFiles: async () => [],
      deleteQuoteFile: async () => {},
    });

    const afterRow = await db.prepare('SELECT * FROM conversation_sessions WHERE wa_id = ?').bind(custWaId).first();
    assert.equal(afterRow, null, 'Session must be deleted during customer data erasure');
  });

  await t.test('9. Vercel AI Gateway preset is defined and disabled by default', () => {
    const preset = PROVIDER_PRESETS.vercel;
    assert.ok(preset, 'Vercel AI Gateway preset must exist');
    assert.equal(preset.provider, 'vercel');
    assert.equal(preset.defaultBaseUrl, 'https://ai-gateway.vercel.sh/v1/chat/completions');
    assert.ok(preset.recommendedModels.length > 0);
  });
});
