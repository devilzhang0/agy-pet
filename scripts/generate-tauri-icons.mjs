#!/usr/bin/env node
/**
 * Generates valid 32-bit RGBA `icon.png` (128x128) and `icon.ico` (embedded PNG)
 * required by `tauri-build` on Windows.
 */

import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const body = Buffer.concat([t, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function createIconPng(size) {
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size, 0);
  for (let y = 0; y < size; y++) {
    raw[y * stride] = 0;
    for (let x = 0; x < size; x++) {
      const off = y * stride + 1 + x * 4;
      const inBody = x >= 20 && x < size - 20 && y >= 24 && y < size - 20;
      const inScreen = x >= 32 && x < size - 32 && y >= 38 && y < size - 42;
      const inEye =
        y >= 48 &&
        y < 66 &&
        ((x >= 42 && x < 56) || (x >= size - 56 && x < size - 42));
      if (inEye) {
        raw[off] = 56;
        raw[off + 1] = 189;
        raw[off + 2] = 248;
        raw[off + 3] = 255;
      } else if (inScreen) {
        raw[off] = 15;
        raw[off + 1] = 23;
        raw[off + 2] = 42;
        raw[off + 3] = 255;
      } else if (inBody) {
        raw[off] = 59;
        raw[off + 1] = 130;
        raw[off + 2] = 246;
        raw[off + 3] = 255;
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function wrapPngInIco(pngBuf) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);

  const entry = Buffer.alloc(16);
  entry[0] = 0; // 256px or PNG-sized
  entry[1] = 0;
  entry[2] = 0;
  entry[3] = 0;
  entry.writeUInt16LE(1, 4);
  entry.writeUInt16LE(32, 6);
  entry.writeUInt32LE(pngBuf.length, 8);
  entry.writeUInt32LE(22, 12);

  return Buffer.concat([header, entry, pngBuf]);
}

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const iconsDir = join(rootDir, 'packages', 'desktop', 'src-tauri', 'icons');
mkdirSync(iconsDir, { recursive: true });

const png128 = createIconPng(128);
writeFileSync(join(iconsDir, 'icon.png'), png128);
writeFileSync(join(iconsDir, 'icon.ico'), wrapPngInIco(png128));
console.log('Generated RGBA Tauri application icons.');
