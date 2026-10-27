// Desktop canvas host: reparents the existing Tauri window under the desktop
// WorkerW and routes desktop input to the same WebView2 instance.
//
// The only global input mechanism is a WH_MOUSE_LL hook that exists while the
// canvas is attached. It never injects code into Explorer, never forwards keys,
// and passes every event that is not on empty desktop canvas through unchanged.
// Icon geometry is read with documented shell COM APIs on a separate thread so
// the mouse hook itself never blocks.

use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicIsize, AtomicU32, AtomicU8, Ordering};
use std::sync::{Mutex, RwLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

pub const EVENT_SURFACE: &str = "underlay://surface";
pub const EVENT_WHEEL: &str = "underlay://desktop-wheel";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SurfaceMonitor {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
    pub width: i32,
    pub height: i32,
    pub dpi: u32,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SurfaceStatus {
    pub supported: bool,
    pub attached: bool,
    pub interactive: bool,
    pub keyboard_focus: bool,
    pub icon_geometry: String,
    pub monitor: Option<SurfaceMonitor>,
    pub error: Option<String>,
    pub warning: Option<String>,
    pub disabled: bool,
}

static ATTACHED: AtomicBool = AtomicBool::new(false);
static INTERACTIVE: AtomicBool = AtomicBool::new(true);
static FOCUSED: AtomicBool = AtomicBool::new(false);
static SHUTDOWN: AtomicBool = AtomicBool::new(false);
static DISABLED: AtomicBool = AtomicBool::new(false);
static WATCHDOG_STARTED: AtomicBool = AtomicBool::new(false);
static ICON_WORKER_STARTED: AtomicBool = AtomicBool::new(false);
static ICON_REFRESH: AtomicBool = AtomicBool::new(false);
static MAIN: AtomicIsize = AtomicIsize::new(0);
static CHROME: AtomicIsize = AtomicIsize::new(0);
static WORKER: AtomicIsize = AtomicIsize::new(0);
static DEFVIEW: AtomicIsize = AtomicIsize::new(0);
static ORIGINAL_STYLE: AtomicIsize = AtomicIsize::new(0);
static ORIGINAL_EXSTYLE: AtomicIsize = AtomicIsize::new(0);
static ORIGINAL_LEFT: AtomicI32 = AtomicI32::new(0);
static ORIGINAL_TOP: AtomicI32 = AtomicI32::new(0);
static ORIGINAL_RIGHT: AtomicI32 = AtomicI32::new(0);
static ORIGINAL_BOTTOM: AtomicI32 = AtomicI32::new(0);
static ORIGINAL_ZOOMED: AtomicBool = AtomicBool::new(false);
static SURFACE_LEFT: AtomicI32 = AtomicI32::new(0);
static SURFACE_TOP: AtomicI32 = AtomicI32::new(0);
static SURFACE_RIGHT: AtomicI32 = AtomicI32::new(0);
static SURFACE_BOTTOM: AtomicI32 = AtomicI32::new(0);
static ICON_MODE: AtomicU8 = AtomicU8::new(0); // 0 pending, 1 ready, 2 unavailable
static WARN_BITS: AtomicU8 = AtomicU8::new(0); // bit 0 activation denied, bit 1 icon geometry
static HOOK_INSTALLED: AtomicBool = AtomicBool::new(false);
static HOOK_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
static HOOK_THREAD_ID: AtomicU32 = AtomicU32::new(0);
static APP_HANDLE: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();
static WINDOW_LOST: AtomicBool = AtomicBool::new(false);
static RECOVERING: AtomicBool = AtomicBool::new(false);
static RECOVERY_CANCELLED: AtomicBool = AtomicBool::new(false);
static STAY_IN_TRAY: AtomicBool = AtomicBool::new(false);
static LAST_ERROR: Mutex<Option<String>> = Mutex::new(None);
static ICON_ERROR: Mutex<Option<String>> = Mutex::new(None);

#[derive(Default)]
struct IconSnapshot {
    regions: Vec<SurfaceRect>,
    available: bool,
}

#[derive(Clone, Copy, Default)]
struct SurfaceRect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

static ICONS: RwLock<IconSnapshot> = RwLock::new(IconSnapshot {
    regions: Vec::new(),
    available: false,
});

fn set_error(message: Option<String>) {
    if let Ok(mut slot) = LAST_ERROR.lock() {
        *slot = message;
    }
}

fn clear_warning(bit: u8) {
    WARN_BITS.fetch_and(!bit, Ordering::Relaxed);
}

fn set_warning(bit: u8) {
    WARN_BITS.fetch_or(bit, Ordering::Relaxed);
}

fn warning_text() -> Option<String> {
    let bits = WARN_BITS.load(Ordering::Relaxed);
    let mut parts: Vec<String> = Vec::new();
    if bits & 1 != 0 {
        parts.push("Windows did not grant keyboard focus to the canvas. Click the canvas again; mouse editing still works.".into());
    }
    if bits & 2 != 0 {
        let reason = ICON_ERROR
            .lock()
            .ok()
            .and_then(|slot| slot.clone())
            .map(|detail| format!(" ({detail})"))
            .unwrap_or_default();
        parts.push(format!(
            "Desktop icon positions could not be read{reason}, so clicks in the icon area are passed to the shell. Move icons or use normal window mode if the canvas feels blocked."
        ));
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join(" "))
    }
}

fn icon_geometry_text() -> String {
    match ICON_MODE.load(Ordering::Relaxed) {
        1 => "ready".into(),
        2 => "unavailable".into(),
        _ => "pending".into(),
    }
}

fn status() -> SurfaceStatus {
    #[cfg(windows)]
    let monitor = imp::current_monitor();
    #[cfg(not(windows))]
    let monitor: Option<SurfaceMonitor> = None;
    SurfaceStatus {
        supported: cfg!(windows),
        attached: ATTACHED.load(Ordering::SeqCst),
        interactive: INTERACTIVE.load(Ordering::SeqCst),
        keyboard_focus: FOCUSED.load(Ordering::SeqCst),
        icon_geometry: icon_geometry_text(),
        monitor,
        error: LAST_ERROR.lock().ok().and_then(|slot| slot.clone()),
        warning: warning_text(),
        disabled: DISABLED.load(Ordering::SeqCst),
    }
}

fn emit(app: &AppHandle) {
    let _ = app.emit(EVENT_SURFACE, status());
}

fn log(app: &AppHandle, level: &str, message: &str) {
    if let Some(root) = app
        .try_state::<crate::AppData>()
        .map(|data| data.root.clone())
    {
        crate::store::append_log(&root, level, message);
    }
    eprintln!("[underlay] {message}");
}

pub fn is_attached() -> bool {
    ATTACHED.load(Ordering::SeqCst)
}

pub fn set_disabled(value: bool) {
    DISABLED.store(value, Ordering::SeqCst);
}

#[tauri::command]
pub fn get_desktop_surface_status(_app: AppHandle) -> SurfaceStatus {
    status()
}

#[tauri::command]
pub fn attach_desktop_surface(app: AppHandle) -> Result<SurfaceStatus, String> {
    attach(&app)
}

#[tauri::command]
pub fn detach_desktop_surface(app: AppHandle) -> Result<SurfaceStatus, String> {
    detach(&app)
}

#[tauri::command]
pub fn set_desktop_surface_interactive(
    app: AppHandle,
    enabled: bool,
) -> Result<SurfaceStatus, String> {
    if !ATTACHED.load(Ordering::SeqCst) {
        return Err("The desktop canvas is not attached.".into());
    }
    INTERACTIVE.store(enabled, Ordering::SeqCst);
    #[cfg(windows)]
    if !enabled {
        imp::hide_focus_proxy();
    }
    emit(&app);
    Ok(status())
}

/// Debug-only: destroy the attached native window on its owning thread to
/// exercise the same loss path Explorer restart triggers.
#[cfg(debug_assertions)]
#[tauri::command]
pub fn simulate_window_loss(app: AppHandle) -> Result<(), String> {
    if !ATTACHED.load(Ordering::SeqCst) {
        return Err("The desktop canvas is not attached.".into());
    }
    app.run_on_main_thread(|| {
        #[cfg(windows)]
        imp::destroy_main_window();
    })
    .map_err(|error| format!("Could not schedule the window loss test: {error}"))
}

/// Debug-only: run the focus handoff on the main thread and report the
/// foreground/focus handles so keyboard routing can be verified end to end.
#[cfg(all(debug_assertions, windows))]
#[tauri::command]
pub async fn debug_focus_canvas(app: AppHandle) -> Result<String, String> {
    let (sender, receiver) = std::sync::mpsc::channel::<String>();
    app.run_on_main_thread(move || {
        let _ = sender.send(imp::focus_surface());
    })
    .map_err(|error| format!("Could not queue the focus probe: {error}"))?;
    receiver
        .recv_timeout(Duration::from_secs(2))
        .map_err(|_| "The focus probe did not run in time.".to_string())
}

/// Debug-only: report how many physical key messages reached the proxy WndProc.
#[cfg(all(debug_assertions, windows))]
#[tauri::command]
pub fn debug_key_stats() -> String {
    imp::key_stats()
}

/// Debug-only: report how the mouse hook classified the latest left click.
#[cfg(all(debug_assertions, windows))]
#[tauri::command]
pub fn debug_input_stats() -> String {
    imp::input_stats()
}

/// Debug-only: dump the icon hit rectangles currently used by the hook.
#[cfg(all(debug_assertions, windows))]
#[tauri::command]
pub fn debug_icon_regions() -> String {
    imp::icon_regions()
}

pub fn attach(app: &AppHandle) -> Result<SurfaceStatus, String> {
    if ATTACHED.load(Ordering::SeqCst) {
        return Ok(status());
    }
    if DISABLED.load(Ordering::SeqCst) {
        return Err(
            "Underlay is running in safe mode; restart without --safe-mode to use the desktop canvas."
                .into(),
        );
    }
    #[cfg(windows)]
    {
        if crate::window::status(app).desktop_mode {
            crate::window::set_desktop_mode(app, false)?;
        }
        let window = app
            .get_webview_window("main")
            .ok_or_else(|| "The Underlay window is not available.".to_string())?;
        let main = window
            .hwnd()
            .map_err(|error| format!("Could not read the native window handle: {error}"))?
            .0 as isize;
        let result = imp::attach(main);
        match &result {
            Ok(_) => {
                set_error(None);
                log(app, "info", "Desktop canvas attached behind desktop icons.");
            }
            Err(error) => {
                set_error(Some(error.clone()));
                log(
                    app,
                    "error",
                    &format!("Desktop canvas could not attach: {error}"),
                );
            }
        }
        emit(app);
        result?;
        Ok(status())
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Err("The desktop canvas is only available on Windows.".into())
    }
}

pub fn detach(app: &AppHandle) -> Result<SurfaceStatus, String> {
    if !ATTACHED.load(Ordering::SeqCst) {
        return Ok(status());
    }
    #[cfg(windows)]
    {
        let result = imp::detach(true);
        if let Err(error) = &result {
            set_error(Some(error.clone()));
            log(
                app,
                "error",
                &format!("Desktop canvas could not detach: {error}"),
            );
        } else {
            set_error(None);
            log(
                app,
                "info",
                "Desktop canvas detached; normal window restored.",
            );
        }
        emit(app);
        result?;
        Ok(status())
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Err("The desktop canvas is only available on Windows.".into())
    }
}

pub fn toggle(app: &AppHandle) -> Result<SurfaceStatus, String> {
    if ATTACHED.load(Ordering::SeqCst) {
        detach(app)
    } else {
        attach(app)
    }
}

pub fn toggle_interactive(app: &AppHandle) -> Result<SurfaceStatus, String> {
    if !ATTACHED.load(Ordering::SeqCst) {
        return Err("The desktop canvas is not attached.".into());
    }
    let enabled = !INTERACTIVE.load(Ordering::SeqCst);
    INTERACTIVE.store(enabled, Ordering::SeqCst);
    emit(app);
    Ok(status())
}

/// Attach after the WebView2 composition host exists. Used for quiet sign-in.
pub fn attach_when_ready(app: &AppHandle, timeout: Duration) -> Result<SurfaceStatus, String> {
    #[cfg(windows)]
    {
        let start = std::time::Instant::now();
        loop {
            let window = app
                .get_webview_window("main")
                .ok_or_else(|| "The Underlay window is not available.".to_string())?;
            let main = window
                .hwnd()
                .map_err(|error| format!("Could not read the native window handle: {error}"))?
                .0 as isize;
            if unsafe { imp::find_chrome(main as imp::HWndRaw) }.is_some() {
                return attach(app);
            }
            if start.elapsed() > timeout {
                let message =
                    "The WebView2 host did not appear; showing the normal window.".to_string();
                set_error(Some(message.clone()));
                log(app, "warn", &message);
                emit(app);
                let _ = window.show();
                return Err(message);
            }
            std::thread::sleep(Duration::from_millis(250));
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (app, timeout);
        Err("The desktop canvas is only available on Windows.".into())
    }
}

pub fn is_window_lost() -> bool {
    WINDOW_LOST.load(Ordering::SeqCst)
}

pub fn is_recovering() -> bool {
    RECOVERING.load(Ordering::SeqCst)
}

pub fn is_staying_in_tray() -> bool {
    STAY_IN_TRAY.load(Ordering::SeqCst)
}

/// The attached window is destroyed by Windows when Explorer restarts. Tauri
/// removes the label on `Destroyed`, so reconnecting the old handle is not
/// possible: a new hidden window is built and attached instead.
pub fn note_window_destroyed(app: &AppHandle) {
    if !ATTACHED.swap(false, Ordering::SeqCst) {
        return;
    }
    INTERACTIVE.store(false, Ordering::SeqCst);
    WINDOW_LOST.store(true, Ordering::SeqCst);
    RECOVERY_CANCELLED.store(false, Ordering::SeqCst);
    #[cfg(windows)]
    {
        imp::stop_hook();
        imp::forget_surface();
    }
    let message =
        "The desktop canvas window was lost. Recreating it behind the desktop icons.".to_string();
    set_error(Some(message.clone()));
    log(app, "warn", &message);
    emit(app);
    spawn_recovery(app.clone());
}

/// Stop waiting on a lost window when the user asks for the normal window.
pub fn cancel_recovery() {
    if RECOVERING.load(Ordering::SeqCst) {
        RECOVERY_CANCELLED.store(true, Ordering::SeqCst);
        WINDOW_LOST.store(false, Ordering::SeqCst);
    }
}

fn spawn_recovery(app: AppHandle) {
    if SHUTDOWN.load(Ordering::SeqCst) || DISABLED.load(Ordering::SeqCst) {
        return;
    }
    if RECOVERING.swap(true, Ordering::SeqCst) {
        return;
    }
    let spawned = std::thread::Builder::new()
        .name("underlay-surface-recovery".into())
        .spawn(move || {
            recover(&app);
            RECOVERING.store(false, Ordering::SeqCst);
        });
    if spawned.is_err() {
        RECOVERING.store(false, Ordering::SeqCst);
        WINDOW_LOST.store(false, Ordering::SeqCst);
    }
}

fn recovery_wanted() -> bool {
    !SHUTDOWN.load(Ordering::SeqCst)
        && !DISABLED.load(Ordering::SeqCst)
        && !RECOVERY_CANCELLED.load(Ordering::SeqCst)
        && !ATTACHED.load(Ordering::SeqCst)
}

fn recover(app: &AppHandle) {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|config| config.label == "main")
        .cloned();
    let Some(config) = config else {
        finish_recovery_failure(
            app,
            "The main window configuration is missing; reopen Underlay from the tray.",
            None,
        );
        return;
    };

    // Tauri removes the destroyed window label asynchronously. Wait for the
    // manager to forget it before registering the replacement label.
    let wait = std::time::Instant::now();
    while app.get_webview_window("main").is_some() {
        if !recovery_wanted() {
            return;
        }
        if wait.elapsed() > Duration::from_secs(10) {
            finish_recovery_failure(
                app,
                "Windows did not release the old canvas window; reopen Underlay from the tray.",
                None,
            );
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }

    let mut window = None;
    let mut last_error = String::new();
    for attempt in 1..=5u64 {
        if !recovery_wanted() {
            return;
        }
        match tauri::WebviewWindowBuilder::from_config(app, &config)
            .and_then(|builder| builder.build())
        {
            Ok(built) => {
                window = Some(built);
                break;
            }
            Err(error) => {
                last_error = format!("The replacement window could not be created: {error}");
                std::thread::sleep(Duration::from_millis(700 * attempt));
            }
        }
    }
    let Some(window) = window else {
        finish_recovery_failure(app, &last_error, None);
        return;
    };

    let hwnd = match window.hwnd() {
        Ok(handle) => handle.0 as isize,
        Err(error) => {
            finish_recovery_failure(
                app,
                &format!("The replacement window has no native handle: {error}"),
                Some(window),
            );
            return;
        }
    };

    let deadline = std::time::Instant::now() + Duration::from_secs(40);
    loop {
        if !recovery_wanted() {
            log(
                app,
                "info",
                "Desktop canvas recovery cancelled; the normal window stays available.",
            );
            return;
        }
        match imp::attach(hwnd) {
            Ok(()) => {
                WINDOW_LOST.store(false, Ordering::SeqCst);
                STAY_IN_TRAY.store(false, Ordering::SeqCst);
                set_error(None);
                log(
                    app,
                    "info",
                    "Desktop canvas restored after the window was lost.",
                );
                emit(app);
                return;
            }
            Err(error) => last_error = error,
        }
        if std::time::Instant::now() > deadline {
            break;
        }
        std::thread::sleep(Duration::from_millis(800));
    }

    finish_recovery_failure(
        app,
        &format!(
            "The desktop canvas could not be restored ({}). The normal window is available.",
            last_error
        ),
        Some(window),
    );
}

fn finish_recovery_failure(app: &AppHandle, message: &str, window: Option<tauri::WebviewWindow>) {
    WINDOW_LOST.store(false, Ordering::SeqCst);
    set_error(Some(message.to_string()));
    log(app, "error", message);
    if let Some(window) = window {
        STAY_IN_TRAY.store(false, Ordering::SeqCst);
        let _ = window.show();
        let _ = window.set_focus();
        crate::window::notify_error(app, message.to_string());
    } else {
        // Keep the process (and tray) alive even though no window exists.
        STAY_IN_TRAY.store(true, Ordering::SeqCst);
    }
    emit(app);
}

pub fn start(app: AppHandle) {
    if WATCHDOG_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    let _ = APP_HANDLE.set(app.clone());
    std::thread::spawn(move || loop {
        if SHUTDOWN.load(Ordering::SeqCst) {
            break;
        }
        std::thread::sleep(Duration::from_millis(1200));
        if WINDOW_LOST.load(Ordering::SeqCst) {
            spawn_recovery(app.clone());
        }
        if !ATTACHED.load(Ordering::SeqCst) {
            continue;
        }
        #[cfg(windows)]
        match imp::watchdog_step() {
            Ok(Some(message)) => {
                set_error(Some(message.clone()));
                log(&app, "warn", &message);
                emit(&app);
            }
            Ok(None) => {}
            Err(message) => {
                set_error(Some(message.clone()));
                log(&app, "error", &message);
                emit(&app);
            }
        }
    });
}

pub fn shutdown() {
    SHUTDOWN.store(true, Ordering::SeqCst);
    WINDOW_LOST.store(false, Ordering::SeqCst);
    RECOVERY_CANCELLED.store(true, Ordering::SeqCst);
    STAY_IN_TRAY.store(false, Ordering::SeqCst);
    #[cfg(windows)]
    imp::hide_focus_proxy();
    if ATTACHED.load(Ordering::SeqCst) {
        #[cfg(windows)]
        {
            let _ = imp::detach(false);
        }
    }
    #[cfg(windows)]
    imp::stop_hook();
}

#[cfg(windows)]
mod imp {
    use super::*;
    use std::cell::RefCell;
    use std::ffi::c_void;
    use windows::core::Interface;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IServiceProvider,
        CLSCTX_ALL, COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::System::Variant::{VARIANT, VT_EMPTY, VT_I4};
    use windows::Win32::UI::Shell::{
        IFolderView2, IShellBrowser, IShellWindows, SID_STopLevelBrowser, ShellWindows,
        FOLDERVIEWMODE, SVGIO_ALLVIEW, SWC_DESKTOP, SWFO_NEEDDISPATCH,
    };
    use windows_sys::core::BOOL;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
    use windows_sys::Win32::Graphics::Gdi::{
        ClientToScreen, GetMonitorInfoW, MonitorFromWindow, ScreenToClient, MONITORINFO,
        MONITOR_DEFAULTTONEAREST,
    };
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
    use windows_sys::Win32::UI::HiDpi::GetDpiForWindow;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, GetFocus, SetFocus, VK_MENU,
    };
    #[cfg(debug_assertions)]
    use windows_sys::Win32::UI::WindowsAndMessaging::DestroyWindow;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, CreateWindowExW, DefWindowProcW, DispatchMessageW, EnumChildWindows,
        EnumWindows, FindWindowExW, FindWindowW, GetAncestor, GetClassNameW, GetForegroundWindow,
        GetMessageW, GetParent, GetWindowLongPtrW, GetWindowRect, GetWindowThreadProcessId,
        IsIconic, IsWindow, IsWindowVisible, IsZoomed, MoveWindow, PostMessageW,
        PostThreadMessageW, RegisterClassW, SendMessageTimeoutW, SetForegroundWindow,
        SetLayeredWindowAttributes, SetParent, SetWindowLongPtrW, SetWindowPos, SetWindowsHookExW,
        ShowWindow, TranslateMessage, UnhookWindowsHookEx, WindowFromPoint, GA_ROOT, GWL_EXSTYLE,
        GWL_STYLE, HC_ACTION, MSLLHOOKSTRUCT, SMTO_ABORTIFHUNG, SWP_FRAMECHANGED, SWP_NOACTIVATE,
        SWP_NOZORDER, SW_HIDE, SW_SHOW, SW_SHOWMAXIMIZED, SW_SHOWNOACTIVATE, WH_MOUSE_LL,
        WM_LBUTTONDBLCLK, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MBUTTONDOWN, WM_MBUTTONUP, WM_MOUSEMOVE,
        WM_MOUSEWHEEL, WM_QUIT, WM_RBUTTONDOWN, WM_RBUTTONUP, WNDCLASSW,
    };

    pub type HWndRaw = HWND;

    const WS_CHILD_STYLE: isize = 0x4000_0000;
    const WS_CLIPCHILDREN_STYLE: isize = 0x0200_0000;
    const VK_LBUTTON_CODE: i32 = 0x01;
    const VK_RBUTTON_CODE: i32 = 0x02;
    const VK_MBUTTON_CODE: i32 = 0x04;

    static PROXY: AtomicIsize = AtomicIsize::new(0);
    static KEY_TARGET: AtomicIsize = AtomicIsize::new(0);
    static PROXY_SETFOCUS_COUNT: AtomicU32 = AtomicU32::new(0);
    static PROXY_KEYDOWN_COUNT: AtomicU32 = AtomicU32::new(0);
    static PROXY_KEYUP_COUNT: AtomicU32 = AtomicU32::new(0);
    static PROXY_CHAR_COUNT: AtomicU32 = AtomicU32::new(0);
    static PROXY_FORWARD_COUNT: AtomicU32 = AtomicU32::new(0);
    static PROXY_LAST_MSG: AtomicU32 = AtomicU32::new(0);
    static PROXY_LAST_VK: AtomicU32 = AtomicU32::new(0);
    static HOOK_DOWN_SEEN: AtomicU32 = AtomicU32::new(0);
    static HOOK_DOWN_CANVAS: AtomicU32 = AtomicU32::new(0);
    static HOOK_DOWN_SHELL: AtomicU32 = AtomicU32::new(0);
    static HOOK_DOWN_OTHER: AtomicU32 = AtomicU32::new(0);
    static HOOK_WHEEL_SEEN: AtomicU32 = AtomicU32::new(0);
    static HOOK_WHEEL_CANVAS: AtomicU32 = AtomicU32::new(0);
    static HOOK_ACTIVATIONS: AtomicU32 = AtomicU32::new(0);
    static HOOK_LAST_PT: AtomicU32 = AtomicU32::new(0);
    static HOOK_LAST_CLASS: Mutex<Option<String>> = Mutex::new(None);

    const WM_SETFOCUS_MSG: u32 = 0x0007;
    const WM_KILLFOCUS_MSG: u32 = 0x0008;
    const WM_CLOSE_MSG: u32 = 0x0010;
    const WM_SYSCOMMAND_MSG: u32 = 0x0112;
    const WM_NCHITTEST_MSG: u32 = 0x0084;
    const WM_KEYDOWN_MSG: u32 = 0x0100;
    const WM_KEYUP_MSG: u32 = 0x0101;
    const WM_CHAR_MSG: u32 = 0x0102;
    const WM_SYSKEYDOWN_MSG: u32 = 0x0104;
    const WM_SYSKEYUP_MSG: u32 = 0x0105;
    const WM_SYSCHAR_MSG: u32 = 0x0106;
    const SC_CLOSE_CMD: usize = 0xf060;

    /// The proxy is the real foreground window while the canvas is active.
    /// Windows delivers physical keys to it; they are posted to the WebView2
    /// chrome window exactly as the mouse hook posts real clicks. When another
    /// app takes the foreground the proxy silently stops receiving input.
    unsafe extern "system" fn proxy_proc(
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        PROXY_LAST_MSG.store(message, Ordering::Relaxed);
        match message {
            WM_SETFOCUS_MSG => {
                PROXY_SETFOCUS_COUNT.fetch_add(1, Ordering::Relaxed);
                0
            }
            WM_KILLFOCUS_MSG => {
                let target = KEY_TARGET.load(Ordering::SeqCst) as HWND;
                if !target.is_null() && IsWindow(target) != 0 {
                    let _ = PostMessageW(target, WM_KILLFOCUS_MSG, 0, 0);
                }
                super::FOCUSED.store(false, Ordering::SeqCst);
                0
            }
            WM_NCHITTEST_MSG => -1, // HTTRANSPARENT: never block the 1x1 pixel
            WM_CLOSE_MSG => 0,
            WM_SYSCOMMAND_MSG => {
                if wparam & 0xfff0 == SC_CLOSE_CMD {
                    return 0;
                }
                DefWindowProcW(hwnd, message, wparam, lparam)
            }
            WM_KEYDOWN_MSG | WM_KEYUP_MSG => {
                PROXY_LAST_VK.store(wparam as u32, Ordering::Relaxed);
                match message {
                    WM_KEYDOWN_MSG => {
                        PROXY_KEYDOWN_COUNT.fetch_add(1, Ordering::Relaxed);
                    }
                    _ => {
                        PROXY_KEYUP_COUNT.fetch_add(1, Ordering::Relaxed);
                    }
                }
                let target = KEY_TARGET.load(Ordering::SeqCst) as HWND;
                if !target.is_null() && IsWindow(target) != 0 {
                    if message == WM_KEYDOWN_MSG {
                        // A short-lived foreground change (console window,
                        // shell popup) can deliver WM_KILLFOCUS to the
                        // WebView2 host while the proxy regains focus. Reassert
                        // the host focus before every key so Chrome accepts
                        // the forwarded input.
                        let _ = PostMessageW(target, WM_SETFOCUS_MSG, 0, 0);
                    }
                    let _ = PostMessageW(target, message, wparam, lparam);
                    PROXY_FORWARD_COUNT.fetch_add(1, Ordering::Relaxed);
                    0
                } else {
                    DefWindowProcW(hwnd, message, wparam, lparam)
                }
            }
            WM_CHAR_MSG => {
                // Chromium translates the forwarded key-down into its own
                // character input; posting WM_CHAR as well types every
                // character twice.
                PROXY_CHAR_COUNT.fetch_add(1, Ordering::Relaxed);
                0
            }
            WM_SYSKEYDOWN_MSG | WM_SYSKEYUP_MSG | WM_SYSCHAR_MSG => 0,
            _ => DefWindowProcW(hwnd, message, wparam, lparam),
        }
    }

    #[derive(Clone, Copy, PartialEq, Eq)]
    enum Drag {
        None,
        CanvasLeft,
        CanvasRight,
        CanvasMiddle,
        Shell,
        Other,
    }

    struct InputState {
        drag: Drag,
        last_canvas_click: Option<(std::time::Instant, i32, i32)>,
    }

    impl Default for InputState {
        fn default() -> Self {
            Self {
                drag: Drag::None,
                last_canvas_click: None,
            }
        }
    }

    thread_local! {
        static INPUT: RefCell<InputState> = RefCell::new(InputState::default());
    }

    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    unsafe fn class_name(hwnd: HWND) -> String {
        if hwnd.is_null() {
            return String::new();
        }
        let mut buffer = [0u16; 256];
        let length = GetClassNameW(hwnd, buffer.as_mut_ptr(), buffer.len() as i32);
        if length <= 0 {
            return String::new();
        }
        String::from_utf16_lossy(&buffer[..length as usize])
    }

    unsafe fn pid_of(hwnd: HWND) -> u32 {
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, &mut pid);
        pid
    }

    unsafe fn is_our_window(hwnd: HWND) -> bool {
        let pid = pid_of(hwnd);
        pid != 0 && pid == std::process::id()
    }

    unsafe fn is_descendant(hwnd: HWND, ancestor: HWND) -> bool {
        if ancestor.is_null() {
            return false;
        }
        let mut current = hwnd;
        for _ in 0..8 {
            if current == ancestor {
                return true;
            }
            let parent = GetParent(current);
            if parent.is_null() || parent == current {
                return false;
            }
            current = parent;
        }
        false
    }

    unsafe fn window_rect(hwnd: HWND) -> RECT {
        let mut rect: RECT = std::mem::zeroed();
        let _ = GetWindowRect(hwnd, &mut rect);
        rect
    }

    unsafe extern "system" fn enum_collect_worker(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let workers = &mut *(lparam as *mut Vec<HWND>);
        if class_name(hwnd) == "WorkerW" {
            workers.push(hwnd);
        }
        1
    }

    unsafe extern "system" fn enum_collect_any(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let list = &mut *(lparam as *mut Vec<HWND>);
        list.push(hwnd);
        1
    }

    unsafe fn find_descendant_class(parent: HWND, class: &str) -> HWND {
        if parent.is_null() {
            return std::ptr::null_mut();
        }
        struct Ctx {
            class: String,
            found: HWND,
        }
        unsafe extern "system" fn callback(hwnd: HWND, lparam: LPARAM) -> BOOL {
            let ctx = &mut *(lparam as *mut Ctx);
            if class_name(hwnd) == ctx.class {
                ctx.found = hwnd;
                return 0;
            }
            1
        }
        let mut ctx = Ctx {
            class: class.to_string(),
            found: std::ptr::null_mut(),
        };
        EnumChildWindows(parent, Some(callback), &mut ctx as *mut Ctx as LPARAM);
        ctx.found
    }

    struct ShellHost {
        defview: HWND,
        worker: HWND,
    }

    unsafe fn find_shell() -> Result<ShellHost, String> {
        let progman = FindWindowW(wide("Progman").as_ptr(), std::ptr::null());
        if !progman.is_null() {
            let defview = FindWindowExW(
                progman,
                std::ptr::null_mut(),
                wide("SHELLDLL_DefView").as_ptr(),
                std::ptr::null(),
            );
            let mut workers: Vec<HWND> = Vec::new();
            EnumChildWindows(
                progman,
                Some(enum_collect_worker),
                &mut workers as *mut Vec<HWND> as LPARAM,
            );
            if workers.is_empty() {
                let mut result = 0usize;
                let _ =
                    SendMessageTimeoutW(progman, 0x052c, 0, 0, SMTO_ABORTIFHUNG, 1000, &mut result);
                std::thread::sleep(Duration::from_millis(700));
                workers.clear();
                EnumChildWindows(
                    progman,
                    Some(enum_collect_worker),
                    &mut workers as *mut Vec<HWND> as LPARAM,
                );
            }
            if let Some(worker) = workers.last().copied() {
                return Ok(ShellHost { defview, worker });
            }
        }

        let mut top: Vec<HWND> = Vec::new();
        EnumWindows(Some(enum_collect_any), &mut top as *mut Vec<HWND> as LPARAM);
        let mut icon_host = None;
        for (index, hwnd) in top.iter().enumerate() {
            if class_name(*hwnd) != "WorkerW" {
                continue;
            }
            let child = find_descendant_class(*hwnd, "SHELLDLL_DefView");
            if !child.is_null() {
                icon_host = Some((index, *hwnd, child));
                break;
            }
        }
        if let Some((index, _icon_host, child)) = icon_host {
            for candidate in top.iter().skip(index + 1) {
                if class_name(*candidate) == "WorkerW" {
                    return Ok(ShellHost {
                        defview: child,
                        worker: *candidate,
                    });
                }
            }
            if !progman.is_null() {
                let mut result = 0usize;
                let _ =
                    SendMessageTimeoutW(progman, 0x052c, 0, 0, SMTO_ABORTIFHUNG, 1000, &mut result);
            }
            return Err(
                "No wallpaper WorkerW host was found behind the desktop icons. Explorer restart may be required."
                    .into(),
            );
        }
        Err("This Windows desktop layout is not supported by the canvas host.".into())
    }

    pub unsafe fn find_chrome(main: HWND) -> Option<HWND> {
        struct Ctx {
            own_pid: u32,
            found: HWND,
        }
        unsafe extern "system" fn callback(hwnd: HWND, lparam: LPARAM) -> BOOL {
            let ctx = &mut *(lparam as *mut Ctx);
            if class_name(hwnd) == "Chrome_WidgetWin_1" {
                let pid = pid_of(hwnd);
                if pid != 0 && pid != ctx.own_pid {
                    ctx.found = hwnd;
                    return 0;
                }
            }
            1
        }
        let mut ctx = Ctx {
            own_pid: std::process::id(),
            found: std::ptr::null_mut(),
        };
        EnumChildWindows(main, Some(callback), &mut ctx as *mut Ctx as LPARAM);
        if ctx.found.is_null() {
            None
        } else {
            Some(ctx.found)
        }
    }

    unsafe fn monitor_work_area(hwnd: HWND) -> Option<(RECT, u32)> {
        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        if monitor.is_null() {
            return None;
        }
        let mut info: MONITORINFO = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(monitor, &mut info) == 0 {
            return None;
        }
        Some((info.rcWork, GetDpiForWindow(hwnd)))
    }

    pub fn current_monitor() -> Option<SurfaceMonitor> {
        if !ATTACHED.load(Ordering::Relaxed) {
            return None;
        }
        let main = MAIN.load(Ordering::Relaxed) as HWND;
        if main.is_null() || unsafe { IsWindow(main) } == 0 {
            return None;
        }
        unsafe {
            let (rect, dpi) = monitor_work_area(main)?;
            Some(SurfaceMonitor {
                left: rect.left,
                top: rect.top,
                right: rect.right,
                bottom: rect.bottom,
                width: rect.right - rect.left,
                height: rect.bottom - rect.top,
                dpi,
            })
        }
    }

    pub fn attach(main_raw: isize) -> Result<(), String> {
        let main = main_raw as HWND;
        if main.is_null() || unsafe { IsWindow(main) } == 0 {
            return Err("The native Underlay window is not available.".into());
        }
        let shell = unsafe { find_shell()? };
        let chrome = unsafe { find_chrome(main) }
            .ok_or_else(|| "The WebView2 surface was not found inside the window.".to_string())?;
        unsafe {
            if GetWindowLongPtrW(main, GWL_STYLE) & WS_CHILD_STYLE != 0 {
                return Err("The window is already a desktop child.".into());
            }
            let original_style = GetWindowLongPtrW(main, GWL_STYLE);
            let original_ex = GetWindowLongPtrW(main, GWL_EXSTYLE);
            let original = window_rect(main);
            let (work, _) = monitor_work_area(main)
                .ok_or_else(|| "Could not read the monitor work area.".to_string())?;
            ORIGINAL_STYLE.store(original_style, Ordering::SeqCst);
            ORIGINAL_EXSTYLE.store(original_ex, Ordering::SeqCst);
            ORIGINAL_LEFT.store(original.left, Ordering::SeqCst);
            ORIGINAL_TOP.store(original.top, Ordering::SeqCst);
            ORIGINAL_RIGHT.store(original.right, Ordering::SeqCst);
            ORIGINAL_BOTTOM.store(original.bottom, Ordering::SeqCst);
            ORIGINAL_ZOOMED.store(IsZoomed(main) != 0, Ordering::SeqCst);
            MAIN.store(main as isize, Ordering::SeqCst);
            CHROME.store(chrome as isize, Ordering::SeqCst);
            WORKER.store(shell.worker as isize, Ordering::SeqCst);
            DEFVIEW.store(shell.defview as isize, Ordering::SeqCst);
            SURFACE_LEFT.store(work.left, Ordering::SeqCst);
            SURFACE_TOP.store(work.top, Ordering::SeqCst);
            SURFACE_RIGHT.store(work.right, Ordering::SeqCst);
            SURFACE_BOTTOM.store(work.bottom, Ordering::SeqCst);
            ICON_MODE.store(0, Ordering::SeqCst);
            WARN_BITS.store(0, Ordering::SeqCst);
            if let Ok(mut icons) = ICONS.write() {
                icons.regions.clear();
                icons.available = false;
            }

            let new_style =
                (original_style & !0x00cf_0000) | WS_CHILD_STYLE | WS_CLIPCHILDREN_STYLE;
            let new_ex = original_ex & !0x0004_0100;
            ShowWindow(main, SW_HIDE);
            SetWindowLongPtrW(main, GWL_STYLE, new_style);
            SetWindowLongPtrW(main, GWL_EXSTYLE, new_ex);
            SetParent(main, shell.worker);
            if GetParent(main) != shell.worker {
                SetWindowLongPtrW(main, GWL_STYLE, original_style);
                SetWindowLongPtrW(main, GWL_EXSTYLE, original_ex);
                ShowWindow(main, SW_SHOWNOACTIVATE);
                return Err("Windows refused to move the canvas under the desktop.".into());
            }
            SetWindowPos(
                main,
                std::ptr::null_mut(),
                work.left,
                work.top,
                work.right - work.left,
                work.bottom - work.top,
                SWP_NOACTIVATE | SWP_NOZORDER | SWP_FRAMECHANGED,
            );
            ShowWindow(main, SW_SHOWNOACTIVATE);
            ATTACHED.store(true, Ordering::SeqCst);
            INTERACTIVE.store(true, Ordering::SeqCst);

            if let Err(error) = start_hook() {
                restore(false);
                return Err(error);
            }
            start_icon_worker();
        }
        Ok(())
    }

    unsafe fn restore(show: bool) {
        hide_focus_proxy();
        stop_hook();
        let main = MAIN.load(Ordering::SeqCst) as HWND;
        ATTACHED.store(false, Ordering::SeqCst);
        if let Ok(mut icons) = ICONS.write() {
            icons.regions.clear();
            icons.available = false;
        }
        if main.is_null() || IsWindow(main) == 0 {
            return;
        }
        let original_style = ORIGINAL_STYLE.load(Ordering::SeqCst);
        let original_ex = ORIGINAL_EXSTYLE.load(Ordering::SeqCst);
        let rect = RECT {
            left: ORIGINAL_LEFT.load(Ordering::SeqCst),
            top: ORIGINAL_TOP.load(Ordering::SeqCst),
            right: ORIGINAL_RIGHT.load(Ordering::SeqCst),
            bottom: ORIGINAL_BOTTOM.load(Ordering::SeqCst),
        };
        let zoomed = ORIGINAL_ZOOMED.load(Ordering::SeqCst);
        ShowWindow(main, SW_HIDE);
        SetParent(main, std::ptr::null_mut());
        SetWindowLongPtrW(main, GWL_STYLE, original_style);
        SetWindowLongPtrW(main, GWL_EXSTYLE, original_ex);
        let width = (rect.right - rect.left).max(320);
        let height = (rect.bottom - rect.top).max(240);
        MoveWindow(main, rect.left, rect.top, width, height, 0);
        if show {
            ShowWindow(main, if zoomed { SW_SHOWMAXIMIZED } else { SW_SHOW });
            SetForegroundWindow(main);
        } else {
            ShowWindow(main, SW_HIDE);
        }
        MAIN.store(0, Ordering::SeqCst);
        CHROME.store(0, Ordering::SeqCst);
        WORKER.store(0, Ordering::SeqCst);
        DEFVIEW.store(0, Ordering::SeqCst);
        ICON_MODE.store(0, Ordering::SeqCst);
    }

    pub fn detach(show: bool) -> Result<(), String> {
        if !ATTACHED.load(Ordering::SeqCst) {
            return Ok(());
        }
        unsafe { restore(show) };
        WARN_BITS.store(0, Ordering::SeqCst);
        Ok(())
    }

    pub fn stop_hook() {
        let _guard = HOOK_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        if !HOOK_INSTALLED.load(Ordering::SeqCst) {
            return;
        }
        let thread = HOOK_THREAD_ID.load(Ordering::SeqCst);
        if thread != 0 {
            unsafe {
                PostThreadMessageW(thread, WM_QUIT, 0, 0);
            }
        }
        for _ in 0..20 {
            if !HOOK_INSTALLED.load(Ordering::SeqCst) {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    /// Drop every handle to a destroyed window without touching it.
    pub fn forget_surface() {
        #[cfg(windows)]
        imp::hide_focus_proxy();
        ATTACHED.store(false, Ordering::SeqCst);
        MAIN.store(0, Ordering::SeqCst);
        CHROME.store(0, Ordering::SeqCst);
        WORKER.store(0, Ordering::SeqCst);
        DEFVIEW.store(0, Ordering::SeqCst);
        ICON_MODE.store(0, Ordering::SeqCst);
        if let Ok(mut icons) = ICONS.write() {
            icons.regions.clear();
            icons.available = false;
        }
    }

    #[cfg(debug_assertions)]
    pub fn destroy_main_window() {
        let main = MAIN.load(Ordering::SeqCst) as HWND;
        if main.is_null() {
            return;
        }
        unsafe {
            DestroyWindow(main);
        }
    }

    fn start_hook() -> Result<(), String> {
        use std::sync::mpsc;
        let _guard = HOOK_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        if HOOK_INSTALLED.load(Ordering::SeqCst) {
            return Ok(());
        }
        let (sender, receiver) = mpsc::channel::<Result<(), String>>();
        std::thread::Builder::new()
            .name("underlay-desktop-input".into())
            .spawn(move || unsafe {
                let hook = SetWindowsHookExW(
                    WH_MOUSE_LL,
                    Some(mouse_proc),
                    GetModuleHandleW(std::ptr::null()),
                    0,
                );
                if hook.is_null() {
                    let _ = sender.send(Err(
                        "Windows refused to install the desktop input router.".into(),
                    ));
                    return;
                }
                HOOK_INSTALLED.store(true, Ordering::SeqCst);
                HOOK_THREAD_ID.store(GetCurrentThreadId(), Ordering::SeqCst);
                let _ = sender.send(Ok(()));
                let mut message: windows_sys::Win32::UI::WindowsAndMessaging::MSG =
                    std::mem::zeroed();
                while GetMessageW(&mut message, std::ptr::null_mut(), 0, 0) > 0 {
                    TranslateMessage(&message);
                    DispatchMessageW(&message);
                }
                UnhookWindowsHookEx(hook);
                HOOK_INSTALLED.store(false, Ordering::SeqCst);
                HOOK_THREAD_ID.store(0, Ordering::SeqCst);
                let _ = INPUT.try_with(|state| {
                    if let Ok(mut state) = state.try_borrow_mut() {
                        *state = InputState::default();
                    }
                });
            })
            .map_err(|error| format!("Could not start the desktop input router: {error}"))?;
        match receiver.recv_timeout(Duration::from_secs(3)) {
            Ok(Ok(())) => Ok(()),
            Ok(Err(error)) => Err(error),
            Err(_) => Err("The desktop input router did not start in time.".into()),
        }
    }

    struct IconWorker {
        view: Option<IFolderView2>,
        com_ready: bool,
    }

    impl IconWorker {
        fn new() -> Self {
            Self {
                view: None,
                com_ready: false,
            }
        }

        fn ensure_com(&mut self) -> Result<(), String> {
            if self.com_ready {
                return Ok(());
            }
            let init = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
            if init.is_ok() || init.0 == 0x8001_0106u32 as i32 {
                self.com_ready = true;
                Ok(())
            } else {
                Err(format!("CoInitializeEx failed: 0x{:08X}", init.0 as u32))
            }
        }

        fn ensure_view(&mut self) -> Result<(), String> {
            if self.view.is_some() {
                return Ok(());
            }
            self.ensure_com()?;
            unsafe {
                let shell: IShellWindows = CoCreateInstance(&ShellWindows, None, CLSCTX_ALL)
                    .map_err(|error| format!("ShellWindows: {error}"))?;
                let mut hwnd = 0i32;
                let mut location = VARIANT::default();
                (*location.Anonymous.Anonymous).vt = VT_I4;
                (*location.Anonymous.Anonymous).Anonymous.lVal = 0; // CSIDL_DESKTOP
                let mut root = VARIANT::default();
                (*root.Anonymous.Anonymous).vt = VT_EMPTY;
                // The shell automation stub rejects null VARIANT pointers even
                // though the desktop window itself is selected by SWC_DESKTOP.
                let dispatch = shell
                    .FindWindowSW(&location, &root, SWC_DESKTOP, &mut hwnd, SWFO_NEEDDISPATCH)
                    .map_err(|error| format!("FindWindowSW: {error}"))?;
                let provider: IServiceProvider = dispatch
                    .cast()
                    .map_err(|error| format!("IDispatch->IServiceProvider: {error}"))?;
                let browser: IShellBrowser = provider
                    .QueryService(&SID_STopLevelBrowser)
                    .map_err(|error| format!("QueryService(SID_STopLevelBrowser): {error}"))?;
                let view = browser
                    .QueryActiveShellView()
                    .map_err(|error| format!("QueryActiveShellView: {error}"))?;
                let folder: IFolderView2 = view
                    .cast()
                    .map_err(|error| format!("IShellView->IFolderView2: {error}"))?;
                self.view = Some(folder);
            }
            Ok(())
        }

        fn refresh(&mut self, defview: HWND) -> Result<Vec<SurfaceRect>, String> {
            self.ensure_view()?;
            let folder = self.view.as_ref().unwrap();
            let count = unsafe {
                folder
                    .ItemCount(SVGIO_ALLVIEW)
                    .map_err(|error| format!("ItemCount: {error}"))?
            };
            let mut icon_size = 48i32;
            let mut mode: FOLDERVIEWMODE = unsafe { std::mem::zeroed() };
            let _ = unsafe { folder.GetViewModeAndIconSize(&mut mode, &mut icon_size) };
            if icon_size <= 0 {
                icon_size = 48;
            }
            let mut regions = Vec::new();
            let listview = if defview.is_null() {
                std::ptr::null_mut()
            } else {
                unsafe {
                    FindWindowExW(
                        defview,
                        std::ptr::null_mut(),
                        wide("SysListView32").as_ptr(),
                        std::ptr::null(),
                    )
                }
            };
            let origin_host = if listview.is_null() {
                defview
            } else {
                listview
            };
            for index in 0..count {
                let pidl = match unsafe { folder.Item(index) } {
                    Ok(pidl) => pidl,
                    Err(_) => continue,
                };
                if pidl.is_null() {
                    continue;
                }
                let position = match unsafe { folder.GetItemPosition(pidl) } {
                    Ok(position) => position,
                    Err(_) => {
                        unsafe { CoTaskMemFree(Some(pidl as *const c_void)) };
                        continue;
                    }
                };
                unsafe { CoTaskMemFree(Some(pidl as *const c_void)) };
                let mut origin = POINT {
                    x: position.x,
                    y: position.y,
                };
                if !origin_host.is_null()
                    && unsafe { ClientToScreen(origin_host, &mut origin) } == 0
                {
                    continue;
                }
                let pad = 6;
                let label = (icon_size / 2 + 10).max(22);
                regions.push(SurfaceRect {
                    left: origin.x - pad,
                    top: origin.y - pad,
                    right: origin.x + icon_size + pad,
                    bottom: origin.y + icon_size + label,
                });
            }
            Ok(regions)
        }
    }

    fn start_icon_worker() {
        if ICON_WORKER_STARTED.swap(true, Ordering::SeqCst) {
            return;
        }
        std::thread::Builder::new()
            .name("underlay-desktop-icons".into())
            .spawn(move || {
                let mut worker = IconWorker::new();
                let mut last_error: Option<String> = None;
                loop {
                    if SHUTDOWN.load(Ordering::SeqCst) {
                        break;
                    }
                    if !ATTACHED.load(Ordering::SeqCst) {
                        std::thread::sleep(Duration::from_millis(400));
                        continue;
                    }
                    let defview = DEFVIEW.load(Ordering::SeqCst) as HWND;
                    if defview.is_null() || unsafe { IsWindow(defview) } == 0 {
                        std::thread::sleep(Duration::from_millis(600));
                        continue;
                    }
                    match worker.refresh(defview) {
                        Ok(regions) => {
                            if let Ok(mut icons) = ICONS.write() {
                                icons.regions = regions;
                                icons.available = true;
                            }
                            ICON_MODE.store(1, Ordering::Relaxed);
                            clear_warning(2);
                            if let Ok(mut slot) = ICON_ERROR.lock() {
                                *slot = None;
                            }
                            last_error = None;
                        }
                        Err(error) => {
                            worker.view = None;
                            ICON_MODE.store(2, Ordering::Relaxed);
                            set_warning(2);
                            if last_error.as_deref() != Some(error.as_str()) {
                                eprintln!("[underlay] desktop icon geometry unavailable: {error}");
                                last_error = Some(error.clone());
                            }
                            if let Ok(mut slot) = ICON_ERROR.lock() {
                                *slot = Some(error);
                            }
                        }
                    }
                    let wait = std::time::Instant::now();
                    while wait.elapsed() < Duration::from_millis(900) {
                        if SHUTDOWN.load(Ordering::SeqCst)
                            || ICON_REFRESH.swap(false, Ordering::SeqCst)
                        {
                            break;
                        }
                        std::thread::sleep(Duration::from_millis(100));
                    }
                }
                worker.view = None;
                if worker.com_ready {
                    unsafe { CoUninitialize() };
                }
            })
            .ok();
    }

    unsafe fn in_surface(pt: POINT) -> bool {
        let left = SURFACE_LEFT.load(Ordering::Relaxed);
        let top = SURFACE_TOP.load(Ordering::Relaxed);
        let right = SURFACE_RIGHT.load(Ordering::Relaxed);
        let bottom = SURFACE_BOTTOM.load(Ordering::Relaxed);
        pt.x >= left && pt.x < right && pt.y >= top && pt.y < bottom
    }

    unsafe fn alt_down() -> bool {
        (GetAsyncKeyState(VK_MENU as i32) as u16 & 0x8000) != 0
    }

    fn point_in(rect: &SurfaceRect, pt: POINT) -> bool {
        pt.x >= rect.left && pt.x < rect.right && pt.y >= rect.top && pt.y < rect.bottom
    }

    fn icon_hit(pt: POINT) -> Option<bool> {
        let icons = ICONS.read().ok()?;
        if !icons.available {
            return None;
        }
        Some(icons.regions.iter().any(|rect| point_in(rect, pt)))
    }

    fn classify(pt: POINT) -> Drag {
        unsafe {
            if !in_surface(pt) {
                return Drag::Other;
            }
            let top = WindowFromPoint(pt);
            if top.is_null() {
                return Drag::Other;
            }
            // WindowFromPoint still reports minimized windows and their child
            // surfaces even though Windows routes the click to the desktop.
            // Use the icon geometry to decide whether the shell desktop icon
            // under that overlay should receive the click.
            let root = GetAncestor(top, GA_ROOT);
            if !root.is_null() && IsIconic(root) != 0 {
                return match icon_hit(pt) {
                    Some(true) => Drag::Shell,
                    Some(false) => Drag::CanvasLeft,
                    None => Drag::Other,
                };
            }
            let chrome = CHROME.load(Ordering::Relaxed) as HWND;
            if is_descendant(top, chrome) {
                return Drag::CanvasLeft;
            }
            let class = class_name(top);
            if class == "SysListView32" {
                return match icon_hit(pt) {
                    Some(true) => Drag::Shell,
                    Some(false) => Drag::CanvasLeft,
                    None => Drag::Other,
                };
            }
            if class == "SHELLDLL_DefView" || class == "Progman" || class == "WorkerW" {
                return Drag::CanvasLeft;
            }
            if is_our_window(top) {
                return Drag::CanvasLeft;
            }
            Drag::Other
        }
    }

    /// A 1x1 fully transparent top-level window. The canvas itself is a child
    /// of WorkerW and can never become the foreground window, but Windows only
    /// delivers real keyboard input to the foreground input queue. This proxy
    /// takes that queue, then focus is handed to the WebView2 host in the same
    /// process. It is created and owned by the app's main thread.
    unsafe fn ensure_proxy() -> HWND {
        let current = PROXY.load(Ordering::SeqCst) as HWND;
        if !current.is_null() && IsWindow(current) != 0 {
            return current;
        }
        let instance = GetModuleHandleW(std::ptr::null());
        let class = wide("UnderlayDesktopFocus");
        let mut wc: WNDCLASSW = std::mem::zeroed();
        wc.lpfnWndProc = Some(proxy_proc);
        wc.hInstance = instance;
        wc.lpszClassName = class.as_ptr();
        RegisterClassW(&wc);
        let title = wide("Underlay desktop focus");
        let proxy = CreateWindowExW(
            0x0008_0000 | 0x0000_0080 | 0x0000_0020, // LAYERED | TOOLWINDOW | TRANSPARENT
            class.as_ptr(),
            title.as_ptr(),
            0x8000_0000, // WS_POPUP
            0,
            0,
            1,
            1,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            instance,
            std::ptr::null(),
        );
        if proxy.is_null() {
            return std::ptr::null_mut();
        }
        SetLayeredWindowAttributes(proxy, 0, 0, 0x2); // LWA_ALPHA
        ShowWindow(proxy, SW_SHOWNOACTIVATE);
        PROXY.store(proxy as isize, Ordering::SeqCst);
        proxy
    }

    /// Runs on the Tauri main thread, which owns the WebView2 window.
    pub fn focus_surface() -> String {
        if !ATTACHED.load(Ordering::SeqCst) || !INTERACTIVE.load(Ordering::SeqCst) {
            super::FOCUSED.store(false, Ordering::SeqCst);
            return "not attached or not interactive".into();
        }
        unsafe {
            let main = MAIN.load(Ordering::SeqCst) as HWND;
            let chrome = CHROME.load(Ordering::SeqCst) as HWND;
            if main.is_null() || chrome.is_null() || IsWindow(main) == 0 || IsWindow(chrome) == 0 {
                super::FOCUSED.store(false, Ordering::SeqCst);
                return "surface window is gone".into();
            }
            let proxy = ensure_proxy();
            if proxy.is_null() {
                set_warning(1);
                super::FOCUSED.store(false, Ordering::SeqCst);
                return "focus proxy could not be created".into();
            }
            let before = GetForegroundWindow();
            if before != proxy {
                ShowWindow(proxy, SW_SHOWNOACTIVATE);
                let mut pid = 0u32;
                let fg_thread = if before.is_null() {
                    0
                } else {
                    GetWindowThreadProcessId(before, &mut pid)
                };
                let me = GetCurrentThreadId();
                let attached = if fg_thread != 0 && fg_thread != me {
                    AttachThreadInput(me, fg_thread, 1)
                } else {
                    0
                };
                let _ = SetForegroundWindow(proxy);
                if attached != 0 {
                    AttachThreadInput(me, fg_thread, 0);
                }
            }
            KEY_TARGET.store(chrome as isize, Ordering::SeqCst);
            SetFocus(proxy);
            // Chromium only starts accepting posted keyboard messages after the
            // host widget has received focus. The proxy owns the real OS focus;
            // this tells the WebView2 host that its own widget is now focused.
            let _ = PostMessageW(chrome, WM_SETFOCUS_MSG, 0, 0);
            let foreground = GetForegroundWindow();
            let focus = GetFocus();
            let ok = foreground == proxy && focus == proxy;
            if ok {
                clear_warning(1);
            } else {
                set_warning(1);
            }
            super::FOCUSED.store(ok, Ordering::SeqCst);
            format!(
                "focus before=0x{:X} foreground=0x{:X} proxy=0x{:X} focus=0x{:X} backend=0x{:X} ok={ok}",
                before as isize,
                foreground as isize,
                proxy as isize,
                focus as isize,
                chrome as isize
            )
        }
    }

    pub fn hide_focus_proxy() {
        super::FOCUSED.store(false, Ordering::SeqCst);
        KEY_TARGET.store(0, Ordering::SeqCst);
        let proxy = PROXY.load(Ordering::SeqCst) as HWND;
        if proxy.is_null() {
            return;
        }
        unsafe {
            ShowWindow(proxy, SW_HIDE);
        }
    }

    #[cfg(debug_assertions)]
    pub fn key_stats() -> String {
        format!(
            "setfocus={} keydown={} keyup={} char={} forwarded={} last_msg=0x{:X} last_vk=0x{:X} target=0x{:X}",
            PROXY_SETFOCUS_COUNT.load(Ordering::Relaxed),
            PROXY_KEYDOWN_COUNT.load(Ordering::Relaxed),
            PROXY_KEYUP_COUNT.load(Ordering::Relaxed),
            PROXY_CHAR_COUNT.load(Ordering::Relaxed),
            PROXY_FORWARD_COUNT.load(Ordering::Relaxed),
            PROXY_LAST_MSG.load(Ordering::Relaxed),
            PROXY_LAST_VK.load(Ordering::Relaxed),
            KEY_TARGET.load(Ordering::SeqCst) as usize,
        )
    }

    #[cfg(debug_assertions)]
    pub fn input_stats() -> String {
        let pt = HOOK_LAST_PT.load(Ordering::Relaxed);
        let class = HOOK_LAST_CLASS
            .lock()
            .ok()
            .and_then(|slot| slot.clone())
            .unwrap_or_default();
        format!(
            "hook={} down={} canvas={} shell={} other={} wheel={} wheel_canvas={} activations={} last_pt={},{} last_class={class}",
            HOOK_INSTALLED.load(Ordering::Relaxed),
            HOOK_DOWN_SEEN.load(Ordering::Relaxed),
            HOOK_DOWN_CANVAS.load(Ordering::Relaxed),
            HOOK_DOWN_SHELL.load(Ordering::Relaxed),
            HOOK_DOWN_OTHER.load(Ordering::Relaxed),
            HOOK_WHEEL_SEEN.load(Ordering::Relaxed),
            HOOK_WHEEL_CANVAS.load(Ordering::Relaxed),
            HOOK_ACTIVATIONS.load(Ordering::Relaxed),
            (pt >> 16) as i16,
            (pt & 0xffff) as i16,
        )
    }

    #[cfg(debug_assertions)]
    pub fn icon_regions() -> String {
        let icons = match ICONS.read() {
            Ok(icons) => icons,
            Err(_) => return "icon regions unavailable".into(),
        };
        let mut text = format!(
            "available={} count={} mode={}",
            icons.available,
            icons.regions.len(),
            ICON_MODE.load(Ordering::Relaxed)
        );
        for rect in icons.regions.iter().take(60) {
            text.push_str(&format!(
                " [{}..{},{}..{}]",
                rect.left, rect.right, rect.top, rect.bottom
            ));
        }
        text
    }

    fn activate_webview() -> bool {
        if !ATTACHED.load(Ordering::SeqCst) || !INTERACTIVE.load(Ordering::SeqCst) {
            return false;
        }
        let Some(app) = super::APP_HANDLE.get() else {
            return false;
        };
        match app.run_on_main_thread(|| {
            super::imp::focus_surface();
        }) {
            Ok(()) => true,
            Err(_) => {
                set_warning(1);
                false
            }
        }
    }

    unsafe fn post_to_webview(chrome: HWND, message: u32, wparam: WPARAM, lparam: isize) {
        let _ = PostMessageW(chrome, message, wparam, lparam);
    }

    unsafe fn forward_pointer(chrome: HWND, message: u32, wparam: WPARAM, pt: POINT) -> bool {
        let mut client = pt;
        if ScreenToClient(chrome, &mut client) == 0 {
            return false;
        }
        let lparam = (((client.y as u32) & 0xffff) << 16) | ((client.x as u32) & 0xffff);
        post_to_webview(chrome, message, wparam, lparam as isize);
        true
    }

    unsafe fn modifiers() -> WPARAM {
        let mut value = 0usize;
        if GetAsyncKeyState(0x10) as u16 & 0x8000 != 0 {
            value |= 0x0004; // MK_SHIFT
        }
        if GetAsyncKeyState(0x11) as u16 & 0x8000 != 0 {
            value |= 0x0008; // MK_CONTROL
        }
        value
    }

    unsafe fn buttons_released() -> bool {
        GetAsyncKeyState(VK_LBUTTON_CODE) as u16 & 0x8000 == 0
            && GetAsyncKeyState(VK_RBUTTON_CODE) as u16 & 0x8000 == 0
            && GetAsyncKeyState(VK_MBUTTON_CODE) as u16 & 0x8000 == 0
    }

    fn call_next(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        unsafe { CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam) }
    }

    fn handle_event(state: &mut InputState, code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code != HC_ACTION as i32 {
            return call_next(code, wparam, lparam);
        }
        if !ATTACHED.load(Ordering::Relaxed)
            || !INTERACTIVE.load(Ordering::Relaxed)
            || !HOOK_INSTALLED.load(Ordering::Relaxed)
        {
            return call_next(code, wparam, lparam);
        }
        unsafe {
            let main = MAIN.load(Ordering::Relaxed) as HWND;
            let chrome = CHROME.load(Ordering::Relaxed) as HWND;
            if main.is_null()
                || chrome.is_null()
                || IsWindow(main) == 0
                || IsWindowVisible(main) == 0
            {
                return call_next(code, wparam, lparam);
            }
            let info = &*(lparam as *const MSLLHOOKSTRUCT);
            let message = wparam as u32;
            let pt = info.pt;

            match message {
                WM_MOUSEMOVE => {
                    // A lost button-up must not leave a phantom drag, but this
                    // check must never run before a button-up event itself: the
                    // button can already read as released inside the hook.
                    if state.drag != Drag::None && buttons_released() {
                        state.drag = Drag::None;
                        return call_next(code, wparam, lparam);
                    }
                    match state.drag {
                        Drag::CanvasLeft | Drag::CanvasRight | Drag::CanvasMiddle => {
                            let button = match state.drag {
                                Drag::CanvasLeft => 0x0001,
                                Drag::CanvasRight => 0x0002,
                                _ => 0x0010,
                            };
                            let _ = forward_pointer(chrome, WM_MOUSEMOVE, button | modifiers(), pt);
                            1
                        }
                        _ => {
                            if state.drag == Drag::None
                                && GetForegroundWindow() == chrome
                                && in_surface(pt)
                                && classify(pt) == Drag::CanvasLeft
                            {
                                let _ = forward_pointer(chrome, WM_MOUSEMOVE, modifiers(), pt);
                            }
                            call_next(code, wparam, lparam)
                        }
                    }
                }
                WM_LBUTTONDOWN => {
                    HOOK_DOWN_SEEN.fetch_add(1, Ordering::Relaxed);
                    HOOK_LAST_PT.store(
                        (((pt.x as u32) & 0xffff) << 16) | ((pt.y as u32) & 0xffff),
                        Ordering::Relaxed,
                    );
                    if let Ok(mut slot) = HOOK_LAST_CLASS.lock() {
                        *slot = Some(class_name(WindowFromPoint(pt)));
                    }
                    let hit = classify(pt);
                    match hit {
                        Drag::CanvasLeft => {
                            HOOK_DOWN_CANVAS.fetch_add(1, Ordering::Relaxed);
                        }
                        Drag::Shell => {
                            HOOK_DOWN_SHELL.fetch_add(1, Ordering::Relaxed);
                        }
                        _ => {
                            HOOK_DOWN_OTHER.fetch_add(1, Ordering::Relaxed);
                        }
                    }
                    if hit == Drag::Shell {
                        ICON_REFRESH.store(true, Ordering::Relaxed);
                        state.drag = Drag::Shell;
                        state.last_canvas_click = None;
                        return call_next(code, wparam, lparam);
                    }
                    if hit != Drag::CanvasLeft {
                        state.drag = Drag::Other;
                        return call_next(code, wparam, lparam);
                    }
                    if activate_webview() {
                        HOOK_ACTIVATIONS.fetch_add(1, Ordering::Relaxed);
                    }
                    let now = std::time::Instant::now();
                    let double = state.last_canvas_click.is_some_and(|(at, x, y)| {
                        now.duration_since(at) < Duration::from_millis(500)
                            && (pt.x - x).abs() <= 4
                            && (pt.y - y).abs() <= 4
                    });
                    state.last_canvas_click = Some((now, pt.x, pt.y));
                    let _ = forward_pointer(chrome, WM_MOUSEMOVE, modifiers(), pt);
                    let _ = forward_pointer(
                        chrome,
                        if double {
                            WM_LBUTTONDBLCLK
                        } else {
                            WM_LBUTTONDOWN
                        },
                        0x0001 | modifiers(),
                        pt,
                    );
                    state.drag = Drag::CanvasLeft;
                    1
                }
                WM_RBUTTONDOWN => {
                    if alt_down() {
                        state.drag = Drag::Other;
                        return call_next(code, wparam, lparam);
                    }
                    let hit = classify(pt);
                    if hit != Drag::CanvasLeft {
                        state.drag = Drag::Other;
                        return call_next(code, wparam, lparam);
                    }
                    let _ = activate_webview();
                    let _ = forward_pointer(chrome, WM_MOUSEMOVE, modifiers(), pt);
                    let _ = forward_pointer(chrome, WM_RBUTTONDOWN, 0x0002 | modifiers(), pt);
                    state.drag = Drag::CanvasRight;
                    1
                }
                WM_MBUTTONDOWN => {
                    let hit = classify(pt);
                    if hit != Drag::CanvasLeft {
                        state.drag = Drag::Other;
                        return call_next(code, wparam, lparam);
                    }
                    let _ = activate_webview();
                    let _ = forward_pointer(chrome, WM_MOUSEMOVE, modifiers(), pt);
                    let _ = forward_pointer(chrome, WM_MBUTTONDOWN, 0x0010 | modifiers(), pt);
                    state.drag = Drag::CanvasMiddle;
                    1
                }
                WM_LBUTTONUP => {
                    if state.drag == Drag::CanvasLeft {
                        let _ = forward_pointer(chrome, WM_LBUTTONUP, modifiers(), pt);
                        state.drag = Drag::None;
                        return 1;
                    }
                    if state.drag == Drag::Shell || state.drag == Drag::Other {
                        if state.drag == Drag::Shell {
                            ICON_REFRESH.store(true, Ordering::Relaxed);
                        }
                        state.drag = Drag::None;
                    }
                    call_next(code, wparam, lparam)
                }
                WM_RBUTTONUP => {
                    if state.drag == Drag::CanvasRight {
                        let _ = forward_pointer(chrome, WM_RBUTTONUP, modifiers(), pt);
                        state.drag = Drag::None;
                        return 1;
                    }
                    if state.drag == Drag::Shell || state.drag == Drag::Other {
                        if state.drag == Drag::Shell {
                            ICON_REFRESH.store(true, Ordering::Relaxed);
                        }
                        state.drag = Drag::None;
                    }
                    call_next(code, wparam, lparam)
                }
                WM_MBUTTONUP => {
                    if state.drag == Drag::CanvasMiddle {
                        let _ = forward_pointer(chrome, WM_MBUTTONUP, modifiers(), pt);
                        state.drag = Drag::None;
                        return 1;
                    }
                    if state.drag == Drag::Shell || state.drag == Drag::Other {
                        if state.drag == Drag::Shell {
                            ICON_REFRESH.store(true, Ordering::Relaxed);
                        }
                        state.drag = Drag::None;
                    }
                    call_next(code, wparam, lparam)
                }
                WM_MOUSEWHEEL => {
                    HOOK_WHEEL_SEEN.fetch_add(1, Ordering::Relaxed);
                    if classify(pt) == Drag::CanvasLeft {
                        HOOK_WHEEL_CANVAS.fetch_add(1, Ordering::Relaxed);
                        // Chromium drops window messages for wheel input when
                        // WindowFromPoint resolves to another process (the
                        // desktop list view sits above the canvas). Bridge the
                        // wheel through the page instead; see forwardWheel().
                        let delta = ((info.mouseData >> 16) & 0xffff) as u16 as i16 as i32;
                        let mut client = pt;
                        if ScreenToClient(chrome, &mut client) != 0 {
                            if let Some(app) = super::APP_HANDLE.get() {
                                let _ = app.emit(
                                    super::EVENT_WHEEL,
                                    serde_json::json!({
                                        "x": client.x,
                                        "y": client.y,
                                        "deltaX": 0,
                                        "deltaY": delta,
                                        "ctrl": GetAsyncKeyState(0x11) as u16 & 0x8000 != 0,
                                        "shift": GetAsyncKeyState(0x10) as u16 & 0x8000 != 0,
                                        "alt": GetAsyncKeyState(0x12) as u16 & 0x8000 != 0,
                                    }),
                                );
                            }
                        }
                    }
                    call_next(code, wparam, lparam)
                }
                _ => call_next(code, wparam, lparam),
            }
        }
    }

    unsafe extern "system" fn mouse_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code < 0 {
            return call_next(code, wparam, lparam);
        }
        // A low-level hook can be re-entered while calling the next hook. A
        // panic must never cross this FFI boundary, so pass the event through
        // instead of borrowing a second time.
        let result = INPUT.try_with(|slot| match slot.try_borrow_mut() {
            Ok(mut state) => Some(handle_event(&mut state, code, wparam, lparam)),
            Err(_) => None,
        });
        match result {
            Ok(Some(value)) => value,
            _ => call_next(code, wparam, lparam),
        }
    }

    pub fn watchdog_step() -> Result<Option<String>, String> {
        if !ATTACHED.load(Ordering::SeqCst) {
            return Ok(None);
        }
        unsafe {
            let main = MAIN.load(Ordering::SeqCst) as HWND;
            let worker = WORKER.load(Ordering::SeqCst) as HWND;
            if main.is_null() || IsWindow(main) == 0 {
                ATTACHED.store(false, Ordering::SeqCst);
                INTERACTIVE.store(false, Ordering::SeqCst);
                WINDOW_LOST.store(true, Ordering::SeqCst);
                RECOVERY_CANCELLED.store(false, Ordering::SeqCst);
                stop_hook();
                forget_surface();
                return Ok(Some(
                    "The desktop canvas window was lost. Recreating it behind the desktop icons."
                        .into(),
                ));
            }
            if worker.is_null() || IsWindow(worker) == 0 {
                INTERACTIVE.store(false, Ordering::SeqCst);
                restore(false);
                let mut last_error = String::new();
                for attempt in 1..=4u64 {
                    std::thread::sleep(Duration::from_millis(600 * attempt));
                    match find_shell() {
                        Ok(_shell) => match attach(main as isize) {
                            Ok(_) => {
                                return Ok(Some(
                                    "Explorer restarted; the desktop canvas reconnected.".into(),
                                ))
                            }
                            Err(error) => last_error = error,
                        },
                        Err(error) => last_error = error,
                    }
                }
                ShowWindow(main, SW_SHOW);
                SetForegroundWindow(main);
                return Ok(Some(format!(
                    "Explorer restarted and the desktop canvas could not reconnect ({}). The normal window is shown.",
                    last_error
                )));
            }
            if GetParent(main) != worker {
                SetParent(main, worker);
            }
            if let Some((work, _dpi)) = monitor_work_area(main) {
                let left = SURFACE_LEFT.load(Ordering::SeqCst);
                let top = SURFACE_TOP.load(Ordering::SeqCst);
                let right = SURFACE_RIGHT.load(Ordering::SeqCst);
                let bottom = SURFACE_BOTTOM.load(Ordering::SeqCst);
                if work.left != left
                    || work.top != top
                    || work.right != right
                    || work.bottom != bottom
                {
                    SURFACE_LEFT.store(work.left, Ordering::SeqCst);
                    SURFACE_TOP.store(work.top, Ordering::SeqCst);
                    SURFACE_RIGHT.store(work.right, Ordering::SeqCst);
                    SURFACE_BOTTOM.store(work.bottom, Ordering::SeqCst);
                    SetWindowPos(
                        main,
                        std::ptr::null_mut(),
                        work.left,
                        work.top,
                        work.right - work.left,
                        work.bottom - work.top,
                        SWP_NOACTIVATE | SWP_NOZORDER | SWP_FRAMECHANGED,
                    );
                    return Ok(Some(
                        "The desktop canvas moved to the new monitor work area.".into(),
                    ));
                }
            }
        }
        Ok(None)
    }
}
