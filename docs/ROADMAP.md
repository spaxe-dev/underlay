# Vanvas roadmap

Last updated: 2026-10-26

Priority order is intentional: correctness and data safety before presentation,
and presentation before optional polish. Status reflects what has been verified,
not merely implemented.

## Desktop canvas program (active)

Goal: an editable Vanvas board directly on the Windows desktop behind the icons,
with the shell (icons, taskbar, Start, apps) still usable and no routine
wallpaper/editor switching.

- [x] Phase 0 — isolated native POC on build 26300. DXGI/Direct2D surface under
      `SHELLDLL_DefView` inside WorkerW; exact pixels, icon pass-through, canvas
      click/drag, keyboard delivery, Vanvas right-click, real Alt+right-click
      shell menu, clean teardown. 24/24 checks with icons visible. GDI and
      `UpdateLayeredWindow` rejected by evidence. See
      `docs/DESKTOP_SURFACE_POC.md`.
- [ ] Phase 1 — integrate a native desktop-surface manager into Tauri and
      reparent the existing window/WebView2; prove WebView2 rendering, input,
      focus/IME, and teardown in the real app.
- [ ] Input routing — icon-aware left/right routing, scoped hook only while
      active, wheel/drag/capture, safe pass-through fallback.
- [ ] Startup and recovery — no-flash sign-in, surface setting, safe mode,
      Explorer restart, host destruction, monitor/DPI changes, sleep/lock,
      bounded retries and backoff.
- [ ] Dark bluish-black default theme for the desktop surface; optional themes
      preserved.
- [ ] Verification — native host lifecycle, Explorer restart, monitor/DPI,
      autosave/recovery, cleanup, idle CPU/memory; full existing suites before
      and after; rebuilt release smoke-tested but not installed or published.
- [ ] Documentation — architecture, dependency audit, progress, final report,
      and honest verified/unverified limits.

## P0 — Core whiteboard (verified)

- [x] Real engine (Excalidraw 0.18.1) embedded in React/TypeScript.
- [x] Infinite pan and zoom.
- [x] Freehand pen and highlighter, shapes, lines, arrows with bindings.
- [x] Sticky notes and direct text editing.
- [x] Selection, move, resize, rotate, group, duplicate, delete.
- [x] Undo/redo and clipboard text/image operations (engine-provided).
- [x] Local persistence with autosave, explicit save, and restart recovery.
- [x] Toolbar, board menu, settings, keyboard shortcuts.

Evidence: 32 unit tests, 12 Rust tests, 47 browser E2E checks, 22 desktop E2E
checks, a packaged-executable smoke test, and the final release/installer build.
The highlighter is a Vanvas freedraw-based action because Excalidraw 0.18.1 has no
dedicated highlighter tool. See `docs/FINAL_REPORT.md`.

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
- [x] Import/export: Vanvas board, Excalidraw scene, PNG image.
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
      published).
- [ ] Decide and add the project's own license.
- [ ] Sign the NSIS installer and document install/uninstall/data retention.
- [ ] Verify clean-machine launch with WebView2 present/missing.
- [ ] Optional auto-update channel (requires signing keys and authorization).
- [ ] Optional wallpaper-layer presentation — now the active desktop canvas
      program above, not optional polish. Requires Phase 1 integration and
      recovery work before it can replace the normal-window fallback.
- [ ] Optional standalone portable build.

Public release, package publication, and pushing to a remote require explicit
authorization that has not been given. Nothing in P3 may be published until then.

## Remaining verification gaps

- Rotation, clipboard text/image paste, image insertion, and large-board
  performance were not individually automated.
- Multi-monitor and mixed-DPI desktop mode were not exercised.
- Tray-menu clicks and the autostart registry toggle were not automated to avoid
  changing system state; commands, hotkeys, default-off, and quiet `--autostart`
  start were verified.
- The built installer was not installed; clean-machine behavior is unknown.

## Next best steps (in order)

1. Validate the unsigned installer on a clean Windows 11 VM/profile, including
   WebView2 present/absent, autostart toggle, uninstall, and data retention.
2. Add a CSP and re-run the browser, desktop, and release suites.
3. Verify multi-monitor geometry and mixed-DPI behavior.
4. Assemble third-party notices/font licenses and choose the project license.
5. Only then consider installer signing and distribution.
