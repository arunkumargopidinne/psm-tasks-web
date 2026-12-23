import { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { isOverdue } from './api.js';
import { Icon } from './icons.jsx';

export const AuthContext = createContext(null);
export const useAuth = () => useContext(AuthContext);
/** Admins and the Ops team work on every company; ASEs (role 'employee') on their own. */
export const isStaff = (u) => u && (u.role === 'admin' || u.role === 'ops');

/** Like useState for an object of filters, but kept while the app is open: leaving the page and coming back keeps them. */
export function useStickyState(key, initial) {
  const { user } = useAuth();
  const k = `psm:${user.id}:${key}`;
  const [v, setV] = useState(() => { try { return { ...initial, ...JSON.parse(sessionStorage.getItem(k) || '{}') }; } catch { return initial; } });
  useEffect(() => { try { sessionStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } }, [k, v]);
  return [v, setV];
}

/** Small data-loading hook: { data, error, loading, reload } */
export function useLoad(fn, deps = []) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const load = useCallback(() => {
    setState((s) => ({ ...s, loading: true }));
    return fn()
      .then((data) => setState({ data, error: null, loading: false }))
      .catch((error) => setState({ data: null, error, loading: false }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { load(); }, [load]);
  // the server was away: load again as soon as it answers
  const lost = !!state.error?.offline;
  useEffect(() => {
    if (!lost) return;
    window.addEventListener('psm:online', load);
    return () => window.removeEventListener('psm:online', load);
  }, [lost, load]);
  return { ...state, reload: load, setData: (data) => setState((s) => ({ ...s, data })) };
}

const STATUS = {
  open: ['Pending', 'amber'],
  submitted: ['Awaiting review', 'blue'],
  approved: ['Completed', 'green'],
  cancelled: ['Cancelled', 'gray'],
};
export function StatusBadge({ task }) {
  if (task.kind === 'session' && task.status === 'open' && !task.due_at) return <span className="badge amber">Not scheduled</span>;
  if (task.kind === 'session' && task.status === 'open' && !isOverdue(task)) return <span className="badge blue">Scheduled</span>;
  if (isOverdue(task)) return <span className="badge red">{task.kind === 'session' ? 'Not marked done' : 'Overdue'}</span>;
  const [label, color] = STATUS[task.status] || [task.status, 'gray'];
  return <span className={`badge ${color}`}>{label}</span>;
}
// ---------- company workflow ----------
export const STATUSES = ['Not yet started', 'Started', 'In progress', 'Process done', 'Hired & Closed', 'Rejected & Closed', 'Hold', 'Drop'];
const STATUS_COLOR = {
  'Not yet started': 'gray', Started: 'blue', 'In progress': 'amber', 'Process done': 'indigo',
  'Hired & Closed': 'green', 'Rejected & Closed': 'red', Hold: 'amber', Drop: 'gray',
};
/** `std` is the standard status the server matched (older sheet spellings map to it); falls back to the raw text. */
export function CompanyStatus({ status, std }) {
  return <span className={`badge ${STATUS_COLOR[std] || 'gray'}`}>{status || 'No status'}</span>;
}

/** One tap to change a company's status. */
export function StatusToggle({ value, onChange, disabled }) {
  return (
    <div className="status-toggle" role="radiogroup" aria-label="Company status">
      {STATUSES.map((st) => (
        <button key={st} type="button" role="radio" aria-checked={value === st} disabled={disabled}
          className={`chip ${value === st ? `on ${STATUS_COLOR[st]}` : ''}`} onClick={() => value !== st && onChange(st)}>
          {st}
        </button>
      ))}
    </div>
  );
}

export const KIND = {
  session: { icon: 'training', label: 'Session' },
  assessment: { icon: 'clipboard', label: 'Assignment' },
  rsa: { icon: 'file', label: 'Documents & RSA' },
};
/** The small square icon in front of a task. */
export const KindIcon = ({ kind }) => (
  <span className={`kind-ico ${kind === 'session' ? '' : 'navy'}`} aria-hidden="true">
    <Icon name={KIND[kind]?.icon || 'tasks'} size={17} />
  </span>
);
/** "4" → "4 LPA"; leaves "7.5 LPA" or "₹45,000 per month" as they are. */
export const lpa = (v) => (!v ? '' : /lpa|₹|month|k/i.test(v) ? v : `${v} LPA`);
export const roleLabel = (r) => ({ employee: 'ASE', mentor: 'Mentor', ops: 'Ops team', admin: 'Admin' })[r] || r;

/** `YYYY-MM` → "December 2026" */
export const monthLabel = (m) => (m ? new Date(`${m}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }) : '');

/** After a save: did it reach the Google Sheet? */
export function sheetNote(r) {
  if (r?.sheet === 'saved') return ' Updated in the Google Sheet.';
  if (r?.sheet === 'failed') return ` Saved in the app, but the Google Sheet was NOT updated: ${r.error}`;
  if (r?.sheet === 'off') return ' (Saved in the app only. Sheet write-back is not set up.)';
  return '';
}

/** Banner when app changes are waiting to be written to the Google Sheet. */
export function SheetQueueNote({ sheet }) {
  if (!sheet || !sheet.pending) return null;
  if (!sheet.canWrite) {
    return (
      <div className="alert warn small">
        <Icon name="sheet" />
        <span>{sheet.pending} change{sheet.pending > 1 ? 's' : ''} made here {sheet.pending > 1 ? 'are' : 'is'} saved in the app but not yet in the Google Sheet.
        Writing to the sheet needs a Google service account with <b>Editor</b> access (see README, Google Sheet access).</span>
      </div>
    );
  }
  return sheet.error ? <div className="alert error small"><Icon name="alert" /> Could not write to the Google Sheet: {sheet.error}</div> : null;
}

/** Loading placeholder: shimmering blocks shaped like the content, instead of a bare spinner. */
export const Spinner = () => (
  <div className="skeleton" aria-label="Loading" role="status">
    <div className="sk sk-line w60" /><div className="sk sk-line w90" /><div className="sk sk-line w75" />
  </div>
);
export const PageSkeleton = () => (
  <div className="page" aria-label="Loading" role="status">
    <div className="sk sk-title" />
    <div className="stats">{[1, 2, 3, 4].map((i) => <div key={i} className="sk sk-stat" />)}</div>
    <div className="sk sk-card" /><div className="sk sk-card short" />
  </div>
);
export const ErrorBox = ({ error }) => (error ? <div className={`alert ${error.offline ? 'warn' : 'error'}`}><Icon name="alert" /> <span>{error.message || String(error)}</span></div> : null);
export const Empty = ({ children }) => <div className="empty">{children}</div>;

export function Modal({ title, onClose, children, wide }) {
  useEffect(() => {
    const k = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-label={title}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" size={20} /></button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function Stat({ label, value, tone, to }) {
  const inner = (
    <>
      <div className="stat-value">{value ?? '-'}</div>
      <div className="stat-label">{label}</div>
    </>
  );
  return to ? <Link to={to} className={`stat ${tone || ''}`}>{inner}</Link> : <div className={`stat ${tone || ''}`}>{inner}</div>;
}

export function IntervalSelect({ value, onChange, options = [2, 5, 12] }) {
  const opts = [...new Set([...options, Number(value)].filter((x) => x > 0))].sort((a, b) => a - b);
  return (
    <select value={value} onChange={(e) => onChange(Number(e.target.value))}>
      {opts.map((h) => <option key={h} value={h}>Every {h < 1 ? `${h * 60} min` : `${h} hour${h > 1 ? 's' : ''}`}</option>)}
    </select>
  );
}

/** Toast-free inline feedback: returns [message, show(msg)] that auto-clears */
export function useFlash() {
  const [msg, setMsg] = useState(null);
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(null), 3500);
    return () => clearTimeout(t);
  }, [msg]);
  return [msg, setMsg];
}
