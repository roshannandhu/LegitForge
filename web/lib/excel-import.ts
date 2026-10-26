/**
 * LegitForge AI Business OS — Phase 9: Excel Contact Intelligence & Quarantine
 * 
 * Contact import safeguards (deployment compliance requires an operational review):
 *   1. Safe parsing of .xlsx / .csv spreadsheet buffers without macro execution.
 *   2. Formula injection defense: strips dangerous spreadsheet characters (=, +, -, @, |, %).
 *   3. Phone number normalization to E.164 with deduplication.
 *   4. Mandatory Quarantine: All imported contacts default to `consent_status: 'missing'`.
 *      Marketing campaigns cannot contact quarantined contacts without verified opt-in.
 */

import * as XLSX from 'xlsx';
import { getOrCreateCustomer } from './crm';

const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
const MAX_IMPORT_ROWS = 10_000;

export interface RawImportRow {
  name?: string;
  phone?: string | number;
  email?: string;
  company?: string;
  notes?: string;
  tags?: string;
}

export interface SanitizedContact {
  phoneNormalized: string;
  name: string;
  company: string | null;
  email: string | null;
  notes: string | null;
  consentStatus: 'consented' | 'missing' | 'opted_out' | 'suppressed';
  consentSource: string;
}

export interface ImportResult {
  totalRows: number;
  validContacts: number;
  quarantinedCount: number;
  duplicateCount: number;
  invalidPhoneCount: number;
  contacts: SanitizedContact[];
}

/**
 * Sanitizes cell text against spreadsheet formula / CSV injection
 */
export function sanitizeCellText(val: unknown): string {
  if (val === null || val === undefined) return '';
  let s = String(val).trim();
  // Strip dangerous formula trigger characters at start of string
  while (/^[=+\-@|%\t\r]/.test(s)) {
    s = s.slice(1).trim();
  }
  return s;
}

/**
 * Normalizes phone numbers to standard digits format (E.164)
 */
export function normalizePhone(raw: unknown): string | null {
  if (!raw || (typeof raw === 'number' && !Number.isSafeInteger(raw))) return null;
  if (!/^[+\d\s().-]+$/.test(String(raw))) return null;
  const cleaned = String(raw).replace(/\D/g, '');

  if (!cleaned) return null;

  // 10-digit Indian mobile number without country code
  if (cleaned.length === 10 && /^[6-9]/.test(cleaned)) {
    return `91${cleaned}`;
  }

  // 11-digit Indian number starting with 0
  if (cleaned.length === 11 && cleaned.startsWith('0') && /^[6-9]/.test(cleaned.slice(1))) {
    return `91${cleaned.slice(1)}`;
  }

  // 12-digit Indian number with 91
  if (cleaned.length === 12 && cleaned.startsWith('91')) {
    return cleaned;
  }

  // General international numbers (between 10 and 15 digits)
  if (/^[1-9]\d{9,14}$/.test(cleaned)) {
    return cleaned;
  }

  return null;
}

/**
 * Parses and quarantines spreadsheet contact data from a buffer (.xlsx or .csv)
 */
export function parseSpreadsheetContacts(
  buffer: ArrayBuffer | Uint8Array,
  options: {
    /** Retained for callers; imports always enter quarantine regardless of this value. */
    defaultConsent?: 'missing' | 'consented';
    sourceEvidence?: string;
  } = {}
): ImportResult {
  if (buffer.byteLength > MAX_IMPORT_BYTES) throw new Error('Contact import exceeds the 5 MB limit.');
  const workbook = XLSX.read(buffer, { type: 'buffer', cellFormula: false, cellHTML: false, sheetRows: MAX_IMPORT_ROWS + 2, sheets: 0 });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) {
    return { totalRows: 0, validContacts: 0, quarantinedCount: 0, duplicateCount: 0, invalidPhoneCount: 0, contacts: [] };
  }

  const sheet = workbook.Sheets[firstSheetName];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });
  if (rows.length > MAX_IMPORT_ROWS) throw new Error('Contact import exceeds the 10,000 row limit.');

  const seenPhones = new Set<string>();
  const contacts: SanitizedContact[] = [];
  let invalidPhoneCount = 0;
  let duplicateCount = 0;
  let quarantinedCount = 0;

  for (const row of rows) {
    // Find phone column
    const phoneKey = Object.keys(row).find((k) => /phone|mobile|whatsapp|contact|cell/i.test(k));
    const rawPhone = phoneKey ? row[phoneKey] : undefined;
    const phoneNormalized = normalizePhone(rawPhone);

    if (!phoneNormalized) {
      invalidPhoneCount++;
      continue;
    }

    if (seenPhones.has(phoneNormalized)) {
      duplicateCount++;
      continue;
    }
    seenPhones.add(phoneNormalized);

    // Find name column
    const nameKey = Object.keys(row).find((k) => /name|full_name|customer|client/i.test(k));
    const name = sanitizeCellText(nameKey ? row[nameKey] : '') || `Contact ${phoneNormalized.slice(-4)}`;

    // Find company
    const companyKey = Object.keys(row).find((k) => /company|business|org/i.test(k));
    const company = companyKey ? sanitizeCellText(row[companyKey]) || null : null;

    // Find email
    const emailKey = Object.keys(row).find((k) => /email|mail/i.test(k));
    const email = emailKey ? sanitizeCellText(row[emailKey]) || null : null;

    // Find notes
    const notesKey = Object.keys(row).find((k) => /note|remark|comment/i.test(k));
    const notes = notesKey ? sanitizeCellText(row[notesKey]) || null : null;

    // Mandatory DPDP Quarantine: default is missing consent
    const consentStatus = 'missing';
    quarantinedCount++;

    contacts.push({
      phoneNormalized,
      name,
      company,
      email,
      notes,
      consentStatus,
      consentSource: options.sourceEvidence || 'excel_import_quarantine',
    });
  }

  return {
    totalRows: rows.length,
    validContacts: contacts.length,
    quarantinedCount,
    duplicateCount,
    invalidPhoneCount,
    contacts,
  };
}

/**
 * Commits sanitized contacts to D1 database (`contact_consent` and `customers`)
 */
export async function commitContactsToD1(
  db: D1Database,
  importResult: ImportResult
): Promise<{ insertedConsent: number; insertedCustomers: number }> {
  let insertedConsent = 0;
  let insertedCustomers = 0;
  const nowIso = new Date().toISOString();

  for (const c of importResult.contacts) {
    if (normalizePhone(c.phoneNormalized) !== c.phoneNormalized) throw new Error('Invalid normalized import phone.');
    const consentId = `consent_${c.phoneNormalized}`;

    // 1. Insert into contact_consent ledger
    const consentRes = await db.prepare(`
      INSERT INTO contact_consent (
        id, phone_normalized, consent_status, consent_source, consent_scope,
        evidence_ref, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'all', ?, ?, ?)
      ON CONFLICT(phone_normalized) DO NOTHING
    `).bind(
      consentId,
      c.phoneNormalized,
      'missing',
      sanitizeCellText(c.consentSource) || 'excel_import_quarantine',
      null,
      nowIso,
      nowIso
    ).run();

    insertedConsent += consentRes.meta.changes;

    // 2. Also register customer entity if not already present
    const existing = await db.prepare('SELECT id FROM customers WHERE wa_id = ?').bind(c.phoneNormalized).first<{ id: string }>();
    await getOrCreateCustomer(db, c.phoneNormalized, existing ? undefined : sanitizeCellText(c.name));
    if (!existing) insertedCustomers++;
  }

  return { insertedConsent, insertedCustomers };
}
