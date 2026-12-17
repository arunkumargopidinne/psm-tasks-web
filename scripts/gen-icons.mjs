// Generates the PWA PNG icons (indigo tile with a white check mark) with no image libraries.
import fs from 'node:fs';
import zlib from 'node:zlib';

function png(size, file, { padding = 0 } = {}) {
  const bg = [79, 70, 229], fg = [255, 255, 255];
  const raw = Buffer.alloc((size * 3 + 1) * size);
  const s = size, p = padding * s;
  const pts = [[0.28, 0.52], [0.44, 0.67], [0.73, 0.36]].map(([x, y]) => [p + x * (s - 2 * p), p + y * (s - 2 * p)]);
  const w = 0.075 * (s - 2 * p);
  const segDist = (x, y, [ax, ay], [bx, by]) => {
    const dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(x - ax - t * dx, y - ay - t * dy);
  };
  for (let y = 0; y < s; y++) {
    raw[y * (s * 3 + 1)] = 0;
    for (let x = 0; x < s; x++) {
      const d = Math.min(segDist(x + 0.5, y + 0.5, pts[0], pts[1]), segDist(x + 0.5, y + 0.5, pts[1], pts[2]));
      const a = Math.max(0, Math.min(1, w - d + 0.5)); // anti-aliased edge
      const o = y * (s * 3 + 1) + 1 + x * 3;
      for (let c = 0; c < 3; c++) raw[o + c] = Math.round(bg[c] * (1 - a) + fg[c] * a);
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(s, 0); ihdr.writeUInt32BE(s, 4); ihdr[8] = 8; ihdr[9] = 2;
  fs.writeFileSync(file, Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]));
}
const out = new URL('../client/public/', import.meta.url);
png(192, new URL('icon-192.png', out));
png(512, new URL('icon-512.png', out));
png(512, new URL('icon-maskable-512.png', out), { padding: 0.1 });
png(180, new URL('apple-touch-icon.png', out));
console.log('Icons written to client/public/');
