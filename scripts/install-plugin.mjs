#!/usr/bin/env node
/**
 * Copies the built plugin bundle (manifest, hooks, MCP config, skills, default pets,
 * daemon bundle, and compiled Tauri desktop binary) into ~/.gemini/config/plugins/agy-pet/.
 * Supports Windows (agy-pet-desktop.exe + WebView2Loader.dll) and macOS (agy-pet-desktop).
 */

import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';
const BIN_NAME = IS_WIN ? 'agy-pet-desktop.exe' : 'agy-pet-desktop';

function findX64WebView2Loader(dir) {
  if (!existsSync(dir)) return null;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (
      entry.isFile() &&
      entry.name.toLowerCase() === 'webview2loader.dll' &&
      full.toLowerCase().includes(`${process.arch === 'arm64' ? 'arm64' : 'x64'}`)
    ) {
      return full;
    }
    if (entry.isDirectory()) {
      const found = findX64WebView2Loader(full);
      if (found) return found;
    }
  }
  return null;
}

/** pgrep/pkill exit with status 1 when nothing matched. */
function isNoMatchExit(err) {
  return typeof err === 'object' && err !== null && err.status === 1;
}

function stageReleaseBinary(srcPluginDir, releaseDir) {
  const releaseExe = join(releaseDir, BIN_NAME);
  if (!existsSync(releaseExe)) {
    console.warn(`Warning: Tauri binary not found yet at ${releaseExe}`);
    return;
  }
  const binDir = join(srcPluginDir, 'bin');
  mkdirSync(binDir, { recursive: true });
  const stagedExe = join(binDir, BIN_NAME);
  cpSync(releaseExe, stagedExe, { force: true });
  if (IS_WIN) {
    const wv2Loader = findX64WebView2Loader(releaseDir);
    if (wv2Loader) {
      cpSync(wv2Loader, join(binDir, 'WebView2Loader.dll'), { force: true });
    }
  } else {
    chmodSync(stagedExe, 0o755);
  }
  console.log(`Staged Tauri release binary (${BIN_NAME}) into plugin/bin/`);
}

async function requestDaemonGracefulHide() {
  const port = Number(process.env.AGY_PET_PORT || '19820');
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/window`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'hide' }),
      signal: AbortSignal.timeout(2500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function requestGracefulClose(installedExe) {
  if (await requestDaemonGracefulHide()) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
    return;
  }
  if (!existsSync(installedExe)) return;
  try {
    execFileSync(installedExe, ['--close-existing'], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 3500,
    });
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
  } catch (err) {
    // Old binaries without --close-existing fall through to the force-kill below
    console.warn(`Graceful close skipped: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function forceKillRunningBinary() {
  try {
    if (IS_WIN) {
      execFileSync('taskkill.exe', ['/F', '/IM', BIN_NAME], { stdio: 'ignore', windowsHide: true });
    } else if (IS_MAC) {
      execFileSync('pkill', ['-TERM', '-x', BIN_NAME], { stdio: 'ignore' });
    }
  } catch (err) {
    // taskkill exits 128 / pkill exits 1 when no running binary holds the file
    if (!IS_WIN && !isNoMatchExit(err)) {
      console.warn(`Force kill failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const srcPluginDir = join(rootDir, 'plugin');
const targetPluginDir = join(homedir(), '.gemini', 'config', 'plugins', 'agy-pet');
const releaseDir = join(rootDir, 'packages', 'desktop', 'src-tauri', 'target', 'release');

stageReleaseBinary(srcPluginDir, releaseDir);

if (IS_WIN || IS_MAC) {
  await requestGracefulClose(join(targetPluginDir, 'bin', BIN_NAME));
  forceKillRunningBinary();
}

mkdirSync(targetPluginDir, { recursive: true });
cpSync(srcPluginDir, targetPluginDir, { recursive: true, force: true });
if (!IS_WIN) {
  const installedExe = join(targetPluginDir, 'bin', BIN_NAME);
  if (existsSync(installedExe)) chmodSync(installedExe, 0o755);
}
console.log(`Installed Antigravity Desktop Pet plugin to: ${targetPluginDir}`);
