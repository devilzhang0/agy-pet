use std::ffi::c_void;
use std::ptr::{null, null_mut};

use windows_sys::Win32::Foundation::POINT;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    AppendMenuW, CreatePopupMenu, DestroyMenu, GetCursorPos, LoadIconW, PostMessageW,
    SetForegroundWindow, TrackPopupMenuEx, IDI_APPLICATION, MF_SEPARATOR, MF_STRING, TPM_NONOTIFY,
    TPM_RETURNCMD, TPM_RIGHTBUTTON, WM_LBUTTONDBLCLK, WM_LBUTTONUP, WM_NULL, WM_RBUTTONUP,
};

pub const WM_TRAY_CALLBACK: u32 = 0x8000 + 20;

const NIM_ADD: u32 = 0x0000_0000;
const NIM_DELETE: u32 = 0x0000_0002;
const NIF_MESSAGE: u32 = 0x0000_0001;
const NIF_ICON: u32 = 0x0000_0002;
const NIF_TIP: u32 = 0x0000_0004;

const TRAY_UID: u32 = 1;
const ID_TRAY_REVEAL: u32 = 3001;
const ID_TRAY_RESET: u32 = 3002;
const ID_TRAY_QUIT: u32 = 3003;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrayAction {
    Reveal,
    ResetPosition,
    Quit,
}

#[repr(C)]
struct NotifyIconDataW {
    cb_size: u32,
    hwnd: *mut c_void,
    u_id: u32,
    u_flags: u32,
    u_callback_message: u32,
    h_icon: *mut c_void,
    sz_tip: [u16; 128],
    dw_state: u32,
    dw_state_mask: u32,
    sz_info: [u16; 256],
    u_timeout_or_version: u32,
    sz_info_title: [u16; 64],
    dw_info_flags: u32,
    guid_item: [u8; 16],
    h_balloon_icon: *mut c_void,
}

#[link(name = "shell32", kind = "raw-dylib")]
extern "system" {
    fn Shell_NotifyIconW(dw_message: u32, lp_data: *const NotifyIconDataW) -> i32;
}

/// Manages a lazy Win32 system tray icon that is only registered while the pet is hidden.
pub struct LazyTray {
    visible: bool,
}

impl LazyTray {
    pub fn new() -> Self {
        Self { visible: false }
    }

    pub fn ensure_shown(&mut self, hwnd: *mut c_void) {
        if self.visible || hwnd.is_null() {
            return;
        }
        unsafe {
            let mut nid: NotifyIconDataW = std::mem::zeroed();
            nid.cb_size = std::mem::size_of::<NotifyIconDataW>() as u32;
            nid.hwnd = hwnd;
            nid.u_id = TRAY_UID;
            nid.u_flags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
            nid.u_callback_message = WM_TRAY_CALLBACK;
            nid.h_icon = LoadIconW(null_mut(), IDI_APPLICATION);
            write_wide_slice(&mut nid.sz_tip, "Antigravity Desktop Pet");

            if Shell_NotifyIconW(NIM_ADD, &nid) != 0 {
                self.visible = true;
            } else {
                eprintln!("[WinTray] Shell_NotifyIconW(NIM_ADD) failed");
            }
        }
    }

    pub fn destroy(&mut self, hwnd: *mut c_void) {
        if !self.visible || hwnd.is_null() {
            return;
        }
        unsafe {
            let mut nid: NotifyIconDataW = std::mem::zeroed();
            nid.cb_size = std::mem::size_of::<NotifyIconDataW>() as u32;
            nid.hwnd = hwnd;
            nid.u_id = TRAY_UID;
            Shell_NotifyIconW(NIM_DELETE, &nid);
        }
        self.visible = false;
    }

    pub fn handle_tray_message(&mut self, hwnd: *mut c_void, lparam: isize) -> Option<TrayAction> {
        let msg = (lparam as u32) & 0xFFFF;
        match msg {
            WM_LBUTTONUP | WM_LBUTTONDBLCLK => Some(TrayAction::Reveal),
            WM_RBUTTONUP => show_tray_menu(hwnd),
            _ => None,
        }
    }
}

fn write_wide_slice(dst: &mut [u16], text: &str) {
    let max = dst.len().saturating_sub(1);
    for (i, ch) in text.encode_utf16().take(max).enumerate() {
        dst[i] = ch;
    }
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

fn show_tray_menu(hwnd: *mut c_void) -> Option<TrayAction> {
    unsafe {
        let menu = CreatePopupMenu();
        if menu.is_null() {
            return None;
        }
        let s_reveal = wide("显示桌面宠物");
        let s_reset = wide("重置位置");
        let s_quit = wide("退出");
        AppendMenuW(menu, MF_STRING, ID_TRAY_REVEAL as usize, s_reveal.as_ptr());
        AppendMenuW(menu, MF_STRING, ID_TRAY_RESET as usize, s_reset.as_ptr());
        AppendMenuW(menu, MF_SEPARATOR, 0, null());
        AppendMenuW(menu, MF_STRING, ID_TRAY_QUIT as usize, s_quit.as_ptr());

        let mut pt = POINT { x: 0, y: 0 };
        GetCursorPos(&mut pt);
        SetForegroundWindow(hwnd);
        let cmd = TrackPopupMenuEx(
            menu,
            TPM_RETURNCMD | TPM_RIGHTBUTTON | TPM_NONOTIFY,
            pt.x,
            pt.y,
            hwnd,
            null(),
        ) as u32;
        PostMessageW(hwnd, WM_NULL, 0, 0);
        DestroyMenu(menu);

        match cmd {
            ID_TRAY_REVEAL => Some(TrayAction::Reveal),
            ID_TRAY_RESET => Some(TrayAction::ResetPosition),
            ID_TRAY_QUIT => Some(TrayAction::Quit),
            _ => None,
        }
    }
}
