/** Staff for the bot tests, seeded the way production has them (migration 0026): Admin → Team members who are active and
 *  VERIFIED. The roster is D1 only, so tests leave OWNER_WHATSAPP / TEAM_WHATSAPP empty; those env values grant nothing. */
export interface Person { phone: string; name?: string; code?: string; verified?: boolean; active?: boolean }

export async function seedStaff(db: D1Database, people: Person[]) {
  for (const p of people) {
    const n = (await db.prepare('SELECT count(*) AS c FROM team_members').first<{ c: number }>())!.c;
    await db.prepare("INSERT INTO team_members (id, slug, name, role, id_code, bio, whatsapp, is_active, whatsapp_verified_at) VALUES (?, ?, ?, 'Team', ?, 'Bio', ?, ?, ?)")
      .bind(`tm-${p.phone}`, `staff-${p.phone}`, p.name ?? `Staff ${p.phone.slice(-4)}`, p.code ?? `LF-${String(101 + n).padStart(3, '0')}`, p.phone,
        p.active === false ? 0 : 1, p.verified === false ? null : '2026-10-01T00:00:00.000Z').run();
  }
}

/** For fixtures that insert Admin → Team rows by hand (their own names and roles): marks every ACTIVE member verified. */
export const verifyAll = (db: D1Database) => db.prepare("UPDATE team_members SET whatsapp_verified_at = '2026-10-01T00:00:00.000Z' WHERE whatsapp_verified_at IS NULL AND COALESCE(is_active, 1) = 1").run();
