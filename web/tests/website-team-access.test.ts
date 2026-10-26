import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { businessDb } from './business-db';
import { authorizedSession, signSession } from '../lib/admin/session';
import { admitGoogleSignIn, linkedTeamMember, setGoogleEmail } from '../lib/admin/team-access';
import { removeMember, setMemberActiveRow } from '../lib/admin/db';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const SECRET = 'test-session-key-only';
const NOW = Date.parse('2026-10-25T10:00:00Z');
const ANA = 'ana@example.test', BEN = 'ben@example.test', CARL = 'carl@example.test', LEGACY = 'old@example.test', EMERGENCY = 'rescue@example.test';

/** Real D1 with every migration; members use synthetic emails. ANA is linked (sub bound), BEN is pending (no sub yet). */
async function setup(t: TestContext) {
  const db = await businessDb(t);
  let n = 0;
  const member = (id: string, google: string | null, sub: string | null, active = 1) => db.prepare(
    "INSERT INTO team_members (id, slug, name, role, id_code, bio, whatsapp, is_active, google_email, google_sub, google_linked_at) VALUES (?, ?, ?, 'Team', ?, 'Bio', ?, ?, ?, ?, ?)")
    .bind(id, id, id, `LF-${String(++n).padStart(3, '0')}`, `9190000${String(10000 + n)}`, active, google, sub, sub ? '2026-10-20T00:00:00.000Z' : null).run();
  await member('ana', ANA, 'sub-ana');
  await member('ben', BEN, null);
  await member('nogoogle', null, null);
  const audit = async (type: string) => (await db.prepare('SELECT actor_identity AS actor, actor_role AS role, target_id AS target FROM audit_events WHERE action_type = ? ORDER BY id').bind(type).all<Row>()).results;
  const session = async (email: string, issued = NOW) => authorizedSession(db, await signSession(email, SECRET, issued), SECRET, [EMERGENCY], issued + 1000);
  return { db, audit, session, member };
}

test('a linked, active team member signs in and keeps access on every request', async (t) => {
  const s = await setup(t);
  assert.deepEqual(await admitGoogleSignIn(s.db, ANA, 'sub-ana', [EMERGENCY], NOW), { ok: true, via: 'team', memberId: 'ana' });
  assert.equal(await s.session(ANA), ANA);
  assert.equal((await s.audit('google_identity_linked')).length, 0, 'already linked: nothing to link');
  assert.equal((await s.audit('break_glass_sign_in')).length, 0);
});

test('a pending record binds the Google account on the first sign-in and audits it; only that account passes afterwards', async (t) => {
  const s = await setup(t);
  assert.equal(await s.session(BEN), null, 'not linked yet: a cookie alone is not access');
  assert.equal(await linkedTeamMember(s.db, BEN, NOW), false);
  assert.deepEqual(await admitGoogleSignIn(s.db, BEN, 'sub-ben', [EMERGENCY], NOW), { ok: true, via: 'team', memberId: 'ben' });
  const bound = await s.db.prepare("SELECT google_sub AS sub, google_linked_at AS at FROM team_members WHERE id = 'ben'").first<Row>();
  assert.equal(bound!.sub, 'sub-ben'); assert.equal(bound!.at, new Date(NOW).toISOString());
  assert.deepEqual(await s.audit('google_identity_linked'), [{ actor: BEN, role: 'admin', target: 'ben' }]);
  assert.equal(await s.session(BEN), BEN, 'linked: allowed');
  assert.deepEqual(await admitGoogleSignIn(s.db, BEN, 'sub-ben', [EMERGENCY], NOW + 1000), { ok: true, via: 'team', memberId: 'ben' });
  assert.equal((await s.audit('google_identity_linked')).length, 1, 'bound once');

  // a different Google account with the same email is refused and audited; the binding stays
  assert.deepEqual(await admitGoogleSignIn(s.db, BEN, 'sub-impostor', [EMERGENCY], NOW + 2000), { ok: false, reason: 'identity-mismatch' });
  assert.deepEqual(await s.audit('google_identity_mismatch'), [{ actor: BEN, role: 'admin', target: 'ben' }]);
  assert.equal((await s.db.prepare("SELECT google_sub AS sub FROM team_members WHERE id = 'ben'").first<Row>())!.sub, 'sub-ben');

  // one Google account cannot be bound to two members
  await s.db.prepare("UPDATE team_members SET google_email = ? WHERE id = 'nogoogle'").bind(CARL).run();
  assert.deepEqual(await admitGoogleSignIn(s.db, CARL, 'sub-ben', [EMERGENCY], NOW), { ok: false, reason: 'identity-mismatch' });
  assert.equal(await s.session(CARL), null);
});

test('deactivated, deleted or re-pointed members lose access on the very next request', async (t) => {
  const s = await setup(t);
  await admitGoogleSignIn(s.db, BEN, 'sub-ben', [], NOW);
  assert.equal(await s.session(ANA), ANA); assert.equal(await s.session(BEN), BEN);

  const oldCookie = await signSession(ANA, SECRET, NOW);
  await setMemberActiveRow(s.db, 'ana', false);
  assert.equal(await s.session(ANA), null, 'deactivated');
  assert.deepEqual(await admitGoogleSignIn(s.db, ANA, 'sub-ana', [], NOW), { ok: false, reason: 'not-allowed' }, 'and cannot sign in again');
  const wiped = await s.db.prepare("SELECT google_email AS email, google_sub AS sub, google_linked_at AS at FROM team_members WHERE id = 'ana'").first<Row>();
  assert.deepEqual(wiped, { email: ANA, sub: null, at: null }, 'deactivation unlinks the Google account and keeps the email');
  // reactivation restores nothing: the old cookie stays dead, and only a fresh Google sign-in (which links again, audited) admits
  await setMemberActiveRow(s.db, 'ana', true);
  assert.equal(await authorizedSession(s.db, oldCookie, SECRET, [EMERGENCY], NOW + 1000), null, 'reactivated: the old session is not access');
  assert.equal(await s.session(ANA), null, 'reactivated: not linked until a new sign-in');
  const linkedAna = async () => (await s.audit('google_identity_linked')).filter((a) => a.target === 'ana');
  assert.deepEqual(await linkedAna(), []);
  assert.deepEqual(await admitGoogleSignIn(s.db, ANA, 'sub-ana-2', [EMERGENCY], NOW + 2000), { ok: true, via: 'team', memberId: 'ana' });
  assert.deepEqual(await linkedAna(), [{ actor: ANA, role: 'admin', target: 'ana' }]);
  assert.equal(await authorizedSession(s.db, oldCookie, SECRET, [EMERGENCY], NOW + 4000), null, 'linked again: the session from before the link is still refused');
  assert.equal(await s.session(ANA, NOW + 1999), null, 'signed a millisecond before the link');
  assert.equal(await s.session(ANA, NOW + 2000), ANA, 'a cookie signed after the sign-in (same millisecond too): access again');

  await removeMember(s.db, 'ana');
  assert.equal(await s.session(ANA), null, 'deleted');

  // saving the same email keeps the link; a different email clears it and the old one is out
  assert.deepEqual(await setGoogleEmail(s.db, 'ben', BEN.toUpperCase()), { ok: true, email: BEN });
  assert.equal(await s.session(BEN), BEN, 'same email (any case): still linked');
  assert.deepEqual(await setGoogleEmail(s.db, 'ben', 'ben.new@example.test'), { ok: true, email: 'ben.new@example.test' });
  const cleared = await s.db.prepare("SELECT google_sub AS sub, google_linked_at AS at FROM team_members WHERE id = 'ben'").first<Row>();
  assert.equal(cleared!.sub, null); assert.equal(cleared!.at, null);
  assert.equal(await s.session(BEN), null, 'the old email is out');
  assert.equal(await s.session('ben.new@example.test'), null, 'the new email is pending until its first sign-in');
  assert.deepEqual(await admitGoogleSignIn(s.db, 'ben.new@example.test', 'sub-ben-2', [], NOW), { ok: true, via: 'team', memberId: 'ben' });
  assert.equal(await s.session('ben.new@example.test'), 'ben.new@example.test');

  // a cookie signed before an email change and a re-link is refused, even when the email is the same again
  const benCookie = await signSession('ben.new@example.test', SECRET, NOW + 3000);
  assert.equal(await authorizedSession(s.db, benCookie, SECRET, [], NOW + 4000), 'ben.new@example.test');
  await setGoogleEmail(s.db, 'ben', BEN);
  await setGoogleEmail(s.db, 'ben', 'ben.new@example.test');
  await admitGoogleSignIn(s.db, 'ben.new@example.test', 'sub-ben-3', [], NOW + 6000);
  assert.equal(await authorizedSession(s.db, benCookie, SECRET, [], NOW + 7000), null, 'issued before the new link');
  assert.equal(await s.session('ben.new@example.test', NOW + 6500), 'ben.new@example.test');

  // unlinking, and a bad or duplicate email
  assert.deepEqual(await setGoogleEmail(s.db, 'ben', null), { ok: true, email: null });
  assert.equal(await s.session('ben.new@example.test'), null);
  assert.equal((await setGoogleEmail(s.db, 'ben', 'not-an-email')).ok, false);
  await setGoogleEmail(s.db, 'nogoogle', CARL);
  assert.equal((await setGoogleEmail(s.db, 'ben', CARL)).ok, false, 'already assigned to another member');
  assert.equal((await setGoogleEmail(s.db, 'missing', CARL)).ok, false);
});

test('break-glass (ADMIN_EMAILS) is admitted and audited on every sign-in, with no member record and no extra role', async (t) => {
  const s = await setup(t);
  assert.deepEqual(await admitGoogleSignIn(s.db, EMERGENCY, 'sub-r', [EMERGENCY], NOW), { ok: true, via: 'break_glass' });
  assert.deepEqual(await admitGoogleSignIn(s.db, EMERGENCY, 'sub-r', [EMERGENCY], NOW + 1000), { ok: true, via: 'break_glass' });
  assert.deepEqual(await s.audit('break_glass_sign_in'), [
    { actor: EMERGENCY, role: 'break_glass', target: EMERGENCY }, { actor: EMERGENCY, role: 'break_glass', target: EMERGENCY }]);
  assert.equal(await s.session(EMERGENCY), EMERGENCY, 'every request: the email is still in the list');
  assert.equal(await authorizedSession(s.db, await signSession(EMERGENCY, SECRET, NOW), SECRET, [], NOW + 1000), null, 'removed from the secret: out at once');

  // lockout recovery: a break-glass email whose team record is bound to another Google account still gets in (audited)
  await s.db.prepare("UPDATE team_members SET google_email = ?, google_sub = 'sub-other' WHERE id = 'nogoogle'").bind(EMERGENCY).run();
  assert.deepEqual(await admitGoogleSignIn(s.db, EMERGENCY, 'sub-r', [EMERGENCY], NOW), { ok: true, via: 'break_glass' });
  assert.equal((await s.audit('google_identity_mismatch')).length, 1);
});

test('break-glass still works when the team lookup fails (the Worker runs before migration 0027); the team path fails closed', async (t) => {
  const s = await setup(t);
  await s.db.exec('ALTER TABLE team_members RENAME COLUMN google_email TO google_email_gone;');
  assert.deepEqual(await admitGoogleSignIn(s.db, ANA, 'sub-ana', [EMERGENCY], NOW), { ok: false, reason: 'not-allowed' }, 'a team member is refused, not an error');
  assert.deepEqual(await admitGoogleSignIn(s.db, EMERGENCY, 'sub-r', [EMERGENCY], NOW), { ok: true, via: 'break_glass' });
  assert.equal((await s.audit('break_glass_sign_in')).length, 1);
  assert.equal(await s.session(EMERGENCY), EMERGENCY);
  assert.equal(await linkedTeamMember(s.db, ANA, NOW), false, 'the per-request team check fails closed too');
  assert.equal(await s.session(ANA), null);
});

test('nothing else grants access: a legacy admin_emails row, an unknown email, a pending record with a forged cookie', async (t) => {
  const s = await setup(t);
  await s.db.prepare("INSERT INTO admin_emails (email, added_by) VALUES (?, 'someone')").bind(LEGACY).run();
  assert.deepEqual(await admitGoogleSignIn(s.db, LEGACY, 'sub-x', [EMERGENCY], NOW), { ok: false, reason: 'not-allowed' });
  assert.equal(await s.session(LEGACY), null, 'a cookie for a legacy email is refused on every request');
  assert.deepEqual(await admitGoogleSignIn(s.db, 'stranger@example.test', 'sub-y', [EMERGENCY], NOW), { ok: false, reason: 'not-allowed' });
  assert.equal(await s.session('stranger@example.test'), null);
  assert.equal(await s.session(BEN), null, 'a pending member has no access until a real Google sign-in binds the account');
  // a tampered or missing cookie
  const cookie = await signSession(ANA, SECRET, NOW);
  assert.equal(await authorizedSession(s.db, `${cookie}x`, SECRET, [], NOW + 1000), null);
  assert.equal(await authorizedSession(s.db, undefined, SECRET, [], NOW + 1000), null);
});

test('"Sign out everywhere" still ends sessions issued before it', async (t) => {
  const s = await setup(t);
  assert.equal(await s.session(ANA), ANA);
  await s.db.prepare('UPDATE admin_security SET sessions_after = ? WHERE id = 1').bind(NOW + 500).run();
  assert.equal(await s.session(ANA), null);
  assert.equal(await s.session(EMERGENCY), null);
});

/* ---- static source checks: equal access, and every server action behind requireAdmin() ---- */
const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
});

test('source: no isOwner( remains in the admin, and every exported server action calls requireAdmin() first', () => {
  const files = [...walk('app/admin'), ...walk('lib/admin'), ...walk('app/api/admin')];
  for (const f of files) assert.doesNotMatch(readFileSync(f, 'utf8'), /\bisOwner\(/, `${f} still has an owner-only check`);

  let actions = 0;
  for (const f of walk('app/admin')) {
    const sf = ts.createSourceFile(f, readFileSync(f, 'utf8'), ts.ScriptTarget.Latest, true);
    const first = sf.statements[0];
    if (!first || !ts.isExpressionStatement(first) || !ts.isStringLiteral(first.expression) || first.expression.text !== 'use server') continue;
    for (const st of sf.statements) {
      if (!ts.isFunctionDeclaration(st) || !st.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
      actions++;
      const body = st.body?.statements[0]?.getText(sf) ?? '';
      assert.match(body, /\brequireAdmin\(\)/, `${f}: ${st.name?.text} must call requireAdmin() as its first statement`);
    }
  }
  assert.ok(actions > 50, `found ${actions} server actions`);
});
