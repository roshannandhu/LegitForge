import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { businessDb } from './business-db';
import { generateMeetingId, createMeetingRequest, handleTeamMeetingVote, confirmMeetingRequest, cancelMeetingRequest, checkAndEscalateUrgentMeetings } from '../bot/meeting-coordinator';

const NOW = Date.parse('2026-10-21T04:30:00Z');
const STANDARD = Date.parse('2026-10-22T05:30:00Z');
const CUSTOM = Date.parse('2026-10-25T01:00:00Z');
const PHONE = '919847011111', SALES = '919847099992', OWNER = '919847099993', PROFILE = '919847099991';   // SALES: active member; PROFILE: a public "Founder" profile, deactivated (so not staff); OWNER: in the (ignored) env only

async function setup(t: TestContext, calendar = false) {
  const db = await businessDb(t);
  await db.prepare("INSERT INTO customers (id, wa_id, phone, display_name) VALUES ('customer', ?, ?, 'Sara'), ('other', '919847022222', '919847022222', 'Other')").bind(PHONE, PHONE).run();
  await db.prepare("INSERT INTO customer_projects (id, customer_id, service_key, title) VALUES ('project', 'customer', 'website', 'Site'), ('other-project', 'other', 'website', 'Other site')").run();
  await db.prepare("INSERT INTO team_members (id, slug, name, role, id_code, bio, whatsapp) VALUES ('viewer', 'viewer', 'Public Founder', 'Owner / Founder', 'LF-001', 'bio', '919847099991'), ('sales', 'sales', 'Sales', 'Consultant', 'LF-002', 'bio', ?)").bind(SALES).run();
  await db.prepare("UPDATE team_members SET is_active = 0 WHERE id = 'viewer'").run();      // Admin → Team: only SALES is active; the public profile is deactivated
  await db.prepare("INSERT INTO team_permissions (whatsapp, role, granted_by) VALUES (?, 'sales', 'owner')").bind(SALES).run();
  await db.prepare("INSERT INTO bot_team (whatsapp, name) VALUES (?, 'Sales')").bind(SALES).run();
  const state = {
    messages: [] as Record<string, any>[], events: new Map<string, Record<string, any>>(),
    busy: false, unavailable: false, noMeet: false, creates: 0, deleteStatus: 200, graphDown: false,
  };
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input)), body = init.body ? JSON.parse(url.hostname === 'oauth2.googleapis.com' ? '{}' : String(init.body)) : {};
    const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (url.hostname === 'oauth2.googleapis.com') return response({ access_token: 'test-token' });
    if (url.hostname === 'www.googleapis.com') {
      if (state.unavailable) return response({}, 503);
      if (url.pathname.endsWith('/freeBusy')) return response({ calendars: { primary: { busy: state.busy ? [{ start: body.timeMin, end: body.timeMax }] : [] } } });
      const id = decodeURIComponent(url.pathname.split('/').at(-1)!);
      if (init.method === 'POST') {
        state.creates++;
        const event = { ...body, htmlLink: 'https://calendar.google.com/event/test', ...(state.noMeet ? {} : { hangoutLink: 'https://meet.google.com/test-meeting' }) };
        state.events.set(event.id, event);
        return response(event);
      }
      if (init.method === 'DELETE') {
        if (state.deleteStatus !== 200) return response({}, state.deleteStatus);
        state.events.delete(id); return response({});
      }
      return state.events.has(id) ? response(state.events.get(id)) : response({}, 404);
    }
    if (url.hostname === 'graph.facebook.com') {
      if (state.graphDown) return response({}, 500);
      state.messages.push(body);
      return response({ messages: [{ id: 'test-message-' + state.messages.length }] });
    }
    throw new Error('Unexpected external request: ' + url.origin);
  });
  const env = {
    DB: db, OWNER_WHATSAPP: OWNER, TEAM_WHATSAPP: '',             // the env lists are ignored
    WA_ACCESS_TOKEN: 'test-only', WA_PHONE_NUMBER_ID: 'test-number',
    run: { calls: 0, t0: NOW, out: [] },
    ...(calendar ? { GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-only', GOOGLE_REFRESH_TOKEN: 'test-only' } : {}),
  } as any;
  const request = (extra: Record<string, unknown> = {}) => createMeetingRequest(env, {
    customerId: 'customer', customerPhone: PHONE, customerName: 'Untrusted name', projectId: 'project', startAtMs: CUSTOM,
    format: 'phone_call', ...extra,
  } as any, NOW);
  return { db, env, state, request };
}

test('meeting IDs retain the documented display format', () => {
  assert.equal(generateMeetingId(1, new Date(NOW)), 'LF-M-20261021-001');
});

test('standard selection creates an actual event, stores its Meet link, notifies both sides and deduplicates retries', async (t) => {
  const { db, env, state, request } = await setup(t, true);
  const first = await request({ startAtMs: STANDARD, format: 'google_meet', requestKey: 'call-immutable-1' });
  assert.equal(first.reservation.status, 'confirmed');
  assert.equal(first.requiresTeamPolling, false);
  assert.ok(first.reservation.google_event_id);
  assert.equal(first.reservation.meet_link, 'https://meet.google.com/test-meeting');
  assert.equal(state.creates, 1);
  assert.ok(state.messages.some((message) => message.to === PHONE && message.text?.body.includes('confirmed')));
  assert.ok(state.messages.some((message) => message.to === SALES && message.text?.body.includes('confirmed')), 'the verified staff are told');
  assert.ok(!state.messages.some((message) => message.to === OWNER || message.to === PROFILE), 'an env number and a deactivated profile are not');
  const repeat = await request({ startAtMs: STANDARD, format: 'google_meet', requestKey: 'call-immutable-1' });
  assert.equal(repeat.reservation.id, first.reservation.id);
  assert.equal(state.creates, 1);
  assert.equal((await db.prepare('SELECT count(*) AS c FROM meeting_reservations').first<any>()).c, 1);
  assert.equal((await confirmMeetingRequest(env, PHONE, first.reservation.id, NOW)).ok, true);
  assert.equal(state.creates, 1);
});

test('busy or unavailable calendars and absent Meet links cannot produce confirmed reservations', async (t) => {
  for (const failure of ['busy', 'unavailable', 'noMeet'] as const) {
    await t.test(failure, async (child) => {
      const { state, request } = await setup(child, true);
      state[failure] = true;
      const result = await request({ startAtMs: STANDARD, format: 'google_meet' });
      assert.equal(result.reservation.status, 'team_polling');
      assert.equal(result.reservation.meet_link, null);
      assert.ok(!state.messages.some((message) => message.to === PHONE && message.text?.body.includes('confirmed')));
    });
  }
});

test('custom time goes through an authorized private host vote and customer acceptance with database-resolved identity', async (t) => {
  const { db, env, state, request } = await setup(t);
  const { reservation } = await request();
  assert.equal(reservation.status, 'team_polling');
  assert.ok(state.messages.some((message) => message.to === SALES && message.interactive?.body?.text.includes(reservation.id)));
  assert.ok(!state.messages.some((message) => message.to === PHONE));
  assert.ok(!state.messages.some((message) => message.to === PROFILE || message.to === OWNER), 'only active Team members are polled');
  assert.equal((await handleTeamMeetingVote(env, PROFILE, 'accept', reservation.id, undefined, NOW)).ok, false, 'a public "Owner / Founder" title grants no role');
  const vote = await handleTeamMeetingVote(env, SALES, 'accept', reservation.id, { phone: SALES, name: 'Wrong recipient' }, NOW);
  assert.equal(vote.ok, true);
  assert.match(vote.message, /awaiting their confirmation/);
  assert.equal((await db.prepare('SELECT status FROM meeting_reservations WHERE id = ?').bind(reservation.id).first<any>()).status, 'offered_to_client');
  assert.ok(state.messages.some((message) => message.to === PHONE && message.interactive?.action.buttons[0].reply.id === 'mtg_confirm:' + reservation.id));
  assert.equal((await confirmMeetingRequest(env, '919847022222', reservation.id, NOW)).ok, false);
  assert.equal((await confirmMeetingRequest(env, PHONE, reservation.id, NOW)).ok, true);
  assert.equal((await db.prepare('SELECT status FROM meeting_reservations WHERE id = ?').bind(reservation.id).first<any>()).status, 'confirmed');
  assert.equal((await handleTeamMeetingVote(env, OWNER, 'accept', reservation.id, undefined, NOW)).ok, false, 'an env-listed number is no host');
});

test('expired, cancelled and unsupported Google Meet polls cannot be accepted', async (t) => {
  const { db, env, request } = await setup(t);
  const first = await request();
  assert.equal((await handleTeamMeetingVote(env, SALES, 'accept', first.reservation.id, undefined, NOW + 25 * 3_600_000)).ok, false);
  await db.prepare("UPDATE meeting_reservations SET status = 'cancelled' WHERE id = ?").bind(first.reservation.id).run();
  assert.equal((await handleTeamMeetingVote(env, SALES, 'accept', first.reservation.id, undefined, NOW)).ok, false);
  const meet = await request({ format: 'google_meet' });
  assert.equal((await handleTeamMeetingVote(env, SALES, 'accept', meet.reservation.id, undefined, NOW)).ok, false);
  assert.equal((await confirmMeetingRequest(env, PHONE, meet.reservation.id, NOW)).ok, false);
});

test('concurrent customer confirmations cannot double-book an overlapping local slot', async (t) => {
  const { db, env, request } = await setup(t);
  const first = await request(), second = await request();
  await handleTeamMeetingVote(env, SALES, 'accept', first.reservation.id, undefined, NOW);
  await handleTeamMeetingVote(env, SALES, 'accept', second.reservation.id, undefined, NOW);
  const results = await Promise.all([confirmMeetingRequest(env, PHONE, first.reservation.id, NOW), confirmMeetingRequest(env, PHONE, second.reservation.id, NOW)]);
  assert.equal(results.filter((result) => result.ok).length, 1);
  assert.equal((await db.prepare("SELECT count(*) AS c FROM meeting_reservations WHERE status = 'confirmed'").first<any>()).c, 1);
});

test('project/customer mismatch and past requests are rejected before persistence', async (t) => {
  const { db, request } = await setup(t);
  await assert.rejects(request({ projectId: 'other-project' }), /does not belong/);
  await assert.rejects(request({ customerPhone: '919847022222' }), /identity/);
  await assert.rejects(request({ startAtMs: NOW - 1 }), /future/);
  assert.equal((await db.prepare('SELECT count(*) AS c FROM meeting_reservations').first<any>()).c, 0);
});

test('calendar cancellation failure preserves confirmed status and a retry cancels the actual event', async (t) => {
  const { db, env, state, request } = await setup(t, true);
  const { reservation } = await request({ startAtMs: STANDARD, format: 'google_meet' });
  state.deleteStatus = 503;
  assert.equal((await cancelMeetingRequest(env, PHONE, reservation.id)).ok, false);
  assert.equal((await db.prepare('SELECT status FROM meeting_reservations WHERE id = ?').bind(reservation.id).first<any>()).status, 'confirmed');
  state.deleteStatus = 200;
  assert.equal((await cancelMeetingRequest(env, PHONE, reservation.id)).ok, true);
  assert.equal(state.events.size, 0);
  assert.equal((await db.prepare('SELECT status FROM meeting_reservations WHERE id = ?').bind(reservation.id).first<any>()).status, 'cancelled');
});

test('urgent escalation reaches every verified staff member, and is retried when nothing was delivered', async (t) => {
  const { db, env, state, request } = await setup(t);
  const { reservation } = await request();
  const later = NOW + 6 * 60_000;
  const escalated = () => db.prepare('SELECT at FROM bot_limits WHERE key = ?').bind(`mtg_escalated:${reservation.id}`).first();
  const errors = t.mock.method(console, 'error', () => {});
  state.messages.length = 0;
  state.graphDown = true;
  assert.equal(await checkAndEscalateUrgentMeetings(env, later), 0, 'a send that did not go out is not an escalation');
  assert.equal(await escalated(), null, 'the key stays unwritten so the next tick retries');
  assert.ok(errors.mock.calls.some((call) => String(call.arguments[0]).includes(reservation.id)), 'the failure is logged');
  state.graphDown = false;
  assert.equal(await checkAndEscalateUrgentMeetings(env, later), 1);
  assert.ok(state.messages.some((message) => message.to === SALES && message.text?.body.includes('ESCALATION') && message.text.body.includes(reservation.id)));
  assert.ok(!state.messages.some((message) => message.to === PROFILE || message.to === OWNER), 'nobody else is told');
  assert.ok(await escalated());
  state.messages.length = 0;
  assert.equal(await checkAndEscalateUrgentMeetings(env, later), 0, 'escalated once only');
  assert.equal(state.messages.length, 0);
});

test('a pending_team confirmation tells every verified staff member', async (t) => {
  const { env, state, request } = await setup(t, true);
  const { reservation } = await request({ startAtMs: STANDARD, format: 'google_meet' });
  assert.equal(reservation.status, 'confirmed');
  assert.ok(state.messages.some((message) => message.to === SALES && message.text?.body.includes(`Meeting ${reservation.id} confirmed`)));
});
