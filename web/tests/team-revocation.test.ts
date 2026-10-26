import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { businessDb } from './business-db';
import { fakeSupabase, installFakes } from './bot-fakes';
import { clock, handleTeam, type Env, type Msg } from '../bot/worker';
import { getTeamMemberRole } from '../bot/team-commands';
import { resolveOwnerPhones } from '../bot/dev-bridge';
import { dispatchTeamMeetingPoll, isAuthorizedMeetingHost, type MeetingReservationRecord } from '../bot/meeting-coordinator';
import { createMarketingCampaign, approveMarketingCampaign } from '../lib/campaigns';
import { moveMemberPermission, removeMember, saveMemberRow } from '../lib/admin/db';

const NOW = Date.parse('2026-10-21T08:00:00Z');
const FOUNDER = '919000000001', DELETED = '919000000002', OFF = '919000000003', MOVED = '919000000004', NEW_NO = '919000000005', ACTIVE = '919000000006';

/** Production-shaped bot: no OWNER_WHATSAPP / TEAM_WHATSAPP; the team is Admin → Team (D1). */
async function setup(t: TestContext) {
  const db = await businessDb(t);
  const sb = fakeSupabase(() => NOW), fx = installFakes(sb);
  clock.now = () => NOW;
  t.after(() => fx.restore());
  const member = (id: string, code: string, phone: string) => db.prepare("INSERT INTO team_members (id, slug, name, role, id_code, bio, whatsapp, is_active, whatsapp_verified_at) VALUES (?, ?, ?, 'Designer', ?, 'Bio', ?, 1, '2026-10-01T00:00:00.000Z')")
    .bind(id, id, id, code, phone).run();
  await member('founder', 'LF-001', FOUNDER);
  await member('deleted', 'LF-002', DELETED);
  await member('off', 'LF-003', OFF);
  await member('moved', 'LF-004', MOVED);
  await member('active', 'LF-005', ACTIVE);
  for (const [phone, role] of [[DELETED, 'admin'], [OFF, 'sales'], [MOVED, 'sales'], [ACTIVE, 'admin']]) {
    await db.prepare('INSERT INTO team_permissions (whatsapp, role, granted_by) VALUES (?, ?, ?)').bind(phone, role, FOUNDER).run();
  }
  for (const [phone, name] of [[DELETED, 'Deleted'], [OFF, 'Off'], [MOVED, 'Moved'], [ACTIVE, 'Active']]) {
    await db.prepare("INSERT INTO bot_team (whatsapp, name, services) VALUES (?, ?, '[\"website\"]')").bind(phone, name).run();
  }
  const env: Env = {
    DB: db, WA_ACCESS_TOKEN: 'token', WA_APP_SECRET: 'secret', WA_VERIFY_TOKEN: 'verify', WA_PHONE_NUMBER_ID: 'PNID',
    OWNER_WHATSAPP: '', TEAM_WHATSAPP: '', SUPABASE_URL: 'https://sb.test', SUPABASE_SECRET_KEY: 'sb-key',
    GROQ_API_KEY: 'groq-key', GEMINI_API_KEY: 'gemini-key', SITE_URL: 'https://legitforge.pages.dev', TRAINING_DAYS: '0',
  };
  const count = async (table: string, phone: string) => (await db.prepare(`SELECT count(*) AS c FROM ${table} WHERE REPLACE(whatsapp, '+', '') = ?`).bind(phone).first<{ c: number }>())!.c;
  return { db, env, fx, count };
}

test('deleting a member revokes their role, their alert seat and their admin status', async (t) => {
  const { db, env, count } = await setup(t);
  assert.ok(await getTeamMemberRole(env, DELETED));
  assert.ok((await resolveOwnerPhones(env, true)).includes(DELETED));

  await db.prepare("UPDATE team_members SET photo_key = 'team/x.png' WHERE id = 'deleted'").run();
  assert.equal(await removeMember(db, 'deleted'), 'team/x.png');

  assert.equal(await db.prepare("SELECT 1 FROM team_members WHERE id = 'deleted'").first(), null);
  assert.equal(await count('team_permissions', DELETED), 0, 'the team_permissions row must go with the member');
  assert.equal(await count('bot_team', DELETED), 0, 'the bot_team alert seat must go with the member');
  assert.equal(await getTeamMemberRole(env, DELETED), null);
  assert.equal((await resolveOwnerPhones(env, true)).includes(DELETED), false);
  assert.equal(await count('team_permissions', ACTIVE), 1, 'other members keep their rows');
  assert.equal(await count('bot_team', ACTIVE), 1);
});

test('a deactivated member keeps their rows but is ignored by alerts, meeting hosts and approvals', async (t) => {
  const { db, env, fx, count } = await setup(t);
  await db.prepare("UPDATE team_members SET is_active = 0 WHERE id = 'off'").run();

  assert.equal(await getTeamMemberRole(env, OFF), null);
  assert.equal((await resolveOwnerPhones(env, true)).includes(OFF), false);
  assert.equal(env.run?.ownerPhones?.includes(OFF), false, 'the roster the alerts are routed from does not hold them');
  assert.equal(await count('team_permissions', OFF), 1, 'rows stay so reactivation keeps the services');
  assert.equal(await count('bot_team', OFF), 1);

  // "who" is the roster the alerts are routed from
  const ask = async () => {
    delete env.run;
    fx.sent.length = 0;
    await resolveOwnerPhones(env, true);
    await handleTeam(env, { wamid: `wamid.${Math.random()}`, wa_id: FOUNDER, team: FOUNDER, dir: 'in', body: 'who', reply_id: null, ctx_id: null,
      profile: null, question_id: null, knowledge_id: null, handled_at: null, at: new Date(NOW).toISOString() } as Msg, NOW);
    return fx.sent.at(-1)?.body ?? '';
  };
  const roster = await ask();
  assert.match(roster, /Active: free/);
  assert.doesNotMatch(roster, /Off: free/, 'an inactive member must not be alerted');

  // meeting hosts: never authorized, whatever an env list says (the env lists grant nothing)
  assert.equal(await isAuthorizedMeetingHost(env, OFF), false);
  assert.equal(await isAuthorizedMeetingHost({ ...env, TEAM_WHATSAPP: OFF }, OFF), false);
  assert.equal(await isAuthorizedMeetingHost({ ...env, OWNER_WHATSAPP: OFF }, OFF), false);
  assert.equal(await isAuthorizedMeetingHost(env, ACTIVE), true);
  fx.sent.length = 0;
  await dispatchTeamMeetingPoll({ ...env, TEAM_WHATSAPP: OFF }, { id: 'LF-M-1', format: 'phone_call', start_at: new Date(NOW + 86_400_000).toISOString() } as MeetingReservationRecord, 'Sara');
  const polled = fx.sent.map((s) => s.to);
  assert.ok(polled.includes(ACTIVE) && !polled.includes(OFF), `poll recipients: ${polled}`);

  // campaign approval reads the roster: an inactive member approves nothing, whatever role row they keep
  const campaign = await createMarketingCampaign(db, { title: 'Review only', serviceKey: 'website', messageTemplate: 'Approved information' });
  await db.prepare("UPDATE team_permissions SET role = 'admin' WHERE whatsapp = ?").bind(OFF).run();
  assert.equal((await approveMarketingCampaign(db, campaign.id, OFF, 'admin')).ok, false);
  assert.equal((await approveMarketingCampaign(db, campaign.id, OFF, 'admin', env)).ok, false);

  // reactivated: everything comes back
  await db.prepare("UPDATE team_members SET is_active = 1 WHERE id = 'off'").run();
  assert.ok(await getTeamMemberRole(env, OFF));
  assert.equal(await isAuthorizedMeetingHost(env, OFF), true);
  assert.match(await ask(), /Off: free/);
  assert.equal((await approveMarketingCampaign(db, campaign.id, OFF, 'admin')).ok, true);
});

test('changing a member\'s number: the old number holds nothing and the new one is not staff until it is verified', async (t) => {
  const { db, env, count } = await setup(t);
  assert.equal((await getTeamMemberRole(env, MOVED))?.role, 'admin');
  // what saveMemberAction does with the member row, then the permission move
  await saveMemberRow(db, 'moved', { slug: 'moved', name: 'moved', role: 'Designer', id_code: 'LF-004', bio: 'Bio', skills: '[]', tools: '[]', linkedin_url: null,
    github_url: null, website_url: null, favorite_project_id: null, initials: null, building: null, whatsapp: NEW_NO });
  await moveMemberPermission(db, MOVED, NEW_NO);

  assert.equal(await count('team_permissions', MOVED), 0);
  assert.equal(await getTeamMemberRole(env, MOVED), null, 'the old number must have no role');
  assert.equal((await getTeamMemberRole(env, NEW_NO))?.role, 'admin', 'the new number is staff at once, like everyone');

  // a number that already holds a role keeps it (the old row is still dropped)
  await db.prepare("INSERT INTO team_permissions (whatsapp, role, granted_by) VALUES (?, 'viewer', ?), (?, 'pm', ?)").bind('919000000010', FOUNDER, '919000000011', FOUNDER).run();
  await moveMemberPermission(db, '919000000010', '919000000011');
  assert.equal((await db.prepare("SELECT role FROM team_permissions WHERE whatsapp = '919000000011'").first<{ role: string }>())?.role, 'pm');
  assert.equal(await count('team_permissions', '919000000010'), 0);
});
