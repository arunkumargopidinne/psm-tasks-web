import { Router } from 'express';
import multer from 'multer';
import { all, get, run, tx, nowIso, getSettings, setSetting } from '../db.js';
import { requireRole } from '../auth.js';
import { isStaff, VISIBLE_SQL, visibleParams, companyOwnerIds, reviewersOf } from '../taskService.js';
import { notify } from '../notify.js';
import { fetchTab, parseCsv, resolveOwners } from '../sheets.js';
import { later } from '../cloud.js';
import { queueAppend, queueStatus, writeCompanyNow, sheetTabTitles } from '../sheetWriter.js';
import * as P from '../pipeline.js';
import { announceInterviews, syncCalendar, digestText, postToChannels } from '../interviews.js';
import { isSheetLink, recount } from '../assignments.js';
import { addDayUpdate, flushDayUpdates, roundChangesText, listDayUpdates } from '../dayUpdates.js';
import { kpiReport } from '../kpis.js';
import { questionsDoc } from '../questionsDoc.js';
import { bankQuestions } from '../questionBank.js';
import { startRefDoc, latestJob, jobOf, announceRefDoc, techName, isTech } from '../refdoc.js';
import { upload, savedFiles } from './tasks.js';

const r = Router();
const fileUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } });
const norm = (s) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
const num = (v) => Number(String(v ?? '').match(/\d+(\.\d+)?/)?.[0] || 0);
const NUMBER_COLS = {
  openings: 'No of Openings', applied: 'No of Students Applied', placed: 'No of Students Placed',
  get profiles() { return getSettings().col_profiles || 'No of Profiles Shared'; }, // profiles shared with the company (KPI 4)
};
const CLOSED_CONFIRM = P.CONFIRM_STATUSES; // these ask for the confirmation date
const toSheetDate = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

const ownersOf = (id) => all('SELECT u.id, u.name FROM company_owners o JOIN users u ON u.id = o.user_id WHERE o.company_id = ?', id);
const canSee = (user, id) => isStaff(user) || companyOwnerIds(id).includes(user.id);
function loadCompany(req, res) {
  const id = Number(req.params.id);
  const c = get('SELECT * FROM companies WHERE id = ?', id);
  if (!c || !canSee(req.user, id)) { res.status(404).json({ error: 'Company not found' }); return null; }
  return c;
}
const notifyOthers = (ids, actor, n) => notify(ids.filter((x) => x !== actor.id), n);

// ================= list =================
r.get('/', (req, res) => {
  const u = req.user;
  const where = ['c.in_sheet = 1'];
  const params = [];
  if (!isStaff(u)) { where.push('EXISTS (SELECT 1 FROM company_owners o WHERE o.company_id = c.id AND o.user_id = ?)'); params.push(u.id); }
  if (req.query.owner) { where.push('EXISTS (SELECT 1 FROM company_owners o WHERE o.company_id = c.id AND o.user_id = ?)'); params.push(Number(req.query.owner)); }
  if (req.query.active === '1') where.push('c.is_active = 1');
  if (req.query.month) { where.push('c.req_month = ?'); params.push(req.query.month); }
  if (req.query.noase === '1') where.push('NOT EXISTS (SELECT 1 FROM company_owners o WHERE o.company_id = c.id)');
  if (req.query.q) { where.push('c.name LIKE ?'); params.push(`%${req.query.q}%`); }
  const s = getSettings();
  const rows = all(
    `SELECT c.id, c.name, c.status, c.owner_raw, c.unmatched_owners, c.is_active, c.sheet_tab, c.last_synced_at, c.req_month,
       json_extract(c.data_json, '$."Job Role"') AS job_role,
       json_extract(c.data_json, '$."Package(LPA)"') AS package,
       json_extract(c.data_json, '$."No of Openings"') AS openings,
       json_extract(c.data_json, '$."No of Students Placed"') AS placed,
       json_extract(c.data_json, ?) AS req_date,
       (SELECT json_group_array(json_object('id', u.id, 'name', u.name)) FROM company_owners o JOIN users u ON u.id = o.user_id WHERE o.company_id = c.id) AS owners_json,
       (SELECT COUNT(*) FROM tasks t WHERE t.company_id = c.id AND t.status = 'open') AS open_tasks,
       (SELECT COUNT(*) FROM tasks t WHERE t.company_id = c.id AND t.status = 'submitted') AS review_tasks,
       (SELECT COUNT(*) FROM tasks t WHERE t.company_id = c.id AND t.status = 'approved') AS done_tasks,
       (SELECT json_object('id', t.id, 'kind', t.kind, 'title', t.title, 'due_at', t.due_at) FROM tasks t
          WHERE t.company_id = c.id AND t.status = 'open' AND t.kind <> 'general'
          ORDER BY CASE t.kind WHEN 'rsa' THEN 0 WHEN 'assessment' THEN 1 ELSE 2 END, t.due_at IS NULL, t.due_at LIMIT 1) AS next_json
     FROM companies c WHERE ${where.join(' AND ')} ORDER BY c.is_active DESC, c.req_month DESC, c.name`,
    `$."${s.col_req_date}"`, ...params
  );
  const past = P.pastFlags(rows);
  res.json(rows.map(({ owners_json, next_json, ...c }) => ({
    ...c, owners: JSON.parse(owners_json || '[]'), next: next_json ? JSON.parse(next_json) : null, std_status: P.canonicalStatus(c.status),
    past: past.get(c.id) || null, // 'hired' = hired from us before, 'seen' = came before
  })));
});

/** Months that have companies (for the month filter), sheet write-back state, and the fixed choices. */
r.get('/meta', (req, res) => {
  const mine = isStaff(req.user) ? '' : 'AND EXISTS (SELECT 1 FROM company_owners o WHERE o.company_id = c.id AND o.user_id = ?)';
  res.json({
    months: all(`SELECT req_month AS month, COUNT(*) AS n FROM companies c WHERE in_sheet = 1 AND req_month IS NOT NULL ${mine} GROUP BY req_month ORDER BY req_month DESC`, ...(mine ? [req.user.id] : [])),
    sheet: queueStatus(),
    // Active companies nobody owns yet: the admin has to pick their ASE
    noAse: isStaff(req.user) ? get('SELECT COUNT(*) AS n FROM companies c WHERE in_sheet = 1 AND is_active = 1 AND NOT EXISTS (SELECT 1 FROM company_owners o WHERE o.company_id = c.id)').n : 0,
    statuses: P.STATUSES,
    rsaStatuses: P.RSA_STATUSES,
    sessionTypes: P.SESSION_TYPES,
  });
});

// ================= add companies (file / sheet link) =================
async function rowsFromUpload(req) {
  if (req.file) {
    const name = req.file.originalname.toLowerCase();
    if (name.endsWith('.csv')) return parseCsv(req.file.buffer.toString('utf8').replace(/^﻿/, ''));
    if (name.endsWith('.xlsx')) {
      const { readSheet } = await import('read-excel-file/node');
      const rows = await readSheet(req.file.buffer);
      return rows.map((row) => row.map((v) => (v instanceof Date ? P.sheetDate({ y: v.getFullYear(), m: v.getMonth() + 1, d: v.getDate() }) : v == null ? '' : String(v))));
    }
    throw Object.assign(new Error('Upload a .csv or .xlsx file (old .xls files: open in Excel and "Save as" .xlsx).'), { status: 400 });
  }
  const url = String(req.body?.url || '').trim();
  const id = url.match(/\/d\/([a-zA-Z0-9_-]{20,})/)?.[1];
  if (!id) throw Object.assign(new Error('Choose a file, or paste a Google Sheet link.'), { status: 400 });
  return fetchTab(id, { gid: url.match(/[#&?]gid=(\d+)/)?.[1] || '0' });
}

/** Rows of one month tab, read straight from the Google Sheet: [{ name, ase }]. Empty when the tab is missing. */
async function liveTabRows(tab) {
  const s = getSettings();
  const rows = await fetchTab(s.spreadsheet_id, tab).catch(() => []);
  const h = (rows[0] || []).map((x) => norm(x));
  const ci = h.indexOf(norm(s.col_company)), ai = h.indexOf(norm(s.col_owner));
  return ci < 0 ? [] : rows.slice(1).map((r) => ({ name: String(r[ci] ?? '').trim(), ase: String(r[ai] ?? '').trim() })).filter((r) => r.name);
}

/**
 * Read the file and say, for each company, which month tab it belongs to and whether it is already in the sheet
 * (loose name match within the same month: "SD WoT" = "SDWOT"). Companies already in the sheet are left alone.
 */
r.post('/import/preview', requireRole('admin', 'ops'), fileUpload.single('file'), async (req, res) => {
  try {
    const s = getSettings();
    const rows = P.draftsFromRows(await rowsFromUpload(req));
    if (!rows.length) return res.status(400).json({ error: 'No company rows found in that file.' });

    const titles = await sheetTabTitles().catch(() => null); // null = cannot check the sheet directly
    const months = [...new Set(rows.map((d) => P.monthKeyOf(P.parseSheetDate(d[s.col_req_date]) || P.todayParts())))];
    const live = new Map();
    for (const m of months) {
      const tab = P.tabForMonth(m);
      live.set(m, titles?.includes(tab) ? await liveTabRows(tab) : []);
    }
    const inApp = all(
      `SELECT c.id, c.name, c.sheet_tab, c.req_month, c.owner_raw, c.moved_from,
         (SELECT group_concat(u.name, ' / ') FROM company_owners o JOIN users u ON u.id = o.user_id WHERE o.company_id = c.id) AS owners
       FROM companies c WHERE c.in_sheet = 1`
    );

    const taken = [];
    const drafts = rows.map((data) => {
      const name = data[s.col_company];
      const month = P.monthKeyOf(P.parseSheetDate(data[s.col_req_date]) || P.todayParts());
      const tab = P.tabForMonth(month);
      let match = null;
      const a = P.findCompany(inApp.filter((c) => c.req_month === month || c.sheet_tab === tab || JSON.parse(c.moved_from || '[]').some((k) => k.startsWith(`${month}|`))), name);
      if (a) match = { name: a.name, tab: a.sheet_tab, ase: a.owners || a.owner_raw || '', id: a.id };
      const l = !match && P.findCompany(live.get(month), name);
      if (l) match = { name: l.name, tab, ase: l.ase };
      const dup = !match && P.findCompany(taken.filter((t) => t.month === month), name);
      if (dup) match = { name: dup.name, tab, ase: '', inFile: true };
      if (!match) taken.push({ month, name });
      const hist = !match && all('SELECT name, status, date_text FROM company_history').filter((h) => P.sameCompany(h.name, name));
      const prev = !match && inApp.filter((c) => c.req_month !== month && P.sameCompany(c.name, name));
      const hired = (prev || []).some((p) => P.canonicalStatus(p.status) === 'Hired & Closed') || (hist || []).some((h) => /hired|selected|placed|offer|joined/i.test(h.status || ''));
      const seenBefore = match ? null : (prev.length || hist.length) ? { months: [...new Set(prev.map((p) => p.req_month))], history: hist.length, hired } : null;
      return {
        data, month, tab, match, seenBefore,
        status: P.canonicalStatus(data[s.col_status]) || data[s.col_status] || 'Not yet started',
        owner_ids: resolveOwners(data[s.col_owner]).ids,
      };
    });
    const tabs = months.sort().reverse().map((m) => ({ month: m, tab: P.tabForMonth(m), exists: titles ? titles.includes(P.tabForMonth(m)) : null }));
    res.json({ drafts, tabs });
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message });
  }
});

r.post('/import', requireRole('admin', 'ops'), async (req, res) => {
  const s = getSettings();
  const items = Array.isArray(req.body?.companies) ? req.body.companies : [];
  const added = [], skipped = [];
  const assignedTo = new Map(); // userId -> [{name, taskId}]
  const moved = P.movedKeys(); // requirements of that month that were closed and moved to a later month
  tx(() => {
    for (const it of items) {
      const data = Object.fromEntries(Object.entries(it.data || {}).map(([k, v]) => [String(k).trim(), String(v ?? '').trim()]).filter(([k, v]) => k && v));
      const name = (data[s.col_company] || '').trim();
      if (!name) continue;
      const date = P.parseSheetDate(data[s.col_req_date]) || P.todayParts();
      const month = P.monthKeyOf(date);
      const key = P.companyKey(month, name);
      if (moved.has(key) || get('SELECT 1 FROM companies WHERE key = ?', key)) { skipped.push(name); continue; }
      data[s.col_company] = name;
      data[s.col_req_date] = P.sheetDate(date);
      data[s.col_status] = P.canonicalStatus(data[s.col_status]) || data[s.col_status] || 'Not yet started';
      delete data[s.col_owner]; // set by assignCompany from the people picked
      const tab = P.tabForMonth(month);
      const id = Number(run(
        `INSERT INTO companies(key, name, status, owner_raw, unmatched_owners, is_active, in_sheet, sheet_tab, data_json, req_month)
         VALUES (?,?,?,'','',?,1,?,?,?)`,
        key, name, data[s.col_status], P.isClosedStatus(data[s.col_status], s) ? 0 : 1, tab, JSON.stringify(data), month
      ).lastInsertRowid);
      queueAppend(id);
      const owners = (it.owner_ids || []).map(Number).filter(Boolean);
      if (owners.length) {
        const { sessionTaskId } = P.assignCompany(id, owners, req.user.id);
        companyOwnerIds(id).forEach((u) => assignedTo.set(u, [...(assignedTo.get(u) || []), { name, taskId: sessionTaskId }]));
      }
      added.push({ id, name, tab, hasAse: companyOwnerIds(id).length > 0 });
    }
  });
  // Write the new rows (and any new month tab) to the Google Sheet now, so the admin sees whether it worked
  const sheet = await writeCompanyNow(added.map((a) => a.id));
  for (const a of added) await P.notifyRepeat(a.id, companyOwnerIds(a.id).filter((u) => u !== req.user.id)).catch(() => {});
  for (const [uid, cos] of assignedTo) {
    await notify([uid], {
      type: 'assigned',
      title: cos.length > 1 ? `${cos.length} new companies assigned to you` : `New company assigned: ${cos[0].name}`,
      body: `${cos.map((c) => c.name).join(', ')}\nPick when you will take the guidance meet / mock interview.`,
      url: cos.length === 1 && cos[0].taskId ? `/tasks/${cos[0].taskId}` : '/tasks?scope=mine',
    });
  }
  res.json({ added, skipped, ...sheet });
});

// ================= KPIs =================
r.get('/kpis', (req, res) => {
  const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : P.monthKeyOf(P.todayParts());
  const companies = all(
    `SELECT c.id, c.name, c.status, c.data_json, (SELECT json_group_array(o.user_id) FROM company_owners o WHERE o.company_id = c.id) AS owners_json
     FROM companies c WHERE c.in_sheet = 1 AND c.req_month = ? ORDER BY c.name`, month
  ).map((c) => {
    const d = JSON.parse(c.data_json || '{}');
    return { id: c.id, name: c.name, status: c.status, std_status: P.canonicalStatus(c.status), owners: JSON.parse(c.owners_json || '[]'), openings: num(d[NUMBER_COLS.openings]), placed: num(d[NUMBER_COLS.placed]) };
  });
  const kpisFor = (u) => {
    const mine = companies.filter((c) => c.owners.includes(u.id));
    const openings = mine.reduce((a, c) => a + c.openings, 0);
    const placed = mine.reduce((a, c) => a + c.placed, 0);
    return {
      user: { id: u.id, name: u.name }, target: u.monthly_target ?? null,
      companies: mine.length,
      positionsClosed: mine.filter((c) => c.std_status === 'Hired & Closed').length,
      openings, placed,
      targetPct: u.monthly_target ? Math.round((placed / u.monthly_target) * 100) : null,
      fillPct: openings ? Math.round((placed / openings) * 100) : null,
    };
  };
  const self = get('SELECT id, name, monthly_target FROM users WHERE id = ?', req.user.id);
  const viewUser = isStaff(req.user) && req.query.user ? get('SELECT id, name, monthly_target FROM users WHERE id = ?', Number(req.query.user)) : self;
  const out = {
    month,
    months: all('SELECT DISTINCT req_month AS m FROM companies WHERE req_month IS NOT NULL ORDER BY m DESC').map((x) => x.m),
    me: kpisFor(viewUser || self),
    companies: companies.filter((c) => c.owners.includes((viewUser || self).id)),
  };
  if (isStaff(req.user)) {
    out.team = all('SELECT id, name, monthly_target FROM users WHERE active = 1 ORDER BY name').map(kpisFor).filter((k) => k.companies || k.target);
  }
  res.json(out);
});

// ================= interviews (round dates) =================
/** Interviews from `back` days ago through `days` ahead. ASEs see their companies, admins and Ops see all. */
r.get('/interviews', (req, res) => {
  const days = Math.min(90, Math.max(0, Number(req.query.days) || 7));
  const back = Math.min(30, Math.max(0, Number(req.query.back) || 0));
  const from = P.isoDay(-back), to = P.isoDay(days);
  const list = P.interviewsBetween(from, to, isStaff(req.user) ? null : req.user.id).map(({ ownerIds, ...x }) => x);
  const byDay = (d) => list.filter((x) => x.date === d);
  res.json({
    today: P.isoDay(0), tomorrow: P.isoDay(1), list, canEdit: isStaff(req.user),
    // ready-made messages for the WhatsApp share button
    share: { today: byDay(P.isoDay(0)).length ? digestText(P.isoDay(0), byDay(P.isoDay(0))) : '', tomorrow: byDay(P.isoDay(1)).length ? digestText(P.isoDay(1), byDay(P.isoDay(1))) : '' },
  });
});

/** Admin: send a test message to the Slack / Google Chat channels. */
r.post('/interviews/test-channels', requireRole('admin'), async (req, res) => {
  const out = await postToChannels('PSM Tasks: interview alerts will be posted in this channel.');
  if (!Object.keys(out).length) return res.status(400).json({ error: 'Add a Slack or Google Chat webhook URL first, then save.' });
  res.json(out);
});
r.post('/interviews/calendar-sync', requireRole('admin'), async (req, res) => {
  try {
    const r2 = await syncCalendar();
    if (!r2) return res.status(400).json({ error: 'Set the calendar ID first (and the Google service account).' });
    res.json(r2);
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// ================= analytics =================
/**
 * Round-wise funnel for a month (or all months): per round name, students appeared / cleared / rejected,
 * per company the round rows, and training sessions per ASE.
 */
r.get('/analytics', (req, res) => {
  const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : null;
  const mine = !isStaff(req.user) || req.query.user;
  const uid = isStaff(req.user) ? Number(req.query.user) || null : req.user.id;
  const companies = all(
    `SELECT c.id, c.name, c.status, c.req_month, c.data_json,
       (SELECT group_concat(u.name, ', ') FROM company_owners o JOIN users u ON u.id = o.user_id WHERE o.company_id = c.id) AS ase
     FROM companies c WHERE c.in_sheet = 1 ${month ? 'AND c.req_month = ?' : ''}
       ${mine && uid ? 'AND EXISTS (SELECT 1 FROM company_owners o WHERE o.company_id = c.id AND o.user_id = ?)' : ''}
     ORDER BY c.req_month DESC, c.name`,
    ...[month, mine && uid ? uid : null].filter((x) => x != null)
  ).map((c) => {
    const d = JSON.parse(c.data_json || '{}');
    return {
      id: c.id, name: c.name, status: c.status, std: P.canonicalStatus(c.status), month: c.req_month, ase: c.ase || '',
      applied: num(d[NUMBER_COLS.applied]), placed: num(d[NUMBER_COLS.placed]), openings: num(d[NUMBER_COLS.openings]),
      rounds: P.roundsOf(d).filter((x) => x.happened),
    };
  });
  // Group rounds by name ("Technical Round 1" from every company together)
  const groups = new Map();
  for (const c of companies) {
    for (const x of c.rounds) {
      const key = x.name.trim().toLowerCase();
      const g = groups.get(key) || { name: x.name.trim(), companies: 0, appeared: 0, cleared: 0, rejected: 0, estimated: 0 };
      g.companies++;
      if (x.rejected != null) { g.appeared += x.appeared; g.cleared += x.cleared; g.rejected += x.rejected; g.decided = (g.decided || 0) + 1; }
      if (x.estimated) g.estimated++;
      groups.set(key, g);
    }
  }
  const order = P.ROUND_NAMES.map((n) => n.toLowerCase());
  const rounds = [...groups.values()].sort((a, b) => ((order.indexOf(a.name.toLowerCase()) + 1) || 99) - ((order.indexOf(b.name.toLowerCase()) + 1) || 99));

  // Training: guidance meets / mock interviews marked done in the month
  const sessions = all(
    `SELECT t.meta_json, t.completed_at, (SELECT group_concat(u.name, ', ') FROM task_assignees a JOIN users u ON u.id = a.user_id WHERE a.task_id = t.id) AS who
     FROM tasks t WHERE t.kind = 'session' AND t.status = 'approved' ${month ? "AND strftime('%Y-%m', t.completed_at) = ?" : ''}
       ${mine && uid ? 'AND EXISTS (SELECT 1 FROM task_assignees a WHERE a.task_id = t.id AND a.user_id = ?)' : ''}`,
    ...[month, mine && uid ? uid : null].filter((x) => x != null)
  );
  const training = new Map();
  for (const t of sessions) {
    const m = JSON.parse(t.meta_json || '{}');
    for (const who of String(t.who || 'Unassigned').split(', ')) {
      const x = training.get(who) || { name: who, sessions: 0, guidance: 0, mock: 0, students: 0, hours: 0 };
      x.sessions++;
      if (/mock/i.test(m.type || '')) x.mock++; else x.guidance++;
      x.students += Number(m.attended) || 0;
      x.hours += Number(m.hours) || 0;
      training.set(who, x);
    }
  }
  res.json({
    month, months: all('SELECT DISTINCT req_month AS m FROM companies WHERE req_month IS NOT NULL ORDER BY m DESC').map((x) => x.m),
    totals: {
      companies: companies.length,
      applied: companies.reduce((a, c) => a + c.applied, 0),
      placed: companies.reduce((a, c) => a + c.placed, 0),
      hired: companies.filter((c) => c.std === 'Hired & Closed').length,
      inProgress: companies.filter((c) => ['Started', 'In progress'].includes(c.std)).length,
    },
    rounds, companies, training: [...training.values()].sort((a, b) => b.sessions - a.sessions),
    // the tracker's monthly summary tables (companies / openings by closed vs rest, relevance, status)
    summary: kpiReport({ from: month || '2000-01', to: month || '2099-12', userId: mine && uid ? uid : null, detail: false }).total.summary,
  });
});

// ================= KPIs (month-wise, like the "November KPIs" tab) =================
/** ?from=YYYY-MM&to=YYYY-MM&user=<id>&scope=mine|all&status=Hired %26 Closed,Hold. ASEs: their companies, or the team's totals only. */
r.get('/kpi-report', (req, res) => {
  const cur = P.isoDay(0).slice(0, 7);
  const from = /^\d{4}-\d{2}$/.test(req.query.from || '') ? req.query.from : cur;
  const to = /^\d{4}-\d{2}$/.test(req.query.to || '') && req.query.to >= from ? req.query.to : from;
  const statuses = String(req.query.status || '').split(',').map((x) => x.trim()).filter(Boolean);
  const staff = isStaff(req.user);
  const teamWide = staff ? !req.query.user : req.query.scope === 'all';
  const userId = staff ? Number(req.query.user) || null : (teamWide ? null : req.user.id);
  const report = kpiReport({ from, to, userId, statuses, detail: staff || !teamWide });
  res.json({
    from, to, ...report, scope: teamWide ? 'all' : 'mine', canEditProjections: req.user.role === 'admin',
    months: report.months,
    availableMonths: all('SELECT DISTINCT req_month AS m FROM companies WHERE req_month IS NOT NULL ORDER BY m DESC').map((x) => x.m),
  });
});

/** Admin: the month's projections (internal / external) and external placements achieved. */
r.put('/kpi-projections', requireRole('admin'), (req, res) => {
  const { month, internal, external, externalActual } = req.body || {};
  if (!/^\d{4}-\d{2}$/.test(month || '')) return res.status(400).json({ error: 'Pick the month' });
  const n = (v) => (v === '' || v == null ? null : Math.max(0, Math.round(Number(v))) || 0);
  const all2 = JSON.parse(getSettings().kpi_projections || '{}');
  all2[month] = { internal: n(internal), external: n(external), externalActual: n(externalActual) };
  setSetting('kpi_projections', JSON.stringify(all2));
  res.json({ ok: true, projection: all2[month] });
});

// ================= one company =================
r.get('/:id', (req, res) => {
  const c = loadCompany(req, res);
  if (!c) return;
  const s = getSettings();
  const tasks = all(
    `SELECT t.id, t.title, t.status, t.due_at, t.kind, t.meta_json, t.reminder_interval_hours, t.completed_at, t.description,
       (SELECT json_group_array(u.name) FROM task_assignees ta JOIN users u ON u.id = ta.user_id WHERE ta.task_id = t.id) AS assignees_json
     FROM tasks t WHERE t.company_id = ? AND ${VISIBLE_SQL} ORDER BY t.status = 'cancelled', t.created_at DESC`,
    c.id, ...visibleParams(req.user)
  ).map(({ assignees_json, meta_json, ...t }) => ({
    ...t, assignees: JSON.parse(assignees_json || '[]'), meta: JSON.parse(meta_json || '{}'),
    files: t.kind === 'assessment' ? all('SELECT id, original_name, size FROM task_files WHERE task_id = ?', t.id) : [],
  }));
  const { data_json, ...rest } = c;
  const data = JSON.parse(data_json || '{}');
  const owners = ownersOf(c.id);
  const canEdit = isStaff(req.user) || owners.some((o) => o.id === req.user.id);
  res.json({
    ...rest, data, owners, tasks,
    cameIn: JSON.parse(c.moved_from || '[]')[0]?.slice(0, 7) || null, // month of the requirement, when it moved to its confirmation month
    std_status: P.canonicalStatus(c.status),
    numbers: Object.fromEntries(Object.entries(NUMBER_COLS).map(([k, col]) => [k, data[col] || ''])),
    remarks: { ref: data[s.col_ref_doc] || '', drill: data[s.col_drilldown] || '', rsa: data[s.col_rsa] || '' },
    rsaNeeded: P.RSA_STATUSES.includes(P.canonicalStatus(c.status)) && !String(data[s.col_rsa] || '').trim(),
    rounds: P.roundsOf(data),
    roundOptions: { names: P.ROUND_NAMES, statuses: P.ROUND_STATUSES, max: P.ROUND_COUNT },
    past: P.pastRecords(c.id),
    refdoc: latestJob(c.id),
    confirmedOn: (() => { const d = P.parseSheetDate(data[s.col_confirm_date]); return d ? `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}` : ''; })(),
    dayUpdates: listDayUpdates({ companyId: c.id, limit: 30 }),
    rejectedCount: get('SELECT COUNT(*) AS n FROM rejected_students WHERE company_id = ?', c.id).n,
    relevance: /^irrel/i.test(data[s.col_relevance] || '') ? 'Irrelevant' : /^rel/i.test(data[s.col_relevance] || '') ? 'Relevant' : '',
    exclusive: /^(y|yes|true)/i.test(data[s.col_exclusive] || '') ? 'Yes' : /^(n|no|false)/i.test(data[s.col_exclusive] || '') ? 'No' : '',
    cols: { confirm: s.col_confirm_date, profiles: s.col_profiles, rsa: s.col_rsa, ref: s.col_ref_doc, drill: s.col_drilldown, assessment: s.col_assessment, training: s.col_training, reqDate: s.col_req_date },
    perms: { canEdit, canAssign: isStaff(req.user) },
  });
});

/** ASEs, admins and the Ops team update status, numbers and drill-down/RSA remarks. Everything is written to the sheet. */
r.patch('/:id', async (req, res) => {
  const c = loadCompany(req, res);
  if (!c) return;
  const owners = companyOwnerIds(c.id);
  if (!isStaff(req.user) && !owners.includes(req.user.id)) return res.status(403).json({ error: 'Only the ASE, an admin or the Ops team can update this company' });
  const b = req.body || {};
  if (b.status !== undefined && !P.STATUSES.includes(b.status)) return res.status(400).json({ error: 'Unknown status' });
  const closing = b.status !== undefined && CLOSED_CONFIRM.includes(b.status) && b.status !== c.status;
  if (b.confirmedOn !== undefined || closing) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.confirmedOn || '')) return res.status(400).json({ error: 'Pick the confirmation date' });
    if (b.confirmedOn > P.isoDay(0)) return res.status(400).json({ error: 'The confirmation date cannot be in the future' });
  }
  const roundsBefore = Array.isArray(b.rounds) ? P.roundsOf(JSON.parse(c.data_json || '{}')) : null;
  if (b.relevance !== undefined && !['Relevant', 'Irrelevant', ''].includes(b.relevance)) return res.status(400).json({ error: 'Relevance must be Relevant or Irrelevant' });
  if (b.exclusive !== undefined && !['Yes', 'No', ''].includes(b.exclusive)) return res.status(400).json({ error: 'Exclusive must be Yes or No' });

  let statusResult = null, rsaClosed = [], changedDates = [], moved = null;
  const remarks = { ...(b.remarks || {}) };
  if (b.rsa !== undefined) remarks.rsa = b.rsa; // older clients
  for (const k of ['ref', 'drill', 'rsa']) if (remarks[k] !== undefined) remarks[k] = String(remarks[k] ?? '').trim();
  tx(() => {
    if (b.status !== undefined && b.status !== c.status) statusResult = P.setCompanyStatus(c.id, b.status, req.user.id);
    for (const [k, col] of Object.entries(NUMBER_COLS)) {
      if (b.numbers?.[k] === undefined) continue;
      const v = String(b.numbers[k]).trim();
      if (v && !/^\d+$/.test(v)) throw Object.assign(new Error(`${col} must be a whole number`), { status: 400 });
      P.setCompanyField(c.id, col, v);
    }
    if (Object.keys(remarks).length) rsaClosed = P.saveRemarks(c.id, remarks, req.user.id);
    if (Array.isArray(b.rounds)) changedDates = P.saveRounds(c.id, b.rounds);
    if (b.confirmedOn) P.setCompanyField(c.id, getSettings().col_confirm_date, toSheetDate(b.confirmedOn));
    if (b.relevance !== undefined) P.setCompanyField(c.id, getSettings().col_relevance, b.relevance);
    if (b.exclusive !== undefined) P.setCompanyField(c.id, getSettings().col_exclusive, b.exclusive);
    // round numbers saved = a day update for this company, on the day the round took place (today if it has no date yet
    // or is still ahead), so filling in yesterday's round does not show up under today
    if (roundsBefore) {
      const today = P.isoDay(0);
      for (const x of roundChangesText(roundsBefore, P.roundsOf(P.companyData(c.id)))) {
        const date = /^\d{4}-\d{2}-\d{2}$/.test(x.date) && x.date <= today ? x.date : today;
        addDayUpdate({ companyId: c.id, company: c.name, date, round: x.round, text: x.text, by: req.user.id });
      }
    }
    // closed: the company belongs to the month it was confirmed in (last, so the new row has every change above)
    if (b.confirmedOn) moved = P.moveToConfirmMonth(c.id);
  });
  if (roundsBefore) later(flushDayUpdates().catch((e) => console.warn('[day-updates]', e.message)));
  const sheet = await writeCompanyNow(c.id); // so the person sees whether the Google Sheet was updated

  const reviewers = reviewersOf(owners);
  if (statusResult) {
    await notifyOthers([...reviewers, ...owners], req.user, { type: 'status', title: `${c.name}: ${b.status}`, body: `Status updated by ${req.user.name}.${moved && !moved.clash ? ` Moved to ${moved.tab} ${moved.month.slice(0, 4)}, the month it was confirmed.` : ''}`, url: `/companies/${c.id}` });
    if (statusResult.rsaTaskId) {
      await notifyOthers(owners, req.user, { type: 'assigned', taskId: statusResult.rsaTaskId, title: `Add reference document, drill-downs & RSA: ${c.name}`, body: `Status is now “${b.status}”. Reminders continue until the RSA remarks are saved.` });
    }
  }
  if (rsaClosed.length) await notifyOthers(reviewers, req.user, { type: 'approved', title: `RSA remarks updated: ${c.name}`, body: `${req.user.name}: ${String(remarks.rsa || '').slice(0, 200)}`, url: `/companies/${c.id}` });
  let announced = [];
  if (changedDates.length) {
    announced = await announceInterviews(c.id, changedDates, req.user.id).catch((e) => { console.warn('[interviews]', e.message); return []; });
    later(syncCalendar().catch(() => {}));
  }
  res.json({ ok: true, rsaTaskId: statusResult?.rsaTaskId || null, announced: announced.length, moved, ...sheet });
});

/**
 * One interview update from the company side (admin, Ops or the ASE): round + date + time. Updates that round
 * (matched by number, else by name, else the next free round) and alerts the ASE(s) right away.
 */
r.post('/:id/interviews', async (req, res) => {
  const c = loadCompany(req, res);
  if (!c) return;
  const owners = companyOwnerIds(c.id);
  if (!isStaff(req.user) && !owners.includes(req.user.id)) return res.status(403).json({ error: 'Only the ASE, an admin or the Ops team can update interviews' });
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Which round is it? (e.g. Technical Round 1)' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date || '')) return res.status(400).json({ error: 'Pick the interview date' });
  if (b.time && !P.parseTime(b.time)) return res.status(400).json({ error: 'Pick a valid time' });
  const rounds = P.roundsOf(JSON.parse(c.data_json || '{}'));
  let slot = Number(b.n) ? rounds.find((x) => x.n === Number(b.n)) : null;
  slot ||= rounds.find((x) => x.name.trim().toLowerCase() === name.toLowerCase());
  let n = slot?.n;
  if (!n) {
    const used = new Set(rounds.map((x) => x.n));
    n = Array.from({ length: P.ROUND_COUNT }, (_, i) => i + 1).find((k) => !used.has(k));
    if (!n) return res.status(400).json({ error: `This company already has ${P.ROUND_COUNT} rounds. Edit an existing one.` });
  }
  const next = rounds.filter((x) => x.n !== n).map((x) => ({ ...x, appeared: x.estimated ? '' : x.appeared ?? '', cleared: x.cleared ?? '' }));
  next.push({
    n, name, date: b.date, time: P.parseTime(b.time || ''),
    status: P.ROUND_STATUSES.includes(b.status) ? b.status : slot?.status || 'Yet to Start',
    appeared: slot && !slot.estimated ? slot.appeared ?? '' : '', cleared: slot?.cleared ?? '',
  });
  let changed;
  try { changed = tx(() => P.saveRounds(c.id, next)); } catch (e) { return res.status(e.status || 500).json({ error: e.message }); }
  const sheet = await writeCompanyNow(c.id);
  const announced = await announceInterviews(c.id, changed, req.user.id).catch((e) => { console.warn('[interviews]', e.message); return []; });
  later(syncCalendar().catch(() => {}));
  res.json({ ok: true, n, announced: announced.length, owners: owners.length, ...sheet });
});

/** Previously asked questions + drill-down links of this company, as a Word document. */
r.get('/:id/questions.doc', (req, res) => {
  const c = loadCompany(req, res);
  if (!c) return;
  const doc = questionsDoc(c, P.pastRecords(c.id), bankQuestions(c.name));
  const file = `${c.name.replace(/[^\w .-]+/g, '').trim() || 'company'} - previous questions.doc`;
  res.setHeader('Content-Type', 'application/msword; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${file.replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(file)}`);
  res.send(doc);
});

r.put('/:id/owners', requireRole('admin', 'ops'), async (req, res) => {
  const c = loadCompany(req, res);
  if (!c) return;
  const ids = Array.isArray(req.body?.owner_ids) ? req.body.owner_ids : [];
  if (!ids.length) return res.status(400).json({ error: 'Pick at least one person' });
  const { added, sessionTaskId } = P.assignCompany(c.id, ids, req.user.id);
  const sheet = await writeCompanyNow(c.id);
  const d = JSON.parse(c.data_json || '{}');
  await notify(added.filter((x) => x !== req.user.id), {
    type: 'assigned',
    title: `New company assigned: ${c.name}`,
    body: `${[d['Job Role'], d['Package(LPA)'] && (/lpa/i.test(d['Package(LPA)']) ? d['Package(LPA)'] : `${d['Package(LPA)']} LPA`), d[NUMBER_COLS.openings] && `${d[NUMBER_COLS.openings]} openings`].filter(Boolean).join(' · ')}\nPick when you will take the guidance meet / mock interview.`,
    url: sessionTaskId ? `/tasks/${sessionTaskId}` : `/companies/${c.id}`,
  });
  await P.notifyRepeat(c.id, added.filter((x) => x !== req.user.id)).catch(() => {});
  res.json({ ok: true, owners: ownersOf(c.id), ...sheet });
});

r.post('/:id/sessions', async (req, res) => {
  const c = loadCompany(req, res);
  if (!c) return;
  const { type, when, how } = req.body || {};
  if (!P.SESSION_TYPES.includes(type)) return res.status(400).json({ error: 'Pick guidance meet or mock interview' });
  if (!when || Number.isNaN(Date.parse(when))) return res.status(400).json({ error: 'Pick the date and time' });
  if (!isStaff(req.user) && !companyOwnerIds(c.id).includes(req.user.id)) return res.status(403).json({ error: 'Only the ASE, an admin or the Ops team can schedule' });
  const id = P.createScheduledSession(c.id, { type, when, how: String(how || '').trim() }, req.user.id);
  const owners = companyOwnerIds(c.id);
  await notifyOthers([...owners, ...reviewersOf(owners)], req.user, {
    type: 'scheduled', taskId: id, title: `${type} scheduled: ${c.name}`, body: `${P.fmtWhen(new Date(when).toISOString())}${how ? ` · ${how}` : ''} · by ${req.user.name}`,
  });
  res.status(201).json({ id });
});

r.post('/:id/assessment', upload.array('files', 5), async (req, res) => {
  const c = loadCompany(req, res);
  const files = savedFiles(req);
  if (!c) return files.cleanup();
  const owners = companyOwnerIds(c.id);
  if (!isStaff(req.user) && !owners.includes(req.user.id)) { files.cleanup(); return res.status(403).json({ error: 'Only the ASE, an admin or the Ops team can add an assignment' }); }
  const { round, details, link, deadline, interval, expected, sheet } = req.body || {};
  if (expected && !/^\d+$/.test(String(expected).trim())) { files.cleanup(); return res.status(400).json({ error: 'Students who must submit must be a whole number' }); }
  if (sheet && !isSheetLink(sheet)) { files.cleanup(); return res.status(400).json({ error: 'The responses sheet must be a Google Sheets link' }); }
  if (!deadline || Number.isNaN(Date.parse(deadline)) || Date.parse(deadline) < Date.now()) { files.cleanup(); return res.status(400).json({ error: 'Pick a deadline in the future' }); }
  if (link && !/^https?:\/\//i.test(link.trim())) { files.cleanup(); return res.status(400).json({ error: 'The link must start with https://' }); }
  if (!details?.trim() && !link?.trim() && !files.list.length) { files.cleanup(); return res.status(400).json({ error: 'Add the assessment details, a link or a file' }); }
  const id = P.createAssessment(c.id, {
    round: String(round || '').trim(), details: String(details || '').trim(), link: String(link || '').trim(),
    deadline, interval: Math.min(24, Math.max(1, Number(interval) || 12)), files: files.list,
    expected: Number(expected) || null, sheet: String(sheet || '').trim(),
  }, req.user.id);
  if (sheet) later(recount(id, { force: true }).catch(() => {}));
  await notifyOthers([...owners, ...reviewersOf(owners)], req.user, {
    type: 'assigned', taskId: id,
    title: `Assignment added: ${c.name}`,
    body: `${round || 'Assignment'} · deadline ${P.fmtWhen(new Date(deadline).toISOString())}${Number(expected) ? ` · ${expected} students must submit` : ''}. Reminders every ${Number(interval) || 12}h with the submission count until everyone has submitted.`,
  });
  res.status(201).json({ id });
});

// ================= day updates =================
/** Add today's (or a recent day's) update for a company: how the rounds went. Written to the Day_updates tab too. */
r.post('/:id/day-updates', async (req, res) => {
  const c = loadCompany(req, res);
  if (!c) return;
  if (!isStaff(req.user) && !companyOwnerIds(c.id).includes(req.user.id)) return res.status(403).json({ error: 'Only the ASE, an admin or the Ops team can add updates' });
  const b = req.body || {};
  const date = /^\d{4}-\d{2}-\d{2}$/.test(b.date || '') ? b.date : P.isoDay(0);
  if (date > P.isoDay(0) || date < P.isoDay(-14)) return res.status(400).json({ error: 'The date must be within the last 14 days' });
  const roundName = String(b.round || '').trim().slice(0, 80);
  const hasNumbers = ['appeared', 'cleared'].some((k) => String(b[k] ?? '').trim() !== '') || P.ROUND_STATUSES.includes(b.status);
  const note = String(b.text || b.note || '').trim().slice(0, 2000);
  if (!note && !(roundName && hasNumbers)) return res.status(400).json({ error: 'Fill the round (appeared / cleared / status) or write a note' });
  let text = note;
  if (roundName && hasNumbers) {
    // the same as "Update rounds": this round's numbers are saved on the company (and in the sheet)
    const rounds = P.roundsOf(JSON.parse(c.data_json || '{}'));
    const slot = rounds.find((x) => x.name.trim().toLowerCase() === roundName.toLowerCase());
    const used = new Set(rounds.map((x) => x.n));
    const n = slot?.n || Array.from({ length: P.ROUND_COUNT }, (_, i) => i + 1).find((k) => !used.has(k));
    if (!n) return res.status(400).json({ error: `This company already has ${P.ROUND_COUNT} rounds. Pick one of them.` });
    const val = (k, old) => (String(b[k] ?? '').trim() !== '' ? String(b[k]).trim() : old);
    const next = rounds.filter((x) => x.n !== n).map((x) => ({ ...x, appeared: x.estimated ? '' : x.appeared ?? '', cleared: x.cleared ?? '' }));
    next.push({
      n, name: roundName, date: slot?.date || date, time: slot?.time || '',
      status: P.ROUND_STATUSES.includes(b.status) ? b.status : slot?.status || 'In Progress',
      appeared: val('appeared', slot && !slot.estimated ? slot.appeared ?? '' : ''), cleared: val('cleared', slot?.cleared ?? ''),
    });
    try { tx(() => P.saveRounds(c.id, next)); } catch (e) { return res.status(e.status || 500).json({ error: e.message }); }
    const r2 = P.roundsOf(P.companyData(c.id)).find((x) => x.n === n);
    const nums = [r2.appeared != null && !r2.estimated && `${r2.appeared} appeared`, r2.cleared != null && `${r2.cleared} cleared`, r2.rejected != null && `${r2.rejected} rejected`].filter(Boolean).join(', ');
    text = `${r2.name} (${r2.status})${nums ? `: ${nums}` : ''}${note ? `. ${note}` : ''}`;
    await writeCompanyNow(c.id).catch(() => {});
  }
  const row = addDayUpdate({ companyId: c.id, company: c.name, date, round: roundName, text, by: req.user.id });
  let sheet = 'off';
  try { sheet = (await flushDayUpdates()) >= 0 && get('SELECT sheet_written FROM day_updates WHERE id = ?', row.id)?.sheet_written ? 'saved' : 'off'; }
  catch (e) { sheet = 'failed'; console.warn('[day-updates]', e.message); }
  res.status(201).json({ ok: true, update: row, sheet });
});

// ================= rejected students: guidance after a closed company =================
const REJ_STATUSES = ['Pending', 'Guided', 'Not reachable'];
const canEditCompany = (user, id) => isStaff(user) || companyOwnerIds(id).includes(user.id);
/** Same student in the IRP list: by student ID, else by the exact name. */
const irpMatch = (code, name) =>
  (code && get('SELECT id FROM irp_students WHERE removed = 0 AND (lower(code) = lower(?) OR lower(key) = lower(?)) LIMIT 1', code, code)?.id) ||
  get('SELECT id FROM irp_students WHERE removed = 0 AND lower(name) = lower(?) LIMIT 1', name)?.id || null;
const rejectedOf = (companyId) => all(
  `SELECT r.*, g.name AS guided_by_name FROM rejected_students r LEFT JOIN users g ON g.id = r.guided_by
   WHERE r.company_id = ? ORDER BY r.status = 'Pending' DESC, r.name COLLATE NOCASE`, companyId);

/**
 * One student per line, the ID and the name in any order: "Ravi Kumar, NW0012345", "NW0012345 Ravi Kumar",
 * "Ravi Kumar (NW0012345)" or two columns pasted from a sheet. The ID is the part with a digit in it.
 */
export function parseStudentLines(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const parts = line.replace(/[()]/g, ' ').split(/[\t,;|]+|\s+-\s+/).map((x) => x.trim()).filter(Boolean);
    if (!parts.length) continue;
    let code = '', name = [];
    for (const p of parts) {
      const words = p.split(/\s+/);
      const id = words.find((w) => /\d/.test(w) && /^[A-Za-z0-9_\-/.]{3,24}$/.test(w));
      if (id && !code) { code = id; name.push(...words.filter((w) => w !== id)); } else name.push(...words);
    }
    const n = name.join(' ').replace(/\s+/g, ' ').trim();
    if (n || code) out.push({ name: (n || code).slice(0, 120), code: code.slice(0, 40) });
  }
  return out;
}

r.get('/:id/rejected', (req, res) => {
  const c = loadCompany(req, res);
  if (!c) return;
  res.json({ students: rejectedOf(c.id), statuses: REJ_STATUSES, canEdit: canEditCompany(req.user, c.id) });
});
r.post('/:id/rejected', (req, res) => {
  const c = loadCompany(req, res);
  if (!c) return;
  if (!canEditCompany(req.user, c.id)) return res.status(403).json({ error: 'Only the ASE, an admin or the Ops team can add students' });
  const b = req.body || {};
  const round = String(b.round || '').trim().slice(0, 80);
  const list = b.text != null ? parseStudentLines(b.text) : [{ name: String(b.name || '').trim().slice(0, 120), code: String(b.code || '').trim().slice(0, 40) }].filter((x) => x.name);
  if (!list.length) return res.status(400).json({ error: 'Write at least one student name' });
  if (list.length > 300) return res.status(400).json({ error: 'Add at most 300 students at a time' });
  let added = 0, skipped = 0;
  tx(() => {
    for (const s of list) {
      const dup = s.code
        ? get('SELECT 1 AS x FROM rejected_students WHERE company_id = ? AND lower(code) = lower(?)', c.id, s.code)
        : get("SELECT 1 AS x FROM rejected_students WHERE company_id = ? AND lower(name) = lower(?) AND COALESCE(code, '') = ''", c.id, s.name);
      if (dup) { skipped++; continue; }
      run('INSERT INTO rejected_students(company_id, name, code, round, irp_student_id, added_by) VALUES (?,?,?,?,?,?)',
        c.id, s.name, s.code || null, round || null, irpMatch(s.code, s.name), req.user.id);
      added++;
    }
  });
  res.status(201).json({ added, skipped, students: rejectedOf(c.id) });
});
r.patch('/:id/rejected/:rid', (req, res) => {
  const c = loadCompany(req, res);
  if (!c) return;
  if (!canEditCompany(req.user, c.id)) return res.status(403).json({ error: 'Only the ASE, an admin or the Ops team can change this' });
  const row = get('SELECT * FROM rejected_students WHERE id = ? AND company_id = ?', Number(req.params.rid), c.id);
  if (!row) return res.status(404).json({ error: 'Student not found' });
  const b = req.body || {};
  if (b.status !== undefined && !REJ_STATUSES.includes(b.status)) return res.status(400).json({ error: `Status must be one of: ${REJ_STATUSES.join(', ')}` });
  const next = {
    name: b.name !== undefined ? String(b.name).trim().slice(0, 120) || row.name : row.name,
    code: b.code !== undefined ? String(b.code).trim().slice(0, 40) || null : row.code,
    round: b.round !== undefined ? String(b.round).trim().slice(0, 80) || null : row.round,
    status: b.status ?? row.status,
    guidance: b.guidance !== undefined ? String(b.guidance).trim().slice(0, 3000) : row.guidance,
  };
  if (next.status === 'Guided' && !String(next.guidance || '').trim()) return res.status(400).json({ error: 'Write the guidance given before marking the student as guided' });
  const guided = next.status !== 'Pending' && (row.status !== next.status || (next.guidance || '') !== (row.guidance || ''));
  run(`UPDATE rejected_students SET name = ?, code = ?, round = ?, status = ?, guidance = ?, irp_student_id = ?,
         guided_by = ?, guided_at = ? WHERE id = ?`,
    next.name, next.code, next.round, next.status, next.guidance, irpMatch(next.code, next.name),
    next.status === 'Pending' ? null : guided ? req.user.id : row.guided_by,
    next.status === 'Pending' ? null : guided ? nowIso() : row.guided_at, row.id);
  res.json({ students: rejectedOf(c.id) });
});
r.delete('/:id/rejected/:rid', (req, res) => {
  const c = loadCompany(req, res);
  if (!c) return;
  if (!canEditCompany(req.user, c.id)) return res.status(403).json({ error: 'Only the ASE, an admin or the Ops team can remove students' });
  run('DELETE FROM rejected_students WHERE id = ? AND company_id = ?', Number(req.params.rid), c.id);
  res.json({ students: rejectedOf(c.id) });
});

// ================= reference documents (Notion) =================
/** The company's questions from earlier interviews, grouped by technology, for the "Generate reference document" dialog. */
r.get('/:id/question-bank', (req, res) => {
  const c = loadCompany(req, res);
  if (!c) return;
  const data = JSON.parse(c.data_json || '{}');
  const questions = bankQuestions(c.name).map((q) => ({ ...q, tech: techName(q.skill), technical: isTech(q.skill) }));
  const techs = [...questions.reduce((m, q) => m.set(q.tech, { tech: q.tech, technical: q.technical, n: (m.get(q.tech)?.n || 0) + 1 }), new Map()).values()]
    .sort((a, b) => b.technical - a.technical || b.n - a.n);
  const roles = [...new Set(questions.map((q) => q.role).filter(Boolean))];
  res.json({
    company: c.name, questions, techs, roles,
    techStack: data['Tech Stacks'] || data['Tech Stack'] || '', jobRole: data['Job Role'] || '',
    job: latestJob(c.id), canGenerate: isStaff(req.user) || companyOwnerIds(c.id).includes(req.user.id),
  });
});

/**
 * Generate the reference document in Notion. Body: { questions: [{ question, skill, date }], extraTechs: [..], roles }.
 * Runs in the background (a few minutes); poll GET /:id/refdoc. When done, the link is saved as the company's Reference Document.
 */
r.post('/:id/refdoc', (req, res) => {
  const c = loadCompany(req, res);
  if (!c) return;
  const owners = companyOwnerIds(c.id);
  if (!isStaff(req.user) && !owners.includes(req.user.id)) return res.status(403).json({ error: 'Only the ASE, an admin or the Ops team can generate this' });
  const b = req.body || {};
  const questions = (Array.isArray(b.questions) ? b.questions : [])
    .map((q) => ({ question: String(q?.question || '').trim().slice(0, 1000), skill: String(q?.skill || '').trim().slice(0, 80), date: String(q?.date || '').slice(0, 10) }))
    .filter((q) => q.question.length > 3)
    .slice(0, 1500);
  const extraTechs = (Array.isArray(b.extraTechs) ? b.extraTechs : String(b.extraTechs || '').split(','))
    .map((t) => String(t).trim().slice(0, 60)).filter(Boolean).slice(0, 8);
  if (!questions.length && !extraTechs.length) return res.status(400).json({ error: 'Pick at least one question, or a technology to cover' });
  if (!process.env.NOTION_TOKEN || !process.env.NOTION_DATABASE_ID) return res.status(400).json({ error: 'Notion is not set up on the server (NOTION_TOKEN, NOTION_DATABASE_ID)' });
  const company = { id: c.id, name: c.name };
  const id = startRefDoc({
    company, questions, extraTechs, roles: String(b.roles || '').slice(0, 200), byUserId: req.user.id,
    onDone: async (url) => {
      P.setCompanyField(c.id, getSettings().col_ref_doc, url);
      await writeCompanyNow(c.id).catch(() => {});
      await announceRefDoc(company, url, req.user.id, owners);
    },
  });
  res.status(202).json({ job: jobOf(id) });
});

r.get('/:id/refdoc', (req, res) => {
  const c = loadCompany(req, res);
  if (!c) return;
  res.json({ job: latestJob(c.id) });
});

export default r;
