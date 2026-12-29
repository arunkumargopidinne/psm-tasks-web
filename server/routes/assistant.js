import { Router } from 'express';
import multer from 'multer';
import { requireRole } from '../auth.js';
import { ask, listDocs, addDoc, removeDoc, docText, docRoom } from '../assistant.js';
import { aiStatus } from '../ai.js';
import { trackerText } from '../sheetData.js';

// "Ask PSM": admins and the Ops team only
const r = Router();
r.use(requireRole('admin', 'ops'));
// Vercel refuses request bodies over 4.5 MB
const DOC_MB = process.env.VERCEL ? 4 : 5;
const docUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: DOC_MB * 1024 * 1024, files: 1 } });

r.get('/', async (req, res) => {
  const t = await trackerText();
  res.json({ docs: listDocs(), room: docRoom(), ai: aiStatus().order.filter((p) => !p.rejected).map((p) => p.name), sheet: { tabs: t.tabs, at: t.at, error: t.parts?.length ? null : t.error } });
});

r.post('/ask', async (req, res) => {
  try {
    res.json(await ask(req.body?.question, req.body?.history));
  } catch (e) {
    if (e.status) throw e;
    console.warn('[assistant]', e.message);
    res.status(502).json({ error: `The assistant could not answer just now: ${e.message.slice(0, 300)}` });
  }
});

const takeDoc = (req, res, next) => docUpload.single('file')(req, res, (err) => (err?.code === 'LIMIT_FILE_SIZE' ? res.status(413).json({ error: `File too large (max ${DOC_MB} MB)` }) : next(err)));
r.post('/docs', takeDoc, async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Choose a file' });
  const name = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
  let text;
  try { text = await docText(name, req.file.buffer); } catch (e) { return res.status(400).json({ error: e.message }); }
  addDoc(String(req.body?.title || '').trim() || name, text, req.user.id);
  res.status(201).json({ docs: listDocs(), room: docRoom() });
});

r.delete('/docs/:id', (req, res) => { removeDoc(Number(req.params.id)); res.json({ docs: listDocs(), room: docRoom() }); });

export default r;
