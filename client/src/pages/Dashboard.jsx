import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fmtDate, timeAgo, isOverdue } from '../api.js';
import { useAuth, useLoad, isStaff, Stat, Spinner, ErrorBox, Empty, StatusBadge, CompanyStatus, KIND, KindIcon, monthLabel, SheetQueueNote } from '../ui.jsx';
import { Icon } from '../icons.jsx';
import { IrpHomeCard } from '../irp.jsx';

const greeting = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };
const dayParts = (iso) => { const d = new Date(`${iso}T00:00:00`); return { d: d.getDate(), m: d.toLocaleDateString('en-IN', { month: 'short' }), w: d.toLocaleDateString('en-IN', { weekday: 'long' }) }; };
const waLink = (text) => `https://wa.me/?text=${encodeURIComponent(text)}`;
const time12 = (t) => (t ? `${Number(t.slice(0, 2)) % 12 || 12}:${t.slice(3)} ${Number(t.slice(0, 2)) < 12 ? 'AM' : 'PM'}` : '');

/** Upcoming interviews (round dates and drives) for the next 7 days, with a WhatsApp share of today's / tomorrow's list. */
export function InterviewsCard() {
  const iv = useLoad(() => api('/companies/interviews?days=7'));
  const d = iv.data;
  return (
    <div className="card">
      <div className="card-head">
        <h3><Icon name="calendar" /> Upcoming interviews</h3>
        {d && (
          <div className="row gap-s wrap">
            {d.share.today && <a className="btn small ghost" href={waLink(d.share.today)} target="_blank" rel="noreferrer noopener"><Icon name="send" size={15} /> Share today</a>}
            {d.share.tomorrow && <a className="btn small ghost" href={waLink(d.share.tomorrow)} target="_blank" rel="noreferrer noopener"><Icon name="send" size={15} /> Share tomorrow</a>}
          </div>
        )}
      </div>
      {!d ? (iv.error ? <ErrorBox error={iv.error} /> : <Spinner />) : !d.list.length ? (
        <Empty>No interviews in the next 7 days. {d.canEdit ? <Link to="/interviews">Post an interview update</Link> : 'They show up here as soon as dates are set.'}</Empty>
      ) : (
        <ul className="iv-list">
          {d.list.slice(0, 12).map((x, i) => {
            const p = dayParts(x.date);
            const tag = x.date === d.today ? 'today' : x.date === d.tomorrow ? 'tomorrow' : '';
            return (
              <li key={`${x.companyId}-${x.n}-${i}`}>
                <span className={`iv-date ${tag}`}><b>{p.d}</b><span>{p.m}</span></span>
                <div className="grow">
                  <Link to={`/companies/${x.companyId}`}><b>{x.company}</b></Link>
                  <div className="muted small">{x.time && <b className="text-gold">{time12(x.time)} · </b>}{x.round}{x.ase ? ` · ${x.ase}` : ''}{x.conductedBy ? ` · by ${x.conductedBy}` : ''}</div>
                </div>
                <span className={`badge ${tag === 'today' ? 'indigo' : tag === 'tomorrow' ? 'gold' : 'gray'} plain`}>{tag === 'today' ? 'Today' : tag === 'tomorrow' ? 'Tomorrow' : p.w}</span>
              </li>
            );
          })}
        </ul>
      )}
      <Link to="/interviews" className="link small mt-s">{d?.list.length > 12 ? `${d.list.length - 12} more this week. ` : ''}All interviews{d?.canEdit ? ' and updates' : ''}</Link>
    </div>
  );
}

const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);
function Bar({ value }) {
  if (value == null) return null;
  return <div className="kpi-bar"><span className={value >= 100 ? 'done' : ''} style={{ width: `${Math.min(100, value)}%` }} /></div>;
}
function KpiTile({ label, value, sub, bar, tone }) {
  return (
    <div className={`stat ${tone || ''}`}>
      <div className="stat-value">{value}</div>
      <div className="stat-label">{label}</div>
      {sub && <div className="small muted">{sub}</div>}
      <Bar value={bar} />
    </div>
  );
}

/** Monthly KPIs: companies, positions closed, openings closed, placements vs target. Month = requirement date. */
function Kpis({ mgr }) {
  const [month, setMonth] = useState('');
  const [who, setWho] = useState('');
  const k = useLoad(() => api(`/companies/kpis?${new URLSearchParams({ ...(month && { month }), ...(who && { user: who }) })}`), [month, who]);
  if (!k.data) return k.error ? <ErrorBox error={k.error} /> : <Spinner />;
  const { me, team, companies } = k.data;
  const showPerson = !mgr || who;
  return (
    <div className="card form">
      <div className="row between wrap gap-s">
        <h3 className="m0 row gap-s"><Icon name="target" className="text-gold" /> {showPerson ? `KPIs${mgr ? ` · ${me.user.name}` : ''}` : 'Team KPIs'}</h3>
        <div className="row gap-s">
          {mgr && who && <button className="btn small ghost" onClick={() => setWho('')}><Icon name="back" size={15} /> Team</button>}
          <select className="compact" value={k.data.month} onChange={(e) => setMonth(e.target.value)} aria-label="Month">
            {[...new Set([k.data.month, ...k.data.months])].map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
          </select>
        </div>
      </div>
      {showPerson ? (
        <>
          <div className="stats">
            <KpiTile label="Companies this month" value={me.companies} />
            <KpiTile label="Positions closed" value={`${me.positionsClosed} / ${me.companies}`} sub="Hired & Closed" bar={pct(me.positionsClosed, me.companies)} tone="blue" />
            <KpiTile label="Openings closed" value={`${me.placed} / ${me.openings}`} sub={me.fillPct != null ? `${me.fillPct}% of openings filled` : 'No openings recorded'} bar={me.fillPct} tone="gold" />
            <KpiTile label="Target" value={me.target ? `${me.targetPct}%` : '-'} sub={me.target ? `${me.placed} of ${me.target} placements` : 'No monthly target set'} bar={me.targetPct} tone="green" />
          </div>
          {companies.length > 0 && (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Company</th><th>Status</th><th>Openings</th><th>Placed</th></tr></thead>
                <tbody>
                  {companies.map((c) => (
                    <tr key={c.id}>
                      <td><Link to={`/companies/${c.id}`}><b>{c.name}</b></Link></td>
                      <td><CompanyStatus status={c.status} std={c.std_status} /></td>
                      <td>{c.openings}</td>
                      <td>{c.placed}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>ASE</th><th>Companies</th><th>Positions closed</th><th>Openings closed</th><th>Target</th></tr></thead>
            <tbody>
              {team.map((t) => (
                <tr key={t.user.id}>
                  <td><button className="link" onClick={() => setWho(String(t.user.id))}><b>{t.user.name}</b></button></td>
                  <td>{t.companies}</td>
                  <td>{t.positionsClosed}</td>
                  <td>{t.placed} / {t.openings}{t.fillPct != null && <span className="muted small"> ({t.fillPct}%)</span>}</td>
                  <td style={{ minWidth: 130 }}>{t.target ? <>{t.placed} / {t.target} · <b>{t.targetPct}%</b><Bar value={t.targetPct} /></> : <span className="muted small">Not set (Team, Edit)</span>}</td>
                </tr>
              ))}
              {!team.length && <tr><td colSpan="5" className="muted">No companies in {monthLabel(k.data.month)}.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function Dashboard() {
  const { user } = useAuth();
  const dash = useLoad(() => api('/dashboard'));
  const mine = useLoad(() => api('/tasks?scope=mine&status=active'));
  const mgr = isStaff(user);
  const mentor = user.role === 'mentor';
  const d = dash.data;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">{new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</div>
          <h1>{greeting()}, {user.name.split(' ')[0]}</h1>
          <p className="muted">{mgr ? 'Here is how the team is doing.' : 'Here is what needs your attention.'}</p>
        </div>
      </div>
      {!mentor && <nav className="quick" aria-label="Quick actions">
        <Link to="/updates?add=1" className="primary"><Icon name="message" size={18} /> Add day update</Link>
        <Link to={mgr ? '/interviews' : '/tasks?scope=mine'}><Icon name={mgr ? 'calendar' : 'tasks'} size={18} /> {mgr ? 'Interviews' : 'My tasks'}</Link>
        <Link to="/companies"><Icon name="company" size={18} /> {mgr ? 'Companies' : 'My companies'}</Link>
        <Link to="/kpis"><Icon name="target" size={18} /> KPIs</Link>
      </nav>}
      <ErrorBox error={dash.error} />
      {!d ? <Spinner /> : (
        <>
          {mgr && d.team && (
            <>
              <h2 className="section-title">Team</h2>
              <div className="stats">
                <Stat label="Awaiting your review" value={d.team.awaitingReview} tone="blue" to="/tasks?scope=review" />
                <Stat label="Pending tasks" value={d.team.open} tone="amber" to="/tasks?status=open" />
                <Stat label="Overdue" value={d.team.overdue} tone="red" to="/tasks?status=overdue" />
                <Stat label="Completed this week" value={d.team.doneThisWeek} tone="green" to="/tasks?status=approved" />
                <Stat label="Active companies" value={d.team.activeCompanies} to="/companies?active=1" />
                {d.team.unassigned > 0 && <Stat label="Unassigned tasks" value={d.team.unassigned} tone="red" to="/tasks?unassigned=1" />}
              </div>
              <SheetQueueNote sheet={d.sheet} />
              {d.lastSync && (
                <p className={`small ${d.lastSync.error ? 'text-red' : 'muted'}`}>
                  <Icon name="sheet" size={14} /> {d.lastSync.error ? `Last sheet sync failed: ${d.lastSync.error}` : `Sheet synced ${timeAgo(d.lastSync.at)} · ${d.lastSync.companies} companies`}
                  {d.lastSync.unmatchedOwners?.length > 0 && <> · <Link to="/users">{d.lastSync.unmatchedOwners.length} owner name(s) not linked to a user</Link></>}
                </p>
              )}

              <div className="split">
                <InterviewsCard />
                <div className="card">
                  <div className="card-head"><h3><Icon name="chart" /> Analysis</h3></div>
                  <p className="small muted m0">Round-wise funnel (appeared, cleared, rejected), company results and training given by each ASE, month by month.</p>
                  <Link to="/analytics" className="btn ghost mt"><Icon name="chart" size={16} /> Open analytics</Link>
                </div>
              </div>

              <Kpis mgr />

              <div className="card">
                <div className="card-head"><h3><Icon name="users" /> Tasks by owner</h3></div>
                <div className="table-wrap">
                  <table className="table">
                    <thead><tr><th>Owner</th><th>Active companies</th><th>Pending</th><th>Overdue</th><th>In review</th><th>Completed</th></tr></thead>
                    <tbody>
                      {d.byOwner.map((o) => (
                        <tr key={o.id}>
                          <td><Link to={`/tasks?assignee=${o.id}&status=active`}><b>{o.name}</b></Link></td>
                          <td>{o.companies}</td>
                          <td>{o.open ? <span className="badge amber">{o.open}</span> : 0}</td>
                          <td>{o.overdue ? <span className="badge red">{o.overdue}</span> : 0}</td>
                          <td>{o.submitted}</td>
                          <td>{o.approved}</td>
                        </tr>
                      ))}
                      {!d.byOwner.length && <tr><td colSpan="6" className="muted">No owners yet. Add employees with their sheet name in Team.</td></tr>}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}

          <IrpHomeCard staff={mgr} />

          {!mgr && !mentor && <><InterviewsCard /><Kpis /></>}

          {(!mgr || d.my.companies > 0 || d.my.open > 0 || d.my.submitted > 0) && <>
          <h2 className="section-title">My work</h2>
          <div className="stats">
            <Stat label="My pending tasks" value={d.my.open} tone="amber" to="/tasks?scope=mine&status=open" />
            <Stat label="Overdue" value={d.my.overdue} tone="red" to="/tasks?scope=mine&status=overdue" />
            <Stat label="Sent for review" value={d.my.submitted} tone="blue" to="/tasks?scope=mine&status=submitted" />
            <Stat label="My companies" value={d.my.companies} to="/companies" />
          </div>
          </>}
        </>
      )}

      <div className="card">
        <div className="card-head"><h3><Icon name="checkCircle" /> To do</h3>{mine.data?.length > 15 && <Link to="/tasks?scope=mine&status=active" className="link small">All {mine.data.length}</Link>}</div>
        {mine.loading && !mine.data ? <Spinner /> : !mine.data?.length ? (
          <Empty>Nothing pending. You are all caught up.</Empty>
        ) : (
          <ul className="task-list">
            {mine.data.slice(0, 15).map((t) => (
              <li key={t.id}>
                <Link to={`/tasks/${t.id}`} className={`task-row ${isOverdue(t) ? 'overdue' : ''}`}>
                  <KindIcon kind={KIND[t.kind] ? t.kind : 'general'} />
                  <div className="grow">
                    <div className="task-title">{t.title}</div>
                    <div className="muted small">{t.company_name || 'General'}{t.due_at && <> · {t.kind === 'session' ? 'On' : 'Due'} {fmtDate(t.due_at)}</>}</div>
                  </div>
                  <StatusBadge task={t} />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
