import test from 'node:test';
import assert from 'node:assert/strict';
import { businessDb } from './business-db';
import { fakeSupabase, installFakes, type Responder } from './bot-fakes';
import worker, { clock, type Env } from '../bot/worker';
import { TEXT, fill, signagePrice } from '../bot/text';
import { forgetGateway } from '../bot/io';
import { publishServicePackage, unpublishServicePackage } from '../lib/business-admin';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const SECRET = 'test-app-secret-only';
const OWNER = '919000000001';
const CLIENT = '919811111111', CLIENT2 = '919822222222', CLIENT3 = '919833333333', CLIENT4 = '919844444444', CLIENT5 = '919855555555';
const OPEN = Date.parse('2026-10-14T05:30:00Z');     // Wednesday 11:00 IST: open
const blank = { name: '', business: '', need_en: '', detail_en: '', timeline: '', question_en: '', commitment: false, price: false, mood: 'calm', abusive: false };
const WEB_STATIC = '• Static Website: ₹15,000–₹25,000';       // the seeded draft package, once published

/** A customer asking what it costs: only packages that are published AND approved may be quoted, as an estimate, with the call offer. */
test('Customer price questions: published + approved package ranges as an estimate; drafts, other services and AI never', async (t) => {
  const db = await businessDb(t);
  await db.prepare("INSERT INTO team_members (id, slug, name, role, id_code, bio, whatsapp, is_active, whatsapp_verified_at) VALUES ('f', 'founder', 'Roshan', 'Founder', 'LF-001', 'Bio', ?, 1, '2026-10-01T00:00:00.000Z')").bind(OWNER).run();
  let now = OPEN;
  clock.now = () => now;
  const sb = fakeSupabase(() => now);
  const fx = installFakes(sb);
  forgetGateway();
  t.after(() => { fx.restore(); forgetGateway(); });
  // production shape: no OWNER_WHATSAPP / TEAM_WHATSAPP; the team is D1 (the founder, LF-001)
  const env: Env = {
    DB: db, WA_ACCESS_TOKEN: 'token', WA_APP_SECRET: SECRET, WA_VERIFY_TOKEN: 'verify-me', WA_PHONE_NUMBER_ID: 'PNID',
    OWNER_WHATSAPP: '', TEAM_WHATSAPP: '', SUPABASE_URL: 'https://sb.test', SUPABASE_SECRET_KEY: 'sb-key',
    GROQ_API_KEY: 'groq-key', GEMINI_API_KEY: 'gemini-key', SITE_URL: 'https://legitforge.pages.dev', TRAINING_DAYS: '0',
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
    const res = await worker.fetch(new Request('https://bot.test/webhook', { method: 'POST', headers: { 'x-hub-signature-256': `sha256=${await hex(body)}` }, body }), env, { waitUntil: (p: Promise<unknown>) => { waits.push(p); } });
    await Promise.all(waits);
    return res;
  };
  const text = (from: string, body: string) => ({ from, id: `wamid.in.${++n}`, timestamp: String(Math.floor(now / 1000)), type: 'text', text: { body } });
  const tap = (from: string, id: string, kind: 'list_reply' | 'button_reply' = 'list_reply') =>
    ({ from, id: `wamid.in.${++n}`, timestamp: String(Math.floor(now / 1000)), type: 'interactive', interactive: { type: kind, [kind]: { id, title: 'x' } } });
  const to = (who: string) => fx.sent.filter((s) => s.to === who);
  const last = (who: string) => to(who).at(-1)!;
  /** Menu, a service and a language: the client is at the name question. */
  const toName = async (who: string, service: string, lang = 'en') => { await post([text(who, 'Hi')]); await post([tap(who, `svc:${service}`)]); await post([tap(who, `lang:${lang}`)]); };
  const priceQuestions = () => sb.tables.questions.filter((q) => q.kind === 'price');
  const ask = async (who: string, service: string, lang = 'en', words = 'How much will it cost?') => {
    await toName(who, service, lang);
    await post([text(who, words)]);
    return last(who);
  };
  const noRupees = (who: string) => assert.ok(!to(who).some((m) => /₹/.test(m.body)), `no ₹ figure was sent to ${who}`);
  const pkg = (id: string) => db.prepare('SELECT is_published, approval_status FROM service_packages WHERE id = ?').bind(id).first<Row>();

  // 1. The seeded packages are all drafts: no number, the usual answer and call offer
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM service_packages WHERE is_published = 1').first<Row>())?.n, 0, 'every seeded package starts as a draft');
  let offer = await ask(CLIENT, 'website');
  assert.equal(offer.body, TEXT.en.price, 'drafts only: the fixed written quote after a call');
  assert.deepEqual(offer.ids, ['call:y', 'call:n']);
  noRupees(CLIENT);
  assert.equal(priceQuestions().length, 1, 'the question is still logged for the team');

  // 2. Publish one package (the existing publish function): that exact range, as an estimate, with the call offer
  await publishServicePackage(db, OWNER, 'LF-PKG-WEB-STATIC', 'owner');
  offer = await ask(CLIENT2, 'website');
  assert.equal(offer.body, `${fill(TEXT.en.priceRange, { list: WEB_STATIC })}\n\n${TEXT.en.price}`);
  assert.match(offer.body, /Static Website: ₹15,000–₹25,000/);
  assert.match(offer.body, /estimate/i, 'clearly an estimate');
  assert.ok(offer.body.endsWith(TEXT.en.price), 'with the short-call offer for a fixed written quote');
  assert.equal(offer.type, 'button');
  assert.deepEqual(offer.ids, ['call:y', 'call:n']);
  assert.ok(!/Animated|E-Commerce|45,000|75,000/.test(offer.body), 'the other (draft) website packages are not shown');
  assert.equal(priceQuestions().length, 2, 'the question is logged for the team exactly as before');
  assert.equal(priceQuestions().at(-1)!.wa_id, CLIENT2);

  // 3. A Malayalam client gets the Malayalam template, the same numbers
  offer = await ask(CLIENT3, 'website', 'ml');
  assert.equal(offer.body, `${fill(TEXT.ml.priceRange, { list: WEB_STATIC })}\n\n${TEXT.ml.price}`);
  assert.match(offer.body, /[ഀ-ൿ]/, 'in Malayalam');
  assert.match(offer.body, /₹15,000–₹25,000/);

  // 4. Another service's package is never shown; a published one for another service does not leak in
  offer = await ask(CLIENT4, 'app');
  assert.equal(offer.body, TEXT.en.price, 'no published web app package: no number, and not the website one');
  noRupees(CLIENT4);
  await publishServicePackage(db, OWNER, 'LF-PKG-APP-CUSTOM', 'owner');
  offer = await ask(CLIENT5, 'app');
  assert.match(offer.body, /Custom Web Application: ₹60,000–₹1,50,000/);
  assert.ok(!/Static Website|15,000–₹25,000/.test(offer.body), "the website package is not the app's");

  // 5. A package published but not approved (retired / draft with the flag set) is never shown
  await db.prepare("UPDATE service_packages SET approval_status = 'draft' WHERE id = 'LF-PKG-WEB-STATIC'").run();
  assert.deepEqual(await pkg('LF-PKG-WEB-STATIC'), { is_published: 1, approval_status: 'draft' });
  offer = await ask('919800000001', 'website');
  assert.equal(offer.body, TEXT.en.price, 'published but not approved: not quoted');
  await db.prepare("UPDATE service_packages SET approval_status = 'approved' WHERE id = 'LF-PKG-WEB-STATIC'").run();

  // 6. A question the AI read as a price gets the same answer (during the brief)
  const priced: Responder = (task) => (task === 'extract' ? { ...blank, kind: 'question', question_en: 'How much for a website?', price: true } : 500);
  fx.state.ai = priced;
  const who6 = '919800000002';
  offer = await ask(who6, 'website', 'en', 'I run Ravi Bakery in Feroke and need a website. What will it cost?');
  assert.match(offer.body, /Static Website: ₹15,000–₹25,000/, 'the AI-read price question (during the brief)');
  assert.ok(offer.body.endsWith(TEXT.en.price));
  assert.deepEqual(offer.ids, ['call:y', 'call:n']);
  fx.state.ai = (() => 500) as Responder;

  // 6b. ...and after the brief is complete (the core path needs no AI), the AI-read price question again
  const who6b = '919800000005';
  await toName(who6b, 'website');
  for (const a of ['Ravi Kumar', 'Ravi Bakery, cakes in Feroke', 'A website where people can order cakes', 'About 4 pages, no domain yet', 'I like ravibakes.example']) await post([text(who6b, a)]);
  await post([tap(who6b, 'tl:0', 'button_reply')]);
  fx.sent.length = 0;
  fx.state.ai = priced;
  await post([text(who6b, 'I have a second shop too. What will it cost?')]);
  fx.state.ai = (() => 500) as Responder;
  offer = last(who6b);
  assert.match(offer.body, /Static Website: ₹15,000–₹25,000/, 'after the brief');
  assert.ok(offer.body.endsWith(TEXT.en.price));

  // 7. Unpublish: back to today's answer
  await unpublishServicePackage(db, OWNER, 'LF-PKG-WEB-STATIC', 'owner');
  offer = await ask('919800000003', 'website');
  assert.equal(offer.body, TEXT.en.price);

  // 7b. A published row the formatter cannot read (bad currency code) never blocks the call offer
  await db.prepare("UPDATE service_packages SET is_published = 1, approval_status = 'approved', currency = 'rupees' WHERE id = 'LF-PKG-WEB-STATIC'").run();
  offer = await ask('919800000006', 'website');
  assert.equal(offer.body, TEXT.en.price, 'the plain written-quote answer and call offer instead');
  assert.deepEqual(offer.ids, ['call:y', 'call:n']);

  // 8. MR Signage keeps its per-screen model (a bare range would hide "per screen per month")
  await publishServicePackage(db, OWNER, 'LF-PKG-SIGNAGE-MR', 'owner');
  await toName('919800000004', 'signage');
  await post([text('919800000004', 'How much will it cost?')]);
  assert.ok(to('919800000004').some((m) => m.body.includes(signagePrice('en')!)), 'the published per-screen model');
  noRupees('919800000004');
});
