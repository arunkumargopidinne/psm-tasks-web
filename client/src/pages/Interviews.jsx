import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { useLoad, Spinner, ErrorBox, Empty, Modal, useFlash } from '../ui.jsx';
import { Icon } from '../icons.jsx';
import { InterviewForm } from '../workflow.jsx';

const ROUND_NAMES = ['Resume Shortlisting', 'Telephonic Round', 'Assessment Round', 'Assignment Round', 'Group Discussion', 'Technical Round 1', 'Technical Round 2', 'Manager Round', 'HR Round'];
const dayLabel = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });
const time12 = (t) => (t ? `${Number(t.slice(0, 2)) % 12 || 12}:${t.slice(3)} ${Number(t.slice(0, 2)) < 12 ? 'AM' : 'PM'}` : '');
const waLink = (text) => `https://wa.me/?text=${encodeURIComponent(text)}`;

/**
 * All interviews (round dates and drive dates). Admins and the Ops team post updates from the company side here;
 * each save alerts the company's ASE right away. ASEs see their own companies.
 */
export default function Interviews() {
  const [range, setRange] = useState(30);
  const iv = useLoad(() => api(`/companies/interviews?days=${range}&back=3`), [range]);
  const companies = useLoad(() => api('/companies?active=1'));
  const [editing, setEditing] = useState(null); // null | {} (new) | interview row
  const [flash, setFlash] = useFlash();
  const d = iv.data;
  const days = d ? [...new Set(d.list.map((x) => x.date))] : [];

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow"><Icon name="calendar" size={13} /> Interviews</div>
          <h1>Interview schedule</h1>
          <p className="muted m0">{d?.canEdit ? 'Post every interview update from the company side here. The company\'s ASE is alerted as soon as you save.' : 'Interviews of your companies. You are alerted the evening before, on the morning and before each interview.'}</p>
        </div>
        <div className="toolbar">
          <div className="seg">
            {[[7, '7 days'], [30, '30 days'], [90, '90 days']].map(([n, l]) => <button key={n} type="button" className={range === n ? 'on' : ''} onClick={() => setRange(n)}>{l}</button>)}
          </div>
          {d?.canEdit && <button className="btn primary" onClick={() => setEditing({})}><Icon name="plus" size={16} /> Interview update</button>}
        </div>
      </div>
      {flash && <div className="alert info"><Icon name="info" /> <span>{flash}</span></div>}
      <ErrorBox error={iv.error} />

      {d && (d.share.today || d.share.tomorrow) && (
        <div className="row gap-s wrap">
          {d.share.today && <a className="btn small ghost" href={waLink(d.share.today)} target="_blank" rel="noreferrer noopener"><Icon name="send" size={15} /> Share today on WhatsApp</a>}
          {d.share.tomorrow && <a className="btn small ghost" href={waLink(d.share.tomorrow)} target="_blank" rel="noreferrer noopener"><Icon name="send" size={15} /> Share tomorrow on WhatsApp</a>}
        </div>
      )}

      {!d ? <Spinner /> : !d.list.length ? (
        <div className="card"><Empty>No interviews in the next {range} days.{d.canEdit ? ' Use "Interview update" when a company shares dates.' : ''}</Empty></div>
      ) : days.map((day) => {
        const items = d.list.filter((x) => x.date === day).sort((a, b) => (a.time || '99').localeCompare(b.time || '99'));
        const past = day < d.today;
        return (
          <div key={day} className="iv-day">
            <h3>
              {dayLabel(day)}
              {day === d.today && <span className="badge indigo plain">Today</span>}
              {day === d.tomorrow && <span className="badge gold plain">Tomorrow</span>}
              <span className="muted">· {items.length} round{items.length === 1 ? '' : 's'}</span>
            </h3>
            <div className="card flush">
              {items.map((x, i) => (
                <div key={`${x.companyId}-${x.n}-${i}`} className={`iv-row ${past ? 'past' : ''}`}>
                  <span className={`iv-time ${x.time ? '' : 'none'}`}>{x.time ? time12(x.time) : 'No time'}</span>
                  <div className="grow">
                    <Link to={`/companies/${x.companyId}`}><b>{x.company}</b></Link>
                    <div className="muted small">{x.round}{x.ase ? ` · ASE ${x.ase}` : ' · no ASE'}{x.conductedBy ? ` · by ${x.conductedBy}` : ''}</div>
                  </div>
                  {x.status && <span className={`badge plain ${/progress/i.test(x.status) ? 'amber' : 'gray'}`}>{x.status}</span>}
                  {d.canEdit && x.n > 0 && <button className="btn small ghost" onClick={() => setEditing(x)}><Icon name="review" size={14} /> Change</button>}
                </div>
              ))}
            </div>
          </div>
        );
      })}

      {editing && (
        <Modal title={editing.companyId ? `Interview: ${editing.company}` : 'Interview update'} onClose={() => setEditing(null)}>
          <InterviewForm
            initial={editing}
            companies={companies.data || []}
            roundNames={ROUND_NAMES}
            onCancel={() => setEditing(null)}
            onDone={(r) => {
              setEditing(null);
              setFlash(r.announced ? `Saved. ${r.owners ? 'The ASE has been alerted' : 'No ASE is assigned, so nobody was alerted'}.` : 'Saved. (Nothing changed for the ASE, so no new alert.)');
              iv.reload();
            }}
          />
        </Modal>
      )}
    </div>
  );
}
