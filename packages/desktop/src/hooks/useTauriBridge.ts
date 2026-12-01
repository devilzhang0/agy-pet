import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export async function resolveDaemonPort(): Promise<number> {
  if (!isTauriRuntime()) return 19820;
  try {
    const port = await invoke<number>('get_daemon_port');
    return port > 0 ? port : 19820;
  } catch (err) {
    console.warn('[TauriBridge] Falling back to default daemon port 19820:', err);
    return 19820;
  }
}

export async function syncMenuOpenState(open: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke('set_menu_open', { open });
  } catch (err) {
    console.warn('[TauriBridge] set_menu_open failed:', err);
  }
}

export async function syncBubbleClickableState(clickable: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke('set_bubble_clickable', { clickable });
  } catch (err) {
    console.warn('[TauriBridge] set_bubble_clickable failed:', err);
  }
}

export async function focusAntigravityHostWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke('focus_antigravity_host');
  } catch (err) {
    console.warn('[TauriBridge] focus_antigravity_host failed:', err);
  }
}

export async function syncEngineFlags(
  gravityEnabled: boolean,
  autoHideFullscreen: boolean,
  titlebarPerchEnabled: boolean,
): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke('sync_engine_flags', {
      gravityEnabled,
      autoHideFullscreen,
      titlebarPerchEnabled,
    });
  } catch (err) {
    console.warn('[TauriBridge] sync_engine_flags failed:', err);
  }
}

export async function applyWindowScale(scalePreset: number): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke('apply_scale_preset', { scalePreset });
  } catch (err) {
    console.warn('[TauriBridge] apply_scale_preset failed:', err);
  }
}

export async function restoreWindowPosition(
  savedX: number | null,
  savedY: number | null,
): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke('restore_saved_position', { savedX, savedY });
  } catch (err) {
    console.warn('[TauriBridge] restore_saved_position failed:', err);
  }
}

export async function startWindowDrag(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke('start_pet_drag');
  } catch (err) {
    console.warn('[TauriBridge] start_pet_drag failed:', err);
  }
}

export async function hideWindowToTray(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke('hide_to_tray');
  } catch (err) {
    console.warn('[TauriBridge] hide_to_tray failed:', err);
  }
}

export async function nudgeWindowHorizontally(dx: number): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    return await invoke<boolean>('nudge_window', { dx });
  } catch (err) {
    console.warn('[TauriBridge] nudge_window failed:', err);
    return false;
  }
}

export async function resetWindowBottomRight(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke('position_bottom_right');
  } catch (err) {
    console.warn('[TauriBridge] position_bottom_right failed:', err);
  }
}

export async function quitDesktopPet(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke('quit_app');
  } catch (err) {
    console.warn('[TauriBridge] quit_app failed:', err);
  }
}

export async function subscribeGazeSector(
  onSector: (sector: number) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => undefined;
  return listen<number>('pet-cursor-gaze', (evt) => {
    onSector(evt.payload);
  });
}

export async function subscribePositionSettled(
  onSettled: (x: number, y: number) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => undefined;
  return listen<[number, number]>('pet-position-settled', (evt) => {
    onSettled(evt.payload[0], evt.payload[1]);
  });
}
