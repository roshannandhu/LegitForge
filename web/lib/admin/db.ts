import 'server-only';
import { getEnv } from '@/lib/cf';
import type { D1Result } from '@cloudflare/workers-types';
import type { WorkCategory } from '@/lib/pages';
import type { Company } from '@/lib/site';

/** D1 queries for the admin (PLAN §7.8). Callers check requireAdmin() first. */

export async function adminDb(): Promise<D1Database> {
  const db = (await getEnv())?.DB;
  if (!db) throw new Error('No D1 binding: run `npm run db:migrate:local` and use `npm run dev` or `npm run preview`.');
  return db;
}

export const CATEGORIES: WorkCategory[] = ['static', 'dynamic', 'whatsapp', 'n8n'];
export const STAMPS = ['live', 'in-use', 'none'] as const;
export const LEAD_STATUSES = ['new', 'contacted', 'quoted', 'won', 'lost'] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

/* ------------------------------------------------------------------ projects */
export interface ProjectRow {
  id: string; slug: string; title: string; client_type: string; category: WorkCategory; summary: string;
  challenge: string | null; result_value: string | null; result_label: string | null; stack: string;
  live_url: string | null; status_stamp: (typeof STAMPS)[number]; tags: string; built: string; results: string;
  team: string; is_featured: number; is_published: number; sort_order: number; launched_on: string | null;
  updated_at: string; image_count?: number; proof_before: string | null; proof_after: string | null;
}
export interface ImageRow {
  id: string; project_id: string; r2_key: string; alt: string; kind: 'cover' | 'gallery' | 'before' | 'after';
  width: number | null; height: number | null; dominant_color: string | null; sort_order: number;
}
export type ProjectInput = Omit<ProjectRow, 'id' | 'is_published' | 'sort_order' | 'updated_at' | 'image_count'>;

export async function listProjects() {
  const db = await adminDb();
  return (await db.prepare(
    `SELECT p.*, (SELECT COUNT(*) FROM project_images i WHERE i.project_id = p.id) AS image_count
       FROM projects p ORDER BY p.sort_order, p.created_at`,
  ).all<ProjectRow>()).results;
}

export async function getProjectRow(id: string) {
  return (await adminDb()).prepare('SELECT * FROM projects WHERE id = ?').bind(id).first<ProjectRow>();
}

export async function slugTaken(slug: string, exceptId?: string) {
  const row = await (await adminDb()).prepare('SELECT id FROM projects WHERE slug = ? AND id != ?').bind(slug, exceptId ?? '').first();
  return !!row;
}

export async function createProject(title: string, slug: string) {
  const db = await adminDb();
  const id = crypto.randomUUID();
  const last = await db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM projects').first<{ m: number }>();
  await db.prepare(
    `INSERT INTO projects (id, slug, title, client_type, category, summary, sort_order) VALUES (?, ?, ?, '', 'static', '', ?)`,
  ).bind(id, slug, title, (last?.m ?? -1) + 1).run();
  return id;
}

export async function updateProject(id: string, v: ProjectInput) {
  await (await adminDb()).prepare(
    `UPDATE projects SET slug = ?, title = ?, client_type = ?, category = ?, summary = ?, challenge = ?,
       result_value = ?, result_label = ?, stack = ?, live_url = ?, status_stamp = ?, tags = ?, built = ?,
       results = ?, team = ?, is_featured = ?, launched_on = ?, proof_before = ?, proof_after = ?, updated_at = datetime('now') WHERE id = ?`,
  ).bind(v.slug, v.title, v.client_type, v.category, v.summary, v.challenge, v.result_value, v.result_label, v.stack,
    v.live_url, v.status_stamp, v.tags, v.built, v.results, v.team, v.is_featured, v.launched_on, v.proof_before, v.proof_after, id).run();
}

export async function setFeatured(id: string, featured: boolean) {
  await (await adminDb()).prepare(`UPDATE projects SET is_featured = ?, updated_at = datetime('now') WHERE id = ?`).bind(featured ? 1 : 0, id).run();
}

export async function setPublished(id: string, published: boolean) {
  await (await adminDb()).prepare(`UPDATE projects SET is_published = ?, updated_at = datetime('now') WHERE id = ?`).bind(published ? 1 : 0, id).run();
}

/** Swap with the neighbour, then renumber 0..n so the order never drifts. */
export async function moveProject(id: string, dir: -1 | 1) {
  const db = await adminDb();
  const ids = (await db.prepare('SELECT id FROM projects ORDER BY sort_order, created_at').all<{ id: string }>()).results.map((r) => r.id);
  const i = ids.indexOf(id), j = i + dir;
  if (i < 0 || j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  await db.batch(ids.map((pid, n) => db.prepare('UPDATE projects SET sort_order = ? WHERE id = ?').bind(n, pid)));
}

/** Also clears what points at the project (a favourite build, member credits): D1 enforces
 *  foreign keys, so leaving them made the delete fail. Returns the R2 keys to delete. */
export async function deleteProject(id: string) {
  const db = await adminDb();
  const keys = (await db.prepare('SELECT DISTINCT r2_key FROM project_images WHERE project_id = ?').bind(id).all<{ r2_key: string }>()).results;
  await db.batch([
    db.prepare('UPDATE team_members SET favorite_project_id = NULL WHERE favorite_project_id = ?').bind(id),
    db.prepare('DELETE FROM member_projects WHERE project_id = ?').bind(id),
    db.prepare('DELETE FROM project_images WHERE project_id = ?').bind(id),
    db.prepare('DELETE FROM projects WHERE id = ?').bind(id),
  ]);
  return keys.map((k) => k.r2_key);
}

/* ------------------------------------------------------------------ images */
export async function listImages(projectId: string) {
  return (await (await adminDb()).prepare('SELECT * FROM project_images WHERE project_id = ? ORDER BY kind = \'cover\' DESC, sort_order')
    .bind(projectId).all<ImageRow>()).results;
}

export async function insertImage(v: Omit<ImageRow, 'id' | 'sort_order'>) {
  const db = await adminDb();
  const id = crypto.randomUUID();
  const last = await db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m, COUNT(*) AS n FROM project_images WHERE project_id = ?')
    .bind(v.project_id).first<{ m: number; n: number }>();
  const kind = last?.n ? v.kind : 'cover';                      // the first image is the cover
  await db.batch([
    // one cover per project: a new cover moves the old one to the gallery
    ...(kind === 'cover' ? [db.prepare(`UPDATE project_images SET kind = 'gallery' WHERE project_id = ? AND kind = 'cover'`).bind(v.project_id)] : []),
    db.prepare(
      `INSERT INTO project_images (id, project_id, r2_key, alt, kind, width, height, dominant_color, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, v.project_id, v.r2_key, v.alt, kind, v.width, v.height, v.dominant_color, (last?.m ?? -1) + 1),
  ]);
  return id;
}

export async function setCover(projectId: string, imageId: string) {
  const db = await adminDb();
  await db.batch([
    db.prepare(`UPDATE project_images SET kind = 'gallery' WHERE project_id = ? AND kind = 'cover'`).bind(projectId),
    db.prepare(`UPDATE project_images SET kind = 'cover' WHERE project_id = ? AND id = ?`).bind(projectId, imageId),
  ]);
}

/** Returns the R2 key to delete, or null while another row still shows the same file (keys are
 *  content hashes, so uploading one image twice shares it). A deleted cover hands over to the
 *  next image, so the project never loses its cover. */
export async function deleteImage(projectId: string, imageId: string) {
  const db = await adminDb();
  const row = await db.prepare('SELECT r2_key, kind FROM project_images WHERE id = ? AND project_id = ?').bind(imageId, projectId).first<{ r2_key: string; kind: string }>();
  if (!row) return null;
  await db.prepare('DELETE FROM project_images WHERE id = ? AND project_id = ?').bind(imageId, projectId).run();
  if (row.kind === 'cover') {
    await db.prepare(
      `UPDATE project_images SET kind = 'cover' WHERE id = (SELECT id FROM project_images WHERE project_id = ? ORDER BY kind = 'gallery' DESC, sort_order LIMIT 1)`,
    ).bind(projectId).run();
  }
  const shared = await db.prepare('SELECT 1 FROM project_images WHERE r2_key = ?').bind(row.r2_key).first();
  return shared ? null : row.r2_key;
}

/* ------------------------------------------------------------------ leads */
export interface LeadRow {
  id: string; source: string; name: string | null; phone: string | null; service: string | null; budget: string | null;
  message: string | null; whatsapp_consent: number; status: LeadStatus; created_at: string;
  /** Set by the WhatsApp bot (bot/worker.ts): the language the client chose, the one-page brief
   *  once theirs is complete, and the files they sent (JSON list of R2 keys). */
  language: string | null;
  brief?: string | null;
  files?: string | null;
  /** Migration 0013: when the bot alerted the team about a form lead, and the first human reply. */
  wa_alerted_at?: string | null;
  first_reply_at?: string | null;
  /** Migration 0015: hot / warm / cold (the bot), and the page that brought it. */
  score?: 'hot' | 'warm' | 'cold' | null;
  page?: string | null;
}

export async function listLeads(status?: LeadStatus) {
  const db = await adminDb();
  const q = status
    ? db.prepare('SELECT * FROM leads WHERE status = ? ORDER BY created_at DESC').bind(status)
    : db.prepare('SELECT * FROM leads ORDER BY created_at DESC');
  return (await q.all<LeadRow>()).results;
}

export async function deleteLead(id: string) {
  await (await adminDb()).prepare('DELETE FROM leads WHERE id = ?').bind(id).run();
}

export async function setLeadStatus(id: string, status: LeadStatus) {
  await (await adminDb()).prepare('UPDATE leads SET status = ? WHERE id = ?').bind(status, id).run();
}

/* ------------------------------------------------------------------ testimonials */
export interface TestimonialRow {
  id: string; person_name: string; person_role: string | null; company: string | null; quote: string;
  permission_confirmed: number; is_published: number; created_at: string;
}

export async function listTestimonials() {
  return (await (await adminDb()).prepare('SELECT * FROM testimonials ORDER BY created_at DESC').all<TestimonialRow>()).results;
}

export async function saveTestimonial(v: { id?: string; person_name: string; person_role: string | null; company: string | null; quote: string; permission_confirmed: boolean }) {
  const db = await adminDb();
  if (v.id) {
    // withdrawing permission also unpublishes
    await db.prepare(
      `UPDATE testimonials SET person_name = ?, person_role = ?, company = ?, quote = ?, permission_confirmed = ?,
         is_published = CASE WHEN ? = 1 THEN is_published ELSE 0 END WHERE id = ?`,
    ).bind(v.person_name, v.person_role, v.company, v.quote, v.permission_confirmed ? 1 : 0, v.permission_confirmed ? 1 : 0, v.id).run();
    return v.id;
  }
  const id = crypto.randomUUID();
  await db.prepare('INSERT INTO testimonials (id, person_name, person_role, company, quote, permission_confirmed) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, v.person_name, v.person_role, v.company, v.quote, v.permission_confirmed ? 1 : 0).run();
  return id;
}

/** Publishing needs the client's written permission (§7.8): refused otherwise. */
export async function setTestimonialPublished(id: string, published: boolean) {
  const db = await adminDb();
  if (published) {
    const row = await db.prepare('SELECT permission_confirmed FROM testimonials WHERE id = ?').bind(id).first<{ permission_confirmed: number }>();
    if (!row?.permission_confirmed) return false;
  }
  await db.prepare('UPDATE testimonials SET is_published = ? WHERE id = ?').bind(published ? 1 : 0, id).run();
  return true;
}

export async function deleteTestimonial(id: string) {
  const db = await adminDb();
  await db.batch([
    db.prepare('UPDATE projects SET testimonial_id = NULL WHERE testimonial_id = ?').bind(id),   // foreign key
    db.prepare('DELETE FROM testimonials WHERE id = ?').bind(id),
  ]);
}

/* ------------------------------------------------------------------ overview */
export async function overview() {
  const db = await adminDb();
  const [leads, projects, testimonials] = await db.batch<{ a: number; b: number }>([
    db.prepare(`SELECT COUNT(*) AS a, SUM(status = 'new') AS b FROM leads`),
    db.prepare('SELECT COUNT(*) AS a, SUM(is_published) AS b FROM projects'),
    db.prepare('SELECT COUNT(*) AS a, SUM(is_published) AS b FROM testimonials'),
  ]);
  const one = (r: D1Result<{ a: number; b: number }>) => ({ total: r.results[0]?.a ?? 0, sub: r.results[0]?.b ?? 0 });
  return { leads: one(leads), projects: one(projects), testimonials: one(testimonials) };
}

/* ------------------------------------------------------------------ team */
export interface MemberRow {
  id: string; slug: string; name: string; role: string; id_code: string; bio: string; skills: string; tools: string;
  photo_key: string | null; card_version: number; linkedin_url: string | null; github_url: string | null;
  website_url: string | null; favorite_project_id: string | null; is_published: number; sort_order: number; initials: string | null;
  building: string | null; whatsapp: string | null; is_active?: number;
  /** WhatsApp ownership (migration 0026): set once the person sent the code from that phone. */
  /** Website Admin sign-in (migration 0027): the Google account; `google_sub` is bound by the first sign-in. */
  google_email?: string | null; google_sub?: string | null; google_linked_at?: string | null;
}

export async function listMembers() {
  return (await (await adminDb()).prepare('SELECT * FROM team_members ORDER BY sort_order, slug').all<MemberRow>()).results;
}

export async function getMember(id: string) {
  return (await adminDb()).prepare('SELECT * FROM team_members WHERE id = ?').bind(id).first<MemberRow>();
}

/** First run: copy the people in lib/content.ts + lib/pages.ts into the table, once. */
export async function importMembers(people: { slug: string; idCode: string; name: string; role: string; initials: string;
  skills: string[]; bio: string; tools: string[]; links: { label: string; href: string }[] }[]) {
  const db = await adminDb();
  const link = (p: (typeof people)[number], label: string) => p.links.find((l) => l.label === label)?.href ?? null;
  await db.batch(people.map((p, i) => db.prepare(
    `INSERT OR IGNORE INTO team_members (id, slug, name, role, id_code, bio, skills, tools, linkedin_url, github_url, website_url, initials, sort_order)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(crypto.randomUUID(), p.slug, p.name, p.role, p.idCode, p.bio, JSON.stringify(p.skills), JSON.stringify(p.tools),
    link(p, 'LinkedIn'), link(p, 'GitHub'), link(p, 'Website'), p.initials, i)));
}

export type MemberInput = Pick<MemberRow, 'slug' | 'name' | 'role' | 'id_code' | 'bio' | 'skills' | 'tools' |
  'linkedin_url' | 'github_url' | 'website_url' | 'favorite_project_id' | 'initials' | 'building'> & { whatsapp?: string | null };

export async function updateMember(id: string, v: MemberInput) {
  await saveMemberRow(await adminDb(), id, v);
}

/** Saves a member's details. The WhatsApp number saved here IS the person's staff identity on WhatsApp (lib/staff-verification.ts): a new number
 *  takes effect at once and the old one stops being staff. */
export async function saveMemberRow(db: D1Database, id: string, v: MemberInput) {
  await db.prepare(
    `UPDATE team_members SET slug = ?, name = ?, role = ?, id_code = ?, bio = ?, skills = ?, tools = ?, linkedin_url = ?,
       github_url = ?, website_url = ?, favorite_project_id = ?, initials = ?, building = ?, whatsapp = ? WHERE id = ?`,
  ).bind(v.slug, v.name, v.role, v.id_code, v.bio, v.skills, v.tools, v.linkedin_url, v.github_url, v.website_url,
    v.favorite_project_id, v.initials, v.building, v.whatsapp ?? null, id).run();
}

export async function memberConflict(id: string, slug: string, idCode: string) {
  return (await adminDb()).prepare('SELECT slug, id_code FROM team_members WHERE id != ? AND (slug = ? OR id_code = ?)')
    .bind(id, slug, idCode).first<{ slug: string; id_code: string }>();
}

export async function memberPhoneTaken(whatsapp: string, exceptId?: string) {
  const row = await (await adminDb()).prepare('SELECT id, name FROM team_members WHERE whatsapp = ? AND id != ?')
    .bind(whatsapp, exceptId ?? '').first<{ id: string; name: string }>();
  return row ?? null;
}

export async function setMemberPublished(id: string, published: boolean) {
  await (await adminDb()).prepare('UPDATE team_members SET is_published = ? WHERE id = ?').bind(published ? 1 : 0, id).run();
}

export async function setMemberActive(id: string, active: boolean) {
  const db = await adminDb();
  await setMemberActiveRow(db, id, active).catch(async () => {
    try {
      await db.exec('ALTER TABLE team_members ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1;');
    } catch {}
    await setMemberActiveRow(db, id, active);
  });
}

/** Deactivating ends access and clears the bound Google account in one write. The number and the Google email stay, so reactivating only
 *  switches the row back on: the person signs in with Google again (the first sign-in binds the account anew), and WhatsApp staff access
 *  follows the Team row (active + number) at once. Nothing from before the deactivation comes back for the website. */
export async function setMemberActiveRow(db: D1Database, id: string, active: boolean) {
  await db.batch([db.prepare(active ? 'UPDATE team_members SET is_active = 1 WHERE id = ?'
    : 'UPDATE team_members SET is_active = 0, google_sub = NULL, google_linked_at = NULL WHERE id = ?').bind(id)]);
}

/** "Regenerate ID card": a new card_version changes the photo URL, so every card redraws. */
export async function bumpCard(id: string) {
  await (await adminDb()).prepare('UPDATE team_members SET card_version = card_version + 1 WHERE id = ?').bind(id).run();
}

/** Returns the old key, to delete from R2. */
export async function setMemberPhoto(id: string, key: string | null) {
  const db = await adminDb();
  const old = await db.prepare('SELECT photo_key FROM team_members WHERE id = ?').bind(id).first<{ photo_key: string | null }>();
  await db.prepare('UPDATE team_members SET photo_key = ?, card_version = card_version + 1 WHERE id = ?').bind(key, id).run();
  return old?.photo_key ?? null;
}

/** "Add person": hidden until their profile is filled in; gets the next free LF-00N code. */
export async function createMember(name: string, role: string, slug: string, whatsapp: string) {
  const db = await adminDb();
  const codes = (await db.prepare('SELECT id_code FROM team_members').all<{ id_code: string }>()).results
    .map((r) => Number(r.id_code.replace(/\D/g, '')) || 0);
  const next = Math.max(0, ...codes) + 1;
  const last = await db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM team_members').first<{ m: number }>();
  const id = crypto.randomUUID();
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');
  await db.prepare(
    `INSERT INTO team_members (id, slug, name, role, id_code, bio, initials, whatsapp, is_published, sort_order) VALUES (?, ?, ?, ?, ?, '', ?, ?, 0, ?)`,
  ).bind(id, slug, name, role, `LF-${String(next).padStart(3, '0')}`, initials, whatsapp, (last?.m ?? -1) + 1).run();
  return id;
}

export async function memberSlugTaken(slug: string) {
  return !!(await (await adminDb()).prepare('SELECT 1 FROM team_members WHERE slug = ?').bind(slug).first());
}

export async function moveMember(id: string, dir: -1 | 1) {
  const db = await adminDb();
  const ids = (await db.prepare('SELECT id FROM team_members ORDER BY sort_order, slug').all<{ id: string }>()).results.map((r) => r.id);
  const i = ids.indexOf(id), j = i + dir;
  if (i < 0 || j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  await db.batch(ids.map((mid, n) => db.prepare('UPDATE team_members SET sort_order = ? WHERE id = ?').bind(n, mid)));
}

/** Returns the photo key, to delete from R2. Their project credits go with them (ON DELETE CASCADE). */
export async function deleteMember(id: string) {
  return removeMember(await adminDb(), id);
}

/** The member goes with what their number held in the bot: the team_permissions role and the bot_team alert seat. */
export async function removeMember(db: D1Database, id: string) {
  const row = await db.prepare('SELECT photo_key, whatsapp FROM team_members WHERE id = ?').bind(id).first<{ photo_key: string | null; whatsapp: string | null }>();
  const phone = (row?.whatsapp ?? '').replace(/\D/g, '');
  await db.batch([
    db.prepare('DELETE FROM member_projects WHERE member_id = ?').bind(id),
    ...(phone ? [
      db.prepare("DELETE FROM team_permissions WHERE REPLACE(whatsapp, '+', '') = ?").bind(phone),
      db.prepare("DELETE FROM bot_team WHERE REPLACE(whatsapp, '+', '') = ?").bind(phone),
    ] : []),
    db.prepare('DELETE FROM team_members WHERE id = ?').bind(id),
  ]);
  return row?.photo_key ?? null;
}

/** A new number takes over the old number's team_permissions role; the old number keeps nothing (a number that already has a role keeps it). */
export async function moveMemberPermission(db: D1Database, from: string, to: string) {
  await db.batch([
    db.prepare("UPDATE OR IGNORE team_permissions SET whatsapp = ? WHERE REPLACE(whatsapp, '+', '') = ?").bind(to, from),
    db.prepare("DELETE FROM team_permissions WHERE REPLACE(whatsapp, '+', '') = ?").bind(from),
  ]);
}

export async function projectTitles() {
  return (await (await adminDb()).prepare('SELECT id, title, is_published FROM projects ORDER BY sort_order').all<{ id: string; title: string; is_published: number }>()).results;
}

/** Projects credit people by slug (projects.team JSON): follow a renamed slug, drop a removed person. */
export async function renameCredits(from: string, to: string | null) {
  const db = await adminDb();
  const rows = (await db.prepare('SELECT id, team FROM projects WHERE team LIKE ?').bind(`%"${from}"%`).all<{ id: string; team: string }>()).results;
  const updates = rows.flatMap((r) => {
    let team: { slug: string; role: string }[];
    try { team = JSON.parse(r.team); } catch { return []; }
    if (!team.some((t) => t.slug === from)) return [];
    const next = to ? team.map((t) => (t.slug === from ? { ...t, slug: to } : t)) : team.filter((t) => t.slug !== from);
    return [db.prepare('UPDATE projects SET team = ? WHERE id = ?').bind(JSON.stringify(next), r.id)];
  });
  if (updates.length) await db.batch(updates);
}

/* ------------------------------------------------------------------ access */
/** Legacy (migration 0006): these rows no longer grant sign-in; the Access page lists them for deletion only. */
export interface AdminEmailRow { email: string; added_by: string; added_at: string }

export async function listAdminEmails() {
  const db = await adminDb();
  return (await db.prepare('SELECT email, added_by, added_at FROM admin_emails ORDER BY added_at, email').all<AdminEmailRow>()).results;
}

export async function removeAdminEmail(email: string) {
  const db = await adminDb();
  await db.prepare('DELETE FROM admin_emails WHERE email = ?').bind(email).run();
}

export interface SignInRow { email: string; at: string }

/** The sign-in log (one row per Google sign-in, kept 90 days), newest first. */
export async function listSignIns(limit = 20) {
  const db = await adminDb();
  return (await db.prepare('SELECT email, at FROM admin_sign_ins ORDER BY at DESC LIMIT ?').bind(limit).all<SignInRow>()).results;
}

/** Refuse every session issued until now (lib/admin/session.ts authorizedSession). */
export async function signOutEverywhere() {
  const db = await adminDb();
  await db.prepare('UPDATE admin_security SET sessions_after = ? WHERE id = 1').bind(Date.now()).run();
}

/* ------------------------------------------------------------------ company */
/** The one company row (Admin → Company); the caller checked the details (lib/company.ts). */
export async function saveCompany(c: Company) {
  await (await adminDb()).prepare(
    `INSERT INTO company (id, data, updated_at) VALUES (1, ?, datetime('now'))
       ON CONFLICT (id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
  ).bind(JSON.stringify(c)).run();
}

/* ------------------------------------------------------------------ GitHub App (private repos) */
export interface GithubAppRow { app_id: number; slug: string; owner: string; key_enc: string; connected_by: string; connected_at: string }

export async function getGithubApp() {
  return (await adminDb()).prepare('SELECT app_id, slug, owner, key_enc, connected_by, connected_at FROM github_app WHERE id = 1').first<GithubAppRow>();
}

export async function saveGithubApp(r: Omit<GithubAppRow, 'connected_at'>) {
  await (await adminDb()).prepare(
    `INSERT INTO github_app (id, app_id, slug, owner, key_enc, connected_by, connected_at) VALUES (1, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT (id) DO UPDATE SET app_id = excluded.app_id, slug = excluded.slug, owner = excluded.owner,
         key_enc = excluded.key_enc, connected_by = excluded.connected_by, connected_at = excluded.connected_at`,
  ).bind(r.app_id, r.slug, r.owner, r.key_enc, r.connected_by).run();
}

/* ------------------------------------------------------------------ service packages & sessions (V2) */
export interface ServicePackageRow {
  id: string; service_key: string; name: string; tier: string; description: string;
  min_price: number; max_price: number; currency: string; is_published: number;
  approval_status: string; approved_by: string; version: number; updated_at: string;
}

export async function listServicePackagesAdmin() {
  const db = await adminDb();
  return (await db.prepare('SELECT * FROM service_packages ORDER BY min_price ASC').all<ServicePackageRow>().catch(() => ({ results: [] }))).results;
}

export interface ConversationSessionRow {
  wa_id: string; role: string; current_lang: string; current_goal: string | null;
  active_project_id: string | null; last_intent: string | null; updated_at: string;
}

export async function listConversationSessionsAdmin(limit = 20) {
  const db = await adminDb();
  return (await db.prepare('SELECT wa_id, role, current_lang, current_goal, active_project_id, last_intent, updated_at FROM conversation_sessions ORDER BY updated_at DESC LIMIT ?').bind(limit).all<ConversationSessionRow>().catch(() => ({ results: [] }))).results;
}

