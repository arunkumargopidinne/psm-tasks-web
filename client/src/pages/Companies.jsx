import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, timeAgo, fmtDateTime } from '../api.js';
import { STATUSES, useAuth, useLoad, isStaff, Spinner, ErrorBox, Empty, CompanyStatus, useFlash, KIND, monthLabel, SheetQueueNote, lpa, sheetNote } from '../ui.jsx';
import ImportCompanies from './ImportCompanies.jsx';
import { Icon } from '../icons.jsx';

/** One short line saying what the owner has to do next for this company. */
export function nextStep(n) {
  if (!n) return null;
  const line = (kind, text) => <><Icon name={KIND[kind].icon} size={15} /> <span>{text}</span></>;
  if (n.kind === 'session') return line('session', n.due_at ? n.title : 'Schedule the guidance meet or mock interview');
  if (n.kind === 'assessment') return line('assessment', `Assessment due ${fmtDateTime(n.due_at)}`);
  return line('rsa', 'Add the reference document, drill-downs and RSA');
}

export default function Companies() {
  const { user } = useAuth();
  const mgr = isStaff(user);
  const [sp, setSp] = useSearchParams();
  const activeOnly = sp.get('active') !== '0';
  const month = sp.get('month') || '';
  const noAse = sp.get('noase') === '1';
  const status = sp.get('status') || '';
  const [q, setQ] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [flash, setFlash] = useFlash();
  const qs = new URLSearchParams();
  if (activeOnly) qs.set('active', '1');
  if (month) qs.set('month', month);
  if (noAse) qs.set('noase', '1');
  const list = useLoad(() => api(`/companies?${qs}`), [qs.toString()]);
  const meta = useLoad(() => api('/companies/meta'));

  const set = (k, v) => { const n = new URLSearchParams(sp); if (v === null) n.delete(k); else n.set(k, v); setSp(n, { replace: true }); };

  const sync = async () => {
    setSyncing(true);
    try {
      const r = await api('/sync', { method: 'POST' });
      setFlash(`Synced ${r.companies} companies from "${r.tabs.join(', ')}" · ${r.added} new${r.ownerChanges ? ` · ${r.ownerChanges} owner change(s)` : ''}${r.unmatchedOwners.length ? ` · Unlinked owners: ${r.unmatchedOwners.join(', ')}` : ''}${r.warnings?.length ? ` · ${r.warnings.join(' · ')}` : ''}`);
      list.reload();
      meta.reload();
    } catch (e) {
      setFlash(`Sync failed: ${e.message}`);
    } finally {
      setSyncing(false);
    }
  };

  const rows = (list.data || []).filter((c) => (!q || `${c.name} ${c.owner_raw || ''} ${c.job_role || ''}`.toLowerCase().includes(q.toLowerCase())) && (!status || (c.std_status || 'No status') === status));
  const last = list.data?.reduce((m, c) => (c.last_synced_at > m ? c.last_synced_at : m), '');

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow"><Icon name="sheet" size={13} /> PSM tracker{last ? ` · synced ${timeAgo(last)}` : ''}</div>
          <h1>{mgr ? 'Companies' : 'My companies'}</h1>
        </div>
        {mgr && (
          <div className="row gap-s">
            <button className="btn ghost" onClick={sync} disabled={syncing}><Icon name="refresh" size={16} /> {syncing ? 'Syncing...' : 'Sync sheet'}</button>
            <button className="btn primary" onClick={() => setAdding(true)}><Icon name="upload" size={16} /> Add companies</button>
          </div>
        )}
      </div>
      {flash && <div className="alert info"><Icon name="info" /> <span>{flash}</span></div>}
      <SheetQueueNote sheet={meta.data?.sheet} />
      {mgr && meta.data?.noAse > 0 && !noAse && (
        <div className="alert warn warn-row">
          <span className="row gap-s"><Icon name="alert" /> {meta.data.noAse} active compan{meta.data.noAse === 1 ? 'y has' : 'ies have'} no ASE yet. Pick one so they get the guidance meet and mock interview reminders.</span>
          <button className="btn small ghost" onClick={() => set('noase', '1')}>Show them</button>
        </div>
      )}
      <div className="toolbar">
        <div className="seg">
          <button className={activeOnly ? 'on' : ''} onClick={() => set('active', null)}>Active</button>
          <button className={!activeOnly ? 'on' : ''} onClick={() => set('active', '0')}>All</button>
        </div>
        <select className="compact" value={status} onChange={(e) => set('status', e.target.value || null)} aria-label="Status">
          <option value="">All statuses</option>
          {[...STATUSES, 'No status'].map((st) => <option key={st} value={st}>{st}{status === st ? ` (${rows.length})` : ''}</option>)}
        </select>
        <select className="compact" value={month} onChange={(e) => set('month', e.target.value || null)} aria-label="Month">
          <option value="">All months</option>
          {meta.data?.months.map((m) => <option key={m.month} value={m.month}>{monthLabel(m.month)} ({m.n})</option>)}
        </select>
        {noAse && <button className="chip on" onClick={() => set('noase', null)}>No ASE <Icon name="x" size={14} /></button>}
        <div className="input-icon"><Icon name="search" size={16} /><input placeholder="Search company, role or ASE" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      </div>
      <ErrorBox error={list.error} />
      {list.loading && !list.data ? <Spinner /> : !rows.length ? (
        <Empty>{mgr ? 'No companies here. Use "Add companies" or "Sync sheet".' : 'No companies are assigned to you yet.'}</Empty>
      ) : (
        <div className="company-grid">
          {rows.map((c) => (
            <Link key={c.id} to={`/companies/${c.id}`} className={`card company ${c.is_active ? '' : 'dim'}`}>
              <div className="row between start gap-s">
                <h3>{c.name}</h3>
                <CompanyStatus status={c.status} std={c.std_status} />
              </div>
              {c.past && <span className={`badge ${c.past === 'hired' ? 'gold' : 'gray'}`} style={{ alignSelf: 'flex-start' }}><Icon name={c.past === 'hired' ? 'award' : 'history'} size={12} /> {c.past === 'hired' ? 'Hired from us before' : 'Came before'}</span>}
              <div className="muted small">{c.job_role || 'Role not set'}{c.package ? ` · ${lpa(c.package)}` : ''}{c.openings ? ` · ${c.openings} openings` : ''}</div>
              <div className="row between mt-s gap-s">
                <span className="small owner">
                  <Icon name="user" size={14} className="text-gold" /> {c.owners.map((o) => o.name).join(', ') || <span className="text-red">{c.owner_raw ? `${c.owner_raw} (not linked)` : 'Not assigned'}</span>}
                </span>
                <span className="small muted">{monthLabel(c.req_month)}</span>
              </div>
              {c.next ? <div className="next-step">{nextStep(c.next)}</div>
                : c.is_active && c.owners.length > 0 && c.placed > 0 ? <div className="next-step ok"><Icon name="award" size={15} /> {c.placed} placed</div> : null}
            </Link>
          ))}
        </div>
      )}
      {adding && (
        <ImportCompanies
          onClose={() => setAdding(false)}
          onDone={(r) => {
            setAdding(false);
            if (r.added.length) setFlash(`Added ${r.added.length} compan${r.added.length === 1 ? 'y' : 'ies'} to the ${[...new Set(r.added.map((a) => a.tab))].join(', ')} tab.${sheetNote(r)}`);
            list.reload();
            meta.reload();
          }}
        />
      )}
    </div>
  );
}
