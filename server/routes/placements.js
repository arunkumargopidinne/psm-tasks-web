import { Router } from 'express';
import multer from 'multer';
import { all } from '../db.js';
import { requireRole } from '../auth.js';
import { isStaff } from '../taskService.js';
import * as P from '../pipeline.js';
import { kpiReport } from '../kpis.js';
import { importPlacements, lastImport, placementsIn, writePlacementsTab, sheetCopyInfo } from '../placements.js';

const r = Router();
const csvUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } });
const SOURCES = ['NxtWave opportunity', 'Off campus', 'College placement'];

// Staff and ASEs (mentors only see their tasks)
r.use((req, res, next) => (isStaff(req.user) || req.user.role === 'employee' ? next() : res.status(403).json({ error: 'You do not have permission for this' })));

/** ?from=YYYY-MM&to=YYYY-MM: placements per month, internal (KPI 1, tracker companies) and external (uploaded list). */
r.get('/', (req, res) => {
  const cur = P.isoDay(0).slice(0, 7);
  const ok = (v) => /^\d{4}-\d{2}$/.test(v || '');
  const allMonths = all('SELECT DISTINCT month AS m FROM external_placements ORDER BY m').map((x) => x.m);
  // default: the last 12 months (from the first uploaded month, if later)
  const [cy, cm] = cur.split('-').map(Number);
  const yearAgo = cm === 12 ? `${cy}-01` : `${cy - 1}-${String(cm + 1).padStart(2, '0')}`;
  const from = ok(req.query.from) ? req.query.from : allMonths[0] && allMonths[0] > yearAgo ? (allMonths[0] < cur ? allMonths[0] : cur) : yearAgo;
  const to = ok(req.query.to) && req.query.to >= from ? req.query.to : (cur >= from ? cur : from);
  const report = kpiReport({ from, to, detail: false });
  const students = placementsIn(from, report.months.at(-1)); // at most 24 months
  const sources = [...SOURCES, ...new Set(students.map((s) => s.source).filter((s) => !SOURCES.includes(s)))];
  const months = report.months.map((m) => {
    const list = students.filter((s) => s.month === m);
    const internal = report.perMonth.find((x) => x.month === m)?.placements || 0;
    return { month: m, internal, external: list.length, total: internal + list.length, bySource: Object.fromEntries(sources.map((src) => [src, list.filter((s) => s.source === src).length])) };
  });
  const sum = (k) => months.reduce((n, x) => n + x[k], 0);
  res.json({
    from, to, months, sources,
    total: { internal: sum('internal'), external: sum('external'), total: sum('total'), bySource: Object.fromEntries(sources.map((src) => [src, students.filter((s) => s.source === src).length])) },
    students, lastImport: lastImport(), sheetCopy: sheetCopyInfo(), availableMonths: allMonths, canImport: isStaff(req.user),
  });
});

/** Admin / Ops: upload the "All Placed Students" CSV (replaces the list). */
r.post('/import', requireRole('admin', 'ops'), csvUpload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Choose the CSV file' });
  const result = importPlacements(req.file.buffer.toString('utf8'), req.user.id);
  res.json({ ...result, ...(await writePlacementsTab()) }); // also into the tracker's Placements tab
});

/** Admin / Ops: write the current list to the tracker's Placements tab again. */
r.post('/write-sheet', requireRole('admin', 'ops'), async (req, res) => {
  const out = await writePlacementsTab();
  if (out.sheet === 'off') return res.status(400).json({ error: 'Writing to the tracker sheet is not set up (Google service account and spreadsheet).' });
  if (out.sheet === 'failed') return res.status(502).json({ error: `Could not write the Placements tab: ${out.error}` });
  res.json(out);
});

export default r;
