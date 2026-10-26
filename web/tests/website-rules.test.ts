import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { TEAM } from '../lib/content';

test('the team fallback carries no invented "projects shipped" metric', () => {
  assert.ok(TEAM.length > 0);
  for (const m of TEAM) assert.equal(m.shipped, '', m.name);
});

test('no shipped page, route or component imports the PROJECTS / CASE_STUDIES placeholders', async () => {
  const bad: string[] = [];
  for (const dir of ['app', 'components']) {
    for (const f of await readdir(dir, { recursive: true })) {
      if (!/\.(tsx?|jsx?)$/.test(f)) continue;
      const src = await readFile(`${dir}/${f}`, 'utf8');
      if (/import\s+(?!type\b)[^;]*?\b(PROJECTS|CASE_STUDIES)\b[^;]*?from/.test(src)) bad.push(`${dir}/${f}`);
    }
  }
  assert.deepEqual(bad, []);
});
