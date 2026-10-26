/** Remove one verified WhatsApp customer's Business OS data without touching other customers. */
export async function eraseCustomerBusinessData(
  db: D1Database,
  waId: string,
  options: {
    cancelEvent: (eventId: string) => Promise<boolean>;
    listQuoteFiles: (quoteId: string, storedKey: string | null) => Promise<string[]>;
    deleteQuoteFile: (key: string) => Promise<void>;
    legacyLeadIds?: string[];
  },
): Promise<void> {
  const phone = waId.replace(/\D/g, '');
  if (!/^[1-9]\d{9,14}$/.test(phone)) throw new Error('Customer erasure requires a verified phone identity.');
  const customer = await db.prepare('SELECT id FROM customers WHERE wa_id = ? OR phone = ?')
    .bind(phone, phone).first<{ id: string }>();
  const customerId = customer?.id ?? ''; // Legacy-only and already-erased contacts still need suppression.

  const meetings = await db.prepare('SELECT google_event_id FROM meeting_reservations WHERE customer_id = ? AND google_event_id IS NOT NULL')
    .bind(customerId).all<{ google_event_id: string }>();
  for (const meeting of meetings.results) {
    if (!(await options.cancelEvent(meeting.google_event_id))) {
      throw new Error('Calendar event could not be cancelled; customer erasure must be retried.');
    }
  }

  const quotes = await db.prepare('SELECT id, pdf_r2_key FROM quotations WHERE customer_id = ?')
    .bind(customerId).all<{ id: string; pdf_r2_key: string | null }>();
  const fileKeys = new Set<string>();
  for (const quote of quotes.results) {
    for (const key of await options.listQuoteFiles(quote.id, quote.pdf_r2_key)) {
      if (!key.startsWith(`quotations/${quote.id}/`)) throw new Error('Unexpected quote file path; erasure stopped.');
      fileKeys.add(key);
    }
    if (quote.pdf_r2_key) {
      if (!quote.pdf_r2_key.startsWith(`quotations/${quote.id}/`)) throw new Error('Unexpected stored quote file path; erasure stopped.');
      fileKeys.add(quote.pdf_r2_key);
    }
  }

  // D1 batch is transactional: a failed statement rolls back the entire CRM erasure.
  // Delete audit payloads before their targets; snapshots may contain names, phone numbers,
  // requirements, and message excerpts even when actor_identity is not the customer.
  const projectIds = 'SELECT id FROM customer_projects WHERE customer_id = ?';
  const quoteIds = 'SELECT id FROM quotations WHERE customer_id = ?';
  const requirementIds = `SELECT id FROM project_requirements WHERE project_id IN (${projectIds})`;
  const leadIds = [...new Set(options.legacyLeadIds || [])].filter((id) => /^[A-Za-z0-9_-]{1,100}$/.test(id));
  const leadAudit = leadIds.length ? ` OR target_id IN (${leadIds.map(() => '?').join(',')})` : '';
  await db.batch([
    ...[...fileKeys].map((key) => db.prepare('INSERT OR IGNORE INTO erasure_file_queue (r2_key,phone_normalized) VALUES (?,?)').bind(key, phone)),
    db.prepare(`DELETE FROM audit_events WHERE actor_identity IN (?, ?) OR target_id = ?
      OR target_id IN (${projectIds}) OR target_id IN (${quoteIds}) OR target_id IN (${requirementIds})
      OR target_id IN (SELECT id FROM leads WHERE source = 'whatsapp' AND phone = ?)${leadAudit}`)
      .bind(waId, phone, customerId, customerId, customerId, customerId, `+${phone}`, ...leadIds),
    db.prepare(`INSERT INTO erased_quote_totals (id,status,subtotal,tax_amount,total_amount,currency,amount_unit,approved_at,sent_at,erased_at)
      SELECT lower(hex(randomblob(16))),status,subtotal,tax_amount,total_amount,currency,amount_unit,approved_at,sent_at,datetime('now')
      FROM quotations WHERE customer_id = ? AND status IN ('approved','pdf_ready','sent','accepted')`)
      .bind(customerId),
    db.prepare('DELETE FROM quotations WHERE customer_id = ?').bind(customerId),
    db.prepare('DELETE FROM meeting_reservations WHERE customer_id = ?').bind(customerId),
    db.prepare(`DELETE FROM project_requirements WHERE project_id IN (${projectIds})`).bind(customerId),
    db.prepare('DELETE FROM customer_projects WHERE customer_id = ?').bind(customerId),
    db.prepare('DELETE FROM customers WHERE id = ?').bind(customerId),
    db.prepare('DELETE FROM conversation_sessions WHERE wa_id = ?').bind(waId),
    // A minimal suppression record prevents a later import from re-enrolling the number.
    db.prepare(`INSERT INTO contact_consent (id,phone_normalized,consent_status,consent_source,consent_scope,consented_at,opted_out_at,evidence_ref)
      VALUES (?,?,'suppressed','erasure_request','all',NULL,datetime('now'),NULL)
      ON CONFLICT(phone_normalized) DO UPDATE SET consent_status='suppressed',consent_source='erasure_request',
        consent_scope='all',consented_at=NULL,opted_out_at=datetime('now'),evidence_ref=NULL,updated_at=datetime('now')`)
      .bind(`erasure_${phone}`, phone),
  ]);
  // The queue survives a storage failure. Supabase contact deletion happens only after
  // this function succeeds, so the next inbound retry can finish outstanding files.
  const pending = await db.prepare('SELECT r2_key FROM erasure_file_queue WHERE phone_normalized = ?')
    .bind(phone).all<{ r2_key: string }>();
  for (const item of pending.results) {
    await options.deleteQuoteFile(item.r2_key);
    await db.prepare('DELETE FROM erasure_file_queue WHERE r2_key = ? AND phone_normalized = ?').bind(item.r2_key, phone).run();
  }
}
