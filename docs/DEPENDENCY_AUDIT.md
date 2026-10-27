# Dependency and license audit

Last updated: 2026-10-27
Scope: direct dependencies of the Underlay application at version 0.1.0.

This audit records what is actually installed. Versions come from
`package-lock.json` and `src-tauri/Cargo.lock`; licenses come from each installed
package's metadata (`package.json` license field or cached crate `Cargo.toml`).
No version or license below is inferred from memory. The project is not publicly
distributed, and no package has been published.

## Runtime JavaScript dependencies

| Package | Installed | License | Source | Why it is used |
| --- | --- | --- | --- | --- |
| `@excalidraw/excalidraw` | 0.18.1 | MIT | [github.com/excalidraw/excalidraw](https://github.com/excalidraw/excalidraw), npm | The canvas engine. Its React component supplies infinite canvas, drawing tools, text/sticky editing, bound arrows, selection/transform, undo/redo, clipboard, and export APIs. |
| `react` | 18.3.1 | MIT | npm | UI runtime required by Excalidraw and the application shell. |
| `react-dom` | 18.3.1 | MIT | npm | DOM renderer. |
| `@tauri-apps/api` | 2.12.4 | Apache-2.0 OR MIT | npm | Typed frontend access to Tauri commands, events, and windows. |
| `@tauri-apps/plugin-autostart` | 2.7.0 | MIT OR Apache-2.0 | npm | Opt-in launch-at-login toggle. |
| `@tauri-apps/plugin-dialog` | 2.8.3 | MIT OR Apache-2.0 | npm | Native open/save dialogs for import/export. |

Excalidraw 0.18.1 declares peer dependencies on React and ReactDOM
`^17.0.2 || ^18.2.0 || ^19.0.0`. React 18.3.1 is the pinned, tested member of that
range.

## Build and test JavaScript dependencies

These are development-only and are not shipped in the frontend bundle. Some Tauri
CLI code is used at build time only.

| Package | Installed | License | Why it is used |
| --- | --- | --- | --- |
| `vite` | 7.3.7 | MIT | Dev server and production bundler. |
| `@vitejs/plugin-react` | 5.2.0 | MIT | React transform for Vite. |
| `typescript` | 5.9.3 | Apache-2.0 | Strict type checking. |
| `vitest` | 3.2.7 | MIT | Unit test runner. |
| `jsdom` | 26.1.0 | MIT | DOM environment for unit tests. |
| `eslint` | 9.39.5 | MIT | Linting. |
| `@eslint/js` | 9.39.5 | MIT | ESLint recommended config. |
| `typescript-eslint` | 8.72.0 | MIT | TypeScript ESLint rules. |
| `eslint-plugin-react-hooks` | 5.2.0 | MIT | Hook dependency/usage rules. |
| `globals` | 15.15.0 | MIT | Browser/Node global definitions for ESLint. |
| `@types/node` | 22.20.5 | MIT | TypeScript declarations. |
| `@types/react` | 18.3.31 | MIT | TypeScript declarations. |
| `@types/react-dom` | 18.3.7 | MIT | TypeScript declarations. |
| `@tauri-apps/cli` | 2.12.4 | Apache-2.0 OR MIT | `tauri dev`, `tauri build`, and icon generation. |

## Rust dependencies

Versions are locked in `src-tauri/Cargo.lock`. License values were read from the
crate sources in `cache/cargo/registry/src`.

| Crate | Locked | License | Why it is used |
| --- | --- | --- | --- |
| `tauri` | 2.12.5 | Apache-2.0 OR MIT | Desktop shell, windows, tray, events, IPC. Features enabled: `tray-icon`, `image-png`, `image-ico`. |
| `tauri-build` | 2.7.4 | Apache-2.0 OR MIT | Build-time Tauri code generation. |
| `tauri-plugin-autostart` | 2.7.0 | Apache-2.0 OR MIT | Per-user launch-at-login integration. |
| `tauri-plugin-dialog` | 2.8.3 | Apache-2.0 OR MIT | Native file dialogs and startup error dialog. |
| `tauri-plugin-global-shortcut` | 2.4.1 | Apache-2.0 OR MIT | Global Ctrl+Alt+B/D/W/X shortcuts. |
| `tauri-plugin-single-instance` | 2.5.4 | Apache-2.0 OR MIT | Focus the existing window instead of starting a second copy. |
| `serde` | 1.0.229 | MIT OR Apache-2.0 | Serialization for commands and typed data. |
| `serde_json` | 1.0.154 | MIT OR Apache-2.0 | Board/settings JSON. |
| `uuid` | 1.29.0 | Apache-2.0 OR MIT | Board IDs and temporary file names. |
| `chrono` | 0.4.45 | MIT OR Apache-2.0 | ISO timestamps and snapshot names. |
| `base64` | 0.22.1 | MIT OR Apache-2.0 | Decoding PNG export data sent from the webview. |
| `windows` | 0.62.2 | MIT OR Apache-2.0 | Windows-only desktop canvas host: Shell COM (`IFolderView2`) icon geometry, Win32 handles, and COM initialization. |
| `windows-sys` | 0.61.2 | MIT OR Apache-2.0 | Windows-only desktop canvas host: `WH_MOUSE_LL` hook, window messages, DPI, monitor, and window/parent APIs. |
| `tempfile` | 3.27.0 | MIT OR Apache-2.0 | Development-only isolated roots for Rust tests. |

All direct Rust dependencies are dual-licensed under Apache-2.0 and/or MIT; no
GPL/AGPL dependency is used directly. The lockfile also contains transitive
crates under permissive licenses. No third-party Rust source was vendored into
this repository.

## Platform components (not redistributed by Underlay)

- **Microsoft Edge WebView2 Runtime** (proprietary Microsoft component) renders
  the UI on Windows. Tauri uses the Evergreen runtime installed by Windows/Edge.
  Underlay does not bundle or redistribute WebView2 binaries. If the runtime is
  absent, the OS may prompt the user to install it.
- **Rust toolchain and Windows SDK** are build-time prerequisites, not shipped.
- **Node.js/npm** are build-time prerequisites, not shipped.

## Excalidraw assets copied into the application

`scripts/copy-excalidraw-assets.mjs` copies
`node_modules/@excalidraw/excalidraw/dist/prod/fonts` and `locales` into
`public/excalidraw-assets/` at predev/prebuild (about 15 MB). These files are
served locally by setting `window.EXCALIDRAW_ASSET_PATH = "/excalidraw-assets/"`.
This avoids runtime CDN font downloads.

The installed npm distribution does not include a per-font license file in that
folder. The fonts originate from the Excalidraw project, which is MIT-licensed,
but the individual font families may carry their own OFL or other licenses. This
audit therefore does **not** claim specific font licenses. Before any public
redistribution, the exact font license texts and attribution requirements must be
collected and included in the release. Until then the app is a private build, which
matches the brief's restriction on public release.

## License compatibility summary

- The application source has no declared project license yet. Choosing and adding
  one is required before publishing source or binaries.
- The runtime stack is MIT / Apache-2.0 / dual MIT-Apache-2.0 only. This is
  compatible with an eventual permissive open-source release.
- Lively Wallpaper (GPL-3.0) and tldraw (separate license key/watermark terms) were
  evaluated and deliberately not incorporated. See `docs/ARCHITECTURE.md`.
- Excalidraw's npm package and the installed React packages carry MIT licenses.
  Copyright notices from those packages must be preserved in a public release.
- No dependency requires network access or a paid license key at runtime.

## Reproducibility

- `package-lock.json` pins the npm tree; install with `npm ci`.
- `src-tauri/Cargo.lock` pins the Rust tree; build with `--locked` for release
  verification if the lockfile is unchanged.
- Exact toolchain observed in the build shell on 2026-10-27:
  Node `v22.15.1`, rustc/cargo `1.98.1`, Tauri CLI `2.12.4`. The system also has
  a Node 24.18.0 installation reported by other tools; the build shell used
  22.15.1, matching the earlier build.
- The desktop canvas adds `windows` 0.62.2 and `windows-sys` 0.61.2 as
  Windows-only direct dependencies. Both are MIT OR Apache-2.0; no GPL code was
  linked, copied, or vendored.
- No vulnerability scanner (`npm audit`, `cargo audit`) was run as part of this
  build. That is a documented gap, not a claim of a clean scan.
