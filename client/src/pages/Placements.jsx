import { useMemo, useRef, useState } from 'react';
import { api, fmtDateTime } from '../api.js';
import { useAuth, isStaff, useLoad, useStickyState, useFlash, Spinner, ErrorBox, Empty, monthLabel, lpa } from '../ui.jsx';
import { Icon } from '../icons.jsx';

const curMonth = () => new Date().toISOString().slice(0, 7);
const PAGE = 100;
const SHEET_NOTE = {
  written: () => ' Also written to the Placements tab of the tracker sheet.',
  failed: (x) => ` Could not write the Placements tab of the tracker sheet: ${x.error}. Use "Copy to sheet" to try again.`,
};

/** Internal (tracker companies) vs external split, as a thin stacked bar scaled to the busiest month. */
function SplitBar({ internal, external, max }) {
  if (!max) return null;
  const w = (n) => `${(n / max) * 100}%`;
  return (
    <div className="split-bar" title={`Internal ${internal}, external ${external}`}>
      {internal > 0 && <span className="s1" style={{ width: w(internal) }} />}
      {external > 0 && <span className="s2" style={{ width: w(external) }} />}
    </div>
  );
}

/** Placements month-wise: internal (KPI 1, from the companies) and external (uploaded placed-students list). */
export default function Placements() {
  const { user } = useAuth();
  const canImport = isStaff(user);
  const [f, setF] = useStickyState('placements', { from: '', to: '' });
  const q = new URLSearchParams({ ...(f.from && { from: f.from }), ...(f.to && { to: f.to }) });
  const r = useLoad(() => api(`/placements?${q}`), [q.toString()]);
  const d = r.data;
  const [flash, setFlash] = useFlash();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const fileRef = useRef(null);
  const [search, setSearch] = useState('');
  const [source, setSource] = useState('');
  const [month, setMonth] = useState('');
  const [shown, setShown] = useState(PAGE);

  const months = useMemo(() => [...new Set([curMonth(), ...(d?.availableMonths || [])])].sort().reverse(), [d]);
  const from = f.from || d?.from || curMonth(), to = f.to || d?.to || from;
  const max = d ? Math.max(0, ...d.months.map((m) => m.total)) : 0;

  const students = useMemo(() => {
    const t = search.trim().toLowerCase();
    return (d?.students || []).filter((s) => (!source || s.source === source) && (!month || s.month === month)
      && (!t || `${s.name} ${s.code} ${s.company} ${s.role} ${s.batch}`.toLowerCase().includes(t)));
  }, [d, search, source, month]);

  const copyToSheet = async () => {
    setBusy(true); setError(null);
    try {
      const x = await api('/placements/write-sheet', { method: 'POST', timeout: 120000 });
      setFlash(`${x.rows} placements written to the Placements tab of the tracker sheet.`);
      r.reload();
    } catch (err) { setError(err); } finally { setBusy(false); }
  };

  const upload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true); setError(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const x = await api('/placements/import', { method: 'POST', form: fd, timeout: 120000 });
      setFlash(`${x.imported} external placements loaded.${x.skipped.notExternal ? ` ${x.skipped.notExternal} internal rows skipped (counted from the companies).` : ''}${SHEET_NOTE[x.sheet]?.(x) || ''}`);
      r.reload();
    } catch (err) { setError(err); } finally { setBusy(false); }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow"><Icon name="award" size={13} /> Placements</div>
          <h1>Placements</h1>
          <p className="muted m0">Internal placements come from the companies in the tracker (KPI 1). External placements come from the placed-students list.</p>
        </div>
        <div className="toolbar">
          <label className="row gap-s m0"><span className="small muted">From</span>
            <select className="compact" value={from} onChange={(e) => setF({ ...f, from: e.target.value, to: to < e.target.value ? e.target.value : to })}>
              {months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
            </select>
          </label>
          <label className="row gap-s m0"><span className="small muted">To</span>
            <select className="compact" value={to} onChange={(e) => setF({ ...f, to: e.target.value })}>
              {months.filter((m) => m >= from).map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
            </select>
          </label>
          {canImport && (
            <>
              <input ref={fileRef} type="file" accept=".csv,text/csv" hidden onChange={upload} />
              <button type="button" className="btn primary compact" disabled={busy} onClick={() => fileRef.current?.click()}>
                <Icon name="upload" size={16} /> {busy ? 'Working...' : 'Upload CSV'}
              </button>
              {d?.lastImport && <button type="button" className="btn ghost compact" disabled={busy} onClick={copyToSheet}><Icon name="sheet" size={16} /> Copy to sheet</button>}
            </>
          )}
        </div>
      </div>
      {flash && <div className="alert info"><Icon name="info" /> <span>{flash}</span></div>}
      <ErrorBox error={error || r.error} />
      {!d ? <Spinner /> : (
        <>
          <p className="muted small m0">
            {d.lastImport
              ? `Placed-students list uploaded ${fmtDateTime(d.lastImport.at)}${d.lastImport.byName ? ` by ${d.lastImport.byName}` : ''} (${d.lastImport.rows} external placements).`
              : canImport ? 'No placed-students list uploaded yet. Use "Upload CSV" with the "All Placed Students" export.' : 'The placed-students list has not been uploaded yet.'}
            {d.sheetCopy && (d.sheetCopy.error
              ? <span className="text-red"> Copy in the tracker sheet failed {fmtDateTime(d.sheetCopy.at)}: {d.sheetCopy.error}</span>
              : ` Copied to the tracker sheet's Placements tab ${fmtDateTime(d.sheetCopy.at)} (${d.sheetCopy.rows} rows).`)}
          </p>

          <div className="stats">
            <div className="stat"><div className="stat-value">{d.total.total}</div><div className="stat-label">Total placed</div></div>
            <div className="stat"><div className="stat-value">{d.total.internal}</div><div className="stat-label"><span className="key s1" /> Internal</div></div>
            <div className="stat"><div className="stat-value">{d.total.external}</div><div className="stat-label"><span className="key s2" /> External</div></div>
            {d.sources.filter((s) => d.total.bySource[s]).map((s) => (
              <div key={s} className="stat"><div className="stat-value">{d.total.bySource[s]}</div><div className="stat-label">External: {s}</div></div>
            ))}
          </div>

          <div className="card flush">
            <div className="card-head pad"><h3><Icon name="chart" /> Month-wise</h3>
              <span className="legend small muted"><span><span className="key s1" /> Internal</span><span><span className="key s2" /> External</span></span>
            </div>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Month</th><th className="num">Internal</th><th className="num">External</th>
                    {d.sources.map((s) => <th key={s} className="num sub">{s}</th>)}
                    <th className="num">Total</th><th className="bar-col"><span className="sr-only">Split</span></th>
                  </tr>
                </thead>
                <tbody>
                  {[...d.months].reverse().map((m) => (
                    <tr key={m.month}>
                      <td className="nowrap"><b>{monthLabel(m.month)}</b></td>
                      <td className="num">{m.internal}</td>
                      <td className="num">{m.external}</td>
                      {d.sources.map((s) => <td key={s} className="num muted">{m.bySource[s] || '-'}</td>)}
                      <td className="num"><b>{m.total}</b></td>
                      <td className="bar-col"><SplitBar internal={m.internal} external={m.external} max={max} /></td>
                    </tr>
                  ))}
                </tbody>
                {d.months.length > 1 && (
                  <tfoot>
                    <tr>
                      <td><b>Overall</b></td>
                      <td className="num"><b>{d.total.internal}</b></td>
                      <td className="num"><b>{d.total.external}</b></td>
                      {d.sources.map((s) => <td key={s} className="num"><b>{d.total.bySource[s] || '-'}</b></td>)}
                      <td className="num"><b>{d.total.total}</b></td>
                      <td />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
            <p className="muted tiny" style={{ padding: '0 14px 12px' }}>
              Internal: students placed through tracker companies, in the month of the confirmation date. External: by placed date (when only a month name was typed, the year it was added).
            </p>
          </div>

          <div className="card flush">
            <div className="card-head pad"><h3><Icon name="users" /> External placements</h3><span className="muted small">{students.length} of {d.students.length}</span></div>
            <div className="toolbar pad-x">
              <div className="input-icon"><Icon name="search" size={16} /><input placeholder="Search student, ID, company or role" value={search} onChange={(e) => { setSearch(e.target.value); setShown(PAGE); }} /></div>
              <select className="compact" value={source} onChange={(e) => { setSource(e.target.value); setShown(PAGE); }} aria-label="Source">
                <option value="">All sources</option>
                {d.sources.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
              <select className="compact" value={month} onChange={(e) => { setMonth(e.target.value); setShown(PAGE); }} aria-label="Month">
                <option value="">All months</option>
                {[...d.months].reverse().filter((m) => m.external).map((m) => <option key={m.month} value={m.month}>{monthLabel(m.month)} ({m.external})</option>)}
              </select>
            </div>
            {!students.length ? <Empty>No external placements {d.students.length ? 'match these filters' : 'in these months'}.</Empty> : (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>Student</th><th>Company</th><th>Role</th><th>CTC</th><th>Source</th><th>Month</th></tr></thead>
                  <tbody>
                    {students.slice(0, shown).map((s) => (
                      <tr key={s.id}>
                        <td><b>{s.name}</b><div className="tiny muted">{[s.code, s.batch].filter(Boolean).join(' / ')}</div></td>
                        <td>{s.company || '-'}</td>
                        <td className="small">{s.role || '-'}</td>
                        <td className="small nowrap">{s.ctc ? (/^na$/i.test(s.ctc) ? '-' : lpa(s.ctc)) : '-'}</td>
                        <td className="small">{s.source}</td>
                        <td className="small nowrap">{monthLabel(s.month)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {students.length > shown && <div className="row center pad"><button type="button" className="btn ghost" onClick={() => setShown(shown + PAGE)}>Show more ({students.length - shown} left)</button></div>}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
