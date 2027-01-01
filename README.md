# Litorbit

Local standalone workbench prototype and native desktop validation POC using Tauri 2, WebView2, React, and TypeScript.

## Existing entry points

This repository currently contains two separate entry points:

1. **Root React/Tauri workbench (`src/`, `src-tauri/`)** — standalone workbench prototype with two scenes, a shared bottom Dock, card resizing, drag-and-drop placement checks, Escape drag cancellation, save rollback testing, and unknown-widget slot restoration.
2. **Desktop POC native validation (`desktop-poc/`, `desktop-poc/src-tauri/`)** — standalone Tauri 2 proof-of-concept for four independent transparent frameless component windows (`clock`, `mal`, `folder`, `dock`) used to probe Windows DWM backdrop, non-topmost z-ordering, native hit boundaries, and isolated layout rollback.

## Real read-only bridge

Any live read-only bridge connection requires explicit operator-supplied identity, a trusted release reference, and a matching configuration SHA. If any required configuration, identity, release reference, or SHA is missing or mismatched, the bridge fails closed and stays safely `OFFLINE` / `UNKNOWN` without guessing, network probing, or writing data.

Synthetic feeds and stubs remain clearly separated from live read-only snapshots. No real learning data, business data, credentials, shell embedding, free canvas, or general approval interface is included.

## Run and test locally

Install frontend dependencies from the repository root with `npm ci`.

- `npm run dev` — starts the browser preview. Uses memory storage only; it **cannot** validate native glass, DWM backdrop, hit-testing, or Windows integration.
- `npm run typecheck` — runs TypeScript type checking.
- `npm test` — runs Vitest and the Node integration tests under `integrations/`.
- `npm run build` — builds the frontend bundle.
- `npm run tauri dev` — launches the root desktop window. On Windows this requires a Rust MSVC toolchain, Visual Studio C++ Build Tools with the Windows SDK, and WebView2 Runtime.
- `node --test desktop-poc/tests/mal-readonly-bridge.test.cjs desktop-poc/tests/mal-live.test.cjs` — runs the `desktop-poc` JavaScript bridge and UI tests.
- `cargo test --locked --manifest-path desktop-poc/src-tauri/Cargo.toml` — runs `desktop-poc` Rust tests with its committed `Cargo.lock`.
- `cargo test --manifest-path src-tauri/Cargo.toml` — runs root `src-tauri` Rust tests. Root `src-tauri` does not yet have a `Cargo.lock`, so this check is not locked.

## CI template

`ci/github-actions.yml` is the source workflow template for public release packaging (copied by the controller to the standard GitHub workflow path). It triggers on `push` to `main` and `pull_request`, runs on `windows-latest` with `contents: read` minimal permissions and no secrets, and does not upload logs or private data.

## Windows limitations and current scope

- The standalone root application is not yet a full native transparent desktop host.
- Browser preview and automated frontend tests do not establish native glass rendering or native Windows acceptance.
- Real desktop validation still requires interactive Windows verification for global hotkey registration, show/hide and focus-return cycles, Chinese IME composition, monitor scale factors, DWM backdrop fallback behavior, non-topmost z-ordering, and native hit-through boundaries. Unavailable conditions remain marked `unknown`.
