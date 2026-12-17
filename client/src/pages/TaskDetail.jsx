import { useState } from 'react';
import { Link, useParams, useNavigate } from 'react-router-dom';
import { api, fmtDate, fmtDateTime, timeAgo, hoursLabel, isOverdue } from '../api.js';
import { useAuth, useLoad, Spinner, ErrorBox, StatusBadge, Modal, IntervalSelect, useFlash, KIND, KindIcon, sheetNote } from '../ui.jsx';
import { ScheduleForm, RemarksForm, SubmissionTracker } from '../workflow.jsx';
import { Icon } from '../icons.jsx';

const ACTION_LABEL = {
  created: 'created the task', submitted: 'marked it complete', approved: 'approved it', rejected: 'sent it back',
  reassigned: 'reassigned it', cancelled: 'cancelled it', reopened: 'reopened it', updated: 'updated', reminded: 'sent a reminder',
  scheduled: 'scheduled it', rescheduled: 'rescheduled it', completed: 'completed it',
};
// Wording of the "done" form for each step
const SUBMIT_TEXT = {
  general: { title: 'Mark as completed', help: 'An admin or the Ops team will review this.', ask: 'How was it completed? *', ph: 'e.g. Conducted guidance meet on 20 Nov with 38 students. Covered MERN interview patterns. Shared recording in group.', btn: 'Submit for review' },
  session: { title: 'Mark session done', help: 'Reminders stop, and the sheet\'s Training status is updated.', ask: 'How did it go? *', ph: 'e.g. Covered company profile, interview pattern and 2 mock rounds.', btn: 'Mark done' },
  assessment: { title: 'Mark the assignment done', help: 'Use this if not every student will submit (it closes by itself when everyone has). Reminders stop and the sheet is updated.', ask: 'Submission status *', ph: 'e.g. 48 of 50 submitted. 2 opted out (names in sheet).', btn: 'Mark done and stop reminders' },
};

/** RSA step: the remarks are saved on the company (and in the sheet), which closes this task. */
function RsaStep({ task, onDone }) {
  const c = useLoad(() => api(`/companies/${task.company_id}`), [task.company_id]);
  if (!c.data) return <Spinner />;
  return (
    <div className="card highlight">
      <div className="card-head"><h3><Icon name="file" /> Add the reference document, drill-downs and RSA</h3></div>
      <p className="muted small">Company status: <b>{c.data.status}</b>. Saving writes them to the sheet and stops the reminders.</p>
      <RemarksForm companyId={task.company_id} value={c.data.remarks} needed onDone={onDone} />
    </div>
  );
}
const fileSize = (b) => (b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.ceil(b / 1024)} KB`);

function SubmitForm({ task, onDone }) {
  const txt = SUBMIT_TEXT[task.kind] || SUBMIT_TEXT.general;
  const [notes, setNotes] = useState('');
  const [attended, setAttended] = useState('');
  const [hours, setHours] = useState('');
  const [links, setLinks] = useState(['']);
  const [files, setFiles] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    const clean = links.map((l) => l.trim()).filter(Boolean);
    const bad = clean.find((l) => !/^https?:\/\//i.test(l));
    if (bad) return setError(`"${bad}" is not a valid link. It must start with https://`);
    setBusy(true);
    setError('');
    const fd = new FormData();
    fd.append('notes', notes);
    fd.append('links', JSON.stringify(clean));
    if (task.kind === 'session') { fd.append('attended', attended); fd.append('hours', hours); }
    files.forEach((f) => fd.append('files', f));
    try {
      await api(`/tasks/${task.id}/submit`, { method: 'POST', form: fd });
      onDone();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <form className="card form highlight" onSubmit={submit}>
      <div className="card-head m0"><h3><Icon name="checkCircle" /> {txt.title}</h3></div>
      <p className="muted small m0">{txt.help}</p>
      {error && <div className="alert error"><Icon name="alert" /> {error}</div>}
      {task.kind === 'session' && (
        <div className="grid2">
          <label>Students attended *<input type="number" min="0" inputMode="numeric" value={attended} onChange={(e) => setAttended(e.target.value)} required placeholder="e.g. 38" /></label>
          <label>Duration (hours)<input type="number" min="0" step="0.25" inputMode="decimal" value={hours} onChange={(e) => setHours(e.target.value)} placeholder="e.g. 1.5" /></label>
        </div>
      )}
      <label>{txt.ask}
        <textarea rows="4" value={notes} onChange={(e) => setNotes(e.target.value)} required placeholder={txt.ph} />
      </label>
      <div>
        <div className="label">Reference documents / links</div>
        {links.map((l, i) => (
          <div className="row gap-s mb-s" key={i}>
            <input type="url" inputMode="url" value={l} placeholder="https://docs.google.com/..." onChange={(e) => setLinks(links.map((x, j) => (j === i ? e.target.value : x)))} />
            {links.length > 1 && <button type="button" className="icon-btn" onClick={() => setLinks(links.filter((_, j) => j !== i))} aria-label="Remove link"><Icon name="x" size={16} /></button>}
          </div>
        ))}
        <button type="button" className="btn small ghost" onClick={() => setLinks([...links, ''])}><Icon name="plus" size={15} /> Add another link</button>
      </div>
      <label>Attach files (screenshots, PDFs, sheets; max 4 MB in total)
        <input type="file" multiple onChange={(e) => setFiles([...e.target.files])} />
      </label>
      {files.length > 0 && <div className="muted small">{files.map((f) => f.name).join(', ')}</div>}
      <button className="btn primary block" disabled={busy}>{busy ? 'Submitting...' : txt.btn}</button>
    </form>
  );
}

function ReviewBox({ task, onDone }) {
  const [comment, setComment] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const act = async (decision) => {
    if (decision === 'reject' && !comment.trim()) return setError('Say what is missing so the owner can fix it.');
    setBusy(true);
    setError('');
    try {
      await api(`/tasks/${task.id}/review`, { method: 'POST', body: { decision, comment } });
      onDone(decision);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  return (
    <div className="card form highlight-blue">
      <div className="card-head m0"><h3><Icon name="review" /> Your review</h3></div>
      <p className="muted small">Approve to close the task. Send back to restart reminders for the owner.</p>
      {error && <div className="alert error"><Icon name="alert" /> {error}</div>}
      <textarea rows="2" value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Comment (required when sending back)" />
      <div className="row gap-s">
        <button className="btn success grow" disabled={busy} onClick={() => act('approve')}><Icon name="check" size={16} /> Approve</button>
        <button className="btn danger grow" disabled={busy} onClick={() => act('reject')}><Icon name="undo" size={16} /> Send back</button>
      </div>
    </div>
  );
}

function EditModal({ task, onClose, onSaved }) {
  const users = useLoad(() => api('/users'));
  const [f, setF] = useState({
    title: task.title, description: task.description || '', priority: task.priority,
    due_at: task.due_at ? new Date(new Date(task.due_at).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '',
    reminder_interval_hours: task.reminder_interval_hours, assignee_ids: task.assignees.map((a) => a.id),
  });
  const [error, setError] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e?.target ? e.target.value : e });
  const toggle = (id) => setF({ ...f, assignee_ids: f.assignee_ids.includes(id) ? f.assignee_ids.filter((x) => x !== id) : [...f.assignee_ids, id] });
  const save = async (e) => {
    e.preventDefault();
    try {
      await api(`/tasks/${task.id}`, { method: 'PATCH', body: { ...f, due_at: f.due_at || null } });
      onSaved();
    } catch (err) { setError(err.message); }
  };
  return (
    <Modal title="Edit task" onClose={onClose}>
      <form className="form" onSubmit={save}>
        {error && <div className="alert error"><Icon name="alert" /> {error}</div>}
        <label>Title<input value={f.title} onChange={set('title')} required /></label>
        <label>Details<textarea rows="3" value={f.description} onChange={set('description')} /></label>
        <div>
          <div className="label">Assigned to</div>
          <div className="chips">
            {users.data?.filter((u) => u.active).map((u) => (
              <button type="button" key={u.id} className={`chip ${f.assignee_ids.includes(u.id) ? 'on' : ''}`} onClick={() => toggle(u.id)}>{u.name}</button>
            ))}
          </div>
        </div>
        <div className="grid2">
          <label>Due date<input type="datetime-local" value={f.due_at} onChange={set('due_at')} /></label>
          <label>Reminders<IntervalSelect value={f.reminder_interval_hours} onChange={set('reminder_interval_hours')} /></label>
        </div>
        <label>Priority<select value={f.priority} onChange={set('priority')}><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option></select></label>
        <div className="row end gap-s">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary">Save</button>
        </div>
      </form>
    </Modal>
  );
}

export default function TaskDetail() {
  const { id } = useParams();
  const { user } = useAuth();
  const nav = useNavigate();
  const { data: t, error, reload } = useLoad(() => api(`/tasks/${id}`), [id]);
  const [editing, setEditing] = useState(false);
  const [flash, setFlash] = useFlash();

  if (error) return <div className="page"><ErrorBox error={error} /><Link to="/tasks" className="link back"><Icon name="back" size={16} /> Back to tasks</Link></div>;
  if (!t) return <Spinner />;

  const patch = async (body, msg) => {
    try { await api(`/tasks/${t.id}`, { method: 'PATCH', body }); setFlash(msg); reload(); } catch (e) { setFlash(e.message); }
  };
  const nudge = async () => {
    try { await api(`/tasks/${t.id}/remind`, { method: 'POST' }); setFlash('Reminder sent'); reload(); } catch (e) { setFlash(e.message); }
  };

  return (
    <div className="page narrow">
      <button className="link back" onClick={() => (window.history.length > 1 ? nav(-1) : nav('/tasks'))}><Icon name="back" size={16} /> Back</button>
      {flash && <div className="alert info"><Icon name="info" /> <span>{flash}</span></div>}

      <div className="card">
        <div className="row between start gap-s wrap">
          {KIND[t.kind] && <KindIcon kind={t.kind} />}
          <div className="grow">
            {t.company_name && <Link to={`/companies/${t.company_id}`} className="eyebrow">{t.company_name}</Link>}
            {KIND[t.kind] && <span className="muted small"> · {KIND[t.kind].label}</span>}
            <h1 className="task-h1">{t.priority === 'high' && <span className="prio">!</span>}{t.title}</h1>
          </div>
          <StatusBadge task={t} />
        </div>
        {t.description && <p className="pre">{t.description}</p>}
        <dl className="meta">
          <div><dt>Assigned to</dt><dd>{t.assignees.map((a) => a.name).join(', ') || <span className="text-red">Nobody yet</span>}</dd></div>
          <div><dt>{t.kind === 'session' ? 'When' : t.kind === 'assessment' ? 'Students submit by' : 'Due'}</dt><dd className={isOverdue(t) ? 'text-red' : ''}>{t.due_at ? fmtDateTime(t.due_at) : t.kind === 'session' ? 'Not scheduled yet' : '—'}</dd></div>
          {t.meta?.how && <div><dt>How / where</dt><dd>{t.meta.how}</dd></div>}
          {t.meta?.attended != null && <div><dt>Students attended</dt><dd>{t.meta.attended}{t.meta.hours ? ` · ${t.meta.hours} h` : ''}</dd></div>}
          {t.meta?.link && <div><dt>Assessment link</dt><dd><a href={t.meta.link} target="_blank" rel="noreferrer noopener">{t.meta.link}</a></dd></div>}
          <div><dt>Reminders</dt><dd>Every {hoursLabel(t.reminder_interval_hours)}{t.status === 'open' || t.status === 'submitted' ? ` · next ${timeAgo(t.next_reminder_at)}` : ''}</dd></div>
          <div><dt>Reminders sent</dt><dd>{t.reminder_count}</dd></div>
          {t.completed_at && <div><dt>Completed</dt><dd>{fmtDateTime(t.completed_at)}</dd></div>}
        </dl>
        {t.files?.length > 0 && (
          <ul className="links mt-s">{t.files.map((f) => <li key={f.id}><a href={`/api/task-files/${f.id}`} target="_blank" rel="noreferrer"><Icon name="clip" size={15} /> {f.original_name}</a> <span className="muted small">{fileSize(f.size)}</span></li>)}</ul>
        )}
        {t.perms.canEdit && (
          <div className="row gap-s wrap mt">
            <button className="btn small ghost" onClick={() => setEditing(true)}><Icon name="review" size={15} /> Edit or reassign</button>
            {t.status === 'open' && <button className="btn small ghost" onClick={nudge}><Icon name="bell" size={15} /> Remind now</button>}
            {(t.status === 'open' || t.status === 'submitted') && <button className="btn small ghost" onClick={() => confirm('Cancel this task? Reminders will stop.') && patch({ status: 'cancelled' }, 'Task cancelled')}>Cancel task</button>}
            {(t.status === 'cancelled' || t.status === 'approved') && <button className="btn small ghost" onClick={() => patch({ status: 'open' }, 'Task reopened')}>Reopen</button>}
            {user.role === 'admin' && <button className="btn small ghost text-red" onClick={async () => { if (confirm('Delete this task permanently, with its history and files?')) { await api(`/tasks/${t.id}`, { method: 'DELETE' }); nav('/tasks'); } }}>Delete</button>}
          </div>
        )}
      </div>

      {t.status === 'open' && t.rejection_count > 0 && t.submissions[0]?.review_status === 'rejected' && (
        <div className="alert error"><Icon name="undo" /> <span><b>Sent back by {t.submissions[0].reviewer_name}:</b> {t.submissions[0].review_comment}</span></div>
      )}
      {t.perms.canSchedule && !t.due_at && (
        <div className="card highlight">
          <div className="card-head"><h3><Icon name="calendar" /> When will you take the guidance meet or mock interview?</h3></div>
          <ScheduleForm taskId={t.id} onDone={() => { setFlash('Scheduled. You will get a reminder 1 hour before.'); reload(); }} />
        </div>
      )}
      {t.kind === 'rsa' && t.status === 'open' && <RsaStep task={t} onDone={(r) => { setFlash(`Remarks saved.${sheetNote(r)}`); reload(); }} />}
      {t.kind === 'assessment' && (
        <div className="card">
          <div className="card-head"><h3><Icon name="users" /> Submissions</h3></div>
          <SubmissionTracker task={t} canEdit={t.perms.canEdit || t.assignees.some((a) => a.id === user.id)} onSaved={(m) => { setFlash(m); reload(); }} />
        </div>
      )}
      {t.perms.canSubmit && <SubmitForm task={t} onDone={() => { setFlash(t.kind === 'general' ? 'Submitted for review.' : 'Marked done.'); reload(); }} />}
      {t.perms.canSchedule && t.due_at && (
        <details className="card">
          <summary className="link">Couldn't take it, or need to change the time? Reschedule</summary>
          <div className="mt-s"><ScheduleForm taskId={t.id} current={t} onDone={() => { setFlash('Rescheduled. Admins and the Ops team have been told why.'); reload(); }} /></div>
        </details>
      )}
      {t.perms.canReview && <ReviewBox task={t} onDone={(d) => { setFlash(d === 'approve' ? 'Approved.' : 'Sent back to the owner.'); reload(); }} />}
      {t.status === 'submitted' && !t.perms.canReview && <div className="alert info"><Icon name="clock" /> Submitted. Waiting for review by an admin or the Ops team.</div>}

      {t.submissions.length > 0 && (
        <div className="card">
          <div className="card-head"><h3><Icon name="checkCircle" /> Completion history</h3></div>
          {t.submissions.map((s) => (
            <div key={s.id} className="submission">
              <div className="row between wrap gap-s">
                <b>{s.user_name}</b>
                <span className="muted small">{fmtDateTime(s.created_at)}</span>
              </div>
              <p className="pre">{s.notes}</p>
              {s.links.length > 0 && (
                <ul className="links">{s.links.map((l) => <li key={l}><a href={l} target="_blank" rel="noreferrer noopener"><Icon name="link" size={15} /> {l}</a></li>)}</ul>
              )}
              {s.attachments.length > 0 && (
                <ul className="links">{s.attachments.map((a) => <li key={a.id}><a href={`/api/attachments/${a.id}`} target="_blank" rel="noreferrer"><Icon name="clip" size={15} /> {a.original_name}</a> <span className="muted small">{fileSize(a.size)}</span></li>)}</ul>
              )}
              {s.review_status !== 'pending' && (
                <div className={`review-note ${s.review_status}`}>
                  {s.review_status === 'approved' ? 'Approved' : 'Sent back'} by {s.reviewer_name} · {fmtDate(s.reviewed_at)}
                  {s.review_comment && <div>“{s.review_comment}”</div>}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="card">
        <div className="card-head"><h3><Icon name="history" /> Activity</h3></div>
        <ul className="timeline">
          {t.activity.map((a) => (
            <li key={a.id}>
              <span><b>{a.user_name || 'System'}</b> {ACTION_LABEL[a.action] || a.action}{a.detail && <span className="muted">: {a.detail}</span>}</span>
              <span className="muted small">{timeAgo(a.created_at)}</span>
            </li>
          ))}
        </ul>
      </div>
      {editing && <EditModal task={t} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); setFlash('Saved'); reload(); }} />}
    </div>
  );
}
