#!/usr/bin/env node
/**
 * Generates Codex v2 extended sprite sheets (1536x2288, 8 cols x 11 rows, 192x208 per cell)
 * for built-in starter pets (`cyber-bot` and `pixel-neko`) plus the plugin SVG logo.
 * Rows 0..8: 9 animation states; Rows 9..10: 16 clockwise cursor gaze directions.
 */

import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CELL_W = 192;
const CELL_H = 208;
const COLS = 8;
const ROWS = 11;
const SHEET_W = CELL_W * COLS;
const SHEET_H = CELL_H * ROWS;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, crcInput, crcBuf]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const compressed = deflateSync(raw, { level: 6 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function fillRect(rgba, ox, oy, rx, ry, rw, rh, color) {
  const [r, g, b, a = 255] = color;
  for (let y = Math.max(0, ry); y < Math.min(CELL_H, ry + rh); y++) {
    for (let x = Math.max(0, rx); x < Math.min(CELL_W, rx + rw); x++) {
      const idx = ((oy + y) * SHEET_W + (ox + x)) * 4;
      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = a;
    }
  }
}

function computeGazeOffset(row, col, maxX, maxY) {
  const sector = (row - 9) * 8 + col;
  const angle = (sector / 16) * Math.PI * 2 - Math.PI / 2;
  return {
    gx: Math.round(Math.cos(angle) * maxX),
    gy: Math.round(Math.sin(angle) * maxY),
  };
}

function renderBotCell(rgba, row, col, ox, oy) {
  const isGaze = row >= 9;
  const bob = !isGaze && row === 4
    ? -Math.abs(Math.sin((col / 8) * Math.PI) * 26)
    : (!isGaze && col % 2 !== 0 ? -4 : 0);
  const shiftX = row === 1 ? (col % 4) * 3 : row === 2 ? -(col % 4) * 3 : 0;
  const bx = Math.round(48 + shiftX);
  const by = Math.round(64 + bob);

  const bodyColor = row === 5 ? [239, 68, 68, 255] : [59, 130, 246, 255];
  const darkBorder = [30, 41, 59, 255];
  const screenBg = [15, 23, 42, 255];
  const glow = row === 5 ? [254, 202, 202, 255] : row === 7 ? [52, 211, 153, 255] : [56, 189, 248, 255];

  fillRect(rgba, ox, oy, 60, 182, 72, 10, [15, 23, 42, 95]);
  fillRect(rgba, ox, oy, bx + 42, by - 22, 12, 22, darkBorder);
  fillRect(rgba, ox, oy, bx + 38, by - 32, 20, 12, (!isGaze && col % 2 !== 0) ? [250, 204, 21, 255] : glow);

  fillRect(rgba, ox, oy, bx, by, 96, 84, darkBorder);
  fillRect(rgba, ox, oy, bx + 6, by + 6, 84, 72, bodyColor);
  fillRect(rgba, ox, oy, bx + 14, by + 16, 68, 44, screenBg);

  drawBotFace(rgba, ox, oy, bx, by, row, col, glow);
  drawBotLimbs(rgba, ox, oy, bx, by, row, col, darkBorder, glow);
}

function drawBotFace(rgba, ox, oy, bx, by, row, col, glow) {
  if (row >= 9) {
    const { gx, gy } = computeGazeOffset(row, col, 7, 5);
    fillRect(rgba, ox, oy, bx + 24 + gx, by + 26 + gy, 14, 16, glow);
    fillRect(rgba, ox, oy, bx + 58 + gx, by + 26 + gy, 14, 16, glow);
    fillRect(rgba, ox, oy, bx + 28 + gx, by + 30 + gy, 5, 5, [255, 255, 255, 255]);
    fillRect(rgba, ox, oy, bx + 62 + gx, by + 30 + gy, 5, 5, [255, 255, 255, 255]);
    return;
  }
  if (row === 0 && col === 7) {
    fillRect(rgba, ox, oy, bx + 24, by + 36, 16, 4, glow);
    fillRect(rgba, ox, oy, bx + 56, by + 36, 16, 4, glow);
    return;
  }
  if (row === 5) {
    fillRect(rgba, ox, oy, bx + 24, by + 28, 14, 14, [248, 113, 113, 255]);
    fillRect(rgba, ox, oy, bx + 58, by + 28, 14, 14, [248, 113, 113, 255]);
    fillRect(rgba, ox, oy, bx + 36, by + 48, 24, 6, [248, 113, 113, 255]);
    return;
  }
  const eyeOffset = row === 1 ? 4 : row === 2 ? -4 : 0;
  fillRect(rgba, ox, oy, bx + 24 + eyeOffset, by + 26, 14, 16, glow);
  fillRect(rgba, ox, oy, bx + 58 + eyeOffset, by + 26, 14, 16, glow);
  if (row === 4 || row === 3) {
    fillRect(rgba, ox, oy, bx + 36, by + 48, 24, 6, [250, 204, 21, 255]);
  } else if (row === 8) {
    fillRect(rgba, ox, oy, bx + 20, by + 22, 22, 22, [250, 204, 21, 90]);
    fillRect(rgba, ox, oy, bx + 54, by + 22, 22, 22, [250, 204, 21, 90]);
  }
}

function drawBotLimbs(rgba, ox, oy, bx, by, row, col, darkBorder, glow) {
  const legStep = (row === 1 || row === 2 || row === 7) ? (col % 2 === 0 ? -8 : 8) : 0;
  fillRect(rgba, ox, oy, bx + 20, by + 84, 18, 22 + legStep, darkBorder);
  fillRect(rgba, ox, oy, bx + 58, by + 84, 18, 22 - legStep, darkBorder);

  const rightArmY = (row === 3 || row === 4) ? by + 4 - (col % 2) * 12 : by + 32;
  fillRect(rgba, ox, oy, bx - 14, by + 32, 14, 26, darkBorder);
  fillRect(rgba, ox, oy, bx + 96, rightArmY, 14, 26, darkBorder);

  if (row === 6) {
    fillRect(rgba, ox, oy, bx + 104, by - 18, 12, 20, [250, 204, 21, 255]);
    fillRect(rgba, ox, oy, bx + 104, by + 8, 12, 8, [250, 204, 21, 255]);
  } else if (row === 8) {
    fillRect(rgba, ox, oy, bx + 24, by + 68, 48, 18, [254, 243, 199, 255]);
  } else if (row === 7 && col % 2 === 0) {
    fillRect(rgba, ox, oy, bx - 22, by + 10, 10, 10, glow);
    fillRect(rgba, ox, oy, bx + 108, by + 10, 10, 10, glow);
  }
}

const NEKO_BASE_HEAD = [
  '..OO........OO..',
  '.OAAO......OAAO.',
  '.OAAOOOOOOOOAAO.',
  'OAAAAAAAAAAAAAAO',
  'OAAWWWWAAWWWWAAO',
  'OAAWWWWAAWWWWAAO',
  'OAAAAAAAAAAAAAAO',
  'OAAAPPOOOOPPAAAO',
  '.OAAAAWWWWAAAAO.',
  '..OOOOOOOOOOOO..',
];

function drawPixelGrid(rgba, ox, oy, gridX, gridY, scale, pattern, palette) {
  for (let py = 0; py < pattern.length; py++) {
    const line = pattern[py];
    for (let px = 0; px < line.length; px++) {
      const ch = line[px];
      if (ch === '.' || !palette[ch]) continue;
      fillRect(rgba, ox, oy, gridX + px * scale, gridY + py * scale, scale, scale, palette[ch]);
    }
  }
}

function renderNekoCell(rgba, row, col, ox, oy) {
  const isGaze = row >= 9;
  const jump = !isGaze && row === 4
    ? -Math.abs(Math.sin((col / 8) * Math.PI) * 28)
    : (!isGaze && col % 2 !== 0 ? -4 : 0);
  const bx = 48 + (row === 1 ? (col % 4) * 2 : row === 2 ? -(col % 4) * 2 : 0);
  const by = Math.round(58 + jump);

  const mainFur = row === 5 ? [251, 146, 60, 255] : [249, 115, 22, 255];
  const pupilColor = row === 5 ? [220, 38, 38, 255] : [28, 25, 23, 255];
  const palette = {
    O: [41, 37, 36, 255],
    A: mainFur,
    W: [255, 251, 235, 255],
    P: [244, 114, 182, 255],
  };

  fillRect(rgba, ox, oy, 58, 182, 76, 10, [28, 25, 23, 90]);
  drawPixelGrid(rgba, ox, oy, bx, by, 6, NEKO_BASE_HEAD, palette);

  const { gx, gy } = isGaze ? computeGazeOffset(row, col, 5, 4) : { gx: 0, gy: 0 };
  fillRect(rgba, ox, oy, bx + 22 + gx, by + 26 + gy, 10, 10, pupilColor);
  fillRect(rgba, ox, oy, bx + 58 + gx, by + 26 + gy, 10, 10, pupilColor);

  fillRect(rgba, ox, oy, bx + 18, by + 60, 60, 46, palette.O);
  fillRect(rgba, ox, oy, bx + 24, by + 64, 48, 38, mainFur);
  fillRect(rgba, ox, oy, bx + 34, by + 68, 28, 28, palette.W);

  const tailSwing = (!isGaze && col % 2 !== 0) ? 8 : -8;
  fillRect(rgba, ox, oy, bx + 78, by + 66 + tailSwing, 22, 12, mainFur);
  const step = (row === 1 || row === 2 || row === 7) ? (col % 2 === 0 ? -6 : 6) : 0;
  fillRect(rgba, ox, oy, bx + 24, by + 106, 16, 16 + step, palette.W);
  fillRect(rgba, ox, oy, bx + 56, by + 106, 16, 16 - step, palette.W);

  if (row === 3 || row === 4) {
    fillRect(rgba, ox, oy, bx + 78, by + 34, 16, 16, [244, 63, 94, 255]);
  } else if (row === 8) {
    fillRect(rgba, ox, oy, bx + 26, by + 84, 44, 16, [186, 230, 253, 255]);
  }
}

function generatePetPack(outDir, id, displayName, description, renderer) {
  mkdirSync(outDir, { recursive: true });
  const rgba = Buffer.alloc(SHEET_W * SHEET_H * 4, 0);
  for (let row = 0; row < ROWS; row++) {
    for (let col = 0; col < COLS; col++) {
      renderer(rgba, row, col, col * CELL_W, row * CELL_H);
    }
  }
  const pngBuffer = encodePng(SHEET_W, SHEET_H, rgba);
  writeFileSync(join(outDir, 'spritesheet.png'), pngBuffer);
  const manifest = {
    id,
    displayName,
    description,
    spritesheetPath: 'spritesheet.png',
    spriteVersionNumber: 2,
  };
  writeFileSync(join(outDir, 'pet.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

function generateLogoSvg(filePath) {
  mkdirSync(dirname(filePath), { recursive: true });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
  <rect x="24" y="34" width="80" height="68" rx="14" fill="#3B82F6" stroke="#1E293B" stroke-width="6"/>
  <rect x="34" y="46" width="60" height="38" rx="8" fill="#0F172A"/>
  <rect x="44" y="56" width="12" height="14" rx="3" fill="#38BDF8"/>
  <rect x="72" y="56" width="12" height="14" rx="3" fill="#38BDF8"/>
  <rect x="58" y="16" width="12" height="18" fill="#1E293B"/>
  <circle cx="64" cy="16" r="8" fill="#FACC15" stroke="#1E293B" stroke-width="4"/>
  <rect x="52" y="74" width="24" height="5" rx="2" fill="#34D399"/>
</svg>\n`;
  writeFileSync(filePath, svg, 'utf8');
}

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
generatePetPack(
  join(rootDir, 'plugin', 'pets', 'cyber-bot'),
  'cyber-bot',
  'Cyber Bot',
  'Built-in Antigravity pixel robot companion with 9 states & 16-way gaze tracking.',
  renderBotCell,
);
generatePetPack(
  join(rootDir, 'plugin', 'pets', 'pixel-neko'),
  'pixel-neko',
  'Pixel Neko',
  'Built-in cheerful orange pixel cat companion with 16-way gaze tracking.',
  renderNekoCell,
);
generateLogoSvg(join(rootDir, 'plugin', 'assets', 'logo.svg'));
console.log('Generated Codex v2 (1536x2288, 11-row) default pet packs and logo.');
