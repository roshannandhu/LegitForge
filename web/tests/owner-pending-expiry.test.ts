import test from 'node:test';
import assert from 'node:assert/strict';
import { clock, handleTeam, type Env, type Msg } from '../bot/worker';
import { fakeSupabase, installFakes } from './bot-fakes';
import { businessDb } from './business-db';
import { getConversationSession, saveConversationSession } from '../bot/conversation';
import { publishServicePackage } from '../lib/business-admin';

const OWNER = '919000000001';
const OPEN = Date.parse('2026-10-24T05:30:00Z');
const MIN = 60_000;

test('Owner assistant: a proposed business change is confirmed within 15 minutes or not at all', async (t) => {
  const db = await businessDb(t);
  await db.prepare("INSERT INTO team_members (id, slug, name, role, id_code, bio, whatsapp, is_active, whatsapp_verified_at) VALUES ('f', 'founder', 'Roshan', 'Founder', 'LF-001', 'Bio', ?, 1, '2026-10-01T00:00:00.000Z')").bind(OWNER).run();
  let now = OPEN;
  clock.now = () => now;
  const sb = fakeSupabase(() => now);
  const fx = installFakes(sb);
  t.after(() => fx.restore());
  // production shape: no OWNER_WHATSAPP / TEAM_WHATSAPP; the owner is the active LF-001 member
  const env: Env = {
    DB: db, WA_ACCESS_TOKEN: 'token', WA_APP_SECRET: 'secret', WA_VERIFY_TOKEN: 'verify-me', WA_PHONE_NUMBER_ID: 'PNID',
    OWNER_WHATSAPP: '', TEAM_WHATSAPP: '', SUPABASE_URL: 'https://sb.test', SUPABASE_SECRET_KEY: 'sb-key',
    GROQ_API_KEY: 'groq-key', GEMINI_API_KEY: 'gemini-key', SITE_URL: 'https://legitforge.pages.dev', TRAINING_DAYS: '0',
  };

  /** The owner sends `body` at `at`; returns the bot's last reply. */
  const say = async (body: string, at = now) => {
    now = at;
    fx.sent.length = 0;
    await handleTeam(env, {
      wamid: `wamid.${Math.random().toString(36).slice(2)}`, wa_id: OWNER, team: OWNER, dir: 'in', body, reply_id: null, ctx_id: null,
      profile: null, question_id: null, knowledge_id: null, handled_at: null, at: new Date(at).toISOString(),
    } as Msg, now);
    return fx.sent.at(-1)?.body ?? '';
  };
  const pending = async () => (await getConversationSession(db, OWNER, 'owner')).pending_action ?? null;
  const pkg = (id: string) => db.prepare('SELECT min_price, max_price, is_published, version FROM service_packages WHERE id = ?').bind(id).first<Record<string, unknown>>();
  const setting = async (key: string) => (await db.prepare('SELECT value FROM bot_settings WHERE key = ?').bind(key).first<{ value: string }>())?.value ?? null;
  const audits = async (type: string) => (await db.prepare('SELECT COUNT(*) AS n FROM audit_events WHERE action_type = ?').bind(type).first<{ n: number }>())?.n;
  const EXPIRED = /expired/i;

  await t.test('a price change confirmed after 14 minutes is applied', async () => {
    assert.match(await say('Set static website price range to 18000-28000'), /Proposed Pricing Update/);
    assert.equal(await pending(), 'awaiting_price_confirm');
    assert.match(await say('Confirm', now + 14 * MIN), /Pricing Approved & Published/);
    const p = await pkg('LF-PKG-WEB-STATIC');
    assert.equal(p?.min_price, 18000);
    assert.equal(p?.max_price, 28000);
    assert.equal(await pending(), null);
  });

  await t.test('a price change confirmed after 16 minutes changes nothing and clears the request', async () => {
    const before = await pkg('LF-PKG-WEB-STATIC');
    const priced = await audits('package_pricing_updated');
    const t0 = now + MIN;
    assert.match(await say('Set static website price range to 30000-50000', t0), /Proposed Pricing Update/);
    const reply = await say('Confirm', t0 + 16 * MIN);
    assert.match(reply, EXPIRED);
    assert.match(reply, /send .*again/i);
    assert.doesNotMatch(reply, /Approved|Published/);
    assert.deepEqual(await pkg('LF-PKG-WEB-STATIC'), before, 'the package must be untouched');
    assert.equal(await audits('package_pricing_updated'), priced, 'no audit row: nothing was applied');
    assert.equal(await pending(), null, 'the expired request is cleared');
  });

  await t.test('cancel within the window still discards the request', async () => {
    const before = await pkg('LF-PKG-WEB-STATIC');
    assert.match(await say('Set static website price range to 30000-50000', now + MIN), /Proposed Pricing Update/);
    assert.match(await say('Cancel', now + 5 * MIN), /Pricing update cancelled/);
    assert.deepEqual(await pkg('LF-PKG-WEB-STATIC'), before);
    assert.equal(await pending(), null);
  });

  await t.test('working hours: the reply says what changes, and an expired confirm saves nothing', async () => {
    const t0 = now + MIN;
    const proposal = await say('Set working hours to Monday - Saturday 9:00 AM - 6:00 PM IST', t0);
    assert.match(proposal, /Proposed Working Hours Update/);
    assert.match(proposal, /updates the hours shown in replies/);
    assert.match(proposal, /does not change when the bot treats the business as open/);
    assert.equal(await pending(), 'awaiting_hours_confirm');

    assert.match(await say('Confirm', t0 + 16 * MIN), EXPIRED);
    assert.equal(await setting('working_hours'), null, 'expired: nothing saved');
    assert.equal(await pending(), null);

    // inside the window it is saved, and the confirmation says the same
    await say('Set working hours to Monday - Saturday 9:00 AM - 6:00 PM IST', now + MIN);
    const done = await say('Confirm', now + 14 * MIN);
    assert.match(done, /Company Working Hours Updated/);
    assert.match(done, /does not change when the bot treats the business as open/);
    assert.equal(await setting('working_hours'), 'Monday - Saturday 9:00 AM - 6:00 PM IST');
  });

  await t.test('other chat in between does not extend the 15 minutes', async () => {
    const t0 = now + MIN;
    await say('Update company description to Premier AI Business Software', t0);
    assert.match(await say('Hii', t0 + 10 * MIN), /Hello Roshan/);
    assert.equal(await pending(), 'awaiting_description_confirm', 'still pending inside the window');
    assert.match(await say('Confirm', t0 + 16 * MIN), EXPIRED, 'counted from the proposal, not from the last message');
    assert.equal(await setting('company_description'), null);
    assert.equal(await pending(), null);
  });

  await t.test('any message after 15 minutes drops the stale request', async () => {
    const t0 = now + MIN;
    await say('Update company description to Premier AI Business Software', t0);
    assert.match(await say('Hii', t0 + 16 * MIN), /Hello Roshan/);
    assert.equal(await pending(), null);
  });

  await t.test('publish and unpublish requests expire too', async () => {
    const t0 = now + MIN;
    await say('Publish package seo', t0);
    assert.equal(await pending(), 'awaiting_publish_confirm');
    assert.match(await say('Confirm', t0 + 16 * MIN), EXPIRED);
    assert.equal((await pkg('LF-PKG-SEO-LOCAL'))?.is_published, 0, 'still a draft');

    await publishServicePackage(db, OWNER, 'LF-PKG-WEB-ANIMATED');
    const t1 = now + MIN;
    await say('Unpublish package animated business website', t1);
    assert.equal(await pending(), 'awaiting_unpublish_confirm');
    assert.match(await say('Confirm', t1 + 16 * MIN), EXPIRED);
    assert.equal((await pkg('LF-PKG-WEB-ANIMATED'))?.is_published, 1, 'still published');
  });

  await t.test('a pending request saved without a time (before this rule) never applies', async () => {
    const session = await getConversationSession(db, OWNER, 'owner');
    await saveConversationSession(db, { ...session, pending_action: 'awaiting_hours_confirm', pending_payload: 'Sunday only' });
    assert.match(await say('Confirm', now + MIN), EXPIRED);
    assert.equal(await setting('working_hours'), 'Monday - Saturday 9:00 AM - 6:00 PM IST', 'unchanged');
    assert.equal(await pending(), null);
  });
});
