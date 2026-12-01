use crate::commands::position_bottom_right;
use crate::physics::SharedWindowState;
use std::sync::{atomic::Ordering, Arc, Mutex};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager,
};

pub const TRAY_ICON_ID: &str = "agy-pet-tray";

pub struct ManagedTray(pub Mutex<Option<TrayIcon>>);

pub fn destroy_system_tray(app_handle: &AppHandle) {
    if let Some(holder) = app_handle.try_state::<ManagedTray>() {
        if let Ok(mut guard) = holder.0.lock() {
            if let Some(tray) = guard.take() {
                let _ = tray.set_visible(false);
                drop(tray);
            }
        }
    }
}

fn reveal_pet_window(app_handle: &AppHandle) {
    if let Some(shared) = app_handle.try_state::<Arc<SharedWindowState>>() {
        shared.user_hidden_to_tray.store(false, Ordering::Relaxed);
        shared.menu_open.store(false, Ordering::Relaxed);
    }
    if let Some(win) = app_handle.get_webview_window("main") {
        let _ = win.set_ignore_cursor_events(false);
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
    // Remove tray icon as soon as the pet is back on screen so no stray icon lingers.
    destroy_system_tray(app_handle);
}

/// Lazily creates the system tray icon only while the pet is hidden to tray.
pub fn ensure_system_tray(app_handle: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    if let Some(holder) = app_handle.try_state::<ManagedTray>() {
        if let Ok(guard) = holder.0.lock() {
            if guard.is_some() {
                return Ok(());
            }
        }
    }

    let show_item = MenuItem::with_id(app_handle, "show_pet", "显示桌面宠物", true, None::<&str>)?;
    let reset_item =
        MenuItem::with_id(app_handle, "reset_pos", "归位屏幕右下角", true, None::<&str>)?;
    let interactive_item =
        MenuItem::with_id(app_handle, "recover_click", "恢复鼠标可点击", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app_handle, "quit", "彻底退出桌宠", true, None::<&str>)?;

    let menu = Menu::with_items(
        app_handle,
        &[&show_item, &reset_item, &interactive_item, &quit_item],
    )?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ICON_ID)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .tooltip("Antigravity Desktop Pet (单击显示)")
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                reveal_pet_window(tray.app_handle());
            }
        })
        .on_menu_event(|handle, event| match event.id.as_ref() {
            "show_pet" => {
                reveal_pet_window(handle);
            }
            "reset_pos" => {
                reveal_pet_window(handle);
                if let Some(win) = handle.get_webview_window("main") {
                    let _ = position_bottom_right(win);
                }
            }
            "recover_click" => {
                reveal_pet_window(handle);
            }
            "quit" => {
                destroy_system_tray(handle);
                handle.exit(0);
            }
            _ => {}
        });

    if let Some(icon) = app_handle.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    let tray = builder.build(app_handle)?;
    if let Some(holder) = app_handle.try_state::<ManagedTray>() {
        if let Ok(mut guard) = holder.0.lock() {
            *guard = Some(tray);
        }
    }
    Ok(())
}
