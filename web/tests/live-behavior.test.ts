import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import worker, { clock, type Env, runClient } from '../bot/worker';
import { TEXT, DETAILS, consultativeAck, formatDiscountResponse, formatPricingExplainer, FACTS, LANGS } from '../bot/text';
import { forgetGateway, transcribe } from '../bot/io';
import { fakeSupabase, installFakes, fakeEmbedding, type Responder } from './bot-fakes';
import { seedStaff } from './staff-fixtures';
import { isOwner, resolveOwnerPhones } from '../bot/dev-bridge';
import { addressOf, pollVote, unwrap } from '../gateway/convert';

type Row = Record<string, any>;
const SECRET = 'test-app-secret-only';
const TEAM = ['919000000001', '919000000002'];
const OWNER = '919800000683';
const CLIENT = '919811111111';
const OPEN = Date.parse('2026-10-14T05:30:00Z');     // Wednesday 11:00 IST: open

test('Live WhatsApp Behavior: /dev routing, poll immediacy, consultative intake, requirement extraction & voice notes', async (t) => {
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
  await seedStaff(db, [{ phone: OWNER, name: 'Roshan Raj M' }, ...TEAM.map((phone, i) => ({ phone, name: `Member ${i + 1}` }))]);    // Admin → Team: active, verified

  let n = 0;
  const reset = async () => {
    for (const rows of Object.values(sb.tables)) rows.length = 0;
    fx.sent.length = 0; fx.aiBodies.length = 0; fx.whisper.length = 0;
    Object.assign(fx.state, { ai: (() => 500) as Responder, graphDown: false, embedDown: false, onSend: undefined, media: {}, voice: () => 500,
      calendar: { busy: [], events: [] }, razorpay: [] });
    await db.exec('DELETE FROM projects');
    await db.exec('DELETE FROM bot_team');
    await db.exec('DELETE FROM bot_limits');
    await db.exec('DELETE FROM company');
    await db.exec('DELETE FROM bot_settings');
    await db.exec('DELETE FROM bot_replies');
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
      messaging_product: 'whatsapp', metadata: { phone_number_id: phone },
      contacts: messages.map((m) => ({ wa_id: m.from, profile: { name: m.from === OWNER ? 'Owner' : 'Client' } })), messages,
    } }] }],
  });

  const post = async (messages: Row[], phone = 'PNID') => {
    const body = payload(messages, phone);
    return run(new Request('https://bot.test/webhook', { method: 'POST', headers: { 'x-hub-signature-256': `sha256=${await hex(body)}` }, body }));
  };

  const to = (waId: string) => fx.sent.filter((s) => s.to === waId);
  const last = (waId: string) => to(waId).at(-1)!;
  const contact = (waId = CLIENT) => sb.tables.contacts.find((c) => c.wa_id === waId);
  const lead = async (waId = CLIENT) => {
    const { results } = await db.prepare('SELECT * FROM leads WHERE phone = ? OR phone = ? ORDER BY id DESC LIMIT 1')
      .bind(waId, `+${waId}`).all<Row>();
    return results[0] ?? null;
  };

  const ts = () => String(Math.floor(now / 1000));
  const text = (from: string, body: string, extra: Row = {}) => ({ from, id: `wamid.in.${++n}`, timestamp: ts(), type: 'text', text: { body }, ...extra });
  const tap = (from: string, id: string, kind: 'list_reply' | 'button_reply' = 'list_reply', title = 'x') =>
    ({ from, id: `wamid.in.${++n}`, timestamp: ts(), type: 'interactive', interactive: { type: kind, [kind]: { id, title } } });
  const teamHi = () => post(TEAM.map((m) => text(m, 'hi')));

  await t.test('1. Owner /dev command routing: intercepted before customer intake, no contact or lead created', async () => {
    await reset();
    await resolveOwnerPhones(env, true);
    assert.equal(isOwner(env, OWNER), true);
    assert.equal(isOwner(env, `${OWNER}:1@s.whatsapp.net`), true);
    assert.equal(isOwner(env, CLIENT), false);

    // Owner sends /dev status
    await post([text(OWNER, '/dev status')]);
    const replies = to(OWNER);
    assert.ok(replies.some((m) => m.body.includes('Developer Mode: OFF')), 'Replied with dev bridge status (OFF)');
    assert.equal(contact(OWNER), undefined, 'No customer contact created for owner /dev command');
    const ownerLead = await lead(OWNER);
    assert.equal(ownerLead, null, 'No customer lead created for owner /dev command');
  });

  await t.test('2. Owner /dev commands in pending retry / runClient queue are bypassed safely', async () => {
    await reset();
    sb.tables.messages.push({
      wamid: 'msg-dev-pending',
      wa_id: OWNER,
      team: null,
      dir: 'in',
      body: '/dev on',
      reply_id: null,
      ctx_id: null,
      profile: 'Owner',
      question_id: null,
      knowledge_id: null,
      handled_at: null,
      at: new Date(now).toISOString(),
    });

    await runClient(env, OWNER);
    const replies = to(OWNER);
    assert.ok(replies.some((m) => m.body.includes('Developer Mode Activated')), 'Dev bridge activated without customer intake');
    assert.equal(contact(OWNER), undefined, 'Owner not converted to lead');
  });

  await t.test('3. Service poll vote immediately advances step, stores service, and triggers next reply', async () => {
    await reset();
    await post([text(CLIENT, 'Hi')]);
    assert.ok(last(CLIENT).body.includes('Legit Forge'), 'Welcome message sent');

    // User taps service poll option "Website"
    await post([tap(CLIENT, 'svc:website', 'list_reply', 'Website')]);
    const c = contact();
    assert.equal(c?.service, 'website', 'Service answer saved as website');
    assert.equal(c?.step, 'language', 'Advanced to language step');
    assert.ok(last(CLIENT).ids?.some((id) => id.startsWith('lang:')), 'Language question sent immediately');
  });

  await t.test('4. Language poll vote immediately advances step, stores language, and triggers next reply', async () => {
    await post([tap(CLIENT, 'lang:en', 'list_reply', 'English')]);
    const c = contact();
    assert.equal(c?.lang, 'en', 'Language set to English');
    assert.equal(c?.step, 'name', 'Advanced to name step');
    assert.equal(last(CLIENT).body, TEXT.en.name, 'Name prompt sent immediately');
  });

  await t.test('5. Timeline poll vote immediately advances step, stores timeline, and triggers next reply', async () => {
    await reset();
    sb.tables.contacts.push({
      wa_id: CLIENT,
      profile_name: 'Roshan',
      code: 'TEST1',
      lead_id: 'lead-test-5',
      lead_saved: false,
      step: 'timeline',
      lang: 'en',
      service: 'website',
      mode: 'bot',
      created_at: new Date(now).toISOString(),
      last_in_at: new Date(now).toISOString(),
      fields: { name: 'Roshan', business: 'Travel agency', need: 'Travel agency website', details: '-', refs: '-' },
    });

    await post([tap(CLIENT, 'tl:1', 'button_reply', 'Within a month')]);
    const c = contact();
    assert.equal(c?.fields?.timeline, 'Within a month', 'Timeline answer saved');
    assert.equal(c?.step, 'done', 'Brief advanced to done');
    assert.ok(to(CLIENT).some((m) => m.body.includes(TEXT.en.done)), 'Sent completion reply immediately');
  });

  await t.test('6. Repeated and duplicate votes are handled idempotently without re-triggering duplicate replies', async () => {
    await reset();
    await post([text(CLIENT, 'Hi')]);
    const beforeCount = to(CLIENT).length;

    await post([tap(CLIENT, 'svc:website', 'list_reply', 'Website')]);
    assert.equal(contact()?.service, 'website');
    const afterFirstVote = to(CLIENT).length;
    assert.ok(afterFirstVote > beforeCount, 'Reply sent on first vote');

    const duplicateVote = tap(CLIENT, 'svc:website', 'list_reply', 'Website');
    duplicateVote.id = 'wamid-duplicate';
    await post([duplicateVote]);
    const afterSecondVote = to(CLIENT).length;
    await post([duplicateVote]);
    const afterThirdVote = to(CLIENT).length;
    assert.equal(afterThirdVote, afterSecondVote, 'Duplicate vote does not re-trigger outbox messages');
  });

  await t.test('7. LID sender mapping and unwrapping resolves client and decrypts', async () => {
    assert.equal(addressOf('919811111111@s.whatsapp.net'), '919811111111');
    assert.equal(addressOf('123456789012345@lid', '919811111111@s.whatsapp.net'), '919811111111');
    assert.equal(addressOf('123456789012345:1@lid'), '123456789012345@lid');

    const wrapped = {
      deviceSentMessage: {
        message: {
          botInvokeMessage: {
            message: {
              conversation: 'hello unwrapped'
            }
          }
        }
      }
    };
    assert.deepEqual(unwrap(wrapped), { conversation: 'hello unwrapped' });

    const pv = pollVote('919811111111', 'vote-123', 'poll-456', { id: 'svc:website', title: 'Website' }, '1729500000');
    assert.equal(pv.type, 'interactive');
    assert.equal((pv.interactive as any).list_reply.id, 'svc:website');
  });

  await t.test('8. Requirement extraction: "Travel agency" + "Build website" infers Service: Website development, Business: Travel agency, Need: Travel agency website', async () => {
    await reset();
    sb.tables.contacts.push({
      wa_id: CLIENT,
      profile_name: 'Roshan',
      code: 'TEST8',
      lead_id: 'lead-test-8',
      lead_saved: false,
      step: 'name',
      lang: 'en',
      service: 'other',
      mode: 'bot',
      created_at: new Date(now).toISOString(),
      last_in_at: new Date(now).toISOString(),
      fields: {},
    });

    fx.state.ai = (task, user) => {
      if (task === 'extract') {
        if (/travel agency/i.test(user)) {
          return { kind: 'answer', target_lang: '', service: '', name: '', business: 'Travel agency', need_en: '', detail_en: '', timeline: '', question_en: '', commitment: false, price: false, mood: 'calm', abusive: false };
        }
        if (/build website/i.test(user)) {
          return { kind: 'answer', target_lang: '', service: 'website', name: '', business: '', need_en: 'Build website', detail_en: '', timeline: '', question_en: '', commitment: false, price: false, mood: 'calm', abusive: false };
        }
        return { kind: 'answer', target_lang: '', service: '', name: 'Roshan', business: '', need_en: '', detail_en: '', timeline: '', question_en: '', commitment: false, price: false, mood: 'calm', abusive: false };
      }
      return 500;
    };

    await post([text(CLIENT, 'Roshan')]);
    assert.equal(contact()?.fields?.name, 'Roshan');

    await post([text(CLIENT, 'Travel agency')]);
    assert.equal(contact()?.fields?.business, 'Travel agency');

    await post([text(CLIENT, 'Build website')]);
    const c = contact();
    assert.equal(c?.service, 'website', 'Inferred Service: website (Website development)');
    assert.equal(c?.fields?.business, 'Travel agency', 'Stored Business: Travel agency');
    assert.equal(c?.fields?.need, 'Travel agency website', 'Synthesized Need: Travel agency website');
    assert.ok(c?.step === 'details' || c?.step === 'timeline', 'Advanced to next relevant question');
  });

  await t.test('9. Voice note transcription with Groq Whisper and fallback verification', async () => {
    await reset();
    fx.state.voice = () => 'I want a website for my business';
    fx.state.media['vn-1'] = { type: 'audio/ogg; codecs=opus', bytes: new Uint8Array([1, 2, 3, 4]) };
    const vnMsg = {
      from: CLIENT, id: `wamid.in.${++n}`, timestamp: ts(),
      type: 'audio', audio: { id: 'vn-1', voice: true, mimetype: 'audio/ogg; codecs=opus' }
    };
    await post([vnMsg]);
    assert.ok(to(CLIENT).length > 0, 'Bot processed voice note and replied');
    const msgRecord = sb.tables.messages.find((m) => m.wamid === vnMsg.id);
    assert.ok(msgRecord?.body?.includes('I want a website for my business'), 'Chat message body updated with transcribed speech');

    const dummyAudio = new ArrayBuffer(8);
    const dummyEnv = { ...env, GROQ_API_KEY: '' };
    const res = await transcribe(dummyEnv, dummyAudio, 'audio/ogg; codecs=opus', 'en');
    assert.equal(res, null, 'Clean null fallback when no active AI keys available');
  });

  await t.test('10. Consultative acknowledgment helper generates natural dialect responses without robotic repetition', async () => {
    assert.equal(consultativeAck('en', 'business', 'Sky Travels'), 'Got it, Sky Travels. 👍');
    assert.equal(consultativeAck('ml', 'business', 'Sky Travels'), 'ശരി, Sky Travels. 👍');
    assert.equal(consultativeAck('en', 'need', 'Sky Travels website', 'Sky Travels', 'Website'), 'Got it, a website for Sky Travels. 👍');
    assert.equal(consultativeAck('en', 'timeline', 'Within a month'), 'Noted: Within a month. 👍');
  });

  await t.test('11. 3-Level Pricing Level A: Published pricing model for MR Signage is quoted factually without unapproved fixed numbers', async () => {
    await reset();
    sb.tables.contacts.push({
      wa_id: CLIENT, profile_name: 'Roshan', code: 'TEST11', lead_id: 'lead-test-11', lead_saved: false,
      step: 'done', lang: 'en', service: 'signage', mode: 'bot',
      created_at: new Date(now).toISOString(), last_in_at: new Date(now).toISOString(),
      fields: { name: 'Roshan', business: 'Supermarket', need: 'MR Signage displays' },
    });
    await post([text(CLIENT, 'How much is MR Signage?')]);
    const reply = last(CLIENT).body;
    assert.match(reply, /per screen/i);
    assert.match(reply, /cloud CMS/i);
    assert.match(reply, /monthly subscription/i);
    assert.doesNotMatch(reply, /\b₹\d+\b/, 'never hardcodes unapproved commercial numbers');

    // Malayalam published rate
    contact()!.lang = 'ml';
    await post([text(CLIENT, 'MR സൈനേജ് റേറ്റ് എത്രയാണ്?')]);
    const mlReply = last(CLIENT).body;
    assert.match(mlReply, /പ്രതിമാസ സബ്‌സ്‌ക്രിപ്‌ഷൻ/);
    assert.match(mlReply, /ക്ലൗഡ് CMS/);
    assert.doesNotMatch(mlReply, /\b₹\d+\b/, 'never hardcodes unapproved commercial numbers in Malayalam');
  });

  await t.test('12. 3-Level Pricing Level B: Custom quotes explain cost drivers & ask relevant missing questions', async () => {
    const enExplainer = formatPricingExplainer('en', 'website', 'Travel agency');
    assert.match(enExplainer, /tour package listings|enquiry forms|online booking/i);
    assert.ok(!/\b(₹\d+|\$\d+)\b/.test(enExplainer), 'No hallucinated fixed price for custom scope');

    const mlExplainer = formatPricingExplainer('ml', 'website', 'Travel agency');
    assert.match(mlExplainer, /പാക്കേജ് ലിസ്റ്റിംഗ്|ഓൺലൈൻ ബുക്കിംഗ്/);
  });

  await t.test('13. 3-Level Pricing Level C: Discounts and guarantees require team approval and escalate safely', async () => {
    await reset();
    await teamHi();
    sb.tables.contacts.push({
      wa_id: CLIENT, profile_name: 'Roshan', code: 'TEST13', lead_id: 'lead-test-13', lead_saved: false,
      step: 'done', lang: 'en', service: 'website', mode: 'bot',
      created_at: new Date(now).toISOString(), last_in_at: new Date(now).toISOString(),
      fields: { name: 'Roshan', business: 'Clinic', need: 'Clinic website' },
    });
    await post([text(CLIENT, 'Can I get a 20% discount on this?')]);
    const reply = last(CLIENT).body;
    assert.ok(reply.startsWith(TEXT.en.checking), 'reassures client with checking status');
    assert.match(reply, /approved directly by our team/i);
    assert.ok(sb.tables.questions.some((q) => q.kind === 'decision'), 'logged as a decision escalation in Supabase');
  });

  await t.test('14. Conversational memory: Recalls saved project details ("What did I tell you earlier?")', async () => {
    await reset();
    sb.tables.contacts.push({
      wa_id: CLIENT, profile_name: 'Roshan', code: 'TEST14', lead_id: 'lead-test-14', lead_saved: false,
      step: 'timeline', lang: 'en', service: 'website', mode: 'bot',
      created_at: new Date(now).toISOString(), last_in_at: new Date(now).toISOString(),
      fields: { name: 'Roshan', business: 'Roshan Jewels', need: 'Ecommerce jewelry catalog with UPI payments', details: '5 pages' },
    });
    await post([text(CLIENT, 'What did I tell you earlier?')]);
    const reply = last(CLIENT).body;
    assert.match(reply, /Roshan Jewels/);
    assert.match(reply, /Ecommerce jewelry catalog/);
    assert.match(reply, /5 pages/);
    assert.equal(contact()!.step, 'timeline', 'Conversation step is preserved');
  });

  await t.test('15. Conversational memory: Requirement corrections ("Actually remove online payment") via voice or text', async () => {
    await reset();
    sb.tables.contacts.push({
      wa_id: CLIENT, profile_name: 'Roshan', code: 'TEST15', lead_id: 'lead-test-15', lead_saved: false,
      step: 'timeline', lang: 'en', service: 'website', mode: 'bot',
      created_at: new Date(now).toISOString(), last_in_at: new Date(now).toISOString(),
      fields: { name: 'Roshan', business: 'Roshan Jewels', need: 'Ecommerce store with online payment' },
    });
    fx.state.ai = (task) => task === 'extract' ? {
      target_lang: '', service: 'website', name: '', business: '', need_en: 'Update: remove online payment', detail_en: '', timeline: '', question_en: '', commitment: false, price: false,
      mood: 'calm', abusive: false, question_category: 'none', meeting_preference: '', next_field: '',
      kind: 'correct_requirement', intents: ['correction'],
      requirements: [{ field_key: 'payment_gateway', value: 'false', state: 'rejected', evidence: 'remove online payment' }],
    } : 500;
    await post([text(CLIENT, 'Actually remove online payment, just WhatsApp order is enough')]);
    const c = contact();
    assert.ok(c?.fields.requirements_log?.some((r: any) => r.action === 'correct'), 'audit trail records correction');
    assert.match(c?.fields.need ?? '', /remove online payment|Update:/i);
    assert.ok(to(CLIENT).some((m) => m.body.includes(TEXT.en.requirementUpdated)), 'sent requirement updated confirmation');
  });

  await t.test('16. Safe factual answers grounded in company capabilities (FACTS)', async () => {
    assert.match(FACTS, /MR Signage/);
    assert.match(FACTS, /subscriptions quoted per screen/);
    assert.match(FACTS, /Website Development/);
    assert.match(FACTS, /WhatsApp Automation/);
    assert.match(FACTS, /approved written quote/);
    assert.match(FACTS, /never infer them from a default/);
  });

  await t.test('17. Multilingual button lengths <= 20 characters across all 9 dialects', async () => {
    for (const l of LANGS) {
      const tLang = TEXT[l.key];
      for (const btn of tLang.callBtn) assert.ok(btn.length <= 20, `callBtn '${btn}' in ${l.key} <= 20 chars`);
      for (const btn of tLang.retBtn) assert.ok(btn.length <= 20, `retBtn '${btn}' in ${l.key} <= 20 chars`);
      for (const btn of tLang.howBtn) assert.ok(btn.length <= 20, `howBtn '${btn}' in ${l.key} <= 20 chars`);
      for (const btn of tLang.delBtn) assert.ok(btn.length <= 20, `delBtn '${btn}' in ${l.key} <= 20 chars`);
      for (const btn of tLang.quoteBtn) assert.ok(btn.length <= 20, `quoteBtn '${btn}' in ${l.key} <= 20 chars`);
    }
  });

  await t.test('18. AI-First Intake: Complete multi-fact requirements in one opening message with step-skipping', async () => {
    await reset();
    fx.state.ai = (task) => task === 'extract' ? {
      kind: 'answer', target_lang: 'en', service: 'website', name: 'Rahul', business: 'Skyways Travel',
      need_en: 'Travel booking website with packages and WhatsApp enquiry', detail_en: '', timeline: '2 weeks',
      question_en: '', commitment: false, price: false, mood: 'calm', abusive: false, question_category: 'none',
      intents: ['requirements'],
      requirements: [
        { field_key: 'online_booking', value: 'true', state: 'requested', evidence: 'booking' },
        { field_key: 'whatsapp_enquiry', value: 'true', state: 'requested', evidence: 'WhatsApp enquiry' }
      ],
      meeting_preference: '', next_field: 'details'
    } : 500;

    await post([text(CLIENT, "Hi, I'm Rahul from Skyways Travel. We need a booking website with packages and WhatsApp enquiry ready in 2 weeks.")]);
    const c = contact();
    assert.ok(c, 'contact created');
    assert.equal(c.service, 'website', 'service inferred as website');
    assert.equal(c.fields.name, 'Rahul', 'name captured');
    assert.equal(c.fields.business, 'Skyways Travel', 'business captured');
    assert.match(c.fields.need ?? '', /booking website/i, 'need captured');
    assert.equal(c.fields.timeline, '2 weeks', 'timeline captured');

    // Verify step skipping: name, business, and need are NOT asked again
    assert.ok(c.step === 'details' || c.step === 'refs' || c.step === 'done', `advanced past basic questions to: ${c.step}`);

    // Verify dynamic contextual acknowledgment sent
    const replies = to(CLIENT);
    assert.ok(replies.length > 0, 'received reply');
    const replyBody = replies[0].body;
    assert.match(replyBody, /Skyways Travel|Website/i, 'reply includes business and service title');
    assert.doesNotMatch(replyBody, /definitely build it/i, 'avoids unconditional promises');
  });

  await t.test('19. Grounded factual answer mid-intake without unnecessary team escalation', async () => {
    await reset();
    sb.tables.knowledge.push({
      id: 991,
      question_en: 'Do you build websites with online appointment booking?',
      answer_en: 'Yes, LegitForge builds websites and web applications with online booking, appointment scheduling, and automated WhatsApp notifications.',
      embedding: JSON.stringify(fakeEmbedding('Do you build websites with online appointment booking?')),
      status: 'approved',
      source: 'site'
    });
    sb.tables.contacts.push({
      wa_id: CLIENT, profile_name: 'Rahul', code: 'TEST19', lead_id: 'lead-test-19', lead_saved: false,
      step: 'need', lang: 'en', service: 'website', mode: 'bot',
      created_at: new Date(now).toISOString(), last_in_at: new Date(now).toISOString(),
      fields: { name: 'Rahul', business: 'Skyways Travel' },
    });

    fx.state.ai = (task) => {
      if (task === 'extract') {
        return {
          kind: 'question', target_lang: 'en', service: 'website', name: '', business: '', need_en: '', detail_en: '', timeline: '',
          question_en: 'Do you build websites with online appointment booking?', commitment: false, price: false,
          mood: 'calm', abusive: false, question_category: 'company_fact', intents: ['question'],
          requirements: [], meeting_preference: '', next_field: ''
        };
      }
      if (task === 'answer') {
        return {
          answer: 'Yes, LegitForge builds websites and web applications with online booking, appointment scheduling, and automated WhatsApp notifications.',
          answer_en: 'Yes, LegitForge builds websites and web applications with online booking, appointment scheduling, and automated WhatsApp notifications.'
        };
      }
      return 500;
    };

    await post([text(CLIENT, 'Do you build websites with online appointment booking?')]);
    const replies = to(CLIENT);
    assert.ok(replies.length > 0, 'replied to customer');
    const lastReply = replies[replies.length - 1].body;
    assert.match(lastReply, /online booking|appointment scheduling/i, 'factual answer provided directly');
    assert.doesNotMatch(lastReply, /checking with the team/i, 'did NOT unnecessarily escalate with checking message');

    const questionRow = sb.tables.questions.find((q: any) => q.wa_id === CLIENT);
    assert.ok(questionRow, 'question recorded');
    assert.equal(questionRow.kind, 'auto', 'recorded as auto-answered question');
  });

  await t.test('20. Strict commercial commitment gating: discounts and binding promises require human review', async () => {
    await reset();
    sb.tables.contacts.push({
      wa_id: CLIENT, profile_name: 'Rahul', code: 'TEST20', lead_id: 'lead-test-20', lead_saved: false,
      step: 'need', lang: 'en', service: 'website', mode: 'bot',
      created_at: new Date(now).toISOString(), last_in_at: new Date(now).toISOString(),
      fields: { name: 'Rahul', business: 'Skyways Travel' },
    });

    fx.state.ai = (task) => task === 'extract' ? {
      kind: 'question', target_lang: 'en', service: 'website', name: '', business: '', need_en: '', detail_en: '', timeline: '',
      question_en: 'Can you give 50% discount and guarantee delivery in 2 days?', commitment: true, price: true,
      mood: 'calm', abusive: false, question_category: 'authorization_required', intents: ['pricing'],
      requirements: [], meeting_preference: '', next_field: ''
    } : 500;

    await post([text(CLIENT, 'Can you give 50% discount and guarantee delivery in 2 days?')]);
    const questionRow = sb.tables.questions.find((q: any) => q.wa_id === CLIENT);
    assert.ok(questionRow, 'escalated to team');
    assert.equal(questionRow.kind, 'decision', 'classified as commercial decision requiring team approval');

    const replies = to(CLIENT);
    assert.ok(replies.some((r) => /reviewed (and approved )?by our team|discounts/i.test(r.body)), 'sent human review notice');
  });

  await t.test('21. Multilingual switching: customer switches language explicitly mid-intake', async () => {
    await reset();
    sb.tables.contacts.push({
      wa_id: CLIENT, profile_name: 'Client', code: 'TEST21', lead_id: 'lead-test-21', lead_saved: false,
      step: 'need', lang: 'ml', service: 'website', mode: 'bot',
      created_at: new Date(now).toISOString(), last_in_at: new Date(now).toISOString(),
      fields: { name: 'Anand', business: 'Kerala Spices', lang_auto: true },
    });

    await post([text(CLIENT, 'Can we talk in English please?')]);
    const c = contact();
    assert.equal(c?.lang, 'en', 'switched language to en');
    assert.equal(c?.fields.lang_auto, false, 'marked as manual language choice');
    assert.ok(to(CLIENT).some((r) => r.body.includes('English') || r.body.includes('Language set')), 'confirmation sent');
  });

  await t.test('22. Customer isolation: concurrent distinct customers maintain strict state boundaries', async () => {
    await reset();
    const CLIENT_A = '919000000010';
    const CLIENT_B = '919000000020';

    fx.state.ai = (task, user) => {
      if (task === 'extract') {
        const isA = String(user).includes('Alpha');
        return {
          kind: 'answer', target_lang: 'en', service: isA ? 'website' : 'app',
          name: isA ? 'Alice' : 'Bob', business: isA ? 'Alpha Co' : 'Beta Corp',
          need_en: isA ? 'Alpha Website' : 'Beta Mobile Portal', detail_en: '', timeline: isA ? '1 month' : '3 months',
          question_en: '', commitment: false, price: false, mood: 'calm', abusive: false, question_category: 'none',
          intents: ['requirements'], requirements: [], meeting_preference: '', next_field: 'details'
        };
      }
      return 500;
    };

    await Promise.all([
      post([text(CLIENT_A, "Hi, I'm Alice from Alpha Co. We need an Alpha website in 1 month.")]),
      post([text(CLIENT_B, "Hi, I'm Bob from Beta Corp. We need a Beta Mobile Portal in 3 months.")])
    ]);

    const contactA = sb.tables.contacts.find((c: any) => c.wa_id === CLIENT_A);
    const contactB = sb.tables.contacts.find((c: any) => c.wa_id === CLIENT_B);

    assert.ok(contactA && contactB, 'both contacts created independently');
    assert.equal(contactA.fields.name, 'Alice');
    assert.equal(contactA.fields.business, 'Alpha Co');
    assert.equal(contactA.service, 'website');

    assert.equal(contactB.fields.name, 'Bob');
    assert.equal(contactB.fields.business, 'Beta Corp');
    assert.equal(contactB.service, 'app');
  });
});
