# Vanvas — final report

Build: Vanvas 0.1.0
Date: 2026-10-26 (IST)
Project root: `D:\Projects\vanvas` (requested `D:\Projects\DesktopCanvas` is a junction to it)
Status: **Complete for this single-machine, local-first build.** The release
executable and an unsigned NSIS installer were built on this machine. Nothing was
installed, published, pushed, or released.

## Verdict

All runnable automated checks pass on the final source and final release binary:

| Check | Result | Log |
| --- | --- | --- |
| TypeScript (`npm run typecheck`) | clean | `logs/verify-final.log` |
| ESLint (`npm run lint`) | clean | `logs/verify-final.log` |
| Unit tests (Vitest) | **32 passed, 3 files** | `logs/verify-final.log` |
| Rust tests (cargo) | **12 passed** | `logs/verify-final.log` |
| Browser E2E (headless Edge/CDP) | **47 passed, 0 failed** | `logs/verify-browser-e2e.log` |
| Desktop E2E (real Tauri/WebView2 + Win32) | **22 passed, 0 failed** | `logs/verify-desktop-e2e.log` |
| Packaged release smoke | **10 passed, 0 failed** | `logs/release-smoke.log` |

The final desktop and release runs executed with the Windows session unlocked,
so the OS-level global-hotkey checks (`Ctrl+Alt+B/D/X`) ran and passed, not merely
the in-app command equivalents. The harnesses still detect a locked session and
skip only the synthetic-hotkey dispatch checks while verifying the same window
mechanics through Tauri commands.

## What was built

- **Canvas and editing:** Excalidraw 0.18.1 embedded in React/TypeScript with
  infinite pan/zoom, selection, move, resize, rotate, group/ungroup, duplicate,
  delete, undo/redo, sticky notes, direct text editing, shapes, lines, bound
  arrows, freehand pen, and a Vanvas highlighter action.
- **Highlighter:** Excalidraw 0.18.1 has no dedicated highlighter tool. Vanvas
  adds a top-bar button and app-menu action that select freedraw and apply a
  24 px, 35%-opacity yellow stroke. Marks are ordinary persisted freedraw
  elements.
- **Persistence and recovery:** debounced autosave, explicit save, atomic writes,
  previous-version backup, rotating snapshots, interrupted-save recovery,
  corrupt-file fallback, close-time save handshake, and delete-to-trash.
- **Boards and files:** multiple boards, rename, duplicate, delete-to-trash,
  board library, Vanvas board import/export, Excalidraw scene export, PNG export,
  and native Windows file dialogs.
- **Appearance:** light/dark themes, five board backgrounds, five sticky palettes,
  and a warm paper/ink/terracotta interface.
- **Windows presentation:** normal resizable window, always-on-bottom desktop mode
  inside the work area (taskbar usable), click-through with automatic cleanup,
  global show/hide and mode shortcuts, tray icon, single instance, close-to-tray,
  and opt-in launch at login with a quiet `--autostart` start.
- **Fallbacks and data safety:** browser localStorage preview fallback, versioned
  JSON board format, path/name validation, size limits, logging with rotation,
  and no silent deletion.
- **Documentation:** architecture, dependency/license audit, progress, roadmap,
  this report, and README operating instructions.

## Foundation and licensing

- Canvas engine: **Excalidraw 0.18.1, MIT** (npm).
- UI: React 18.3.1 (MIT), TypeScript 5.9.3 (Apache-2.0).
- Shell: Tauri 2.12.5 (MIT OR Apache-2.0) with Microsoft WebView2 (proprietary,
  not redistributed).
- Build: Vite 7.3.7 (MIT), Vitest 3.2.7 (MIT), ESLint 9.39.5 (MIT).
- Rust crates: MIT/Apache-2.0 dual licenses only for direct dependencies. No
  GPL/AGPL dependency is used. Lively Wallpaper (GPL-3.0) and tldraw (separate
  license-key/watermark terms) were evaluated and rejected.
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
- Export of a Vanvas board file (content verified) and PNG export (valid PNG
  signature verified); import through a real file chooser; board library, rename/
  create flow, theme toggle and persistence, background persistence, settings.
- Windows hide/show, desktop mode work-area geometry (`1920x1032` in a
  `1920x1080` screen with `1032` work height), taskbar usable, click-through
  extended styles (`WS_EX_TRANSPARENT | WS_EX_LAYERED`), normal-window restore,
  close-to-tray flush, quiet `--autostart` launch hidden in the tray, and global
  hotkey reveal.
- Rust store behavior with real temporary folders: atomic round trip, traversal
  and name rejection, previous/backup recovery, pending-save recovery, trash,
  duplicate, import, settings, storage info, and exports.
- No uncaught page or WebView2 exceptions in the final browser, desktop, or
  release runs.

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

# Release executable and NSIS installer:
npm run desktop:build
npm run desktop:smoke
```

`source scripts/env.sh` redirects TEMP/TMP, npm cache, CARGO_HOME,
CARGO_TARGET_DIR, the WebView2 profile, and development data to `D:`.

## Launch and stop

- **Verified release executable:**
  `D:\Projects\vanvas\build\tauri-target\release\vanvas.exe`.
  Double-click it, or start it from a terminal. A normal launch presents the
  window. Packaged builds use `VANVAS_DATA_DIR` when set, otherwise `D:\Vanvas`,
  otherwise `%LOCALAPPDATA%\Vanvas`.
- **Installer (built, not installed):**
  `D:\Projects\vanvas\build\tauri-target\release\bundle\nsis\Vanvas_0.1.0_x64-setup.exe`.
- **Stop:** tray icon → Quit, or the app menu's quit action. Closing the window
  hides it to the tray by default after flushing pending edits. `Ctrl+Alt+B`
  hides/shows the canvas. Launch at login is off unless enabled in Settings.
- The release smoke test used an isolated data root under
  `D:\Projects\vanvas\userdata\release-smoke`; the normal `D:\Vanvas` folder was
  not populated by testing.

## Data location and safety

- Packaged: `VANVAS_DATA_DIR` → `D:\Vanvas` → `%LOCALAPPDATA%\Vanvas`.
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
| `build/tauri-target/release/vanvas.exe` | 26,452,992 bytes (25.2 MiB) | `09e940d6c8e2dcfa3f4a6c43c3a576de1dca67cbfd206067072e9a55b5d101b4` |
| `build/tauri-target/release/bundle/nsis/Vanvas_0.1.0_x64-setup.exe` | 18,496,699 bytes (17.64 MiB) | `15714209ada5e3ddc8f86e365071d56d5659e77e26e9ffb16a0c3e5e8469da60` |

The installer is unsigned (`Get-AuthenticodeSignature` → `NotSigned`). Screenshots:
`artifacts/e2e/`, `artifacts/desktop/`, `artifacts/desktop-release/`. Logs:
`logs/`. All are on `D:` (and excluded from git).

## Disk before and after

- QA baseline before implementation: **C: ~5.0 GiB free, D: ~54 GiB free**.
- During the release build, C: temporarily fell to ~1.6 GiB free while the rest
  of the system was busy; it returned to ~5 GiB without project cleanup.
- Final: **C: 4.98 GiB free / 159.21 GiB used; D: 46.41 GiB free / 190.08 GiB
  used; ~9.0 GiB RAM free.**
- All project dependencies, temp files, caches, logs, profiles, board data, and
  build outputs were kept on `D:`. The Tauri CLI placed a ~7.9 MB NSIS packaging
  cache at `C:\Users\aadit\AppData\Local\tauri\NSIS`; it is the only C: footprint
  created by the project beyond transient system build activity.
- No existing user files or caches were deleted to make space. Only scratch files
  and test profiles created by this project were removed.

## Remaining issues and limits

No known defect remains in the exercised paths. The following are unverified or
deliberate limits, not claims of success:

1. The installer has not been installed, upgraded, or uninstalled on a clean
   machine/VM, and WebView2 absence has not been tested.
2. No clean Windows profile test, no code signing, no auto-update, and no public
   distribution. Nothing may be published without explicit authorization.
3. The packaged CSP is still Tauri's default (`csp: null`). There is no remote
   content or shell API, but CSP hardening remains open.
4. Desktop mode covers the desktop icons visually while active. Click-through
   makes them clickable; this is the non-invasive trade-off chosen over Explorer/
   WorkerW hooks.
5. Multi-monitor and mixed-DPI desktop-mode geometry were not independently
   tested (single `1920x1080` monitor verified).
6. Tray-menu clicks were not automated. Hide/show, desktop mode, click-through,
   close-to-tray, and quiet-start reveal were verified through hotkeys/commands.
7. Launch-at-login was deliberately not enabled to avoid changing startup state;
   default-off and `--autostart` quiet start were verified.
8. Rotation, ellipse/diamond, image insert/paste, and clipboard text/image paste
   are engine-provided and were not individually automated.
9. Large-board performance, tablet input, and a full accessibility audit were not
   measured.
10. Project license choice and per-font notices are still pending; the build is
    private.

## Single best next step

Validate the built NSIS installer on a clean Windows 11 VM/profile: install as a
standard user, confirm first launch and WebView2 behavior with the runtime present
and absent, enable and disable launch-at-login, then uninstall and confirm whether
`D:\Vanvas` data is retained. That closes the largest remaining delivery risk
before any signing or distribution work.

## Assumptions and deviations

- The requested root `D:\Projects\DesktopCanvas` is a junction to the implementation
  directory `D:\Projects\vanvas`; all commands use the real directory.
- A dedicated highlighter was implemented on top of freedraw because the pinned
  engine has no highlighter tool; no engine fork was made.
- The earlier `FINAL_REPORT.md` that described a blocked scaffold was a pre-build
  QA snapshot and has been replaced by this report.
- No registry, startup, or shell setting was changed. No remote push, package
  publication, installer installation, or public release was performed.
