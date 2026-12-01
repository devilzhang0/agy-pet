import { unzipSync } from 'fflate';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, posix } from 'node:path';
import { PetManifestSchema } from './schemas.js';
import type { PetManifest } from './types.js';

const MAX_ZIP_BYTES = 25 * 1024 * 1024;
const CHUNK_TTL_MS = 5 * 60 * 1000;

interface PendingUpload {
  chunks: Map<number, Buffer>;
  createdAt: number;
}

const pendingUploads = new Map<string, PendingUpload>();

function purgeStaleUploads(): void {
  const now = Date.now();
  for (const [key, val] of pendingUploads.entries()) {
    if (now - val.createdAt > CHUNK_TTL_MS) {
      pendingUploads.delete(key);
    }
  }
}

export function stageZipChunk(uploadId: string, chunkIndex: number, base64Data: string): void {
  purgeStaleUploads();
  let entry = pendingUploads.get(uploadId);
  if (!entry) {
    entry = { chunks: new Map(), createdAt: Date.now() };
    pendingUploads.set(uploadId, entry);
  }
  const buf = Buffer.from(base64Data, 'base64');
  entry.chunks.set(chunkIndex, buf);
}

export function commitStagedZip(
  uploadId: string,
  totalChunks: number,
  destRootDir: string = join(homedir(), '.codex', 'pets'),
): PetManifest {
  const entry = pendingUploads.get(uploadId);
  if (!entry) {
    throw new Error('Upload session expired or not found.');
  }
  pendingUploads.delete(uploadId);

  const ordered: Buffer[] = [];
  let totalBytes = 0;
  for (let i = 0; i < totalChunks; i++) {
    const part = entry.chunks.get(i);
    if (!part) {
      throw new Error(`Missing upload chunk #${i}`);
    }
    totalBytes += part.length;
    if (totalBytes > MAX_ZIP_BYTES) {
      throw new Error('ZIP archive exceeds 25 MB safety limit.');
    }
    ordered.push(part);
  }

  return extractAndValidatePetZip(Buffer.concat(ordered), destRootDir);
}

export function extractAndValidatePetZip(
  zipBuffer: Buffer,
  destRootDir: string = join(homedir(), '.codex', 'pets'),
): PetManifest {
  if (zipBuffer.length === 0 || zipBuffer.length > MAX_ZIP_BYTES) {
    throw new Error('Invalid ZIP size (must be > 0 and <= 25 MB).');
  }

  const entries = unzipSync(new Uint8Array(zipBuffer));
  const normalizedFiles = new Map<string, Uint8Array>();
  let uncompTotal = 0;

  for (const [rawPath, bytes] of Object.entries(entries)) {
    const clean = posix.normalize(rawPath.replace(/\\/g, '/')).replace(/^\/+/, '');
    if (!clean || clean.endsWith('/') || clean.includes('..') || clean.includes('__MACOSX')) {
      continue;
    }
    uncompTotal += bytes.byteLength;
    if (uncompTotal > MAX_ZIP_BYTES * 2) {
      throw new Error('Uncompressed archive exceeds safety size limit.');
    }
    normalizedFiles.set(clean, bytes);
  }

  const manifestEntryPath = Array.from(normalizedFiles.keys()).find(
    (p) => p === 'pet.json' || (p.endsWith('/pet.json') && p.split('/').length <= 2),
  );
  if (!manifestEntryPath) {
    throw new Error('ZIP archive does not contain a valid pet.json at root or top-level folder.');
  }

  const prefix = manifestEntryPath.includes('/')
    ? `${manifestEntryPath.slice(0, manifestEntryPath.lastIndexOf('/') + 1)}`
    : '';

  const manifestBytes = normalizedFiles.get(manifestEntryPath);
  if (!manifestBytes) {
    throw new Error('Unable to read pet.json from archive.');
  }

  const rawJson = JSON.parse(Buffer.from(manifestBytes).toString('utf8')) as unknown;
  const parsed = PetManifestSchema.safeParse(rawJson);
  if (!parsed.success) {
    throw new Error(`Invalid pet.json format: ${parsed.error.issues[0]?.message ?? 'schema error'}`);
  }

  const manifest = parsed.data;
  const declaredSpriteName = basename(manifest.spritesheetPath);
  const candidateNames = [declaredSpriteName, 'spritesheet.webp', 'spritesheet.png'];

  let matchedSpriteKey: string | undefined;
  let finalSpriteName = declaredSpriteName;
  for (const cand of candidateNames) {
    const key = `${prefix}${cand}`;
    if (normalizedFiles.has(key)) {
      matchedSpriteKey = key;
      finalSpriteName = cand;
      break;
    }
  }

  if (!matchedSpriteKey) {
    throw new Error(
      `Spritesheet file (${declaredSpriteName} or spritesheet.webp/.png) not found next to pet.json.`,
    );
  }

  const spriteBytes = normalizedFiles.get(matchedSpriteKey);
  if (!spriteBytes || spriteBytes.byteLength < 32) {
    throw new Error('Spritesheet image file in ZIP is empty or corrupted.');
  }

  const targetPackDir = join(destRootDir, manifest.id);
  mkdirSync(targetPackDir, { recursive: true });

  const normalizedManifest: PetManifest = {
    ...manifest,
    spritesheetPath: finalSpriteName,
  };

  writeFileSync(
    join(targetPackDir, 'pet.json'),
    `${JSON.stringify(normalizedManifest, null, 2)}\n`,
    'utf8',
  );
  writeFileSync(join(targetPackDir, finalSpriteName), Buffer.from(spriteBytes));

  return normalizedManifest;
}
