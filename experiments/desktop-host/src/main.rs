// Phase 0 proof of concept for hosting a visible, interactive surface on the
// Windows desktop. This is deliberately isolated from the product crate.
#![allow(clippy::missing_safety_doc)]

use std::env;
use std::fs;
use std::io::Write;
use std::mem::{size_of, zeroed};
use std::path::PathBuf;
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicIsize, AtomicU32, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use windows::core::Interface;
use windows::Win32::Foundation::{HMODULE, HWND as WHWND};
use windows::Win32::Graphics::Direct2D::Common::{
    D2D1_ALPHA_MODE_IGNORE, D2D1_PIXEL_FORMAT, D2D_SIZE_U,
};
use windows::Win32::Graphics::Direct2D::{
    D2D1CreateDevice, D2D1_BITMAP_OPTIONS_CANNOT_DRAW, D2D1_BITMAP_OPTIONS_NONE,
    D2D1_BITMAP_OPTIONS_TARGET, D2D1_BITMAP_PROPERTIES1, D2D1_DEVICE_CONTEXT_OPTIONS_NONE,
    D2D1_INTERPOLATION_MODE_NEAREST_NEIGHBOR, ID2D1Bitmap, ID2D1Bitmap1, ID2D1DeviceContext,
    ID2D1Image,
};
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_HARDWARE;
use windows::Win32::Graphics::Direct3D11::{
    D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, D3D11_CREATE_DEVICE_BGRA_SUPPORT,
    D3D11_SDK_VERSION,
};
use windows::Win32::Graphics::Dxgi::Common::{
    DXGI_ALPHA_MODE_IGNORE, DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC,
};
use windows::Win32::Graphics::Dxgi::{
    IDXGIDevice, IDXGIFactory2, IDXGISurface, IDXGISwapChain1, DXGI_PRESENT,
    DXGI_SWAP_CHAIN_DESC1, DXGI_SWAP_EFFECT_DISCARD, DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL,
    DXGI_SCALING_STRETCH, DXGI_USAGE_RENDER_TARGET_OUTPUT,
};
use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, COLORREF, HANDLE, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM,
};
use windows_sys::Win32::Graphics::Gdi::{
    BeginPaint, ClientToScreen, CreateCompatibleDC, CreateDIBSection, CreateFontW, CreatePen,
    CreateSolidBrush,
    DeleteDC, DeleteObject, DrawTextW, EndPaint, FillRect, GetDC, GetPixel, LineTo, MoveToEx,
    ReleaseDC, SelectObject, SetBkMode, SetTextColor, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
    DIB_RGB_COLORS, DT_LEFT, DT_SINGLELINE, DT_VCENTER, HDC, HGDIOBJ, PAINTSTRUCT,
};
use windows_sys::Win32::System::Diagnostics::Debug::{ReadProcessMemory, WriteProcessMemory};
use windows_sys::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress, LoadLibraryW};
use windows_sys::Win32::System::Memory::{
    VirtualAllocEx, VirtualFreeEx, MEM_COMMIT, MEM_RELEASE, MEM_RESERVE, PAGE_READWRITE,
};
use windows_sys::Win32::System::Threading::{
    AttachThreadInput, GetCurrentThreadId, OpenProcess, PROCESS_QUERY_INFORMATION,
    PROCESS_VM_OPERATION, PROCESS_VM_READ, PROCESS_VM_WRITE,
};
use windows_sys::Win32::UI::HiDpi::{
    SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, GetFocus, SendInput, SetFocus, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE,
    KEYBDINPUT, KEYEVENTF_KEYUP, MOUSEINPUT, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_LEFTDOWN,
    MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP,
    MOUSEEVENTF_VIRTUALDESK, VK_MENU,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    AppendMenuW, CallNextHookEx, CreatePopupMenu, CreateWindowExW, DefWindowProcW, DestroyMenu,
    DestroyWindow, DispatchMessageW, EnumChildWindows, EnumWindows, GetAncestor, GetClassNameW,
    GetClientRect, GetCursorPos, GetForegroundWindow, GetGUIThreadInfo, GetMessageW, GetParent,
    GetSystemMetrics,
    GetWindow, GetWindowLongPtrW, GetWindowRect, GetWindowThreadProcessId, IsWindow,
    IsWindowVisible, LoadCursorW, PostMessageW, PostQuitMessage, RegisterClassW, SendMessageW,
    SendMessageTimeoutW, SetCursorPos, SetForegroundWindow, SetLayeredWindowAttributes, SetParent,
    SetTimer, SetWindowLongPtrW, SetWindowPos, SetWindowsHookExW, TrackPopupMenuEx,
    TranslateMessage, UnhookWindowsHookEx, WindowFromPoint, CS_HREDRAW,
    CS_VREDRAW, GUITHREADINFO, GWL_EXSTYLE,
    GWL_STYLE, GW_HWNDPREV, HHOOK, HWND_TOP, IDC_ARROW, LWA_ALPHA, MF_SEPARATOR, MF_STRING, MSG,
    MSLLHOOKSTRUCT, SMTO_NORMAL, SWP_NOACTIVATE, SWP_NOOWNERZORDER, SWP_SHOWWINDOW,
    TPM_LEFTALIGN, TPM_RETURNCMD, TPM_RIGHTBUTTON, TPM_TOPALIGN, WH_MOUSE_LL, WM_APP,
    WM_CHAR, WM_CLOSE, WM_DESTROY, WM_ERASEBKGND, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEMOVE,
    WM_PAINT, WM_RBUTTONDOWN, WM_RBUTTONUP, WM_TIMER, WNDCLASSW, WS_CHILD, WS_CLIPCHILDREN,
    WS_CLIPSIBLINGS, WS_EX_LAYERED, WS_EX_TOOLWINDOW, WS_POPUP, WS_VISIBLE,
};

const HOST_CLASS: &str = "VanvasDesktopHostPoc";
const PROXY_CLASS: &str = "VanvasDesktopHostPocFocus";

const APP_CLICK: u32 = WM_APP + 1;
const APP_DRAG: u32 = WM_APP + 2;
const APP_DRAG_END: u32 = WM_APP + 3;
const APP_CONTEXT: u32 = WM_APP + 4;
const APP_KEY: u32 = WM_APP + 5;

const WS_EX_NOREDIRECTIONBITMAP: u32 = 0x0020_0000;
const WM_SPAWN_WORKERW: u32 = 0x052C;
const LVM_GETITEMCOUNT: u32 = 0x1004;
const LVM_GETITEMRECT: u32 = 0x100E;
const VK_ESCAPE: u16 = 0x1B;
const VK_K: u16 = 0x4B;
const SM_CXSCREEN: i32 = 0;
const SM_CYSCREEN: i32 = 1;
const GA_ROOT: u32 = 2;

const BG: (u8, u8, u8) = (0x10, 0x15, 0x22);
const GRID: (u8, u8, u8) = (0x19, 0x23, 0x38);
const PANEL: (u8, u8, u8) = (0x1B, 0x24, 0x38);
const ACCENT: (u8, u8, u8) = (0x8B, 0xA7, 0xF8);
const TEXT: (u8, u8, u8) = (0xE5, 0xE7, 0xEB);
const MUTED: (u8, u8, u8) = (0x8A, 0x93, 0xA6);
const NOTE_W: i32 = 320;
const NOTE_H: i32 = 160;

static HOST: AtomicIsize = AtomicIsize::new(0);
static PROXY: AtomicIsize = AtomicIsize::new(0);
static DESKTOP_ROOT: AtomicIsize = AtomicIsize::new(0);
static DEFVIEW: AtomicIsize = AtomicIsize::new(0);
static ICON_LIST: AtomicIsize = AtomicIsize::new(0);

static ACTIVE: AtomicBool = AtomicBool::new(false);
static ZORDER_OK: AtomicBool = AtomicBool::new(false);
static READY: AtomicBool = AtomicBool::new(false);
static PAINTED: AtomicBool = AtomicBool::new(false);
static ICONS_VISIBLE: AtomicBool = AtomicBool::new(false);
static DRAG_ACTIVE: AtomicBool = AtomicBool::new(false);
static RIGHT_DOWN_SUPPRESSED: AtomicBool = AtomicBool::new(false);

static CLICK_COUNT: AtomicI32 = AtomicI32::new(0);
static DRAG_END_COUNT: AtomicI32 = AtomicI32::new(0);
static KEY_COUNT: AtomicI32 = AtomicI32::new(0);
static LAST_KEY: AtomicU32 = AtomicU32::new(0);
static MENU_COUNT: AtomicI32 = AtomicI32::new(0);
static MENU_OPEN: AtomicBool = AtomicBool::new(false);
static FOCUS_OK: AtomicBool = AtomicBool::new(false);
static ICON_GEOMETRY_OK: AtomicBool = AtomicBool::new(false);
static ICON_PASS_COUNT: AtomicI32 = AtomicI32::new(0);
static SAFE_PASS_COUNT: AtomicI32 = AtomicI32::new(0);
static ICON_RECTS: Mutex<Vec<RECT>> = Mutex::new(Vec::new());

static NOTE_X: AtomicI32 = AtomicI32::new(360);
static NOTE_Y: AtomicI32 = AtomicI32::new(300);
static HOST_LEFT: AtomicI32 = AtomicI32::new(0);
static HOST_TOP: AtomicI32 = AtomicI32::new(0);
static LAST_CLICK_X: AtomicI32 = AtomicI32::new(-1);
static LAST_CLICK_Y: AtomicI32 = AtomicI32::new(-1);
static NOTE_DRAG_ANCHOR_X: AtomicI32 = AtomicI32::new(0);
static NOTE_DRAG_ANCHOR_Y: AtomicI32 = AtomicI32::new(0);
static NOTE_DRAG_ORIGIN_X: AtomicI32 = AtomicI32::new(0);
static NOTE_DRAG_ORIGIN_Y: AtomicI32 = AtomicI32::new(0);
static NOTE_DRAG_MODE: AtomicBool = AtomicBool::new(false);

static FINAL_RESULT: AtomicI32 = AtomicI32::new(0);
static WATCHDOG_FIRED: AtomicBool = AtomicBool::new(false);

static STROKE: Mutex<Vec<(i32, i32)>> = Mutex::new(Vec::new());
static EVENTS: Mutex<Vec<String>> = Mutex::new(Vec::new());
static CHECKS: Mutex<Vec<Check>> = Mutex::new(Vec::new());

struct Check {
    status: &'static str,
    name: &'static str,
    detail: String,
}

// A covered child of Progman never receives WM_PAINT, so the POC paints into
// an offscreen top-down DIB and composites it with UpdateLayeredWindow. The
// alpha channel is irrelevant because ULW_OPAQUE ignores it, which avoids the
// classic GDI alpha-zero problem.
struct RenderTarget {
    mem_dc: isize,
    dib: isize,
    old_bitmap: isize,
    bits: isize,
    width: i32,
    height: i32,
    pitch: u32,
    _d3d_device: ID3D11Device,
    _d3d_context: ID3D11DeviceContext,
    swap_chain: IDXGISwapChain1,
    d2d_context: ID2D1DeviceContext,
    target_bitmap: ID2D1Bitmap1,
    source_bitmap: ID2D1Bitmap,
}

static RENDER: Mutex<Option<RenderTarget>> = Mutex::new(None);

#[derive(Clone)]
struct WinInfo {
    hwnd: isize,
    class: String,
    title: String,
    pid: u32,
    visible: bool,
    rect: RECT,
}

struct Desktop {
    root: HWND,
    defview: HWND,
    workerw: Option<HWND>,
    workerw_spawned: bool,
    listview: Option<HWND>,
    root_rect: RECT,
    defview_rect: RECT,
    raised: bool,
    classic: bool,
    shell_pid: u32,
    icon_count: i32,
    icons_visible: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Mode {
    Human,
    SelfTest,
    Probe,
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}

fn epoch_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}

fn rgb((r, g, b): (u8, u8, u8)) -> COLORREF {
    r as u32 | ((g as u32) << 8) | ((b as u32) << 16)
}

fn color_tuple(c: COLORREF) -> (u8, u8, u8) {
    ((c & 0xFF) as u8, ((c >> 8) & 0xFF) as u8, ((c >> 16) & 0xFF) as u8)
}

fn log_event(kind: &str, detail: &str) {
    let line = format!("[{}] event={} {}", epoch_ms(), kind, detail);
    println!("{line}");
    let _ = std::io::stdout().flush();
    if let Ok(mut events) = EVENTS.lock() {
        events.push(line);
    }
}

fn record(status: &'static str, name: &'static str, detail: String) {
    log_event(
        &format!("check_{}", status.to_ascii_lowercase()),
        &format!("{}: {}", name, detail),
    );
    if let Ok(mut checks) = CHECKS.lock() {
        checks.push(Check {
            status,
            name,
            detail,
        });
    }
}

fn check(name: &'static str, ok: bool, detail: impl Into<String>) -> bool {
    record(
        if ok { "PASS" } else { "FAIL" },
        name,
        detail.into(),
    );
    ok
}

fn skip(name: &'static str, detail: impl Into<String>) {
    record("SKIP", name, detail.into());
}

fn hwnd_from(atom: &AtomicIsize) -> HWND {
    atom.load(Ordering::Relaxed) as HWND
}

fn is_null(hwnd: HWND) -> bool {
    hwnd.is_null()
}

unsafe fn class_of(hwnd: HWND) -> String {
    if is_null(hwnd) {
        return String::new();
    }
    let mut buf = [0u16; 256];
    let len = GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
    if len <= 0 {
        return String::new();
    }
    String::from_utf16_lossy(&buf[..len as usize])
}

unsafe fn title_of(hwnd: HWND) -> String {
    use windows_sys::Win32::UI::WindowsAndMessaging::GetWindowTextW;
    if is_null(hwnd) {
        return String::new();
    }
    let mut buf = [0u16; 256];
    let len = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
    if len <= 0 {
        return String::new();
    }
    String::from_utf16_lossy(&buf[..len as usize])
}

unsafe fn pid_of(hwnd: HWND) -> u32 {
    let mut pid = 0u32;
    GetWindowThreadProcessId(hwnd, &mut pid);
    pid
}

unsafe fn rect_of(hwnd: HWND) -> RECT {
    let mut rect: RECT = zeroed();
    GetWindowRect(hwnd, &mut rect);
    rect
}

unsafe fn is_descendant_of(hwnd: HWND, ancestor: HWND) -> bool {
    let mut current = hwnd;
    for _ in 0..64 {
        if current == ancestor {
            return true;
        }
        let parent = GetParent(current);
        if is_null(parent) {
            return false;
        }
        current = parent;
    }
    false
}

unsafe extern "system" fn enum_collect(hwnd: HWND, lparam: LPARAM) -> i32 {
    let collected = &mut *(lparam as *mut Vec<isize>);
    collected.push(hwnd as isize);
    1
}

unsafe fn top_level_windows() -> Vec<HWND> {
    let mut collected: Vec<isize> = Vec::new();
    EnumWindows(
        Some(enum_collect),
        &mut collected as *mut Vec<isize> as LPARAM,
    );
    collected.into_iter().map(|h| h as HWND).collect()
}

unsafe fn child_windows(parent: HWND) -> Vec<HWND> {
    let mut collected: Vec<isize> = Vec::new();
    EnumChildWindows(
        parent,
        Some(enum_collect),
        &mut collected as *mut Vec<isize> as LPARAM,
    );
    collected
        .into_iter()
        .map(|h| h as HWND)
        .filter(|h| GetParent(*h) == parent)
        .collect()
}

unsafe fn all_descendants(parent: HWND) -> Vec<HWND> {
    let mut collected: Vec<isize> = Vec::new();
    EnumChildWindows(
        parent,
        Some(enum_collect),
        &mut collected as *mut Vec<isize> as LPARAM,
    );
    collected.into_iter().map(|h| h as HWND).collect()
}

unsafe fn find_direct_child_class(parent: HWND, class: &str) -> Option<HWND> {
    child_windows(parent)
        .into_iter()
        .find(|h| class_of(*h) == class)
}

unsafe fn find_descendant_class(parent: HWND, class: &str) -> Option<HWND> {
    all_descendants(parent)
        .into_iter()
        .find(|h| class_of(*h) == class)
}

unsafe fn detect_desktop(allow_workerw_spawn: bool) -> Result<Desktop, String> {
    let tops = top_level_windows();
    let mut progman: HWND = null_mut();
    let mut classic: Option<(HWND, HWND)> = None;

    for hwnd in tops {
        let class = class_of(hwnd);
        if class == "Progman" && is_null(progman) {
            progman = hwnd;
        }
        if class == "WorkerW" {
            if let Some(defview) = find_direct_child_class(hwnd, "SHELLDLL_DefView") {
                if classic.is_none() && IsWindowVisible(defview) != 0 {
                    classic = Some((hwnd, defview));
                }
            }
        }
    }

    let (root, defview, workerw, workerw_spawned, raised, classic_layout) = if !is_null(progman) {
        let ex = GetWindowLongPtrW(progman, GWL_EXSTYLE) as u32;
        let raised = (ex & WS_EX_NOREDIRECTIONBITMAP) != 0;
        let defview = find_direct_child_class(progman, "SHELLDLL_DefView")
            .or_else(|| find_descendant_class(progman, "SHELLDLL_DefView"))
            .ok_or_else(|| "Progman was found but no SHELLDLL_DefView child exists".to_string())?;

        // Windows 11 26xxx raises the desktop: Progman has no redirection
        // bitmap and a GDI/layered child directly under it is not composited.
        // The shell hosts wallpaper content in a WorkerW child of Progman,
        // created on demand by the classic 0x052C message.
        let mut workerw = find_direct_child_class(progman, "WorkerW");
        let mut workerw_spawned = false;
        if workerw.is_none() && allow_workerw_spawn {
            let mut result: usize = 0;
            let sent = SendMessageTimeoutW(
                progman,
                WM_SPAWN_WORKERW,
                0,
                0,
                SMTO_NORMAL,
                1000,
                &mut result,
            );
            if sent != 0 {
                thread::sleep(Duration::from_millis(250));
                workerw = find_direct_child_class(progman, "WorkerW");
                workerw_spawned = workerw.is_some();
                log_event(
                    "workerw",
                    &format!(
                        "0x052C result={} spawned_workerw={}",
                        result,
                        workerw
                            .map(|h| format!("0x{:x}", h as usize))
                            .unwrap_or_else(|| "none".to_string())
                    ),
                );
            } else {
                log_event(
                    "workerw",
                    "0x052C timed out after 1000ms; continuing without a WorkerW host",
                );
            }
        }
        (progman, defview, workerw, workerw_spawned, raised, false)
    } else if let Some((workerw_root, defview)) = classic {
        // Classic layout: the top-level WorkerW holds DefView; keep the host
        // as a sibling below DefView.
        (workerw_root, defview, None, false, false, true)
    } else {
        return Err(
            "No Progman or WorkerW desktop host with a SHELLDLL_DefView child was found"
                .to_string(),
        );
    };

    let listview = find_descendant_class(defview, "SysListView32");
    let icon_count = match listview {
        Some(list) => SendMessageW(list, LVM_GETITEMCOUNT, 0, 0) as i32,
        None => 0,
    };
    let icons_visible = listview
        .map(|list| IsWindowVisible(list) != 0)
        .unwrap_or(false)
        && icon_count > 0;

    let mut shell_pid = 0u32;
    GetWindowThreadProcessId(defview, &mut shell_pid);

    Ok(Desktop {
        root,
        defview,
        workerw,
        workerw_spawned,
        listview,
        root_rect: rect_of(root),
        defview_rect: rect_of(defview),
        raised,
        classic: classic_layout,
        shell_pid,
        icon_count,
        icons_visible,
    })
}

unsafe fn log_hierarchy(desktop: &Desktop) {
    let root_ex = GetWindowLongPtrW(desktop.root, GWL_EXSTYLE) as u32;
    let root_style = GetWindowLongPtrW(desktop.root, GWL_STYLE) as u32;
    let def_ex = GetWindowLongPtrW(desktop.defview, GWL_EXSTYLE) as u32;
    log_event(
        "hierarchy",
        &format!(
            "root=0x{:x} class={} style=0x{:08x} ex=0x{:08x} rect=({},{})-({},{}) pid={}",
            desktop.root as usize,
            class_of(desktop.root),
            root_style,
            root_ex,
            desktop.root_rect.left,
            desktop.root_rect.top,
            desktop.root_rect.right,
            desktop.root_rect.bottom,
            pid_of(desktop.root)
        ),
    );
    log_event(
        "hierarchy",
        &format!(
            "defview=0x{:x} class={} ex=0x{:08x} rect=({},{})-({},{}) pid={}",
            desktop.defview as usize,
            class_of(desktop.defview),
            def_ex,
            desktop.defview_rect.left,
            desktop.defview_rect.top,
            desktop.defview_rect.right,
            desktop.defview_rect.bottom,
            pid_of(desktop.defview)
        ),
    );
    if let Some(worker) = desktop.workerw {
        let worker_style = GetWindowLongPtrW(worker, GWL_STYLE) as u32;
        let worker_ex = GetWindowLongPtrW(worker, GWL_EXSTYLE) as u32;
        let worker_rect = rect_of(worker);
        let above = GetWindow(worker, GW_HWNDPREV);
        log_event(
            "hierarchy",
            &format!(
                "workerw=0x{:x} class={} style=0x{:08x} ex=0x{:08x} rect=({},{})-({},{}) pid={} spawned={} above=0x{:x} defview=0x{:x}",
                worker as usize,
                class_of(worker),
                worker_style,
                worker_ex,
                worker_rect.left,
                worker_rect.top,
                worker_rect.right,
                worker_rect.bottom,
                pid_of(worker),
                desktop.workerw_spawned,
                above as usize,
                desktop.defview as usize
            ),
        );
        for child in child_windows(worker) {
            log_event(
                "workerw_child",
                &format!(
                    "0x{:x} class={} vis={} ex=0x{:08x}",
                    child as usize,
                    class_of(child),
                    IsWindowVisible(child),
                    GetWindowLongPtrW(child, GWL_EXSTYLE) as u32
                ),
            );
        }
    }
    log_event(
        "strategy",
        &format!(
            "raised_desktop={} classic_workerw_fallback={} layered_defview={} noreredirection_progman={} workerw_host={} workerw_spawned={}",
            desktop.raised && !desktop.classic,
            desktop.classic,
            (def_ex & WS_EX_LAYERED) != 0,
            (root_ex & WS_EX_NOREDIRECTIONBITMAP) != 0,
            desktop.workerw.is_some(),
            desktop.workerw_spawned
        ),
    );
    for child in child_windows(desktop.root) {
        log_event(
            "root_child",
            &format!(
                "0x{:x} class={} vis={} ex=0x{:08x}",
                child as usize,
                class_of(child),
                IsWindowVisible(child),
                GetWindowLongPtrW(child, GWL_EXSTYLE) as u32
            ),
        );
    }
    for child in all_descendants(desktop.defview) {
        let class = class_of(child);
        log_event(
            "defview_descendant",
            &format!(
                "0x{:x} class={} vis={} parent=0x{:x}",
                child as usize,
                class,
                IsWindowVisible(child),
                GetParent(child) as usize
            ),
        );
    }
    log_event(
        "icons",
        &format!(
            "listview={} item_count={} visible={}",
            desktop
                .listview
                .map(|h| format!("0x{:x}", h as usize))
                .unwrap_or_else(|| "none".to_string()),
            desktop.icon_count,
            desktop.icons_visible
        ),
    );
    log_event(
        "display",
        &format!(
            "screen={}x{} dpi_aware=per_monitor_v2",
            GetSystemMetrics(SM_CXSCREEN),
            GetSystemMetrics(SM_CYSCREEN)
        ),
    );
}

unsafe fn os_description() -> String {
    #[repr(C)]
    struct OsVersionInfoW {
        size: u32,
        major: u32,
        minor: u32,
        build: u32,
        platform: u32,
        csd: [u16; 128],
    }
    let ntdll = LoadLibraryW(wide("ntdll.dll").as_ptr());
    if ntdll.is_null() {
        return "unknown".to_string();
    }
    let proc = GetProcAddress(ntdll, b"RtlGetVersion\0".as_ptr());
    if proc.is_none() {
        return "unknown".to_string();
    }
    let rtl_get_version: unsafe extern "system" fn(*mut OsVersionInfoW) -> i32 =
        std::mem::transmute(proc.unwrap());
    let mut info = OsVersionInfoW {
        size: size_of::<OsVersionInfoW>() as u32,
        major: 0,
        minor: 0,
        build: 0,
        platform: 0,
        csd: [0; 128],
    };
    if rtl_get_version(&mut info) == 0 {
        format!("{}.{} build {}", info.major, info.minor, info.build)
    } else {
        "unknown".to_string()
    }
}

unsafe fn pack_xy(x: i32, y: i32) -> LPARAM {
    ((x as u32 as u64) | ((y as u32 as u64) << 32)) as i64 as LPARAM
}

unsafe fn unpack_xy(lparam: LPARAM) -> (i32, i32) {
    let bits = lparam as u64;
    (
        (bits & 0xFFFF_FFFF) as u32 as i32,
        ((bits >> 32) & 0xFFFF_FFFF) as u32 as i32,
    )
}

unsafe fn paint_scene(hdc: HDC, width: i32, height: i32) {
    if width <= 0 || height <= 0 {
        return;
    }
    let client = RECT {
        left: 0,
        top: 0,
        right: width,
        bottom: height,
    };

    let bg = CreateSolidBrush(rgb(BG));
    FillRect(hdc, &client, bg);
    DeleteObject(bg as HGDIOBJ);

    let grid_brush = CreateSolidBrush(rgb(GRID));
    let mut x = 0;
    while x < client.right {
        let line = RECT {
            left: x,
            top: 0,
            right: x + 1,
            bottom: client.bottom,
        };
        FillRect(hdc, &line, grid_brush);
        x += 64;
    }
    let mut y = 0;
    while y < client.bottom {
        let line = RECT {
            left: 0,
            top: y,
            right: client.right,
            bottom: y + 1,
        };
        FillRect(hdc, &line, grid_brush);
        y += 64;
    }
    DeleteObject(grid_brush as HGDIOBJ);

    draw_text(
        hdc,
        "Vanvas desktop surface — native host proof of concept",
        40,
        28,
        30,
        600,
        rgb(TEXT),
    );
    draw_text(
        hdc,
        "Phase 0 · this surface is a WS_CHILD of the desktop WorkerW, directly below SHELLDLL_DefView",
        40,
        70,
        16,
        400,
        rgb(MUTED),
    );

    let origin_x = HOST_LEFT.load(Ordering::Relaxed);
    let origin_y = HOST_TOP.load(Ordering::Relaxed);
    let note_x = NOTE_X.load(Ordering::Relaxed) - origin_x;
    let note_y = NOTE_Y.load(Ordering::Relaxed) - origin_y;
    let shadow = RECT {
        left: note_x + 8,
        top: note_y + 10,
        right: note_x + NOTE_W + 8,
        bottom: note_y + NOTE_H + 10,
    };
    let shadow_brush = CreateSolidBrush(rgb((6, 9, 16)));
    FillRect(hdc, &shadow, shadow_brush);
    DeleteObject(shadow_brush as HGDIOBJ);

    let note = RECT {
        left: note_x,
        top: note_y,
        right: note_x + NOTE_W,
        bottom: note_y + NOTE_H,
    };
    let note_brush = CreateSolidBrush(rgb(PANEL));
    FillRect(hdc, &note, note_brush);
    DeleteObject(note_brush as HGDIOBJ);

    let border = CreateSolidBrush(rgb(ACCENT));
    let border_rects = [
        RECT { left: note_x, top: note_y, right: note_x + NOTE_W, bottom: note_y + 2 },
        RECT { left: note_x, top: note_y + NOTE_H - 2, right: note_x + NOTE_W, bottom: note_y + NOTE_H },
        RECT { left: note_x, top: note_y, right: note_x + 2, bottom: note_y + NOTE_H },
        RECT { left: note_x + NOTE_W - 2, top: note_y, right: note_x + NOTE_W, bottom: note_y + NOTE_H },
    ];
    for rect in border_rects {
        FillRect(hdc, &rect, border);
    }
    DeleteObject(border as HGDIOBJ);

    draw_text(hdc, "Sticky note", note_x + 22, note_y + 22, 22, 600, rgb(TEXT));
    draw_text(
        hdc,
        "Click and drag me. Then type.",
        note_x + 22,
        note_y + 58,
        16,
        400,
        rgb(MUTED),
    );
    let key = LAST_KEY.load(Ordering::Relaxed);
    let key_text = if key == 0 {
        "last key: (none)".to_string()
    } else {
        format!(
            "last key: {}",
            char::from_u32(key).unwrap_or('?')
        )
    };
    draw_text(hdc, &key_text, note_x + 22, note_y + 100, 16, 400, rgb(ACCENT));

    let stats = format!(
        "Clicks {} · Drags {} · Keys {} · Context menus {} · Focus {}",
        CLICK_COUNT.load(Ordering::Relaxed),
        DRAG_END_COUNT.load(Ordering::Relaxed),
        KEY_COUNT.load(Ordering::Relaxed),
        MENU_COUNT.load(Ordering::Relaxed),
        if FOCUS_OK.load(Ordering::Relaxed) { "yes" } else { "no" }
    );
    draw_text(hdc, &stats, 40, 118, 16, 400, rgb(MUTED));

    let click_x = LAST_CLICK_X.load(Ordering::Relaxed);
    let click_y = LAST_CLICK_Y.load(Ordering::Relaxed);
    if click_x >= 0 && click_y >= 0 {
        let marker = RECT {
            left: click_x - origin_x - 6,
            top: click_y - origin_y - 6,
            right: click_x - origin_x + 6,
            bottom: click_y - origin_y + 6,
        };
        let marker_brush = CreateSolidBrush(rgb(ACCENT));
        FillRect(hdc, &marker, marker_brush);
        DeleteObject(marker_brush as HGDIOBJ);
    }

    if let Ok(stroke) = STROKE.lock() {
        if stroke.len() > 1 {
            let pen = CreatePen(0, 3, rgb(ACCENT));
            let old = SelectObject(hdc, pen as HGDIOBJ);
            for pair in stroke.windows(2) {
                let a = (pair[0].0 - origin_x, pair[0].1 - origin_y);
                let b = (pair[1].0 - origin_x, pair[1].1 - origin_y);
                MoveToEx(hdc, a.0, a.1, null_mut());
                LineTo(hdc, b.0, b.1);
            }
            SelectObject(hdc, old);
            DeleteObject(pen as HGDIOBJ);
        }
    }

    draw_text(
        hdc,
        "Normal right-click opens the Vanvas test menu · Alt+right-click is left to Explorer",
        500,
        150,
        15,
        400,
        rgb(MUTED),
    );
}

unsafe fn init_render_target(host: HWND) -> Result<(), String> {
    let mut client: RECT = zeroed();
    GetClientRect(host, &mut client);
    let width = client.right - client.left;
    let height = client.bottom - client.top;
    if width <= 0 || height <= 0 {
        return Err(format!("host client area is empty ({}x{})", width, height));
    }

    let mut d3d_device: Option<ID3D11Device> = None;
    let mut d3d_context: Option<ID3D11DeviceContext> = None;
    D3D11CreateDevice(
        None,
        D3D_DRIVER_TYPE_HARDWARE,
        HMODULE::default(),
        D3D11_CREATE_DEVICE_BGRA_SUPPORT,
        None,
        D3D11_SDK_VERSION,
        Some(&mut d3d_device),
        None,
        Some(&mut d3d_context),
    )
    .map_err(|error| format!("D3D11CreateDevice failed: {}", error))?;
    let d3d_device =
        d3d_device.ok_or_else(|| "D3D11CreateDevice returned no device".to_string())?;
    let d3d_context =
        d3d_context.ok_or_else(|| "D3D11CreateDevice returned no context".to_string())?;

    let dxgi_device: IDXGIDevice = d3d_device
        .cast()
        .map_err(|error| format!("IDXGIDevice cast failed: {}", error))?;
    let adapter = dxgi_device
        .GetAdapter()
        .map_err(|error| format!("GetAdapter failed: {}", error))?;
    let factory: IDXGIFactory2 = adapter
        .GetParent()
        .map_err(|error| format!("IDXGIFactory2 cast failed: {}", error))?;

    let mut desc = DXGI_SWAP_CHAIN_DESC1 {
        Width: width as u32,
        Height: height as u32,
        Format: DXGI_FORMAT_B8G8R8A8_UNORM,
        SampleDesc: DXGI_SAMPLE_DESC {
            Count: 1,
            Quality: 0,
        },
        BufferUsage: DXGI_USAGE_RENDER_TARGET_OUTPUT,
        BufferCount: 2,
        Scaling: DXGI_SCALING_STRETCH,
        SwapEffect: DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL,
        AlphaMode: DXGI_ALPHA_MODE_IGNORE,
        ..Default::default()
    };
    let swap_chain = match factory.CreateSwapChainForHwnd(
        &d3d_device,
        WHWND(host),
        &desc,
        None,
        None::<&windows::Win32::Graphics::Dxgi::IDXGIOutput>,
    ) {
        Ok(swap_chain) => swap_chain,
        Err(flip_error) => {
            log_event(
                "render",
                &format!(
                    "flip-model swap chain failed ({}); retrying with DXGI_SWAP_EFFECT_DISCARD",
                    flip_error
                ),
            );
            desc.SwapEffect = DXGI_SWAP_EFFECT_DISCARD;
            desc.BufferCount = 1;
            factory
                .CreateSwapChainForHwnd(
                    &d3d_device,
                    WHWND(host),
                    &desc,
                    None,
                    None::<&windows::Win32::Graphics::Dxgi::IDXGIOutput>,
                )
                .map_err(|error| {
                    format!(
                        "CreateSwapChainForHwnd failed: flip={} bitblt={}",
                        flip_error, error
                    )
                })?
        }
    };

    let d2d_device = D2D1CreateDevice(&dxgi_device, None)
        .map_err(|error| format!("D2D1CreateDevice failed: {}", error))?;
    let d2d_context = d2d_device
        .CreateDeviceContext(D2D1_DEVICE_CONTEXT_OPTIONS_NONE)
        .map_err(|error| format!("CreateDeviceContext failed: {}", error))?;
    let backbuffer: IDXGISurface = swap_chain
        .GetBuffer(0)
        .map_err(|error| format!("GetBuffer(0) failed: {}", error))?;
    let target_props = D2D1_BITMAP_PROPERTIES1 {
        pixelFormat: D2D1_PIXEL_FORMAT {
            format: DXGI_FORMAT_B8G8R8A8_UNORM,
            alphaMode: D2D1_ALPHA_MODE_IGNORE,
        },
        dpiX: 96.0,
        dpiY: 96.0,
        bitmapOptions: D2D1_BITMAP_OPTIONS_TARGET | D2D1_BITMAP_OPTIONS_CANNOT_DRAW,
        colorContext: std::mem::ManuallyDrop::new(None),
    };
    let target_bitmap: ID2D1Bitmap1 = d2d_context
        .CreateBitmapFromDxgiSurface(&backbuffer, Some(&target_props))
        .map_err(|error| format!("CreateBitmapFromDxgiSurface failed: {}", error))?;
    let target_image: ID2D1Image = target_bitmap
        .cast()
        .map_err(|error| format!("ID2D1Image cast failed: {}", error))?;
    d2d_context.SetTarget(&target_image);

    let screen = GetDC(null_mut());
    if screen.is_null() {
        return Err("GetDC(NULL) failed while creating the DIB".to_string());
    }
    let mem_dc = CreateCompatibleDC(screen);
    ReleaseDC(null_mut(), screen);
    if mem_dc.is_null() {
        return Err("CreateCompatibleDC failed".to_string());
    }

    let mut bmi: BITMAPINFO = zeroed();
    bmi.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
    bmi.bmiHeader.biWidth = width;
    bmi.bmiHeader.biHeight = -height;
    bmi.bmiHeader.biPlanes = 1;
    bmi.bmiHeader.biBitCount = 32;
    bmi.bmiHeader.biCompression = BI_RGB;
    bmi.bmiHeader.biSizeImage = width as u32 * height as u32 * 4;

    let mut bits: *mut std::ffi::c_void = null_mut();
    let dib = CreateDIBSection(
        mem_dc,
        &bmi,
        DIB_RGB_COLORS,
        &mut bits,
        null_mut(),
        0,
    );
    if dib.is_null() {
        DeleteDC(mem_dc);
        return Err(format!(
            "CreateDIBSection failed ({}x{} 32bpp, error {})",
            width,
            height,
            GetLastError()
        ));
    }
    let old_bitmap = SelectObject(mem_dc, dib as HGDIOBJ);
    let pitch = width as u32 * 4;
    let source_props = D2D1_BITMAP_PROPERTIES1 {
        pixelFormat: D2D1_PIXEL_FORMAT {
            format: DXGI_FORMAT_B8G8R8A8_UNORM,
            alphaMode: D2D1_ALPHA_MODE_IGNORE,
        },
        dpiX: 96.0,
        dpiY: 96.0,
        bitmapOptions: D2D1_BITMAP_OPTIONS_NONE,
        colorContext: std::mem::ManuallyDrop::new(None),
    };
    let source_bitmap1 = match d2d_context.CreateBitmap(
        D2D_SIZE_U {
            width: width as u32,
            height: height as u32,
        },
        Some(bits),
        pitch,
        &source_props,
    ) {
        Ok(bitmap) => bitmap,
        Err(error) => {
            SelectObject(mem_dc, old_bitmap);
            DeleteObject(dib as HGDIOBJ);
            DeleteDC(mem_dc);
            return Err(format!("D2D CreateBitmap failed: {}", error));
        }
    };
    let source_bitmap: ID2D1Bitmap = match source_bitmap1.cast() {
        Ok(bitmap) => bitmap,
        Err(error) => {
            SelectObject(mem_dc, old_bitmap);
            DeleteObject(dib as HGDIOBJ);
            DeleteDC(mem_dc);
            return Err(format!("ID2D1Bitmap cast failed: {}", error));
        }
    };
    if let Ok(mut guard) = RENDER.lock() {
        *guard = Some(RenderTarget {
            mem_dc: mem_dc as isize,
            dib: dib as isize,
            old_bitmap: old_bitmap as isize,
            bits: bits as isize,
            width,
            height,
            pitch,
            _d3d_device: d3d_device,
            _d3d_context: d3d_context,
            swap_chain,
            d2d_context,
            target_bitmap,
            source_bitmap,
        });
    }
    log_event(
        "render",
        &format!(
            "DXGI swap chain + D2D target ready ({}x{} 32bpp, bits={})",
            width,
            height,
            !bits.is_null()
        ),
    );
    Ok(())
}

unsafe fn render_surface(host: HWND) -> bool {
    let Ok(mut guard) = RENDER.lock() else {
        return false;
    };
    let Some(target) = guard.as_mut() else {
        return false;
    };
    paint_scene(target.mem_dc as HDC, target.width, target.height);

    if let Err(error) = target
        .source_bitmap
        .CopyFromMemory(None, target.bits as *const std::ffi::c_void, target.pitch)
    {
        log_event("render", &format!("D2D CopyFromMemory failed: {}", error));
        return false;
    }

    target.d2d_context.BeginDraw();
    let _ = target.d2d_context.DrawBitmap(
        &target.source_bitmap,
        None,
        1.0,
        D2D1_INTERPOLATION_MODE_NEAREST_NEIGHBOR,
        None,
        None,
    );
    if let Err(error) = target.d2d_context.EndDraw(None, None) {
        log_event("render", &format!("D2D EndDraw failed: {}", error));
        return false;
    }
    let present = target.swap_chain.Present(1, DXGI_PRESENT(0));
    if present.is_err() {
        log_event(
            "render",
            &format!("IDXGISwapChain::Present failed: {:?}", present),
        );
        return false;
    }
    let _ = &target.target_bitmap;
    let _ = host;
    PAINTED.store(true, Ordering::Relaxed);
    true
}

unsafe fn release_render_target() {
    let Ok(mut guard) = RENDER.lock() else {
        return;
    };
    let Some(target) = guard.take() else {
        return;
    };
    SelectObject(target.mem_dc as HDC, target.old_bitmap as HGDIOBJ);
    DeleteObject(target.dib as HGDIOBJ);
    DeleteDC(target.mem_dc as HDC);
    drop(target);
    log_event("cleanup", "DXGI swap chain, D2D resources, and DIB released");
}

unsafe fn draw_text(
    hdc: HDC,
    text: &str,
    x: i32,
    y: i32,
    size: i32,
    weight: i32,
    color: COLORREF,
) {
    let face = wide("Segoe UI");
    let font = CreateFontW(
        -size,
        0,
        0,
        0,
        weight,
        0,
        0,
        0,
        1,
        0,
        0,
        5,
        0,
        face.as_ptr(),
    );
    let old = SelectObject(hdc, font as HGDIOBJ);
    SetTextColor(hdc, color);
    SetBkMode(hdc, 1);
    let mut text_buf = wide(text);
    let mut rect = RECT {
        left: x,
        top: y,
        right: x + 2600,
        bottom: y + size * 2,
    };
    DrawTextW(
        hdc,
        text_buf.as_mut_ptr(),
        -1,
        &mut rect,
        DT_LEFT | DT_SINGLELINE | DT_VCENTER,
    );
    SelectObject(hdc, old);
    DeleteObject(font as HGDIOBJ);
}

unsafe fn handle_click(screen_x: i32, screen_y: i32) {
    CLICK_COUNT.fetch_add(1, Ordering::Relaxed);
    LAST_CLICK_X.store(screen_x, Ordering::Relaxed);
    LAST_CLICK_Y.store(screen_y, Ordering::Relaxed);
    let note_x = NOTE_X.load(Ordering::Relaxed);
    let note_y = NOTE_Y.load(Ordering::Relaxed);
    let inside = screen_x >= note_x
        && screen_x <= note_x + NOTE_W
        && screen_y >= note_y
        && screen_y <= note_y + NOTE_H;
    NOTE_DRAG_MODE.store(inside, Ordering::Relaxed);
    if inside {
        NOTE_DRAG_ANCHOR_X.store(screen_x, Ordering::Relaxed);
        NOTE_DRAG_ANCHOR_Y.store(screen_y, Ordering::Relaxed);
        NOTE_DRAG_ORIGIN_X.store(note_x, Ordering::Relaxed);
        NOTE_DRAG_ORIGIN_Y.store(note_y, Ordering::Relaxed);
    } else {
        if let Ok(mut stroke) = STROKE.lock() {
            stroke.clear();
            stroke.push((screen_x, screen_y));
        }
    }
}

unsafe fn handle_drag(screen_x: i32, screen_y: i32) {
    if NOTE_DRAG_MODE.load(Ordering::Relaxed) {
        let anchor_x = NOTE_DRAG_ANCHOR_X.load(Ordering::Relaxed);
        let anchor_y = NOTE_DRAG_ANCHOR_Y.load(Ordering::Relaxed);
        let origin_x = NOTE_DRAG_ORIGIN_X.load(Ordering::Relaxed);
        let origin_y = NOTE_DRAG_ORIGIN_Y.load(Ordering::Relaxed);
        NOTE_X.store(origin_x + (screen_x - anchor_x), Ordering::Relaxed);
        NOTE_Y.store(origin_y + (screen_y - anchor_y), Ordering::Relaxed);
    } else if let Ok(mut stroke) = STROKE.lock() {
        if stroke.len() < 500 {
            stroke.push((screen_x, screen_y));
        }
    }
}

unsafe fn show_canvas_menu(screen_x: i32, screen_y: i32) {
    if MENU_OPEN.swap(true, Ordering::Relaxed) {
        return;
    }
    MENU_COUNT.fetch_add(1, Ordering::Relaxed);
    log_event(
        "canvas_menu",
        &format!("opening Vanvas test menu at ({},{})", screen_x, screen_y),
    );
    let menu = CreatePopupMenu();
    if menu.is_null() {
        log_event("canvas_menu", "CreatePopupMenu failed");
        MENU_OPEN.store(false, Ordering::Relaxed);
        return;
    }
    let new_note = wide("New sticky note");
    let settings = wide("Board settings…");
    AppendMenuW(menu, MF_STRING, 1, new_note.as_ptr());
    AppendMenuW(menu, MF_STRING, 2, settings.as_ptr());
    AppendMenuW(menu, MF_SEPARATOR, 0, null());
    let about = wide("Vanvas desktop canvas — test menu");
    AppendMenuW(menu, MF_STRING | 0x0000_0001, 3, about.as_ptr());

    let proxy = hwnd_from(&PROXY);
    let command = TrackPopupMenuEx(
        menu,
        TPM_LEFTALIGN | TPM_TOPALIGN | TPM_RIGHTBUTTON | TPM_RETURNCMD,
        screen_x,
        screen_y,
        proxy,
        null(),
    );
    DestroyMenu(menu);
    MENU_OPEN.store(false, Ordering::Relaxed);
    log_event(
        "canvas_menu",
        &format!("closed command={}", command),
    );
}

unsafe fn focus_proxy() {
    let proxy = hwnd_from(&PROXY);
    if is_null(proxy) {
        return;
    }
    let foreground = GetForegroundWindow();
    let mut foreground_pid = 0u32;
    let foreground_thread = GetWindowThreadProcessId(foreground, &mut foreground_pid);
    let my_thread = GetCurrentThreadId();
    let attached = if foreground_thread != 0 && foreground_thread != my_thread {
        AttachThreadInput(my_thread, foreground_thread, 1)
    } else {
        0
    };
    SetForegroundWindow(proxy);
    SetFocus(proxy);
    if attached != 0 {
        AttachThreadInput(my_thread, foreground_thread, 0);
    }
    let ok = GetForegroundWindow() == proxy || GetFocus() == proxy;
    FOCUS_OK.store(ok, Ordering::Relaxed);
    log_event(
        "focus",
        &format!(
            "requested proxy focus: fg=0x{:x} focus=0x{:x} ok={}",
            GetForegroundWindow() as usize,
            GetFocus() as usize,
            ok
        ),
    );
}

fn alt_is_down() -> bool {
    unsafe { (GetAsyncKeyState(VK_MENU as i32) as u16 & 0x8000) != 0 }
}

unsafe fn read_icon_rects_from(
    process: HANDLE,
    remote: *mut std::ffi::c_void,
    list: HWND,
) -> Result<Vec<RECT>, String> {
    let count = SendMessageW(list, LVM_GETITEMCOUNT, 0, 0) as i32;
    if count <= 0 {
        return Err(format!("listview reports {} items", count));
    }
    let mut rects = Vec::with_capacity(count as usize);
    for index in 0..count {
        // RECT.left selects LVIR_BOUNDS (0) before the shell overwrites it.
        let seed = [0u8; size_of::<RECT>()];
        let mut written = 0usize;
        if WriteProcessMemory(
            process,
            remote,
            seed.as_ptr() as *const std::ffi::c_void,
            seed.len(),
            &mut written,
        ) == 0
        {
            return Err(format!(
                "WriteProcessMemory failed at item {} (error {})",
                index,
                GetLastError()
            ));
        }
        let ok = SendMessageW(list, LVM_GETITEMRECT, index as WPARAM, remote as isize);
        if ok == 0 {
            continue;
        }
        let mut rect: RECT = zeroed();
        let mut read = 0usize;
        if ReadProcessMemory(
            process,
            remote,
            &mut rect as *mut RECT as *mut std::ffi::c_void,
            size_of::<RECT>(),
            &mut read,
        ) == 0
        {
            return Err(format!(
                "ReadProcessMemory failed at item {} (error {})",
                index,
                GetLastError()
            ));
        }
        let width = rect.right - rect.left;
        let height = rect.bottom - rect.top;
        if width <= 0 || height <= 0 {
            continue;
        }
        let mut origin = POINT {
            x: rect.left,
            y: rect.top,
        };
        if ClientToScreen(list, &mut origin) == 0 {
            continue;
        }
        rects.push(RECT {
            left: origin.x - 2,
            top: origin.y - 2,
            right: origin.x + width + 2,
            bottom: origin.y + height + 2,
        });
    }
    Ok(rects)
}

unsafe fn read_icon_rects(desktop: &Desktop) -> Result<Vec<RECT>, String> {
    let list = desktop
        .listview
        .ok_or_else(|| "no SysListView32 was found".to_string())?;
    let pid = pid_of(list);
    if pid == 0 {
        return Err("SysListView32 has no owning process".to_string());
    }
    let process = OpenProcess(
        PROCESS_VM_OPERATION
            | PROCESS_VM_READ
            | PROCESS_VM_WRITE
            | PROCESS_QUERY_INFORMATION,
        0,
        pid,
    );
    if process.is_null() {
        return Err(format!("OpenProcess failed (error {})", GetLastError()));
    }
    let remote = VirtualAllocEx(
        process,
        null(),
        size_of::<RECT>(),
        MEM_COMMIT | MEM_RESERVE,
        PAGE_READWRITE,
    );
    if remote.is_null() {
        CloseHandle(process);
        return Err(format!("VirtualAllocEx failed (error {})", GetLastError()));
    }
    let result = read_icon_rects_from(process, remote, list);
    VirtualFreeEx(process, remote, 0, MEM_RELEASE);
    CloseHandle(process);
    result
}

unsafe fn refresh_icon_rects(desktop: &Desktop) {
    if !desktop.icons_visible {
        if let Ok(mut rects) = ICON_RECTS.lock() {
            rects.clear();
        }
        ICON_GEOMETRY_OK.store(false, Ordering::Relaxed);
        return;
    }
    match read_icon_rects(desktop) {
        Ok(rects) => {
            let count = rects.len();
            if let Ok(mut cached) = ICON_RECTS.lock() {
                *cached = rects;
            }
            ICON_GEOMETRY_OK.store(count > 0, Ordering::Relaxed);
            log_event(
                "icons",
                &format!("read-only geometry available for {} visible icons", count),
            );
        }
        Err(error) => {
            if let Ok(mut rects) = ICON_RECTS.lock() {
                rects.clear();
            }
            ICON_GEOMETRY_OK.store(false, Ordering::Relaxed);
            log_event(
                "icons",
                &format!("icon geometry unavailable ({}); all input passes through", error),
            );
        }
    }
}

fn point_over_icon(pt: POINT) -> bool {
    if !ICON_GEOMETRY_OK.load(Ordering::Relaxed) {
        return false;
    }
    let Ok(rects) = ICON_RECTS.lock() else {
        return false;
    };
    rects.iter().any(|rect| {
        pt.x >= rect.left && pt.x < rect.right && pt.y >= rect.top && pt.y < rect.bottom
    })
}

unsafe fn canvas_candidate(pt: POINT) -> Option<HWND> {
    let host = hwnd_from(&HOST);
    let root = hwnd_from(&DESKTOP_ROOT);
    if is_null(host) || is_null(root) || !ZORDER_OK.load(Ordering::Relaxed) {
        return None;
    }
    let hit = WindowFromPoint(pt);
    if is_null(hit) || hit == host {
        return None;
    }
    if !is_descendant_of(hit, root) {
        return None;
    }
    if ICONS_VISIBLE.load(Ordering::Relaxed) {
        // Icon rectangles are published by Explorer's listview. If they cannot
        // be read, passing everything through is the safe fallback: the canvas
        // is not editable, but icons and the shell stay fully usable.
        if !ICON_GEOMETRY_OK.load(Ordering::Relaxed) {
            SAFE_PASS_COUNT.fetch_add(1, Ordering::Relaxed);
            return None;
        }
        if point_over_icon(pt) {
            ICON_PASS_COUNT.fetch_add(1, Ordering::Relaxed);
            return None;
        }
    }
    Some(hit)
}

unsafe extern "system" fn mouse_hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 && ACTIVE.load(Ordering::Relaxed) {
        let info = &*(lparam as *const MSLLHOOKSTRUCT);
        let pt = info.pt;
        let message = wparam as u32;
        match message {
            WM_LBUTTONDOWN => {
                if canvas_candidate(pt).is_some() {
                    DRAG_ACTIVE.store(true, Ordering::Relaxed);
                    focus_proxy();
                    let host = hwnd_from(&HOST);
                    PostMessageW(host, APP_CLICK, 0, pack_xy(pt.x, pt.y));
                    log_event(
                        "route",
                        &format!("swallowed left down at ({},{})", pt.x, pt.y),
                    );
                    return 1;
                }
            }
            WM_MOUSEMOVE => {
                if DRAG_ACTIVE.load(Ordering::Relaxed) {
                    let host = hwnd_from(&HOST);
                    PostMessageW(host, APP_DRAG, 0, pack_xy(pt.x, pt.y));
                    return 1;
                }
            }
            WM_LBUTTONUP => {
                if DRAG_ACTIVE.swap(false, Ordering::Relaxed) {
                    let host = hwnd_from(&HOST);
                    PostMessageW(host, APP_DRAG_END, 0, pack_xy(pt.x, pt.y));
                    return 1;
                }
            }
            WM_RBUTTONDOWN => {
                if !alt_is_down() && canvas_candidate(pt).is_some() {
                    RIGHT_DOWN_SUPPRESSED.store(true, Ordering::Relaxed);
                    focus_proxy();
                    let host = hwnd_from(&HOST);
                    PostMessageW(host, APP_CONTEXT, 0, pack_xy(pt.x, pt.y));
                    log_event(
                        "route",
                        &format!("swallowed right down at ({},{})", pt.x, pt.y),
                    );
                    return 1;
                }
            }
            WM_RBUTTONUP => {
                if RIGHT_DOWN_SUPPRESSED.swap(false, Ordering::Relaxed) {
                    return 1;
                }
            }
            _ => {}
        }
    }
    CallNextHookEx(null_mut(), code, wparam, lparam)
}

unsafe extern "system" fn proxy_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_CHAR => {
            let code = wparam as u32;
            if code >= 32 {
                LAST_KEY.store(code, Ordering::Relaxed);
                KEY_COUNT.fetch_add(1, Ordering::Relaxed);
                log_event(
                    "keyboard",
                    &format!("proxy received WM_CHAR '{}'", char::from_u32(code).unwrap_or('?')),
                );
                let host = hwnd_from(&HOST);
                if !is_null(host) {
                    PostMessageW(host, APP_KEY, wparam, 0);
                }
            }
            0
        }
        WM_ERASEBKGND => 1,
        WM_PAINT => {
            let mut paint: PAINTSTRUCT = zeroed();
            BeginPaint(hwnd, &mut paint);
            EndPaint(hwnd, &paint);
            0
        }
        WM_DESTROY => 0,
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

unsafe extern "system" fn host_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_PAINT => {
            // The DIB is composited outside the paint cycle; if a paint does
            // arrive, validate it without drawing into the covered surface.
            let mut paint: PAINTSTRUCT = zeroed();
            BeginPaint(hwnd, &mut paint);
            EndPaint(hwnd, &paint);
            0
        }
        WM_ERASEBKGND => 1,
        APP_CLICK => {
            let (x, y) = unpack_xy(lparam);
            handle_click(x, y);
            render_surface(hwnd);
            0
        }
        APP_DRAG => {
            let (x, y) = unpack_xy(lparam);
            handle_drag(x, y);
            render_surface(hwnd);
            0
        }
        APP_DRAG_END => {
            DRAG_END_COUNT.fetch_add(1, Ordering::Relaxed);
            log_event(
                "route",
                &format!(
                    "drag ended note=({},{})",
                    NOTE_X.load(Ordering::Relaxed),
                    NOTE_Y.load(Ordering::Relaxed)
                ),
            );
            render_surface(hwnd);
            0
        }
        APP_CONTEXT => {
            let (x, y) = unpack_xy(lparam);
            render_surface(hwnd);
            show_canvas_menu(x, y);
            0
        }
        APP_KEY => {
            LAST_KEY.store(wparam as u32, Ordering::Relaxed);
            render_surface(hwnd);
            0
        }
        WM_TIMER => {
            WATCHDOG_FIRED.store(true, Ordering::Relaxed);
            log_event("watchdog", "timer fired; closing the POC");
            DestroyWindow(hwnd);
            0
        }
        WM_CLOSE => {
            DestroyWindow(hwnd);
            0
        }
        WM_DESTROY => {
            PostQuitMessage(0);
            0
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

unsafe fn register_window_class(name: &[u16], proc: windows_sys::Win32::UI::WindowsAndMessaging::WNDPROC) -> u16 {
    let instance = GetModuleHandleW(null());
    let wc = WNDCLASSW {
        style: CS_HREDRAW | CS_VREDRAW,
        lpfnWndProc: proc,
        cbClsExtra: 0,
        cbWndExtra: 0,
        hInstance: instance,
        hIcon: null_mut(),
        hCursor: LoadCursorW(null_mut(), IDC_ARROW),
        hbrBackground: null_mut(),
        lpszMenuName: null(),
        lpszClassName: name.as_ptr(),
    };
    RegisterClassW(&wc)
}

unsafe fn create_surface(desktop: &Desktop) -> Result<HWND, String> {
    let host_class = wide(HOST_CLASS);
    let host_name = wide("Vanvas desktop host POC");
    let instance = GetModuleHandleW(null());
    // SwapChainForHwnd cannot present into a layered window, so the POC host
    // is a plain child window; the proxy below stays layered and hidden.
    let host = CreateWindowExW(
        0,
        host_class.as_ptr(),
        host_name.as_ptr(),
        WS_POPUP | WS_CLIPSIBLINGS | WS_CLIPCHILDREN,
        0,
        0,
        0,
        0,
        null_mut(),
        null_mut(),
        instance,
        null(),
    );
    if host.is_null() {
        return Err("CreateWindowExW failed for the host surface".to_string());
    }
    // No layered styles here: DXGI swap chains cannot present into a
    // WS_EX_LAYERED window. The surface renders through the swap chain.

    // Windows 11 raised-desktop order: set WS_CHILD, reparent under Progman,
    // then place the surface directly below SHELLDLL_DefView. Applying layered
    // styles after SetParent is a known WebView2/CEF problem, so they are set
    // while the window is still top-level.
    let style = GetWindowLongPtrW(host, GWL_STYLE) as u32;
    SetWindowLongPtrW(
        host,
        GWL_STYLE,
        ((style & !WS_POPUP) | WS_CHILD | WS_VISIBLE) as isize,
    );
    let parent = desktop.workerw.unwrap_or(desktop.root);
    let old_parent = SetParent(host, parent);
    if !is_null(old_parent) && old_parent != parent {
        // A non-null previous parent is unexpected for a fresh popup.
        log_event(
            "host",
            &format!("SetParent returned previous parent 0x{:x}", old_parent as usize),
        );
    }

    let worker = desktop.workerw;
    let (insert_after, x, y, width, height, origin_x, origin_y) = if let Some(worker) = worker {
        let mut client: RECT = zeroed();
        GetClientRect(worker, &mut client);
        let worker_rect = rect_of(worker);
        (
            HWND_TOP,
            0,
            0,
            client.right,
            client.bottom,
            worker_rect.left,
            worker_rect.top,
        )
    } else {
        (
            desktop.defview,
            desktop.defview_rect.left - desktop.root_rect.left,
            desktop.defview_rect.top - desktop.root_rect.top,
            desktop.defview_rect.right - desktop.defview_rect.left,
            desktop.defview_rect.bottom - desktop.defview_rect.top,
            desktop.defview_rect.left,
            desktop.defview_rect.top,
        )
    };
    HOST_LEFT.store(origin_x, Ordering::Relaxed);
    HOST_TOP.store(origin_y, Ordering::Relaxed);
    SetWindowPos(
        host,
        insert_after,
        x,
        y,
        width,
        height,
        SWP_SHOWWINDOW | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
    );

    let (mut ok, mut above) = if let Some(worker) = worker {
        let above = GetWindow(worker, GW_HWNDPREV);
        let parent_ok = GetParent(host) == worker;
        (parent_ok && above == desktop.defview, above)
    } else {
        let above = GetWindow(host, GW_HWNDPREV);
        (above == desktop.defview, above)
    };
    if !ok && worker.is_none() {
        log_event(
            "host",
            "initial z-order did not place the surface directly below DefView; retrying",
        );
        SetWindowPos(
            host,
            desktop.defview,
            x,
            y,
            width,
            height,
            SWP_SHOWWINDOW | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
        );
        above = GetWindow(host, GW_HWNDPREV);
        ok = above == desktop.defview;
    }
    ZORDER_OK.store(ok, Ordering::Relaxed);
    log_event(
        "host",
        &format!(
            "created host=0x{:x} parent=0x{:x} workerw={} above=0x{:x} expected_defview=0x{:x} z_ok={} rect=({},{})-({},{})",
            host as usize,
            GetParent(host) as usize,
            worker
                .map(|h| format!("0x{:x}", h as usize))
                .unwrap_or_else(|| "none".to_string()),
            above as usize,
            desktop.defview as usize,
            ok,
            origin_x,
            origin_y,
            origin_x + width,
            origin_y + height
        ),
    );
    if !ok {
        return Err("could not place the surface below SHELLDLL_DefView".to_string());
    }
    Ok(host)
}

unsafe fn create_focus_proxy() -> Result<HWND, String> {
    let class = wide(PROXY_CLASS);
    let name = wide("Vanvas desktop focus proxy");
    let instance = GetModuleHandleW(null());
    let proxy = CreateWindowExW(
        WS_EX_TOOLWINDOW | WS_EX_LAYERED,
        class.as_ptr(),
        name.as_ptr(),
        WS_POPUP,
        -32000,
        -32000,
        8,
        8,
        null_mut(),
        null_mut(),
        instance,
        null(),
    );
    if proxy.is_null() {
        return Err("CreateWindowExW failed for the focus proxy".to_string());
    }
    SetLayeredWindowAttributes(proxy, 0, 0, LWA_ALPHA);
    SetWindowPos(
        proxy,
        null_mut(),
        -32000,
        -32000,
        8,
        8,
        SWP_SHOWWINDOW | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
    );
    Ok(proxy)
}

unsafe fn desktop_is_exposed(desktop: &Desktop, host: HWND) -> (bool, String) {
    let points = [POINT { x: 120, y: 400 }, POINT { x: 960, y: 700 }, POINT { x: 1500, y: 900 }];
    let mut details = Vec::new();
    for pt in points {
        let hit = WindowFromPoint(pt);
        if is_null(hit) {
            details.push(format!("({},{})->null", pt.x, pt.y));
            return (false, details.join(", "));
        }
        if hit == host {
            details.push(format!("({},{})->our host (above DefView)", pt.x, pt.y));
            return (false, details.join(", "));
        }
        if !is_descendant_of(hit, desktop.root) {
            details.push(format!(
                "({},{})->{} (pid {})",
                pt.x,
                pt.y,
                class_of(hit),
                pid_of(hit)
            ));
            return (false, details.join(", "));
        }
        details.push(format!(
            "({},{})->{}",
            pt.x,
            pt.y,
            class_of(hit)
        ));
    }
    (true, details.join(", "))
}

unsafe fn sample_surface_pixels(host: HWND) -> (bool, String) {
    let screen = GetDC(null_mut());
    if screen.is_null() {
        return (false, "GetDC(NULL) failed".to_string());
    }
    let samples = [
        ((1500, 700), BG),
        ((1600, 900), GRID),
        ((520, 380), PANEL),
        ((1200, 700), BG),
    ];
    let mut matches = 0;
    let mut details = Vec::new();
    for ((x, y), expected) in samples {
        let color = GetPixel(screen, x, y);
        let (r, g, b) = color_tuple(color);
        let distance = (r as i32 - expected.0 as i32).abs()
            + (g as i32 - expected.1 as i32).abs()
            + (b as i32 - expected.2 as i32).abs();
        let ok = distance <= 18;
        if ok {
            matches += 1;
        }
        details.push(format!(
            "({},{}) rgb({},{},{}) expected rgb({},{},{}) match={}",
            x, y, r, g, b, expected.0, expected.1, expected.2, ok
        ));
    }
    ReleaseDC(null_mut(), screen);
    let _ = host;
    (matches == samples.len(), details.join("; "))
}

unsafe fn window_at(pt: POINT) -> WinInfo {
    let hit = WindowFromPoint(pt);
    WinInfo {
        hwnd: hit as isize,
        class: class_of(hit),
        title: title_of(hit),
        pid: pid_of(hit),
        visible: IsWindowVisible(hit) != 0,
        rect: rect_of(hit),
    }
}

unsafe fn windows_snapshot() -> Vec<WinInfo> {
    top_level_windows()
        .into_iter()
        .map(|hwnd| WinInfo {
            hwnd: hwnd as isize,
            class: class_of(hwnd),
            title: title_of(hwnd),
            pid: pid_of(hwnd),
            visible: IsWindowVisible(hwnd) != 0,
            rect: rect_of(hwnd),
        })
        .collect()
}

fn snapshot_contains(snapshot: &[WinInfo], hwnd: isize) -> bool {
    snapshot.iter().any(|window| window.hwnd == hwnd)
}

unsafe fn menu_owner_for_thread(thread_id: u32) -> HWND {
    let mut info: GUITHREADINFO = zeroed();
    info.cbSize = size_of::<GUITHREADINFO>() as u32;
    if GetGUIThreadInfo(thread_id, &mut info) != 0 {
        info.hwndMenuOwner
    } else {
        null_mut()
    }
}

unsafe fn input_mouse(flags: u32) {
    let input = INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx: 0,
                dy: 0,
                mouseData: 0,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    SendInput(1, &input, size_of::<INPUT>() as i32);
}

unsafe fn input_key(vk: u16, key_up: bool) {
    let input = INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: 0,
                dwFlags: if key_up { KEYEVENTF_KEYUP } else { 0 },
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    SendInput(1, &input, size_of::<INPUT>() as i32);
}

unsafe fn input_move_absolute(x: i32, y: i32) {
    let screen_w = GetSystemMetrics(SM_CXSCREEN).max(1);
    let screen_h = GetSystemMetrics(SM_CYSCREEN).max(1);
    let nx = ((x as i64 * 65535) / (screen_w as i64 - 1).max(1)) as i32;
    let ny = ((y as i64 * 65535) / (screen_h as i64 - 1).max(1)) as i32;
    let input = INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx: nx,
                dy: ny,
                mouseData: 0,
                dwFlags: MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    SendInput(1, &input, size_of::<INPUT>() as i32);
}

fn wait_until(timeout: Duration, mut predicate: impl FnMut() -> bool) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        if predicate() {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        thread::sleep(Duration::from_millis(40));
    }
}

unsafe fn send_click_at(desktop: &Desktop, host: HWND, x: i32, y: i32) -> bool {
    input_move_absolute(x, y);
    thread::sleep(Duration::from_millis(120));
    let pt = POINT { x, y };
    if !is_descendant_of(WindowFromPoint(pt), desktop.root) || WindowFromPoint(pt) == host {
        return false;
    }
    input_mouse(MOUSEEVENTF_LEFTDOWN);
    thread::sleep(Duration::from_millis(50));
    input_mouse(MOUSEEVENTF_LEFTUP);
    true
}

unsafe fn send_drag(
    desktop: &Desktop,
    host: HWND,
    start: (i32, i32),
    delta: (i32, i32),
) -> bool {
    input_move_absolute(start.0, start.1);
    thread::sleep(Duration::from_millis(120));
    let pt = POINT { x: start.0, y: start.1 };
    if !is_descendant_of(WindowFromPoint(pt), desktop.root) || WindowFromPoint(pt) == host {
        return false;
    }
    input_mouse(MOUSEEVENTF_LEFTDOWN);
    thread::sleep(Duration::from_millis(50));
    for step in 1..=4 {
        input_move_absolute(
            start.0 + delta.0 * step / 4,
            start.1 + delta.1 * step / 4,
        );
        thread::sleep(Duration::from_millis(40));
    }
    input_mouse(MOUSEEVENTF_LEFTUP);
    true
}

unsafe fn any_menu_window_owned_by(pid: u32) -> Option<WinInfo> {
    windows_snapshot()
        .into_iter()
        .find(|window| window.class == "#32768" && window.pid == pid && window.visible)
}

unsafe fn alt_menu_owner(desktop: &Desktop) -> HWND {
    let mut pid = 0u32;
    let thread_id = GetWindowThreadProcessId(desktop.defview, &mut pid);
    menu_owner_for_thread(thread_id)
}

fn summarize_menu_evidence(desktop: &Desktop, point: POINT) -> String {
    unsafe {
        let hit = window_at(point);
        let root = GetAncestor(hit.hwnd as HWND, GA_ROOT);
        let owner = alt_menu_owner(desktop);
        format!(
            "hit={} pid={} root={} root_pid={} menu_owner=0x{:x}",
            hit.class,
            hit.pid,
            class_of(root),
            pid_of(root),
            owner as usize
        )
    }
}

unsafe fn finish_tests(result: i32) {
    FINAL_RESULT.store(result, Ordering::Relaxed);
    let host = hwnd_from(&HOST);
    if !is_null(host) {
        PostMessageW(host, WM_CLOSE, 0, 0);
    }
}

unsafe fn self_test(desktop: &Desktop, host: HWND, proxy: HWND) {
    if !wait_until(Duration::from_secs(5), || READY.load(Ordering::Relaxed)) {
        check("surface_ready", false, "host did not become ready within 5s");
        finish_tests(3);
        return;
    }
    // Shell visibility can change between the startup probe and this re-probe,
    // so publish the fresh desktop state to the hook before sending input.
    ICON_LIST.store(
        desktop.listview.map(|h| h as isize).unwrap_or(0),
        Ordering::Relaxed,
    );
    DEFVIEW.store(desktop.defview as isize, Ordering::Relaxed);
    ICONS_VISIBLE.store(desktop.icons_visible, Ordering::Relaxed);
    thread::sleep(Duration::from_millis(300));

    let (exposed, detail) = desktop_is_exposed(desktop, host);
    check(
        "desktop_exposed",
        exposed,
        format!("{}", detail),
    );
    if !exposed {
        log_event(
            "self_test",
            "desktop is not exposed; toggle Show Desktop before starting the POC",
        );
        finish_tests(2);
        return;
    }

    let (z_ok, z_detail) = if let Some(worker) = desktop.workerw {
        let above = GetWindow(worker, GW_HWNDPREV);
        let parent_ok = GetParent(host) == worker;
        (
            parent_ok && above == desktop.defview,
            format!(
                "host_parent=0x{:x} workerw=0x{:x} workerw_above=0x{:x} expected_defview=0x{:x} parent_ok={}",
                GetParent(host) as usize,
                worker as usize,
                above as usize,
                desktop.defview as usize,
                parent_ok
            ),
        )
    } else {
        let above = GetWindow(host, GW_HWNDPREV);
        (
            above == desktop.defview,
            format!(
                "above=0x{:x} expected=0x{:x}",
                above as usize, desktop.defview as usize
            ),
        )
    };
    check("z_order_below_defview", z_ok, z_detail);

    let (pixels_ok, pixels_detail) = {
        let mut result = sample_surface_pixels(host);
        for _ in 0..5 {
            if result.0 {
                break;
            }
            thread::sleep(Duration::from_millis(150));
            result = sample_surface_pixels(host);
        }
        result
    };
    check("surface_pixels_visible", pixels_ok, pixels_detail);

    let taskbar = window_at(POINT { x: 960, y: 1070 });
    let taskbar_root = GetAncestor(taskbar.hwnd as HWND, GA_ROOT);
    let taskbar_class = class_of(taskbar_root);
    let taskbar_ok = taskbar.pid == desktop.shell_pid
        && (taskbar_class == "Shell_TrayWnd" || taskbar_class == "Shell_SecondaryTrayWnd");
    check(
        "taskbar_on_top",
        taskbar_ok,
        format!(
            "hit={} root={} pid={}",
            taskbar.class, taskbar_class, taskbar.pid
        ),
    );

    if !z_ok || !pixels_ok || !taskbar_ok {
        finish_tests(3);
        return;
    }

    let mut interaction_ok = true;

    if desktop.icons_visible {
        refresh_icon_rects(desktop);
        if ICON_GEOMETRY_OK.load(Ordering::Relaxed) {
            let bounds = ICON_RECTS
                .lock()
                .ok()
                .and_then(|rects| rects.first().copied());
            if let Some(rect) = bounds {
                let point = POINT {
                    x: (rect.left + rect.right) / 2,
                    y: (rect.top + rect.bottom) / 2,
                };
                let snapshot_before = windows_snapshot();
                let passed_before = ICON_PASS_COUNT.load(Ordering::Relaxed);
                let clicks_before = CLICK_COUNT.load(Ordering::Relaxed);
                input_move_absolute(point.x, point.y);
                thread::sleep(Duration::from_millis(120));
                input_mouse(MOUSEEVENTF_LEFTDOWN);
                thread::sleep(Duration::from_millis(50));
                input_mouse(MOUSEEVENTF_LEFTUP);
                let passed = wait_until(Duration::from_secs(2), || {
                    ICON_PASS_COUNT.load(Ordering::Relaxed) > passed_before
                });
                let launched: Vec<String> = windows_snapshot()
                    .into_iter()
                    .filter(|window| {
                        window.visible
                            && !snapshot_contains(&snapshot_before, window.hwnd)
                            && window.class != "tooltips_class32"
                            && window.class != "Progman"
                            && window.class != "WorkerW"
                            && window.class != "Shell_TrayWnd"
                    })
                    .map(|window| format!("{} pid={}", window.class, window.pid))
                    .collect();
                interaction_ok &= check(
                    "desktop_icon_passthrough",
                    passed
                        && CLICK_COUNT.load(Ordering::Relaxed) == clicks_before
                        && launched.is_empty(),
                    format!(
                        "clicked first icon at ({},{}) passed={} canvas_clicks={} new_windows={:?}",
                        point.x,
                        point.y,
                        passed,
                        CLICK_COUNT.load(Ordering::Relaxed),
                        launched
                    ),
                );
                // A single pass-through click may select the icon. Click empty
                // desktop with the hook paused so Explorer clears the selection.
                ACTIVE.store(false, Ordering::Relaxed);
                input_move_absolute(point.x + 420, point.y + 420);
                thread::sleep(Duration::from_millis(120));
                input_mouse(MOUSEEVENTF_LEFTDOWN);
                thread::sleep(Duration::from_millis(50));
                input_mouse(MOUSEEVENTF_LEFTUP);
                thread::sleep(Duration::from_millis(120));
                ACTIVE.store(true, Ordering::Relaxed);
            } else {
                skip("desktop_icon_passthrough", "no icon rectangles were returned");
            }
        } else {
            skip(
                "desktop_icon_passthrough",
                "icons are visible but their geometry is unavailable; input safely passes through",
            );
        }
    } else {
        skip(
            "desktop_icon_passthrough",
            format!(
                "desktop icons are hidden (listview={}, items={}); use the wrapper switch to show them for this check",
                desktop
                    .listview
                    .map(|h| format!("0x{:x}", h as usize))
                    .unwrap_or_else(|| "none".to_string()),
                desktop.icon_count
            ),
        );
    }

    if desktop.icons_visible && !ICON_GEOMETRY_OK.load(Ordering::Relaxed) {
        for name in [
            "canvas_click_routed",
            "keyboard_focus",
            "note_drag",
            "typing_into_surface",
            "canvas_context_menu",
            "alt_right_click_shell_menu",
        ] {
            skip(name, "canvas input is disabled while icon geometry is unavailable");
        }
        finish_tests(if interaction_ok { 0 } else { 4 });
        return;
    }

    let cursor_before: POINT = {
        let mut point: POINT = zeroed();
        GetCursorPos(&mut point);
        point
    };

    let note_start = (
        NOTE_X.load(Ordering::Relaxed),
        NOTE_Y.load(Ordering::Relaxed),
    );
    let note_point = (note_start.0 + NOTE_W / 2, note_start.1 + NOTE_H / 2);
    let click_sent = send_click_at(desktop, host, note_point.0, note_point.1);
    let click_seen = click_sent
        && wait_until(Duration::from_secs(2), || {
            CLICK_COUNT.load(Ordering::Relaxed) >= 1
        });
    interaction_ok &= check(
        "canvas_click_routed",
        click_seen,
        format!(
            "sent={} click_count={} foreground=0x{:x} proxy=0x{:x} focus_ok={}",
            click_sent,
            CLICK_COUNT.load(Ordering::Relaxed),
            GetForegroundWindow() as usize,
            proxy as usize,
            FOCUS_OK.load(Ordering::Relaxed)
        ),
    );

    let focus_ok = wait_until(Duration::from_secs(2), || {
        FOCUS_OK.load(Ordering::Relaxed)
            && (GetForegroundWindow() == proxy || GetFocus() == proxy)
    });
    interaction_ok &= check(
        "keyboard_focus",
        focus_ok,
        format!(
            "foreground=0x{:x} focus=0x{:x} proxy=0x{:x}",
            GetForegroundWindow() as usize,
            GetFocus() as usize,
            proxy as usize
        ),
    );

    let drag_delta = (120, 60);
    let drag_sent = send_drag(desktop, host, note_point, drag_delta);
    let drag_done = drag_sent
        && wait_until(Duration::from_secs(2), || {
            DRAG_END_COUNT.load(Ordering::Relaxed) >= 1
        });
    let moved_x = NOTE_X.load(Ordering::Relaxed) - note_start.0;
    let moved_y = NOTE_Y.load(Ordering::Relaxed) - note_start.1;
    let drag_ok = drag_done
        && (moved_x - drag_delta.0).abs() <= 8
        && (moved_y - drag_delta.1).abs() <= 8;
    interaction_ok &= check(
        "note_drag",
        drag_ok,
        format!(
            "sent={} drag_end_count={} moved=({},{}) expected=({},{})",
            drag_sent,
            DRAG_END_COUNT.load(Ordering::Relaxed),
            moved_x,
            moved_y,
            drag_delta.0,
            drag_delta.1
        ),
    );

    if focus_ok {
        input_key(VK_K, false);
        thread::sleep(Duration::from_millis(40));
        input_key(VK_K, true);
        let typed = wait_until(Duration::from_secs(2), || {
            KEY_COUNT.load(Ordering::Relaxed) >= 1
        });
        let last = LAST_KEY.load(Ordering::Relaxed);
        interaction_ok &= check(
            "typing_into_surface",
            typed && (last == 'K' as u32 || last == 'k' as u32),
            format!(
                "key_count={} last_key={:?}",
                KEY_COUNT.load(Ordering::Relaxed),
                char::from_u32(last)
            ),
        );
    } else {
        skip("typing_into_surface", "focus proxy did not take focus");
    }

    let menu_point = (note_start.0 + 900, note_start.1 + 450);
    input_move_absolute(menu_point.0, menu_point.1);
    thread::sleep(Duration::from_millis(120));
    input_mouse(MOUSEEVENTF_RIGHTDOWN);
    thread::sleep(Duration::from_millis(50));
    input_mouse(MOUSEEVENTF_RIGHTUP);
    let menu_posted = wait_until(Duration::from_secs(2), || {
        MENU_COUNT.load(Ordering::Relaxed) >= 1
    });
    let menu_seen = wait_until(Duration::from_secs(2), || {
        any_menu_window_owned_by(std::process::id()).is_some()
    });
    interaction_ok &= check(
        "canvas_context_menu",
        menu_posted && menu_seen,
        format!(
            "posted={} menu_count={} visible_own_menu={}",
            menu_posted,
            MENU_COUNT.load(Ordering::Relaxed),
            any_menu_window_owned_by(std::process::id()).is_some()
        ),
    );

    input_key(VK_ESCAPE, false);
    thread::sleep(Duration::from_millis(40));
    input_key(VK_ESCAPE, true);
    let menu_closed = wait_until(Duration::from_secs(2), || {
        !MENU_OPEN.load(Ordering::Relaxed) && any_menu_window_owned_by(std::process::id()).is_none()
    });
    if !menu_closed {
        input_key(VK_ESCAPE, false);
        thread::sleep(Duration::from_millis(40));
        input_key(VK_ESCAPE, true);
    }
    let menu_closed = wait_until(Duration::from_secs(2), || {
        !MENU_OPEN.load(Ordering::Relaxed) && any_menu_window_owned_by(std::process::id()).is_none()
    });
    check(
        "canvas_menu_dismissed",
        menu_closed,
        format!("menu_open={}", MENU_OPEN.load(Ordering::Relaxed)),
    );
    interaction_ok &= menu_closed;

    let alt_point = (note_start.0 + 980, note_start.1 + 520);
    let ours_before = MENU_COUNT.load(Ordering::Relaxed);
    let snapshot_before = windows_snapshot();
    let hit_before = window_at(POINT { x: alt_point.0, y: alt_point.1 });
    let mut menu_evidence = String::new();
    let mut shell_menu = false;

    input_move_absolute(alt_point.0, alt_point.1);
    thread::sleep(Duration::from_millis(120));
    input_key(VK_MENU, false);
    thread::sleep(Duration::from_millis(100));
    input_mouse(MOUSEEVENTF_RIGHTDOWN);
    thread::sleep(Duration::from_millis(60));
    input_mouse(MOUSEEVENTF_RIGHTUP);
    thread::sleep(Duration::from_millis(100));
    input_key(VK_MENU, true);

    let deadline = Instant::now() + Duration::from_secs(4);
    while Instant::now() < deadline {
        let hit = window_at(POINT { x: alt_point.0, y: alt_point.1 });
        let root = GetAncestor(hit.hwnd as HWND, GA_ROOT);
        let root_pid = pid_of(root);
        let menu_owner = alt_menu_owner(desktop);
        let mut new_window = None;
        for window in windows_snapshot() {
            if window.visible
                && window.pid == desktop.shell_pid
                && !snapshot_contains(&snapshot_before, window.hwnd)
                && window.class != "Progman"
                && window.class != "WorkerW"
                && window.class != "Shell_TrayWnd"
                && window.class != "Shell_SecondaryTrayWnd"
                && window.class != "tooltips_class32"
            {
                new_window = Some(window);
                break;
            }
        }
        let hit_is_shell_menu = hit.pid == desktop.shell_pid
            && !is_descendant_of(hit.hwnd as HWND, desktop.root)
            && hit.class != "tooltips_class32";
        menu_evidence = format!(
            "hit={} pid={} root={} root_pid={} menu_owner=0x{:x} new_shell_window={}",
            hit.class,
            hit.pid,
            class_of(root),
            root_pid,
            menu_owner as usize,
            new_window
                .as_ref()
                .map(|window| format!("{} title={:?} pid={} rect=({},{})-({},{})", window.class, window.title, window.pid, window.rect.left, window.rect.top, window.rect.right, window.rect.bottom))
                .unwrap_or_else(|| "none".to_string())
        );
        shell_menu = hit_is_shell_menu || !menu_owner.is_null() || new_window.is_some();
        if shell_menu {
            break;
        }
        thread::sleep(Duration::from_millis(120));
    }

    log_event(
        "alt_right",
        &format!(
            "before={} after={} ours_opened_count={} evidence={}",
            hit_before.class,
            summarize_menu_evidence(desktop, POINT { x: alt_point.0, y: alt_point.1 }),
            MENU_COUNT.load(Ordering::Relaxed) - ours_before,
            menu_evidence
        ),
    );
    interaction_ok &= check(
        "alt_right_click_shell_menu",
        shell_menu,
        format!(
            "evidence={} our_menu_count_delta={}",
            menu_evidence,
            MENU_COUNT.load(Ordering::Relaxed) - ours_before
        ),
    );
    let our_menu_did_not_open = MENU_COUNT.load(Ordering::Relaxed) == ours_before;
    interaction_ok &= check(
        "alt_right_bypasses_vanvas_menu",
        our_menu_did_not_open,
        format!(
            "count_before={} count_after={}",
            ours_before,
            MENU_COUNT.load(Ordering::Relaxed)
        ),
    );

    input_key(VK_ESCAPE, false);
    thread::sleep(Duration::from_millis(40));
    input_key(VK_ESCAPE, true);
    thread::sleep(Duration::from_millis(300));
    let hit_after_escape = window_at(POINT { x: alt_point.0, y: alt_point.1 });
    let dismissed = is_descendant_of(hit_after_escape.hwnd as HWND, desktop.root)
        && alt_menu_owner(desktop).is_null();
    if !dismissed {
        input_key(VK_ESCAPE, false);
        thread::sleep(Duration::from_millis(40));
        input_key(VK_ESCAPE, true);
        thread::sleep(Duration::from_millis(300));
    }
    let hit_final = window_at(POINT { x: alt_point.0, y: alt_point.1 });
    let dismissed_final = is_descendant_of(hit_final.hwnd as HWND, desktop.root)
        && alt_menu_owner(desktop).is_null();
    interaction_ok &= check(
        "shell_menu_dismissed",
        dismissed_final,
        format!(
            "hit={} pid={} menu_owner=0x{:x}",
            hit_final.class,
            hit_final.pid,
            alt_menu_owner(desktop) as usize
        ),
    );
    log_event(
        "alt_right",
        &format!(
            "dismissal first={} final={} hit_after_escape={} pid={}",
            dismissed, dismissed_final, hit_after_escape.class, hit_after_escape.pid
        ),
    );

    SetCursorPos(cursor_before.x, cursor_before.y);
    log_event(
        "cursor",
        &format!(
            "restored to ({},{})",
            cursor_before.x, cursor_before.y
        ),
    );

    finish_tests(if interaction_ok { 0 } else { 4 });
}

unsafe fn cleanup(
    host: HWND,
    proxy: HWND,
    hook: HHOOK,
    desktop: &Desktop,
) -> bool {
    ACTIVE.store(false, Ordering::Relaxed);
    if !hook.is_null() {
        UnhookWindowsHookEx(hook);
        log_event("cleanup", "mouse hook removed");
    }
    let mut ok = true;
    if !is_null(proxy) && IsWindow(proxy) != 0 {
        DestroyWindow(proxy);
    }
    ok &= check(
        "cleanup_proxy_removed",
        is_null(proxy) || IsWindow(proxy) == 0,
        "focus proxy destroyed",
    );
    if !is_null(host) && IsWindow(host) != 0 {
        DestroyWindow(host);
    }
    ok &= check(
        "cleanup_host_removed",
        is_null(host) || IsWindow(host) == 0,
        "host surface destroyed",
    );
    release_render_target();
    ok &= check(
        "cleanup_render_target_released",
        RENDER.lock().map(|guard| guard.is_none()).unwrap_or(false),
        "offscreen DIB and memory DC released",
    );
    ok &= check(
        "cleanup_no_orphan_child",
        find_descendant_class(desktop.root, HOST_CLASS).is_none(),
        "no Vanvas host window remains under the desktop root",
    );
    ok &= check(
        "cleanup_defview_intact",
        IsWindow(desktop.defview) != 0,
        format!("DefView 0x{:x} still exists", desktop.defview as usize),
    );
    ok &= check(
        "cleanup_root_intact",
        IsWindow(desktop.root) != 0 && IsWindowVisible(desktop.root) != 0,
        format!(
            "desktop root 0x{:x} still visible",
            desktop.root as usize
        ),
    );
    ok
}

fn write_report(path: &Option<PathBuf>, mode: Mode, os: &str) -> std::io::Result<()> {
    let Some(path) = path else {
        return Ok(());
    };
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut file = fs::File::create(path)?;
    writeln!(file, "Vanvas desktop-host POC report")?;
    writeln!(file, "timestamp_epoch_ms={}", epoch_ms())?;
    writeln!(file, "os={}", os)?;
    writeln!(file, "mode={:?}", mode)?;
    writeln!(file, "pid={}", std::process::id())?;
    writeln!(file)?;
    writeln!(file, "== events ==")?;
    if let Ok(events) = EVENTS.lock() {
        for event in events.iter() {
            writeln!(file, "{}", event)?;
        }
    }
    writeln!(file)?;
    writeln!(file, "== checks ==")?;
    let (mut pass, mut fail, mut skipped) = (0, 0, 0);
    if let Ok(checks) = CHECKS.lock() {
        for item in checks.iter() {
            match item.status {
                "PASS" => pass += 1,
                "FAIL" => fail += 1,
                _ => skipped += 1,
            }
            writeln!(
                file,
                "{} {} — {}",
                item.status, item.name, item.detail
            )?;
        }
    }
    writeln!(file)?;
    writeln!(
        file,
        "summary pass={} fail={} skip={} exit_code={}",
        pass,
        fail,
        skipped,
        FINAL_RESULT.load(Ordering::Relaxed)
    )?;
    Ok(())
}

fn parse_args() -> (Mode, Option<PathBuf>, u64) {
    let mut mode = Mode::Human;
    let mut report = None;
    let mut duration = 120u64;
    let args: Vec<String> = env::args().skip(1).collect();
    let mut index = 0;
    while index < args.len() {
        match args[index].as_str() {
            "--self-test" => mode = Mode::SelfTest,
            "--probe" => mode = Mode::Probe,
            "--report" => {
                index += 1;
                if index < args.len() {
                    report = Some(PathBuf::from(&args[index]));
                }
            }
            "--duration" => {
                index += 1;
                if index < args.len() {
                    duration = args[index].parse().unwrap_or(120);
                }
            }
            "--help" | "-h" => {
                println!(
                    "vanvas-desktop-host-poc [--self-test] [--probe] [--report PATH] [--duration SECONDS]"
                );
                std::process::exit(0);
            }
            other => eprintln!("unknown argument: {}", other),
        }
        index += 1;
    }
    (mode, report, duration)
}

fn main() {
    let (mode, report_path, duration) = parse_args();
    unsafe {
        SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
    log_event(
        "start",
        &format!(
            "vanvas-desktop-host-poc pid={} mode={:?}",
            std::process::id(),
            mode
        ),
    );

    let os = unsafe { os_description() };
    log_event("os", &os);

    let desktop = unsafe { detect_desktop(!matches!(mode, Mode::Probe)) };
    let desktop = match desktop {
        Ok(desktop) => desktop,
        Err(error) => {
            record("FAIL", "desktop_layout", error);
            log_event("fatal", "could not detect a supported desktop layout");
            FINAL_RESULT.store(2, Ordering::Relaxed);
            let _ = write_report(&report_path, mode, &os);
            std::process::exit(2);
        }
    };
    unsafe { log_hierarchy(&desktop) };
    if matches!(mode, Mode::Probe) {
        log_event("probe", "hierarchy only; no windows were created");
        let _ = write_report(&report_path, mode, &os);
        std::process::exit(0);
    }

    DESKTOP_ROOT.store(desktop.root as isize, Ordering::Relaxed);
    DEFVIEW.store(desktop.defview as isize, Ordering::Relaxed);
    ICON_LIST.store(
        desktop.listview.map(|h| h as isize).unwrap_or(0),
        Ordering::Relaxed,
    );
    ICONS_VISIBLE.store(desktop.icons_visible, Ordering::Relaxed);

    unsafe {
        let host_class = wide(HOST_CLASS);
        let proxy_class = wide(PROXY_CLASS);
        register_window_class(&host_class, Some(host_proc));
        register_window_class(&proxy_class, Some(proxy_proc));

        let host = match create_surface(&desktop) {
            Ok(host) => host,
            Err(error) => {
                record("FAIL", "surface_created", error);
                FINAL_RESULT.store(3, Ordering::Relaxed);
                let _ = write_report(&report_path, mode, &os);
                std::process::exit(3);
            }
        };
        HOST.store(host as isize, Ordering::Relaxed);
        check("surface_created", true, format!("host=0x{:x}", host as usize));

        if let Err(error) = init_render_target(host) {
            record("FAIL", "render_target_created", error);
            DestroyWindow(host);
            FINAL_RESULT.store(3, Ordering::Relaxed);
            let _ = write_report(&report_path, mode, &os);
            std::process::exit(3);
        }
        check(
            "render_target_created",
            true,
            "DIB, D3D11 device, DXGI swap chain, and D2D target created",
        );

        let mut rendered = render_surface(host);
        for _ in 1..5 {
            if rendered {
                break;
            }
            thread::sleep(Duration::from_millis(120));
            rendered = render_surface(host);
        }
        if !rendered {
            record(
                "FAIL",
                "surface_composited",
                "D2D/DXGI presentation failed; see render events".to_string(),
            );
            release_render_target();
            DestroyWindow(host);
            FINAL_RESULT.store(3, Ordering::Relaxed);
            let _ = write_report(&report_path, mode, &os);
            std::process::exit(3);
        }
        check(
            "surface_composited",
            true,
            "DIB uploaded to the DXGI swap chain and presented through D2D",
        );

        let proxy = match create_focus_proxy() {
            Ok(proxy) => proxy,
            Err(error) => {
                record("FAIL", "focus_proxy_created", error);
                release_render_target();
                DestroyWindow(host);
                FINAL_RESULT.store(3, Ordering::Relaxed);
                let _ = write_report(&report_path, mode, &os);
                std::process::exit(3);
            }
        };
        PROXY.store(proxy as isize, Ordering::Relaxed);

        let module = GetModuleHandleW(null());
        let hook = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_hook), module, 0);
        if hook.is_null() {
            record("FAIL", "mouse_hook_installed", "SetWindowsHookExW failed".to_string());
            release_render_target();
            DestroyWindow(proxy);
            DestroyWindow(host);
            FINAL_RESULT.store(3, Ordering::Relaxed);
            let _ = write_report(&report_path, mode, &os);
            std::process::exit(3);
        }
        check("mouse_hook_installed", true, "WH_MOUSE_LL installed on the UI thread");
        refresh_icon_rects(&desktop);
        ACTIVE.store(true, Ordering::Relaxed);
        READY.store(true, Ordering::Relaxed);
        SetTimer(host, 1, duration.saturating_mul(1000) as u32, None);
        log_event(
            "ready",
            &format!(
                "surface ready; watchdog={}s; run mode={:?}",
                duration, mode
            ),
        );

        if matches!(mode, Mode::SelfTest) {
            std::thread::spawn(move || {
                let desktop = match detect_desktop(false) {
                    Ok(desktop) => desktop,
                    Err(error) => {
                        check("desktop_layout_recheck", false, error);
                        finish_tests(2);
                        return;
                    }
                };
                self_test(&desktop, hwnd_from(&HOST), hwnd_from(&PROXY));
            });
        }

        let mut message: MSG = zeroed();
        loop {
            let result = GetMessageW(&mut message, null_mut(), 0, 0);
            if result <= 0 {
                break;
            }
            TranslateMessage(&message);
            DispatchMessageW(&message);
        }

        let cleanup_ok = cleanup(host, proxy, hook, &desktop);
        if !cleanup_ok && FINAL_RESULT.load(Ordering::Relaxed) == 0 {
            FINAL_RESULT.store(5, Ordering::Relaxed);
        }
        if WATCHDOG_FIRED.load(Ordering::Relaxed) && FINAL_RESULT.load(Ordering::Relaxed) == 0 {
            FINAL_RESULT.store(0, Ordering::Relaxed);
        }
        log_event(
            "exit",
            &format!(
                "result={} watchdog={}",
                FINAL_RESULT.load(Ordering::Relaxed),
                WATCHDOG_FIRED.load(Ordering::Relaxed)
            ),
        );
        let _ = write_report(&report_path, mode, &os);
        std::process::exit(FINAL_RESULT.load(Ordering::Relaxed));
    }
}
