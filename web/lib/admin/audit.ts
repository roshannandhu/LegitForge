import 'server-only';
import { breakGlassEmails } from './auth';
import { adminDb } from './db';
import { auditStatement } from './team-access';

/** The website admin's audit trail (D1 audit_events): who did what. The actor is their Google email; the role is 'admin', or
 *  'break_glass' for an email in the ADMIN_EMAILS secret. `detail` names what changed (ids, names, on/off), never a secret.
 *  Best effort: a failed audit write is logged, it does not undo the change the admin just made. */
export async function auditAdmin(actor: string, action: string, target: string, detail?: unknown) {
  try {
    const role = (await breakGlassEmails()).includes(actor) ? 'break_glass' : 'admin';
    await auditStatement(await adminDb(), actor, role, action, target, detail).run();
  } catch (e) { console.error('[admin] audit not written:', action, String(e)); }
}
