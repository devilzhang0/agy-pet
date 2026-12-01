//! macOS implementation of the platform layer (CoreGraphics + Tauri cross-platform APIs).
//!
//! Coordinate model: CoreGraphics reports global window bounds in points with a
//! top-left origin on the main display; Tauri's physical coordinates on macOS are
//! those points multiplied by the window scale factor.

mod instance;
mod window_list;

pub use instance::{acquire_single_instance, request_close_existing};

use super::ScreenRect;
use std::process::{Command, Stdio};
use tauri::WebviewWindow;
use window_list::{front_app_window_bounds, PointRect};

const HOST_APP_NAME: &str = "Antigravity";
const CG_EVENT_SOURCE_COMBINED_SESSION: i32 = 0;
const CG_MOUSE_BUTTON_LEFT: u32 = 0;

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventSourceButtonState(state_id: i32, button: u32) -> bool;
}

/// macOS needs no cached state: our own windows are excluded from the
/// CoreGraphics window list by PID, so clicking the pet never changes the target.
#[derive(Default)]
pub struct PerchTracker;

fn points_to_physical(window: &WebviewWindow, rect: PointRect) -> ScreenRect {
    let scale = window.scale_factor().unwrap_or(1.0);
    ScreenRect {
        left: (rect.x * scale).round() as i32,
        top: (rect.y * scale).round() as i32,
        right: ((rect.x + rect.w) * scale).round() as i32,
        bottom: ((rect.y + rect.h) * scale).round() as i32,
    }
}

pub fn work_area_at(window: &WebviewWindow, x: i32, y: i32) -> Option<ScreenRect> {
    let monitor = window
        .monitor_from_point(x as f64, y as f64)
        .ok()
        .flatten()
        .or_else(|| window.current_monitor().ok().flatten())
        .or_else(|| window.primary_monitor().ok().flatten())?;
    let area = monitor.work_area();
    Some(ScreenRect {
        left: area.position.x,
        top: area.position.y,
        right: area.position.x + area.size.width as i32,
        bottom: area.position.y + area.size.height as i32,
    })
}

pub fn cursor_position(window: &WebviewWindow) -> Option<(i32, i32)> {
    window
        .cursor_position()
        .ok()
        .map(|pos| (pos.x.round() as i32, pos.y.round() as i32))
}

pub fn is_left_button_down() -> bool {
    unsafe { CGEventSourceButtonState(CG_EVENT_SOURCE_COMBINED_SESSION, CG_MOUSE_BUTTON_LEFT) }
}

pub fn is_foreground_fullscreen(window: &WebviewWindow) -> bool {
    let Some(front) = front_app_window_bounds() else {
        return false;
    };
    let Ok(Some(monitor)) = window.current_monitor() else {
        return false;
    };
    let rect = points_to_physical(window, front);
    let pos = monitor.position();
    let size = monitor.size();
    rect.left <= pos.x
        && rect.top <= pos.y
        && rect.right >= pos.x + size.width as i32
        && rect.bottom >= pos.y + size.height as i32
}

pub fn resolve_perch_target(
    window: &WebviewWindow,
    _tracker: &mut PerchTracker,
) -> Option<ScreenRect> {
    front_app_window_bounds().map(|bounds| points_to_physical(window, bounds))
}

pub fn show_without_activation(window: &WebviewWindow) {
    let _ = window.show();
}

pub fn activate_host_app() -> bool {
    let spawned = Command::new("open")
        .args(["-a", HOST_APP_NAME])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    match spawned {
        Ok(mut child) => {
            // Reap the short-lived `open` process off the engine thread.
            std::thread::spawn(move || {
                if let Err(err) = child.wait() {
                    eprintln!("[platform] waiting for `open -a {HOST_APP_NAME}` failed: {err}");
                }
            });
            true
        }
        Err(err) => {
            eprintln!("[platform] failed to activate {HOST_APP_NAME}: {err}");
            false
        }
    }
}

pub fn configure_app(app: &mut tauri::App) {
    // Accessory policy: no Dock icon / app switcher entry, only the menu bar tray item.
    app.set_activation_policy(tauri::ActivationPolicy::Accessory);
}
