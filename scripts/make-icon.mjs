#!/usr/bin/env node
// The application icon, drawn from the same shapes the map uses. Committed as a
// generator rather than as a binary: an image nobody can re-make is an image
// nobody can review, and electron-builder needs a real square PNG (it converts
// to .ico/.icns itself — with no icon at all it falls back to the Electron one,
// and on macOS it cannot even do that, which is what killed the first release).
//
//   node scripts/make-icon.mjs [size]      → apps/desktop/build/icon.png
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SIZE = Number(process.argv[2] ?? 1024);
if (!Number.isInteger(SIZE) || SIZE < 256 || SIZE > 2048) {
  console.error("размер — целое от 256 до 2048");
  process.exit(1);
}

const INK = [15, 20, 23]; // the plate of the map, not the paper behind it
const EDGE = [92, 107, 114];
const CURRENT = [71, 155, 130]; // the node the lesson is about
const SUPPORT = [201, 162, 39]; // a settled one

const cx = SIZE / 2;
const hub = { x: cx, y: cx * 0.94, r: SIZE * 0.135, c: CURRENT };
const satellites = [
  { x: cx * 0.44, y: cx * 0.44, r: SIZE * 0.075, c: EDGE },
  { x: cx * 1.52, y: cx * 0.62, r: SIZE * 0.062, c: SUPPORT },
  { x: cx * 0.66, y: cx * 1.52, r: SIZE * 0.058, c: EDGE },
  { x: cx * 1.38, y: cx * 1.42, r: SIZE * 0.048, c: EDGE },
];
const radius = SIZE * 0.22; // plate corner rounding

const lerp = (a, b, t) => a + (b - a) * t;
const mix = (a, b, t) => a.map((v, i) => Math.round(lerp(v, b[i], t)));
const smooth = (edge, x) => {
  const t = Math.min(1, Math.max(0, x / edge + 0.5));
  return t * t * (3 - 2 * t);
};

/** Signed distance to a rounded square — one formula for the plate and for its
 * antialiased edge, no per-pixel branching. */
function plate(x, y) {
  const half = SIZE / 2 - SIZE * 0.04;
  const dx = Math.abs(x - cx) - (half - radius);
  const dy = Math.abs(y - cx) - (half - radius);
  const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  const inside = Math.min(Math.max(dx, dy), 0);
  return outside + inside - radius;
}

function segment(x, y, a, b) {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((x - a.x) * vx + (y - a.y) * vy) / (vx * vx + vy * vy)));
  return Math.hypot(x - (a.x + t * vx), y - (a.y + t * vy));
}

const rows = [];
for (let y = 0; y < SIZE; y++) {
  const row = Buffer.alloc(1 + SIZE * 4);
  for (let x = 0; x < SIZE; x++) {
    const p = { x: x + 0.5, y: y + 0.5 };
    const d = plate(p.x, p.y);
    if (d > 0.5) continue; // outside the plate stays transparent
    let color = mix(INK, [24, 32, 36], 1 - (p.y / SIZE)); // a shade of depth, top to bottom
    const alpha = smooth(1.5, -d);
    for (const s of satellites) {
      const edge = Math.hypot(p.x - s.x, p.y - s.y) - s.r;
      if (edge < 0.5) color = mix(color, s.c, smooth(1.5, -edge));
      const wire = segment(p.x, p.y, hub, s) - SIZE * 0.011;
      if (wire < 0.5) color = mix(color, EDGE, smooth(1.5, -wire) * 0.9);
    }
    const hubEdge = Math.hypot(p.x - hub.x, p.y - hub.y) - hub.r;
    if (hubEdge < 0.5) color = mix(color, hub.c, smooth(1.5, -hubEdge));
    const o = 1 + x * 4;
    row[o] = color[0];
    row[o + 1] = color[1];
    row[o + 2] = color[2];
    row[o + 3] = Math.round(alpha * 255);
  }
  rows.push(row);
}

// --- PNG: header, one IDAT of filtered scanlines, checksums. No dependency. ---
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; // bits per channel
ihdr[9] = 6; // RGBA
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(Buffer.concat(rows), { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);

const out = join(dirname(fileURLToPath(import.meta.url)), "..", "apps", "desktop", "build");
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "icon.png"), png);
console.log(`иконка ${SIZE}×${SIZE}: ${join(out, "icon.png")} (${(png.length / 1024).toFixed(0)} КБ)`);
