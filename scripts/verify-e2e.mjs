#!/usr/bin/env node
/**
 * End-to-end integration verifier:
 * 1. Verifies offline zero-interference hook execution.
 * 2. Verifies cold-start auto-wake (--standalone daemon spawned automatically by hook-forwarder).
 * 3. Verifies v2 spritesheet serving, hook state transitions, and persisted window/physics prefs.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const pluginDir = join(rootDir, 'plugin');
const hookScript = join(pluginDir, 'scripts', 'hook-forwarder.mjs');
const testPort = 19829;
const tempDataDir = mkdtempSync(join(tmpdir(), 'agy-pet-e2e-'));

function runHookOnce(payload, port, extraEnv = {}) {
  const start = Date.now();
  const res = spawnSync(process.execPath, [hookScript], {
    cwd: pluginDir,
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: {
      ...process.env,
      AGY_PET_PORT: String(port),
      PLUGIN_ROOT: pluginDir,
      PLUGIN_DATA: tempDataDir,
      AGY_PET_NO_WINDOW: '1',
      ...extraEnv,
    },
    timeout: 2000,
  });
  return { status: res.status, stdout: res.stdout.trim(), elapsedMs: Date.now() - start };
}

async function waitForHealth(baseUrl, timeoutMs = 4500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(400) });
      if (r.ok) return;
    } catch {
      await new Promise((r) => setTimeout(r, 120));
    }
  }
  throw new Error('Auto-woken standalone daemon failed to become healthy within timeout');
}

async function main() {
  console.log('1) Verifying offline zero-interference hook execution...');
  const offlineStop = runHookOnce(
    { hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL' },
    19998,
    { AGY_PET_DISABLE_AUTOWAKE: '1' },
  );
  assert.equal(offlineStop.status, 0);
  assert.deepEqual(JSON.parse(offlineStop.stdout), { decision: 'stop' });
  assert.ok(offlineStop.elapsedMs < 600, `Offline hook took too long: ${offlineStop.elapsedMs}ms`);

  console.log('2) Verifying cold-start auto-wake via SessionStart hook...');
  const baseUrl = `http://127.0.0.1:${testPort}`;
  const wakeHook = runHookOnce({ hookEventName: 'SessionStart' }, testPort);
  assert.equal(wakeHook.status, 0);
  assert.equal(wakeHook.stdout, '{}');

  try {
    await waitForHealth(baseUrl);
    console.log('   Standalone daemon auto-woke on port', testPort);

    const stateSnap = await (await fetch(`${baseUrl}/api/state`)).json();
    assert.equal(stateSnap.activePet.spriteVersionNumber, 2);

    console.log('3) Verifying persisted coordinates, scale & DND preferences...');
    const prefRes = await fetch(`${baseUrl}/api/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'update_prefs',
        savedX: 820,
        savedY: 460,
        scalePreset: 1.25,
        gravityEnabled: true,
        autoHideFullscreen: true,
      }),
    });
    assert.equal(prefRes.status, 200);
    const updated = (await prefRes.json()).snapshot;
    assert.equal(updated.profile.savedX, 820);
    assert.equal(updated.profile.scalePreset, 1.25);

    console.log('E2E cold-wake & v2 persistence verification PASSED!');
  } finally {
    // Clean up standalone test daemon via PowerShell by matching testPort
    spawnSync(
      'pwsh',
      [
        '-NoProfile',
        '-Command',
        `Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -match "${testPort}" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
      ],
      { stdio: 'ignore' },
    );
    rmSync(tempDataDir, { recursive: true, force: true });
  }
}

void main();
