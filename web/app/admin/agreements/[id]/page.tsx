import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { AgreementDoc } from '@/components/agreement/agreement-doc';
import { PdfDownload, PhotoInput } from '@/components/agreement/sign-form';
import { requireAdmin } from '@/lib/admin/auth';
import { adminDb } from '@/lib/admin/db';
import { getAgreement, istTime, type AgreementRow } from '@/lib/agreements';
import { getCompany } from '@/lib/company';
import { SITE } from '@/lib/site';
import { deleteAgreementAction, saveAgreementAction, savePaymentAction, sendAgreementAction, unvoidAgreementAction, voidAgreementAction } from '../actions';
import { CopyLink } from '../../projects/github-add';
import { ActionButton, ActionForm, ConfirmSubmit, Refresh, Submit } from '../../ui';

function Fields({ a }: { a: AgreementRow }) {
  return (
    <>
      <div className="admin-grid">
        <label className="field"><span>Title</span><input name="title" defaultValue={a.title} required maxLength={160} /></label>
        <label className="field"><span>Client <small>(the business that signs)</small></span><input name="client_name" defaultValue={a.client_name} required maxLength={160} /></label>
        <label className="field"><span>Client’s WhatsApp number <small>(for the share button; optional)</small></span><input name="client_phone" defaultValue={a.client_phone ?? ''} inputMode="tel" maxLength={24} placeholder="919876543210" /></label>
      </div>
      <div className="admin-grid">
        <label className="field"><span>Person who signs for Legit Forge <small>(optional: leave empty and the document names only the company)</small></span><input name="issuer_name" defaultValue={a.issuer_name ?? ''} maxLength={120} /></label>
        <label className="field"><span>Their title <small>(optional)</small></span><input name="issuer_title" defaultValue={a.issuer_title ?? ''} maxLength={120} /></label>
      </div>
      <fieldset className="admin-fieldset">
        <legend>Legit Forge’s seal or signature (optional)</legend>
        <p className="muted">A photo of the company seal or a signature on white paper. It is printed on our side of the document and frozen with the text when you send.</p>
        <PhotoInput name="issuer_seal" initial={a.issuer_seal ?? ''} label="Choose a picture (JPEG or PNG)" />
      </fieldset>
      <label className="field"><span>The agreement, in English <small>(a line starting with ## is a heading; replace every [bracketed] part)</small></span>
        <textarea name="body" defaultValue={a.body} required maxLength={40_000} /></label>
      <label className="field"><span>The same in Malayalam <small>(optional; shown under the English text, in the same document)</small></span>
        <textarea name="body_ml" defaultValue={a.body_ml ?? ''} maxLength={40_000} lang="ml" /></label>
      <fieldset className="admin-fieldset">
        <legend>A choice the signer must mark (optional)</legend>
        <p className="muted">For example yearly maintenance, yes or no. They cannot sign without marking one, and their mark is part of the signed agreement.</p>
        <label className="field"><span>Question</span><input name="choice_question" defaultValue={a.choice_question ?? ''} maxLength={300} placeholder="Yearly maintenance (AMC)" /></label>
        <label className="field"><span>Options <small>(one per line, at least two)</small></span><textarea name="choice_options" rows={2} defaultValue={a.choice_options ?? ''} maxLength={2000} /></label>
      </fieldset>
      <fieldset className="admin-fieldset">
        <legend>Proof of who signs</legend>
        <label className="check"><input type="checkbox" name="require_google" defaultChecked={!!a.require_google} /> Signer must sign in with Google
          <small>Anyone with the link can read the agreement, but to sign they sign in with Google first. Their verified Google name and email are kept with the signature and shown to you.</small></label>
        <label className="field"><span>Only this Google account may sign <small>(optional, for example the client’s own Gmail)</small></span>
          <input name="allowed_email" type="email" defaultValue={a.allowed_email ?? ''} maxLength={254} placeholder="client@gmail.com" /></label>
      </fieldset>
    </>
  );
}

/** Admin → Agreements → one agreement: edit while it is a draft, then send, share the link, watch for the signature. */
export default async function AdminAgreement({ params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const { id } = await params;
  const a = await getAgreement(await adminDb(), id);
  if (!a) notFound();
  const company = await getCompany();
  const h = await headers();
  // the address this admin is on: the live site in production, localhost while testing
  const link = a.token ? `${h.get('x-forwarded-proto') ?? 'https'}://${h.get('host')}/agreement/${a.token}` : '';
  const share = `Hello, this is the agreement "${a.title}" from ${company.legalName || SITE.name}. Please read it and sign here: ${link}`;
  return (
    <>
      <a className="text-link admin-back" href="/admin/agreements">← All agreements</a>
      <h1 className="type-h2">{a.title}</h1>

      {a.status === 'draft' && (
        <>
          <p className="admin-lead">A draft: only admins see it. Save, check the preview, then send. Sending freezes the text.</p>
          <section className="admin-section" aria-labelledby="ag-edit">
            <h2 id="ag-edit" className="type-h3">Write</h2>
            <ActionForm action={saveAgreementAction.bind(null, a.id)} className="admin-form"><Fields a={a} /><div><Submit>Save draft</Submit></div></ActionForm>
          </section>
          <section className="admin-section" aria-labelledby="ag-send">
            <h2 id="ag-send" className="type-h3">Send</h2>
            <p className="admin-lead">Sends the SAVED text shown in the preview below. After this it cannot be edited (you can make it void and write a new one).</p>
            <div className="admin-actions">
              <ActionButton action={sendAgreementAction.bind(null, a.id)} className="btn btn-primary">Freeze and create the link</ActionButton>
              <form action={deleteAgreementAction.bind(null, a.id)}><ConfirmSubmit message="Delete this draft? This can't be undone.">Delete draft</ConfirmSubmit></form>
            </div>
          </section>
        </>
      )}

      {a.status === 'sent' && (
        <section className="admin-section" aria-labelledby="ag-link">
          <Refresh seconds={20} />
          <h2 id="ag-link" className="type-h3">Waiting for the client’s signature</h2>
          <p className="admin-lead">Sent {istTime(a.sent_at!)}. {a.viewed_at ? `The client first opened it ${istTime(a.viewed_at)}.` : 'The client has not opened it yet.'} This page updates by itself when they sign.</p>
          <CopyLink href={link} />
          <div className="admin-actions admin-after">
            {a.client_phone && <a className="btn btn-primary" href={`https://wa.me/${a.client_phone}?text=${encodeURIComponent(share)}`} target="_blank" rel="noopener noreferrer">Share on WhatsApp</a>}
            <form action={voidAgreementAction.bind(null, a.id)}><ConfirmSubmit message="Make this agreement void? The client's link will stop working.">Make void</ConfirmSubmit></form>
          </div>
          <p className="admin-lead admin-after">{a.require_google
            ? `Anyone with the link can read it; to sign they must sign in with Google${a.allowed_email ? ` as ${a.allowed_email}` : ''}, and you get their verified Google name and email.`
            : 'Anyone with the link can read and sign it (Google sign-in is off for this one), so send it only to the client.'} A PDF of the unsigned text (admins only):</p>
          <PdfDownload token={a.token!} label="Download unsigned PDF" />
        </section>
      )}

      {a.status === 'signed' && (
        <section className="admin-section" aria-labelledby="ag-signed">
          <h2 id="ag-signed" className="type-h3">Signed</h2>
          <p className="admin-lead">{a.signer_name} signed on {istTime(a.signed_at!)}.{a.signer_choice ? ` Option marked: ${a.signer_choice}` : ''}</p>
          <ul className="admin-kv admin-after">
            <li><span>Name typed</span><span>{a.signer_name}{a.signer_title ? `, ${a.signer_title}` : ''}</span></li>
            <li><span>Phone typed</span><span>{a.signer_phone}</span></li>
            <li><span>Google account (verified by Google)</span><span>{a.signer_google_email ? `${a.signer_google_name ? `${a.signer_google_name}, ` : ''}${a.signer_google_email}` : 'Not asked for'}</span></li>
            <li><span>Signature</span><span>{a.signature_image ? 'A photo they added' : 'Drawn on the screen'}</span></li>
            <li><span>IP address</span><span>{a.signer_ip ?? 'Not recorded'}</span></li>
            <li><span>Place (from the IP address)</span><span>{a.signer_place ?? 'Not recorded'}</span></li>
            <li><span>Device</span><span>{a.signer_ua ?? 'Not recorded'}</span></li>
          </ul>
          <PdfDownload token={a.token!} />
          <p className="admin-lead admin-after">The client’s link keeps showing this signed copy:</p>
          <CopyLink href={link} />
        </section>
      )}

      {a.status === 'void' && (
        <section className="admin-section" aria-labelledby="ag-void">
          <h2 id="ag-void" className="type-h3">Void</h2>
          <p className="admin-lead">This agreement was sent and then made void before anyone signed it. Its link does not work now. Unvoid makes the same link work again, with the same text.</p>
          <div className="admin-actions">
            <form action={unvoidAgreementAction.bind(null, a.id)}><Submit className="btn btn-primary" pending="…">Unvoid: make the link work again</Submit></form>
            <form action={deleteAgreementAction.bind(null, a.id)}><ConfirmSubmit message="Delete this void agreement? This can't be undone.">Delete</ConfirmSubmit></form>
          </div>
        </section>
      )}

      {a.status !== 'void' && (
        <section className="admin-section" aria-labelledby="ag-pay">
          <h2 id="ag-pay" className="type-h3">Payment request (optional)</h2>
          <p className="admin-lead">Once the client has signed, their page shows “Amount to pay” with your UPI ID and a button that opens their UPI app with the amount filled in. It is not part of the agreement or its PDF, so you can set or change it at any time, also after signing. Empty both boxes once they have paid.{a.pay_amount && a.pay_upi ? ` Now asking for ₹${a.pay_amount.toLocaleString('en-IN')} to ${a.pay_upi}.` : ''}</p>
          <ActionForm action={savePaymentAction.bind(null, a.id)} className="admin-form">
            <div className="admin-grid">
              <label className="field"><span>Amount to pay <small>(whole rupees)</small></span><input name="pay_amount" defaultValue={a.pay_amount ?? ''} inputMode="numeric" maxLength={10} placeholder="22500" /></label>
              <label className="field"><span>Your UPI ID</span><input name="pay_upi" defaultValue={a.pay_upi ?? ''} maxLength={320} placeholder="name@bank" autoCapitalize="none" spellCheck={false} /></label>
            </div>
            <div><Submit>Save payment request</Submit></div>
          </ActionForm>
        </section>
      )}

      <section className="admin-section" aria-labelledby="ag-preview">
        <h2 id="ag-preview" className="type-h3">{a.status === 'draft' ? 'Preview of the saved draft' : 'The document'}</h2>
        <AgreementDoc a={a} company={{ legalName: company.legalName || SITE.name, city: company.city, country: company.country, taxId: company.taxId }} />
      </section>
    </>
  );
}
