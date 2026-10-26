import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { handleTeamCommand, getTeamMemberRole } from '../bot/team-commands';
import { createQuotationDraft } from '../lib/quotations';
import { draftParams } from './quotation-fixtures';
import { verifyAll } from './staff-fixtures';

test('Team WhatsApp Command Center (/team namespace)', async (t) => {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: 'export default { fetch() { return new Response("ok"); } }',
    compatibilityDate: '2026-09-25',
    d1Databases: ['DB'],
  }));

  const db = await mf.getD1Database('DB') as any;
  const files = (await readdir('migrations')).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    const sql = (await readFile(`migrations/${file}`, 'utf8')).replace(/--[^\n]*/g, '').replace(/\r?\n/g, ' ');
    await db.exec(sql);
  }

  const env = {
    DB: db,
    OWNER_WHATSAPP: '', TEAM_WHATSAPP: '',          // production shape; the env lists are ignored
  } as any;

  // Seed sample team member, permissions, lead, customer, and meeting
  await db.prepare("INSERT INTO team_members (id, slug, name, role, id_code, bio, whatsapp) VALUES ('tm-0', 'lead', 'Asha Nair', 'Founder', 'LF-001', 'Lead bio', '919999999999'), ('tm-1', 'sales-rep', 'Bob Sales', 'Sales Consultant', 'LF-002', 'Sales bio', '918888888888')").run();
  await db.prepare("INSERT INTO team_permissions (whatsapp, role, granted_by) VALUES ('918888888888', 'sales', '919999999999')").run();     // legacy: narrows nothing
  await verifyAll(db);                                       // Admin → Team: both members are active and verified
  await db.prepare("INSERT INTO leads (id, source, name, service, status, created_at) VALUES ('lead-1', 'whatsapp', 'Charlie Travel', 'website', 'new', datetime('now'))").run();
  await db.prepare("INSERT INTO customers (id, wa_id, phone, display_name) VALUES ('LF-C-100', '917777777777', '917777777777', 'Charlie')").run();
  await db.prepare("INSERT INTO customer_projects (id, customer_id, service_key, title) VALUES ('LF-P-100', 'LF-C-100', 'website', 'Travel Website')").run();
  await db.prepare("INSERT INTO meeting_reservations (id, project_id, customer_id, format, assigned_team_member, start_at, end_at, status) VALUES ('LF-M-100', 'LF-P-100', 'LF-C-100', 'google_meet', 'Bob Sales', datetime('now'), datetime('now', '+30 minutes'), 'confirmed')").run();

  const qDraft = await createQuotationDraft(db, draftParams({ projectId: 'LF-P-100', customerId: 'LF-C-100' }));

  await t.test('1. Role resolution: every verified member is admin (LF-001 and a "sales" role row alike)', async () => {
    const owner = await getTeamMemberRole(env, '919999999999');
    assert.equal(owner?.role, 'admin');
    assert.equal(owner?.name, 'Asha Nair');

    const sales = await getTeamMemberRole(env, '918888888888');
    assert.equal(sales?.role, 'admin');
    assert.equal(sales?.name, 'Bob Sales');

    const unknown = await getTeamMemberRole(env, '911111111111');
    assert.equal(unknown, null, 'Unregistered numbers return null');
  });

  await t.test('2. Unauthorized message is rejected with ⛔', async () => {
    const replies: string[] = [];
    const handled = await handleTeamCommand(env, Date.now(), '911111111111', '/team leads today', async (msg) => {
      replies.push(msg);
    });
    assert.equal(handled, true);
    assert.match(replies[0], /⛔ Unauthorized/);
  });

  await t.test('3. /team help returns command guide', async () => {
    const replies: string[] = [];
    await handleTeamCommand(env, Date.now(), '919999999999', '/team help', async (msg) => {
      replies.push(msg);
    });
    assert.match(replies[0], /LegitForge.*Team Commands/);
    assert.match(replies[0], /\/team status/);
  });

  await t.test('4. /team status summarizes daily metrics', async () => {
    const replies: string[] = [];
    await handleTeamCommand(env, Date.now(), '919999999999', '/team status', async (msg) => {
      replies.push(msg);
    });
    assert.match(replies[0], /LegitForge OS Status/);
    assert.match(replies[0], /Quotes Pending Approval/);
  });

  await t.test('5. /team leads today queries real leads', async () => {
    const replies: string[] = [];
    await handleTeamCommand(env, Date.now(), '919999999999', '/team leads today', async (msg) => {
      replies.push(msg);
    });
    assert.match(replies[0], /Charlie Travel/);
  });

  await t.test('6. /team bookings today returns confirmed meetings', async () => {
    const replies: string[] = [];
    await handleTeamCommand(env, Date.now(), '919999999999', '/team bookings today', async (msg) => {
      replies.push(msg);
    });
    assert.match(replies[0], /Today's Confirmed Bookings/);
    assert.match(replies[0], /Bob Sales/);
  });

  await t.test('7. /team quote pending & approval workflow', async () => {
    const replies: string[] = [];
    // A. View pending
    await handleTeamCommand(env, Date.now(), '919999999999', '/team quotes pending', async (msg) => {
      replies.push(msg);
    });
    assert.match(replies[0], new RegExp(qDraft.id));

    // B. A member with only a "sales" role row approves like anyone else (roles narrow nothing)
    const salesReplies: string[] = [];
    await handleTeamCommand(env, Date.now(), '918888888888', `/team quote approve ${qDraft.id} v${qDraft.version} ${qDraft.content_hash}`, async (msg) => {
      salesReplies.push(msg);
    });
    assert.match(salesReplies[0], new RegExp(`Quotation Approved: ${qDraft.id}`));

    // C. The other member's approval of the same exact version is idempotent
    const ownerReplies: string[] = [];
    await handleTeamCommand(env, Date.now(), '919999999999', `/team quote approve ${qDraft.id} v${qDraft.version} ${qDraft.content_hash}`, async (msg) => {
      ownerReplies.push(msg);
    });
    assert.match(ownerReplies[0], new RegExp(`Quotation Approved: ${qDraft.id}`));

    // D. Verify D1 status updated, by the first approver
    const updated = (await db.prepare("SELECT status, approved_by FROM quotations WHERE id = ?").bind(qDraft.id).first()) as any;
    assert.equal(updated.status, 'approved');
    assert.equal(updated.approved_by, '918888888888');

    // E. Verify audit log entry: role admin, the member's own phone
    const audit = (await db.prepare("SELECT * FROM audit_events WHERE target_id = ?").bind(qDraft.id).first()) as any;
    assert.equal(audit.action_type, 'quote_approved');
    assert.equal(audit.actor_role, 'admin');
    assert.equal(audit.actor_identity, '918888888888');
  });

  await t.test('8. /team pricing lists active approved rates', async () => {
    // Seed approved pricing rule with full provenance
    await db.prepare(`
      INSERT INTO pricing_rules (id, service_key, component_key, component_name, rate_type, base_amount, currency, tax_rate, is_active, version, approved_by, notes, approval_status, effective_from, review_at, amount_unit, source_ref)
      VALUES ('PR-TEST-1', 'signage', 'screen_sub', 'MR Signage Screen Subscription', 'monthly_subscription', 2499, 'INR', 0, 1, 1, 'admin@legitforge.com', 'Approved by admin', 'approved', '2026-01-01', '2099-01-01', 'major', 'Approved Card')
    `).run();

    const replies: string[] = [];
    await handleTeamCommand(env, Date.now(), '919999999999', '/team pricing', async (msg) => {
      replies.push(msg);
    });
    assert.match(replies[0], /Approved Business Pricing/);
    assert.match(replies[0], /MR Signage/);
  });

  await mf.dispose();
});
