import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { eraseCustomerBusinessData } from '../lib/privacy-erasure';

test('customer erasure removes every project and personal snapshot, retains other customers, and retries failures', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: 'export default { fetch() { return new Response("ok"); } }',
    compatibilityDate: '2026-09-25', d1Databases: ['DB'],
  }));
  try {
    const db = await mf.getD1Database('DB') as D1Database;
    for (const file of (await readdir('migrations')).filter((f) => f.endsWith('.sql')).sort()) {
      const sql = (await readFile(`migrations/${file}`, 'utf8')).replace(/--[^\n]*/g, '').replace(/\r?\n/g, ' ');
      await db.exec(sql);
    }
    await db.exec(`
      INSERT INTO customers (id,wa_id,phone,display_name) VALUES
        ('C1','919111111111','919111111111','Erase Me'),('C2','919222222222','919222222222','Keep Me');
      INSERT INTO customer_projects (id,customer_id,service_key,title) VALUES
        ('P1','C1','website','Private Project One'),('P2','C1','app','Private Project Two'),('P3','C2','website','Independent Project');
      INSERT INTO project_requirements (id,project_id,field_key,field_value) VALUES
        ('R1','P1','business','Private Bakery'),('R2','P2','feature','Private Orders'),('R3','P3','business','Keep Shop');
      INSERT INTO quotations (id,project_id,customer_id,status,subtotal,tax_amount,total_amount,expires_at,scope_snapshot) VALUES
        ('Q1','P1','C1','sent',100,10,110,'2099-01-01','{"customer":"Erase Me"}'),
        ('Q2','P2','C1','draft',50,0,50,'2099-01-01','{"customer":"Erase Me"}'),
        ('Q3','P3','C2','draft',30,0,30,'2099-01-01','{"customer":"Keep Me"}');
      UPDATE quotations SET pdf_r2_key='quotations/Q1/sent.pdf' WHERE id='Q1';
      INSERT INTO meeting_reservations (id,project_id,customer_id,assigned_team_member,start_at,end_at,google_event_id)
        VALUES ('M1','P1','C1','Team','2099-01-01','2099-01-01','event-private');
      INSERT INTO audit_events (actor_identity,action_type,target_id,after_state) VALUES
        ('919111111111','requirement_update','R1','Private Bakery'),
        ('team','quote_dispatched','Q1','Erase Me'),
        ('admin','lead_deleted','legacy-lead','legacy lead reference'),
        ('team','independent','P3','Keep Shop');
      INSERT INTO contact_consent (id,phone_normalized,consent_status,consent_source,consented_at,evidence_ref)
        VALUES ('consent1','919111111111','consented','form','2026-01-01','private evidence');
    `.replace(/\r?\n/g, ' '));

    const cancelled: string[] = [], deleted: string[] = [];
    const deps = {
      cancelEvent: async (id: string) => { cancelled.push(id); return true; },
      listQuoteFiles: async (_id: string, key: string | null) => key ? [key] : [],
      deleteQuoteFile: async (key: string) => { deleted.push(key); },
      legacyLeadIds: ['legacy-lead'],
    };

    await assert.rejects(eraseCustomerBusinessData(db, '919111111111', {
      ...deps, cancelEvent: async () => false,
    }), /Calendar event/);
    assert.ok(await db.prepare("SELECT id FROM customers WHERE id='C1'").first());
    await assert.rejects(eraseCustomerBusinessData(db, '919111111111', {
      ...deps, listQuoteFiles: async () => { throw new Error('simulated private storage listing failure'); },
    }), /simulated private storage listing failure/);
    assert.ok(await db.prepare("SELECT id FROM quotations WHERE id='Q1'").first(), 'listing failure keeps the database record for retry');

    await db.exec("CREATE TRIGGER block_erasure BEFORE DELETE ON quotations WHEN OLD.customer_id = 'C1' BEGIN SELECT RAISE(ABORT, 'simulated database failure'); END;");
    await assert.rejects(eraseCustomerBusinessData(db, '919111111111', deps), /simulated database failure/);
    assert.equal((await db.prepare("SELECT count(*) AS n FROM customers WHERE id='C1'").first<{ n: number }>())?.n, 1);
    assert.equal((await db.prepare("SELECT count(*) AS n FROM audit_events WHERE target_id='R1'").first<{ n: number }>())?.n, 1, 'batch rolls back audit deletion');
    assert.equal((await db.prepare('SELECT count(*) AS n FROM erased_quote_totals').first<{ n: number }>())?.n, 0, 'batch rolls back retained totals');
    assert.equal(deleted.length, 0, 'D1 failure cannot remove an issued PDF');
    await db.exec('DROP TRIGGER block_erasure;');

    await assert.rejects(eraseCustomerBusinessData(db, '919111111111', {
      ...deps, deleteQuoteFile: async () => { throw new Error('simulated private storage deletion failure'); },
    }), /simulated private storage deletion failure/);
    assert.equal((await db.prepare("SELECT count(*) AS n FROM erasure_file_queue WHERE phone_normalized='919111111111'").first<{ n: number }>())?.n, 1, 'failed deletion is queued');
    await eraseCustomerBusinessData(db, '919111111111', deps);
    await eraseCustomerBusinessData(db, '919111111111', deps); // idempotent retry
    for (const table of ['customers', 'customer_projects', 'project_requirements', 'quotations', 'meeting_reservations']) {
      const column = table === 'customers' ? 'id' : table === 'customer_projects' ? 'customer_id' : table === 'project_requirements' ? 'project_id' : 'customer_id';
      const value = table === 'customers' ? 'C1' : table === 'project_requirements' ? 'P1' : 'C1';
      assert.equal((await db.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${column} = ?`).bind(value).first<{ n: number }>())?.n, 0, table);
    }
    assert.equal((await db.prepare("SELECT count(*) AS n FROM project_requirements WHERE project_id='P2'").first<{ n: number }>())?.n, 0);
    assert.equal((await db.prepare("SELECT count(*) AS n FROM audit_events WHERE target_id IN ('R1','Q1','legacy-lead')").first<{ n: number }>())?.n, 0);
    assert.equal((await db.prepare("SELECT count(*) AS n FROM erased_quote_totals").first<{ n: number }>())?.n, 1, 'issued financial totals retained without identity');
    assert.equal((await db.prepare("SELECT count(*) AS n FROM customers WHERE id='C2'").first<{ n: number }>())?.n, 1);
    assert.equal((await db.prepare("SELECT count(*) AS n FROM quotations WHERE id='Q3'").first<{ n: number }>())?.n, 1);
    const consent = await db.prepare("SELECT consent_status,consented_at,evidence_ref FROM contact_consent WHERE phone_normalized='919111111111'")
      .first<{ consent_status: string; consented_at: string | null; evidence_ref: string | null }>();
    assert.deepEqual(consent && [consent.consent_status, consent.consented_at, consent.evidence_ref], ['suppressed', null, null]);
    assert.ok(cancelled.includes('event-private'));
    assert.ok(deleted.includes('quotations/Q1/sent.pdf'));
    assert.equal((await db.prepare("SELECT count(*) AS n FROM erasure_file_queue WHERE phone_normalized='919111111111'").first<{ n: number }>())?.n, 0);
  } finally { await mf.dispose(); }
});
