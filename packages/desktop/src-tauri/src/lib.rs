pub mod commands;
pub mod physics;
pub mod platform;
pub mod tray;

use commands::{
    apply_scale_preset, focus_antigravity_host, get_daemon_port, hide_to_tray, nudge_window,
    position_bottom_right, quit_app, restore_saved_position, set_bubble_clickable, set_menu_open,
    show_from_tray, start_pet_drag, sync_engine_flags,
};
use physics::{spawn_engine_loop, SharedWindowState};
use std::sync::{Arc, Mutex};
use tauri::{Manager, WindowEvent};

pub fn run() {
    if std::env::args().any(|arg| arg == "--close-existing") {
        platform::request_close_existing();
        std::process::exit(0);
    }

    if !platform::acquire_single_instance() {
        std::process::exit(0);
    }

    let shared_state = Arc::new(SharedWindowState::default());

    tauri::Builder::default()
        .manage(shared_state.clone())
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                tray::destroy_system_tray(window.app_handle());
                window.app_handle().exit(0);
            }
        })
        .setup(move |app| {
            platform::configure_app(app);
            // Tray icon is created lazily only when the user hides the pet to tray.
            app.manage(tray::ManagedTray(Mutex::new(None)));
            if let Some(win) = app.get_webview_window("main") {
                let _ = position_bottom_right(win.clone());
                spawn_engine_loop(win, shared_state.clone());
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_daemon_port,
            set_menu_open,
            set_bubble_clickable,
            focus_antigravity_host,
            sync_engine_flags,
            apply_scale_preset,
            restore_saved_position,
            start_pet_drag,
            hide_to_tray,
            show_from_tray,
            position_bottom_right,
            nudge_window,
            quit_app,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Antigravity Desktop Pet");
}
