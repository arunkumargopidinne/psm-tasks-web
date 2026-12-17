import { useEffect, useState } from 'react';
import { api, fmtDateTime } from '../api.js';
import { useLoad, Spinner, ErrorBox, useFlash, IntervalSelect, SheetQueueNote } from '../ui.jsx';
import { Icon } from '../icons.jsx';
import { SOUNDS, previewSound } from '../alarm.js';

const Head = ({ icon, title, children }) => (
  <div className="card-head"><h3><Icon name={icon} /> {title}</h3>{children}</div>
);

/** Small action button that shows its own result next to it. */
function ActionButton({ label, icon, run }) {
  const [state, setState] = useState(null);
  const go = async () => {
    setState({ busy: true });
    try { setState({ ok: true, msg: await run() }); } catch (e) { setState({ ok: false, msg: e.message }); }
  };
  return (
    <span className="row gap-s wrap">
      <button type="button" className="btn small ghost" onClick={go} disabled={state?.busy}><Icon name={icon} size={15} /> {state?.busy ? 'Working...' : label}</button>
      {state?.msg && <span className={`small ${state.ok ? 'text-green' : 'text-red'}`}>{state.msg}</span>}
    </span>
  );
}

function Templates({ setFlash }) {
  const list = useLoad(() => api('/templates'));
  const [draft, setDraft] = useState({ title: '', description: '', reminder_interval_hours: 5, due_in_days: '' });
  const update = async (t, body) => { await api(`/templates/${t.id}`, { method: 'PATCH', body }); list.reload(); };
  const add = async (e) => {
    e.preventDefault();
    try {
      await api('/templates', { method: 'POST', body: draft });
      setDraft({ title: '', description: '', reminder_interval_hours: 5, due_in_days: '' });
      list.reload();
      setFlash('Template added');
    } catch (err) { setFlash(err.message); }
  };
  return (
    <div className="card">
      <Head icon="layers" title="Auto-created tasks" />
      <p className="muted small">When a new active company appears in the sheet, these tasks are created and assigned to its owner (ASE).</p>
      {!list.data ? <Spinner /> : (
        <ul className="plain templates">
          {list.data.map((t) => (
            <li key={t.id} className={t.enabled ? '' : 'dim'}>
              <label className="check grow"><input type="checkbox" checked={!!t.enabled} onChange={(e) => update(t, { enabled: e.target.checked })} /> <span><b>{t.title}</b><span className="muted small block">{t.description}</span></span></label>
              <div className="row gap-s">
                <IntervalSelect value={t.reminder_interval_hours} onChange={(v) => update(t, { reminder_interval_hours: v })} />
                <input className="compact w-num" type="number" min="0" title="Due in days" value={t.due_in_days ?? ''} placeholder="due d" onChange={(e) => update(t, { due_in_days: e.target.value })} />
                <button className="icon-btn" title="Delete" aria-label="Delete template" onClick={async () => { if (confirm(`Delete template "${t.title}"?`)) { await api(`/templates/${t.id}`, { method: 'DELETE' }); list.reload(); } }}><Icon name="trash" size={16} /></button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <form className="form mt" onSubmit={add}>
        <div className="grid2">
          <input placeholder="New template title" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} required />
          <input placeholder="Description" value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
        </div>
        <div className="row gap-s wrap">
          <IntervalSelect value={draft.reminder_interval_hours} onChange={(v) => setDraft({ ...draft, reminder_interval_hours: v })} />
          <input className="compact w-num" type="number" min="0" placeholder="Due in days" value={draft.due_in_days} onChange={(e) => setDraft({ ...draft, due_in_days: e.target.value })} />
          <button className="btn primary small">Add template</button>
        </div>
      </form>
    </div>
  );
}

export default function Settings() {
  const s = useLoad(() => api('/settings'));
  const [f, setF] = useState(null);
  const [flash, setFlash] = useFlash();
  useEffect(() => { if (s.data) setF(s.data); }, [s.data]);
  if (s.error) return <div className="page"><ErrorBox error={s.error} /></div>;
  if (!f) return <Spinner />;
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? (e.target.checked ? '1' : '0') : e.target.value });

  const save = async (e) => {
    e.preventDefault();
    const { resolved_tabs, email_enabled, service_account, sheet, calendar_status, history, service_account_email, question_bank, ai, ...body } = f;
    try { await api('/settings', { method: 'PUT', body }); setFlash('Settings saved'); s.reload(); } catch (err) { setFlash(err.message); }
  };
  const runNow = async () => {
    const r = await api('/reminders/run', { method: 'POST' });
    setFlash(`Sent reminders for ${r.due} due task(s) to ${r.people} people`);
  };

  return (
    <div className="page narrow">
      <div className="page-head">
        <div>
          <div className="eyebrow"><Icon name="settings" size={13} /> Admin</div>
          <h1>Settings</h1>
        </div>
      </div>
      {flash && <div className="alert info"><Icon name="info" /> <span>{flash}</span></div>}
      <form className="form" onSubmit={save}>
        <div className="card form">
          <Head icon="sheet" title="Google Sheet" />
          <label>Spreadsheet ID<input value={f.spreadsheet_id} onChange={set('spreadsheet_id')} placeholder="from docs.google.com/spreadsheets/d/<ID>/edit" /></label>
          <label>Tabs to read
            <input value={f.sheet_tabs} onChange={set('sheet_tabs')} />
            <span className="muted small">Comma separated. Use <code>{'{month}'}</code> for the current month tab and <code>{'{prevMonth}'}</code> for last month. Currently reads: <b>{f.resolved_tabs?.join(', ')}</b></span>
          </label>
          <div className="grid3">
            <label>Company column<input value={f.col_company} onChange={set('col_company')} /></label>
            <label>Owner column<input value={f.col_owner} onChange={set('col_owner')} /></label>
            <label>Status column<input value={f.col_status} onChange={set('col_status')} /></label>
          </div>
          <div className="grid2">
            <label>Requirement date column<input value={f.col_req_date} onChange={set('col_req_date')} /><span className="muted small">Decides the month (tab, filter, KPIs).</span></label>
            <label>Training status column<input value={f.col_training} onChange={set('col_training')} /><span className="muted small">Updated when a session is scheduled / done.</span></label>
            <label>Assessment column<input value={f.col_assessment} onChange={set('col_assessment')} /></label>
          </div>
          <div className="grid3">
            <label>Reference document column<input value={f.col_ref_doc} onChange={set('col_ref_doc')} /></label>
            <label>Drill-downs column<input value={f.col_drilldown} onChange={set('col_drilldown')} /></label>
            <label>RSA (PSM remarks) column<input value={f.col_rsa} onChange={set('col_rsa')} /></label>
          </div>
          <span className="muted small">A column that is missing in a tab is added at the end of that tab when the app writes to it.</span>
          <label>Statuses that mean "closed"<input value={f.closed_statuses} onChange={set('closed_statuses')} /><span className="muted small">No new tasks or reminders for these companies.</span></label>
          <label>Sync every (minutes)<input type="number" min="1" value={f.sync_interval_minutes} onChange={set('sync_interval_minutes')} /></label>
          <p className="muted small">
            Access: {f.service_account
              ? 'Google service account: the app reads the sheet and writes changes back (share the sheet with it as Editor).'
              : 'Public link, read-only. Changes made in the app are kept here but not written to the sheet until a service account is set up.'}
          </p>
          <SheetQueueNote sheet={f.sheet} />
        </div>

        <div className="card form">
          <Head icon="volume" title="Notification sound" />
          <p className="muted small m0">Plays in the app when a reminder, interview alert or repeat-company alert arrives. Phones use their own sound for push notifications.</p>
          <div className="sound-grid" role="radiogroup" aria-label="Notification sound">
            {Object.entries(SOUNDS).map(([key, snd]) => (
              <div key={key} role="radio" aria-checked={f.notify_sound === key} tabIndex={0} className={`sound ${f.notify_sound === key ? 'on' : ''}`}
                onClick={() => { setF({ ...f, notify_sound: key }); previewSound(key); }}
                onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setF({ ...f, notify_sound: key }))}>
                <span className="row gap-s">{f.notify_sound === key && <Icon name="checkCircle" size={16} className="text-gold" />}{snd.label}</span>
                {key !== 'none' && <button type="button" className="icon-btn" aria-label={`Play ${snd.label}`} onClick={(e) => { e.stopPropagation(); previewSound(key); }}><Icon name="play" size={16} /></button>}
              </div>
            ))}
          </div>
          <label className="check"><input type="checkbox" checked={f.notify_repeat === '1'} onChange={set('notify_repeat')} /> Repeat every 8 seconds until the popup is closed (off: play once)</label>
        </div>

        <div className="card form">
          <Head icon="calendar" title="Interview alerts" />
          <p className="muted small m0">When admin / Ops (or the ASE) set or move an interview, the company's ASE is told at once: in the app, as a phone notification, by email with a calendar invite, and on Slack / Google Chat. Then everyone gets their list the evening before and on the morning, and a reminder before each timed interview. Admins and Ops get the full list.</p>
          <div className="grid3">
            <label>Evening list (for tomorrow)<input type="time" value={f.interview_eve_time} onChange={set('interview_eve_time')} /></label>
            <label>Morning list (for today)<input type="time" value={f.interview_day_time} onChange={set('interview_day_time')} /></label>
            <label>Reminder before (minutes)<input type="number" min="0" max="600" step="15" value={f.interview_before_minutes} onChange={set('interview_before_minutes')} /><span className="muted small">0 = off</span></label>
          </div>
          <div className={`alert ${f.email_enabled ? 'success' : 'warn'} small`}>
            <Icon name="mail" />
            <span>{f.email_enabled
              ? 'Email is on: ASEs get interview emails with a calendar invite ("Add to calendar" in Gmail).'
              : <>Email is off, so the calendar-invite emails are not sent yet. Recommended: create a Gmail app password for a team mailbox and set <code>SMTP_HOST=smtp.gmail.com</code>, <code>SMTP_USER</code>, <code>SMTP_PASS</code> in <code>.env</code>, then restart.</>}</span>
          </div>
          <div className="divider" />
          <div className="label"><span className="field-icon"><Icon name="message" size={15} /> Team channels</span></div>
          <label>Slack incoming webhook URL<input type="url" value={f.slack_webhook} onChange={set('slack_webhook')} placeholder="https://hooks.slack.com/services/..." />
            <span className="muted small">Slack: Apps, Incoming Webhooks, Add to channel, copy the URL.</span>
          </label>
          <label>Google Chat webhook URL<input type="url" value={f.gchat_webhook} onChange={set('gchat_webhook')} placeholder="https://chat.googleapis.com/v1/spaces/..." />
            <span className="muted small">Google Chat: open the space, Apps and integrations, Webhooks, Add webhook, copy the URL.</span>
          </label>
          <ActionButton label="Send a test message" icon="send" run={async () => {
            const r = await api('/companies/interviews/test-channels', { method: 'POST' });
            return Object.entries(r).map(([k, v]) => `${k === 'googleChat' ? 'Google Chat' : 'Slack'}: ${v}`).join(', ');
          }} />
          <span className="muted small">Save settings first, then test.</span>
          <div className="divider" />
          <div className="label"><span className="field-icon"><Icon name="calendar" size={15} /> Google Calendar</span></div>
          <label>Calendar ID<input value={f.calendar_id} onChange={set('calendar_id')} placeholder="xxxxxxxx@group.calendar.google.com" />
            <span className="muted small">
              Create a calendar (e.g. "PSM Interviews") in Google Calendar, open its settings, and under "Share with specific people" add
              {f.service_account_email ? <> <code>{f.service_account_email}</code></> : ' the service account'} with "Make changes to events".
              Copy the Calendar ID from "Integrate calendar". Then share the calendar with the ASE team so it shows in their phones.
              Every interview becomes an event (1 hour from its time, or all-day without a time), updated when it changes.
            </span>
          </label>
          <ActionButton label="Sync calendar now" icon="refresh" run={async () => { const r = await api('/companies/interviews/calendar-sync', { method: 'POST' }); return `${r.events} interview event(s), ${r.changed} changed`; }} />
          {f.calendar_status && (
            <span className={`small ${f.calendar_status.ok ? 'muted' : 'text-red'}`}>
              Last calendar sync {fmtDateTime(f.calendar_status.at)}: {f.calendar_status.ok ? `${f.calendar_status.events} event(s)` : f.calendar_status.error}
            </span>
          )}
          <div className="divider" />
          <div className="label"><span className="field-icon"><Icon name="phone" size={15} /> WhatsApp</span></div>
          <span className="muted small">The Interviews page has "Share today / tomorrow on WhatsApp" buttons that open WhatsApp with the list ready for the team group. Fully automatic WhatsApp messages need a WhatsApp Business API account (Meta); tell us if you get one.</span>
        </div>

        <div className="card form">
          <Head icon="message" title="Day updates and KPIs" />
          <p className="muted small m0">ASEs add a short update for each running company every day (Started, In progress, Process done); it is also written to the tracker tab below. Admins see all updates on the Day updates page.</p>
          <div className="grid2">
            <label>Day updates tab<input value={f.day_update_tab || ''} onChange={set('day_update_tab')} /><span className="muted small">Columns: Date, Company, Round, Update.</span></label>
            <label>Reminder hours (24h)<input value={f.day_update_hours || ''} onChange={set('day_update_hours')} placeholder="16,17,18" /><span className="muted small">At each hour, ASEs with running companies missing today's update are reminded.</span></label>
          </div>
          <div className="grid2">
            <label>Confirmation date column<input value={f.col_confirm_date || ''} onChange={set('col_confirm_date')} /><span className="muted small">Asked when a company is marked Hired & Closed or Rejected & Closed.</span></label>
            <label>Profiles shared column<input value={f.col_profiles || ''} onChange={set('col_profiles')} /><span className="muted small">Used for KPI 4 (profiles to hired).</span></label>
          </div>
        </div>

        <div className="card form">
          <Head icon="history" title="Drill-down history" />
          <p className="muted small m0">Companies that came before (drill-downs, questions asked, reference documents, RSA) are matched with new companies by name. The ASE gets a "Repeat company / Already hired from us" alert and sees the questions on the company page, with a download.</p>
          <label>Sources
            <input value={f.history_sources} onChange={set('history_sources')} />
            <span className="muted small">Comma separated: tab names in the main sheet, or links to other Google Sheets. A linked sheet must be shared with {f.service_account_email ? <code>{f.service_account_email}</code> : 'the service account'} as Viewer (every tab is read), or set to "anyone with the link". Read every hour.</span>
          </label>
          <div className="row gap-s wrap">
            <ActionButton label="Read history now" icon="refresh" run={async () => { const r = await api('/history/sync', { method: 'POST' }); s.reload(); return `${r.companies} company records`; }} />
            {f.history && <span className="muted small">{f.history.companies} records, {f.history.questions} with questions{f.history.at ? `, read ${fmtDateTime(f.history.at)}` : ''}</span>}
          </div>
          {f.history?.status?.length > 0 && (
            <ul className="plain small">
              {f.history.status.map((x) => (
                <li key={x.source} className="row gap-s start" style={{ padding: '4px 0' }}>
                  <Icon name={x.ok ? 'checkCircle' : 'alert'} size={15} className={x.ok ? 'text-green' : 'text-red'} />
                  <span className="grow"><b>{/^https?:/.test(x.source) ? 'Linked sheet' : x.source}</b>{/^https?:/.test(x.source) && <span className="muted"> ({x.source.slice(0, 60)}...)</span>}: {x.ok ? `${x.companies} companies from ${x.tabs} tab${x.tabs === 1 ? '' : 's'}, ${x.questions} with questions` : <span className="text-red">{x.error}</span>}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="card form">
          <Head icon="training" title="IRP students" />
          <label>IRP sheet link
            <input value={f.irp_sheet || ''} onChange={set('irp_sheet')} placeholder="https://docs.google.com/spreadsheets/d/..." />
            <span className="muted small">Open the tab with the combined student list and copy its link. It needs the columns "ID - Student Name" and "Mentors Assigned"; mock interview levels are read too. Read every hour, never written to.</span>
          </label>
        </div>

        <div className="card form">
          <Head icon="layers" title="Question bank and reference documents" />
          <p className="muted small m0">Every question companies asked before (one row per question). Companies are matched by name: the company page shows those questions, a Word download, and "Generate reference document", which writes a Notion page with one section per technology.</p>
          <label>Question sheet link
            <input value={f.questions_sheet || ''} onChange={set('questions_sheet')} placeholder="https://docs.google.com/spreadsheets/d/..." />
            <span className="muted small">Needs columns "Company Name" and "Question" (and ideally "Primary Skill", "Topic", "Round Category", "Interview Round Date"). Share it with {f.service_account_email ? <code>{f.service_account_email}</code> : 'the service account'} as Viewer. Read once a day. Candidate details in the sheet are never read.</span>
          </label>
          <div className="row gap-s wrap">
            <ActionButton label="Read questions now" icon="refresh" run={async () => { const r = await api('/question-bank/sync', { method: 'POST' }); s.reload(); if (!r.ok) throw new Error(r.error); return `${r.questions} questions from ${r.companies} companies`; }} />
            {f.question_bank && (
              <span className={`small ${f.question_bank.ok === false ? 'text-red' : 'muted'}`}>
                {f.question_bank.ok === false ? `Last read failed: ${f.question_bank.error}` : `${f.question_bank.stored} questions stored${f.question_bank.companies ? ` from ${f.question_bank.companies} companies` : ''}`}{f.question_bank.at ? `, ${fmtDateTime(f.question_bank.at)}` : ''}
              </span>
            )}
          </div>
          <span className="muted small">Save settings after changing the link, then press "Read questions now".</span>
          {f.ai && (
            <>
              <div className="divider" />
              <div className="label"><span className="field-icon"><Icon name="settings" size={15} /> AI and Notion (set in the server's .env)</span></div>
              <ul className="plain small">
                {f.ai.order.length ? f.ai.order.map((p, i) => (
                  <li key={i} className="row gap-s" style={{ padding: '3px 0' }}>
                    <Icon name={p.rejected ? 'alert' : 'checkCircle'} size={15} className={p.rejected ? 'text-red' : 'text-green'} />
                    <span>{i + 1}. {p.name} key {f.ai.order.slice(0, i).filter((x) => x.name === p.name).length + 1}{p.rejected ? ' (rejected: replace it in .env)' : ''} <span className="muted">· {f.ai.models[p.name.toLowerCase()]}</span></span>
                  </li>
                )) : <li className="text-red">No AI key set.</li>}
                <li className="row gap-s" style={{ padding: '3px 0' }}><Icon name={f.ai.notion ? 'checkCircle' : 'alert'} size={15} className={f.ai.notion ? 'text-green' : 'text-red'} /> Notion {f.ai.notion ? 'connected' : 'not set up (NOTION_TOKEN, NOTION_DATABASE_ID)'}</li>
              </ul>
              <span className="muted small">Providers are tried in this order; a rejected or busy one is skipped. A key shows as rejected after its first failed use.</span>
            </>
          )}
        </div>

        <div className="card form">
          <Head icon="bell" title="Reminders" />
          <div className="grid2">
            <label>Default interval (hours)<input type="number" min="0.25" step="0.25" value={f.default_reminder_hours} onChange={set('default_reminder_hours')} /></label>
            <label>Interval choices (hours)<input value={f.reminder_options} onChange={set('reminder_options')} /></label>
          </div>
          <div className="grid3">
            <label>Quiet hours from<input type="number" min="0" max="23" value={f.quiet_start} onChange={set('quiet_start')} /></label>
            <label>until<input type="number" min="0" max="23" value={f.quiet_end} onChange={set('quiet_end')} /></label>
            <label>Timezone<input value={f.timezone} onChange={set('timezone')} /></label>
          </div>
          <span className="muted small">No reminders are sent during quiet hours; they are delivered together when quiet hours end.</span>
          <label className="check"><input type="checkbox" checked={f.remind_reviewers === '1'} onChange={set('remind_reviewers')} /> Also remind admins / Ops about tasks waiting for review</label>
          <label className="check"><input type="checkbox" checked={f.auto_tasks === '1'} onChange={set('auto_tasks')} /> Auto-create tasks for new companies in the sheet</label>
          <label className="check"><input type="checkbox" checked={f.close_tasks_on_company_close === '1'} onChange={set('close_tasks_on_company_close')} /> Cancel pending tasks when a company is closed in the sheet</label>
          <p className="muted small">Email notifications: {f.email_enabled ? 'enabled (SMTP configured)' : 'off. Set SMTP_* in .env to enable.'}</p>
          <button type="button" className="btn small ghost" onClick={runNow}><Icon name="send" size={15} /> Send due reminders now</button>
        </div>
        <div className="save-bar"><button className="btn primary block"><Icon name="check" size={16} /> Save settings</button></div>
      </form>
      <Templates setFlash={setFlash} />
    </div>
  );
}
