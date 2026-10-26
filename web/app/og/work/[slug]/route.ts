/** GET /og/work/<slug> — the drawn share card for the placeholder case studies, static at
 *  build (lib/og.tsx reads its fonts at build time only). Projects published from the admin
 *  share their uploaded cover instead (app/work/[slug]/page.tsx), so nothing renders on
 *  Workers. Projects come from lib/work.ts: at build that is nothing (or the placeholders with
 *  SHOW_PLACEHOLDERS=1), so production builds emit no cards and the page uses the site card. */

import { ogImage } from '@/lib/og';
import { getProject, getProjects } from '@/lib/work';

export const dynamic = 'force-static';
export const dynamicParams = false;
export const generateStaticParams = async () => (await getProjects()).map((p) => ({ slug: p.slug }));

export async function GET(_: Request, { params }: { params: Promise<{ slug: string }> }) {
  const p = await getProject((await params).slug);
  return ogImage({ label: 'Case study', title: p ? [p.title, [p.resultValue, p.resultLabel].filter(Boolean).join(' ')].filter(Boolean).join(': ') : 'Our work' });
}
