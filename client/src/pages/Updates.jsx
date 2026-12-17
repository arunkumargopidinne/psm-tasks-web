import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, fmtDate } from '../api.js';
import { useAuth, useLoad, isStaff, Spinner, ErrorBox, Empty, Modal, useFlash, sheetNote } from '../ui.jsx';
import { Icon } from '../icons.jsx';
import { DayUpdateForm } from '../dayUpdates.jsx';

const iso = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const today = () => iso(new Date());
const dayLabel = (d) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });

/**
 * Day updates: what happened in each company's rounds, day by day (from the app and the tracker's Day_updates tab).
 * Admins / Ops see everyone, ASEs their companies. "Still missing" lists running companies without an update on the last day.
 */
export default function Updates() {
  const { user } = useAuth();
  const staff = isStaff(user);
  const [sp, setSp] = useSearchParams();
  const [range, setRange] = useState({ from: today(), to: today() });
  const [who, setWho] = useState('');
  const [adding, setAdding] = useState(sp.get('add') === '1');
  const [flash, setFlash] = useFlash();
  const users = useLoad(() => (staff ? api('/users') : Promise.resolve([])), [staff]);
  const list = useLoad(() => api(`/day-updates?${new URLSearchParams({ ...range, ...(who && { user: who }) })}`), [range.from, range.to, who]);
  const mine = useLoad(() => api('/companies?active=1'));
  useEffect(() => { if (sp.get('add')) { sp.delete('add'); setSp(sp, { replace: true }); } }, []);

  const preset = (days) => setRange({ from: iso(new Date(Date.now() - days * 864e5)), to: today() });
  const d = list.data;
  const dates = d ? [...new Set(d.updates.map((u) => u.date))] : [];
  const missingIds = new Set((d?.missing || []).flatMap((m) => m.companies.map((c) => c.id)));
  const companies = (mine.data || []).map((c) => ({ id: c.id, name: c.name, missing: missingIds.has(c.id) }))
    .sort((a, b) => b.missing - a.missing || a.name.localeCompare(b.name));
  const sync = async () => {
    try { const r = await api('/day-updates/sync', { method: 'POST' }); setFlash(`Read the Day_updates tab: ${r.added} new update${r.added === 1 ? '' : 's'}.`); list.reload(); }
    catch (e) { setFlash(e.message); }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow"><Icon name="message" size={13} /> Day updates</div>
          <h1>Company updates</h1>
          <p className="muted m0">What happened in each company's rounds, day by day. Reminders go out at 4, 5 and 6 pm for running companies without today's update.</p>
        </div>
        <div className="toolbar">
          {staff && <button className="btn ghost" onClick={sync}><Icon name="refresh" size={16} /> Read sheet</button>}
          <button className="btn primary" onClick={() => setAdding(true)}><Icon name="plus" size={16} /> Add update</button>
        </div>
      </div>
      {flash && <div className="alert info"><Icon name="info" /> <span>{flash}</span></div>}

      <div className="toolbar">
        <div className="seg">
          <button type="button" className={range.from === today() && range.to === today() ? 'on' : ''} onClick={() => preset(0)}>Today</button>
          <button type="button" onClick={() => setRange({ from: iso(new Date(Date.now() - 864e5)), to: iso(new Date(Date.now() - 864e5)) })}>Yesterday</button>
          <button type="button" onClick={() => preset(6)}>7 days</button>
          <button type="button" onClick={() => preset(29)}>30 days</button>
        </div>
        <label className="row gap-s m0"><span className="small muted">From</span><input type="date" className="compact" value={range.from} max={range.to} onChange={(e) => setRange({ ...range, from: e.target.value })} /></label>
        <label className="row gap-s m0"><span className="small muted">To</span><input type="date" className="compact" value={range.to} min={range.from} max={today()} onChange={(e) => setRange({ ...range, to: e.target.value })} /></label>
        {staff && (
          <select className="compact" value={who} onChange={(e) => setWho(e.target.value)} aria-label="ASE">
            <option value="">All ASEs</option>
            {(users.data || []).filter((u) => u.active && u.role === 'employee').map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        )}
      </div>

      <ErrorBox error={list.error} />
      {!d ? <Spinner /> : (
        <div className="split">
          <div className="stack">
            {!d.updates.length ? <div className="card"><Empty>No updates for {d.from === d.to ? fmtDate(`${d.from}T00:00:00`) : 'these dates'}.</Empty></div> : dates.map((day) => (
              <div key={day}>
                <h3 className="section-title" style={{ margin: '4px 0 8px' }}>{dayLabel(day)}</h3>
                <div className="card flush">
                  {d.updates.filter((u) => u.date === day).map((u) => (
                    <div key={u.id} className="iv-row" style={{ alignItems: 'flex-start' }}>
                      <div className="grow">
                        <div className="row between gap-s wrap">
                          <span>{u.company_id ? <Link to={`/companies/${u.company_id}`}><b>{u.company_name}</b></Link> : <b>{u.company_name}</b>}{u.round && <span className="muted small"> · {u.round}</span>}</span>
                          <span className="tiny muted">{u.ase ? `ASE ${u.ase}` : ''}{u.source === 'sheet' ? ' · from the sheet' : u.by_name ? ` · by ${u.by_name}` : ''}</span>
                        </div>
                        <div className="small pre mt-s">{u.text}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <div className="stack">
            <div className={`card ${d.missing.length ? 'highlight' : ''}`}>
              <div className="card-head"><h3><Icon name="alert" /> Still missing</h3><span className="muted small">{fmtDate(`${d.missingDay}T00:00:00`)}</span></div>
              {!d.missing.length ? <Empty>Every running company has an update.</Empty> : (
                <ul className="plain">
                  {d.missing.map((m) => (
                    <li key={m.user?.id} className="past-item">
                      <b className="small">{m.user?.name || 'Unknown'}</b>
                      <div className="small">{m.companies.map((c, i) => <span key={c.id}>{i > 0 && ', '}<Link to={`/companies/${c.id}`}>{c.name}</Link></span>)}</div>
                    </li>
                  ))}
                </ul>
              )}
              <p className="muted tiny mt-s m0">Running = Started, In progress or Process done.</p>
            </div>
          </div>
        </div>
      )}

      {adding && (
        <Modal title="Day update" onClose={() => setAdding(false)}>
          <DayUpdateForm companies={companies} onCancel={() => setAdding(false)} onDone={(r) => { setAdding(false); setFlash(`Update saved.${sheetNote(r)}`); list.reload(); }} />
        </Modal>
      )}
    </div>
  );
}
