/** LegitForge Developer Bridge — Cloudflare Bot Worker Controller
 *
 * Provides private WhatsApp control for staff to monitor, diagnose,
 * test, and safely improve the LegitForge WhatsApp chatbot.
 *
 * Strictly enforces:
 * 1. Staff-only authentication: the active members of Admin → Team (with a WhatsApp number) (lib/staff-verification.ts), all with the
 *    same access, never the studio's own number; no env list, setting, role row or person is special.
 *    The safe commands only: /dev fix stays disabled and deploy/release/publish/push/drop/delete/reset are refused for everyone.
 * 2. Complete non-interference with customer AI operations.
 * 3. Supabase settings-based task and session management (no wa_auth pollution, zero schema changes).
 * 4. Kill-switch (/dev off) that immediately invalidates session and cancels pending tasks.
 * 5. PII redaction (phones, emails, secrets) before queuing diagnostic tasks.
 */

import { clip, q, sb, sendText, type Env } from './io';
import { listStaff } from '../lib/staff-verification';
import type { Msg } from './worker';

export const DEFAULT_OWNER_WHATSAPP = '';
const MIN = 60_000, HOUR = 60 * MIN;
const SESSION_DURATION = HOUR; // 60 minutes auto-expiry
const iso = (ms: number) => new Date(ms).toISOString();

export interface DevSession {
  status: 'on' | 'off';
  activated_at: string;
  expires_at: string;
  activated_by: string;
  stopped_at?: string;
  stopped_by?: string;
}

export interface DevTask {
  id: string;
  type: 'test' | 'analyze' | 'fix' | 'changes' | 'status';
  query?: string;
  status: 'queued' | 'investigating' | 'completed' | 'failed' | 'cancelled';
  created_at: string;
  requested_by: string;
  result?: string | null;
  error?: string | null;
  completed_at?: string | null;
  cancelled_at?: string | null;
  cancelled_reason?: string | null;
}

/** Who is staff on WhatsApp right now: the active members of Admin → Team (lib/staff-verification.ts listStaff), never the
 *  studio's own number. The one roster for the owner assistant, /team, /dev, alerts, meetings and approvals; every member has the same access.
 *  Nothing else adds a number: not OWNER_WHATSAPP / TEAM_WHATSAPP, not bot_settings, not team_permissions, not an id code. */
export async function resolveOwnerPhones(env: Env, forceRefresh = false): Promise<string[]> {
  const now = Date.now();
  if (!forceRefresh && env.run?.ownerPhones?.length && env.run.ownerPhonesCachedAt && (now - env.run.ownerPhonesCachedAt < 5000)) {
    return env.run.ownerPhones;
  }
  let phones: string[] = [];
  try { if (env.DB) phones = (await listStaff(env.DB)).map((m) => m.phone); } catch (e) { console.warn('[dev-bridge] staff roster error', e); }
  if (!env.run) env.run = { calls: 0, t0: Date.now() };
  env.run.ownerPhones = phones;
  env.run.ownerPhonesCachedAt = now;
  return phones;
}

/** Normalized phone number (digits only) of the first staff member, else ''. */
export function ownerId(env: Env): string {
  return env.run?.ownerPhones?.[0] ?? '';
}

/** Does the sender match the allow-list? Phone digits, JIDs and multi-device suffixes match; an LID matches only itself. */
function matchesPhone(allowed: string[], sender: string | null | undefined): boolean {
  if (!sender || !allowed.length) return false;

  const [sUser, sServer] = sender.split('@');
  const cleanSenderJid = sServer ? `${sUser.split(':')[0].trim()}@${sServer.trim()}` : sUser.split(':')[0].trim();
  const isSenderLid = cleanSenderJid.toLowerCase().endsWith('@lid');
  const senderDigits = isSenderLid ? '' : cleanSenderJid.split('@')[0].replace(/[\s+]/g, '');

  return allowed.some((allow) => {
    const [aUser, aServer] = allow.split('@');
    const cleanAllow = aServer ? `${aUser.split(':')[0].trim()}@${aServer.trim()}` : aUser.split(':')[0].trim();
    const isAllowLid = cleanAllow.toLowerCase().endsWith('@lid');

    // If either side is an LID, only exact JID match is permitted.
    // Do not infer identity by extracting digits from an opaque LID!
    if (isSenderLid || isAllowLid) {
      return cleanSenderJid.toLowerCase() === cleanAllow.toLowerCase();
    }

    const allowDigits = cleanAllow.split('@')[0].replace(/[\s+]/g, '');
    // Phone digits match (E.164 without @s.whatsapp.net or with)
    return senderDigits.length >= 6 && senderDigits === allowDigits;
  });
}

/** Staff (a business admin): any active, verified Admin → Team member. Needs resolveOwnerPhones() to have run. */
export function isOwner(env: Env, sender: string | null | undefined): boolean {
  return matchesPhone(env.run?.ownerPhones ?? [], sender);
}

/** Who may run the safe /dev commands: the same staff (isOwner), read fresh from the roster. */
export async function isDevOwner(env: Env, sender: string | null | undefined): Promise<boolean> {
  return matchesPhone(await resolveOwnerPhones(env), sender);
}

/** Redact sensitive customer information (phones, emails, API keys) from diagnostic queries. */
export function sanitizeDiagnosticInput(text: string): string {
  if (!text) return '';
  return text
    // 1. Redact common secret key prefixes first
    .replace(/\b(?:ghp|gsk|AIza|sk-|sbp_)[A-Za-z0-9_\-]{10,}\b/g, '[REDACTED_SECRET]')
    // 2. Redact emails
    .replace(/\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/g, '[email]')
    // 3. Redact phone numbers (10 to 15 digits, with optional plus, spaces, hyphens)
    .replace(/(?:\+?\d{1,3}[-.\s]?)?\(?\d{2,4}\)?[-.\s]?\d{3,5}[-.\s]?\d{4,6}/g, '[number]')
    .trim();
}

export interface ParsedCommand {
  action: 'help' | 'status' | 'on' | 'off' | 'test' | 'analyze' | 'fix' | 'changes' | 'unknown';
  query?: string;
  error?: string;
}

/** Parse an incoming /dev message into an action and sanitized query. */
export function parseDevCommand(rawText: string): ParsedCommand {
  const text = (rawText || '').trim();
  if (!text.toLowerCase().startsWith('/dev')) return { action: 'unknown' };

  const rest = text.slice(4).trim();
  if (!rest || /^(help|\?)$/i.test(rest)) return { action: 'help' };
  if (/^(deploy|release|publish|push|drop|delete|reset)\b/i.test(rest)) {
    return {
      action: 'unknown',
      error: '⛔ Production deployment, push, and destructive repository/database changes are strictly blocked over /dev. These operations require explicit sign-off and manual execution.',
    };
  }
  if (/^(status|state|info)$/i.test(rest)) return { action: 'status' };
  if (/^(on|start|enable)$/i.test(rest)) return { action: 'on' };
  if (/^(off|stop|disable|kill)$/i.test(rest)) return { action: 'off' };
  if (/^(changes|diff)$/i.test(rest)) return { action: 'changes' };

  const testMatch = /^(test|tests?)(?:\s+([\s\S]+))?$/i.exec(rest);
  if (testMatch) {
    return { action: 'test', query: (testMatch[2] || 'backend').trim() };
  }

  const analyzeMatch = /^(analyze|inspect|diagnose)(?:\s+([\s\S]+))?$/i.exec(rest);
  if (analyzeMatch) {
    return { action: 'analyze', query: sanitizeDiagnosticInput(analyzeMatch[2] || '') };
  }

  const fixMatch = /^(fix|repair|patch)(?:\s+([\s\S]+))?$/i.exec(rest);
  if (fixMatch) {
    return { action: 'fix', query: sanitizeDiagnosticInput(fixMatch[2] || '') };
  }

  // Default fallback: Any natural language question defaults to read-only analysis
  return { action: 'analyze', query: sanitizeDiagnosticInput(rest) };
}

/** Check if Developer Mode session is currently active and unexpired. */
export async function getActiveSession(env: Env, now: number): Promise<DevSession | null> {
  const [row] = await sb<{ value: string }>(env, 'GET', 'settings?key=eq.dev_session&select=value').catch(() => []);
  if (!row?.value) return null;
  try {
    const session = (typeof row.value === 'string' ? JSON.parse(row.value) : row.value) as DevSession;
    if (session.status === 'on' && new Date(session.expires_at).getTime() > now) {
      return session;
    }
  } catch {}
  return null;
}

const HELP_TEXT = `🛠️ *LegitForge Developer Bridge*

*Commands:*
• \`/dev status\` — Check Developer Mode status, session & tasks
• \`/dev on\` — Activate Developer Mode (60-minute session)
• \`/dev off\` — Kill switch: immediately stop & cancel tasks
• \`/dev test [suite]\` — Run local test suite (0 AI tokens)
• \`/dev analyze <query>\` — Read-only diagnostic investigation
• \`/dev fix <task>\` — Disabled for everyone (read-only for now)
• \`/dev changes\` — View uncommitted local git changes

_Security: Production credentials scrubbed. Automatic git push and deployment are disabled._`;

/** Handle an incoming developer command from verified staff. */
export async function runDeveloperCommand(env: Env, m: Msg, now: number): Promise<string> {
  await resolveOwnerPhones(env, true);
  const sender = m.team || m.wa_id || ownerId(env);
  if (!(await isDevOwner(env, sender))) {
    const reply = '⛔ Developer Bridge commands are restricted to verified LegitForge staff.';
    await sendText(env, sender, reply);
    return reply;
  }
  const parsed = parseDevCommand(m.body ?? '');

  if (parsed.action === 'help' || parsed.action === 'unknown') {
    const reply = parsed.error ? `⚠️ ${parsed.error}\n\n${HELP_TEXT}` : HELP_TEXT;
    await sendText(env, sender, reply);
    return reply;
  }

  // --- /dev on: Activate Session ---
  if (parsed.action === 'on') {
    const expiresAt = iso(now + SESSION_DURATION);
    const session: DevSession = {
      status: 'on',
      activated_at: iso(now),
      expires_at: expiresAt,
      activated_by: sender,
    };
    await sb(env, 'POST', 'settings?on_conflict=key', {
      key: 'dev_session',
      value: JSON.stringify(session),
      updated_at: iso(now),
    }, 'resolution=merge-duplicates,return=minimal');

    const expTime = new Date(now + SESSION_DURATION).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
    const reply = `✅ *Developer Mode Activated*\n\n• Session duration: 60 minutes (until ~${expTime} IST)\n• Scoped permissions: Read-only analysis by default\n• Kill switch: Send \`/dev off\` at any time\n• Normal customer bot: Operating 24/7 without interruption`;
    await sendText(env, sender, reply);
    return reply;
  }

  // --- /dev off: Kill Switch ---
  if (parsed.action === 'off') {
    const session: DevSession = {
      status: 'off',
      activated_at: '',
      expires_at: iso(now),
      activated_by: '',
      stopped_at: iso(now),
      stopped_by: sender,
    };
    await sb(env, 'POST', 'settings?on_conflict=key', {
      key: 'dev_session',
      value: JSON.stringify(session),
      updated_at: iso(now),
    }, 'resolution=merge-duplicates,return=minimal');

    // Cancel all queued or investigating tasks
    let cancelledCount = 0;
    try {
      // Only live tasks are fetched (settings.value is text: match the status like dev-bridge/runner.ts QUEUED), so finished ones never crowd them out.
      const pending: { key: string; value: string }[] = [];
      for (const status of ['queued', 'investigating']) {
        pending.push(...await sb<{ key: string; value: string }>(env, 'GET', `settings?key=like.dev_task_%&value=like.*${q(`"status":"${status}"`)}*&select=key,value`));
      }
      for (const row of pending) {
        try {
          const task = (typeof row.value === 'string' ? JSON.parse(row.value) : row.value) as DevTask;
          if (task.status === 'queued' || task.status === 'investigating') {
            task.status = 'cancelled';
            task.cancelled_at = iso(now);
            task.cancelled_reason = 'Cancelled by /dev off kill switch';
            await sb(env, 'POST', 'settings?on_conflict=key', {
              key: row.key,
              value: JSON.stringify(task),
              updated_at: iso(now),
            }, 'resolution=merge-duplicates,return=minimal');
            cancelledCount++;
          }
        } catch {}
      }
    } catch {}

    const reply = `🛑 *Developer Mode Deactivated (Kill Switch)*\n\n• Session: Terminated\n• Tasks cancelled: ${cancelledCount}\n• Laptop bridge: Stopped\n• Customer bot: Running 24/7 unaffected`;
    await sendText(env, sender, reply);
    return reply;
  }

  // --- /dev status: Check State ---
  if (parsed.action === 'status') {
    const activeSession = await getActiveSession(env, now);
    let taskSummary = 'No active tasks';
    try {
      const recentTasks = await sb<{ key: string; value: string }>(env, 'GET', 'settings?key=like.dev_task_%&order=updated_at.desc&limit=3&select=key,value');
      if (recentTasks.length) {
        taskSummary = recentTasks.map((r) => {
          try {
            const t = (typeof r.value === 'string' ? JSON.parse(r.value) : r.value) as DevTask;
            return `• [${t.id}] ${t.type.toUpperCase()}: ${t.status}`;
          } catch {
            return `• ${r.key}`;
          }
        }).join('\n');
      }
    } catch {}

    let reply: string;
    if (activeSession) {
      const remainingMin = Math.max(0, Math.round((new Date(activeSession.expires_at).getTime() - now) / MIN));
      reply = `🟢 *Developer Mode: ACTIVE*\n\n• Session remaining: ${remainingMin}m\n• Started by: +${activeSession.activated_by}\n• Mode: Local scoped development\n\n*Recent Tasks:*\n${taskSummary}\n\nSend \`/dev off\` to deactivate.`;
    } else {
      reply = `⚪ *Developer Mode: OFF*\n\n• Customer Bot: Active (Gemini / Groq / Supabase)\n• Laptop Bridge: Standby\n\n*Recent Tasks:*\n${taskSummary}\n\nSend \`/dev on\` to activate a 60-minute session.`;
    }
    await sendText(env, sender, reply);
    return reply;
  }

  // Safety Gate: /dev fix is disabled until initial read-only verification is approved
  if (parsed.action === 'fix') {
    const reply = `🔒 */dev fix is Disabled*\n\nLocal code modifications are temporarily locked by safety directive until initial read-only tests (\`/dev status\`, \`/dev on\`, \`/dev analyze\`) are verified and approved.`;
    await sendText(env, sender, reply);
    return reply;
  }

  // --- Tasks: /dev test, /dev analyze, /dev changes ---
  const activeSession = await getActiveSession(env, now);
  if (!activeSession) {
    const reply = `⚠️ *Developer Mode is OFF*\n\nPlease send \`/dev on\` first to activate a developer session before running tasks.`;
    await sendText(env, sender, reply);
    return reply;
  }

  // Create stable task
  const taskId = `task_${now}_${Math.random().toString(36).substring(2, 7)}`;
  const task: DevTask = {
    id: taskId,
    type: parsed.action as DevTask['type'],
    query: parsed.query || '',
    status: 'queued',
    created_at: iso(now),
    requested_by: sender,
  };

  await sb(env, 'POST', 'settings?on_conflict=key', {
    key: `dev_task_${taskId}`,
    value: JSON.stringify(task),
    updated_at: iso(now),
  }, 'resolution=merge-duplicates,return=minimal');

  const reply = `⏳ *Task Queued: [${taskId}]*\n\n• *Type:* ${task.type.toUpperCase()}\n• *Query:* ${task.query || '(default)'}\n• *Status:* Queued for local laptop runner\n\nThe laptop bridge will process this task and report results.`;
  await sendText(env, sender, reply);
  return reply;
}
