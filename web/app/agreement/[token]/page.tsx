import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { AgreementDoc, ML_FONT } from '@/components/agreement/agreement-doc';
import { PdfDownload, SignForm } from '@/components/agreement/sign-form';
import { adminIdentity } from '@/lib/admin/auth';
import { GOOGLE_CLIENT_ID } from '@/lib/admin/google';
import { getByToken, googleNonce, istTime, markViewed, optionsOf } from '@/lib/agreements';
import { getEnv } from '@/lib/cf';

/** /agreement/<token>: a client's agreement (Admin → Agreements, lib/agreements.ts). No sign-in: the 43-character token IS
 *  the access, so this page is never cached (here, or by the Pages front door: cf-pages/_worker.js), never indexed, sends no
 *  referrer, and carries no site chrome, chat or analytics (components/layout/public-only.tsx `bare`). Unsigned: the document
 *  and the signing form. Signed: the same document with the signature, and the PDF. */
export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Agreement to sign',
  description: 'Open to read and sign your agreement with Legit Forge.',
  alternates: { canonical: null },
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

/** Link previews (WhatsApp fetches the link when it is pasted) and our own PDF render are not the client opening it. */
const NOT_A_READER = /bot|crawler|spider|preview|whatsapp|facebookexternalhit|slack|telegram|discord|skype/i;

export default async function AgreementPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const db = (await getEnv())?.DB;
  const a = db ? await getByToken(db, token) : null;
  if (!db || !a) notFound();
  const signed = a.status === 'signed';
  if (!signed && !a.viewed_at && !NOT_A_READER.test((await headers()).get('user-agent') ?? 'bot') && !(await adminIdentity())) {
    await markViewed(db, token).catch(() => {});          // "Viewed" in the admin is a courtesy, never a reason to fail the page
  }
  return (
    <div className={`agreement ${ML_FONT}`}>
      {signed ? (
        <section className="paper agreement-card agreement-done">
          <h2>Signed</h2>
          <p>{a.signer_name} signed this agreement on {istTime(a.signed_at!)}. This link keeps showing the signed copy; download it to keep one.</p>
          <PdfDownload token={token} />
        </section>
      ) : (
        <section className="paper agreement-card">
          <h2>Please read this agreement</h2>
          <p>To accept it, {a.require_google ? 'sign in with Google, ' : ''}fill in the form at the end and sign with your finger. You can download a PDF copy as soon as you have signed.</p>
          {a.body_ml && <p lang="ml">ഈ കരാർ മുഴുവനായി വായിക്കുക. സമ്മതമാണെങ്കിൽ താഴെയുള്ള ഫോമിൽ {a.require_google ? 'Google അക്കൗണ്ട് ഉപയോഗിച്ച് സൈൻ ഇൻ ചെയ്ത്, ' : ''}വിവരങ്ങൾ പൂരിപ്പിച്ച് വിരൽ കൊണ്ട് ഒപ്പിടുക. ഒപ്പിട്ട ഉടൻ PDF പകർപ്പ് ഡൗൺലോഡ് ചെയ്യാം.</p>}
        </section>
      )}
      <AgreementDoc a={a} />
      {!signed && (
        <SignForm token={token} question={a.choice_question} options={optionsOf(a)} ml={!!a.body_ml}
          google={a.require_google ? { clientId: GOOGLE_CLIENT_ID, nonce: googleNonce(a), allowedEmail: a.allowed_email } : null} />
      )}
    </div>
  );
}
