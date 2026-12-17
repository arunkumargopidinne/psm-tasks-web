import { useState } from 'react';
import { api } from '../api.js';
import { useLoad, Modal, monthLabel, lpa, CompanyStatus, sheetNote } from '../ui.jsx';
import { Icon } from '../icons.jsx';

const NAME = 'Company Name';
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * Add companies from the placements report (CSV / Excel) or a Google Sheet link:
 * 1) read the file, 2) review: companies already in the sheet are left alone, new ones go to their
 *    month tab (by Requirement Communication Date; a missing tab is created) and get an ASE,
 * 3) result: any new company still without an ASE is assigned right there.
 */
export default function ImportCompanies({ onClose, onDone }) {
  const users = useLoad(() => api('/users'));
  const [file, setFile] = useState(null);
  const [url, setUrl] = useState('');
  const [review, setReview] = useState(null); // { drafts, tabs }
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const ases = (users.data || []).filter((u) => u.active !== false && u.role === 'employee');

  const preview = async (e) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      let r;
      if (file) {
        const fd = new FormData();
        fd.append('file', file);
        r = await api('/companies/import/preview', { method: 'POST', form: fd });
      } else {
        r = await api('/companies/import/preview', { method: 'POST', body: { url } });
      }
      setReview({ tabs: r.tabs, drafts: r.drafts.map((d) => ({ ...d, include: !d.match })) });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (result) return <ImportResult result={result} ases={ases} onClose={() => onDone(result)} />;

  if (!review) {
    return (
      <Modal title="Add companies" onClose={onClose}>
        <form className="form" onSubmit={preview}>
          {error && <div className="alert error"><Icon name="alert" /> {error}</div>}
          <label className="drop">
            <span><b>Choose the placements report (CSV or Excel .xlsx)</b><br /><span className="small">One company per row, with the tracker's column names (Company Name, Company Status, Requirement Communication Date, Job Role, Package(LPA), No of Openings, ...). Each company goes to its month tab by Requirement Communication Date.</span></span>
            <input type="file" accept=".csv,.xlsx" onChange={(e) => { setFile(e.target.files[0] || null); setUrl(''); }} />
          </label>
          <div className="or">or</div>
          <label>Google Sheet link
            <input type="url" value={url} onChange={(e) => { setUrl(e.target.value); setFile(null); }} placeholder="https://docs.google.com/spreadsheets/d/.../edit#gid=0" />
            <span className="muted small">Shared as "Anyone with the link – Viewer". The tab in the link is read.</span>
          </label>
          <div className="row end gap-s">
            <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
            <button className="btn primary" disabled={busy || (!file && !url.trim())}>{busy ? 'Reading...' : 'Next: review'}</button>
          </div>
        </form>
      </Modal>
    );
  }

  const { drafts, tabs } = review;
  const setDrafts = (next) => setReview({ ...review, drafts: next });
  const update = (i, patch) => setDrafts(drafts.map((d, j) => (j === i ? { ...d, ...patch } : d)));
  const toggleOwner = (i, id) => {
    const cur = drafts[i].owner_ids;
    update(i, { owner_ids: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id] });
  };
  const assignAll = (id) => setDrafts(drafts.map((d) => (!d.match && d.include ? { ...d, owner_ids: [Number(id)] } : d)));

  const fresh = drafts.map((d, i) => [d, i]).filter(([d]) => !d.match);
  const existing = drafts.map((d, i) => [d, i]).filter(([d]) => d.match);
  const chosen = fresh.filter(([d]) => d.include).map(([d]) => d);
  const noAse = chosen.filter((d) => !d.owner_ids.length);

  const save = async () => {
    if (noAse.length && !window.confirm(
      `${plural(noAse.length, 'company has', 'companies have')} no ASE yet:\n${noAse.map((d) => `• ${d.data[NAME]}`).join('\n')}\n\nAdd anyway? You will be asked to pick their ASE next.`
    )) return;
    setBusy(true);
    setError('');
    try {
      const r = await api('/companies/import', { method: 'POST', body: { companies: chosen.map((d) => ({ data: d.data, owner_ids: d.owner_ids })) } });
      setResult({ ...r, tabs });
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <Modal title={`${plural(drafts.length, "company", "companies")} in the file`} onClose={onClose} wide>
      <div className="form">
        {error && <div className="alert error"><Icon name="alert" /> {error}</div>}

        <div className="tab-summary">
          {tabs.map((t) => {
            const n = fresh.filter(([d]) => d.tab === t.tab && d.include).length;
            const old = existing.filter(([d]) => d.tab === t.tab).length;
            return (
              <div key={t.month} className="small">
                <Icon name="sheet" size={15} /> <b>{t.tab}</b> tab ({monthLabel(t.month)}): {plural(n, 'new company', 'new companies')}
                {old > 0 && <span className="muted"> · {old} already in the sheet</span>}
                {t.exists === false && n > 0 && <span className="badge blue ml">new tab will be created</span>}
              </div>
            );
          })}
        </div>

        {fresh.length > 0 ? (
          <>
            <div className="row between wrap gap-s">
              <b>Not in the sheet yet: pick the ASE for each</b>
              <select className="compact" value="" onChange={(e) => e.target.value && assignAll(e.target.value)}>
                <option value="">Assign all to...</option>
                {ases.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            </div>
            <div className="import-grid">
              {fresh.map(([d, i]) => (
                <div key={i} className={`import-card ${d.include ? '' : 'skip'}`}>
                  <label className="check">
                    <input type="checkbox" checked={d.include} onChange={(e) => update(i, { include: e.target.checked })} />
                    <span><b>{d.data[NAME]}</b></span>
                  </label>
                  <div className="row gap-s wrap">
                    <CompanyStatus status={d.status} std={d.status} />
                    <span className="muted small">{d.tab} tab</span>
                    {d.seenBefore && <span className="badge gold" title="Earlier requirement or drill-down history found"><Icon name={d.seenBefore.hired ? 'award' : 'history'} size={12} /> {d.seenBefore.hired ? 'Already hired from us' : 'Came before'}{d.seenBefore.months?.length ? `: ${d.seenBefore.months.map(monthLabel).join(', ')}` : ''}</span>}
                  </div>
                  <div className="muted small">
                    {[d.data['Job Role'], lpa(d.data['Package(LPA)']), d.data['No of Openings'] && `${d.data['No of Openings']} openings`].filter(Boolean).join(' · ') || 'No role details'}
                  </div>
                  {d.include && (
                    <>
                      <div className="chips">
                        {ases.map((u) => (
                          <button type="button" key={u.id} className={`chip ${d.owner_ids.includes(u.id) ? 'on' : ''}`} onClick={() => toggleOwner(i, u.id)}>{u.name}</button>
                        ))}
                      </div>
                      {!d.owner_ids.length && <div className="small text-red row gap-s"><Icon name="alert" size={14} /> Pick an ASE</div>}
                    </>
                  )}
                </div>
              ))}
            </div>
          </>
        ) : (
          <div className="alert info small">Every company in this file is already in the sheet. Nothing new to add.</div>
        )}

        {existing.length > 0 && (
          <details className="already">
            <summary>{plural(existing.length, 'company is', 'companies are')} already in the sheet. They are left unchanged.</summary>
            <ul>
              {existing.map(([d, i]) => (
                <li key={i} className="small">
                  <b>{d.data[NAME]}</b>
                  {d.match.inFile ? <span className="muted"> · listed twice in the file</span> : (
                    <span className="muted">
                      {d.match.name.trim().toLowerCase() !== d.data[NAME].trim().toLowerCase() && <> = "{d.match.name.trim()}"</>}
                      {' '}· {d.match.tab} tab · ASE: {d.match.ase || <span className="text-red">none</span>}
                    </span>
                  )}
                  {!d.match.inFile && (
                    <button type="button" className="link small ml" onClick={() => update(i, { match: null, include: true })}>Not the same company? Add it</button>
                  )}
                </li>
              ))}
            </ul>
          </details>
        )}

        <div className="row end gap-s">
          <button type="button" className="btn ghost" onClick={() => setReview(null)}>Back</button>
          <button className="btn primary" disabled={busy || !chosen.length} onClick={save}>
            {busy ? 'Adding to the sheet...' : `Add ${plural(chosen.length, 'company', 'companies')} to the sheet`}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** After the import: what was written where, and an ASE picker for every new company that still has none. */
function ImportResult({ result, ases, onClose }) {
  const [picked, setPicked] = useState({}); // companyId -> userId
  const [saved, setSaved] = useState({});   // companyId -> message
  const [busyId, setBusyId] = useState(null);
  const byTab = {};
  result.added.forEach((a) => (byTab[a.tab] = [...(byTab[a.tab] || []), a.name]));
  const newTabs = new Set(result.tabs.filter((t) => t.exists === false).map((t) => t.tab));
  const needAse = result.added.filter((a) => !a.hasAse);
  const left = needAse.filter((a) => !saved[a.id]).length;

  const assign = async (a) => {
    setBusyId(a.id);
    try {
      const r = await api(`/companies/${a.id}/owners`, { method: 'PUT', body: { owner_ids: [Number(picked[a.id])] } });
      setSaved({ ...saved, [a.id]: `Saved: ${r.owners.map((o) => o.name).join(', ')} (notified)${r.sheet === 'failed' ? ' · sheet not updated yet' : ''}` });
    } catch (e) {
      setSaved({ ...saved, [a.id]: `Error: ${e.message}` });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Modal title="Companies added" onClose={onClose} wide>
      <div className="form">
        {result.added.length ? (
          <div className="alert info">
            {Object.entries(byTab).map(([tab, names]) => (
              <div key={tab}>
                Added {plural(names.length, 'company', 'companies')} to the <b>{tab}</b> tab{newTabs.has(tab) ? ' (new tab created in the sheet)' : ''}.
              </div>
            ))}
            <div className="small mt-s">{sheetNote(result).trim()}</div>
          </div>
        ) : <div className="alert info">Nothing new was added.</div>}
        {result.skipped.length > 0 && <div className="muted small">Skipped (already added): {result.skipped.join(', ')}</div>}

        {needAse.length > 0 && (
          <>
            <b>{left ? `Pick the ASE for ${plural(left, 'company', 'companies')}` : 'All companies have an ASE now'}</b>
            <p className="muted small">The ASE is written to the sheet's ASE column and notified to schedule the guidance meet / mock interview.</p>
            <div className="ase-list">
              {needAse.map((a) => (
                <div key={a.id} className="row between gap-s wrap">
                  <span><b>{a.name}</b> <span className="muted small">· {a.tab}</span></span>
                  {saved[a.id] ? <span className="small">{saved[a.id]}</span> : (
                    <span className="row gap-s">
                      <select className="compact" value={picked[a.id] || ''} onChange={(e) => setPicked({ ...picked, [a.id]: e.target.value })}>
                        <option value="">Choose ASE...</option>
                        {ases.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                      </select>
                      <button className="btn primary small" disabled={!picked[a.id] || busyId === a.id} onClick={() => assign(a)}>{busyId === a.id ? 'Saving...' : 'Save'}</button>
                    </span>
                  )}
                </div>
              ))}
            </div>
          </>
        )}

        <div className="row end gap-s">
          {left > 0 && <span className="muted small">You can also do this later from Companies, "No ASE" filter.</span>}
          <button className="btn primary" onClick={onClose}>Done</button>
        </div>
      </div>
    </Modal>
  );
}
