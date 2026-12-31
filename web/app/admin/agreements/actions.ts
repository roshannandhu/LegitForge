'use server';

/** Admin → Agreements (lib/agreements.ts). Every action checks requireAdmin() itself and is audited. */

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireAdmin } from '@/lib/admin/auth';
import { auditAdmin } from '@/lib/admin/audit';
import { adminDb } from '@/lib/admin/db';
import { getCompany } from '@/lib/company';
import { SITE } from '@/lib/site';
import { createAgreement, deleteAgreement, getAgreement, sendAgreement, setPayment, TEMPLATE, unvoidAgreement, updateDraft, UPI_ID, validImage, voidAgreement, type AgreementInput } from '@/lib/agreements';
import type { FormState } from '../actions';

const str = (f: FormData, k: string, max: number) => String(f.get(k) ?? '').trim().slice(0, max);
const shown = (id: string) => { revalidatePath('/admin/agreements'); revalidatePath(`/admin/agreements/${id}`); };

export async function createAgreementAction() {
  const who = await requireAdmin();
  const id = await createAgreement(await adminDb(), {
    title: 'Untitled agreement', client_name: '', client_phone: null, body: TEMPLATE, body_ml: null,
    choice_question: null, choice_options: null, require_google: 1, allowed_email: null, issuer_name: null, issuer_title: null, issuer_seal: null,
  }, who);
  await auditAdmin(who, 'agreement_created', id);
  redirect(`/admin/agreements/${id}`);
}

export async function saveAgreementAction(id: string, _: FormState, f: FormData): Promise<FormState> {
  await requireAdmin();
  const phone = str(f, 'client_phone', 24).replace(/[\s()+-]/g, '');
  if (phone && !/^\d{8,15}$/.test(phone)) return { error: 'The client’s WhatsApp number is digits with the country code, like 919876543210 (91 for India).' };
  const options = [...new Set(str(f, 'choice_options', 2000).split('\n').map((o) => o.trim()).filter(Boolean))];
  if (options.length === 1) return { error: 'Give the signer at least two options to choose between, or none.' };
  const google = f.get('require_google') === 'on';
  const allowed = str(f, 'allowed_email', 254).toLowerCase();
  if (allowed && !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(allowed)) return { error: 'The Google account that may sign doesn’t look like an email, like name@gmail.com.' };
  if (allowed && !google) return { error: 'To limit signing to one Google account, keep “Signer must sign in with Google” ticked.' };
  const v: AgreementInput = {
    title: str(f, 'title', 160), client_name: str(f, 'client_name', 160), client_phone: phone || null,
    body: str(f, 'body', 40_000), body_ml: str(f, 'body_ml', 40_000) || null,
    choice_question: options.length ? str(f, 'choice_question', 300) || null : null, choice_options: options.join('\n') || null,
    require_google: google ? 1 : 0, allowed_email: allowed || null,
    issuer_name: str(f, 'issuer_name', 120) || null, issuer_title: str(f, 'issuer_title', 120) || null,
    issuer_seal: String(f.get('issuer_seal') ?? '') || null,
  };
  if (v.issuer_seal && !validImage(v.issuer_seal)) return { error: 'We could not use that seal picture. Choose it again (a JPEG or PNG), or remove it.' };
  if (!v.title || !v.client_name || !v.body) return { error: 'The title, the client’s name and the English text are required.' };
  if (!(await updateDraft(await adminDb(), id, v))) return { error: 'This agreement has been sent, so it can no longer be edited. Make it void and write a new one.' };
  shown(id);
  return { ok: 'Saved. The preview below shows what the client will see.' };
}

/** The payment request on the signed copy (amount + our UPI ID; both empty removes it). Any status: it is not part of the
 *  agreement, so it is set before sending or after signing alike. */
export async function savePaymentAction(id: string, _: FormState, f: FormData): Promise<FormState> {
  const who = await requireAdmin();
  const amount = str(f, 'pay_amount', 12).replace(/[,\s₹]/g, ''), upi = str(f, 'pay_upi', 320);
  if (!amount !== !upi) return { error: 'Give both the amount and your UPI ID, or empty both to remove the payment request.' };
  if (amount && !/^[1-9]\d{0,7}$/.test(amount)) return { error: 'The amount is whole rupees, digits only, like 22500.' };
  if (upi && !UPI_ID.test(upi)) return { error: 'That doesn’t look like a UPI ID, like name@bank.' };
  if (!(await setPayment(await adminDb(), id, amount ? Number(amount) : null, upi || null))) return { error: 'We could not save that payment request. Check the amount and the UPI ID.' };
  await auditAdmin(who, amount ? 'agreement_payment_set' : 'agreement_payment_cleared', id, amount ? { amount: Number(amount) } : undefined);
  shown(id);
  return { ok: amount ? 'Saved. The client sees it on their page once they have signed.' : 'Removed: the client’s page no longer asks for a payment.' };
}

/** Draft → sent: freezes the saved text with today's company details and makes the link. */
export async function sendAgreementAction(id: string): Promise<FormState> {
  const who = await requireAdmin();
  const db = await adminDb();
  const a = await getAgreement(db, id);
  if (!a || a.status !== 'draft') return { error: 'Only a draft can be sent.' };
  if (!a.client_name) return { error: 'Add the client’s name, save, then send.' };
  if (/\[[^\]\n]{1,300}\]/.test([a.title, a.body, a.body_ml, a.choice_question, a.choice_options].join('\n'))) {
    return { error: 'A [bracketed] part is still to be filled in. Replace it, save, then send.' };
  }
  const c = await getCompany();
  const token = await sendAgreement(db, id, JSON.stringify({ legalName: c.legalName || SITE.name, city: c.city, country: c.country, taxId: c.taxId }));
  if (!token) return { error: 'The agreement changed while it was being sent. Reload the page and try again.' };
  await auditAdmin(who, 'agreement_sent', id, { title: a.title, client: a.client_name });
  shown(id);
  return { ok: 'Sent: the text is now frozen. Share the link below with the client.' };
}

/** Sent → void: the client's link stops working. A signed agreement stays. */
export async function voidAgreementAction(id: string) {
  const who = await requireAdmin();
  if (await voidAgreement(await adminDb(), id)) await auditAdmin(who, 'agreement_voided', id);
  shown(id);
}

/** Void → sent again: the same link works as before. */
export async function unvoidAgreementAction(id: string) {
  const who = await requireAdmin();
  if (await unvoidAgreement(await adminDb(), id)) await auditAdmin(who, 'agreement_unvoided', id);
  shown(id);
}

/** A draft or a void agreement only (the database refuses any other). */
export async function deleteAgreementAction(id: string) {
  const who = await requireAdmin();
  if (await deleteAgreement(await adminDb(), id)) await auditAdmin(who, 'agreement_deleted', id);
  revalidatePath('/admin/agreements');
  redirect('/admin/agreements');
}
