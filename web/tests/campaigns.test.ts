import test from 'node:test';
import assert from 'node:assert/strict';
import { businessDb } from './business-db';
import { seedStaff } from './staff-fixtures';
import {
  generateCampaignId,
  generateR2MediaKey,
  createMarketingCampaign,
  approveMarketingCampaign,
  getEligibleRecipients,
  handleOptOutRequest,
  purgeExpiredCampaignMedia,
} from '../lib/campaigns';

test('Media Library: R2 prefix separation and 30-day auto-expiry metadata', () => {
  const fixedNow = new Date('2026-10-21T12:00:00Z');

  // 1. Campaign media gets 30-day auto-expiry prefix
  const campaignKey = generateR2MediaKey('campaign', 'cam_123', 'banner promo.jpg', fixedNow);
  assert.equal(campaignKey.isTemporary, true);
  assert.equal(campaignKey.expiresAt, '2026-11-20');
  assert.equal(campaignKey.key, 'campaigns/2026-11-20/cam_123/banner_promo.jpg');

  // 2. Quotation PDF is permanent (never auto-deleted)
  const quoteKey = generateR2MediaKey('quotation', 'LF-Q-202610-001', 'anything.pdf', fixedNow);
  assert.equal(quoteKey.isTemporary, false);
  assert.equal(quoteKey.key, 'quotations/LF-Q-202610-001.pdf');

  // 3. Project portfolio media is permanent
  const projectKey = generateR2MediaKey('project', 'proj_abc', 'screenshot.png', fixedNow);
  assert.equal(projectKey.isTemporary, false);
  assert.equal(projectKey.key, 'projects/proj_abc/screenshot.png');
});

test('Campaign Engine: Draft creation and role authorization', async (t) => {
  const db = await businessDb(t);

  const campaign = await createMarketingCampaign(db, {
    title: 'Diwali Web Launch Special',
    serviceKey: 'website',
    messageTemplate: 'Transform your business with a high-performance web platform.',
  });

  assert.equal(campaign.status, 'draft');
  assert.equal(campaign.send_count, 0);

  // Sales role cannot approve marketing campaign
  const salesAttempt = await approveMarketingCampaign(db, campaign.id, 'Bob Sales', 'sales');
  assert.equal(salesAttempt.ok, false);
  assert.match(salesAttempt.error || '', /not authorized/i);

  // A verified, active Admin → Team member approves (no role row needed)
  await seedStaff(db, [{ phone: '919847099999' }]);
  const adminApproval = await approveMarketingCampaign(db, campaign.id, '919847099999', 'admin');
  assert.equal(adminApproval.ok, true);
  assert.equal(adminApproval.campaign?.status, 'approved');
  assert.match(adminApproval.campaign?.approved_by || '', /919847099999 \(admin\)/);
});

test('Compliance & Suppression: DPDP 2025 opt-in filtering and instant STOP handling', async (t) => {
  const db = await businessDb(t);

  // 1. Seed 4 contacts with different consent states
  await db.prepare(`
    INSERT INTO contact_consent (id, phone_normalized, consent_status, consent_source, consented_at, evidence_ref)
    VALUES
      ('c1', '919847011111', 'consented', 'web_form_optin', datetime('now'), 'form:explicit-marketing-checkbox:1'),
      ('c2', '919847022222', 'missing', 'excel_import_quarantine', null, null),
      ('c3', '919847033333', 'opted_out', 'whatsapp_stop', null, null),
      ('c4', '919847044444', 'suppressed', 'manual_block', null, null)
  `).run();

  // 2. Fetch eligible recipients: ONLY consented contacts allowed
  const eligible = await getEligibleRecipients(db);
  assert.equal(eligible.length, 1, 'Only strictly consented contacts may be targeted');
  assert.equal(eligible[0].phone, '919847011111');
  assert.equal(eligible[0].consentSource, 'web_form_optin');

  // 3. Contact 1 sends "STOP"
  const optOut = await handleOptOutRequest(db, '919847011111');
  assert.equal(optOut.ok, true);

  // Verify contact is now marked opted_out in database
  const row = await db.prepare(
    'SELECT consent_status, opted_out_at, evidence_ref FROM contact_consent WHERE phone_normalized = ?'
  ).bind('919847011111').first<any>();
  assert.equal(row.consent_status, 'opted_out');
  assert.ok(row.opted_out_at);
  assert.equal(row.evidence_ref, 'user_reply_stop');

  // 4. Re-query eligible recipients: zero contacts left
  const eligibleAfterStop = await getEligibleRecipients(db);
  assert.equal(eligibleAfterStop.length, 0, 'Must have zero recipients after opt-out suppression');
});

test('campaign approval rejects caller-granted roles and records the real staff approval once', async (t) => {
  const db = await businessDb(t);
  const campaign = await createMarketingCampaign(db, { title: 'Review only', serviceKey: 'website', messageTemplate: 'Approved information' });
  assert.equal((await approveMarketingCampaign(db, campaign.id, '919847099999', 'admin')).ok, false, 'not on the roster');
  // the env list is no authority: only an active, verified Admin → Team member is
  const env = { DB: db, OWNER_WHATSAPP: '919847099999' } as any;
  assert.equal((await approveMarketingCampaign(db, campaign.id, '919847099999', 'admin', env)).ok, false);
  await seedStaff(db, [{ phone: '919847099999' }]);
  assert.equal((await approveMarketingCampaign(db, campaign.id, '919847099999', 'owner', env)).ok, false, 'a label is not an authority: every member is admin');
  const accepted = await approveMarketingCampaign(db, campaign.id, '919847099999', 'admin', env);
  assert.equal(accepted.ok, true);
  assert.equal((await approveMarketingCampaign(db, campaign.id, '919847099999', 'admin', env)).ok, false);
  const audit = await db.prepare("SELECT actor_identity, actor_role, target_id FROM audit_events WHERE action_type = 'campaign_approved'").all<any>();
  assert.equal(audit.results.length, 1);
  assert.equal(audit.results[0].actor_identity, '919847099999');
  assert.equal(audit.results[0].actor_role, 'admin');
  assert.equal(audit.results[0].target_id, campaign.id);
});

test('recipient eligibility requires recorded evidence, timestamp, matching scope and no previous opt-out', async (t) => {
  const db = await businessDb(t);
  await db.prepare(`INSERT INTO contact_consent (id, phone_normalized, consent_status, consent_source, consented_at, evidence_ref, consent_scope, opted_out_at) VALUES
    ('valid', '919847011111', 'consented', 'explicit_form', datetime('now'), 'form:1', 'marketing', null),
    ('missing-evidence', '919847022222', 'consented', 'import', datetime('now'), null, 'all', null),
    ('missing-date', '919847033333', 'consented', 'explicit_form', null, 'form:3', 'all', null),
    ('wrong-scope', '919847044444', 'consented', 'explicit_form', datetime('now'), 'form:4', 'transactional', null),
    ('future', '919847055555', 'consented', 'explicit_form', datetime('now', '+1 day'), 'form:5', 'all', null),
    ('old-stop', '919847066666', 'consented', 'explicit_form', datetime('now'), 'form:6', 'all', datetime('now'))`).run();
  assert.deepEqual((await getEligibleRecipients(db)).map((row) => row.phone), ['919847011111']);
  assert.deepEqual((await getEligibleRecipients(db, 500, 'transactional')).map((row) => row.phone), ['919847044444']);
  const campaign = await createMarketingCampaign(db, { title: 'Draft', serviceKey: 'website', messageTemplate: 'Draft' });
  await handleOptOutRequest(db, '9847011111', campaign.id);
  await handleOptOutRequest(db, '+91 98470 11111', campaign.id);
  assert.equal((await db.prepare('SELECT optout_count FROM marketing_campaigns WHERE id = ?').bind(campaign.id).first<any>()).optout_count, 1);
  assert.deepEqual(await getEligibleRecipients(db), []);
});

test('marketing cleanup deletes only expired campaign objects older than 30 days', async () => {
  const now = Date.parse('2026-11-21T12:00:00Z'), old = new Date('2026-10-20T12:00:00Z');
  const removed: string[] = [], prefixes: string[] = [];
  const bucket = {
    list: async ({ prefix }: { prefix: string }) => {
      prefixes.push(prefix);
      return { truncated: false, objects: [
        { key: 'campaigns/2026-11-20/cam_1/expired.png', uploaded: old },
        { key: 'campaigns/2026-11-20/cam_1/fresh.png', uploaded: new Date(now - 1000) },
        { key: 'campaigns/2026-12-20/cam_1/future.png', uploaded: old },
        { key: 'campaigns/2026-02-31/cam_1/invalid-date.png', uploaded: old },
        { key: 'quotations/LF-Q-1.pdf', uploaded: old }, { key: 'projects/p1/image.png', uploaded: old },
        { key: 'leads/customer/document.pdf', uploaded: old },
      ] };
    },
    delete: async (keys: string[]) => { removed.push(...keys); },
  } as any;
  assert.deepEqual(await purgeExpiredCampaignMedia(bucket, now), { deleted: 1, cursor: '' });
  assert.deepEqual(removed, ['campaigns/2026-11-20/cam_1/expired.png']); assert.deepEqual(prefixes, ['campaigns/']);
  assert.throws(() => generateR2MediaKey('campaign', '../quotations', 'asset.png'), /identifier/);
});

test('marketing cleanup has a bounded page budget and returns its continuation cursor', async () => {
  let calls = 0;
  const bucket = { list: async () => ({ truncated: true, cursor: `page-${++calls}`, objects: [] }), delete: async () => {} } as any;
  assert.deepEqual(await purgeExpiredCampaignMedia(bucket, Date.parse('2026-11-21T12:00:00Z')), { deleted: 0, cursor: 'page-5' });
  assert.equal(calls, 5);
});
