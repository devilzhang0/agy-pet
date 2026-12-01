import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, normalize, resolve, sep } from 'node:path';
import { PetManifestSchema } from './schemas.js';
import type { PetPackInfo } from './types.js';

interface ScanTarget {
  dir: string;
  source: PetPackInfo['source'];
}

export function isSafeRelativeAsset(baseDir: string, relativeFile: string): boolean {
  if (relativeFile.includes('..') || relativeFile.includes('/') || relativeFile.includes('\\')) {
    const resolvedBase = resolve(baseDir);
    const resolvedTarget = resolve(baseDir, normalize(relativeFile));
    return resolvedTarget.startsWith(`${resolvedBase}${sep}`);
  }
  return true;
}

function loadSinglePetPack(
  packDir: string,
  source: PetPackInfo['source'],
  daemonBaseUrl: string,
): PetPackInfo | null {
  const manifestFile = join(packDir, 'pet.json');
  if (!existsSync(manifestFile)) return null;

  try {
    const raw = JSON.parse(readFileSync(manifestFile, 'utf8')) as unknown;
    const parsed = PetManifestSchema.safeParse(raw);
    if (!parsed.success) return null;

    const manifest = parsed.data;
    if (!isSafeRelativeAsset(packDir, manifest.spritesheetPath)) return null;

    let spriteFile = manifest.spritesheetPath;
    if (!existsSync(join(packDir, spriteFile))) {
      const fallbacks = ['spritesheet.webp', 'spritesheet.png'];
      const found = fallbacks.find((candidate) => existsSync(join(packDir, candidate)));
      if (!found) return null;
      spriteFile = found;
    }

    const safeFileName = basename(spriteFile);
    return {
      ...manifest,
      spritesheetPath: safeFileName,
      source,
      directoryPath: packDir,
      spriteUrl: `${daemonBaseUrl}/pets/${encodeURIComponent(manifest.id)}/${encodeURIComponent(safeFileName)}`,
    };
  } catch (err) {
    console.error(`[PetRegistry] Failed reading pet pack at ${packDir}:`, err);
    return null;
  }
}

export function discoverPetPacks(
  pluginRoot: string,
  dataDir: string,
  daemonBaseUrl: string,
  codexDir: string = join(homedir(), '.codex', 'pets'),
): PetPackInfo[] {
  const targets: ScanTarget[] = [
    { dir: join(pluginRoot, 'pets'), source: 'builtin' },
    { dir: codexDir, source: 'codex' },
    { dir: join(dataDir, 'pets'), source: 'custom' },
  ];

  const byId = new Map<string, PetPackInfo>();
  for (const target of targets) {
    if (!existsSync(target.dir)) continue;
    try {
      const entries = readdirSync(target.dir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const pack = loadSinglePetPack(join(target.dir, entry.name), target.source, daemonBaseUrl);
        if (pack) {
          byId.set(pack.id, pack);
        }
      }
    } catch (err) {
      console.error(`[PetRegistry] Error scanning directory ${target.dir}:`, err);
    }
  }
  return Array.from(byId.values());
}
