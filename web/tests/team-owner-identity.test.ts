import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
test('D1 rejects duplicate WhatsApp identities even when entered with a plus sign', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: 'export default { fetch() { return new Response("ok"); } }',
    compatibilityDate: '2026-09-25', d1Databases: ['DB'],
  }));
  try {
    const db = await mf.getD1Database('DB') as D1Database;
    for (const file of (await readdir('migrations')).filter((f) => f.endsWith('.sql')).sort()) {
      await db.exec((await readFile(`migrations/${file}`, 'utf8')).replace(/--[^\n]*/g, '').replace(/\r?\n/g, ' '));
    }
    await db.prepare("INSERT INTO team_members (id,slug,name,role,id_code,bio,whatsapp) VALUES ('a','one','One','Sales','LF-101','Bio',?)")
      .bind('919888888888').run();
    await assert.rejects(db.prepare("INSERT INTO team_members (id,slug,name,role,id_code,bio,whatsapp) VALUES ('b','two','Two','Sales','LF-102','Bio',?)")
      .bind('+919888888888').run(), /UNIQUE/);
  } finally { await mf.dispose(); }
});
