# Underlay build progress

Last updated: 2026-10-27 (IST)

## Desktop canvas program (current)

The project is in the requested follow-on program: make Underlay editable
directly on the Windows desktop, behind the icons, without wallpaper/editor
switching.

- **Phase 0 (isolated native POC): complete and verified on build 26300.**
  A Rust POC at `experiments/desktop-host` hosts a DXGI/Direct2D surface as a
  plain child of WorkerW below `SHELLDLL_DefView`. The self-test passed 24/24
  checks with icons visible (23/23 plus one intentional skip with icons hidden),
  including exact on-screen pixels, taskbar z-order, real icon click-through,
  canvas drag, keyboard delivery, Underlay right-click menu, real Alt+right-click
  shell menu, and clean teardown. GDI child painting and layered
  `UpdateLayeredWindow` were tried and do not composite on this "raised desktop"
  build. See `docs/DESKTOP_SURFACE_POC.md`.
- **Phase 1 (Tauri integration): implemented in the real app.**
  `src-tauri/src/desktop_surface.rs` reparents the existing Tauri window and its
  WebView2 child under WorkerW, preserves the single Excalidraw engine and
  storage, and adds scoped mouse routing, icon hit testing, a keyboard focus
  proxy, a wheel bridge for pan/zoom, startup surface selection, safe mode, and
  window-loss recovery. The normal window and legacy always-on-bottom mode remain
  fallbacks.
- **Verified by hand in this session:** no-flash `--autostart` canvas startup
  (no visible editor window, foreground stays with Explorer), attach in ~1–2 s,
  icons/taskbar/Start/search/Notepad coexistence, 83 icons visible and
  selectable, canvas drag/typing, detach/reattach, simulated window-loss
  recovery with board content restored, `--safe-mode` fallback, and clean quit
  with no proxy/hook/app leftovers. Idle sample: 8.91% total CPU and 448.3 MB
  working set in canvas mode over 20 s versus 7.26% in normal-window mode; not
  surface-specific and not a release budget.
- **Verification paused by request:** a real Explorer restart, monitor/DPI,
  sleep/lock, IME/touch, final Alt+right-click recheck, the new
  `desktop:surface` suite, and release smoke were not run because the user asked
  to stop desktop interaction for a study session. They are listed honestly as
  unverified in `docs/DESKTOP_SURFACE_POC.md` and `docs/FINAL_REPORT.md`.
- **Identity rename:** the product, binary, bundle identifier, tray/event names,
  focus window class, storage extensions, and new data folder are Underlay. The
  implementation folder remains `D:\Projects\vanvas`, and legacy Vanvas boards,
  backups, browser storage, env vars, and an existing `D:\Vanvas` folder are
  read/saved in place.
- **Suites after the rename:** typecheck and lint clean; 35 Vitest tests; 15
  Rust tests; 47 browser E2E checks; production frontend build clean. The 22
  desktop E2E checks and 11 packaged-release checks passed on pre-rename builds
  and were not re-run. A release `underlay.exe` and an Underlay NSIS installer
  were rebuilt with zero warnings; neither was installed or smoke-tested, and
  live desktop checks remain paused by request.
- **Checkpoint:** code, tests, scripts, and documentation are being committed
  locally in small commits. Nothing has been pushed, published, installed, or
  signed.

## Prior build status snapshot

- **Complete for the requested single-machine, local-first build.**
- P0 core canvas, P1 Windows desktop experience, and P2 depth features are
  implemented and exercised end to end.
- Final release executable and unsigned NSIS installer built on this machine.
  Neither was installed, published, pushed, or released.
- Final verification at that checkpoint: typecheck/lint clean, 32 Vitest tests,
  12 Rust tests, 47 browser E2E checks, 22 desktop E2E checks, and 11
  packaged-release checks — all passing. The current suite has 35 Vitest tests.
  Those desktop/release runs were unlocked, so global OS hotkey dispatch was
  exercised, not skipped.
- One real highlighter gap was found late: Excalidraw 0.18.1 has no highlighter
  tool. A top-bar highlighter (freedraw with a 24 px, 35%-opacity yellow stroke)
  was added and verified.

## Environment and constraints

- Requested root `D:\Projects\DesktopCanvas` exists as a junction to
  `D:\Projects\vanvas`. All source, dependencies, caches, build output, logs,
  profiles, and runtime data used by the project are on `D:`.
- `scripts/env.sh` redirects TEMP/TMP/TMPDIR, npm cache/temp, CARGO_HOME,
  CARGO_TARGET_DIR, WebView2 profile, and application data to `D:`.
- Pre-existing Node and Rust toolchains remain on `C:`; they were used, not
  installed or relocated. No destructive cleanup was run. Existing user files and
  caches were left intact.
- The Tauri CLI downloaded a ~7.9 MB NSIS packaging cache to
  `C:\Users\aadit\AppData\Local\tauri\NSIS`; this is documented in the final
  report.
- No large models/datasets downloaded. No global packages installed for the app.
- Public release/publishing explicitly withheld.

## Milestones

1. **Environment and scaffold (D:).** Project directory, junction, ignore rules,
   env script, local npm cache, Cargo cache/target on D:.
2. **Engine integration.** Excalidraw React component, self-hosted fonts/locales,
   asset copy script, scene conversion, sticky factory, viewport/background
   sanitization.
3. **Persistence.** Board format v1, save queue, Tauri store commands, browser
   fallback, atomic save, previous backup, snapshots, pending-save recovery,
   trash, settings, logs.
4. **UI shell and features.** Top bar, highlighter action, board library,
   settings, native dialogs, toast, themes/backgrounds, import/export, PNG export,
   recovery messages.
5. **Desktop layer.** Window modes, always-on-bottom, click-through, global
   hotkeys, tray, single instance, close-to-tray save handshake, opt-in autostart,
   quiet startup.
6. **Verification loop.** Unit tests, Rust tests, browser E2E, desktop E2E,
   packaged smoke test. Fixed every failure found before adding polish.
7. **Release.** Embedded-frontend release build and unsigned per-user NSIS
   installer produced; packaged executable smoke-tested against an isolated data
   root.

## Verification performed (final)

- `npm run typecheck` — clean.
- `npm run lint` — clean.
- `npm test` — 35 tests across `browserBoardStore`, `saveQueue`, `settings`, and
  `scene`.
- `npm run test:rust` — 15 store tests with real temporary folders, including
  legacy `.vanvas.json`, legacy backup, and duplicate-file compatibility.
- `npm run build` — production bundle built and embedded by the release build.
- Browser E2E — 47 checks: drawing, sticky text, rectangle/arrow/line/pen,
  highlighter, undo/redo, move/resize/duplicate/delete/group/ungroup, pan/zoom,
  Ctrl+S, board export/import, PNG export, autosave/reload, boards, theme,
  background, settings, and page-exception monitoring.
- Desktop E2E — 22 checks: Tauri store, disk save/reload, global show/hide,
  desktop-mode geometry/taskbar, click-through styles, normal-window restore,
  close-to-tray flush, no WebView2 exceptions, quiet `--autostart` start, and
  global-hotkey reveal.
- Release smoke — 11 checks: packaged frontend URL, highlighter action present,
  store-created board, autosave, Ctrl+S, reload restore, global hide/show, desktop
  mode, and no exceptions.
- Logs: `logs/verify-final.log`, `logs/verify-browser-e2e.log`,
  `logs/verify-desktop-e2e.log`, `logs/release-smoke.log`,
  `logs/release-build.log`.

## Notable fixes

- **Autosave freeze after Delete (critical).** Excalidraw reports elements
  *including deleted tombstones* from `onChange`, while the save signature used
  only visible elements. After a delete, the signature never reconciled, so the
  board stayed dirty and `flush()` could starve timers/input. The save path now
  signs the including-deleted set while persisting only live elements; a
  regression test covers soft deletion. Verified with a focused probe and the
  full browser E2E.
- **Missing highlighter.** The engine has freedraw but no highlighter tool; added
  a top-bar/app-menu highlighter using translucent, wide freedraw styling.
- Vite watched the Edge E2E profile and crashed with `ENOMEM`; expanded
  `server.watch.ignored` to exclude test profiles, Tauri output, and `temp/`.
- Desktop E2E now detects a locked Windows session and verifies window mechanics
  through Tauri commands while skipping only synthetic OS-hotkey dispatch; the
  final run was unlocked and passed the hotkey checks normally.
- Release-test debugging identified that `tauri build --debug` embeds production
  assets and lacks the DEV hook, while a plain `cargo build` debug binary serves
  the Vite dev URL; the desktop harness now uses the latter.
- Excalidraw's extensionless roughjs import required inlining it for Vitest.
- jsdom lacked canvas/FontFace APIs; added import-time stubs in `tests/setup.ts`
  without mocking logic under test.
- File-chooser E2E required CDP interception to avoid auto-cancel behavior.
- Hidden Tauri window helper class differs from the main window; the harness
  enumerates windows for class `Tauri Window`.
- Desktop-mode geometry included invisible resize borders; verification uses the
  WebView viewport against `screen.avail*`.
- The desktop hint covered the toolbar; moved to bottom center.
- WebView2 rendered a top-bar jump when a modal opened; removed
  `backdrop-filter` from the dialog backdrop.
- Launch-at-login needed a quiet start: `--autostart` stays in the tray.

## Open work

1. Clean-machine/VM install, WebView2 present/absent, upgrade/uninstall, and data
   retention check for the built installer.
2. CSP hardening for the packaged webview.
3. Multi-monitor/mixed-DPI desktop-mode verification.
4. Per-font license notices and project license choice before distribution.
5. Individual automation for rotation, clipboard paste, image insertion, and
   large-board performance.
6. Code signing, auto-update, and any public release require explicit
   authorization.

## Disk checkpoints

- Earlier QA checkpoint (before implementation): C: about 5.0 GiB free,
  D: about 54 GiB free.
- During the release build (2026-10-26 08:09 IST): C: 1.6 GiB free,
  D: 51 GiB free. The C: change was not made by project files; the build used D:
  for node_modules, npm cache, Cargo home, target, temp, and runtime profiles.
  No cleanup was attempted to recover C: space.
- Final (11:12 IST): C: 4.98 GiB free / 159.21 GiB used; D: 46.41 GiB free /
  190.08 GiB used; ~9.0 GiB RAM free.
- Final artifact and installer details: `docs/FINAL_REPORT.md`.
