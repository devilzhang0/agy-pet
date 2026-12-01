#!/usr/bin/env node
/**
 * Packages a self-contained plugin release archive (.zip on Windows, .tar.gz on macOS)
 * ready to extract directly into ~/.gemini/config/plugins/agy-pet/.
 *
 * Usage:
 *   node ./scripts/package-release.mjs --platform win32-x64 [--rust-target x86_64-pc-windows-msvc] [--out-dir release-artifacts]
 */

import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function parseArgs(argv) {
  const opts = { platform: '', rustTarget: '', outDir: 'release-artifacts' };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = argv[i + 1];
    if (flag === '--platform' && next) {
      opts.platform = next;
      i += 1;
    } else if (flag === '--rust-target' && next) {
      opts.rustTarget = next;
      i += 1;
    } else if (flag === '--out-dir' && next) {
      opts.outDir = next;
      i += 1;
    }
  }
  if (!opts.platform) {
    const defaultArch = process.arch === 'arm64' ? 'arm64' : 'x64';
    opts.platform = `${process.platform}-${defaultArch}`;
  }
  return opts;
}

function findWebView2Loader(dir, arch) {
  if (!existsSync(dir)) return null;
  const archNeedle = arch === 'arm64' ? 'arm64' : 'x64';
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (
      entry.isFile() &&
      entry.name.toLowerCase() === 'webview2loader.dll' &&
      full.toLowerCase().includes(archNeedle)
    ) {
      return full;
    }
    if (entry.isDirectory()) {
      const nested = findWebView2Loader(full, arch);
      if (nested) return nested;
    }
  }
  return null;
}

function verifyRequiredPaths(paths) {
  for (const { label, fullPath } of paths) {
    if (!existsSync(fullPath)) {
      throw new Error(`Missing required build artifact (${label}): ${fullPath}`);
    }
  }
}

function stagePluginBundle(rootDir, stageDir, releaseDir, isWin, arch) {
  const srcPluginDir = join(rootDir, 'plugin');
  const binName = isWin ? 'agy-pet-desktop.exe' : 'agy-pet-desktop';
  const releaseExe = join(releaseDir, binName);

  verifyRequiredPaths([
    { label: 'daemon bundle', fullPath: join(srcPluginDir, 'dist', 'daemon', 'index.js') },
    { label: 'mcp-app bundle', fullPath: join(srcPluginDir, 'dist', 'mcp-app', 'panel.html') },
    { label: 'built-in pets', fullPath: join(srcPluginDir, 'pets', 'cyber-bot', 'pet.json') },
    { label: 'desktop binary', fullPath: releaseExe },
  ]);

  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(stageDir, { recursive: true });
  cpSync(srcPluginDir, stageDir, {
    recursive: true,
    force: true,
    filter: (src) => !src.replace(/\\/g, '/').endsWith('/plugin/bin'),
  });

  const stageBinDir = join(stageDir, 'bin');
  mkdirSync(stageBinDir, { recursive: true });
  const stagedExe = join(stageBinDir, binName);
  cpSync(releaseExe, stagedExe, { force: true });

  if (isWin) {
    const loader = findWebView2Loader(releaseDir, arch);
    if (loader) {
      cpSync(loader, join(stageBinDir, 'WebView2Loader.dll'), { force: true });
    }
  } else {
    chmodSync(stagedExe, 0o755);
  }
}

function createArchive(stageDir, archivePath, isWin) {
  rmSync(archivePath, { force: true });
  if (isWin) {
    // Use tar.exe (built into Windows 10/11) or PowerShell Compress-Archive
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Compress-Archive -Path '${join(stageDir, '*')}' -DestinationPath '${archivePath}' -Force`,
      ],
      { stdio: 'inherit', timeout: 120000 },
    );
    return;
  }
  execFileSync('tar', ['-czf', archivePath, '-C', stageDir, '.'], {
    stdio: 'inherit',
    timeout: 120000,
  });
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const isWin = opts.platform.startsWith('win32');
  const arch = opts.platform.endsWith('arm64') ? 'arm64' : 'x64';
  const targetBase = join(rootDir, 'packages', 'desktop', 'src-tauri', 'target');
  const releaseDir = opts.rustTarget
    ? join(targetBase, opts.rustTarget, 'release')
    : join(targetBase, 'release');

  const outDir = resolve(rootDir, opts.outDir);
  mkdirSync(outDir, { recursive: true });
  const stageDir = join(outDir, `stage-${opts.platform}`);
  const ext = isWin ? 'zip' : 'tar.gz';
  const archivePath = join(outDir, `agy-pet-${opts.platform}.${ext}`);

  stagePluginBundle(rootDir, stageDir, releaseDir, isWin, arch);
  createArchive(stageDir, archivePath, isWin);
  rmSync(stageDir, { recursive: true, force: true });
  console.log(`Packaged release archive: ${archivePath}`);
}

main();
