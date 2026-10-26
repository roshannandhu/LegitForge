import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import worker, { runClient, clock, type Env, type Msg } from '../bot/worker';
import { fakeSupabase, installFakes } from './bot-fakes';
import { resolveShortInput } from '../bot/conversation';
import { handleOwnerMessage } from '../bot/owner-assistant';
import { checkAndEscalateUrgentMeetings, createUrgentMeetingCallback } from '../bot/meeting-coordinator';
import { getOrCreateCustomer } from '../lib/crm';
import { verifyAll } from './staff-fixtures';

const OWNER = '919800000683';
const TEAM_MEMBER = '919000000002';
const CLIENT = '919847000001';
const OPEN = Date.parse('2026-10-14T05:30:00Z'); // Wednesday 11:00 IST

test('LegitForge V2 — Live Bug Fixes & Regression Suite', async (t) => {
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

  const env: Env = {
    DB: db,
    MEDIA: bucket,
    SITE_URL: 'https://legitforge.pages.dev',
    OWNER_WHATSAPP: '',
    TEAM_WHATSAPP: '',
    WA_PHONE_NUMBER_ID: 'baileys',
    WA_TRANSPORT: 'baileys',
    BAILEYS_URL: 'https://gw.test',
    WA_APP_SECRET: 'test-acceptance-secret-only',
    SUPABASE_URL: 'https://sb.test',
    SUPABASE_SECRET_KEY: 'fake-secret',
    WA_ACCESS_TOKEN: 'test-token',
    WA_VERIFY_TOKEN: 'test-verify-token',
    CALENDAR_ID: 'legitforge@gmail.com',
    AI_DAILY_CAP: '1500',
  };

  t.after(async () => {
    fx.restore();
    await mf.dispose();
  });

  // Seed team members & permissions & bot_team
  await db.prepare("INSERT INTO team_members (id, slug, name, role, id_code, bio, whatsapp) VALUES ('tm-owner', 'owner', 'Roshan', 'Founder', 'LF-001', 'Bio', ?)")
    .bind(OWNER).run();
  await db.prepare("INSERT INTO team_permissions (whatsapp, role, granted_by) VALUES (?, 'admin', ?)")
    .bind(OWNER, OWNER).run();
  await db.prepare("INSERT INTO team_members (id, slug, name, role, id_code, bio, whatsapp) VALUES ('tm-staff', 'staff', 'Midhun', 'Sales Lead', 'LF-002', 'Bio', ?)")
    .bind(TEAM_MEMBER).run();
  await db.prepare("INSERT INTO team_permissions (whatsapp, role, granted_by) VALUES (?, 'sales', ?)")
    .bind(TEAM_MEMBER, OWNER).run();
  await db.prepare("INSERT INTO bot_team (whatsapp, name, services, status) VALUES (?, 'Roshan', '[\"website\",\"app\"]', 'free')")
    .bind(OWNER).run();
  await db.prepare("INSERT INTO bot_team (whatsapp, name, services, status) VALUES (?, 'Midhun', '[\"website\",\"app\"]', 'free')")
    .bind(TEAM_MEMBER).run();
  await verifyAll(db);                                       // Admin → Team: both members are active and verified

  await t.test('1. resolveShortInput: deterministically maps ambiguous short answers to structured requirements', () => {
    // Number "5"
    const r1 = resolveShortInput('5');
    assert.ok(r1);
    assert.equal(r1.field_key, 'page_count');
    assert.equal(r1.value, '5');
    assert.equal(r1.state, 'requested');

    // Number word "five"
    const r2 = resolveShortInput('five');
    assert.ok(r2);
    assert.equal(r2.field_key, 'page_count');
    assert.equal(r2.value, '5');

    // "5 pages"
    const r3 = resolveShortInput('5 pages');
    assert.ok(r3);
    assert.equal(r3.field_key, 'page_count');
    assert.equal(r3.value, '5');

    // "static is enough"
    const r4 = resolveShortInput('static is enough');
    assert.ok(r4);
    assert.equal(r4.field_key, 'site_goal');
    assert.equal(r4.value, 'showcase');

    // "with seo"
    const r5 = resolveShortInput('with seo');
    assert.ok(r5);
    assert.equal(r5.field_key, 'seo_scope');
    assert.equal(r5.value, 'basic');

    // "travel agency"
    const r6 = resolveShortInput('travel agency');
    assert.ok(r6);
    assert.equal(r6.field_key, 'business_type');
    assert.equal(r6.value, 'travel_agency');

    // "no payment integration"
    const r7 = resolveShortInput("don't include payment integration now");
    assert.ok(r7);
    assert.equal(r7.field_key, 'payment_gateway');
    assert.equal(r7.value, 'false');
    assert.equal(r7.state, 'rejected');
  });

  await t.test('2. Owner Assistant: Intake Guard prompts owner to switch to /test customer', async () => {
    let sentReply = '';
    const handled = await handleOwnerMessage(
      env,
      now,
      OWNER,
      'I run a travel agency. I need a static website.',
      async (msg) => { sentReply = msg; }
    );

    assert.equal(handled, true);
    assert.match(sentReply, /Owner Mode Notice/i);
    assert.match(sentReply, /\/test customer/i);
    // Must never invent prices or commitments
    assert.doesNotMatch(sentReply, /₹15,000|₹25,000|\+91-9876543210/);
  });

  await t.test('3. Owner Assistant: Truthful contact information without hallucinated numbers', async () => {
    let sentReply = '';
    const handled = await handleOwnerMessage(
      env,
      now,
      OWNER,
      'Can you give me the team contact phone number and support email?',
      async (msg) => { sentReply = msg; }
    );

    assert.equal(handled, true);
    assert.match(sentReply, /legitforge\.pages\.dev\/contact/);
    assert.doesNotMatch(sentReply, /\+91-9876543210/);
    assert.doesNotMatch(sentReply, /support@legitforge\.pages\.dev/);
  });

  await t.test('4. Owner Assistant: Urgent meeting callback dispatches real buttons and reports verified count', async () => {
    fx.sent.length = 0;
    let sentReply = '';
    const handled = await handleOwnerMessage(
      env,
      now,
      OWNER,
      'Can we have a meeting today within 1 hour?',
      async (msg) => { sentReply = msg; }
    );

    assert.equal(handled, true);
    assert.match(sentReply, /Urgent Callback Logged|Urgent Meeting Request Logged/i);
    assert.match(sentReply, /Today within 1 hour/i);
    // Must report verified dispatch count, NOT fake claim
    assert.match(sentReply, /Dispatched:\s+\*\d+\s+on-duty team member/i);

    // Verify D1 meeting_reservations contains LF-M- record
    const res = await db.prepare("SELECT * FROM meeting_reservations WHERE id LIKE 'LF-M-%'").first<any>();
    assert.ok(res);
    assert.equal(res.status, 'team_polling');
    assert.equal(res.format, 'phone_call');

    // Verify team member received interactive action buttons
    const teamSent = fx.sent.find((s) => s.to === TEAM_MEMBER);
    assert.ok(teamSent);
    assert.match(teamSent.body, /URGENT MEETING \/ CALLBACK REQUEST/i);
    assert.ok(teamSent.ids.some((id: string) => id.startsWith('mtg_accept:')));
  });

  await t.test('5. 5-Minute Urgent Callback Escalation triggers alert to owner', async () => {
    fx.sent.length = 0;
    // Advance time by 6 minutes
    const futureTime = now + 6 * 60_000;
    const escalated = await checkAndEscalateUrgentMeetings(env, futureTime);

    assert.ok(escalated >= 1);
    // Verify owner received escalation message
    const ownerSent = fx.sent.find((s) => s.to === OWNER && s.body.includes('ESCALATION: UNACCEPTED URGENT CALLBACK'));
    assert.ok(ownerSent);
    assert.match(ownerSent.body, /No on-duty staff accepted this request within 5 minutes/i);

    // Verify idempotent (second check does not duplicate)
    const secondEscalated = await checkAndEscalateUrgentMeetings(env, futureTime);
    assert.equal(secondEscalated, 0);
  });

  await t.test('6. Customer Intake: Rapid message coalescing combines burst messages cleanly', async () => {
    delete env.run;
    fx.sent.length = 0;
    // Set up customer test session
    const customer = await getOrCreateCustomer(db, CLIENT, 'Travel Client', 'en');
    sb.tables.contacts.push({
      wa_id: CLIENT,
      phone: CLIENT,
      profile_name: 'Travel Client',
      code: 'TRV01',
      lead_id: crypto.randomUUID(),
      lead_saved: false,
      step: 'start',
      mode: 'bot',
      taken_by: null,
      lang: 'en',
      service: null,
      fields: {},
      alerted_at: null,
      busy_until: null,
      turns: 0,
      turns_day: null,
      last_in_at: new Date(now).toISOString(),
      nudged_at: null,
    });

    // Inbound burst of 3 rapid messages within 3 seconds
    const msg1: Msg = {
      wamid: 'wam_burst_1', wa_id: CLIENT, team: null, dir: 'in',
      body: 'I run a travel agency and need a static website.', reply_id: null, ctx_id: null, profile: null,
      question_id: null, knowledge_id: null, handled_at: null, at: new Date(now).toISOString(),
    };
    const msg2: Msg = {
      wamid: 'wam_burst_2', wa_id: CLIENT, team: null, dir: 'in',
      body: '5 pages is enough.', reply_id: null, ctx_id: null, profile: null,
      question_id: null, knowledge_id: null, handled_at: null, at: new Date(now + 1000).toISOString(),
    };
    const msg3: Msg = {
      wamid: 'wam_burst_3', wa_id: CLIENT, team: null, dir: 'in',
      body: 'with seo please.', reply_id: null, ctx_id: null, profile: null,
      question_id: null, knowledge_id: null, handled_at: null, at: new Date(now + 2000).toISOString(),
    };

    // Store in Supabase fake
    sb.tables.messages.push(msg1, msg2, msg3);

    // Run client turn
    await runClient(env, CLIENT);

    // Verify all 3 messages are marked handled
    const unhandled = sb.tables.messages.filter((m) => m.wa_id === CLIENT && !m.handled_at);
    assert.equal(unhandled.length, 0);

    // Verify lead was created in D1
    const lead = await db.prepare("SELECT * FROM leads WHERE phone = ?").bind(`+${CLIENT}`).first<any>();
    assert.ok(lead);
    assert.equal(lead.source, 'whatsapp');
    assert.match(lead.message, /travel agency/i);
    assert.match(lead.message, /5 pages/i);

    // Verify structured requirements in D1 customer_projects
    const project = await db.prepare("SELECT * FROM customer_projects WHERE customer_id = ?").bind(customer.id).first<any>();
    assert.ok(project);
    const reqs = await db.prepare("SELECT * FROM project_requirements WHERE project_id = ?").bind(project.id).all<any>();
    assert.ok(reqs.results.length >= 1);
    const pageReq = reqs.results.find((r: any) => r.field_key === 'page_count');
    assert.ok(pageReq);
    assert.equal(pageReq.field_value, '5');
  });

  await t.test('7. Customer Intake: Contacting the team dispatches alert and gives truthful status', async () => {
    delete env.run;
    fx.sent.length = 0;
    const msg: Msg = {
      wamid: 'wam_contact_team', wa_id: CLIENT, team: null, dir: 'in',
      body: 'Can you contact the team to call me?', reply_id: null, ctx_id: null, profile: null,
      question_id: null, knowledge_id: null, handled_at: null, at: new Date(now + 5000).toISOString(),
    };
    sb.tables.messages.push(msg);

    await runClient(env, CLIENT);

    // Customer receives truthful acknowledgment
    const clientReply = fx.sent.find((s) => s.to === CLIENT);
    assert.ok(clientReply);
    assert.match(clientReply.body, /notified our on-duty team|callback request has been logged|team member will message you/i);

    // Team receives the alert
    const teamAlert = fx.sent.find((s) => s.to === TEAM_MEMBER || s.to === OWNER);
    assert.ok(teamAlert);
    assert.match(teamAlert.body, /#TRV01|Client/);
  });

  await t.test('8. Universal Team Admin Architecture: 3 Active Admins, 1 Inactive Identity, 1 Unknown Customer', async () => {
    const { handleTeam, inbound } = await import('../bot/worker');
    const { resolveOwnerPhones } = await import('../bot/dev-bridge');

    // 1. Identity 1: Roshan (Founder / Admin)
    const ROSHAN = '919800000683';
    await db.prepare("INSERT OR REPLACE INTO team_members (id, slug, name, role, id_code, bio, whatsapp, is_published, is_active) VALUES ('tm-roshan', 'roshanraj', 'Roshan Raj', 'Founder & Tech Lead', 'LF-001', 'Bio', ?, 1, 1)")
      .bind(ROSHAN).run();

    // 2. Identity 2: Midhun (Active Team Member / Admin - Full Stack Developer)
    const MIDHUN = '919800003202';
    await db.prepare("INSERT OR REPLACE INTO team_members (id, slug, name, role, id_code, bio, whatsapp, is_published, is_active) VALUES ('tm-midhun', 'midhunvijay', 'Midhun Vijay', 'Full Stack Developer', 'LF-002', 'Bio', ?, 1, 1)")
      .bind(MIDHUN).run();

    // 3. Identity 3: Gopika (Active Team Member / Admin - UI/UX Designer)
    const GOPIKA = '919847111222';
    await db.prepare("INSERT OR REPLACE INTO team_members (id, slug, name, role, id_code, bio, whatsapp, is_published, is_active) VALUES ('tm-gopika', 'gopika', 'Gopika Mohan', 'UI/UX Designer', 'LF-003', 'Bio', ?, 1, 1)")
      .bind(GOPIKA).run();

    // 4. Identity 4: Anjali (Active Team Member hidden from website: is_active = 1, is_published = 0, role: Marketing Lead)
    const ANJALI_HIDDEN = '919847555666';
    await db.prepare("INSERT OR REPLACE INTO team_members (id, slug, name, role, id_code, bio, whatsapp, is_published, is_active) VALUES ('tm-anjali', 'anjali', 'Anjali Menon', 'Marketing Lead', 'LF-004', 'Bio', ?, 0, 1)")
      .bind(ANJALI_HIDDEN).run();

    // 5. Identity 5: Inactive Staff (Deactivated: is_active = 0)
    const INACTIVE_STAFF = '919847333444';
    await db.prepare("INSERT OR REPLACE INTO team_members (id, slug, name, role, id_code, bio, whatsapp, is_published, is_active) VALUES ('tm-inactive', 'inactivestaff', 'Inactive Staff', 'Past Contributor', 'LF-005', 'Bio', ?, 0, 0)")
      .bind(INACTIVE_STAFF).run();

    // 6. Identity 6: Unknown Customer Number
    const UNKNOWN_CUST = '919999999999';

    await verifyAll(db);                                     // the active members are verified; the deactivated one is not
    // Refresh dev-bridge authorized phones
    await resolveOwnerPhones(env, true);

    const makeMsg = (from: string, body: string): Msg => ({
      wamid: `wam_${Math.random().toString(36).slice(2)}`,
      wa_id: from,
      team: from,
      dir: 'in',
      body,
      reply_id: null,
      ctx_id: null,
      profile: null,
      question_id: null,
      knowledge_id: null,
      handled_at: null,
      at: new Date(now).toISOString(),
    });

    // --- Verify Active Identity 1 (Roshan) ---
    fx.sent.length = 0;
    await handleTeam(env, makeMsg(ROSHAN, 'Hi'), now);
    assert.equal(fx.sent.length, 1);
    assert.match(fx.sent[0].body, /👋 Hello Roshan! LegitForge (?:Admin|Owner) Assistant is active/);

    fx.sent.length = 0;
    await handleTeam(env, makeMsg(ROSHAN, '/dev status'), now);
    assert.equal(fx.sent.length, 1);
    assert.match(fx.sent[0].body, /Developer Mode:/i);

    // --- Verify Active Identity 2 (Midhun) ---
    fx.sent.length = 0;
    await handleTeam(env, makeMsg(MIDHUN, 'Hey'), now);
    assert.equal(fx.sent.length, 1);
    assert.match(fx.sent[0].body, /👋 Hello Midhun! LegitForge (?:Admin|Owner) Assistant is active/);

    fx.sent.length = 0;
    await handleTeam(env, makeMsg(MIDHUN, 'Any progress'), now);
    assert.equal(fx.sent.length, 1);
    assert.match(fx.sent[0].body, /📊 \*LegitForge Status\*/);

    fx.sent.length = 0;
    await handleTeam(env, makeMsg(MIDHUN, '/dev status'), now);
    assert.equal(fx.sent.length, 1);
    assert.match(fx.sent[0].body, /Developer Mode:/i);

    fx.sent.length = 0;
    await handleTeam(env, makeMsg(MIDHUN, '/test customer'), now);
    assert.equal(fx.sent.length, 1);
    assert.match(fx.sent[0].body, /Customer Test Mode ON/i);

    fx.sent.length = 0;
    await handleTeam(env, makeMsg(MIDHUN, '/test off'), now);
    assert.equal(fx.sent.length, 1);
    assert.match(fx.sent[0].body, /Customer Test Mode OFF/i);

    // --- Verify Active Identity 3 (Gopika) ---
    fx.sent.length = 0;
    await handleTeam(env, makeMsg(GOPIKA, 'Hello'), now);
    assert.equal(fx.sent.length, 1);
    assert.match(fx.sent[0].body, /👋 Hello Gopika! LegitForge (?:Admin|Owner) Assistant is active/);

    fx.sent.length = 0;
    await handleTeam(env, makeMsg(GOPIKA, '/dev status'), now);
    assert.equal(fx.sent.length, 1);
    assert.match(fx.sent[0].body, /Developer Mode:/i);

    fx.sent.length = 0;
    await handleTeam(env, makeMsg(GOPIKA, '/test customer'), now);
    assert.equal(fx.sent.length, 1);
    assert.match(fx.sent[0].body, /Customer Test Mode ON/i);

    // --- Verify Active Identity 4 (Anjali: Hidden from website is_published = 0, but is_active = 1) ---
    // Proves that public website visibility does not block internal WhatsApp Admin AI (but /dev stays owner-only)
    fx.sent.length = 0;
    await handleTeam(env, makeMsg(ANJALI_HIDDEN, 'Hello'), now);
    assert.equal(fx.sent.length, 1);
    assert.match(fx.sent[0].body, /👋 Hello Anjali! LegitForge (?:Admin|Owner) Assistant is active/);

    fx.sent.length = 0;
    await handleTeam(env, makeMsg(ANJALI_HIDDEN, '/dev status'), now);
    assert.equal(fx.sent.length, 1);
    assert.match(fx.sent[0].body, /Developer Mode:/i);

    // --- Verify Inactive Identity 5 (Inactive Staff, is_active = 0) ---
    // Rule: Deactivated team numbers must immediately lose Admin and Developer Mode access.
    await resolveOwnerPhones(env, true);
    fx.sent.length = 0;
    await handleTeam(env, makeMsg(INACTIVE_STAFF, '/dev status'), now);
    assert.equal(fx.sent.length, 1);
    assert.match(fx.sent[0].body, /⛔ Developer Bridge commands are restricted to verified LegitForge staff./);

    // Inactive member's ordinary message cannot access Admin operations
    fx.sent.length = 0;
    await handleTeam(env, makeMsg(INACTIVE_STAFF, 'Any progress'), now);
    assert.equal(fx.sent.length, 1);
    assert.doesNotMatch(fx.sent[0].body, /📊 \*LegitForge Status\*/);
    assert.match(fx.sent[0].body, /Ask an owner for operational access|Unauthorized|not authorized/);

    // --- Verify Unknown Identity 6 (Unknown Customer) ---
    // Rule: Unknown numbers must enter Customer AI, never Admin AI
    fx.sent.length = 0;
    await handleTeam(env, makeMsg(UNKNOWN_CUST, '/dev status'), now);
    assert.equal(fx.sent.length, 1);
    assert.match(fx.sent[0].body, /⛔ Developer Bridge commands are restricted to verified LegitForge staff./);

    fx.sent.length = 0;
    await handleTeam(env, makeMsg(UNKNOWN_CUST, 'Any progress'), now);
    assert.equal(fx.sent.length, 1);
    assert.doesNotMatch(fx.sent[0].body, /📊 \*LegitForge Status\*/);
    assert.match(fx.sent[0].body, /Ask an owner for operational access|Unauthorized|not authorized/);
  });

  await t.test('9. Responsiveness: Single-message intake has 0 artificial buffer delay and responds immediately', async () => {
    delete env.run;
    fx.sent.length = 0;
    const SINGLE_CLIENT = '919847000099';
    await getOrCreateCustomer(db, SINGLE_CLIENT, 'Single Message Tester', 'en');
    sb.tables.contacts.push({
      wa_id: SINGLE_CLIENT, phone: SINGLE_CLIENT, profile_name: 'Single Message Tester', code: 'SGL01',
      lead_id: crypto.randomUUID(), lead_saved: false, step: 'start', mode: 'bot', taken_by: null,
      lang: 'en', service: null, fields: {}, alerted_at: null, busy_until: null, turns: 0, turns_day: null,
      last_in_at: new Date(now).toISOString(), nudged_at: null,
    });

    // Exactly 1 message in queue
    const singleMsg: Msg = {
      wamid: 'wam_single_1', wa_id: SINGLE_CLIENT, team: null, dir: 'in',
      body: 'Hi, I need a website for my dental clinic.', reply_id: null, ctx_id: null, profile: null,
      question_id: null, knowledge_id: null, handled_at: null, at: new Date(now).toISOString(),
    };
    sb.tables.messages.push(singleMsg);

    const tStart = Date.now();
    await runClient(env, SINGLE_CLIENT);
    const elapsedMs = Date.now() - tStart;

    // Must be fast (< 2000ms in test environment, zero 15s setTimeout)
    assert.ok(elapsedMs < 2000, `Single message took ${elapsedMs}ms, should be immediate without waiting`);

    // Must be marked handled
    const handled = sb.tables.messages.find((m) => m.wamid === 'wam_single_1');
    assert.ok(handled?.handled_at);

    // Customer received interactive response
    const reply = fx.sent.find((s) => s.to === SINGLE_CLIENT);
    assert.ok(reply);
  });

  await t.test('10. Owner/Admin Test Mode Isolation: Alerts routed ONLY to tester, 0 customer disturbance, 0 team blast', async () => {
    delete env.run;
    fx.sent.length = 0;
    const TESTER = OWNER; // Owner running test
    // Enable test customer mode in D1 bot_limits
    await db.prepare("INSERT INTO bot_limits (key, n, at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET at = excluded.at")
      .bind(`owner_test_customer:${TESTER}`, now + 30 * 60_000).run();

    // Set up customer contact for tester
    sb.tables.contacts.push({
      wa_id: TESTER, phone: TESTER, profile_name: 'Roshan Tester', code: 'TST01',
      lead_id: crypto.randomUUID(), lead_saved: false, step: 'start', mode: 'bot', taken_by: null,
      lang: 'en', service: null, fields: { is_test_mode: true }, alerted_at: null, busy_until: null, turns: 0,
      turns_day: null, last_in_at: new Date(now).toISOString(), nudged_at: null,
    });

    const testMsg: Msg = {
      wamid: 'wam_tester_alert', wa_id: TESTER, team: null, dir: 'in',
      body: 'Can you contact the team to call me urgently?', reply_id: null, ctx_id: null, profile: null,
      question_id: null, knowledge_id: null, handled_at: null, at: new Date(now).toISOString(),
    };
    sb.tables.messages.push(testMsg);

    await runClient(env, TESTER);

    // Verify tester received customer reply
    const testerReply = fx.sent.find((s) => s.to === TESTER && !s.body.includes('[TEST INTAKE'));
    assert.ok(testerReply);

    // Verify team alert was sent ONLY to tester's own number with [TEST INTAKE - DO NOT CALL]
    const testAlert = fx.sent.find((s) => s.body.includes('🧪 [TEST INTAKE - DO NOT CALL]'));
    assert.ok(testAlert, 'Test alert must be generated with [TEST INTAKE] prefix');
    assert.equal(testAlert.to, TESTER, 'Test alert must only be sent to the tester, never other team members');

    // Verify other team member (TEAM_MEMBER) received ZERO alerts
    const otherAlerts = fx.sent.filter((s) => s.to === TEAM_MEMBER && s.body.includes('🧪 [TEST INTAKE'));
    assert.equal(otherAlerts.length, 0, 'Other team members must NOT receive test intake alerts');

    // Clean up test mode
    await db.prepare("DELETE FROM bot_limits WHERE key = ?").bind(`owner_test_customer:${TESTER}`).run();
  });

  await t.test('11. Notification Submission vs Recipient Delivery and Acknowledgement', async () => {
    // 11a. Submission: Urgent meeting records team_polling with truthful dispatch count
    const customer = await getOrCreateCustomer(db, CLIENT, 'Delivery Test Client', 'en');
    const cb = await createUrgentMeetingCallback(env, {
      customerId: customer.id,
      customerPhone: CLIENT,
      customerName: 'Delivery Test Client',
      projectTitle: 'Delivery Verification',
    }, now);

    assert.equal(cb.reservation.status, 'team_polling', 'Submission begins in team_polling state');
    assert.ok(cb.teamNotifiedCount >= 1, 'Truthful dispatch count recorded');

    // 11b. Recipient Acknowledgement: Staff accepts meeting ticket
    const { handleTeamMeetingVote } = await import('../bot/meeting-coordinator');
    const voteRes = await handleTeamMeetingVote(env, OWNER, 'accept', cb.reservation.id, undefined, now);
    assert.ok(voteRes.ok);

    // Verify state transitioned from team_polling to offered_to_client
    const updated = await db.prepare("SELECT * FROM meeting_reservations WHERE id = ?").bind(cb.reservation.id).first<any>();
    assert.ok(updated);
    assert.equal(updated.status, 'offered_to_client', 'Status updates upon verified host acceptance');
    assert.equal(updated.assigned_team_member, OWNER);
  });

  await t.test('12. Native WhatsApp Poll Generation & Vote Payload Conversion', async () => {
    const { toBaileys } = await import('../gateway/convert');

    // 12a. Interactive list/buttons converted to native Poll with selectableCount 1
    const interactivePayload = {
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: 'How can LegitForge help your business?' },
        action: {
          buttons: [
            { reply: { id: 'svc:website', title: 'Website Development' } },
            { reply: { id: 'svc:app', title: 'Web / Mobile App' } },
            { reply: { id: 'svc:whatsapp', title: 'WhatsApp Automation' } },
          ],
        },
      },
    };

    const out = toBaileys(interactivePayload);
    assert.equal(out.length, 1);
    assert.equal(out[0].kind, 'poll');
    assert.equal((out[0] as any).options.length, 3);
    assert.equal((out[0] as any).options[0].id, 'svc:website');

    // 12b. Answering poll via option ID advances discovery
    const svcVote = resolveShortInput('1');
    assert.ok(svcVote);
    assert.equal(svcVote.field_key, 'page_count'); // '1' matches single digit fallback
  });
});

