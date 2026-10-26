// Deterministically renders Vanvas' app icon (a warm "V" mark) without
// external image dependencies. Output feeds `tauri icon`.
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SIZE = 1024;
const SS = 2; // supersampling factor
const pixels = new Uint8Array(SIZE * SIZE * 4);

const cream = [247, 242, 231];
const ink = [30, 42, 36];
const accent = [196, 84, 47];

function insideRoundRect(px, py, x, y, w, h, r) {
  if (px < x || py < y || px > x + w || py > y + h) return false;
  const cx = Math.min(Math.max(px, x + r), x + w - r);
  const cy = Math.min(Math.max(py, y + r), y + h - r);
  return (px - cx) ** 2 + (py - cy) ** 2 <= r * r;
}

function distanceToSegment(px, py, ax, ay, bx, by) {
  const abx = bx - ax;
  const aby = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / (abx * abx + aby * aby)));
  const x = ax + t * abx;
  const y = ay + t * aby;
  return Math.hypot(px - x, py - y);
}

function insideTriangle(px, py, ax, ay, bx, by, cx, cy) {
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

for (let y = 0; y < SIZE; y += 1) {
  for (let x = 0; x < SIZE; x += 1) {
    let bg = 0;
    let mark = 0;
    let dot = 0;
    for (let sy = 0; sy < SS; sy += 1) {
      for (let sx = 0; sx < SS; sx += 1) {
        const px = x + (sx + 0.5) / SS;
        const py = y + (sy + 0.5) / SS;
        if (!insideRoundRect(px, py, 16, 16, SIZE - 32, SIZE - 32, 220)) continue;
        bg += 1;
        const inV =
          distanceToSegment(px, py, 292, 300, 512, 724) < 58 ||
          distanceToSegment(px, py, 732, 300, 512, 724) < 58;
        if (inV) mark += 1;
        if ((px - 760) ** 2 + (py - 264) ** 2 < 44 ** 2) dot += 1;
      }
    }
    const samples = SS * SS;
    if (bg === 0) {
      pixels.set([0, 0, 0, 0], (y * SIZE + x) * 4);
      continue;
    }
    const bgA = bg / samples;
    const markA = mark / samples;
    const dotA = dot / samples;
    const alpha = bgA;
    const mix = (base, top, amount) => base * (1 - amount) + top * amount;
    let r = cream[0];
    let g = cream[1];
    let b = cream[2];
    r = mix(r, ink[0], markA / Math.max(bgA, 0.0001));
    g = mix(g, ink[1], markA / Math.max(bgA, 0.0001));
    b = mix(b, ink[2], markA / Math.max(bgA, 0.0001));
    r = mix(r, accent[0], dotA / Math.max(bgA, 0.0001));
    g = mix(g, accent[1], dotA / Math.max(bgA, 0.0001));
    b = mix(b, accent[2], dotA / Math.max(bgA, 0.0001));
    pixels.set([Math.round(r), Math.round(g), Math.round(b), Math.round(alpha * 255)], (y * SIZE + x) * 4);
  }
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let k = 0; k < 8; k += 1) {
      crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const body = Buffer.concat([typeBuf, data]);
  const out = Buffer.alloc(8 + data.length + 4);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), 8 + data.length);
  return out;
}

const raw = Buffer.alloc((SIZE * 4 + 1) * SIZE);
for (let y = 0; y < SIZE; y += 1) {
  raw[y * (SIZE * 4 + 1)] = 0;
  Buffer.from(pixels.buffer, y * SIZE * 4, SIZE * 4).copy(raw, y * (SIZE * 4 + 1) + 1);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // RGBA
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const target = join(root, "src-tauri", "icons");
mkdirSync(target, { recursive: true });
const output = join(target, "source.png");
writeFileSync(output, png);
console.log(`Wrote ${output}`);
