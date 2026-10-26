import assert from 'node:assert/strict';
import test from 'node:test';
import { admitChatMessage, CHAT_PER_HOUR } from '../lib/server/chat-rate';
import { businessDb } from './business-db';

test('/api/chat admits CHAT_PER_HOUR messages per salted address an hour, then refuses', async (t) => {
  const db = await businessDb(t);
  const now = Date.UTC(2026, 9, 24, 10);
  for (let i = 0; i < CHAT_PER_HOUR; i++) assert.equal(await admitChatMessage(db, 'salt', '203.0.113.7', now + i), true, `message ${i + 1}`);
  assert.equal(await admitChatMessage(db, 'salt', '203.0.113.7', now + 1000), false);
  assert.equal(await admitChatMessage(db, 'salt', '203.0.113.8', now + 1000), true, 'another address is unaffected');
  assert.equal(await admitChatMessage(db, 'other-salt', '203.0.113.7', now + 1000), true, 'the key is salted');
  // the window slides: an hour on, the first two messages (at now, now+1) have aged out, and refusals were not recorded
  const later = now + 3600_000 + 1;
  assert.equal(await admitChatMessage(db, 'salt', '203.0.113.7', later), true);
  assert.equal(await admitChatMessage(db, 'salt', '203.0.113.7', later), true);
  assert.equal(await admitChatMessage(db, 'salt', '203.0.113.7', later), false);
});

test('/api/chat stores no raw address', async (t) => {
  const db = await businessDb(t);
  await admitChatMessage(db, 'salt', '203.0.113.7');
  const rows = (await db.prepare('SELECT key FROM rate_events').all<{ key: string }>()).results;
  assert.equal(rows.length, 1);
  assert.match(rows[0].key, /^chat:[0-9a-f]{64}$/);
});
