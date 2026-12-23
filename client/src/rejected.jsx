// Rejected students of a closed company (Hired & Closed / Rejected & Closed): who was rejected, and the guidance each got.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fmtDate } from './api.js';
import { useLoad, Spinner, ErrorBox, Empty, Modal } from './ui.jsx';
import { Icon } from './icons.jsx';

const TONE = { Pending: 'amber', Guided: 'green', 'Not reachable': 'red' };
const Badge = ({ value }) => <span className={`badge ${TONE[value] || ''}`}>{value}</span>;

export function RejectedStudents({ company, onFlash }) {
  const d = useLoad(() => api(`/companies/${company.id}/rejected`), [company.id]);
  const [show, setShow] = useState('All');
  const [modal, setModal] = useState(null); // 'add' | student
  const list = d.data?.students || [];
  const count = (s) => list.filter((x) => x.status === s).length;
  const shown = show === 'All' ? list : list.filter((x) => x.status === show);
  const after = (r, msg) => { d.setData({ ...d.data, students: r.students }); setModal(null); if (msg) onFlash(msg); };
  const remove = async (s) => {
    if (!window.confirm(`Remove ${s.name} from the rejected list of ${company.name}?`)) return;
    try { after(await api(`/companies/${company.id}/rejected/${s.id}`, { method: 'DELETE' }), `${s.name} removed.`); } catch (e) { onFlash(e.message); }
  };

  return (
    <div className="card">
      <div className="card-head">
        <h3><Icon name="users" /> Rejected students: guidance{list.length > 0 && <span className="badge plain indigo">{list.length}</span>}</h3>
        {d.data?.canEdit && <button className="btn small ghost" onClick={() => setModal('add')}><Icon name="plus" size={15} /> Add students</button>}
      </div>
      {!d.data ? (d.error ? <ErrorBox error={d.error} /> : <Spinner />) : !list.length ? (
        <Empty>No rejected students added yet. Add the students who were rejected here (name and student ID) and note the guidance given to each.</Empty>
      ) : (
        <>
          <div className="toolbar mb-s">
            <div className="seg">
              {['All', ...d.data.statuses].map((s) => (
                <button key={s} type="button" className={show === s ? 'on' : ''} onClick={() => setShow(s)}>{s} {s === 'All' ? list.length : count(s)}</button>
              ))}
            </div>
          </div>
          {!shown.length ? <Empty>No student is {show.toLowerCase()}.</Empty> : (
            <ul className="plain updates">
              {shown.map((s) => (
                <li key={s.id}>
                  <div className="row between gap-s wrap">
                    <span>
                      {s.irp_student_id ? <Link to={`/irp/${s.irp_student_id}`}><b>{s.name}</b></Link> : <b>{s.name}</b>}
                      <span className="tiny muted"> {[s.code, s.round && `rejected in ${s.round}`, s.irp_student_id && 'IRP'].filter(Boolean).join(' · ')}</span>
                    </span>
                    <span className="row gap-s">
                      <Badge value={s.status} />
                      {d.data.canEdit && <button className="link small" onClick={() => setModal(s)}>{s.status === 'Pending' ? 'Add guidance' : 'Edit'}</button>}
                      {d.data.canEdit && <button className="link small muted" onClick={() => remove(s)} aria-label={`Remove ${s.name}`}>Remove</button>}
                    </span>
                  </div>
                  {s.guidance && <div className="small pre mt-s">{s.guidance}</div>}
                  {s.guided_at && <div className="tiny muted mt-s">{s.status === 'Guided' ? 'Guided' : 'Updated'} by {s.guided_by_name || 'someone'}, {fmtDate(s.guided_at)}</div>}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {modal === 'add' && <AddModal company={company} onClose={() => setModal(null)} onDone={(r) => after(r, `${r.added} student${r.added === 1 ? '' : 's'} added${r.skipped ? `, ${r.skipped} already in the list` : ''}.`)} />}
      {modal && modal !== 'add' && <GuidanceModal company={company} student={modal} statuses={d.data.statuses} onClose={() => setModal(null)} onDone={(r) => after(r, 'Saved.')} />}
    </div>
  );
}

function RoundSelect({ company, value, onChange }) {
  const names = (company.rounds || []).map((r) => r.name);
  return (
    <label>Rejected in round
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Not known</option>
        {names.map((n) => <option key={n}>{n}</option>)}
        {value && !names.includes(value) && <option>{value}</option>}
      </select>
    </label>
  );
}

function AddModal({ company, onClose, onDone }) {
  const [mode, setMode] = useState('one');
  const [f, setF] = useState({ name: '', code: '', text: '', round: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lines = f.text.split(/\r?\n/).filter((l) => l.trim()).length;
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setError('');
    const body = mode === 'one' ? { name: f.name, code: f.code, round: f.round } : { text: f.text, round: f.round };
    try { onDone(await api(`/companies/${company.id}/rejected`, { method: 'POST', body })); } catch (err) { setError(err.message); }
    setBusy(false);
  };
  return (
    <Modal title={`Rejected students: ${company.name}`} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        {error && <div className="alert error"><Icon name="alert" /> {error}</div>}
        <div className="seg" style={{ alignSelf: 'flex-start' }}>
          <button type="button" className={mode === 'one' ? 'on' : ''} onClick={() => setMode('one')}>One student</button>
          <button type="button" className={mode === 'list' ? 'on' : ''} onClick={() => setMode('list')}>Paste a list</button>
        </div>
        {mode === 'one' ? (
          <div className="grid2">
            <label>Student name *<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required autoFocus /></label>
            <label>Student ID<input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="e.g. NW0012345" /></label>
          </div>
        ) : (
          <label>Students *
            <textarea rows="8" value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} required autoFocus
              placeholder={'One student per line, name and ID:\nRavi Kumar, NW0012345\nNW0012346 Priya Sharma'} />
            <span className="muted small">{lines ? `${lines} line${lines === 1 ? '' : 's'}. ` : ''}Two columns copied from a sheet work too. The ID is the part with digits in it.</span>
          </label>
        )}
        <RoundSelect company={company} value={f.round} onChange={(round) => setF({ ...f, round })} />
        <div className="row end gap-s">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}>{busy ? 'Saving...' : 'Add'}</button>
        </div>
      </form>
    </Modal>
  );
}

function GuidanceModal({ company, student, statuses, onClose, onDone }) {
  const [f, setF] = useState({ name: student.name, code: student.code || '', round: student.round || '', status: student.status === 'Pending' ? 'Guided' : student.status, guidance: student.guidance || '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setError('');
    try { onDone(await api(`/companies/${company.id}/rejected/${student.id}`, { method: 'PATCH', body: f })); } catch (err) { setError(err.message); }
    setBusy(false);
  };
  return (
    <Modal title={`Guidance: ${student.name}`} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        {error && <div className="alert error"><Icon name="alert" /> {error}</div>}
        <div className="grid2">
          <label>Student name<input value={f.name} onChange={set('name')} required /></label>
          <label>Student ID<input value={f.code} onChange={set('code')} /></label>
        </div>
        <div className="grid2">
          <RoundSelect company={company} value={f.round} onChange={(round) => setF({ ...f, round })} />
          <label>Status
            <select value={f.status} onChange={set('status')}>{statuses.map((s) => <option key={s}>{s}</option>)}</select>
          </label>
        </div>
        <label>Guidance given{f.status === 'Guided' ? ' *' : ''}
          <textarea rows="5" value={f.guidance} onChange={set('guidance')} required={f.status === 'Guided'}
            placeholder="e.g. Why the round did not go well, the topics to revise, mock interview booked for Friday" />
        </label>
        <div className="row end gap-s">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}>{busy ? 'Saving...' : 'Save'}</button>
        </div>
      </form>
    </Modal>
  );
}
