mod desktop_surface;
mod store;
mod window;

use base64::Engine;
use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use window::{DeskState, HotkeyState};

pub struct AppData {
    pub root: PathBuf,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    version: String,
    identifier: String,
    data_root: String,
    log_path: String,
}

#[tauri::command]
fn list_boards(data: State<'_, AppData>) -> Result<Vec<store::BoardSummary>, String> {
    store::list_boards(&data.root)
}

#[tauri::command]
fn load_board(data: State<'_, AppData>, id: String) -> Result<store::LoadedBoard, String> {
    store::load_board(&data.root, &id)
}

#[tauri::command]
fn save_board(
    data: State<'_, AppData>,
    board: store::BoardFile,
) -> Result<store::SavedBoard, String> {
    store::save_board(&data.root, board)
}

#[tauri::command]
fn create_board(
    data: State<'_, AppData>,
    name: String,
    app_state: Option<Value>,
) -> Result<store::BoardFile, String> {
    store::create_board(&data.root, &name, app_state)
}

#[tauri::command]
fn rename_board(
    data: State<'_, AppData>,
    id: String,
    name: String,
) -> Result<store::BoardFile, String> {
    store::rename_board(&data.root, &id, &name)
}

#[tauri::command]
fn duplicate_board(data: State<'_, AppData>, id: String) -> Result<store::BoardFile, String> {
    store::duplicate_board(&data.root, &id)
}

#[tauri::command]
fn delete_board(data: State<'_, AppData>, id: String) -> Result<String, String> {
    store::delete_board(&data.root, &id)
}

#[tauri::command]
fn import_board(
    data: State<'_, AppData>,
    path: String,
    name: Option<String>,
) -> Result<store::BoardFile, String> {
    store::import_board(&data.root, Path::new(&path), name)
}

#[tauri::command]
fn export_board(
    data: State<'_, AppData>,
    id: String,
    destination: String,
    format: String,
) -> Result<String, String> {
    store::export_board(&data.root, &id, Path::new(&destination), &format)
}

#[tauri::command]
fn write_export_bytes(destination: String, contents_base64: String) -> Result<String, String> {
    let raw = contents_base64.trim();
    let raw = raw
        .rsplit_once(',')
        .map(|(_, data)| data)
        .filter(|_| raw.starts_with("data:"))
        .unwrap_or(raw);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(raw)
        .map_err(|e| format!("Could not decode image data: {e}"))?;
    store::write_bytes(Path::new(&destination), &bytes)
}

#[tauri::command]
fn read_settings(data: State<'_, AppData>) -> Value {
    store::read_settings(&data.root)
}

#[tauri::command]
fn write_settings(data: State<'_, AppData>, settings: Value) -> Result<(), String> {
    store::write_settings(&data.root, settings)
}

#[tauri::command]
fn get_storage_info(data: State<'_, AppData>) -> store::StorageInfo {
    store::storage_info(&data.root)
}

#[tauri::command]
fn get_app_info(app: AppHandle, data: State<'_, AppData>) -> AppInfo {
    AppInfo {
        version: app.package_info().version.to_string(),
        identifier: app.config().identifier.clone(),
        data_root: data.root.display().to_string(),
        log_path: data
            .root
            .join("logs")
            .join("underlay.log")
            .display()
            .to_string(),
    }
}

#[tauri::command]
fn reveal_data_dir(data: State<'_, AppData>) -> Result<(), String> {
    #[cfg(windows)]
    {
        std::process::Command::new("explorer")
            .arg(data.root.as_os_str())
            .spawn()
            .map_err(|e| format!("Could not open the data folder: {e}"))?;
        return Ok(());
    }
    #[cfg(not(windows))]
    {
        Err("Opening the data folder is only implemented on Windows.".into())
    }
}

#[tauri::command]
fn log_frontend(data: State<'_, AppData>, level: String, message: String) {
    let level = match level.as_str() {
        "warn" | "error" | "info" => level,
        _ => "info".to_string(),
    };
    store::append_log(&data.root, &level, &format!("[ui] {message}"));
}

fn install_hotkeys(app: &tauri::App) {
    use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut};

    let state = app.state::<HotkeyState>();
    let shortcuts = [
        (
            Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyB),
            "Ctrl+Alt+B (show/hide)",
        ),
        (
            Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyD),
            "Ctrl+Alt+D (desktop mode)",
        ),
        (
            Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyX),
            "Ctrl+Alt+X (click-through)",
        ),
        (
            Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyW),
            "Ctrl+Alt+W (desktop canvas)",
        ),
    ];

    let mut failures = state.failures.lock().unwrap();
    for (shortcut, label) in shortcuts {
        if let Err(error) = app.global_shortcut().register(shortcut) {
            failures.push(format!("{label}: {error}"));
        } else {
            store::append_log(
                &app.state::<AppData>().root,
                "info",
                &format!("Registered global hotkey {label}"),
            );
        }
    }
}

fn setup_tray(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    let toggle = MenuItem::with_id(
        app,
        "toggle",
        "Show / hide canvas",
        true,
        Some("Ctrl+Alt+B"),
    )?;
    let desktop = MenuItem::with_id(
        app,
        "desktop",
        "Toggle desktop mode",
        true,
        Some("Ctrl+Alt+D"),
    )?;
    let click = MenuItem::with_id(
        app,
        "click",
        "Toggle click-through",
        true,
        Some("Ctrl+Alt+X"),
    )?;
    let surface = MenuItem::with_id(
        app,
        "surface",
        "Desktop canvas behind icons",
        true,
        Some("Ctrl+Alt+W"),
    )?;
    let separator = PredefinedMenuItem::separator(app)?;
    let settings = MenuItem::with_id(app, "settings", "Settings…", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Underlay", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &toggle, &desktop, &click, &surface, &separator, &settings, &quit,
        ],
    )?;

    let mut builder = TrayIconBuilder::with_id("underlay-tray")
        .tooltip("Underlay — desktop thinking space")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "toggle" => {
                if let Err(error) = window::toggle_window(app) {
                    window::notify_error(app, error);
                }
            }
            "desktop" => {
                if let Err(error) = window::toggle_desktop_mode(app) {
                    window::notify_error(app, error);
                }
            }
            "click" => {
                if let Err(error) = window::toggle_click_through(app) {
                    window::notify_error(app, error);
                }
            }
            "surface" => {
                if let Err(error) = desktop_surface::toggle(app) {
                    window::notify_error(app, error);
                }
            }
            "settings" => window::reveal_settings(app),
            "quit" => window::request_quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                if let Err(error) = window::toggle_window(tray.app_handle()) {
                    window::notify_error(tray.app_handle(), error);
                }
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

fn prepare_webview_data_folder() {
    #[cfg(windows)]
    {
        if std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_none() {
            let root = store::resolve_root_early();
            std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", root.join("webview2"));
        }
    }
}

pub fn run() {
    prepare_webview_data_folder();

    let shortcut_plugin = tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, shortcut, event| {
            use tauri_plugin_global_shortcut::{Code, Modifiers, ShortcutState};
            if event.state != ShortcutState::Pressed {
                return;
            }
            let modifiers = Modifiers::CONTROL | Modifiers::ALT;
            let result = if shortcut.matches(modifiers, Code::KeyB) {
                window::toggle_window(app)
            } else if shortcut.matches(modifiers, Code::KeyD) {
                window::toggle_desktop_mode(app).map(|_| ())
            } else if shortcut.matches(modifiers, Code::KeyX) {
                if desktop_surface::is_attached() {
                    desktop_surface::toggle_interactive(app).map(|_| ())
                } else {
                    window::toggle_click_through(app).map(|_| ())
                }
            } else if shortcut.matches(modifiers, Code::KeyW) {
                desktop_surface::toggle(app).map(|_| ())
            } else {
                Ok(())
            };
            if let Err(error) = result {
                window::notify_error(app, error);
            }
        })
        .build();

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            let _ = window::show_window(app);
            let _ = app.emit(window::EVENT_SECOND_INSTANCE, ());
        }))
        .plugin(shortcut_plugin)
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--autostart"]),
        ))
        .plugin(tauri_plugin_dialog::init())
        .manage(HotkeyState::default())
        .setup(|app| {
            let root = store::resolve_root_early();
            if let Err(error) = store::ensure_layout(&root) {
                use tauri_plugin_dialog::DialogExt;
                app.dialog()
                    .message(format!(
                        "Underlay cannot prepare its data folder.\n\n{error}\n\nFree space or set UNDERLAY_DATA_DIR to a writable folder on D:."
                    ))
                    .title("Underlay could not start")
                    .blocking_show();
                app.handle().exit(1);
                return Ok(());
            }
            app.manage(AppData { root: root.clone() });
            app.manage(DeskState::default());
            store::append_log(
                &root,
                "info",
                &format!(
                    "Underlay {} starting (data root: {})",
                    app.package_info().version,
                    root.display()
                ),
            );
            let safe_mode = std::env::args().any(|argument| argument == "--safe-mode")
                || std::env::var_os("UNDERLAY_SAFE_MODE").is_some()
                || std::env::var_os("VANVAS_SAFE_MODE").is_some();
            if safe_mode {
                desktop_surface::set_disabled(true);
                store::append_log(
                    &root,
                    "warn",
                    "Safe mode: desktop canvas disabled and normal window used.",
                );
            }
            let autostart = std::env::args().any(|argument| argument == "--autostart");
            let startup_surface = if safe_mode {
                "window"
            } else {
                match store::read_settings(&root)
                    .get("startupSurface")
                    .and_then(Value::as_str)
                {
                    Some("canvas") => "canvas",
                    Some("tray") => "tray",
                    _ => "window",
                }
            };
            if let Err(error) = setup_tray(app) {
                store::append_log(&root, "warn", &format!("Tray icon unavailable: {error}"));
            }
            install_hotkeys(app);
            desktop_surface::start(app.handle().clone());
            match startup_surface {
                "canvas" => {
                    // The webview is created while the window is still hidden so
                    // sign-in attaches without flashing an editor window.
                    let handle = app.handle().clone();
                    std::thread::spawn(move || {
                        let result =
                            desktop_surface::attach_when_ready(&handle, Duration::from_secs(20));
                        if let Err(error) = result {
                            if let Some(window) = handle.get_webview_window("main") {
                                let _ = window.show();
                                let _ = window.set_focus();
                            }
                            window::notify_error(&handle, format!("Desktop canvas startup fell back to the normal window: {error}"));
                        }
                    });
                }
                "tray" => {}
                _ => {
                    if let Some(window) = app.get_webview_window("main") {
                        if !autostart || safe_mode {
                            let _ = window.show();
                        }
                    }
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let tauri::WindowEvent::Focused(true) = event {
                    if window::status(window.app_handle()).desktop_mode {
                        let _ = window.set_always_on_bottom(true);
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            list_boards,
            load_board,
            save_board,
            create_board,
            rename_board,
            duplicate_board,
            delete_board,
            import_board,
            export_board,
            write_export_bytes,
            read_settings,
            write_settings,
            get_storage_info,
            get_app_info,
            reveal_data_dir,
            log_frontend,
            window::get_window_status,
            window::set_desktop_mode_command,
            window::set_click_through_command,
            window::show_main_window,
            window::hide_main_window,
            window::toggle_main_window,
            window::quit_app,
            window::get_hotkey_failures,
            desktop_surface::get_desktop_surface_status,
            desktop_surface::attach_desktop_surface,
            desktop_surface::detach_desktop_surface,
            desktop_surface::set_desktop_surface_interactive,
            #[cfg(debug_assertions)]
            desktop_surface::simulate_window_loss,
            #[cfg(all(debug_assertions, windows))]
            desktop_surface::debug_focus_canvas,
            #[cfg(all(debug_assertions, windows))]
            desktop_surface::debug_key_stats,
            #[cfg(all(debug_assertions, windows))]
            desktop_surface::debug_input_stats,
            #[cfg(all(debug_assertions, windows))]
            desktop_surface::debug_icon_regions,
        ]);

    let app = builder
        .build(tauri::generate_context!())
        .expect("error while building Underlay");
    app.run(|app_handle, event| match event {
        tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::Destroyed,
            ..
        } if label == "main" => {
            desktop_surface::note_window_destroyed(app_handle);
        }
        tauri::RunEvent::ExitRequested { code, api, .. } => {
            // Explorer destroys the canvas window when it restarts. Keep the
            // process alive so the window can be rebuilt, unless the user
            // explicitly asked to quit.
            if code.is_none()
                && (desktop_surface::is_window_lost()
                    || desktop_surface::is_recovering()
                    || desktop_surface::is_staying_in_tray())
            {
                api.prevent_exit();
            }
        }
        tauri::RunEvent::Exit => desktop_surface::shutdown(),
        _ => {}
    });
}
