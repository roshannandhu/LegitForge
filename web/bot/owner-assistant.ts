/** LegitForge Owner AI Assistant (bot/owner-assistant.ts)
 *
 * Provides a dedicated, intelligent executive assistant for every verified staff member
 * (Admin → Team) in the WhatsApp admin chat with persistent session memory, pricing management,
 * meeting coordination, and safe business actions.
 *
 * Capabilities:
 * 1. Warm greeting recognition ("Hii", "Hello", "Hey", Malayalam/Tamil/Hindi variations).
 * 2. Multi-turn conversation memory with persistent language & dialect retention.
 * 3. Real status & progress queries ("Any progress?") using D1 leads & audit events.
 * 4. Factual LegitForge service catalog details & approved pricing packages.
 * 5. Natural-language pricing updates with diff preview and explicit confirmation.
 * 6. Meeting coordination & urgent relative-time callbacks ("Today within 1 hour").
 * 7. Entity grounding to clarify ambiguous names (e.g. Fastly) without hallucinating.
 * 8. Security: Developer tools gated strictly behind explicit /dev prefixes.
 */

import { chat, clip, companyWhatsapp, count, redact, type Env } from './io';
import { isDevOwner } from './dev-bridge';
import { findStaff } from '../lib/staff-verification';
import { SERVICES } from '../lib/wa-services';
import {
  getConversationSession,
  saveConversationSession,
  addSessionTurn,
  detectDialectSwitch,
  detectRelativeMeetingTime,
  resolveAmbiguousEntity,
  type ConversationSession,
} from './conversation';
import { loadServicePackages, formatIndicativePricing } from '../lib/business-brain';
import {
  updateBusinessPackagePricing,
  publishServicePackage,
  unpublishServicePackage,
  updateCompanyWorkingHours,
  updateCompanyDescription,
} from '../lib/business-admin';
import { createUrgentMeetingCallback, meetingTime } from './meeting-coordinator';
import { getOrCreateCustomer } from '../lib/crm';

export const OWNER_GREETING_RE = /^(?:h[ie]+y*|h+e+y+|h+e+l+o+|h+a+i+|h+l+o+|good\s+(?:morning|afternoon|evening|night)|namast[ee]|vanakkam|namaskaram)(?:\s+(?:bro|there|team|bot|antigravity|all|everyone))?[\s.!,?]*$/i;
const PROGRESS_RE = /\b(any\s*progress|is\s+there\s+any\s+progress|what(?:'s|\s+is)\s+(?:the\s+)?progress|any\s+updates?|tell\s+me\s+(?:the\s+)?progress|lead\s+status|project\s+status|today(?:'s)?\s+(?:update|leads)|latest\s+update)\b/i;
const SERVICES_RE = /\b(?:(?:full\s+)?details\s+of\s+(?:our\s+)?services|what\s+(?:are|is)\s+(?:the\s+)?(?:full\s+)?(?:details\s+of\s+)?(?:our\s+)?services|what\s+services\b|list\s+(?:our\s+)?services|our\s+services|tell\s+me\s+about\s+(?:our\s+)?services)\b/i;
const CODE_CHANGES_RE = /\b(?:wh?ere|how)\b.*\b(?:read|check|see|view|find|inspect)\b.*\b(?:changes?|code|updates?|diff)\b|\b(?:check|view|see)\s+(?:the\s+)?(?:code|changes?|updates?|diff)\b/i;
const LANG_QUERY_RE = /^(?:languages?|what\s+languages?(?:\s+do\s+you\s+support)?|\/lang)\b/i;
const PRICING_QUERY_RE = /\b(?:pricing|prices?|rates?|cost|packages?|how\s+much)\b/i;
const INTAKE_PATTERNS = /\b(?:i\s+run\s+(?:a|an)\b|my\s+business\s+is\b|we\s+need\s+(?:a|an)\s+(?:website|web\s*app|ecommerce|bot|portal)|i\s+need\s+(?:a|an)\s+(?:website|static|animated|ecommerce|app)|(?:five|\d+)\s+pages?|with\s+seo|with\s+payment\s+gateway)\b/i;
const CONTACT_QUERY_RE = /\b(?:contact(?:\s+the)?\s+team|team\s+contact|phone\s+number|email\s+address|support\s+(?:number|email|contact)|how\s+can\s+i\s+(?:contact|call|reach)|reach\s+the\s+team)\b/i;

const OWNER_CHAT_SCHEMA = {
  required: ['reply'],
  properties: {
    reply: { type: 'string' },
  },
};

const OWNER_SYSTEM_PROMPT = `You are the executive business assistant for LegitForge's verified team members (https://legitforge.pages.dev).
LegitForge provides web development, web apps, quotations/warranties, WhatsApp automation, n8n workflows, SEO, NFC cards/tags, and MR Signage (digital signage for TVs).

Rules:
- Be concise (under 120 words).
- Never invent prices, discounts, delivery dates, or packages. LegitForge prices depend on custom scope, features, and an approved written quote. If asked for pricing, quote only active approved published packages from the business catalog or state that pricing depends on required scope (pages, animations, integrations) and formal quotation. Never quote unpublished draft numbers as commitments.
- Never invent phone numbers, email addresses, or contact details. The official website contact page is https://legitforge.pages.dev/contact. Never provide placeholder or random numbers like +91-9876543210.
- Never claim that team members were alerted or meetings booked unless an operational dispatch actually completed.
- Never suggest or recommend /dev commands in business conversations unless the user explicitly asks about developer tools or /dev.
- If a person or entity reference is unclear or ambiguous, politely ask for clarification instead of guessing external companies.`;

/** A proposed change waits for "Confirm" this long, counted from the proposal (later chat does not extend it). */
const PENDING_TTL_MS = 15 * 60_000;
const CONFIRM_RE = /^(?:confirm|yes|sheri|ok|okay|theek hai|proceed|save|approve)$/i;
const CANCEL_RE = /^(?:cancel|no|venda|abort|discard|stop|nahi)$/i;
/** working_hours is display text only: the bot's open/closed logic reads SITE.hours (lib/site.ts). */
const HOURS_NOTE = 'ℹ️ This updates the hours shown in replies. It does not change when the bot treats the business as open; that is set in code.';

/** Park a change until the owner confirms; the payload carries the time it was proposed. */
function propose(session: ConversationSession, action: string, payload: Record<string, unknown>, now: number) {
  session.pending_action = action;
  session.pending_payload = JSON.stringify({ ...payload, proposedAt: now });
}

/** Map friendly service names to package IDs */
function mapServiceNameToPackageId(name: string): { packageId: string; canonicalName: string } | null {
  const lower = name.toLowerCase().trim();
  if (/static/i.test(lower)) return { packageId: 'LF-PKG-WEB-STATIC', canonicalName: 'Static Website' };
  if (/animated/i.test(lower)) return { packageId: 'LF-PKG-WEB-ANIMATED', canonicalName: 'Animated Business Website' };
  if (/e-?commerce/i.test(lower)) return { packageId: 'LF-PKG-WEB-ECOMMERCE', canonicalName: 'E-Commerce Website' };
  if (/web\s*app|application/i.test(lower)) return { packageId: 'LF-PKG-APP-CUSTOM', canonicalName: 'Custom Web Application' };
  if (/whats?app/i.test(lower)) return { packageId: 'LF-PKG-WA-AUTO', canonicalName: 'WhatsApp Business Automation' };
  if (/n8n/i.test(lower)) return { packageId: 'LF-PKG-N8N-AUTO', canonicalName: 'n8n Workflow Automation' };
  if (/seo/i.test(lower)) return { packageId: 'LF-PKG-SEO-LOCAL', canonicalName: 'Search Engine Optimization' };
  if (/nfc/i.test(lower)) return { packageId: 'LF-PKG-NFC-CARDS', canonicalName: 'Smart NFC Solutions' };
  if (/signage/i.test(lower)) return { packageId: 'LF-PKG-SIGNAGE-MR', canonicalName: 'MR Signage Cloud Solution' };
  return null;
}

/** The staff member behind this phone (their name from Admin → Team), for greetings and for the urgent-callback request. */
const callerOf = (env: Env, phone: string) => (env.DB ? findStaff(env.DB, phone) : Promise.resolve(null));

/** Handle an incoming message from a verified staff member without a #CODE or quoted customer alert. */
export async function handleOwnerMessage(
  env: Env,
  now: number,
  ownerId: string,
  text: string,
  reply: (msg: string) => Promise<void>,
): Promise<boolean> {
  const clean = (text || '').trim();
  if (!clean) return false;

  // Retrieve persistent conversation session
  const session: ConversationSession = env.DB
    ? await getConversationSession(env.DB, ownerId, 'owner')
    : {
        wa_id: ownerId,
        role: 'owner',
        current_lang: 'en',
        entities: {},
        recent_turns: [],
      };

  // Helper to send reply and maintain turn history & session in D1
  const sendOwnerReply = async (msgText: string): Promise<boolean> => {
    addSessionTurn(session, 'user', clean);
    addSessionTurn(session, 'assistant', msgText);
    if (env.DB) await saveConversationSession(env.DB, session);
    await reply(msgText);
    return true;
  };

  /** The role the audit trail records: every staff member has the same access, so 'admin' (the actor is their phone). */
  const ACTOR_ROLE = 'admin' as const;

  // 0. Developer Bridge permission check
  if (/^\/dev(?:\s|$)/i.test(clean)) {
    if (!(await isDevOwner(env, ownerId))) {
      return await sendOwnerReply('⛔ Developer Bridge commands are restricted to verified LegitForge staff.');
    }
  }

  // 0b. Customer Test Mode Toggle for owner / admin self-testing
  if (/^\/test(?:\s+customer)?(?:\s+on)?$/i.test(clean) || /^#test\b/i.test(clean)) {
    if (env.DB) {
      await env.DB.prepare("INSERT INTO bot_limits (key, n, at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET n = 1, at = excluded.at")
        .bind(`owner_test_customer:${ownerId}`, now + 30 * 60_000).run().catch(() => {});
      await env.DB.prepare("INSERT INTO bot_limits (key, n, at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET n = 1, at = excluded.at")
        .bind(`admin_test_customer:${ownerId}`, now + 30 * 60_000).run().catch(() => {});
    }
    await reply('🧪 *Customer Test Mode ON* (active for 30 minutes).\n\nYou can now test customer intake, native WhatsApp polls, voice note requirement intake, and Manglish conversation directly from this chat!\n\n👉 Send *Hi* to see the customer welcome menu.\n👉 Send a voice note to test audio requirement extraction.\n👉 Type */test off* at any time to return to Owner/Admin mode.');
    return true;
  }

  if (/^\/test(?:\s+customer)?\s+off$/i.test(clean)) {
    if (env.DB) {
      await env.DB.prepare("DELETE FROM bot_limits WHERE key IN (?, ?)")
        .bind(`owner_test_customer:${ownerId}`, `admin_test_customer:${ownerId}`).run().catch(() => {});
    }
    await reply('👋 *Customer Test Mode OFF*.\n\nYou are now back in Owner/Admin mode. Administrative and /dev commands are restored.');
    return true;
  }

  // Detect explicit dialect switch request ("Malayalam please", "Manglish", etc.)
  const directDialect = detectDialectSwitch(clean);
  if (directDialect) {
    session.current_lang = directDialect;
    if (env.DB) await saveConversationSession(env.DB, session);
  }

  // 0c. A proposal older than 15 minutes (or saved without a time) is dropped: a late "Confirm" changes nothing.
  if (session.pending_action) {
    let proposedAt = NaN;
    try { proposedAt = JSON.parse(session.pending_payload || '').proposedAt; } catch {}
    if (!(now - proposedAt <= PENDING_TTL_MS)) {
      session.pending_action = null;
      session.pending_payload = null;
      if (CONFIRM_RE.test(clean) || CANCEL_RE.test(clean)) {
        return await sendOwnerReply('⌛ That request expired (changes must be confirmed within 15 minutes), so nothing was changed. Please send the request again.');
      }
    }
  }

  // 1. Pending action resolution (e.g. confirming pricing update, working hours, publishing)
  if (session.pending_action === 'awaiting_price_confirm') {
    if (CONFIRM_RE.test(clean)) {
      if (session.pending_payload) {
        try {
          const payload = JSON.parse(session.pending_payload);
          if (env.DB && payload.packageId) {
            const res = await updateBusinessPackagePricing(
              env.DB,
              ownerId,
              payload.packageId,
              payload.minPrice,
              payload.maxPrice,
              payload.currency || 'INR',
              1,
              ACTOR_ROLE,
            );
            session.pending_action = null;
            session.pending_payload = null;
            return await sendOwnerReply(
              `✅ *Pricing Approved & Published*:\n${payload.name} range is now ₹${payload.minPrice.toLocaleString('en-IN')} – ₹${payload.maxPrice.toLocaleString('en-IN')} ${payload.currency || 'INR'} (v${res.version}).\nThis is now active in our business database.`
            );
          }
        } catch (err) {
          console.warn('[owner-assistant] price update confirmation failed', err);
        }
      }
    } else if (CANCEL_RE.test(clean)) {
      session.pending_action = null;
      session.pending_payload = null;
      return await sendOwnerReply('❌ Pricing update cancelled. No changes were made to the database.');
    }
  }

  if (session.pending_action === 'awaiting_hours_confirm') {
    if (CONFIRM_RE.test(clean)) {
      if (session.pending_payload && env.DB) {
        const res: string = JSON.parse(session.pending_payload).text;
        await updateCompanyWorkingHours(env.DB, ownerId, res, ACTOR_ROLE);
        session.pending_action = null;
        session.pending_payload = null;
        return await sendOwnerReply(`✅ *Company Working Hours Updated*:\nNew hours: ${res}\nThis change has been saved to the database.\n${HOURS_NOTE}`);
      }
    } else if (CANCEL_RE.test(clean)) {
      session.pending_action = null;
      session.pending_payload = null;
      return await sendOwnerReply('❌ Working hours update cancelled.');
    }
  }

  if (session.pending_action === 'awaiting_description_confirm') {
    if (CONFIRM_RE.test(clean)) {
      if (session.pending_payload && env.DB) {
        const res: string = JSON.parse(session.pending_payload).text;
        await updateCompanyDescription(env.DB, ownerId, res, ACTOR_ROLE);
        session.pending_action = null;
        session.pending_payload = null;
        return await sendOwnerReply(`✅ *Company Description Updated*:\n"${res}"\nThis change has been saved to the database.`);
      }
    } else if (CANCEL_RE.test(clean)) {
      session.pending_action = null;
      session.pending_payload = null;
      return await sendOwnerReply('❌ Company description update cancelled.');
    }
  }

  if (session.pending_action === 'awaiting_publish_confirm') {
    if (CONFIRM_RE.test(clean)) {
      if (session.pending_payload && env.DB) {
        const payload = JSON.parse(session.pending_payload);
        const res = await publishServicePackage(env.DB, ownerId, payload.packageId, ACTOR_ROLE);
        session.pending_action = null;
        session.pending_payload = null;
        return await sendOwnerReply(`✅ *Package Published*:\n${payload.name} (${payload.packageId}) is now published and active in customer catalog (v${res.version}).`);
      }
    } else if (CANCEL_RE.test(clean)) {
      session.pending_action = null;
      session.pending_payload = null;
      return await sendOwnerReply('❌ Package publish cancelled.');
    }
  }

  if (session.pending_action === 'awaiting_unpublish_confirm') {
    if (CONFIRM_RE.test(clean)) {
      if (session.pending_payload && env.DB) {
        const payload = JSON.parse(session.pending_payload);
        const res = await unpublishServicePackage(env.DB, ownerId, payload.packageId, ACTOR_ROLE);
        session.pending_action = null;
        session.pending_payload = null;
        return await sendOwnerReply(`✅ *Package Unpublished*:\n${payload.name} (${payload.packageId}) is now unpublished draft (v${res.version}) and removed from customer catalog.`);
      }
    } else if (CANCEL_RE.test(clean)) {
      session.pending_action = null;
      session.pending_payload = null;
      return await sendOwnerReply('❌ Package unpublish cancelled.');
    }
  }

  // 2. Natural greetings
  if (OWNER_GREETING_RE.test(clean)) {
    session.current_goal = null;
    const callerName = (await callerOf(env, ownerId))?.name.split(' ')[0] ?? '';        // greeted by name: a name is not a privilege
    return await sendOwnerReply(`👋 Hello ${callerName || 'Admin'}! LegitForge Admin Assistant is active and ready. How can I assist you with operations, services, or updates today?`);
  }

  // 2b. Language options query
  if (LANG_QUERY_RE.test(clean)) {
    return await sendOwnerReply(`🌐 *LegitForge WhatsApp Assistant supports 9 languages & dialects*:
1. English (en)
2. Malayalam (ml)
3. Manglish (mg)
4. Hindi (hi)
5. Hinglish (hg)
6. Kannada (kn)
7. Kanglish (kg)
8. Tamil (ta)
9. Tanglish (tg)

👉 Type "Speak in Manglish" or "മലയാളം" to talk to me in that language.`);
  }

  // 3. Natural-language pricing update command (e.g. "Set static website price range to 18000-28000")
  const priceUpdateMatch = clean.match(
    /^\s*(?:set|update|change)\s+(?:the\s+)?(static\s+website|animated\s+(?:business\s+)?website|e-?commerce\s+website|web\s+app(?:lication)?|whats?app\s+automation|n8n\s+automation|seo|nfc\s+(?:cards?|solutions?)|mr\s+signage)\s*(?:package)?\s*(?:price\s*range|pricing\s*range|price|pricing|range)?\s*(?:to|as)?\s*(?:₹|inr|rs\.?)?\s*(\d+[\d,]*)\s*(?:[-–]+|\s+to\s+)\s*(?:₹|inr|rs\.?)?\s*(\d+[\d,]*)/i
  );
  if (priceUpdateMatch) {
    const rawService = priceUpdateMatch[1];
    const minVal = parseInt(priceUpdateMatch[2].replace(/,/g, ''), 10);
    const maxVal = parseInt(priceUpdateMatch[3].replace(/,/g, ''), 10);
    const pkgInfo = mapServiceNameToPackageId(rawService);

    if (pkgInfo && Number.isFinite(minVal) && Number.isFinite(maxVal) && maxVal >= minVal) {
      propose(session, 'awaiting_price_confirm', {
        packageId: pkgInfo.packageId,
        name: pkgInfo.canonicalName,
        minPrice: minVal,
        maxPrice: maxVal,
        currency: 'INR',
      }, now);
      return await sendOwnerReply(
        `📋 *LegitForge Admin AI — Proposed Pricing Update*:\n\n• *Package*: ${pkgInfo.canonicalName} (${pkgInfo.packageId})\n• *New Range*: ₹${minVal.toLocaleString('en-IN')} – ₹${maxVal.toLocaleString('en-IN')} INR\n• *Status*: Awaiting Owner Confirmation\n\nℹ️ Once published, customers may be quoted this range as an estimate.\n\n👉 Reply *Confirm* to save and publish to our catalog, or *Cancel* to discard.`
      );
    }
  }

  // 3b. Customer intake guard: Guide owner to /test customer if sending client scoping messages
  if (INTAKE_PATTERNS.test(clean)) {
    return await sendOwnerReply(
      'ℹ️ *Owner Mode Notice*: You are in administrative Owner Mode.\n\n' +
      'To test customer intake flows (native WhatsApp polls, consultative scoping, and D1 lead creation):\n' +
      '👉 Send */test customer* (active for 30 minutes)\n\n' +
      'To return to Owner Mode at any time, send */test off*.'
    );
  }

  // 3c. Verified team contact details
  if (CONTACT_QUERY_RE.test(clean)) {
    const wa = await companyWhatsapp(env);                          // the number saved in Admin → Company, never one written here
    return await sendOwnerReply(
      '📞 *LegitForge Verified Contact Details*:\n\n' +
      '• Website Contact: https://legitforge.pages.dev/contact\n' +
      `• Studio WhatsApp: ${wa ? `wa.me/${wa}` : 'not saved yet (set it in Admin → Company)'}\n` +
      '• Admin Dashboard: https://legitforge.pages.dev/admin\n\n' +
      '_Note: For real customer inquiries, team alerts are automatically dispatched directly on WhatsApp._'
    );
  }

  // 3d. Admin Capabilities query ("What can you do for me?")
  if (/^what\s+can\s+you\s+do\b|\bwhat\s+are\s+your\s+capabilities\b/i.test(clean)) {
    return await sendOwnerReply(
      `💼 *LegitForge Business Admin AI Capabilities*:\n\n` +
      `• *Lead Intelligence*: "Today's leads", "Who is handling the latest lead?", "Show new enquiries"\n` +
      `• *Meetings & Callbacks*: "What are our pending meetings?", "Which callbacks are urgent?", "Can we have a meeting today within 1 hour?"\n` +
      `• *Service & Pricing*: "What packages do we offer?", "Which packages are still drafts?", "Set static website price range to 18000-28000"\n` +
      `• *Publishing*: "Publish package <name>", "Unpublish package <name>"\n` +
      `• *Company Info*: "Set working hours to 9:30 AM - 6:30 PM IST", "What company info is published?"\n` +
      `• *Staff Operations*: "Who is available right now?", "Mark me busy for 1 hour", "Mark me available"\n` +
      `• *Developer Interface*: Send /dev status or /dev help for engineering diagnostics.`
    );
  }

  // 3e. Company working hours update ("Set working hours to 9:30 AM - 6:30 PM IST")
  const hoursMatch = clean.match(/^\s*(?:set|update|change)\s+(?:the\s+)?(?:company\s+)?working\s+hours\s*(?:to|as)?\s*([^\n\r]+)$/i);
  if (hoursMatch) {
    const newHours = hoursMatch[1].trim();
    propose(session, 'awaiting_hours_confirm', { text: newHours }, now);
    return await sendOwnerReply(
      `📋 *Proposed Working Hours Update*:\n• New Hours: *${newHours}*\n• Status: Awaiting Confirmation\n\n${HOURS_NOTE}\n\n👉 Reply *Confirm* to save to business settings, or *Cancel* to discard.`
    );
  }

  // 3f. Company description update ("Update company description to ...")
  const descMatch = clean.match(/^\s*(?:set|update|change)\s+(?:the\s+)?(?:company\s+)?description\s*(?:to|as)?\s*([^\n\r]+)$/i);
  if (descMatch) {
    const newDesc = descMatch[1].trim();
    propose(session, 'awaiting_description_confirm', { text: newDesc }, now);
    return await sendOwnerReply(
      `📋 *Proposed Company Description Update*:\n• Description: *"${newDesc}"*\n• Status: Awaiting Confirmation\n\n👉 Reply *Confirm* to save, or *Cancel* to discard.`
    );
  }

  // 3g. Publish package command ("Publish package static website")
  const publishMatch = clean.match(/^\s*(?:publish|approve)\s+(?:the\s+)?(?:package\s+)?([^\n\r]+)$/i);
  if (publishMatch && !clean.toLowerCase().includes('price') && !clean.toLowerCase().includes('rate')) {
    const rawName = publishMatch[1].trim();
    const pkgInfo = mapServiceNameToPackageId(rawName);
    if (pkgInfo) {
      propose(session, 'awaiting_publish_confirm', { packageId: pkgInfo.packageId, name: pkgInfo.canonicalName }, now);
      const row = env.DB ? await env.DB.prepare('SELECT min_price, max_price FROM service_packages WHERE id = ?').bind(pkgInfo.packageId).first<{ min_price: number; max_price: number }>().catch(() => null) : null;
      const range = row ? `₹${row.min_price.toLocaleString('en-IN')} – ₹${row.max_price.toLocaleString('en-IN')}` : 'this range';
      return await sendOwnerReply(
        `📋 *Proposed Package Publication*:\n• Package: *${pkgInfo.canonicalName}* (${pkgInfo.packageId})\n• Action: Publish to active customer catalog\n\nℹ️ Once published, customers may be quoted ${range} as an estimate.\n\n👉 Reply *Confirm* to publish, or *Cancel* to discard.`
      );
    }
  }

  // 3h. Unpublish package command ("Unpublish package static website")
  const unpublishMatch = clean.match(/^\s*(?:unpublish|retire)\s+(?:the\s+)?(?:package\s+)?([^\n\r]+)$/i);
  if (unpublishMatch) {
    const rawName = unpublishMatch[1].trim();
    const pkgInfo = mapServiceNameToPackageId(rawName);
    if (pkgInfo) {
      propose(session, 'awaiting_unpublish_confirm', { packageId: pkgInfo.packageId, name: pkgInfo.canonicalName }, now);
      return await sendOwnerReply(
        `📋 *Proposed Package Unpublishing*:\n• Package: *${pkgInfo.canonicalName}* (${pkgInfo.packageId})\n• Action: Move to unpublished draft\n\n👉 Reply *Confirm* to unpublish, or *Cancel* to discard.`
      );
    }
  }

  // 3i. Draft packages query ("Which packages are still drafts?")
  if (/\b(?:which|what)\s+packages\s+(?:are\s+)?(?:still\s+)?drafts?\b|\bdraft\s+packages\b/i.test(clean)) {
    if (env.DB) {
      const drafts = await env.DB.prepare("SELECT id, name, min_price, max_price FROM service_packages WHERE is_published = 0").all<{ id: string; name: string; min_price: number; max_price: number }>().catch(() => ({ results: [] }));
      if (drafts.results?.length) {
        const list = drafts.results.map((p) => `• *${p.name}* (${p.id}): ₹${p.min_price.toLocaleString('en-IN')} – ₹${p.max_price.toLocaleString('en-IN')}`).join('\n');
        return await sendOwnerReply(`📝 *Draft Service Packages (Unpublished)*:\n\n${list}\n\n_To publish a package, say: "Publish package <name>"_`);
      }
    }
    return await sendOwnerReply('ℹ️ No unpublished draft packages found. All configured packages are published or none are defined.');
  }

  // 3j. Pending meetings / Urgent callbacks query
  if (/\b(?:what\s+are\s+(?:our\s+)?|show\s+(?:our\s+)?|list\s+(?:our\s+)?|pending|upcoming)\s*(?:pending\s+)?(?:meetings?|appointments?)\b|\bwhich\s+callbacks\s+are\s+urgent\b/i.test(clean)) {
    if (env.DB) {
      // upcoming first; an unanswered poll whose time has passed is no longer pending
      const mtgs = await env.DB.prepare(
        "SELECT r.id, r.status, r.format, r.start_at, c.display_name AS customer_name, c.phone AS customer_phone FROM meeting_reservations r LEFT JOIN customers c ON c.id = r.customer_id WHERE r.status IN ('team_polling', 'requested', 'offered_to_client', 'confirmed') AND r.end_at >= ? ORDER BY r.start_at ASC LIMIT 5"
      ).bind(new Date(now).toISOString()).all<{ id: string; status: string; format: string; start_at: string; customer_name: string | null; customer_phone: string | null }>().catch(() => ({ results: [] }));
      if (mtgs.results?.length) {
        const list = mtgs.results.map((m) =>
          `• *${m.id}*: ${m.customer_name || 'Client'} (${m.customer_phone || 'WhatsApp'}) — Status: *${m.status.toUpperCase()}*\n  ${meetingTime(m.start_at)} IST · ${m.format.replace(/_/g, ' ')}`
        ).join('\n');
        return await sendOwnerReply(`📅 *Pending Meetings & Urgent Callbacks*:\n\n${list}`);
      }
    }
    return await sendOwnerReply('📅 No pending meetings or urgent callbacks waiting at this moment.');
  }

  // 3k. Who is available query ("Who is available right now?")
  if (/\bwho\s+is\s+(?:available|on|free|working|active)\b|\bteam\s+availability\b/i.test(clean)) {
    let teamStatus = '';
    if (env.DB) {
      const members = await env.DB.prepare("SELECT name, role, id_code FROM team_members WHERE COALESCE(is_active, 1) = 1 ORDER BY sort_order").all<{ name: string; role: string; id_code: string }>().catch(() => ({ results: [] }));
      if (members.results?.length) {
        teamStatus = members.results.map((m) => `• ${m.name} (${m.role}): Available`).join('\n');
      }
    }
    return await sendOwnerReply(`👥 *Team Availability*:\n\n${teamStatus || 'All active staff are currently marked Available.'}\n\n_To mark yourself busy: say "busy 1 hour" or "/team busy 1h"_`);
  }

  // 3l. Published company info query ("What company information is currently published?")
  if (/\b(?:what\s+)?company\s+info(?:rmation)?\s+(?:is\s+)?(?:currently\s+)?published\b|\bcompany\s+details\b/i.test(clean)) {
    let hours = 'Monday – Saturday: 9:30 AM – 6:30 PM IST';
    let desc = 'LegitForge: AI-powered business software, custom web applications, digital signage, and workflow automation.';
    if (env.DB) {
      const h = await env.DB.prepare("SELECT value FROM bot_settings WHERE key = 'working_hours'").first<{ value: string }>().catch(() => null);
      if (h?.value) hours = h.value;
      const d = await env.DB.prepare("SELECT value FROM bot_settings WHERE key = 'company_description'").first<{ value: string }>().catch(() => null);
      if (d?.value) desc = d.value;
    }
    const wa = await companyWhatsapp(env);
    return await sendOwnerReply(
      `🏢 *LegitForge Published Company Information*:\n\n` +
      `• *Description*: ${desc}\n` +
      `• *Working Hours*: ${hours}\n` +
      `• *Website*: https://legitforge.pages.dev\n` +
      `• *Studio WhatsApp*: ${wa ? `+${wa}` : 'not saved yet (set it in Admin → Company)'}\n` +
      `• *Official Contact*: https://legitforge.pages.dev/contact`
    );
  }

  // 3m. Who is handling the latest lead query
  if (/\bwho\s+is\s+handling\s+(?:the\s+)?(?:latest|newest)?\s*lead\b|\bwho\s+accepted\s+(?:the\s+)?newest\s+enquiry\b/i.test(clean)) {
    if (env.DB) {
      const lead = await env.DB.prepare("SELECT id, name, service, status, page FROM leads ORDER BY created_at DESC LIMIT 1").first<{ id: string; name: string; service: string; status: string; page: string }>().catch(() => null);
      if (lead) {
        const handler = lead.page?.startsWith('assigned:') ? lead.page.replace('assigned:', '') : (lead.status === 'new' ? 'Unassigned (Open)' : 'Team On-Duty');
        return await sendOwnerReply(`👤 *Latest Lead Assignment*:\n\n• Lead: ${lead.name || 'Anonymous'} (${lead.service || 'General'})\n• Status: ${lead.status.toUpperCase()}\n• Handled by: *${handler}*`);
      }
    }
    return await sendOwnerReply('ℹ️ No active leads found in the database.');
  }

  // 3n. Summarize project query ("Summarize the travel agency project")
  const sumMatch = clean.match(/\bsummarize\s+(?:the\s+)?([a-z0-9\s]+?)\s+project\b/i);
  if (sumMatch) {
    const projTerm = sumMatch[1].trim().toLowerCase();
    if (env.DB) {
      const proj = await env.DB.prepare("SELECT id, title, status, service_key FROM customer_projects WHERE lower(title) LIKE ? OR lower(service_key) LIKE ? ORDER BY updated_at DESC LIMIT 1")
        .bind(`%${projTerm}%`, `%${projTerm}%`).first<{ id: string; title: string; status: string; service_key: string }>().catch(() => null);
      if (proj) {
        const reqs = await env.DB.prepare("SELECT field_key, field_value AS value, state FROM project_requirements WHERE project_id = ?").bind(proj.id)
          .all<{ field_key: string; value: string; state: string }>().catch(() => ({ results: [] }));
        const reqList = reqs.results?.length ? reqs.results.map((r) => `• ${r.field_key}: ${r.value} (${r.state})`).join('\n') : '• Requirements gathering in progress';
        return await sendOwnerReply(`📑 *Project Summary: ${proj.title}* (${proj.id}):\n• Service: ${proj.service_key}\n• Status: ${proj.status.toUpperCase()}\n\n*Captured Requirements:*\n${reqList}`);
      }
    }
    return await sendOwnerReply(`ℹ️ Project matching "${projTerm}" was not found in active customer records.`);
  }

  // 4. Meeting coordination & urgent relative-time request ("Today within one hour")
  const relativeMtg = detectRelativeMeetingTime(clean);
  const isMeetingIntent = /\b(meet(?:ing)?|schedule.*call|team.*free|google meet|phone call|zoom|can we (?:have a )?call)\b/i.test(clean);

  if (session.current_goal === 'meeting_scheduling' || isMeetingIntent || (relativeMtg.isImmediate && session.last_intent === 'meeting')) {
    if (relativeMtg.isImmediate || /\b(today|hour|asap|urgent|now)\b/i.test(clean)) {
      session.current_goal = null;
      session.last_intent = 'meeting_urgent';
      let notifiedCount = 0;
      let reservationId = '';

      if (env.DB) {
        try {
          const caller = (await callerOf(env, ownerId))?.name || 'Team member';
          const customer = await getOrCreateCustomer(env.DB, ownerId, `${caller} (team)`, session.current_lang || 'en');
          const cb = await createUrgentMeetingCallback(
            env,
            {
              customerId: customer.id,
              customerPhone: ownerId,
              customerName: `${caller} (team)`,
              projectTitle: 'Team Urgent Consultation',
              notes: clean,
            },
            now
          );
          notifiedCount = cb.teamNotifiedCount;
          reservationId = cb.reservation.id;
        } catch (err) {
          console.warn('[owner-assistant] urgent meeting dispatch failed', err);
        }
        await env.DB.prepare("INSERT INTO bot_limits (key, n, at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET n = n + 1, at = excluded.at")
          .bind(`urgent_meeting:${ownerId}`, now).run().catch(() => {});
      }

      if (notifiedCount > 0) {
        return await sendOwnerReply(
          `🚨 *Urgent Callback Logged* (${reservationId || 'LF-M-URGENT'}):\n\n` +
          `• Preference: *Today within 1 hour*\n` +
          `• Dispatched: *${notifiedCount} on-duty team member(s)* alerted with immediate action buttons.\n` +
          `• Escalation: If unaccepted within 5 minutes, an automatic escalation will trigger.\n\n` +
          `Status will update in Admin → Leads / Meetings as soon as claimed.`
        );
      } else {
        return await sendOwnerReply(
          `🚨 *Urgent Meeting Request Logged* (${reservationId || 'LF-M-URGENT'}):\n\n` +
          `• Preference: *Today within 1 hour*\n` +
          `• Dispatched: *0 team members* (no other team members currently marked on-duty in bot_team).\n` +
          `• High-priority callback recorded in CRM database.`
        );
      }
    }

    session.current_goal = 'meeting_scheduling';
    session.last_intent = 'meeting';
    return await sendOwnerReply(
      '📅 I can coordinate a meeting with our team! What format works best (Google Meet, Phone call, or WhatsApp discussion), and what date or time works for you?'
    );
  }

  // 5. Ambiguity check (resolve ambiguous names like Fastly)
  const ambiguity = resolveAmbiguousEntity(session, clean);
  if (ambiguity.isAmbiguousPerson && ambiguity.clarifyingQuestion) {
    return await sendOwnerReply(ambiguity.clarifyingQuestion);
  }

  // 6. Real progress & lead status queries grounded in actual D1 tables
  if (PROGRESS_RE.test(clean)) {
    session.current_goal = null;
    let leadCount = 0;
    let newLeadCount = 0;
    let recentSummary = '';
    let projectSummary = '';
    let dbConnected = false;

    if (env.DB) {
      try {
        const countRow = await env.DB.prepare(
          "SELECT COUNT(*) as n FROM leads WHERE created_at >= date('now', 'start of day')"
        ).first<{ n: number }>().catch(() => null);
        leadCount = countRow?.n ?? 0;

        const newRow = await env.DB.prepare(
          "SELECT COUNT(*) as n FROM leads WHERE status = 'new'"
        ).first<{ n: number }>().catch(() => null);
        newLeadCount = newRow?.n ?? 0;

        const recentLeads = await env.DB.prepare(
          'SELECT name, service, status, created_at FROM leads ORDER BY created_at DESC LIMIT 3'
        ).all<{ name: string | null; service: string | null; status: string; created_at: string }>().catch(() => ({ results: [] }));

        if (recentLeads.results?.length) {
          recentSummary = '\n*Recent Leads:*\n' + recentLeads.results.map((l) =>
            `• ${l.name || 'Anonymous'} (${l.service || 'General'}) — Status: ${l.status.toUpperCase()}`
          ).join('\n');
        }

        const activeProjects = await env.DB.prepare(
          "SELECT title, status FROM customer_projects WHERE status NOT IN ('completed', 'lost') ORDER BY updated_at DESC LIMIT 3"
        ).all<{ title: string; status: string }>().catch(() => ({ results: [] }));

        if (activeProjects.results?.length) {
          projectSummary = '\n*Active Projects:*\n' + activeProjects.results.map((p) =>
            `• ${p.title} — Status: ${p.status.toUpperCase()}`
          ).join('\n');
        }

        dbConnected = true;
      } catch (err) {
        console.warn('[owner-assistant] D1 query failed', err);
      }
    }

    const lines: string[] = ['📊 *LegitForge Status*:'];
    if (dbConnected) {
      lines.push(`• Today's Leads: ${leadCount}`);
      lines.push(`• Open/New Leads: ${newLeadCount}`);
      if (recentSummary) lines.push(recentSummary);
      if (projectSummary) lines.push(projectSummary);
      lines.push('\n• Database (D1): Connected');
    } else {
      lines.push('• Database (D1): Unavailable / not connected');
    }
    lines.push('• Gateway & Services: Not checked (see /admin/whatsapp or run /dev status)');

    return await sendOwnerReply(lines.join('\n'));
  }

  // 7. Factual pricing inquiry from published D1 packages
  if (PRICING_QUERY_RE.test(clean) && clean.length < 80) {
    session.current_goal = 'pricing_inquiry';
    if (env.DB) {
      const packages = await loadServicePackages(env.DB, undefined, false);
      if (packages.length) {
        return await sendOwnerReply(formatIndicativePricing(packages, session.current_lang));
      }
    }
    return await sendOwnerReply(
      '💼 *LegitForge Pricing Policy*:\n\n' +
      'Our project investment depends on your specific scope (number of pages, interactive animations, custom integrations, and timelines).\n\n' +
      '• All package rates are currently managed as customized scopes.\n' +
      '• To view or update draft ranges as owner, send: "Set static website price range to 18000-28000" or visit /admin/business.\n' +
      '• For an exact quotation, our solution architect reviews scope before formal PDF release.'
    );
  }

  // 7b. Factual service catalog details from verified lib/wa-services.ts
  if (SERVICES_RE.test(clean)) {
    session.current_goal = null;
    const catalog = SERVICES.filter((s) => s.key !== 'other').map((s, idx) => {
      return `${idx + 1}. *${s.title}*:\n${s.description}`;
    }).join('\n\n');

    return await sendOwnerReply(`🚀 *LegitForge Services* (Verified Catalog):\n\n${catalog}`);
  }

  // 8. Where to check changes guidance
  if (CODE_CHANGES_RE.test(clean)) {
    session.current_goal = null;
    return await sendOwnerReply(`📂 *Where to Check Changes*:

1. *GitHub Repository*:
Branch \`main-exh9xw\` on GitHub:
https://github.com/roshannandhu/LegitForge
Review committed code, test suites, and pull requests.

2. *Admin Web Dashboard*:
https://legitforge.pages.dev/admin/whatsapp
Check live bot connection, conversation history, and real-time lead analytics.

3. *Local Laptop Workspace*:
Send \`/dev changes\` in this chat to see uncommitted git diffs on your laptop runner, or run \`git status\` in your project folder.

*(Note: Local laptop changes must be deployed to Cloudflare via \`npx wrangler deploy -c bot/wrangler.jsonc\` to become active on live WhatsApp.)*`);
  }

  // 9. Intelligent executive AI assistant for general owner questions with session memory
  if (env.DB) {
    const dedupeKey = `owner_last_msg:${ownerId}`;
    const rateKey = `owner_rate:${ownerId}:${Math.floor(now / 60_000)}`;

    const lastMsg = await env.DB.prepare('SELECT at, n FROM bot_limits WHERE key = ?')
      .bind(dedupeKey).first<{ at: number; n: number }>().catch(() => null);

    if (lastMsg && (now - lastMsg.at) < 10_000 && lastMsg.n === clean.length) {
      return true;
    }

    const minuteCount = await env.DB.prepare('SELECT n FROM bot_limits WHERE key = ?')
      .bind(rateKey).first<{ n: number }>().catch(() => null);
    if (minuteCount && minuteCount.n >= 10) {
      await reply('⏳ Rate limit reached for owner AI chat (max 10 queries/min). Please wait a moment.');
      return true;
    }

    await env.DB.batch([
      env.DB.prepare('INSERT INTO bot_limits (key, n, at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET n = ?, at = ?')
        .bind(dedupeKey, clean.length, now, clean.length, now),
      env.DB.prepare('INSERT INTO bot_limits (key, n, at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET n = n + 1')
        .bind(rateKey, now),
    ]).catch(() => {});
  }

  // Dialect / Language instructions based on persistent session
  let langInstruction = '';
  if (session.current_lang === 'mg') {
    langInstruction = '\n- CRITICAL: The owner requested Manglish. Respond ONLY in natural conversational Manglish (Malayalam written in Roman English alphabet). Never output English text when Manglish is requested.';
  } else if (session.current_lang === 'ml') {
    langInstruction = '\n- CRITICAL: The owner requested Malayalam. Respond in natural Malayalam script.';
  } else if (session.current_lang === 'hi' || session.current_lang === 'hg') {
    langInstruction = '\n- Respond in natural Hindi / Hinglish.';
  } else if (session.current_lang === 'ta' || session.current_lang === 'tg') {
    langInstruction = '\n- Respond in natural Tamil / Tanglish.';
  } else if (session.current_lang === 'kn' || session.current_lang === 'kg') {
    langInstruction = '\n- Respond in natural Kannada / Kanglish.';
  }

  // Build context from recent turns and structured entities
  const entitiesSnippet = session.entities && Object.keys(session.entities).length > 0
    ? `Durable project entities & facts:\n${JSON.stringify(session.entities, null, 2)}\n\n`
    : '';
  const historySnippet = (session.recent_turns || [])
    .slice(-10)
    .map((t) => `${t.role === 'user' ? 'User' : 'Assistant'}: ${t.text}`)
    .join('\n');
  const userPrompt = `${entitiesSnippet}${historySnippet ? `Prior conversation turns:\n${historySnippet}\n\n` : ''}Latest user message: ${clean}`;

  // Call AI (Groq / Gemini)
  try {
    const res = await chat<{ reply: string }>(env, {
      system: OWNER_SYSTEM_PROMPT + langInstruction,
      user: userPrompt,
      schema: OWNER_CHAT_SCHEMA,
      name: 'owner_chat',
      prefer: ['groq', 'gemini'],
    });

    if (res?.reply) {
      return await sendOwnerReply(res.reply);
    }
  } catch (e) {
    console.error('[owner-assistant] AI error', String(e));
  }

  return await sendOwnerReply('⚠️ AI Assistant is temporarily unavailable. Use /team status or /dev status for immediate system metrics.');
}
