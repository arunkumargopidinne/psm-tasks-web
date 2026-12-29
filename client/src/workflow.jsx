// Forms for the company workflow steps, shared by the company page and the task page.
import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { Icon } from './icons.jsx';

export const SESSION_TYPES = ['Guidance meet', 'Mock interview'];
/** ISO → value for <input type="datetime-local"> in the browser's timezone. */
export const toLocalInput = (iso) => (iso ? new Date(new Date(iso).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '');

function useSubmit(fn, onDone) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e?.preventDefault();
    setError('');
    setBusy(true);
    try {
      const r = await fn();
      setBusy(false);
      onDone?.(r);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  return { error, busy, submit };
}

/**
 * Pick type + date/time (+ how / where). With `taskId` it schedules or reschedules that task
 * (rescheduling asks why); with `companyId` it adds a new, already-scheduled session.
 */
export function ScheduleForm({ taskId, companyId, current, onDone, onCancel }) {
  const resched = !!current?.due_at;
  const [f, setF] = useState({ type: current?.meta?.type || SESSION_TYPES[0], when: toLocalInput(current?.due_at), how: current?.meta?.how || '', reason: '' });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const { error, busy, submit } = useSubmit(() => {
    const body = { ...f, when: new Date(f.when).toISOString() };
    return taskId ? api(`/tasks/${taskId}/schedule`, { method: 'POST', body }) : api(`/companies/${companyId}/sessions`, { method: 'POST', body });
  }, onDone);
  return (
    <form className="form" onSubmit={submit}>
      {error && <div className="alert error"><Icon name="alert" /> {error}</div>}
      <div className="seg">
        {SESSION_TYPES.map((t) => <button type="button" key={t} className={f.type === t ? 'on' : ''} onClick={() => setF({ ...f, type: t })}>{t}</button>)}
      </div>
      <label>When will you take it?<input type="datetime-local" value={f.when} onChange={set('when')} required /></label>
      <label>How / where<input value={f.how} onChange={set('how')} placeholder="e.g. Zoom link shared in the batch group · Room 204" /></label>
      {resched && (
        <label>Why is it moving? *
          <textarea rows="2" value={f.reason} onChange={set('reason')} required placeholder="e.g. Students had an exam, so moved to Friday" />
        </label>
      )}
      <p className="muted small">You get a reminder 1 hour before it starts. Afterwards, mark it done.</p>
      <div className="row end gap-s">
        {onCancel && <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button>}
        <button className="btn primary" disabled={busy}>{busy ? 'Saving...' : resched ? 'Reschedule' : 'Schedule'}</button>
      </div>
    </form>
  );
}

/** Upload the assessment with a deadline; reminders repeat until the owner confirms all students submitted. */
export function AssessmentForm({ companyId, rounds = [], defaultExpected = null, onDone, onCancel }) {
  const suggested = rounds.find((r) => /assess|assign|test|coding/i.test(r)) || '';
  const [f, setF] = useState({ round: suggested, details: '', link: '', deadline: '', interval: 12, expected: defaultExpected ?? '', sheet: '' });
  const [files, setFiles] = useState([]);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const { error, busy, submit } = useSubmit(() => {
    const fd = new FormData();
    Object.entries({ ...f, deadline: f.deadline ? new Date(f.deadline).toISOString() : '' }).forEach(([k, v]) => fd.append(k, v));
    files.forEach((x) => fd.append('files', x));
    return api(`/companies/${companyId}/assessment`, { method: 'POST', form: fd });
  }, onDone);
  return (
    <form className="form" onSubmit={submit}>
      {error && <div className="alert error"><Icon name="alert" /> {error}</div>}
      <label>Round
        <input value={f.round} onChange={set('round')} list="rounds" placeholder="e.g. Assignment Round" required />
        <datalist id="rounds">{rounds.map((r) => <option key={r} value={r} />)}</datalist>
      </label>
      <label>What is the assignment?<textarea rows="3" value={f.details} onChange={set('details')} placeholder="e.g. Build a REST API for a todo app, submit GitHub link" /></label>
      <label>Link (form / drive / test)<input type="url" value={f.link} onChange={set('link')} placeholder="https://…" /></label>
      <label>Assignment files (question paper, brief...)<input type="file" multiple onChange={(e) => setFiles([...e.target.files])} /></label>
      <div className="grid2">
        <label>Students who must submit
          <input type="number" min="0" inputMode="numeric" value={f.expected} onChange={set('expected')} placeholder="e.g. 40" />
          <span className="muted small">Reminders show how many have submitted out of this.</span>
        </label>
        <label>Responses sheet (from Ops, optional)
          <input type="url" value={f.sheet} onChange={set('sheet')} placeholder="https://docs.google.com/spreadsheets/d/..." />
          <span className="muted small">e.g. the Google Form responses sheet. Rows are counted every 15 min.</span>
        </label>
      </div>
      <div className="grid2">
        <label>Students must submit by *<input type="datetime-local" value={f.deadline} onChange={set('deadline')} required /></label>
        <label>Remind me
          <select value={f.interval} onChange={set('interval')}>
            {[1, 2, 4, 6, 12, 24].map((h) => <option key={h} value={h}>Every {h} hour{h > 1 ? 's' : ''}</option>)}
          </select>
        </label>
      </div>
      <p className="muted small">Written to the sheet's Assessment column. Reminders repeat with the submission count until everyone has submitted (it closes by itself) or it is marked done.</p>
      <div className="row end gap-s">
        {onCancel && <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button>}
        <button className="btn primary" disabled={busy}>{busy ? 'Saving...' : 'Add assignment'}</button>
      </div>
    </form>
  );
}

const isUrl = (v) => !v || /^https?:\/\/\S+$/i.test(v.trim());

/**
 * The three remark fields: reference document (link), drill-downs (link) and RSA (PSM remarks, short text).
 * Saving writes them to the sheet; RSA text also stops the RSA reminder.
 */
export function RemarksForm({ companyId, value, file, needed, onDone }) {
  const init = { ref: value?.ref || '', drill: value?.drill || '', rsa: value?.rsa || '', doc: value?.doc || '' };
  const isFileLink = (v) => !!v && v.endsWith(`/api/companies/${companyId}/rsa-doc`);
  const [f, setF] = useState(init);
  const [mode, setMode] = useState(isFileLink(init.doc) || (!init.doc && file) ? 'file' : 'link');
  const [staged, setStaged] = useState(null); // file chosen, uploaded on save
  const fileRef = useRef(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const currentFile = isFileLink(f.doc) ? file : null;
  const changed = staged || ['ref', 'drill', 'rsa', 'doc'].some((k) => f[k].trim() !== init[k].trim());
  const pick = (e) => { const x = e.target.files?.[0]; e.target.value = ''; if (x) setStaged(x); };
  const switchMode = (m) => {
    setMode(m);
    if (m === 'link') { setStaged(null); if (isFileLink(f.doc)) setF({ ...f, doc: '' }); }
    else if (!isFileLink(f.doc)) setF({ ...f, doc: isFileLink(init.doc) ? init.doc : '' });
  };
  const { error, busy, submit } = useSubmit(async () => {
    for (const [k, label] of [['ref', 'Reference document'], ['drill', 'Drill-downs'], ['doc', 'RSA document']]) {
      if (!isUrl(f[k])) throw new Error(`${label} must be a link starting with https://`);
    }
    let doc = f.doc.trim();
    if (staged) {
      const fd = new FormData();
      fd.append('file', staged);
      doc = (await api(`/companies/${companyId}/rsa-doc`, { method: 'POST', form: fd, timeout: 120000 })).link;
    }
    return api(`/companies/${companyId}`, { method: 'PATCH', body: { remarks: { ...f, doc } } });
  }, onDone);
  return (
    <form className="form remark-grid" onSubmit={submit}>
      {error && <div className="alert error"><Icon name="alert" /> {error}</div>}
      <label><span className="field-icon"><Icon name="file" size={15} /> Reference document</span>
        <input type="url" inputMode="url" value={f.ref} onChange={set('ref')} placeholder="https://docs.google.com/..." />
      </label>
      <label><span className="field-icon"><Icon name="layers" size={15} /> Drill-downs (questions asked)</span>
        <input type="url" inputMode="url" value={f.drill} onChange={set('drill')} placeholder="https://docs.google.com/..." />
      </label>
      <label><span className="field-icon"><Icon name="message" size={15} /> RSA (PSM remarks){needed && ' *'}</span>
        <textarea rows="3" maxLength="1000" value={f.rsa} onChange={set('rsa')} required={needed}
          placeholder="Short summary: how students did, why they were rejected, what to prepare next time" />
      </label>
      <div className="rsa-doc-field">
        <div className="row between gap-s">
          <span className="field-icon label-text"><Icon name="clip" size={15} /> RSA document</span>
          <div className="seg small-seg" role="group" aria-label="RSA document as">
            <button type="button" className={mode === 'link' ? 'on' : ''} onClick={() => switchMode('link')}>Link</button>
            <button type="button" className={mode === 'file' ? 'on' : ''} onClick={() => switchMode('file')}>Upload file</button>
          </div>
        </div>
        {mode === 'link' ? (
          <input type="url" inputMode="url" value={f.doc} onChange={set('doc')} placeholder="https://docs.google.com/..." aria-label="RSA document link" />
        ) : (
          <>
            <input ref={fileRef} type="file" hidden accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.png,.jpg,.jpeg" onChange={pick} />
            {staged || currentFile ? (
              <div className="rsa-doc-row">
                {staged ? (
                  <span className="rsa-doc-file"><Icon name="file" size={18} /><span className="grow"><b>{staged.name}</b><span className="tiny muted">New file, uploaded when you save</span></span></span>
                ) : (
                  <a className="rsa-doc-file" href={currentFile.url} target="_blank" rel="noreferrer"><Icon name="file" size={18} />
                    <span className="grow"><b>{currentFile.original_name}</b><span className="tiny muted">{currentFile.uploaded_by_name ? `${currentFile.uploaded_by_name}, ` : ''}{new Date(currentFile.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}</span></span></a>
                )}
                <span className="row gap-s">
                  <button type="button" className="btn small ghost" onClick={() => fileRef.current?.click()}><Icon name="upload" size={15} /> Replace</button>
                  <button type="button" className="icon-btn" aria-label="Remove the RSA document" title="Remove" onClick={() => { setStaged(null); setF({ ...f, doc: '' }); }}><Icon name="trash" size={16} /></button>
                </span>
              </div>
            ) : (
              <button type="button" className="btn small ghost self-start" onClick={() => fileRef.current?.click()}><Icon name="upload" size={15} /> Choose file</button>
            )}
            <span className="tiny muted">PDF, Word, Excel, PowerPoint, text or image. The sheet gets a link to the file.</span>
          </>
        )}
      </div>
      <div className="row end">
        <button className="btn primary small" disabled={busy || !changed}>{busy ? 'Saving...' : 'Save to sheet'}</button>
      </div>
    </form>
  );
}

const blankRound = (n) => ({ n, name: '', date: '', time: '', status: 'Yet to Start', appeared: '', cleared: '' });

/** Edit round-wise data: name, date, status, students appeared and cleared. Rejected is worked out. */
export function RoundsEditor({ companyId, rounds, options, onDone, onCancel }) {
  const [rows, setRows] = useState(() =>
    rounds.length
      ? rounds.map((r) => ({ n: r.n, name: r.name, date: r.date, time: r.time || '', status: r.status || 'Yet to Start', appeared: r.estimated || r.appeared == null ? '' : String(r.appeared), cleared: r.cleared == null ? '' : String(r.cleared), estAppeared: r.estimated ? r.appeared : null }))
      : [blankRound(1)]
  );
  const set = (i, k) => (e) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: e.target.value } : r)));
  const free = () => { const used = new Set(rows.map((r) => r.n)); for (let n = 1; n <= options.max; n++) if (!used.has(n)) return n; return null; };
  const add = () => { const n = free(); if (n) setRows([...rows, blankRound(n)].sort((a, b) => a.n - b.n)); };
  const remove = (i) => setRows(rows.filter((_, j) => j !== i));
  const { error, busy, submit } = useSubmit(() => {
    const body = rows.filter((r) => r.name.trim()).map(({ estAppeared, ...r }) => ({ ...r, name: r.name.trim() }));
    return api(`/companies/${companyId}`, { method: 'PATCH', body: { rounds: body } });
  }, onDone);
  const rejectedOf = (r) => {
    const a = r.appeared !== '' ? Number(r.appeared) : r.estAppeared;
    if (a == null || r.cleared === '' || (r.status !== 'Completed' && Number(r.cleared) === 0)) return '-';
    return Number(r.cleared) > a ? '!' : a - Number(r.cleared);
  };
  return (
    <form className="form" onSubmit={submit}>
      {error && <div className="alert error"><Icon name="alert" /> {error}</div>}
      <datalist id="round-names">{options.names.map((n) => <option key={n} value={n} />)}</datalist>
      <div className="table-wrap">
        <table className="table rounds-table">
          <thead>
            <tr><th>#</th><th>Round</th><th>Date</th><th>Time</th><th>Status</th><th className="num">Appeared</th><th className="num">Cleared</th><th className="num">Rejected</th><th /></tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.n}>
                <td data-label="Round no.">R{r.n}</td>
                <td data-label="Round"><input className="w-name" list="round-names" value={r.name} onChange={set(i, 'name')} placeholder="e.g. Technical Round 1" required /></td>
                <td data-label="Date"><input className="w-date" type="date" value={r.date} onChange={set(i, 'date')} /></td>
                <td data-label="Time"><input className="w-time" type="time" value={r.time} onChange={set(i, 'time')} disabled={!r.date} title={r.date ? 'Interview time (optional)' : 'Pick the date first'} /></td>
                <td data-label="Status">
                  <select className="w-status" value={r.status} onChange={set(i, 'status')}>
                    {options.statuses.map((s) => <option key={s}>{s}</option>)}
                  </select>
                </td>
                <td data-label="Appeared" className="num"><input type="number" min="0" inputMode="numeric" value={r.appeared} onChange={set(i, 'appeared')} placeholder={r.estAppeared != null ? `${r.estAppeared}` : ''} title={r.estAppeared != null ? 'Estimated from the previous round. Type the real number.' : ''} /></td>
                <td data-label="Cleared" className="num"><input type="number" min="0" inputMode="numeric" value={r.cleared} onChange={set(i, 'cleared')} /></td>
                <td data-label="Rejected" className="num">{rejectedOf(r) === '!' ? <span className="text-red">check</span> : rejectedOf(r)}</td>
                <td><button type="button" className="icon-btn" onClick={() => remove(i)} aria-label={`Remove round ${r.n}`}><Icon name="trash" size={16} /></button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="row between wrap gap-s">
        <button type="button" className="btn small ghost" onClick={add} disabled={!free()}><Icon name="plus" size={16} /> Add round</button>
        <span className="muted small">A new or changed date / time alerts the ASE right away. Grey numbers are estimates from the previous round. Rejected = appeared - cleared.</span>
      </div>
      <div className="row end gap-s">
        {onCancel && <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button>}
        <button className="btn primary" disabled={busy}>{busy ? 'Saving...' : 'Save rounds'}</button>
      </div>
    </form>
  );
}

const pct = (a, b) => (b ? Math.min(100, Math.round((a / b) * 100)) : 0);

/**
 * How many students have submitted an assignment: typed in by the ASE / Ops, or counted from the responses sheet.
 * `task`: { id, status, meta }. `onSaved(message)` after any change.
 */
export function SubmissionTracker({ task, canEdit, onSaved }) {
  const m = task.meta || {};
  const [edit, setEdit] = useState(false);
  const [f, setF] = useState({ submitted: m.submitted ?? '', expected: m.expected ?? '', sheet: m.sheet || '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const done = m.submitted ?? 0;
  const run = async (fn, msg) => {
    setBusy(true); setErr('');
    try { const r = await fn(); setEdit(false); onSaved?.(r.status === 'approved' && task.status !== 'approved' ? 'Everyone has submitted. The assignment is closed and reminders have stopped.' : r.error ? `Could not read the sheet: ${r.error}` : msg); }
    catch (e) { setErr(e.message); }
    setBusy(false);
  };
  const save = (e) => {
    e.preventDefault();
    const body = { expected: f.expected, sheet: f.sheet };
    if (!m.sheet || !f.sheet || String(f.submitted) !== String(m.submitted ?? '')) body.submitted = f.submitted;
    run(() => api(`/tasks/${task.id}/submissions`, { method: 'PATCH', body }), 'Submission count saved.');
  };
  return (
    <div className="tracker">
      <div className="row between wrap gap-s">
        <span className="tracker-num"><b>{done}</b>{m.expected ? <span className="muted"> / {m.expected} submitted</span> : <span className="muted"> submitted</span>}
          {m.expected > done && <span className="muted"> · {m.expected - done} pending</span>}</span>
        <span className="row gap-s">
          {m.sheet && canEdit && task.status === 'open' && <button type="button" className="btn small ghost" disabled={busy} onClick={() => run(() => api(`/tasks/${task.id}/recount`, { method: 'POST' }), 'Counted again from the responses sheet.')}><Icon name="refresh" size={14} /> Recount</button>}
          {canEdit && !edit && <button type="button" className="btn small ghost" onClick={() => setEdit(true)}><Icon name="review" size={14} /> Update</button>}
        </span>
      </div>
      {m.expected > 0 && <div className="kpi-bar"><span className={done >= m.expected ? 'done' : ''} style={{ width: `${pct(done, m.expected)}%` }} /></div>}
      <div className="muted tiny mt-s">
        {m.sheet ? <>Counted from the <a href={m.sheet} target="_blank" rel="noreferrer noopener">responses sheet</a>{m.counted_at ? `, ${new Date(m.counted_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}` : ''}</>
          : m.source === 'manual' ? 'Entered by hand' : 'No count yet'}
        {m.count_error && <span className="text-red"> · {m.count_error}</span>}
      </div>
      {edit && (
        <form className="form mt-s" onSubmit={save}>
          {err && <div className="alert error"><Icon name="alert" /> {err}</div>}
          <div className="grid2">
            <label>Submitted so far<input type="number" min="0" inputMode="numeric" value={f.submitted} onChange={set('submitted')} disabled={!!f.sheet && f.sheet === m.sheet} title={f.sheet ? 'Counted from the responses sheet' : ''} /></label>
            <label>Students who must submit<input type="number" min="0" inputMode="numeric" value={f.expected} onChange={set('expected')} /></label>
          </div>
          <label>Responses sheet link (optional)<input type="url" value={f.sheet} onChange={set('sheet')} placeholder="https://docs.google.com/spreadsheets/d/..." />
            <span className="muted small">The sheet must be shared with the app (or "anyone with the link"). One row per submission, under a header row.</span>
          </label>
          <div className="row end gap-s">
            <button type="button" className="btn ghost small" onClick={() => setEdit(false)}>Cancel</button>
            <button className="btn primary small" disabled={busy}>{busy ? 'Saving...' : 'Save'}</button>
          </div>
        </form>
      )}
    </div>
  );
}

/**
 * Interview update from the company side (admin / Ops, or the ASE): company, round, date and time.
 * The ASE(s) of the company are alerted as soon as it is saved.
 */
export function InterviewForm({ initial = {}, companies, roundNames, onDone, onCancel }) {
  const [f, setF] = useState({ companyId: initial.companyId || '', n: initial.n || '', name: initial.round || '', date: initial.date || '', time: initial.time || '', status: initial.status || 'Yet to Start' });
  const [rounds, setRounds] = useState([]);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const fixed = !!initial.companyId;
  // the company's existing rounds, to pick from
  useEffect(() => {
    if (!f.companyId) return setRounds([]);
    api(`/companies/${f.companyId}`).then((c) => setRounds(c.rounds || [])).catch(() => setRounds([]));
  }, [f.companyId]);
  const pickRound = (e) => {
    const name = e.target.value;
    const r = rounds.find((x) => x.name.toLowerCase() === name.trim().toLowerCase());
    setF({ ...f, name, n: r ? r.n : '', ...(r && !initial.n ? { date: r.date || f.date, time: r.time || f.time, status: r.status || f.status } : {}) });
  };
  const { error, busy, submit } = useSubmit(() => api(`/companies/${f.companyId}/interviews`, {
    method: 'POST', body: { n: f.n || undefined, name: f.name, date: f.date, time: f.time, status: f.status },
  }), onDone);
  const co = companies.find((c) => String(c.id) === String(f.companyId));
  return (
    <form className="form" onSubmit={submit}>
      {error && <div className="alert error"><Icon name="alert" /> {error}</div>}
      <label>Company *
        <select value={f.companyId} onChange={(e) => setF({ ...f, companyId: e.target.value, n: '', name: '' })} required disabled={fixed}>
          <option value="">Choose the company</option>
          {companies.map((c) => <option key={c.id} value={c.id}>{c.name}{c.owners?.length ? ` (${c.owners.map((o) => o.name).join(', ')})` : ' (no ASE)'}</option>)}
        </select>
        {co && !co.owners?.length && <span className="small text-red">This company has no ASE yet, so nobody will be alerted. Assign one first.</span>}
      </label>
      <label>Round *
        <input list="iv-rounds" value={f.name} onChange={pickRound} required placeholder="e.g. Technical Round 1" />
        <datalist id="iv-rounds">{[...new Set([...rounds.map((r) => r.name), ...roundNames])].map((n) => <option key={n} value={n} />)}</datalist>
        {f.n ? <span className="muted small">Updates round R{f.n} of this company.</span> : f.name && <span className="muted small">Adds a new round to this company.</span>}
      </label>
      <div className="grid3">
        <label>Date *<input type="date" value={f.date} onChange={set('date')} required /></label>
        <label>Time<input type="time" value={f.time} onChange={set('time')} /></label>
        <label>Status
          <select value={f.status} onChange={set('status')}>{['Yet to Start', 'In Progress', 'Completed'].map((x) => <option key={x}>{x}</option>)}</select>
        </label>
      </div>
      <p className="muted small m0">On save, the ASE gets it in the app and as a phone notification, and it is posted to the team's Slack / Google Chat. They are reminded the evening before, on the morning, and before the time.</p>
      <div className="row end gap-s">
        {onCancel && <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button>}
        <button className="btn primary" disabled={busy}><Icon name="send" size={15} /> {busy ? 'Saving...' : 'Save and alert the ASE'}</button>
      </div>
    </form>
  );
}
