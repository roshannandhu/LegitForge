import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { businessDb } from './business-db';
import { fakeSupabase, installFakes } from './bot-fakes';
import { seedStaff } from './staff-fixtures';
import worker, { clock, handleTeam, runDeveloperCommand, tick, type Env, type Msg } from '../bot/worker';
import { getTeamMemberRole } from '../bot/team-commands';
import { isDevOwner, isOwner, resolveOwnerPhones } from '../bot/dev-bridge';
import { checkAndEscalateUrgentMeetings, createUrgentMeetingCallback, dispatchTeamMeetingPoll, isAuthorizedMeetingHost, type MeetingReservationRecord } from '../bot/meeting-coordinator';
import { approveMarketingCampaign, createMarketingCampaign } from '../lib/campaigns';
import { getOrCreateCustomer } from '../lib/crm';
import { findStaff, listStaff } from '../lib/staff-verification';
import * as adminDb from '../lib/admin/db';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const SECRET = 'test-app-secret-only';
const MIN = 60_000;
const NOW = Date.parse('2026-10-14T05:30:00Z');          // Wednesday 11:00 IST: open
const FOUNDER = '919000000001', STAFF = '919000000002', NEWBIE = '919000000003', BOT_ONLY = '919000000004', STUDIO = '919000000100', STRANGER = '919000000099', STRANGER2 = '919000000098';
const CLIENT = '919811111111';

/** Production-shaped bot: OWNER_WHATSAPP / TEAM_WHATSAPP empty, the roster is Admin → Team (D1), the studio number is in Admin → Company.
 *  FOUNDER (LF-001), STAFF (LF-002) and NEWBIE (LF-003) are active members; none was ever "verified": the Team row is the whole rule. */
async function setup(t: TestContext) {
  const db = await businessDb(t);
  let now = NOW;
  clock.now = () => now;
  const sb = fakeSupabase(() => now), fx = installFakes(sb);
  t.after(() => fx.restore());
  const member = (phone: string, code: string, name: string) => seedStaff(db, [{ phone, code, name, verified: false }]);
  await member(FOUNDER, 'LF-001', 'Roshan Raj M');
  await member(STAFF, 'LF-002', 'Asha Nair');
  await member(NEWBIE, 'LF-003', 'Newbie Das');
  await db.prepare('INSERT INTO company (id, data) VALUES (1, ?)').bind(JSON.stringify({ whatsapp: `+${STUDIO.slice(0, 2)} ${STUDIO.slice(2, 7)} ${STUDIO.slice(7)}` })).run();   // "+91 90000 00100": digits only after reading
  const seat = (phone: string, name: string) => db.prepare("INSERT INTO bot_team (whatsapp, name, services) VALUES (?, ?, '[\"website\"]')").bind(phone, name).run();
  for (const [phone, name] of [[FOUNDER, 'Founder'], [STAFF, 'Staff'], [NEWBIE, 'Newbie'], [BOT_ONLY, 'Typed in alerts only']]) await seat(phone, name);
  const env: Env = {
    DB: db, WA_ACCESS_TOKEN: 'token', WA_APP_SECRET: SECRET, WA_VERIFY_TOKEN: 'verify', WA_PHONE_NUMBER_ID: 'PNID',
    OWNER_WHATSAPP: '', TEAM_WHATSAPP: '', SUPABASE_URL: 'https://sb.test', SUPABASE_SECRET_KEY: 'sb-key',
    GROQ_API_KEY: 'groq-key', GEMINI_API_KEY: 'gemini-key', SITE_URL: 'https://legitforge.pages.dev', TRAINING_DAYS: '0',
  };
  let n = 0;
  const hex = async (raw: string) => {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(raw)))].map((b) => b.toString(16).padStart(2, '0')).join('');
  };
  const run = async (req: Request) => {
    const waits: Promise<unknown>[] = [];
    const res = await worker.fetch(req, env, { waitUntil: (p: Promise<unknown>) => { waits.push(p); } });
    await Promise.all(waits);
    return res;
  };
  const post = async (messages: Row[]) => {
    const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: 'WABA', changes: [{ field: 'messages', value: {
      messaging_product: 'whatsapp', metadata: { display_phone_number: '15551936315', phone_number_id: 'PNID' },
      contacts: messages.map((m) => ({ wa_id: m.from, profile: { name: 'Ravi' } })), messages } }] }] });
    return run(new Request('https://bot.test/webhook', { method: 'POST', headers: { 'x-hub-signature-256': `sha256=${await hex(body)}` }, body }));
  };
  const text = (from: string, body: string) => ({ from, id: `wamid.in.${++n}`, timestamp: String(Math.floor(now / 1000)), type: 'text', text: { body } });
  const tap = (from: string, id: string, kind: 'list_reply' | 'button_reply' = 'list_reply') =>
    ({ from, id: `wamid.in.${++n}`, timestamp: String(Math.floor(now / 1000)), type: 'interactive', interactive: { type: kind, [kind]: { id, title: 'x' } } });
  /** What `from` is sent back after writing `body` to the bot's webhook. */
  const said = async (from: string, body: string) => { fx.sent.length = 0; await post([text(from, body)]); return fx.sent.filter((s) => s.to === from).map((s) => s.body); };
  /** What a staff member gets from the team handler (the webhook routes a verified member there). */
  const say = async (who: string, body: string) => {
    now += 1000;
    fx.sent.length = 0;
    await handleTeam(env, { wamid: `wamid.${Math.random().toString(36).slice(2)}`, wa_id: who, team: who, dir: 'in', body, reply_id: null, ctx_id: null,
      profile: null, question_id: null, knowledge_id: null, handled_at: null, at: new Date(now).toISOString() } as Msg, now);
    return fx.sent.at(-1)?.body ?? '';
  };
  const brief = async (who: string) => {
    await post([text(who, 'Hi')]); await post([tap(who, 'svc:website')]); await post([tap(who, 'lang:en')]);
    for (const a of ['Ravi Kumar', 'Ravi Bakery, cakes in Feroke', 'A website where people can order cakes', 'About 4 pages, no domain yet', 'I like ravibakes.example']) await post([text(who, a)]);
    await post([tap(who, 'tl:0', 'button_reply')]);
  };
  const fresh = () => { delete env.run; };
  return { db, env, sb, fx, post, text, said, say, brief, fresh, now: () => now, set: (ms: number) => { now = ms; } };
}

test('Admin → Team decides: an active member with a number is staff without any code; strangers, alert-only numbers, deactivated and number-less rows are not', async (t) => {
  const s = await setup(t);
  await seedStaff(s.db, [{ phone: '919000000005', code: 'LF-005', active: false }]);
  await s.db.prepare("INSERT INTO team_members (id, slug, name, role, id_code, bio, is_active) VALUES ('tm-nonumber', 'nonumber', 'No Number', 'Team', 'LF-006', 'Bio', 1)").run();
  assert.deepEqual((await listStaff(s.db)).map((x) => x.phone), [FOUNDER, STAFF, NEWBIE]);
  assert.deepEqual(await resolveOwnerPhones(s.env, true), [FOUNDER, STAFF, NEWBIE]);
  for (const who of [FOUNDER, STAFF, NEWBIE]) {
    assert.equal((await getTeamMemberRole(s.env, who))?.role, 'admin', `${who} is an admin`);
    assert.equal(isOwner(s.env, who), true, `${who} is a business admin`);
  }
  for (const no of [BOT_ONLY, STRANGER, '919000000005']) {
    assert.equal(await getTeamMemberRole(s.env, no), null, `${no} has no role`);
    assert.equal(isOwner(s.env, no), false, `${no} is not a business admin`);
  }
  // a "VERIFY <code>" message is no longer special: a stranger is just a customer
  assert.ok(!(await s.said(STRANGER, 'VERIFY 123456')).some((x) => /verified|code is not valid/i.test(x)));
});

test('sender validation: only a real phone number can be staff; hidden-number ids, malformed or look-alike numbers never are', async (t) => {
  const s = await setup(t);
  assert.equal((await findStaff(s.db, `+${STAFF}`))?.name, 'Asha Nair', 'a + prefix is fine');
  for (const bad of ['', 'abc', '12345', `${STAFF}@lid`, '1203630000000000@lid', `${STAFF}:12@s.whatsapp.net`, `${STAFF}0`, ` ${STAFF}`]) assert.equal(await findStaff(s.db, bad), null, `"${bad}"`);
  await s.db.prepare("INSERT INTO team_members (id, slug, name, role, id_code, bio, whatsapp, is_active) VALUES ('tm-typo', 'typo', 'Typo', 'Team', 'LF-007', 'Bio', '12345', 1)").run();
  assert.equal((await listStaff(s.db)).some((x) => x.phone === '12345'), false, 'a malformed number saved in Admin → Team is not staff');
});

test('a changed number moves access at once; deactivate and reactivate follow the Team row', async (t) => {
  const s = await setup(t);
  await s.db.prepare('UPDATE team_members SET whatsapp = ? WHERE id = ?').bind('919000000077', `tm-${NEWBIE}`).run();
  assert.equal(await findStaff(s.db, NEWBIE), null, 'the old number stops being staff at once');
  assert.equal((await findStaff(s.db, '919000000077'))?.name, 'Newbie Das', 'the new number is staff at once');
  await adminDb.setMemberActiveRow(s.db, `tm-${STAFF}`, false);
  assert.equal(await findStaff(s.db, STAFF), null, 'deactivated');
  await adminDb.setMemberActiveRow(s.db, `tm-${STAFF}`, true);
  assert.equal((await findStaff(s.db, STAFF))?.phone, STAFF, 'reactivated: WhatsApp follows the Team row (the website needs a fresh Google sign-in: tests/website-team-access.test.ts)');
});

test('staff have the admin assistant, /dev and alerts; nobody else does (stranger, alert-only number, studio number)', async (t) => {
  const s = await setup(t);
  await resolveOwnerPhones(s.env, true);
  assert.deepEqual(await s.said(STAFF, 'Hi'), ['👋 Hello Asha! LegitForge Admin Assistant is active and ready. How can I assist you with operations, services, or updates today?']);
  assert.ok(!(await s.said(STRANGER, 'Hi')).some((x) => /Admin Assistant/.test(x)), 'a stranger is a customer');
  assert.match(await runDeveloperCommand(s.env, { team: STRANGER, wa_id: STRANGER, wamid: 'wamid.dev.s', body: '/dev on' } as Msg, NOW), /restricted to verified/);
  assert.equal(s.sb.tables.settings.find((x) => x.key === 'dev_session'), undefined, 'no developer session for a stranger');

  await seedStaff(s.db, [{ phone: STUDIO, code: 'LF-004' }]);        // a member row carrying the studio number
  await s.db.prepare("INSERT INTO bot_team (whatsapp, name, services) VALUES (?, 'Studio', '[\"website\"]')").bind(STUDIO).run();
  s.fresh();
  s.fx.sent.length = 0;
  await s.brief(CLIENT);
  const alerted = [...new Set(s.fx.sent.filter((x) => /new lead \(brief complete\)/.test(x.body)).map((x) => x.to))].sort();
  assert.deepEqual(alerted, [FOUNDER, STAFF, NEWBIE].sort(), `alert recipients: ${alerted}`);
  for (const nobody of [BOT_ONLY, STUDIO, STRANGER]) assert.equal(s.fx.sent.some((x) => x.to === nobody && /new lead/.test(x.body)), false, `${nobody} must not be alerted`);
});

test('equal access: no person, id code, env number, setting or role row is special; LF-001 and LF-002 have exactly the same access', async (t) => {
  const s = await setup(t);
  // things that used to grant authority grant none
  const env = { ...s.env, OWNER_WHATSAPP: STRANGER, TEAM_WHATSAPP: `${STRANGER},${STRANGER2}` };
  await s.db.prepare("INSERT INTO bot_settings (key, value, updated_at) VALUES ('owner_whatsapp', ?, datetime('now'))").bind(STRANGER).run();
  await s.db.prepare("INSERT INTO team_permissions (whatsapp, role, granted_by) VALUES (?, 'admin', 'x'), (?, 'sales', 'x'), (?, 'viewer', 'x')").bind(STRANGER, STRANGER2, STAFF).run();
  await resolveOwnerPhones(env, true);
  for (const who of [STRANGER, STRANGER2, BOT_ONLY]) {
    assert.equal(await getTeamMemberRole(env, who), null, `${who} has no role`);
    assert.equal(isOwner(env, who), false, `${who} is not a business admin`);
    assert.equal(await isDevOwner(env, who), false, `${who} may not use /dev`);
    assert.equal(await isAuthorizedMeetingHost(env, who), false, `${who} hosts nothing`);
  }
  assert.deepEqual(env.run?.ownerPhones, [FOUNDER, STAFF, NEWBIE], 'the roster is the active Team members');

  // LF-002: the same access an owner used to have, whatever role row narrows it
  assert.deepEqual(await getTeamMemberRole(env, STAFF), { phone: STAFF, name: 'Asha Nair', role: 'admin' }, 'a viewer row narrows nothing');
  assert.equal(await isDevOwner(env, STAFF), true);
  assert.equal(await isAuthorizedMeetingHost(env, STAFF), true);
  assert.match(await s.say(STAFF, '/dev status'), /Developer Mode: OFF/);
  assert.match(await s.say(STAFF, '/dev on'), /Developer Mode Activated/);
  assert.match(await s.say(STAFF, '/dev analyze why is the bot slow'), /Task Queued/);
  assert.match(await s.say(STAFF, '/dev test backend'), /Task Queued/);
  assert.match(await s.say(STAFF, '/dev changes'), /Task Queued/);
  assert.match(await s.say(STAFF, '/team status'), /LegitForge OS Status/);
  assert.match(await s.say(STAFF, '/team leads today'), /leads/i);
  assert.match(await s.say(STAFF, '/team quotes pending'), /quotations/i);
  assert.match(await s.say(STAFF, '/dev off'), /Developer Mode Deactivated/);

  // LF-001 is just another member: the same role, the same assistant, the same limits
  s.fresh();
  assert.deepEqual(await getTeamMemberRole(s.env, FOUNDER), { phone: FOUNDER, name: 'Roshan Raj M', role: 'admin' });
  assert.match(await s.say(FOUNDER, 'Hi'), /^👋 Hello Roshan! LegitForge Admin Assistant is active/);
  assert.match(await s.say(FOUNDER, '/dev status'), /Developer Mode/);

  // the dangerous operations stay blocked for everyone, the founder included
  for (const who of [STAFF, FOUNDER]) {
    assert.match(await s.say(who, '/dev fix the bug'), /\/dev fix is Disabled/, `${who}: fix`);
    for (const cmd of ['/dev deploy', '/dev release', '/dev publish', '/dev push', '/dev drop table x', '/dev delete everything', '/dev reset']) {
      assert.match(await s.say(who, cmd), /strictly blocked/, `${who}: ${cmd}`);
    }
  }
  assert.equal(s.sb.tables.settings.filter((x) => x.key.startsWith('dev_task_')).length, 3, 'no task was queued by a blocked command');

  // deactivated or deleted: everything goes at once (the founder too)
  await s.db.prepare("UPDATE team_members SET is_active = 0 WHERE whatsapp = ?").bind(FOUNDER).run();
  s.fresh();
  assert.equal(await getTeamMemberRole(s.env, FOUNDER), null);
  assert.equal(await isDevOwner(s.env, FOUNDER), false);
  await adminDb.removeMember(s.db, `tm-${STAFF}`);
  s.fresh();
  assert.equal(await getTeamMemberRole(s.env, STAFF), null);
  assert.deepEqual(await resolveOwnerPhones(s.env, true), [NEWBIE]);
});

test('audit: every staff action records role admin and the member\'s own phone', async (t) => {
  const s = await setup(t);
  const audit = (type: string) => s.db.prepare('SELECT actor_identity, actor_role FROM audit_events WHERE action_type = ? ORDER BY id DESC LIMIT 1').bind(type).first<Row>();
  for (const who of [STAFF, FOUNDER]) {
    await s.say(who, 'Publish package seo');
    assert.match(await s.say(who, 'Confirm'), /Package Published/);
    assert.deepEqual(await audit('package_published'), { actor_identity: who, actor_role: 'admin' });
    await s.say(who, 'Set static website price range to 18000-28000');
    assert.match(await s.say(who, 'Confirm'), /Pricing Approved/);
    assert.deepEqual(await audit('package_pricing_updated'), { actor_identity: who, actor_role: 'admin' });
    await s.say(who, 'Unpublish package seo');
    assert.match(await s.say(who, 'Confirm'), /Package Unpublished/);
    assert.deepEqual(await audit('package_unpublished'), { actor_identity: who, actor_role: 'admin' });
    await s.say(who, 'Update company description to Premier AI Business Software');
    assert.match(await s.say(who, 'Confirm'), /Company Description Updated/);
    assert.deepEqual(await audit('company_description_updated'), { actor_identity: who, actor_role: 'admin' });
  }
});

test('the studio number is never staff: not an admin, a host or an alert recipient, even in team_members, bot_team, roles and env', async (t) => {
  const s = await setup(t);
  await seedStaff(s.db, [{ phone: STUDIO, code: 'LF-004' }]);        // verified, active, in Admin → Team, as in production before the number is corrected
  await s.db.prepare("INSERT INTO bot_team (whatsapp, name, services) VALUES (?, 'Studio', '[\"website\"]')").bind(STUDIO).run();
  await s.db.prepare("INSERT INTO bot_settings (key, value, updated_at) VALUES ('owner_whatsapp', ?, datetime('now'))").bind(STUDIO).run();
  await s.db.prepare("INSERT INTO team_permissions (whatsapp, role, granted_by) VALUES (?, 'admin', 'x')").bind(STUDIO).run();
  const env = { ...s.env, OWNER_WHATSAPP: STUDIO, TEAM_WHATSAPP: STUDIO };
  assert.deepEqual(await resolveOwnerPhones(env, true), [FOUNDER, STAFF, NEWBIE]);
  assert.equal(await isDevOwner(env, STUDIO), false);
  assert.equal(await getTeamMemberRole(env, STUDIO), null);
  assert.equal(await isAuthorizedMeetingHost(env, STUDIO), false);

  s.fx.sent.length = 0;
  await dispatchTeamMeetingPoll(env, { id: 'LF-M-1', format: 'phone_call', start_at: new Date(NOW + 86_400_000).toISOString() } as MeetingReservationRecord, 'Sara');
  assert.deepEqual(s.fx.sent.map((x) => x.to), [FOUNDER, STAFF, NEWBIE], 'only the Team members are asked to host');
  s.fresh();
  s.fx.sent.length = 0;
  await s.brief(CLIENT);
  assert.deepEqual([...new Set(s.fx.sent.filter((x) => /new lead \(brief complete\)/.test(x.body)).map((x) => x.to))].sort(), [FOUNDER, STAFF, NEWBIE].sort());
});

test('meetings and campaigns: hosts, urgent escalations and approvals are exactly the active Team members, with no role row needed', async (t) => {
  const s = await setup(t);
  await seedStaff(s.db, [{ phone: '919000000005', code: 'LF-005', active: false }]);                     // verified but deactivated
  const hosts = async (cb: () => Promise<unknown>) => { s.fx.sent.length = 0; await cb(); return [...new Set(s.fx.sent.map((x) => x.to))].sort(); };

  assert.equal(await isAuthorizedMeetingHost(s.env, STAFF), true, 'no role row, no alert seat needed');
  for (const no of [BOT_ONLY, '919000000005', STRANGER]) assert.equal(await isAuthorizedMeetingHost(s.env, no), false, no);
  assert.deepEqual(await hosts(() => dispatchTeamMeetingPoll(s.env, { id: 'LF-M-2', format: 'phone_call', start_at: new Date(NOW + 86_400_000).toISOString() } as MeetingReservationRecord, 'Sara')), [FOUNDER, STAFF, NEWBIE]);

  // an urgent callback: everyone verified is asked, and when nobody accepts they are all told
  const customer = await getOrCreateCustomer(s.db, CLIENT, 'Ravi');
  let reservationId = '';
  assert.deepEqual(await hosts(async () => { reservationId = (await createUrgentMeetingCallback(s.env, { customerId: customer.id, customerPhone: CLIENT, customerName: 'Ravi', projectTitle: 'Website' }, NOW)).reservation.id; }), [FOUNDER, STAFF, NEWBIE]);
  assert.deepEqual(await hosts(() => checkAndEscalateUrgentMeetings(s.env, NOW + 6 * MIN)), [FOUNDER, STAFF, NEWBIE], 'the escalation reaches all authorized staff');
  assert.ok(reservationId);

  // campaign approval: any verified active member, no permission row
  const campaign = await createMarketingCampaign(s.db, { title: 'Review only', serviceKey: 'website', messageTemplate: 'Approved information' });
  for (const no of ['919000000005', STRANGER, STUDIO]) assert.equal((await approveMarketingCampaign(s.db, campaign.id, no, 'admin', s.env)).ok, false, no);
  assert.equal((await approveMarketingCampaign(s.db, campaign.id, STAFF, 'owner', s.env)).ok, false, 'a label is not an authority: every member is admin');
  assert.equal((await approveMarketingCampaign(s.db, campaign.id, STAFF, 'admin', s.env)).ok, true);
});

test('alerts: with no active Team profile nobody is alerted, not even through the cron', async (t) => {
  const s = await setup(t);
  await s.db.prepare('DELETE FROM team_members').run();              // the bot_team seats stay: a seat without a Team profile alerts nobody
  s.fx.sent.length = 0;
  await s.brief(CLIENT);
  s.set(NOW + 3 * MIN);
  await tick(s.env, s.now());
  assert.equal(s.fx.sent.some((x) => /new lead/.test(x.body)), false, 'no Team profile, so nobody is alerted');
  assert.equal(s.fx.sent.some((x) => [NEWBIE, FOUNDER, STAFF, BOT_ONLY, STUDIO].includes(x.to)), false);
});

test('migration 0025 seeds team_permissions for members but skips the studio number from Admin → Company', async (t) => {
  const s = await setup(t);
  await s.db.prepare('DELETE FROM team_permissions').run();
  await s.db.prepare('DELETE FROM team_members').run();
  await seedStaff(s.db, [{ phone: STUDIO, code: 'LF-004' }, { phone: STAFF, code: 'LF-002' }, { phone: `+${NEWBIE}`, code: 'LF-005' }]);
  const seed = (await readFile('migrations/0025_midhun_business_admin_permission.sql', 'utf8')).replace(/--[^\n]*/g, '').replace(/\r?\n/g, ' ')
    .split(';').map((x) => x.trim()).find((x) => /^INSERT INTO team_permissions/i.test(x));
  assert.ok(seed, 'the seed statement is in 0025');
  await s.db.exec(`${seed};`);
  const rows = (await s.db.prepare('SELECT whatsapp FROM team_permissions ORDER BY whatsapp').all<Row>()).results.map((r) => r.whatsapp);
  assert.deepEqual(rows, [STAFF, NEWBIE], 'every member but the studio number');

  // no company number saved (an empty row, or no row): nobody is skipped
  await s.db.prepare('DELETE FROM team_permissions').run();
  await s.db.prepare("UPDATE company SET data = '{}' WHERE id = 1").run();
  await s.db.exec(`${seed};`);
  assert.equal((await s.db.prepare('SELECT count(*) AS c FROM team_permissions').first<Row>())!.c, 3);
  await s.db.prepare('DELETE FROM team_permissions').run();
  await s.db.prepare('DELETE FROM company').run();
  await s.db.exec(`${seed};`);
  assert.equal((await s.db.prepare('SELECT count(*) AS c FROM team_permissions').first<Row>())!.c, 3);
});
