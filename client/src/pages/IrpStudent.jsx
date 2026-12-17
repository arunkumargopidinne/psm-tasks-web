import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, fmtDateTime } from '../api.js';
import { useLoad, Spinner, ErrorBox, Empty, useFlash } from '../ui.jsx';
import { Icon } from '../icons.jsx';
import { ApplicationModal, InteractionModal, PlacedModal, InactiveModal, AppBadge, AppDetails, ChipPicker, CheckBadge, READY_TONE, appliedOn } from '../irp.jsx';

const ASK = {
  resume: { icon: 'file', link: 'Resume link', hint: 'Is it checked, tailored and ready to send?' },
  projects: { icon: 'layers', link: 'Project link', hint: 'How many projects are done, and of which type?' },
  github: { icon: 'link', link: 'GitHub profile link', hint: 'Are the repositories, README files and code in order?' },
  linkedin: { icon: 'user', link: 'LinkedIn profile link', hint: 'Is the profile updated?' },
};
const lvl = (t) => /^L(\d)/i.exec(t || '')?.[1];
const LEVEL_TONE = { 0: 'red', 1: 'amber', 2: 'blue', 3: 'green' };
const Level = ({ n }) => (n == null ? <span className="muted tiny">No mock</span> : <span className={`badge plain ${LEVEL_TONE[n]}`}>L{n}</span>);

/** A text box that saves when you leave it. */
function SaveField({ value, onSave, area, ...p }) {
  const [v, setV] = useState(value || '');
  const save = () => v.trim() !== (value || '') && onSave(v.trim());
  const props = { value: v, onChange: (e) => setV(e.target.value), onBlur: save, ...p };
  return area ? <textarea rows="2" {...props} /> : <input {...props} onKeyDown={(e) => e.key === 'Enter' && e.target.blur()} />;
}

function Check({ k, def, t, types, save }) {
  const x = t[k], a = ASK[k];
  return (
    <div className="irp-check">
      <div className="row between gap-s wrap">
        <div><b className="row gap-s"><Icon name={a.icon} size={16} /> {def.label}</b><div className="tiny muted">{a.hint}</div></div>
        <div className="row gap-s">
          <CheckBadge value={x.status || 'Not checked'} />
          <select className="compact" aria-label={`${def.label} status`} value={x.status || 'Not checked'} onChange={(e) => save({ [k]: { status: e.target.value } })}>{def.options.map((o) => <option key={o}>{o}</option>)}</select>
        </div>
      </div>
      {k === 'resume' && x.status === 'Time given' && (
        <label className="mt-s">Time given until<input type="date" defaultValue={x.until || ''} onChange={(e) => save({ resume: { until: e.target.value } })} /></label>
      )}
      {k === 'projects' && (
        <div className="irp-counts mt-s">
          {Object.entries(types).map(([p, label]) => <label key={p}>{label}<SaveField type="number" min="0" max="99" value={String(x.counts?.[p] ?? '')} onSave={(v) => save({ projects: { counts: { [p]: v } } })} /></label>)}
        </div>
      )}
      <div className="irp-two mt-s">
        <SaveField value={x.remarks} placeholder="Remarks" aria-label={`${def.label} remarks`} maxLength={1000} onSave={(v) => save({ [k]: { remarks: v } })} />
        <div className="row gap-s"><SaveField value={x.link} placeholder={a.link} aria-label={a.link} inputMode="url" onSave={(v) => save({ [k]: { link: v } })} />
          {x.link && <a className="icon-btn" href={x.link} target="_blank" rel="noreferrer noopener" aria-label={`Open ${a.link}`}><Icon name="external" size={17} /></a>}</div>
      </div>
    </div>
  );
}

export default function IrpStudent() {
  const { id } = useParams();
  const r = useLoad(() => api(`/irp/${id}`), [id]);
  const [modal, setModal] = useState(null); // 'add' | application
  const [mock, setMock] = useState(false);
  const [flash, setFlash] = useFlash();
  const s = r.data;
  if (r.error) return <div className="page"><Link to="/irp" className="link back"><Icon name="back" size={16} /> IRP students</Link><ErrorBox error={r.error} /></div>;
  if (!s) return <Spinner />;

  const save = async (body) => {
    try { await api(`/irp/${s.id}`, { method: 'PATCH', body }); setFlash('Saved.'); } catch (e) { setFlash(e.message); }
    r.reload();
  };
  const t = s.track, ch = s.choices;
  const placed = t.placement.status === 'Placed', inactive = t.classes.status === 'Inactive';
  const saveClose = (body) => { setModal(null); save(body); };
  const rejected = s.applications.filter((a) => a.status === 'Rejected').length;

  return (
    <div className="page">
      <Link to="/irp" className="link back"><Icon name="back" size={16} /> IRP students</Link>
      {flash && <div className="alert info irp-flash" role="status"><Icon name="info" /> <span>{flash}</span></div>}
      <div className="card">
        <div className="row between start gap-s wrap">
          <div>
            <div className="eyebrow"><Icon name="training" size={13} /> {[s.code, s.batch && `Batch ${s.batch}`].filter(Boolean).join(' · ') || 'IRP student'}</div>
            <h1 className="task-h1">{s.name}</h1>
            <p className="muted small m0">{[`ASE / mentor: ${s.owner || s.mentor_raw || 'not assigned'}`, s.slot, `${s.mocks || 0} mock interaction${s.mocks === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}</p>
          </div>
          <div className="row gap-s wrap">
            {s.removed ? <span className="badge red">Removed from IRP</span> : null}
            <span className="badge indigo plain">{s.applications.length} applied</span>
            {rejected > 0 && <span className="badge red plain">{rejected} rejected</span>}
          </div>
        </div>
        {s.sheet_status && <p className="small m0 mt-s"><span className="muted">In the sheet:</span> {s.sheet_status}</p>}
      </div>

      <div className="card">
        <div className="irp-now">
          <div>
            <div className="label mb-s">Placement</div>
            <div className="seg">
              <button type="button" className={placed ? '' : 'on'} onClick={() => placed && window.confirm(`Move ${s.name} back to "In preparation"?`) && save({ placement: { status: 'In preparation' } })}>In preparation</button>
              <button type="button" className={placed ? 'on' : ''} onClick={() => setModal('placed')}>Placed</button>
            </div>
            {placed && <div className="small muted mt-s">{t.placement.company}{t.placement.on ? `, ${appliedOn({ applied_on: t.placement.on })}` : ''}</div>}
          </div>
          <div>
            <div className="label mb-s">Classes</div>
            <div className="seg">
              <button type="button" className={inactive ? '' : 'on'} onClick={() => inactive && save({ classes: { status: 'Active' } })}>Active</button>
              <button type="button" className={inactive ? 'on' : ''} onClick={() => setModal('inactive')}>Inactive</button>
            </div>
            {inactive && <div className="small mt-s"><b className="text-red">{t.classes.reason}</b>{t.classes.details ? `: ${t.classes.details}` : ''} <span className="muted">since {appliedOn({ applied_on: t.classes.since })}</span></div>}
          </div>
          <div>
            <div className="label mb-s">Applying to companies</div>
            <div className="seg">
              {ch.applying.map((x) => <button key={x} type="button" className={t.applying.status === x ? 'on' : ''} aria-pressed={t.applying.status === x} onClick={() => t.applying.status !== x && save({ applying: { status: x } })}>{x}</button>)}
            </div>
            <div className="small muted mt-s">{t.applying.status ? `Since ${appliedOn({ applied_on: t.applying.since })}` : 'Not set yet'}</div>
          </div>
          <div className="irp-talk">
            <div className="label mb-s">Last interaction</div>
            <div className="small mb-s">{s.interactions[0] ? `${fmtDateTime(s.interactions[0].at)} by ${s.interactions[0].by_name || 'deleted user'}` : <span className="text-red">Never contacted</span>}</div>
            <button type="button" className="btn primary" onClick={() => setModal('talk')}><Icon name="phone" size={16} /> Log interaction</button>
          </div>
        </div>
      </div>

      <div className="split">
        <div className="stack">
          <div className="card">
            <div className="card-head"><h3><Icon name="clipboard" /> Checklist</h3><span className="tiny muted">Saves by itself</span></div>
            {Object.entries(ch.checks).map(([k, def]) => <Check key={`${k}-${JSON.stringify(t[k])}`} k={k} def={def} t={t} types={ch.projectTypes} save={save} />)}
          </div>
          <div className="card">
            <div className="card-head"><h3><Icon name="phone" /> Interactions</h3><span className="small muted">{new Set(s.interactions.map((i) => i.day)).size} days</span></div>
            {!s.interactions.length ? <Empty>No interaction yet. Log one each time you talk to the student.</Empty> : (
              <ul className="plain updates irp-scroll">
                {s.interactions.map((i) => (
                  <li key={i.id}>
                    <div className="row between gap-s"><span className="small"><b>{fmtDateTime(i.at)}</b> · {i.how}</span><span className="tiny muted">{i.by_name || 'Deleted user'}{i.canRemove && <button type="button" className="link tiny ml" onClick={async () => { if (!window.confirm('Remove this interaction?')) return; try { await api(`/irp/interactions/${i.id}`, { method: 'DELETE' }); setFlash('Removed.'); } catch (e) { setFlash(e.message); } r.reload(); }}>Remove</button>}</span></div>
                    {i.remarks && <div className="small pre">{i.remarks}</div>}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="card">
            <div className="card-head"><h3><Icon name="company" /> Companies applied</h3><button className="btn small primary" onClick={() => setModal('add')}><Icon name="plus" size={15} /> Add company</button></div>
            {!s.applications.length ? <Empty>No company yet. Add each one the student applies to, then update the round and result.</Empty> : (
              <ul className="plain updates">
                {s.applications.map((a) => (
                  <li key={a.id}>
                    <div className="row between gap-s">
                      <span>{a.canOpen ? <Link to={`/companies/${a.company_id}`}><b>{a.company}</b></Link> : <b>{a.company}</b>}<span className="tiny muted"> {appliedOn(a)}</span></span>
                      <span className="row gap-s"><AppBadge value={a.status} /><button className="link small" onClick={() => setModal(a)}>Update</button></span>
                    </div>
                    <AppDetails a={a} />
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div className="stack">
          <div className="card">
            <div className="card-head"><h3><Icon name="checkCircle" /> Ready for</h3><button className="btn small ghost" onClick={() => setMock(!mock)} aria-expanded={mock}><Icon name={mock ? 'x' : 'eye'} size={15} /> {mock ? 'Hide mock details' : 'Mock details'}</button></div>
            <p className="tiny muted m0 mb-s">The level on the left is from the mock interviews. Decide on the right.</p>
            {Object.entries(ch.stacks).map(([k, label]) => (
              <div key={k} className="irp-ready">
                <span className="grow small"><b>{label}</b></span><Level n={s.mock[k]} />
                <select className={`compact ${READY_TONE[t.ready[k]] || ''}`} aria-label={`${label} readiness`} value={t.ready[k] || ''} onChange={(e) => save({ ready: { [k]: e.target.value } })}>
                  <option value="">Not set</option>{ch.ready.map((o) => <option key={o}>{o}</option>)}
                </select>
              </div>
            ))}
            {mock && (
              <div className="irp-mock">
                {!Object.keys(s.skills).length ? <Empty>No mock interview in the sheet yet.</Empty> : (
                  <>
                    <div className="label mb-s">Overall levels</div>
                    <div className="chips mb-s">{Object.entries(s.buckets).map(([k, v]) => <span key={k} className="chip static">{k.replace(/\.$/, '')} <b>{v}</b></span>)}</div>
                    <div className="label mb-s">By skill</div>
                    {Object.entries(s.skills).map(([k, v]) => (
                      <div key={k} className="irp-skill"><div className="row gap-s"><Level n={lvl(v)} /><b className="small">{k}</b></div><div className="small muted">{v.replace(/^L\d\s*[-–:]\s*/, '')}</div></div>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>
          <div className="card">
            <div className="card-head"><h3><Icon name="alert" /> Lacking in</h3></div>
            <ChipPicker key={t.lacking.join()} options={ch.concepts} value={t.lacking} onChange={(lacking) => save({ lacking })} addLabel="Other concept" />
          </div>
          <div className="card">
            <div className="card-head"><h3><Icon name="message" /> Remarks</h3></div>
            <SaveField key={t.remarks} area value={t.remarks} placeholder="Overall remarks: what to work on next" aria-label="Remarks" maxLength={2000} onSave={(v) => save({ remarks: v })} />
          </div>
          <div className="card">
            <div className="card-head"><h3><Icon name="history" /> Updates</h3></div>
            {!s.log.length ? <Empty>No updates yet.</Empty> : (
              <ul className="plain updates">{s.log.map((l) => <li key={l.id}><div className="tiny muted">{fmtDateTime(l.created_at)} · {l.by_name || 'Deleted user'}</div><div className="small pre">{l.text}</div></li>)}</ul>
            )}
          </div>
        </div>
      </div>
      {modal === 'talk' && <InteractionModal student={s} choices={ch} onClose={() => setModal(null)} onDone={(m) => { setModal(null); setFlash(m); r.reload(); }} />}
      {modal === 'placed' && <PlacedModal student={s} onClose={() => setModal(null)} onSave={saveClose} />}
      {modal === 'inactive' && <InactiveModal student={s} choices={ch} onClose={() => setModal(null)} onSave={saveClose} />}
      {modal && !['talk', 'placed', 'inactive'].includes(modal) && (
        <ApplicationModal title={modal === 'add' ? `Company ${s.name} applied to` : `${s.name} at ${modal.company}`} app={modal === 'add' ? null : modal} studentId={s.id}
          companies={s.companies.filter((c) => !s.applications.some((a) => a.company_id === c.id))} choices={ch} onClose={() => setModal(null)} onDone={(m) => { setModal(null); setFlash(m); r.reload(); }} />
      )}
    </div>
  );
}
