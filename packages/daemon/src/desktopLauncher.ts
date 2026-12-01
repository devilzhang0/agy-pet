import { chmodSync, existsSync } from 'node:fs';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';

const WIN_EXE_NAME = 'agy-pet-desktop.exe';
const UNIX_BIN_NAME = 'agy-pet-desktop';
const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';

function sleepSyncMs(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** pgrep/pkill exit with status 1 when no process matched; that is not an error. */
function isNoMatchExit(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'status' in err && err.status === 1;
}

function isProcessAliveByName(): boolean {
  if (IS_WIN) {
    try {
      const out = execFileSync('tasklist.exe', ['/FI', `IMAGENAME eq ${WIN_EXE_NAME}`, '/NH'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 1500,
      });
      return out.toLowerCase().includes(WIN_EXE_NAME.toLowerCase());
    } catch (err) {
      console.error('[DesktopLauncher] tasklist probe failed:', err);
      return false;
    }
  }
  if (IS_MAC) {
    try {
      execFileSync('pgrep', ['-x', UNIX_BIN_NAME], { stdio: 'ignore', timeout: 1500 });
      return true;
    } catch (err) {
      if (!isNoMatchExit(err)) console.error('[DesktopLauncher] pgrep probe failed:', err);
      return false;
    }
  }
  return false;
}

function forceKillByName(): void {
  try {
    if (IS_WIN) {
      execFileSync('taskkill.exe', ['/F', '/IM', WIN_EXE_NAME], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 2000,
      });
    } else if (IS_MAC) {
      execFileSync('pkill', ['-TERM', '-x', UNIX_BIN_NAME], { stdio: 'ignore', timeout: 2000 });
    }
  } catch (err) {
    if (!isNoMatchExit(err)) console.error('[DesktopLauncher] Force kill fallback failed:', err);
  }
}

export class DesktopWindowLauncher {
  private child: ChildProcess | null = null;
  private launching = false;
  private shutdownNotifier: (() => void) | null = null;
  private readonly binaryPath: string;
  private readonly daemonPort: number;

  constructor(pluginRoot: string, daemonPort: number) {
    const exeName = IS_WIN ? WIN_EXE_NAME : UNIX_BIN_NAME;
    this.binaryPath = join(pluginRoot, 'bin', exeName);
    this.daemonPort = daemonPort;
  }

  public attachShutdownNotifier(notifier: () => void): void {
    this.shutdownNotifier = notifier;
  }

  public hasBinary(): boolean {
    return existsSync(this.binaryPath);
  }

  public isRunning(): boolean {
    if (this.child !== null && this.child.exitCode === null && !this.child.killed) {
      return true;
    }
    return isProcessAliveByName();
  }

  /** Release archives / git checkouts may drop the executable bit on Unix. */
  private ensureExecutable(): void {
    if (IS_WIN) return;
    try {
      chmodSync(this.binaryPath, 0o755);
    } catch (err) {
      console.error('[DesktopLauncher] Failed to mark desktop binary executable:', err);
    }
  }

  public launch(): { started: boolean; reason: string } {
    if (this.launching) {
      return { started: true, reason: 'Desktop companion launch is already in progress.' };
    }
    if (this.isRunning()) {
      return { started: true, reason: 'Desktop companion window is already running.' };
    }
    if (!this.hasBinary()) {
      return { started: false, reason: `Desktop binary not found at ${this.binaryPath}` };
    }

    this.launching = true;
    try {
      this.ensureExecutable();
      // On Windows with the default port, hand off launch to explorer.exe so
      // agy-pet-desktop.exe runs outside Antigravity's MCP Job Object and
      // survives MCP server restarts without being hard-killed.
      const useExplorerHandoff = IS_WIN && this.daemonPort === 19820;
      const proc = useExplorerHandoff
        ? spawn('explorer.exe', [this.binaryPath], {
            detached: true,
            stdio: 'ignore',
            windowsHide: false,
          })
        : spawn(this.binaryPath, [], {
            env: { ...process.env, AGY_PET_PORT: String(this.daemonPort) },
            detached: true,
            stdio: 'ignore',
            windowsHide: false,
          });
      proc.unref();
      proc.on('error', (err) => {
        console.error('[DesktopLauncher] Failed spawning desktop window:', err);
        this.child = null;
      });
      proc.on('exit', () => {
        this.child = null;
      });
      this.child = useExplorerHandoff ? null : proc;
      return { started: true, reason: 'Launched desktop companion window.' };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { started: false, reason: `Failed launching window: ${msg}` };
    } finally {
      this.launching = false;
    }
  }

  /**
   * Graceful first: broadcast SSE `shutdown` so the running Tauri app calls
   * `quit_app` (unregistering the tray icon in ~30ms). Falls back to
   * `--close-existing` only if SSE did not terminate the process.
   */
  private requestGracefulClose(): void {
    if (!isProcessAliveByName()) return;
    if (this.shutdownNotifier) {
      this.shutdownNotifier();
      for (let i = 0; i < 12; i++) {
        sleepSyncMs(100);
        if (!isProcessAliveByName()) return;
      }
    }
    if (!this.hasBinary()) return;
    try {
      execFileSync(this.binaryPath, ['--close-existing'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 3500,
      });
    } catch (err) {
      console.error('[DesktopLauncher] Graceful close request failed:', err);
      return;
    }
    for (let i = 0; i < 8; i++) {
      sleepSyncMs(100);
      if (!isProcessAliveByName()) break;
    }
  }

  public stop(): { stopped: boolean; reason: string } {
    this.requestGracefulClose();

    if (this.child && this.child.exitCode === null && !this.child.killed) {
      try {
        this.child.kill();
      } catch (err) {
        console.error('[DesktopLauncher] Failed to kill tracked child process:', err);
      }
    }
    this.child = null;

    if (isProcessAliveByName()) {
      forceKillByName();
    }
    return { stopped: true, reason: 'Gracefully stopped desktop companion window.' };
  }

  public relaunch(): { started: boolean; reason: string } {
    this.stop();
    return this.launch();
  }
}
