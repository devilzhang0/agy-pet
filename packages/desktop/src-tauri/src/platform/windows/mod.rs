//! Win32 implementation of the platform layer.

mod focus;
mod instance;

pub use focus::{activate_host_app, resolve_perch_target, PerchTracker};
pub use instance::{acquire_single_instance, request_close_existing};

use super::ScreenRect;
use focus::is_shell_or_desktop;
use tauri::WebviewWindow;
use windows_sys::Win32::{
    Foundation::{POINT, RECT},
    Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromPoint, MonitorFromWindow, MONITORINFO,
        MONITOR_DEFAULTTONEAREST,
    },
    UI::{
        Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON},
        WindowsAndMessaging::{
            GetCursorPos, GetForegroundWindow, GetWindowRect, ShowWindow, SW_SHOWNOACTIVATE,
        },
    },
};

pub(crate) fn to_screen_rect(rect: RECT) -> ScreenRect {
    ScreenRect {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
    }
}

pub fn work_area_at(_window: &WebviewWindow, x: i32, y: i32) -> Option<ScreenRect> {
    unsafe {
        let hmon = MonitorFromPoint(POINT { x, y }, MONITOR_DEFAULTTONEAREST);
        if hmon.is_null() {
            return None;
        }
        let mut mi: MONITORINFO = std::mem::zeroed();
        mi.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(hmon, &mut mi) == 0 {
            return None;
        }
        Some(to_screen_rect(mi.rcWork))
    }
}

pub fn cursor_position(_window: &WebviewWindow) -> Option<(i32, i32)> {
    let mut pt = POINT { x: 0, y: 0 };
    if unsafe { GetCursorPos(&mut pt) } == 0 {
        return None;
    }
    Some((pt.x, pt.y))
}

pub fn is_left_button_down() -> bool {
    unsafe { (GetAsyncKeyState(VK_LBUTTON as i32) as u16 & 0x8000) != 0 }
}

pub fn is_foreground_fullscreen(window: &WebviewWindow) -> bool {
    let Ok(pet) = window.hwnd() else {
        return false;
    };
    let pet_hwnd = pet.0;
    if pet_hwnd.is_null() {
        return false;
    }
    unsafe {
        let fg = GetForegroundWindow();
        if fg == pet_hwnd || is_shell_or_desktop(fg) {
            return false;
        }
        let fg_mon = MonitorFromWindow(fg, MONITOR_DEFAULTTONEAREST);
        let pet_mon = MonitorFromWindow(pet_hwnd, MONITOR_DEFAULTTONEAREST);
        if fg_mon.is_null() || fg_mon != pet_mon {
            return false;
        }
        let mut mi: MONITORINFO = std::mem::zeroed();
        mi.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        let mut rect: RECT = std::mem::zeroed();
        if GetMonitorInfoW(fg_mon, &mut mi) == 0 || GetWindowRect(fg, &mut rect) == 0 {
            return false;
        }
        rect.left <= mi.rcMonitor.left
            && rect.top <= mi.rcMonitor.top
            && rect.right >= mi.rcMonitor.right
            && rect.bottom >= mi.rcMonitor.bottom
    }
}

pub fn show_without_activation(window: &WebviewWindow) {
    if let Ok(hwnd) = window.hwnd() {
        unsafe {
            ShowWindow(hwnd.0, SW_SHOWNOACTIVATE);
        }
    } else {
        let _ = window.show();
    }
}

pub fn configure_app(_app: &mut tauri::App) {}
