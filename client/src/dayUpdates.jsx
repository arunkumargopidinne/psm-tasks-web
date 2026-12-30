// Day updates (one line per company per day on how its rounds went) and the confirmation date asked when a company
// is closed as Hired & Closed / Rejected & Closed.
import { useState } from 'react';
import { api } from './api.js';
import { Modal, monthLabel } from './ui.jsx';
import { Icon } from './icons.jsx';

export const CONFIRM_STATUSES = ['Hired & Closed', 'Rejected & Closed'];

const todayIso = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
const daysAgo = (n) => {
  const d = new Date(Date.now() - n * 864e5);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};

const ROUND_NAMES = ['Resume Shortlisting', 'Telephonic Round', 'Assessment Round', 'Assignment Round', 'Group Discussion', 'Technical Round 1', 'Technical Round 2', 'Manager Round', 'HR Round'];

/**
 * Add a day update the same way rounds are added: the round, its status, how many appeared and cleared
 * (saved on the company's rounds too), plus an optional note. `companies` (optional): pick the company here.
 */
export function DayUpdateForm({ companyId, companies, rounds = [], onDone, onCancel }) {
  const [f, setF] = useState({ companyId: companyId || '', date: todayIso(), round: '', status: 'Completed', appeared: '', cleared: '', text: '' });
  const [datePicked, setDatePicked] = useState(false); // the person chose the date: picking a round must not change it
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [list, setList] = useState(rounds);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const pickCompany = async (e) => {
    const id = e.target.value;
    setF({ ...f, companyId: id, round: '', appeared: '', cleared: '' });
    setList(id ? (await api(`/companies/${id}`).catch(() => ({ rounds: [] }))).rounds : []);
  };
  // picking a round the company already has fills in its current numbers
  const pickRound = (e) => {
    const name = e.target.value;
    const r = list.find((x) => x.name.toLowerCase() === name.trim().toLowerCase());
    // ...and its date, so yesterday's round is saved as yesterday's update (unless a date was already chosen)
    const day = !datePicked && r?.date && r.date <= todayIso() && r.date >= daysAgo(14) ? r.date : null;
    setF({ ...f, round: name, ...(day && { date: day }), ...(r && { status: r.status || f.status, appeared: r.estimated || r.appeared == null ? '' : String(r.appeared), cleared: r.cleared == null ? '' : String(r.cleared) }) });
  };
  const existing = list.find((x) => x.name.toLowerCase() === f.round.trim().toLowerCase());
  const rejected = f.appeared !== '' && f.cleared !== '' && f.status === 'Completed' ? Number(f.appeared) - Number(f.cleared) : null;
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setError('');
    try { onDone(await api(`/companies/${f.companyId}/day-updates`, { method: 'POST', body: f })); } catch (err) { setError(err.message); }
    setBusy(false);
  };
  return (
    <form className="form" onSubmit={submit}>
      {error && <div className="alert error"><Icon name="alert" /> {error}</div>}
      {companies && (
        <label>Company *
          <select value={f.companyId} onChange={pickCompany} required>
            <option value="">Choose the company</option>
            {companies.map((c) => <option key={c.id} value={c.id}>{c.name}{c.missing ? ' (no update today)' : ''}</option>)}
          </select>
        </label>
      )}
      <div className="grid2">
        <label>Date<input type="date" value={f.date} min={daysAgo(14)} max={todayIso()} onChange={(e) => { setDatePicked(true); set('date')(e); }} required /></label>
        <label>Round
          <input list="du-rounds" value={f.round} onChange={pickRound} placeholder="e.g. Technical Round 1" />
          <datalist id="du-rounds">{[...new Set([...list.map((r) => r.name), ...ROUND_NAMES])].map((n) => <option key={n} value={n} />)}</datalist>
          {f.round && <span className="muted small">{existing ? `Updates R${existing.n} of this company.` : 'Adds this round to the company.'}</span>}
        </label>
      </div>
      {f.round && (
        <div className="grid3">
          <label>Status
            <select value={f.status} onChange={set('status')}>{['Yet to Start', 'In Progress', 'Completed'].map((x) => <option key={x}>{x}</option>)}</select>
          </label>
          <label>Appeared<input type="number" min="0" inputMode="numeric" value={f.appeared} onChange={set('appeared')} /></label>
          <label>Cleared<input type="number" min="0" inputMode="numeric" value={f.cleared} onChange={set('cleared')} />
            {rejected != null && <span className={`small ${rejected < 0 ? 'text-red' : 'muted'}`}>{rejected < 0 ? 'More cleared than appeared' : `${rejected} rejected`}</span>}
          </label>
        </div>
      )}
      <label>Note{f.round ? ' (optional)' : ' *'}
        <textarea rows="3" value={f.text} onChange={set('text')} required={!f.round} placeholder="e.g. HR round for the 3 cleared students tomorrow at 11 am" />
      </label>
      <p className="muted small m0">The round numbers are saved on the company (same as "Update rounds") and the update is added to the tracker's Day_updates tab.</p>
      <div className="row end gap-s">
        {onCancel && <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button>}
        <button className="btn primary" disabled={busy || !f.companyId}>{busy ? 'Saving...' : 'Save update'}</button>
      </div>
    </form>
  );
}

/** Closing a company as hired / rejected: ask the date it was confirmed (used in the monthly KPIs). */
export function ConfirmCloseModal({ company, status, onClose, onSave }) {
  const [date, setDate] = useState(company.confirmedOn || todayIso());
  const month = date.slice(0, 7);
  const moves = month && company.req_month && month !== company.req_month;
  return (
    <Modal title={status} onClose={onClose}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); onSave(date); }}>
        <p className="m0">Mark <b>{company.name}</b> as <b>{status}</b>{company.status && company.status !== status ? <> (now "{company.status}")</> : ''}.</p>
        <label>Confirmation date *
          <input type="date" value={date} max={todayIso()} onChange={(e) => setDate(e.target.value)} required autoFocus />
          <span className="muted small">The day the company confirmed the {status === 'Hired & Closed' ? 'selections' : 'result'}. Saved in the sheet's Confirmation Date column.</span>
        </label>
        {moves && <div className="alert info m0"><Icon name="calendar" /> <span>{company.name} moves from {monthLabel(company.req_month)} to <b>{monthLabel(month)}</b>, the month it was confirmed. Its row is added to that month's tab in the sheet.</span></div>}
        <div className="row end gap-s">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className={`btn ${status === 'Hired & Closed' ? 'success' : 'danger'}`}><Icon name="check" size={16} /> Confirm {status}</button>
        </div>
      </form>
    </Modal>
  );
}
