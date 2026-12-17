import { useState } from 'react';
import { api } from '../api.js';
import { useLoad, Spinner, ErrorBox, Modal, useFlash, roleLabel } from '../ui.jsx';
import { Icon } from '../icons.jsx';

const ROLE_HELP = {
  admin: 'Full access: settings, team, every company and task.',
  ops: 'Ops team: every company. Posts interview updates and assignments from the company side, assigns ASEs, reviews tasks. No settings or team changes.',
  mentor: 'Mentor: sees and updates the IRP students assigned to them in the IRP sheet, and their own tasks.',
  employee: 'ASE: sees and works only on the companies assigned to them.',
};
const ROLE_BADGE = { admin: 'indigo', ops: 'gold', mentor: 'blue', employee: 'gray' };

function UserForm({ initial, prefill, onClose, onSaved }) {
  const isNew = !initial;
  const [f, setF] = useState(initial ? { ...initial, password: '' } : { name: '', email: '', password: '', role: 'employee', sheet_alias: '', phone: '', monthly_target: '', active: true, ...prefill });
  const [error, setError] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const roles = ['employee', 'mentor', 'ops', 'admin'];

  const save = async (e) => {
    e.preventDefault();
    setError('');
    const body = { ...f, monthly_target: f.monthly_target ?? '' };
    if (!isNew && !body.password) delete body.password;
    try {
      await api(isNew ? '/users' : `/users/${initial.id}`, { method: isNew ? 'POST' : 'PATCH', body });
      onSaved(isNew ? 'User created' : 'User updated');
    } catch (err) { setError(err.message); }
  };

  return (
    <Modal title={isNew ? 'Add team member' : `Edit ${initial.name}`} onClose={onClose}>
      <form className="form" onSubmit={save}>
        {error && <div className="alert error"><Icon name="alert" /> {error}</div>}
        <div className="grid2">
          <label>Full name<input value={f.name} onChange={set('name')} required /></label>
          <label>Email (login)<input type="email" value={f.email} onChange={set('email')} required /></label>
        </div>
        <div className="grid2">
          <label>{isNew ? 'Password' : 'New password (optional)'}<input type="text" value={f.password} onChange={set('password')} required={isNew} minLength={6} autoComplete="new-password" /></label>
          <label>Phone<input value={f.phone || ''} onChange={set('phone')} /></label>
        </div>
        <label>Role
          <select value={f.role} onChange={set('role')}>{roles.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}</select>
          <span className="muted small">{ROLE_HELP[f.role]}</span>
        </label>
        {f.role === 'employee' && <label>Name in the sheet (ASE column)
          <input value={f.sheet_alias || ''} onChange={set('sheet_alias')} placeholder="e.g. Rohit   (comma-separate if spelled differently: Rohit, Rohith)" />
          <span className="muted small">Companies with this name in the owner column are assigned to this person.</span>
        </label>}
        {f.role === 'employee' && (
          <label>Placements target per month
            <input type="number" min="0" value={f.monthly_target ?? ''} onChange={set('monthly_target')} placeholder="e.g. 10" />
            <span className="muted small">Used for the KPI "Target" percentage on the dashboard.</span>
          </label>
        )}
        {!isNew && <label className="check"><input type="checkbox" checked={!!f.active} onChange={set('active')} /> Active (can sign in and receives tasks)</label>}
        <div className="row end gap-s">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary">{isNew ? 'Create' : 'Save'}</button>
        </div>
      </form>
    </Modal>
  );
}

export default function Users() {
  const users = useLoad(() => api('/users'));
  const unmapped = useLoad(() => api('/users/unmapped-owners'));
  const [editing, setEditing] = useState(null); // null | 'new' | user | {prefill}
  const [flash, setFlash] = useFlash();

  return (
    <div className="page">
      <div className="page-head">
        <div><div className="eyebrow"><Icon name="users" size={13} /> People</div><h1>Team</h1></div>
        <button className="btn primary" onClick={() => setEditing('new')}><Icon name="plus" size={16} /> Add member</button>
      </div>
      {flash && <div className="alert info"><Icon name="info" /> <span>{flash}</span></div>}
      {unmapped.data?.length > 0 && (
        <div className="alert warn">
          <b>Owner names in the sheet with no user account:</b>
          <ul className="plain">
            {unmapped.data.map((u) => (
              <li key={u.name}>
                <b>{u.name}</b>: {u.companies.length} compan{u.companies.length > 1 ? 'ies' : 'y'} ({u.companies.slice(0, 3).join(', ')}{u.companies.length > 3 ? ', ...' : ''}){' '}
                <button className="link" onClick={() => setEditing({ prefill: { name: u.name, sheet_alias: u.name } })}>Create user</button>
              </li>
            ))}
          </ul>
          <span className="small">After creating or linking users, run <b>Sync sheet</b> on Companies to assign their tasks.</span>
        </div>
      )}
      <ErrorBox error={users.error} />
      {!users.data ? <Spinner /> : (
        <div className="card flush">
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Name</th><th>Role</th><th>Sheet name</th><th>Monthly target</th><th></th></tr></thead>
              <tbody>
                {users.data.map((u) => (
                  <tr key={u.id} className={u.active ? '' : 'dim'}>
                    <td><b>{u.name}</b><div className="muted small">{u.email}</div></td>
                    <td><span className={`badge plain ${ROLE_BADGE[u.role] || 'gray'}`}>{roleLabel(u.role)}</span>{!u.active && <span className="badge red">inactive</span>}</td>
                    <td>{u.sheet_alias || <span className="muted">-</span>}</td>
                    <td>{u.monthly_target ?? <span className="muted">-</span>}</td>
                    <td><button className="btn small ghost" onClick={() => setEditing(u)}>Edit</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {editing && (
        <UserForm
          initial={editing === 'new' || editing.prefill ? null : editing}
          key={editing.prefill?.name || editing.id || 'new'}
          onClose={() => setEditing(null)}
          onSaved={(m) => { setEditing(null); setFlash(m); users.reload(); unmapped.reload(); }}
          prefill={editing.prefill}
        />
      )}
    </div>
  );
}
