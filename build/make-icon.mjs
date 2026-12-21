import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ -1) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(size, renderPixel) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter None
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = renderPixel(x, y, size);
      const p = rowStart + 1 + x * 4;
      raw[p] = r; raw[p + 1] = g; raw[p + 2] = b; raw[p + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; // RGBA
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })), pngChunk('IEND', Buffer.alloc(0))]);
}

function roundedBoxDist(px, py, cx, cy, hw, hh, r) {
  const dx = Math.abs(px - cx) - (hw - r);
  const dy = Math.abs(py - cy) - (hh - r);
  const ox = Math.max(dx, 0);
  const oy = Math.max(dy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(dx, dy), 0) - r;
}

function segDist(px, py, x1, y1, x2, y2) {
  const vx = x2 - x1;
  const vy = y2 - y1;
  const len2 = vx * vx + vy * vy || 1;
  const t = Math.max(0, Math.min(1, ((px - x1) * vx + (py - y1) * vy) / len2));
  return Math.hypot(px - (x1 + t * vx), py - (y1 + t * vy));
}

function renderIconPixel(x, y, size) {
  const nx = (x + 0.5) / size;
  const ny = (y + 0.5) / size;
  const d = roundedBoxDist(nx, ny, 0.5, 0.5, 0.44, 0.44, 0.16);
  const aa = 1.5 / size;
  if (d > aa) return [0, 0, 0, 0];
  const bgAlpha = Math.max(0, Math.min(1, 1 - d / aa));

  // 따뜻한 점토 블루 그라데이션 (좌상단 조명)
  const gT = Math.max(0, Math.min(1, (nx * 0.45 + ny * 0.75)));
  let r = 92 + (37 - 92) * gT;
  let g = 160 + (104 - 160) * gT;
  let b = 255 + (207 - 255) * gT;

  // 상단 안쪽 하이라이트 림
  if (d > -0.045 && ny < 0.45) {
    const rim = Math.max(0, 1 - ny / 0.45) * 0.22;
    r = r + (255 - r) * rim;
    g = g + (255 - g) * rim;
    b = b + (255 - b) * rim;
  }

  // 중앙 흰색 봉투 아이콘
  const envOut = roundedBoxDist(nx, ny, 0.5, 0.51, 0.24, 0.17, 0.04);
  const envStroke = Math.max(0.022, 1.3 / size);
  const borderD = Math.abs(envOut);
  const v1 = segDist(nx, ny, 0.28, 0.39, 0.5, 0.54);
  const v2 = segDist(nx, ny, 0.72, 0.39, 0.5, 0.54);
  const minLine = Math.min(borderD, v1, v2);

  // 부드러운 흰색 봉투 면 + 뚜렷한 테두리
  if (envOut < 0) {
    r = r * 0.18 + 255 * 0.82;
    g = g * 0.18 + 255 * 0.82;
    b = b * 0.18 + 255 * 0.82;
    if (Math.min(v1, v2) < envStroke * 0.9) {
      r = 42; g = 112; b = 220;
    }
  } else if (minLine < envStroke * 0.7) {
    r = 255; g = 255; b = 255;
  }

  return [Math.round(Math.max(0, Math.min(255, r))), Math.round(Math.max(0, Math.min(255, g))), Math.round(Math.max(0, Math.min(255, b))), Math.round(bgAlpha * 255)];
}

function buildIco(pngBuffers) {
  const count = pngBuffers.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // ICO
  header.writeUInt16LE(count, 4);

  let offset = 6 + count * 16;
  const entries = [];
  for (const { size, buf } of pngBuffers) {
    const e = Buffer.alloc(16);
    e[0] = size >= 256 ? 0 : size;
    e[1] = size >= 256 ? 0 : size;
    e[2] = 0; e[3] = 0;
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(buf.length, 8);
    e.writeUInt32LE(offset, 12);
    entries.push(e);
    offset += buf.length;
  }
  return Buffer.concat([header, ...entries, ...pngBuffers.map(p => p.buf)]);
}

const sizes = [16, 32, 48, 64, 256];
const pngs = sizes.map(size => ({ size, buf: encodePng(size, renderIconPixel) }));
const iconPng = pngs[pngs.length - 1].buf;
const iconIco = buildIco(pngs);

fs.writeFileSync(path.join(HERE, 'icon.png'), iconPng);
fs.writeFileSync(path.join(HERE, 'icon.ico'), iconIco);
console.log(`아이콘 생성 완료: icon.png (${iconPng.length}B), icon.ico (${iconIco.length}B)`);
