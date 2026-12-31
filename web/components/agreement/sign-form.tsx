'use client';

/** The client's side of an agreement (app/agreement/[token]): the signing form while it is unsigned, the PDF button after.
 *  No library: the signature is drawn in an inline SVG with pointer events and sent as its path (M/L whole numbers on a
 *  600 x 200 grid), which the server checks character by character (lib/agreements.ts validSignature).
 *  When the agreement asks for it, the signer first signs in with Google (Google's own button, as on /admin/sign-in): the
 *  ID token goes with the form and the SERVER checks it; what is shown here from the token is only for the signer to see. */

import Script from 'next/script';
import { useCallback, useEffect, useRef, useState } from 'react';

const W = 600, H = 200, MAX = 19_000;
const MAX_PHOTO = 150_000;                                // lib/agreements.ts MAX_IMAGE (that file is server-only)

/** A photo of a signature or seal (the signer's, or ours in the admin). The browser shrinks it to a small JPEG, at most
 *  800 x 400, and keeps it in a hidden field as a data URL: no upload step and no file store. The server checks it again
 *  (lib/agreements.ts validImage). */
export function PhotoInput({ name, initial = '', label, onChange }: { name: string; initial?: string; label: React.ReactNode; onChange?: (photo: string) => void }) {
  const [photo, setPhoto] = useState(initial);
  const [error, setError] = useState('');
  const set = (v: string) => { setPhoto(v); onChange?.(v); };
  async function pick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';                                  // the same photo can be picked again after "Remove"
    if (!file) return;
    try {
      const bmp = await createImageBitmap(file);
      const k = Math.min(1, 800 / bmp.width, 400 / bmp.height);
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(bmp.width * k));
      c.height = Math.max(1, Math.round(bmp.height * k));
      const ctx = c.getContext('2d');
      if (!ctx) throw new Error('no canvas');
      ctx.fillStyle = 'white';                            // a see-through PNG would turn black as a JPEG
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(bmp, 0, 0, c.width, c.height);
      let url = '';
      for (const quality of [0.85, 0.6, 0.4]) { url = c.toDataURL('image/jpeg', quality); if (url.length <= MAX_PHOTO) break; }
      if (!url.startsWith('data:image/jpeg') || url.length > MAX_PHOTO) throw new Error('too large');
      setError('');
      set(url);
    } catch { setError('We could not use that photo. Please try another one (a JPEG or PNG picture).'); }
  }
  return (
    <div className="agreement-photo">
      <input type="hidden" name={name} value={photo} />
      {/* eslint-disable-next-line @next/next/no-img-element -- a data URL the browser just made */}
      {photo && <img src={photo} alt="The photo you added" />}
      <label className="agreement-upload"><span>{label}</span><input type="file" accept="image/png,image/jpeg" onChange={pick} /></label>
      {photo && <button type="button" className="agreement-link" onClick={() => set('')}>Remove the photo</button>}
      {error && <p className="agreement-error" role="alert">{error}</p>}
    </div>
  );
}

/** The name and email inside a Google ID token, for display only (the server verifies the token itself). */
function shown(jwt: string): { name: string; email: string } {
  try {
    const p = jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const c = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(p.padEnd(Math.ceil(p.length / 4) * 4, '=')), (ch) => ch.charCodeAt(0)))) as { name?: unknown; email?: unknown };
    return { name: typeof c.name === 'string' ? c.name : '', email: typeof c.email === 'string' ? c.email : '' };
  } catch { return { name: '', email: '' }; }
}

export function SignForm({ token, question, options, ml, google }: {
  token: string; question: string | null; options: string[]; ml: boolean;
  /** Set when the signer must sign in with Google: our client ID, this agreement's nonce, and the one account allowed (if any). */
  google: { clientId: string; nonce: string; allowedEmail: string | null } | null;
}) {
  const [d, setD] = useState('');
  const [photo, setPhoto] = useState('');                 // a photo of the signature, instead of drawing one
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [credential, setCredential] = useState('');
  const drawing = useRef(false);
  const last = useRef('');
  const slot = useRef<HTMLDivElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const started = useRef(false);
  const who = credential ? shown(credential) : null;

  const startGoogle = useCallback(() => {
    const gis = window.google?.accounts?.id;
    if (!google || !gis || !slot.current || started.current) return;
    started.current = true;
    gis.initialize({
      client_id: google.clientId, nonce: google.nonce, auto_select: false, itp_support: true, ux_mode: 'popup',
      callback: (r) => {
        setCredential(r.credential);
        setError('');
        const name = shown(r.credential).name;
        if (name && nameInput.current && !nameInput.current.value) nameInput.current.value = name;
      },
    });
    gis.renderButton(slot.current, { type: 'standard', theme: 'outline', size: 'large', text: 'signin_with', shape: 'pill', logo_alignment: 'left', width: 280 });
  }, [google]);
  useEffect(() => { startGoogle(); }, [startGoogle]);     // Google's script was already on the page

  const at = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const n = (v: number, max: number) => Math.max(0, Math.min(max, Math.round(v)));
    return `${n(((e.clientX - r.left) / r.width) * W, W)} ${n(((e.clientY - r.top) / r.height) * H, H)}`;
  };
  const add = (cmd: string, p: string) => { last.current = p; setD((now) => (now.length > MAX ? now : now + cmd + p)); };
  const down = (e: React.PointerEvent<SVGSVGElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    drawing.current = true;
    const p = at(e);
    add(`M${p}L`, p);                                    // a tap leaves a dot: every stroke has at least one line
    setError('');
  };
  const move = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!drawing.current) return;
    const p = at(e);
    if (p !== last.current) add('L', p);
  };
  const up = () => { drawing.current = false; };

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    if (google && !credential) { setError('Please sign in with Google first (step 1).'); return; }
    if (!photo && (d.match(/[ML]/g) ?? []).length < 8) { setError('Please draw your signature in the box, or add a photo of it.'); return; }
    const data = new FormData(e.currentTarget);             // carries the photo, when there is one (PhotoInput's hidden field)
    data.set('signature', photo ? '' : d);
    if (google) data.set('google', credential);
    setBusy(true);
    setError('');
    try {
      const res = await fetch(`/agreement/${token}/sign`, { method: 'POST', body: data, headers: { accept: 'application/json' } });
      if (res.ok || res.status === 409) { location.replace(location.pathname); return; }   // signed (or already was): show the signed copy, from the top
      const answer = await res.json().catch(() => null) as { error?: string; message?: string } | null;
      if (answer?.error === 'google') setCredential('');                                  // Google's token lasts an hour: sign in again
      setError(answer?.message ?? 'We could not save your signature. Please try again.');
    } catch {
      setError('No connection. Please check your internet and try again.');
    }
    setBusy(false);
  }

  const hint = (text: string) => (ml ? <span lang="ml" className="agreement-hint">{text}</span> : null);
  const wrongAccount = !!(who && google?.allowedEmail && who.email.toLowerCase() !== google.allowedEmail.toLowerCase());
  return (
    <form className="paper agreement-card agreement-sign" onSubmit={submit}>
      <h2>Sign this agreement {hint('ഈ കരാറിൽ ഒപ്പിടുക')}</h2>

      {google && (
        <div className="agreement-field">
          <Script src="https://accounts.google.com/gsi/client" strategy="afterInteractive" onLoad={startGoogle} onReady={startGoogle} />
          <span>1. Sign in with Google {hint('ആദ്യം Google അക്കൗണ്ട് ഉപയോഗിച്ച് സൈൻ ഇൻ ചെയ്യുക')}</span>
          {google.allowedEmail && <p className="agreement-note">Use the Google account {google.allowedEmail}.</p>}
          {who && (
            <p className={`agreement-google${wrongAccount ? ' is-wrong' : ''}`} role="status">
              Signed in as <strong>{who.name || who.email}</strong>{who.name ? ` (${who.email})` : ''}.{wrongAccount ? ` This agreement needs ${google.allowedEmail}.` : ''}{' '}
              <button type="button" className="agreement-link" onClick={() => setCredential('')}>Use another account</button>
            </p>
          )}
          <div ref={slot} className="agreement-google-button" hidden={!!who} />
          <p className="agreement-note">Your Google name and email address are kept with your signature, as proof of who signed.</p>
        </div>
      )}

      {options.length > 0 && (
        <fieldset className="agreement-options">
          <legend>{question || 'Please choose one'} {hint('ഒന്ന് തിരഞ്ഞെടുക്കുക')}</legend>
          {options.map((o) => (
            <label key={o} className="agreement-option"><input type="radio" name="choice" value={o} required /><span>{o}</span></label>
          ))}
        </fieldset>
      )}

      <label className="agreement-field"><span>Your full name {hint('പൂർണ്ണമായ പേര്')}</span>
        <input ref={nameInput} name="name" required minLength={2} maxLength={120} autoComplete="name" /></label>
      <label className="agreement-field"><span>Designation (optional) {hint('പദവി (നിർബന്ധമില്ല)')}</span>
        <input name="title" maxLength={120} autoComplete="organization-title" placeholder="Owner" /></label>
      <label className="agreement-field"><span>Phone number {hint('ഫോൺ നമ്പർ')}</span>
        <input name="phone" type="tel" inputMode="tel" required minLength={8} maxLength={20} autoComplete="tel" /></label>

      <div className="agreement-field">
        {!photo && (
          <>
            <div className="agreement-pad-row">
              <span id="pad-label">Draw your signature with your finger {hint('വിരൽ കൊണ്ട് ഇവിടെ ഒപ്പിടുക')}</span>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setD(''); last.current = ''; }}>Clear</button>
            </div>
            <svg className="agreement-pad" viewBox={`0 0 ${W} ${H}`} role="img" aria-labelledby="pad-label"
              onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
              <path d={d} />
            </svg>
          </>
        )}
        <PhotoInput name="signature_image" onChange={(p) => { setPhoto(p); setError(''); }}
          label={photo
            ? <>Your signature photo. To change it, choose another: {hint('ഇതാണ് നിങ്ങളുടെ ഒപ്പിന്റെ ഫോട്ടോ. മാറ്റണമെങ്കിൽ മറ്റൊന്ന് തിരഞ്ഞെടുക്കുക')}</>
            : <>Or add a photo of your signature or seal {hint('അല്ലെങ്കിൽ ഒപ്പിന്റെയോ സീലിന്റെയോ ഫോട്ടോ ചേർക്കുക')}</>} />
      </div>

      <label className="agreement-option agreement-consent">
        <input type="checkbox" name="consent" value="yes" required />
        <span>I have read this agreement and I agree to it. {hint('ഈ കരാർ ഞാൻ വായിച്ചു മനസ്സിലാക്കി; ഇതിനോട് യോജിക്കുന്നു.')}</span>
      </label>

      {error && <p className="agreement-error" role="alert">{error}</p>}
      <button type="submit" className="btn btn-primary" disabled={busy} aria-busy={busy}>{busy ? 'Saving your signature…' : 'Sign agreement'}</button>
      <p className="agreement-note">With your signature we record the date and time, your IP address, the city it points to and your device{google ? ', and the Google account you signed in with' : ''}, as proof of signing. You can download a PDF copy straight after.</p>
    </form>
  );
}

/** The signed copy as a PDF: a plain form POST (the server answers with the file, or sends the page back with ?print=1 when
 *  it cannot render one, and the browser's own "Save as PDF" opens instead). */
export function PdfDownload({ token, label = 'Download PDF' }: { token: string; label?: string }) {
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (new URLSearchParams(location.search).has('print')) window.print(); }, []);
  return (
    <div className="agreement-tools">
      <form method="post" action={`/agreement/${token}/pdf`} onSubmit={() => { setBusy(true); setTimeout(() => setBusy(false), 12_000); }}>
        <button type="submit" className="btn btn-primary" aria-busy={busy}>{busy ? 'Preparing your PDF…' : label}</button>
      </form>
      <button type="button" className="btn btn-ghost" onClick={() => window.print()}>Print</button>
    </div>
  );
}
