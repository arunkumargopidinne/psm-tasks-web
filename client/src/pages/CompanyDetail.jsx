import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, fmtDate, fmtDateTime } from '../api.js';
import { useAuth, useLoad, isStaff, Spinner, ErrorBox, Empty, StatusBadge, CompanyStatus, StatusToggle, Modal, useFlash, monthLabel, lpa, sheetNote } from '../ui.jsx';
import { Icon } from '../icons.jsx';
import { RoundFunnel } from '../charts.jsx';
import { ScheduleForm, AssessmentForm, RemarksForm, RoundsEditor, SubmissionTracker, InterviewForm } from '../workflow.jsx';
import { NewTaskModal } from './Tasks.jsx';
import { RefDocModal, RefDocProgress, useRefDocJob } from '../refdoc.jsx';
import { DayUpdateForm, ConfirmCloseModal, CONFIRM_STATUSES } from '../dayUpdates.jsx';
import { CompanyStudents } from '../irp.jsx';
import { RejectedStudents } from '../rejected.jsx';

// Sheet columns worth showing first; everything else goes under "All sheet fields"
const KEY_FIELDS = ['Job Role', 'Package(LPA)', 'Company Category', 'Hiring Type', 'Training status', 'Requirement Communication Date', 'Process Start Date', 'Process End Date', 'Application  Last Date', 'Tech Stacks', 'Remarks'];
const SHOWN_ELSEWHERE = ['Company Name', 'ASE', 'Company Status', 'No of Openings', 'No of Students Applied', 'No of Students Placed'];
const ROUND_FIELD = /^(R\d+ (Name|Date|Status|Conducted By)|No of R\d+ (Appeared|Cleared)|Round 0?\d+ RSA)$/;

function AssignModal({ company, onClose, onSaved }) {
  const users = useLoad(() => api('/users'));
  const [ids, setIds] = useState(company.owners.map((o) => o.id));
  const [error, setError] = useState('');
  const toggle = (id) => setIds(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
  const save = async () => {
    try { onSaved(await api(`/companies/${company.id}/owners`, { method: 'PUT', body: { owner_ids: ids } })); } catch (e) { setError(e.message); }
  };
  return (
    <Modal title={`Assign ${company.name}`} onClose={onClose}>
      <div className="form">
        {error && <div className="alert error"><Icon name="alert" /> {error}</div>}
        <p className="muted small">New owners are notified and asked when they will take the guidance meet or mock interview. Open tasks move to them, and the sheet's ASE column is updated.</p>
        <div className="chips">
          {users.data?.filter((u) => u.active && u.role === 'employee').map((u) => (
            <button type="button" key={u.id} className={`chip ${ids.includes(u.id) ? 'on' : ''}`} onClick={() => toggle(u.id)}>
              {ids.includes(u.id) && <Icon name="check" size={14} />}{u.name}
            </button>
          ))}
        </div>
        <div className="row end gap-s">
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={!ids.length} onClick={save}>Save and notify</button>
        </div>
      </div>
    </Modal>
  );
}

function Numbers({ c, onSaved }) {
  const [n, setN] = useState(c.numbers);
  const [busy, setBusy] = useState(false);
  const changed = Object.keys(n).some((k) => String(n[k]) !== String(c.numbers[k]));
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try { const r = await api(`/companies/${c.id}`, { method: 'PATCH', body: { numbers: n } }); onSaved(`Numbers saved.${sheetNote(r)}`); } catch (err) { onSaved(err.message); }
    setBusy(false);
  };
  const field = (k, label) => (
    <label>{label}<input type="number" min="0" inputMode="numeric" value={n[k]} disabled={!c.perms.canEdit} onChange={(e) => setN({ ...n, [k]: e.target.value })} /></label>
  );
  return (
    <form className="form" onSubmit={save}>
      <div className="numbers">{field('openings', 'Openings')}{field('applied', 'Applied')}{field('profiles', 'Profiles shared')}{field('placed', 'Placed')}</div>
      {c.perms.canEdit && changed && <div className="row end"><button className="btn primary small" disabled={busy}>Save numbers</button></div>}
    </form>
  );
}

const taskLine = (t) => (
  <Link to={`/tasks/${t.id}`} className="task-row">
    <div className="grow">
      <div className="task-title">{t.title}</div>
      <div className="muted small">
        {t.assignees.join(', ') || 'Unassigned'}
        {t.kind === 'session' && t.due_at && <> · {fmtDateTime(t.due_at)}</>}
        {t.kind === 'assessment' && t.due_at && <> · Deadline {fmtDateTime(t.due_at)}</>}
        {t.kind === 'general' && t.due_at && <> · Due {fmtDate(t.due_at)}</>}
        {t.completed_at && <> · Done {fmtDate(t.completed_at)}</>}
      </div>
    </div>
    <StatusBadge task={t} />
  </Link>
);

const host = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; } };
export function DocLink({ href, label, icon = 'link' }) {
  if (!href) return null;
  const ok = /^https?:\/\//i.test(href);
  return ok
    ? <a className="doc-link" href={href} target="_blank" rel="noreferrer noopener" title={href}><Icon name={icon} size={14} /><span>{label}</span><Icon name="external" size={12} /></a>
    : <span className="doc-link" title={href}><Icon name={icon} size={14} /><span>{label}: {href}</span></span>;
}

/** Google Docs / Sheets / Slides link → its "download as PDF / Excel" link (works for anyone who can open it). */
function downloadOf(url) {
  const m = String(url || '').match(/docs\.google\.com\/(document|spreadsheets|presentation)\/d\/([a-zA-Z0-9_-]{20,})/);
  if (!m) return null;
  const [, kind, id] = m;
  return kind === 'spreadsheets'
    ? { href: `https://docs.google.com/spreadsheets/d/${id}/export?format=xlsx`, label: 'Excel' }
    : { href: `https://docs.google.com/${kind}/d/${id}/export?format=pdf`, label: 'PDF' };
}
function DrillLink({ href }) {
  if (!href) return null;
  const dl = downloadOf(href);
  return (
    <>
      <DocLink href={href} label="Drill-downs" icon="layers" />
      {dl && <a className="doc-link" href={dl.href} target="_blank" rel="noreferrer noopener"><Icon name="download" size={14} /><span>Drill-downs as {dl.label}</span></a>}
    </>
  );
}

/**
 * The company came to us before: earlier requirements in the app and rows of the drill-down history sheets,
 * with the questions asked then and a one-click download of all of it.
 */
function PastCard({ past, companyId, onGenerate }) {
  const { previous, history, hiredBefore, bank } = past;
  const [open, setOpen] = useState(null);
  if (!previous.length && !history.length && !bank) return null;
  const withQuestions = history.filter((h) => h.questions).length;
  const records = previous.length + history.length;
  return (
    <div className="card past">
      <div className="card-head">
        <h3><Icon name={hiredBefore ? 'award' : 'history'} /> {hiredBefore ? 'Already hired from us' : 'Came to us before'}</h3>
        {bank ? <span className="badge gold plain">{bank.questions} questions</span> : <span className="badge gold plain">{records} record{records > 1 ? 's' : ''}</span>}
      </div>
      <p className="small m0">{hiredBefore ? 'This company hired our students before. ' : ''}Expect similar questions: go through what was asked before preparing students.</p>
      {bank && (
        <div className="bank">
          <div className="small"><b>{bank.questions} questions</b> asked in {bank.interviews > 0 ? `${bank.interviews} interview${bank.interviews > 1 ? 's' : ''}` : 'earlier interviews'}{bank.first ? ` (${bank.first === bank.last ? bank.first : `${bank.first} to ${bank.last}`})` : ''}{bank.roles?.length ? ` · ${bank.roles.slice(0, 2).join(', ')}` : ''}</div>
          <div className="chips mt-s">{bank.skills.slice(0, 10).map((s) => <span key={s.skill} className="chip static">{s.skill} <b>{s.n}</b></span>)}</div>
        </div>
      )}
      <div className="past-actions">
        <button type="button" className="btn small gold" onClick={onGenerate}><Icon name="file" size={15} /> Generate reference document</button>
        <a className="btn small ghost" href={`/api/companies/${companyId}/questions.doc`}><Icon name="download" size={15} /> Download questions (Word)</a>
        {withQuestions > 0 && <span className="small muted row">{withQuestions} history record{withQuestions > 1 ? 's' : ''} with questions</span>}
      </div>
      <div className="mt-s">
        {previous.map((p) => (
          <div key={`p${p.id}`} className="past-item">
            <div className="row between gap-s">
              <Link to={`/companies/${p.id}`}><b>{monthLabel(p.month)}</b></Link>
              <span className="small muted">{p.status || 'No status'}{p.placed ? ` · ${p.placed} placed` : ''}</span>
            </div>
            {p.rsa && <div className="small pre clamp">{p.rsa}</div>}
            <div className="doc-links">
              <DrillLink href={p.drill} />
              <DocLink href={p.ref} label="Reference document" icon="file" />
            </div>
          </div>
        ))}
        {history.map((h) => {
          const key = `h${h.id}`;
          const extra = Object.entries(h.data || {}).filter(([k, v]) => v && !/^(company ?name|company|date|status)$/i.test(k.trim()));
          return (
            <div key={key} className="past-item">
              <div className="row between gap-s">
                <b>{h.date_text || 'Earlier'}</b>
                <span className="small muted">{h.status || ''}{h.tab ? ` · ${h.tab}` : ''}</span>
              </div>
              {h.questions && (
                <>
                  <div className="small"><b>Questions asked</b></div>
                  <div className="qa">{h.questions}</div>
                </>
              )}
              {(h.rsa || h.remarks) && <div className="small pre clamp">{h.rsa || h.remarks}</div>}
              {h.hiring_intel && <div className="small muted pre clamp">{h.hiring_intel}</div>}
              <div className="doc-links">
                <DrillLink href={h.drilldowns} />
                <DocLink href={h.ref_doc} label="Reference document" icon="file" />
              </div>
              {extra.length > 0 && (
                <>
                  <button type="button" className="link small" onClick={() => setOpen(open === key ? null : key)}><Icon name={open === key ? 'x' : 'eye'} size={13} /> {open === key ? 'Hide' : 'All'} details</button>
                  {open === key && <dl className="meta">{extra.map(([k, v]) => <div key={k}><dt>{k}</dt><dd className="pre clamp small">{v}</dd></div>)}</dl>}
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

const time12 = (t) => (t ? `${Number(t.slice(0, 2)) % 12 || 12}:${t.slice(3)} ${Number(t.slice(0, 2)) < 12 ? 'AM' : 'PM'}` : '');

function Rounds({ c, onSaved }) {
  const [editing, setEditing] = useState(false);
  const [interview, setInterview] = useState(false);
  const rows = c.rounds.map((r) => ({
    key: r.n, label: r.name,
    sub: [r.date && `${fmtDate(`${r.date}T00:00:00`)}${r.time ? `, ${time12(r.time)}` : ''}`, r.status].filter(Boolean).join(' · '),
    appeared: r.appeared, cleared: r.cleared, rejected: r.rejected, estimated: r.estimated,
    decided: /complete/i.test(r.status) || r.cleared > 0,
  }));
  return (
    <div className="card">
      <div className="card-head">
        <h3><Icon name="layers" /> Round-wise results</h3>
        {c.perms.canEdit && (
          <span className="row gap-s wrap">
            <button className="btn small ghost" onClick={() => setInterview(true)}><Icon name="calendar" size={15} /> Interview update</button>
            <button className="btn small ghost" onClick={() => setEditing(true)}><Icon name="review" size={15} /> {c.rounds.length ? 'Update rounds' : 'Add rounds'}</button>
          </span>
        )}
      </div>
      {editing && (
        <Modal title={`Rounds: ${c.name}`} onClose={() => setEditing(false)} wide>
          <RoundsEditor companyId={c.id} rounds={c.rounds} options={c.roundOptions} onCancel={() => setEditing(false)}
            onDone={(r) => { setEditing(false); onSaved(`Rounds saved.${r.announced ? ' The ASE has been alerted about the interview.' : ''}${sheetNote(r)}`); }} />
        </Modal>
      )}
      {interview && (
        <Modal title={`Interview update: ${c.name}`} onClose={() => setInterview(false)}>
          <InterviewForm initial={{ companyId: c.id, company: c.name }} companies={[{ id: c.id, name: c.name, owners: c.owners }]} roundNames={c.roundOptions.names}
            onCancel={() => setInterview(false)}
            onDone={(r) => { setInterview(false); onSaved(`Interview saved.${r.announced ? (r.owners ? ' The ASE has been alerted.' : ' No ASE is assigned, so nobody was alerted.') : ''}${sheetNote(r)}`); }} />
        </Modal>
      )}
      {!c.rounds.length ? (
        <Empty>No rounds yet. {c.perms.canEdit ? 'Add each round with how many students appeared and cleared.' : ''}</Empty>
      ) : (
        <RoundFunnel rows={rows} emptyText="Rounds are added, but no student numbers yet." />
      )}
    </div>
  );
}

export default function CompanyDetail() {
  const { id } = useParams();
  const { user } = useAuth();
  const { data: c, error, reload } = useLoad(() => api(`/companies/${id}`), [id]);
  const [modal, setModal] = useState(null); // 'assign' | 'session' | 'assessment' | 'task'
  const [showAll, setShowAll] = useState(false);
  const [flash, setFlash] = useFlash();
  const [refJob, setRefJob] = useRefDocJob(id, c?.refdoc, (j) => { if (j.status === 'done') { setFlash('The reference document is ready and saved as the Reference Document.'); reload(); } });

  if (error) return <div className="page"><ErrorBox error={error} /></div>;
  if (!c) return <Spinner />;
  const done = (msg) => { setModal(null); setFlash(msg); reload(); };
  const saved = (msg) => { setFlash(msg); reload(); };
  const setStatus = async (status, confirmedOn) => {
    // closing as hired / rejected asks for the date it was confirmed
    if (CONFIRM_STATUSES.includes(status) && !confirmedOn) return setModal({ confirm: status });
    if (!confirmedOn && !window.confirm(`Change the status of ${c.name}\nfrom "${c.status || 'none'}" to "${status}"?\n\nThis also updates the Company Status in the Google Sheet.`)) return;
    setModal(null);
    setFlash(`Saving "${status}"...`);
    try {
      const r = await api(`/companies/${c.id}`, { method: 'PATCH', body: { status, ...(confirmedOn && { confirmedOn }) } });
      setFlash(`Status changed to "${status}".${r.moved ? (r.moved.clash ? ` ${monthLabel(r.moved.month)} already has ${c.name}, so this one stays in ${monthLabel(c.req_month)}.` : ` Moved to ${monthLabel(r.moved.month)}.`) : ''}${sheetNote(r)}${r.rsaTaskId ? ' Now add the reference document, drill-downs and RSA remarks.' : ''}`);
      reload();
    } catch (e) { setFlash(e.message); }
  };

  const setField = async (body, msg) => {
    try { const r = await api(`/companies/${c.id}`, { method: 'PATCH', body }); setFlash(`${msg}${sheetNote(r)}`); reload(); } catch (e) { setFlash(e.message); }
  };

  const byKind = (k) => c.tasks.filter((t) => t.kind === k && t.status !== 'cancelled');
  const sessions = byKind('session'), assessments = byKind('assessment');
  const lastCleared = [...c.rounds].reverse().find((r) => r.cleared > 0)?.cleared ?? null; // students still in the process
  const general = c.tasks.filter((t) => t.kind === 'general' || !t.kind);
  const roundNames = c.rounds.map((r) => r.name);
  const keys = KEY_FIELDS.filter((k) => c.data[k]);
  const hidden = [c.cols.rsa, c.cols.ref, c.cols.drill, c.cols.assessment];
  const rest = Object.keys(c.data).filter((k) => c.data[k] && !KEY_FIELDS.includes(k) && !SHOWN_ELSEWHERE.includes(k) && !hidden.includes(k) && !ROUND_FIELD.test(k));
  const hasRemarks = c.remarks.ref || c.remarks.drill || c.remarks.rsa;

  return (
    <div className="page">
      <Link to="/companies" className="link back"><Icon name="back" size={16} /> Companies</Link>
      {flash && <div className="alert info"><Icon name="info" /> <span>{flash}</span></div>}

      <div className="card">
        <div className="row between start gap-s wrap">
          <div className="grow">
            <div className="eyebrow"><Icon name="calendar" size={13} /> {monthLabel(c.req_month) || 'No month'} · {c.sheet_tab} tab{c.cameIn ? ` · came in ${monthLabel(c.cameIn)}` : ''}</div>
            <h1 className="task-h1">{c.name}</h1>
            <p className="muted small m0">{[c.data['Job Role'], lpa(c.data['Package(LPA)']), c.data['Company Category']].filter(Boolean).join(' · ') || 'No role details in the sheet'}</p>
          </div>
          <div className="row gap-s">
            {c.past.hiredBefore && <span className="badge gold"><Icon name="award" size={13} /> Hired before</span>}
            <CompanyStatus status={c.status} std={c.std_status} />
          </div>
        </div>
        <div className="divider" />
        <div className="row between wrap gap-s">
          <span className="row gap-s">
            <span className="avatar"><Icon name="user" size={15} /></span>
            <span><span className="muted tiny block">ASE</span><b>{c.owners.map((o) => o.name).join(', ') || <span className="text-red">Not assigned</span>}</b>
              {c.unmatched_owners && <span className="text-red small"> · "{c.unmatched_owners}" has no user account yet</span>}</span>
          </span>
          {c.perms.canAssign && <button className="btn small ghost" onClick={() => setModal('assign')}><Icon name="users" size={15} /> {c.owners.length ? 'Change ASE' : 'Assign ASE'}</button>}
        </div>
        {c.perms.canEdit && (
          <>
            <div className="label mt">Status</div>
            <StatusToggle value={c.std_status} onChange={setStatus} />
            <div className="row gap wrap mt">
              <div>
                <div className="label">Position</div>
                <div className="seg">
                  {['Relevant', 'Irrelevant'].map((v) => <button key={v} type="button" className={c.relevance === v ? 'on' : ''} onClick={() => setField({ relevance: c.relevance === v ? '' : v }, `Marked as ${c.relevance === v ? 'not set' : v.toLowerCase()} position.`)}>{v}</button>)}
                </div>
              </div>
              <div>
                <div className="label">Exclusive for INT OFF</div>
                <div className="seg">
                  {['Yes', 'No'].map((v) => <button key={v} type="button" className={c.exclusive === v ? 'on' : ''} onClick={() => setField({ exclusive: c.exclusive === v ? '' : v }, `Exclusive for INT OFF: ${c.exclusive === v ? 'not set' : v}.`)}>{v}</button>)}
                </div>
              </div>
            </div>
            {!c.std_status && c.status && <p className="muted small">The sheet says "{c.status}". Tap a status to replace it.</p>}
          </>
        )}
      </div>

      <div className="split">
        <div className="stack">
          <Rounds c={c} onSaved={saved} />
          {c.perms.canEdit && <CompanyStudents company={c} onFlash={setFlash} />}
          {(CONFIRM_STATUSES.includes(c.std_status) || c.rejectedCount > 0) && <RejectedStudents company={c} onFlash={setFlash} />}

          <div className="card">
            <div className="card-head">
              <h3><Icon name="training" /> Guidance meet and mock interviews</h3>
              {c.perms.canEdit && c.owners.length > 0 && <button className="btn small ghost" onClick={() => setModal('session')}><Icon name="plus" size={15} /> Schedule</button>}
            </div>
            {!sessions.length ? <Empty>{c.owners.length ? 'No session yet.' : 'Assign an ASE first.'}</Empty> : <ul className="task-list">{sessions.map((t) => <li key={t.id}>{taskLine(t)}</li>)}</ul>}
          </div>

          <div className="card">
            <div className="card-head">
              <h3><Icon name="clipboard" /> Assignments</h3>
              {c.perms.canEdit && <button className="btn small ghost" onClick={() => setModal('assessment')}><Icon name="upload" size={15} /> Upload assignment</button>}
            </div>
            {!assessments.length ? <Empty>No assignment yet. When a company sends one, upload it with the deadline: the ASE is reminded with the submission count until everyone has submitted.</Empty> : (
              <ul className="task-list">
                {assessments.map((t) => (
                  <li key={t.id}>
                    {taskLine(t)}
                    {(t.meta.link || t.files.length > 0) && (
                      <div className="doc-links mb-s">
                        <DocLink href={t.meta.link} label="Assignment link" />
                        {t.files.map((f) => <DocLink key={f.id} href={`${location.origin}/api/task-files/${f.id}`} label={f.original_name} icon="clip" />)}
                      </div>
                    )}
                    <SubmissionTracker task={t} canEdit={c.perms.canEdit} onSaved={saved} />
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="card">
            <div className="card-head">
              <h3><Icon name="tasks" /> Other tasks</h3>
              {isStaff(user) && <button className="btn small ghost" onClick={() => setModal('task')}><Icon name="plus" size={15} /> Add task</button>}
            </div>
            {!general.length ? <Empty>No other tasks.</Empty> : <ul className="task-list">{general.map((t) => <li key={t.id}>{taskLine(t)}</li>)}</ul>}
          </div>
        </div>

        <div className="stack">
          <PastCard past={c.past} companyId={c.id} onGenerate={() => setModal('refdoc')} />

          <div className={`card ${c.rsaNeeded ? 'highlight' : ''}`}>
            <div className="card-head">
              <h3><Icon name="file" /> Documents and RSA</h3>
              {c.perms.canEdit && refJob?.status !== 'running' && <button className="btn small ghost" onClick={() => setModal('refdoc')}><Icon name="file" size={15} /> Generate reference doc</button>}
            </div>
            <RefDocProgress job={refJob} />
            {c.rsaNeeded && <div className="alert warn small mb-s"><Icon name="alert" /> <span>Needed now: the process is "{c.status}". Reminders continue until the RSA remarks are saved.</span></div>}
            {c.perms.canEdit ? (
              <RemarksForm key={JSON.stringify(c.remarks)} companyId={c.id} value={c.remarks} needed={c.rsaNeeded} onDone={(r) => saved(`Remarks saved.${sheetNote(r)}`)} />
            ) : hasRemarks ? (
              <>
                <div className="doc-links"><DocLink href={c.remarks.ref} label="Reference document" icon="file" /><DocLink href={c.remarks.drill} label="Drill-downs" icon="layers" /></div>
                {c.remarks.rsa && <p className="pre small mt-s">{c.remarks.rsa}</p>}
              </>
            ) : <Empty>No remarks yet.</Empty>}
          </div>

          <div className="card">
            <div className="card-head"><h3><Icon name="target" /> Openings and placements</h3></div>
            <Numbers key={JSON.stringify(c.numbers)} c={c} onSaved={saved} />
            {c.confirmedOn && <p className="small muted mt-s m0"><Icon name="checkCircle" size={14} /> {c.status} confirmed on {fmtDate(`${c.confirmedOn}T00:00:00`)}
              {c.perms.canEdit && <button type="button" className="link small ml" onClick={() => setModal({ confirm: c.std_status })}>Change</button>}</p>}
          </div>

          <div className="card">
            <div className="card-head">
              <h3><Icon name="message" /> Day updates</h3>
              {c.perms.canEdit && <button className="btn small ghost" onClick={() => setModal('dayupdate')}><Icon name="plus" size={15} /> Add today's update</button>}
            </div>
            {!c.dayUpdates.length ? <Empty>No updates yet. Add one each day while the process runs: which round happened, how many appeared and cleared, what is next.</Empty> : (
              <ul className="plain updates">
                {c.dayUpdates.slice(0, 8).map((u) => (
                  <li key={u.id}>
                    <div className="row between gap-s"><b className="small">{fmtDate(`${u.date}T00:00:00`)}{u.round ? ` · ${u.round}` : ''}</b><span className="tiny muted">{u.source === 'sheet' ? 'from the sheet' : u.by_name}</span></div>
                    <div className="small pre">{u.text}</div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-head"><h3><Icon name="sheet" /> Sheet details</h3></div>
        <dl className="meta">
          {keys.map((k) => <div key={k}><dt>{k}</dt><dd className="pre clamp">{c.data[k]}</dd></div>)}
          {c.data[c.cols.assessment] && <div><dt>{c.cols.assessment}</dt><dd className="pre clamp">{c.data[c.cols.assessment]}</dd></div>}
        </dl>
        {rest.length > 0 && (
          <>
            <button className="link mt" onClick={() => setShowAll(!showAll)}><Icon name={showAll ? 'x' : 'eye'} size={15} /> {showAll ? 'Hide' : 'Show'} all sheet fields ({rest.length})</button>
            {showAll && <dl className="meta">{rest.map((k) => <div key={k}><dt>{k}</dt><dd className="pre clamp">{c.data[k]}</dd></div>)}</dl>}
          </>
        )}
        <p className="muted small mt">Changes made here are written to the sheet.{c.last_synced_at ? ` Last read from the sheet ${fmtDateTime(c.last_synced_at)}.` : ' Not in the sheet yet.'}</p>
      </div>

      {modal === 'assign' && <AssignModal company={c} onClose={() => setModal(null)} onSaved={(r) => done(`Assigned. They have been notified.${sheetNote(r)}`)} />}
      {modal === 'session' && (
        <Modal title="Schedule a guidance meet or mock interview" onClose={() => setModal(null)}>
          <ScheduleForm companyId={c.id} onCancel={() => setModal(null)} onDone={() => done('Scheduled. A reminder goes out 1 hour before.')} />
        </Modal>
      )}
      {modal === 'assessment' && (
        <Modal title={`Assignment for ${c.name}`} onClose={() => setModal(null)}>
          <AssessmentForm companyId={c.id} rounds={roundNames} defaultExpected={lastCleared ?? (Number(c.numbers.applied) || null)} onCancel={() => setModal(null)}
            onDone={() => done('Assignment added. The ASE is reminded with the submission count until everyone has submitted.')} />
        </Modal>
      )}
      {modal?.confirm && <ConfirmCloseModal company={c} status={modal.confirm} onClose={() => setModal(null)} onSave={(d) => setStatus(modal.confirm, d)} />}
      {modal === 'dayupdate' && (
        <Modal title={`Day update: ${c.name}`} onClose={() => setModal(null)}>
          <DayUpdateForm companyId={c.id} rounds={c.rounds} onCancel={() => setModal(null)} onDone={(r) => done(`Update saved.${sheetNote(r)}`)} />
        </Modal>
      )}
      {modal === 'refdoc' && <RefDocModal companyId={c.id} onClose={() => { setModal(null); reload(); }} onStarted={(j) => setRefJob(j)} />}
      {modal === 'task' && <NewTaskModal companyId={c.id} onClose={() => setModal(null)} onCreated={() => done('Task created')} />}
    </div>
  );
}
