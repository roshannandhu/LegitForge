'use client';

/** Google's own sign-in button (Google Identity Services, loaded on this page only). Google gives
 *  the browser a signed ID token; POST /api/admin/session checks it and signs the admin in.
 *  Nothing here decides who gets in: the server does (lib/admin/auth.ts). */

import Script from 'next/script';
import { useCallback, useEffect, useRef, useState } from 'react';

type Gis = {
  initialize(o: {
    client_id: string;
    nonce?: string;
    callback: (r: { credential: string }) => void;
    auto_select?: boolean;
    itp_support?: boolean;
    ux_mode?: 'popup';
  }): void;
  renderButton(el: HTMLElement, o: Record<string, string | number>): void;
  disableAutoSelect(): void;
};
declare global {
  interface Window {
    google?: { accounts: { id: Gis } };
    handleGoogleSignIn?: (r: { credential: string }) => void;
  }
}

export function GoogleSignIn({ clientId }: { clientId: string }) {
  const slot = useRef<HTMLDivElement>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const initializedRef = useRef(false);
  const initializingRef = useRef(false);

  const onCredential = useCallback(async ({ credential }: { credential: string }) => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch('/api/admin/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ credential }),
      });
      if (res.ok) {
        location.replace('/admin');
        return;
      }
      setBusy(false);
      setMsg(res.status === 403 ? 'That Google account isn’t allowed into this admin.' : 'Sign-in didn’t work. Try again.');
      window.google?.accounts?.id?.disableAutoSelect();
    } catch {
      setBusy(false);
      setMsg('Connection error. Please try again.');
    }
  }, []);

  const initGis = useCallback(async () => {
    if (initializedRef.current || initializingRef.current) return true;
    const gis = window.google?.accounts?.id;
    const container = slot.current;
    if (!gis || !container) return false;

    initializingRef.current = true;
    try {
      // Fetch fresh nonce and set NONCE_COOKIE via /api/admin/session
      const sessionRes = await fetch('/api/admin/session', { cache: 'no-store' });
      if (!sessionRes.ok) throw new Error('Failed to get session nonce');
      const { nonce } = (await sessionRes.json()) as { nonce: string };

      gis.initialize({
        client_id: clientId,
        nonce,
        auto_select: false,
        itp_support: true,
        ux_mode: 'popup',
        callback: onCredential,
      });

      // Render button directly into the empty slot container
      gis.renderButton(container, {
        type: 'standard',
        theme: 'outline',
        size: 'large',
        text: 'signin_with',
        shape: 'pill',
        logo_alignment: 'left',
        width: 280,
      });

      initializedRef.current = true;
      setReady(true);
      return true;
    } catch (e) {
      console.warn('[google-sign-in] init error', e);
      initializingRef.current = false;
      return false;
    }
  }, [clientId, onCredential]);

  useEffect(() => {
    let mounted = true;
    let timer: ReturnType<typeof setInterval>;

    const tryInit = async () => {
      if (!mounted || initializedRef.current || initializingRef.current) return;
      const success = await initGis();
      if (success && timer) {
        clearInterval(timer);
      }
    };

    void tryInit();
    timer = setInterval(() => {
      void tryInit();
    }, 300);

    const timeout = setTimeout(() => {
      if (!initializedRef.current && mounted) {
        setTimedOut(true);
        clearInterval(timer);
      }
    }, 12_000);

    return () => {
      mounted = false;
      clearInterval(timer);
      clearTimeout(timeout);
    };
  }, [initGis]);

  return (
    <>
      <Script
        src="https://accounts.google.com/gsi/client"
        strategy="afterInteractive"
        onLoad={() => void initGis()}
        onReady={() => void initGis()}
      />
      <div style={{ minHeight: '44px', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
        {!ready && !timedOut && (
          <div style={{ color: 'var(--text-dim, #888)', fontSize: '0.9rem', padding: '10px 0' }}>
            Loading Google Sign-In...
          </div>
        )}
        {/* slot container MUST remain strictly empty of React children so React never reconciles GIS elements */}
        <div ref={slot} className="admin-google" aria-busy={busy} />
      </div>

      {timedOut && !ready && (
        <div style={{ marginTop: '0.75rem', textAlign: 'center' }}>
          <p className="admin-msg is-error" role="alert" style={{ margin: '0 0 0.5rem 0' }}>
            Google Sign-In is taking longer than expected.
          </p>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ fontSize: '0.85rem', padding: '0.4rem 0.8rem' }}
            onClick={() => {
              setTimedOut(false);
              initializedRef.current = false;
              initializingRef.current = false;
              void initGis();
            }}
          >
            Retry Loading Button
          </button>
        </div>
      )}

      {msg && <p className="admin-msg is-error" role="alert">{msg}</p>}
    </>
  );
}
