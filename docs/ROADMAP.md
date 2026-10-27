# Underlay roadmap

Last updated: 2026-10-27

Priority order is intentional: correctness and data safety before presentation,
and presentation before optional polish. Status reflects what has been verified,
not merely implemented.

## Desktop canvas program (active)

Goal: an editable Underlay board directly on the Windows desktop behind the icons,
with the shell (icons, taskbar, Start, apps) still usable and no routine
wallpaper/editor switching.

- [x] Phase 0 — isolated native POC on build 26300. DXGI/Direct2D surface under
      `SHELLDLL_DefView` inside WorkerW; exact pixels, icon pass-through, canvas
      click/drag, keyboard delivery, Underlay right-click, real Alt+right-click
      shell menu, clean teardown. 24/24 checks with icons visible. GDI and
      `UpdateLayeredWindow` rejected by evidence. See
      `docs/DESKTOP_SURFACE_POC.md`.
- [x] Phase 1 — native `desktop_surface` module reparents the existing Tauri
      window/WebView2 under WorkerW. Rendering, attach/detach, simulated
      window-loss recovery, safe mode, and clean teardown verified in the real
      app. A second engine was not added.
- [x] Input routing — icon-aware left/right routing, scoped hook only while
      active, post-to-WebView2 mouse forwarding, wheel bridge for pan/zoom,
      keyboard focus proxy, and safe pass-through fallback when icon geometry is
      unavailable. Alt+right-click and icon drag were verified in the Phase 0
      POC and an earlier Phase 1 build, not re-run after the final lifecycle
      changes.
- [x] Startup — startup surface setting (window/tray/canvas), no-flash
      `--autostart` canvas attach, and `--safe-mode` verified.
- [x] Dark bluish-black default theme for the desktop surface; light theme and
      board backgrounds preserved; browser E2E updated and passing.
- [ ] Recovery and environment changes — simulated window loss recovery is
      verified; real Explorer restart, monitor/DPI changes, sleep/lock, and
      wallpaper conflicts are implemented or documented but not verified.
- [ ] Verification — browser (47), desktop (22), unit (35), Rust (15),
      typecheck, lint, and production frontend build passed. The new opt-in
      `desktop:surface` lifecycle suite and an Explorer-restart run were deferred
      at the user's request; the rebuilt release executable was not smoke-tested
      after the final native changes.
- [x] Documentation — architecture, dependency audit, progress, final report,
      and honest verified/unverified limits updated in this checkpoint. Re-check
      them after the deferred lifecycle and release runs.

## P0 — Core whiteboard (verified)

- [x] Real engine (Excalidraw 0.18.1) embedded in React/TypeScript.
- [x] Infinite pan and zoom.
- [x] Freehand pen and highlighter, shapes, lines, arrows with bindings.
- [x] Sticky notes and direct text editing.
- [x] Selection, move, resize, rotate, group, duplicate, delete.
- [x] Undo/redo and clipboard text/image operations (engine-provided).
- [x] Local persistence with autosave, explicit save, and restart recovery.
- [x] Toolbar, board menu, settings, keyboard shortcuts.

Evidence: 35 unit tests, 15 Rust tests, 47 browser E2E checks, 22 desktop E2E
checks, a packaged-executable smoke test from the original build, and the
original release/installer build. The highlighter is an Underlay freedraw-based
action because Excalidraw 0.18.1 has no dedicated highlighter tool. See
`docs/FINAL_REPORT.md`.

## P1 — Desktop experience (verified)

- [x] Distinct visual identity and warm paper/ink/terracotta design.
- [x] Desktop mode inside the work area with taskbar usable.
- [x] Global show/hide and desktop mode shortcuts.
- [x] Click-through in desktop mode, with automatic disable on exit/hide.
- [x] Tray menu and single-instance behavior.
- [x] Close-to-tray with save handshake and edit-loss protection.
- [x] Opt-in launch at login (off by default) and quiet `--autostart` start.
- [x] Normal-window fallback and browser preview fallback.
- [x] Settings for theme, close behavior, autostart, storage, import/export.
- [x] Recovery messaging for backup/interrupted saves.

## P2 — Depth and robustness

- [x] Board library, rename, duplicate, delete-to-trash.
- [x] Import/export: Underlay board, Excalidraw scene, PNG image.
- [x] Themes and board/sticky presets.
- [x] Atomic persistence, previous backups, rotating snapshots.
- [x] Logging with rotation; no board content in logs.
- [x] Typecheck, lint, production build, browser and desktop E2E in the loop.
- [ ] Multi-monitor desktop-mode test on real dual-display hardware.
- [ ] Measured performance limits (large boards, many images, tablet input).
- [ ] Accessibility audit beyond aria labels and keyboard shortcuts.
- [ ] Content security policy hardening for the packaged webview.
- [ ] Font-level license notices for public redistribution.

## P3 — Optional distribution work (preparation only)

- [x] Build an unsigned per-user NSIS installer locally (not installed or
      published); rebuilt under the Underlay identity, still uninstalled.
- [ ] Decide and add the project's own license.
- [ ] Sign the NSIS installer and document install/uninstall/data retention.
- [ ] Verify clean-machine launch with WebView2 present/missing.
- [ ] Optional auto-update channel (requires signing keys and authorization).
- [x] Wallpaper-layer desktop canvas — Phase 1 integration is implemented and
      verified for attach/input/lifecycle on the target build. Explorer-restart
      and monitor/DPI verification remain before it can be treated as complete.
- [ ] Optional standalone portable build.

Source publication is authorized (public GitHub repository). Binary/installer
releases, package publication, signing, and any additional distribution require
explicit authorization.

## Remaining verification gaps

- Real Explorer restart, monitor removal/arrangement, mixed DPI, sleep/lock, and
  wallpaper conflicts for the desktop canvas.
- IME composition, touch/pen, icon drag, Alt+right-click, and release smoke on
  the renamed `underlay.exe` and its installer. The `desktop:surface` lifecycle
  suite and its opt-in Explorer-restart phase are written but were not executed.
- Rotation, clipboard text/image paste, image insertion, and large-board
  performance were not individually automated.
- Multi-monitor and mixed-DPI legacy desktop mode were not exercised.
- Tray-menu clicks and the autostart registry toggle were not automated to avoid
  changing system state; commands, hotkeys, default-off, and quiet `--autostart`
  start were verified.
- Neither installer was installed; clean-machine behavior is unknown. The
  pre-rename `Vanvas_0.1.0_x64-setup.exe` predates the desktop-canvas changes;
  the Underlay installer is newer but uninstalled and unsigned.

## Next best steps (in order)

1. Run `npm run desktop:surface` and then the opt-in Explorer-restart phase on an
   unlocked test session; fix any recovery failures before claiming shell-restart
   support.
2. Run `npm run desktop:smoke` against the rebuilt `underlay.exe` (its size and
   hash are already recorded); clean up test data after the run.
3. Validate the unsigned installer on a clean Windows 11 VM/profile, including
   WebView2 present/absent, autostart toggle, uninstall, and data retention.
4. Add a CSP and re-run the browser, desktop, surface, and release suites.
5. Verify multi-monitor geometry and mixed-DPI behavior.
6. Assemble third-party notices/font licenses and choose the project license.
7. Only then consider installer signing and distribution.
