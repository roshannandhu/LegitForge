/**
 * WhatsApp staff access. Admin → Team (D1 team_members) is the one roster: a person is staff on WhatsApp when their row is ACTIVE, has a
 * WhatsApp number, and the message comes from exactly that number. The studio's own WhatsApp line (Admin → Company) is never a person.
 * Nothing else grants it (no env list, no role row, no founder code), and every staff member has the same access.
 *
 * The sender's number is the one WhatsApp itself reports for the chat: the gateway forwards it HMAC-signed with WA_APP_SECRET, so a customer
 * cannot claim to be someone else. A hidden-number (LID) chat has no phone and is never staff. The number comes from the Team page, which only
 * a Google-signed-in Team member can edit; a typo there gives access to that number's owner, so check the number when saving.
 * (Earlier drafts required a one-time VERIFY code per member: removed by the owner on 2026-10-26.)
 * Shared by the website Worker and the bot Worker, so it imports nothing else.
 */

/** SQL: an active member with a number (the studio line is excluded in listStaff, where it can be compared in digits). */
export const STAFF_OK = "COALESCE(is_active, 1) = 1 AND TRIM(COALESCE(whatsapp, '')) != ''";

export interface Staff { id: string; name: string; phone: string }

/** The studio's own WhatsApp number in digits as saved in Admin → Company, '' when none: the bot's line, never a person. */
export async function studioDigits(db: D1Database): Promise<string> {
  const row = await db.prepare('SELECT data FROM company WHERE id = 1').first<{ data: string }>().catch(() => null);
  try { return String((JSON.parse(row?.data ?? '{}') as { whatsapp?: string }).whatsapp ?? '').replace(/\D/g, ''); } catch { return ''; }
}

/** Everyone who is staff on WhatsApp right now. Fails closed (nobody) when the table or its columns are missing. */
export async function listStaff(db: D1Database): Promise<Staff[]> {
  const [rows, studio] = await Promise.all([
    db.prepare(`SELECT id, name, whatsapp FROM team_members WHERE ${STAFF_OK} ORDER BY sort_order, slug`).all<{ id: string; name: string; whatsapp: string }>().catch(() => ({ results: [] as never[] })),
    studioDigits(db),
  ]);
  return rows.results.map((r) => ({ id: r.id, name: r.name, phone: r.whatsapp.replace(/\D/g, '') })).filter((s) => /^\d{10,15}$/.test(s.phone) && s.phone !== studio);
}

/** The staff member behind a sender's phone (digits, optional +), or null. An opaque LID is never a phone. */
export async function findStaff(db: D1Database, phone: string): Promise<Staff | null> {
  if (!/^\+?\d{10,15}$/.test(phone)) return null;
  return (await listStaff(db)).find((s) => s.phone === phone.replace(/^\+/, '')) ?? null;
}
