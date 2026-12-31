'use client';

import { usePathname } from 'next/navigation';

/** Pages with no public site around them: the admin (its own bar, app/admin/layout.tsx) and a client's agreement
 *  (app/agreement/[token]: a document, at a secret address). No header, footer, embers, smooth scrolling, chat or analytics. */
export const bare = (path: string) => /^\/(admin|agreement)(\/|$)/.test(path);

/** The public site's chrome (header, footer, embers, smooth scrolling). Like ChatBubble and Analytics. */
export function PublicOnly({ children }: { children: React.ReactNode }) {
  return bare(usePathname()) ? null : children;
}
