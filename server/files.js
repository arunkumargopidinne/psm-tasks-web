// Files attached to tasks. On a normal server they are saved on disk; on Vercel (no lasting disk) in the database.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { get, run, UPLOAD_DIR } from './db.js';
import { CLOUD } from './cloud.js';

const newName = (file) => crypto.randomBytes(16).toString('hex') + path.extname(file.originalname).slice(0, 10);
// Vercel: files are kept in the data sheet (every saved change is a row there), so they must stay small
export const MAX_FILE_MB = CLOUD ? 1 : 20;

/** multer storage: `filename` is the stored name in both cases. */
export const storage = {
  _handleFile(req, file, cb) {
    const filename = newName(file);
    if (!CLOUD) {
      const to = fs.createWriteStream(path.join(UPLOAD_DIR, filename));
      file.stream.pipe(to);
      to.on('error', cb);
      to.on('finish', () => cb(null, { filename, size: to.bytesWritten }));
      return;
    }
    const parts = [];
    file.stream.on('data', (d) => parts.push(d));
    file.stream.on('error', cb);
    file.stream.on('end', () => {
      try {
        const data = Buffer.concat(parts);
        run('INSERT INTO file_blobs(stored_name, data) VALUES (?, ?)', filename, data);
        cb(null, { filename, size: data.length });
      } catch (e) { cb(e); }
    });
  },
  _removeFile(req, file, cb) { if (file.filename) removeFile(file.filename); cb(null); },
};

export function removeFile(name) {
  if (CLOUD) run('DELETE FROM file_blobs WHERE stored_name = ?', name);
  else fs.rm(path.join(UPLOAD_DIR, name), { force: true }, () => {});
}

/** Send a stored file; `download` is the name to save it under (null = show it in the browser). */
export function sendStored(res, name, download = null) {
  if (!CLOUD) return download ? res.download(path.join(UPLOAD_DIR, name), download) : res.sendFile(path.join(UPLOAD_DIR, name));
  const f = get('SELECT data FROM file_blobs WHERE stored_name = ?', name);
  if (!f) return res.status(404).json({ error: 'File not found' });
  if (download) res.attachment(download);
  return res.send(Buffer.from(f.data));
}
