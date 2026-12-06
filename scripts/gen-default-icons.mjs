// Generates the default (placeholder-free) installer icons used by the prebuilt runtime and templates.
// Usage: node scripts/gen-default-icons.mjs
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const targets = [
  path.join(root, 'packages', 'runtime', 'icons'),
  path.join(root, 'templates', 'react', 'src-tauri', 'icons'),
  path.join(root, 'templates', 'futuristic-3d', 'src-tauri', 'icons'),
  path.join(root, 'templates', 'svelte', 'src-tauri', 'icons'),
  path.join(root, 'templates', 'vue', 'src-tauri', 'icons'),
  path.join(root, 'templates', 'vanilla', 'src-tauri', 'icons'),
];

const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};

function distRoundedRect(x, y, half, radius) {
  const qx = Math.abs(x) - (half - radius);
  const qy = Math.abs(y) - (half - radius);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
}

function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function render(size) {
  const ss = 4;
  const px = Buffer.alloc(size * size * 4);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      let r = 0,
        g = 0,
        b = 0,
        a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          // coordinates in [-1, 1]
          const x = ((i + (sx + 0.5) / ss) / size) * 2 - 1;
          const y = ((j + (sy + 0.5) / ss) / size) * 2 - 1;
          if (distRoundedRect(x, y, 0.92, 0.38) > 0) continue;
          const t = (x + y + 2) / 4;
          let cr = 99 + (168 - 99) * t;
          let cg = 102 + (85 - 102) * t;
          let cb = 241 + (247 - 241) * t;
          // down arrow + tray glyph
          const w = 0.085;
          const onGlyph =
            segDist(x, y, 0, -0.5, 0, 0.18) < w ||
            segDist(x, y, -0.3, -0.12, 0, 0.18) < w ||
            segDist(x, y, 0.3, -0.12, 0, 0.18) < w ||
            segDist(x, y, -0.46, 0.52, 0.46, 0.52) < w ||
            segDist(x, y, -0.46, 0.34, -0.46, 0.52) < w ||
            segDist(x, y, 0.46, 0.34, 0.46, 0.52) < w;
          if (onGlyph) {
            cr = cg = cb = 255;
          }
          r += cr;
          g += cg;
          b += cb;
          a += 255;
        }
      }
      const n = ss * ss;
      const o = (j * size + i) * 4;
      const cover = a / (255 * n);
      px[o] = cover ? Math.round(r / (cover * n)) : 0;
      px[o + 1] = cover ? Math.round(g / (cover * n)) : 0;
      px[o + 2] = cover ? Math.round(b / (cover * n)) : 0;
      px[o + 3] = Math.round(cover * 255);
    }
  }
  return px;
}

function png(size) {
  const px = render(size);
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function ico(sizes) {
  const images = sizes.map((s) => ({ s, data: png(s) }));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = 6 + images.length * 16;
  const dir = images.map(({ s, data }) => {
    const e = Buffer.alloc(16);
    e[0] = s >= 256 ? 0 : s;
    e[1] = s >= 256 ? 0 : s;
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    return e;
  });
  return Buffer.concat([header, ...dir, ...images.map((i) => i.data)]);
}

function icns() {
  const entries = [
    ['ic07', png(128)],
    ['ic08', png(256)],
  ].map(([type, data]) => {
    const h = Buffer.alloc(8);
    h.write(type, 0, 'ascii');
    h.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([h, data]);
  });
  const total = 8 + entries.reduce((n, e) => n + e.length, 0);
  const head = Buffer.alloc(8);
  head.write('icns', 0, 'ascii');
  head.writeUInt32BE(total, 4);
  return Buffer.concat([head, ...entries]);
}

const files = {
  '32x32.png': png(32),
  '128x128.png': png(128),
  '128x128@2x.png': png(256),
  'icon.png': png(512),
  'icon.ico': ico([16, 24, 32, 48, 64, 128, 256]),
  'icon.icns': icns(),
};

for (const dir of targets) {
  if (!fs.existsSync(path.dirname(dir))) continue;
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, data] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), data);
  console.log(`wrote icons -> ${path.relative(root, dir)}`);
}
