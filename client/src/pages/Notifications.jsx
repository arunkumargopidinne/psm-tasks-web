import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, timeAgo, pushSupported, currentSubscription, enablePush, disablePush, isIos, isStandalone } from '../api.js';
import { useLoad, Spinner, Empty, ErrorBox } from '../ui.jsx';
import { Icon } from '../icons.jsx';

const ICON = { reminder: 'clock', 'review-reminder': 'review', assigned: 'flag', submitted: 'send', approved: 'checkCircle', rejected: 'undo', scheduled: 'calendar', status: 'info', interview: 'calendar', repeat: 'history' };
const TONE = { rejected: 'navy', repeat: '', interview: '', reminder: '' };

export function PushCard() {
  const [state, setState] = useState('loading');
  const [msg, setMsg] = useState('');
  useEffect(() => {
    if (!pushSupported()) return setState('unsupported');
    if (Notification.permission === 'denied') return setState('denied');
    currentSubscription().then((s) => setState(s ? 'on' : 'off')).catch(() => setState('off'));
  }, []);
  const on = async () => { setMsg(''); try { await enablePush(); setState('on'); } catch (e) { setMsg(e.message); } };
  const off = async () => { await disablePush(); setState('off'); };
  const test = async () => { const r = await api('/push/test', { method: 'POST' }); setMsg(`Test sent to ${r.devices} device(s).`); };

  return (
    <div className="card">
      <div className="card-head"><h3><Icon name="bell" /> Push notifications on this device</h3></div>
      {state === 'unsupported' && (
        <p className="muted small">
          {isIos() && !isStandalone()
            ? 'On iPhone/iPad: tap the Share button, then "Add to Home Screen", then open PSM Tasks from the home screen and come back here.'
            : 'This browser does not support push notifications. Try Chrome, Edge or Safari (iOS 16.4+).'}
        </p>
      )}
      {state === 'denied' && <p className="text-red small">Notifications are blocked for this site. Allow them in your browser's site settings, then reload.</p>}
      {state === 'off' && <><p className="muted small">Get task reminders even when the app is closed.</p><button className="btn primary" onClick={on}>Enable notifications</button></>}
      {state === 'on' && (
        <div className="row gap-s wrap">
          <span className="badge green">Enabled</span>
          <button className="btn small ghost" onClick={test}>Send test</button>
          <button className="btn small ghost" onClick={off}>Disable</button>
        </div>
      )}
      {msg && <p className="small mt-s">{msg}</p>}
    </div>
  );
}

export default function Notifications() {
  const list = useLoad(() => api('/notifications'));
  const markAll = async () => { await api('/notifications/read', { method: 'POST', body: {} }); list.reload(); };
  const open = (n) => !n.read_at && api('/notifications/read', { method: 'POST', body: { ids: [n.id] } }).catch(() => {});

  return (
    <div className="page narrow">
      <div className="page-head">
        <div><div className="eyebrow"><Icon name="bell" size={13} /> Inbox</div><h1>Notifications</h1></div>
        {list.data?.unread > 0 && <button className="btn small ghost" onClick={markAll}><Icon name="check" size={15} /> Mark all read</button>}
      </div>
      <PushCard />
      <ErrorBox error={list.error} />
      {!list.data ? <Spinner /> : !list.data.items.length ? <Empty>No notifications yet.</Empty> : (
        <div className="card flush">
          <ul className="notif-list">
            {list.data.items.map((n) => (
              <li key={n.id} className={n.read_at ? '' : 'unread'}>
                <Link to={n.url || '/'} onClick={() => open(n)}>
                  <span className={`kind-ico ${TONE[n.type] ?? 'navy'}`}><Icon name={ICON[n.type] || 'bell'} size={16} /></span>
                  <div className="grow">
                    <div className="notif-title">{n.title}</div>
                    {n.body && <div className="muted small pre">{n.body}</div>}
                  </div>
                  <span className="muted small nowrap">{timeAgo(n.created_at)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
