import { evaluateQuoteReadiness, type DiscoveryField, type ServiceDefinition } from '../lib/business-brain';
import { getOrCreateCustomer, type CustomerProject, type ProjectRequirement } from '../lib/crm';
import { mergeDiscoverySchema, SERVICE_DISCOVERY } from '../lib/service-discovery';
import type { D1PreparedStatement } from '@cloudflare/workers-types';

export const CUSTOMER_INTENTS = ['requirements', 'question', 'pricing', 'quotation', 'meeting', 'correction', 'new_project', 'human'] as const;
export type CustomerIntent = typeof CUSTOMER_INTENTS[number];
export interface RequirementInput {
  field_key: string;
  value: string;
  state: 'requested' | 'mentioned' | 'rejected';
  evidence: string;
}

const object = (input: unknown): Record<string, unknown> | null => input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : null;
const bounded = (input: unknown, length = 600): string => typeof input === 'string' ? input.trim().slice(0, length) : '';

/** AI intents describe a message. They are never executable commands or authorization. */
export function customerIntents(input: unknown): CustomerIntent[] {
  const row = object(input);
  const intents = new Set<CustomerIntent>();
  if (Array.isArray(row?.intents)) for (const intent of row.intents.slice(0, 8)) {
    if (CUSTOMER_INTENTS.includes(intent as CustomerIntent)) intents.add(intent as CustomerIntent);
  }
  const kind = row?.kind;
  if (row?.price === true) intents.add('pricing');
  if (kind === 'meeting_request') intents.add('meeting');
  if (kind === 'quote_request') intents.add('quotation');
  if (kind === 'question') intents.add('question');
  if (kind === 'correct_requirement') intents.add('correction');
  if (kind === 'add_requirement' || kind === 'answer') intents.add('requirements');
  if (kind === 'person') intents.add('human');
  if (kind === 'new_enquiry') intents.add('new_project');
  return [...intents];
}

function discoveryField(input: unknown): input is DiscoveryField {
  const row = object(input);
  return !!row && typeof row.key === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(row.key)
    && typeof row.label === 'string' && row.label.length <= 100
    && typeof row.prompt === 'string' && row.prompt.length > 0 && row.prompt.length <= 400
    && typeof row.isCritical === 'boolean' && typeof row.pricingImpact === 'boolean' && typeof row.timelineImpact === 'boolean'
    && ['text', 'boolean', 'choice', 'number'].includes(String(row.fieldType))
    && (row.fieldType !== 'choice' || (Array.isArray(row.options) && row.options.length > 0 && row.options.length <= 20 && row.options.every((option) => typeof option === 'string' && option.length <= 100)));
}

/** Read current Admin configuration on each turn; disabled services never revive through a fallback. */
export async function conversationService(db: D1Database, key: string): Promise<ServiceDefinition | null> {
  const fallback = SERVICE_DISCOVERY.find((service) => service.key === key);
  if (!fallback) return null;
  const row = await db.prepare('SELECT * FROM service_catalog WHERE key = ?').bind(key).first<{
    key: string; title: string; category: string; description: string; pricing_model: ServiceDefinition['pricingModel']; is_active: number; discovery_schema: string;
  }>();
  if (row && !row.is_active) return null;
  let custom: DiscoveryField[] = [];
  if (row?.discovery_schema) {
    try {
      const parsed: unknown = JSON.parse(row.discovery_schema);
      if (Array.isArray(parsed)) custom = parsed.slice(0, 60).filter(discoveryField);
    } catch { /* A malformed admin schema retains the safe scoping vocabulary. */ }
  }
  return { ...fallback, ...(row ? { title: row.title, category: row.category, description: row.description, pricingModel: row.pricing_model } : {}), discoverySchema: mergeDiscoverySchema(key, custom) };
}

/** Reject invented fields and suggestions. Each stored assertion must cite the current customer message. */
export function validatedRequirements(input: unknown, customerMessage: string, service: ServiceDefinition): RequirementInput[] {
  const row = object(input);
  if (!Array.isArray(row?.requirements)) return [];
  const fields = new Map(service.discoverySchema.map((field) => [field.key, field]));
  const requirements = new Map<string, RequirementInput>();
  const message = customerMessage.normalize('NFKC').toLocaleLowerCase();
  for (const item of row.requirements.slice(0, 30)) {
    const source = object(item);
    if (!source || typeof source.field_key !== 'string') continue;
    const field = fields.get(source.field_key);
    const evidence = bounded(source.evidence, 400);
    let value = bounded(source.value);
    if (!field || !evidence || !value || !message.includes(evidence.normalize('NFKC').toLocaleLowerCase())) continue;
    if (!['requested', 'mentioned', 'rejected'].includes(String(source.state))) continue;
    if (field.fieldType === 'boolean' && !['true', 'false'].includes(value)) continue;
    if (field.fieldType === 'number') {
      const number = Number(value);
      if (!/^\d+(?:\.\d+)?$/.test(value) || !Number.isFinite(number) || number <= 0 || number > 1_000_000) continue;
      value = String(number);
    }
    if (field.fieldType === 'choice' && !field.options?.includes(value)) continue;
    requirements.set(field.key, { field_key: field.key, value, state: source.state as RequirementInput['state'], evidence });
  }
  return [...requirements.values()];
}

export interface ConversationIdentity {
  waId: string;
  phone: string | null;
  leadId: string;
  name?: string | null;
  lang?: string | null;
  serviceKey: string;
  brief?: string;
  timeline?: string;
}

/** One legacy lead pins one CRM project. Replays and another project in the same service cannot select each other. */
export async function ensureConversationProject(db: D1Database, identity: ConversationIdentity): Promise<CustomerProject | null> {
  // A phone typed in a website chat is not verified identity. That channel keeps its own existing lead flow.
  if (!/^\d{10,15}$/.test(identity.waId) || identity.phone?.replace(/\D/g, '') !== identity.waId) return null;
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(identity.leadId)) throw new Error('Invalid conversation lead reference');
  const service = await conversationService(db, identity.serviceKey);
  if (!service) throw new Error('Service is unavailable');
  const customer = await getOrCreateCustomer(db, identity.waId, identity.name || undefined, identity.lang || 'en');
  // Custom enquiries have no historical catalog seed; insert vocabulary only, never prices or terms.
  await db.prepare('INSERT OR IGNORE INTO service_catalog (key, title, category, description, pricing_model, discovery_schema, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(service.key, service.title, service.category, service.description, service.pricingModel, JSON.stringify(service.discoverySchema), service.key === 'signage' ? 99 : 8).run();
  const projectId = `LF-P-${identity.leadId}`;
  await db.prepare(`INSERT OR IGNORE INTO customer_projects (id, customer_id, service_key, title, brief_summary, timeline_stated)
    VALUES (?, ?, ?, ?, ?, ?)`).bind(projectId, customer.id, service.key, `${identity.name || 'Customer'} · ${service.title}`.slice(0, 200), identity.brief || null, identity.timeline || null).run();
  const project = await db.prepare('SELECT * FROM customer_projects WHERE id = ? AND customer_id = ?').bind(projectId, customer.id).first<CustomerProject>();
  if (!project) throw new Error('Project identity does not match conversation');
  if (project.service_key !== service.key && !['discovery', 'scoping'].includes(project.status)) throw new Error('A scoped project service requires team review');
  await db.prepare(`UPDATE customer_projects SET service_key = ?, brief_summary = ?, timeline_stated = ?, updated_at = datetime('now') WHERE id = ? AND customer_id = ?`)
    .bind(service.key, identity.brief || project.brief_summary, identity.timeline || project.timeline_stated, projectId, customer.id).run();
  return { ...project, service_key: service.key, brief_summary: identity.brief || project.brief_summary, timeline_stated: identity.timeline || project.timeline_stated };
}

export async function conversationRequirements(db: D1Database, projectId: string): Promise<ProjectRequirement[]> {
  const rows = await db.prepare('SELECT * FROM project_requirements WHERE project_id = ? ORDER BY field_key').bind(projectId).all<ProjectRequirement>();
  return rows.results;
}

/** Atomic updates and an append-only change record, owner-scoped and replay-safe by inbound message. */
export async function persistConversationRequirements(db: D1Database, project: CustomerProject, waId: string, wamid: string, requirements: RequirementInput[]): Promise<void> {
  if (!requirements.length) return;
  const owner = await db.prepare('SELECT id FROM customers WHERE id = ? AND wa_id = ?').bind(project.customer_id, waId).first<{ id: string }>();
  if (!owner) throw new Error('Requirement update customer does not own project');
  const actual = await db.prepare('SELECT service_key FROM customer_projects WHERE id = ? AND customer_id = ?').bind(project.id, project.customer_id).first<{ service_key: string }>();
  if (!actual || actual.service_key !== project.service_key) throw new Error('Requirement update project does not match conversation');
  const service = await conversationService(db, actual.service_key);
  if (!service) throw new Error('Service is unavailable');
  const acceptedFields = new Set(service.discoverySchema.map((field) => field.key));
  const current = new Map((await conversationRequirements(db, project.id)).map((row) => [row.field_key, row]));
  const processed = await db.prepare(`SELECT target_id FROM audit_events WHERE actor_identity = ? AND action_type = 'requirement_update'
    AND json_extract(after_state, '$.source_wamid') = ?`).bind(waId, wamid).all<{ target_id: string }>();
  const alreadyProcessed = new Set(processed.results.map((row) => row.target_id));
  const statements: D1PreparedStatement[] = [];
  for (const requirement of requirements.slice(0, 30)) {
    if (!acceptedFields.has(requirement.field_key)) continue;
    const previous = current.get(requirement.field_key);
    if (previous?.source_wamid === wamid) continue;
    const id = `${project.id}_${requirement.field_key}`;
    if (alreadyProcessed.has(id)) continue;
    const after = JSON.stringify({ value: requirement.value, state: requirement.state, source_wamid: wamid, evidence: requirement.evidence });
    statements.push(db.prepare(`INSERT INTO audit_events (actor_identity, actor_role, action_type, target_id, before_state, after_state)
      SELECT ?, 'customer', 'requirement_update', ?, ?, ? WHERE NOT EXISTS
      (SELECT 1 FROM audit_events WHERE actor_identity = ? AND action_type = 'requirement_update' AND target_id = ? AND after_state = ?)`)
      .bind(waId, id, previous ? JSON.stringify({ value: previous.field_value, state: previous.state, source_wamid: previous.source_wamid }) : null, after, waId, id, after));
    statements.push(db.prepare(`INSERT INTO project_requirements (id, project_id, field_key, field_value, state, confidence, source_wamid)
      VALUES (?, ?, ?, ?, ?, 1.0, ?) ON CONFLICT(id) DO UPDATE SET field_value = excluded.field_value,
      state = excluded.state, source_wamid = excluded.source_wamid, updated_at = datetime('now')`)
      .bind(id, project.id, requirement.field_key, requirement.value, requirement.state, wamid));
  }
  if (statements.length) await db.batch(statements);
}

/** Only customer-requested or confirmed requirements contribute to readiness; suggestions never do. */
export function nextDiscoveryQuestion(service: ServiceDefinition, requirements: ProjectRequirement[], preferredKey?: string): DiscoveryField | null {
  const known = new Set(requirements.filter((row) => ['requested', 'confirmed', 'rejected'].includes(row.state)).map((row) => row.field_key));
  const missing = service.discoverySchema.filter((field) => !known.has(field.key));
  const critical = missing.filter((field) => field.isCritical);
  const candidates = critical.length ? critical : missing.filter((field) => field.pricingImpact || field.timelineImpact);
  return candidates.find((field) => field.key === preferredKey) || candidates[0] || null;
}

export function discoveryContext(service: ServiceDefinition, requirements: ProjectRequirement[]): string {
  const confirmed = Object.fromEntries(requirements.filter((row) => ['requested', 'confirmed'].includes(row.state)).map((row) => [row.field_key, row.field_value]));
  const readiness = evaluateQuoteReadiness(service.key, confirmed, [service]);
  return JSON.stringify({
    service: service.key,
    fields: service.discoverySchema.map(({ key, fieldType, options, prompt, isCritical }) => ({ key, type: fieldType, options, prompt, critical: isCritical })),
    saved_requirements: requirements.map(({ field_key, field_value, state }) => ({ key: field_key, value: field_value, state })),
    critical_missing: readiness.criticalMissing.map((field: DiscoveryField) => field.key),
    next_question: nextDiscoveryQuestion(service, requirements)?.key || '',
  });
}

export type DialectLang = 'en' | 'ml' | 'mg' | 'hi' | 'hg' | 'kn' | 'kg' | 'ta' | 'tg';

export interface ConversationSession {
  wa_id: string;
  role: 'customer' | 'owner' | 'admin' | 'team';
  current_lang: DialectLang;
  current_goal?: string | null;
  active_project_id?: string | null;
  last_intent?: string | null;
  pending_action?: string | null;
  pending_payload?: string | null;
  entities: Record<string, string>;
  recent_turns: { role: 'user' | 'assistant'; text: string; at: string }[];
  updated_at?: string;
}

export async function getConversationSession(
  db: D1Database,
  waId: string,
  defaultRole: ConversationSession['role'] = 'customer'
): Promise<ConversationSession> {
  const row = await db.prepare('SELECT * FROM conversation_sessions WHERE wa_id = ?').bind(waId).first<Record<string, unknown>>().catch(() => null);
  if (row) {
    let entities: Record<string, string> = {};
    let recent_turns: { role: 'user' | 'assistant'; text: string; at: string }[] = [];
    try { entities = JSON.parse(String(row.entities || '{}')); } catch {}
    try { recent_turns = JSON.parse(String(row.recent_turns || '[]')); } catch {}
    return {
      wa_id: String(row.wa_id),
      role: (row.role as ConversationSession['role']) || defaultRole,
      current_lang: (row.current_lang as DialectLang) || 'en',
      current_goal: row.current_goal ? String(row.current_goal) : null,
      active_project_id: row.active_project_id ? String(row.active_project_id) : null,
      last_intent: row.last_intent ? String(row.last_intent) : null,
      pending_action: row.pending_action ? String(row.pending_action) : null,
      pending_payload: row.pending_payload ? String(row.pending_payload) : null,
      entities,
      recent_turns,
      updated_at: row.updated_at ? String(row.updated_at) : undefined,
    };
  }

  return {
    wa_id: waId,
    role: defaultRole,
    current_lang: 'en',
    current_goal: null,
    active_project_id: null,
    last_intent: null,
    pending_action: null,
    pending_payload: null,
    entities: {},
    recent_turns: [],
  };
}

export async function saveConversationSession(
  db: D1Database,
  session: ConversationSession
): Promise<void> {
  const trimmedTurns = (session.recent_turns || []).slice(-8);
  await db.prepare(`
    INSERT INTO conversation_sessions (wa_id, role, current_lang, current_goal, active_project_id, last_intent, pending_action, pending_payload, entities, recent_turns, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(wa_id) DO UPDATE SET
      role = excluded.role,
      current_lang = excluded.current_lang,
      current_goal = excluded.current_goal,
      active_project_id = excluded.active_project_id,
      last_intent = excluded.last_intent,
      pending_action = excluded.pending_action,
      pending_payload = excluded.pending_payload,
      entities = excluded.entities,
      recent_turns = excluded.recent_turns,
      updated_at = datetime('now')
  `).bind(
    session.wa_id,
    session.role,
    session.current_lang,
    session.current_goal || null,
    session.active_project_id || null,
    session.last_intent || null,
    session.pending_action || null,
    session.pending_payload || null,
    JSON.stringify(session.entities || {}),
    JSON.stringify(trimmedTurns)
  ).run().catch((err) => {
    console.warn('[conversation] session save failed', err);
  });
}

export function addSessionTurn(
  session: ConversationSession,
  role: 'user' | 'assistant',
  text: string
): void {
  if (!text?.trim()) return;
  if (!session.recent_turns) session.recent_turns = [];
  session.recent_turns.push({
    role,
    text: text.trim().slice(0, 500),
    at: new Date().toISOString(),
  });
  if (session.recent_turns.length > 8) {
    session.recent_turns = session.recent_turns.slice(-8);
  }
}

export function detectDialectSwitch(clean: string): DialectLang | null {
  const lower = clean.trim().toLowerCase();
  // Language capability questions ("Do you understand Tamil?", "Can you speak Hindi?") must not trigger an immediate switch.
  if (/\b(?:do|can)\s+you\s+(?:understand|know|speak)\b/i.test(lower) || /\b(?:do\s+you\s+have|are\s+you\s+able\s+to)\b/i.test(lower)) {
    return null;
  }
  if (/\b(manglish|malabgkisg|malanglish)\b/i.test(lower)) return 'mg';
  if (/\bhinglish\b/i.test(lower)) return 'hg';
  if (/\btanglish\b/i.test(lower)) return 'tg';
  if (/\bkanglish\b/i.test(lower)) return 'kg';
  if (/\b(tamil|தமிழ்)\b/i.test(lower) || /[\u0B80-\u0BFF]/.test(clean)) return 'ta';
  if (/\b(kannada|ಕನ್ನಡ)\b/i.test(lower) || /[\u0C80-\u0CFF]/.test(clean)) return 'kn';
  if (/\b(hindi|हिन्दी|हिंदी)\b/i.test(lower) || /[\u0900-\u097F]/.test(clean)) return 'hi';
  if (/\b(malayalam|മലയാളം)\b/i.test(lower) || /[\u0D00-\u0D7F]/.test(clean)) return 'ml';
  if (/\b(english)\b/i.test(lower) && /\b(speak|talk|reply|switch|in|change)\b/i.test(lower)) return 'en';
  return null;
}

export function detectRelativeMeetingTime(text: string): { isMeeting: boolean; isImmediate: boolean; windowDescription?: string } {
  const lower = text.toLowerCase();
  const meetingKeywords = /\b(meet(?:ing)?|call|discuss|consultation)\b/i;
  const relativeKeywords = /\b(today\s+within\s+(?:an?|1|one)\s*hour|within\s+(?:an?|1|one)\s*hour|in\s+(?:an?|1|one)\s*hour|today\s+itself|today|asap|urgent(?:ly)?|right\s+now|immediately)\b/i;

  const hasMeeting = meetingKeywords.test(lower);
  const hasRelative = relativeKeywords.test(lower);

  if (hasRelative) {
    return {
      isMeeting: hasMeeting || /hour|urgent|asap/i.test(lower),
      isImmediate: true,
      windowDescription: 'today within 1 hour',
    };
  }
  return { isMeeting: hasMeeting, isImmediate: false };
}

export function resolveAmbiguousEntity(
  session: ConversationSession,
  query: string
): { resolvedName?: string; isAmbiguousPerson?: boolean; clarifyingQuestion?: string } {
  const clean = query.trim();
  // Check if someone asked about Fastly or another phonetically similar name
  if (/\bfastly\b/i.test(clean)) {
    return {
      isAmbiguousPerson: true,
      clarifyingQuestion: 'Are you asking about a specific person or team member, or Fastly cloud services?',
    };
  }
  return {};
}

/** A question is not a statement of scope: "do you build online booking?" must never be stored as a requirement. */
export function isQuestionText(text: string): boolean {
  const clean = text.trim();
  return /\?/.test(clean)
    || /^(?:please\s+)?(?:do|does|did|can|could|will|would|is|are|how|what|which|who|why|when|where|should|tell\s+me|kya|kaise)\b/i.test(clean)
    || /\b(?:aano|undo)\s*$/i.test(clean);
}

const NAME_LEAD = /\b(?:my\s+name\s+is|my\s+name['’]s|name\s*[:=-]|i\s+am|i['’]m|ente\s+peru|mera\s+naam|nan\s+peyar)\s+/gi;
const NAME_STOP = new Set(['a', 'an', 'the', 'from', 'in', 'at', 'of', 'and', 'with', 'for', 'looking', 'interested', 'planning', 'running', 'not', 'sorry', 'happy', 'glad', 'here', 'new', 'also', 'sure', 'fine', 'good', 'great', 'urgent', 'ready', 'available', 'owner', 'founder', 'manager', 'student', 'doctor']);
/** A name the customer states in words ("I'm Rahul from Skyways", "my name is Asha Nair"): capitalised, never a verb or a role. */
export function statedName(text: string): string | null {
  for (const lead of text.matchAll(NAME_LEAD)) {
    const rest = text.slice((lead.index ?? 0) + lead[0].length);
    const found = /^(\p{Lu}[\p{L}'’-]{1,24}(?:\s+\p{Lu}[\p{L}'’-]{1,24}){0,2})/u.exec(rest);
    if (!found) continue;
    const words: string[] = [];
    for (const word of found[1].split(/\s+/)) {
      if (NAME_STOP.has(word.toLowerCase())) break;
      words.push(word);
    }
    if (words.length) return words.join(' ');
  }
  return null;
}

/** Resolves short, ambiguous customer replies (e.g. "5", "static is enough", "with seo") against active intake context */
export function resolveShortInput(
  text: string,
  context?: {
    lastFieldAsked?: string | null;
    service?: string | null;
    business?: string | null;
  }
): RequirementInput | null {
  const clean = text.trim();
  if (isQuestionText(clean)) return null;
  const lower = clean.toLowerCase();

  // 1. Standalone numbers e.g. "5", "5 pages", "five"
  const numberWordMap: Record<string, string> = {
    one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10',
  };
  const numMatch = clean.match(/^(\d{1,3})\s*(?:pages?|screens?|views?)?$/i) || lower.match(/^(one|two|three|four|five|six|seven|eight|nine|ten)\s*(?:pages?|screens?|views?)?$/i);
  if (numMatch) {
    const val = numMatch[1].toLowerCase() in numberWordMap ? numberWordMap[numMatch[1].toLowerCase()] : numMatch[1];
    return {
      field_key: 'page_count',
      value: val,
      state: 'requested',
      evidence: clean,
    };
  }

  // 2. "static is enough" / "static website" / "static"
  if (/^static(?:\s+is\s+enough|\s+site|\s+website)?$/i.test(clean) || /\b(?:static\s+(?:website|site)|static\s+is\s+enough)\b/i.test(clean)) {
    return {
      field_key: 'site_goal',
      value: 'showcase',
      state: 'requested',
      evidence: clean,
    };
  }

  // 3. "with seo" / "basic seo"
  if (/^(?:with\s+)?(?:basic\s+)?seo(?:\s+is\s+fine|\s+too|\s+needed|\s+please)?$/i.test(clean) || /\b(?:with\s+seo|basic\s+seo|seo\s+please)\b/i.test(clean)) {
    return {
      field_key: 'seo_scope',
      value: 'basic',
      state: 'requested',
      evidence: clean,
    };
  }

  // 4. "travel agency", "dental clinic", "cafe"
  if (/^(?:a\s+)?travel\s+agency$/i.test(clean) || /\b(?:travel\s+agency)\b/i.test(clean)) {
    return {
      field_key: 'business_type',
      value: 'travel_agency',
      state: 'requested',
      evidence: clean,
    };
  }
  if (/\b(?:dental\s+clinic|clinic|hospital)\b/i.test(clean)) {
    return {
      field_key: 'business_type',
      value: /\bdental\b/i.test(clean) ? 'dental_clinic' : 'clinic',
      state: 'requested',
      evidence: clean,
    };
  }
  if (/\b(?:cafe|coffee\s+shop|restaurant)\b/i.test(clean)) {
    return {
      field_key: 'business_type',
      value: 'cafe',
      state: 'requested',
      evidence: clean,
    };
  }

  // 5. "no payment integration" / "no online payment" / "don't include payment"
  if (/\b(?:no\s+(?:online\s+)?payment|without\s+(?:online\s+)?payment|don'?t\s+include\s+payment)\b/i.test(clean)) {
    return {
      field_key: 'payment_gateway',
      value: 'false',
      state: 'rejected',
      evidence: clean,
    };
  }

  // 6. "patient appointment booking" / "appointment scheduler" / "patients must book appointments online"
  const manglishPatient = /\b(?:appointment\s+(?:booking\s+)?(?:venam|chahiye|beku)|online\s+(?:aayi\s+)?book\s+cheyy|patients?-nu\s+(?:[a-z0-9_-]+\s+)*(?:book|appointment))\b/i.test(clean);
  if (/\b(?:(?:patient\s+)?appointment\s+booking|book\s+appointments?(?:\s+online)?|appointment\s+scheduler|online\s+booking|booking\s+(?:system|workflow|facility)|scheduler)\b/i.test(clean) || manglishPatient) {
    return {
      field_key: 'booking_workflow',
      // only patient / appointment wording is a clinic booking; a plain "online booking" is the generic yes
      value: manglishPatient || /\b(?:patients?|appointments?|scheduler|clinic|doctor)\b/i.test(clean) ? 'patient_appointment_booking' : 'true',
      state: 'requested',
      evidence: clean,
    };
  }

  return null;
}

/** Resolves all discrete requirements across single or multiline message bursts */
export function resolveAllShortInputs(
  text: string,
  context?: {
    lastFieldAsked?: string | null;
    service?: string | null;
    business?: string | null;
  }
): RequirementInput[] {
  const results: RequirementInput[] = [];
  // sentences keep their "?": a question is never a statement of scope
  const statements = text.split(/[\r\n]+|(?<=[.!?])\s+/).map((l) => l.trim()).filter((l) => l && !isQuestionText(l));

  for (const line of statements) {
    const res = resolveShortInput(line.replace(/[.!]+$/, ''), context);
    if (res && !results.some((r) => r.field_key === res.field_key)) {
      results.push(res);
    }
  }

  // Also check numbers with pages across whole text (e.g. "5 pages is enough")
  const pageMatch = statements.join(' ').match(/\b(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten)\s+pages?\b/i);
  if (pageMatch && !results.some((r) => r.field_key === 'page_count')) {
    const numberWordMap: Record<string, string> = {
      one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10',
    };
    const word = pageMatch[1].toLowerCase();
    const val = word in numberWordMap ? numberWordMap[word] : word;
    results.push({ field_key: 'page_count', value: val, state: 'requested', evidence: pageMatch[0] });
  }

  return results;
}


