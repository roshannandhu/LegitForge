import { requireAdmin } from '@/lib/admin/auth';
import { GithubConnect } from './github-connect';

/** Where GitHub sends an admin back after "Create GitHub App" (the manifest's redirect_url):
 *  ?code=…&state=…. GithubConnect finishes the handshake (connectGithubAppAction). */
export default async function AdminGithub({ searchParams }: { searchParams: Promise<{ code?: string; state?: string }> }) {
  await requireAdmin();                            // each page checks too: a layout can be skipped
  const { code = '', state = '' } = await searchParams;
  return <GithubConnect code={code} state={state} />;      // its own h1: it says when the link failed
}
