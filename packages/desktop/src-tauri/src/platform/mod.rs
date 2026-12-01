//! Platform abstraction layer.
//!
//! Every OS-specific call (monitor work area, global cursor, mouse button state,
//! foreground window tracking, host activation, single-instance locking) lives
//! behind this module. All coordinates are physical pixels in the global desktop
//! space used by Tauri's `outer_position()` / `set_position()`.

#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
use windows as imp;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
use macos as imp;

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
compile_error!("agy-pet-desktop currently supports only Windows and macOS targets.");

/// Axis-aligned screen rectangle in physical pixels (right/bottom exclusive).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ScreenRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl ScreenRect {
    pub fn width(&self) -> i32 {
        self.right - self.left
    }
}

/// Remembers the last valid foreground window used as the title-bar perch target.
pub use imp::PerchTracker;

/// Usable work area (excluding taskbar / Dock / menu bar) of the monitor nearest to `(x, y)`.
pub use imp::work_area_at;

/// Global cursor position in physical pixels.
pub use imp::cursor_position;

/// Whether the primary (left) mouse button is currently held down system-wide.
pub use imp::is_left_button_down;

/// Whether another application's window covers the entire monitor hosting the pet.
pub use imp::is_foreground_fullscreen;

/// Visible frame of the active foreground application window for title-bar perching.
pub use imp::resolve_perch_target;

/// Re-shows the pet window without stealing keyboard focus.
pub use imp::show_without_activation;

/// Brings the Antigravity host application to the foreground.
pub use imp::activate_host_app;

/// Acquires the per-user single-instance lock; returns `false` if another instance owns it.
pub use imp::acquire_single_instance;

/// Asks an already-running instance to exit gracefully (tray icon is unregistered on exit).
pub use imp::request_close_existing;

/// One-time platform tweaks applied during Tauri `setup` (e.g. hiding the macOS Dock icon).
pub use imp::configure_app;
