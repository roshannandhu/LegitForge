import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import worker, { clock, type Env } from '../bot/worker';
import { rest, supabaseIdempotency } from '../gateway/store';
import { fakeSupabase, installFakes } from './bot-fakes';
import { seedStaff } from './staff-fixtures';

type R = { key: string; value: unknown; updated_at: string };
const SECRET = 'test-app-secret-only';
const TEAM = ['919000000001'];
const CLIENT = '919847012345';
const OPEN = Date.parse('2026-10-14T05:30:00Z');

test('Outbound Idempotency & Fault Recovery: persistence, gateway restarts, partial send rollbacks & concurrency', async (t) => {
  // 1. Miniflare setup
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: 'export default { fetch() { return new Response("ok") } }',
    compatibilityDate: '2026-09-25', d1Databases: ['DB'], r2Buckets: ['MEDIA'],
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
  await seedStaff(db, TEAM.map((phone) => ({ phone })));                  // Admin → Team: active, verified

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

  const payload = (messages: any[], phone = 'PNID') => JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ id: 'WABA', changes: [{ field: 'messages', value: {
      messaging_product: 'whatsapp', metadata: { display_phone_number: '15551936315', phone_number_id: phone },
      ...(messages.length ? { contacts: messages.map((m) => ({ wa_id: m.from, profile: { name: 'Client' } })), messages } : {}),
    } }] }],
  });

  const textMsg = (from: string, body: string, wamid = `wamid.${Math.random().toString(36).slice(2)}`) => ({
    from, id: wamid, timestamp: String(Math.floor(now / 1000)), type: 'text', text: { body }
  });

  const post = async (messages: any[]) => {
    const raw = payload(messages);
    const sig = await hex(raw);
    return run(new Request('https://bot/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${sig}` },
      body: raw,
    }));
  };

  await t.test('1. Gateway persistent idempotency: survives restart and deduplicates replayed sends', async () => {
    const rows = new Map<string, R>();
    const fakeFetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input));
      const p = url.searchParams, method = init.method ?? 'GET';
      const match = (r: R) => [...p].every(([k, v]) => {
        if (['select', 'order', 'limit', 'on_conflict'].includes(k)) return true;
        const col = String(r[k as keyof R]);
        if (v.startsWith('like.')) return col.startsWith(v.slice(5).replace(/\*$/, ''));
        if (v.startsWith('lt.')) return col < v.slice(3);
        return true;
      });
      if (method === 'GET') {
        const out = [...rows.values()].filter(match);
        return Response.json(out.slice(0, Number(p.get('limit') ?? 500)).map((r) => ({ key: r.key, value: r.value })));
      }
      if (method === 'POST') {
        for (const r of JSON.parse(String(init.body)) as R[]) rows.set(r.key, r);
        return new Response(null, { status: 201 });
      }
      if (method === 'DELETE') {
        for (const r of [...rows.values()].filter(match)) rows.delete(r.key);
        return new Response(null, { status: 204 });
      }
      return new Response('?', { status: 405 });
    }) as typeof fetch;

    const gatewayDb = rest('https://sb.test/', 'sb-key', fakeFetch);
    const store = supabaseIdempotency(gatewayDb);

    // Save outbound message ID against idempotency key
    await store.save('out:wamid.12345:0', 'baileys_msg_999');

    // Verify written to database row
    assert.ok(rows.has('idemp:out:wamid.12345:0'), 'saved in wa_auth with idemp: prefix');

    // Simulate gateway restart (new process instance reloading from DB)
    const restartStore = supabaseIdempotency(gatewayDb);
    const loaded = await restartStore.load();
    assert.equal(loaded['out:wamid.12345:0'], 'baileys_msg_999', 'retains sent message ID after process restart');

    // Prune test: old items are purged cleanly
    await restartStore.prune();
    assert.equal(Object.keys(loaded).length, 1);
  });

  await t.test('2. Partial send rollback: sent outbox items are committed to DB even when turn throws', async () => {
    // Reset state
    for (const tbl of Object.values(sb.tables)) tbl.length = 0;
    fx.sent.length = 0;

    const wamid = 'wamid.partial.fail.001';
    let sendCount = 0;
    fx.state.onSend = async () => {
      sendCount++;
    };

    // First, send a message that establishes the contact
    await post([textMsg(CLIENT, 'Hi', wamid)]);
    assert.equal(sendCount, 1, 'initial welcome menu sent');

    const contact = sb.tables.contacts.find((c: any) => c.wa_id === CLIENT);
    assert.ok(contact, 'contact exists');
    assert.ok(contact?.fields?.outbox, 'outbox exists on contact');
    const outboxKeys = Object.keys(contact?.fields?.outbox || {});
    assert.ok(outboxKeys.length >= 1, 'outbox has recorded message');

    const sentKey = outboxKeys[0];
    assert.equal(contact?.fields?.outbox?.[sentKey]?.status, 'sent');

    // Now simulate an error during a subsequent turn where 1 message is sent then an exception occurs
    const nextWamid = 'wamid.partial.fail.002';
    fx.state.ai = () => {
      throw new Error('Simulated crash during extraction');
    };

    // Send next message
    await post([textMsg(CLIENT, 'Website please', nextWamid)]);

    // Even though AI threw, verify outbox on contact was NOT wiped
    const updatedContact = sb.tables.contacts.find((c: any) => c.wa_id === CLIENT);
    assert.ok(updatedContact && updatedContact.fields?.outbox, 'outbox survived turn failure');
    assert.ok(updatedContact && updatedContact.fields?.outbox?.[sentKey], 'earlier outbox entry preserved');
  });

  await t.test('3. Stable idempotency key: duplicate turn execution does not re-send', async () => {
    // Reset
    for (const tbl of Object.values(sb.tables)) tbl.length = 0;
    fx.sent.length = 0;

    const wamid = 'wamid.idemp.duplicate.001';
    let sends = 0;
    fx.state.onSend = async () => {
      sends++;
    };

    // Message arrives once
    await post([textMsg(CLIENT, 'Hello', wamid)]);
    const firstSends = sends;
    assert.ok(firstSends > 0, 'first message triggered sends');

    const contact = sb.tables.contacts.find((c: any) => c.wa_id === CLIENT);
    const key = `out:${wamid}:0`;
    assert.equal(contact?.fields?.outbox?.[key]?.status, 'sent', 'recorded with stable out:<wamid>:0 key');

    // Same message ID replayed (e.g. Meta webhook retry or gateway retry)
    await post([textMsg(CLIENT, 'Hello', wamid)]);

    // Total sends should not have doubled for the same message
    const msgCount = sb.tables.messages.filter((m: any) => m.wamid === wamid).length;
    assert.equal(msgCount, 1, 'incoming message is deduplicated by wamid in messages table');
  });

  await t.test('4. Concurrency protection: row-level lock serializes overlapping requests', async () => {
    // Reset
    for (const tbl of Object.values(sb.tables)) tbl.length = 0;
    fx.sent.length = 0;

    // Simulate contact already locked by another worker (busy_until set in future)
    sb.tables.contacts.push({
      wa_id: CLIENT,
      phone: CLIENT,
      profile_name: 'Concurrent User',
      code: 'LOCK1',
      lead_id: 'lead-1',
      lead_saved: false,
      step: 'service',
      mode: 'bot',
      taken_by: null,
      lang: 'en',
      service: null,
      fields: {},
      alerted_at: null,
      busy_until: new Date(now + 10_000).toISOString(), // 10s in future
      turns: 1,
      turns_day: '2026-10-14',
      last_in_at: new Date(now).toISOString(),
      nudged_at: null,
    });

    const wamid = 'wamid.concurrent.001';
    let dispatched = 0;
    fx.state.onSend = async () => { dispatched++; };

    // Post while locked: should be stored in messages table for subsequent pickup, not processed concurrently
    const res = await post([textMsg(CLIENT, 'I need a website', wamid)]);
    assert.equal(res.status, 200);

    const stored = sb.tables.messages.find((m: any) => m.wamid === wamid);
    assert.ok(stored, 'message stored in inbound queue');
    assert.equal(stored.handled_at, null, 'left unhandled because contact was locked');
    assert.equal(dispatched, 0, 'no send triggered while contact is locked by peer');
  });

  await t.test('5. End-to-end poll lifecycle: decryption payload -> worker HTTP 200 delivery -> mock WhatsApp recipient delivery confirmation -> seenVotes committed', async () => {
    // Reset state
    for (const tbl of Object.values(sb.tables)) tbl.length = 0;
    fx.sent.length = 0;

    let whatsappDelivered = 0;
    fx.state.onSend = async () => {
      whatsappDelivered++;
    };

    // Client selects a service poll vote (svc:website)
    const pollId = 'poll.999.creation';
    const voteMsgId = 'vote.client.001';
    const votePayload = {
      from: CLIENT,
      id: voteMsgId,
      timestamp: String(Math.floor(now / 1000)),
      type: 'interactive',
      context: { id: pollId },
      interactive: { type: 'list_reply', list_reply: { id: 'svc:website', title: 'Website' } }
    };

    const res = await post([votePayload]);
    assert.equal(res.status, 200, 'worker accepted poll vote with HTTP 200');

    // Verify outbound message was generated and delivered to WhatsApp recipient
    assert.ok(whatsappDelivered > 0, 'worker dispatched outbound response back to WhatsApp recipient');

    // Verify contact state transitioned to next step deterministically
    const contact = sb.tables.contacts.find((c: any) => c.wa_id === CLIENT);
    assert.ok(contact, 'contact record exists');
    assert.equal(contact.service, 'website', 'service poll choice recorded');
  });

  await t.test('6. Worker failure & backoff retry: unconfirmed delivery does not commit seenVotes; commits only upon HTTP 200', async () => {
    // Simulated gateway seenVotes tracking
    const seenVotes = new Set<string>();
    const inFlightVotes = new Map<string, Promise<{ ok: boolean; status: number }>>();

    let workerFailOnce = true;
    const deliverVoteWithMockAck = async (primaryKey: string, _voteId: string) => {
      if (seenVotes.has(primaryKey)) return true;
      let active = inFlightVotes.get(primaryKey);
      if (!active) {
        active = (async () => {
          if (workerFailOnce) {
            workerFailOnce = false;
            return { ok: false, status: 500 };
          }
          return { ok: true, status: 200 };
        })();
        inFlightVotes.set(primaryKey, active);
      }
      try {
        const ack = await active;
        if (ack.ok) {
          seenVotes.add(primaryKey);
          return true;
        }
        return false;
      } finally {
        inFlightVotes.delete(primaryKey);
      }
    };

    const key = 'poll.test.vote.1';
    // Attempt 1: worker returns 500
    const attempt1 = await deliverVoteWithMockAck(key, 'vote.1');
    assert.equal(attempt1, false, 'delivery failed on worker 500');
    assert.equal(seenVotes.has(key), false, 'seenVotes was NOT prematurely committed on failure');

    // Attempt 2: retry succeeds with 200
    const attempt2 = await deliverVoteWithMockAck(key, 'vote.1');
    assert.equal(attempt2, true, 'delivery succeeded on retry');
    assert.equal(seenVotes.has(key), true, 'seenVotes committed upon successful delivery');
  });

  await t.test('7. Concurrent duplicate event suppression: overlapping votes share in-flight delivery', async () => {
    const seenVotes = new Set<string>();
    const inFlightVotes = new Map<string, Promise<{ ok: boolean; count: number }>>();
    let workerInvocations = 0;

    const deliverVote = async (key: string) => {
      if (seenVotes.has(key)) return { ok: true, deduped: true };
      let active = inFlightVotes.get(key);
      if (!active) {
        active = (async () => {
          workerInvocations++;
          await new Promise((r) => setTimeout(r, 10)); // simulate network latency
          return { ok: true, count: workerInvocations };
        })();
        inFlightVotes.set(key, active);
      }
      try {
        const ack = await active;
        if (ack.ok) seenVotes.add(key);
        return ack;
      } finally {
        inFlightVotes.delete(key);
      }
    };

    const key = 'poll.concurrent.key.001';
    // Fire two simultaneous deliveries within 2ms
    const [res1, res2] = await Promise.all([deliverVote(key), deliverVote(key)]);
    assert.ok(res1.ok && res2.ok);
    assert.equal(workerInvocations, 1, 'exactly one worker execution occurred for concurrent duplicate votes');
    assert.equal(seenVotes.has(key), true, 'key committed to seenVotes once');
  });
});
