import { leadHash } from './lead-storage';

/** Website chat messages (POST /api/chat) one salted address may send an hour. The bot limits each
 *  chat and new chats, but not an address's messages, so one visitor could use up the shared daily
 *  AI cap (bot AI_DAILY_CAP). Same rate_events pattern as lib/analytics.ts; no raw address kept. */
export const CHAT_PER_HOUR = 30;

/** The count is part of the INSERT, so simultaneous requests cannot all pass. Refusals are not recorded. */
export async function admitChatMessage(db: D1Database, salt: string, ip: string, now = Date.now()): Promise<boolean> {
  const key = `chat:${await leadHash(salt, 'chat-address', ip)}`;
  const [r] = await db.batch([
    db.prepare('INSERT INTO rate_events (key, at) SELECT ?, ? WHERE (SELECT COUNT(*) FROM rate_events WHERE key = ? AND at > ?) < ?')
      .bind(key, now, key, now - 3600_000, CHAT_PER_HOUR),
  ]);
  return r.meta.changes === 1;
}
