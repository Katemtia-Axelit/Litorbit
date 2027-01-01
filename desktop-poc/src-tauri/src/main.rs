#![recursion_limit = "256"]
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod layout;
mod mal_bridge;
mod native;

use layout::{
    isolated_layout_path_from_dir, ContainerRef, LayoutSnapshotView, LayoutState, DEFAULT_FOLDER_ID,
};
use mal_bridge::{
    read_authorized_domain_status, read_mal_live, AuthorizedDomainConfig,
    AuthorizedDomainStatusView, MalLiveConfig, MalLiveView, MAL_SCHEMA_VERSION,
};
use native::{
    apply_clamped_window_bounds, apply_desktop_layer_internal, apply_dwm_backdrop,
    build_diagnostics_snapshot, get_work_area_and_dpi, probe_native_hit_boundary,
    safe_hide_if_unproven, window_hwnd_raw, window_policy, DiagnosticsSnapshot, RectI32,
    RuntimeStore, COMPONENT_LABELS,
};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, State, WebviewWindow, WindowEvent};

pub struct PocState {
    exiting: AtomicBool,
    native_store: Mutex<RuntimeStore>,
    layout_store: Mutex<LayoutState>,
    layout_path: Mutex<Option<PathBuf>>,
    mal_config: Mutex<MalLiveConfig>,
    mal_last_good: Mutex<Option<MalLiveView>>,
    mal_refresh_lock: Mutex<()>,
    auth_domain_config: Mutex<AuthorizedDomainConfig>,
    auth_domain_refresh_lock: Mutex<()>,
}

impl Default for PocState {
    fn default() -> Self {
        let default_work = RectI32 {
            x: 0,
            y: 0,
            width: 1280,
            height: 720,
        };
        let default_doc = layout::default_layout_document(default_work);
        let layout_state = LayoutState::new(default_doc, None).expect("default layout valid");
        Self {
            exiting: AtomicBool::new(false),
            native_store: Mutex::new(RuntimeStore::default()),
            layout_store: Mutex::new(layout_state),
            layout_path: Mutex::new(None),
            mal_config: Mutex::new(MalLiveConfig::default()),
            mal_last_good: Mutex::new(None),
            mal_refresh_lock: Mutex::new(()),
            auth_domain_config: Mutex::new(AuthorizedDomainConfig::default()),
            auth_domain_refresh_lock: Mutex::new(()),
        }
    }
}

fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn initialize_components(app: &AppHandle, state: &PocState) {
    let anchor_hwnd = app
        .get_webview_window("clock")
        .map(|w| window_hwnd_raw(&w))
        .unwrap_or(0);
    let fallback_scale = app
        .get_webview_window("clock")
        .and_then(|w| w.scale_factor().ok())
        .unwrap_or(1.0);
    let (work_area, dpi) = get_work_area_and_dpi(anchor_hwnd, fallback_scale);

    // Isolated app-owned layout path only; never reads arbitrary private directories.
    let isolated_path = app
        .path()
        .app_local_data_dir()
        .ok()
        .map(|dir| isolated_layout_path_from_dir(&dir));

    let loaded_layout = LayoutState::load_or_init(isolated_path.as_deref(), work_area);
    let committed_windows = loaded_layout.committed().windows.clone();

    {
        *state.layout_path.lock().expect("layout_path poisoned") = isolated_path;
        *state.layout_store.lock().expect("layout_store poisoned") = loaded_layout;
        *state.mal_config.lock().expect("mal_config poisoned") = MalLiveConfig::from_env();
        *state
            .auth_domain_config
            .lock()
            .expect("auth_domain_config poisoned") = AuthorizedDomainConfig::from_env();
    }

    let auto_hide_unproven = std::env::var("LITORBIT_POC_AUTO_HIDE_UNPROVEN")
        .map(|v| v == "1")
        .unwrap_or(false);

    for label in COMPONENT_LABELS {
        let Some(window) = app.get_webview_window(label) else {
            continue;
        };
        let Some(policy) = window_policy(label) else {
            continue;
        };
        let saved_rect = committed_windows.get(label).copied();
        let req_x = saved_rect.map(|r| r.x);
        let req_y = saved_rect.map(|r| r.y);
        let logical_w = saved_rect
            .map(|r| ((r.width as f64) / dpi.max(0.5)).round() as i32)
            .unwrap_or(policy.default_w);
        let logical_h = saved_rect
            .map(|r| ((r.height as f64) / dpi.max(0.5)).round() as i32)
            .unwrap_or(policy.default_h);

        apply_clamped_window_bounds(&window, label, req_x, req_y, logical_w, logical_h);
        let dwm = apply_dwm_backdrop(window_hwnd_raw(&window));
        let mut hit = probe_native_hit_boundary(&window);

        if auto_hide_unproven && native::should_safe_hide(&hit) {
            hit = safe_hide_if_unproven(&window, &hit);
        } else {
            let _ = window.show();
            hit = probe_native_hit_boundary(&window);
        }

        let mut guard = state.native_store.lock().expect("native store poisoned");
        guard.dwm_by_label.insert(label.to_string(), dwm);
        guard.hit_by_label.insert(label.to_string(), hit);
    }

    apply_desktop_layer_internal(app, &state.native_store);
}

#[tauri::command]
fn get_poc_state(app: AppHandle, state: State<'_, PocState>) -> DiagnosticsSnapshot {
    build_diagnostics_snapshot(&app, &state.native_store)
}

#[tauri::command]
fn apply_desktop_layer(app: AppHandle, state: State<'_, PocState>) -> DiagnosticsSnapshot {
    apply_desktop_layer_internal(&app, &state.native_store);
    build_diagnostics_snapshot(&app, &state.native_store)
}

#[tauri::command]
fn safe_hide_unproven(app: AppHandle, state: State<'_, PocState>) -> DiagnosticsSnapshot {
    let mut updates = Vec::new();
    for label in COMPONENT_LABELS {
        if let Some(window) = app.get_webview_window(label) {
            let probe = probe_native_hit_boundary(&window);
            let result = safe_hide_if_unproven(&window, &probe);
            updates.push((label.to_string(), result));
        }
    }
    {
        let mut guard = state.native_store.lock().expect("native store poisoned");
        for (label, res) in updates {
            guard.hit_by_label.insert(label, res);
        }
    }
    build_diagnostics_snapshot(&app, &state.native_store)
}

#[tauri::command]
fn clamp_bounds(
    app: AppHandle,
    state: State<'_, PocState>,
    component: String,
    x: Option<i32>,
    y: Option<i32>,
    width: i32,
    height: i32,
) -> Result<DiagnosticsSnapshot, String> {
    let Some(window) = app.get_webview_window(&component) else {
        return Err(format!("UNKNOWN_COMPONENT: {}", component));
    };
    if let Some(clamped) = apply_clamped_window_bounds(&window, &component, x, y, width, height) {
        let mut layout = state.layout_store.lock().expect("layout store poisoned");
        let _ = layout.set_window_rect(&component, clamped);
    }
    Ok(build_diagnostics_snapshot(&app, &state.native_store))
}

#[tauri::command]
fn start_window_drag(window: WebviewWindow) -> Result<(), String> {
    window.start_dragging().map_err(|e| format!("DRAG_ERROR: {}", e))
}

#[tauri::command]
fn get_layout_state(state: State<'_, PocState>) -> LayoutSnapshotView {
    state
        .layout_store
        .lock()
        .expect("layout store poisoned")
        .snapshot_view()
}

#[tauri::command]
fn begin_widget_drag(
    state: State<'_, PocState>,
    widget_id: String,
) -> Result<LayoutSnapshotView, String> {
    let mut layout = state.layout_store.lock().expect("layout store poisoned");
    layout.begin_drag(&widget_id).map_err(|e| e.to_string())?;
    Ok(layout.snapshot_view())
}

#[tauri::command]
fn move_widget(
    state: State<'_, PocState>,
    widget_id: String,
    target_kind: String,
    target_id: Option<String>,
    x: i32,
    y: i32,
) -> Result<LayoutSnapshotView, String> {
    let target = match target_kind.as_str() {
        "desktop" => ContainerRef::Desktop,
        "folder" => ContainerRef::Folder(
            target_id.unwrap_or_else(|| DEFAULT_FOLDER_ID.to_string()),
        ),
        "dock" => ContainerRef::Dock,
        other => return Err(format!("UNKNOWN_CONTAINER: {}", other)),
    };
    let mut layout = state.layout_store.lock().expect("layout store poisoned");
    layout
        .move_widget(&widget_id, target, x, y)
        .map_err(|e| e.to_string())?;
    Ok(layout.snapshot_view())
}

#[tauri::command]
fn resize_widget(
    state: State<'_, PocState>,
    widget_id: String,
    width: i32,
    height: i32,
) -> Result<LayoutSnapshotView, String> {
    let mut layout = state.layout_store.lock().expect("layout store poisoned");
    layout
        .resize_widget(&widget_id, width, height)
        .map_err(|e| e.to_string())?;
    Ok(layout.snapshot_view())
}

#[tauri::command]
fn cancel_widget_drag(state: State<'_, PocState>) -> LayoutSnapshotView {
    let mut layout = state.layout_store.lock().expect("layout store poisoned");
    let _ = layout.cancel_drag();
    layout.snapshot_view()
}

#[tauri::command]
fn save_layout(app: AppHandle, state: State<'_, PocState>) -> Result<LayoutSnapshotView, String> {
    let path_opt = state
        .layout_path
        .lock()
        .expect("layout path poisoned")
        .clone();
    let mut layout = state.layout_store.lock().expect("layout store poisoned");

    // Sync current window geometries clamped to policy before atomic commit.
    for label in COMPONENT_LABELS {
        if let Some(window) = app.get_webview_window(label) {
            if let Some(policy) = window_policy(label) {
                let bounds = native::read_window_bounds(&window, policy.default_w, policy.default_h);
                let _ = layout.set_window_rect(label, bounds);
            }
        }
    }

    let Some(path) = path_opt else {
        let _ = layout.cancel_drag();
        return Err("ISOLATED_LAYOUT_PATH_UNAVAILABLE".to_string());
    };

    layout.commit_with_save(&path).map_err(|e| e.to_string())?;
    Ok(layout.snapshot_view())
}

#[tauri::command]
async fn read_mal_live_cmd(
    app: AppHandle,
    runtime_root: Option<String>,
    data_root: Option<String>,
    runtime_commit: Option<String>,
    expected_version: String,
) -> Result<MalLiveView, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<PocState>();
        // Serialize read-only helper polls so timer ticks and manual refreshes never overlap.
        let _refresh_guard = state
            .mal_refresh_lock
            .lock()
            .expect("mal_refresh_lock poisoned");

        let base_config = state.mal_config.lock().expect("mal_config poisoned").clone();
        let effective_config = base_config.merge_explicit(runtime_root, data_root, runtime_commit);
        let previous = state
            .mal_last_good
            .lock()
            .expect("mal_last_good poisoned")
            .clone();

        let view = read_mal_live(
            &effective_config,
            &expected_version,
            previous.as_ref(),
            None,
            now_epoch_ms(),
        );

        if expected_version == MAL_SCHEMA_VERSION && view.connectivity == "ONLINE" {
            *state.mal_last_good.lock().expect("mal_last_good poisoned") = Some(view.clone());
        }

        view
    })
    .await
    .map_err(|e| format!("MAL_REFRESH_JOIN_ERROR: {}", e))
}

#[tauri::command]
async fn read_authorized_domain_status_cmd(
    app: AppHandle,
    expected_version: String,
) -> Result<AuthorizedDomainStatusView, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<PocState>();
        // Serialize read-only polls so timer ticks and manual refreshes never overlap.
        let _refresh_guard = state
            .auth_domain_refresh_lock
            .lock()
            .expect("auth_domain_refresh_lock poisoned");

        // Config comes strictly from ops-provided environment; frontend passes no paths or commands.
        let config = state
            .auth_domain_config
            .lock()
            .expect("auth_domain_config poisoned")
            .clone();

        read_authorized_domain_status(&config, &expected_version, None, now_epoch_ms())
    })
    .await
    .map_err(|e| format!("AUTH_DOMAIN_REFRESH_JOIN_ERROR: {}", e))
}

#[tauri::command]
fn exit_all(app: AppHandle, state: State<'_, PocState>) {
    state.exiting.store(true, Ordering::Release);
    for label in COMPONENT_LABELS {
        if let Some(window) = app.get_webview_window(label) {
            let _ = window.close();
        }
    }
    app.exit(0);
}

fn main() {
    tauri::Builder::default()
        .manage(PocState::default())
        .setup(|app| {
            let state = app.state::<PocState>();
            initialize_components(app.handle(), &state);
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::Focused(false) = event {
                let app = window.app_handle();
                let state = app.state::<PocState>();
                if !state.exiting.load(Ordering::Acquire) {
                    apply_desktop_layer_internal(app, &state.native_store);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_poc_state,
            apply_desktop_layer,
            safe_hide_unproven,
            clamp_bounds,
            start_window_drag,
            get_layout_state,
            begin_widget_drag,
            move_widget,
            resize_widget,
            cancel_widget_drag,
            save_layout,
            read_mal_live_cmd,
            read_authorized_domain_status_cmd,
            exit_all,
        ])
        .run(tauri::generate_context!())
        .expect("error while running litorbit desktop poc");
}
