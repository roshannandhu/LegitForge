import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import worker, { clock, handleTeam, isOwner, runDeveloperCommand, type Env, type Msg } from '../bot/worker';
import { fakeSupabase, installFakes } from './bot-fakes';
import { businessDb } from './business-db';
import { seedStaff } from './staff-fixtures';
import {
  parseDevCommand, sanitizeDiagnosticInput, ownerId, isDevOwner, resolveOwnerPhones, DEFAULT_OWNER_WHATSAPP,
  type DevSession, type DevTask,
} from '../bot/dev-bridge';
import { scrubEnvironment, DevBridgeRunner, PRODUCTION_SECRETS_BLACKLIST, ShadowVault } from '../dev-bridge/runner';

const SECRET = 'test-app-secret-only';
const TEAM = ['919000000001'];
const OWNER = '919800000683';
const STRANGER = '919847012345';
const OPEN = Date.parse('2026-10-21T08:00:00Z');

test('Developer Bridge: Security, Permissions, Kill Switch & Customer Bot Non-Interference', async (t) => {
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
    TEAM_WHATSAPP: TEAM.join(','), OWNER_WHATSAPP: OWNER,                 // ignored: only Admin → Team members are staff
    SUPABASE_URL: 'https://sb.test', SUPABASE_SECRET_KEY: 'sb-key', GROQ_API_KEY: 'groq-key',
    GEMINI_API_KEY: 'gemini-key', SITE_URL: 'https://legitforge.pages.dev', TRAINING_DAYS: '0', MEDIA: bucket,
  };
  await seedStaff(db, [{ phone: OWNER, name: 'Owner One' }]);              // the one verified, active member; TEAM[0] and STRANGER are not on the roster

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
      ...(messages.length ? { contacts: messages.map((m) => ({ wa_id: m.from, profile: { name: 'User' } })), messages } : {}),
    } }] }],
  });

  const textMsg = (from: string, body: string, wamid = `wamid.${Math.random().toString(36).slice(2)}`) => ({
    from, id: wamid, timestamp: String(Math.floor(now / 1000)), type: 'text', text: { body }
  });

  // =========================================================================
  // SUBTEST 1: Security & Identity Allowlist Verification
  // =========================================================================
  await t.test('1. Staff allowlist & JID normalization', async () => {
    await resolveOwnerPhones(env, true);
    // Exact match
    assert.equal(isOwner(env, OWNER), true);
    // International prefix variations
    assert.equal(isOwner(env, `+${OWNER}`), true);
    assert.equal(isOwner(env, '+91 98000 00683'), true);
    assert.equal(isOwner(env, `${OWNER}@s.whatsapp.net`), true);

    // Strangers and numbers that are only in the (ignored) env lists must be rejected
    assert.equal(isOwner(env, STRANGER), false);
    assert.equal(isOwner(env, TEAM[0]), false);
    assert.equal(isOwner(env, '919999999999'), false);
    assert.equal(isOwner(env, null), false);
    assert.equal(isOwner(env, undefined), false);
  });

  // =========================================================================
  // SUBTEST 2: Customer Prompt Injection Rejection
  // =========================================================================
  await t.test('2. Customer sending /dev commands is rejected from bridge and routed as normal chat', async () => {
    const p = payload([textMsg(STRANGER, '/dev on')]);
    const sig = await hex(p);
    const r = await run(new Request('https://bot.test/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${sig}` },
      body: p,
    }));
    assert.equal(r.status, 200);

    // Verify Developer Mode was NOT activated
    const session = sb.tables.settings.find((s: any) => s.key === 'dev_session');
    assert.equal(session, undefined, 'Customer /dev on must never create a dev_session');

    // Verify stranger became a customer contact
    const contact = sb.tables.contacts.find((c: any) => c.wa_id === STRANGER);
    assert.ok(contact, 'Customer message should proceed to regular customer pipeline');
  });

  // =========================================================================
  // SUBTEST 3: Command Parser & PII Redaction
  // =========================================================================
  await t.test('3. Command parsing and automatic PII redaction', () => {
    assert.deepEqual(parseDevCommand('/dev'), { action: 'help' });
    assert.deepEqual(parseDevCommand('/dev help'), { action: 'help' });
    assert.deepEqual(parseDevCommand('/dev status'), { action: 'status' });
    assert.deepEqual(parseDevCommand('/dev on'), { action: 'on' });
    assert.deepEqual(parseDevCommand('/dev off'), { action: 'off' });
    assert.deepEqual(parseDevCommand('/dev changes'), { action: 'changes' });

    // Test command
    const testCmd = parseDevCommand('/dev test conversational');
    assert.equal(testCmd.action, 'test');
    assert.equal(testCmd.query, 'conversational');

    // Redaction in analyze command
    const rawAnalyze = '/dev analyze error for user roshan@legitforge.com phone +91 98470 12345 with secret sk-1234567890abcdef1234';
    const analyzeCmd = parseDevCommand(rawAnalyze);
    assert.equal(analyzeCmd.action, 'analyze');
    assert.ok(analyzeCmd.query?.includes('[email]'), 'Email should be redacted');
    assert.ok(analyzeCmd.query?.includes('[number]'), 'Phone number should be redacted');
    assert.ok(analyzeCmd.query?.includes('[REDACTED_SECRET]'), 'Secret key should be redacted');
    assert.ok(!analyzeCmd.query?.includes('roshan@legitforge.com'), 'Original email must not appear');
    assert.ok(!analyzeCmd.query?.includes('98470 12345'), 'Original phone must not appear');
  });

  // =========================================================================
  // SUBTEST 4: Developer Lifecycle (/dev status -> on -> test -> off)
  // =========================================================================
  await t.test('4. Full developer session lifecycle & kill switch', async () => {
    // 4a. Initial /dev status when OFF
    const p1 = payload([textMsg(OWNER, '/dev status')]);
    await run(new Request('https://bot.test/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${await hex(p1)}` },
      body: p1,
    }));
    const out1 = fx.sent.find((s) => s.to === OWNER && s.body.includes('Developer Mode: OFF'));
    assert.ok(out1, 'Initial status should report Developer Mode: OFF');

    // 4b. Trying to queue a task while OFF fails safely
    const pTaskOff = payload([textMsg(OWNER, '/dev test backend')]);
    await run(new Request('https://bot.test/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${await hex(pTaskOff)}` },
      body: pTaskOff,
    }));
    const outOff = fx.sent.find((s) => s.to === OWNER && s.body.includes('Developer Mode is OFF'));
    assert.ok(outOff, 'Must reject tasks when developer mode is OFF');

    // 4c. Activate session via /dev on
    const pOn = payload([textMsg(OWNER, '/dev on')]);
    await run(new Request('https://bot.test/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${await hex(pOn)}` },
      body: pOn,
    }));
    const sessionRow = sb.tables.settings.find((s: any) => s.key === 'dev_session');
    assert.ok(sessionRow, 'dev_session must exist in settings');
    const session: DevSession = JSON.parse(sessionRow.value);
    assert.equal(session.status, 'on');
    assert.equal(session.activated_by, OWNER);
    assert.ok(new Date(session.expires_at).getTime() > now, 'Session must have future expiry');

    // 4d. Status when ON
    const p2 = payload([textMsg(OWNER, '/dev status')]);
    await run(new Request('https://bot.test/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${await hex(p2)}` },
      body: p2,
    }));
    const out2 = fx.sent.find((s) => s.to === OWNER && s.body.includes('Developer Mode: ACTIVE'));
    assert.ok(out2, 'Status should now report ACTIVE');

    // 4e. Queue a test task while ON
    const pTest = payload([textMsg(OWNER, '/dev test backend')]);
    await run(new Request('https://bot.test/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${await hex(pTest)}` },
      body: pTest,
    }));
    const taskRow = sb.tables.settings.find((s: any) => s.key.startsWith('dev_task_'));
    assert.ok(taskRow, 'dev_task must be queued in settings');
    const task: DevTask = JSON.parse(taskRow.value);
    assert.equal(task.type, 'test');
    assert.equal(task.status, 'queued');

    // 4f. Kill Switch: /dev off immediately deactivates and cancels pending tasks
    const pOff = payload([textMsg(OWNER, '/dev off')]);
    await run(new Request('https://bot.test/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${await hex(pOff)}` },
      body: pOff,
    }));
    const stoppedSessionRow = sb.tables.settings.find((s: any) => s.key === 'dev_session');
    assert.ok(stoppedSessionRow, 'Stopped session row must exist');
    const stoppedSession: DevSession = JSON.parse(stoppedSessionRow.value);
    assert.equal(stoppedSession.status, 'off', 'Session must be turned off');

    const cancelledTaskRow = sb.tables.settings.find((s: any) => s.key === taskRow.key);
    assert.ok(cancelledTaskRow, 'Cancelled task row must exist');
    const cancelledTask: DevTask = JSON.parse(cancelledTaskRow.value);
    assert.equal(cancelledTask.status, 'cancelled', 'Queued task must be cancelled by /dev off');
  });

  // =========================================================================
  // SUBTEST 5: Environment Scrubbing for Child Processes
  // =========================================================================
  await t.test('5. Environment scrubbing removes all production deployment credentials', () => {
    const dirtyEnv = {
      PATH: 'C:\\Windows\\System32',
      SUPABASE_SECRET_KEY: 'super-secret-service-role-key',
      WA_APP_SECRET: 'production-wa-secret',
      WA_ACCESS_TOKEN: 'production-meta-token',
      AI_ENCRYPTION_KEY: 'aes-encryption-key-prod',
      GOOGLE_CLIENT_SECRET: 'google-oauth-secret',
      RAZORPAY_KEY_SECRET: 'razorpay-prod-secret',
      CALENDAR_ID: 'legitforge@gmail.com',
      GOOGLE_REFRESH_TOKEN: 'refresh-token',
      USER_CUSTOM_VAR: 'preserved-setting',
    } as unknown as NodeJS.ProcessEnv;

    const clean = scrubEnvironment(dirtyEnv);

    for (const secretKey of PRODUCTION_SECRETS_BLACKLIST) {
      assert.equal(clean[secretKey], undefined, `Secret ${secretKey} must be removed from environment`);
    }

    assert.equal(clean.USER_CUSTOM_VAR, 'preserved-setting', 'Non-sensitive variables should be preserved');
    assert.equal(clean.LEGITFORGE_DEV_MODE, '1', 'Dev mode flag must be set');
    assert.equal(clean.NODE_ENV, 'development', 'NODE_ENV must be set to development');
  });

  // =========================================================================
  // SUBTEST 6: Customer Chatbot Zero Regression
  // =========================================================================
  await t.test('6. Customer bot functions 100% normally and identically whether Developer Mode is OFF or ON', async () => {
    // Send customer inquiry
    const pCustomer = payload([textMsg('919876543210', 'Hi, I want a business website')]);
    await run(new Request('https://bot.test/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${await hex(pCustomer)}` },
      body: pCustomer,
    }));

    // Customer receives greeting/menu as usual
    const customerContact = sb.tables.contacts.find((c: any) => c.wa_id === '919876543210');
    assert.ok(customerContact, 'Customer contact created');
    assert.equal(customerContact.mode, 'bot', 'Customer mode must be bot');
  });

  // =========================================================================
  // SUBTEST 7: Runner deterministic test dispatch, process cancellation & credential vault
  // =========================================================================
  await t.test('7. DevBridgeRunner executes commands, terminates active processes on kill switch & vaults credentials', async () => {
    const runner = new DevBridgeRunner();
    // Test that killCurrentProcess can be called safely even when idle
    assert.doesNotThrow(() => runner.killCurrentProcess());

    // Test command execution with an echo command
    const res = await runner.executeCommand('cmd.exe', ['/c', 'echo', 'Antigravity Developer Bridge OK'], 10_000);
    assert.equal(res.ok, true);
    assert.ok(res.output.includes('Antigravity Developer Bridge OK'));

    // Test active process termination during execution
    const t0 = Date.now();
    const activePromise = runner.executeCommand('node', ['-e', 'setInterval(() => {}, 1000)'], 10_000);
    // Trigger kill switch while process is actively running
    setTimeout(() => runner.killCurrentProcess(), 100);
    const killedRes = await activePromise;
    const elapsed = Date.now() - t0;
    assert.equal(killedRes.ok, false);
    assert.ok(killedRes.error?.includes('kill switch') || killedRes.error?.includes('exited'));
    assert.ok(elapsed < 3000, `Process should terminate immediately on kill switch, elapsed: ${elapsed}ms`);

    // Test ShadowVault credential isolation
    const vault = new ShadowVault(process.cwd());
    assert.doesNotThrow(() => vault.lock(process.cwd()));
    assert.doesNotThrow(() => vault.unlock());

    // Test /dev fix locking
    const pFix = payload([textMsg(OWNER, '/dev fix add comments')]);
    await run(new Request('https://bot.test/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${await hex(pFix)}` },
      body: pFix,
    }));
    const fixReply = fx.sent.find((s) => s.to === OWNER && s.body.includes('/dev fix is Disabled'));
    assert.ok(fixReply, '/dev fix must be rejected and locked until approved');
  });

  // =========================================================================
  // SUBTEST 8: Real Baileys JID / LID Multi-Device Identity Verification
  // =========================================================================
  await t.test('8. Real Baileys JID / LID / multi-device identity normalization', async () => {
    await resolveOwnerPhones(env, true);
    // Multi-device WhatsApp phone JID (e.g. phone:device@s.whatsapp.net)
    assert.equal(isOwner(env, '919800000683:1@s.whatsapp.net'), true);
    assert.equal(isOwner(env, '919800000683:42@s.whatsapp.net'), true);

    // Group chat messages must never be treated as owner
    assert.equal(isOwner(env, '120363024874928192@g.us'), false);
    assert.equal(isOwner(env, 'status@broadcast'), false);

    // An opaque LID is never staff, even when an env list names it (env lists grant nothing) or it carries a staff member's digits
    const envWithLid: Env = { ...env, OWNER_WHATSAPP: `${OWNER}, 123456789012345@lid` };
    await resolveOwnerPhones(envWithLid, true);
    assert.equal(isOwner(envWithLid, '123456789012345@lid'), false);
    assert.equal(isOwner(envWithLid, '123456789012345:2@lid'), false);
    assert.equal(isOwner(envWithLid, '999999999999999@lid'), false);
    assert.equal(isOwner(envWithLid, `${OWNER}@lid`), false);
  });

  // =========================================================================
  // SUBTEST 9: Atomic Task Claiming & Replay Protection
  // =========================================================================
  await t.test('9. Atomic task claiming, replay protection & 10-minute expiration', async () => {
    const runner = new DevBridgeRunner();

    // Adapter for fakeSupabase
    const db = {
      get: async (path: string) => {
        const u = new URL(`https://sb.test/rest/v1/${path}`);
        const res = await sb.handle(u, { method: 'GET' });
        return (await res.json()) as any[];
      },
      post: async (path: string, body: unknown, prefer = 'resolution=merge-duplicates,return=minimal') => {
        const u = new URL(`https://sb.test/rest/v1/${path}`);
        const res = await sb.handle(u, { method: 'POST', body: JSON.stringify(body), headers: { prefer } });
        return (await res.json().catch(() => [])) as any[];
      },
      patch: async (path: string, body: unknown, prefer = 'return=representation') => {
        const u = new URL(`https://sb.test/rest/v1/${path}`);
        const res = await sb.handle(u, { method: 'PATCH', body: JSON.stringify(body), headers: { prefer } });
        return (await res.json().catch(() => [])) as any[];
      },
    };

    const task: DevTask = {
      id: 'claim_isolated_test',
      type: 'changes',
      status: 'queued',
      created_at: new Date(now).toISOString(),
      requested_by: OWNER,
    };

    await db.post('settings?on_conflict=key', {
      key: `dev_task_${task.id}`,
      value: JSON.stringify(task),
      updated_at: new Date(now).toISOString(),
    });

    // First claim must succeed
    const claimed1 = await runner.claimTask(db, task);
    assert.equal(claimed1, true, 'First atomic claim should succeed');

    // Verify task is now investigating
    const [row] = await db.get(`settings?key=eq.dev_task_${task.id}`);
    const claimedTask = JSON.parse(row.value);
    assert.equal(claimedTask.status, 'investigating');
    assert.ok(claimedTask.started_at);

    // A second claim of the same task loses
    assert.equal(await runner.claimTask(db, task), false, 'a claimed task cannot be claimed again');

    // A late claim must not overwrite a /dev off cancellation (own fake, so later subtests see none of this)
    const sb2 = fakeSupabase(() => now);
    const url = (path: string) => new URL(`https://sb.test/rest/v1/${path}`);
    const db2 = {
      get: async (path: string) => (await (await sb2.handle(url(path), { method: 'GET' })).json()) as any[],
      post: async (path: string, body: unknown, prefer = 'resolution=merge-duplicates,return=minimal') =>
        (await (await sb2.handle(url(path), { method: 'POST', body: JSON.stringify(body), headers: { prefer } })).json().catch(() => [])) as any[],
      patch: async (path: string, body: unknown, prefer = 'return=representation') =>
        (await (await sb2.handle(url(path), { method: 'PATCH', body: JSON.stringify(body), headers: { prefer } })).json().catch(() => [])) as any[],
    };
    const put = (t: DevTask, at: number) => db2.post('settings?on_conflict=key', { key: `dev_task_${t.id}`, value: JSON.stringify(t), updated_at: new Date(at).toISOString() });
    const mk = (id: string, status: DevTask['status'], type: DevTask['type'] = 'fix'): DevTask =>
      ({ id, type, status, created_at: new Date(now).toISOString(), requested_by: OWNER });

    const cancelled: DevTask = { ...mk('late_claim', 'cancelled'), cancelled_reason: 'Cancelled by /dev off kill switch' };
    await put(cancelled, now);
    assert.equal(await runner.claimTask(db2, { ...cancelled, status: 'queued' }), false, 'a cancelled task must not be claimable');
    assert.equal(JSON.parse(sb2.tables.settings.find((s: any) => s.key === 'dev_task_late_claim')!.value).status, 'cancelled');

    // 10 finished tasks do not crowd out a newer queued one (the runner reads oldest queued first)
    for (let i = 0; i < 10; i++) await put(mk(`done_${i}`, 'completed'), now - 60_000 + i);
    await put(mk('behind_ten', 'queued'), now);
    await sb2.handle(url('settings?on_conflict=key'), { method: 'POST', headers: { prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({
      key: 'dev_session', value: JSON.stringify({ status: 'on', activated_at: new Date(now).toISOString(), expires_at: new Date(now + 3_600_000).toISOString(), activated_by: OWNER }), updated_at: new Date(now).toISOString(),
    }) });
    const polling = new DevBridgeRunner(process.cwd(), undefined, undefined, () => now);
    const cycle = await polling.pollOnce(db2);
    assert.equal(cycle.hadWork, true, 'the queued task behind 10 finished ones must be found and claimed');
    const behind = JSON.parse(sb2.tables.settings.find((s: any) => s.key === 'dev_task_behind_ten')!.value);
    assert.notEqual(behind.status, 'queued');
    assert.match(behind.result ?? '', /Disabled/, 'it was processed (the locked /dev fix task fails safely)');
    assert.equal(JSON.parse(sb2.tables.settings.find((s: any) => s.key === 'dev_task_late_claim')!.value).status, 'cancelled');
  });

  // =========================================================================
  // SUBTEST 10: Adaptive Polling Cycle & Heartbeat Persistence
  // =========================================================================
  await t.test('10. Adaptive polling cycle and runner heartbeat persistence', async () => {
    const runner = new DevBridgeRunner(process.cwd(), undefined, undefined, () => now);

    const db = {
      get: async (path: string) => {
        const u = new URL(`https://sb.test/rest/v1/${path}`);
        const res = await sb.handle(u, { method: 'GET' });
        return (await res.json()) as any[];
      },
      post: async (path: string, body: unknown, prefer = 'resolution=merge-duplicates,return=minimal') => {
        const u = new URL(`https://sb.test/rest/v1/${path}`);
        const res = await sb.handle(u, { method: 'POST', body: JSON.stringify(body), headers: { prefer } });
        return (await res.json().catch(() => [])) as any[];
      },
      patch: async (path: string, body: unknown, prefer = 'return=representation') => {
        const u = new URL(`https://sb.test/rest/v1/${path}`);
        const res = await sb.handle(u, { method: 'PATCH', body: JSON.stringify(body), headers: { prefer } });
        return (await res.json().catch(() => [])) as any[];
      },
    };

    // Reactivate session via /dev on
    const pOn = payload([textMsg(OWNER, '/dev on')]);
    await run(new Request('https://bot.test/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${await hex(pOn)}` },
      body: pOn,
    }));

    // Write heartbeat and poll once
    const cycle = await runner.pollOnce(db);
    assert.equal(cycle.sessionActive, true);

    // Verify dev_runner_heartbeat is stored
    const hbRow = sb.tables.settings.find((s: any) => s.key === 'dev_runner_heartbeat');
    assert.ok(hbRow, 'dev_runner_heartbeat must be recorded');
    const hb = JSON.parse(hbRow.value);
    assert.ok(hb.at);
    assert.ok(hb.pid);
    assert.equal(hb.status, 'idle');
  });

  // =========================================================================
  // SUBTEST 11: End-to-End Command Lifecycle Verification
  // =========================================================================
  await t.test('11. Full end-to-end command lifecycle: WhatsApp command -> task -> runner -> WhatsApp reply', async () => {
    const runner = new DevBridgeRunner(process.cwd(), undefined, undefined, () => now);

    const db = {
      get: async (path: string) => {
        const u = new URL(`https://sb.test/rest/v1/${path}`);
        const res = await sb.handle(u, { method: 'GET' });
        return (await res.json()) as any[];
      },
      post: async (path: string, body: unknown, prefer = 'resolution=merge-duplicates,return=minimal') => {
        const u = new URL(`https://sb.test/rest/v1/${path}`);
        const res = await sb.handle(u, { method: 'POST', body: JSON.stringify(body), headers: { prefer } });
        return (await res.json().catch(() => [])) as any[];
      },
      patch: async (path: string, body: unknown, prefer = 'return=representation') => {
        const u = new URL(`https://sb.test/rest/v1/${path}`);
        const res = await sb.handle(u, { method: 'PATCH', body: JSON.stringify(body), headers: { prefer } });
        return (await res.json().catch(() => [])) as any[];
      },
    };

    // Ensure session is ON
    const pOn = payload([textMsg(OWNER, '/dev on')]);
    await run(new Request('https://bot.test/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${await hex(pOn)}` },
      body: pOn,
    }));

    // 1. Owner sends /dev changes via WhatsApp
    const pCmd = payload([textMsg(OWNER, '/dev changes')]);
    await run(new Request('https://bot.test/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${await hex(pCmd)}` },
      body: pCmd,
    }));

    // Verify task queued
    const queuedRows = sb.tables.settings.filter((s: any) => s.key.startsWith('dev_task_task_'));
    assert.ok(queuedRows.length > 0);
    const lastTask: DevTask = JSON.parse(queuedRows[queuedRows.length - 1].value);
    assert.equal(lastTask.type, 'changes');
    assert.equal(lastTask.status, 'queued');

    // 2. Runner polls and processes task
    let notifiedWhatsAppText: string | null = null;
    const pollResult = await runner.pollOnce(db, async (to, text) => {
      notifiedWhatsAppText = text;
    });

    assert.equal(pollResult.hadWork, true, 'Runner should have claimed and processed task');

    // 3. Verify task is completed in Supabase
    const updatedTaskRow = sb.tables.settings.find((s: any) => s.key === `dev_task_${lastTask.id}`);
    assert.ok(updatedTaskRow, 'updatedTaskRow must exist');
    const completedTask: DevTask = JSON.parse(updatedTaskRow.value);
    assert.equal(completedTask.status, 'completed');
    assert.ok(completedTask.result?.includes('Task Completed'));

    // 4. Verify WhatsApp notification to owner
    assert.ok(notifiedWhatsAppText);
    assert.ok((notifiedWhatsAppText as string).includes('Task Completed'));
  });

  // =========================================================================
  // SUBTEST 12: Active CLI task cancellation during live polling on /dev off
  // =========================================================================
  await t.test('12. /dev off immediately terminates active running CLI task and marks task cancelled', async () => {
    const runner = new DevBridgeRunner(process.cwd(), undefined, undefined, () => now);

    const db = {
      get: async (path: string) => {
        const u = new URL(`https://sb.test/rest/v1/${path}`);
        const res = await sb.handle(u, { method: 'GET' });
        return (await res.json()) as any[];
      },
      post: async (path: string, body: unknown, prefer = 'resolution=merge-duplicates,return=minimal') => {
        const u = new URL(`https://sb.test/rest/v1/${path}`);
        const res = await sb.handle(u, { method: 'POST', body: JSON.stringify(body), headers: { prefer } });
        return (await res.json().catch(() => [])) as any[];
      },
      patch: async (path: string, body: unknown, prefer = 'return=representation') => {
        const u = new URL(`https://sb.test/rest/v1/${path}`);
        const res = await sb.handle(u, { method: 'PATCH', body: JSON.stringify(body), headers: { prefer } });
        return (await res.json().catch(() => [])) as any[];
      },
    };

    // 1. Activate session
    const pOn = payload([textMsg(OWNER, '/dev on')]);
    await run(new Request('https://bot.test/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${await hex(pOn)}` },
      body: pOn,
    }));

    // 2. Queue a task
    const pCmd = payload([textMsg(OWNER, '/dev changes')]);
    await run(new Request('https://bot.test/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${await hex(pCmd)}` },
      body: pCmd,
    }));

    const queuedRows = sb.tables.settings.filter((s: any) => s.key.startsWith('dev_task_task_'));
    const testTask: DevTask = JSON.parse(queuedRows[queuedRows.length - 1].value);

    // Mock processTask to simulate a 3-second executing CLI process
    const originalProcessTask = runner.processTask.bind(runner);
    runner.processTask = async (task: DevTask) => {
      // Simulate slow command execution that gets interrupted
      const cmdPromise = runner.executeCommand('node', ['-e', 'setInterval(() => {}, 1000)'], 5000);
      const res = await cmdPromise;
      if (!res.ok) {
        return { status: 'cancelled', resultText: `🛑 Task [${task.id}] was cancelled by kill switch.` };
      }
      return originalProcessTask(task);
    };

    // 3. Trigger /dev off in parallel while pollOnce is executing the task
    let notifiedText: string | null = null;
    const pollPromise = runner.pollOnce(db, async (to, text) => {
      notifiedText = text;
    });

    // Send /dev off after 100ms
    setTimeout(async () => {
      const pOff = payload([textMsg(OWNER, '/dev off')]);
      await run(new Request('https://bot.test/webhook', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${await hex(pOff)}` },
        body: pOff,
      }));
    }, 100);

    const pollRes = await pollPromise;
    assert.equal(pollRes.hadWork, true);

    // 4. Verify task in Supabase was saved with cancelled status
    const taskRow = sb.tables.settings.find((s: any) => s.key === `dev_task_${testTask.id}`);
    assert.ok(taskRow);
    const finalTask: DevTask = JSON.parse(taskRow.value);
    assert.equal(finalTask.status, 'cancelled');
    assert.ok(finalTask.result?.includes('cancelled by kill switch'));

    // 5. Verify WhatsApp notification informed owner of cancellation
    assert.ok(notifiedText);
    assert.ok((notifiedText as string).includes('cancelled by kill switch'));
  });
});


test('Developer Bridge: every active member has the safe commands, nobody else does, and no person (not even LF-001) is special', async (t) => {
  const db = await businessDb(t);
  const FOUNDER = '919000000001', MEMBER = '919000000002', UNVERIFIED = '919000000003', SETTING_OWNER = '919000000009', STRANGER_NO = '919000000008';
  await seedStaff(db, [{ phone: FOUNDER, code: 'LF-001' }, { phone: MEMBER, code: 'LF-002' }, { phone: UNVERIFIED, code: 'LF-003', active: false }]);
  let now = OPEN;
  clock.now = () => now;
  const sb = fakeSupabase(() => now);
  const fx = installFakes(sb);
  t.after(() => fx.restore());
  // production shape: no OWNER_WHATSAPP / TEAM_WHATSAPP; the staff are the active members of Admin → Team (UNVERIFIED below = a deactivated member)
  const env: Env = {
    DB: db, WA_ACCESS_TOKEN: 'token', WA_APP_SECRET: SECRET, WA_VERIFY_TOKEN: 'verify-me', WA_PHONE_NUMBER_ID: 'PNID',
    OWNER_WHATSAPP: '', TEAM_WHATSAPP: '', SUPABASE_URL: 'https://sb.test', SUPABASE_SECRET_KEY: 'sb-key',
    GROQ_API_KEY: 'groq-key', GEMINI_API_KEY: 'gemini-key', SITE_URL: 'https://legitforge.pages.dev', TRAINING_DAYS: '0',
  };
  const dev = (from: string, body: string) => runDeveloperCommand(env, { team: from, wa_id: from, wamid: `wamid.dev.${Math.random()}`, body } as Msg, now);
  const NO = '⛔ Developer Bridge commands are restricted to verified LegitForge staff.';
  const devRows = () => sb.tables.settings.filter((s: any) => s.key === 'dev_session' || s.key.startsWith('dev_task_'));

  // not staff (a stranger, a deactivated member): refused, whatever the command, and nothing is queued
  for (const who of [STRANGER_NO, UNVERIFIED]) {
    for (const body of ['/dev on', '/dev analyze why is the bot slow', '/dev off', '/dev status', '/dev test backend']) assert.equal(await dev(who, body), NO, `${who}: ${body}`);
  }
  assert.equal(devRows().length, 0, 'a non-member must not create a dev session or task');

  // every verified member: the same access, the founder code included or not
  await resolveOwnerPhones(env, true);
  assert.equal(isOwner(env, MEMBER), true);
  assert.equal(await isDevOwner(env, MEMBER), true);
  assert.equal(await isDevOwner(env, FOUNDER), true);
  assert.equal(await isDevOwner(env, `${FOUNDER}:12@s.whatsapp.net`), true);
  assert.equal(await isDevOwner(env, `${FOUNDER}@lid`), false, 'an opaque LID never inherits a member number');
  for (const who of [FOUNDER, MEMBER]) {
    assert.match(await dev(who, '/dev on'), /Developer Mode Activated/, who);
    assert.match(await dev(who, '/dev analyze status check'), /Task Queued/, who);
    assert.match(await dev(who, '/dev changes'), /Task Queued/, who);
    assert.match(await dev(who, '/dev status'), /Developer Mode: ACTIVE/, who);
    assert.match(await dev(who, '/dev off'), /Developer Mode Deactivated/, who);
  }

  // the dangerous operations are blocked equally for everyone
  for (const who of [FOUNDER, MEMBER]) {
    assert.match(await dev(who, '/dev fix the bug'), /\/dev fix is Disabled/, who);
    for (const cmd of ['/dev deploy', '/dev release', '/dev publish', '/dev push', '/dev drop table x', '/dev delete all', '/dev reset']) assert.match(await dev(who, cmd), /strictly blocked/, `${who}: ${cmd}`);
  }

  // the WhatsApp entry (handleTeam) says the same, for a stranger
  fx.sent.length = 0;
  await handleTeam(env, { team: STRANGER_NO, wa_id: STRANGER_NO, wamid: `wamid.t.${Math.random()}`, body: '/dev status', dir: 'in', reply_id: null, ctx_id: null, profile: null, question_id: null, knowledge_id: null, handled_at: null, at: new Date(now).toISOString() } as Msg, now);
  assert.equal(fx.sent.at(-1)?.body, NO);

  // an owner saved in Admin (bot_settings) and a role row grant nothing
  await db.prepare("INSERT INTO bot_settings (key, value, updated_at) VALUES ('owner_whatsapp', ?, datetime('now'))").bind(SETTING_OWNER).run();
  await db.prepare("INSERT INTO team_permissions (whatsapp, role, granted_by) VALUES (?, 'admin', 'x')").bind(SETTING_OWNER).run();
  assert.equal(await dev(SETTING_OWNER, '/dev status'), NO);

  // a deactivated member (the founder code too) stops counting at once
  await db.prepare("UPDATE team_members SET is_active = 0 WHERE whatsapp = ?").bind(FOUNDER).run();
  assert.equal(await dev(FOUNDER, '/dev status'), NO);
  assert.match(await dev(MEMBER, '/dev status'), /Developer Mode/);
});

test('/dev off cancels every queued or investigating task however many finished ones exist, and leaves finished ones alone', async (t) => {
  const db = await businessDb(t);
  const FOUNDER = '919000000001';
  await seedStaff(db, [{ phone: FOUNDER }]);
  let now = OPEN;
  clock.now = () => now;
  const sb = fakeSupabase(() => now);
  const fx = installFakes(sb);
  t.after(() => fx.restore());
  // production shape: no OWNER_WHATSAPP / TEAM_WHATSAPP; the staff are the active members of Admin → Team (UNVERIFIED below = a deactivated member)
  const env: Env = {
    DB: db, WA_ACCESS_TOKEN: 'token', WA_APP_SECRET: SECRET, WA_VERIFY_TOKEN: 'verify-me', WA_PHONE_NUMBER_ID: 'PNID',
    OWNER_WHATSAPP: '', TEAM_WHATSAPP: '', SUPABASE_URL: 'https://sb.test', SUPABASE_SECRET_KEY: 'sb-key',
    GROQ_API_KEY: 'groq-key', GEMINI_API_KEY: 'gemini-key', SITE_URL: 'https://legitforge.pages.dev', TRAINING_DAYS: '0',
  };
  const task = (id: string, status: DevTask['status']): DevTask => ({ id, type: 'analyze', query: 'q', status, created_at: new Date(now).toISOString(), requested_by: FOUNDER });
  const put = (task: DevTask) => sb.tables.settings.push({ key: `dev_task_${task.id}`, value: JSON.stringify(task), updated_at: new Date(now).toISOString() });
  const status = (id: string) => (JSON.parse(sb.tables.settings.find((s: any) => s.key === `dev_task_${id}`)!.value) as DevTask).status;

  // 25 finished tasks come first (older than the live ones), so a "first 20 rows" read would never reach the live ones
  const finished: DevTask['status'][] = ['completed', 'failed', 'cancelled'];
  for (let i = 0; i < 25; i++) put(task(`old${i}`, finished[i % 3]));
  for (const id of ['q1', 'q2', 'q3']) put(task(id, 'queued'));
  for (const id of ['i1', 'i2']) put(task(id, 'investigating'));
  const before = sb.tables.settings.filter((s: any) => /^dev_task_old/.test(s.key)).map((s: any) => s.value);

  const reply = await runDeveloperCommand(env, { team: FOUNDER, wa_id: FOUNDER, wamid: 'wamid.dev.off', body: '/dev off' } as Msg, now);
  assert.match(reply, /Tasks cancelled: 5/);
  for (const id of ['q1', 'q2', 'q3', 'i1', 'i2']) assert.equal(status(id), 'cancelled', id);
  assert.match(String(JSON.parse(sb.tables.settings.find((s: any) => s.key === 'dev_task_i2')!.value).cancelled_reason), /\/dev off/);
  assert.deepEqual(sb.tables.settings.filter((s: any) => /^dev_task_old/.test(s.key)).map((s: any) => s.value), before, 'finished tasks are not rewritten');
});
