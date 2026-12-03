//! Native macOS borderless transparent AppKit window host with CoreGraphics/AppKit rendering.

use std::collections::VecDeque;
use std::ffi::{c_char, c_void, CString};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use objc2::encode::{Encode, Encoding};
use objc2::rc::autoreleasepool;
use objc2::runtime::AnyObject;
use objc2::{class, msg_send};
use crate::daemon_client::{self, DaemonEvent};
use crate::macos_platform;
use crate::overlay;
use crate::protocol::{ActiveCloneInfo, PetRuntimeSnapshot, PomodoroStatus};
use crate::sound;
use crate::sprite::SpriteSheet;

const NS_APP_POLICY_ACCESSORY: isize = 1;
const NS_WINDOW_STYLE_BORDERLESS: usize = 0;
const NS_BACKING_STORE_BUFFERED: usize = 2;
const NS_FLOATING_WINDOW_LEVEL: isize = 3;
const NS_EVENT_LEFT_MOUSE_DOWN: usize = 1;
const NS_EVENT_LEFT_MOUSE_UP: usize = 2;
const NS_EVENT_LEFT_MOUSE_DRAGGED: usize = 6;
const CG_BITMAP_BGRA_PREMUL: u32 = 2 | (2 << 12);

#[repr(C)] #[derive(Clone, Copy, Default)] struct NSPoint { x: f64, y: f64 }
#[repr(C)] #[derive(Clone, Copy, Default)] struct NSSize { width: f64, height: f64 }
#[repr(C)] #[derive(Clone, Copy, Default)] struct NSRect { origin: NSPoint, size: NSSize }

unsafe impl Encode for NSPoint { const ENCODING: Encoding = Encoding::Struct("CGPoint", &[f64::ENCODING, f64::ENCODING]); }
unsafe impl Encode for NSSize { const ENCODING: Encoding = Encoding::Struct("CGSize", &[f64::ENCODING, f64::ENCODING]); }
unsafe impl Encode for NSRect { const ENCODING: Encoding = Encoding::Struct("CGRect", &[NSPoint::ENCODING, NSSize::ENCODING]); }

#[link(name = "Foundation", kind = "framework")]
extern "C" { static NSDefaultRunLoopMode: *mut AnyObject; }
#[link(name = "AppKit", kind = "framework")]
extern "C" {
    static NSFontAttributeName: *mut AnyObject;
    static NSForegroundColorAttributeName: *mut AnyObject;
    static NSParagraphStyleAttributeName: *mut AnyObject;
}
#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGColorSpaceCreateDeviceRGB() -> *mut c_void;
    fn CGColorSpaceRelease(space: *mut c_void);
    fn CGBitmapContextCreate(data: *mut c_void, w: usize, h: usize, bits: usize, bpr: usize, cs: *mut c_void, info: u32) -> *mut c_void;
    fn CGBitmapContextCreateImage(ctx: *mut c_void) -> *mut c_void;
    fn CGContextRelease(ctx: *mut c_void);
    fn CGContextSaveGState(ctx: *mut c_void);
    fn CGContextRestoreGState(ctx: *mut c_void);
    fn CGContextTranslateCTM(ctx: *mut c_void, tx: f64, ty: f64);
    fn CGContextScaleCTM(ctx: *mut c_void, sx: f64, sy: f64);
    fn CGImageRelease(img: *mut c_void);
}

type EventQueue = Arc<Mutex<VecDeque<DaemonEvent>>>;
type PendingSprite = Arc<Mutex<Option<(String, SpriteSheet)>>>;

struct HostState {
    port: u16, scale: f64, w: f64, h: f64, state_row: u32, frame_idx: usize,
    sprite_url: String, sprite: Option<SpriteSheet>, bubble_text: String,
    actionable: bool, muted_bubbles: bool, sound_enabled: bool, last_sound_seq: u64,
    pomodoro: Option<PomodoroStatus>, clones: Vec<ActiveCloneInfo>,
    last_bubble_rect: Option<(i32, i32, i32, i32)>,
    drag_active: bool, drag_moved: bool, drag_start: NSPoint, win_start: NSPoint,
    dirty: bool, pending_sprite: PendingSprite,
}

impl HostState {
    fn new(port: u16) -> Self {
        Self {
            port, scale: 1.0, w: 240.0, h: 290.0, state_row: 0, frame_idx: 0,
            sprite_url: String::new(), sprite: None, bubble_text: String::new(),
            actionable: false, muted_bubbles: false, sound_enabled: true, last_sound_seq: 0,
            pomodoro: None, clones: Vec::new(), last_bubble_rect: None,
            drag_active: false, drag_moved: false, drag_start: NSPoint::default(),
            win_start: NSPoint::default(), dirty: true, pending_sprite: Arc::new(Mutex::new(None)),
        }
    }

    fn apply_snapshot(&mut self, win: *mut AnyObject, snap: PetRuntimeSnapshot) {
        self.muted_bubbles = snap.profile.muted_bubbles; self.sound_enabled = snap.profile.sound_enabled;
        self.bubble_text = snap.bubble_text; self.actionable = snap.actionable_bubble;
        self.pomodoro = snap.pomodoro; self.clones = snap.active_clones;
        if self.state_row != snap.state_row { self.state_row = snap.state_row; self.frame_idx = 0; }
        if snap.sound_cue_seq > self.last_sound_seq {
            self.last_sound_seq = snap.sound_cue_seq;
            if self.sound_enabled {
                if let Some(kind) = snap.sound_cue_kind.as_deref() { sound::play_chime(kind); }
            }
        }
        let target_scale = snap.profile.scale_preset.clamp(0.5, 2.0);
        if (target_scale - self.scale).abs() > 0.01 {
            self.scale = target_scale; self.w = (240.0 * target_scale).round(); self.h = (290.0 * target_scale).round();
            let frame: NSRect = unsafe { msg_send![win, frame] };
            let next = NSRect { origin: frame.origin, size: NSSize { width: self.w, height: self.h } };
            let _: () = unsafe { msg_send![win, setFrame: next, display: true] };
        }
        if !snap.active_pet.sprite_url.is_empty() && snap.active_pet.sprite_url != self.sprite_url {
            self.sprite_url = snap.active_pet.sprite_url.clone();
            spawn_sprite_fetch(snap.active_pet.sprite_url, snap.active_pet.sprite_version_number, Arc::clone(&self.pending_sprite));
        }
        self.dirty = true;
    }
}

/// Runs the native macOS transparent desktop pet window and AppKit event loop.
pub fn run(port: u16) {
    let events: EventQueue = Arc::new(Mutex::new(VecDeque::new()));
    let q_clone = Arc::clone(&events);
    daemon_client::spawn_sse_thread(port, move |ev| {
        if let Ok(mut guard) = q_clone.lock() { guard.push_back(ev); }
    });
    autoreleasepool(|_| unsafe {
        let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
        let _: bool = msg_send![app, setActivationPolicy: NS_APP_POLICY_ACCESSORY];
        let (win, view) = create_pet_window(240.0, 290.0);
        let _: () = msg_send![win, orderFrontRegardless];
        let (mut state, mut last_anim) = (HostState::new(port), Instant::now());
        loop {
            let quit = autoreleasepool(|_| {
                if drain_events(&events, &mut state, win) { return true; }
                poll_loaded_sprite(&mut state);
                if last_anim.elapsed() >= Duration::from_millis(120) {
                    last_anim = Instant::now();
                    state.frame_idx = state.frame_idx.wrapping_add(1);
                    state.dirty = true;
                }
                if state.dirty { state.dirty = false; render_and_present(&mut state, win, view); }
                pump_appkit_event(app, win, &mut state);
                false
            });
            if quit { break; }
        }
    });
}

fn poll_loaded_sprite(state: &mut HostState) {
    if let Ok(mut pending) = state.pending_sprite.lock() {
        if let Some((url, sheet)) = pending.take() {
            if url == state.sprite_url { state.sprite = Some(sheet); state.dirty = true; }
        }
    }
}

unsafe fn create_pet_window(w: f64, h: f64) -> (*mut AnyObject, *mut AnyObject) {
    let rect = NSRect { origin: NSPoint { x: 240.0, y: 120.0 }, size: NSSize { width: w, height: h } };
    let alloc: *mut AnyObject = msg_send![class!(NSWindow), alloc];
    let win: *mut AnyObject = msg_send![alloc, initWithContentRect: rect, styleMask: NS_WINDOW_STYLE_BORDERLESS, backing: NS_BACKING_STORE_BUFFERED, defer: false];
    let clear: *mut AnyObject = msg_send![class!(NSColor), clearColor];
    let _: () = msg_send![win, setOpaque: false];
    let _: () = msg_send![win, setBackgroundColor: clear];
    let _: () = msg_send![win, setHasShadow: false];
    let _: () = msg_send![win, setLevel: NS_FLOATING_WINDOW_LEVEL];
    let view_alloc: *mut AnyObject = msg_send![class!(NSImageView), alloc];
    let view: *mut AnyObject = msg_send![view_alloc, initWithFrame: NSRect { origin: NSPoint::default(), size: rect.size }];
    let _: () = msg_send![win, setContentView: view];
    (win, view)
}

fn drain_events(events: &EventQueue, state: &mut HostState, win: *mut AnyObject) -> bool {
    let Ok(mut guard) = events.lock() else { return false };
    while let Some(ev) = guard.pop_front() {
        match ev {
            DaemonEvent::Snapshot(snap) => state.apply_snapshot(win, *snap),
            DaemonEvent::Shutdown => return true,
            DaemonEvent::ConnectionChanged(_) => {}
        }
    }
    false
}

unsafe fn pump_appkit_event(app: *mut AnyObject, win: *mut AnyObject, state: &mut HostState) {
    let until: *mut AnyObject = msg_send![class!(NSDate), dateWithTimeIntervalSinceNow: 0.045_f64];
    let ev: *mut AnyObject = msg_send![app, nextEventMatchingMask: u64::MAX, untilDate: until, inMode: NSDefaultRunLoopMode, dequeue: true];
    if ev.is_null() { return; }
    let etype: usize = msg_send![ev, type];
    match etype {
        NS_EVENT_LEFT_MOUSE_DOWN => {
            state.drag_active = true; state.drag_moved = false;
            state.drag_start = msg_send![class!(NSEvent), mouseLocation];
            let frame: NSRect = msg_send![win, frame];
            state.win_start = frame.origin;
        }
        NS_EVENT_LEFT_MOUSE_DRAGGED if state.drag_active => {
            let cur: NSPoint = msg_send![class!(NSEvent), mouseLocation];
            let (dx, dy) = (cur.x - state.drag_start.x, cur.y - state.drag_start.y);
            if dx.abs() > 4.0 || dy.abs() > 4.0 { state.drag_moved = true; }
            if state.drag_moved {
                let _: () = msg_send![win, setFrameOrigin: NSPoint { x: state.win_start.x + dx, y: state.win_start.y + dy }];
            }
        }
        NS_EVENT_LEFT_MOUSE_UP if state.drag_active => { state.drag_active = false; handle_mouse_up(win, ev, state); }
        _ => {}
    }
    let _: () = msg_send![app, sendEvent: ev];
}

unsafe fn handle_mouse_up(win: *mut AnyObject, ev: *mut AnyObject, state: &HostState) {
    let port = state.port;
    if state.drag_moved {
        let frame: NSRect = msg_send![win, frame];
        let payload = serde_json::json!({ "action": "update_prefs", "savedX": frame.origin.x, "savedY": frame.origin.y });
        std::thread::spawn(move || { let _ = daemon_client::post_control(port, payload); });
        return;
    }
    let loc: NSPoint = msg_send![ev, locationInWindow];
    let (px, top_y) = (loc.x.round() as i32, (state.h - loc.y).round() as i32);
    let hit = state.actionable && state.last_bubble_rect.is_some_and(|(x, y, w, h)| px >= x && px <= x + w && top_y >= y && top_y <= y + h);
    if hit {
        macos_platform::activate_host_app();
        std::thread::spawn(move || { let _ = daemon_client::post_control(port, serde_json::json!({ "action": "dismiss_actionable" })); });
    } else {
        std::thread::spawn(move || { let _ = daemon_client::post_control(port, serde_json::json!({ "action": "set_state", "state": "jumping" })); });
    }
}

unsafe fn render_and_present(state: &mut HostState, win: *mut AnyObject, view: *mut AnyObject) {
    let Some(sheet) = state.sprite.as_ref() else { return };
    let backing: f64 = msg_send![win, backingScaleFactor];
    let dpi = if backing > 0.5 { backing } else { 1.0 };
    let (w, h) = ((state.w * dpi).round() as u32, (state.h * dpi).round() as u32);
    let cols = sheet.valid_columns_for_row(state.state_row);
    let col = cols[state.frame_idx % cols.len().max(1)];
    let pw = ((w as f64) * 0.80).round() as u32;
    let ph = (((pw as f64) * (208.0 / 192.0)).round() as u32).min(h);
    let pet_box = ((w - pw) / 2, h - ph, pw, ph);
    let mut bgra = sheet.render_frame_premultiplied_bgra(state.state_row, col, false, w, h, pet_box);
    sheet.composite_clones_premultiplied_bgra(&mut bgra, w, h, pet_box, &state.clones, state.frame_idx as u32);

    let has_text = !state.muted_bubbles && !state.bubble_text.trim().is_empty();
    let bubble = overlay::draw_speech_bubble_bg(&mut bgra, w, h, state.scale, state.actionable, has_text);
    state.last_bubble_rect = bubble.map(|b| ((b.rect.0 as f64 / dpi) as i32, (b.rect.1 as f64 / dpi) as i32, (b.rect.2 as f64 / dpi) as i32, (b.rect.3 as f64 / dpi) as i32));
    let pomo = state.pomodoro.as_ref().filter(|p| p.active).map(|p| {
        let prog = if p.total_sec > 0 { p.remaining_sec as f32 / p.total_sec as f32 } else { 0.0 };
        (overlay::draw_pomodoro_ring(&mut bgra, w, h, state.scale, prog), format!("{:02}:{:02}", p.remaining_sec / 60, p.remaining_sec % 60))
    });
    present_bgra_with_text(state, view, &mut bgra, w, h, dpi, bubble, pomo);
}

#[allow(clippy::too_many_arguments)]
unsafe fn present_bgra_with_text(
    state: &HostState, view: *mut AnyObject, bgra: &mut [u8], w: u32, h: u32, dpi: f64,
    bubble: Option<overlay::BubbleLayout>, pomo: Option<((i32, i32, i32, i32), String)>,
) {
    let cs = CGColorSpaceCreateDeviceRGB();
    let ctx = CGBitmapContextCreate(bgra.as_mut_ptr() as *mut c_void, w as usize, h as usize, 8, (w * 4) as usize, cs, CG_BITMAP_BGRA_PREMUL);
    if !ctx.is_null() {
        if let Some(layout) = bubble {
            let text = if state.actionable { format!("{} 切回 ↗", state.bubble_text) } else { state.bubble_text.clone() };
            draw_ns_text(ctx, h as f64, layout.text_rect, &text, 12.0 * dpi * state.scale, false);
        }
        if let Some((rect, label)) = pomo { draw_ns_text(ctx, h as f64, rect, &label, 11.0 * dpi * state.scale, true); }
        let cg_img = CGBitmapContextCreateImage(ctx);
        if !cg_img.is_null() {
            let alloc: *mut AnyObject = msg_send![class!(NSImage), alloc];
            let ns_img: *mut AnyObject = msg_send![alloc, initWithCGImage: cg_img, size: NSSize { width: state.w, height: state.h }];
            let _: () = msg_send![view, setImage: ns_img];
            let _: () = msg_send![ns_img, release];
            CGImageRelease(cg_img);
        }
        CGContextRelease(ctx);
    }
    CGColorSpaceRelease(cs);
}

unsafe fn draw_ns_text(ctx: *mut c_void, canvas_h: f64, rect: (i32, i32, i32, i32), text: &str, font_px: f64, centered: bool) {
    let Ok(cstr) = CString::new(text) else { return };
    CGContextSaveGState(ctx);
    CGContextTranslateCTM(ctx, 0.0, canvas_h);
    CGContextScaleCTM(ctx, 1.0, -1.0);
    let ns_ctx: *mut AnyObject = msg_send![class!(NSGraphicsContext), graphicsContextWithCGContext: ctx, flipped: true];
    let _: () = msg_send![class!(NSGraphicsContext), saveGraphicsState];
    let _: () = msg_send![class!(NSGraphicsContext), setCurrentContext: ns_ctx];
    let ns_str: *mut AnyObject = msg_send![class!(NSString), stringWithUTF8String: cstr.as_ptr() as *const c_char];
    let font: *mut AnyObject = msg_send![class!(NSFont), systemFontOfSize: font_px.max(9.0)];
    let color: *mut AnyObject = msg_send![class!(NSColor), whiteColor];
    let para_alloc: *mut AnyObject = msg_send![class!(NSMutableParagraphStyle), alloc];
    let para: *mut AnyObject = msg_send![para_alloc, init];
    let _: () = msg_send![para, setAlignment: if centered { 1isize } else { 0isize }];
    let objs = [font, color, para];
    let keys = [NSFontAttributeName, NSForegroundColorAttributeName, NSParagraphStyleAttributeName];
    let attrs: *mut AnyObject = msg_send![class!(NSDictionary), dictionaryWithObjects: objs.as_ptr() as *const c_void, forKeys: keys.as_ptr() as *const c_void, count: 3usize];
    let ns_rect = NSRect { origin: NSPoint { x: rect.0 as f64, y: rect.1 as f64 }, size: NSSize { width: rect.2 as f64, height: rect.3 as f64 } };
    let _: () = msg_send![ns_str, drawInRect: ns_rect, withAttributes: attrs];
    let _: () = msg_send![para, release];
    let _: () = msg_send![class!(NSGraphicsContext), restoreGraphicsState];
    CGContextRestoreGState(ctx);
}

fn spawn_sprite_fetch(url: String, version: u8, pending: PendingSprite) {
    std::thread::spawn(move || {
        if let Ok(bytes) = daemon_client::fetch_bytes(&url) {
            if let Ok(sheet) = SpriteSheet::from_bytes(&bytes, version) {
                if let Ok(mut guard) = pending.lock() { *guard = Some((url, sheet)); }
            }
        }
    });
}
