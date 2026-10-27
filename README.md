# Underlay

A local-first infinite whiteboard that lives on a Windows desktop. Underlay wraps
the MIT-licensed Excalidraw engine in a Tauri 2 desktop shell, adds automatic
local persistence and recovery, and can sit behind your normal windows as a
desktop canvas without replacing Explorer or modifying the shell.

Version: 0.1.0. This is a private build; it has not been published or released.

Underlay was previously prototyped under the working name Vanvas. The source
folder `D:\Projects\vanvas` and the historical `experiments/` snapshots keep that
name; the product, binary, bundle identifier, and new data use Underlay. Existing
Vanvas boards, backups, browser storage, and `VANVAS_*` environment variables are
still read.

## What works

- Infinite canvas with pan/zoom, freehand pen and a highlighter action, shapes,
  lines, and bound arrows.
- Sticky notes and direct text editing, selection, move, resize, rotate, group,
  duplicate, delete, undo/redo.
- Clipboard text/image paste, Excalidraw scene import/export, Underlay board
  import/export, and PNG export.
- Multiple boards with rename, duplicate, delete-to-trash, and a board library.
- Debounced autosave, atomic writes, previous-version backups, rotating snapshots,
  interrupted-save and corrupt-file recovery, and a close-time save handshake.
- Dark bluish-black default canvas with light/dark UI themes, five board
  backgrounds, five muted sticky palettes.
- Windows presentation: a real desktop canvas behind desktop icons, a normal
  window, legacy always-on-bottom mode, click-through in legacy mode, global
  show/hide, tray, single instance, and opt-in launch at login.
- Browser preview fallback using localStorage for development.

## Prerequisites

- Windows 10/11 with Microsoft Edge WebView2 Runtime (normally present).
- Node.js 22+ and npm.
- Rust stable with the MSVC toolchain plus Visual Studio C++ build tools for the
  desktop shell. The verified build used rustc 1.98.1 MSVC.
- Git Bash is the supported shell for the helper scripts.

## First-time setup (keeps caches and builds on D:)

```bash
cd /d/Projects/vanvas
source scripts/env.sh
npm ci
```

`scripts/env.sh` sets `TEMP`/`TMP`/`TMPDIR`, the npm cache, `CARGO_HOME`,
`CARGO_TARGET_DIR`, the WebView2 profile, and `UNDERLAY_DATA_DIR` to locations under
`D:\Projects\vanvas`. Run it in every new shell before building or testing.

## Run

Browser preview (localStorage storage, no desktop controls):

```bash
source scripts/env.sh
npm run dev
```

Desktop development build (starts Vite and the Tauri window):

```bash
source scripts/env.sh
npm run desktop:dev
```

## Controls

| Shortcut | Action |
| --- | --- |
| `Ctrl+S` | Save now and show confirmation |
| `Ctrl+,` | Open settings |
| `Ctrl+Alt+B` | Show/hide the canvas, or return from the desktop canvas (global) |
| `Ctrl+Alt+W` | Toggle the desktop canvas behind icons (global) |
| `Ctrl+Alt+X` | Pause/resume canvas input, or toggle legacy click-through (global) |
| `Ctrl+Alt+D` | Toggle legacy desktop mode (global) |

The tray menu exposes the same window actions plus Settings and Quit. Launch at
login is off until explicitly enabled in Settings. The highlighter button in the
top bar (also in the app menu) selects a wide, translucent yellow freehand stroke.

## Desktop canvas

Open Settings → “When Underlay starts” and choose **Canvas** to attach the board
behind desktop icons on the next launch without showing an editor window. The
same mode is available immediately from the top bar, the app menu, the tray, or
`Ctrl+Alt+W`.

- Click notes and the empty canvas to select, drag, draw, and type. Desktop icons,
  the taskbar, Start, and ordinary apps stay usable above the canvas.
- Right-click empty canvas for the Underlay menu; Alt+right-click opens the real
  Windows desktop menu. Right-click on an element shows Excalidraw's element menu.
- `Ctrl+Alt+X` pauses canvas input so every click reaches the shell/apps; press it
  again to resume. `Ctrl+Alt+B` returns to the normal window.
- Icon geometry is read through the Windows shell. If it cannot be read, clicks
  pass through to the shell and the canvas is not editable in the icon area.
- Start with `--safe-mode` (or set `UNDERLAY_SAFE_MODE`) to disable the desktop
  canvas and use the normal window.
- The desktop canvas currently targets the primary monitor. The legacy
  always-on-bottom mode remains available as a fallback on unsupported builds.

## Data location

Packaged builds use, in order:

1. `UNDERLAY_DATA_DIR` if set (the legacy `VANVAS_DATA_DIR` is also accepted).
2. `D:\Underlay` if `D:` exists. If only the pre-rename `D:\Vanvas` exists, that
   folder is reused in place so existing boards stay visible.
3. `%LOCALAPPDATA%\Underlay`, or the pre-rename `%LOCALAPPDATA%\Vanvas` when only
   that folder exists.

Development uses `D:\Projects\vanvas\userdata`; desktop end-to-end tests use
`D:\Projects\vanvas\userdata\desktop-e2e`, and the desktop-surface lifecycle suite
uses `D:\Projects\vanvas\userdata\desktop-surface-e2e`. New boards are plain
versioned JSON named `<id>.underlay.json` under `boards/`, with `backups/`,
`trash/`, `logs/`, `exports/`, and settings files beside them. Legacy
`<id>.vanvas.json` boards and `previous.vanvas.json` backups are read and saved in
place. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the format and
recovery rules.

## Test and verify

```bash
source scripts/env.sh
npm run lint
npm run typecheck
npm test
npm run build
npm run test:rust
```

End-to-end tests:

```bash
# Browser: start `npm run dev` in another terminal first.
npm run e2e

# Desktop: build the debug app once, keep `npm run dev` running, then:
npm run desktop:e2e

# Desktop surface lifecycle: attach, detach, window-loss recovery, safe mode:
npm run desktop:surface

# Opt-in Explorer restart inside the lifecycle suite (disruptive):
UNDERLAY_TEST_EXPLORER_RESTART=1 npm run desktop:surface

# Packaged executable smoke test after `npm run desktop:build`:
npm run desktop:smoke
```

The browser harness uses headless Microsoft Edge over CDP. The desktop harness
drives the real WebView2 through a remote-debugging port and verifies window
styles with Win32 APIs. After the Underlay rename, 35 unit tests, 15 Rust tests,
47 browser checks, typecheck, lint, and the production frontend build pass. The
22 desktop checks and 11 packaged-release checks passed against earlier builds
before the rename and were not re-run; desktop runs are paused by request. The
new `desktop:surface` suite (including its opt-in Explorer-restart phase) is
written but has not been run, and the renamed release executable has not been
smoke-tested. Those need an unlocked interactive session. Results and exact
evidence are recorded in [docs/FINAL_REPORT.md](docs/FINAL_REPORT.md).

For the desktop harness, build the dev-mode debug binary after the dev server is
running:

```bash
source scripts/env.sh
cargo build --manifest-path src-tauri/Cargo.toml
npm run desktop:e2e
```

## Build a Windows package

```bash
source scripts/env.sh
npm run desktop:build
```

This produces:

- `build/tauri-target/release/underlay.exe`. The current executable is rebuilt
  from the renamed identity with zero compiler warnings, but its packaged smoke
  test has not been run yet.
- `build/tauri-target/release/bundle/nsis/Underlay_0.1.0_x64-setup.exe`
  (unsigned, per-user; built locally but not installed, smoke-tested, or
  published).
- `build/tauri-target/release/bundle/nsis/Vanvas_0.1.0_x64-setup.exe`
  (unsigned, per-user; built but not installed or published). It uses the old
  product identity, predates the desktop canvas, and must not be distributed as
  current.

Exact sizes and hashes are in [docs/FINAL_REPORT.md](docs/FINAL_REPORT.md).
Nothing is published.

## Known limitations

- The desktop canvas targets the primary monitor; per-monitor placement on
  multi-display and mixed-DPI systems is untested.
- Explorer-restart recovery, sleep/lock, IME, touch, and pen input on the desktop
  canvas are implemented or designed but not verified live. When no WorkerW host
  exists, the app sends the undocumented `0x052C` message to Progman once per
  attach (1 s timeout); this path has not been exercised by a real Explorer
  restart.
- If shell icon geometry cannot be read, the canvas passes input through in the
  icon area instead of guessing icon positions.
- The legacy always-on-bottom window mode remains as a fallback on unsupported
  builds. It is not a wallpaper/Explorer hook; click-through makes icons usable
  without moving them in front.
- Rotation, clipboard text/image paste, and image insertion are provided by the
  Excalidraw engine but were not individually automated in this build's tests.
- The packaged content security policy is still Tauri's default and needs
  hardening.
- The built NSIS installer is unsigned and has not been installed or tested on a
  clean machine. WebView2 absence is untested.
- Font license notices must be assembled before any public redistribution.
- No automatic updater, code signing, or public installer release is included.

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Dependency and license audit](docs/DEPENDENCY_AUDIT.md)
- [Progress](docs/PROGRESS.md)
- [Roadmap](docs/ROADMAP.md)
- [Final report](docs/FINAL_REPORT.md)

## License status

No project license has been declared and no public release is authorized. The
runtime dependencies are MIT/Apache-2.0 (see the dependency audit). Excalidraw
font assets need per-font license verification before distribution.
