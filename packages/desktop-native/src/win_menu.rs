use std::ffi::c_void;
use std::ptr::null;

use windows_sys::Win32::Foundation::POINT;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    AppendMenuW, CreatePopupMenu, DestroyMenu, GetCursorPos, PostMessageW, SetForegroundWindow,
    TrackPopupMenuEx, MF_CHECKED, MF_POPUP, MF_SEPARATOR, MF_STRING, MF_UNCHECKED, TPM_NONOTIFY,
    TPM_RETURNCMD, TPM_RIGHTBUTTON, WM_NULL,
};

use crate::protocol::PetRuntimeSnapshot;

const ID_SKIN_BASE: u32 = 1000;
const ID_PERSONA_KAWAII: u32 = 1900;
const ID_PERSONA_GEEK: u32 = 1901;
const ID_PERSONA_SNARKY: u32 = 1902;
const ID_PERSONA_SILENT: u32 = 1903;
const ID_FOCUS_PET_HOUSE: u32 = 2000;
const ID_TOGGLE_POMODORO: u32 = 2001;
const ID_SCALE_75: u32 = 2010;
const ID_SCALE_100: u32 = 2011;
const ID_SCALE_125: u32 = 2012;
const ID_TOGGLE_GRAVITY: u32 = 2020;
const ID_TOGGLE_PERCH: u32 = 2021;
const ID_TOGGLE_FULLSCREEN_DND: u32 = 2022;
const ID_TOGGLE_SOUND: u32 = 2023;
const ID_TOGGLE_MUTED_BUBBLES: u32 = 2024;
const ID_RESET_POSITION: u32 = 2030;
const ID_HIDE_TO_TRAY: u32 = 2031;
const ID_QUIT: u32 = 2099;

const PERSONAS: &[(&str, &str, u32)] = &[
    ("kawaii", "元气萌宠", ID_PERSONA_KAWAII),
    ("geek", "严谨极客", ID_PERSONA_GEEK),
    ("snarky", "毒舌社畜", ID_PERSONA_SNARKY),
    ("silent", "极简静默", ID_PERSONA_SILENT),
];

#[derive(Debug, Clone, PartialEq)]
pub enum MenuCommand {
    SwitchSkin(String),
    SwitchPersona(String),
    FocusPetHouse,
    TogglePomodoro,
    SetScale(f64),
    ToggleGravity,
    ToggleTitlebarPerch,
    ToggleFullscreenDnd,
    ToggleSound,
    ToggleMutedBubbles,
    ResetPosition,
    HideToTray,
    Quit,
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

unsafe fn append_item(menu: *mut c_void, id: usize, label: &str, checked: bool) {
    let flags = MF_STRING | if checked { MF_CHECKED } else { MF_UNCHECKED };
    let w = wide(label);
    AppendMenuW(menu, flags, id, w.as_ptr());
}

unsafe fn append_sep(menu: *mut c_void) {
    AppendMenuW(menu, MF_SEPARATOR, 0, null());
}

unsafe fn build_skin_submenu(snap: &PetRuntimeSnapshot) -> *mut c_void {
    let sub = CreatePopupMenu();
    if sub.is_null() {
        return sub;
    }
    for (idx, pet) in snap.available_pets.iter().enumerate() {
        let label = if pet.display_name.is_empty() { &pet.id } else { &pet.display_name };
        let active = pet.id == snap.active_pet.id;
        append_item(sub, (ID_SKIN_BASE as usize) + idx, label, active);
    }
    sub
}

unsafe fn build_persona_submenu(persona: Option<&str>) -> *mut c_void {
    let sub = CreatePopupMenu();
    if sub.is_null() {
        return sub;
    }
    let active = persona.unwrap_or("kawaii");
    for &(id, label, cmd_id) in PERSONAS {
        append_item(sub, cmd_id as usize, label, active == id);
    }
    sub
}

unsafe fn build_scale_submenu(scale: f64) -> *mut c_void {
    let sub = CreatePopupMenu();
    if sub.is_null() {
        return sub;
    }
    append_item(sub, ID_SCALE_75 as usize, "75% (小)", (scale - 0.75).abs() < 0.05);
    append_item(sub, ID_SCALE_100 as usize, "100% (标准)", (scale - 1.0).abs() < 0.05);
    append_item(sub, ID_SCALE_125 as usize, "125% (大)", (scale - 1.25).abs() < 0.05);
    sub
}

/// Displays a native Win32 popup context menu at the cursor and returns the selected command.
pub fn show_context_menu(hwnd: *mut c_void, snap: &PetRuntimeSnapshot) -> Option<MenuCommand> {
    unsafe {
        let menu = CreatePopupMenu();
        if menu.is_null() {
            return None;
        }
        populate_main_menu(menu, snap);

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

        decode_command(cmd, snap)
    }
}

unsafe fn populate_main_menu(menu: *mut c_void, snap: &PetRuntimeSnapshot) {
    append_item(menu, ID_FOCUS_PET_HOUSE as usize, "🏠 切回 Antigravity / 宠物屋", false);
    append_sep(menu);

    let skin_sub = build_skin_submenu(snap);
    if !skin_sub.is_null() {
        let title = wide("切换皮肤");
        AppendMenuW(menu, MF_POPUP, skin_sub as usize, title.as_ptr());
    }
    let persona_sub = build_persona_submenu(snap.profile.persona.as_deref());
    if !persona_sub.is_null() {
        let title = wide("💬 切换性格");
        AppendMenuW(menu, MF_POPUP, persona_sub as usize, title.as_ptr());
    }
    let scale_sub = build_scale_submenu(snap.profile.scale_preset);
    if !scale_sub.is_null() {
        let title = wide("缩放比例");
        AppendMenuW(menu, MF_POPUP, scale_sub as usize, title.as_ptr());
    }
    append_sep(menu);

    let pomo_active = snap.pomodoro.as_ref().is_some_and(|p| p.active);
    let pomo_label = if pomo_active { "停止番茄钟" } else { "开始番茄钟 (25m)" };
    append_item(menu, ID_TOGGLE_POMODORO as usize, pomo_label, pomo_active);
    append_sep(menu);

    let p = &snap.profile;
    append_item(menu, ID_TOGGLE_GRAVITY as usize, "重力物理", p.gravity_enabled);
    append_item(menu, ID_TOGGLE_PERCH as usize, "窗口标题栏栖息", p.titlebar_perch_enabled);
    append_item(menu, ID_TOGGLE_FULLSCREEN_DND as usize, "全屏自动隐藏", p.auto_hide_fullscreen);
    append_item(menu, ID_TOGGLE_SOUND as usize, "提示音效", p.sound_enabled);
    append_item(menu, ID_TOGGLE_MUTED_BUBBLES as usize, "静默气泡", p.muted_bubbles);
    append_sep(menu);

    append_item(menu, ID_RESET_POSITION as usize, "重置位置", false);
    append_item(menu, ID_HIDE_TO_TRAY as usize, "隐藏到托盘", false);
    append_item(menu, ID_QUIT as usize, "退出", false);
}

fn decode_command(cmd: u32, snap: &PetRuntimeSnapshot) -> Option<MenuCommand> {
    if cmd == 0 {
        return None;
    }
    if cmd >= ID_SKIN_BASE && cmd < ID_SKIN_BASE + snap.available_pets.len() as u32 {
        let idx = (cmd - ID_SKIN_BASE) as usize;
        return Some(MenuCommand::SwitchSkin(snap.available_pets[idx].id.clone()));
    }
    match cmd {
        ID_PERSONA_KAWAII => Some(MenuCommand::SwitchPersona("kawaii".to_string())),
        ID_PERSONA_GEEK => Some(MenuCommand::SwitchPersona("geek".to_string())),
        ID_PERSONA_SNARKY => Some(MenuCommand::SwitchPersona("snarky".to_string())),
        ID_PERSONA_SILENT => Some(MenuCommand::SwitchPersona("silent".to_string())),
        ID_FOCUS_PET_HOUSE => Some(MenuCommand::FocusPetHouse),
        ID_TOGGLE_POMODORO => Some(MenuCommand::TogglePomodoro),
        ID_SCALE_75 => Some(MenuCommand::SetScale(0.75)),
        ID_SCALE_100 => Some(MenuCommand::SetScale(1.0)),
        ID_SCALE_125 => Some(MenuCommand::SetScale(1.25)),
        ID_TOGGLE_GRAVITY => Some(MenuCommand::ToggleGravity),
        ID_TOGGLE_PERCH => Some(MenuCommand::ToggleTitlebarPerch),
        ID_TOGGLE_FULLSCREEN_DND => Some(MenuCommand::ToggleFullscreenDnd),
        ID_TOGGLE_SOUND => Some(MenuCommand::ToggleSound),
        ID_TOGGLE_MUTED_BUBBLES => Some(MenuCommand::ToggleMutedBubbles),
        ID_RESET_POSITION => Some(MenuCommand::ResetPosition),
        ID_HIDE_TO_TRAY => Some(MenuCommand::HideToTray),
        ID_QUIT => Some(MenuCommand::Quit),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_persona_and_focus_commands() {
        let snap = PetRuntimeSnapshot::default();
        assert_eq!(decode_command(ID_PERSONA_KAWAII, &snap), Some(MenuCommand::SwitchPersona("kawaii".into())));
        assert_eq!(decode_command(ID_PERSONA_GEEK, &snap), Some(MenuCommand::SwitchPersona("geek".into())));
        assert_eq!(decode_command(ID_PERSONA_SNARKY, &snap), Some(MenuCommand::SwitchPersona("snarky".into())));
        assert_eq!(decode_command(ID_PERSONA_SILENT, &snap), Some(MenuCommand::SwitchPersona("silent".into())));
        assert_eq!(decode_command(ID_FOCUS_PET_HOUSE, &snap), Some(MenuCommand::FocusPetHouse));
    }
}
