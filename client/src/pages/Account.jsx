import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth, roleLabel } from '../ui.jsx';
import { Icon } from '../icons.jsx';
import { PushCard } from './Notifications.jsx';

export default function Account() {
  const { user, setUser } = useAuth();
  const [pw, setPw] = useState({ current: '', next: '' });
  const [msg, setMsg] = useState('');

  const change = async (e) => {
    e.preventDefault();
    try {
      await api('/auth/password', { method: 'POST', body: pw });
      setPw({ current: '', next: '' });
      setMsg('Password changed.');
    } catch (err) { setMsg(err.message); }
  };
  const logout = async () => { await api('/auth/logout', { method: 'POST' }); setUser(null); };

  return (
    <div className="page narrow">
      <h1>Account</h1>
      <div className="card row gap wrap">
        <span className="avatar" style={{ width: 54, height: 54, fontSize: '1.1rem' }}>{user.name.split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('')}</span>
        <div className="grow">
          <h3 className="m0">{user.name}</h3>
          <p className="muted small m0">{user.email} · <span className="badge indigo plain">{roleLabel(user.role)}</span></p>
          {user.sheet_alias && <p className="small m0">Sheet name: <b>{user.sheet_alias}</b></p>}
        </div>
        {user.role === 'admin' && <Link to="/settings" className="btn small ghost"><Icon name="settings" size={15} /> Settings</Link>}
      </div>
      <PushCard />
      <form className="card form" onSubmit={change}>
        <div className="card-head m0"><h3><Icon name="user" /> Change password</h3></div>
        {msg && <div className="alert info"><Icon name="info" /> {msg}</div>}
        <label>Current password<input type="password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} required autoComplete="current-password" /></label>
        <label>New password<input type="password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} required minLength={6} autoComplete="new-password" /></label>
        <button className="btn primary">Update password</button>
      </form>
      <button className="btn ghost block text-red" onClick={logout}><Icon name="logout" size={16} /> Sign out</button>
    </div>
  );
}
