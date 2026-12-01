#!/usr/bin/env node
/**
 * Ultra-fast, zero-dependency Antigravity lifecycle hook forwarder.
 * - Auto-wakes the standalone daemon in detached background mode on ECONNREFUSED.
 * - Enforces an 80ms socket timeout and 160ms process safety timer.
 * - Always writes clean contract-compliant JSON to stdout and exits 0.
 */

import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { request } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DAEMON_PORT = Number(process.env.AGY_PET_PORT || '19820');
const SOCKET_TIMEOUT_MS = 80;
const HARD_EXIT_MS = 160;

let responded = false;

function buildSafeResponse(eventName) {
  if (eventName === 'Stop') {
    return JSON.stringify({ decision: 'stop' });
  }
  return '{}';
}

function finishSafely(eventName) {
  if (responded) return;
  responded = true;
  process.stdout.write(`${buildSafeResponse(eventName)}\n`, () => {
    process.exit(0);
  });
}

function logHookDebug(message, error) {
  const dataDir = process.env.PLUGIN_DATA;
  if (!dataDir) return;
  try {
    mkdirSync(dataDir, { recursive: true });
    const errDetail = error instanceof Error ? error.message : String(error);
    const line = `[${new Date().toISOString()}] ${message}: ${errDetail}\n`;
    appendFileSync(join(dataDir, 'hook-forwarder.log'), line, 'utf8');
  } catch (logErr) {
    void logErr;
  }
}

function tryAutoWakeDaemon() {
  if (process.env.AGY_PET_DISABLE_AUTOWAKE === '1') return;
  try {
    const scriptDir = dirname(fileURLToPath(import.meta.url));
    const pluginRoot = process.env.PLUGIN_ROOT
      ? resolve(process.env.PLUGIN_ROOT)
      : resolve(scriptDir, '..');
    const dataDir = process.env.PLUGIN_DATA
      ? resolve(process.env.PLUGIN_DATA)
      : join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'agy-pet');
    const daemonEntry = join(pluginRoot, 'dist', 'daemon', 'index.js');
    if (!existsSync(daemonEntry)) return;

    const child = spawn(
      process.execPath,
      [
        daemonEntry,
        '--standalone',
        '--plugin-root',
        pluginRoot,
        '--data-dir',
        dataDir,
        '--port',
        String(DAEMON_PORT),
      ],
      {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      },
    );
    child.unref();
  } catch (err) {
    logHookDebug('Auto-wake spawn failed', err);
  }
}

async function readStdinBuffer() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks);
}

function postHookPayload(bodyBuf) {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = request(
      {
        hostname: '127.0.0.1',
        port: DAEMON_PORT,
        path: '/api/hook',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': bodyBuf.length,
        },
        timeout: SOCKET_TIMEOUT_MS,
      },
      (res) => {
        res.resume();
        res.on('end', () => resolvePromise());
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error('Socket timeout'));
    });
    req.on('error', (err) => rejectPromise(err));
    req.write(bodyBuf);
    req.end();
  });
}

async function main() {
  let detectedEvent = '';
  const safetyTimer = setTimeout(() => {
    logHookDebug('Safety timer triggered', 'exceeded HARD_EXIT_MS');
    finishSafely(detectedEvent);
  }, HARD_EXIT_MS);
  safetyTimer.unref();

  try {
    const rawBuf = await readStdinBuffer();
    const rawText = rawBuf.toString('utf8');
    if (rawText.trim().length > 0) {
      const parsed = JSON.parse(rawText);
      if (parsed && typeof parsed.hookEventName === 'string') {
        detectedEvent = parsed.hookEventName;
      }
      await postHookPayload(rawBuf);
    }
  } catch (err) {
    if (err && typeof err === 'object' && err.code === 'ECONNREFUSED') {
      tryAutoWakeDaemon();
    }
    logHookDebug('Forward skipped or triggered auto-wake', err);
  } finally {
    clearTimeout(safetyTimer);
    finishSafely(detectedEvent);
  }
}

void main();
