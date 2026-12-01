//! Foreground window tracking and Antigravity host activation (Win32).

use super::to_screen_rect;
use crate::platform::ScreenRect;
use std::ffi::c_void;
use std::ptr::null_mut;
use tauri::WebviewWindow;
use windows_sys::core::BOOL;
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, RECT},
    UI::WindowsAndMessaging::{
        BringWindowToTop, EnumWindows, GetClassNameW, GetDesktopWindow, GetForegroundWindow,
        GetShellWindow, GetWindowRect, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
        SetForegroundWindow, ShowWindow, SW_RESTORE,
    },
};

const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
const DWMWA_EXTENDED_FRAME_BOUNDS: u32 = 9;

#[link(name = "kernel32")]
extern "system" {
    fn OpenProcess(desired_access: u32, inherit_handle: i32, process_id: u32) -> *mut c_void;
    fn QueryFullProcessImageNameW(
        h_process: *mut c_void,
        dw_flags: u32,
        lp_exe_name: *mut u16,
        lpdw_size: *mut u32,
    ) -> i32;
    fn CloseHandle(h_object: *mut c_void) -> i32;
}

#[link(name = "dwmapi", kind = "raw-dylib")]
extern "system" {
    fn DwmGetWindowAttribute(
        hwnd: HWND,
        dw_attribute: u32,
        pv_attribute: *mut c_void,
        cb_attribute: u32,
    ) -> i32;
}

/// Last valid foreground window used as perch target (survives clicks on the pet itself).
pub struct PerchTracker {
    last_target: HWND,
}

impl Default for PerchTracker {
    fn default() -> Self {
        Self {
            last_target: null_mut(),
        }
    }
}

pub(crate) fn is_shell_or_desktop(hwnd: HWND) -> bool {
    unsafe {
        if hwnd.is_null() || hwnd == GetDesktopWindow() || hwnd == GetShellWindow() {
            return true;
        }
        let mut buf = [0u16; 64];
        let len = GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        if len <= 0 {
            return false;
        }
        let name = String::from_utf16_lossy(&buf[..len as usize]);
        matches!(
            name.as_str(),
            "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
        )
    }
}

fn get_process_exe_lower(pid: u32) -> Option<String> {
    if pid == 0 {
        return None;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut buf = [0u16; 520];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut len);
        CloseHandle(handle);
        if ok == 0 || len == 0 {
            return None;
        }
        Some(String::from_utf16_lossy(&buf[..len as usize]).to_lowercase())
    }
}

unsafe extern "system" fn find_antigravity_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
    if IsWindowVisible(hwnd) == 0 {
        return 1;
    }
    let mut rect: RECT = std::mem::zeroed();
    if GetWindowRect(hwnd, &mut rect) == 0 {
        return 1;
    }
    if (rect.right - rect.left) < 320 || (rect.bottom - rect.top) < 220 {
        return 1;
    }
    let mut pid: u32 = 0;
    GetWindowThreadProcessId(hwnd, &mut pid);
    if let Some(exe_path) = get_process_exe_lower(pid) {
        if exe_path.ends_with("\\antigravity.exe") {
            let out_ptr = lparam as *mut HWND;
            *out_ptr = hwnd;
            return 0;
        }
    }
    1
}

pub fn activate_host_app() -> bool {
    unsafe {
        let mut target: HWND = null_mut();
        EnumWindows(Some(find_antigravity_cb), (&mut target as *mut HWND) as LPARAM);
        if target.is_null() {
            return false;
        }
        if IsIconic(target) != 0 {
            ShowWindow(target, SW_RESTORE);
        }
        let _ = BringWindowToTop(target);
        SetForegroundWindow(target) != 0
    }
}

fn get_visible_frame_rect(hwnd: HWND) -> Option<RECT> {
    unsafe {
        let mut rect: RECT = std::mem::zeroed();
        let hr = DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            (&mut rect as *mut RECT) as *mut c_void,
            std::mem::size_of::<RECT>() as u32,
        );
        if hr == 0 {
            return Some(rect);
        }
        if GetWindowRect(hwnd, &mut rect) != 0 {
            return Some(rect);
        }
        None
    }
}

pub fn resolve_perch_target(
    window: &WebviewWindow,
    tracker: &mut PerchTracker,
) -> Option<ScreenRect> {
    let pet_hwnd = window.hwnd().map(|h| h.0).unwrap_or(null_mut());
    unsafe {
        let fg = GetForegroundWindow();
        if !fg.is_null()
            && fg != pet_hwnd
            && !is_shell_or_desktop(fg)
            && IsWindowVisible(fg) != 0
            && IsIconic(fg) == 0
        {
            tracker.last_target = fg;
        }

        let candidate = tracker.last_target;
        if candidate.is_null()
            || candidate == pet_hwnd
            || IsWindowVisible(candidate) == 0
            || IsIconic(candidate) != 0
        {
            return None;
        }
        get_visible_frame_rect(candidate).map(to_screen_rect)
    }
}
