# Desktop surface: Phase 0 POC and Phase 1 integration

Last updated: 2026-10-27
Status: Phase 0 complete and verified on this machine. Phase 1 is implemented in
the production app and verified for attach, input, lifecycle, safe mode and
simulated window loss. A real Explorer restart, monitor/DPI changes and the
rebuilt release smoke test were deferred at the user's request during a study
session; they are listed as unverified rather than passed.

This document records the isolated native experiment required before changing the
Underlay application, then the production integration that followed it. The Phase 0
goal was to prove, on the actual OS build, that an editable native surface can
live between the wallpaper and the desktop icons, that Explorer continues to own
the icons/taskbar/shell, and that the surface can be removed cleanly. Phase 1
reparents the real Tauri/WebView2 canvas instead of building a second surface.

Phase 0 source: `experiments/desktop-host/` (one Rust binary, `src/main.rs`, plus
reconnaissance and wrapper scripts). Phase 1 native source:
`src-tauri/src/desktop_surface.rs`. Evidence: `artifacts/poc/` and
`artifacts/phase1/` (ignored by git).

## 1. Test environment

- Windows 10.0 build 26300 (Windows 11 24H2-era "raised desktop" composition).
- Primary display 1920x1080, per-monitor-v2 DPI awareness.
- One desktop icon layout with 81 items.
- Explorer owns `Progman`, `SHELLDLL_DefView`, `SysListView32`, the taskbar, and
  the shell menu.
- POC storage/build: `build/poc-target` on `D:`; no system files, registry, or
  shell settings were modified.

## 2. Actual window hierarchy

Observed by `experiments/desktop-host/recon/*.ps1` and logged at every POC
start:

```text
Progman (0x1016c)
  style=0x96000000  ex=0x00200080 (WS_EX_NOREDIRECTIONBITMAP)
  rect=(0,0)-(1920,1080)
  ├─ SHELLDLL_DefView (0x20164)
  │    ex=0x00080000 (WS_EX_LAYERED), rect=(0,0)-(1920,1080)
  │    └─ SysListView32 (0x10182)  [hidden; 81 icons]
  │         └─ SysHeader32 (0x10180) [hidden]
  └─ WorkerW (0x330a0a)
       style=0x58000000, ex=0x00000000
       rect=(0,0)-(1920,1080)
```

Key facts:

- This build does **not** use the classic two-`WorkerW` layout where a WorkerW
  sits above DefView and the wallpaper is behind everything. The desktop view is
  layered and parented directly to Progman, with a WorkerW sibling below it.
- `WorkerW` 0x330a0a was already present. A prior investigation had sent the
  undocumented `0x052C` message; Explorer spawned this WorkerW. The POC noted
  `workerw_spawned=false` because it did not send the message itself. The window
  is a benign shell artifact and disappears on Explorer restart. The Phase 1
  integration deliberately does send `0x052C`, but only when no WorkerW child
  exists (the likely state after an Explorer restart), once per attach, through
  `SendMessageTimeoutW` with a one-second timeout and a 700 ms settle wait. It
  does not inject into Explorer and does not modify shell settings. This bounded
  fallback has not yet been exercised by a real Explorer restart; see section 12.
- `GetWindow(worker, GW_HWNDPREV) == DefView`, so a child of WorkerW placed at
  the top of that sibling stack renders under DefView (and therefore under the
  icons) but above the wallpaper.
- `WS_EX_NOREDIRECTIONBITMAP` on Progman plus the layered DefView is what makes
  naive painting invisible: the raised desktop is composed by DWM from a
  different surface, not from classic child-window redirection bitmaps.

## 3. Strategies attempted

### 3.1 GDI painting into a child of WorkerW — rejected

The first host was a plain `WS_CHILD` of WorkerW. `WM_PAINT` arrived and GDI
calls returned success, but sampled screen pixels stayed wallpaper. No error was
reported, which is the trap: the API contract succeeds while DWM ignores the
redirection bitmap on this raised-desktop build. Evidence is in the earlier POC
runs (`artifacts/poc/poc-report-20261026-2253*.txt`).

### 3.2 `UpdateLayeredWindow(ULW_OPAQUE)` — rejected

The host was made layered and painted through an offscreen 32-bpp DIB with
`UpdateLayeredWindow`. Again calls succeeded (`surface_pixels_visible` failed on
the actual screen samples), so the surface was not composited under the layered
DefView. Conclusion: neither GDI child painting nor a layered child is a viable
renderer on this hierarchy.

### 3.3 DXGI flip-model swap chain + Direct2D — accepted

Working path:

1. Create a top-down 32-bpp GDI DIB and render the scene into it with GDI
   (background, grid, header, sticky note, text, border, selection).
2. Create a D3D11 device/context (`D3D11_CREATE_DEVICE_BGRA_SUPPORT`), obtain
   `IDXGIDevice`, its adapter, and `IDXGIFactory2`.
3. Create a flip-model swap chain for the host HWND:
   `DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL`, `BufferCount = 2`,
   `DXGI_FORMAT_B8G8R8A8_UNORM`, `DXGI_SCALING_STRETCH`,
   `DXGI_ALPHA_MODE_IGNORE`, `DXGI_SWAP_CHAIN_FLAG` default.
4. Create a D2D1 factory/device/context and a D2D target bitmap wrapping the
   swap-chain back buffer; also create a D2D bitmap from the DIB pixels
   (`D2D1_BITMAP_PROPERTIES` with premultiplied alpha and 96 DPI).
5. Per frame: `CopyFromMemory` the DIB into the D2D bitmap, `BeginDraw`,
   `Clear`, `DrawBitmap`, `EndDraw`, present with
   `Present(1, DXGI_PRESENT(0))` vsync-limited.
6. Fallback path exists for `DXGI_SWAP_EFFECT_DISCARD` with `BufferCount = 1`
   if the flip-model creation fails; it was implemented but not needed here.

Result: exact pixels on screen (for example `(1500,700) = rgb(16,21,34)` and
`(1600,900) = rgb(25,35,56)`), a real screenshot with the canvas visible behind
desktop icons, and no continuous CPU spin while idle because presentation is
event-driven/vsync-limited and the POC renders on demand.

Important constraint discovered: DXGI swap chains cannot present into a layered
window, so the host must be a plain child (no `WS_EX_LAYERED`). The separate
hidden focus proxy may remain layered.

## 4. Host placement and input

### 4.1 Host window

- `WS_CHILD` of WorkerW, no layered style, `HWND_TOP`.
- Full-screen at the primary display rect in the POC; production must iterate
  monitors and create one surface per display (or a correctly clipped surface per
  monitor) rather than one primary-only window.
- Verified: `GetParent(host) == WorkerW`,
  `GetWindow(WorkerW, GW_HWNDPREV) == DefView`, screen hits over empty canvas
  resolve to DefView (with icons visible) or Projman-path DefView (icons hidden),
  and the taskbar remains topmost and clickable.

### 4.2 Mouse routing

A `WH_MOUSE_LL` hook is installed **only while the POC surface is active** on
the UI thread and removed on exit. Behavior:

- Left down/move/up: if the cursor is over a desktop icon, the event passes
  through to Explorer (icon selection/launch/drag preserved). Otherwise the
  events are swallowed and replayed to the surface; the POC tracks click and
  drag state and paints the note.
- Right down/up: without Alt, the event is swallowed and the POC shows its own
  `TrackPopupMenuEx` menu. With Alt held, the event passes through and Explorer
  shows the real shell context menu (verified as a shell-owned popup).
- No permanent hook remains; no global input capture beyond the active surface
  session.

### 4.3 Icon geometry

- UI Automation did **not** expose desktop listview children on this build:
  `AutomationElement.FromHandle(SysListView32)` returned a `FolderView`/list
  element with 0 children; the raw walker also returned 0.
- Working read-only method: cross-process `LVM_GETITEMCOUNT` and
  `LVM_GETITEMRECT` on `SysListView32`. The POC opens Explorer's process with
  `PROCESS_VM_OPERATION | PROCESS_VM_READ | PROCESS_VM_WRITE | PROCESS_QUERY_INFORMATION`,
  allocates 16 bytes remotely, seeds/writes a zeroed `RECT`, sends
  `LVM_GETITEMRECT`, reads the `RECT`, maps it with `ClientToScreen`, and adds a
  small margin for the icon label. It is read-only with respect to Explorer's
  data (only the scratch buffer is written), and the remote allocation is freed.
- Verified: 81 visible icon rectangles, item 0 at client `(0,5)-(76,63)`.
- Failure policy: if icons are visible but geometry cannot be read, the POC
  passes all input through to Explorer (the canvas is not editable) rather than
  risking dead icons. This is a required production fallback.

### 4.4 Keyboard focus

DefView is layered above the surface, so clicking the host does not naturally
give it keyboard focus. The POC creates a hidden layered proxy window on the UI
thread, uses `AttachThreadInput(ExplorerThread, POCThread)`,
`SetForegroundWindow(proxy)`, and `SetFocus(proxy)`, then receives `WM_CHAR` on
the proxy and forwards it to the surface state. Verified: typing `k` reached the
surface while the proxy held foreground, with Explorer's `Focus` reported as 0.
This proves the mechanism; production must integrate it with WebView2 focus and
IME rather than the POC's toy key handling.

### 4.5 Icon visibility for tests

- Showing/hiding icons uses `WM_COMMAND 0x7402` to DefView (the shell's own
  "show desktop icons" command), only inside the wrapper, with the previous
  state recorded and restored in a `finally` block.
- The wrapper waits for `LVM_GETITEMCOUNT > 0` after showing icons so the POC
  does not snapshot stale icon state.
- This is a test-only mechanism; production never calls it.

## 5. Verification performed

Two self-test runs on build 26300:

- Icons visible: **24 pass, 0 fail, 0 skip, exit 0**
  (`artifacts/poc/poc-report-20261026-231159.txt`)
- Icons hidden: **23 pass, 0 fail, 1 skip, exit 0**
  (`artifacts/poc/poc-report-20261026-231205.txt`; the skip is the icon
  pass-through check because no icons were visible)

Checks cover:

- hierarchy detection, raised-desktop strategy, WorkerW placement below DefView;
- host creation, DXGI/D2D target creation, composited pixels at four samples;
- taskbar on top, desktop exposure and z-order;
- icon click pass-through (first icon, canvas click count stays 0, no new app
  window);
- canvas left click/drag routed to the surface, note moved by exactly (120,60);
- keyboard focus and a character delivered to the surface;
- canvas right-click opening the POC menu and dismissing it;
- Alt+right-click bypassing the POC and opening Explorer's real shell menu, then
  dismissed with Escape;
- cleanup: hook removed, proxy and host destroyed, no orphan child, DefView and
  Progman intact, render resources released, cursor restored, desktop exposure
  and foreground restored by the wrapper.

Visual evidence:

- `artifacts/poc/dxgi-surface.png` — surface with grid, header, note; taskbar
  visible; icons hidden.
- `artifacts/poc/dxgi-surface-icons.png` — the same surface behind real desktop
  icons with labels.

Idle behavior was observed during human-mode runs: presentation is vsync-limited
and event-driven, not a busy loop. Production idle CPU/memory still must be
measured; no production number exists yet.

## 6. Cleanup and residual state

On normal exit or watchdog timeout the POC:

1. Removes the low-level mouse hook.
2. Destroys the hidden focus proxy.
3. Destroys the host and its child resources.
4. Releases D2D/DXGI/DIB objects and the D3D device.
5. Restores the cursor position and foreground window (wrapper).
6. Leaves WorkerW, DefView, SysListView32, Progman, taskbar, and icons intact.

Residual artifacts from the earlier investigation:

- WorkerW `0x330a0a` exists because an earlier probe sent `0x052C`. It is a
  benign empty shell window, survives POC exit, and is removed by restarting
  Explorer. It is not created or modified by the POC self-test. No shell
  configuration or registry state was changed.
- Test-only icon visibility toggles are restored; if a wrapper is killed before
  `finally`, the icons remain in the last state. Production must never toggle
  icons.

## 7. Limitations and unknowns

- Only one monitor and one DPI scale were exercised (1920x1080 at 100%).
  Mixed-DPI and multi-monitor placement remain unverified.
- The POC paints a static toy scene with GDI; it does not embed WebView2 or
  Excalidraw. Text input is a single `WM_CHAR`, not a full editor or IME.
- Icon geometry read requires Explorer process access; antivirus, protection
  settings, or a future shell build may block it. The safe fallback (pass input
  through) is implemented, but the resulting non-editable state must be surfaced
  to the user.
- The undocumented raised-desktop composition behavior may change in future
  Windows builds. Detection and fallback are mandatory.
- The POC uses a low-level mouse hook. A production version should keep the hook
  scope as narrow as possible (only while the desktop surface is active), avoid
  swallowing anything over icons, and remove it on every lifecycle path.
- No WebView2 reparenting, Chromium input forwarding, IME, accessibility, or
  full Excalidraw interaction has been proven yet.

## 8. License study

- **Lively Wallpaper**: GPL-3.0. Only behavior and public documentation were
  studied; no source was copied or linked. A GPL-3.0 host cannot be incorporated
  into this MIT/Apache-oriented codebase.
- **Wallpaper Engine**: proprietary. No source or binaries were used; only
  observable behavior was considered.
- The POC itself declares `MIT OR Apache-2.0` and uses crates under permissive
  licenses (`windows`, `windows-sys`). A full dependency audit for production
  additions is still required in `docs/DEPENDENCY_AUDIT.md`.

## 9. Phase 1 direction

The next step is not to build a second whiteboard. The production plan is to
reparent the existing Tauri main window (its WebView2 child included) under the
WorkerW while in desktop-canvas mode, preserving the same Excalidraw instance,
storage, and UI. Alternatives considered:

- A second WebView2 composition controller in native code (`ICoreWebView2CompositionController`)
  would require a separate webview and a new IPC bridge to the React app,
  duplicating engine state and input handling. Rejected for now.
- A native renderer would violate the "one engine" requirement.

Open Phase 1 questions to answer with a bounded spike before committing to the
reparent approach:

1. Does WebView2 continue to render correctly when its host Tauri HWND is
   reparented under WorkerW as a plain child, and does the swap chain composite
   under DefView on this build?
2. Can mouse input be forwarded to the WebView2/Chromium child reliably
   (client-coordinate hit testing, capture during drag, wheel, double-click),
   while icon regions pass through to Explorer?
3. Can keyboard focus be moved to the WebView2 without breaking Explorer's
   shell interactions, including IME and text editing?
4. How does the window behave across Explorer restart, monitor changes, sleep,
   and DPI changes, and how is it restored to a normal window on exit?
5. Does the existing Tauri close/save handshake still work when the window is a
   child of WorkerW?

No production behavior has been changed yet. The current application still uses
its verified always-on-bottom maximized "desktop mode" window until the Phase 1
spike passes.

## 10. Phase 1 spike results (reparent the real canvas)

Date: 2026-10-26. Environment: Windows 11 build 26300, single monitor.
A separate test identity (`experiments/phase1/tauri.phase1.conf.json`,
identifier `com.vanvas.desktop.phase1`, retained from the Vanvas working name)
was used so the user's running Underlay
instance and its single-instance mutex were untouched. The test app used the
normal debug build and a throwaway data root.

### What was proven

1. **Rendering survives reparenting.** The Tauri main window
   (`0x190396`) was child-reparented under the desktop `WorkerW` (`0x330A0A`)
   at its exact screen rectangle. The real Excalidraw page, toolbar, theme, and
   controls kept rendering. Six sampled screen pixels were identical before and
   after reparenting, including the canvas background and UI chrome. No
   screenshot surface was used. Style `0x56000000` / ex-style `0x10` were
   preserved; `SetParent` reported the previous parent as the desktop.
2. **Mouse input can be forwarded.** Posting `WM_MOUSEMOVE` /
   `WM_LBUTTONDOWN` / `WM_LBUTTONUP` to the cross-process
   `Chrome_WidgetWin_1` (`0x1E08E8`, `msedgewebview2.exe`) using
   client coordinates toggled the theme and focused the canvas. A posted
   double-click produced the expected DOM `dblclick` behavior. The target
   window's ex-style is `0x00200000` (`WS_EX_NOREDIRECTIONBITMAP`), which is
   why it composites under the raised desktop.
3. **Keyboard input works after foregrounding the WebView2 child.**
   `SetForegroundWindow(chrome1)` succeeded even while the window was a child
   of WorkerW. Native `keybd_event` presses then reached the page: `7`
   switched Excalidraw to Draw, `8` switched to Text, and typing `hi desk`
   entered real text into the Excalidraw WYSIWYG textarea. `PostMessage`
   `WM_KEYDOWN`/`WM_CHAR` alone does not work; key state must be real.
4. **Foreground can move back to Explorer.** `SetForegroundWindow` on the
   shell's `SHELLDLL_DefView` succeeded from the same helper process,
   confirming that icon clicks (or an explicit restore) can hand focus back to
   the shell. The production design still verifies activation before relying
   on it and falls back to normal-window mode if it fails.
5. **Detach restores everything.** The test window's original parent (`NULL`),
   style, ex-style, and rectangle were restored, the window was shown, and the
   process was terminated. No test window, hook, or registry state remained.
   The desktop hierarchy returned to Progman/DefView with the usual Explorer
   WorkerW windows.

### What this implies for production input routing

The WebView2 window sits *behind* the icon list, so real desktop clicks are
received by Explorer and never reach the canvas. A scoped low-level mouse hook
is therefore required while desktop-canvas mode is active:

- Use `WindowFromPoint` to pass through everything that is not the desktop
  surface (taskbar, Start, notifications, normal windows).
- Read icon rectangles with read-only `LVM_GETITEMRECT` (bounded with
  `SendMessageTimeout`) and pass clicks that start on an icon to the shell, so
  launching and icon drag keep working. Keep passing events until button-up so
  a drag that begins on an icon stays a shell drag.
- Swallow canvas clicks and forward them to `Chrome_WidgetWin_1` via
  `PostMessage`. Forward wheel and hover the same way.
- On canvas mouse-down, activate the WebView2 child (verified above). If
  activation is denied, fall back to passing input through and surface a
  status warning rather than trapping input.
- The hook exists only while the desktop surface is attached and active. It is
  removed on detach, hide, Explorer loss, and process exit. It is never
  installed in normal-window mode. It does not inject into Explorer.
- Right-click over the canvas is forwarded (Excalidraw's context menu on top
  of the board); Alt+right-click is passed through to the real shell menu.

### Still unverified

- Foreground activation from a non-foreground, real user click while Explorer
  is foreground (the spike helper could set foreground, but the production
  process must verify it in situ; a denial path is planned).
- Icon drag, taskbar/Start clicks, Alt+right-click, IME composition, touch and
  pen input, mixed-DPI monitors, multi-monitor placement, sleep/lock, and
  Explorer restart under the reparented configuration.
- Close/save handshake and tray/hotkey behavior while the window is a child of
  WorkerW.

These are implemented next in the native module and covered by automated or
scripted checks where possible. Anything not exercised will be labeled as such
in `docs/FINAL_REPORT.md`.

## 11. Phase 1 production integration

Phase 1 keeps a single canvas engine. The existing Tauri window, including its
WebView2 child, is reparented; no second webview, native renderer, or React state
store exists. Native code lives in `src-tauri/src/desktop_surface.rs`, with
startup and lifecycle wiring in `src-tauri/src/lib.rs`, and page-side status,
context-menu, and wheel handling in `src/App.tsx`, `src/lib/desktop.ts`, and
`src/components/SurfaceHint.tsx`.

### 11.1 Placement and presentation

- `attach` reads the main window handle, saves its style, extended style,
  rectangle, and zoomed state, hides it, strips the frame, applies
  `WS_CHILD | WS_CLIPCHILDREN`, reparents it to the desktop `WorkerW`, positions
  it at the primary display rectangle, and shows it with `SW_SHOWNOACTIVATE`.
- The canvas host is placed at the top of the WorkerW child stack, below the
  sibling `SHELLDLL_DefView`, so it renders below desktop icons and above the
  wallpaper.
- The normal window is not shown during startup canvas mode: the page is created
  hidden, then attached after the WebView2 composition host appears
  (`attach_when_ready`, 20 s bound). This avoids an editor flash and taskbar
  entry.
- `detach` hides and unparents the window, restores the saved style, rectangle,
  and zoom state, shows the normal window, stops the mouse hook, hides the focus
  proxy, and re-emits status.
- The legacy always-on-bottom desktop mode is retained as a fallback and is
  mutually exclusive with the desktop canvas. Tauri commands reject legacy
  desktop-mode and click-through changes while the canvas is attached.

### 11.2 Input routing

- A `WH_MOUSE_LL` hook is installed only while the canvas is attached and
  interactive, on its own message-loop thread. It is removed on detach, pause,
  window loss, safe mode, and process exit.
- `WindowFromPoint` classifies each event. Clicks over the taskbar, Start,
  notifications, ordinary app windows, and other shell windows pass through
  unchanged. Clicks over empty desktop canvas are swallowed and posted to the
  WebView2 host. Clicks over a desktop icon pass through to Explorer, including
  the rest of a drag that began on an icon.
- Empty-canvas hit testing uses the desktop list view. Icon rectangles come from
  documented Shell COM (`IFolderView2`) on a worker thread, refreshed after shell
  icon interactions. If geometry cannot be read, all input passes through to
  Explorer and the UI reports that clicking icons is not intercepted.
- Mouse-down on canvas activates the WebView2 host through the focus proxy (see
  below) and forwards button, move, wheel, and double-click input. If activation
  is denied, the native side raises a warning; input is not trapped.
- A normal right-click on empty canvas becomes an Underlay context menu rendered by
  the page. Right-click on a canvas element is left to Excalidraw's element
  context menu. Alt+right-click is passed to the real Windows 11 shell menu.
- Chromium drops posted `WM_MOUSEWHEEL` when `WindowFromPoint` resolves the
  layered DefView above the canvas. The native hook therefore emits
  `underlay://desktop-wheel` with client coordinates and modifier state; the page
  dispatches a synthetic pointer-move and wheel at the element under the cursor.
  Verified pan and Ctrl+zoom required this bridge; the events are untrusted by
  construction and are not a substitute for trusted input.
- A hidden 1×1 layered top-level proxy window owns the foreground input queue.
  The proxy forwards `WM_KEYDOWN`/`WM_KEYUP` to the WebView2 host and reasserts
  focus before each keydown. Clicking a desktop icon or an ordinary app can take
  foreground away; the next canvas mouse-down reacquires it.
- `Ctrl+Alt+X` toggles canvas interactivity. When paused, the hook passes every
  event through, the proxy is hidden, and the hint says how to resume. It does
  not apply the legacy click-through styles while the canvas is attached.

### 11.3 Startup, safe mode, and recovery

- Settings gain `startupSurface`: `window` (default), `tray`, or `canvas`.
  `--autostart` starts quietly in the tray unless `canvas` is selected. Enabling
  launch at login is still an explicit user setting; the default is off.
- `--safe-mode` or `UNDERLAY_SAFE_MODE` disables the desktop canvas for that
  process, forces the normal window, and makes `attach_desktop_surface` return a
  clear error. Safe mode never installs the mouse hook.
- The app keeps running when the attached window is destroyed. Tauri's
  `WindowEvent::Destroyed` triggers a recovery thread that recreates the hidden
  window from the main-window config, waits for the old label to disappear,
  builds the replacement, and retries `attach` for up to 40 seconds. Failure
  shows the normal window (or stays in the tray when appropriate) with an error.
- Detach is the normal-window fallback at any time (`Ctrl+Alt+B`,
  `Ctrl+Alt+W`, tray, the surface hint, or Settings). Quit performs a close/save
  handshake before shutdown, then removes the hook, proxy, and host state.
- When no `WorkerW` child exists (the expected state after an Explorer restart),
  `attach` sends the undocumented `0x052C` message to `Progman` once through
  `SendMessageTimeoutW` (1 s), waits 700 ms, and re-enumerates. This is the only
  undocumented shell interaction in the product; it is timeout-bounded and does
  not touch registry or shell configuration. It has not yet been exercised by a
  real Explorer restart in the final build.

### 11.4 Presentation details

- Default board background is the dark `#101522` "Night" canvas; dark UI chrome
  uses `#111827`, cool periwinkle/cyan accents, muted sticky palettes, and subtle
  borders. Light theme and all five board backgrounds remain available.
- The surface hint sits at the bottom of the desktop canvas and offers Boards,
  Pause, and Window actions without showing the normal top bar. Right-click menu
  actions cover sticky note, highlighter, draw, text, boards, settings, return to
  window, and hide.

## 12. Phase 1 verification status

Verified in this session on Windows build 26300, single 1920×1080 display:

- **Build and static checks:** TypeScript typecheck and ESLint clean; 35 Vitest
  tests and 15 Rust tests passing; production frontend build succeeded.
- **Existing suites:** 47 browser E2E checks passed after the desktop-canvas
  changes and again after the Underlay rename; 22 real Tauri/WebView2 desktop E2E
  checks passed before the rename and were not re-run. The release executable was
  rebuilt without warnings under the Underlay identity on 2026-10-27 as
  `underlay.exe` (26,641,920 bytes, SHA-256
  `22f9b816095e643dbd62f743368c8f87e8ff1b87a17d1774707ebcf65e6f1c64`); its
  packaged smoke test was deferred. The NSIS installer was rebuilt locally as
  `Underlay_0.1.0_x64-setup.exe` and was neither installed nor smoke-tested.
- **Startup:** with `startupSurface=canvas` and `--autostart`, the window stayed
  hidden while a PowerShell watcher sampled visible top-level windows from 300 ms
  to 4.5 s; no editor window appeared and foreground stayed with Explorer. The
  canvas attached in roughly 1–2 s, reported `interactive=true`, and icon
  geometry became ready.
- **Shell coexistence:** 83 desktop icons stayed visible and selectable; the
  taskbar, Start, search, and a launched Notepad window worked above the canvas;
  the canvas remained behind the icons.
- **Lifecycle:** detach restored a visible normal window; reattach hid it and
  kept the icons; the debug `simulate_window_loss` destroyed the window, the
  replacement was rebuilt and reattached, board content was restored, and no
  editor window flashed.
- **Safe mode:** `--safe-mode` kept the normal window visible, reported the
  surface disabled, and refused to attach.
- **Cleanup:** quitting removed the focus proxy and app process, left no
  top-level Chrome window, and left the icon list visible with 83 items. Icon
  visibility was restored with the shell's own menu after an earlier test left it
  hidden.
- **Idle measurement (20 s sample):** canvas mode used 8.91% total CPU across the
  app and WebView2 processes and 448.3 MB working set; normal-window mode used
  7.26%. The difference was not surface-specific; this is a rough sample, not a
  release budget.

Implemented but **not verified in the final build**:

- A real Explorer restart. `scripts/desktop-surface-e2e.mjs` contains an opt-in
  phase (`UNDERLAY_TEST_EXPLORER_RESTART=1`) that kills and restarts Explorer,
  records folder paths, waits for reattachment, checks icons and board content,
  and verifies no flash or foreground theft. It was not run because the user
  asked to stop desktop interaction for a study session. The same script's
  startup/attach/detach/window-loss/safe-mode checks were also authored but not
  executed as a suite; the manual checks above used ad-hoc PowerShell and CDP.
- Monitor removal/arrangement, mixed DPI, sleep/lock/unlock, and wallpaper
  conflicts. Only one monitor at 100% was exercised.
- IME composition, touch/pen, icon drag, Alt+right-click in the final build, and
  the full real-user foreground-activation path. The Phase 0 POC verified icon
  pass-through, canvas drag, keyboard delivery, the native right-click menu, and
  the real Alt+right-click shell menu; the Phase 1 implementation preserves those
  paths but the final build was not re-run through them after the last lifecycle
  changes.
- Release executable smoke test. The executable and installer hashes are recorded
  above and in `docs/FINAL_REPORT.md`; both were built after the final lifecycle
  changes but not exercised. The old pre-rename `Vanvas_0.1.0_x64-setup.exe`
  predates the desktop canvas and must not be distributed as a desktop-canvas
  build.

## 13. Phase 1 risks and limits

- The surface depends on the raised-desktop hierarchy and on `DefView` remaining
  above `WorkerW`. A future shell build can change this; detection failure falls
  back to the normal window, and the error is logged and surfaced.
- Only the primary display is covered. Multi-monitor production placement needs
  one host per display or a correctly clipped surface, and has not been built.
- The mouse hook is global while active by nature of `WH_MOUSE_LL`; it is scoped
  in time and passes non-canvas events through, but it is still a global hook.
  The optional `Ctrl+Alt+X` pause and the automatic removal paths limit exposure.
- The wheel bridge dispatches untrusted DOM events. Excalidraw accepts them for
  pan/zoom on this build; a future Excalidraw version may reject synthetic wheel
  input.
- Icon geometry depends on Shell COM access. Protected folders, a future shell,
  or antivirus may block it; the fallback passes input through and the UI warns
  that icon clicks are not intercepted.
- The focus proxy can fail to acquire foreground when Windows denies activation.
  The warning is surfaced, and detach returns to the normal window; keyboard
  editing in that state is not guaranteed.
- WebView2 memory/CPU and Excalidraw rendering remain the dominant idle cost;
  the host does not add a busy rendering loop.

