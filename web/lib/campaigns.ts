/**
 * LegitForge AI Business OS — Phase 10 & 11: R2 Media Expiry & Compliant Marketing Campaigns
 * 
 * Consent and media safeguards; live campaign dispatch remains disabled.
 *   1. Media prefix separation: `campaigns/` (30-day lifecycle) vs permanent `quotations/` and `projects/`.
 *   2. Strict Opt-In Enforcement: Only contacts with `consent_status: 'consented'` are eligible.
 *   3. Mandatory Global Suppression: Immediate opt-out upon receiving "STOP" or "UNSUBSCRIBE".
 *   4. Campaign lifecycle: draft -> approved (human role) -> scheduled -> sending -> completed.
 */

export interface CampaignRecord {
  id: string;
  title: string;
  service_key: string;
  status: 'draft' | 'approved' | 'scheduled' | 'sending' | 'completed' | 'paused' | 'cancelled';
  target_scope: string;
  asset_r2_key: string | null;
  message_template: string;
  send_count: number;
  optout_count: number;
  approved_by: string | null;
  scheduled_at: string | null;
  created_at: string;
}

import { normalizePhone } from './excel-import';
import { type Env } from '../bot/io';
import { findStaff, STAFF_OK } from './staff-verification';

export function generateCampaignId(counter = 1, now = new Date()): string {
  const ym = now.toISOString().slice(0, 7).replace('-', '');
  return `LF-CAM-${ym}-${String(counter).padStart(3, '0')}`;
}

/**
 * Generates an R2 storage key with directory separation and lifecycle metadata
 */
export function generateR2MediaKey(
  category: 'campaign' | 'quotation' | 'project',
  identifier: string,
  filename: string,
  now = new Date()
): { key: string; isTemporary: boolean; expiresAt?: string } {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(identifier)) throw new Error('Invalid media identifier.');
  const cleanFilename = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!cleanFilename || /^\.+$/.test(cleanFilename)) throw new Error('Invalid media filename.');

  if (category === 'campaign') {
    // 30-day auto-expiry prefix
    const expiresAt = new Date(now.getTime() + 30 * 86_400_000).toISOString().slice(0, 10);
    return {
      key: `campaigns/${expiresAt}/${identifier}/${cleanFilename}`,
      isTemporary: true,
      expiresAt,
    };
  }

  if (category === 'quotation') {
    return {
      key: `quotations/${identifier}.pdf`,
      isTemporary: false,
    };
  }

  return {
    key: `projects/${identifier}/${cleanFilename}`,
    isTemporary: false,
  };
}

/** Bounded daily cleanup. Both the expiry directory and object age must allow deletion. */
export async function purgeExpiredCampaignMedia(bucket: R2Bucket, now: number, cursor?: string): Promise<{ deleted: number; cursor: string }> {
  if (!Number.isFinite(now)) throw new Error('Invalid cleanup time.');
  const today = new Date(now).toISOString().slice(0, 10);
  let deleted = 0;
  for (let page = 0; page < 5; page++) {
    const list = await bucket.list({ prefix: 'campaigns/', limit: 1000, cursor: cursor || undefined });
    const expired = list.objects.filter((object) => {
      const match = /^campaigns\/(\d{4}-\d{2}-\d{2})\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}\/[^/]+$/.exec(object.key);
      return match && Number.isFinite(Date.parse(match[1])) && new Date(match[1]).toISOString().slice(0, 10) === match[1]
        && match[1] <= today && object.uploaded.getTime() <= now - 30 * 86_400_000;
    }).map((object) => object.key);
    if (expired.length) { await bucket.delete(expired); deleted += expired.length; }
    if (!list.truncated) return { deleted, cursor: '' };
    cursor = list.cursor;
  }
  return { deleted, cursor: cursor || '' };
}

/**
 * Creates a draft marketing campaign (requires human approval before dispatch)
 */
export async function createMarketingCampaign(
  db: D1Database,
  params: {
    title: string;
    serviceKey: string;
    messageTemplate: string;
    targetScope?: string;
    assetR2Key?: string;
    scheduledAt?: string;
  }
): Promise<CampaignRecord> {
  const nowIso = new Date().toISOString();
  const prefix = `LF-CAM-${nowIso.slice(0, 7).replace('-', '')}-`;

  const campaign = await db.prepare(`
    INSERT INTO marketing_campaigns (
      id, title, service_key, status, target_scope, asset_r2_key,
      message_template, send_count, optout_count, scheduled_at, created_at
    ) SELECT ? || printf('%03d', coalesce(max(CAST(substr(id, ?) AS INTEGER)), 0) + 1), ?, ?, 'draft', ?, ?, ?, 0, 0, ?, ?
      FROM marketing_campaigns WHERE id LIKE ?
      RETURNING *
  `).bind(
    prefix, prefix.length + 1,
    params.title,
    params.serviceKey,
    params.targetScope || 'all',
    params.assetR2Key || null,
    params.messageTemplate,
    params.scheduledAt || null,
    nowIso, `${prefix}%`
  ).first<CampaignRecord>();
  if (!campaign) throw new Error('Campaign creation did not persist.');
  return campaign;
}

/**
 * Approves a campaign for dispatch. Any staff member may: an active, verified Admin → Team member (role 'admin', no permission row needed).
 */
export async function approveMarketingCampaign(
  db: D1Database,
  campaignId: string,
  approverIdentity: string,
  approverRole: string,
  _authorityEnv?: Env                    // kept for callers: the roster is read from `db`
): Promise<{ ok: boolean; error?: string; campaign?: CampaignRecord }> {
  // A caller-supplied label is never an authority to grant approval: the staff roster is.
  const identity = normalizePhone(approverIdentity) || '';
  const staff = identity ? await findStaff(db, identity) : null;
  if (!staff || approverRole !== 'admin') {
    return { ok: false, error: `Role '${approverRole}' is not authorized to approve marketing campaigns.` };
  }

  const campaign = await db.prepare(
    'SELECT * FROM marketing_campaigns WHERE id = ?'
  ).bind(campaignId).first<CampaignRecord>();

  if (!campaign) return { ok: false, error: `Campaign ${campaignId} not found.` };
  if (campaign.status !== 'draft') {
    return { ok: false, error: `Campaign is in status '${campaign.status}' and cannot be approved.` };
  }

  const updated: CampaignRecord = {
    ...campaign,
    status: 'approved',
    approved_by: `${identity} (admin)`,
  };
  const [saved] = await db.batch([
    db.prepare(`UPDATE marketing_campaigns SET status = 'approved', approved_by = ? WHERE id = ? AND status = 'draft' AND EXISTS (SELECT 1 FROM team_members WHERE REPLACE(whatsapp, '+', '') = ? AND ${STAFF_OK})`)
      .bind(updated.approved_by, campaignId, identity),
    db.prepare("INSERT INTO audit_events (actor_identity, actor_role, action_type, target_id, before_state, after_state) SELECT ?, ?, 'campaign_approved', ?, ?, ? WHERE changes() = 1")
      .bind(identity, 'admin', campaignId, JSON.stringify(campaign), JSON.stringify(updated)),
  ]);
  if (saved.meta.changes !== 1) return { ok: false, error: 'Campaign or approver access changed before approval. Review it again.' };

  return { ok: true, campaign: updated };
}

/**
 * Queries strictly consented recipients for a campaign (enforces DPDP 2025 opt-in)
 */
export async function getEligibleRecipients(
  db: D1Database,
  limit = 500,
  scope = 'marketing'
): Promise<{ phone: string; consentSource: string; consentedAt: string | null }[]> {
  // Contacts with missing consent, opted-out, or suppressed are strictly excluded
  const rows = await db.prepare(`
    SELECT phone_normalized as phone, consent_source as consentSource, consented_at as consentedAt
    FROM contact_consent
    WHERE consent_status = 'consented'
      AND consented_at IS NOT NULL AND datetime(consented_at) <= datetime('now')
      AND opted_out_at IS NULL
      AND length(trim(consent_source)) > 0 AND length(trim(coalesce(evidence_ref, ''))) > 0
      AND (consent_scope = 'all' OR consent_scope = ?)
      AND phone_normalized NOT GLOB '*[^0-9]*' AND length(phone_normalized) BETWEEN 10 AND 15 AND substr(phone_normalized, 1, 1) != '0'
    ORDER BY created_at ASC
    LIMIT ?
  `).bind(scope, Math.min(500, Math.max(1, Number.isFinite(limit) ? Math.floor(limit) : 500))).all<{ phone: string; consentSource: string; consentedAt: string | null }>();

  return rows.results;
}

/**
 * Handles STOP or UNSUBSCRIBE message by immediately adding contact to global suppression ledger
 */
export async function handleOptOutRequest(
  db: D1Database,
  phone: string,
  campaignId?: string
): Promise<{ ok: boolean; phoneNormalized: string }> {
  const normPhone = normalizePhone(phone);
  if (!normPhone) throw new Error('Invalid opt-out phone.');
  const nowIso = new Date().toISOString();
  const consentId = `consent_${normPhone}`;

  // 1. Mark as opted_out in contact_consent
  const changed = await db.prepare(`
    INSERT INTO contact_consent (
      id, phone_normalized, consent_status, consent_source, consent_scope,
      opted_out_at, evidence_ref, created_at, updated_at
    ) VALUES (?, ?, 'opted_out', 'whatsapp_stop', 'all', ?, 'user_reply_stop', ?, ?)
    ON CONFLICT(phone_normalized) DO UPDATE SET
      consent_status = 'opted_out',
      consent_scope = 'all',
      opted_out_at = excluded.opted_out_at,
      evidence_ref = excluded.evidence_ref,
      updated_at = excluded.updated_at
    WHERE contact_consent.consent_status != 'opted_out'
  `).bind(consentId, normPhone, nowIso, nowIso, nowIso).run();

  // 2. Increment campaign optout_count if associated with an active campaign
  if (campaignId && changed.meta.changes === 1) {
    await db.prepare(
      'UPDATE marketing_campaigns SET optout_count = optout_count + 1 WHERE id = ?'
    ).bind(campaignId).run().catch(() => {});
  }

  return { ok: true, phoneNormalized: normPhone };
}
