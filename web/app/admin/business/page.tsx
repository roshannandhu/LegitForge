import { requireAdmin } from '@/lib/admin/auth';
import { adminDb, listServicePackagesAdmin } from '@/lib/admin/db';
import { formatCurrency } from '@/lib/money';
import { ActionForm, Submit } from '../ui';
import { publishRateAction, publishTermsAction, teamPermissionAction } from './actions';

export default async function BusinessAdmin() {
  await requireAdmin();                            // every admin has the same access
  const db = await adminDb();
  // A missing migration must be shown as unavailable, never as zero customers or no quotes.
  let data;
  try {
    const [services,rates,projects,quotes,meetings,permissions,audit] = await Promise.all([
      db.prepare('SELECT key,title FROM service_catalog WHERE is_active=1 ORDER BY sort_order').all<{key:string;title:string}>(),
      db.prepare('SELECT id,service_key,component_name,base_amount,currency,amount_unit,version,approval_status,review_at FROM pricing_rules ORDER BY created_at DESC LIMIT 60').all<{id:string;service_key:string;component_name:string;base_amount:number;currency:string;amount_unit:'major'|'minor';version:number;approval_status:string;review_at:string|null}>(),
      db.prepare('SELECT p.id,p.title,p.service_key,p.status,c.display_name FROM customer_projects p JOIN customers c ON c.id=p.customer_id ORDER BY p.updated_at DESC LIMIT 40').all<{id:string;title:string;service_key:string;status:string;display_name:string|null}>(),
      db.prepare('SELECT id,version,status,total_amount,currency,amount_unit,delivery_status FROM quotations ORDER BY created_at DESC LIMIT 40').all<{id:string;version:number;status:string;total_amount:number;currency:string;amount_unit:'major'|'minor';delivery_status:string}>(),
      db.prepare('SELECT id,start_at,format,status FROM meeting_reservations ORDER BY start_at DESC LIMIT 30').all<{id:string;start_at:string;format:string;status:string}>(),
      db.prepare('SELECT whatsapp,role FROM team_permissions ORDER BY whatsapp').all<{whatsapp:string;role:string}>(),
      db.prepare('SELECT id,actor_role,action_type,target_id,created_at FROM audit_events ORDER BY id DESC LIMIT 30').all<{id:number;actor_role:string;action_type:string;target_id:string;created_at:string}>(),
    ]);
    data={services:services.results,rates:rates.results,projects:projects.results,quotes:quotes.results,meetings:meetings.results,permissions:permissions.results,audit:audit.results};
  } catch { return <><h1 className="type-h2">Business OS</h1><p role="alert">Business OS data is unavailable. Check D1 connectivity and migrations 0019, 0020 and 0022 before using these workflows.</p></>; }
  const packages = await listServicePackagesAdmin();
  const serviceOptions = data.services.map(s=><option key={s.key} value={s.key}>{s.title}</option>);
  return <>
    <h1 className="type-h2">Business OS</h1>
    <p className="admin-lead">Current CRM projects, quotations, bookings and approved commercial records. Quotation review and sending use the authorized WhatsApp /team commands.</p>
    <section className="admin-section"><h2 className="type-h3">Rates and approval history</h2>
      {!data.rates.length ? <p>No rates have been approved. Quotation estimates stay unavailable until rates and terms are approved.</p> : <ul className="admin-list">{data.rates.map(r=><li key={r.id}>{r.service_key} · {r.component_name} · {formatCurrency(r.base_amount,r.currency,r.amount_unit)} · v{r.version} · {r.approval_status} · review {r.review_at || 'missing'}</li>)}</ul>}
      <ActionForm action={publishRateAction} className="admin-form">
        <label className="field">Service<select name="service" required>{serviceOptions}</select></label>
        <label className="field">Component key<input name="component" pattern="[a-z][a-z0-9_]*" maxLength={64} placeholder="base_site" required /></label>
        <label className="field">Customer-facing name<input name="name" maxLength={120} required /></label>
        <label className="field">Amount in currency units<input name="amount" type="number" min="0" step="0.01" required /></label>
        <label className="field">Currency<input name="currency" pattern="[A-Z]{3}" maxLength={3} defaultValue="INR" required /></label>
        <label className="field">Billing<select name="rate_type"><option value="fixed">Fixed</option><option value="add_on">Add-on</option><option value="monthly_subscription">Monthly</option><option value="per_page">Per page</option><option value="per_screen">Per screen</option></select></label>
        <label className="field">Approved tax percentage<input name="tax_percent" type="number" min="0" max="100" step="0.01" required /></label>
        <label className="field">Approval source / reference<input name="source" maxLength={500} required /></label>
        <label className="field">Effective date (IST)<input name="effective" type="date" required /></label>
        <label className="field">Review date (IST)<input name="review" type="date" required /></label>
        <label className="check"><input name="approved" type="checkbox" required /> I approve this new rate version for customer estimates.</label><Submit>Publish approved rate</Submit>
      </ActionForm>
    </section>
    <section className="admin-section"><h2 className="type-h3">Commercial terms</h2><ActionForm action={publishTermsAction} className="admin-form">
      <label className="field">Service<select name="service" required>{serviceOptions}</select></label>
      <label className="field">Tax applies<select name="tax_applicable" required defaultValue=""><option value="" disabled>Choose explicitly</option><option value="yes">Yes</option><option value="no">No</option></select></label>
      <label className="field">Tax percentage (enter zero if not applicable)<input name="tax_percent" type="number" min="0" max="100" step="0.01" required /></label>
      <label className="field">Tax label<input name="tax_label" maxLength={40} /></label>
      <label className="field">Quotation validity in days<input name="validity" type="number" min="1" max="365" required /></label>
      <label className="field">Warranty days (optional)<input name="warranty" type="number" min="0" /></label>
      <label className="field">Approved terms, payment instructions and exclusions (one per line)<textarea name="terms" maxLength={6000} required /></label>
      <label className="field">Approval source<input name="source" maxLength={500} required /></label>
      <label className="field">Effective date (IST)<input name="effective" type="date" required /></label>
      <label className="field">Review date (IST)<input name="review" type="date" required /></label>
      <label className="check"><input name="approved" type="checkbox" required /> I approve these commercial terms.</label><Submit>Publish approved terms</Submit>
    </ActionForm></section>
    <section className="admin-section"><h2 className="type-h3">Service packages</h2><p>Read-only. Any active team admin changes packages over WhatsApp through the business assistant (a request, then a confirm step); published packages are what customers may be quoted.</p>
      {!packages.length ? <p>No service packages recorded.</p> : <ul className="admin-list">{packages.map(k=><li key={k.id}>{k.name} · {k.service_key} · {k.tier} · {formatCurrency(k.min_price,k.currency)}–{formatCurrency(k.max_price,k.currency)} · {k.is_published ? 'published' : 'not published'} · {k.approval_status} · v{k.version} · approved by {k.approved_by} · updated {k.updated_at}</li>)}</ul>}
    </section>
    <section className="admin-section"><h2 className="type-h3">Customer projects</h2><ul className="admin-list">{data.projects.map(p=><li key={p.id}>{p.id} · {p.display_name || 'Customer'} · {p.title} · {p.status}</li>)}</ul>{!data.projects.length && <p>No customer projects recorded.</p>}</section>
    <section className="admin-section"><h2 className="type-h3">Quotation and PDF history</h2><ul className="admin-list">{data.quotes.map(q=><li key={q.id}>{q.id} v{q.version} · {formatCurrency(q.total_amount,q.currency,q.amount_unit)} · {q.status} · transport {q.delivery_status}</li>)}</ul>{!data.quotes.length && <p>No quotations recorded.</p>}</section>
    <section className="admin-section"><h2 className="type-h3">Meetings</h2><ul className="admin-list">{data.meetings.map(m=><li key={m.id}>{m.id} · {new Intl.DateTimeFormat('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'}).format(new Date(m.start_at))} IST · {m.format} · {m.status}</li>)}</ul>{!data.meetings.length && <p>No meetings recorded.</p>}</section>
    <section className="admin-section"><h2 className="type-h3">Operational roles</h2><p>Legacy records: these roles no longer change anything on WhatsApp. Every verified, active Admin → Team member has the same access there (business assistant, team commands, customer management, meetings, quote and campaign approval, the safe /dev commands).</p><ul>{data.permissions.map(p=><li key={p.whatsapp}>{p.whatsapp} · {p.role}</li>)}</ul><ActionForm action={teamPermissionAction} className="admin-form"><label className="field">WhatsApp phone with country code<input name="phone" inputMode="tel" pattern="\+?[0-9]{10,15}" required /></label><label className="field">Role<select name="role"><option value="viewer">Viewer</option><option value="sales">Sales</option><option value="pm">Project manager</option><option value="marketing">Marketing</option><option value="admin">Admin</option></select></label><Submit>Save role</Submit></ActionForm></section>
    <section className="admin-section"><h2 className="type-h3">Recent audit events</h2><ul className="admin-list">{data.audit.map(a=><li key={a.id}>{a.created_at} · {a.actor_role} · {a.action_type} · {a.target_id}</li>)}</ul></section>
  </>;
}
