// IRP students: pieces shared by the list, the student page, the company page and Home.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fmtDate } from './api.js';
import { useLoad, Modal, Spinner, ErrorBox, Empty, Stat, monthLabel } from './ui.jsx';
import { Icon } from './icons.jsx';

const CHECK_TONE = { Done: 'green', 'In progress': 'amber', 'Time given': 'blue', 'Needs changes': 'red', 'Needs update': 'red', 'Not checked': 'gray' };
const APP_TONE = { Applied: 'blue', 'In process': 'amber', Selected: 'green', Rejected: 'red' };
export const READY_TONE = { Ready: 'green', 'Almost ready': 'amber', 'Not ready': 'red' };
export const CheckBadge = ({ value }) => <span className={`badge ${CHECK_TONE[value] || 'gray'}`}>{value}</span>;
export const AppBadge = ({ value }) => <span className={`badge ${APP_TONE[value] || 'gray'}`}>{value}</span>;
const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };

/** Pick several from a list; "Add" takes anything not in it. */
export function ChipPicker({ options, value, onChange, addLabel = 'Other' }) {
  const [text, setText] = useState('');
  const toggle = (o) => onChange(value.includes(o) ? value.filter((x) => x !== o) : [...value, o]);
  const add = () => { const t = text.trim(); if (t && !value.includes(t)) onChange([...value, t]); setText(''); };
  return (
    <div>
      <div className="chips">
        {[...options, ...value.filter((v) => !options.includes(v))].map((o) => (
          <button key={o} type="button" aria-pressed={value.includes(o)} className={`chip ${value.includes(o) ? 'on' : ''}`} onClick={() => toggle(o)}>{o}</button>
        ))}
      </div>
      <div className="row gap-s mt-s">
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder={`${addLabel}, e.g. closures, joins`} aria-label={addLabel} maxLength={60}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
        <button type="button" className="btn small ghost" onClick={add} disabled={!text.trim()}>Add</button>
      </div>
    </div>
  );
}

/**
 * One company a student applied to. From the student page the company is picked (`companies`); from the company page
 * the student is picked (`students`). `app` = the application being changed.
 */
export function ApplicationModal({ app, studentId, companyId, companies, students, choices, title, onClose, onDone }) {
  const [f, setF] = useState({
    company: '', other: '', student: '', status: app?.status || 'Applied', round: app?.round || '', applied_on: app?.applied_on || today(),
    concepts: app?.concepts || [], remarks: app?.remarks || '',
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const months = [...new Set((companies || []).map((c) => c.month))];
  const rejected = f.status === 'Rejected';
  const send = async (fn, msg) => {
    setBusy(true);
    setError('');
    try { await fn(); onDone(msg); } catch (err) { setError(err.message); setBusy(false); }
  };
  const save = (e) => {
    e.preventDefault();
    const body = { status: f.status, round: f.round, applied_on: f.applied_on, concepts: f.concepts, remarks: f.remarks };
    if (app) return send(() => api(`/irp/applications/${app.id}`, { method: 'PATCH', body }), 'Saved.');
    return send(() => api('/irp/applications', {
      method: 'POST',
      body: { ...body, student_id: studentId || Number(f.student), company_id: companyId || (f.company && f.company !== 'other' ? Number(f.company) : null), company_name: f.company === 'other' ? f.other : '' },
    }), 'Added.');
  };
  return (
    <Modal title={title} onClose={onClose}>
      <form className="form" onSubmit={save}>
        {error && <div className="alert error"><Icon name="alert" /> {error}</div>}
        {!app && companies && (
          <label>Company *
            <select value={f.company} onChange={set('company')} required>
              <option value="">Pick a company</option>
              {months.map((m) => <optgroup key={m} label={monthLabel(m)}>{companies.filter((c) => c.month === m).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</optgroup>)}
              <option value="other">Other company (not in the tracker)</option>
            </select>
          </label>
        )}
        {f.company === 'other' && <label>Company name *<input value={f.other} onChange={set('other')} required maxLength={120} /></label>}
        {!app && students && (
          <label>Student *
            <select value={f.student} onChange={set('student')} required>
              <option value="">Pick a student</option>
              {students.map((s) => <option key={s.id} value={s.id}>{s.name}{s.code ? ` · ${s.code}` : ''}{s.owner ? ` (${s.owner.split(' ')[0]})` : ''}</option>)}
            </select>
          </label>
        )}
        <div className="grid2">
          <label>Status<select value={f.status} onChange={set('status')}>{choices.appStatuses.map((s) => <option key={s}>{s}</option>)}</select></label>
          <label>Applied on<input type="date" value={f.applied_on} max={today()} onChange={set('applied_on')} required /></label>
        </div>
        <label>{rejected ? 'Rejected in round *' : 'Current round'}
          <select value={f.round} onChange={set('round')} required={rejected}>
            <option value="">{rejected ? 'Pick the round' : 'Not started'}</option>
            {[...new Set([...choices.rounds, ...(f.round ? [f.round] : [])])].map((x) => <option key={x}>{x}</option>)}
          </select>
        </label>
        {rejected && (
          <div>
            <div className="label mb-s">On which concepts?</div>
            <ChipPicker options={choices.concepts} value={f.concepts} onChange={(concepts) => setF({ ...f, concepts })} addLabel="Other concept" />
          </div>
        )}
        <label>Remarks<textarea rows="3" value={f.remarks} onChange={set('remarks')} maxLength={2000} placeholder={rejected ? 'What went wrong, what to work on' : 'Optional'} /></label>
        <div className="row between gap-s">
          {app ? <button type="button" className="btn ghost text-red" disabled={busy} onClick={() => window.confirm('Remove this company from the student\'s list?') && send(() => api(`/irp/applications/${app.id}`, { method: 'DELETE' }), 'Removed.')}><Icon name="trash" size={15} /> Remove</button> : <span />}
          <div className="row gap-s">
            <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
            <button className="btn primary" disabled={busy}>{app ? 'Save' : 'Add'}</button>
          </div>
        </div>
      </form>
    </Modal>
  );
}

/** "I talked to this student": how, and what was said. The time is added by the app. */
export function InteractionModal({ student, choices, onClose, onDone }) {
  const [how, setHow] = useState('Call');
  const [remarks, setRemarks] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try { await api(`/irp/${student.id}/interactions`, { method: 'POST', body: { how, remarks } }); onDone(`Interaction with ${student.name} saved.`); } catch (err) { setError(err.message); setBusy(false); }
  };
  return (
    <Modal title={`Interaction with ${student.name}`} onClose={onClose}>
      <form className="form" onSubmit={save}>
        {error && <div className="alert error"><Icon name="alert" /> {error}</div>}
        <div>
          <div className="label mb-s">How did you contact them?</div>
          <div className="chips">{choices.how.map((h) => <button key={h} type="button" aria-pressed={how === h} className={`chip ${how === h ? 'on' : ''}`} onClick={() => setHow(h)}>{h}</button>)}</div>
        </div>
        <label>What was discussed?<textarea rows="3" value={remarks} onChange={(e) => setRemarks(e.target.value)} maxLength={1000} placeholder="Optional: progress, problems, what to do next" /></label>
        <p className="tiny muted m0">Saved with today's date and the current time.</p>
        <div className="row end gap-s"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy}><Icon name="check" size={16} /> Save interaction</button></div>
      </form>
    </Modal>
  );
}

/** Mark as placed: company and date. */
export function PlacedModal({ student, onClose, onSave }) {
  const [company, setCompany] = useState(student.applications.find((a) => a.status === 'Selected')?.company || '');
  const [on, setOn] = useState(today());
  return (
    <Modal title={`${student.name} is placed`} onClose={onClose}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); onSave({ placement: { status: 'Placed', company, on } }); }}>
        <label>Company *<input value={company} onChange={(e) => setCompany(e.target.value)} list="irp-placed" required maxLength={120} /></label>
        <datalist id="irp-placed">{[...new Set([...student.applications.map((a) => a.company), ...student.companies.map((c) => c.name)])].map((n) => <option key={n} value={n} />)}</datalist>
        <label>Placed on *<input type="date" value={on} max={today()} onChange={(e) => setOn(e.target.value)} required /></label>
        <p className="tiny muted m0">Placed students leave the daily follow-up. You can change it back any time.</p>
        <div className="row end gap-s"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><button className="btn success">Mark as placed</button></div>
      </form>
    </Modal>
  );
}

/** Mark as inactive in classes: the reason is needed. */
export function InactiveModal({ student, choices, onClose, onSave }) {
  const now = student.track.classes;
  const [reason, setReason] = useState(now.reason || '');
  const [details, setDetails] = useState(now.details || '');
  return (
    <Modal title={`${student.name} is inactive in classes`} onClose={onClose}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); onSave({ classes: { status: 'Inactive', reason, details } }); }}>
        <label>Reason *<select value={reason} onChange={(e) => setReason(e.target.value)} required><option value="">Pick the reason</option>{choices.inactiveReasons.map((x) => <option key={x}>{x}</option>)}</select></label>
        <label>Details{reason === 'Other' ? ' *' : ''}<textarea rows="3" value={details} onChange={(e) => setDetails(e.target.value)} required={reason === 'Other'} maxLength={500} placeholder="What happened, when they will be back" /></label>
        <div className="row end gap-s"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary">Save</button></div>
      </form>
    </Modal>
  );
}

/** Round, concepts and remarks of an application, one line each. */
export const AppDetails = ({ a }) => (
  <>
    {a.round && <div className="small muted">{a.status === 'Rejected' ? 'Rejected in' : 'Round'}: {a.round}</div>}
    {a.concepts.length > 0 && <div className="small muted">Concepts: {a.concepts.join(', ')}</div>}
    {a.remarks && <div className="small pre">{a.remarks}</div>}
  </>
);

/** Company page: the IRP students who applied there. */
export function CompanyStudents({ company, onFlash }) {
  const d = useLoad(() => api(`/irp/company/${company.id}`), [company.id]);
  const [modal, setModal] = useState(null); // 'add' | application
  const list = d.data?.applications || [];
  const count = (s) => list.filter((a) => a.status === s).length;
  const done = (m) => { setModal(null); onFlash(m); d.reload(); };
  return (
    <div className="card">
      <div className="card-head">
        <h3><Icon name="users" /> IRP students applied{list.length > 0 && <span className="badge plain indigo">{list.length}</span>}</h3>
        {d.data && <button className="btn small ghost" onClick={() => setModal('add')}><Icon name="plus" size={15} /> Add student</button>}
      </div>
      {!d.data ? (d.error ? <ErrorBox error={d.error} /> : <Spinner />) : !list.length ? <Empty>No IRP student has applied here yet.</Empty> : (
        <>
          <p className="small muted m0 mb-s">{['Selected', 'In process', 'Rejected'].filter(count).map((s) => `${count(s)} ${s.toLowerCase()}`).join(' · ') || 'All waiting for the first round'}</p>
          <ul className="plain updates">
            {list.map((a) => (
              <li key={a.id}>
                <div className="row between gap-s">
                  <span>{a.canOpen ? <Link to={`/irp/${a.student_id}`}><b>{a.student}</b></Link> : <b>{a.student}</b>}<span className="tiny muted"> {[a.code, a.owner?.split(' ')[0]].filter(Boolean).join(' · ')}</span></span>
                  <span className="row gap-s"><AppBadge value={a.status} /><button className="link small" onClick={() => setModal(a)}>Update</button></span>
                </div>
                <AppDetails a={a} />
              </li>
            ))}
          </ul>
        </>
      )}
      {modal && (
        <ApplicationModal title={modal === 'add' ? `Add a student to ${company.name}` : `${modal.student} at ${company.name}`} app={modal === 'add' ? null : modal} companyId={company.id}
          students={d.data.students.filter((s) => !list.some((a) => a.student_id === s.id))} choices={d.data.choices} onClose={() => setModal(null)} onDone={done} />
      )}
    </div>
  );
}

/** Home: a short summary that opens the IRP page. Hidden for people without IRP students. */
export function IrpHomeCard({ staff }) {
  const d = useLoad(() => api('/irp?brief=1'));
  const s = d.data?.summary;
  if (!s?.students) return null;
  return (
    <>
      <div className="row between"><h2 className="section-title">{staff ? 'IRP students' : 'My IRP students'}</h2><Link to="/irp" className="link small">Open</Link></div>
      <div className="stats">
        <Stat label="Students" value={s.students} to="/irp" />
        <Stat label="Interacted today" value={`${s.talkedToday} / ${s.followUp}`} tone="amber" to="/irp?view=daily" />
        <Stat label="No contact for 3+ days" value={s.gap3} tone="red" to="/irp?show=gap" />
        <Stat label="Ready for a stack" value={s.readyAny} tone="green" to="/irp?ready=any" />
        <Stat label="Inactive in classes" value={s.inactive} tone="red" to="/irp?show=inactive" />
        <Stat label="Placed" value={s.placed} tone="green" to="/irp?show=placed" />
      </div>
    </>
  );
}

export const appliedOn = (a) => fmtDate(`${a.applied_on}T00:00:00`);
