import { requireAdmin } from '@/lib/admin/auth';
import { notFound } from 'next/navigation';
import { getMember, projectTitles } from '@/lib/admin/db';
import { teamFromDb } from '@/lib/team';
import { deleteMemberAction, regenerateCardAction, removeMemberPhotoAction, saveMemberAction, saveMemberGoogleAction, unlinkMemberGoogleAction } from '../../actions';
import { ActionButton, ActionForm, Submit } from '../../ui';
import { ImageManager } from '../../projects/[id]/image-manager';

const parse = (s: string): string[] => { try { return JSON.parse(s); } catch { return []; } };

export default async function EditMember({ params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();                            // each page checks too: a layout can be skipped
  const { id } = await params;
  const m = await getMember(id);
  if (!m) notFound();
  const projects = await projectTitles();
  const path = ((await teamFromDb(true)) ?? []).find((t) => t.slug === m.slug)?.path ?? `/team/${m.slug}`;

  return (
    <>
      <a className="text-link admin-back" href="/admin/team"><span aria-hidden="true">←</span> All people</a>
      <h1 className="type-h2">{m.name}</h1>
      <div className="admin-actions admin-lead">
        <span className="pill">{m.id_code} · card v{m.card_version}</span>
        <a className="btn btn-ghost btn-sm" href={path} target="_blank" rel="noopener">Open portfolio</a>
        <ActionButton action={regenerateCardAction.bind(null, id)}>Regenerate ID card</ActionButton>
      </div>

      <section className="admin-section" aria-labelledby="photo-h">
        <h2 id="photo-h" className="type-h3">Photo</h2>
        <p className="admin-lead">A square-ish portrait, face centred, about 800 px. It appears on every card. Paste or choose one; it replaces the current photo.</p>
        <div className={m.photo_key ? 'photo-row' : undefined}>
          {m.photo_key && (
            <div className="thumb is-portrait">
              {/* eslint-disable-next-line @next/next/no-img-element -- admin thumbnail */}
              <img src={`/media/${m.photo_key}?v=${m.card_version}`} alt={`${m.name}’s current photo`} />
              <form action={removeMemberPhotoAction.bind(null, id)}><button className="btn btn-ghost btn-sm btn-danger">Remove photo</button></form>
            </div>
          )}
          <ImageManager memberId={id} altHint={`Portrait of ${m.name}`} />
        </div>
      </section>

      <section className="admin-section" aria-labelledby="details-h">
        <h2 id="details-h" className="type-h3">Details</h2>
        <p className="muted" style={{ fontSize: '13px', margin: '0 0 12px 0' }}>
          <strong>WhatsApp access:</strong> this number gives access to the WhatsApp assistant, team commands and alerts only after the person verifies it (below).
          Changing the number removes that access until the new number is verified.
        </p>
        {!m.whatsapp && (
          <div className="admin-note" role="alert">
            <strong>WhatsApp phone number required:</strong> {m.name} does not have a WhatsApp number assigned. Team enquiry alerts and lead notifications cannot be routed to them until a valid international number is saved.
          </div>
        )}
        <ActionForm action={saveMemberAction.bind(null, id)} className="admin-form">
          <div className="admin-grid">
            <label className="field"><span>Name</span><input name="name" defaultValue={m.name} required maxLength={80} /></label>
            <label className="field"><span>Role</span><input name="role" defaultValue={m.role} required maxLength={80} placeholder="Design and front end" /></label>
            <label className="field">
              <span>
                WhatsApp Phone Number — Required <small>(digits with country code, e.g. +919876543210)</small>
              </span>
              <input name="whatsapp" defaultValue={m.whatsapp ? `+${m.whatsapp}` : ''} required type="tel" placeholder="+919876543210" pattern="[\+]?[0-9]{10,15}" />
            </label>
            <label className="field"><span>Slug <small>(/team/…)</small></span><input name="slug" defaultValue={m.slug} required pattern="[a-z0-9]+(-[a-z0-9]+)*" /></label>
            <label className="field"><span>ID code</span><input name="id_code" defaultValue={m.id_code} required pattern="LF-\d{3}" /></label>
            <label className="field"><span>Monogram <small>(until there is a photo)</small></span><input name="initials" defaultValue={m.initials ?? ''} maxLength={3} /></label>
            <label className="field"><span>Favourite build <small>(on the card back)</small></span>
              <select name="favorite_project_id" defaultValue={m.favorite_project_id ?? ''}>
                <option value="">None yet</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.title}{p.is_published ? '' : ' (draft: shows once published)'}</option>)}
              </select></label>
            <label className="field"><span>Currently building <small>(on the ID card; blank hides it)</small></span><input name="building" defaultValue={m.building ?? ''} maxLength={60} placeholder="a clinic booking app" /></label>
            <label className="field"><span>Skills <small>(comma separated, up to 6, on the card)</small></span><input name="skills" defaultValue={parse(m.skills).join(', ')} /></label>
            <label className="field"><span>Tools <small>(comma separated, portfolio page)</small></span><input name="tools" defaultValue={parse(m.tools).join(', ')} /></label>
            <label className="field"><span>LinkedIn</span><input name="linkedin_url" type="url" defaultValue={m.linkedin_url ?? ''} placeholder="https://" /></label>
            <label className="field"><span>GitHub</span><input name="github_url" type="url" defaultValue={m.github_url ?? ''} placeholder="https://" /></label>
            <label className="field"><span>Website</span><input name="website_url" type="url" defaultValue={m.website_url ?? ''} placeholder="https://" /></label>
          </div>
          <label className="field"><span>Bio <small>(60–120 words, first person)</small></span><textarea name="bio" defaultValue={m.bio} required maxLength={1200} rows={6} /></label>
          <div><Submit>Save</Submit></div>
        </ActionForm>
      </section>
      <section className="admin-section" aria-labelledby="google-h">
        <h2 id="google-h" className="type-h3">Google account for Website Admin</h2>
        <p className="admin-lead">
          {m.google_email
            ? (m.google_sub ? `Linked ${m.google_linked_at?.slice(0, 10)}: ${m.google_email} is the only account that signs in as ${m.name}.` : 'Pending first sign-in: the first sign-in with this account links it.')
            : 'None: this person cannot sign in to the Website Admin.'}
          {' '}Every signed-in admin has the same access. Deactivating or deleting the person, or changing this account, ends it on their next click.
        </p>
        <ActionForm action={saveMemberGoogleAction.bind(null, id)} className="admin-form is-row">
          <label className="field"><span>Google account email <small>(exactly as the account signs in)</small></span>
            <input name="google_email" type="email" defaultValue={m.google_email ?? ''} maxLength={254} autoComplete="off" spellCheck={false} placeholder="name@gmail.com" /></label>
          <Submit>Save</Submit>
        </ActionForm>
        {m.google_email && <ActionButton action={unlinkMemberGoogleAction.bind(null, id)}>Unlink</ActionButton>}
      </section>

      <section className="admin-section" aria-labelledby="danger-h">
        <h2 id="danger-h" className="type-h3">Remove</h2>
        <form action={deleteMemberAction.bind(null, id)} className="admin-form">
          <label className="admin-check"><input type="checkbox" name="confirm" required /> Remove {m.name}, their ID card and photo from the site</label>
          <div><button className="btn btn-ghost btn-danger">Remove this person</button></div>
        </form>
      </section>
    </>
  );
}
