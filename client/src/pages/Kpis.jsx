import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth, useLoad, useStickyState, isStaff, Spinner, ErrorBox, Empty, Modal, CompanyStatus, monthLabel } from '../ui.jsx';
import { Icon } from '../icons.jsx';

const curMonth = () => new Date().toISOString().slice(0, 7);
const shortMonth = (m) => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'short', year: '2-digit' });
// external achieved: the uploaded list when there is one, else the number typed in the projection
const extCell = (m) => {
  const act = m.external ?? m.projection?.externalActual, proj = m.projection?.external;
  return act != null || proj != null ? `${act ?? '-'} / ${proj ?? '-'}` : '-';
};
const fmtPct = (v) => (v == null ? '-' : `${v}%`);

// rows of the KPI table: label, description, value, detail
const ROWS = [
  ['KPI 1 - Placements', 'Students placed, counted in the month of the company\'s confirmation date', (k) => k.placements, null],
  ['Positions with process conducted', 'Openings of companies Hired & Closed or Rejected & Closed', (k) => k.positions, (k) => `${k.processCompanies} compan${k.processCompanies === 1 ? 'y' : 'ies'}`],
  ['KPI 2 - % Positions closed', 'Placements / openings of companies Hired & Closed or Rejected & Closed', (k) => fmtPct(k.kpi2), (k) => k.positions ? `${k.placedClosed}/${k.positions}` : ''],
  ['KPI 3 - % Hired companies', 'Companies that hired at least 1 student / companies Hired & Closed, Rejected & Closed, In progress or Hold', (k) => fmtPct(k.kpi3), (k) => k.kpi3Base ? `${k.hiredCompanies}/${k.kpi3Base}` : ''],
  ['KPI 4 - Profiles to hired %', 'Placements / profiles shared (companies with profiles shared filled)', (k) => fmtPct(k.kpi4), (k) => k.profiles ? `${k.placedFromProfiles}/${k.profiles}` : 'profiles not filled'],
];

function ProjectionModal({ month, value, onClose, onSaved }) {
  const [f, setF] = useState({ internal: value?.internal ?? '', external: value?.external ?? '', externalActual: value?.externalActual ?? '' });
  const [error, setError] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async (e) => {
    e.preventDefault();
    try { await api('/companies/kpi-projections', { method: 'PUT', body: { month, ...f } }); onSaved(); } catch (err) { setError(err.message); }
  };
  return (
    <Modal title={`Placements projection: ${monthLabel(month)}`} onClose={onClose}>
      <form className="form" onSubmit={save}>
        {error && <div className="alert error"><Icon name="alert" /> {error}</div>}
        <div className="grid3">
          <label>Projection, internal<input type="number" min="0" value={f.internal} onChange={set('internal')} /></label>
          <label>Projection, external<input type="number" min="0" value={f.external} onChange={set('external')} /></label>
          <label>Actual, external<input type="number" min="0" value={f.externalActual} onChange={set('externalActual')} /></label>
        </div>
        <p className="muted small m0">Internal actual placements come from the companies (No of Students Placed). External actuals come from the placed-students list uploaded on the Placements page; the number here is used only for months without it.</p>
        <div className="row end gap-s"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary">Save</button></div>
      </form>
    </Modal>
  );
}

/** Month-wise KPIs as in the tracker's KPI tab, with status counts and the per-company round table. */
export default function Kpis() {
  const { user } = useAuth();
  const staff = isStaff(user);
  const [f, setF] = useStickyState('kpis', { from: '', to: '', user: '', scope: 'mine', status: [] });
  const users = useLoad(() => (staff ? api('/users') : Promise.resolve([])), [staff]);
  const q = new URLSearchParams({
    ...(f.from && { from: f.from }), ...(f.to && { to: f.to }), ...(staff && f.user && { user: f.user }), ...(!staff && { scope: f.scope }),
    ...(f.status.length && { status: f.status.join(',') }),
  });
  const r = useLoad(() => api(`/companies/kpi-report?${q}`), [q.toString()]);
  const [proj, setProj] = useState(null);
  const d = r.data;
  const months = d?.availableMonths || [];
  const from = f.from || d?.from || curMonth(), to = f.to || d?.to || from;
  const toggleStatus = (st) => setF({ ...f, status: f.status.includes(st) ? f.status.filter((x) => x !== st) : [...f.status, st] });

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow"><Icon name="target" size={13} /> KPIs</div>
          <h1>Monthly KPIs</h1>
          <p className="muted m0">By sheet month (a company in the November tab counts in November), as in the tracker's KPI tab. {staff ? 'Whole team, or one ASE.' : f.scope === 'mine' ? 'Your companies.' : 'Whole team (totals only).'}</p>
        </div>
        <div className="toolbar">
          <label className="row gap-s m0"><span className="small muted">From</span>
            <select className="compact" value={from} onChange={(e) => setF({ ...f, from: e.target.value, to: to < e.target.value ? e.target.value : to })}>
              {[...new Set([curMonth(), ...months])].sort().reverse().map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
            </select>
          </label>
          <label className="row gap-s m0"><span className="small muted">To</span>
            <select className="compact" value={to} onChange={(e) => setF({ ...f, to: e.target.value })}>
              {[...new Set([curMonth(), ...months])].filter((m) => m >= from).sort().reverse().map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
            </select>
          </label>
          {staff ? (
            <select className="compact" value={f.user} onChange={(e) => setF({ ...f, user: e.target.value })} aria-label="ASE">
              <option value="">Whole team</option>
              {(users.data || []).filter((u) => u.active && u.role === 'employee').map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          ) : (
            <div className="seg">
              <button type="button" className={f.scope === 'mine' ? 'on' : ''} onClick={() => setF({ ...f, scope: 'mine' })}>My companies</button>
              <button type="button" className={f.scope === 'all' ? 'on' : ''} onClick={() => setF({ ...f, scope: 'all' })}>All companies</button>
            </div>
          )}
        </div>
      </div>
      <ErrorBox error={r.error} />
      {!d ? <Spinner /> : (
        <>
          <div className="card flush">
            <div className="table-wrap">
              <table className="table kpi-table">
                <thead>
                  <tr>
                    <th rowSpan="2">KPI</th><th rowSpan="2">Description</th>
                    {d.perMonth.map((m) => <th key={m.month} colSpan="3" className="num month-head">{monthLabel(m.month)}
                      {d.canEditProjections && <button type="button" className="link tiny ml" onClick={() => setProj(m)}>projection</button>}</th>)}
                    {d.perMonth.length > 1 && <th rowSpan="2" className="num">Total</th>}
                  </tr>
                  <tr>{d.perMonth.map((m) => [<th key={`${m.month}a`} className="num sub">Actual</th>, <th key={`${m.month}i`} className="num sub">Proj. int.</th>, <th key={`${m.month}e`} className="num sub">Ext.</th>])}</tr>
                </thead>
                <tbody>
                  {ROWS.map(([label, desc, val, det], i) => (
                    <tr key={label}>
                      <td><b>{label}</b></td>
                      <td className="small muted desc">{desc}</td>
                      {d.perMonth.map((m) => [
                        <td key={`${m.month}a`} className="num"><b>{val(m)}</b>{det?.(m) && <div className="tiny muted">{det(m)}</div>}</td>,
                        <td key={`${m.month}i`} className="num muted">{i === 0 ? m.projection?.internal ?? '-' : ''}</td>,
                        <td key={`${m.month}e`} className="num muted">{i === 0 ? extCell(m) : ''}</td>,
                      ])}
                      {d.perMonth.length > 1 && <td className="num"><b>{val(d.total)}</b>{det?.(d.total) && <div className="tiny muted">{det(d.total)}</div>}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted tiny" style={{ padding: '0 14px 12px' }}>Ext. = external placements achieved / projected{d.externalUploaded ? ' (achieved from the uploaded placed-students list, see Placements)' : ''}. Proj. int. = internal projection.</p>
          </div>

          <div className="card">
            <div className="card-head"><h3><Icon name="layers" /> Companies by status</h3><span className="muted small">Tap a status to filter the table below</span></div>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Status</th>{d.perMonth.map((m) => <th key={m.month} className="num">{shortMonth(m.month)}</th>)}{d.perMonth.length > 1 && <th className="num">Total</th>}</tr></thead>
                <tbody>
                  {d.statuses.filter((st) => d.total.byStatus[st]).map((st) => (
                    <tr key={st} className={f.status.includes(st) ? 'row-on' : ''}>
                      <td><button type="button" className="link" onClick={() => toggleStatus(st)}>{f.status.includes(st) && <Icon name="check" size={13} />}<CompanyStatus status={st} std={st} /></button></td>
                      {d.perMonth.map((m) => <td key={m.month} className="num">{m.byStatus[st] || '-'}</td>)}
                      {d.perMonth.length > 1 && <td className="num"><b>{d.total.byStatus[st]}</b></td>}
                    </tr>
                  ))}
                  <tr><td><b>All companies</b></td>{d.perMonth.map((m) => <td key={m.month} className="num"><b>{m.companies}</b></td>)}{d.perMonth.length > 1 && <td className="num"><b>{d.total.companies}</b></td>}</tr>
                </tbody>
              </table>
            </div>
          </div>

          {d.scope === 'all' && !staff ? null : (
            <div className="card flush">
              <div className="card-head" style={{ padding: '18px 20px 0' }}>
                <h3><Icon name="company" /> Round-wise by company</h3>
                <span className="row gap-s wrap">
                  {f.status.length > 0 && <button type="button" className="chip on" onClick={() => setF({ ...f, status: [] })}>{f.status.join(', ')} <Icon name="x" size={13} /></button>}
                  <span className="muted small">{d.table.length} compan{d.table.length === 1 ? 'y' : 'ies'} · C = cleared, R = rejected</span>
                </span>
              </div>
              {!d.table.length ? <Empty>No companies for these filters.</Empty> : (
                <div className="table-wrap">
                  <table className="table round-grid">
                    <thead>
                      <tr><th rowSpan="2">Company</th><th rowSpan="2">Status</th><th rowSpan="2" className="num">Openings</th><th rowSpan="2" className="num">Applied</th><th rowSpan="2" className="num">Profiles shared</th>
                        {d.roundTypes.map((t) => <th key={t} colSpan="2" className="num month-head">{t}</th>)}
                        <th rowSpan="2" className="num">Placed</th><th rowSpan="2" className="num">Conversion</th></tr>
                      <tr>{d.roundTypes.map((t) => [<th key={`${t}c`} className="num sub">C</th>, <th key={`${t}r`} className="num sub">R</th>])}</tr>
                    </thead>
                    <tbody>
                      {d.table.map((c) => (
                        <tr key={c.id}>
                          <td><Link to={`/companies/${c.id}`}><b>{c.name}</b></Link><div className="tiny muted">{shortMonth(c.month)}{c.ase ? ` · ${c.ase}` : ''}{c.confirmedOn ? ` · confirmed ${c.confirmedOn}` : ''}</div></td>
                          <td><CompanyStatus status={c.status} std={c.std} /></td>
                          <td className="num">{c.openings || '-'}</td><td className="num">{c.applied || '-'}</td><td className="num">{c.profiles || '-'}</td>
                          {d.roundTypes.map((t) => [
                            <td key={`${t}c`} className="num">{c.types[t] ? c.types[t].cleared : <span className="muted">-</span>}</td>,
                            <td key={`${t}r`} className="num">{c.types[t] ? c.types[t].rejected : <span className="muted">-</span>}</td>,
                          ])}
                          <td className="num"><b>{c.placed || 0}</b></td><td className="num">{fmtPct(c.conversion)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </>
      )}
      {proj && <ProjectionModal month={proj.month} value={proj.projection} onClose={() => setProj(null)} onSaved={() => { setProj(null); r.reload(); }} />}
    </div>
  );
}
