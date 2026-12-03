#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod daemon_client;
mod overlay;
mod protocol;
mod sound;
mod sprite;

#[cfg(target_os = "windows")]
mod win_menu;
#[cfg(target_os = "windows")]
mod win_platform;
#[cfg(target_os = "windows")]
mod win_text;
#[cfg(target_os = "windows")]
mod win_tray;
#[cfg(target_os = "windows")]
mod win_window;

#[cfg(target_os = "macos")]
mod macos_platform;
#[cfg(target_os = "macos")]
mod macos_window;

fn main() {
    let close_existing = std::env::args().any(|arg| arg == "--close-existing");

    #[cfg(target_os = "windows")]
    {
        if close_existing {
            win_platform::request_close_existing();
            return;
        }
        if !win_platform::acquire_single_instance() {
            return;
        }
        win_platform::enable_per_monitor_dpi_awareness();
        let port = protocol::resolve_daemon_port();
        if let Err(err) = win_window::run_pet_window(port) {
            eprintln!("[Main] Native pet window exited with error: {err}");
        }
    }

    #[cfg(target_os = "macos")]
    {
        if close_existing {
            macos_platform::request_close_existing();
            return;
        }
        if !macos_platform::acquire_single_instance() {
            return;
        }
        let port = protocol::resolve_daemon_port();
        macos_window::run(port);
    }
}
