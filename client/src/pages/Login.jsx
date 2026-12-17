import { useState } from 'react';
import { api } from '../api.js';
import { Icon, BrandMark } from '../icons.jsx';

/** Fine gold contour lines behind the brand panel. */
const Lines = () => (
  <svg className="lines" viewBox="0 0 600 800" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <defs>
      <linearGradient id="lg" x1="0" x2="1" y1="0" y2="1">
        <stop offset="0" stopColor="#d8b66e" stopOpacity=".0" />
        <stop offset=".5" stopColor="#d8b66e" stopOpacity=".55" />
        <stop offset="1" stopColor="#d8b66e" stopOpacity=".0" />
      </linearGradient>
    </defs>
    {Array.from({ length: 14 }, (_, i) => (
      <path key={i} d={`M-40 ${560 - i * 26} C 160 ${430 - i * 34}, 360 ${700 - i * 22}, 660 ${470 - i * 30}`} fill="none" stroke="url(#lg)" strokeWidth=".8" />
    ))}
  </svg>
);

export default function Login({ onLogin }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { user } = await api('/auth/login', { method: 'POST', body: { email, password } });
      onLogin(user);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login">
      <section className="login-art">
        <Lines />
        <div className="brand" style={{ position: 'relative' }}>
          <BrandMark size={42} />
          <span className="brand-name">PSM Tasks<span className="brand-sub">Placement Success</span></span>
        </div>
        <div>
          <h2>Every company, every round, <em>tracked to the finish.</em></h2>
          <p>One place for the PSM team and ASEs: company requirements, training sessions, interview rounds and results.</p>
          <ul className="login-points">
            <li><Icon name="calendar" /> Interview alerts the day before and on the day</li>
            <li><Icon name="layers" /> Round-wise results and analytics</li>
            <li><Icon name="history" /> Drill-downs from companies that hired before</li>
            <li><Icon name="sheet" /> Synced both ways with the Google Sheet</li>
          </ul>
        </div>
        <p className="tiny" style={{ position: 'relative', margin: 0 }}>Placement Success Management</p>
      </section>
      <div className="login-form">
        <form className="login-card" onSubmit={submit}>
          <div>
            <div className="eyebrow">Welcome back</div>
            <h1>Sign in</h1>
            <p className="muted m0">Use the account your admin created for you.</p>
          </div>
          {error && <div className="alert error"><Icon name="alert" /> {error}</div>}
          <label>Email<input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus /></label>
          <div className="field">
            <label htmlFor="login-password">Password</label>
            <div className="pass-field">
              <input id="login-password" type={show ? 'text' : 'password'} autoComplete="current-password" autoCapitalize="none" spellCheck={false} value={password} onChange={(e) => setPassword(e.target.value)} required />
              <button type="button" aria-label={show ? 'Hide password' : 'Show password'} aria-pressed={show} title={show ? 'Hide password' : 'Show password'} onClick={() => setShow(!show)}><Icon name={show ? 'eyeOff' : 'eye'} size={19} /></button>
            </div>
          </div>
          <button className="btn primary block" disabled={busy}>{busy ? 'Signing in...' : <>Sign in <Icon name="arrow" size={16} /></>}</button>
          <p className="muted small center">Accounts are created by your admin.</p>
        </form>
      </div>
    </div>
  );
}
