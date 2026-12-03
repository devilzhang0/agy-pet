//! Win32 platform helpers: single-instance mutex, monitor work area, DWM frame bounds, and host focus.

use std::ffi::c_void;
use std::ptr::{null, null_mut};
use windows_sys::core::BOOL;
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, POINT, RECT},
    Graphics::Gdi::{
        GetDC, GetDeviceCaps, GetMonitorInfoW, MonitorFromPoint, MonitorFromWindow, ReleaseDC,
        LOGPIXELSX, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    },
    UI::WindowsAndMessaging::{
        BringWindowToTop, EnumWindows, FindWindowW, GetClassNameW, GetCursorPos, GetDesktopWindow,
        GetForegroundWindow, GetShellWindow, GetWindowRect, GetWindowThreadProcessId, IsIconic,
        IsWindowVisible, PostMessageW, SetForegroundWindow, ShowWindow, SW_HIDE, SW_RESTORE,
        SW_SHOWNOACTIVATE, WM_CLOSE,
    },
};

pub const WINDOW_TITLE: &str = "Antigravity Desktop Pet";
const MUTEX_NAME: &str = "Local\\AntigravityDesktopPet_SingleInstance_v1\0";
const ERROR_ALREADY_EXISTS: u32 = 183;
const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
const DWMWA_EXTENDED_FRAME_BOUNDS: u32 = 9;

#[link(name = "kernel32")]
extern "system" {
    fn CreateMutexW(attrs: *const c_void, initial_owner: i32, name: *const u16) -> *mut c_void;
    fn GetLastError() -> u32;
    fn GetModuleHandleW(lp_module_name: *const u16) -> *mut c_void;
    fn GetProcAddress(h_module: *mut c_void, lp_proc_name: *const u8) -> *const c_void;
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScreenRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl ScreenRect {
    pub fn width(&self) -> i32 {
        (self.right - self.left).max(0)
    }

    pub fn from_rect(r: RECT) -> Self {
        Self { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
    }
}

pub fn to_wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn find_existing_pet_hwnd() -> HWND {
    let title = to_wide_null(WINDOW_TITLE);
    unsafe { FindWindowW(null(), title.as_ptr()) }
}

/// Requests an existing native pet window to close gracefully via WM_CLOSE.
pub fn request_close_existing() {
    let existing = find_existing_pet_hwnd();
    if !existing.is_null() {
        unsafe {
            PostMessageW(existing, WM_CLOSE, 0, 0);
        }
    }
}

/// Acquires the single-instance named mutex. Returns false if another instance is already running.
pub fn acquire_single_instance() -> bool {
    let mutex_name: Vec<u16> = MUTEX_NAME.encode_utf16().collect();
    unsafe {
        let handle = CreateMutexW(null(), 1, mutex_name.as_ptr());
        if handle.is_null() {
            return true;
        }
        if GetLastError() == ERROR_ALREADY_EXISTS {
            let existing = find_existing_pet_hwnd();
            if !existing.is_null() {
                ShowWindow(existing, SW_SHOWNOACTIVATE);
            }
            return false;
        }
        // Intentionally leaked so the OS holds the mutex for the process lifetime.
        let _ = handle;
        true
    }
}

/// Enables Per-Monitor V2 DPI awareness via user32.dll when supported (Windows 10 1703+).
pub fn enable_per_monitor_dpi_awareness() {
    type SetDpiCtxFn = unsafe extern "system" fn(*mut c_void) -> i32;
    let module_name = to_wide_null("user32.dll");
    unsafe {
        let hmod = GetModuleHandleW(module_name.as_ptr());
        if hmod.is_null() { return; }
        let proc = GetProcAddress(hmod, b"SetProcessDpiAwarenessContext\0".as_ptr());
        if !proc.is_null() {
            let func: SetDpiCtxFn = std::mem::transmute(proc);
            let _ = func((-4isize) as *mut c_void);
        }
    }
}

pub fn dpi_scale() -> f64 {
    unsafe {
        let hdc = GetDC(null_mut());
        if hdc.is_null() {
            return 1.0;
        }
        let dpi = GetDeviceCaps(hdc, LOGPIXELSX as i32);
        ReleaseDC(null_mut(), hdc);
        if dpi > 0 { (dpi as f64) / 96.0 } else { 1.0 }
    }
}

pub fn work_area_at(x: i32, y: i32) -> Option<ScreenRect> {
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
        Some(ScreenRect::from_rect(mi.rcWork))
    }
}

pub fn cursor_position() -> Option<(i32, i32)> {
    let mut pt = POINT { x: 0, y: 0 };
    if unsafe { GetCursorPos(&mut pt) } == 0 {
        return None;
    }
    Some((pt.x, pt.y))
}

pub fn show_without_activation(hwnd: HWND) {
    unsafe {
        ShowWindow(hwnd, SW_SHOWNOACTIVATE);
    }
}

pub fn hide_window(hwnd: HWND) {
    unsafe {
        ShowWindow(hwnd, SW_HIDE);
    }
}

fn is_shell_or_desktop(hwnd: HWND) -> bool {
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

pub fn is_foreground_fullscreen(pet_hwnd: HWND) -> bool {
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
        if GetWindowRect(hwnd, &mut rect) != 0 { Some(rect) } else { None }
    }
}

pub fn resolve_perch_target(pet_hwnd: HWND, last_target: &mut HWND) -> Option<ScreenRect> {
    unsafe {
        let fg = GetForegroundWindow();
        if !fg.is_null()
            && fg != pet_hwnd
            && !is_shell_or_desktop(fg)
            && IsWindowVisible(fg) != 0
            && IsIconic(fg) == 0
        {
            *last_target = fg;
        }
        let candidate = *last_target;
        if candidate.is_null()
            || candidate == pet_hwnd
            || IsWindowVisible(candidate) == 0
            || IsIconic(candidate) != 0
        {
            return None;
        }
        get_visible_frame_rect(candidate).map(ScreenRect::from_rect)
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
    if let Some(exe) = get_process_exe_lower(pid) {
        if exe.ends_with("\\antigravity.exe") {
            *(lparam as *mut HWND) = hwnd;
            return 0;
        }
    }
    1
}

#[allow(dead_code)]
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
