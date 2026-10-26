import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { businessDb } from './business-db';
import { fakeSupabase, installFakes, type Responder } from './bot-fakes';
import worker, { BotAdmin, clock, tick, weekly, type Env } from '../bot/worker';
import { forgetGateway } from '../bot/io';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const SECRET = 'test-app-secret-only';
const MIN = 60_000, HOUR = 60 * MIN;
const NOW = Date.parse('2026-10-14T05:30:00Z');          // Wednesday 11:00 IST: open
const OWNER = '919000000001', OFF = '919000000003', ACTIVE = '919000000006';
const CLIENT = '919811111111', CLIENT2 = '919822222222', CLIENT3 = '919833333333', CLIENT4 = '919844444444';
const sqlTime = (ms: number) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);

/** Production-shaped bot (no OWNER_WHATSAPP / TEAM_WHATSAPP, the team is D1, WhatsApp Web through the
 *  gateway whose address the gateway itself registered in D1); `gw` steers the fake gateway. */
async function setup(t: TestContext, seen = NOW) {
  const db = await businessDb(t);
  let now = NOW;
  clock.now = () => now;
  const sb = fakeSupabase(() => now), fx = installFakes(sb);
  forgetGateway();
  t.after(() => { fx.restore(); forgetGateway(); });
  const gw = { mode: null as null | 'throw' | number, refuseInteractive: false, calls: 0, sends: [] as Row[] };
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.host === 'gw.test') {
      gw.calls++;
      const b = url.pathname === '/send' && init.body ? JSON.parse(String(init.body)) : null;
      if (b?.type) gw.sends.push(b);
      if (gw.mode === 'throw') throw new TypeError('fetch failed');
      if (typeof gw.mode === 'number') return new Response('', { status: gw.mode });
      if (gw.refuseInteractive && b?.type === 'interactive') return new Response('{"error":"refused"}', { status: 400 });
    }
    return inner(input, init);
  }) as typeof fetch;
  const member = (id: string, code: string, phone: string, active = 1) => db.prepare("INSERT INTO team_members (id, slug, name, role, id_code, bio, whatsapp, is_active, whatsapp_verified_at) VALUES (?, ?, ?, 'Designer', ?, 'Bio', ?, ?, '2026-10-01T00:00:00.000Z')")
    .bind(id, id, id, code, phone, active).run();
  await member('founder', 'LF-001', OWNER);
  const put = (k: string, v: string) => db.prepare("INSERT OR REPLACE INTO bot_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))").bind(k, v).run();
  await put('gateway_url', 'https://gw.test');
  await put('gateway_seen', new Date(seen).toISOString());
  const env: Env = {
    DB: db, WA_ACCESS_TOKEN: 'token', WA_APP_SECRET: SECRET, WA_VERIFY_TOKEN: 'verify', WA_PHONE_NUMBER_ID: 'PNID', WA_TRANSPORT: 'baileys',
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
  const hello = async (v: Row) => {
    const raw = JSON.stringify(v);
    return run(new Request('https://bot.test/gateway', { method: 'POST', headers: { 'x-hub-signature-256': `sha256=${await hex(raw)}` }, body: raw }));
  };
  const text = (from: string, body: string) => ({ from, id: `wamid.in.${++n}`, timestamp: String(Math.floor(now / 1000)), type: 'text', text: { body } });
  const tap = (from: string, id: string, kind: 'list_reply' | 'button_reply' = 'list_reply') =>
    ({ from, id: `wamid.in.${++n}`, timestamp: String(Math.floor(now / 1000)), type: 'interactive', interactive: { type: kind, [kind]: { id, title: 'x' } } });
  const contact = (who = CLIENT) => sb.tables.contacts.find((c) => c.wa_id === who)!;
  const lead = (who = CLIENT) => db.prepare('SELECT * FROM leads WHERE phone = ?').bind(`+${who}`).first<Row>();
  /** Menu, service, language and the fixed questions; the gateway is `down` for the last tap (the brief is complete). */
  const brief = async (who: string, down = false) => {
    await post([text(who, 'Hi')]); await post([tap(who, 'svc:website')]); await post([tap(who, 'lang:en')]);
    for (const a of ['Ravi Kumar', 'Ravi Bakery, cakes in Feroke', 'A website where people can order cakes', 'About 4 pages, no domain yet', 'I like ravibakes.example']) await post([text(who, a)]);
    if (down) gw.mode = 'throw';
    await post([tap(who, 'tl:0', 'button_reply')]);
    gw.mode = null;
  };
  const alerts = (who?: string) => fx.sent.filter((s) => s.to === OWNER && /new lead \(brief complete\)/.test(s.body) && (!who || s.body.includes(`#${contact(who).code} `)));
  return { db, env, sb, fx, gw, run, post, hello, text, tap, contact, lead, brief, alerts, member, put, now: () => now, set: (ms: number) => { now = ms; } };
}

test('R5: a completed brief whose team alert failed is alerted by the cron, once; the client writing again does not alert twice', async (t) => {
  const s = await setup(t);
  await s.brief(CLIENT, true);                                       // the gateway is down when the brief completes
  assert.equal(s.alerts().length, 0, 'nobody could be told');
  const before = await s.lead();
  assert.ok(before?.brief, 'the brief is stored');
  assert.equal(before?.wa_alerted_at, null);
  assert.equal(s.contact().alerted_at ?? null, null);

  s.set(NOW + 3 * MIN);
  await tick(s.env, s.now());                                        // gateway up again
  assert.equal(s.alerts().length, 1, 'the cron tells the team without waiting for the client');
  const a = s.alerts()[0];
  assert.match(a.body, /WhatsApp: wa\.me\/919811111111/);
  assert.match(a.body, /Ravi Bakery/, 'the brief is in the alert');
  assert.ok(s.sb.tables.messages.some((m) => m.team === OWNER && m.dir === 'out' && m.wa_id === CLIENT && /brief complete/.test(String(m.body))), 'a swipe-reply to it reaches the client');
  assert.ok((await s.lead())?.wa_alerted_at, 'the promise clock starts');

  s.set(NOW + 5 * MIN);
  await tick(s.env, s.now());
  assert.equal(s.alerts().length, 1, 'once');

  await s.post([s.text(CLIENT, 'Also, can you add a photo gallery page?')]);          // the client writes again
  await tick(s.env, s.now());
  assert.equal(s.alerts().length, 1, 'the next message does not alert a second time');
});

test('R5: the client writing before the cron still alerts once, whoever gets there first', async (t) => {
  const s = await setup(t);
  await s.brief(CLIENT, true);
  s.set(NOW + MIN);
  await s.post([s.text(CLIENT, 'Hello? Anyone there?')]);            // the gateway is up: the old retry-on-next-message
  await tick(s.env, s.now() + 4 * MIN);
  assert.equal(s.alerts().length, 1, 'exactly one alert');
});

test('R5: an earlier "talk to a person" alert does not swallow the brief-complete alert', async (t) => {
  const s = await setup(t);
  for (const m of [s.text(CLIENT, 'Hi'), s.tap(CLIENT, 'svc:website'), s.tap(CLIENT, 'lang:en'), s.text(CLIENT, 'Ravi Kumar'), s.text(CLIENT, 'I want to talk to a person')]) await s.post([m]);
  assert.ok(s.fx.sent.some((x) => x.to === OWNER && /asked for a person/.test(x.body)), 'the person alert went out');
  assert.ok((await s.lead())?.wa_alerted_at, 'which started the promise clock');
  for (const a of ['Ravi Bakery, cakes in Feroke', 'A website where people can order cakes', 'About 4 pages, no domain yet', 'I like ravibakes.example']) await s.post([s.text(CLIENT, a)]);
  await s.post([s.tap(CLIENT, 'tl:0', 'button_reply')]);
  assert.equal(s.alerts().length, 1, 'the team still gets the finished brief');
});

test('R5: the cron never tells the team about a test intake, a busy chat, an old lead or a contacted one', async (t) => {
  const s = await setup(t);
  await s.brief(CLIENT, true);                                       // test intake
  await s.brief(CLIENT2, true);                                      // busy: a turn is running
  await s.brief(CLIENT3, true);                                      // older than 48 hours
  await s.brief(CLIENT4, true);                                      // already contacted from Admin
  await s.db.prepare("UPDATE leads SET page = '[TEST INTAKE]' WHERE phone = ?").bind(`+${CLIENT}`).run();
  s.contact(CLIENT2).busy_until = new Date(NOW + 10 * MIN).toISOString();
  await s.db.prepare('UPDATE leads SET created_at = ? WHERE phone = ?').bind(sqlTime(NOW - 49 * HOUR), `+${CLIENT3}`).run();
  await s.db.prepare("UPDATE leads SET last_contact_at = datetime('now') WHERE phone = ?").bind(`+${CLIENT4}`).run();

  s.set(NOW + 3 * MIN);
  await tick(s.env, s.now());
  assert.equal(s.alerts().length, 0, `nothing sent: ${s.alerts().map((a) => a.body.slice(0, 40))}`);
  assert.equal((await s.lead(CLIENT2))?.wa_alerted_at, null, 'a busy chat is left for its turn');

  s.contact(CLIENT2).busy_until = null;                              // the turn is over
  await tick(s.env, s.now() + 2 * MIN);
  assert.equal(s.alerts(CLIENT2).length, 1, 'the next run tells the team');
  assert.equal(s.alerts().length, 1, 'and only about that one');
});

test('R5: an alert that fails again is retried by the next run', async (t) => {
  const s = await setup(t);
  await s.brief(CLIENT, true);
  s.gw.mode = 'throw';
  await tick(s.env, NOW + 3 * MIN);
  assert.equal(s.alerts().length, 0);
  assert.equal((await s.lead())?.wa_alerted_at, null, 'not marked alerted');
  s.gw.mode = null;
  await tick(s.env, NOW + 5 * MIN);
  assert.equal(s.alerts().length, 1);
});

test('R6: a gateway that has not checked in for 30 minutes is offline: no network call, and Admin says so', async (t) => {
  const s = await setup(t, NOW - 31 * MIN);
  await s.post([s.text(CLIENT, 'Hi')]);
  assert.equal(s.gw.calls, 0, 'nothing is sent to a stale address');
  assert.equal(s.gw.sends.length, 0);
  const admin = new BotAdmin({} as never, s.env);
  const link = await admin.whatsapp();
  assert.ok(link.mode === 'baileys' && !link.reachable);
  assert.match(link.mode === 'baileys' && !link.reachable ? link.error : '', /offline.*last check-in 3\d min ago/);
  assert.doesNotMatch(JSON.stringify(link), /answered 530/);
  const m = await admin.monitor();
  assert.ok(m.link.mode === 'baileys' && !m.link.reachable && /offline/.test(m.link.error));
  assert.equal(s.gw.calls, 0, 'Admin made no call either');
  const pair = await admin.whatsappAdmin('pair', '919000000000');
  assert.ok('error' in pair && /offline/.test(pair.error));
  assert.equal(s.gw.calls, 0);

  // the gateway checks in again: sends work at once
  assert.equal((await s.hello({ url: 'https://gw.test', at: s.now() })).status, 200);
  await s.post([s.text(CLIENT2, 'Hi')]);
  assert.ok(s.gw.sends.length > 0, 'back online');
  const back = await admin.whatsapp();
  assert.ok(back.mode === 'baileys' && back.reachable, 'Admin sees it again');
});

test('R6: 29 minutes since the last check-in is still online', async (t) => {
  const s = await setup(t, NOW - 29 * MIN);
  await s.post([s.text(CLIENT, 'Hi')]);
  assert.ok(s.gw.sends.length > 0);
});

test('R6: a WhatsApp refusal (4xx) falls back to numbered text once; a gateway error (530) or a dead gateway does not', async (t) => {
  const s = await setup(t);
  s.gw.refuseInteractive = true;                                     // WhatsApp refused the list: 400
  await s.post([s.text(CLIENT, 'Hi')]);
  const types = s.gw.sends.map((b) => b.type);
  assert.equal(types.filter((x) => x === 'interactive').length, 1);
  assert.equal(types.filter((x) => x === 'text').length, 1, `the numbers went out once: ${types}`);
  assert.match(s.fx.sent.at(-1)!.body, /1\. /);

  s.gw.refuseInteractive = false;
  s.gw.sends.length = 0;
  s.gw.mode = 530;                                                   // a dead quick tunnel
  await s.post([s.text(CLIENT2, 'Hi')]);
  const dead = s.gw.sends.map((b) => b.type);
  assert.equal(dead.filter((x) => x === 'interactive').length, 1);
  assert.equal(dead.filter((x) => x === 'text').length, 0, `no second send through a dead gateway: ${dead}`);

  s.gw.sends.length = 0;
  s.gw.mode = 'throw';                                               // unreachable
  await s.post([s.text(CLIENT3, 'Hi')]);
  assert.equal(s.gw.sends.filter((b) => b.type === 'text').length, 0);
});

test('R8: the voice-note hint does not promise a forward that never happens', async (t) => {
  const s = await setup(t);
  const voice = (from: string) => ({ from, id: `wamid.in.${Math.random()}`, timestamp: String(Math.floor(NOW / 1000)), type: 'audio', audio: { id: 'v1', mime_type: 'audio/ogg', voice: true } });
  await s.post([voice(OWNER)]);
  const owner = s.fx.sent.filter((x) => x.to === OWNER).at(-1)!.body;
  assert.match(owner, /Voice note/);
  assert.doesNotMatch(owner, /swipe-reply to forward|To forward audio/, owner);
  assert.match(owner, /not forwarded/i);
  await s.member('viewer', 'LF-009', '919000000077');                  // every member has the same access: a second member gets the same hint
  await s.post([voice('919000000077')]);
  const viewer = s.fx.sent.filter((x) => x.to === '919000000077').at(-1)!.body;
  assert.doesNotMatch(viewer, /To forward audio/, viewer);
  assert.match(viewer, /not forwarded/i);
});

test('R9: a price the team types reaches a Malayalam client exactly as written, never through the translator', async (t) => {
  const s = await setup(t);
  s.fx.state.ai = ((task: string, user: string) => task === 'translate' ? { text: user.replace('18,000', '81,000') } : 500) as Responder;
  await s.post([s.text(CLIENT, 'Hi')]); await s.post([s.tap(CLIENT, 'svc:website')]); await s.post([s.tap(CLIENT, 'lang:ml')]);
  const code = s.contact().code;
  await s.post([s.text(OWNER, `#${code} The full site comes to ₹18,000 with hosting.`)]);
  const got = s.fx.sent.filter((x) => x.to === CLIENT).at(-1)!.body;
  assert.equal(got, 'The full site comes to ₹18,000 with hosting.');
  assert.match(s.fx.sent.filter((x) => x.to === OWNER).at(-1)!.body, /as you wrote it/);
  // a plain sentence is still translated
  await s.post([s.text(OWNER, `#${code} We will call you tomorrow.`)]);
  assert.equal(s.fx.sent.filter((x) => x.to === CLIENT).at(-1)!.body, 'We will call you tomorrow.', 'no AI text echoes back here: the fake returns the input');
});

test('hardening: the roster never fails open for a deactivated member, whoever calls it first', async (t) => {
  const s = await setup(t);
  await s.member('off', 'LF-003', OFF, 0);
  await s.member('active', 'LF-005', ACTIVE, 1);
  for (const [phone, name] of [[OFF, 'Off'], [ACTIVE, 'Active']]) {
    await s.db.prepare("INSERT INTO bot_team (whatsapp, name, services) VALUES (?, ?, '[\"website\"]')").bind(phone, name).run();
  }
  s.fx.sent.length = 0;
  await weekly({ ...s.env }, NOW);                                    // a caller that never resolved the owners first
  const to = new Set(s.fx.sent.map((x) => x.to));
  assert.ok(to.has(ACTIVE), `the active member hears it: ${[...to]}`);
  assert.ok(!to.has(OFF), 'the deactivated member does not');
});

test('R13: relay says it went to WhatsApp, not that the phone has it', async (t) => {
  const s = await setup(t);
  await s.post([s.text(CLIENT, 'Hi')]);
  const code = s.contact().code;
  await s.post([s.text(OWNER, `#${code} Thanks, we will call you tomorrow.`)]);
  const note = s.fx.sent.filter((x) => x.to === OWNER).at(-1)!.body;
  assert.match(note, /^Sent to #/);
  assert.match(note, /handed to WhatsApp.*not confirmed/i, note);
});
