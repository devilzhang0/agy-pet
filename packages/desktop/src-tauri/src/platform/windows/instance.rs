//! Single-instance Named Mutex and graceful WM_CLOSE shutdown (Win32).

use std::ffi::c_void;
use std::ptr::null;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    FindWindowW, PostMessageW, ShowWindow, SW_SHOWNOACTIVATE, WM_CLOSE,
};

const ERROR_ALREADY_EXISTS: u32 = 183;
const MUTEX_NAME: &str = "Local\\AntigravityDesktopPet_SingleInstance_v1\0";
const WINDOW_TITLE: &str = "Antigravity Desktop Pet\0";

#[link(name = "kernel32")]
extern "system" {
    fn CreateMutexW(
        lp_mutex_attributes: *const c_void,
        b_initial_owner: i32,
        lp_name: *const u16,
    ) -> *mut c_void;
    fn GetLastError() -> u32;
}

fn find_existing_pet_hwnd() -> *mut c_void {
    let title: Vec<u16> = WINDOW_TITLE.encode_utf16().collect();
    unsafe { FindWindowW(null(), title.as_ptr()) }
}

pub fn request_close_existing() {
    let existing = find_existing_pet_hwnd();
    if !existing.is_null() {
        unsafe {
            PostMessageW(existing, WM_CLOSE, 0, 0);
        }
    }
}

pub fn acquire_single_instance() -> bool {
    let mutex_name: Vec<u16> = MUTEX_NAME.encode_utf16().collect();
    unsafe {
        let handle = CreateMutexW(null(), 1, mutex_name.as_ptr());
        if handle.is_null() {
            return true;
        }
        if GetLastError() == ERROR_ALREADY_EXISTS {
            let existing_hwnd = find_existing_pet_hwnd();
            if !existing_hwnd.is_null() {
                ShowWindow(existing_hwnd, SW_SHOWNOACTIVATE);
            }
            return false;
        }
        // Mutex handle intentionally leaked: it must live for the whole process lifetime.
        let _ = handle;
        true
    }
}
