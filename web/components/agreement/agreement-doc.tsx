import { Noto_Sans_Malayalam } from 'next/font/google';
import { CoinMark } from '@/components/ui/icons';
import { issuerOf, istTime, optionsOf, parseBody, type AgreementRow, type Issuer } from '@/lib/agreements';
import './agreement.css';

/** Malayalam for the agreement only (the site's Anybody subset is Latin): a phone has its own Malayalam font, but Cloudflare's
 *  headless Chrome, which prints the PDF from this same page, is not documented to. Not preloaded: only these routes carry it. */
const malayalam = Noto_Sans_Malayalam({ subsets: ['malayalam'], variable: '--font-ml', display: 'swap', preload: false, adjustFontFallback: false, fallback: ['sans-serif'] });
/** Put on the wrapper of anything that shows Malayalam beside the document (the signing form). */
export const ML_FONT = malayalam.variable;

function Body({ text }: { text: string }) {
  return (
    <div className="agreement-body">
      {parseBody(text).map((b, i) => (b.h ? <h2 key={i}>{b.text}</h2> : <p key={i}>{b.text}</p>))}
    </div>
  );
}

/** The agreement as a sheet of paper: the ONE renderer for the client's page, its print view, the PDF (headless Chrome prints
 *  this page) and the admin's preview. Text is rendered as text: nothing an admin or a signer typed is ever treated as HTML.
 *  `company`: our details for a draft's preview; a sent agreement shows the snapshot it was sent with. */
export function AgreementDoc({ a, company }: { a: AgreementRow; company?: Issuer }) {
  const issuer = issuerOf(a) ?? company ?? { legalName: 'Legit Forge', city: '', country: '', taxId: '' };
  const options = optionsOf(a);
  const signed = a.status === 'signed';
  const place = [issuer.city, issuer.country].filter(Boolean).join(', ');
  return (
    <article className={`paper agreement-doc ${ML_FONT}`} data-status={a.status}>
      <header className="agreement-head">
        <CoinMark className="agreement-mark" />
        <div className="agreement-from">
          <p className="agreement-brand">{issuer.legalName}</p>
          <p>{place}{issuer.taxId ? `${place ? ' · ' : ''}GSTIN ${issuer.taxId}` : ''}</p>
        </div>
        <p className="agreement-ref">
          Agreement {a.id.slice(0, 8).toUpperCase()}<br />
          {a.sent_at ? `Issued ${istTime(a.sent_at)}` : 'Draft: not sent yet'}
        </p>
      </header>

      <h1 className="agreement-title">{a.title}</h1>
      <p className="agreement-parties">Between <strong>{issuer.legalName}</strong> and <strong>{a.client_name}</strong>.</p>

      <Body text={a.body} />
      {a.body_ml && <div lang="ml" className="agreement-ml"><Body text={a.body_ml} /></div>}

      {options.length > 0 && (
        <section className="agreement-choice">
          <h2>{a.choice_question || 'Please choose one'}</h2>
          <ul>
            {options.map((o) => {
              const on = signed && o === a.signer_choice;
              return (
                <li key={o} data-on={on ? '' : undefined}>
                  <span className="agreement-box" aria-hidden="true">{on && <svg viewBox="0 0 16 16"><path d="M3 8.5l3.2 3.2L13 4.5" /></svg>}</span>
                  <span>{o}{on && <span className="sr-only"> (marked by the signer)</span>}</span>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section className="agreement-signs">
        <div>
          <h2>For {issuer.legalName}</h2>
          {/* eslint-disable-next-line @next/next/no-img-element -- a checked data URL kept with the agreement (validImage) */}
          {a.issuer_seal && <img className="agreement-sig-img" src={a.issuer_seal} alt={`Seal or signature of ${issuer.legalName}`} />}
          {/* a person is named only when the admin chose to; otherwise the company signs under its own name */}
          <p className="agreement-typed">{a.issuer_name && a.issuer_name !== issuer.legalName ? a.issuer_name : issuer.legalName}</p>
          {a.issuer_title && <p>{a.issuer_title}</p>}
          <p>{a.sent_at ? `Signed electronically on ${istTime(a.sent_at)}` : 'Signs when this agreement is sent'}</p>
        </div>
        <div>
          <h2>For {a.client_name}</h2>
          {signed ? (
            <>
              {a.signature_image
                // eslint-disable-next-line @next/next/no-img-element -- the signer's photo, a checked data URL (validImage)
                ? <img className="agreement-sig-img" src={a.signature_image} alt={`Signature of ${a.signer_name}`} />
                : <svg className="agreement-sig" viewBox="0 0 600 200" role="img" aria-label={`Signature of ${a.signer_name}`}><path d={a.signature_path ?? ''} /></svg>}
              <p className="agreement-typed">{a.signer_name}</p>
              <p>{[a.signer_title, a.signer_phone && `Phone ${a.signer_phone}`].filter(Boolean).join(' · ')}</p>
              {a.signer_google_email && <p>Google account {a.signer_google_email}</p>}
              <p>Signed electronically on {istTime(a.signed_at!)}</p>
            </>
          ) : <p className="agreement-pending">Not signed yet</p>}
        </div>
      </section>

      {signed && (
        <footer className="agreement-audit">
          <h2>Signing record</h2>
          <dl>
            <dt>Signed by</dt><dd>{a.signer_name}{a.signer_title ? `, ${a.signer_title}` : ''}</dd>
            <dt>Phone</dt><dd>{a.signer_phone}</dd>
            {a.signer_google_email && <><dt>Google account</dt><dd>{a.signer_google_name ? `${a.signer_google_name}, ` : ''}{a.signer_google_email} (signed in with Google; the email is verified by Google)</dd></>}
            {a.signer_choice && <><dt>Option marked</dt><dd>{a.signer_choice}</dd></>}
            <dt>Signature</dt><dd>{a.signature_image ? 'A photo added by the signer' : 'Drawn on the screen by the signer'}</dd>
            <dt>Date and time</dt><dd>{istTime(a.signed_at!)}</dd>
            <dt>IP address</dt><dd>{a.signer_ip ?? 'Not recorded'}</dd>
            {a.signer_place && <><dt>Place (from the IP address)</dt><dd>{a.signer_place}</dd></>}
            <dt>Device</dt><dd>{a.signer_ua ?? 'Not recorded'}</dd>
            <dt>Document fingerprint (SHA-256)</dt><dd>{a.body_sha256}</dd>
            <dt>Agreement ID</dt><dd>{a.id}</dd>
          </dl>
        </footer>
      )}
    </article>
  );
}
