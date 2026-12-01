use crate::physics::SharedWindowState;
use crate::platform;
use std::sync::{atomic::Ordering, Arc};
use tauri::{AppHandle, LogicalSize, Manager, PhysicalPosition, Position, Size, State, WebviewWindow};

const BASE_STAGE_WIDTH: f64 = 240.0;
const BASE_STAGE_HEIGHT: f64 = 290.0;

#[tauri::command]
pub fn get_daemon_port() -> u16 {
    std::env::var("AGY_PET_PORT")
        .ok()
        .and_then(|val| val.parse::<u16>().ok())
        .unwrap_or(19820)
}

#[tauri::command]
pub fn set_menu_open(state: State<'_, Arc<SharedWindowState>>, open: bool) {
    state.menu_open.store(open, Ordering::Relaxed);
}

#[tauri::command]
pub fn set_bubble_clickable(state: State<'_, Arc<SharedWindowState>>, clickable: bool) {
    state.bubble_clickable.store(clickable, Ordering::Relaxed);
}

#[tauri::command]
pub fn focus_antigravity_host() -> bool {
    platform::activate_host_app()
}

#[tauri::command]
pub fn sync_engine_flags(
    state: State<'_, Arc<SharedWindowState>>,
    gravity_enabled: bool,
    auto_hide_fullscreen: bool,
    titlebar_perch_enabled: bool,
) {
    state.gravity_enabled.store(gravity_enabled, Ordering::Relaxed);
    state
        .auto_hide_fullscreen
        .store(auto_hide_fullscreen, Ordering::Relaxed);
    state
        .titlebar_perch_enabled
        .store(titlebar_perch_enabled, Ordering::Relaxed);
}

#[tauri::command]
pub fn apply_scale_preset(window: WebviewWindow, scale_preset: f64) -> Result<(), String> {
    let clamped = scale_preset.clamp(0.6, 1.75);
    let old_pos = window.outer_position().map_err(|e| e.to_string())?;
    let old_size = window.outer_size().map_err(|e| e.to_string())?;

    let anchor_bottom = old_pos.y + old_size.height as i32;
    let anchor_center_x = old_pos.x + (old_size.width as i32) / 2;

    window
        .set_size(Size::Logical(LogicalSize {
            width: BASE_STAGE_WIDTH * clamped,
            height: BASE_STAGE_HEIGHT * clamped,
        }))
        .map_err(|e| e.to_string())?;

    if let Ok(new_size) = window.outer_size() {
        let new_x = anchor_center_x - (new_size.width as i32) / 2;
        let new_y = anchor_bottom - (new_size.height as i32);
        let _ = window.set_position(Position::Physical(PhysicalPosition { x: new_x, y: new_y }));
    }
    Ok(())
}

#[tauri::command]
pub fn restore_saved_position(
    window: WebviewWindow,
    saved_x: Option<i32>,
    saved_y: Option<i32>,
) -> Result<(), String> {
    let (Some(x), Some(y)) = (saved_x, saved_y) else {
        return position_bottom_right(window);
    };
    let win_size = window.outer_size().map_err(|e| e.to_string())?;
    let cx = x + (win_size.width as i32) / 2;
    let cy = y + (win_size.height as i32) / 2;

    let monitors = window.available_monitors().map_err(|e| e.to_string())?;
    let on_valid_monitor = monitors.iter().any(|m| {
        let mp = m.position();
        let ms = m.size();
        cx >= mp.x
            && cx <= mp.x + (ms.width as i32)
            && cy >= mp.y
            && cy <= mp.y + (ms.height as i32)
    });

    if !on_valid_monitor {
        return position_bottom_right(window);
    }

    window
        .set_position(Position::Physical(PhysicalPosition { x, y }))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn start_pet_drag(
    window: WebviewWindow,
    state: State<'_, Arc<SharedWindowState>>,
) -> Result<(), String> {
    state.force_interactive.store(true, Ordering::Relaxed);
    let _ = window.set_ignore_cursor_events(false);
    let res = window.start_dragging().map_err(|e| e.to_string());
    state.force_interactive.store(false, Ordering::Relaxed);
    res
}

#[tauri::command]
pub fn hide_to_tray(
    window: WebviewWindow,
    state: State<'_, Arc<SharedWindowState>>,
) -> Result<(), String> {
    if let Err(err) = crate::tray::ensure_system_tray(window.app_handle()) {
        eprintln!("[tray] failed to create lazy tray icon: {err}");
    }
    state.menu_open.store(false, Ordering::Relaxed);
    state.user_hidden_to_tray.store(true, Ordering::Relaxed);
    window.hide().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn show_from_tray(
    window: WebviewWindow,
    state: State<'_, Arc<SharedWindowState>>,
) -> Result<(), String> {
    state.menu_open.store(false, Ordering::Relaxed);
    state.user_hidden_to_tray.store(false, Ordering::Relaxed);
    let _ = window.set_ignore_cursor_events(false);
    window.show().map_err(|e| e.to_string())?;
    let _ = window.set_focus();
    crate::tray::destroy_system_tray(window.app_handle());
    Ok(())
}

#[tauri::command]
pub fn position_bottom_right(window: WebviewWindow) -> Result<(), String> {
    let win_size = window.outer_size().map_err(|e| e.to_string())?;
    let monitor = window
        .current_monitor()
        .map_err(|e| e.to_string())?
        .or(window.primary_monitor().map_err(|e| e.to_string())?);

    if let Some(mon) = monitor {
        let mon_pos = mon.position();
        let mon_size = mon.size();
        let probe_x = mon_pos.x + (mon_size.width as i32) / 2;
        let probe_y = mon_pos.y + (mon_size.height as i32) / 2;

        let (target_x, target_y) =
            if let Some(work) = platform::work_area_at(&window, probe_x, probe_y) {
                (
                    work.right - (win_size.width as i32) - 24,
                    work.bottom - (win_size.height as i32),
                )
            } else {
                (
                    mon_pos.x + (mon_size.width as i32) - (win_size.width as i32) - 24,
                    mon_pos.y + (mon_size.height as i32) - (win_size.height as i32) - 48,
                )
            };

        window
            .set_position(Position::Physical(PhysicalPosition {
                x: target_x.max(mon_pos.x),
                y: target_y.max(mon_pos.y),
            }))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn nudge_window(
    window: WebviewWindow,
    state: State<'_, Arc<SharedWindowState>>,
    dx: i32,
) -> Result<bool, String> {
    if !window.is_visible().unwrap_or(true) {
        return Ok(false);
    }
    if platform::is_left_button_down() {
        return Ok(false);
    }

    let pos = window.outer_position().map_err(|e| e.to_string())?;
    let win_size = window.outer_size().map_err(|e| e.to_string())?;

    let active_perch = state.perch_x_bounds.lock().ok().and_then(|g| *g);
    let (min_x, max_x) = if let Some((px_min, px_max)) = active_perch {
        (px_min, px_max)
    } else {
        let cx = pos.x + (win_size.width as i32) / 2;
        let cy = pos.y + (win_size.height as i32) / 2;
        let Some(work) = platform::work_area_at(&window, cx, cy) else {
            return Ok(false);
        };
        (work.left + 8, work.right - (win_size.width as i32) - 8)
    };

    let mut next_x = pos.x + dx;
    let mut hit_edge = false;
    if next_x <= min_x {
        next_x = min_x;
        hit_edge = true;
    } else if next_x >= max_x {
        next_x = max_x;
        hit_edge = true;
    }

    window
        .set_position(Position::Physical(PhysicalPosition {
            x: next_x,
            y: pos.y,
        }))
        .map_err(|e| e.to_string())?;

    Ok(hit_edge)
}

#[tauri::command]
pub fn quit_app(app: AppHandle) {
    crate::tray::destroy_system_tray(&app);
    app.exit(0);
}
