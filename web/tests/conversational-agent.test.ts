import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import worker, { clock, type Env } from '../bot/worker';
import { TEXT, DETAILS, fill } from '../bot/text';
import { forgetGateway } from '../bot/io';
import { fakeSupabase, installFakes, type Responder } from './bot-fakes';
import { seedStaff } from './staff-fixtures';

type Row = Record<string, any>;
const SECRET = 'test-app-secret-only';
const TEAM = ['919000000001', '919000000002'];
const CLIENT = '919811111111', CLIENT2 = '919822222222';
const OPEN = Date.parse('2026-10-14T05:30:00Z');     // Wednesday 11:00 IST: open
const MIN = 60_000;

test('Conversational AI Agent: intelligent dialogue, memory, second enquiries, urgent complaints & zero robotic loops', async (t) => {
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
  // the team is Admin → Team (D1): active, verified members; none reachable = none active
  await seedStaff(db, TEAM.map((phone, i) => ({ phone, name: `Member ${i + 1}` })));
  const teamOn = (on: boolean) => db.exec(`UPDATE team_members SET is_active = ${on ? 1 : 0}`);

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
    sb.state.down = false;
    now = OPEN;
    await db.exec('DELETE FROM leads');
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
      ...(messages.length ? { contacts: messages.map((m) => ({ wa_id: m.from, profile: { name: TEAM.includes(m.from) ? 'Team' : 'Ravi' } })), messages } : {}),
    } }] }],
  });

  const post = async (messages: Row[], phone = 'PNID') => {
    const body = payload(messages, phone);
    return run(new Request('https://bot.test/webhook', { method: 'POST', headers: { 'x-hub-signature-256': `sha256=${await hex(body)}` }, body }));
  };

  const ts = () => String(Math.floor(now / 1000));
  const text = (from: string, body: string) => ({ from, id: `wamid.in.${++n}`, timestamp: ts(), type: 'text', text: { body } });
  const tap = (from: string, id: string, kind: 'list_reply' | 'button_reply' = 'list_reply', title = 'x') =>
    ({ from, id: `wamid.in.${++n}`, timestamp: ts(), type: 'interactive', interactive: { type: kind, [kind]: { id, title } } });
  const to = (who: string) => fx.sent.filter((s) => s.to === who);
  const last = (who: string) => to(who).at(-1)!;
  const teamGot = (member: string, needle: string) => to(member).filter((s) => s.body.includes(needle)).at(-1);
  const contact = (who = CLIENT) => sb.tables.contacts.find((c) => c.wa_id === who)!;
  const lead = (who = CLIENT) => db.prepare('SELECT * FROM leads WHERE phone = ?').bind(`+${who}`).first<Row>();
  const allLeads = (who = CLIENT) => db.prepare('SELECT * FROM leads WHERE phone = ? ORDER BY created_at ASC').bind(`+${who}`).all<Row>();
  const teamHi = () => post(TEAM.map((m) => text(m, 'hi')));

  /** Helper to complete a full enquiry in Manglish or English */
  const completeEnquiry = async (who = CLIENT, lang = 'mg') => {
    await post([text(who, 'Hi')]);
    await post([tap(who, 'svc:website')]);
    await post([tap(who, `lang:${lang}`)]);
    await post([text(who, 'Ravi Kumar')]);
    await post([text(who, 'Ravi Bakery')]);
    await post([text(who, 'Oru website cakes order cheyyan')]);
    await post([tap(who, 'skip:details', 'button_reply')]);
    await post([tap(who, 'skip:refs', 'button_reply')]);
    await post([tap(who, 'tl:0', 'button_reply')]);
    assert.equal(contact(who).step, 'done', 'enquiry is fully completed');
  };

  await t.test('1. Casual greetings ("Hi", "Helloo") on a completed enquiry greet back warmly without adding notes', async () => {
    await reset();
    await teamHi();
    await completeEnquiry(CLIENT, 'mg');

    // Send "Helloo"
    await post([text(CLIENT, 'Helloo')]);
    const reply = last(CLIENT).body;
    assert.equal(reply, TEXT.mg.greetBack, 'greets back warmly in Manglish');
    assert.ok(!reply.includes(TEXT.mg.noted), 'never emits robotic noted reply');

    // Verify lead notes in D1 were NOT polluted with "Helloo"
    const row = await lead(CLIENT);
    assert.doesNotMatch(row?.message ?? '', /Helloo/, 'lead message was not corrupted with greeting');
    assert.equal(contact(CLIENT).fields.notes, undefined, 'no notes added on contact');

    // Send "Hi"
    await post([text(CLIENT, 'Hi')]);
    assert.equal(last(CLIENT).body, TEXT.mg.greetBack, 'replies with greetBack again');
    assert.doesNotMatch((await lead(CLIENT))?.message ?? '', /Hi/, 'lead message remains clean');
  });

  await t.test('2. "wait cheyy" on mid-brief and completed enquiry pauses politely without corrupting brief fields', async () => {
    await reset();
    await teamHi();

    // Test mid-brief
    await post([text(CLIENT, 'Hi')]);
    await post([tap(CLIENT, 'svc:website')]);
    await post([tap(CLIENT, 'lang:mg')]);
    assert.equal(contact(CLIENT).step, 'name');

    // Customer says "wait cheyy" while bot is asking for name
    await post([text(CLIENT, 'wait cheyy')]);
    assert.equal(last(CLIENT).body, TEXT.mg.wait, 'reassures client to take their time');
    assert.equal(contact(CLIENT).step, 'name', 'step remains at name');
    assert.equal(contact(CLIENT).fields.name, undefined, 'name was not set to wait cheyy');

    // Customer gives name now
    await post([text(CLIENT, 'Anand')]);
    assert.equal(contact(CLIENT).fields.name, 'Anand');
    assert.equal(contact(CLIENT).step, 'business');

    // Complete the brief
    await post([text(CLIENT, 'Anand Spices')]);
    await post([text(CLIENT, 'Export ecommerce store')]);
    await post([tap(CLIENT, 'skip:details', 'button_reply')]);
    await post([tap(CLIENT, 'skip:refs', 'button_reply')]);
    await post([tap(CLIENT, 'tl:0', 'button_reply')]);
    assert.equal(contact(CLIENT).step, 'done');

    // Customer says "wait cheyy" on completed enquiry
    await post([text(CLIENT, 'wait cheyy')]);
    assert.equal(last(CLIENT).body, TEXT.mg.wait, 'acknowledges wait on completed enquiry');
    assert.doesNotMatch((await lead(CLIENT))?.message ?? '', /wait cheyy/, 'notes untouched');
  });

  await t.test('3. Status inquiry ("Ente website status entha?") reports real status truthfully without notes or hallucinations', async () => {
    await reset();
    await teamHi();

    // 3a. Mid-brief status inquiry: must NOT claim under review, but prompt to complete brief
    await post([text('919833333333', 'Hi')]);
    await post([tap('919833333333', 'svc:website')]);
    await post([tap('919833333333', 'lang:en')]);
    assert.equal(contact('919833333333').step, 'name');
    await post([text('919833333333', 'what is the project status?')]);
    assert.ok(to('919833333333').some((m) => m.body.includes(TEXT.en.statusMidBrief)), 'mid-brief client told details are still being collected');

    // 3b. Completed brief: factual SLA review message
    await completeEnquiry(CLIENT, 'mg');
    await post([text(CLIENT, 'Ente website status entha?')]);
    let reply = last(CLIENT).body;
    assert.equal(reply, TEXT.mg.statusDone, 'reports truthful lead review status');
    assert.ok(!reply.includes(TEXT.mg.noted), 'never says noted');
    assert.doesNotMatch((await lead(CLIENT))?.message ?? '', /status entha/, 'status inquiry was not saved as note');

    // 3c. Quoted status: reflects sent quotation
    const leadRow = await lead(CLIENT);
    await db.prepare("UPDATE leads SET status = 'quoted' WHERE id = ?").bind(leadRow!.id).run();
    await post([text(CLIENT, 'status entha?')]);
    assert.equal(last(CLIENT).body, TEXT.mg.statusQuoted, 'reports quotation sent awaiting confirmation');

    // 3d. Human takeover / contacted status
    await db.prepare("UPDATE leads SET status = 'contacted' WHERE id = ?").bind(leadRow!.id).run();
    await post([text(CLIENT, 'status?')]);
    assert.equal(last(CLIENT).body, TEXT.mg.statusHuman, 'reports team member assigned');

    // 3e. English completed inquiry
    await post([text(CLIENT2, 'Hi')]);
    await post([tap(CLIENT2, 'svc:app')]);
    await post([tap(CLIENT2, 'lang:en')]);
    await post([text(CLIENT2, 'Alex')]);
    await post([text(CLIENT2, 'Alex Logistics')]);
    await post([text(CLIENT2, 'Fleet dispatch tracking app')]);
    await post([tap(CLIENT2, 'skip:details', 'button_reply')]);
    await post([tap(CLIENT2, 'skip:refs', 'button_reply')]);
    await post([tap(CLIENT2, 'tl:0', 'button_reply')]);

    await post([text(CLIENT2, 'project status')]);
    assert.equal(last(CLIENT2).body, TEXT.en.statusDone, 'English client gets factual review SLA');
    assert.doesNotMatch((await lead(CLIENT2))?.message ?? '', /project status/);
  });

  await t.test('4. Second project enquiry ("Enikku vere oru project und") creates a separate lead without overwriting earlier project', async () => {
    await reset();
    await teamHi();
    await completeEnquiry(CLIENT, 'mg');

    const firstLead = await lead(CLIENT);
    assert.ok(firstLead?.id, 'first lead exists in D1');
    assert.equal(firstLead.service, 'Website');
    assert.match(firstLead.message, /Ravi Bakery/);
    const firstLeadId = firstLead.id;

    // Customer says they have another project
    await post([text(CLIENT, 'Enikku vere oru project und')]);
    assert.ok(last(CLIENT).body.includes('Website') || to(CLIENT).some((m) => m.ids?.some((id: string) => id.startsWith('svc:'))), 'presents service menu for new project');
    assert.equal(contact(CLIENT).step, 'service', 'step transitioned to service');
    assert.notEqual(contact(CLIENT).lead_id, firstLeadId, 'new distinct lead_id generated');
    assert.ok(contact(CLIENT).fields.prev_leads?.includes(firstLeadId), 'previous lead archived in prev_leads');
    assert.equal(contact(CLIENT).fields.name, 'Ravi Kumar', 'remembered customer name');

    // Pick new service: mobile app
    await post([tap(CLIENT, 'svc:app')]);
    assert.equal(contact(CLIENT).step, 'business');
    await post([text(CLIENT, 'Ravi Delivery App')]);
    await post([text(CLIENT, 'Mobile app for delivery drivers')]);
    await post([tap(CLIENT, 'skip:details', 'button_reply')]);
    await post([tap(CLIENT, 'skip:refs', 'button_reply')]);
    await post([tap(CLIENT, 'tl:1', 'button_reply')]);
    assert.equal(contact(CLIENT).step, 'done', 'second enquiry completed');

    // Verify D1 has BOTH separate leads intact
    const leads = (await allLeads(CLIENT)).results;
    assert.equal(leads.length, 2, 'two distinct leads saved for same customer phone number');
    assert.equal(leads[0].id, firstLeadId, 'first lead unchanged');
    assert.equal(leads[0].service, 'Website', 'first lead service intact');
    assert.equal(leads[1].service, 'Web app', 'second lead service correctly saved');
    assert.match(leads[1].message, /Ravi Delivery App/, 'second lead has its own requirements');
  });

  await t.test('5. Pricing inquiry ("Rate ethra?") consultatively explains custom quotes & offers call, never inventing numbers', async () => {
    await reset();
    await teamHi();
    await completeEnquiry(CLIENT, 'mg');

    await post([text(CLIENT, 'Rate ethra?')]);
    const reply = last(CLIENT).body;
    assert.equal(reply, TEXT.mg.price, 'explains custom quote and asks about scheduling call');
    assert.ok(last(CLIENT).ids?.includes('call:y'), 'presents call buttons');
    assert.ok(!/\b(₹|\$|rupees|inr|\d{4,})\b/i.test(reply), 'never hallucinated fixed price numbers');
    assert.doesNotMatch((await lead(CLIENT))?.message ?? '', /Rate ethra/, 'price question was not saved as note');
  });

  await t.test('6. Urgent complaint verifies alert delivery: notifies team if reachable, queues and marks hot if unreachable', async () => {
    await reset();
    await teamHi();
    await completeEnquiry(CLIENT, 'mg');

    // 6a. Reachable team: sends alert and acknowledges directly
    fx.sent.length = 0;
    await post([text(CLIENT, 'Team enne contact cheythilla')]);
    assert.equal(last(CLIENT).body, TEXT.mg.complaint, 'sincerely apologizes and confirms team alerted');
    assert.doesNotMatch((await lead(CLIENT))?.message ?? '', /contact cheythilla/);

    const teamAlerts = fx.sent.filter((s) => TEAM.includes(s.to));
    assert.ok(teamAlerts.length >= 1, 'team was alerted');
    assert.ok(teamAlerts.some((a) => a.body.includes('URGENT') || a.body.includes('waiting for contact')), 'alert is high priority urgent');
    assert.ok(teamAlerts.some((a) => a.body.includes(CLIENT)), 'includes client contact number');

    // 6b. Deduplication within 15 min window
    const alertCountBefore = teamAlerts.length;
    now += 2 * MIN;
    await post([text(CLIENT, 'Nobody called me yet')]);
    assert.equal(last(CLIENT).body, TEXT.mg.complaint, 'reassures client again');
    const alertCountAfter = fx.sent.filter((s) => TEAM.includes(s.to)).length;
    assert.equal(alertCountAfter, alertCountBefore, 'deduplicated: team not spammed within 15-minute window');

    // 6c. Unreachable team (e.g. no team configured / delivery fails): queues urgent alert and marks lead hot
    await reset();
    await teamOn(false); // No reachable team members
    await completeEnquiry(CLIENT2, 'mg');
    await post([text(CLIENT2, 'Nobody contacted me')]);
    assert.equal(last(CLIENT2).body, TEXT.mg.complaintQueued, 'transparently tells client alert is in urgent priority queue');
    const lead2 = await lead(CLIENT2);
    assert.equal(lead2?.score, 'hot', 'lead score promoted to hot in D1');
    await teamOn(true); // Restore
  });

  await t.test('7. Completed-enquiry fallback: casual messages on AI failure do NOT save as notes, but substantive additions DO', async () => {
    await reset();
    await teamHi();
    await completeEnquiry(CLIENT, 'mg');

    // AI is down (500)
    fx.state.ai = () => 500;

    // 7a. Casual message on completed enquiry ("alright cool")
    await post([text(CLIENT, 'alright cool')]);
    assert.equal(last(CLIENT).body, TEXT.mg.sameProject, 'replies politely asking what they want to add or ask');
    assert.doesNotMatch(last(CLIENT).body, new RegExp(TEXT.mg.noted), 'never says noted for casual message');
    let row = await lead(CLIENT);
    assert.doesNotMatch(row?.message ?? '', /alright cool/, 'casual text was NOT saved as project notes');

    // 7b. Substantive requirement addition ("Website-il online UPI payment integration venam")
    await post([text(CLIENT, 'Website-il online UPI payment integration venam')]);
    assert.equal(last(CLIENT).body, TEXT.mg.noted, 'confirms addition for the team');

    // Verify requirement is properly recorded in D1 lead
    row = await lead(CLIENT);
    assert.match(row?.message ?? '', /Notes:.*online UPI payment integration venam/, 'substantive requirement appended to lead notes in D1');
  });

  await t.test('8. Multi-dialect coverage across Hinglish, Tanglish, and Kanglish', async () => {
    await reset();
    await teamHi();

    // Hinglish (hg)
    await post([text('919800000001', 'Hi')]);
    await post([tap('919800000001', 'svc:website')]);
    await post([tap('919800000001', 'lang:hg')]);
    await post([text('919800000001', 'wait karo')]);
    assert.equal(last('919800000001').body, TEXT.hg.wait, 'Hinglish wait acknowledgment');

    // Tanglish (tg)
    await post([text('919800000002', 'Hi')]);
    await post([tap('919800000002', 'svc:website')]);
    await post([tap('919800000002', 'lang:tg')]);
    await post([text('919800000002', 'oru nimisham')]);
    assert.equal(last('919800000002').body, TEXT.tg.wait, 'Tanglish wait acknowledgment');

    // Kanglish (kg)
    await post([text('919800000003', 'Hi')]);
    await post([tap('919800000003', 'svc:website')]);
    await post([tap('919800000003', 'lang:kg')]);
    await post([text('919800000003', 'ondu nimisha')]);
    assert.equal(last('919800000003').body, TEXT.kg.wait, 'Kanglish wait acknowledgment');
  });

  await t.test('9. Exact sequential failed WhatsApp conversation: tests the exact 9-turn sequence with state, memory and note assertions', async () => {
    await reset();
    await teamHi();

    // Setup: Customer has completed an initial enquiry
    await completeEnquiry(CLIENT, 'mg');
    const firstLead = await lead(CLIENT);
    assert.ok(firstLead, 'first lead exists in D1');
    const firstLeadId = firstLead.id;
    const initialNotes = firstLead.message;

    // 1. "I need to change my project"
    await post([text(CLIENT, 'I need to change my project')]);
    assert.equal(last(CLIENT).body, TEXT.mg.changeProjectPrompt, 'prompts for change details or new project choice');
    assert.equal((await lead(CLIENT))?.message, initialNotes, 'Turn 1: notes never modified');
    assert.equal(contact(CLIENT).fields.last_prompt, 'change_details', 'records prompt context');

    // 2. "I want one more quotation"
    await post([text(CLIENT, 'I want one more quotation')]);
    assert.equal(last(CLIENT).body, TEXT.mg.quoteClarify, 'prompts whether quotation is for current or new project');
    assert.ok(last(CLIENT).ids?.includes('ret:new') && last(CLIENT).ids?.includes('ret:same'), 'offers clear project choice buttons');
    assert.equal((await lead(CLIENT))?.message, initialNotes, 'Turn 2: notes never modified');
    assert.equal(contact(CLIENT).fields.last_prompt, 'quote_choice', 'records quote choice context');

    // 3. "Puthiyath" (Malayalam for "New one")
    await post([text(CLIENT, 'Puthiyath')]);
    assert.ok(to(CLIENT).some((m) => m.body.includes(TEXT.mg.newEnquiry)), 'initiates fresh enquiry flow');
    const allLeadsAfter = (await allLeads(CLIENT)).results;
    assert.equal(allLeadsAfter.length, 2, 'second lead created in D1 while first lead is safely preserved');
    assert.deepEqual(contact(CLIENT).fields.prev_leads, [firstLeadId], 'first lead safely preserved in customer memory');
    assert.equal(contact(CLIENT).step, 'service', 'reset to service step for new enquiry');

    // 4. "Language maattanam" (Malayalam for "Need to change language")
    await post([text(CLIENT, 'Language maattanam')]);
    assert.equal(contact(CLIENT).step, 'language', 'step switched to language');
    assert.equal(contact(CLIENT).fields.resume, 'service', 'pending service step remembered');
    assert.ok(last(CLIENT).ids?.some((id) => id.startsWith('lang:')), 'language selection list offered');

    // 5. "English"
    await post([text(CLIENT, 'English')]);
    assert.equal(contact(CLIENT).lang, 'en', 'language updated to English');
    assert.equal(contact(CLIENT).step, 'service', 'pending service step successfully resumed');
    assert.ok(!contact(CLIENT).fields.resume, 'resume field cleared');
    assert.ok(last(CLIENT).ids?.some((id) => id.startsWith('svc:')), 'service menu presented in English');

    // 6. "Can we talk in English?"
    await post([text(CLIENT, 'Can we talk in English?')]);
    assert.equal(contact(CLIENT).lang, 'en', 'language preserved in English');
    assert.equal(contact(CLIENT).step, 'service', 'preserved in service step');
    assert.ok(to(CLIENT).some((m) => m.body.includes(fill(TEXT.en.langSet, { lang: 'English' }))), 'confirms language in English');

    // 7. "Are you there?"
    await post([text(CLIENT, 'Are you there?')]);
    assert.equal(last(CLIENT).body, TEXT.en.presence, 'reassures client with presence message');
    assert.equal(contact(CLIENT).step, 'service', 'preserves conversation step');

    // 8. "Yes" (Ambiguous confirmation)
    await post([text(CLIENT, 'Yes')]);
    assert.equal(last(CLIENT).body, TEXT.en.affirmClarify, 'asks for clarification instead of guessing or executing destructive actions');
    assert.equal(contact(CLIENT).step, 'service', 'step preserved');
    assert.ok(!contact(CLIENT).fields.call_at, 'never automatically booked call');
    assert.ok(contact(CLIENT).wa_id, 'never deleted data');

    // 9. "Please tell me about my project"
    await post([text(CLIENT, 'Please tell me about my project')]);
    const finalReply = last(CLIENT).body;
    assert.ok(finalReply.includes(TEXT.en.statusDone), 'reports truthful D1 database record status for client lead');
    assert.ok(!finalReply.includes(TEXT.en.noted), 'never says noted for status check');
    assert.doesNotMatch(finalReply, /\b\d+%\b/, 'never hallucinates percentage completion');

    // Verify first lead in D1 was never overwritten or corrupted
    const preservedFirstLead = await db.prepare('SELECT * FROM leads WHERE id = ?').bind(firstLeadId).first<Row>();
    assert.equal(preservedFirstLead?.message, initialNotes, 'first lead details and notes remain 100% intact');
  });

  await t.test('10. Complete realistic sales conversation with beginner customer: Q&A -> advice -> pricing -> requirements -> team availability -> booking', async () => {
    await reset();
    await teamHi();
    const blank = { name: '', business: '', need_en: '', detail_en: '', timeline: '', question_en: '', commitment: false, price: false, mood: 'calm', abusive: false };

    // Turn 1: Beginner customer reaches out with educational question
    fx.state.ai = (task) => {
      if (task === 'extract') {
        return {
          ...blank,
          kind: 'question',
          question_en: 'What is the difference between a static website and a dynamic website?',
          question_category: 'educational',
        };
      }
      if (task === 'answer') {
        return {
          answer: 'A static website has fixed pages that look the same for all visitors (great for portfolios and brochures). A dynamic website has interactive features like live bookings, user logins, and databases.',
          answer_en: 'A static website has fixed pages that look the same for all visitors (great for portfolios and brochures). A dynamic website has interactive features like live bookings, user logins, and databases.',
        };
      }
      return 500;
    };

    await post([text(CLIENT, "Hi Legit Forge, I want a website for my business, but what's the difference between a static website and a dynamic website?")]);
    const reply1 = last(CLIENT).body;
    assert.match(reply1, /static website has fixed pages/i, 'explains static website simply');
    assert.match(reply1, /dynamic website has interactive features/i, 'explains dynamic website simply');
    assert.equal(sb.tables.questions.filter((q) => q.status === 'pending').length, 0, 'zero questions escalated to admin for general concepts');

    // Turn 2: Consultative feature recommendations for travel agency
    fx.state.ai = (task) => {
      if (task === 'extract') {
        return {
          ...blank,
          kind: 'question',
          business: 'Horizon Tours',
          service: 'website',
          question_en: 'What kind of website should I build for a travel agency?',
          question_category: 'consultative_advice',
        };
      }
      if (task === 'answer') {
        return {
          answer: 'For a travel agency, we suggest a package-listing website showcasing your tour packages with clear enquiry options and WhatsApp buttons. You can also add online booking and payment gateway later if needed.',
          answer_en: 'For a travel agency, we suggest a package-listing website showcasing your tour packages with clear enquiry options and WhatsApp buttons. You can also add online booking and payment gateway later if needed.',
        };
      }
      return 500;
    };

    await post([text(CLIENT, 'I run a travel agency called Horizon Tours. What kind of website should I build?')]);
    const reply2 = last(CLIENT).body;
    assert.match(reply2, /package-listing website/i, 'recommends tour package features');
    assert.match(reply2, /WhatsApp/i, 'suggests direct enquiry options');
    assert.equal(sb.tables.questions.filter((q) => q.status === 'pending').length, 0, 'consultative advice not escalated to admin');

    // Turn 3: Pricing inquiry without hallucinated numbers
    fx.state.ai = (task) => {
      if (task === 'extract') {
        return {
          ...blank,
          kind: 'question',
          price: true,
          question_en: 'How much will it cost?',
          question_category: 'company_fact',
        };
      }
      return 500;
    };

    await post([text(CLIENT, 'How much will it cost?')]);
    const reply3 = last(CLIENT).body;
    assert.ok(reply3.includes(TEXT.en.price), 'explains custom written quote after short call');
    assert.ok(last(CLIENT).ids?.includes('call:y'), 'offers call buttons');
    assert.doesNotMatch(reply3, /\b(₹|\$|rupees|inr|\d{4,})\b/i, 'never promises or hallucinates fixed price numbers');

    // Turn 4: Client confirms requirements and contact details
    fx.state.ai = (task) => {
      if (task === 'extract') {
        return {
          ...blank,
          kind: 'answer',
          name: 'Sarah Mathew',
          business: 'Horizon Tours',
          need_en: 'Travel agency website with package listings and WhatsApp enquiry',
        };
      }
      return 500;
    };

    await post([text(CLIENT, 'My name is Sarah Mathew. I want a travel agency website with package listings and WhatsApp enquiry.')]);
    assert.equal(contact(CLIENT).fields.name, 'Sarah Mathew', 'saves client name');
    assert.equal(contact(CLIENT).fields.business, 'Horizon Tours', 'saves business name');
    assert.match(contact(CLIENT).fields.need ?? '', /package listings/i, 'saves confirmed requirement');

    // Turn 5: Client agrees to call
    await post([tap(CLIENT, 'call:y', 'button_reply')]);
    assert.ok(last(CLIENT).ids?.includes('how:meet'), 'offers Google Meet option');

    // Turn 6: Client chooses Google Meet
    await post([tap(CLIENT, 'how:meet', 'button_reply')]);
    assert.equal(last(CLIENT).body, TEXT.en.callSoon, 'informs client team will arrange soon');
    assert.equal(contact(CLIENT).fields.meeting_status, 'awaiting_team_availability', 'meeting marked pending, NOT confirmed prematurely');
    assert.ok(!contact(CLIENT).fields.team_confirmed_slot, 'no fake meet link or confirmed slot before team confirmation');

    // Verify team availability poll was generated with stable ID, real IST dates, assigned recipient, and 4-hour expiry
    const teamPoll = contact(CLIENT).fields.team_meeting_poll;
    assert.ok(teamPoll, 'team meeting poll generated');
    assert.ok(teamPoll.slots.length > 0, 'has real candidate time slots');
    assert.ok(Date.parse(teamPoll.expires_at) > now, 'poll has valid 4-hour future expiry');
    const teamAlert = teamGot(TEAM[0], 'wants a Google Meet: please arrange the time with them');
    assert.ok(teamAlert, 'team WhatsApp alerted with meeting request');

    // Turn 7: Team member confirms availability via poll tap
    const slotChosen = teamPoll.slots[0];
    const slotMinutes = Math.round(slotChosen / MIN);
    await post([tap(TEAM[0], `tslot:${contact(CLIENT).code}:${slotMinutes}`, 'button_reply')]);

    // Verify status transitioned to options_proposed and client gets slot confirmation button
    assert.equal(contact(CLIENT).fields.meeting_status, 'options_proposed', 'meeting status transitioned to options_proposed');
    assert.equal(contact(CLIENT).fields.team_confirmed_slot, slotChosen, 'confirmed slot stored');
    const clientSlotBtn = last(CLIENT);
    assert.ok(clientSlotBtn.ids?.includes(`slot:${slotMinutes}`), 'client receives slot confirmation button');

    // Turn 8: Customer confirms the proposed slot
    // Set up real calendar mock response
    const calendarEnv = { GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gsecret', GOOGLE_REFRESH_TOKEN: 'grefresh', CALENDAR_ID: 'legitforge@gmail.com' };
    Object.assign(env, calendarEnv);
    fx.state.calendar.events = [];
    try {
      await post([tap(CLIENT, `slot:${slotMinutes}`, 'button_reply')]);

      // Verify calendar reservation succeeded and meeting marked confirmed
      assert.equal(contact(CLIENT).fields.meeting_status, 'confirmed', 'meeting status transitioned to confirmed');
      assert.equal(fx.state.calendar.events.length, 1, 'calendar event created with valid reservation');
      assert.ok(fx.state.calendar.events[0].hangoutLink, 'real meet link created');
      assert.ok(sb.tables.calls[0]?.meet, 'stored meet link in calls table');

      // Verify both customer and team notified
      assert.ok(to(CLIENT).some((m) => m.body.includes('Done! Your call is booked')), 'customer notified with confirmed reservation');
      assert.ok(to(TEAM[0]).some((m) => m.body.includes('call booked')), 'team notified with confirmed reservation');

      // Verify lead stored with full brief in D1
      const finalLead = await lead(CLIENT);
      assert.ok(finalLead, 'lead saved in D1');
      assert.equal(finalLead.name, 'Sarah Mathew');
      assert.match(finalLead.message, /Horizon Tours/);
      assert.match(finalLead.message, /package listings/i);
    } finally {
      for (const k of Object.keys(calendarEnv)) delete (env as any)[k];
    }
  });

  await t.test('11. Interrupted conversation: customer asks technical question halfway through requirements, bot answers and resumes exact step without skipping or repeating', async () => {
    await reset();
    await teamHi();
    const blank = { name: '', business: '', need_en: '', detail_en: '', timeline: '', question_en: '', commitment: false, price: false, mood: 'calm', abusive: false };

    // 1. Initial greeting and step selection
    await post([text(CLIENT, 'Hi')]);
    await post([tap(CLIENT, 'svc:website')]);
    await post([tap(CLIENT, 'lang:en')]);
    assert.equal(contact(CLIENT).step, 'name', 'bot asks for name');

    // 2. Customer provides name
    await post([text(CLIENT, 'Rahul Nair')]);
    assert.equal(contact(CLIENT).fields.name, 'Rahul Nair');
    assert.equal(contact(CLIENT).step, 'business', 'bot asks for business');

    // 3. Customer provides business
    await post([text(CLIENT, 'Kerala Spices Hub')]);
    assert.equal(contact(CLIENT).fields.business, 'Kerala Spices Hub');
    assert.equal(contact(CLIENT).step, 'need', 'bot asks for project need');
    assert.ok(last(CLIENT).body.includes(TEXT.en.need), 'bot asks project need question');

    // 4. Halfway through, customer interrupts with an educational technical question at step 'need'
    fx.state.ai = (task) => {
      if (task === 'extract') {
        return {
          ...blank,
          kind: 'question',
          question_en: 'What is a payment gateway and how does online checkout work on a website?',
          question_category: 'educational',
        };
      }
      if (task === 'answer') {
        return {
          answer: 'A payment gateway securely connects your website to banks and UPI apps (like Razorpay, Stripe, and UPI) to process customer payments and transfer funds to your account.',
          answer_en: 'A payment gateway securely connects your website to banks and UPI apps (like Razorpay, Stripe, and UPI) to process customer payments and transfer funds to your account.',
        };
      }
      return 500;
    };

    await post([text(CLIENT, 'What is a payment gateway and how does online checkout work on a website?')]);
    const interruptionReply = last(CLIENT).body;

    // Bot must answer the question immediately
    assert.match(interruptionReply, /Razorpay, Stripe, and UPI/i, 'answers technical question about payments');
    // And immediately re-ask the exact current step question (need) without skipping or restarting
    assert.ok(interruptionReply.includes(TEXT.en.need), 'resumes exact step without skipping to details or restarting');
    assert.equal(contact(CLIENT).step, 'need', 'step remains strictly at need');
    assert.equal(contact(CLIENT).fields.need, undefined, 'question was not stored as the project requirement');

    // 5. Customer now provides their actual project requirement
    fx.state.ai = (task) => {
      if (task === 'extract') {
        return {
          ...blank,
          kind: 'answer',
          need_en: 'E-commerce spice store with product catalog, cart, and UPI payment integration',
        };
      }
      return 500;
    };

    await post([text(CLIENT, 'An e-commerce spice store with product catalog, cart, and UPI payment integration')]);

    // Verify requirement is properly recorded and bot advances to next step (details)
    assert.match(contact(CLIENT).fields.need ?? '', /spice store/i, 'records true project need');
    assert.equal(contact(CLIENT).step, 'details', 'step advances cleanly to details after answering');
    assert.ok(last(CLIENT).body.includes(DETAILS.en.website), 'asks website details without skipping or repeating');
  });
  await t.test('12. Signed webhook keeps requirements, pricing and meeting preference from one substantive customer message', async () => {
    await reset();
    await teamHi();
    await post([text(CLIENT, 'Hi')]);
    await post([tap(CLIENT, 'svc:website')]);
    await post([tap(CLIENT, 'lang:en')]);
    const message = 'I am Ravi. I have a travel agency. I need a website for tour packages with online booking. How much will it cost and can we talk tomorrow?';
    fx.state.ai = (task) => task === 'extract' ? {
      kind: 'answer', target_lang: '', service: 'website', name: 'Ravi', business: 'Travel agency', need_en: 'Travel agency website with tour packages and online booking',
      detail_en: '', timeline: '', question_en: 'How much will it cost and can we talk tomorrow?', commitment: false, price: true, mood: 'calm', abusive: false,
      question_category: 'company_fact', intents: ['requirements', 'pricing', 'meeting'], meeting_preference: 'tomorrow', next_field: 'payment_gateway',
      requirements: [
        { field_key: 'business_type', value: 'Travel agency', state: 'requested', evidence: 'I have a travel agency' },
        { field_key: 'site_goal', value: 'online_booking', state: 'requested', evidence: 'online booking' },
        { field_key: 'package_listings', value: 'true', state: 'requested', evidence: 'tour packages' },
        { field_key: 'booking_workflow', value: 'true', state: 'requested', evidence: 'online booking' },
      ],
    } : 500;
    const response = await post([text(CLIENT, message)]);
    assert.equal(response.status, 200);
    const c = contact(CLIENT);
    assert.match(c.fields.need, /packages.*booking/i, 'real scope survives meeting and price routing');
    assert.equal(c.fields.business, 'Travel agency');
    assert.equal(c.fields.timeline, undefined, 'meeting tomorrow does not become a launch deadline');
    assert.equal(c.fields.meeting_preference, 'tomorrow');
    assert.notEqual(c.fields.meeting_status, 'confirmed', 'interest in a call does not confirm a booking');
    assert.ok(c.fields.project_id, 'actual Worker pins a CRM project');
    const requirements = await db.prepare('SELECT field_key, field_value FROM project_requirements WHERE project_id = ?').bind(c.fields.project_id).all<Row>();
    const values = Object.fromEntries(requirements.results.map((row) => [row.field_key, row.field_value]));
    assert.equal(values.booking_workflow, 'true');
    assert.equal(values.package_listings, 'true');
    assert.equal(values.payment_gateway, undefined, 'related suggestions are not confirmed scope');
    assert.ok(to(CLIENT).slice(-4).some((sent) => /scope|quote|cost|price/i.test(sent.body)), 'addresses pricing');
    assert.ok(to(CLIENT).slice(-4).some((sent) => /call|meet|tomorrow/i.test(sent.body)), 'also addresses the meeting');
  });

  await t.test('13. Worker persists n8n requirements against the active service schema', async () => {
    await reset();
    await teamHi();
    await post([text(CLIENT, 'Hi')]);
    await post([tap(CLIENT, 'svc:n8n')]);
    await post([tap(CLIENT, 'lang:en')]);
    const message = 'I am Maya, from Maya Studio. When a website form arrives, send the details to Google Sheets and email the sales team.';
    fx.state.ai = (task) => task === 'extract' ? {
      kind: 'answer', target_lang: '', service: 'n8n', name: 'Maya', business: 'Maya Studio', need_en: 'Website form to Google Sheets and sales email workflow',
      detail_en: '', timeline: '', question_en: '', commitment: false, price: false, mood: 'calm', abusive: false,
      question_category: 'none', intents: ['requirements'], meeting_preference: '', next_field: 'execution_volume',
      requirements: [
        { field_key: 'workflow_trigger', value: 'Website form submission', state: 'requested', evidence: 'When a website form arrives' },
        { field_key: 'connected_apps', value: 'Website form, Google Sheets, email', state: 'requested', evidence: 'Google Sheets and email' },
        { field_key: 'workflow_actions', value: 'Save the details and email the sales team', state: 'requested', evidence: 'send the details to Google Sheets and email the sales team' },
      ],
    } : 500;
    await post([text(CLIENT, message)]);
    const c = contact(CLIENT);
    assert.equal(c.service, 'n8n');
    const requirements = await db.prepare('SELECT field_key, field_value FROM project_requirements WHERE project_id = ?').bind(c.fields.project_id).all<Row>();
    assert.deepEqual(new Set(requirements.results.map((row) => row.field_key)), new Set(['workflow_trigger', 'connected_apps', 'workflow_actions']));
    assert.ok(fx.aiBodies.some((body) => body.includes('workflow_trigger') && body.includes('error_handling')), 'active n8n schema reaches the actual AI prompt');
  });

  await t.test('14. Natural correction replaces the current project payment requirement and retains audit history', async () => {
    await reset();
    await teamHi();
    await completeEnquiry(CLIENT, 'en');
    const c = contact(CLIENT);
    const base = { target_lang: '', service: 'website', name: '', business: '', need_en: '', detail_en: '', timeline: '', question_en: '', commitment: false, price: false,
      mood: 'calm', abusive: false, question_category: 'none', meeting_preference: '', next_field: '' };
    fx.state.ai = (task) => task === 'extract' ? { ...base, kind: 'add_requirement', need_en: 'Online payments', intents: ['requirements'],
      requirements: [{ field_key: 'payment_gateway', value: 'true', state: 'requested', evidence: 'online payment' }] } : 500;
    await post([text(CLIENT, 'Please include online payment for orders')]);
    fx.state.ai = (task) => task === 'extract' ? { ...base, kind: 'correct_requirement', intents: ['correction'],
      requirements: [
        { field_key: 'payment_gateway', value: 'false', state: 'rejected', evidence: 'remove online payment' },
        { field_key: 'enquiry_channel', value: 'WhatsApp', state: 'requested', evidence: 'only WhatsApp enquiries' },
      ] } : 500;
    await post([text(CLIENT, 'Actually remove online payment, I only WhatsApp enquiries')]);
    const requirement = await db.prepare("SELECT field_value, state FROM project_requirements WHERE project_id = ? AND field_key = 'payment_gateway'").bind(contact(CLIENT).fields.project_id).first<Row>();
    assert.equal(requirement?.field_value, 'false', 'payment scope is replaced instead of merely appending a note');
    assert.equal(requirement?.state, 'rejected');
    const history = await db.prepare("SELECT before_state, after_state FROM audit_events WHERE target_id = ? AND action_type = 'requirement_update' ORDER BY id").bind(`${c.fields.project_id}_payment_gateway`).all<Row>();
    assert.equal(history.results.length, 2, 'both original request and correction have evidence');
    assert.equal(JSON.parse(history.results.at(-1)!.before_state).value, 'true');
  });
});
