# Underlay — final report

Build: Underlay 0.1.0
Date: 2026-10-27 (IST)
Project root: `D:\Projects\vanvas` (requested `D:\Projects\DesktopCanvas` is a junction to it)
Status: **Desktop canvas implemented; core behavior verified on this machine.**
The real Tauri/WebView2 canvas now reparents behind desktop icons as the primary
desktop presentation, with the normal window and legacy always-on-bottom mode as
fallbacks. Final live checks (real Explorer restart, monitor/DPI, and packaged
release smoke) were deferred at the user's request during a study session and are
reported as unverified, not passed. A release executable and an NSIS installer
were rebuilt under the Underlay identity; neither was installed or smoke-tested.
Nothing was pushed, published, installed, signed, or released.

## Verdict

Automated checks after the Underlay rename pass on the final source; results from
earlier builds are labeled as such:

| Check | Result | Log |
| --- | --- | --- |
| TypeScript (`npm run typecheck`) | clean, after the Underlay rename | `logs/verify-final.log` |
| ESLint (`npm run lint`) | clean, after the Underlay rename | `logs/verify-final.log` |
| Unit tests (Vitest) | **35 passed, 4 files**, after the Underlay rename | `logs/verify-final.log` |
| Rust tests (cargo) | **15 passed**, after the Underlay rename | `logs/verify-final.log` |
| Browser E2E (headless Edge/CDP) | **47 passed, 0 failed**, after the Underlay rename | `logs/verify-browser-e2e.log` |
| Desktop E2E (real Tauri/WebView2 + Win32) | **22 passed, 0 failed on the pre-rename build; not re-run after the rename** | `logs/verify-desktop-e2e.log` |
| Desktop canvas manual lifecycle | **verified subset** (attach, no-flash, icons, detach, simulated recovery, safe mode, cleanup) on the pre-rename build | session evidence; see below |
| Packaged release smoke | **11 passed on the earlier build; not run on the renamed executable or its installer** | `logs/release-smoke.log` |

The final desktop and browser suites executed with the Windows session unlocked,
so the OS-level global-hotkey checks ran and passed, not merely the in-app
command equivalents. The desktop run predates the Underlay identity rename; live
desktop checks are paused by request, so its results were not re-run. The new
opt-in `desktop:surface` suite and its
Explorer-restart phase were authored but not executed; they are not counted as
passing evidence.

## What was built

- **Canvas and editing:** Excalidraw 0.18.1 embedded in React/TypeScript with
  infinite pan/zoom, selection, move, resize, rotate, group/ungroup, duplicate,
  delete, undo/redo, sticky notes, direct text editing, shapes, lines, bound
  arrows, freehand pen, and an Underlay highlighter action.
- **Highlighter:** Excalidraw 0.18.1 has no dedicated highlighter tool. Underlay
  adds a top-bar button and app-menu action that select freedraw and apply a
  24 px, 35%-opacity yellow stroke. Marks are ordinary persisted freedraw
  elements.
- **Persistence and recovery:** debounced autosave, explicit save, atomic writes,
  previous-version backup, rotating snapshots, interrupted-save recovery,
  corrupt-file fallback, close-time save handshake, and delete-to-trash.
- **Boards and files:** multiple boards, rename, duplicate, delete-to-trash,
  board library, Underlay board import/export, Excalidraw scene export, PNG export,
  and native Windows file dialogs.
- **Appearance:** dark bluish-black default (`#101522` Night board, `#111827`
  chrome, periwinkle/cyan accents), light/dark themes, five board backgrounds,
  five muted sticky palettes, and a warm paper/ink/terracotta light theme.
- **Desktop canvas:** the real Tauri window and WebView2 reparent under the
  desktop `WorkerW`, below icons and above the wallpaper, with direct canvas
  editing, Underlay right-click, Alt+right-click shell menu, icon/taskbar/app
  coexistence, a startup surface setting, safe mode, and recovery. The normal
  window and legacy always-on-bottom desktop mode remain fallbacks.
- **Windows presentation:** normal resizable window, desktop canvas behind icons,
  legacy always-on-bottom desktop mode inside the work area (taskbar usable),
  click-through in legacy mode with automatic cleanup, global `Ctrl+Alt+B/D/W/X`
  shortcuts, tray icon, single instance, close-to-tray, and opt-in launch at
  login with a quiet `--autostart` start.
- **Fallbacks and data safety:** browser localStorage preview fallback, versioned
  JSON board format, path/name validation, size limits, logging with rotation,
  and no silent deletion.
- **Identity:** product, binary (`underlay.exe`), bundle identifier
  (`com.underlay.desktop`), tray ID, event names (`underlay://`), focus window
  class, log file, and new storage names use Underlay. Legacy Vanvas boards,
  backups, browser localStorage, `VANVAS_*` environment variables, and a
  pre-rename data folder stay readable and are saved in place.
- **Documentation:** architecture, dependency/license audit, progress, roadmap,
  this report, and README operating instructions.

## Desktop canvas program

The follow-on brief asked for a genuinely editable desktop canvas behind icons,
not an above-icons full-screen window and not routine wallpaper/editor switching.
The implementation keeps the single Excalidraw engine and storage.

- **Phase 0 (isolated POC):** a Rust host in `experiments/desktop-host` proved on
  Windows build 26300 that a DXGI/Direct2D child of `WorkerW` composites below the
  layered `SHELLDLL_DefView` and above the wallpaper. GDI child painting and
  `UpdateLayeredWindow` were tried and do not composite on this raised-desktop
  build. The self-test passed 24/24 checks with icons visible, including exact
  pixels, taskbar z-order, icon pass-through, canvas drag, keyboard delivery,
  Underlay right-click, real Alt+right-click, and clean teardown.
- **Phase 1 (production):** `src-tauri/src/desktop_surface.rs` saves the main
  window's parent/style/rectangle, reparents the existing Tauri window and
  WebView2 child under `WorkerW`, and restores them on detach. No second engine,
  webview, or renderer was added.
- **Input:** a scoped `WH_MOUSE_LL` hook exists only while attached and
  interactive. It passes taskbar/app/icon input through, forwards empty-canvas
  mouse input to the WebView2 host, and treats an icon drag as a shell drag.
  Icon rectangles come from read-only Shell COM (`IFolderView2`) on a worker
  thread. A hidden 1×1 layered proxy owns the foreground queue and forwards
  keyboard input; a native wheel event plus a page-side synthetic wheel bridge
  supplies pan/zoom because Chromium drops posted wheel input above DefView.
  `Ctrl+Alt+X` pauses canvas input; `Ctrl+Alt+B` returns to the normal window.
- **Startup and lifecycle:** `startupSurface` selects Window (default), Tray, or
  Canvas. `--autostart` with Canvas attaches without showing an editor window.
  `--safe-mode` disables the canvas and uses the normal window. Window
  destruction triggers a bounded rebuild and reattach, with the normal window as
  the failure fallback. When no `WorkerW` exists, attach sends the undocumented
  `0x052C` message once with a one-second timeout; it does not modify shell
  settings.
- **Verified manually in this session:** no-flash canvas startup (no visible
  editor window from 300 ms to 4.5 s, foreground stayed with Explorer), attach in
  about 1–2 s, 83 icons visible and selectable, taskbar/Start/search/Notepad
  usable above the canvas, canvas drag and typing, detach/reattach, simulated
  window-loss recovery with board content restored, safe-mode fallback, and quit
  cleanup with no proxy, hook, app process, or top-level Chrome window left.
  Idle 20 s sample: 8.91% total CPU and 448.3 MB working set in canvas mode versus
  7.26% in normal-window mode; the difference was not surface-specific.
- **Not verified:** a real Explorer restart, monitor/DPI changes, sleep/lock,
  IME/touch/pen, icon drag and Alt+right-click after the final lifecycle changes,
  the `desktop:surface` suite, and release smoke on the final executable. These
  are limits, not claims of success. Details and the opt-in restart test are in
  `docs/DESKTOP_SURFACE_POC.md`.

## Foundation and licensing

- Canvas engine: **Excalidraw 0.18.1, MIT** (npm).
- UI: React 18.3.1 (MIT), TypeScript 5.9.3 (Apache-2.0).
- Shell: Tauri 2.12.5 (MIT OR Apache-2.0) with Microsoft WebView2 (proprietary,
  not redistributed).
- Build: Vite 7.3.7 (MIT), Vitest 3.2.7 (MIT), ESLint 9.39.5 (MIT).
- Rust crates: MIT/Apache-2.0 dual licenses only for direct dependencies,
  including the Windows-only `windows` 0.62.2 and `windows-sys` 0.61.2 used by
  the desktop canvas. No GPL/AGPL dependency is used. Lively Wallpaper (GPL-3.0)
  and tldraw (separate license-key/watermark terms) were evaluated and rejected;
  Lively's source was not copied or linked. WorkerW behavior was learned from
  observable Windows behavior and public documentation.
- Full evidence is in `docs/DEPENDENCY_AUDIT.md`.
- **No project license has been declared.** This is a private build. Excalidraw's
  bundled fonts need per-font license notices before any public redistribution.
  The installer is **not code-signed** and must not be publicly distributed as-is.
- The NSIS install mode is `currentUser`; the installer was built but **not run**.

## Verified behavior

Directly exercised by the final automated suites:

- Tauri-backed board creation, autosave to disk, explicit `Ctrl+S`, reload
  restoration, and packaged embedded-frontend loading.
- Sticky creation and in-place text editing, rectangle, arrow, line, pen,
  highlighter, move, resize, duplicate, delete, group/ungroup, undo/redo,
  pan/zoom, and multi-board switching.
- Export of an Underlay board file (content verified) and PNG export (valid PNG
  signature verified); import through a real file chooser; board library, rename/
  create flow, theme toggle and persistence, background persistence, settings.
- Windows hide/show, legacy desktop mode work-area geometry (`1920x1032` in a
  `1920x1080` screen with `1032` work height), taskbar usable, click-through
  extended styles (`WS_EX_TRANSPARENT | WS_EX_LAYERED`), normal-window restore,
  close-to-tray flush, quiet `--autostart` launch hidden in the tray, and global
  hotkey reveal.
- Desktop canvas: no-flash canvas startup, attach/detach, hidden main window,
  83 icons visible and selectable, taskbar/Start/search/Notepad above the canvas,
  canvas drag and typing, simulated window destruction and reattach with board
  content restored, safe-mode fallback, and clean quit with no proxy/hook/app or
  top-level Chrome leftovers.
- Rust store behavior with real temporary folders: atomic round trip, traversal
  and name rejection, previous/backup recovery, pending-save recovery, trash,
  duplicate, import, settings, storage info, and exports.
- No uncaught page or WebView2 exceptions in the final browser and desktop runs;
  the earlier packaged release run also reported none.

Implemented but **not individually automated** in this build (all provided by
Excalidraw and exposed in the UI): rotation by handle, ellipse/diamond tools,
image insertion/paste, text/image clipboard paste, and arrow binding behavior
beyond drawing an arrow. Image export and board import/export were tested.

## Exact commands used

```bash
cd /d/Projects/vanvas
source scripts/env.sh

npm run typecheck
npm run lint
npm test
npm run test:rust
npm run build

# Browser E2E (requires `npm run dev` in another shell):
npm run e2e

# Desktop E2E (requires the dev server and a debug Tauri binary):
npm run dev                         # separate shell
cargo build --manifest-path src-tauri/Cargo.toml
npm run desktop:e2e

# Release executable (production identity), rebuilt in this session:
CARGO_TARGET_DIR=D:/Projects/vanvas/build/tauri-target CARGO_BUILD_JOBS=2 \
  npx tauri build --no-bundle

# Underlay NSIS installer (build only; not installed):
CARGO_TARGET_DIR=D:/Projects/vanvas/build/tauri-target CARGO_BUILD_JOBS=2 \
  npx tauri build --bundles nsis

# Packaged smoke was run on the earlier build, not on the renamed executable:
npm run desktop:smoke

# Desktop canvas lifecycle suite (authored, not executed in this session):
npm run desktop:surface
# Opt-in real Explorer restart (disruptive, explicit):
set UNDERLAY_TEST_EXPLORER_RESTART=1 && npm run desktop:surface
```

`source scripts/env.sh` redirects TEMP/TMP, npm cache, CARGO_HOME,
CARGO_TARGET_DIR, the WebView2 profile, and development data to `D:`.

## Launch and stop

- **Release executable (rebuilt from final source, not smoke-tested):**
  `D:\Projects\vanvas\build\tauri-target\release\underlay.exe`.
  Double-click it, or start it from a terminal. A normal launch presents the
  window unless Settings → “When Underlay starts” is set to Tray or Canvas.
  Packaged builds use `UNDERLAY_DATA_DIR` when set (legacy `VANVAS_DATA_DIR` is
  accepted), otherwise `D:\Underlay` (or an existing `D:\Vanvas` in place),
  otherwise `%LOCALAPPDATA%\Underlay` (or an existing `%LOCALAPPDATA%\Vanvas`).
- **Installer (Underlay identity, built locally on 2026-10-27, not installed):**
  `D:\Projects\vanvas\build\tauri-target\release\bundle\nsis\Underlay_0.1.0_x64-setup.exe`.
  Unsigned and not smoke-tested; it embeds the renamed desktop-canvas build.
- **Installer (pre-rename, built on 2026-10-26, not installed):**
  `D:\Projects\vanvas\build\tauri-target\release\bundle\nsis\Vanvas_0.1.0_x64-setup.exe`.
  It uses the old product identity, predates the desktop canvas, and must not be
  distributed as a current build.
- **Stop:** tray icon → Quit, or the app menu's quit action. Closing the window
  hides it to the tray by default after flushing pending edits. `Ctrl+Alt+B`
  returns from the desktop canvas or hides/shows the normal window; `Ctrl+Alt+W`
  toggles the desktop canvas; `Ctrl+Alt+X` pauses canvas input. Launch at login
  is off unless enabled in Settings. `--safe-mode` starts with the canvas
  disabled.
- The earlier release smoke test used an isolated data root under
  `D:\Projects\vanvas\userdata\release-smoke`; the normal `D:\Underlay` folder was
  not populated by testing. The desktop-canvas lifecycle tests used
  `...\userdata\desktop-surface-e2e` and the phase1 test root.

## Data location and safety

- Packaged: `UNDERLAY_DATA_DIR` (or legacy `VANVAS_DATA_DIR`) → `D:\Underlay`
  (reusing an existing `D:\Vanvas` in place) → `%LOCALAPPDATA%\Underlay` (or an
  existing `%LOCALAPPDATA%\Vanvas`).
- Development: `D:\Projects\vanvas\userdata`; desktop E2E uses
  `D:\Projects\vanvas\userdata\desktop-e2e`; release smoke uses
  `...\userdata\release-smoke`.
- Layout: `boards/`, `backups/`, `trash/`, `logs/`, `exports/`, `settings.json`,
  and `webview2/`.
- Boards are plain versioned JSON (`schemaVersion: 1`), written atomically with a
  previous-version copy. Deletes go to `trash/`; nothing is silently erased.
- Detailed format and recovery order: `docs/ARCHITECTURE.md`.

## Artifacts

| Artifact | Size | SHA-256 |
| --- | --- | --- |
| `build/tauri-target/release/underlay.exe` (Underlay identity, rebuilt from final source; smoke test pending) | 26,641,920 bytes (25.41 MiB) | `22f9b816095e643dbd62f743368c8f87e8ff1b87a17d1774707ebcf65e6f1c64` |
| `build/tauri-target/release/bundle/nsis/Underlay_0.1.0_x64-setup.exe` (Underlay identity, built after the final changes; not installed or smoke-tested) | 18,533,767 bytes (17.68 MiB) | `87c9d27d7807c06d5430d303b6a75eb433d6ffb868a0030bc09e75a3aa97a3de` |
| `build/tauri-target/release/bundle/nsis/Vanvas_0.1.0_x64-setup.exe` (pre-rename, predates desktop canvas) | 18,496,699 bytes (17.64 MiB) | `15714209ada5e3ddc8f86e365071d56d5659e77e26e9ffb16a0c3e5e8469da60` |

Both installers are unsigned (`Get-AuthenticodeSignature` → `NotSigned`) and
neither was installed. The executable and installer were rebuilt without warnings;
their smoke tests were deferred. The pre-rename installer must not be distributed
as a desktop-canvas build. Screenshots: `artifacts/e2e/`, `artifacts/desktop/`,
`artifacts/desktop-release/`, `artifacts/phase1/`. Logs: `logs/`,
`artifacts/phase1/build-release*.log`. All are on `D:` (and excluded from git).

## Disk before and after

- QA baseline before implementation: **C: ~5.0 GiB free, D: ~54 GiB free**.
- During the original release build, C: temporarily fell to ~1.6 GiB free while
  the rest of the system was busy; it returned without project cleanup.
- Final checkpoint after the desktop-canvas builds (2026-10-27):
  **C: 8.7 GiB free / 156 GiB used; D: 43 GiB free / 195 GiB used; 8.5 GiB RAM
  free.** The release compilation itself peaked with low free commit; the
  original builds were run with `CARGO_BUILD_JOBS=1` and the final rebuild with
  `CARGO_BUILD_JOBS=2`.
- All project dependencies, temp files, caches, logs, profiles, board data, and
  build outputs were kept on `D:`. The Tauri CLI placed a ~7.9 MB NSIS packaging
  cache at `C:\Users\aadit\AppData\Local\tauri\NSIS`; it is the only project C:
  footprint beyond transient system build activity.
- No existing user files or caches were deleted to make space. Only scratch files
  and test profiles created by this project were removed.

## Remaining issues and limits

No known defect remains in the exercised paths. The following are unverified or
deliberate limits, not claims of success:

1. **Real Explorer restart, monitor/DPI, sleep/lock, IME, touch/pen, and final
   Alt+right-click/icon-drag checks for the desktop canvas were not executed.**
   The opt-in `desktop:surface` lifecycle suite and its Explorer-restart phase
   are written but were not run; the recovery code path was only verified with a
   simulated window destruction.
2. The final desktop-canvas release executable was not smoke-tested. The prior
   packaged smoke result (11 checks) belongs to the earlier build, and the
   existing NSIS installer predates the desktop canvas.
3. The installer has not been installed, upgraded, or uninstalled on a clean
   machine/VM, and WebView2 absence has not been tested.
4. No clean Windows profile test, no code signing, no auto-update, and no public
   distribution. Nothing may be published without explicit authorization.
5. The packaged CSP is still Tauri's default (`csp: null`). There is no remote
   content or shell API, but CSP hardening remains open.
6. The desktop canvas covers the primary monitor only. Desktop icons remain
   visible and interactive; apps/taskbar stay above it. Legacy always-on-bottom
   mode still covers icons visually and is a documented fallback.
7. The desktop canvas depends on the raised-desktop WorkerW/DefView hierarchy and
   on foreground activation through a hidden proxy. A future shell build or a
   denied activation falls back to the normal window, but keyboard access in that
   state is not guaranteed.
8. The native wheel bridge dispatches untrusted DOM events; a future Excalidraw
   version may reject synthetic wheel input. Icon geometry depends on Shell COM
   access and falls back to passing input through.
9. Tray-menu clicks were not automated. Hide/show, both desktop modes,
   click-through, close-to-tray, and quiet-start reveal were verified through
   hotkeys/commands.
10. Launch-at-login was deliberately not enabled to avoid changing startup state;
    default-off and `--autostart` quiet start were verified.
11. Rotation, ellipse/diamond, image insert/paste, and clipboard text/image paste
    are engine-provided and were not individually automated.
12. Large-board performance, tablet input, and a full accessibility audit were not
    measured.
13. Project license choice and per-font notices are still pending; the build is
    private.

## Single best next step

Resume the deferred desktop verification before any delivery work: run
`npm run desktop:surface` and then its opt-in Explorer-restart phase on an
unlocked session, fix any recovery failures, and run `npm run desktop:smoke`
against the final release executable. Only after those pass should the built NSIS
installer be validated on a clean Windows 11 VM/profile for install, WebView2
present/absent, autostart, uninstall, and data retention.

## Assumptions and deviations

- The requested root `D:\Projects\DesktopCanvas` is a junction to the implementation
  directory `D:\Projects\vanvas`; all commands use the real directory.
- A dedicated highlighter was implemented on top of freedraw because the pinned
  engine has no highlighter tool; no engine fork was made.
- The desktop canvas reparents the existing WebView2 window under `WorkerW`; no
  second engine, webview, native renderer, or board store was added. When no
  WorkerW exists, attach sends `0x052C` once with a one-second timeout. That is
  the only undocumented shell interaction; it was studied from observable
  behavior, not copied from GPL code.
- Desktop interaction was paused at the user's request during a study session.
  Completed live checks are recorded as verified; Explorer restart, monitor/DPI,
  sleep/lock, IME/touch, the `desktop:surface` suite, and final release smoke are
  recorded as unverified. Test scripts for the deferred checks are committed.
- The dark bluish-black theme is now the default; the light theme remains
  selectable. This was an explicit brief requirement, not an accidental restyle.
- The production-identity release executable was rebuilt in this session. The
  existing NSIS installer was built before the desktop-canvas changes and is not
  representative of this build.
- No persistent registry, startup, or shell setting change remains. Desktop icon
  visibility was toggled through the shell's own menu during an earlier test and
  restored (83 icons visible at the end). No Explorer restart was performed.
- No remote push, package publication, installer installation, signing, or public
  release was performed.
