// Monthly KPIs, as in the tracker's "November KPIs" tab. A company's month is its tab's month ("November" tab = November).
//   KPI 1  placements: students placed, counted in the month of the company's confirmation date (else the company's month)
//          positions for which the process was conducted: openings of companies Hired & Closed or Rejected & Closed
//   KPI 2  % positions closed = placements of those closed companies / their openings
//   KPI 3  % hired companies = companies with at least one student hired / companies Hired & Closed, Rejected & Closed, In progress or Hold
//   KPI 4  profiles to hired % = placements / profiles shared (companies where profiles shared is filled)
// plus counts by status and the per-company round table (cleared / rejected in each round type).
import { all, getSettings } from './db.js';
import { canonicalStatus, roundsOf, STATUSES, CONFIRM_STATUSES, parseSheetDate } from './pipeline.js';
import { externalByMonth } from './placements.js';

const num = (v) => Number(String(v ?? '').match(/\d+(\.\d+)?/)?.[0] || 0);
export const NUMBER_COLS = { openings: 'No of Openings', applied: 'No of Students Applied', placed: 'No of Students Placed' };
const KPI3_STATUSES = ['Hired & Closed', 'Rejected & Closed', 'In progress', 'Hold'];

// round name → column of the round table (first match wins)
export const ROUND_TYPES = [
  ['Resume', /resume|shortlist|screening|profile/i],
  ['Telephonic', /tele|phone/i],
  ['Assignment', /assign|take.?home/i],
  ['Assessment', /assess|online test|aptitude|coding|written|test/i],
  ['GD', /group|\bgd\b/i],
  ['TR2', /tech\w*\s*(round)?\s*(2|ii|two)\b|\btr\s*2/i],
  ['TR1', /tech|\btr\s*1?\b|\btr$/i],
  ['Manager', /manag|\bmr\b|director|ceo|founder|cto/i],
  ['HR', /\bhr\b|human|culture|fit/i],
];
export const roundType = (name) => ROUND_TYPES.find(([, re]) => re.test(name))?.[0] || 'Other';

const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
const monthsBetween = (from, to) => {
  const out = [];
  let [y, m] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  while (y < ty || (y === ty && m <= tm)) { out.push(`${y}-${String(m).padStart(2, '0')}`); m++; if (m > 12) { m = 1; y++; } }
  return out.slice(0, 24);
};

/** Relevant / Irrelevant for a company row. The app writes its own column; most of the tracker uses its older
 *  'Relevent/irrelevent' column, which is read when the app's column is empty. */
const LEGACY_RELEVANCE = /^relev[ae]nt\s*\/\s*irrelev[ae]nt$/i;
export function relevanceOf(d, s) {
  let v = String(d[s.col_relevance] || '').trim();
  if (!v) { const key = Object.keys(d).find((h) => LEGACY_RELEVANCE.test(h.trim())); v = key ? String(d[key] || '').trim() : ''; }
  return /^irrel/i.test(v) ? 'Irrelevant' : /^rel/i.test(v) ? 'Relevant' : '';
}

export function companyFacts(c, s = getSettings()) {
  const d = JSON.parse(c.data_json || '{}');
  const std = canonicalStatus(c.status);
  const rounds = roundsOf(d);
  const types = {};
  for (const r of rounds.filter((x) => x.happened)) {
    const t = roundType(r.name);
    types[t] ||= { cleared: 0, rejected: 0, appeared: 0 };
    types[t].cleared += r.cleared || 0;
    types[t].rejected += r.rejected || 0;
    types[t].appeared += r.appeared || 0;
  }
  const confirmed = parseSheetDate(d[s.col_confirm_date]);
  const ex = String(d[s.col_exclusive] || '').trim();
  const f = {
    id: c.id, name: c.name, month: c.req_month, status: c.status || '', std: std || '', ase: c.ase || '',
    openings: num(d[NUMBER_COLS.openings]), applied: num(d[NUMBER_COLS.applied]), placed: num(d[NUMBER_COLS.placed]), profiles: num(d[s.col_profiles]),
    confirmedOn: confirmed ? `${confirmed.y}-${String(confirmed.m).padStart(2, '0')}-${String(confirmed.d).padStart(2, '0')}` : '',
    types,
    relevance: relevanceOf(d, s),
    exclusive: /^(y|yes|true|exclusive)/i.test(ex),
  };
  f.placementMonth = f.confirmedOn ? f.confirmedOn.slice(0, 7) : f.month;
  f.conversion = pct(f.placed, f.profiles || f.applied);
  return f;
}

function kpisOf(list, placedList = list) {
  const placed = placedList.reduce((n, c) => n + c.placed, 0);
  const conducted = list.filter((c) => CONFIRM_STATUSES.includes(c.std));
  const positions = conducted.reduce((n, c) => n + c.openings, 0);
  const placedClosed = conducted.reduce((n, c) => n + c.placed, 0);
  const kpi3Base = list.filter((c) => KPI3_STATUSES.includes(c.std));
  const hiredCos = kpi3Base.filter((c) => c.placed > 0 || c.std === 'Hired & Closed').length;
  const withProfiles = list.filter((c) => c.profiles > 0);
  const profiles = withProfiles.reduce((n, c) => n + c.profiles, 0);
  const placedFromProfiles = withProfiles.reduce((n, c) => n + c.placed, 0);
  return {
    companies: list.length,
    placements: placed,
    positions, processCompanies: conducted.length, placedClosed,
    kpi2: pct(placedClosed, positions),
    kpi3: pct(hiredCos, kpi3Base.length), hiredCompanies: hiredCos, kpi3Base: kpi3Base.length,
    kpi4: pct(placedFromProfiles, profiles), profiles, placedFromProfiles,
    byStatus: Object.fromEntries([...STATUSES, ''].map((st) => [st || 'No status', list.filter((c) => c.std === st).length]).filter(([, n]) => n)),
  };
}

/**
 * from / to: 'YYYY-MM' (requirement months). userId: one ASE's companies. status: only these statuses in the company table.
 * `detail`: include the company table (false for an ASE looking at the whole team).
 */
export function kpiReport({ from, to, userId = null, statuses = [], detail = true }) {
  const s = getSettings();
  const months = monthsBetween(from, to);
  let rows = all(
    `SELECT c.id, c.name, c.status, c.req_month, c.data_json,
       (SELECT group_concat(u.name, ', ') FROM company_owners o JOIN users u ON u.id = o.user_id WHERE o.company_id = c.id) AS ase
     FROM companies c WHERE c.in_sheet = 1
       ${userId ? 'AND EXISTS (SELECT 1 FROM company_owners o WHERE o.company_id = c.id AND o.user_id = ?)' : ''}
     ORDER BY c.req_month, c.name`,
    ...(userId ? [userId] : [])
  ).map((c) => companyFacts(c, s));
  const inRange = (m) => m >= from && m <= to;
  const everyone = rows;
  rows = rows.filter((c) => inRange(c.month));
  const projections = JSON.parse(s.kpi_projections || '{}');
  // external placements (uploaded CSV) are for the whole team, so not shown on one ASE's report
  const ext = userId ? null : externalByMonth();
  const perMonth = months.map((m) => ({
    month: m, ...kpisOf(rows.filter((c) => c.month === m), everyone.filter((c) => c.placementMonth === m)),
    projection: projections[m] || null, summary: monthSummary(rows.filter((c) => c.month === m)),
    external: ext ? ext.get(m) || 0 : null,
  }));
  const table = detail ? rows.filter((c) => !statuses.length || statuses.includes(c.std || 'No status')) : [];
  const usedTypes = ROUND_TYPES.map(([t]) => t).concat('Other').filter((t) => table.some((c) => c.types[t]));
  return {
    months, perMonth,
    total: { ...kpisOf(rows, everyone.filter((c) => inRange(c.placementMonth))), summary: monthSummary(rows), external: ext ? perMonth.reduce((n, x) => n + x.external, 0) : null },
    externalUploaded: !!ext,
    table, roundTypes: usedTypes, statuses: [...STATUSES, 'No status'],
  };
}

/**
 * The tracker's monthly summary tables.
 * `split`: rows (companies, exclusively for INT OFF, openings, relevant / irrelevant positions) for Hired/Rejected and Closed vs the rest.
 * `byStatus`: companies and openings per status group, and students placed.
 */
export function monthSummary(list) {
  const closed = list.filter((c) => ['Hired & Closed', 'Rejected & Closed'].includes(c.std));
  const rest = list.filter((c) => !['Hired & Closed', 'Rejected & Closed'].includes(c.std));
  const cos = (l) => l.length, opn = (l) => l.reduce((n, c) => n + c.openings, 0);
  const row = (label, pick, measure) => ({ label, closed: measure(closed.filter(pick)), rest: measure(rest.filter(pick)), total: measure(list.filter(pick)) });
  const any = () => true, ex = (c) => c.exclusive, irr = (c) => c.relevance === 'Irrelevant', rel = (c) => c.relevance === 'Relevant', unset = (c) => !c.relevance;
  const split = [
    row('No of companies', any, cos), row('Companies exclusively for INT OFF', ex, cos),
    row('No of openings', any, opn), row('Openings exclusively for INT OFF', ex, opn),
    row('Companies with irrelevant position', irr, cos), row('Openings with irrelevant position', irr, opn),
    row('Companies with relevant position', rel, cos), row('Openings with relevant position', rel, opn),
    row('Relevance not marked (companies)', unset, cos),
  ];
  const inProgress = ['Started', 'In progress', 'Process done'];
  const groups = [
    ['Yet to start', (c) => c.std === 'Not yet started' || !c.std],
    ['Hired and Closed', (c) => c.std === 'Hired & Closed'],
    ['Rejected and Closed', (c) => c.std === 'Rejected & Closed'],
    ['In progress', (c) => inProgress.includes(c.std) && !c.placed],
    ['Hired and in progress', (c) => inProgress.includes(c.std) && c.placed > 0],
    ['Hold', (c) => c.std === 'Hold'],
    ['Dropped', (c) => c.std === 'Drop'],
  ];
  const byStatus = groups.map(([label, f]) => ({ label, companies: list.filter(f).length, openings: opn(list.filter(f)) }));
  const placedCos = list.filter((c) => c.placed > 0);
  byStatus.push({ label: 'Students got placed', companies: placedCos.length, openings: placedCos.reduce((n, c) => n + c.placed, 0), placed: true });
  return { split, byStatus };
}
