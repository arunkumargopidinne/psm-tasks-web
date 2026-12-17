// "Generate reference document": pick the company's earlier questions (grouped by technology), then a Notion page is
// written with one section per technology. Runs on the server for a few minutes; progress is shown here and on the company page.
import { useEffect, useMemo, useState } from 'react';
import { api } from './api.js';
import { Modal, Spinner } from './ui.jsx';
import { Icon } from './icons.jsx';

const keyOf = (q) => q.question.toLowerCase();

/** Live status of the latest generation for a company. `onFinished` runs once when a running job ends. */
export function useRefDocJob(companyId, initial, onFinished) {
  const [job, setJob] = useState(initial || null);
  useEffect(() => setJob(initial || null), [initial?.id, initial?.status]);
  useEffect(() => {
    if (job?.status !== 'running') return;
    const t = setInterval(async () => {
      const r = await api(`/companies/${companyId}/refdoc`).catch(() => null);
      if (!r?.job) return;
      setJob(r.job);
      if (r.job.status !== 'running') onFinished?.(r.job);
    }, 3000);
    return () => clearInterval(t);
  }, [companyId, job?.id, job?.status]);
  return [job, setJob];
}

export function RefDocProgress({ job }) {
  if (!job) return null;
  if (job.status === 'running') {
    return (
      <div className="tracker">
        <div className="row between gap-s"><b className="small">Generating the reference document</b><span className="small muted">{job.progress}%</span></div>
        <div className="kpi-bar"><span style={{ width: `${job.progress}%` }} /></div>
        <div className="muted tiny mt-s">{job.step}. You can close this; it keeps going.</div>
      </div>
    );
  }
  if (job.status === 'failed') return <div className="alert error small"><Icon name="alert" /> <span>Last generation failed: {job.error}</span></div>;
  return (
    <div className="tracker">
      <div className="row between wrap gap-s">
        <span className="small"><b>Reference document ready</b><span className="muted"> · {new Date(job.finished_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span></span>
        <a className="btn small gold" href={job.notion_url} target="_blank" rel="noreferrer noopener"><Icon name="external" size={14} /> Open in Notion</a>
      </div>
      {job.techs?.length > 0 && <div className="muted tiny mt-s">Sections: {job.techs.join(', ')}</div>}
    </div>
  );
}

export function RefDocModal({ companyId, onClose, onStarted }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [role, setRole] = useState('');
  const [picked, setPicked] = useState(new Set());
  const [open, setOpen] = useState(null);
  const [extra, setExtra] = useState({ text: '', tech: '' });
  const [also, setAlso] = useState('');
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useRefDocJob(companyId, null);

  useEffect(() => {
    api(`/companies/${companyId}/question-bank`).then((d) => {
      setData(d);
      setPicked(new Set(d.questions.map(keyOf)));
      const have = new Set(d.techs.map((t) => t.tech.toLowerCase()));
      setAlso(String(d.techStack || '').split(/[,/|;]+/).map((x) => x.trim()).filter((x) => x && !have.has(x.toLowerCase())).join(', '));
      if (d.job?.status === 'running') setJob(d.job);
    }).catch((e) => setError(e.message));
  }, [companyId]);

  const shown = useMemo(() => (data ? data.questions.filter((q) => !role || q.role === role) : []), [data, role]);
  const groups = useMemo(() => {
    const m = new Map();
    for (const q of shown) {
      if (!m.has(q.tech)) m.set(q.tech, { tech: q.tech, technical: q.technical, items: [] });
      m.get(q.tech).items.push(q);
    }
    return [...m.values()].sort((a, b) => b.technical - a.technical || b.items.length - a.items.length);
  }, [shown]);

  if (job) {
    return (
      <Modal title="Reference document" onClose={onClose}>
        <div className="form">
          <RefDocProgress job={job} />
          {job.status === 'done' && <p className="small muted m0">The link is saved as the company's Reference Document, and the ASE has been notified.</p>}
          <div className="row end"><button className="btn primary" onClick={onClose}>{job.status === 'running' ? 'Close (keeps running)' : 'Close'}</button></div>
        </div>
      </Modal>
    );
  }

  const toggleOne = (q) => setPicked((s) => { const n = new Set(s); n.has(keyOf(q)) ? n.delete(keyOf(q)) : n.add(keyOf(q)); return n; });
  const toggleGroup = (g, on) => setPicked((s) => { const n = new Set(s); g.items.forEach((q) => (on ? n.add(keyOf(q)) : n.delete(keyOf(q)))); return n; });
  const chosen = shown.filter((q) => picked.has(keyOf(q)));
  const added = extra.text.split('\n').map((x) => x.trim()).filter((x) => x.length > 3);
  const techCount = new Set([...chosen.filter((q) => q.technical).map((q) => q.tech), ...(added.length ? [extra.tech || 'General'] : []), ...also.split(',').map((x) => x.trim()).filter(Boolean)]).size;

  const start = async () => {
    setBusy(true); setError('');
    try {
      const questions = [
        ...chosen.map((q) => ({ question: q.question, skill: q.skill, date: q.date })),
        ...added.map((question) => ({ question, skill: extra.tech.trim() || 'General' })),
      ];
      const r = await api(`/companies/${companyId}/refdoc`, { method: 'POST', body: { questions, extraTechs: also, roles: role || data.roles.join(', ') } });
      setJob(r.job);
      onStarted?.(r.job);
    } catch (e) { setError(e.message); }
    setBusy(false);
  };

  return (
    <Modal title={`Reference document: ${data?.company || ''}`} onClose={onClose} wide>
      {!data ? (error ? <div className="alert error"><Icon name="alert" /> {error}</div> : <Spinner />) : (
        <div className="form">
          <p className="small muted m0">
            {data.questions.length
              ? `${data.questions.length} questions were asked by this company in earlier interviews. Keep the ones that matter; each technology becomes its own section in Notion, with the topics behind the questions explained.`
              : 'No earlier questions were found for this company. Paste questions below, or name the technologies to cover.'}
          </p>
          {data.roles.length > 1 && (
            <div className="chips">
              <button type="button" className={`chip ${!role ? 'on' : ''}`} onClick={() => setRole('')}>All roles</button>
              {data.roles.map((r) => <button type="button" key={r} className={`chip ${role === r ? 'on' : ''}`} onClick={() => setRole(r)}>{r}</button>)}
            </div>
          )}
          {groups.length > 0 && (
            <div className="qgroups">
              {groups.map((g) => {
                const on = g.items.filter((q) => picked.has(keyOf(q))).length;
                return (
                  <div key={g.tech} className="qgroup">
                    <div className="row between gap-s">
                      <label className="check m0"><input type="checkbox" checked={on === g.items.length} ref={(el) => el && (el.indeterminate = on > 0 && on < g.items.length)} onChange={(e) => toggleGroup(g, e.target.checked)} />
                        <span><b>{g.tech}</b> <span className="muted small">{on} of {g.items.length}</span>{!g.technical && <span className="badge gray plain ml">questions only</span>}</span>
                      </label>
                      <button type="button" className="link small" onClick={() => setOpen(open === g.tech ? null : g.tech)}>{open === g.tech ? 'Hide' : 'Show'} questions</button>
                    </div>
                    {open === g.tech && (
                      <ul className="plain qlist">
                        {g.items.map((q) => (
                          <li key={keyOf(q)}>
                            <label className="check m0"><input type="checkbox" checked={picked.has(keyOf(q))} onChange={() => toggleOne(q)} />
                              <span className="small">{q.question}<span className="muted tiny block">{[q.topic, q.round, q.date, q.times > 1 && `asked ${q.times} times`].filter(Boolean).join(' · ')}</span></span>
                            </label>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          <details className="qgroup">
            <summary className="link small">Add more questions</summary>
            <div className="grid2 mt-s">
              <label>Questions (one per line)<textarea rows="4" value={extra.text} onChange={(e) => setExtra({ ...extra, text: e.target.value })} placeholder="e.g. Explain the virtual DOM" /></label>
              <label>Technology for these<input value={extra.tech} onChange={(e) => setExtra({ ...extra, tech: e.target.value })} placeholder="e.g. React JS" /></label>
            </div>
          </details>
          <label>Also cover (technologies without questions)
            <input value={also} onChange={(e) => setAlso(e.target.value)} placeholder="e.g. HTML, CSS" />
            <span className="muted small">Comma separated. Each gets its own section with the most commonly asked topics.</span>
          </label>
          {error && <div className="alert error"><Icon name="alert" /> {error}</div>}
          <div className="row between wrap gap-s">
            <span className="small muted">{chosen.length + added.length} questions · {techCount} technolog{techCount === 1 ? 'y' : 'ies'}{techCount > 12 ? ' (the 11 largest get their own section, the rest go under "Other technical topics")' : ''} · takes about 2 to 4 minutes</span>
            <span className="row gap-s">
              <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
              <button type="button" className="btn gold" disabled={busy || (!chosen.length && !added.length && !also.trim())} onClick={start}><Icon name="file" size={15} /> {busy ? 'Starting...' : 'Generate in Notion'}</button>
            </span>
          </div>
        </div>
      )}
    </Modal>
  );
}
