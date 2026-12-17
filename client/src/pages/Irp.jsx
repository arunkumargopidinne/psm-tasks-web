import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, timeAgo } from '../api.js';
import { useLoad, Spinner, ErrorBox, Empty, Stat, useFlash } from '../ui.jsx';
import { Icon } from '../icons.jsx';
import { CheckBadge, InteractionModal } from '../irp.jsx';

const first = (n) => (n || '').split(' ')[0];

const clock = (iso) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
const dayLabel = (d) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
/** "Today, 4:10 pm" / "3 days ago" / "Never" */
const LastTalk = ({ s }) => (s.gap == null ? <span className="text-red">Never</span> : s.talkedToday ? <b className="text-green">Today, {clock(s.lastTalk)}</b> : <span className={s.gap >= 3 ? 'text-red' : ''}>{s.gap === 1 ? 'Yesterday' : `${s.gap} days ago`}</span>);

/** Who interacted with how many students on a day, with times, and who is still waiting. */
function Daily({ staff, slot }) {
  const [day, setDay] = useState('');
  const [open, setOpen] = useState(null);
  const r = useLoad(() => api(`/irp/daily?day=${day}&slot=${slot}`), [day, slot]);
  const d = r.data;
  if (!d) return r.error ? <ErrorBox error={r.error} /> : <Spinner />;
  const show = staff ? open : d.people[0]?.id;
  const p = d.people.find((x) => x.id === show);
  return (
    <>
      <div className="toolbar">
        <label className="row gap-s m0"><span className="small muted">Day</span><input type="date" className="compact" value={d.day} max={d.today} onChange={(e) => { setDay(e.target.value); }} /></label>
        {d.day !== d.today && <button type="button" className="btn small ghost" onClick={() => setDay('')}>Today</button>}
      </div>
      <div className="card flush">
        <div className="card-head irp-pad"><h3><Icon name="users" /> Students interacted with, {dayLabel(d.day)}</h3><span className="small muted">Each student counts once a day. Placed students are not in the follow-up.</span></div>
        {!d.people.length ? <Empty>No students here.</Empty> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>ASE / mentor</th><th className="num">Follow up</th><th className="num">Interacted</th><th className="num">Not contacted</th><th>First / last</th>{d.days.slice(0, 6).map((x) => <th key={x} className="num" title={dayLabel(x)}>{Number(x.slice(8))} {new Date(`${x}T00:00:00`).toLocaleDateString('en-IN', { month: 'short' })}</th>)}</tr></thead>
              <tbody>
                {d.people.map((x) => (
                  <tr key={x.id} className={staff && show === x.id ? 'row-on' : ''}>
                    <td>{staff ? <button type="button" className="link" style={{ textAlign: 'left' }} aria-expanded={show === x.id} onClick={() => setOpen(show === x.id ? null : x.id)}><b>{x.name}</b></button> : <b>{x.name}</b>}</td>
                    <td className="num">{x.followUp}</td><td className="num"><b className={x.done ? 'text-green' : 'text-red'}>{x.done}</b></td><td className="num">{x.pending.length}</td>
                    <td className="small muted nowrap">{x.first ? `${clock(x.first)} / ${clock(x.last)}` : '-'}</td>
                    {x.counts.slice(0, 6).map((n, i) => <td key={d.days[i]} className={`num ${n ? '' : 'muted'}`}>{n}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {staff && !p && d.people.length > 0 && <p className="small muted">Tap a name to see which students, at what time, and who was not contacted.</p>}
      {p && (
        <div className="irp-cols">
          <div className="card">
            <div className="card-head"><h3><Icon name="checkCircle" /> {first(p.name)} interacted with</h3><span className="small muted">{p.done} students</span></div>
            {!p.list.length ? <Empty>No interaction on this day.</Empty> : <ul className="plain updates">{p.list.map((x) => <li key={x.id}><div className="row between gap-s"><Link to={`/irp/${x.student_id}`}><b>{x.student}</b></Link><span className="small muted nowrap">{clock(x.at)} · {x.how}</span></div>{x.remarks && <div className="small pre">{x.remarks}</div>}</li>)}</ul>}
          </div>
          <div className="card">
            <div className="card-head"><h3><Icon name="clock" /> Not contacted on this day</h3><span className="small muted">{p.pending.length} students</span></div>
            {!p.pending.length ? <Empty>Everyone was contacted.</Empty> : <ul className="plain updates">{p.pending.map((x) => <li key={x.id}><div className="row between gap-s"><span><Link to={`/irp/${x.id}`}><b>{x.name}</b></Link>{x.inactive && <span className="tiny text-red"> inactive</span>}</span><span className="small muted nowrap">{x.gap == null ? 'never contacted' : x.gap === 0 ? 'contacted today' : `last ${x.gap} day${x.gap === 1 ? '' : 's'} ago`}</span></div></li>)}</ul>}
          </div>
        </div>
      )}
    </>
  );
}

/** Horizontal bars, biggest first. */
function Bars({ rows, empty }) {
  if (!rows.length) return <Empty>{empty}</Empty>;
  const max = Math.max(...rows.map((r) => r.n));
  return (
    <div className="funnel">
      {rows.slice(0, 12).map((r) => (
        <div key={r.label} className="funnel-row" title={`${r.label}: ${r.n}`}>
          <div className="funnel-label"><b>{r.label}</b></div>
          <div className="funnel-track"><div className="irp-bar" style={{ width: `${(r.n / max) * 80}%` }} /><span className="funnel-val">{r.n}</span></div>
        </div>
      ))}
    </div>
  );
}

function MentorNames({ list, people, onSaved }) {
  return list.map((u) => (
    <div key={u.name} className="alert warn">
      <Icon name="alert" />
      <div className="row gap-s wrap"><span><b>{u.name}</b> has {u.n} students in the sheet but no account. Who is it?</span>
        <select className="compact" defaultValue="" onChange={async (e) => { await api('/irp/mentor-name', { method: 'PUT', body: { name: u.name, user_id: Number(e.target.value) } }); onSaved(); }}>
          <option value="" disabled>Pick a team member</option>
          {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </div>
    </div>
  ));
}

function Analytics({ d, to }) {
  const s = d.summary, ch = d.choices;
  return (
    <>
      <div className="card flush">
        <div className="card-head irp-pad"><h3><Icon name="checkCircle" /> Ready by tech stack</h3><span className="small muted">Set by the ASE / mentor. Mock level comes from the IRP sheet.</span></div>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Stack</th><th className="num">Ready</th><th className="num">Almost ready</th><th className="num">Not ready</th><th className="num">Not set</th><th className="num">Mock L3</th><th className="num">Mock L2</th></tr></thead>
            <tbody>
              {s.ready.map((r) => (
                <tr key={r.key}>
                  <td><Link to={to(`ready=${r.key}`)}><b>{r.label}</b></Link></td>
                  <td className="num"><b className="text-green">{r.Ready}</b></td><td className="num">{r['Almost ready']}</td><td className="num">{r['Not ready']}</td><td className="num muted">{r.unset}</td><td className="num">{r.l3}</td><td className="num">{r.l2}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <div className="irp-cols">
        <div className="card"><div className="card-head"><h3><Icon name="layers" /> Where students are rejected</h3><span className="small muted">{s.rejected} rejections</span></div><Bars rows={s.rejectRounds} empty="No rejections recorded yet." /></div>
        <div className="card"><div className="card-head"><h3><Icon name="alert" /> Concepts behind rejections</h3></div><Bars rows={s.rejectConcepts} empty="Shown once rejections have concepts." /></div>
        <div className="card"><div className="card-head"><h3><Icon name="pause" /> Why students are inactive</h3><span className="small muted">{s.inactive} inactive</span></div><Bars rows={s.inactiveReasons} empty="No student is marked inactive." /></div>
        <div className="card"><div className="card-head"><h3><Icon name="training" /> Concepts students are lacking in</h3></div><Bars rows={s.lacking} empty="Nothing marked yet." /></div>
      </div>
      <div className="card flush">
        <div className="card-head irp-pad"><h3><Icon name="clipboard" /> Checklist</h3></div>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Check</th><th className="num">Done</th><th className="num">In progress</th><th className="num">Time given / needs work</th><th className="num">Not checked</th></tr></thead>
            <tbody>
              {Object.entries(ch.checks).map(([k, c]) => {
                const n = s.checks[k];
                return <tr key={k}><td><b>{c.label}</b></td><td className="num"><b className="text-green">{n.Done}</b></td><td className="num">{n['In progress']}</td><td className="num">{(n['Time given'] || 0) + (n['Needs changes'] || 0) + (n['Needs update'] || 0)}</td><td className="num muted">{n['Not checked']}</td></tr>;
              })}
            </tbody>
          </table>
        </div>
      </div>
      {d.byOwner && (
        <div className="card flush">
          <div className="card-head irp-pad"><h3><Icon name="users" /> By ASE / mentor</h3></div>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Name</th><th className="num">Students</th><th className="num">Interacted today</th><th className="num">No contact 3+ days</th><th className="num">Applying</th><th className="num">Not applying</th><th className="num">Inactive</th><th className="num">Placed</th><th className="num">Resume done</th><th className="num">Ready for a stack</th><th className="num">Applications</th><th className="num">Selected</th><th className="num">Rejected</th></tr></thead>
              <tbody>
                {d.byOwner.map((o) => (
                  <tr key={o.id}>
                    <td><Link to={to(`mentor=${o.id}`)}><b>{o.name}</b></Link></td><td className="num">{o.students}</td><td className="num">{o.talkedToday} / {o.followUp}</td><td className="num">{o.gap3 ? <span className="text-red">{o.gap3}</span> : 0}</td><td className="num">{o.applying}</td><td className="num">{o.notApplying}</td><td className="num">{o.inactive}</td><td className="num">{o.placed}</td>
                    <td className="num">{o.checks.resume.Done}</td><td className="num">{o.readyAny}</td><td className="num">{o.applications}</td><td className="num">{o.selected}</td><td className="num">{o.rejected}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}

export default function Irp() {
  const [q, setQ] = useSearchParams();
  const slot = q.get('slot') || '';
  const r = useLoad(() => api(`/irp?slot=${slot}`), [slot]);
  const to = (params) => `/irp?${params}${slot ? `&slot=${slot}` : ''}`; // links keep the chosen batch
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [talk, setTalk] = useState(null); // student to log an interaction for
  const [flash, setFlash] = useFlash();
  const d = r.data;
  const get = (k) => q.get(k) || '';
  const set = (k, v) => { const n = new URLSearchParams(q); if (v) n.set(k, v); else n.delete(k); setQ(n, { replace: true }); };
  const view = get('view') || 'students';

  const sync = async () => {
    setBusy(true);
    try { const x = await api('/irp/sync', { method: 'POST' }); setFlash(`${x.students} students read from the sheet${x.added ? `, ${x.added} new` : ''}.`); r.reload(); } catch (e) { setFlash(`Could not read the IRP sheet: ${e.message}`); }
    setBusy(false);
  };

  const setApplying = async (s, status) => {
    try { await api(`/irp/${s.id}`, { method: 'PATCH', body: { applying: { status } } }); setFlash(`${s.name}: ${status ? status.toLowerCase() : 'applying status cleared'}.`); } catch (e) { setFlash(e.message); }
    r.reload();
  };

  const t = search.trim().toLowerCase(), ready = get('ready'), show = get('show'), mentor = get('mentor'), round = get('round');
  const list = (d?.students || []).filter((s) =>
    (show === 'removed' ? s.removed : !s.removed)
    && (!t || `${s.name} ${s.code} ${s.batch} ${s.owner || ''} ${s.apps.map((a) => a.company).join(' ')}`.toLowerCase().includes(t))
    && (!mentor || String(s.owner_id || 0) === mentor)
    && (!ready || (ready === 'any' ? Object.values(s.ready).includes('Ready') : s.ready[ready] === 'Ready'))
    && (!round || s.apps.some((a) => a.status === 'Rejected' && a.round === round))
    && (show !== 'pending' || (s.followUp && !s.talkedToday)) && (show !== 'gap' || (s.followUp && (s.gap == null || s.gap >= 3)))
    && (show !== 'prep' || s.followUp) && (show !== 'placed' || s.placement.status === 'Placed') && (show !== 'inactive' || s.classes.status === 'Inactive') && (show !== 'applying' || (s.followUp && s.applying.status === 'Actively applying')) && (show !== 'notapplying' || (s.followUp && s.applying.status === 'Not applying')) && (show !== 'applyunset' || (s.followUp && !s.applying.status))
    && (show !== 'applied' || s.apps.length > 0));

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow"><Icon name="training" size={13} /> IRP</div>
          <h1>{d?.staff === false ? 'My IRP students' : 'IRP students'}</h1>
          <p className="muted m0">Resume, projects, GitHub and LinkedIn checks, companies applied, and readiness for each student.</p>
        </div>
        <div className="toolbar">
          {d && (
            <select className="compact" value={slot} onChange={(e) => set('slot', e.target.value)} aria-label="Batch: morning or afternoon">
              <option value="">All batches ({d.total})</option>
              {d.slots.map((x) => <option key={x.key} value={x.key}>{x.label} ({x.n})</option>)}
            </select>
          )}
          <div className="seg">
            <button type="button" className={view === 'students' ? 'on' : ''} onClick={() => set('view', '')}>Students</button>
            <button type="button" className={view === 'daily' ? 'on' : ''} onClick={() => set('view', 'daily')}>Daily follow-up</button>
            <button type="button" className={view === 'analytics' ? 'on' : ''} onClick={() => set('view', 'analytics')}>Analytics</button>
          </div>
          {d?.staff && <button className="btn ghost" onClick={sync} disabled={busy}><Icon name="refresh" size={16} /> {busy ? 'Reading...' : 'Read sheet'}</button>}
        </div>
      </div>
      {flash && <div className="alert info"><Icon name="info" /> <span>{flash}</span></div>}
      <ErrorBox error={r.error} />
      {!d ? (!r.error && <Spinner />) : (
        <>
          {d.staff && d.sync.ok === false && <div className="alert error"><Icon name="alert" /> <span>The IRP sheet could not be read: {d.sync.error}</span></div>}
          {d.staff && <MentorNames list={d.unknownMentors} people={d.people} onSaved={r.reload} />}
          <div className="stats">
            <Stat label="Students" value={d.summary.students} />
            <Stat label="Interacted today" value={`${d.summary.talkedToday} / ${d.summary.followUp}`} tone="amber" to={to('view=daily')} />
            <Stat label="No contact for 3+ days" value={d.summary.gap3} tone="red" to={to('show=gap')} />
            <Stat label="Actively applying" value={d.summary.applying} tone="green" to={to('show=applying')} />
            <Stat label="Not applying" value={d.summary.notApplying} tone="red" to={to('show=notapplying')} />
            <Stat label="Inactive in classes" value={d.summary.inactive} tone="red" to={to('show=inactive')} />
            <Stat label="Placed" value={d.summary.placed} tone="green" to={to('show=placed')} />
            <Stat label="Ready for a stack" value={d.summary.readyAny} tone="green" />
            <Stat label={`Applications to ${d.summary.companies} compan${d.summary.companies === 1 ? 'y' : 'ies'}`} value={d.summary.applications} tone="blue" />
            <Stat label="Rejections" value={d.summary.rejected} tone="red" />
          </div>
          {view === 'daily' ? <Daily staff={d.staff} slot={slot} /> : view === 'analytics' ? <Analytics d={d} to={to} /> : (
            <>
              <div className="toolbar">
                {d.staff && (
                  <select className="compact" value={mentor} onChange={(e) => set('mentor', e.target.value)} aria-label="ASE or mentor">
                    <option value="">All ASEs and mentors</option>
                    {d.byOwner.map((o) => <option key={o.id} value={o.id}>{o.name} ({o.students})</option>)}
                  </select>
                )}
                <select className="compact" value={ready} onChange={(e) => set('ready', e.target.value)} aria-label="Ready for">
                  <option value="">Any readiness</option><option value="any">Ready for a stack</option>
                  {Object.entries(d.choices.stacks).map(([k, l]) => <option key={k} value={k}>Ready: {l}</option>)}
                </select>
                <select className="compact" value={round} onChange={(e) => set('round', e.target.value)} aria-label="Rejected in round">
                  <option value="">Any rejection round</option>
                  {d.summary.rejectRounds.map((x) => <option key={x.label} value={x.label}>Rejected: {x.label} ({x.n})</option>)}
                </select>
                <select className="compact" value={show} onChange={(e) => set('show', e.target.value)} aria-label="Show">
                  <option value="">Current students</option><option value="pending">Not contacted today</option><option value="gap">No contact for 3+ days</option><option value="prep">In preparation</option><option value="placed">Placed</option><option value="inactive">Inactive in classes</option><option value="applying">Actively applying</option><option value="notapplying">Not applying</option><option value="applyunset">Applying status not set</option><option value="applied">Applied to a company</option><option value="removed">Removed from IRP</option>
                </select>
                <div className="input-icon grow"><Icon name="search" size={17} /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search student, ID or company" aria-label="Search" /></div>
              </div>
              {!list.length ? <div className="card"><Empty>{d.students.length ? 'No student matches these filters.' : 'No IRP students are assigned to you in the sheet.'}</Empty></div> : (
                <div className="card flush">
                  <div className="table-wrap">
                    <table className="table irp-table">
                      <thead><tr><th>Student ({list.length})</th><th>Last interaction</th><th>Applying</th>{Object.values(d.choices.checks).map((c) => <th key={c.label}>{c.label}</th>)}<th>Ready for</th><th>Companies applied</th><th>Rejected in</th></tr></thead>
                      <tbody>
                        {list.map((s) => {
                          const ok = Object.entries(s.ready).filter(([, v]) => v === 'Ready').map(([k]) => d.choices.stacks[k]);
                          const out = s.apps.filter((a) => a.status === 'Rejected');
                          return (
                            <tr key={s.id}>
                              <td className="irp-name"><Link to={`/irp/${s.id}`}><b>{s.name}</b></Link>
                                <div className="tiny muted">{[s.code, s.batch, { morning: 'Morning', afternoon: 'Afternoon' }[s.slotKey], d.staff && (first(s.owner) || 'No mentor')].filter(Boolean).join(' · ')}{s.twice && <span className="text-red"> · twice in the sheet</span>}</div>
                                {(s.placement.status === 'Placed' || s.classes.status === 'Inactive') && <div className="row gap-s wrap mt-s">{s.placement.status === 'Placed' && <span className="badge green">Placed: {s.placement.company}</span>}{s.classes.status === 'Inactive' && <span className="badge red">Inactive: {s.classes.reason}</span>}</div>}</td>
                              <td data-label="Last interaction" className="small nowrap"><span><LastTalk s={s} />{!s.removed && <button type="button" className="link small ml" onClick={() => setTalk(s)}>Log</button>}</span></td>
                              <td data-label="Applying">{s.followUp ? (
                                <select className={`compact irp-apply ${{ 'Actively applying': 'yes', 'Not applying': 'no' }[s.applying.status] || ''}`} value={s.applying.status} onChange={(e) => setApplying(s, e.target.value)} aria-label={`Is ${s.name} applying?`}>
                                  <option value="">Not set</option>{d.choices.applying.map((x) => <option key={x}>{x}</option>)}
                                </select>
                              ) : <span className="muted">-</span>}</td>
                              {Object.entries(d.choices.checks).map(([k, c]) => <td key={k} data-label={c.label}><CheckBadge value={s.checks[k]} /></td>)}
                              <td data-label="Ready for" className="small">{ok.length ? <b className="text-green">{ok.join(', ')}</b> : <span className="muted">-</span>}</td>
                              <td data-label="Companies applied" className="small">{s.apps.length ? <span><b>{s.apps.length}</b> <span className="muted">{s.apps.slice(0, 3).map((a) => a.company).join(', ')}{s.apps.length > 3 ? ` +${s.apps.length - 3}` : ''}</span></span> : <span className="muted">-</span>}</td>
                              <td data-label="Rejected in" className="small">{out.length ? [...new Set(out.map((a) => a.round))].join(', ') : <span className="muted">-</span>}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
          {talk && <InteractionModal student={talk} choices={d.choices} onClose={() => setTalk(null)} onDone={(m) => { setTalk(null); setFlash(m); r.reload(); }} />}
          {d.sync.at && d.sync.ok && <p className="tiny muted">Student list, mentors and mock levels are read from the IRP sheet every hour (last {timeAgo(d.sync.at)}). What you update here is kept in the app.</p>}
        </>
      )}
    </div>
  );
}
