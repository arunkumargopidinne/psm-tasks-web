import { useState } from 'react';
import { Link, useSearchParams, useNavigate } from 'react-router-dom';
import { api, fmtDate, isOverdue, hoursLabel } from '../api.js';
import { useAuth, useLoad, isStaff, Spinner, ErrorBox, Empty, StatusBadge, Modal, IntervalSelect, KIND, KindIcon } from '../ui.jsx';
import { Icon } from '../icons.jsx';

export function NewTaskModal({ onClose, onCreated, companyId }) {
  const companies = useLoad(() => api('/companies?active=1'));
  const users = useLoad(() => api('/users'));
  const settings = useLoad(() => api('/settings'));
  const options = (settings.data?.reminder_options || '2,5,12').split(',').map(Number).filter(Boolean);
  const [f, setF] = useState({ title: '', description: '', company_id: companyId || '', assignee_ids: [], due_at: '', reminder_interval_hours: 5, priority: 'normal' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e?.target ? e.target.value : e });
  const company = companies.data?.find((c) => String(c.id) === String(f.company_id));

  const toggle = (id) => setF({ ...f, assignee_ids: f.assignee_ids.includes(id) ? f.assignee_ids.filter((x) => x !== id) : [...f.assignee_ids, id] });

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const t = await api('/tasks', { method: 'POST', body: { ...f, company_id: f.company_id || null, due_at: f.due_at || null } });
      onCreated(t);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <Modal title="New task" onClose={onClose}>
      <form onSubmit={submit} className="form">
        {error && <div className="alert error"><Icon name="alert" /> {error}</div>}
        <label>Title<input value={f.title} onChange={set('title')} required placeholder="e.g. Share 10 MERN profiles" autoFocus /></label>
        <label>Details<textarea rows="3" value={f.description} onChange={set('description')} placeholder="What exactly needs to be done?" /></label>
        <label>Company
          <select value={f.company_id} onChange={set('company_id')}>
            <option value="">General (no company)</option>
            {companies.data?.map((c) => <option key={c.id} value={c.id}>{c.name} {c.owners.length ? `(${c.owners.map((o) => o.name).join(', ')})` : ''}</option>)}
          </select>
        </label>
        <div>
          <div className="label">Assign to</div>
          <p className="muted small">
            {f.assignee_ids.length ? 'Selected people only.' : company ? `Leave empty to assign the company owner${company.owners.length > 1 ? 's' : ''} from the sheet: ${company.owners.map((o) => o.name).join(', ') || 'none mapped'}.` : 'Pick at least one person.'}
          </p>
          <div className="chips">
            {users.data?.filter((u) => u.active !== false).map((u) => (
              <button type="button" key={u.id} className={`chip ${f.assignee_ids.includes(u.id) ? 'on' : ''}`} onClick={() => toggle(u.id)}>{u.name}</button>
            ))}
          </div>
        </div>
        <div className="grid2">
          <label>Due date<input type="datetime-local" value={f.due_at} onChange={set('due_at')} /></label>
          <label>Remind until done<IntervalSelect value={f.reminder_interval_hours} onChange={set('reminder_interval_hours')} options={options} /></label>
        </div>
        <label>Priority
          <select value={f.priority} onChange={set('priority')}><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option></select>
        </label>
        <div className="row end gap-s">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}>{busy ? 'Creating...' : 'Create and notify'}</button>
        </div>
      </form>
    </Modal>
  );
}

const FILTERS = [
  ['active', 'Active'], ['open', 'Pending'], ['overdue', 'Overdue'], ['submitted', 'In review'], ['approved', 'Completed'], ['cancelled', 'Cancelled'], ['', 'All'],
];

export default function Tasks() {
  const { user } = useAuth();
  const mgr = isStaff(user);
  const nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const scope = sp.get('scope') || (mgr ? '' : 'mine');
  const status = sp.get('status') ?? (scope === 'review' ? '' : 'active');
  const assignee = sp.get('assignee') || '';
  const users = useLoad(() => (mgr ? api('/users') : Promise.resolve([])), [mgr]);

  const qs = new URLSearchParams();
  if (scope) qs.set('scope', scope);
  if (status) qs.set('status', status);
  if (assignee) qs.set('assignee', assignee);
  if (sp.get('unassigned')) qs.set('unassigned', '1');
  if (sp.get('company')) qs.set('company', sp.get('company'));
  const list = useLoad(() => api(`/tasks?${qs}`), [qs.toString()]);

  const update = (k, v) => {
    const n = new URLSearchParams(sp);
    if (v === null || v === undefined) n.delete(k); else n.set(k, v);
    setSp(n, { replace: true });
  };
  const rows = (list.data || []).filter((t) => !q || `${t.title} ${t.company_name}`.toLowerCase().includes(q.toLowerCase()));

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow"><Icon name="tasks" size={13} /> Tasks</div>
          <h1>{scope === 'review' ? 'Waiting for review' : scope === 'mine' ? 'My tasks' : 'All tasks'}</h1>
        </div>
        {mgr && <button className="btn primary" onClick={() => setCreating(true)}><Icon name="plus" size={16} /> New task</button>}
      </div>

      <div className="toolbar">
        {mgr && scope !== 'review' && (
          <div className="seg">
            <button className={scope === '' ? 'on' : ''} onClick={() => update('scope', null)}>Everyone</button>
            <button className={scope === 'mine' ? 'on' : ''} onClick={() => update('scope', 'mine')}>Mine</button>
          </div>
        )}
        {scope !== 'review' && (
          <div className="chips scroll">
            {FILTERS.map(([v, l]) => <button key={l} className={`chip ${status === v ? 'on' : ''}`} onClick={() => update('status', v)}>{l}</button>)}
          </div>
        )}
        {mgr && scope !== 'mine' && (
          <select value={assignee} onChange={(e) => update('assignee', e.target.value || null)} className="compact">
            <option value="">Any owner</option>
            {users.data?.filter((u) => u.active).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        )}
        <div className="input-icon"><Icon name="search" size={16} /><input placeholder="Search task or company" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      </div>
      {sp.get('unassigned') && <div className="alert info"><Icon name="info" /> Showing tasks with no owner. Link the sheet owner name to a user in Team, or assign manually. <button className="link" onClick={() => update('unassigned', null)}>Clear</button></div>}

      <ErrorBox error={list.error} />
      {list.loading && !list.data ? <Spinner /> : !rows.length ? (
        <Empty>{scope === 'review' ? 'Nothing waiting for review.' : 'No tasks match.'}</Empty>
      ) : (
        <div className="card flush">
          <ul className="task-list">
            {rows.map((t) => (
              <li key={t.id}>
                <Link to={`/tasks/${t.id}`} className={`task-row ${isOverdue(t) ? 'overdue' : ''}`}>
                  <KindIcon kind={KIND[t.kind] ? t.kind : 'general'} />
                  <div className="grow">
                    <div className="task-title">{t.priority === 'high' && <span className="prio">!</span>}{t.title}</div>
                    <div className="muted small">
                      <b>{t.company_name || 'General'}</b>
                      {' · '}{t.assignees.map((a) => a.name).join(', ') || <span className="text-red">Unassigned</span>}
                      {t.due_at && <> · Due {fmtDate(t.due_at)}</>}
                      {t.status === 'open' && <> · reminds every {hoursLabel(t.reminder_interval_hours)}</>}
                      {t.rejection_count > 0 && t.status === 'open' && <> · <span className="text-red">sent back ×{t.rejection_count}</span></>}
                    </div>
                  </div>
                  <StatusBadge task={t} />
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      {creating && <NewTaskModal onClose={() => setCreating(false)} onCreated={(t) => nav(`/tasks/${t.id}`)} />}
    </div>
  );
}
