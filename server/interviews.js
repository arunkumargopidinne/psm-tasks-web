// Interview alerts. An interview is a round date (optionally with a time) or a drive date on a company.
//  - When admin / Ops / the ASE sets or moves one: the company's ASE(s) are told right away (app, push, email with a
//    calendar invite) and it is posted to the team's Slack / Google Chat channel.
//  - The evening before ("interviews tomorrow") and the morning of ("interviews today"): one digest per ASE for their
//    companies, the full list for admins and the Ops team, and the channels.
//  - Before a timed interview (default 60 min): a reminder to its ASE(s).
//  - Every interview is kept in a shared Google Calendar when one is set up.
import crypto from 'node:crypto';
import { all, get, run, getSettings, setSetting, nowIso } from './db.js';
import { notify } from './notify.js';
import { staffIds } from './taskService.js';
import { calendarApi, hasServiceAccount } from './google.js';
import { interviewsBetween, isoDay, time12 } from './pipeline.js';

const appUrl = () => (process.env.APP_URL || '').replace(/\/$/, '');
const nice = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
const whenOf = (x) => `${nice(x.date)}${x.time ? `, ${time12(x.time)}` : ''}`;
const lineOf = (x, withAse = true) =>
  `${x.company}: ${x.round}${x.time ? ` at ${time12(x.time)}` : ''}${x.conductedBy ? ` (${x.conductedBy})` : ''}${withAse && x.ase ? ` · ASE ${x.ase}` : ''}`;
const ownersOf = (companyId) => all('SELECT user_id FROM company_owners WHERE company_id = ?', companyId).map((r) => r.user_id);
const alreadySent = (key) => !!get('SELECT 1 FROM interview_alerts WHERE key = ?', key);
const markSent = (key) => run('INSERT OR IGNORE INTO interview_alerts(key, sent_at) VALUES (?, ?)', key, nowIso());

/** Post plain text to the team channels that are set up. Returns per-channel results. */
export async function postToChannels(text) {
  const s = getSettings();
  const out = {};
  const post = async (name, url, body) => {
    if (!url) return;
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      out[name] = r.ok ? 'sent' : `HTTP ${r.status}`;
    } catch (e) { out[name] = e.message; }
  };
  await post('slack', s.slack_webhook, { text });
  await post('googleChat', s.gchat_webhook, { text });
  return out;
}

/** Digest text for a day, as sent to the channels (also used for the WhatsApp share button). */
export function digestText(day, list) {
  const companies = new Set(list.map((x) => x.companyId)).size;
  const head = `${day === isoDay(0) ? 'Interviews today' : day === isoDay(1) ? 'Interviews tomorrow' : 'Interviews'}, ${nice(day)}: ${list.length} round${list.length === 1 ? '' : 's'}, ${companies} compan${companies === 1 ? 'y' : 'ies'}`;
  const sorted = [...list].sort((a, b) => (a.time || '99').localeCompare(b.time || '99'));
  return [head, ...sorted.map((x) => `- ${lineOf(x)}`), appUrl() ? `\n${appUrl()}` : ''].join('\n').trim();
}

// ---------- calendar invite (.ics) attached to the email ----------
/** Offset of `tz` from UTC at that moment, in ms. */
function tzOffset(utcMs, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(new Date(utcMs)).map((x) => [x.type, x.value]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second) - utcMs;
}
/** Local date + time in `tz` → UTC ms. */
export function zonedToUtc(date, time, tz) {
  const guess = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)), Number(time.slice(0, 2)), Number(time.slice(3, 5)));
  return guess - tzOffset(guess, tz);
}
const icsStamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const icsText = (s) => String(s).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/[,;]/g, (c) => `\\${c}`);

/** One VEVENT; same UID for the same company round, so a moved interview updates the event already in the calendar. */
export function interviewIcs(x, tz = getSettings().timezone) {
  const day = x.date.replace(/-/g, '');
  const next = new Date(Date.parse(`${x.date}T00:00:00Z`) + 864e5).toISOString().slice(0, 10).replace(/-/g, '');
  const start = x.time ? zonedToUtc(x.date, x.time, tz) : null;
  const link = appUrl() ? `${appUrl()}/companies/${x.companyId}` : '';
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//PSM Tasks//Interviews//EN', 'METHOD:PUBLISH', 'BEGIN:VEVENT',
    `UID:psm-${x.companyId}-${x.n}@psm-tasks`,
    `DTSTAMP:${icsStamp(Date.now())}`,
    `SEQUENCE:${Math.floor(Date.now() / 1000)}`,
    ...(start ? [`DTSTART:${icsStamp(start)}`, `DTEND:${icsStamp(start + 3600_000)}`] : [`DTSTART;VALUE=DATE:${day}`, `DTEND;VALUE=DATE:${next}`]),
    `SUMMARY:${icsText(`Interview: ${x.company}, ${x.round}`)}`,
    `DESCRIPTION:${icsText([x.ase && `ASE: ${x.ase}`, x.conductedBy && `Conducted by: ${x.conductedBy}`, link].filter(Boolean).join('\n'))}`,
    ...(link ? [`URL:${link}`] : []),
    ...(start ? ['BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Interview in 1 hour', 'TRIGGER:-PT60M', 'END:VALARM'] : []),
    'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n');
}

// ---------- right away: an interview was set or moved ----------
/**
 * `changed`: [{ n, name, date, time, moved }] from saveRounds. Interviews from today on are announced to the company's
 * ASE(s) (and to admins / Ops when an ASE made the change), with a calendar invite, and posted to the channels.
 */
export async function announceInterviews(companyId, changed, byUserId = null) {
  const today = isoDay(0);
  const c = get(`SELECT c.id, c.name, (SELECT group_concat(u.name, ', ') FROM company_owners o JOIN users u ON u.id = o.user_id WHERE o.company_id = c.id) AS ase
                 FROM companies c WHERE c.id = ?`, companyId);
  if (!c) return [];
  const by = byUserId ? get('SELECT id, name, role FROM users WHERE id = ?', byUserId) : null;
  const owners = ownersOf(companyId);
  const to = [...owners, ...(by?.role === 'employee' ? staffIds() : [])].filter((u) => u !== byUserId);
  const sent = [];
  for (const r of changed.filter((x) => x.date >= today)) {
    const key = `set-${companyId}-${r.n}-${r.date}-${r.time || ''}`;
    if (alreadySent(key)) continue;
    markSent(key);
    const x = { companyId, company: c.name, n: r.n, round: r.name, date: r.date, time: r.time || '', ase: c.ase || '' };
    const soon = r.date === today ? ' (today)' : r.date === isoDay(1) ? ' (tomorrow)' : '';
    const title = `${r.moved ? 'Interview moved' : 'Interview scheduled'}${soon}: ${c.name}`;
    const body = `${r.name}, ${whenOf(x)}${by ? `\nUpdated by ${by.name}` : ''}${!owners.length ? '\nNo ASE is assigned to this company yet.' : ''}`;
    await notify(to, { type: 'interview', title, body, url: `/companies/${companyId}`, ics: interviewIcs(x) });
    await postToChannels(`${title}\n${r.name}, ${whenOf(x)}${c.ase ? ` · ASE ${c.ase}` : ''}`);
    sent.push(key);
  }
  return sent;
}

// ---------- digests: evening before and morning of ----------
/** Send one digest (which = 'tomorrow' | 'today'). Every ASE gets their own companies, admins and Ops get all. */
export async function sendDigest(which, { extraNote = '' } = {}) {
  const day = isoDay(which === 'tomorrow' ? 1 : 0);
  const list = interviewsBetween(day, day);
  if (!list.length) return { day, interviews: 0 };
  const title = (n) => `${which === 'tomorrow' ? 'Interviews tomorrow' : 'Interviews today'}: ${n} compan${n === 1 ? 'y' : 'ies'}`;
  const companies = (l) => new Set(l.map((x) => x.companyId)).size;
  const byOwner = new Map();
  for (const x of list) x.ownerIds.forEach((u) => byOwner.set(u, [...(byOwner.get(u) || []), x]));
  for (const [uid, l] of byOwner) {
    await notify([uid], { type: 'interview', title: title(companies(l)), body: `${extraNote}${l.map((x) => lineOf(x, false)).join('\n')}`, url: '/interviews' });
  }
  const team = staffIds().filter((u) => !byOwner.has(u));
  await notify(team, { type: 'interview', title: title(companies(list)), body: `${extraNote}${list.map((x) => lineOf(x)).join('\n')}`, url: '/interviews' });
  const channels = await postToChannels(`${extraNote}${digestText(day, list)}`);
  return { day, interviews: list.length, channels };
}

const hhmm = (tz) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz }).format(new Date());
const minutesOf = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** Before each timed interview today: remind its ASE(s) once. */
export async function sendStartingSoon() {
  const s = getSettings();
  const before = Number(s.interview_before_minutes);
  if (!(before > 0)) return 0;
  const today = isoDay(0), now = minutesOf(hhmm(s.timezone));
  let n = 0;
  for (const x of interviewsBetween(today, today).filter((i) => i.time)) {
    const start = minutesOf(x.time);
    if (now < start - before || now >= start) continue;
    const key = `soon-${x.companyId}-${x.n}-${x.date}-${x.time}`;
    if (alreadySent(key)) continue;
    markSent(key);
    const mins = start - now;
    await notify(x.ownerIds.length ? x.ownerIds : staffIds(), {
      type: 'interview',
      title: `Interview in ${mins >= 60 ? `${Math.round(mins / 60)} hour${mins >= 90 ? 's' : ''}` : `${mins} min`}: ${x.company}`,
      body: `${x.round} at ${time12(x.time)}${x.conductedBy ? ` (${x.conductedBy})` : ''}. Make sure the students are ready.`,
      url: `/companies/${x.companyId}`,
    });
    n++;
  }
  return n;
}

/** Called every minute by the scheduler. */
export async function runInterviewAlerts() {
  const s = getSettings();
  const today = isoDay(0), now = hhmm(s.timezone);
  for (const [which, key, at] of [['today', '_interview_day_sent', s.interview_day_time], ['tomorrow', '_interview_eve_sent', s.interview_eve_time]]) {
    if (!/^\d{2}:\d{2}$/.test(at || '') || now < at || s[key] === today) continue;
    setSetting(key, today);
    await sendDigest(which).catch((e) => console.warn('[interviews]', e.message));
  }
  await sendStartingSoon().catch((e) => console.warn('[interviews]', e.message));
  await syncCalendar().catch(() => {});
}

// ---------- Google Calendar ----------
// One event per company round (all-day, or 1 hour from the interview time). The calendar must be shared with the
// service-account email ("Make changes to events") and the Google Calendar API enabled in the same Google Cloud project.
const eventId = (key) => `psm${crypto.createHash('sha1').update(key).digest('hex').slice(0, 26)}`;
const nextDay = (iso) => new Date(Date.parse(`${iso}T00:00:00Z`) + 864e5).toISOString().slice(0, 10);

let calRunning = false;
export async function syncCalendar() {
  const s = getSettings();
  if (!s.calendar_id || !hasServiceAccount() || calRunning) return null;
  calRunning = true;
  try {
    const today = isoDay(0);
    const want = new Map(interviewsBetween(today, isoDay(120)).map((x) => [`${x.companyId}-${x.n}`, x]));
    const have = new Map(all('SELECT * FROM calendar_events').map((r) => [r.key, r]));
    let changed = 0;
    for (const [key, x] of want) {
      const start = x.time ? new Date(zonedToUtc(x.date, x.time, s.timezone)) : null;
      const body = {
        summary: `Interview: ${x.company}, ${x.round}`,
        description: [x.ase && `ASE: ${x.ase}`, x.conductedBy && `Conducted by: ${x.conductedBy}`, appUrl() && `${appUrl()}/companies/${x.companyId}`].filter(Boolean).join('\n'),
        ...(start
          ? { start: { dateTime: start.toISOString(), timeZone: s.timezone }, end: { dateTime: new Date(start.getTime() + 3600_000).toISOString(), timeZone: s.timezone } }
          : { start: { date: x.date }, end: { date: nextDay(x.date) } }),
        status: 'confirmed', transparency: start ? 'opaque' : 'transparent',
      };
      const hash = crypto.createHash('sha1').update(JSON.stringify(body)).digest('hex');
      if (have.get(key)?.hash === hash) continue;
      const id = eventId(key);
      try {
        await calendarApi(s.calendar_id, `/events/${id}`, { method: 'PUT', data: body });
      } catch (e) {
        if (e.status !== 404) throw e;
        await calendarApi(s.calendar_id, '/events', { method: 'POST', data: { ...body, id } });
      }
      run('INSERT INTO calendar_events(key, event_id, date, hash) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET event_id = excluded.event_id, date = excluded.date, hash = excluded.hash', key, id, x.date, hash);
      changed++;
    }
    for (const [key, r] of have) {
      if (want.has(key)) continue;
      if (r.date >= today) await calendarApi(s.calendar_id, `/events/${r.event_id}`, { method: 'DELETE' }).catch((e) => { if (![404, 410].includes(e.status)) throw e; });
      run('DELETE FROM calendar_events WHERE key = ?', key);
      changed++;
    }
    setSetting('_calendar_status', JSON.stringify({ ok: true, events: want.size, at: nowIso() }));
    return { events: want.size, changed };
  } catch (e) {
    setSetting('_calendar_status', JSON.stringify({ ok: false, error: e.message, at: nowIso() }));
    throw e;
  } finally {
    calRunning = false;
  }
}
