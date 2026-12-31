import { requireAdmin } from '@/lib/admin/auth';
import { adminDb } from '@/lib/admin/db';
import { istTime, listAgreements, type AgreementRow } from '@/lib/agreements';
import { createAgreementAction } from './actions';
import { Refresh, Submit } from '../ui';

const STATUS = (a: AgreementRow) =>
  a.status === 'signed' ? 'Signed' : a.status === 'void' ? 'Void' : a.status === 'draft' ? 'Draft' : a.viewed_at ? 'Opened, not signed' : 'Sent, not opened';

/** Admin → Agreements: write a client agreement, send its link, the client signs on their phone and downloads the PDF
 *  (lib/agreements.ts). The list refreshes itself, so a signature shows without a reload. */
export default async function AdminAgreements() {
  await requireAdmin();
  // the Worker can be live a moment before migration 0028 is applied
  const rows = await listAgreements(await adminDb()).catch(() => null);
  return (
    <>
      <Refresh seconds={30} />
      <h1 className="type-h2">Agreements</h1>
      <p className="admin-lead">Write an agreement, send the client its link, and they sign it on their phone and download the PDF. Once sent, the text is frozen; once signed, it can never be edited or deleted.</p>
      <form action={createAgreementAction}><Submit pending="Creating…">New agreement</Submit></form>

      <section className="admin-section" aria-labelledby="ag-h">
        <h2 id="ag-h" className="type-h3">All agreements</h2>
        {rows === null ? <p className="admin-note">The agreements table is not in the database yet: apply migration 0028.</p>
          : rows.length === 0 ? <p className="admin-empty">None yet.</p> : (
            <div className="admin-table-wrap">
              <table className="admin-table is-stacked">
                <thead><tr><th scope="col">Agreement</th><th scope="col">Status</th><th scope="col">Sent</th><th scope="col">Signed by</th><th scope="col">Option marked</th></tr></thead>
                <tbody>
                  {rows.map((a) => (
                    <tr key={a.id}>
                      <td data-label="Agreement"><div className="admin-cell"><a className="text-link" href={`/admin/agreements/${a.id}`}>{a.title}</a><span className="muted">{a.client_name || 'No client yet'}</span></div></td>
                      <td data-label="Status"><span className={`pill${a.status === 'signed' ? ' is-on' : ''}`}>{STATUS(a)}</span></td>
                      <td data-label="Sent">{a.sent_at ? <span className="muted">{istTime(a.sent_at)}</span> : null}</td>
                      <td data-label="Signed by">{a.signed_at ? <div className="admin-cell"><span>{a.signer_name}</span>{a.signer_google_email && <span className="muted">{a.signer_google_email}</span>}<span className="muted">{istTime(a.signed_at)}</span></div> : null}</td>
                      <td data-label="Option marked">{a.signer_choice}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </section>
    </>
  );
}
