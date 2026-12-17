import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth, useLoad, isStaff, Stat, Spinner, ErrorBox, Empty, CompanyStatus, monthLabel } from '../ui.jsx';
import { Icon } from '../icons.jsx';
import { RoundFunnel, HBars } from '../charts.jsx';

const pct = (a, b) => {
  if (!b) return '-';
  const v = (a / b) * 100;
  return `${v > 0 && v < 10 ? Math.round(v * 10) / 10 : Math.round(v)}%`;
};
const fmtHours = (h) => (h ? `${Math.round(h * 10) / 10} h` : '-');

/** Furthest round a company has results for, e.g. "Technical Round 1: 12 of 40 cleared". */
function lastRound(c) {
  const done = c.rounds.filter((r) => r.cleared != null);
  const r = done[done.length - 1];
  if (!r) return <span className="muted">No numbers</span>;
  return <>{r.name}: <b>{r.cleared}</b>{r.appeared != null && <span className="muted"> of {r.appeared}{r.estimated ? ' est.' : ''}</span>}</>;
}

export default function Analytics() {
  const { user } = useAuth();
  const mgr = isStaff(user);
  const [month, setMonth] = useState('');
  const [who, setWho] = useState('');
  const users = useLoad(() => (mgr ? api('/users') : Promise.resolve([])), [mgr]);
  const a = useLoad(() => api(`/companies/analytics?${new URLSearchParams({ ...(month && { month }), ...(who && { user: who }) })}`), [month, who]);
  const d = a.data;
  const [view, setView] = useState('chart');

  const funnelRows = (d?.rounds || []).map((g) => {
    const has = g.appeared > 0 || g.cleared > 0; // totals only include rounds with a result
    const withResults = g.decided ?? null;
    return {
      key: g.name, label: g.name,
      sub: `${g.companies} compan${g.companies === 1 ? 'y' : 'ies'}${withResults != null && withResults < g.companies ? `, ${withResults} with results` : ''}`,
      appeared: has ? g.appeared : null, cleared: has ? g.cleared : null, rejected: has ? g.rejected : null,
      decided: has, estimated: g.estimated > 0,
    };
  });
  const trainingTotal = (d?.training || []).reduce((t, x) => ({ sessions: t.sessions + x.sessions, students: t.students + x.students, hours: t.hours + x.hours }), { sessions: 0, students: 0, hours: 0 });

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow"><Icon name="chart" size={13} /> Analysis</div>
          <h1>Placement analytics</h1>
          <p className="muted m0">Round-wise results, company outcomes and training, from the sheet and from what ASEs enter in the app.</p>
        </div>
        <div className="toolbar">
          <select className="compact" value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Month">
            <option value="">All months</option>
            {(d?.months || []).map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
          </select>
          {mgr && (
            <select className="compact" value={who} onChange={(e) => setWho(e.target.value)} aria-label="ASE">
              <option value="">Whole team</option>
              {(users.data || []).filter((u) => u.active && u.role === 'employee').map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          )}
        </div>
      </div>

      <ErrorBox error={a.error} />
      {d?.summary && (
        <div className="split">
          <div className="card flush">
            <div className="card-head" style={{ padding: '18px 20px 0' }}><h3><Icon name="layers" /> {month ? monthLabel(month) : 'All months'}: summary</h3></div>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th /><th className="num">Hired / Rejected and Closed</th><th className="num">Rest</th><th className="num">Total</th></tr></thead>
                <tbody>
                  {d.summary.split.map((r) => (
                    <tr key={r.label} className={/not marked/i.test(r.label) ? 'dim' : ''}>
                      <td>{r.label}</td><td className="num">{r.closed}</td><td className={`num ${/relevan/i.test(r.label) ? 'hl' : ''}`}>{r.rest}</td><td className="num"><b>{r.total}</b></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted tiny" style={{ padding: '0 14px 12px' }}>Relevant / irrelevant position and "Exclusive for INT OFF" are set on each company page.</p>
          </div>
          <div className="card flush">
            <div className="card-head" style={{ padding: '18px 20px 0' }}><h3><Icon name="target" /> By status</h3></div>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Status</th><th className="num">Companies</th><th className="num">Openings</th></tr></thead>
                <tbody>
                  {d.summary.byStatus.map((r) => (
                    <tr key={r.label}><td>{r.placed ? <b>{r.label}</b> : r.label}</td><td className="num">{r.companies}</td><td className="num">{r.placed ? <b>{r.openings}</b> : r.openings}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted tiny" style={{ padding: '0 14px 12px' }}>Students got placed: companies with placements, and students placed.</p>
          </div>
        </div>
      )}
      {!d ? <Spinner /> : (
        <>
          <div className="stats">
            <Stat label="Companies" value={d.totals.companies} />
            <Stat label="In progress" value={d.totals.inProgress} tone="amber" />
            <Stat label="Hired and closed" value={d.totals.hired} tone="green" />
            <Stat label="Students applied" value={d.totals.applied} tone="blue" />
            <Stat label="Students placed" value={d.totals.placed} tone="gold" />
            <Stat label="Applied to placed" value={pct(d.totals.placed, d.totals.applied)} />
          </div>

          <div className="card">
            <div className="card-head">
              <h3><Icon name="layers" /> Round-wise funnel</h3>
              <span className="muted small">All companies{month ? ` in ${monthLabel(month)}` : ''}, grouped by round name</span>
            </div>
            <RoundFunnel rows={funnelRows} emptyText="No round results yet. ASEs add them on each company page (Update rounds)." />
          </div>

          <div className="card flush">
            <div className="card-head" style={{ padding: '18px 20px 0' }}>
              <h3><Icon name="company" /> Company results</h3>
              <span className="muted small">{d.companies.length} compan{d.companies.length === 1 ? 'y' : 'ies'}</span>
            </div>
            {!d.companies.length ? <Empty>No companies for this filter.</Empty> : (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>Company</th><th>ASE</th><th>Status</th><th className="num">Applied</th><th>Furthest round</th><th className="num">Placed</th><th className="num">Conversion</th></tr></thead>
                  <tbody>
                    {d.companies.map((c) => (
                      <tr key={c.id}>
                        <td><Link to={`/companies/${c.id}`}><b>{c.name}</b></Link><div className="muted tiny">{monthLabel(c.month)}</div></td>
                        <td className="small">{c.ase || <span className="text-red">No ASE</span>}</td>
                        <td><CompanyStatus status={c.status} std={c.std} /></td>
                        <td className="num">{c.applied || '-'}</td>
                        <td className="small">{lastRound(c)}</td>
                        <td className="num"><b>{c.placed || '-'}</b></td>
                        <td className="num">{pct(c.placed, c.applied)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="card">
            <div className="card-head">
              <h3><Icon name="training" /> Training given</h3>
              <div className="row gap-s wrap">
                <span className="muted small">{trainingTotal.sessions} session{trainingTotal.sessions === 1 ? '' : 's'} · {trainingTotal.students} student attendances · {fmtHours(trainingTotal.hours)}</span>
                <div className="seg">
                  <button type="button" className={view === 'chart' ? 'on' : ''} onClick={() => setView('chart')}>Chart</button>
                  <button type="button" className={view === 'table' ? 'on' : ''} onClick={() => setView('table')}>Table</button>
                </div>
              </div>
            </div>
            {!d.training.length ? <Empty>No guidance meets or mock interviews marked done{month ? ` in ${monthLabel(month)}` : ''}.</Empty> : view === 'chart' ? (
              <>
                <p className="muted small m0 mb-s">Sessions marked done per ASE</p>
                <HBars rows={d.training.map((t) => ({
                  key: t.name, label: t.name, value: t.sessions, unit: t.sessions === 1 ? 'session' : 'sessions',
                  sub: `${t.students} students · ${fmtHours(t.hours)}`,
                  tip: `${t.guidance} guidance meet${t.guidance === 1 ? '' : 's'}, ${t.mock} mock interview${t.mock === 1 ? '' : 's'}, ${t.students} students, ${fmtHours(t.hours)}`,
                }))} />
              </>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>ASE</th><th className="num">Sessions</th><th className="num">Guidance meets</th><th className="num">Mock interviews</th><th className="num">Students attended</th><th className="num">Hours</th></tr></thead>
                  <tbody>
                    {d.training.map((t) => (
                      <tr key={t.name}><td><b>{t.name}</b></td><td className="num">{t.sessions}</td><td className="num">{t.guidance}</td><td className="num">{t.mock}</td><td className="num">{t.students}</td><td className="num">{fmtHours(t.hours)}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="muted tiny mt-s">Students and hours come from the "mark session done" form.</p>
          </div>
        </>
      )}
    </div>
  );
}
