/** The WhatsApp Web login (Baileys' auth state: the creds and the signal keys) and the bot's open
 *  polls, kept in Supabase (public.wa_auth, bot/supabase/009_gateway.sql). A free Render service
 *  loses its disk on every restart, and the same login moves to the laptop without a new QR. Plain
 *  PostgREST fetch, like the bot (no SDK). Baileys' helpers are passed in, so the tests run without
 *  installing Baileys (the site's CI installs only web/). */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export type Rest = <T = Record<string, unknown>>(method: string, path: string, body?: unknown, prefer?: string) => Promise<T[]>;

/** Format PostgREST headers compatible with legacy JWTs and modern opaque Secret API keys.
 *  - Legacy service-role keys are signed 3-part JWTs (starting with eyJ... and containing 2 periods).
 *    They are accepted in both `apikey` and `authorization: Bearer <jwt>`.
 *  - Modern Supabase Secret API keys (e.g., prefixed sb_secret_ or sbp_ or any non-JWT string)
 *    must be passed strictly in `apikey`. They must NEVER be sent in `authorization: Bearer`
 *    because Kong / Supabase Auth will fail JWT parsing and return 401 Unauthorized (Invalid JWT).
 */
export function sbAuthHeaders(key: string): Record<string, string> {
  const trimmed = (key || '').trim();
  if (!trimmed) return {};
  const isJwt = trimmed.startsWith('eyJ') && trimmed.split('.').length === 3;
  const headers: Record<string, string> = { apikey: trimmed };
  if (isJwt) {
    headers.authorization = `Bearer ${trimmed}`;
  }
  return headers;
}

/** PostgREST for the wa_auth table, with Supabase's secret key (as the bot's io.ts sb()). */
export function rest(url: string, key: string, f: typeof fetch = fetch): Rest {
  const auth = sbAuthHeaders(key);
  return async (method, path, body, prefer = 'return=representation') => {
    const r = await f(`${url.replace(/\/+$/, '')}/rest/v1/${path}`, {
      method, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15_000),
      headers: { ...auth, accept: 'application/json', 'content-type': 'application/json', prefer },
    });
    if (!r.ok) throw new Error(`supabase ${method} ${path.split('?')[0]}: ${r.status}`);
    const text = await r.text();
    return text ? JSON.parse(text) : [];
  };
}

/** What the store needs from Baileys (BufferJSON, initAuthCreds, proto.Message.AppStateSyncKeyData). */
export interface Kit {
  BufferJSON: { replacer: (k: string, v: unknown) => unknown; reviver: (k: string, v: unknown) => unknown };
  initAuthCreds: () => unknown;
  syncKey: (v: unknown) => unknown;
}

const list = (keys: string[]) => keys.map((k) => encodeURIComponent(`"${k}"`)).join(',');
const chunks = <T>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/** Baileys' AuthenticationState over wa_auth rows ("wa:creds", "wa:<type>-<id>"): the same get /
 *  set as useMultiFileAuthState, one upsert and one delete per set (in chunks of 100). */
export async function supabaseAuth(db: Rest, kit: Kit, prefix = 'wa:') {
  const json = (v: unknown) => JSON.parse(JSON.stringify(v, kit.BufferJSON.replacer));        // bytes → jsonb-safe
  const back = (v: unknown) => JSON.parse(JSON.stringify(v), kit.BufferJSON.reviver);
  const read = async (keys: string[]) => {
    const found = new Map<string, unknown>();
    for (const part of chunks(keys, 100)) {
      for (const r of await db<{ key: string; value: unknown }>('GET', `wa_auth?key=in.(${list(part)})&select=key,value`)) found.set(r.key, back(r.value));
    }
    return found;
  };
  const upsert = async (rows: { key: string; value: unknown }[]) => {
    const at = new Date().toISOString();
    for (const part of chunks(rows, 100)) await db('POST', 'wa_auth?on_conflict=key', part.map((r) => ({ ...r, updated_at: at })), 'resolution=merge-duplicates,return=minimal');
  };
  const creds = (await read([`${prefix}creds`])).get(`${prefix}creds`) ?? kit.initAuthCreds();
  const state = {
    creds,
    keys: {
      get: async (type: string, ids: string[]) => {
        const got = await read(ids.map((id) => `${prefix}${type}-${id}`));
        const out: Record<string, unknown> = {};
        for (const id of ids) {
          const v = got.get(`${prefix}${type}-${id}`);
          if (v !== undefined) out[id] = type === 'app-state-sync-key' ? kit.syncKey(v) : v;
        }
        return out;
      },
      set: async (data: Record<string, Record<string, unknown>>) => {
        const up: { key: string; value: unknown }[] = [], gone: string[] = [];
        for (const type of Object.keys(data)) for (const id of Object.keys(data[type] ?? {})) {
          const v = data[type][id], key = `${prefix}${type}-${id}`;
          if (v) up.push({ key, value: json(v) }); else gone.push(key);
        }
        if (up.length) await upsert(up);
        for (const part of chunks(gone, 100)) await db('DELETE', `wa_auth?key=in.(${list(part)})`, undefined, 'return=minimal');
      },
    },
  };
  return {
    state,
    saveCreds: () => upsert([{ key: `${prefix}creds`, value: json(state.creds) }]),
    /** Logged out: forget the login (a new QR follows), keep the polls. */
    clear: () => db('DELETE', `wa_auth?key=like.${encodeURIComponent(`${prefix}*`)}`, undefined, 'return=minimal'),
  };
}

/** The bot's open polls (a vote is read with the poll message's secret): one row each. */
export function supabasePolls(db: Rest, kit: Kit) {
  return {
    load: async () => Object.fromEntries((await db<{ key: string; value: unknown }>('GET', 'wa_auth?key=like.poll%3A*&order=updated_at.desc&limit=300&select=key,value'))
      .map((r) => [r.key.slice(5), JSON.parse(JSON.stringify(r.value), kit.BufferJSON.reviver)])),
    save: (id: string, poll: unknown) => db('POST', 'wa_auth?on_conflict=key',
      [{ key: `poll:${id}`, value: JSON.parse(JSON.stringify(poll, kit.BufferJSON.replacer)), updated_at: new Date().toISOString() }], 'resolution=merge-duplicates,return=minimal'),
    /** Polls older than 30 days can no longer be voted on usefully. */
    prune: () => db('DELETE', `wa_auth?key=like.poll%3A*&updated_at=lt.${encodeURIComponent(new Date(Date.now() - 30 * 86_400_000).toISOString())}`, undefined, 'return=minimal'),
  };
}

/** Persistent outbound-message idempotency store in wa_auth (key: "idemp:<idempotency_key>").
 *  Survives gateway restarts, machine reboots, and moves between laptop and server. */
export function supabaseIdempotency(db: Rest) {
  return {
    load: async () => Object.fromEntries(
      (await db<{ key: string; value: { wamid: string; at: string } }>(
        'GET',
        'wa_auth?key=like.idemp%3A*&order=updated_at.desc&limit=500&select=key,value'
      )).map((r) => [r.key.slice(6), r.value?.wamid || ''])
    ),
    save: (idempKey: string, wamid: string) =>
      db('POST', 'wa_auth?on_conflict=key', [{
        key: `idemp:${idempKey}`,
        value: { wamid, at: new Date().toISOString() },
        updated_at: new Date().toISOString(),
      }], 'resolution=merge-duplicates,return=minimal'),
    prune: () =>
      db('DELETE', `wa_auth?key=like.idemp%3A*&updated_at=lt.${encodeURIComponent(new Date(Date.now() - 7 * 86_400_000).toISOString())}`, undefined, 'return=minimal'),
  };
}

/** Inbound messages the bot could not be given (it or the network was down): one JSON body per line in
 *  <dir>/undelivered.jsonl, replayed oldest-first after the next successful register(). The bot
 *  de-duplicates by message id (wamid), so replaying one that did arrive is harmless.
 *  ponytail: capped at 500 (the oldest drop, logged); a body the bot refuses for good ages out through
 *  the cap; a plain file, so Render's disk wipe on a restart still loses it (Supabase table if that bites). */
const CAP = 500;
const queueFile = (dir: string) => join(dir, 'undelivered.jsonl');

// The short read-modify-write steps one at a time (never held while a replay waits on the network).
let chain: Promise<unknown> = Promise.resolve();
const serial = <T>(job: () => Promise<T>): Promise<T> => { const run = chain.then(job, job); chain = run.catch(() => undefined); return run; };
const queued = async (file: string) => (await readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean);
const save = async (file: string, all: string[]) => {
  if (all.length > CAP) { console.warn(`[undelivered] queue full: dropping the ${all.length - CAP} oldest`); all = all.slice(-CAP); }
  await writeFile(`${file}.tmp`, all.map((l) => `${l}\n`).join(''));
  await rename(`${file}.tmp`, file);
};

export const queueUndelivered = (dir: string, body: string): Promise<void> => serial(async () => {
  await mkdir(dir, { recursive: true });
  await save(queueFile(dir), [...await queued(queueFile(dir)), body]);
});

/** Replays the queue through send (true = the bot took it); only the entries that still fail stay. Returns how many went. */
let draining = false;
export async function drainUndelivered(dir: string, send: (body: string) => Promise<boolean>): Promise<number> {
  if (draining) return 0;
  draining = true;
  try {
    const file = queueFile(dir), old = await serial(() => queued(file)), failed: string[] = [];
    for (const body of old) if (!await send(body).catch(() => false)) failed.push(body);
    if (failed.length === old.length) return 0;
    await serial(async () => {                                              // keep what was queued during the replay
      const seen = new Set(old);
      await save(file, [...failed, ...(await queued(file)).filter((l) => !seen.has(l))]);
    });
    return old.length - failed.length;
  } finally { draining = false; }
}
