# Desktop surface Phase 0 POC

Last updated: 2026-10-26
Status: Phase 0 complete and verified on this machine. Production integration has
not started.

This document records the isolated native experiment required before changing the
Vanvas application. The goal was to prove, on the actual OS build, that an
editable native surface can live between the wallpaper and the desktop icons,
that Explorer continues to own the icons/taskbar/shell, and that the surface can
be removed cleanly. The POC is deliberately separate from the Tauri app and does
not touch board data or the production window.

Source: `experiments/desktop-host/` (one Rust binary, `src/main.rs`, plus
reconnaissance and wrapper scripts). Evidence: `artifacts/poc/` (ignored by git).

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
  is a benign shell artifact and disappears on Explorer restart. No production
  code has sent or will send `0x052C` without a new reversible experiment.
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
