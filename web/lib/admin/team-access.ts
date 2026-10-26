/**
 * Who may use the Website Admin: the people in Admin → Team, by Google account (migration 0027), all with the same access.
 *  - A sign-in is admitted when an ACTIVE team_members row has the token's verified email. The first sign-in binds the Google
 *    account's stable id (google_sub, audit 'google_identity_linked'); afterwards only that account passes (a different one is refused,
 *    audit 'google_identity_mismatch').
 *  - Break-glass: an email in the ADMIN_EMAILS secret (first enrollment, lockout recovery) is admitted too, audited on EVERY sign-in
 *    ('break_glass_sign_in'), with no extra powers. D1 admin_emails (0006) grants nothing any more.
 *  - Every later request re-checks (lib/admin/session.ts authorizedSession): break-glass, or an active member whose account was LINKED before
 *    the cookie was issued, so deactivating, deleting or re-pointing a member's Google email ends their access on their next click, for good.
 * Plain D1 functions (no Next.js imports) so the tests run them against a real database. Separate from the WhatsApp staff rule (lib/staff-verification.ts).
 */

/** One audit_events row: the actor's email, role 'admin' ('break_glass' for an ADMIN_EMAILS sign-in), what and on whom. Never put a secret in `detail`. */
export function auditStatement(db: D1Database, actor: string, role: 'admin' | 'break_glass', action: string, target: string, detail?: unknown) {
  return db.prepare('INSERT INTO audit_events (actor_identity, actor_role, action_type, target_id, after_state) VALUES (?, ?, ?, ?, ?)')
    .bind(actor, role, action, target, detail === undefined ? null : JSON.stringify(detail));
}

export type Admission = { ok: true; via: 'team' | 'break_glass'; memberId?: string } | { ok: false; reason: 'not-allowed' | 'identity-mismatch' };

export async function admitGoogleSignIn(db: D1Database, email: string, sub: string, breakGlass: readonly string[], now = Date.now()): Promise<Admission> {
  const find = () => db.prepare('SELECT id, google_sub FROM team_members WHERE lower(google_email) = ? AND COALESCE(is_active, 1) = 1').bind(email).first<{ id: string; google_sub: string | null }>()
    .catch(() => null);                                               // no team columns yet (the Worker ran before migration 0027): the team path fails closed, break-glass below still works
  const emergency = breakGlass.includes(email);
  let member = await find();
  if (member && !member.google_sub) {                                  // first sign-in: bind the Google account
    try {
      await db.batch([
        db.prepare('UPDATE team_members SET google_sub = ?, google_linked_at = ? WHERE id = ? AND google_sub IS NULL').bind(sub, new Date(now).toISOString(), member.id),
        db.prepare("INSERT INTO audit_events (actor_identity, actor_role, action_type, target_id) SELECT ?, 'admin', 'google_identity_linked', ? WHERE changes() = 1").bind(email, member.id),
      ]);
    } catch { /* that Google account is bound to another member: the check below refuses */ }
    member = await find();
  }
  if (member && member.google_sub === sub) return { ok: true, via: 'team', memberId: member.id };
  if (member) await auditStatement(db, email, 'admin', 'google_identity_mismatch', member.id).run().catch(() => {});
  if (emergency) {
    await auditStatement(db, email, 'break_glass', 'break_glass_sign_in', email).run().catch(() => {});
    return { ok: true, via: 'break_glass' };
  }
  return { ok: false, reason: member ? 'identity-mismatch' : 'not-allowed' };
}

/** The per-request check for a team session: an active member whose Google account is linked, and was linked no later than the cookie's
 *  `issued` time (ms), so a session from before the current link (a deactivation, an email change) never passes. Fails closed on a query error. */
export async function linkedTeamMember(db: D1Database, email: string, issued: number): Promise<boolean> {
  return !!(await db.prepare('SELECT 1 FROM team_members WHERE lower(google_email) = ? AND COALESCE(is_active, 1) = 1 AND google_sub IS NOT NULL AND google_linked_at IS NOT NULL AND google_linked_at <= ?')
    .bind(email, new Date(issued).toISOString()).first().catch(() => null));
}

const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
/** Admin → Team → "Google account for Website Admin". null/blank unlinks. A different email clears the bound account (the next sign-in binds again). */
export async function setGoogleEmail(db: D1Database, memberId: string, raw: string | null): Promise<{ ok: true; email: string | null } | { ok: false; error: string }> {
  const email = (raw ?? '').trim().toLowerCase() || null;
  if (email && (email.length > 254 || !EMAIL.test(email))) return { ok: false, error: 'Enter the Google account’s email, like name@gmail.com.' };
  try {
    const saved = await db.prepare(`UPDATE team_members SET
        google_sub = CASE WHEN lower(COALESCE(google_email, '')) = COALESCE(?, '') THEN google_sub END,
        google_linked_at = CASE WHEN lower(COALESCE(google_email, '')) = COALESCE(?, '') THEN google_linked_at END,
        google_email = ? WHERE id = ?`).bind(email, email, email, memberId).run();
    return saved.meta.changes === 1 ? { ok: true, email } : { ok: false, error: 'That person no longer exists.' };
  } catch {
    return { ok: false, error: 'That Google account is already assigned to another team member.' };
  }
}
