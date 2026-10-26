import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { handleTeam, clock, type Env, type Msg } from '../bot/worker';
import { fakeSupabase, installFakes } from './bot-fakes';
import { seedStaff } from './staff-fixtures';

const SECRET = 'test-app-secret-only';
const OWNER = '919800000683';
const TEAM_MEMBER = '919000000002';
const OPEN = Date.parse('2026-10-14T05:30:00Z');

test('Admin / Team Chat Routing & HELP anti-spam regression tests', async (t) => {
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
    SUPABASE_URL: 'https://sb.test',
    SUPABASE_SECRET_KEY: 'sb-key',
    GROQ_API_KEY: 'groq-key',
    GEMINI_API_KEY: 'gemini-key',
    SITE_URL: 'https://legitforge.pages.dev',
    MEDIA: bucket,
  };

  // Two verified, active Admin → Team members: the same access (a role row narrows nothing)
  await seedStaff(db, [{ phone: OWNER, name: 'Roshan Raj M', code: 'LF-001' }, { phone: TEAM_MEMBER, name: 'Sales Bob', code: 'LF-002' }]);
  await db.prepare("INSERT INTO team_permissions (whatsapp, role, granted_by) VALUES (?, 'viewer', ?)").bind(TEAM_MEMBER, OWNER).run();

  // Helper to clear sent messages buffer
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

  await t.test('1. Explicit "help" and "/help" display full admin HELP guide', async () => {
    clearSent();
    await handleTeam(env, makeMsg(OWNER, 'help'), now);

    assert.equal(fx.sent.length, 1);
    assert.match(lastSent().body, /Reply \(swipe right\) to a question or lead message/);
    assert.match(lastSent().body, /#CODE quote/);

    clearSent();
    await handleTeam(env, makeMsg(OWNER, '/help'), now);

    assert.equal(fx.sent.length, 1);
    assert.match(lastSent().body, /Reply \(swipe right\) to a question or lead message/);
  });

  await t.test('2. Ordinary greetings ("Hi", "Hello", "hey") return brief status, NOT full HELP', async () => {
    // Non-owner team member receives generic team admin greeting
    for (const greeting of ['Hi', 'Hello', 'hey', 'good morning', 'vanakkam']) {
      clearSent();
      await handleTeam(env, makeMsg(TEAM_MEMBER, greeting), now);

      assert.equal(fx.sent.length, 1, `Greeting "${greeting}" should receive exactly 1 reply`);
      assert.match(lastSent().body, /👋 Hello .*! LegitForge Admin Assistant is active|👋 LegitForge Admin active/);
      assert.doesNotMatch(lastSent().body, /Reply \(swipe right\) to a question/, 'Must not blast full HELP manual');
    }

    // Owner receives personalized executive assistant welcome
    clearSent();
    await handleTeam(env, makeMsg(OWNER, 'Hii'), now);
    assert.equal(fx.sent.length, 1);
    assert.match(lastSent().body, /Hello Roshan! LegitForge Admin Assistant is active/, 'greeted by name; no owner-only content');
  });

  await t.test('3. Ordinary acknowledgments ("ok", "noted", "👍") are completely SILENT', async () => {
    for (const ack of ['ok', 'okay', 'noted', 'cool', 'fine', 'thanks', '👍', 'done']) {
      clearSent();
      await handleTeam(env, makeMsg(OWNER, ack), now);

      assert.equal(fx.sent.length, 0, `Acknowledgment "${ack}" must be completely silent`);
    }
  });

  await t.test('4. Voice notes without linked customer return brief audio guidance, NOT full HELP', async () => {
    clearSent();
    await handleTeam(env, makeMsg(OWNER, null, { reply_id: 'media:voice:voice_id_123' }), now);

    assert.equal(fx.sent.length, 1);
    assert.match(lastSent().body, /🎙️ Voice note received/);
    assert.doesNotMatch(lastSent().body, /Reply \(swipe right\) to a question/, 'Must not blast full HELP manual');
  });

  await t.test('5. A number with only a role row (no verified Team profile) is not staff; a member with a "viewer" row has the same access as anyone', async () => {
    const NON_ADMIN = '919000000099';
    await db.prepare("INSERT OR REPLACE INTO team_permissions (whatsapp, role, granted_by) VALUES (?, 'viewer', ?)").bind(NON_ADMIN, OWNER).run();
    delete env.run;
    clearSent();
    await handleTeam(env, makeMsg(NON_ADMIN, 'help'), now);
    assert.equal(fx.sent.length, 1);
    assert.match(lastSent().body, /This number is not authorized for team operations/, 'a role row alone grants nothing');
    assert.doesNotMatch(lastSent().body, /Reply \(swipe right\) to a question/);

    // TEAM_MEMBER has a viewer row, yet is a full admin: help and the assistant both work
    delete env.run;
    clearSent();
    await handleTeam(env, makeMsg(TEAM_MEMBER, 'help'), now + 2000);
    assert.equal(fx.sent.length, 1, 'Explicit help is always available');
    assert.match(lastSent().body, /Reply \(swipe right\) to a question/);
    clearSent();
    await handleTeam(env, makeMsg(TEAM_MEMBER, 'What are our services?'), now + 3000);
    assert.equal(fx.sent.length, 1);
    assert.doesNotMatch(lastSent().body, /not authorized|No client linked/);
  });

  await t.test('6. Authorized /dev commands lifecycle: status, on, analyze, off, and locked fix', async () => {
    clearSent();
    await handleTeam(env, makeMsg(OWNER, '/dev status'), now);
    assert.equal(fx.sent.length, 1);
    assert.match(lastSent().body, /Developer Mode: OFF/);

    clearSent();
    await handleTeam(env, makeMsg(OWNER, '/dev on'), now);
    assert.equal(fx.sent.length, 1);
    assert.match(lastSent().body, /Developer Mode Activated/);

    clearSent();
    await handleTeam(env, makeMsg(OWNER, '/dev analyze test query'), now);
    assert.equal(fx.sent.length, 1);
    assert.match(lastSent().body, /Task Queued/);

    clearSent();
    await handleTeam(env, makeMsg(OWNER, '/dev fix some bug'), now);
    assert.equal(fx.sent.length, 1);
    assert.match(lastSent().body, /\/dev fix is Disabled/);

    clearSent();
    await handleTeam(env, makeMsg(OWNER, '/dev off'), now);
    assert.equal(fx.sent.length, 1);
    assert.match(lastSent().body, /Developer Mode Deactivated/);
  });

  await t.test('7. Unauthorized /dev command from a non-staff number or an unmapped LID is rejected with ⛔', async () => {
    clearSent();
    await handleTeam(env, makeMsg('918888888888', '/dev status'), now);
    assert.equal(fx.sent.length, 1);
    assert.match(lastSent().body, /⛔ Developer Bridge commands are restricted to verified LegitForge staff\./);

    // An opaque LID with a staff member's digits is NOT authenticated as staff
    clearSent();
    await handleTeam(env, makeMsg(`${OWNER}@lid`, '/dev status'), now);
    assert.equal(fx.sent.length, 1);
    assert.match(lastSent().body, /⛔ Developer Bridge commands are restricted to verified LegitForge staff\./);

    // ...while any verified member may use the safe commands
    clearSent();
    await handleTeam(env, makeMsg(TEAM_MEMBER, '/dev status'), now);
    assert.match(lastSent().body, /Developer Mode: /);
  });

  await t.test('8. Quoted reply (swipe right) to client message relays directly to customer', async () => {
    // Seed client contact & message in Supabase
    sb.tables.contacts.push({
      wa_id: '917777777777', code: 'C7777', phone: '917777777777', profile_name: 'Charlie',
      lead_id: 'lead-1', mode: 'bot', lang: 'en', step: 'done', fields: { name: 'Charlie' },
      created_at: new Date(now).toISOString(), last_in_at: new Date(now).toISOString(),
    });
    sb.tables.messages.push({
      wamid: 'client-msg-1', wa_id: '917777777777', team: null, dir: 'in',
      body: 'Can you build my hotel booking website?', reply_id: null, ctx_id: null,
      profile: 'Charlie', question_id: null, knowledge_id: null, handled_at: new Date(now).toISOString(),
      at: new Date(now).toISOString()
    });

    clearSent();
    await handleTeam(env, makeMsg(OWNER, 'Yes, we can build your hotel website with direct bookings.', { ctx_id: 'client-msg-1' }), now);

    // Verify message was relayed to client (wa_id: 917777777777)
    const clientSent = fx.sent.find((s) => s.to === '917777777777');
    assert.ok(clientSent, 'Client must receive the relayed message');
    assert.match(clientSent.body, /Yes, we can build your hotel website/);
  });

  await t.test('9. #CODE command relays to client; invalid code alerts not found', async () => {
    clearSent();
    await handleTeam(env, makeMsg(OWNER, '#C7777 We have sent your proposal.'), now);

    const clientSent = fx.sent.find((s) => s.to === '917777777777');
    assert.ok(clientSent, 'Client must receive #CODE message');
    assert.match(clientSent.body, /We have sent your proposal/);

    // Invalid code
    clearSent();
    await handleTeam(env, makeMsg(OWNER, '#NONEX Hello'), now);

    assert.equal(fx.sent.length, 1);
    assert.match(lastSent().body, /Client #NONEX was not found/);
  });

  await t.test('10. Team status commands (busy, free, who) update member state', async () => {
    clearSent();
    await handleTeam(env, makeMsg(TEAM_MEMBER, 'busy 1h'), now);

    assert.equal(fx.sent.length, 1);
    assert.match(lastSent().body, /Busy until/);

    clearSent();
    await handleTeam(env, makeMsg(TEAM_MEMBER, 'free'), now);

    assert.equal(fx.sent.length, 1);
    assert.match(lastSent().body, /You are free/);
  });
});
