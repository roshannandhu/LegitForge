/**
 * Two-sided consultation reservations. A host offers custom times; the customer
 * accepts before booking. Calendar failures remain pending.
 */
import { type Env, sendText, sendButtons } from './io';
import { bookCall, cancelCall, callSlotFree, calendarOn, offerable } from './calendar';
import { getTeamMemberRole } from './team-commands';
import { resolveOwnerPhones } from './dev-bridge';
import { listStaff } from '../lib/staff-verification';

export interface MeetingReservationRecord {
  id: string; project_id: string | null; customer_id: string;
  format: 'google_meet' | 'phone_call' | 'whatsapp_call';
  assigned_team_member: string; start_at: string; end_at: string;
  google_event_id: string | null; meet_link: string | null;
  status: 'requested' | 'team_polling' | 'offered_to_client' | 'confirmed' | 'cancelled' | 'completed' | 'no_show';
  created_at: string; updated_at: string;
}
type Result = { ok: boolean; message: string };
type Customer = { phone: string; display_name: string };
const normalize = (phone: string) => phone.replace(/\D/g, '');
export const meetingTime = (start: string) => new Date(start).toLocaleString('en-IN', {
  timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
});
const customerOf = (env: Env, id: string) => env.DB!.prepare('SELECT phone, display_name FROM customers WHERE id = ?').bind(id).first<Customer>();
const reservationOf = (env: Env, id: string) => env.DB!.prepare('SELECT * FROM meeting_reservations WHERE id = ?').bind(id).first<MeetingReservationRecord>();

export function generateMeetingId(counter = 1, now = new Date()): string {
  return `LF-M-${now.toISOString().slice(0, 10).replace(/-/g, '')}-${String(counter).padStart(3, '0')}`;
}

/** Called for a customer-selected time; missing calendars route to private team review. */
export async function createMeetingRequest(env: Env, params: {
  customerId: string; customerPhone: string; customerName: string;
  projectId?: string; projectTitle?: string;
  requestKey?: string;
  format?: 'google_meet' | 'phone_call' | 'whatsapp_call'; startAtMs: number;
}, now = Date.now()): Promise<{ reservation: MeetingReservationRecord; requiresTeamPolling: boolean }> {
  if (!env.DB) throw new Error('Database unavailable');
  if (!Number.isFinite(params.startAtMs) || params.startAtMs <= now || params.startAtMs > now + 14 * 86_400_000) throw new Error('Choose a future consultation time within 14 days.');
  const customer = await customerOf(env, params.customerId);
  if (!customer?.phone || normalize(customer.phone) !== normalize(params.customerPhone)) throw new Error('Customer identity does not match.');
  if (params.projectId && !await env.DB.prepare('SELECT id FROM customer_projects WHERE id = ? AND customer_id = ?')
    .bind(params.projectId, params.customerId).first()) throw new Error('Project does not belong to this customer.');
  const format = params.format || 'google_meet';
  if (!['google_meet', 'phone_call', 'whatsapp_call'].includes(format)) throw new Error('Invalid meeting format.');
  const requestId = params.requestKey ? `LF-M-R${[...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(params.requestKey)))].map((byte) => byte.toString(16).padStart(2, '0')).join('').slice(0, 32)}` : null;
  if (requestId) {
    const existing = await reservationOf(env, requestId);
    if (existing) {
      if (existing.customer_id !== params.customerId || existing.project_id !== (params.projectId || null) || existing.start_at !== new Date(params.startAtMs).toISOString() || existing.format !== format) throw new Error('Meeting request key already belongs to another request.');
      return { reservation: existing, requiresTeamPolling: existing.status === 'team_polling' };
    }
  }
  const automatic = offerable(params.startAtMs, now) && calendarOn(env);
  const nowIso = new Date(now).toISOString(), prefix = generateMeetingId(1, new Date(now)).replace(/001$/, '');
  let reservation = await env.DB.prepare(`
    INSERT INTO meeting_reservations (id, project_id, customer_id, format, assigned_team_member, start_at, end_at, status, created_at, updated_at)
    SELECT coalesce(?, ? || printf('%03d', coalesce(max(CAST(substr(id, ?) AS INTEGER)), 0) + 1)), ?, ?, ?, 'pending_team', ?, ?, ?, ?, ?
    FROM meeting_reservations WHERE id LIKE ? ON CONFLICT(id) DO NOTHING RETURNING *
  `).bind(requestId, prefix, prefix.length + 1, params.projectId || null, params.customerId, format,
    new Date(params.startAtMs).toISOString(), new Date(params.startAtMs + 30 * 60_000).toISOString(),
    automatic ? 'requested' : 'team_polling', nowIso, nowIso, `${prefix}%`).first<MeetingReservationRecord>();
  if (!reservation && requestId) {
    reservation = await reservationOf(env, requestId);
    if (reservation) return { reservation, requiresTeamPolling: reservation.status === 'team_polling' };
  }
  if (!reservation) throw new Error('Reservation did not persist.');
  if (automatic) {
    const booked = await confirmMeetingRequest(env, customer.phone, reservation.id, now);
    if (!booked.ok) await env.DB.prepare("UPDATE meeting_reservations SET status = 'team_polling', updated_at = ? WHERE id = ? AND status = 'requested' AND assigned_team_member = 'pending_team'")
      .bind(nowIso, reservation.id).run();
    reservation = (await reservationOf(env, reservation.id))!;
  }
  const requiresTeamPolling = reservation.status === 'team_polling';
  if (requiresTeamPolling) await dispatchTeamMeetingPoll(env, reservation, customer.display_name || params.customerName, params.projectTitle);
  return { reservation, requiresTeamPolling };
}

/** Handles urgent consultations within 1 hour: notifies on-duty staff and returns verified dispatch status. */
export async function createUrgentMeetingCallback(
  env: Env,
  params: {
    customerId: string;
    customerPhone: string;
    customerName: string;
    projectId?: string;
    projectTitle?: string;
    notes?: string;
  },
  now = Date.now()
): Promise<{ reservation: MeetingReservationRecord; teamNotifiedCount: number }> {
  if (!env.DB) throw new Error('Database unavailable');
  const customer = await customerOf(env, params.customerId);
  if (!customer?.phone || normalize(customer.phone) !== normalize(params.customerPhone)) {
    throw new Error('Customer identity does not match.');
  }

  const startAtMs = now + 15 * 60_000;
  const nowIso = new Date(now).toISOString();
  const prefix = generateMeetingId(1, new Date(now)).replace(/001$/, '');

  const reservation = await env.DB.prepare(`
    INSERT INTO meeting_reservations (id, project_id, customer_id, format, assigned_team_member, start_at, end_at, status, created_at, updated_at)
    SELECT ? || printf('%03d', coalesce(max(CAST(substr(id, ?) AS INTEGER)), 0) + 1), ?, ?, 'phone_call', 'pending_team', ?, ?, 'team_polling', ?, ?
    FROM meeting_reservations WHERE id LIKE ? ON CONFLICT(id) DO NOTHING RETURNING *
  `).bind(
    prefix,
    prefix.length + 1,
    params.projectId || null,
    params.customerId,
    new Date(startAtMs).toISOString(),
    new Date(startAtMs + 30 * 60_000).toISOString(),
    nowIso,
    nowIso,
    `${prefix}%`
  ).first<MeetingReservationRecord>();

  if (!reservation) throw new Error('Urgent reservation did not persist.');

  let notifiedCount = 0;
  for (const { phone } of await listStaff(env.DB)) {                 // every verified, active member of Admin → Team
    const sent = await sendButtons(
      env,
      phone,
      `🚨 *URGENT MEETING / CALLBACK REQUEST*\nClient: ${params.customerName}\nPhone: +${normalize(params.customerPhone)}\nRequested: *Today within 1 hour*\nProject: ${params.projectTitle || 'Consultation'}\nCan you call this client now?`,
      [
        { id: `mtg_accept:${reservation.id}`, title: 'I will call now' },
        { id: `mtg_decline:${reservation.id}`, title: 'Busy' }
      ],
      `urgent:${reservation.id}:poll:${phone}`
    );
    if (sent) notifiedCount++;
  }

  return { reservation, teamNotifiedCount: notifiedCount };
}

/** Meeting hosts are the staff: the active members of Admin → Team (never the studio's own number). Public profiles, env lists,
 *  role rows and alert-list numbers grant nothing; deactivated, deleted or number-changed members lose it at once. */
export async function isAuthorizedMeetingHost(env: Env, phone: string): Promise<boolean> {
  const normPhone = normalize(phone);
  return !!normPhone && !!env.DB && (await listStaff(env.DB)).some((m) => m.phone === normPhone);
}

/** Uses real roster columns and the authoritative team command role resolver. */
export async function dispatchTeamMeetingPoll(env: Env, reservation: MeetingReservationRecord, customerName: string, projectTitle?: string): Promise<void> {
  if (!env.DB) return;
  for (const { phone } of await listStaff(env.DB)) {
    await sendButtons(env, phone,
      `📅 *Meeting request ${reservation.id}*\nClient: ${customerName}\nProject: ${projectTitle || 'Consultation'}\nTime: ${meetingTime(reservation.start_at)} IST\nFormat: ${reservation.format.replace(/_/g, ' ')}\nCan you host this time?`,
      [{ id: `mtg_accept:${reservation.id}`, title: 'I can host' }, { id: `mtg_decline:${reservation.id}`, title: 'Unavailable' }],
      `meeting:${reservation.id}:poll:${phone}`);
  }
}

/** A private host vote offers a choice; it never substitutes for customer acceptance. */
export async function handleTeamMeetingVote(env: Env, voterPhone: string, action: 'accept' | 'decline', reservationId: string,
  _untrustedCustomerDetails?: { phone: string; name: string }, now = Date.now()): Promise<Result> {
  if (!env.DB) return { ok: false, message: 'Database unavailable.' };
  if (!await isAuthorizedMeetingHost(env, voterPhone)) return { ok: false, message: '⛔ You are not authorized to claim meetings.' };
  const member = await getTeamMemberRole(env, voterPhone);
  const hostPhone = member?.phone || normalize(voterPhone);
  const reservation = await reservationOf(env, reservationId);
  if (!reservation) return { ok: false, message: 'Reservation not found.' };
  if (reservation.status !== 'team_polling') return { ok: false, message: `Meeting ${reservationId} is already claimed or closed.` };
  if (Date.parse(reservation.start_at) <= now || now - Date.parse(reservation.created_at) > 24 * 3_600_000) return { ok: false, message: 'This meeting poll has expired. Ask the customer for a new time.' };
  if (action === 'decline') return { ok: true, message: `Marked unavailable for ${reservationId}.` };
  if (action !== 'accept') return { ok: false, message: 'Invalid meeting vote.' };
  if (reservation.format === 'google_meet' && !calendarOn(env)) return { ok: false, message: 'Google Meet is unavailable. Arrange a phone call or configure the calendar first.' };
  if (calendarOn(env) && await callSlotFree(env, Date.parse(reservation.start_at)) !== true) return { ok: false, message: 'Calendar availability could not be verified for this time. Ask for another time or retry.' };
  const customer = await customerOf(env, reservation.customer_id);
  if (!customer?.phone) return { ok: false, message: 'Customer contact is unavailable.' };
  const changed = await env.DB.prepare("UPDATE meeting_reservations SET status = 'offered_to_client', assigned_team_member = ?, updated_at = ? WHERE id = ? AND status = 'team_polling'")
    .bind(hostPhone, new Date(now).toISOString(), reservationId).run();
  if (changed.meta.changes !== 1) return { ok: false, message: 'Another team member already claimed this request.' };
  const delivered = await sendButtons(env, customer.phone,
    `A LegitForge specialist can host your ${reservation.format.replace(/_/g, ' ')} on ${meetingTime(reservation.start_at)} IST. Confirm this time to book it.`,
    [{ id: `mtg_confirm:${reservationId}`, title: 'Confirm this time' }, { id: `mtg_cancel:${reservationId}`, title: 'Cancel request' }], `meeting:${reservationId}:offer`);
  return { ok: true, message: delivered ? `Time offered to the customer for ${reservationId}; awaiting their confirmation.` : `Time offered for ${reservationId}, but customer delivery failed. Follow up before confirming.` };
}

/** Claims a local slot atomically, rechecks Calendar, creates the event, then confirms. */
export async function confirmMeetingRequest(env: Env, customerPhone: string, reservationId: string, now = Date.now()): Promise<Result> {
  if (!env.DB) return { ok: false, message: 'Database unavailable.' };
  const reservation = await reservationOf(env, reservationId);
  if (!reservation) return { ok: false, message: 'Reservation not found.' };
  const customer = await customerOf(env, reservation.customer_id);
  if (!customer?.phone || normalize(customer.phone) !== normalize(customerPhone)) return { ok: false, message: 'This meeting belongs to another customer.' };
  if (reservation.status === 'confirmed') return { ok: true, message: `Meeting ${reservationId} is already confirmed for ${meetingTime(reservation.start_at)} IST.${reservation.meet_link ? ` Google Meet: ${reservation.meet_link}` : ''}` };
  const staleClaim = reservation.status === 'requested' && reservation.assigned_team_member.startsWith('booking:') && now - Date.parse(reservation.updated_at) > 120_000;
  if (!['offered_to_client', 'requested'].includes(reservation.status) || (reservation.assigned_team_member.startsWith('booking:') && !staleClaim)) return { ok: false, message: 'This time is awaiting team approval, being booked, or has closed.' };
  if (Date.parse(reservation.start_at) <= now) return { ok: false, message: 'This meeting time has expired.' };
  if (!calendarOn(env) && (reservation.format === 'google_meet' || reservation.status !== 'offered_to_client')) return { ok: false, message: 'Calendar booking is unavailable. The team must arrange a call with you.' };
  const host = staleClaim ? reservation.assigned_team_member.slice('booking:'.length) : reservation.assigned_team_member;
  const lock = `booking:${host}`, updatedAt = new Date(now).toISOString();
  const claimed = await env.DB.prepare(`
    UPDATE meeting_reservations SET status = 'requested', assigned_team_member = ?, updated_at = ?
    WHERE id = ? AND status = ? AND assigned_team_member = ? AND updated_at = ?
      AND NOT EXISTS (SELECT 1 FROM meeting_reservations AS other WHERE other.id != ?
        AND (other.status = 'confirmed' OR (other.status = 'requested' AND other.assigned_team_member LIKE 'booking:%'))
        AND other.start_at < ? AND other.end_at > ?)
  `).bind(lock, updatedAt, reservationId, reservation.status, reservation.assigned_team_member, reservation.updated_at,
    reservationId, reservation.end_at, reservation.start_at).run();
  if (claimed.meta.changes !== 1) return { ok: false, message: 'This slot is already being booked or is no longer available.' };
  let booked: Awaited<ReturnType<typeof bookCall>> = null;
  if (calendarOn(env)) booked = await bookCall(env, Date.parse(reservation.start_at), {
    title: `LegitForge consultation — ${customer.display_name || 'Client'}`,
    description: `Reservation: ${reservationId}\nCustomer: ${reservation.customer_id}\nProject: ${reservation.project_id || 'Consultation'}\nHost: ${host}`,
    meet: reservation.format === 'google_meet', key: reservationId,
  });
  if (calendarOn(env) && (!booked || booked === 'taken' || (reservation.format === 'google_meet' && !booked.meet))) {
    await env.DB.prepare('UPDATE meeting_reservations SET status = ?, assigned_team_member = ?, updated_at = ? WHERE id = ? AND assigned_team_member = ?')
      .bind(staleClaim ? 'offered_to_client' : reservation.status, host, updatedAt, reservationId, lock).run();
    return { ok: false, message: booked === 'taken' ? 'That slot has been taken. Please choose another time.' : 'Calendar booking or the Meet link could not be verified. Your meeting is not yet confirmed; please retry.' };
  }
  const event = booked && booked !== 'taken' ? booked : null;
  const saved = await env.DB.prepare("UPDATE meeting_reservations SET status = 'confirmed', assigned_team_member = ?, google_event_id = ?, meet_link = ?, updated_at = ? WHERE id = ? AND status = 'requested' AND assigned_team_member = ?")
    .bind(host === 'pending_team' ? env.CALENDAR_ID || 'primary' : host, event?.id || null, event?.meet || null, updatedAt, reservationId, lock).run();
  if (saved.meta.changes !== 1) return { ok: false, message: 'Booking reconciliation is required. Please contact the team.' };
  const text = `✅ Your LegitForge ${reservation.format.replace(/_/g, ' ')} is confirmed for ${meetingTime(reservation.start_at)} IST.${event?.meet ? `\nGoogle Meet: ${event.meet}` : '\nOur specialist will call you at the scheduled time.'}\nReference: ${reservationId}`;
  const delivered = await sendText(env, customer.phone, text, `meeting:${reservationId}:confirmed`);
  const hostPhones = host === 'pending_team' ? await resolveOwnerPhones(env) : [host];
  for (const hostPhone of hostPhones) await sendText(env, hostPhone, `Meeting ${reservationId} confirmed with ${customer.display_name || 'Client'} at ${meetingTime(reservation.start_at)} IST.${event?.meet ? `\n${event.meet}` : ''}`, `meeting:${reservationId}:host-confirmed:${hostPhone}`);
  return { ok: true, message: delivered ? text : `${text}\nConfirmation delivery is pending; the team should follow up.` };
}

export async function cancelMeetingRequest(env: Env, customerPhone: string, reservationId: string): Promise<Result> {
  if (!env.DB) return { ok: false, message: 'Database unavailable.' };
  const reservation = await reservationOf(env, reservationId);
  if (!reservation) return { ok: false, message: 'Reservation not found.' };
  const customer = await customerOf(env, reservation.customer_id);
  if (!customer?.phone || normalize(customer.phone) !== normalize(customerPhone)) return { ok: false, message: 'This meeting belongs to another customer.' };
  if (reservation.status === 'cancelled') return { ok: true, message: 'This meeting is already cancelled.' };
  if (reservation.assigned_team_member.startsWith('booking:')) return { ok: false, message: 'This meeting is being booked. Please retry cancellation shortly.' };
  if (['completed', 'no_show'].includes(reservation.status)) return { ok: false, message: 'This meeting is already closed.' };
  if (reservation.google_event_id && !await cancelCall(env, reservation.google_event_id)) return { ok: false, message: 'Calendar cancellation failed. Your meeting has not been marked cancelled; please retry.' };
  const saved = await env.DB.prepare("UPDATE meeting_reservations SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = ? AND assigned_team_member = ?")
    .bind(new Date().toISOString(), reservationId, reservation.status, reservation.assigned_team_member).run();
  return { ok: saved.meta.changes === 1, message: saved.meta.changes === 1 ? `Meeting ${reservationId} cancelled.` : 'The meeting changed during cancellation. Please retry.' };
}

/** Check for urgent callbacks in team_polling status that have been unaccepted for > 5 minutes and escalate to owner */
export async function checkAndEscalateUrgentMeetings(env: Env, now = Date.now()): Promise<number> {
  if (!env.DB) return 0;
  const fiveMinAgo = new Date(now - 5 * 60_000).toISOString();
  const pending = await env.DB.prepare(`
    SELECT r.*, c.display_name as customer_name, c.phone as customer_phone
    FROM meeting_reservations r
    JOIN customers c ON c.id = r.customer_id
    WHERE r.status = 'team_polling' AND r.format = 'phone_call' AND r.created_at <= ? AND r.assigned_team_member = 'pending_team'
    LIMIT 5
  `).bind(fiveMinAgo).all<MeetingReservationRecord & { customer_name: string; customer_phone: string }>().catch(() => ({ results: [] }));

  let escalated = 0;
  const ownerPhones = await resolveOwnerPhones(env);              // every verified, active staff member
  for (const m of pending.results) {
    const escKey = `mtg_escalated:${m.id}`;
    const already = await env.DB.prepare('SELECT at FROM bot_limits WHERE key = ?').bind(escKey).first<{ at: number }>().catch(() => null);
    if (already) continue;

    let delivered = 0;
    for (const ownerPhone of ownerPhones) {
      const sent = await sendText(
        env,
        ownerPhone,
        `⚠️ *ESCALATION: UNACCEPTED URGENT CALLBACK*\n\nReservation ID: ${m.id}\nClient: ${m.customer_name || 'Client'}\nPhone: +${m.customer_phone}\n\nNo on-duty staff accepted this request within 5 minutes. Please review immediately in Admin → Leads / Meetings.`
      );
      if (sent) delivered++;
    }
    if (!delivered) { console.error(`[meetings] urgent escalation ${m.id} reached nobody (owner number?); retrying next tick`); continue; }
    await env.DB.prepare('INSERT INTO bot_limits (key, n, at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET n = n + 1, at = excluded.at')
      .bind(escKey, now).run().catch(() => {});
    escalated++;
  }
  return escalated;
}

