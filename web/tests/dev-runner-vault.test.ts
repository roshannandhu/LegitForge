import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { restoreLeftoverVaults, ShadowVault } from '../dev-bridge/runner';

/** The Developer Bridge runner's credential vault (dev-bridge/runner.ts ShadowVault): the secrets leave
 *  the workspace while an AI CLI or the tests run, and must come back after a crash or a kill too.
 *  Fake files in a temp workspace and a temp "TEMP" only: never the real vaults. */

const FILES: Record<string, string> = {
  '.env': 'FAKE=1', '.env.local': 'FAKE=2', '.dev.vars': 'FAKE=3', 'backup-x.sql': 'insert fake;',
  [join('gateway', '.env')]: 'FAKE=4',
};

function setup() {
  const base = mkdtempSync(join(tmpdir(), 'lf-vault-test-'));
  const ws = join(base, 'ws'), tmpRoot = join(base, 'tmp');
  mkdirSync(join(ws, 'gateway'), { recursive: true });
  mkdirSync(tmpRoot);
  for (const [rel, text] of Object.entries(FILES)) writeFileSync(join(ws, rel), text);
  const vaultDirs = () => readdirSync(tmpRoot).filter((d) => d.startsWith('legitforge-vault-'));
  return { base, ws, tmpRoot, vaultDirs, done: () => rmSync(base, { recursive: true, force: true }) };
}
const present = (ws: string) => Object.keys(FILES).filter((rel) => existsSync(join(ws, rel)));

// First on purpose: the process hooks are registered by the first lock() in this process, once.
test('while locked, exit and the kill signals put the files back; the hooks are registered once', () => {
  const t = setup();
  const events = ['exit', 'SIGINT', 'SIGTERM', 'uncaughtException'];
  type Hook = (arg?: unknown) => void;
  const hooks = (e: string) => process.listeners(e as 'exit') as unknown as Hook[];
  const before = events.map(hooks);
  const noop = () => {};
  try {
    const a = new ShadowVault(t.ws, t.tmpRoot);
    a.lock(t.ws);
    a.unlock();
    const b = new ShadowVault(t.ws, t.tmpRoot);
    b.lock(t.ws);
    const ours = events.map((e, i) => hooks(e).filter((l) => !before[i].includes(l)));
    assert.deepEqual(ours.map((l) => l.length), [1, 1, 1, 1], 'one listener per event, however many locks');
    assert.deepEqual(present(t.ws), [], 'locked: the workspace has none of them');

    process.on('SIGINT', noop);                              // something else handles the signal (the runner's shutdown()): ours must not exit
    process.on('SIGTERM', noop);
    ours[1][0]('SIGINT');
    assert.deepEqual(present(t.ws).sort(), Object.keys(FILES).sort(), 'SIGINT: restored');
    b.lock(t.ws);
    ours[2][0]('SIGTERM');
    assert.equal(present(t.ws).length, Object.keys(FILES).length, 'SIGTERM: restored');
    b.lock(t.ws);
    ours[0][0](0);                                           // process.on('exit') also covers a crash
    assert.equal(present(t.ws).length, Object.keys(FILES).length, 'exit: restored');
    assert.deepEqual(t.vaultDirs(), [], 'nothing left in the vault');
  } finally {
    process.off('SIGINT', noop); process.off('SIGTERM', noop);
    t.done();
  }
});

test('lock moves the credentials and the production dumps out of the workspace; unlock puts them back', () => {
  const t = setup();
  try {
    const v = new ShadowVault(t.ws, t.tmpRoot);
    v.lock(t.ws);
    assert.deepEqual(present(t.ws), [], 'originals gone, backup-*.sql too');
    const [dir] = t.vaultDirs();
    assert.equal(readdirSync(join(t.tmpRoot, dir)).length, Object.keys(FILES).length, 'copies in the vault');
    v.unlock();
    assert.equal(readFileSync(join(t.ws, 'backup-x.sql'), 'utf8'), 'insert fake;');
    assert.equal(readFileSync(join(t.ws, 'gateway', '.env'), 'utf8'), 'FAKE=4');
    assert.deepEqual(t.vaultDirs(), []);
  } finally { t.done(); }
});

test('a crash mid-task: the next start restores every file and removes the vault', () => {
  const t = setup();
  try {
    new ShadowVault(t.ws, t.tmpRoot).lock(t.ws);             // never unlocked: the process "died"
    assert.deepEqual(present(t.ws), []);
    assert.equal(t.vaultDirs().length, 1);
    restoreLeftoverVaults(t.ws, t.tmpRoot);
    for (const [rel, text] of Object.entries(FILES)) assert.equal(readFileSync(join(t.ws, rel), 'utf8'), text, rel);
    assert.deepEqual(t.vaultDirs(), []);
    restoreLeftoverVaults(t.ws, t.tmpRoot);                  // nothing to do: no throw
  } finally { t.done(); }
});

test('shutdown() builds a fresh ShadowVault: its unlock still restores what the task locked', () => {
  const t = setup();
  try {
    new ShadowVault(t.ws, t.tmpRoot).lock(t.ws);
    new ShadowVault(t.ws, t.tmpRoot).unlock();
    assert.equal(present(t.ws).length, Object.keys(FILES).length);
    assert.deepEqual(t.vaultDirs(), []);
  } finally { t.done(); }
});

test('a file that exists again is never overwritten: its vault copy stays, with a warning', () => {
  const t = setup();
  const warns: string[] = [];
  const warn = console.warn;
  console.warn = (...a: unknown[]) => { warns.push(a.join(' ')); };
  try {
    new ShadowVault(t.ws, t.tmpRoot).lock(t.ws);
    writeFileSync(join(t.ws, '.env'), 'NEWER=1');            // recreated by hand after the crash
    restoreLeftoverVaults(t.ws, t.tmpRoot);
    assert.equal(readFileSync(join(t.ws, '.env'), 'utf8'), 'NEWER=1', 'the existing file wins');
    assert.equal(readFileSync(join(t.ws, 'backup-x.sql'), 'utf8'), 'insert fake;', 'the others still come back');
    const [dir] = t.vaultDirs();
    assert.equal(readFileSync(join(t.tmpRoot, dir, '.env'), 'utf8'), 'FAKE=1', 'the vault copy is kept');
    assert.ok(warns.some((w) => w.includes('.env')), 'and says so');
    rmSync(join(t.ws, '.env'));                              // once it is gone, the copy comes back
    restoreLeftoverVaults(t.ws, t.tmpRoot);
    assert.equal(readFileSync(join(t.ws, '.env'), 'utf8'), 'FAKE=1');
    assert.deepEqual(t.vaultDirs(), []);
  } finally { console.warn = warn; t.done(); }
});
