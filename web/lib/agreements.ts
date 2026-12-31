import 'server-only';

/** Admin → Agreements (migration 0028): a client agreement an admin writes, sends as a secret link and the client signs on
 *  their phone, with no account. Plain D1 functions (no Next.js imports) so the tests run them against a real database.
 *  - draft: editable. Sending freezes the text, mints the link's token and stores the SHA-256 of what was sent.
 *  - sent: readable at /agreement/<token>; signed once (one atomic UPDATE), or made void by an admin.
 *  - signed: permanent. The database triggers refuse any later change, so the signed copy is the copy that was sent. */

export type AgreementStatus = 'draft' | 'sent' | 'signed' | 'void';
export interface AgreementRow {
  id: string; token: string | null; status: AgreementStatus; title: string; client_name: string; client_phone: string | null;
  body: string; body_ml: string | null; choice_question: string | null; choice_options: string | null;
  require_google: number; allowed_email: string | null;
  issuer_name: string | null; issuer_title: string | null; issuer_json: string | null; body_sha256: string | null;
  sent_at: string | null; viewed_at: string | null; signed_at: string | null;
  signer_name: string | null; signer_title: string | null; signer_phone: string | null; signer_choice: string | null;
  signer_google_email: string | null; signer_google_name: string | null; signer_google_sub: string | null;
  signature_path: string | null; signer_ip: string | null; signer_ua: string | null; created_by: string; created_at: string;
  /** Migration 0030. A photo the signer added instead of drawing (signature_path is then ''); where they signed from; our own
   *  seal; and a payment request for the signed copy (not part of the agreement: an admin changes it at any time). */
  signature_image: string | null; signer_place: string | null; issuer_seal: string | null; pay_amount: number | null; pay_upi: string | null;
}
/** What an admin writes. `choice_options`: one per line; when there are any, the signer must mark exactly one.
 *  `require_google` (1/0): the signer signs in with Google before signing; `allowed_email`: only that Google account may.
 *  `issuer_seal`: our seal or signature as an image (validImage), printed on our side of the document. */
export interface AgreementInput {
  title: string; client_name: string; client_phone: string | null; body: string; body_ml: string | null;
  choice_question: string | null; choice_options: string | null; require_google: number; allowed_email: string | null;
  issuer_name: string | null; issuer_title: string | null; issuer_seal: string | null;
}
/** The Google account a signer proved they hold: verified by Google's signature on the ID token, never typed by them. */
export interface GoogleIdentity { email: string; sub: string; name: string | null }
export interface Signer {
  name: string; title: string | null; phone: string; choice: string | null; signature: string; ip: string | null; ua: string | null;
  google?: GoogleIdentity | null;
  /** A photo of their signature or seal, used instead of the drawn `signature`; and where Cloudflare places their IP address. */
  image?: string | null; place?: string | null;
}
/** Checks a Google ID token issued for `nonce` (the route passes lib/admin/auth.ts verifyGoogleIdToken; tests pass a fake). */
export type VerifyGoogle = (credential: string, nonce: string) => Promise<GoogleIdentity | null>;
/** The nonce Google signs into the signer's ID token: it ties the token to this agreement, so a token from the admin's
 *  sign-in, or from another agreement, is refused here (and this one is useless there). */
export const googleNonce = (a: Pick<AgreementRow, 'id'>) => `agreement-${a.id}`;

const TEXT: (keyof AgreementInput)[] = ['title', 'client_name', 'client_phone', 'body', 'body_ml', 'choice_question', 'choice_options', 'require_google', 'allowed_email', 'issuer_name', 'issuer_title', 'issuer_seal'];
const iso = (now: number) => new Date(now).toISOString();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

/** The starting text of a new agreement. Send refuses while a [bracketed] part is left. */
export const TEMPLATE = `## 1. Background
[The quotation's reference and date, the agreed price, the required date, when the advance came and work began.]

## 2. What has been delivered
[What was built, by user role or by module.]

## 3. Payment
Agreed price: [amount]. Received: [amount]. Balance: [amount], payable [when].

## 4. Hosting and accounts
[Where the system runs, whose accounts hold it, and what was handed over.]

## 5. Support
[The free support period, and what applies after it.]

## 6. Liability
Legit Forge's total liability under this agreement is limited to the amount the Client has actually paid. Legit Forge is not liable for indirect loss or for loss of business, profit or data.

## 7. General
This agreement and the quotation are the whole agreement; where they differ, this agreement applies. Indian law applies, with the courts at Kozhikode. Both parties accept an electronic signature and an electronic record as valid.`;

/** Our side of the agreement as it stood when it was sent (the snapshot in issuer_json), so a later Admin → Company edit never
 *  changes a signed document. */
export interface Issuer { legalName: string; city: string; country: string; taxId: string }
export function issuerOf(a: Pick<AgreementRow, 'issuer_json'>): Issuer | null {
  try {
    const r = JSON.parse(a.issuer_json ?? 'null') as Partial<Issuer> | null;
    return r && typeof r.legalName === 'string' ? { legalName: r.legalName, city: String(r.city ?? ''), country: String(r.country ?? ''), taxId: String(r.taxId ?? '') } : null;
  } catch { return null; }
}

const IST = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' });
/** A stored time, in India time: "31 December 2026 at 11:30 am IST". (created_at is SQLite's UTC "YYYY-MM-DD HH:MM:SS".) */
export const istTime = (at: string) => `${IST.format(new Date(/[zZ]$|[+-]\d\d:\d\d$/.test(at) ? at : `${at.replace(' ', 'T')}Z`))} IST`;

/** The options the signer chooses between (none: nothing to choose). */
export const optionsOf = (a: Pick<AgreementRow, 'choice_options'>) => (a.choice_options ?? '').split('\n').map((o) => o.trim()).filter(Boolean);

/** The agreement's text as blocks: a line starting "## " is a heading, a blank line ends a paragraph, and a paragraph keeps its
 *  own line breaks (shown with white-space: pre-line). Plain text in, plain text out: nothing here is ever treated as HTML. */
export function parseBody(text: string): { h: boolean; text: string }[] {
  const blocks: { h: boolean; text: string }[] = [];
  let para: string[] = [];
  const flush = () => { if (para.length) blocks.push({ h: false, text: para.join('\n') }); para = []; };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (line.startsWith('## ')) { flush(); blocks.push({ h: true, text: line.slice(3).trim() }); }
    else if (!line.trim()) flush();
    else para.push(line);
  }
  flush();
  return blocks;
}

/** A drawn signature: strokes of whole-number points on the pad's 600 x 200 grid, as an SVG path of M and L commands only.
 *  At least 8 points (a dot or a dash is not a signature), at most 20,000 characters. Nothing else can reach the page's <path d>. */
export function validSignature(d: unknown): d is string {
  return typeof d === 'string' && d.length <= 20_000 && /^(?:M\d{1,3} \d{1,3}(?:L\d{1,3} \d{1,3})+)+$/.test(d) && (d.match(/[ML]/g) ?? []).length >= 8;
}

/** A photo of a signature or seal: a PNG or JPEG data URL of at most 150,000 characters (the browser shrinks the photo first,
 *  components/agreement/sign-form.tsx PhotoInput), whose first bytes really are that format. It only ever reaches an <img src>. */
export const MAX_IMAGE = 150_000;
export function validImage(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > MAX_IMAGE) return false;
  const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]{64,}={0,2})$/.exec(v);
  if (!m) return false;
  const head = atob(m[2].slice(0, 16));
  return m[1] === 'png' ? head.startsWith('\x89PNG\r\n\x1a\n') : head.startsWith('\xff\xd8\xff');
}

/** A UPI ID (name@bank), as an admin types it for a payment request. */
export const UPI_ID = /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z][a-zA-Z0-9]{1,63}$/;
/** The link that opens the payer's UPI app with our ID, the amount and the agreement's number filled in. */
export function upiLink(a: Pick<AgreementRow, 'id' | 'pay_amount' | 'pay_upi'>, payee: string) {
  return `upi://pay?pa=${a.pay_upi}&pn=${encodeURIComponent(payee)}&am=${a.pay_amount}&cu=INR&tn=${encodeURIComponent(`Agreement ${a.id.slice(0, 8).toUpperCase()}`)}`;
}
/** The payment request shown on the signed copy: whole rupees and our UPI ID, or both null to remove it. It is not part of
 *  the agreement (nothing here is frozen or hashed), so it changes at any time, signed or not. */
export async function setPayment(db: D1Database, id: string, amount: number | null, upi: string | null): Promise<boolean> {
  if ((amount === null) !== (upi === null)) return false;
  if (amount !== null && (!Number.isInteger(amount) || amount < 1 || amount > 10_000_000 || !UPI_ID.test(upi ?? ''))) return false;
  return (await db.prepare('UPDATE agreements SET pay_amount = ?, pay_upi = ? WHERE id = ?').bind(amount, upi, id).run()).meta.changes === 1;
}

/** SHA-256 of everything the client agrees to, as it was sent. Our seal counts only when there is one, so the fingerprint of
 *  an agreement sent before seals existed (migration 0030) is still worked out the same way. */
export async function agreementHash(a: Pick<AgreementRow, 'title' | 'client_name' | 'body' | 'body_ml' | 'choice_question' | 'choice_options' | 'issuer_name' | 'issuer_title' | 'issuer_json'> & { issuer_seal?: string | null }) {
  const text = JSON.stringify([a.title, a.client_name, a.body, a.body_ml ?? '', a.choice_question ?? '', a.choice_options ?? '', a.issuer_name ?? '', a.issuer_title ?? '', a.issuer_json ?? '', ...(a.issuer_seal ? [a.issuer_seal] : [])]);
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

export async function createAgreement(db: D1Database, v: AgreementInput, by: string): Promise<string> {
  const id = crypto.randomUUID();
  await db.prepare(`INSERT INTO agreements (id, ${TEXT.join(', ')}, created_by) VALUES (?, ${TEXT.map(() => '?').join(', ')}, ?)`)
    .bind(id, ...TEXT.map((k) => v[k]), by).run();
  return id;
}

/** Only a draft changes. */
export async function updateDraft(db: D1Database, id: string, v: AgreementInput): Promise<boolean> {
  const r = await db.prepare(`UPDATE agreements SET ${TEXT.map((k) => `${k} = ?`).join(', ')} WHERE id = ? AND status = 'draft'`).bind(...TEXT.map((k) => v[k]), id).run();
  return r.meta.changes === 1;
}

/** A draft, or a void agreement (sent, never signed). */
export async function deleteAgreement(db: D1Database, id: string): Promise<boolean> {
  return (await db.prepare("DELETE FROM agreements WHERE id = ? AND status IN ('draft', 'void')").bind(id).run()).meta.changes === 1;
}

/** Draft → sent: freezes the text with `issuer` (the company's details today, as JSON) and returns the link's token; null when it
 *  is not a draft or changed while it was being sent (the hash must be of the stored text). With no person named, our side
 *  signs as the company (its legal name is stored as issuer_name). */
export async function sendAgreement(db: D1Database, id: string, issuer: string, now = Date.now()): Promise<string | null> {
  const a = await getAgreement(db, id);
  if (!a || a.status !== 'draft') return null;
  // no person named for our side (the owner's call): the company itself signs, under its own name
  const name = a.issuer_name?.trim() || issuerOf({ issuer_json: issuer })?.legalName;
  if (!name) return null;
  const token = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const hash = await agreementHash({ ...a, issuer_name: name, issuer_json: issuer });
  const r = await db.prepare(`UPDATE agreements SET status = 'sent', token = ?, issuer_name = ?, issuer_json = ?, body_sha256 = ?, sent_at = ?
      WHERE id = ? AND status = 'draft' AND ${TEXT.map((k) => `COALESCE(${k}, '') = ?`).join(' AND ')}`)
    .bind(token, name, issuer, hash, iso(now), id, ...TEXT.map((k) => a[k] ?? '')).run();
  return r.meta.changes === 1 ? token : null;
}

/** Sent → void: the link stops working. A signed agreement is never made void (the client would lose their copy). */
export async function voidAgreement(db: D1Database, id: string): Promise<boolean> {
  return (await db.prepare("UPDATE agreements SET status = 'void' WHERE id = ? AND status = 'sent'").bind(id).run()).meta.changes === 1;
}

/** Void → sent again (migration 0029): the same link works as before and can be signed. Nothing else about it changes. */
export async function unvoidAgreement(db: D1Database, id: string): Promise<boolean> {
  return (await db.prepare("UPDATE agreements SET status = 'sent' WHERE id = ? AND status = 'void'").bind(id).run()).meta.changes === 1;
}

export async function listAgreements(db: D1Database): Promise<AgreementRow[]> {
  return (await db.prepare('SELECT * FROM agreements ORDER BY created_at DESC, id').all<AgreementRow>()).results;
}

export async function getAgreement(db: D1Database, id: string): Promise<AgreementRow | null> {
  return db.prepare('SELECT * FROM agreements WHERE id = ?').bind(id).first<AgreementRow>();
}

/** The agreement behind a link: sent or signed only. A draft has no token; a void one answers like an unknown link. */
export async function getByToken(db: D1Database, token: string): Promise<AgreementRow | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  return db.prepare("SELECT * FROM agreements WHERE token = ? AND status IN ('sent', 'signed')").bind(token).first<AgreementRow>();
}

/** The first time the client opened it, while unsigned. */
export async function markViewed(db: D1Database, token: string, now = Date.now()): Promise<void> {
  await db.prepare("UPDATE agreements SET viewed_at = ? WHERE token = ? AND status = 'sent' AND viewed_at IS NULL").bind(iso(now), token).run();
}

export type SignResult = { ok: true } | { ok: false; error: 'not-found' | 'already-signed' | 'invalid'; message: string };

/** Sent → signed, once: the UPDATE itself checks the status, so two taps (or two people) cannot both sign. */
export async function signAgreement(db: D1Database, token: string, v: Signer, now = Date.now()): Promise<SignResult> {
  const a = await getByToken(db, token);
  if (!a) return { ok: false, error: 'not-found', message: 'This link is not valid any more. Please ask Legit Forge for a new one.' };
  if (a.status === 'signed') return { ok: false, error: 'already-signed', message: 'This agreement is already signed.' };
  const bad = (message: string): SignResult => ({ ok: false, error: 'invalid', message });
  const name = v.name.trim(), phone = v.phone.replace(/[\s()+-]/g, ''), options = optionsOf(a);
  if (name.length < 2 || name.length > 120) return bad('Please type your full name.');
  if (!/^\d{8,15}$/.test(phone)) return bad('Please type your phone number, digits only.');
  const g = a.require_google ? v.google ?? null : null;
  if (a.require_google && !g) return bad('Please sign in with Google before signing.');
  if (g && a.allowed_email && g.email.toLowerCase() !== a.allowed_email.toLowerCase()) {
    return bad(`This agreement must be signed with the Google account ${a.allowed_email}. You are signed in as ${g.email}.`);
  }
  if (options.length && !options.includes(v.choice ?? '')) return bad('Please mark one of the options before signing.');
  // a photo of the signature (or seal) stands in for a drawn one: one of the two, checked
  if (v.image ? !validImage(v.image) : !validSignature(v.signature)) return bad(v.image ? 'We could not use that photo. Please add another one, or draw your signature.' : 'Please draw your signature in the box, or add a photo of it.');
  const r = await db.prepare(`UPDATE agreements SET status = 'signed', signed_at = ?, signer_name = ?, signer_title = ?, signer_phone = ?, signer_choice = ?,
      signer_google_email = ?, signer_google_name = ?, signer_google_sub = ?, signature_path = ?, signature_image = ?, signer_ip = ?, signer_ua = ?, signer_place = ?
      WHERE token = ? AND status = 'sent'`)
    .bind(iso(now), name, v.title?.trim().slice(0, 120) || null, phone, options.length ? v.choice : null,
      g?.email.toLowerCase() ?? null, g?.name?.slice(0, 120) || null, g?.sub ?? null, v.image ? '' : v.signature, v.image || null,
      v.ip?.slice(0, 64) || null, v.ua?.slice(0, 300) || null, v.place?.trim().slice(0, 120) || null, token).run();
  return r.meta.changes === 1 ? { ok: true } : { ok: false, error: 'already-signed', message: 'This agreement is already signed.' };
}

/** POST /agreement/<token>/sign: the signing form (name, title, phone, choice, consent, a drawn signature or a photo of one,
 *  and Google's ID token when the agreement asks for Google sign-in), at most 256 KB (a photo is up to 150,000 characters).
 *  Answers JSON. Without `verifyGoogle` no token is accepted. `place`: where Cloudflare puts the signer (the route passes it;
 *  without it only the country header is kept). */
export async function handleSign(req: Request, db: D1Database | undefined, token: string, opts: { now?: number; verifyGoogle?: VerifyGoogle; place?: string | null } = {}): Promise<Response> {
  const now = opts.now ?? Date.now();
  const reply = (status: number, body: Record<string, unknown>) => new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' },
  });
  const fail = (status: number, error: string, message: string) => reply(status, { ok: false, error, message });
  if (!db) return fail(503, 'unavailable', 'We could not save your signature just now. Please try again in a minute.');
  let form: FormData;
  try {
    // chunked bodies too: Content-Length alone can lie (the same bound as lib/server/lead-http.ts)
    const reader = req.body?.getReader(), chunks: Uint8Array[] = [];
    let size = 0;
    if (reader) for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 256 * 1024) return fail(413, 'too-large', 'That signature is too large. Please clear it and sign again.');   // the rest is left unread
      chunks.push(part.value);
    }
    form = await new Response(new Blob(chunks as BlobPart[]), { headers: { 'content-type': req.headers.get('content-type') ?? '' } }).formData();
  } catch { return fail(400, 'bad-request', 'We could not read the form. Please reload the page and try again.'); }
  const text = (k: string) => { const v = form.get(k); return typeof v === 'string' ? v : ''; };
  if (text('consent') !== 'yes') return fail(422, 'invalid', 'Please tick the box to confirm you have read and agree.');
  try {
    const a = await getByToken(db, token);
    let google: GoogleIdentity | null = null;
    if (a?.status === 'sent' && a.require_google) {
      const credential = text('google');
      if (!credential) return fail(422, 'invalid', 'Please sign in with Google before signing.');
      google = credential.length <= 4096 && opts.verifyGoogle ? await opts.verifyGoogle(credential, googleNonce(a)) : null;
      if (!google) return fail(422, 'google', 'Your Google sign-in has expired or could not be checked. Please sign in with Google again.');
    }
    const r = await signAgreement(db, token, {
      name: text('name'), title: text('title') || null, phone: text('phone'), choice: text('choice') || null, signature: text('signature'),
      image: text('signature_image') || null, ip: req.headers.get('cf-connecting-ip'), ua: req.headers.get('user-agent'),
      place: opts.place || req.headers.get('cf-ipcountry'), google,
    }, now);
    if (r.ok) return reply(200, { ok: true });
    return fail(r.error === 'not-found' ? 404 : r.error === 'already-signed' ? 409 : 422, r.error, r.message);
  } catch (e) {
    console.error('[agreement] signature not saved:', e instanceof Error ? e.message : 'unknown error');
    return fail(503, 'unavailable', 'We could not save your signature just now. Please try again in a minute.');
  }
}

/** PDF renders an agreement may start in an hour (Browser Rendering's free plan is 10 browser-minutes a day). The count is part
 *  of the INSERT, so simultaneous requests cannot all pass (the rate_events pattern of lib/server/chat-rate.ts). */
export const PDF_RENDERS_PER_HOUR = 3;
export async function admitPdfRender(db: D1Database, id: string, now = Date.now()): Promise<boolean> {
  const key = `agreement-pdf:${id}`;
  const [r] = await db.batch([
    db.prepare('INSERT INTO rate_events (key, at) SELECT ?, ? WHERE (SELECT COUNT(*) FROM rate_events WHERE key = ? AND at > ?) < ?')
      .bind(key, now, key, now - 3600_000, PDF_RENDERS_PER_HOUR),
  ]);
  return r.meta.changes === 1;
}
