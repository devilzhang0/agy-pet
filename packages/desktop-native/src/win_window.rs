//! Native Win32 layered window host: UpdateLayeredWindow, overlays, menu, tray, physics, and drag.

use std::{collections::VecDeque, f64::consts::PI, ffi::c_void, ptr::{null, null_mut}, sync::{Arc, Mutex}};
use windows_sys::Win32::{Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM}, Graphics::Gdi::{CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, ReleaseDC, SelectObject, AC_SRC_ALPHA, AC_SRC_OVER, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, BLENDFUNCTION, DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ}, UI::Input::KeyboardAndMouse::{ReleaseCapture, SetCapture}, UI::WindowsAndMessaging::{CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW, GetWindowLongPtrW, KillTimer, LoadCursorW, PostMessageW, PostQuitMessage, RegisterClassW, SetTimer, SetWindowLongPtrW, SetWindowPos, TranslateMessage, UpdateLayeredWindow, GWLP_USERDATA, IDC_ARROW, MSG, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER, ULW_ALPHA, WM_APP, WM_CLOSE, WM_DESTROY, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEMOVE, WM_RBUTTONUP, WM_TIMER, WNDCLASSW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP}};
use crate::{daemon_client::{self, DaemonEvent}, overlay, protocol::PetRuntimeSnapshot, sound, sprite::{self, SpriteSheet}, win_menu::{self, MenuCommand}, win_platform::{self, WINDOW_TITLE}, win_text, win_tray::{LazyTray, TrayAction, WM_TRAY_CALLBACK}};

const CLASS_NAME: &str = "AntigravityDesktopPetClass";
const CS_DBLCLKS: u32 = 0x0008;
const WM_LBUTTONDBLCLK: u32 = 0x0203;
const WM_DPICHANGED: u32 = 0x02E0;
const WM_DAEMON_EVENT: u32 = WM_APP + 1; const WM_SPRITE_LOADED: u32 = WM_APP + 2;
const TIMER_ANIM: usize = 1; const TIMER_PHYSICS: usize = 2;
#[link(name = "kernel32")]
extern "system" { fn GetModuleHandleW(lp_module_name: *const u16) -> *mut c_void; }
type EventQueue = Arc<Mutex<VecDeque<DaemonEvent>>>;
type PendingSprite = Arc<Mutex<Option<(String, SpriteSheet)>>>;
type OverlayKey = (u32, u32, u32, bool, String, bool, bool, u32, u32);
struct DragState { active: bool, moved: bool, cursor: (i32, i32), win: (i32, i32) }
struct PhysicsState { vy: f64, ms: u32, tick: u32, hidden_fs: bool, hidden_tray: bool, last_perch: HWND, perch_bounds: Option<(i32, i32)>, walk_dir: i32, rng: u64 }
#[derive(Default)]
struct OverlayCache { key: Option<OverlayKey>, bgra: Vec<u8>, bubble_rect: Option<(i32, i32, i32, i32)> }
impl OverlayCache {
    fn invalidate(&mut self) {
        self.key = None;
        self.bubble_rect = None;
        self.bgra.clear();
    }
    fn refresh(&mut self, w: u32, h: u32, eff_scale: f64, snap: &PetRuntimeSnapshot) {
        let show_bubble = !snap.profile.muted_bubbles && !snap.bubble_text.trim().is_empty();
        let (pomo_active, pomo_rem, pomo_total) = snap.pomodoro.as_ref().filter(|p| p.active).map_or((false, 0, 0), |p| (true, p.remaining_sec, p.total_sec));
        let key: OverlayKey = (w, h, (eff_scale * 1000.0).round() as u32, show_bubble, if show_bubble { snap.bubble_text.clone() } else { String::new() }, snap.actionable_bubble, pomo_active, pomo_rem, pomo_total);
        if self.key.as_ref() == Some(&key) { return; }
        (self.key, self.bubble_rect) = (Some(key), None);
        if !show_bubble && !pomo_active { self.bgra.clear(); self.bgra.shrink_to_fit(); return; }
        self.bgra.clear(); self.bgra.resize((w as usize).saturating_mul(h as usize).saturating_mul(4), 0);
        if show_bubble {
            let txt = if snap.actionable_bubble { format!("{} 切回 ↗", snap.bubble_text) } else { snap.bubble_text.clone() };
            let font_px = (12.0 * eff_scale) as f32;
            let max_text_w = ((w as f32 - 8.0) - (20.0 * eff_scale as f32).round()).max(40.0);
            let measured = win_text::measure_text_size(&txt, font_px, max_text_w);
            let layout = overlay::draw_speech_bubble_bg_sized(&mut self.bgra, w, h, eff_scale, snap.actionable_bubble, measured);
            win_text::draw_color_emoji_text(&mut self.bgra, w, h, layout.text_rect, &txt, font_px, (241, 245, 249), true);
            self.bubble_rect = Some(layout.rect);
        }
        if pomo_active {
            let prog = if pomo_total > 0 { 1.0 - (pomo_rem as f32 / pomo_total as f32) } else { 0.0 };
            let r = overlay::draw_pomodoro_ring(&mut self.bgra, w, h, eff_scale, prog.clamp(0.0, 1.0));
            win_text::draw_color_emoji_text(&mut self.bgra, w, h, r, &format!("{:02}:{:02}", pomo_rem / 60, pomo_rem % 60), (10.5 * eff_scale) as f32, (248, 250, 252), true);
        }
    }
}
struct PresentSurface { w: i32, h: i32, mem_dc: HDC, bmp: HBITMAP, old_bmp: HGDIOBJ, bits: *mut u8 }
impl Default for PresentSurface { fn default() -> Self { Self { w: 0, h: 0, mem_dc: null_mut(), bmp: null_mut(), old_bmp: null_mut(), bits: null_mut() } } }
impl Drop for PresentSurface { fn drop(&mut self) { self.release(); } }
impl PresentSurface {
    fn release(&mut self) {
        unsafe {
            if !self.mem_dc.is_null() && !self.old_bmp.is_null() { SelectObject(self.mem_dc, self.old_bmp); }
            if !self.bmp.is_null() { DeleteObject(self.bmp); }
            if !self.mem_dc.is_null() { DeleteDC(self.mem_dc); }
        }
        (self.w, self.h, self.mem_dc, self.bmp, self.old_bmp, self.bits) = (0, 0, null_mut(), null_mut(), null_mut(), null_mut());
    }
    fn ensure(&mut self, w: i32, h: i32) -> bool {
        if self.w == w && self.h == h && !self.bits.is_null() { return true; }
        self.release();
        unsafe {
            let (screen_dc, mut bits) = (GetDC(null_mut()), null_mut());
            let mem_dc = CreateCompatibleDC(screen_dc);
            let mut bmi: BITMAPINFO = std::mem::zeroed();
            bmi.bmiHeader = BITMAPINFOHEADER { biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32, biWidth: w, biHeight: -h, biPlanes: 1, biBitCount: 32, biCompression: BI_RGB, ..std::mem::zeroed() };
            let bmp = CreateDIBSection(screen_dc, &bmi, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
            ReleaseDC(null_mut(), screen_dc);
            if mem_dc.is_null() || bmp.is_null() || bits.is_null() {
                if !bmp.is_null() { DeleteObject(bmp); }
                if !mem_dc.is_null() { DeleteDC(mem_dc); }
                return false;
            }
            (self.w, self.h, self.mem_dc, self.bmp, self.old_bmp, self.bits) = (w, h, mem_dc, bmp, SelectObject(mem_dc, bmp), bits as *mut u8);
            true
        }
    }
    fn present(&mut self, hwnd: HWND, x: i32, y: i32, w: i32, h: i32, bgra: &[u8]) {
        if w <= 0 || h <= 0 || bgra.len() < (w * h * 4) as usize || !self.ensure(w, h) { return; }
        unsafe {
            std::ptr::copy_nonoverlapping(bgra.as_ptr(), self.bits, (w * h * 4) as usize);
            let (pd, ps, sz) = (POINT { x, y }, POINT { x: 0, y: 0 }, SIZE { cx: w, cy: h });
            let blend = BLENDFUNCTION { BlendOp: AC_SRC_OVER as u8, BlendFlags: 0, SourceConstantAlpha: 255, AlphaFormat: AC_SRC_ALPHA as u8 };
            UpdateLayeredWindow(hwnd, null_mut(), &pd, &sz, self.mem_dc, &ps, 0, &blend, ULW_ALPHA);
        }
    }
}
struct PetState {
    hwnd: HWND, port: u16, dpi: f64, scale: f64, x: i32, y: i32, w: i32, h: i32,
    pos_restored: bool, snap: PetRuntimeSnapshot, walk_row: Option<u32>,
    sprite_url: String, sprite: Option<SpriteSheet>, skin_gen: u64, overlay_gen: u64,
    frame_idx: usize, gaze: Option<u8>, last_key: (u64, u64, u32, u32, i32, i32, usize),
    last_sound_seq: Option<u64>, overlay_cache: OverlayCache, surface: PresentSurface,
    phys: PhysicsState, drag: DragState, tray: LazyTray, events: EventQueue, pending_sprite: PendingSprite,
}
impl PetState {
    fn new(port: u16, dpi: f64, events: EventQueue) -> Self {
        let (w, h) = ((240.0 * dpi).round() as i32, (290.0 * dpi).round() as i32);
        let (x, y) = bottom_right_pos(w, h);
        Self {
            hwnd: null_mut(), port, dpi, scale: 1.0, x, y, w, h, pos_restored: false,
            snap: PetRuntimeSnapshot::default(), walk_row: None, sprite_url: String::new(),
            sprite: None, skin_gen: 0, overlay_gen: 0, frame_idx: 0, gaze: None,
            last_key: (u64::MAX, 0, 0, 0, 0, 0, 0), last_sound_seq: None,
            overlay_cache: OverlayCache::default(), surface: PresentSurface::default(),
            phys: PhysicsState { vy: 0.0, ms: 45, tick: 0, hidden_fs: false, hidden_tray: false, last_perch: null_mut(), perch_bounds: None, walk_dir: 1, rng: 0x9E37_79B9_7F4A_7C15 },
            drag: DragState { active: false, moved: false, cursor: (0, 0), win: (x, y) },
            tray: LazyTray::new(), events, pending_sprite: Arc::new(Mutex::new(None)),
        }
    }
    fn apply_snapshot(&mut self, snap: PetRuntimeSnapshot) {
        if self.last_sound_seq.is_some_and(|p| snap.sound_cue_seq > p) && snap.profile.sound_enabled {
            if let Some(kind) = snap.sound_cue_kind.as_deref() { sound::play_chime(kind); }
        }
        self.last_sound_seq = Some(snap.sound_cue_seq);
        if self.snap.state_row != snap.state_row { self.frame_idx = 0; }
        if snap.state != "idle" || snap.profile.pinned_position { self.walk_row = None; }
        let target_scale = snap.profile.scale_preset.clamp(0.5, 2.0);
        if (target_scale - self.scale).abs() > 0.01 { self.resize_bottom_anchored(target_scale); }
        if !self.pos_restored {
            self.pos_restored = true;
            if let (Some(sx), Some(sy)) = (snap.profile.saved_x, snap.profile.saved_y) { self.move_to(sx.round() as i32, sy.round() as i32); }
        }
        if !snap.active_pet.sprite_url.is_empty() && snap.active_pet.sprite_url != self.sprite_url {
            self.sprite_url = snap.active_pet.sprite_url.clone();
            spawn_sprite_loader(self.hwnd, snap.active_pet.sprite_url.clone(), snap.active_pet.sprite_version_number, Arc::clone(&self.pending_sprite));
        }
        (self.snap, self.overlay_gen) = (snap, self.overlay_gen.wrapping_add(1));
        self.render_if_dirty();
    }
    fn resize_bottom_anchored(&mut self, scale: f64) {
        self.scale = scale;
        let (nw, nh) = ((240.0 * scale * self.dpi).round().max(64.0) as i32, (290.0 * scale * self.dpi).round().max(64.0) as i32);
        (self.x, self.y, self.w, self.h, self.last_key) = (self.x + (self.w - nw) / 2, self.y + self.h - nh, nw, nh, (u64::MAX, 0, 0, 0, 0, 0, 0));
        self.render_if_dirty();
    }
    fn move_to(&mut self, x: i32, y: i32) {
        if x == self.x && y == self.y { return; }
        (self.x, self.y) = (x, y);
        unsafe { SetWindowPos(self.hwnd, null_mut(), x, y, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE); }
    }
    fn reset_position(&mut self) {
        let (rx, ry) = bottom_right_pos(self.w, self.h); self.phys.vy = 0.0; self.move_to(rx, ry);
        post_control_async(self.port, serde_json::json!({ "action": "update_prefs", "savedX": null, "savedY": null, "titlebarPerchEnabled": false }));
    }
    fn render_if_dirty(&mut self) {
        let Some(sheet) = self.sprite.as_ref() else { return; };
        let eff_row = self.walk_row.unwrap_or(self.snap.state_row);
        let (row, col) = if sheet.sprite_version() == 2 && eff_row == 0 {
            self.gaze.map(sprite::resolve_v2_gaze_cell).unwrap_or_else(|| { let c = sheet.valid_columns_for_row(0); (0, c.get(self.frame_idx % c.len().max(1)).copied().unwrap_or(0)) })
        } else {
            let c = sheet.valid_columns_for_row(eff_row);
            (eff_row, c.get(self.frame_idx % c.len().max(1)).copied().unwrap_or(0))
        };
        let key = (self.skin_gen, self.overlay_gen, row, col, self.w, self.h, if self.snap.active_clones.is_empty() { 0 } else { self.frame_idx });
        if key == self.last_key { return; }
        self.last_key = key;
        let (w, h, eff_scale) = (self.w as u32, self.h as u32, self.scale * self.dpi);
        let pw = ((w as f64) * 0.80).round() as u32;
        let ph = (((pw as f64) * (208.0 / 192.0)).round() as u32).min(h);
        let pet_box = ((w - pw) / 2, h - ph, pw, ph);
        let mut bgra = sheet.render_frame_premultiplied_bgra(row, col, false, w, h, pet_box);
        if !self.snap.active_clones.is_empty() { sheet.composite_clones_premultiplied_bgra(&mut bgra, w, h, pet_box, &self.snap.active_clones, self.frame_idx as u32); }
        self.overlay_cache.refresh(w, h, eff_scale, &self.snap);
        if !self.overlay_cache.bgra.is_empty() { overlay::blend_premultiplied_bgra(&mut bgra, &self.overlay_cache.bgra); }
        self.surface.present(self.hwnd, self.x, self.y, self.w, self.h, &bgra);
    }
    fn on_physics_tick(&mut self) {
        if self.phys.hidden_tray { return; }
        self.phys.tick = self.phys.tick.wrapping_add(1);
        if self.phys.tick % 12 == 0 {
            let fs = self.snap.profile.auto_hide_fullscreen && win_platform::is_foreground_fullscreen(self.hwnd);
            if fs && !self.phys.hidden_fs { self.phys.hidden_fs = true; win_platform::hide_window(self.hwnd); }
            else if !fs && self.phys.hidden_fs { self.phys.hidden_fs = false; win_platform::show_without_activation(self.hwnd); }
        }
        if self.phys.hidden_fs || self.drag.active { return; }
        self.step_gravity_and_perch(); self.step_idle_walk(); self.step_cursor_gaze();
        let want = if self.phys.vy.abs() > 0.1 { 16 } else { 45 };
        if want != self.phys.ms { self.phys.ms = want; unsafe { SetTimer(self.hwnd, TIMER_PHYSICS, want, None); } }
    }
    fn step_gravity_and_perch(&mut self) {
        let Some((tx, gy)) = compute_landing(self) else { self.phys.vy = 0.0; return; };
        if self.y < gy - 2 || self.phys.vy.abs() > 0.1 {
            self.phys.vy += 2.2;
            let mut ny = (self.y as f64 + self.phys.vy).round() as i32;
            if ny >= gy { ny = gy; self.phys.vy = if self.phys.vy > 7.5 { -self.phys.vy * 0.28 } else { 0.0 }; }
            self.move_to(tx, ny);
        } else if (self.y - gy).abs() > 3 || tx != self.x {
            self.move_to(self.x + ((tx - self.x) as f64 * 0.35).round() as i32, self.y + ((gy - self.y) as f64 * 0.4).round() as i32);
        }
    }
    fn step_idle_walk(&mut self) {
        if self.phys.tick % 20 != 0 || self.snap.state != "idle" || self.snap.profile.pinned_position || self.phys.vy != 0.0 { return; }
        self.phys.rng = self.phys.rng.wrapping_mul(6364136223846793005).wrapping_add(1);
        if ((self.phys.rng >> 32) % 100) < 55 { self.walk_row = None; return; }
        self.walk_row = Some(if self.phys.walk_dir > 0 { 1 } else { 2 });
        let (lo, hi) = self.phys.perch_bounds.unwrap_or_else(|| win_platform::work_area_at(self.x + self.w / 2, self.y + self.h / 2).map(|w| (w.left, (w.right - self.w).max(w.left))).unwrap_or((0, 1600)));
        let (raw_x, clamped) = (self.x + self.phys.walk_dir * 8, (self.x + self.phys.walk_dir * 8).clamp(lo, hi));
        if clamped != raw_x { self.phys.walk_dir = -self.phys.walk_dir; }
        self.move_to(clamped, self.y);
    }
    fn step_cursor_gaze(&mut self) {
        let Some((cx, cy)) = win_platform::cursor_position() else { return; };
        let mut angle = (cy as f64 - (self.y as f64 + self.h as f64 * 0.56)).atan2(cx as f64 - (self.x as f64 + self.w as f64 * 0.5)) + PI / 2.0;
        if angle < 0.0 { angle += PI * 2.0; }
        let sec = (((angle + PI / 16.0) / (PI / 8.0)).floor() as u8) % 16;
        if self.gaze != Some(sec) {
            self.gaze = Some(sec);
            if self.sprite.as_ref().is_some_and(|s| s.sprite_version() == 2) && self.walk_row.unwrap_or(self.snap.state_row) == 0 { self.render_if_dirty(); }
        }
    }
    fn handle_menu_command(&mut self, cmd: MenuCommand) {
        let p = &self.snap.profile;
        match cmd {
            MenuCommand::SwitchSkin(id) => post_control_async(self.port, serde_json::json!({ "action": "switch_skin", "petId": id })),
            MenuCommand::SwitchPersona(persona) => post_control_async(self.port, serde_json::json!({ "action": "update_prefs", "persona": persona })),
            MenuCommand::FocusPetHouse => {
                win_platform::activate_host_app();
                post_control_async(self.port, serde_json::json!({ "action": "set_state", "state": "waving", "bubbleText": "🏠 在 Antigravity 对话说「打开宠物屋」即可打开侧栏~", "durationMs": 4000 }));
            }
            MenuCommand::TogglePomodoro => post_control_async(self.port, serde_json::json!({ "action": "pomodoro", "mode": if self.snap.pomodoro.as_ref().is_some_and(|m| m.active) { "stop" } else { "start" }, "minutes": p.pomodoro_minutes })),
            MenuCommand::SetScale(s) => { self.resize_bottom_anchored(s); post_control_async(self.port, serde_json::json!({ "action": "update_prefs", "scalePreset": s })); }
            MenuCommand::ToggleGravity => post_control_async(self.port, serde_json::json!({ "action": "update_prefs", "gravityEnabled": !p.gravity_enabled })),
            MenuCommand::ToggleTitlebarPerch => post_control_async(self.port, serde_json::json!({ "action": "update_prefs", "titlebarPerchEnabled": !p.titlebar_perch_enabled })),
            MenuCommand::ToggleFullscreenDnd => post_control_async(self.port, serde_json::json!({ "action": "update_prefs", "autoHideFullscreen": !p.auto_hide_fullscreen })),
            MenuCommand::ToggleSound => post_control_async(self.port, serde_json::json!({ "action": "update_prefs", "soundEnabled": !p.sound_enabled })),
            MenuCommand::ToggleMutedBubbles => post_control_async(self.port, serde_json::json!({ "action": "update_prefs", "mutedBubbles": !p.muted_bubbles })),
            MenuCommand::ResetPosition => self.reset_position(),
            MenuCommand::HideToTray => { self.phys.hidden_tray = true; self.tray.ensure_shown(self.hwnd); win_platform::hide_window(self.hwnd); }
            MenuCommand::Quit => { self.tray.destroy(self.hwnd); unsafe { DestroyWindow(self.hwnd); } }
        }
    }
    fn on_dpi_changed(&mut self, wp: WPARAM, lp: LPARAM) {
        let new_dpi = (((wp >> 16) & 0xFFFF) as f64) / 96.0;
        if new_dpi > 0.1 { self.dpi = new_dpi; }
        if lp != 0 {
            let suggested = unsafe { *(lp as *const RECT) };
            (self.x, self.y) = (suggested.left, suggested.top);
        }
        self.w = (240.0 * self.scale * self.dpi).round().max(64.0) as i32;
        self.h = (290.0 * self.scale * self.dpi).round().max(64.0) as i32;
        self.last_key = (u64::MAX, 0, 0, 0, 0, 0, 0);
        self.overlay_cache.invalidate();
        self.surface.release();
        if self.sprite.is_none() {
            unsafe { SetWindowPos(self.hwnd, null_mut(), self.x, self.y, self.w, self.h, SWP_NOZORDER | SWP_NOACTIVATE); }
        } else {
            self.render_if_dirty();
        }
    }
    fn on_double_click(&mut self) {
        if self.drag.active { self.drag.active = false; self.drag.moved = false; unsafe { ReleaseCapture(); } }
        win_platform::activate_host_app();
        post_control_async(self.port, serde_json::json!({ "action": "set_state", "state": "jumping", "bubbleText": "✨ 已切回 Antigravity！", "durationMs": 2200 }));
    }
    fn on_mouse_down(&mut self) {
        let Some((cx, cy)) = win_platform::cursor_position() else { return; };
        if self.snap.actionable_bubble {
            if let Some((bx, by, bw, bh)) = self.overlay_cache.bubble_rect {
                let (rx, ry) = (cx - self.x, cy - self.y);
                if rx >= bx && rx <= bx + bw && ry >= by && ry <= by + bh { win_platform::activate_host_app(); post_control_async(self.port, serde_json::json!({ "action": "dismiss_actionable" })); return; }
            }
        }
        (self.drag, self.phys.vy) = (DragState { active: true, moved: false, cursor: (cx, cy), win: (self.x, self.y) }, 0.0);
        unsafe { SetCapture(self.hwnd); }
    }
    fn on_mouse_up(&mut self) {
        if !self.drag.active { return; }
        self.drag.active = false; unsafe { ReleaseCapture(); }
        let payload = if self.drag.moved { serde_json::json!({ "action": "update_prefs", "savedX": self.x, "savedY": self.y }) } else { serde_json::json!({ "action": "set_state", "state": "jumping", "durationMs": 2500 }) };
        post_control_async(self.port, payload);
    }
}
fn bottom_right_pos(w: i32, h: i32) -> (i32, i32) { win_platform::work_area_at(0, 0).map(|wa| ((wa.right - w - 32).max(wa.left), (wa.bottom - h).max(wa.top))).unwrap_or((1200, 600)) }
fn post_control_async(port: u16, payload: serde_json::Value) { std::thread::spawn(move || if let Err(e) = daemon_client::post_control(port, payload) { eprintln!("[WinWindow] Control POST failed: {e}"); }); }
fn compute_landing(st: &mut PetState) -> Option<(i32, i32)> {
    if st.snap.profile.titlebar_perch_enabled {
        if let Some(f) = win_platform::resolve_perch_target(st.hwnd, &mut st.phys.last_perch).filter(|f| f.width() >= st.w + 24) {
            if let Some(work) = win_platform::work_area_at(f.left + f.width() / 2, f.top.max(0) + 20) {
                let py = f.top - st.h + (10.0 * st.dpi) as i32;
                if py >= work.top - (st.h / 3) { let (lo, hi) = (f.left, (f.right - st.w).max(f.left)); st.phys.perch_bounds = Some((lo, hi)); return Some((st.x.clamp(lo, hi), py)); }
            }
        }
    }
    st.phys.perch_bounds = None;
    st.snap.profile.gravity_enabled.then(|| win_platform::work_area_at(st.x + st.w / 2, st.y + st.h / 2).map(|w| (st.x, w.bottom - st.h))).flatten()
}
fn spawn_sprite_loader(hwnd: HWND, url: String, version: u8, slot: PendingSprite) {
    let hwnd_raw = hwnd as isize;
    std::thread::spawn(move || match daemon_client::fetch_bytes(&url).and_then(|b| SpriteSheet::from_bytes(&b, version)) {
        Ok(sheet) => { if let Ok(mut g) = slot.lock() { *g = Some((url, sheet)); } unsafe { PostMessageW(hwnd_raw as HWND, WM_SPRITE_LOADED, 0, 0); } }
        Err(err) => eprintln!("[WinWindow] Sprite load failed ({url}): {err}"),
    });
}
unsafe extern "system" fn wnd_proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if let Some(st) = (GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut PetState).as_mut() {
        match msg {
            WM_DAEMON_EVENT => {
                while let Some(ev) = st.events.lock().ok().and_then(|mut q| q.pop_front()) {
                    match ev { DaemonEvent::Snapshot(s) => st.apply_snapshot(*s), DaemonEvent::Shutdown => { st.tray.destroy(hwnd); DestroyWindow(hwnd); } DaemonEvent::ConnectionChanged(ok) => if !ok { eprintln!("[WinWindow] Daemon disconnected"); } }
                }
                return 0;
            }
            WM_SPRITE_LOADED => { if let Some((u, sheet)) = st.pending_sprite.lock().ok().and_then(|mut g| g.take()) { if u == st.sprite_url { (st.sprite, st.skin_gen, st.frame_idx) = (Some(sheet), st.skin_gen.wrapping_add(1), 0); st.render_if_dirty(); } } return 0; }
            WM_TRAY_CALLBACK => {
                match st.tray.handle_tray_message(hwnd, lp) {
                    Some(TrayAction::Reveal) => { st.phys.hidden_tray = false; st.tray.destroy(hwnd); win_platform::show_without_activation(hwnd); }
                    Some(TrayAction::ResetPosition) => { st.phys.hidden_tray = false; st.tray.destroy(hwnd); st.reset_position(); win_platform::show_without_activation(hwnd); }
                    Some(TrayAction::Quit) => { st.tray.destroy(hwnd); DestroyWindow(hwnd); }
                    None => {}
                }
                return 0;
            }
            WM_TIMER if wp == TIMER_ANIM => { if !st.phys.hidden_fs && !st.phys.hidden_tray && st.sprite.is_some() { st.frame_idx = st.frame_idx.wrapping_add(1); st.render_if_dirty(); } return 0; }
            WM_TIMER if wp == TIMER_PHYSICS => { st.on_physics_tick(); return 0; }
            WM_LBUTTONDOWN => { st.on_mouse_down(); return 0; }
            WM_LBUTTONDBLCLK => { st.on_double_click(); return 0; }
            WM_MOUSEMOVE if st.drag.active => { if let Some((cx, cy)) = win_platform::cursor_position() { let (dx, dy) = (cx - st.drag.cursor.0, cy - st.drag.cursor.1); if dx.abs() > 4 || dy.abs() > 4 { st.drag.moved = true; } if st.drag.moved { st.move_to(st.drag.win.0 + dx, st.drag.win.1 + dy); } } return 0; }
            WM_LBUTTONUP => { st.on_mouse_up(); return 0; }
            WM_RBUTTONUP => { if let Some(cmd) = win_menu::show_context_menu(hwnd, &st.snap) { st.handle_menu_command(cmd); } return 0; }
            WM_DPICHANGED => { st.on_dpi_changed(wp, lp); return 0; }
            WM_CLOSE => { st.tray.destroy(hwnd); DestroyWindow(hwnd); return 0; }
            WM_DESTROY => { st.tray.destroy(hwnd); KillTimer(hwnd, TIMER_ANIM); KillTimer(hwnd, TIMER_PHYSICS); PostQuitMessage(0); return 0; }
            _ => {}
        }
    }
    DefWindowProcW(hwnd, msg, wp, lp)
}
/// Creates the native layered pet window, connects to the daemon SSE stream, and runs the message loop.
pub fn run_pet_window(port: u16) -> Result<(), String> {
    let events: EventQueue = Arc::new(Mutex::new(VecDeque::new()));
    let mut state = Box::new(PetState::new(port, win_platform::dpi_scale(), Arc::clone(&events)));
    let (class_w, title_w) = (win_platform::to_wide_null(CLASS_NAME), win_platform::to_wide_null(WINDOW_TITLE));
    let hwnd = unsafe {
        let hinst = GetModuleHandleW(null());
        let wc = WNDCLASSW { style: CS_DBLCLKS, lpfnWndProc: Some(wnd_proc), hInstance: hinst, hCursor: LoadCursorW(null_mut(), IDC_ARROW), lpszClassName: class_w.as_ptr(), ..std::mem::zeroed() };
        RegisterClassW(&wc);
        CreateWindowExW(WS_EX_LAYERED | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, class_w.as_ptr(), title_w.as_ptr(), WS_POPUP, state.x, state.y, state.w, state.h, null_mut(), null_mut(), hinst, null())
    };
    if hwnd.is_null() { return Err("CreateWindowExW failed".to_string()); }
    state.hwnd = hwnd;
    unsafe { SetWindowLongPtrW(hwnd, GWLP_USERDATA, (&mut *state as *mut PetState) as isize); SetTimer(hwnd, TIMER_ANIM, 120, None); SetTimer(hwnd, TIMER_PHYSICS, 45, None); }
    win_platform::show_without_activation(hwnd);
    let hwnd_raw = hwnd as isize;
    daemon_client::spawn_sse_thread(port, move |ev| {
        if matches!(ev, DaemonEvent::Shutdown) { unsafe { PostMessageW(hwnd_raw as HWND, WM_CLOSE, 0, 0); } return; }
        if let Ok(mut q) = events.lock() { q.push_back(ev); } unsafe { PostMessageW(hwnd_raw as HWND, WM_DAEMON_EVENT, 0, 0); }
    });
    let mut msg: MSG = unsafe { std::mem::zeroed() };
    while unsafe { GetMessageW(&mut msg, null_mut(), 0, 0) } > 0 { unsafe { TranslateMessage(&msg); DispatchMessageW(&msg); } }
    unsafe { SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0); } Ok(())
}
