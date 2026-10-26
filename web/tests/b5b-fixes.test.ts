import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { businessDb } from './business-db';
import { fakeSupabase, installFakes } from './bot-fakes';
import worker, { clock, type Env } from '../bot/worker';
import { handleOwnerMessage } from '../bot/owner-assistant';
import { personReply } from '../bot/text';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const SECRET = 'test-app-secret-only';
const NOW = Date.parse('2026-10-14T05:30:00Z');          // Wednesday 11:00 IST: open
const OWNER = '919000000001';
const CLIENTS = ['919811111111', '919822222222', '919833333333'];
const OLD_HARD_CODED = '916360825474';                   // the studio number that used to be written into owner-assistant.ts

/** Production-shaped bot (no OWNER_WHATSAPP / TEAM_WHATSAPP, the team is D1, WhatsApp Web through the
 *  gateway). The AI is unavailable: the fake providers answer 500 (or, with `cap`, the daily cap is reached). */
async function setup(t: TestContext, cap?: string) {
  const db = await businessDb(t);
  clock.now = () => NOW;
  const sb = fakeSupabase(() => NOW), fx = installFakes(sb);
  t.after(() => fx.restore());
  await db.prepare("INSERT INTO team_members (id, slug, name, role, id_code, bio, whatsapp, is_active, whatsapp_verified_at) VALUES ('founder', 'founder', 'founder', 'Designer', 'LF-001', 'Bio', ?, 1, '2026-10-01T00:00:00.000Z')").bind(OWNER).run();
  await db.prepare("INSERT OR REPLACE INTO bot_settings (key, value, updated_at) VALUES ('gateway_url', 'https://gw.test', datetime('now'))").run();
  await db.prepare("INSERT OR REPLACE INTO bot_settings (key, value, updated_at) VALUES ('gateway_seen', ?, datetime('now'))").bind(new Date(NOW).toISOString()).run();
  const env: Env = {
    DB: db, WA_ACCESS_TOKEN: 'token', WA_APP_SECRET: SECRET, WA_VERIFY_TOKEN: 'verify', WA_PHONE_NUMBER_ID: 'PNID', WA_TRANSPORT: 'baileys',
    OWNER_WHATSAPP: '', TEAM_WHATSAPP: '', SUPABASE_URL: 'https://sb.test', SUPABASE_SECRET_KEY: 'sb-key',
    GROQ_API_KEY: 'groq-key', GEMINI_API_KEY: 'gemini-key', SITE_URL: 'https://legitforge.pages.dev', TRAINING_DAYS: '0',
    ...(cap ? { AI_DAILY_CAP: cap } : {}),
  };
  let n = 0;
  const hex = async (raw: string) => {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(raw)))].map((b) => b.toString(16).padStart(2, '0')).join('');
  };
  const post = async (messages: Row[]) => {
    const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: 'WABA', changes: [{ field: 'messages', value: {
      messaging_product: 'whatsapp', metadata: { display_phone_number: '15551936315', phone_number_id: 'PNID' },
      contacts: messages.map((m) => ({ wa_id: m.from, profile: { name: 'Ravi' } })), messages } }] }] });
    const waits: Promise<unknown>[] = [];
    const res = await worker.fetch(new Request('https://bot.test/webhook', { method: 'POST', headers: { 'x-hub-signature-256': `sha256=${await hex(body)}` }, body }), env,
      { waitUntil: (p: Promise<unknown>) => { waits.push(p); } });
    await Promise.all(waits);
    return res;
  };
  const text = (from: string, body: string) => ({ from, id: `wamid.in.${++n}`, timestamp: String(Math.floor(NOW / 1000)), type: 'text', text: { body } });
  const tap = (from: string, id: string, kind: 'list_reply' | 'button_reply' = 'list_reply') =>
    ({ from, id: `wamid.in.${++n}`, timestamp: String(Math.floor(NOW / 1000)), type: 'interactive', interactive: { type: kind, [kind]: { id, title: 'x' } } });
  const contact = (who: string) => sb.tables.contacts.find((c) => c.wa_id === who)!;
  /** Menu, service, language: the next question is the name. */
  const toName = async (who: string) => { await post([text(who, 'Hi')]); await post([tap(who, 'svc:website')]); await post([tap(who, 'lang:en')]); };
  /** The whole fixed brief: the bot's own completion alert has gone out. */
  const brief = async (who: string) => {
    await toName(who);
    for (const a of ['Ravi Kumar', 'Ravi Bakery, cakes in Feroke', 'A website where people can order cakes', 'About 4 pages, no domain yet', 'I like ravibakes.example']) await post([text(who, a)]);
    await post([tap(who, 'tl:0', 'button_reply')]);
  };
  const toClient = (who: string) => fx.sent.filter((s) => s.to === who);
  const toTeam = (who: string, head: RegExp) => fx.sent.filter((s) => s.to === OWNER && s.body.includes(`#${contact(who).code} `) && head.test(s.body));
  return { db, env, sb, fx, post, text, tap, contact, toName, brief, toClient, toTeam };
}

const ASKS: [message: string, urgent: boolean][] = [
  ['This is urgent. Please ask your team to call me', true],
  ['Please ask your team to call me', false],
  ['Can you contact me?', false],
];
const PERSON_HEAD = /asked for a person/, URGENT_HEAD = /urgent: please take over now/;

for (const [label, cap] of [['the AI providers are down', undefined], ['the daily AI cap is reached', '0']] as const) {
  test(`B5b-1: at the name step, a request for the team to call/contact them alerts the team and is not stored as the name (${label})`, async (t) => {
    const s = await setup(t, cap);
    for (const [i, [message, urgent]] of ASKS.entries()) {
      const who = CLIENTS[i];
      await s.toName(who);
      const before = s.toClient(who).length;
      await s.post([s.text(who, message)]);
      const alerts = s.toTeam(who, urgent ? URGENT_HEAD : PERSON_HEAD);
      assert.equal(alerts.length, 1, `"${message}" alerts the team (${urgent ? 'urgent' : 'person'} path)`);
      assert.match(alerts[0].body, new RegExp(`Message: "${message.replace(/[?.]/g, '\\$&')}"`));
      const replies = s.toClient(who).slice(before);
      assert.equal(replies.length, 1, 'one reply');
      assert.equal(replies[0].body, personReply('en', true), 'the truthful "team notified" line, only because the alert really went out');
      assert.equal(s.contact(who).fields.name, undefined, 'the request is never stored as the customer name');
      assert.equal(s.contact(who).mode, urgent ? 'human' : 'bot', urgent ? 'urgent: the alert says the bot has stopped' : 'a plain request leaves the bot running');
    }
  });
}

test('B5b-1: after the brief is done, the same requests alert the team without an AI', async (t) => {
  const s = await setup(t);
  for (const [i, [message, urgent]] of ASKS.entries()) {
    const who = CLIENTS[i];
    await s.brief(who);
    assert.equal(s.contact(who).step, 'done');
    const before = s.toClient(who).length;
    await s.post([s.text(who, message)]);
    const alerts = s.toTeam(who, urgent ? URGENT_HEAD : PERSON_HEAD);
    assert.equal(alerts.length, 1, `"${message}" alerts the team`);
    assert.match(alerts[0].body, /Message: "/);
    assert.deepEqual(s.toClient(who).slice(before).map((m) => m.body), [personReply('en', true)]);
  }
});

test('B5b-1: with nobody reachable the reply says only that the request is logged', async (t) => {
  const s = await setup(t);
  await s.db.prepare("UPDATE team_members SET is_active = 0").run();
  await s.db.prepare("DELETE FROM team_members").run();
  const who = CLIENTS[0];
  await s.toName(who);
  const before = s.toClient(who).length;
  await s.post([s.text(who, 'Please ask your team to call me')]);
  assert.equal(s.toTeam(who, PERSON_HEAD).length, 0);
  assert.deepEqual(s.toClient(who).slice(before).map((m) => m.body), [personReply('en', false)]);
});

test('B5b-1: the name step re-asks instead of storing a request or a long sentence as the name', async (t) => {
  const s = await setup(t);
  const who = CLIENTS[0];
  await s.toName(who);
  for (const sentence of ['Please do the needful regarding my earlier enquiry', 'I would like to know about everything else you offer here']) {
    const before = s.toClient(who).length;
    await s.post([s.text(who, sentence)]);
    assert.equal(s.contact(who).fields.name, undefined, `"${sentence}" is not a name`);
    assert.equal(s.contact(who).step, 'name', 'still on the name question');
    assert.match(s.toClient(who).slice(before).map((m) => m.body).join('\n'), /what is your name/i, 'the name is asked again');
  }
  await s.post([s.text(who, 'Ravi Kumar')]);
  assert.equal(s.contact(who).fields.name, 'Ravi Kumar', 'a real name is still taken');
  assert.equal(s.contact(who).step, 'business');
});

test('B5b-2: the owner assistant quotes the WhatsApp number stored in Admin → Company, never a hard-coded one', async (t) => {
  const db = await businessDb(t);
  const env = { DB: db, WA_ACCESS_TOKEN: 'token', WA_APP_SECRET: SECRET, WA_VERIFY_TOKEN: 'verify', WA_PHONE_NUMBER_ID: 'PNID', WA_TRANSPORT: 'baileys',
    OWNER_WHATSAPP: '', TEAM_WHATSAPP: '', SUPABASE_URL: 'https://sb.test', SUPABASE_SECRET_KEY: 'sb-key', SITE_URL: 'https://legitforge.pages.dev' } as Env;
  const ask = async (q: string) => { let out = ''; await handleOwnerMessage(env, NOW, OWNER, q, async (m) => { out = m; }); return out; };
  const QUESTIONS = ['How can I contact the team?', 'What company information is currently published?'];

  for (const q of QUESTIONS) {                                       // nothing stored: no number is invented
    const reply = await ask(q);
    assert.ok(reply.includes('Admin → Company'), `"${q}" points to Admin → Company`);
    assert.ok(reply.includes('https://legitforge.pages.dev/contact'), 'and the website contact page');
    assert.doesNotMatch(reply, /wa\.me\/|\+\d|\d{5}/, 'no phone number appears');
    assert.ok(!reply.includes(OLD_HARD_CODED) && !reply.includes('63608'), 'the old hard-coded number never appears');
  }

  await db.prepare("INSERT INTO company (id, data) VALUES (1, ?)").bind(JSON.stringify({ whatsapp: '919800011122' })).run();
  for (const q of QUESTIONS) {
    const reply = await ask(q);
    assert.ok(reply.includes('919800011122'), `"${q}" quotes the number saved in Admin → Company`);
    assert.ok(!reply.includes(OLD_HARD_CODED) && !reply.includes('63608'), 'a different hard-coded number never appears');
  }
});
