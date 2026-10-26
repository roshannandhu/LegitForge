import { breakGlassEmails, requireAdmin } from '@/lib/admin/auth';
import { listAdminEmails, listMembers, listSignIns } from '@/lib/admin/db';
import { removeAdminEmailAction, signOutEverywhereAction } from '../actions';
import { ConfirmSubmit } from '../ui';

/** Admin → Access: who can sign in to this admin (lib/admin/team-access.ts), and the sign-in log. People sign in as the Google
 *  account on their Admin → Team record; every admin has the same access. The ADMIN_EMAILS secret is break-glass only; the old
 *  D1 admin_emails rows grant nothing and can only be deleted. */
export default async function AdminAccess() {
  await requireAdmin();                            // each page checks too: a layout can be skipped
  const [breakGlass, legacy, members, signIns] = await Promise.all([breakGlassEmails(), listAdminEmails(), listMembers(), listSignIns()]);
  const people = members.filter((m) => m.google_email);
  return (
    <>
      <h1 className="type-h2">Access</h1>
      <p className="admin-lead">Who can sign in to this admin: the people in <a className="text-link" href="/admin/team">Admin → Team</a>, by the Google account on their record. Every admin has the same access. Deactivating or deleting a person, or changing their Google account, ends their access on their next click.</p>

      <section className="admin-section" aria-labelledby="a-h">
        <h2 id="a-h" className="type-h3">Team members who can sign in</h2>
        {people.length === 0 ? <p className="admin-empty">No team member has a Google account yet. Open a person in Admin → Team and set “Google account for Website Admin”.</p> : (
          <ul className="admin-cards admin-list">
            {people.map((m) => (
              <li key={m.id} className="admin-card admin-access">
                <a className="text-link" href={`/admin/team/${m.id}`}><strong>{m.name}</strong></a>
                <span>{m.google_email}</span>
                {(m.is_active ?? 1) === 0 ? <span className="pill">Deactivated: cannot sign in</span>
                  : m.google_sub ? <span className="pill is-on">Linked {m.google_linked_at?.slice(0, 10)}</span>
                  : <span className="pill">Pending first sign-in</span>}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="admin-section" aria-labelledby="b-h">
        <h2 id="b-h" className="type-h3">Break-glass accounts</h2>
        <p className="admin-lead">Set in the ADMIN_EMAILS secret (not editable here) for the first enrollment and for recovering from a lockout. Every sign-in with one is recorded in the audit trail. They have no extra powers.</p>
        {breakGlass.length === 0 ? <p className="admin-empty">None set.</p> : (
          <ul className="admin-cards admin-list">
            {breakGlass.map((e) => (
              <li key={e} className="admin-card admin-access"><strong>{e}</strong><span className="pill">Break-glass</span></li>
            ))}
          </ul>
        )}
      </section>

      {legacy.length > 0 && (
        <section className="admin-section" aria-labelledby="l-h">
          <h2 id="l-h" className="type-h3">Legacy accounts</h2>
          <p className="admin-lead">Added before sign-in followed the team. These no longer let anyone in: link the person in Admin → Team, then delete the old entry.</p>
          <ul className="admin-cards admin-list">
            {legacy.map((a) => (
              <li key={a.email} className="admin-card admin-access">
                <strong>{a.email}</strong>
                <span className="muted">Legacy, not used for sign-in. Added by {a.added_by}, {a.added_at.slice(0, 10)}</span>
                <form action={removeAdminEmailAction.bind(null, a.email)}>
                  <ConfirmSubmit message={`Delete the legacy entry ${a.email}? It does not sign anyone in today.`}>Delete</ConfirmSubmit>
                </form>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="admin-section" aria-labelledby="s-h">
        <h2 id="s-h" className="type-h3">Recent sign-ins</h2>
        <p className="admin-lead">The latest 20 Google sign-ins (kept for 90 days). One you don&rsquo;t recognise? Deactivate that person in Admin → Team, or sign everyone out.</p>
        {signIns.length === 0 ? <p className="admin-empty">None yet.</p> : (
          <ul className="admin-signins">
            {signIns.map((s, i) => <li key={i}><strong>{s.email}</strong> <span className="muted">{s.at} UTC</span></li>)}
          </ul>
        )}
        <form action={signOutEverywhereAction} className="admin-actions admin-after">
          <ConfirmSubmit message="Sign out every admin on every device, you included? Everyone signs in with Google again.">Sign out everywhere</ConfirmSubmit>
        </form>
      </section>
    </>
  );
}
