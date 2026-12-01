use crate::platform::{self, PerchTracker};
use std::f64::consts::PI;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::Duration;
use tauri::{Emitter, PhysicalPosition, Position, WebviewWindow};

pub struct SharedWindowState {
    pub menu_open: AtomicBool,
    pub force_interactive: AtomicBool,
    pub user_hidden_to_tray: AtomicBool,
    pub gravity_enabled: AtomicBool,
    pub auto_hide_fullscreen: AtomicBool,
    pub titlebar_perch_enabled: AtomicBool,
    pub bubble_clickable: AtomicBool,
    pub perch_x_bounds: Mutex<Option<(i32, i32)>>,
}

impl Default for SharedWindowState {
    fn default() -> Self {
        Self {
            menu_open: AtomicBool::new(false),
            force_interactive: AtomicBool::new(false),
            user_hidden_to_tray: AtomicBool::new(false),
            gravity_enabled: AtomicBool::new(true),
            auto_hide_fullscreen: AtomicBool::new(true),
            titlebar_perch_enabled: AtomicBool::new(false),
            bubble_clickable: AtomicBool::new(false),
            perch_x_bounds: Mutex::new(None),
        }
    }
}

fn compute_clockwise_gaze_sector(dx: f64, dy: f64) -> u8 {
    let mut angle = dy.atan2(dx) + PI / 2.0;
    if angle < 0.0 {
        angle += PI * 2.0;
    }
    let step = (PI * 2.0) / 16.0;
    (((angle + step * 0.5) / step).floor() as u8) % 16
}

fn compute_landing_surface(
    window: &WebviewWindow,
    perch_tracker: &mut PerchTracker,
    win_pos: PhysicalPosition<i32>,
    win_w: i32,
    win_h: i32,
    scale: f64,
    state: &SharedWindowState,
) -> Option<(i32, i32)> {
    if state.titlebar_perch_enabled.load(Ordering::Relaxed) {
        if let Some(frame) = platform::resolve_perch_target(window, perch_tracker) {
            let frame_w = frame.width();
            if frame_w >= win_w + 24 {
                if let Some(work) = platform::work_area_at(
                    window,
                    frame.left + frame_w / 2,
                    frame.top.max(0) + 20,
                ) {
                    let foot_overlap = (10.0 * scale) as i32;
                    let perch_y = frame.top - win_h + foot_overlap;
                    if perch_y >= work.top - (win_h / 3) {
                        let min_x = frame.left;
                        let max_x = (frame.right - win_w).max(min_x);
                        if let Ok(mut guard) = state.perch_x_bounds.lock() {
                            *guard = Some((min_x, max_x));
                        }
                        let clamped_x = win_pos.x.clamp(min_x, max_x);
                        return Some((clamped_x, perch_y));
                    }
                }
            }
        }
    }

    if let Ok(mut guard) = state.perch_x_bounds.lock() {
        *guard = None;
    }

    if state.gravity_enabled.load(Ordering::Relaxed) {
        let cx = win_pos.x + win_w / 2;
        let cy = win_pos.y + win_h / 2;
        if let Some(work) = platform::work_area_at(window, cx, cy) {
            return Some((win_pos.x, work.bottom - win_h));
        }
    }
    None
}

pub fn spawn_engine_loop(window: WebviewWindow, state: Arc<SharedWindowState>) {
    std::thread::spawn(move || {
        let mut currently_ignoring = false;
        let mut hidden_by_fullscreen = false;
        let mut last_gaze_sector: u8 = 255;
        let mut perch_tracker = PerchTracker::default();
        let mut vy: f64 = 0.0;
        let mut was_lbutton_down = false;
        let mut tick: u32 = 0;

        loop {
            let sleep_ms = if vy.abs() > 0.1 { 16 } else { 45 };
            std::thread::sleep(Duration::from_millis(sleep_ms));
            tick = tick.wrapping_add(1);

            if state.user_hidden_to_tray.load(Ordering::Relaxed) {
                hidden_by_fullscreen = false;
                vy = 0.0;
                continue;
            }

            if tick % 12 == 0 {
                let dnd_on = state.auto_hide_fullscreen.load(Ordering::Relaxed);
                let fullscreen_now = dnd_on && platform::is_foreground_fullscreen(&window);
                if fullscreen_now && !hidden_by_fullscreen {
                    hidden_by_fullscreen = true;
                    let _ = window.hide();
                } else if !fullscreen_now && hidden_by_fullscreen {
                    hidden_by_fullscreen = false;
                    platform::show_without_activation(&window);
                }
            }

            if hidden_by_fullscreen || !window.is_visible().unwrap_or(true) {
                continue;
            }

            let lbutton_down = platform::is_left_button_down();
            if was_lbutton_down && !lbutton_down {
                if let Ok(pos) = window.outer_position() {
                    let _ = window.emit("pet-position-settled", (pos.x, pos.y));
                }
            }
            was_lbutton_down = lbutton_down;

            if lbutton_down || state.force_interactive.load(Ordering::Relaxed) {
                vy = 0.0;
                if currently_ignoring {
                    let _ = window.set_ignore_cursor_events(false);
                    currently_ignoring = false;
                }
                continue;
            }

            let (Ok(win_pos), Ok(win_size)) = (window.outer_position(), window.outer_size()) else {
                continue;
            };
            let scale = window.scale_factor().unwrap_or(1.0);

            if let Some((target_x, ground_y)) = compute_landing_surface(
                &window,
                &mut perch_tracker,
                win_pos,
                win_size.width as i32,
                win_size.height as i32,
                scale,
                &state,
            ) {
                if win_pos.y < ground_y - 2 || vy.abs() > 0.1 {
                    vy += 2.2;
                    let mut next_y = (win_pos.y as f64 + vy).round() as i32;
                    if next_y >= ground_y {
                        next_y = ground_y;
                        if vy > 7.5 {
                            vy = -vy * 0.28;
                        } else {
                            vy = 0.0;
                        }
                    }
                    let _ = window.set_position(Position::Physical(PhysicalPosition {
                        x: target_x,
                        y: next_y,
                    }));
                } else if (win_pos.y - ground_y).abs() > 3 || target_x != win_pos.x {
                    let next_x = win_pos.x + ((target_x - win_pos.x) as f64 * 0.35).round() as i32;
                    let next_y = win_pos.y + ((ground_y - win_pos.y) as f64 * 0.4).round() as i32;
                    let _ = window.set_position(Position::Physical(PhysicalPosition {
                        x: next_x,
                        y: next_y,
                    }));
                }
            } else {
                vy = 0.0;
            }

            let Some((cursor_x, cursor_y)) = platform::cursor_position(&window) else {
                continue;
            };

            let rel_x = (cursor_x - win_pos.x) as f64 / scale;
            let rel_y = (cursor_y - win_pos.y) as f64 / scale;
            let logical_w = win_size.width as f64 / scale;
            let logical_h = win_size.height as f64 / scale;

            let head_cx = win_pos.x as f64 + (win_size.width as f64) * 0.5;
            let head_cy = win_pos.y as f64 + (win_size.height as f64) * 0.56;
            let sector = compute_clockwise_gaze_sector(
                cursor_x as f64 - head_cx,
                cursor_y as f64 - head_cy,
            );
            if sector != last_gaze_sector {
                last_gaze_sector = sector;
                let _ = window.emit("pet-cursor-gaze", sector);
            }

            let over_body = rel_x >= logical_w * 0.16
                && rel_x <= logical_w * 0.84
                && rel_y >= logical_h * 0.33
                && rel_y <= logical_h * 0.98;
            let over_action_bubble = state.bubble_clickable.load(Ordering::Relaxed)
                && rel_x >= logical_w * 0.05
                && rel_x <= logical_w * 0.95
                && rel_y >= 2.0
                && rel_y <= logical_h * 0.25;

            let in_interactive_zone = if state.menu_open.load(Ordering::Relaxed) {
                rel_x >= 0.0 && rel_x <= logical_w && rel_y >= 0.0 && rel_y <= logical_h
            } else {
                over_body || over_action_bubble
            };

            let should_ignore = !in_interactive_zone;
            if should_ignore != currently_ignoring {
                if window.set_ignore_cursor_events(should_ignore).is_ok() {
                    currently_ignoring = should_ignore;
                }
            }
        }
    });
}
