import { listBotTeam, type BotMember } from '@/lib/admin/bot-team';
import type { MemberRow } from '@/lib/admin/db';
import { readCompany } from '@/lib/company';
import { SERVICES } from '@/lib/wa-services';
import { ActionForm, ConfirmSubmit, Submit } from '../ui';
import { deleteBotMemberAction, saveBotMemberAction } from './bot-actions';

const picked = (m?: BotMember): Set<string> => {
  try { const v: unknown = JSON.parse(m?.services ?? '[]'); return new Set(Array.isArray(v) ? v.map(String) : []); } catch { return new Set(); }
};

function MemberForm({ m }: { m?: BotMember }) {
  const mine = picked(m);
  return (
    <ActionForm action={saveBotMemberAction} className="admin-form" resetOnOk={!m}>
      <div className="admin-grid">
        <label className="field"><span>WhatsApp number <small>(digits with country code)</small></span>
          <input name="whatsapp" required inputMode="numeric" defaultValue={m?.whatsapp} readOnly={!!m} placeholder="919876543210" /></label>
        <label className="field"><span>Name</span><input name="name" maxLength={60} defaultValue={m?.name} placeholder="Roshan" /></label>
        <label className="field"><span>Status{m?.status_until ? <small> (until {m.status_until.slice(0, 16).replace('T', ' ')} UTC)</small> : null}</span>
          <select name="status" defaultValue={m?.status ?? 'free'}>
            <option value="free">Free</option><option value="busy">Busy: alerted after the others</option><option value="off">Off: not alerted</option>
          </select></label>
      </div>
      <fieldset className="admin-fieldset admin-checks"><legend>Gets these enquiries first</legend>
        {SERVICES.map((s) => (
          <label key={s.key} className="check"><input type="checkbox" name="services" value={s.key} defaultChecked={mine.has(s.key)} /> {s.title}</label>
        ))}
      </fieldset>
      <div className="admin-actions"><Submit>{m ? 'Save' : 'Add number'}</Submit></div>
    </ActionForm>
  );
}

/** Why a number in the list gets no alerts (null: it does). Only a Team profile that is active and verified is alerted; the list just holds its services and status. */
function notAlerted(m: BotMember, members: MemberRow[], studio: string): string | null {
  const digits = m.whatsapp.replace(/\D/g, '');
  if (studio && digits === studio) return 'this is the studio’s own WhatsApp number (Admin → Company)';
  const person = members.find((p) => (p.whatsapp ?? '').replace(/\D/g, '') === digits);
  if (!person) return 'no Team profile with this number';
  if ((person.is_active ?? 1) === 0) return `${person.name} is deactivated`;
  return null;
}

/** Admin → Team → WhatsApp alerts: who the bot tells first about each kind of enquiry. */
export async function BotAlerts({ members }: { members: MemberRow[] }) {
  const team = await listBotTeam().catch(() => [] as BotMember[]);      // before migration 0013: just the add form
  const studio = ((await readCompany().catch(() => null))?.whatsapp ?? '').replace(/\D/g, '');
  return (
    <section className="admin-section bot-alerts" aria-labelledby="bot-alerts">
      <h2 className="type-h3" id="bot-alerts">WhatsApp alerts</h2>
      <p className="admin-lead">
        Who the WhatsApp bot tells first about each kind of enquiry. If nobody replies in 10 minutes, the others get it
        too; upset or urgent clients reach everyone at once.
      </p>
      <details>
        <summary>Commands and limits</summary>
        <p className="muted">Each person can also message the bot “busy”, “busy 2h”, “off” or “free”. Only an active Team profile whose WhatsApp number is saved in Admin → Team gets enquiry alerts with the customer’s name and brief; this list only holds that person’s services and status. A number here without such a profile is never alerted, so a typed number cannot receive customer data. The studio’s own WhatsApp number is never alerted.</p>
      </details>
      {team.length === 0 ? <p className="admin-empty">No numbers added yet.</p> : (
        <ul className="admin-cards admin-list">
          {team.map((m) => (
            <li key={m.whatsapp} className="admin-card">
              <div className="admin-card-head">
                <strong>{m.name || m.whatsapp}</strong>
                {notAlerted(m, members, studio) && <span className="pill" role="status">Not alerted: {notAlerted(m, members, studio)}</span>}
                <form action={deleteBotMemberAction.bind(null, m.whatsapp)} className="admin-actions">
                  <ConfirmSubmit message={`Remove ${m.name || m.whatsapp} from the alert settings? A verified, active team member still gets alerts, with default settings.`}>Remove</ConfirmSubmit>
                </form>
              </div>
              <MemberForm m={m} />
            </li>
          ))}
        </ul>
      )}
      <h3>Add a number</h3>
      <MemberForm />
    </section>
  );
}
