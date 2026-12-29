import { useEffect, useRef, useState } from 'react';
import { api, fmtDate, timeAgo } from './api.js';
import { ErrorBox } from './ui.jsx';
import { Icon } from './icons.jsx';

const SUGGESTIONS = [
  'Why are students getting rejected? Group the reasons by round.',
  'Month-wise placements: internal, external and total.',
  'How many companies are relevant and irrelevant this month?',
  'Which closed companies have no RSA remarks yet?',
  'What gaps and RCA are noted for the companies?',
  'Compare the KPIs of the last two months.',
];

// ---------- a small markdown reader for the answers (bold, bullets, numbered lists, tables, headings) ----------
const inline = (t) => t.split(/(\*\*[^*]+\*\*)/g).map((p, i) => (p.startsWith('**') && p.endsWith('**') ? <b key={i}>{p.slice(2, -2)}</b> : p));
function Answer({ text }) {
  const lines = text.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*\|.*\|\s*$/.test(l)) {
      const rows = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(lines[i++]);
      i--;
      const cells = rows.filter((r) => !/^\s*\|[\s:|-]+\|\s*$/.test(r)).map((r) => r.trim().slice(1, -1).split('|').map((c) => c.trim()));
      const [head, ...body] = cells;
      out.push(
        <div key={i} className="table-wrap chat-table"><table className="table">
          <thead><tr>{head.map((c, j) => <th key={j}>{inline(c)}</th>)}</tr></thead>
          <tbody>{body.map((r, k) => <tr key={k}>{r.map((c, j) => <td key={j} className={/^[\d.,%\s/-]+$/.test(c) ? 'num' : ''}>{inline(c)}</td>)}</tr>)}</tbody>
        </table></div>,
      );
    } else if (/^\s*[-*]\s+/.test(l)) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*]\s+/, ''));
      i--;
      out.push(<ul key={i}>{items.map((x, k) => <li key={k}>{inline(x)}</li>)}</ul>);
    } else if (/^\s*\d+[.)]\s+/.test(l)) {
      const items = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*\d+[.)]\s+/, ''));
      i--;
      out.push(<ol key={i}>{items.map((x, k) => <li key={k}>{inline(x)}</li>)}</ol>);
    } else if (/^#{1,4}\s+/.test(l)) {
      out.push(<h4 key={i}>{inline(l.replace(/^#{1,4}\s+/, ''))}</h4>);
    } else if (l.trim()) {
      out.push(<p key={i}>{inline(l)}</p>);
    }
  }
  return <div className="chat-answer">{out}</div>;
}

function Documents({ data, onChange }) {
  const fileRef = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const upload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true); setError(null);
    try { const fd = new FormData(); fd.append('file', file); onChange(await api('/assistant/docs', { method: 'POST', form: fd, timeout: 120000 })); }
    catch (err) { setError(err); } finally { setBusy(false); }
  };
  const remove = async (d) => {
    if (!window.confirm(`Remove "${d.title}" from what the assistant reads?`)) return;
    try { onChange(await api(`/assistant/docs/${d.id}`, { method: 'DELETE' })); } catch (err) { setError(err); }
  };
  const s = data.sheet || {};
  return (
    <div className="ask-docs">
      <p className="small m0"><b>What Ask PSM reads</b></p>
      <ul className="small muted ask-reads">
        <li>{s.tabs?.length ? `The tracker sheet: ${s.tabs.length} tabs (${s.tabs.join(', ')}), refreshed every 5 minutes.` : `The tracker sheet: ${s.error || 'not read yet'}`}</li>
        <li>The app's KPIs, placements, rounds, RSA remarks, rejected-student guidance, day updates and question bank.</li>
        <li>Student names, IDs and phone numbers are removed before anything is sent to the AI.</li>
      </ul>
      <div className="row between">
        <p className="small m0"><b>Extra documents</b></p>
        <button type="button" className="btn small ghost" disabled={busy} onClick={() => fileRef.current?.click()}><Icon name="upload" size={15} /> {busy ? 'Reading...' : 'Upload'}</button>
      </div>
      <input ref={fileRef} type="file" hidden accept=".txt,.md,.csv,.tsv,.json,.docx,.xlsx" onChange={upload} />
      <ErrorBox error={error} />
      {!data.docs.length ? <p className="small muted m0">None yet. Upload feedback notes, a company's process or a report for Ask PSM to read.</p> : (
        <ul className="doc-list">
          {data.docs.map((d) => (
            <li key={d.id}>
              <Icon name="file" size={16} />
              <span className="grow"><b>{d.title}</b><span className="tiny muted">{Math.round(d.chars / 1000) || '<1'}k characters · {d.uploaded_by_name || 'someone'}, {fmtDate(d.created_at)}</span></span>
              <button type="button" className="icon-btn" aria-label={`Remove ${d.title}`} title="Remove" onClick={() => remove(d)}><Icon name="trash" size={16} /></button>
            </li>
          ))}
        </ul>
      )}
      {data.room.used > data.room.limit && <p className="tiny text-red m0">Only the newest {Math.round(data.room.limit / 1000)}k characters of documents are read. Remove old ones you no longer need.</p>}
      <p className="tiny muted m0">.txt, .csv, .md, .docx or .xlsx. For a PDF, save it as Word or text first.</p>
    </div>
  );
}

function Panel({ onClose }) {
  const [meta, setMeta] = useState(null);
  const [view, setView] = useState('chat');
  const [msgs, setMsgs] = useState(() => { try { return JSON.parse(sessionStorage.getItem('askpsm') || '[]'); } catch { return []; } });
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const endRef = useRef(null);
  const inputRef = useRef(null);
  useEffect(() => { api('/assistant').then(setMeta, setError); inputRef.current?.focus(); }, []);
  useEffect(() => { sessionStorage.setItem('askpsm', JSON.stringify(msgs.slice(-30))); endRef.current?.scrollIntoView({ block: 'end' }); }, [msgs, busy, view]);
  useEffect(() => { const k = (e) => e.key === 'Escape' && onClose(); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);

  const send = async (text) => {
    const question = (text ?? q).trim();
    if (!question || busy) return;
    setQ(''); setError(null); setBusy(true); setView('chat');
    const history = msgs.map(({ role, content }) => ({ role, content }));
    setMsgs((m) => [...m, { role: 'user', content: question }]);
    try {
      const r = await api('/assistant/ask', { method: 'POST', body: { question, history }, timeout: 180000 });
      setMsgs((m) => [...m, { role: 'assistant', content: r.answer }]);
    } catch (err) {
      setError(err);
      setMsgs((m) => m.slice(0, -1));
      setQ(question);
    } finally { setBusy(false); }
  };

  return (
    <div className="ask-panel" role="dialog" aria-label="Ask PSM">
      <div className="ask-head">
        <span className="ask-title"><Icon name="chat" size={18} /> <b>Ask PSM</b>
          <span className="tiny">{meta?.sheet?.tabs?.length ? `Reads the tracker sheet · ${timeAgo(new Date(meta.sheet.at).toISOString())}` : 'Companies, placements, KPIs'}</span>
        </span>
        <button type="button" className={`icon-btn ${view === 'docs' ? 'on' : ''}`} title="What it reads and extra documents" aria-label="Documents" onClick={() => setView(view === 'docs' ? 'chat' : 'docs')}><Icon name="file" size={18} /></button>
        {msgs.length > 0 && <button type="button" className="icon-btn" title="New chat" aria-label="New chat" onClick={() => { setMsgs([]); setError(null); setView('chat'); }}><Icon name="refresh" size={18} /></button>}
        <button type="button" className="icon-btn" title="Close" aria-label="Close" onClick={onClose}><Icon name="x" size={18} /></button>
      </div>
      <div className="ask-body" aria-live="polite">
        {view === 'docs' ? (meta ? <Documents data={meta} onChange={(d) => setMeta({ ...meta, ...d })} /> : <ErrorBox error={error} />) : (
          <>
            {!msgs.length && (
              <div className="chat-empty">
                <p className="small muted m0">Ask anything about the tracker sheet, companies, placements, KPIs and rejections. Try:</p>
                <div className="chat-suggest">
                  {SUGGESTIONS.map((s) => <button key={s} type="button" className="chip" onClick={() => send(s)}>{s}</button>)}
                </div>
              </div>
            )}
            {msgs.map((m, i) => (
              <div key={i} className={`chat-msg ${m.role}`}>
                {m.role === 'user' ? <p>{m.content}</p> : <Answer text={m.content} />}
              </div>
            ))}
            {busy && <div className="chat-msg assistant"><span className="chat-typing">Reading the sheet<span>.</span><span>.</span><span>.</span></span></div>}
            {meta && !meta.ai.length && <div className="alert warn small"><Icon name="alert" /> No AI key is working. Ask the admin to check the keys.</div>}
          </>
        )}
        <div ref={endRef} />
      </div>
      {view === 'chat' && <ErrorBox error={error} />}
      <form className="chat-input" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <textarea ref={inputRef} rows="2" value={q} onChange={(e) => setQ(e.target.value)} maxLength={2000}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
          placeholder="Ask a question..." aria-label="Your question" />
        <button className="btn primary" disabled={busy || !q.trim()} aria-label="Ask"><Icon name="send" size={16} /></button>
      </form>
    </div>
  );
}

/** Floating "Ask PSM" button (bottom right) that opens the chat panel. Admins and the Ops team only. */
export default function AskPsm() {
  const [open, setOpen] = useState(() => sessionStorage.getItem('askpsm-open') === '1');
  useEffect(() => { sessionStorage.setItem('askpsm-open', open ? '1' : '0'); }, [open]);
  return (
    <>
      {open && <Panel onClose={() => setOpen(false)} />}
      {!open && (
        <button type="button" className="ask-fab" onClick={() => setOpen(true)} aria-label="Ask PSM">
          <Icon name="chat" size={18} /> <span>Ask PSM</span>
        </button>
      )}
    </>
  );
}
