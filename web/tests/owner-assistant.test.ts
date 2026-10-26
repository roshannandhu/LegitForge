import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { handleTeam, clock, type Env, type Msg } from '../bot/worker';
import { fakeSupabase, installFakes } from './bot-fakes';
import { businessDb } from './business-db';
import { verifyAll } from './staff-fixtures';
import { getOrCreateCustomer, createCustomerProject, saveProjectRequirement } from '../lib/crm';
import { createMeetingRequest, createUrgentMeetingCallback } from '../bot/meeting-coordinator';

const SECRET = 'test-app-secret-only';
const OWNER = '919800000683';
const TEAM_MEMBER = '919000000002';
const PERM_ONLY = '919000000003';   // a team_permissions grant with no Admin → Team profile
const OPEN = Date.parse('2026-10-14T05:30:00Z');

test('LegitForge Owner AI Assistant & Admin Routing Tests', async (t) => {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: 'export default { fetch() { return new Response("ok") } }',
    compatibilityDate: '2026-09-25',
    d1Databases: ['DB'],
    r2Buckets: ['MEDIA'],
  }));

  const db = await mf.getD1Database('DB') as unknown as D1Database;
  const bucket = await mf.getR2Bucket('MEDIA') as unknown as R2Bucket;
  const files = (await readdir('migrations')).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    const sql = (await readFile(`migrations/${file}`, 'utf8')).replace(/--[^\n]*/g, '').replace(/\r?\n/g, ' ');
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

  await db.prepare("INSERT INTO team_members (id, slug, name, role, id_code, bio, whatsapp) VALUES ('tm-sales', 'sales', 'Sales Bob', 'Sales', 'LF-002', 'Bio', ?)").bind(TEAM_MEMBER).run();
  await db.prepare("INSERT INTO team_permissions (whatsapp, role, granted_by) VALUES (?, 'sales', ?)").bind(TEAM_MEMBER, OWNER).run();

  await db.prepare("INSERT INTO team_permissions (whatsapp, role, granted_by) VALUES (?, 'sales', ?)").bind(PERM_ONLY, OWNER).run();
  await verifyAll(db);                                       // Admin → Team: both members are active and verified; PERM_ONLY has a role row but no profile

  const clearSent = () => { fx.sent.length = 0; };
  const lastSent = () => fx.sent[fx.sent.length - 1];

  const makeMsg = (team: string, body: string | null, extra: Partial<Msg> = {}): Msg => ({
    wamid: extra.wamid ?? `msg-${Math.random().toString(36).slice(2)}`,
    wa_id: extra.wa_id ?? null,
    team,
    dir: 'in',
    body,
    reply_id: extra.reply_id ?? null,
    ctx_id: extra.ctx_id ?? null,
    profile: extra.profile ?? null,
    question_id: extra.question_id ?? null,
    knowledge_id: extra.knowledge_id ?? null,
    handled_at: extra.handled_at ?? null,
    at: extra.at ?? new Date(now).toISOString(),
    quoted_text: extra.quoted_text ?? null,
  });

  await t.test('1. A natural greeting ("Hii", "Heyy", "Namaskaram") receives a welcome by name', async () => {
    for (const greeting of ['Hii', 'Hi', 'Hey', 'Hello', 'Namaskaram', 'Hai', 'Hloo']) {
      clearSent();
      await handleTeam(env, makeMsg(OWNER, greeting), now);

      assert.equal(fx.sent.length, 1, `Greeting "${greeting}" should receive 1 reply`);
      assert.match(lastSent().body, /Hello Roshan! LegitForge Admin Assistant is active/);
      assert.doesNotMatch(lastSent().body, /No client linked/, 'Must not treat owner greeting as unlinked error');
    }
  });

  await t.test('2. "Any progress" reports real lead & pipeline status from D1 without unverified health claims', async () => {
    clearSent();
    await handleTeam(env, makeMsg(OWNER, 'Any progress'), now);

    assert.equal(fx.sent.length, 1);
    const body = lastSent().body;
    assert.match(body, /📊 \*LegitForge Status\*/);
    assert.match(body, /Today's Leads: 0/);
    assert.match(body, /Open\/New Leads: 0/);
    assert.match(body, /Database \(D1\): Connected/);
    assert.match(body, /Gateway & Services: Not checked/);
    assert.doesNotMatch(body, /all enquiries handled/i, 'Must never claim unverified enquiry resolution');
    assert.doesNotMatch(body, /gateway operational/i, 'Must never claim unverified gateway health');

    // Insert a lead and an active customer project, and check progress reflects both
    await db.prepare("INSERT INTO leads (id, name, phone, service, status, source, created_at) VALUES ('lead-prog-1', 'Acme Corp', '919876543210', 'website', 'new', 'whatsapp', datetime('now'))").run();
    await db.prepare("INSERT INTO customers (id, wa_id, phone, display_name) VALUES ('cust-1', '919000000001', '919000000001', 'Alpha Co')").run();
    await db.prepare("INSERT INTO customer_projects (id, customer_id, service_key, title, status) VALUES ('proj-1', 'cust-1', 'website', 'Alpha Co Redesign', 'in_delivery')").run();

    clearSent();
    await handleTeam(env, makeMsg(OWNER, 'Any progress?'), now + 1000);
    assert.equal(fx.sent.length, 1);
    const updatedBody = lastSent().body;
    assert.match(updatedBody, /Acme Corp/);
    assert.match(updatedBody, /NEW/);
    assert.match(updatedBody, /Alpha Co Redesign/);
    assert.match(updatedBody, /IN_DELIVERY/);
  });

  await t.test('3. Services queries use lib/wa-services.ts as source of truth and keep MR Signage last', async () => {
    for (const phrase of [
      'Show me the full details of our services',
      'Show me what are the details full details of our services',
      'What are our services',
      'List our services',
    ]) {
      clearSent();
      await handleTeam(env, makeMsg(OWNER, phrase), now);

      assert.equal(fx.sent.length, 1, `Phrase "${phrase}" should receive 1 reply`);
      const body = lastSent().body;
      assert.match(body, /🚀 \*LegitForge Services\* \(Verified Catalog\)/);
      assert.match(body, /1\. \*Website\*/);
      assert.match(body, /2\. \*Web app\*/);
      assert.match(body, /3\. \*Quotation \/ warranty\*/);
      assert.match(body, /4\. \*WhatsApp automation\*/);
      assert.match(body, /5\. \*n8n workflows\*/);
      assert.match(body, /6\. \*SEO\*/);
      assert.match(body, /7\. \*NFC cards \/ tags\*/);
      assert.match(body, /8\. \*MR Signage\*/);
      assert.match(body, /Digital signage for TVs/);
      assert.doesNotMatch(body, /10-day turnaround/, 'Must not invent delivery times');
      assert.doesNotMatch(body, /₹|rupees|pricing/i, 'Must not invent unapproved pricing');

      // Verify MR Signage is last
      const nfcIdx = body.indexOf('NFC cards / tags');
      const signageIdx = body.indexOf('MR Signage');
      assert.ok(signageIdx > nfcIdx, 'MR Signage must be listed after NFC cards');
    }
  });

  await t.test('4. Code changes queries ("Where can I read and check changes?" & variations) direct to GitHub branch, Admin Pages, and /dev changes', async () => {
    for (const phrase of [
      'Where can I read and check changes?',
      'Were i need to read and to check any changes',
      'Where can I check code changes?',
      'Where to check changes',
    ]) {
      clearSent();
      await handleTeam(env, makeMsg(OWNER, phrase), now);

      assert.equal(fx.sent.length, 1, `Phrase "${phrase}" should receive 1 reply`);
      const body = lastSent().body;
      assert.match(body, /📂 \*Where to Check Changes\*/);
      assert.match(body, /main-exh9xw/);
      assert.match(body, /https:\/\/github\.com\/roshannandhu\/LegitForge/);
      assert.match(body, /https:\/\/legitforge\.pages\.dev\/admin\/whatsapp/);
      assert.match(body, /\/dev changes/);
    }
  });

  await t.test('5. A number with only a permission row (no verified Admin → Team profile) is not staff and gets no private info', async () => {
    clearSent();
    await handleTeam(env, makeMsg(PERM_ONLY, 'Were i need to read and to check any changes'), now);

    assert.equal(fx.sent.length, 1);
    assert.match(lastSent().body, /This number is not authorized for team operations/);
    assert.doesNotMatch(lastSent().body, /main-exh9xw/, 'a non-member must never receive private repo branch details');

    clearSent();
    await handleTeam(env, makeMsg(PERM_ONLY, 'Hii'), now);
    assert.equal(fx.sent.length, 1);
    assert.match(lastSent().body, /not authorized for team operations/);
    assert.doesNotMatch(lastSent().body, /Roshan/);
  });

  await t.test('5b. Owner decision: every ACTIVE, VERIFIED Admin → Team member has the same access (a role row narrows nothing)', async () => {
    clearSent();
    await handleTeam(env, makeMsg(TEAM_MEMBER, 'Hii'), now);
    assert.equal(fx.sent.length, 1);
    assert.match(lastSent().body, /Hello Sales! LegitForge Admin Assistant is active/, 'the member reaches the same assistant, greeted by their own name');
    assert.doesNotMatch(lastSent().body, /Roshan/);
    clearSent();
    await handleTeam(env, makeMsg(TEAM_MEMBER, '/dev status'), now);
    assert.match(lastSent().body, /Developer Mode: /, 'the safe /dev commands are for every member');
    clearSent();
    await handleTeam(env, makeMsg(TEAM_MEMBER, '/dev fix everything'), now);
    assert.match(lastSent().body, /\/dev fix is Disabled/, 'and /dev fix is disabled for everyone');
  });

  await t.test('6. Quoted reply and #CODE messages take precedence over owner assistant', async () => {
    // Seed client contact & message
    sb.tables.contacts.push({
      wa_id: '917777777777', code: 'C7777', phone: '917777777777', profile_name: 'Charlie',
      lead_id: 'lead-prog-1', mode: 'bot', lang: 'en', step: 'done', fields: { name: 'Charlie' },
      created_at: new Date(now).toISOString(), last_in_at: new Date(now).toISOString(),
    });
    sb.tables.messages.push({
      wamid: 'client-msg-2', wa_id: '917777777777', team: null, dir: 'in',
      body: 'Can you give me an update?', reply_id: null, ctx_id: null,
      profile: 'Charlie', question_id: null, knowledge_id: null, handled_at: new Date(now).toISOString(),
      at: new Date(now).toISOString()
    });

    clearSent();
    // Owner swipe-replies to client message with "Any progress"
    await handleTeam(env, makeMsg(OWNER, 'Any progress on your design approval?', { ctx_id: 'client-msg-2' }), now);

    // Must relay to customer, NOT trigger owner assistant
    const clientSent = fx.sent.find((s) => s.to === '917777777777');
    assert.ok(clientSent, 'Quoted reply must relay to client');
    assert.match(clientSent.body, /Any progress on your design approval/);

    // Owner uses #CODE with "our services"
    clearSent();
    await handleTeam(env, makeMsg(OWNER, '#C7777 Here are our services: we build websites.'), now);
    const codeSent = fx.sent.find((s) => s.to === '917777777777');
    assert.ok(codeSent, '#CODE message must relay to client');
    assert.match(codeSent.body, /Here are our services/);
  });
});

test('Owner assistant: the audit trail records the real actor (every member is admin, with their own phone) and the cards say customers may be quoted', async (t) => {
  const db = await businessDb(t);
  const FOUNDER = '919000000001', MEMBER = '919000000002';
  await db.prepare("INSERT INTO team_members (id, slug, name, role, id_code, bio, whatsapp, is_active, whatsapp_verified_at) VALUES ('f', 'founder', 'Roshan', 'Founder', 'LF-001', 'Bio', ?, 1, '2026-10-01T00:00:00.000Z'), ('m', 'member', 'Asha', 'Designer', 'LF-002', 'Bio', ?, 1, '2026-10-01T00:00:00.000Z')")
    .bind(FOUNDER, MEMBER).run();
  let now = OPEN;
  clock.now = () => now;
  const sb = fakeSupabase(() => now);
  const fx = installFakes(sb);
  t.after(() => fx.restore());
  // production shape: no OWNER_WHATSAPP / TEAM_WHATSAPP; the staff are the verified members of Admin → Team
  const env: Env = {
    DB: db, WA_ACCESS_TOKEN: 'token', WA_APP_SECRET: SECRET, WA_VERIFY_TOKEN: 'verify-me', WA_PHONE_NUMBER_ID: 'PNID',
    OWNER_WHATSAPP: '', TEAM_WHATSAPP: '', SUPABASE_URL: 'https://sb.test', SUPABASE_SECRET_KEY: 'sb-key',
    GROQ_API_KEY: 'groq-key', GEMINI_API_KEY: 'gemini-key', SITE_URL: 'https://legitforge.pages.dev', TRAINING_DAYS: '0',
  };
  const say = async (who: string, body: string) => {
    now += 1000;
    fx.sent.length = 0;
    await handleTeam(env, {
      wamid: `wamid.${Math.random().toString(36).slice(2)}`, wa_id: who, team: who, dir: 'in', body, reply_id: null, ctx_id: null,
      profile: null, question_id: null, knowledge_id: null, handled_at: null, at: new Date(now).toISOString(),
    } as Msg, now);
    return fx.sent.at(-1)?.body ?? '';
  };
  const audit = async (type: string) => db.prepare('SELECT actor_identity, actor_role FROM audit_events WHERE action_type = ? ORDER BY id DESC LIMIT 1').bind(type).first<{ actor_identity: string; actor_role: string }>();
  /** Propose, confirm, and return the proposal card. */
  const change = async (who: string, request: string, done: RegExp) => {
    const card = await say(who, request);
    assert.match(await say(who, 'Confirm'), done);
    return card;
  };

  // a non-founder member publishes: recorded as admin, with their own number
  const memberCard = await change(MEMBER, 'Publish package seo', /Package Published/);
  assert.match(memberCard, /once published, customers may be quoted ₹12,000 – ₹25,000/i, 'the card names the range that goes live');
  assert.deepEqual(await audit('package_published'), { actor_identity: MEMBER, actor_role: 'admin' });
  await change(MEMBER, 'Unpublish package seo', /Package Unpublished/);
  assert.deepEqual(await audit('package_unpublished'), { actor_identity: MEMBER, actor_role: 'admin' });
  await change(MEMBER, 'Set static website price range to 18000-28000', /Pricing Approved/);
  assert.deepEqual(await audit('package_pricing_updated'), { actor_identity: MEMBER, actor_role: 'admin' });
  await change(MEMBER, 'Set working hours to Monday - Saturday 9:00 AM - 6:00 PM IST', /Working Hours Updated/);
  assert.deepEqual(await audit('working_hours_updated'), { actor_identity: MEMBER, actor_role: 'admin' });

  // LF-001 is just another member: recorded as admin too
  const priceCard = await say(FOUNDER, 'Set animated website price range to 30000-50000');
  assert.match(priceCard, /once published, customers may be quoted this range/i);
  assert.match(await say(FOUNDER, 'Confirm'), /Pricing Approved/);
  assert.deepEqual(await audit('package_pricing_updated'), { actor_identity: FOUNDER, actor_role: 'admin' });
  await change(FOUNDER, 'Publish package seo', /Package Published/);
  assert.deepEqual(await audit('package_published'), { actor_identity: FOUNDER, actor_role: 'admin' });
  await change(FOUNDER, 'Unpublish package seo', /Package Unpublished/);
  assert.deepEqual(await audit('package_unpublished'), { actor_identity: FOUNDER, actor_role: 'admin' });
  await change(FOUNDER, 'Update company description to Premier AI Business Software', /Company Description Updated/);
  assert.deepEqual(await audit('company_description_updated'), { actor_identity: FOUNDER, actor_role: 'admin' });
});

test('Owner assistant: "pending meetings" and "summarize the ... project" read the real D1 rows, not the empty fallback', async (t) => {
  const db = await businessDb(t);
  const FOUNDER = '919000000001', CLIENT = '919847000777';
  await db.prepare("INSERT INTO team_members (id, slug, name, role, id_code, bio, whatsapp, is_active, whatsapp_verified_at) VALUES ('f', 'founder', 'Roshan', 'Founder', 'LF-001', 'Bio', ?, 1, '2026-10-01T00:00:00.000Z')").bind(FOUNDER).run();
  let now = OPEN;
  clock.now = () => now;
  const sb = fakeSupabase(() => now);
  const fx = installFakes(sb);
  t.after(() => fx.restore());
  // production shape: no OWNER_WHATSAPP / TEAM_WHATSAPP; the staff are the verified members of Admin → Team
  const env: Env = {
    DB: db, WA_ACCESS_TOKEN: 'token', WA_APP_SECRET: SECRET, WA_VERIFY_TOKEN: 'verify-me', WA_PHONE_NUMBER_ID: 'PNID',
    OWNER_WHATSAPP: '', TEAM_WHATSAPP: '', SUPABASE_URL: 'https://sb.test', SUPABASE_SECRET_KEY: 'sb-key',
    GROQ_API_KEY: 'groq-key', GEMINI_API_KEY: 'gemini-key', SITE_URL: 'https://legitforge.pages.dev', TRAINING_DAYS: '0',
  };
  const say = async (body: string) => {
    now += 1000;
    fx.sent.length = 0;
    await handleTeam(env, {
      wamid: `wamid.${Math.random().toString(36).slice(2)}`, wa_id: FOUNDER, team: FOUNDER, dir: 'in', body, reply_id: null, ctx_id: null,
      profile: null, question_id: null, knowledge_id: null, handled_at: null, at: new Date(now).toISOString(),
    } as Msg, now);
    return fx.sent.at(-1)?.body ?? '';
  };

  assert.match(await say('What are our pending meetings?'), /No pending meetings/, 'nothing booked yet');

  // real customer + project + requirements, and real reservations made by the coordinator
  const customer = await getOrCreateCustomer(db, CLIENT, 'Manoj Nair');
  const project = await createCustomerProject(db, customer.id, 'website', 'Travel Agency Website');
  await saveProjectRequirement(db, project.id, 'pages', '5 static pages with basic SEO', 'confirmed');
  await saveProjectRequirement(db, project.id, 'booking_engine', 'online hotel booking', 'requested');
  const booking = { customerId: customer.id, customerPhone: CLIENT, customerName: 'Manoj Nair', projectId: project.id, projectTitle: project.title };
  const later = await createMeetingRequest(env, { ...booking, format: 'phone_call', startAtMs: Date.parse('2026-10-26T06:30:00Z') }, now);   // Mon 26 Oct, 12:00 pm IST
  const urgent = await createUrgentMeetingCallback(env, booking, now);                                                                      // 15 minutes from now: sorts first
  const cancelled = await createMeetingRequest(env, { ...booking, format: 'phone_call', startAtMs: Date.parse('2026-10-27T06:30:00Z') }, now);
  await db.prepare("UPDATE meeting_reservations SET status = 'cancelled' WHERE id = ?").bind(cancelled.reservation.id).run();

  const meetings = await say('What are our pending meetings?');
  assert.match(meetings, /Pending Meetings & Urgent Callbacks/);
  assert.doesNotMatch(meetings, /No pending meetings/);
  assert.match(meetings, new RegExp(`\\*${later.reservation.id}\\*: Manoj Nair \\(${CLIENT}\\) — Status: \\*TEAM_POLLING\\*`), 'id, customer, phone and status');
  assert.match(meetings, new RegExp(`\\*${later.reservation.id}\\*[^\\n]*\\n\\s*Mon,? 26 Oct,? 12:00 pm IST`, 'i'), 'the meeting time, in IST');
  assert.ok(meetings.includes(urgent.reservation.id), 'the urgent callback is listed');
  assert.ok(meetings.indexOf(urgent.reservation.id) < meetings.indexOf(later.reservation.id), 'soonest first');
  assert.ok(!meetings.includes(cancelled.reservation.id), 'a cancelled meeting is not pending');

  const summary = await say('Summarize the travel agency project');
  assert.match(summary, new RegExp(`Project Summary: Travel Agency Website\\* \\(${project.id}\\)`));
  assert.match(summary, /• pages: 5 static pages with basic SEO \(confirmed\)/, 'the stored field_value and state');
  assert.match(summary, /• booking_engine: online hotel booking \(requested\)/);
  assert.doesNotMatch(summary, /Requirements gathering in progress/);
});
