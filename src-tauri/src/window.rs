use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

use crate::store;

pub const EVENT_MODE: &str = "underlay://mode";
pub const EVENT_ERROR: &str = "underlay://error";
pub const EVENT_OPEN_SETTINGS: &str = "underlay://open-settings";
pub const EVENT_QUIT_REQUESTED: &str = "underlay://quit-requested";
pub const EVENT_SECOND_INSTANCE: &str = "underlay://second-instance";
pub const EVENT_CLICK_THROUGH: &str = "underlay://click-through";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowStatus {
    pub desktop_mode: bool,
    pub click_through: bool,
    pub visible: bool,
    pub minimized: bool,
}

#[derive(Clone)]
struct PreviousBounds {
    position: Option<(i32, i32)>,
    size: Option<(u32, u32)>,
    maximized: bool,
}

#[derive(Default)]
pub struct DeskState {
    desktop_mode: AtomicBool,
    click_through: AtomicBool,
    previous_bounds: Mutex<Option<PreviousBounds>>,
}

#[derive(Default)]
pub struct HotkeyState {
    pub failures: Mutex<Vec<String>>,
}

fn main_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    app.get_webview_window("main")
        .ok_or_else(|| "The Underlay window is not available.".to_string())
}

pub fn status(app: &AppHandle) -> WindowStatus {
    let state = app.state::<DeskState>();
    let window = app.get_webview_window("main");
    WindowStatus {
        desktop_mode: state.desktop_mode.load(Ordering::SeqCst),
        click_through: state.click_through.load(Ordering::SeqCst),
        visible: window
            .as_ref()
            .and_then(|w| w.is_visible().ok())
            .unwrap_or(false),
        minimized: window
            .as_ref()
            .and_then(|w| w.is_minimized().ok())
            .unwrap_or(false),
    }
}

fn emit_status(app: &AppHandle) {
    let _ = app.emit(EVENT_MODE, status(app));
}

pub fn notify_error(app: &AppHandle, message: impl Into<String>) {
    let message = message.into();
    let root = app.try_state::<crate::AppData>().map(|d| d.root.clone());
    if let Some(root) = root {
        store::append_log(&root, "error", &message);
    }
    eprintln!("[underlay] {message}");
    let _ = app.emit(EVENT_ERROR, message);
}

fn disable_click_through(app: &AppHandle) -> Result<bool, String> {
    let state = app.state::<DeskState>();
    let was_enabled = state.click_through.swap(false, Ordering::SeqCst);
    if was_enabled {
        let window = main_window(app)?;
        window
            .set_ignore_cursor_events(false)
            .map_err(|e| format!("Could not restore window interaction: {e}"))?;
        let _ = app.emit(EVENT_CLICK_THROUGH, false);
    }
    Ok(was_enabled)
}

pub fn set_desktop_mode(app: &AppHandle, enabled: bool) -> Result<WindowStatus, String> {
    if crate::desktop_surface::is_attached() {
        return Err("Turn off the desktop canvas before using the legacy desktop mode.".into());
    }
    let state = app.state::<DeskState>();
    let window = main_window(app)?;
    let currently_enabled = state.desktop_mode.load(Ordering::SeqCst);
    if enabled == currently_enabled {
        return Ok(status(app));
    }

    if enabled {
        disable_click_through(app)?;
        let previous = PreviousBounds {
            position: window.outer_position().ok().map(|p| (p.x, p.y)),
            size: window.inner_size().ok().map(|s| (s.width, s.height)),
            maximized: window.is_maximized().unwrap_or(false),
        };
        *state.previous_bounds.lock().unwrap() = Some(previous);

        window
            .set_always_on_top(false)
            .map_err(|e| format!("Could not pin desktop layer: {e}"))?;
        window
            .set_skip_taskbar(false)
            .map_err(|e| format!("Could not update taskbar state: {e}"))?;
        window
            .set_decorations(false)
            .map_err(|e| format!("Could not enter desktop mode: {e}"))?;
        window
            .maximize()
            .map_err(|e| format!("Could not fill the desktop: {e}"))?;
        window
            .show()
            .map_err(|e| format!("Could not show the desktop canvas: {e}"))?;
        window
            .set_always_on_bottom(true)
            .map_err(|e| format!("Could not place the canvas behind other windows: {e}"))?;
        let _ = window.set_focus();
        state.desktop_mode.store(true, Ordering::SeqCst);
    } else {
        disable_click_through(app)?;
        window
            .set_always_on_bottom(false)
            .map_err(|e| format!("Could not restore window layering: {e}"))?;
        if window.is_maximized().unwrap_or(false) {
            window
                .unmaximize()
                .map_err(|e| format!("Could not restore window size: {e}"))?;
        }
        window
            .set_decorations(true)
            .map_err(|e| format!("Could not restore window frame: {e}"))?;
        let previous = state.previous_bounds.lock().unwrap().take();
        if let Some(previous) = previous {
            if let Some((width, height)) = previous.size {
                let _ = window.set_size(PhysicalSize::new(width, height));
            }
            if let Some((x, y)) = previous.position {
                let _ = window.set_position(PhysicalPosition::new(x, y));
            }
            if previous.maximized {
                let _ = window.maximize();
            }
        }
        window
            .show()
            .map_err(|e| format!("Could not show the Underlay window: {e}"))?;
        let _ = window.set_focus();
        state.desktop_mode.store(false, Ordering::SeqCst);
    }

    emit_status(app);
    Ok(status(app))
}

pub fn set_click_through(app: &AppHandle, enabled: bool) -> Result<WindowStatus, String> {
    if crate::desktop_surface::is_attached() {
        return Err(
            "Click-through applies to the legacy desktop mode; use the desktop canvas interaction toggle instead."
                .into(),
        );
    }
    let state = app.state::<DeskState>();
    if enabled && !state.desktop_mode.load(Ordering::SeqCst) {
        return Err("Click-through is only available in desktop mode.".into());
    }
    let window = main_window(app)?;
    if state.click_through.load(Ordering::SeqCst) != enabled {
        window
            .set_ignore_cursor_events(enabled)
            .map_err(|e| format!("Could not change click-through: {e}"))?;
        state.click_through.store(enabled, Ordering::SeqCst);
        let _ = app.emit(EVENT_CLICK_THROUGH, enabled);
        emit_status(app);
    }
    Ok(status(app))
}

pub fn hide_window(app: &AppHandle) -> Result<(), String> {
    if crate::desktop_surface::is_attached() {
        crate::desktop_surface::detach(app)?;
    }
    let window = main_window(app)?;
    disable_click_through(app)?;
    window
        .hide()
        .map_err(|e| format!("Could not hide Underlay: {e}"))?;
    emit_status(app);
    Ok(())
}

pub fn show_window(app: &AppHandle) -> Result<(), String> {
    crate::desktop_surface::cancel_recovery();
    if crate::desktop_surface::is_attached() {
        crate::desktop_surface::detach(app)?;
    }
    let window = main_window(app)?;
    disable_click_through(app)?;
    window
        .show()
        .map_err(|e| format!("Could not show Underlay: {e}"))?;
    let _ = window.unminimize();
    let _ = window.set_focus();
    if app.state::<DeskState>().desktop_mode.load(Ordering::SeqCst) {
        let _ = window.set_always_on_bottom(true);
    }
    emit_status(app);
    Ok(())
}

pub fn toggle_window(app: &AppHandle) -> Result<(), String> {
    if crate::desktop_surface::is_attached() {
        crate::desktop_surface::detach(app)?;
        return Ok(());
    }
    let window = main_window(app)?;
    let visible = window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false);
    if visible {
        hide_window(app)
    } else {
        show_window(app)
    }
}

pub fn toggle_desktop_mode(app: &AppHandle) -> Result<WindowStatus, String> {
    let enabled = app.state::<DeskState>().desktop_mode.load(Ordering::SeqCst);
    set_desktop_mode(app, !enabled)
}

pub fn toggle_click_through(app: &AppHandle) -> Result<WindowStatus, String> {
    let enabled = app
        .state::<DeskState>()
        .click_through
        .load(Ordering::SeqCst);
    set_click_through(app, !enabled)
}

pub fn reveal_settings(app: &AppHandle) {
    let _ = show_window(app);
    let _ = app.emit(EVENT_OPEN_SETTINGS, ());
}

pub fn request_quit(app: &AppHandle) {
    let _ = show_window(app);
    let _ = app.emit(EVENT_QUIT_REQUESTED, ());
}

#[tauri::command]
pub fn get_window_status(app: AppHandle) -> WindowStatus {
    status(&app)
}

#[tauri::command]
pub fn set_desktop_mode_command(app: AppHandle, enabled: bool) -> Result<WindowStatus, String> {
    set_desktop_mode(&app, enabled)
}

#[tauri::command]
pub fn set_click_through_command(app: AppHandle, enabled: bool) -> Result<WindowStatus, String> {
    set_click_through(&app, enabled)
}

#[tauri::command]
pub fn show_main_window(app: AppHandle) -> Result<(), String> {
    show_window(&app)
}

#[tauri::command]
pub fn hide_main_window(app: AppHandle) -> Result<(), String> {
    hide_window(&app)
}

#[tauri::command]
pub fn toggle_main_window(app: AppHandle) -> Result<(), String> {
    toggle_window(&app)
}

#[tauri::command]
pub fn quit_app(app: AppHandle) {
    crate::desktop_surface::shutdown();
    let root = app.try_state::<crate::AppData>().map(|d| d.root.clone());
    if let Some(root) = root {
        store::append_log(&root, "info", "Application quit requested");
    }
    app.exit(0);
}

#[tauri::command]
pub fn get_hotkey_failures(app: AppHandle) -> Vec<String> {
    app.state::<HotkeyState>().failures.lock().unwrap().clone()
}
