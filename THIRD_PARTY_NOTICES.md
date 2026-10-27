# Third-party notices

Underlay's source is released under the MIT License (see [LICENSE](LICENSE)). It
builds on the following third-party projects; their licenses continue to apply to
their code.

## Runtime

| Project | Version | License |
| --- | --- | --- |
| [Excalidraw](https://github.com/excalidraw/excalidraw) | 0.18.1 | MIT |
| [React](https://github.com/facebook/react) / ReactDOM | 18.3.1 | MIT |
| [Tauri](https://github.com/tauri-apps/tauri) and its official plugins | 2.x | Apache-2.0 OR MIT |

## Rust crates

The direct Rust dependencies are MIT OR Apache-2.0 (or Apache-2.0 OR MIT),
including `serde`, `serde_json`, `uuid`, `chrono`, `base64`, `windows`,
`windows-sys`, and `tempfile`. The full locked list is in
[`src-tauri/Cargo.lock`](src-tauri/Cargo.lock); per-crate license fields are
recorded in [`docs/DEPENDENCY_AUDIT.md`](docs/DEPENDENCY_AUDIT.md).

## Fonts and locales

`scripts/copy-excalidraw-assets.mjs` copies Excalidraw's font and locale assets
from the installed npm package at build time. Those assets are not stored in this
repository. The Excalidraw package is MIT-licensed, but individual font families
may carry their own OFL or similar licenses. Collect and include the exact font
license texts before distributing built binaries.

## Platform components

Underlay does not redistribute Microsoft Edge WebView2, the Rust toolchain, or
Node.js. WebView2 is a proprietary Microsoft component supplied with Windows; the
toolchains are build-time prerequisites.
