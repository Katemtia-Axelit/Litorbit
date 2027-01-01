# Litorbit Desktop POC

Standalone Tauri 2 proof-of-concept for four independent, transparent, frameless desktop component windows (`clock`, `mal`, `folder`, `dock`) layered above the Windows desktop icon host and below ordinary application windows, without modifying M0 or root visuals.

## Architecture & Boundaries

- **Four small component windows** (`desktop-poc/ui/index.html?component=clock|mal|folder|dock`):
  - No fullscreen overlay or transparent click-blocking canvas.
  - Visible materials are strictly constrained inside `.poc-card`.
  - Real Windows wallpaper, Explorer, desktop icons, desktop right-click menu, and taskbar remain active.
- **Win32 & DWM Native Boundary (`desktop-poc/src-tauri/src/native.rs`)**:
  - **Window Policies (`WindowPolicy`)**: All 4 windows enforce `allowTopmost = false`, `allowFullscreen = false`, `allowSystemSettingsWrite = false`, `focusOnShow = false`, `skipTaskbar = true`.
  - **DWM System Backdrop**: Attempts `DwmSetWindowAttribute(DWMWA_SYSTEMBACKDROP_TYPE = 38, DWMSBT_TRANSIENTWINDOW = 3)`, records the exact `HRESULT`, and falls back to translucent CSS (`CSS_TRANSLUCENT_FALLBACK`) if unsupported or failing.
  - **Read-only Desktop Host Discovery**: Inspects `Progman` / `WorkerW` -> `SHELLDLL_DefView` -> `SysListView32` and verifies `explorer.exe` inside `%WINDIR%`.
  - **Safe Z-Ordering (`apply_non_topmost_zorder`)**: Orders only own HWNDs via `SetWindowPos(..., SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE)` immediately above the desktop icon host and below normal app windows. Never uses `TOPMOST`, `SetParent`, shell spawn messages (`0x052C`), hooks, wallpaper writes, private capture, elevation, or global settings.
  - **Honest Native Hit Boundary (`probe_native_hit_boundary`, `safe_hide_if_unproven`)**: CSS rules are never accepted as hit-through proof (`cssProofAccepted = false`). When native hit boundaries cannot be proven without interactive desktop verification, state is reported as `UNKNOWN` and `safe_hide_if_unproven` hides own unproven windows on demand (or at startup if `LITORBIT_POC_AUTO_HIDE_UNPROVEN=1`).
- **Isolated Layout & Rollback (`desktop-poc/src-tauri/src/layout.rs`)**:
  - Independent widget IDs with strict single ownership (`Desktop` / `Folder("folder")` / fixed `Dock`).
  - Supports drag-drop in and out of `Folder`, bounded widget/window sizing, `begin_drag` / `cancel_drag` rollback, and atomic persistence (`save_layout_atomic`) strictly inside Tauri's isolated `app_local_data_dir()`.
  - Any save failure strictly rolls back working memory state and preserves any prior committed file on disk.
- **Read-Only Live MAL Bridge (`desktop-poc/src-tauri/src/mal_bridge.rs`, `desktop-poc/mal-live.cjs`, `desktop-poc/ui/mal-readonly-bridge.cjs`)**:
  - Connects directly to the repository's fixed read-only entry points `readMalSnapshot` and `reconcileMalSnapshots` in `integrations/mal-readonly.cjs` (aligning with `src/mal-live.ts` semantics; does not rely on `mal-projection.json`).
  - Uses explicit configuration (`LITORBIT_MAL_RUNTIME_ROOT`, `CONTROLLER_LOOP_ROOT`, `LITORBIT_MAL_RUNTIME_COMMIT`) or explicit IPC options; `CONTROLLER_LOOP_ROOT` must match the exact `paths.DATA_ROOT` string in `<runtimeRoot>/src/core/paths.js` (never guessed); missing config, unsupported runtime commit, or version mismatch maps honestly to `OFFLINE` / `UNKNOWN`.
  - `mal_bridge.rs` invokes only the fixed trusted `desktop-poc/mal-live.cjs` helper via restricted `node` subprocess with whitelisted CLI flags, bounded timeout (15s), and bounded output (512 KiB). Zero arbitrary commands, zero network probes, zero writes, zero credential/prompt reads.
  - Separates `lease`, `inbox`, `decision`, and historical `build_refusal` from verified worker execution (`VERIFIED_ACTIVITY`); historical refusals never override later verified execution or terminal evidence (`HISTORICAL_SUPERSEDED`).
  - `desktop-poc/ui/app.js` refreshes the `mal` component via a non-overlapping single-flight poller (10s interval) backed by async `spawn_blocking` + `mal_refresh_lock` in `main.rs`, displays bounded per-project phase, source/timestamp, blockers/human-action/next-run, and retains prior rows marked `STALE` when disconnected.
  - Preserves `BEST_EFFORT` consistency and upstream `#38`/`#365` source gaps; distinguishes `REAL_READONLY`, `SYNTHETIC`, and `OFFLINE`.
  - Note: because root `package.json` uses `"type": "module"`, `desktop-poc/tests/mal-live.test.cjs` executes the classic browser script `desktop-poc/ui/app.js` directly inside `node:vm`.

## Automated Tests (Run by Controller)

```powershell
# From repository root:
node --check desktop-poc/ui/mal-readonly-bridge.cjs
node --check desktop-poc/mal-live.cjs
node --check desktop-poc/ui/app.js
node --test desktop-poc/tests/mal-readonly-bridge.test.cjs
node --test desktop-poc/tests/mal-live.test.cjs

# Rust offline tests (note: requires local Cargo cache for serde/tauri crates):
cd desktop-poc\src-tauri
cargo test --offline
```

## Rollback

Revert only the `desktop-poc/` changes (never use `git reset`/`git clean` on unrelated workspace state). No files outside `desktop-poc/` are modified.

## Manual Verification Checklist (Coordinated Real Desktop)

1. **Launch & Placement**: All 4 small windows appear within the monitor work area without overlapping the taskbar or stealing focus.
2. **DWM & Hit Boundary Diagnostics**: Open `Diag` on `Clock`; confirm `HRESULT`, verified `explorer.exe` host, `Z: ORDERED` (or `UNKNOWN`), and `Hit: UNKNOWN` (`cssProofAccepted = false`).
3. **Occlusion & Z-Order**: Open normal windows over the components; verify normal apps cover them without POC windows forcing on top.
4. **Hit-Testing & Desktop Right-Click**: Click and right-click empty desktop space between the 4 windows; verify desktop selection, Explorer icons, and context menu work normally.
5. **Wallpaper & Taskbar**: Confirm real Windows wallpaper and taskbar remain intact; test `Win+D` and wallpaper change.
6. **Layout Drag-Drop, Bounds & Rollback**: Move items between `Folder` and `Desktop`, test `Cancel` rollback and `Save` atomic persistence across restart; verify fixed `Dock` cannot be broken.
7. **Live MAL Read-Only Component**: Confirm `POC // MAL` displays `OFFLINE`/`UNKNOWN` when unconfigured, bounded per-project rows when configured, `STALE (RETAINED)` on disconnect, and non-conflation of lease/refusal vs `VERIFIED_ACTIVITY`.
8. **Mixed DPI & Safe Hide / Exit**: Test mixed DPI clamping, `Safe Hide` on Dock (`safe_hide_unproven`), and `Exit All`.
