#!/usr/bin/env node
/**
 * Copies the built plugin bundle (manifest, hooks, MCP config, skills, default pets,
 * daemon bundle, and compiled pure-Rust native desktop binary) into
 * ~/.gemini/config/plugins/agy-pet/.
 * Supports Windows (agy-pet-desktop.exe) and macOS (agy-pet-desktop).
 */

import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';
const BIN_NAME = IS_WIN ? 'agy-pet-desktop.exe' : 'agy-pet-desktop';

/** pgrep/pkill exit with status 1 when nothing matched. */
function isNoMatchExit(err) {
  return typeof err === 'object' && err !== null && err.status === 1;
}

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function removeStaleWebView2Loader(binDir) {
  const stale = join(binDir, 'WebView2Loader.dll');
  if (!existsSync(stale)) return;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    try {
      rmSync(stale, { force: true });
      console.log(`Removed stale ${stale}`);
      return;
    } catch (err) {
      const code = typeof err === 'object' && err !== null ? err.code : '';
      if ((code === 'EPERM' || code === 'EBUSY') && attempt < 5) {
        sleepMs(250);
        continue;
      }
      console.warn(`Warning: could not remove stale ${stale}: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
  }
}

function stageReleaseBinary(srcPluginDir, releaseDir) {
  const binDir = join(srcPluginDir, 'bin');
  removeStaleWebView2Loader(binDir);
  const releaseExe = join(releaseDir, BIN_NAME);
  if (!existsSync(releaseExe)) {
    console.warn(`Warning: Native desktop binary not found yet at ${releaseExe}`);
    return;
  }
  mkdirSync(binDir, { recursive: true });
  const stagedExe = join(binDir, BIN_NAME);
  cpSync(releaseExe, stagedExe, { force: true });
  if (!IS_WIN) {
    chmodSync(stagedExe, 0o755);
  }
  console.log(`Staged native release binary (${BIN_NAME}) into plugin/bin/`);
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
      execFileSync('taskkill.exe', ['/F', '/T', '/IM', BIN_NAME], { stdio: 'ignore', windowsHide: true });
      sleepMs(300);
    } else if (IS_MAC) {
      execFileSync('pkill', ['-TERM', '-x', BIN_NAME], { stdio: 'ignore' });
      sleepMs(300);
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
const releaseDir = join(rootDir, 'packages', 'desktop-native', 'target', 'release');

stageReleaseBinary(srcPluginDir, releaseDir);

if (IS_WIN || IS_MAC) {
  await requestGracefulClose(join(targetPluginDir, 'bin', BIN_NAME));
  forceKillRunningBinary();
}

mkdirSync(targetPluginDir, { recursive: true });
removeStaleWebView2Loader(join(targetPluginDir, 'bin'));
cpSync(srcPluginDir, targetPluginDir, { recursive: true, force: true });
if (!IS_WIN) {
  const installedExe = join(targetPluginDir, 'bin', BIN_NAME);
  if (existsSync(installedExe)) chmodSync(installedExe, 0o755);
}
console.log(`Installed Antigravity Desktop Pet plugin to: ${targetPluginDir}`);
