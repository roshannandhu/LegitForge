#!/usr/bin/env node
/** LegitForge WhatsApp AI Developer Bridge — Standalone Laptop Runner
 *
 * Usage:
 *   node dev-bridge/runner.mjs
 *   npm run dev:bridge
 *
 * Runs locally on the authorized business owner's Windows laptop.
 * Performs adaptive outbound polling against Supabase `settings` for queued tasks.
 * Executes Antigravity CLI with official --sandbox and relays results to WhatsApp.
 */

import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DevBridgeRunner, resolveAgyBinary, restoreLeftoverVaults, ShadowVault } from './runner.ts';

// A crash or kill mid-task leaves the secret files in TEMP: put them back before loadEnv() looks for them
restoreLeftoverVaults(process.cwd());

// 1. Load configuration from gateway/.env, .dev.vars, or environment
function loadEnv() {
  const env = { ...process.env };
  const envFiles = ['gateway/.env', '.dev.vars', '.env.local', '.env'];
  for (const file of envFiles) {
    if (existsSync(file)) {
      try {
        const text = readFileSync(file, 'utf8');
        for (const line of text.split('\n')) {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('#')) continue;
          const idx = trimmed.indexOf('=');
          if (idx > 0) {
            const key = trimmed.slice(0, idx).trim();
            const val = trimmed.slice(idx + 1).trim().replace(/^['"]|['"]$/g, '');
            if (!env[key]) env[key] = val;
          }
        }
      } catch {}
    }
  }
  return env;
}

const config = loadEnv();
const SUPABASE_URL = config.SUPABASE_URL;
const SUPABASE_SECRET_KEY = config.SUPABASE_SECRET_KEY;
const WA_APP_SECRET = config.WA_APP_SECRET || '';
const GATEWAY_PORT = Number(config.PORT || 8790);

if (!SUPABASE_URL || !SUPABASE_SECRET_KEY) {
  console.error('❌ Error: Missing SUPABASE_URL or SUPABASE_SECRET_KEY. Check gateway/.env or .dev.vars.');
  process.exit(1);
}

function sbAuthHeaders(key) {
  const trimmed = (key || '').trim();
  if (!trimmed) return {};
  const isJwt = trimmed.startsWith('eyJ') && trimmed.split('.').length === 3;
  const headers = { apikey: trimmed };
  if (isJwt) headers.authorization = `Bearer ${trimmed}`;
  return headers;
}
const authHeaders = sbAuthHeaders(SUPABASE_SECRET_KEY);

// 2. Supabase PostgREST Adapter
const db = {
  get: async (path) => {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
      headers: {
        ...authHeaders,
        accept: 'application/json',
      },
    });
    if (!res.ok) return [];
    return res.json().catch(() => []);
  },
  post: async (path, body, prefer = 'resolution=merge-duplicates,return=minimal') => {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
      method: 'POST',
      headers: {
        ...authHeaders,
        'content-type': 'application/json',
        prefer,
      },
      body: JSON.stringify(body),
    });
    return res.json().catch(() => []);
  },
  patch: async (path, body, prefer = 'return=representation') => {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
      method: 'PATCH',
      headers: {
        ...authHeaders,
        'content-type': 'application/json',
        prefer,
      },
      body: JSON.stringify(body),
    });
    return res.json().catch(() => []);
  },
};

// 3. WhatsApp Notification via local Baileys Gateway
async function notifyWhatsApp(to, text) {
  if (!WA_APP_SECRET) {
    console.warn('⚠️ WA_APP_SECRET not configured; skipping WhatsApp notification.');
    return;
  }

  const payload = JSON.stringify({
    messaging_product: 'whatsapp',
    to: to.replace(/\D/g, ''),
    type: 'text',
    text: { body: text },
  });

  const hmac = createHmac('sha256', WA_APP_SECRET).update(payload).digest('hex');

  try {
    const res = await fetch(`http://localhost:${GATEWAY_PORT}/send`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': `sha256=${hmac}`,
      },
      body: payload,
    });

    if (res.ok) {
      console.log(`[dev-bridge] 📲 WhatsApp response sent to +${to}`);
    } else {
      console.warn(`[dev-bridge] ⚠️ WhatsApp notification gateway returned ${res.status}`);
    }
  } catch (err) {
    console.warn(`[dev-bridge] ⚠️ Could not reach Baileys gateway at http://localhost:${GATEWAY_PORT}:`, err.message);
  }
}

// 4. Initialize Runner Instance
const agyPath = resolveAgyBinary();
const runner = new DevBridgeRunner(process.cwd(), agyPath);

console.log('====================================================');
console.log(' LegitForge WhatsApp AI Developer Bridge Runner');
console.log('====================================================');
console.log(`• Host:        ${process.env.COMPUTERNAME || 'Windows Laptop'} (PID: ${process.pid})`);
console.log(`• agy.exe:     ${agyPath}`);
console.log(`• Supabase:    ${SUPABASE_URL}`);
console.log(`• Gateway:     http://localhost:${GATEWAY_PORT}`);
console.log(`• Sandbox:     Enforced (--sandbox + --mode plan)`);
console.log(`• /dev fix:    LOCKED (Safety Directive)`);
console.log('====================================================\n');

let isRunning = true;

// Graceful shutdown
async function shutdown() {
  if (!isRunning) return;
  isRunning = false;
  console.log('\n[dev-bridge] Shutting down runner...');
  runner.killCurrentProcess();
  new ShadowVault(process.cwd()).unlock();
  try {
    await db.post('settings?on_conflict=key', {
      key: 'dev_runner_heartbeat',
      value: JSON.stringify({
        at: new Date().toISOString(),
        hostname: process.env.COMPUTERNAME || 'Windows Laptop',
        pid: process.pid,
        status: 'offline',
      }),
      updated_at: new Date().toISOString(),
    }, 'resolution=merge-duplicates,return=minimal');
  } catch {}
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// 5. Adaptive Polling Loop
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function startLoop() {
  console.log('[dev-bridge] Started polling. Listening for owner WhatsApp commands...');

  while (isRunning) {
    try {
      const cycle = await runner.pollOnce(db, notifyWhatsApp);

      if (!cycle.sessionActive) {
        // Mode is OFF: poll every 30s to conserve DB bandwidth
        await sleep(30_000);
      } else if (cycle.hadWork) {
        // Mode is ACTIVE and had work: quickly check for next task
        await sleep(1_000);
      } else {
        // Mode is ACTIVE but IDLE: poll every 8s
        await sleep(8_000);
      }
    } catch (err) {
      console.error('[dev-bridge] Polling cycle error:', err.message);
      await sleep(10_000);
    }
  }
}

startLoop().catch((err) => {
  console.error('[dev-bridge] Fatal runner error:', err);
  process.exit(1);
});
