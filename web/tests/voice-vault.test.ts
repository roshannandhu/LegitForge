import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { encryptApiKey } from '../lib/ai/crypto';
import { transcribe, type Env } from '../bot/io';

test('voice transcription uses an active decrypted Groq vault key after an invalid environment key', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: 'export default { fetch() { return new Response("ok"); } }',
    compatibilityDate: '2026-09-25', d1Databases: ['DB'],
  }));
  const previousFetch = globalThis.fetch;
  try {
    const db = await mf.getD1Database('DB') as D1Database;
    for (const file of (await readdir('migrations')).filter((f) => f.endsWith('.sql')).sort()) {
      await db.exec((await readFile(`migrations/${file}`, 'utf8')).replace(/--[^\n]*/g, '').replace(/\r?\n/g, ' '));
    }
    const master = 'local-test-master-key';
    for (const [id, key, active] of [['disabled', 'disabled-key', 0], ['active', 'vault-key', 1]] as const) {
      const encrypted = encryptApiKey(key, master);
      await db.prepare(`INSERT INTO ai_keys (id,provider,name,api_key_encrypted,key_nonce,masked_key,is_active,sort_order)
        VALUES (?,'groq',?,?,?,?,?,0)`)
        .bind(id, id, encrypted.encrypted, encrypted.nonce, 'masked', active).run();
    }
    const attempted: string[] = [];
    globalThis.fetch = async (_input, init) => {
      attempted.push(new Headers(init?.headers).get('authorization') || '');
      return attempted.at(-1) === 'Bearer vault-key'
        ? new Response(JSON.stringify({ text: 'I need a website.' }), { status: 200, headers: { 'content-type': 'application/json' } })
        : new Response('unauthorized', { status: 401 });
    };
    const env: Env = {
      DB: db, WA_ACCESS_TOKEN: 'test', WA_APP_SECRET: 'test', WA_VERIFY_TOKEN: 'test', WA_PHONE_NUMBER_ID: 'test',
      TEAM_WHATSAPP: '', SUPABASE_URL: 'https://example.invalid', SUPABASE_SECRET_KEY: 'test',
      GROQ_API_KEY: 'invalid-env-key', AI_ENCRYPTION_KEY: master,
    };
    const transcript = await transcribe(env, new Uint8Array([1, 2, 3]).buffer, 'audio/ogg');
    assert.equal(transcript, 'I need a website.');
    assert.deepEqual(attempted, ['Bearer invalid-env-key', 'Bearer vault-key']);
    assert.equal(await transcribe(env, new Uint8Array([1, 2, 3]).buffer, 'application/pdf'), null);
    assert.equal(attempted.length, 2, 'unsupported media never reaches the provider');
  } finally {
    globalThis.fetch = previousFetch;
    await mf.dispose();
  }
});
