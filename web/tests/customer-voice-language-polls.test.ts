import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import worker, { clock, type Env } from '../bot/worker';
import { DIRECT_LANG_SWITCH, langFromText, TEXT } from '../bot/text';
import { toBaileys } from '../gateway/convert';
import { fakeSupabase, installFakes, type Responder } from './bot-fakes';
import { seedStaff } from './staff-fixtures';
import { forgetGateway } from '../bot/io';

type Row = Record<string, any>;
const SECRET = 'test-app-secret-only';
const TEAM = ['919000000001'];
const OWNER = '919800000683';
const CLIENT = '919847012345'; // Dedicated non-team test identity
const OPEN = Date.parse('2026-10-14T05:30:00Z');

test('Customer Voice Notes, Language Switching, WhatsApp Polls & Owner Test Mode', async (t) => {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: 'export default { fetch() { return new Response("ok") } }',
    compatibilityDate: '2026-09-25', d1Databases: ['DB'], r2Buckets: ['MEDIA']
  }));
  const db = await mf.getD1Database('DB') as unknown as D1Database;
  const bucket = await mf.getR2Bucket('MEDIA') as unknown as R2Bucket;
  for (const file of (await readdir('migrations')).filter((f) => f.endsWith('.sql')).sort()) {
    await db.exec((await readFile(`migrations/${file}`, 'utf8')).replace(/--[^\n]*/g, '').replace(/\r?\n/g, ' '));
  }
  let now = OPEN;
  clock.now = () => now;
  const sb = fakeSupabase(() => now);
  const fx = installFakes(sb);
  t.after(async () => { fx.restore(); await mf.dispose(); });

  const env: Env = {
    DB: db, WA_ACCESS_TOKEN: 'token', WA_APP_SECRET: SECRET, WA_VERIFY_TOKEN: 'verify-me', WA_PHONE_NUMBER_ID: 'PNID',
    TEAM_WHATSAPP: '', OWNER_WHATSAPP: '', SUPABASE_URL: 'https://sb.test', SUPABASE_SECRET_KEY: 'sb-key', GROQ_API_KEY: 'groq-key',
    GEMINI_API_KEY: 'gemini-key', SITE_URL: 'https://legitforge.pages.dev', TRAINING_DAYS: '0', MEDIA: bucket,
  };
  await seedStaff(db, [{ phone: OWNER, name: 'Roshan Raj M' }, ...TEAM.map((phone) => ({ phone }))]);    // Admin → Team: active, verified

  const reset = async () => {
    for (const rows of Object.values(sb.tables)) rows.length = 0;
    fx.sent.length = 0; fx.aiBodies.length = 0; fx.whisper.length = 0;
    Object.assign(fx.state, { ai: (() => 500) as Responder, graphDown: false, embedDown: false, onSend: undefined, media: {}, voice: () => 500,
      calendar: { busy: [], events: [] }, razorpay: [] });
    await db.exec('DELETE FROM projects');
    await db.exec('DELETE FROM leads');
    await db.exec('DELETE FROM bot_team');
    await db.exec('DELETE FROM bot_limits');
    await db.exec('DELETE FROM company');
    await db.exec('DELETE FROM bot_settings');
    forgetGateway();
  };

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

  const payload = (messages: Row[], phone = 'PNID') => JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ id: 'WABA', changes: [{ field: 'messages', value: {
      messaging_product: 'whatsapp', metadata: { display_phone_number: '15551936315', phone_number_id: phone },
      ...(messages.length ? { contacts: messages.map((m) => ({ wa_id: m.from, profile: { name: 'Client' } })), messages } : {}),
    } }] }],
  });

  const textMsg = (from: string, body: string, wamid = `wamid.${Math.random().toString(36).slice(2)}`) => ({
    from, id: wamid, timestamp: String(Math.floor(now / 1000)), type: 'text', text: { body }
  });

  const voiceMsg = (from: string, mediaId: string, wamid = `wamid.${Math.random().toString(36).slice(2)}`) => ({
    from, id: wamid, timestamp: String(Math.floor(now / 1000)), type: 'audio', audio: { id: mediaId, mime_type: 'audio/ogg; codecs=opus', voice: true }
  });

  const to = (waId: string) => fx.sent.filter((s) => s.to === waId);

  // 1. Language Regex & Switch Detection Tests
  await t.test('1. DIRECT_LANG_SWITCH & langFromText detect Manglish (including typos) and other dialects', () => {
    assert.equal(DIRECT_LANG_SWITCH.test('Manglish'), true);
    assert.equal(DIRECT_LANG_SWITCH.test('Can you talk me in malabgkisg'), true);
    assert.equal(DIRECT_LANG_SWITCH.test('can we talk in english'), true);
    assert.equal(DIRECT_LANG_SWITCH.test('malayalam please'), true);
    assert.equal(DIRECT_LANG_SWITCH.test('മലയാളം'), true);
    assert.equal(DIRECT_LANG_SWITCH.test('hindi please'), true);
    assert.equal(DIRECT_LANG_SWITCH.test('Can you make it in Malayalam?'), false, 'a project-language question is not a chat-language command');

    assert.equal(langFromText('Manglish'), 'mg');
    assert.equal(langFromText('malabgkisg'), 'mg');
    assert.equal(langFromText('malayalam'), 'ml');
    assert.equal(langFromText('മലയാളം'), 'ml');
    assert.equal(langFromText('hindi'), 'hi');
  });

  // 2. Gateway Conversion to Native WhatsApp Polls
  await t.test('2. Baileys Gateway toBaileys converts interactive lists and buttons to native WhatsApp polls', () => {
    const listPayload = {
      to: CLIENT,
      type: 'interactive',
      interactive: {
        type: 'list',
        body: { text: 'Choose a service' },
        action: {
          button: 'Select',
          sections: [{
            title: 'Services',
            rows: [
              { id: 'svc:website', title: 'Website development' },
              { id: 'svc:app', title: 'Web app' }
            ]
          }]
        }
      }
    };

    const out = toBaileys(listPayload);
    assert.ok(out.some((m) => m.kind === 'poll'));
    const poll = out.find((m) => m.kind === 'poll') as { kind: 'poll'; name: string; options: any[] };
    assert.equal(poll.options.length, 2);
    assert.equal(poll.options[0].id, 'svc:website');
    assert.equal(poll.options[1].id, 'svc:app');
  });

  // 3. Customer Intake: Language Switch to Manglish
  await t.test('3. Non-team customer switches to Manglish and receives authentic Manglish confirmation', async () => {
    await reset();
    // Step a: Customer sends "Hi"
    const p1 = payload([textMsg(CLIENT, 'Hi')]);
    await run(new Request('https://bot.test/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${await hex(p1)}` },
      body: p1,
    }));

    assert.ok(to(CLIENT).length > 0);

    // Step b: Customer sends "Manglish"
    const p2 = payload([textMsg(CLIENT, 'Manglish')]);
    await run(new Request('https://bot.test/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${await hex(p2)}` },
      body: p2,
    }));

    const clientMsgs = to(CLIENT);
    // Must contain Manglish confirmation from TEXT.mg.langSet or welcome menu in Manglish
    assert.ok(clientMsgs.some((m) => /Njan Manglish-il reply cheyyaam|Namaskaram!/i.test(m.body)));
  });

  // 4. Customer Voice Note Transcription with Groq Whisper
  await t.test('4. Customer voice note is transcribed and requirement extracted', async () => {
    await reset();
    fx.state.voice = () => 'I want a website for my business';
    fx.state.media['media-voice-123'] = { bytes: new Uint8Array([1, 2, 3, 4]), type: 'audio/ogg; codecs=opus' };

    // Send voice note
    const vn = voiceMsg(CLIENT, 'media-voice-123');
    const p = payload([vn]);
    await run(new Request('https://bot.test/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${await hex(p)}` },
      body: p,
    }));

    assert.ok(to(CLIENT).length > 0, 'Customer receives reply to voice note');
    const msgRecord = sb.tables.messages.find((m) => m.wamid === vn.id);
    assert.ok(msgRecord?.body?.includes('I want a website for my business'), 'Transcribed speech stored in message body');
    assert.equal(fx.whisper.length, 1);
  });

  // 5. Customer Voice Note Failure Fallback
  await t.test('5. Customer unreadable voice note triggers polite pleaseType explanation in customer language', async () => {
    await reset();
    // Audio media download fails / empty
    fx.state.media['media-corrupted'] = { bytes: new Uint8Array(0), type: 'audio/ogg' };
    fx.state.voice = () => 500;

    const p = payload([voiceMsg(CLIENT, 'media-corrupted')]);
    await run(new Request('https://bot.test/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${await hex(p)}` },
      body: p,
    }));

    const clientMsgs = to(CLIENT);
    const lastSent = clientMsgs[clientMsgs.length - 1];
    assert.match(lastSent.body, /could not understand that|Please type/i);
  });

  // 6. Owner Routing Protection & /test customer Mode
  await t.test('6. Owner number defaults to Admin routing; /test customer activates customer mode safely', async () => {
    await reset();
    // a. Normal owner message "Hi" -> Admin greeting
    const p1 = payload([textMsg(OWNER, 'Hi')]);
    await run(new Request('https://bot.test/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${await hex(p1)}` },
      body: p1,
    }));

    const ownerMsgs1 = to(OWNER);
    assert.ok(ownerMsgs1.length > 0);
    assert.match(ownerMsgs1[ownerMsgs1.length - 1].body, /Hello Roshan! LegitForge Admin Assistant/i);

    // b. Owner sends "Language" -> 9-language summary
    const p2 = payload([textMsg(OWNER, 'Language')]);
    await run(new Request('https://bot.test/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${await hex(p2)}` },
      body: p2,
    }));

    const ownerMsgs2 = to(OWNER);
    assert.match(ownerMsgs2[ownerMsgs2.length - 1].body, /supports 9 languages & dialects/i);

    // c. Owner activates /test customer
    const p3 = payload([textMsg(OWNER, '/test customer')]);
    await run(new Request('https://bot.test/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${await hex(p3)}` },
      body: p3,
    }));

    const ownerMsgs3 = to(OWNER);
    assert.match(ownerMsgs3[ownerMsgs3.length - 1].body, /Customer Test Mode ON/i);

    // d. Now owner sends "Hi" -> received customer onboarding menu/polls!
    const p4 = payload([textMsg(OWNER, 'Hi')]);
    await run(new Request('https://bot.test/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${await hex(p4)}` },
      body: p4,
    }));

    const ownerMsgs4 = to(OWNER);
    const customerWelcome = ownerMsgs4[ownerMsgs4.length - 1].body;
    assert.match(customerWelcome, /Legit Forge assistant \(automated\)|Choose a service/i);

    // e. Owner turns test mode off
    const p5 = payload([textMsg(OWNER, '/test off')]);
    await run(new Request('https://bot.test/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${await hex(p5)}` },
      body: p5,
    }));

    const ownerMsgs5 = to(OWNER);
    assert.match(ownerMsgs5[ownerMsgs5.length - 1].body, /Customer Test Mode OFF/i);
  });
});
