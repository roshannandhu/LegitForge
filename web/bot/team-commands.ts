/**
 * LegitForge AI Business OS - Team WhatsApp Command Center
 * Authoritative administrative command router under the `/team` namespace.
 * Enforces role-based access control (RBAC), queries real D1 records, and handles approvals.
 */

import { clip, type Env, sendDocument } from './io';
import { loadApprovedPricing } from '../lib/business-brain';
import { approveQuotation, deliverApprovedQuotation, quoteAmount, type QuotationRecord } from '../lib/quotations';
import { findStaff } from '../lib/staff-verification';

const iso = (ms: number) => new Date(ms).toISOString();
const indiaDate = (ms: number) => iso(ms + 19_800_000).slice(0, 10);
const indiaTime = (value: string) => new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`));

export interface TeamMemberRole {
  phone: string;
  name: string;
  /** Every staff member has the same access: 'admin'. */
  role: 'admin';
}

/** Is this phone staff? Only the active members with a WhatsApp number of Admin → Team are (never the studio's own number); all get role 'admin'.
 *  No env list, bot_settings owner, team_permissions row or id code adds or narrows anything. A deactivated, deleted or
 *  number-changed member is null at once, because this reads the roster fresh. */
export async function getTeamMemberRole(env: Env, phone: string): Promise<TeamMemberRole | null> {
  const staff = env.DB ? await findStaff(env.DB, phone) : null;
  return staff ? { phone: staff.phone, name: staff.name || 'Team Member', role: 'admin' } : null;
}

const TEAM_HELP = `🛠️ *LegitForge Business OS — Team Commands*
• \`/team status\` — System & gateway health
• \`/team leads today\` — Today's new customer enquiries
• \`/team leads pending\` — Enquiries awaiting response
• \`/team bookings today\` — Appointments scheduled for today
• \`/team bookings week\` — Appointments for the next 7 days
• \`/team quotes pending\` — Quotations awaiting approval
• \`/team quote <ID>\` — View details of a quotation
• \`/team quote approve <ID> v<VERSION> <HASH>\` — Approve reviewed exact snapshot
• \`/team quote send <ID>\` — Store and dispatch an approved PDF
• \`/team pricing\` — View active approved service rates
• \`/team who\` — Team alert availability status`;

/**
 * Handles incoming `/team` commands from authorized team members.
 * Returns true if the message was handled as a team command.
 */
export async function handleTeamCommand(
  env: Env,
  now: number,
  senderPhone: string,
  text: string,
  reply: (msg: string) => Promise<void>
): Promise<boolean> {
  const trimmed = text.trim();
  if (!/^\/team(?:\s|$)/i.test(trimmed)) {
    return false;
  }

  const role = await getTeamMemberRole(env, senderPhone);
  if (!role) {
    await reply('⛔ Unauthorized: this number is not a verified LegitForge team member.');
    return true;
  }

  const args = trimmed.slice(5).trim();
  const lower = args.toLowerCase();

  // 1. Help
  if (!args || lower === 'help') {
    await reply(TEAM_HELP);
    return true;
  }

  // 2. Status
  if (lower === 'status') {
    const today = indiaDate(now);
    let leadsToday = 0;
    let pendingQuotes = 0;
    let meetingsToday = 0;

    if (env.DB) {
      try {
        const leadRow = await env.DB.prepare(
          "SELECT COUNT(*) as c FROM leads WHERE date(created_at, '+330 minutes') = ?"
        ).bind(today).first<{ c: number }>();
        leadsToday = leadRow?.c ?? 0;

        const quoteRow = await env.DB.prepare(
          "SELECT COUNT(*) as c FROM quotations WHERE status = 'awaiting_approval'"
        ).first<{ c: number }>();
        pendingQuotes = quoteRow?.c ?? 0;

        const meetRow = await env.DB.prepare(
          "SELECT COUNT(*) as c FROM meeting_reservations WHERE date(start_at, '+330 minutes') = ? AND status = 'confirmed'"
        ).bind(today).first<{ c: number }>();
        meetingsToday = meetRow?.c ?? 0;
      } catch (e) {
        console.error('[team-cmd] status query failed', e);
        await reply('Status data is unavailable. Check required migrations and retry.');
        return true;
      }
    }

    await reply(
      `📊 *LegitForge OS Status* (${role.name} · ${role.role.toUpperCase()})\n` +
      `• Date: ${today}\n` +
      `• New Leads Today: ${leadsToday}\n` +
      `• Quotes Pending Approval: ${pendingQuotes}\n` +
      `• Confirmed Bookings Today: ${meetingsToday}\n` +
      `• Gateway Transport: ${env.WA_TRANSPORT || 'cloud'} (connection not checked by this report)`
    );
    return true;
  }

  // 3. Leads Queries
  if (lower.startsWith('leads')) {
    if (!env.DB) {
      await reply('Database is temporarily unavailable.');
      return true;
    }

    if (lower.includes('today')) {
      const today = indiaDate(now);
      const rows = (await env.DB.prepare(
        "SELECT id, name, service, status FROM leads WHERE date(created_at, '+330 minutes') = ? ORDER BY created_at DESC LIMIT 10"
      ).bind(today).all<{ id: string; name: string | null; service: string | null; status: string }>().catch(() => ({ results: [] }))).results;

      if (!rows.length) {
        await reply(`No new leads recorded today (${today}).`);
        return true;
      }

      const list = rows.map((r, i) => `${i + 1}. *${r.name || 'Anonymous'}* — ${r.service || 'General'} [${r.status}] (ID: ${r.id})`).join('\n');
      await reply(`📋 *Today's Leads (${rows.length}):*\n${list}`);
      return true;
    }

    if (lower.includes('pending')) {
      const rows = (await env.DB.prepare(
        "SELECT id, name, service, created_at FROM leads WHERE status IN ('new', 'contacted') ORDER BY created_at DESC LIMIT 10"
      ).all<{ id: string; name: string | null; service: string | null; created_at: string }>().catch(() => ({ results: [] }))).results;

      if (!rows.length) {
        await reply('✅ All clear: no pending leads awaiting response.');
        return true;
      }

      const list = rows.map((r, i) => `${i + 1}. *${r.name || 'New Lead'}* — ${r.service || 'Enquiry'} (${r.created_at.slice(0, 16)})`).join('\n');
      await reply(`⏳ *Pending Enquiries (${rows.length}):*\n${list}`);
      return true;
    }
  }

  // 4. Bookings Queries
  if (lower.startsWith('bookings') || /^booking\s/.test(lower)) {
    if (!env.DB) {
      await reply('Database is temporarily unavailable.');
      return true;
    }

    const today = indiaDate(now);
    const detail = /^booking\s+([a-z0-9-]+)$/i.exec(args);
    if (detail) {
      const booking = await env.DB.prepare('SELECT id, format, start_at, status, meet_link FROM meeting_reservations WHERE id = ?').bind(detail[1]).first<{ id: string; format: string; start_at: string; status: string; meet_link: string | null }>();
      await reply(booking ? `${booking.id} · ${booking.status}\n${indiaTime(booking.start_at)} IST · ${booking.format}${booking.meet_link ? `\n${booking.meet_link}` : ''}` : 'Booking not found.');
      return true;
    }
    if (lower.includes('today')) {
      const rows = (await env.DB.prepare(
        "SELECT id, format, start_at, assigned_team_member, meet_link FROM meeting_reservations WHERE date(start_at, '+330 minutes') = ? AND status = 'confirmed' ORDER BY start_at ASC"
      ).bind(today).all<{ id: string; format: string; start_at: string; assigned_team_member: string; meet_link: string | null }>().catch(() => ({ results: [] }))).results;

      if (!rows.length) {
        await reply(`📅 No meetings scheduled for today (${today}).`);
        return true;
      }

      const list = rows.map((r) => `• *${indiaTime(r.start_at)} IST* — ${r.format} (${r.assigned_team_member})${r.meet_link ? `\n  Link: ${r.meet_link}` : ''}`).join('\n');
      await reply(`📅 *Today's Confirmed Bookings (${rows.length}):*\n${list}`);
      return true;
    }

    if (lower.includes('week') || lower.includes('upcoming')) {
      const rows = (await env.DB.prepare(
        "SELECT id, format, start_at, assigned_team_member FROM meeting_reservations WHERE datetime(start_at) >= datetime(?) AND datetime(start_at) < datetime(?) AND status = 'confirmed' ORDER BY start_at ASC LIMIT 15"
      ).bind(iso(now), iso(now + 7 * 86_400_000)).all<{ id: string; format: string; start_at: string; assigned_team_member: string }>().catch(() => ({ results: [] }))).results;

      if (!rows.length) {
        await reply('📅 No upcoming meetings scheduled this week.');
        return true;
      }

      const list = rows.map((r) => `• *${indiaTime(r.start_at)} IST* — ${r.format} (${r.assigned_team_member})`).join('\n');
      await reply(`📅 *Upcoming Bookings (${rows.length}):*\n${list}`);
      return true;
    }
  }

  // 5. Quotation snapshots, approval and explicit dispatch.
  if (lower.startsWith('quote')) {
    if (!env.DB) { await reply('Database is temporarily unavailable.'); return true; }
    if (/^quotes?\s+pending$/.test(lower)) {
      const rows = (await env.DB.prepare("SELECT * FROM quotations WHERE status = 'awaiting_approval' ORDER BY created_at DESC LIMIT 10").all<QuotationRecord>()).results;
      await reply(rows.length ? `Quotations awaiting review:\n${rows.map(q => `${q.id} v${q.version} - ${quoteAmount(q,q.total_amount)}\nView: /team quote ${q.id}`).join('\n\n')}` : 'No quotations currently awaiting approval.');
      return true;
    }
    if (/^quote\s+approve\b/i.test(args)) {
      const match = /^quote\s+approve\s+([A-Z0-9-]+)\s+v(\d+)\s+([a-f0-9]{64})$/i.exec(args);
      if (!match) { await reply('Review /team quote <ID>, then approve the exact version and full content hash: /team quote approve <ID> v<VERSION> <HASH>'); return true; }
      const approved = await approveQuotation(env.DB,match[1],senderPhone,role.role,{version:Number(match[2]),contentHash:match[3].toLowerCase()},now);
      await reply(approved.ok ? `Quotation Approved: ${match[1]} v${match[2]}. Dispatch separately with /team quote send ${match[1]}.` : `Approval refused: ${approved.error}`);
      return true;
    }
    const sendMatch = /^quote\s+send\s+([A-Z0-9-]+)$/i.exec(args);
    if (sendMatch) {
      if (!env.MEDIA) { await reply('Private PDF storage is not configured; no document was sent.'); return true; }
      const result = await deliverApprovedQuotation(env.DB,sendMatch[1],{bucket:env.MEDIA,send:(to,document,key) => sendDocument(env,to,document,key)},now);
      await reply(result.ok ? `Quotation ${sendMatch[1]}: transport accepted the PDF (message ID recorded). Customer receipt is not yet verified.` : `Quotation dispatch ${result.status}: ${result.error}`);
      return true;
    }
    const viewMatch = /^quote\s+([A-Z0-9-]+)$/i.exec(args);
    if (viewMatch) {
      const q = await env.DB.prepare('SELECT * FROM quotations WHERE id = ?').bind(viewMatch[1]).first<QuotationRecord>();
      if (!q) { await reply('Quotation not found.'); return true; }
      let scope = 'Legacy snapshot; create a reviewed revision before approval.';
      try { const s = JSON.parse(q.scope_snapshot); scope = `${s.summary || ''}\n${(s.features || []).join(', ')}\n${(s.lineItems || []).map((i: {title:string;total:number;billing?:string}) => `${i.title}: ${quoteAmount(q,i.total)} ${i.billing || ''}`).join('\n')}\nPayment: ${(s.paymentTerms || []).join('; ')}\nTerms: ${(s.termsAndConditions || []).join('; ')}`; } catch {}
      await reply(`Quotation Details: ${q.id} v${q.version}\nStatus: ${q.status} | Dispatch: ${q.delivery_status || 'pending'}\n${scope}\nSubtotal: ${quoteAmount(q,q.subtotal)}\nTax: ${quoteAmount(q,q.tax_amount)}\nOne-time total: ${quoteAmount(q,q.total_amount)}\nExpires: ${q.expires_at}\nSnapshot: ${q.content_hash || 'unverified'}\nReview the full scope before approval: /team quote approve ${q.id} v${q.version} ${q.content_hash || '<unverified>'}`);
      return true;
    }
    await reply('Use /team quotes pending, /team quote <ID>, /team quote approve <ID> v<VERSION> <HASH>, or /team quote send <ID>.'); return true;
  }
  // 6. Only effective, reviewed, explicitly approved rates are displayed.
  if (lower === 'pricing' || lower.startsWith('rates')) {
    if (!env.DB) { await reply('Database is temporarily unavailable.'); return true; }
    const services = (await env.DB.prepare('SELECT key FROM service_catalog WHERE is_active = 1 ORDER BY sort_order').all<{key:string}>()).results;
    const rates = (await Promise.all(services.map(s => loadApprovedPricing(env.DB!,s.key,now)))).flat();
    await reply(rates.length ? `Approved Business Pricing:\n${rates.map(r => `${r.serviceKey}: ${r.componentName} - ${r.currency} ${r.amountUnit === 'minor' ? r.baseAmount / 100 : r.baseAmount} (${r.rateType}) v${r.version}`).join('\n')}` : 'No reviewed, effective approved rates are configured. Team scoping is required.');
    return true;
  }

  await reply(`Unknown command: \`/team ${args}\`. Send \`/team help\` for available commands.`);
  return true;
}
