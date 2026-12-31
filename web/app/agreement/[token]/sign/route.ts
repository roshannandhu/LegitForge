/** POST /agreement/<token>/sign: the client signs (lib/agreements.ts handleSign: once, at most 64 KB, JSON answers).
 *  When the agreement asks for Google sign-in, the form carries Google's ID token: checked here exactly as the admin's
 *  sign-in is (Google's keys, our client ID, a verified email), with the agreement's own nonce. */

import { getCloudflareContext } from '@opennextjs/cloudflare';
import { verifyGoogleIdToken } from '@/lib/admin/auth';
import { handleSign, type VerifyGoogle } from '@/lib/agreements';
import { getEnv } from '@/lib/cf';

export const dynamic = 'force-dynamic';

const verifyGoogle: VerifyGoogle = async (credential, nonce) => {
  const who = await verifyGoogleIdToken(credential, nonce);
  if (!who) return null;
  let name: string | null = null;
  try {
    // the token's signature is checked above, so its own "name" claim can be read
    const payload = credential.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(payload.padEnd(Math.ceil(payload.length / 4) * 4, '=')), (c) => c.charCodeAt(0)))) as { name?: unknown };
    if (typeof claims.name === 'string') name = claims.name;
  } catch { /* the name is a courtesy; the verified email and id are what count */ }
  return { ...who, name };
};

/** Where Cloudflare places the signer's IP address ("Kozhikode, Kerala, IN"): kept with the signature. Null off Cloudflare. */
async function place(): Promise<string | null> {
  try {
    const cf = (await getCloudflareContext({ async: true })).cf;
    return [cf?.city, cf?.region, cf?.country].filter((p) => typeof p === 'string' && p).join(', ') || null;
  } catch { return null; }
}

export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  return handleSign(req, (await getEnv())?.DB, (await params).token, { verifyGoogle, place: await place() });
}
