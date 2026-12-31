import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import {
  admitPdfRender, agreementHash, createAgreement, deleteAgreement, getAgreement, getByToken, googleNonce, handleSign, markViewed, MAX_IMAGE, optionsOf, parseBody,
  PDF_RENDERS_PER_HOUR, sendAgreement, setPayment, signAgreement, unvoidAgreement, updateDraft, upiLink, validImage, validSignature, voidAgreement,
  type AgreementInput, type GoogleIdentity,
} from '../lib/agreements';
import { businessDb } from './business-db';

/** Admin → Agreements (lib/agreements.ts, migration 0028) on a real local D1. */
const NOW = Date.UTC(2026, 11, 31, 6);
const ISSUER = JSON.stringify({ legalName: 'Legit Forge', city: 'Calicut', country: 'India', taxId: '' });
const SIG = 'M10 10L20 20L30 15L40 30M50 10L60 20L70 15L80 30';
const YES = 'YES: yearly maintenance', NO = 'NO: no yearly maintenance';
const input = (over: Partial<AgreementInput> = {}): AgreementInput => ({
  title: 'Handover agreement', client_name: 'Synthetic School', client_phone: '919000000000', body: '## 1. Scope\nEverything agreed.',
  body_ml: 'കരാർ', choice_question: 'Yearly maintenance', choice_options: `${YES}\n${NO}`, require_google: 0, allowed_email: null, issuer_name: 'Test Admin', issuer_title: 'Partner', issuer_seal: null, ...over,
});
/** A picture as the browser sends it: a data URL whose first bytes are a real JPEG's or PNG's. */
const picture = (type: 'jpeg' | 'png', first: number[], size = 64) => `data:image/${type};base64,${Buffer.concat([Buffer.from(first), Buffer.alloc(size, 7)]).toString('base64')}`;
const JPEG = picture('jpeg', [0xff, 0xd8, 0xff, 0xe0]), PNG = picture('png', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const signer = (over: Record<string, unknown> = {}) => ({ name: 'Asha K', title: 'Owner', phone: '+91 90000 00000', choice: YES, signature: SIG, ip: '203.0.113.7', ua: 'TestPhone/1', ...over });
async function sent(t: TestContext, over: Partial<AgreementInput> = {}) {
  const db = await businessDb(t);
  const id = await createAgreement(db, input(over), 'admin@example.test');
  const token = await sendAgreement(db, id, ISSUER, NOW);
  assert.ok(token);
  return { db, id, token };
}
const post = (token: string, fields: Record<string, string>, headers: Record<string, string> = {}) => {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.set(k, v);
  return new Request(`https://legitforge.pages.dev/agreement/${token}/sign`, { method: 'POST', body, headers: { 'cf-connecting-ip': '203.0.113.9', 'user-agent': 'TestPhone/2', ...headers } });
};
const FORM = { name: 'Asha K', title: 'Owner', phone: '9000000000', choice: NO, consent: 'yes', signature: SIG };

test('a link opens only a sent or signed agreement: drafts, void and unknown tokens are not found', async (t) => {
  const db = await businessDb(t);
  const id = await createAgreement(db, input(), 'admin@example.test');
  assert.equal((await getAgreement(db, id))?.token, null, 'a draft has no link');
  const token = await sendAgreement(db, id, ISSUER, NOW);
  assert.match(token!, /^[A-Za-z0-9_-]{43}$/, '32 random bytes, base64url');
  assert.equal((await getByToken(db, token!))?.status, 'sent');
  assert.equal(await getByToken(db, 'x'.repeat(43)), null);
  assert.equal(await getByToken(db, `${token}'--`), null, 'only the token alphabet reaches the query');
  assert.equal(await voidAgreement(db, id), true);
  assert.equal(await getByToken(db, token!), null, 'a void link answers like an unknown one');
});

test('sending freezes the text and stores the SHA-256 of exactly what was sent', async (t) => {
  const { db, id } = await sent(t);
  const a = (await getAgreement(db, id))!;
  assert.equal(a.sent_at, new Date(NOW).toISOString());
  assert.equal(a.body_sha256, await agreementHash(a));
  assert.match(a.body_sha256!, /^[0-9a-f]{64}$/);
  assert.notEqual(a.body_sha256, await agreementHash({ ...a, body: `${a.body} ` }), 'one changed character changes the hash');
  assert.equal(await updateDraft(db, id, input({ body: 'Changed' })), false, 'the admin form cannot change a sent agreement');
  await assert.rejects(db.prepare("UPDATE agreements SET body = 'Changed' WHERE id = ?").bind(id).run(), /cannot be changed/, 'nor can a direct UPDATE');
  await assert.rejects(db.prepare("UPDATE agreements SET choice_options = 'Free forever' WHERE id = ?").bind(id).run(), /cannot be changed/);
  await assert.rejects(db.prepare('DELETE FROM agreements WHERE id = ?').bind(id).run(), /cannot be deleted/);
  assert.equal(await sendAgreement(db, id, ISSUER, NOW), null, 'it is sent once');
});

test('with no person named, our side signs as the company; a draft can be edited and deleted', async (t) => {
  const db = await businessDb(t);
  const id = await createAgreement(db, input({ issuer_name: null, issuer_title: null }), 'admin@example.test');
  assert.equal(await updateDraft(db, id, input({ title: 'Renamed', issuer_name: null, issuer_title: null })), true);
  assert.equal((await getAgreement(db, id))?.title, 'Renamed');
  assert.equal(await sendAgreement(db, id, '{"city":"Calicut"}', NOW), null, 'no person and no company name: nobody to sign for our side');
  assert.ok(await sendAgreement(db, id, ISSUER, NOW));
  const a = (await getAgreement(db, id))!;
  assert.equal(a.issuer_name, 'Legit Forge', 'the company name, no person');
  assert.equal(a.body_sha256, await agreementHash(a), 'and the fingerprint covers exactly that');
  const draft = await createAgreement(db, input(), 'admin@example.test');
  assert.equal(await deleteAgreement(db, draft), true);
  assert.equal(await getAgreement(db, draft), null);
});

test('unvoid: a void agreement goes live again on the same link and can be signed; a signed one never changes', async (t) => {
  const { db, id, token } = await sent(t);
  assert.equal(await unvoidAgreement(db, id), false, 'only a void agreement can be unvoided');
  assert.equal(await voidAgreement(db, id), true);
  assert.equal(await getByToken(db, token), null);
  await assert.rejects(db.prepare("UPDATE agreements SET status = 'signed', signed_at = 'x', signer_name = 'x', signature_path = 'x' WHERE id = ?").bind(id).run(),
    /cannot be changed/, 'void never jumps straight to signed');
  await assert.rejects(db.prepare("UPDATE agreements SET status = 'sent', signer_name = 'Forged' WHERE id = ?").bind(id).run(), /cannot be changed/, 'nor comes back carrying a signature');
  await assert.rejects(db.prepare("UPDATE agreements SET body = 'Changed' WHERE id = ?").bind(id).run(), /cannot be changed/, 'and its text stays frozen');
  assert.equal(await unvoidAgreement(db, id), true);
  const back = (await getByToken(db, token))!;
  assert.deepEqual([back.status, back.token, back.signer_name], ['sent', token, null], 'the same link, unsigned');
  assert.equal((await signAgreement(db, token, signer(), NOW)).ok, true);
  assert.equal(await unvoidAgreement(db, id), false);
  assert.equal(await voidAgreement(db, id), false, 'a signed agreement is never made void');
  await assert.rejects(db.prepare("UPDATE agreements SET status = 'sent' WHERE id = ?").bind(id).run(), /cannot be changed/);
});

test('signing works once, needs a marked option, and then nothing about it can change', async (t) => {
  const { db, id, token } = await sent(t);
  for (const [bad, why] of [
    [{ name: ' ' }, 'a name'], [{ phone: '12' }, 'a phone number'], [{ choice: null }, 'a marked option'],
    [{ choice: 'YES: free forever' }, 'an option that was sent'], [{ signature: 'M1 1L2 2' }, 'a real signature'],
  ] as const) {
    const r = await signAgreement(db, token, signer(bad), NOW);
    assert.equal(r.ok === false && r.error, 'invalid', `needs ${why}`);
  }
  assert.equal((await getAgreement(db, id))?.status, 'sent', 'refusals sign nothing');

  const both = await Promise.all([signAgreement(db, token, signer(), NOW + 1), signAgreement(db, token, signer({ name: 'Someone Else' }), NOW + 1)]);
  assert.equal(both.filter((r) => r.ok).length, 1, 'two simultaneous signatures: one wins');
  const again = await signAgreement(db, token, signer({ choice: NO }), NOW + 2);
  assert.equal(again.ok === false && again.error, 'already-signed');

  const a = (await getAgreement(db, id))!;
  assert.deepEqual([a.status, a.signer_phone, a.signer_choice, a.signature_path, a.signer_ip, a.signer_ua, a.signed_at],
    ['signed', '919000000000', YES, SIG, '203.0.113.7', 'TestPhone/1', new Date(NOW + 1).toISOString()]);
  assert.equal((await getByToken(db, token))?.status, 'signed', 'the link keeps showing the signed copy');
  assert.equal(await voidAgreement(db, id), false, 'a signed agreement is never made void');
  assert.equal(await deleteAgreement(db, id), false);
  await assert.rejects(db.prepare("UPDATE agreements SET signer_choice = ? WHERE id = ?").bind(NO, id).run(), /cannot be changed/);
  await assert.rejects(db.prepare("UPDATE agreements SET status = 'sent' WHERE id = ?").bind(id).run(), /cannot be changed/);
  await assert.rejects(db.prepare('DELETE FROM agreements WHERE id = ?').bind(id).run(), /cannot be deleted/);
});

test('an agreement without options signs with no choice', async (t) => {
  const { db, id, token } = await sent(t, { choice_question: null, choice_options: null });
  assert.deepEqual(optionsOf((await getAgreement(db, id))!), []);
  assert.equal((await signAgreement(db, token, signer({ choice: 'anything' }), NOW)).ok, true);
  assert.equal((await getAgreement(db, id))?.signer_choice, null);
});

test('the signing endpoint: consent, size and unknown links are refused; a good form signs and keeps the address and device', async (t) => {
  const { db, id, token } = await sent(t);
  const status = async (req: Request) => (await handleSign(req, db, token, { now: NOW })).status;
  assert.equal(await status(post(token, { ...FORM, consent: '' })), 422, 'no tick');
  assert.equal(await status(post(token, { ...FORM, choice: '' })), 422, 'no option marked');
  assert.equal(await status(post(token, { ...FORM, name: '' })), 422);
  assert.equal(await status(post(token, { ...FORM, signature: '<script>alert(1)</script>' })), 422);
  assert.equal(await status(post(token, { ...FORM, signature: 'M1 1'.padEnd(70_000, 'L2 2') })), 422, 'fits the form, but is no signature');
  assert.equal(await status(post(token, { ...FORM, signature: 'M1 1'.padEnd(300_000, 'L2 2') })), 413, 'over 256 KB');
  assert.equal((await handleSign(post('y'.repeat(43), FORM), db, 'y'.repeat(43), { now: NOW })).status, 404);
  assert.equal((await handleSign(post(token, FORM), undefined, token, { now: NOW })).status, 503, 'no database: nothing is claimed');
  assert.equal((await getAgreement(db, id))?.status, 'sent');

  const ok = await handleSign(post(token, FORM), db, token, { now: NOW });
  assert.deepEqual([ok.status, await ok.json(), ok.headers.get('cache-control')], [200, { ok: true }, 'no-store']);
  const a = (await getAgreement(db, id))!;
  assert.deepEqual([a.status, a.signer_name, a.signer_choice, a.signer_ip, a.signer_ua], ['signed', 'Asha K', NO, '203.0.113.9', 'TestPhone/2']);
  assert.equal(await status(post(token, FORM)), 409, 'a second submission changes nothing');
});

const ASHA: GoogleIdentity = { email: 'School.Owner@Example.Test', sub: 'google-sub-1', name: 'Asha K' };

test('Google sign-in: without a verified Google account nobody signs; only the allowed account may; the account is kept', async (t) => {
  const { db, id, token } = await sent(t, { require_google: 1, allowed_email: 'school.owner@example.test' });
  const none = await signAgreement(db, token, signer(), NOW);
  assert.equal(none.ok === false && none.error, 'invalid', 'no Google account');
  const other = await signAgreement(db, token, signer({ google: { email: 'someone.else@example.test', sub: 'google-sub-2', name: 'Else' } }), NOW);
  assert.equal(other.ok === false && /must be signed with the Google account school\.owner@example\.test/.test(other.message), true, 'another Google account');
  assert.equal((await getAgreement(db, id))?.status, 'sent');
  assert.equal((await signAgreement(db, token, signer({ google: ASHA }), NOW)).ok, true, 'the allowed account, whatever its letter case');
  const a = (await getAgreement(db, id))!;
  assert.deepEqual([a.signer_google_email, a.signer_google_name, a.signer_google_sub], ['school.owner@example.test', 'Asha K', 'google-sub-1']);
  await assert.rejects(db.prepare("UPDATE agreements SET signer_google_email = 'forged@example.test' WHERE id = ?").bind(id).run(), /cannot be changed/);
  // the rule itself is frozen with the text: it cannot be switched off after sending
  const still = await sent(t, { require_google: 1 });
  await assert.rejects(still.db.prepare('UPDATE agreements SET require_google = 0 WHERE id = ?').bind(still.id).run(), /cannot be changed/);
  await assert.rejects(still.db.prepare("UPDATE agreements SET status = 'signed', signed_at = 'x', signer_name = 'x', signature_path = 'x' WHERE id = ?").bind(still.id).run(),
    /CHECK constraint/, 'the database itself refuses a signature with no Google account');
});

test('Google sign-in at the endpoint: the ID token is checked with this agreement’s own nonce, never trusted from the form', async (t) => {
  const { db, id, token } = await sent(t, { require_google: 1 });
  const seen: string[][] = [];
  const good = async (credential: string, nonce: string) => { seen.push([credential, nonce]); return credential === 'real-token' ? ASHA : null; };
  const run = async (fields: Record<string, string>, verifyGoogle?: typeof good) => {
    const res = await handleSign(post(token, fields), db, token, { now: NOW, verifyGoogle });
    return [res.status, ((await res.json()) as { error?: string }).error ?? 'ok'];
  };
  assert.deepEqual(await run(FORM, good), [422, 'invalid'], 'no token in the form');
  assert.deepEqual(await run({ ...FORM, google: 'real-token' }), [422, 'google'], 'no verifier: a token is never accepted unchecked');
  assert.deepEqual(await run({ ...FORM, google: 'forged-token' }, good), [422, 'google'], 'a token Google did not sign');
  assert.deepEqual(await run({ ...FORM, google: 'x'.repeat(5000) }, good), [422, 'google'], 'an oversized token is not even checked');
  assert.equal((await getAgreement(db, id))?.status, 'sent');
  assert.deepEqual(await run({ ...FORM, google: 'real-token', google_email: 'typed@example.test' }, good), [200, 'ok']);
  assert.deepEqual(seen.at(-1), ['real-token', googleNonce({ id })], 'verified against the nonce of THIS agreement');
  assert.equal(seen.some(([c]) => c.length > 4096), false);
  const a = (await getAgreement(db, id))!;
  assert.deepEqual([a.status, a.signer_google_email, a.signer_google_sub], ['signed', 'school.owner@example.test', 'google-sub-1']);
});

test('an agreement that does not ask for Google sign-in ignores a Google token and keeps none', async (t) => {
  const { db, id, token } = await sent(t);
  const res = await handleSign(post(token, { ...FORM, google: 'real-token' }), db, token, { now: NOW, verifyGoogle: async () => ASHA });
  assert.equal(res.status, 200);
  assert.equal((await getAgreement(db, id))?.signer_google_email, null);
});

test('viewed is stamped once, and never after signing', async (t) => {
  const { db, id, token } = await sent(t);
  await markViewed(db, token, NOW + 10);
  await markViewed(db, token, NOW + 20);
  assert.equal((await getAgreement(db, id))?.viewed_at, new Date(NOW + 10).toISOString());
  const other = await sent(t);
  await signAgreement(other.db, other.token, signer(), NOW);
  await markViewed(other.db, other.token, NOW + 30);
  assert.equal((await getAgreement(other.db, other.id))?.viewed_at, null);
});

test('a void agreement can be deleted; PDF renders are capped per agreement an hour', async (t) => {
  const { db, id } = await sent(t);
  assert.equal(await voidAgreement(db, id), true);
  assert.equal(await deleteAgreement(db, id), true);
  for (let i = 0; i < PDF_RENDERS_PER_HOUR; i++) assert.equal(await admitPdfRender(db, 'a1', NOW + i), true);
  assert.equal(await admitPdfRender(db, 'a1', NOW + 100), false);
  assert.equal(await admitPdfRender(db, 'a2', NOW + 100), true, 'another agreement is unaffected');
  assert.equal(await admitPdfRender(db, 'a1', NOW + 3600_000 + 5), true, 'the window slides');
});

test('a photo signs instead of a drawing: only a real JPEG or PNG, kept and frozen; the place of signing is kept with it', async (t) => {
  assert.deepEqual([validImage(JPEG), validImage(PNG)], [true, true]);
  for (const bad of ['', JPEG.replace('jpeg', 'svg+xml'), JPEG.replace('jpeg', 'png'), PNG.replace('png', 'jpeg'), `${JPEG}" onerror="x`, JPEG.replace('base64,', 'base64,<svg>'),
    'data:image/jpeg;base64,/9j/', picture('jpeg', [0xff, 0xd8, 0xff], MAX_IMAGE), 'https://example.test/sign.jpg', 7, null]) {
    assert.equal(validImage(bad), false, String(bad).slice(0, 50));
  }

  const { db, id, token } = await sent(t);
  assert.equal((await signAgreement(db, token, signer({ signature: '', image: JPEG.replace('jpeg', 'gif') }), NOW)).ok, false, 'a bad photo is not rescued by an empty drawing');
  const ok = await handleSign(post(token, { ...FORM, signature: '', signature_image: JPEG }, { 'cf-ipcountry': 'IN' }), db, token, { now: NOW, place: 'Kozhikode, Kerala, IN' });
  assert.equal(ok.status, 200);
  const a = (await getAgreement(db, id))!;
  assert.deepEqual([a.status, a.signature_path, a.signature_image, a.signer_place], ['signed', '', JPEG, 'Kozhikode, Kerala, IN']);
  await assert.rejects(db.prepare('UPDATE agreements SET signature_image = ? WHERE id = ?').bind(PNG, id).run(), /cannot be changed/);
  await assert.rejects(db.prepare("UPDATE agreements SET signer_place = 'Elsewhere' WHERE id = ?").bind(id).run(), /cannot be changed/);

  const drawn = await sent(t);
  assert.equal((await handleSign(post(drawn.token, FORM, { 'cf-ipcountry': 'IN' }), drawn.db, drawn.token, { now: NOW })).status, 200);
  const b = (await getAgreement(drawn.db, drawn.id))!;
  assert.deepEqual([b.signature_path, b.signature_image, b.signer_place], [SIG, null, 'IN'], 'a drawing keeps no photo; without a place, the country header');
});

test('our seal is frozen and fingerprinted with the text; a payment request is not part of the agreement and changes at any time', async (t) => {
  const db = await businessDb(t);
  const id = await createAgreement(db, input(), 'admin@example.test');
  assert.equal(await updateDraft(db, id, input({ issuer_seal: PNG })), true);
  const draft = (await getAgreement(db, id))!;
  assert.notEqual(await agreementHash(draft), await agreementHash({ ...draft, issuer_seal: null }), 'the seal is part of what is sent');
  const token = await sendAgreement(db, id, ISSUER, NOW);
  assert.ok(token);
  const a = (await getAgreement(db, id))!;
  assert.deepEqual([a.issuer_seal, a.body_sha256], [PNG, await agreementHash(a)]);
  await assert.rejects(db.prepare('UPDATE agreements SET issuer_seal = NULL WHERE id = ?').bind(id).run(), /cannot be changed/);

  assert.equal(await setPayment(db, id, 22_500, 'legitforge@okbank'), true, 'while it waits for the signature');
  for (const [amount, upi] of [[0, 'a@bank'], [1.5, 'a@bank'], [100, 'not a upi id'], [100, 'a@bank&am=1'], [100, null], [null, 'a@bank']] as const) {
    assert.equal(await setPayment(db, id, amount, upi), false, `${amount} ${upi}`);
  }
  assert.equal((await signAgreement(db, token, signer(), NOW)).ok, true);
  assert.equal(await setPayment(db, id, 20_000, 'legitforge@okbank'), true, 'and after it is signed');
  const signed = (await getAgreement(db, id))!;
  assert.deepEqual([signed.status, signed.pay_amount, signed.body_sha256], ['signed', 20_000, a.body_sha256]);
  assert.equal(upiLink(signed, 'Legit Forge'), `upi://pay?pa=legitforge@okbank&pn=Legit%20Forge&am=20000&cu=INR&tn=Agreement%20${id.slice(0, 8).toUpperCase()}`);
  assert.equal(await setPayment(db, id, null, null), true, 'cleared once paid');
  assert.equal((await getAgreement(db, id))?.pay_upi, null);
});

test('validSignature takes only M and L strokes of whole numbers; parseBody keeps text as text', () => {
  assert.equal(validSignature(SIG), true);
  for (const bad of ['', 'M1 1L2 2L3 3', 'M10 10L20 20L30 15L40 30M50 10L60 20L70 15L80 30Z', SIG.replace('L20', 'C20'), SIG.replace('M10', 'M-10'),
    SIG.replace('10 10', '10.5 10'), SIG.replace('M10', 'M1000'), `${SIG}" onload="x`, 'M1 1' + 'L2 2'.repeat(5000), 'M1 1M2 2M3 3M4 4M5 5M6 6M7 7M8 8', 7, null]) {
    assert.equal(validSignature(bad), false, String(bad).slice(0, 40));
  }
  assert.deepEqual(parseBody('## 1. One\nfirst line\nsecond line\n\n<b>not html</b>\r\n## 2. Two'), [
    { h: true, text: '1. One' }, { h: false, text: 'first line\nsecond line' }, { h: false, text: '<b>not html</b>' }, { h: true, text: '2. Two' },
  ]);
  assert.deepEqual(optionsOf({ choice_options: ' A \n\n B\n' }), ['A', 'B']);
});
