import { Component, useEffect, useState, useRef, useCallback, lazy, Suspense } from 'react';
import { Routes, Route, NavLink, Navigate, useLocation, useNavigate, Link } from 'react-router-dom';
import { api, serverUp, pushSupported, currentSubscription, enablePush, isIos, isStandalone } from './api.js';
import { startAlarm, stopAlarm, unlockAudio, audioBlocked, setSound } from './alarm.js';
import { Icon, BrandMark } from './icons.jsx';
import { AuthContext, isStaff, Spinner, PageSkeleton, roleLabel } from './ui.jsx';

import Login from './pages/Login.jsx';
import Dashboard from './pages/Dashboard.jsx';
// Every other page is downloaded the first time it is opened (smaller, faster first load on phones).
const Tasks = lazy(() => import('./pages/Tasks.jsx'));
const TaskDetail = lazy(() => import('./pages/TaskDetail.jsx'));
const Companies = lazy(() => import('./pages/Companies.jsx'));
const CompanyDetail = lazy(() => import('./pages/CompanyDetail.jsx'));
const Users = lazy(() => import('./pages/Users.jsx'));
const Settings = lazy(() => import('./pages/Settings.jsx'));
const Notifications = lazy(() => import('./pages/Notifications.jsx'));
const Account = lazy(() => import('./pages/Account.jsx'));
const Analytics = lazy(() => import('./pages/Analytics.jsx'));
const Interviews = lazy(() => import('./pages/Interviews.jsx'));
const Updates = lazy(() => import('./pages/Updates.jsx'));
const Kpis = lazy(() => import('./pages/Kpis.jsx'));
const Irp = lazy(() => import('./pages/Irp.jsx'));
const IrpStudent = lazy(() => import('./pages/IrpStudent.jsx'));
// after the first screen is shown, fetch the most used pages quietly so they open instantly
const prefetch = () => { import('./pages/Companies.jsx'); import('./pages/CompanyDetail.jsx'); import('./pages/Tasks.jsx'); import('./pages/Updates.jsx'); };

const initials = (n = '') => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');

function navFor(user) {
  const items = [
    { to: '/', label: 'Home', icon: 'home', end: true },
    { to: '/tasks', label: 'Tasks', icon: 'tasks' },
  ];
  const irp = { to: '/irp', label: 'IRP students', icon: 'training' };
  if (user.role === 'mentor') return [...items, irp]; // their own pages come with the mentor tasks and KPIs
  if (isStaff(user)) items.push({ to: '/tasks?scope=review', label: 'Review', icon: 'review', match: 'review' });
  items.push({ to: '/companies', label: 'Companies', icon: 'company' });
  items.push(irp);
  items.push({ to: '/interviews', label: 'Interviews', icon: 'calendar' });
  items.push({ to: '/updates', label: 'Day updates', icon: 'message' });
  items.push({ to: '/kpis', label: 'KPIs', icon: 'target' });
  items.push({ to: '/analytics', label: 'Analytics', icon: 'chart' });
  if (user.role === 'admin') items.push({ to: '/users', label: 'Team', icon: 'users' });
  if (user.role === 'admin') items.push({ to: '/settings', label: 'Settings', icon: 'settings' });
  return items;
}

/**
 * After a new version is deployed, windows that were already open load it too: the build id is checked every
 * few minutes and when the app comes back to the screen. Hidden windows reload at once; a visible one offers it.
 */
function useAppUpdates() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let first = null;
    const check = async () => {
      try {
        const { build } = await fetch('/api/version', { cache: 'no-store' }).then((r) => r.json());
        if (!first) first = build;
        else if (build !== first && build !== 'dev') {
          if (document.visibilityState === 'hidden') window.location.reload();
          else setReady(true);
        }
      } catch { /* offline: try later */ }
    };
    check();
    const t = setInterval(check, 5 * 60_000);
    const onShow = () => document.visibilityState === 'visible' && check();
    document.addEventListener('visibilitychange', onShow);
    window.addEventListener('focus', onShow);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onShow); window.removeEventListener('focus', onShow); };
  }, []);
  return ready;
}

/** Full screen while the server cannot be reached. Checks by itself and opens the app when it is back. */
function UnderDevelopment({ onBack }) {
  useEffect(() => {
    let done = false;
    const check = async () => { if (!done && (await serverUp()) && !done) onBack(); };
    const t = setInterval(check, 8000);
    window.addEventListener('focus', check);
    window.addEventListener('online', check);
    return () => { done = true; clearInterval(t); window.removeEventListener('focus', check); window.removeEventListener('online', check); };
  }, [onBack]);
  const offline = navigator.onLine === false;
  return (
    <div className="center-screen">
      <div className="down" role="status">
        <BrandMark size={54} />
        <h1>{offline ? 'You are offline' : 'App is under development'}</h1>
        <p className="muted">{offline ? 'Check your internet connection.' : 'PSM Tasks is being updated and is not available right now. Please come back in a few minutes.'}</p>
        <Spinner />
        <p className="muted small m0">This page opens the app by itself when it is ready. You stay signed in.</p>
      </div>
    </div>
  );
}

/** Signed in and the server goes away: say so, keep checking, and tell the open page to load again when it is back. */
function NetBanner() {
  const [down, setDown] = useState(false);
  useEffect(() => {
    let timer = null, off = false;
    const check = async () => {
      clearTimeout(timer);
      const up = await serverUp();
      if (off) return;
      setDown(!up);
      if (up) window.dispatchEvent(new Event('psm:online'));
      else { clearTimeout(timer); timer = setTimeout(check, 8000); }
    };
    window.addEventListener('psm:unreachable', check);
    return () => { off = true; clearTimeout(timer); window.removeEventListener('psm:unreachable', check); };
  }, []);
  if (!down) return null;
  return <div className="banner" role="status"><span><Icon name="info" /> {navigator.onLine === false ? 'You are offline. Check your internet connection.' : 'App is under development. It will work again by itself in a few minutes; please do not save anything until then.'}</span></div>;
}

/** A page that could not be downloaded (server away, or a new version replaced it): wait for the server, then load again. */
class PageBoundary extends Component {
  state = { error: null };
  static getDerivedStateFromError(error) { return { error }; }
  reload = () => {
    if (Date.now() - Number(sessionStorage.getItem('psm:reloaded') || 0) < 60_000) return; // never in a loop
    sessionStorage.setItem('psm:reloaded', Date.now());
    window.location.reload();
  };
  render() {
    const e = this.state.error;
    if (!e) return this.props.children;
    if (/dynamically imported module|importing a module|MIME type/i.test(e.message)) return <UnderDevelopment onBack={this.reload} />;
    return <div className="page"><div className="card"><p>This page could not be shown.</p><button type="button" className="btn primary" onClick={() => window.location.reload()}>Reload</button></div></div>;
  }
}

function UpdateBanner() {
  const ready = useAppUpdates();
  if (!ready) return null;
  return (
    <div className="banner">
      <span><Icon name="refresh" /> A new version of PSM Tasks is ready.</span>
      <button className="btn small primary" onClick={() => window.location.reload()}>Refresh now</button>
    </div>
  );
}

function PushBanner() {
  const [show, setShow] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    if (window.psmDesktop || localStorage.getItem('pushBannerDismissed')) return; // the desktop app shows Windows notifications itself
    if (isIos() && !isStandalone()) return setShow('ios');
    if (!pushSupported() || Notification.permission === 'denied') return;
    currentSubscription().then((s) => !s && setShow('push')).catch(() => {});
  }, []);
  if (!show) return null;
  const dismiss = () => { localStorage.setItem('pushBannerDismissed', '1'); setShow(false); };
  return (
    <div className="banner">
      {show === 'ios' ? (
        <span><Icon name="phone" /> To get reminders on iPhone, tap <b>Share</b>, then <b>Add to Home Screen</b>, and open PSM Tasks from your home screen.</span>
      ) : (
        <span><Icon name="bell" /> Turn on notifications so you never miss a reminder or an interview. {err && <b className="text-red"> {err}</b>}</span>
      )}
      <div className="row gap-s">
        {show === 'push' && (
          <button className="btn small primary" onClick={() => enablePush().then(() => setShow(false)).catch((e) => setErr(e.message))}>Enable</button>
        )}
        <button className="btn small ghost" onClick={dismiss}>Later</button>
      </div>
    </div>
  );
}

const ALERT_TITLES = { interview: ['Interview alert', 'interview alerts'], repeat: ['Repeat company', 'repeat-company alerts'] };
function alertTitle(alerts) {
  const types = new Set(alerts.map((a) => a.type));
  const t = types.size === 1 ? ALERT_TITLES[[...types][0]] : null;
  if (alerts.length === 1) return t ? t[0] : 'Reminder';
  return `${alerts.length} ${t ? t[1] : 'alerts'}`;
}

/** Alarm popup: the sound loops until the person closes it. Closing marks the reminders as read. */
function ReminderPopup({ alerts, onClose }) {
  const nav = useNavigate();
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    startAlarm();
    const check = setTimeout(() => setBlocked(audioBlocked()), 400);
    return () => { clearTimeout(check); stopAlarm(); };
  }, []);
  useEffect(() => {
    const k = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const open = (url) => { onClose(); nav(url || '/tasks?scope=mine'); };

  return (
    <div className="modal-backdrop alarm-backdrop" onPointerDown={() => { unlockAudio(); setTimeout(() => setBlocked(audioBlocked()), 300); }}>
      <div className="modal alarm" role="alertdialog" aria-label="Task reminder">
        <div className="alarm-head">
          <span className="alarm-bell" aria-hidden="true"><Icon name="bell" size={22} /></span>
          <div className="grow">
            <h3>{alertTitle(alerts)}</h3>
            <span className="small">The sound stops when you close this</span>
          </div>
        </div>
        <div className="modal-body">
          {blocked && <div className="alert warn mb-s"><Icon name="volume" /> Your browser blocked the sound. Tap anywhere on this box to turn it on.</div>}
          <ul className="plain alarm-list">
            {alerts.map((a) => (
              <li key={a.id}>
                <div className="grow">
                  <b>{a.title}</b>
                  {a.body && <div className="small pre muted">{a.body}</div>}
                </div>
                <button className="btn small ghost" onClick={() => open(a.url)}>Open</button>
              </li>
            ))}
          </ul>
          <button className="btn primary block mt" onClick={onClose} autoFocus><Icon name="check" /> Got it</button>
        </div>
      </div>
    </div>
  );
}

function Shell({ user, children }) {
  const [unread, setUnread] = useState(0);
  const [alerts, setAlerts] = useState([]);
  const shown = useRef(new Set());
  const loc = useLocation();
  const navigate = useNavigate();
  // desktop app: clicking a Windows notification opens its page
  useEffect(() => { window.psmDesktop?.onNavigate((url) => navigate(url)); }, [navigate]);

  const poll = useCallback(
    () =>
      api('/notifications/unread')
        .then((r) => {
          setUnread(r.unread);
          setSound(r.sound);
          const fresh = (r.alerts || []).filter((a) => !shown.current.has(a.id));
          if (fresh.length) {
            fresh.forEach((a) => shown.current.add(a.id));
            setAlerts((prev) => [...fresh, ...prev]);
            // desktop app: also a Windows notification (works while the window is hidden in the tray)
            if (window.psmDesktop) fresh.slice(0, 3).forEach((a) => window.psmDesktop.notify({ title: a.title, body: a.body, url: a.url }));
          }
        })
        .catch(() => {}),
    []
  );

  useEffect(() => {
    poll();
    const t = setInterval(poll, 30_000);
    window.addEventListener('focus', poll);
    return () => { clearInterval(t); window.removeEventListener('focus', poll); };
  }, [loc.pathname, poll]);

  // A push arrived while the app is open → check immediately
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onMsg = (e) => e.data?.type === 'push' && poll();
    navigator.serviceWorker.addEventListener('message', onMsg);
    return () => navigator.serviceWorker.removeEventListener('message', onMsg);
  }, [poll]);

  // Browsers only allow sound after a user gesture — unlock on the first tap/key
  useEffect(() => {
    const unlock = () => unlockAudio();
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    return () => { window.removeEventListener('pointerdown', unlock); window.removeEventListener('keydown', unlock); };
  }, []);

  const closeAlerts = useCallback(() => {
    const ids = alerts.map((a) => a.id);
    setAlerts([]);
    if (ids.length) api('/notifications/read', { method: 'POST', body: { ids } }).then(poll).catch(() => {});
  }, [alerts, poll]);

  const items = navFor(user);
  // phones: 4 main pages in the bottom bar, the rest under "More"
  const mainPaths = user.role === 'mentor' ? ['/', '/tasks', '/irp'] : isStaff(user) ? ['/', '/companies', '/interviews', '/updates'] : ['/', '/tasks', '/companies', '/updates'];
  const primary = mainPaths.map((p) => items.find((it) => it.to === p)).filter(Boolean);
  const rest = items.filter((it) => !mainPaths.includes(it.to));
  const [moreOpen, setMoreOpen] = useState(false);
  useEffect(() => setMoreOpen(false), [loc.pathname, loc.search]);
  const moreActive = !primary.some((it) => (it.end ? loc.pathname === it.to : loc.pathname.startsWith(it.to)));
  useEffect(() => { const t = setTimeout(prefetch, 2500); return () => clearTimeout(t); }, []);
  const isReview = new URLSearchParams(loc.search).get('scope') === 'review';
  const active = (it) => (it.match === 'review' ? isReview : it.to === '/tasks' ? loc.pathname.startsWith('/tasks') && !isReview : undefined);
  const link = (it, cls) => (
    <NavLink key={it.to} to={it.to} end={it.end} className={({ isActive }) => `${cls} ${(active(it) ?? isActive) ? 'active' : ''}`}>
      <Icon name={it.icon} size={cls === 'bottom-link' ? 20 : 18} /> <span>{it.label}</span>
    </NavLink>
  );

  return (
    <div className="shell">
      <aside className="sidebar">
        <Link to="/" className="brand"><BrandMark size={38} /><span className="brand-name">PSM Tasks<span className="brand-sub">Placement Success</span></span></Link>
        <nav>
          <div className="nav-label">Workspace</div>
          {items.map((it) => link(it, 'side-link'))}
        </nav>
        <div className="sidebar-foot">
          <NavLink to="/account" className="side-link"><span className="avatar">{initials(user.name)}</span> <span>{user.name}<small className="block">{roleLabel(user.role)}</small></span></NavLink>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <Link to="/" className="brand mobile-only"><BrandMark size={30} /><span className="brand-name">PSM Tasks</span></Link>
          <div className="spacer" />
          <NavLink to="/notifications" className="icon-btn bell" aria-label="Notifications">
            <Icon name="bell" size={20} />
            {unread > 0 && <span className="dot">{unread > 99 ? '99+' : unread}</span>}
          </NavLink>
          <NavLink to="/account" className="icon-btn mobile-only" aria-label="Account"><Icon name="user" size={20} /></NavLink>
        </header>
        <NetBanner />
        <UpdateBanner />
        <PushBanner />
        <main className="content"><PageBoundary key={loc.pathname}><Suspense fallback={<PageSkeleton />}><div className="page-in">{children}</div></Suspense></PageBoundary></main>
      </div>
      <nav className="bottom-nav">
        {primary.map((it) => link(it, 'bottom-link'))}
        <button type="button" className={`bottom-link ${moreOpen || moreActive ? 'active' : ''}`} onClick={() => setMoreOpen(true)}>
          <Icon name="layers" size={20} /> <span>More</span>
        </button>
      </nav>
      {moreOpen && (
        <div className="sheet-backdrop" onClick={() => setMoreOpen(false)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="More">
            <div className="sheet-grip" />
            <div className="sheet-user"><span className="avatar">{initials(user.name)}</span><span><b>{user.name}</b><small className="block muted">{roleLabel(user.role)}</small></span></div>
            <div className="sheet-grid">
              {[...rest, { to: '/notifications', label: 'Notifications', icon: 'bell' }, { to: '/account', label: 'Account', icon: 'user' }].map((it) => (
                <NavLink key={it.to} to={it.to} className="sheet-tile" onClick={() => setMoreOpen(false)}>
                  <span className="sheet-ico"><Icon name={it.icon} size={20} /></span><span>{it.label}</span>
                </NavLink>
              ))}
            </div>
          </div>
        </div>
      )}
      {alerts.length > 0 && <ReminderPopup alerts={alerts} onClose={closeAlerts} />}
    </div>
  );
}

export default function App() {
  const [user, setUser] = useState(undefined);
  const [down, setDown] = useState(false);
  // only a "not signed in" answer shows the Sign in page; no answer at all does not mean signed out
  const refresh = useCallback(() => api('/auth/me', { timeout: 20000 }).then((u) => { setUser(u); setDown(false); }).catch((e) => {
    if (e.status === 401) { setUser(null); setDown(false); } else setDown(true);
  }), []);
  useEffect(() => { refresh(); }, [refresh]);

  if (user === undefined && down) return <UnderDevelopment onBack={refresh} />;

  if (user === undefined) return <div className="center-screen"><Spinner /></div>;
  if (!user) return <Login onLogin={setUser} />;

  return (
    <AuthContext.Provider value={{ user, setUser, refresh }}>
      <Shell user={user}>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/tasks" element={<Tasks />} />
          <Route path="/tasks/:id" element={<TaskDetail />} />
          <Route path="/companies" element={<Companies />} />
          <Route path="/companies/:id" element={<CompanyDetail />} />
          <Route path="/notifications" element={<Notifications />} />
          <Route path="/account" element={<Account />} />
          <Route path="/analytics" element={<Analytics />} />
          <Route path="/interviews" element={<Interviews />} />
          <Route path="/updates" element={<Updates />} />
          <Route path="/kpis" element={<Kpis />} />
          <Route path="/irp" element={<Irp />} />
          <Route path="/irp/:id" element={<IrpStudent />} />
          {user.role === 'admin' && <Route path="/users" element={<Users />} />}
          {user.role === 'admin' && <Route path="/settings" element={<Settings />} />}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Shell>
    </AuthContext.Provider>
  );
}
