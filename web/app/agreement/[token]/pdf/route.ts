/** POST /agreement/<token>/pdf: the agreement as a PDF file. A signed one for anyone holding the link (rendered once, then
 *  kept in the private R2 bucket under agreements/, which app/media never serves); an unsigned one for a signed-in admin only
 *  (never kept: it would go stale the moment the client signs).
 *  Cloudflare's headless Chrome prints the agreement page itself (Browser Rendering, the BROWSER binding), so the PDF is the
 *  page's own print view: Malayalam, the rupee sign and the drawn signature included. POST, not GET: the Pages front door
 *  retries a slow GET (cf-pages/_worker.js), which would start a second browser, and link-preview bots only GET.
 *  Whenever a PDF cannot be made (no binding off Cloudflare, the free plan's 10 browser-minutes a day used up, the hourly
 *  cap in admitPdfRender) the answer is the page with ?print=1, where the visitor's own browser offers "Save as PDF". */

import { adminIdentity } from '@/lib/admin/auth';
import { admitPdfRender, getByToken } from '@/lib/agreements';
import { getEnv } from '@/lib/cf';

export const dynamic = 'force-dynamic';

const AGENT = 'LegitForge-agreement-pdf bot';              // the page does not count this visit as the client's (NOT_A_READER)
const why = (e: unknown) => (e instanceof Error ? e.message : 'unknown error');

/** The page at `url` printed to A4 PDF bytes (size and margins: @page in components/agreement/agreement.css), or null.
 *  One call on the binding, no browser session to drive: the least CPU on the free plan, and no second copy of
 *  @cloudflare/puppeteer in the bundle (importing it here too added 112 KiB gzip). `wrangler dev`'s local browser has no
 *  quickAction, so locally this is always null and the print dialog opens. */
async function render(browser: BrowserRun, url: string): Promise<ArrayBuffer | null> {
  try {
    const made = await browser.quickAction('pdf', {
      url, userAgent: AGENT, cacheTTL: 0,
      gotoOptions: { waitUntil: 'networkidle0', timeout: 30_000 },
      pdfOptions: { format: 'a4', preferCSSPageSize: true },
    });
    if (made.ok && (made.headers.get('content-type') ?? '').includes('application/pdf')) return await made.arrayBuffer();
    console.error('[agreement] pdf refused: status', made.status);
  } catch (e) { console.error('[agreement] pdf unavailable:', why(e)); }
  return null;
}

export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const env = await getEnv();
  const a = env?.DB ? await getByToken(env.DB, token) : null;
  const signed = a?.status === 'signed';
  if (!env || !a || (!signed && !(await adminIdentity()))) return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });

  const print = () => new Response(null, { status: 303, headers: { location: `/agreement/${token}?print=1`, 'cache-control': 'no-store' } });
  const name = `${a.title.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'agreement'}${signed ? '-signed' : ''}.pdf`;
  const file = (body: ArrayBuffer | ReadableStream) => new Response(body, {
    headers: {
      'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${name}"`,
      'cache-control': 'private, no-store', 'x-robots-tag': 'noindex', 'x-content-type-options': 'nosniff',
    },
  });
  const key = `agreements/${a.id}.pdf`;
  try {
    if (signed) {
      const kept = await env.MEDIA?.get(key);
      if (kept) return file(kept.body as unknown as ReadableStream);
    }
    // `next dev` has no page Cloudflare's browser could reach
    if (process.env.NODE_ENV === 'development' || !env.BROWSER || !(await admitPdfRender(env.DB, a.id))) return print();
    // the address this request came to (the site, or the Agreements app's own): where Cloudflare's browser finds the page
    const bytes = await render(env.BROWSER, `${new URL(req.url).origin}/agreement/${token}`);
    if (!bytes) return print();
    // not kept: the next download renders again, this one still gets its file
    if (signed) await env.MEDIA?.put(key, bytes, { httpMetadata: { contentType: 'application/pdf' } }).catch(() => console.error('[agreement] pdf not kept'));
    return file(bytes);
  } catch (e) {
    console.error('[agreement] pdf failed:', e instanceof Error ? e.message : 'unknown error');
    return print();
  }
}
