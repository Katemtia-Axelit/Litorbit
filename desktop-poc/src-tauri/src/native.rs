use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, Position, Size, WebviewWindow,
};

pub const COMPONENT_LABELS: [&str; 4] = ["clock", "mal", "folder", "dock"];
pub const DWMWA_SYSTEMBACKDROP_TYPE: u32 = 38;
pub const DWMSBT_TRANSIENTWINDOW: i32 = 3;

const WS_EX_TRANSPARENT_FLAG: u32 = 0x0000_0020;
const WS_EX_LAYERED_FLAG: u32 = 0x0008_0000;
const WS_EX_TOPMOST_FLAG: u32 = 0x0000_0008;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RectI32 {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowPolicy {
    pub label: &'static str,
    pub default_w: i32,
    pub default_h: i32,
    pub min_w: i32,
    pub min_h: i32,
    pub max_w: i32,
    pub max_h: i32,
    pub allow_resize: bool,
    pub allow_topmost: bool,
    pub allow_fullscreen: bool,
    pub allow_system_settings_write: bool,
    pub focus_on_show: bool,
    pub skip_taskbar: bool,
}

pub fn window_policy(label: &str) -> Option<WindowPolicy> {
    match label {
        "clock" => Some(WindowPolicy {
            label: "clock",
            default_w: 272,
            default_h: 148,
            min_w: 220,
            min_h: 124,
            max_w: 460,
            max_h: 420,
            allow_resize: false,
            allow_topmost: false,
            allow_fullscreen: false,
            allow_system_settings_write: false,
            focus_on_show: false,
            skip_taskbar: true,
        }),
        "mal" => Some(WindowPolicy {
            label: "mal",
            default_w: 272,
            default_h: 228,
            min_w: 240,
            min_h: 150,
            max_w: 420,
            max_h: 340,
            allow_resize: false,
            allow_topmost: false,
            allow_fullscreen: false,
            allow_system_settings_write: false,
            focus_on_show: false,
            skip_taskbar: true,
        }),
        "folder" => Some(WindowPolicy {
            label: "folder",
            default_w: 328,
            default_h: 268,
            min_w: 240,
            min_h: 180,
            max_w: 640,
            max_h: 520,
            allow_resize: true,
            allow_topmost: false,
            allow_fullscreen: false,
            allow_system_settings_write: false,
            focus_on_show: false,
            skip_taskbar: true,
        }),
        "dock" => Some(WindowPolicy {
            label: "dock",
            default_w: 476,
            default_h: 72,
            min_w: 360,
            min_h: 64,
            max_w: 720,
            max_h: 104,
            allow_resize: false,
            allow_topmost: false,
            allow_fullscreen: false,
            allow_system_settings_write: false,
            focus_on_show: false,
            skip_taskbar: true,
        }),
        _ => None,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum HitBoundaryState {
    Proven,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HitBoundaryEvidence {
    pub hwnd_valid: bool,
    pub visible: bool,
    pub has_ws_ex_layered: bool,
    pub has_ws_ex_transparent: bool,
    pub has_ws_ex_topmost: bool,
    pub interactive_desktop_verified: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HitBoundaryResult {
    pub state: HitBoundaryState,
    pub reason: String,
    pub css_proof_accepted: bool,
    pub safe_hidden: bool,
    pub evidence: HitBoundaryEvidence,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DwmBackdropStatus {
    pub attempted: bool,
    pub attribute: u32,
    pub requested_backdrop: i32,
    pub hresult: i32,
    pub hresult_hex: String,
    pub fallback_active: bool,
    pub mode: String,
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopHostInfo {
    pub found: bool,
    pub host_class: String,
    pub hwnd_hex: String,
    pub def_view_hex: String,
    pub list_view_hex: String,
    pub process_id: u32,
    pub process_image: String,
    pub process_verified: bool,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowDiagnostic {
    pub label: String,
    pub hwnd_hex: String,
    pub dpi_scale: f64,
    pub bounds: RectI32,
    pub work_area: RectI32,
    pub dwm: DwmBackdropStatus,
    pub hit_boundary: HitBoundaryResult,
    pub policy: WindowPolicy,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsSnapshot {
    pub platform: String,
    pub z_order_status: String,
    pub z_order_detail: String,
    pub desktop_host: DesktopHostInfo,
    pub windows: Vec<WindowDiagnostic>,
}

pub struct RuntimeStore {
    pub dwm_by_label: HashMap<String, DwmBackdropStatus>,
    pub hit_by_label: HashMap<String, HitBoundaryResult>,
    pub desktop_host: DesktopHostInfo,
    pub z_order_status: String,
    pub z_order_detail: String,
}

impl Default for RuntimeStore {
    fn default() -> Self {
        Self {
            dwm_by_label: HashMap::new(),
            hit_by_label: HashMap::new(),
            desktop_host: DesktopHostInfo {
                found: false,
                host_class: "NONE".to_string(),
                hwnd_hex: "0x0".to_string(),
                def_view_hex: "0x0".to_string(),
                list_view_hex: "0x0".to_string(),
                process_id: 0,
                process_image: String::new(),
                process_verified: false,
                detail: "NOT_INITIALIZED".to_string(),
            },
            z_order_status: "UNKNOWN".to_string(),
            z_order_detail: "NOT_INITIALIZED".to_string(),
        }
    }
}

/// Clamps a requested rectangle to [min, max] bounds and inside the target monitor work area.
pub fn clamp_to_work_area(
    requested: RectI32,
    work_area: RectI32,
    min_w: i32,
    min_h: i32,
    max_w: i32,
    max_h: i32,
) -> RectI32 {
    let safe_work_w = work_area.width.max(1);
    let safe_work_h = work_area.height.max(1);

    let effective_max_w = max_w.max(min_w).min(safe_work_w);
    let effective_max_h = max_h.max(min_h).min(safe_work_h);
    let effective_min_w = min_w.min(effective_max_w);
    let effective_min_h = min_h.min(effective_max_h);

    let width = requested.width.clamp(effective_min_w, effective_max_w);
    let height = requested.height.clamp(effective_min_h, effective_max_h);

    let max_x = work_area.x + (safe_work_w - width).max(0);
    let max_y = work_area.y + (safe_work_h - height).max(0);

    let x = requested.x.clamp(work_area.x, max_x);
    let y = requested.y.clamp(work_area.y, max_y);

    RectI32 {
        x,
        y,
        width,
        height,
    }
}

pub fn scale_px(logical: i32, dpi_scale: f64) -> i32 {
    ((logical as f64) * dpi_scale.max(0.5)).round() as i32
}

pub fn classify_dwm_result(
    attempted: bool,
    attribute: u32,
    requested_backdrop: i32,
    hresult: i32,
    detail: impl Into<String>,
) -> DwmBackdropStatus {
    let hresult_hex = format!("0x{:08X}", hresult as u32);
    let fallback_active = !attempted || hresult < 0;
    let mode = if fallback_active {
        "CSS_TRANSLUCENT_FALLBACK".to_string()
    } else {
        "DWM_SYSTEM_BACKDROP".to_string()
    };

    DwmBackdropStatus {
        attempted,
        attribute,
        requested_backdrop,
        hresult,
        hresult_hex,
        fallback_active,
        mode,
        detail: detail.into(),
    }
}

pub fn is_expected_explorer_image(image_path: &str, windir: Option<&str>) -> bool {
    let trimmed = image_path.trim();
    if trimmed.is_empty() {
        return false;
    }
    let normalized = trimmed.replace('/', "\\").to_ascii_lowercase();
    let Some(file_name) = Path::new(&normalized).file_name().and_then(|s| s.to_str()) else {
        return false;
    };
    if file_name != "explorer.exe" {
        return false;
    }

    match windir {
        Some(dir) if !dir.trim().is_empty() => {
            let expected = format!(
                "{}\\explorer.exe",
                dir.trim()
                    .trim_end_matches(['\\', '/'])
                    .replace('/', "\\")
                    .to_ascii_lowercase()
            );
            normalized == expected
        }
        _ => true,
    }
}

pub fn evaluate_desktop_layer_status(
    host_found: bool,
    process_verified: bool,
    all_positioned: bool,
    verified_above_host: bool,
    any_topmost: bool,
    reason: &str,
) -> (String, String) {
    if !host_found {
        return (
            "UNKNOWN".to_string(),
            format!("DESKTOP_HOST_NOT_FOUND: {}", reason),
        );
    }
    if !process_verified {
        return (
            "UNKNOWN".to_string(),
            format!("HOST_PROCESS_UNVERIFIED: {}", reason),
        );
    }
    if any_topmost {
        return (
            "UNKNOWN".to_string(),
            format!("TOPMOST_STYLE_DETECTED: {}", reason),
        );
    }
    if !all_positioned || !verified_above_host {
        return (
            "UNKNOWN".to_string(),
            format!("Z_ORDER_NOT_CONFIRMED: {}", reason),
        );
    }
    ("ORDERED".to_string(), reason.to_string())
}

/// Evaluates native hit-test boundary without ever accepting CSS rules as hit-through proof.
pub fn evaluate_hit_boundary_from_probe(
    hwnd_valid: bool,
    visible: bool,
    ex_style: u32,
    interactive_desktop_verified: bool,
    note: &str,
) -> HitBoundaryResult {
    let has_ws_ex_layered = (ex_style & WS_EX_LAYERED_FLAG) != 0;
    let has_ws_ex_transparent = (ex_style & WS_EX_TRANSPARENT_FLAG) != 0;
    let has_ws_ex_topmost = (ex_style & WS_EX_TOPMOST_FLAG) != 0;

    let evidence = HitBoundaryEvidence {
        hwnd_valid,
        visible,
        has_ws_ex_layered,
        has_ws_ex_transparent,
        has_ws_ex_topmost,
        interactive_desktop_verified,
    };

    if !hwnd_valid {
        return HitBoundaryResult {
            state: HitBoundaryState::Unknown,
            reason: format!("INVALID_OWN_HWND: {}", note),
            css_proof_accepted: false,
            safe_hidden: !visible,
            evidence,
        };
    }

    if has_ws_ex_topmost {
        return HitBoundaryResult {
            state: HitBoundaryState::Unknown,
            reason: format!("FORBIDDEN_TOPMOST_STYLE_PRESENT: {}", note),
            css_proof_accepted: false,
            safe_hidden: !visible,
            evidence,
        };
    }

    if !interactive_desktop_verified {
        return HitBoundaryResult {
            state: HitBoundaryState::Unknown,
            reason: format!(
                "NATIVE_HIT_BOUNDARY_UNPROVEN_WITHOUT_INTERACTIVE_DESKTOP (css_proof=false, layered={}): {}",
                has_ws_ex_layered, note
            ),
            css_proof_accepted: false,
            safe_hidden: !visible,
            evidence,
        };
    }

    if !has_ws_ex_layered && !has_ws_ex_transparent {
        return HitBoundaryResult {
            state: HitBoundaryState::Unknown,
            reason: format!("LAYERED_OR_HIT_BOUNDARY_ABSENT: {}", note),
            css_proof_accepted: false,
            safe_hidden: !visible,
            evidence,
        };
    }

    HitBoundaryResult {
        state: HitBoundaryState::Proven,
        reason: note.to_string(),
        css_proof_accepted: false,
        safe_hidden: false,
        evidence,
    }
}

pub fn should_safe_hide(probe: &HitBoundaryResult) -> bool {
    probe.state == HitBoundaryState::Unknown
}

#[cfg(windows)]
mod win32 {
    use super::*;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, HWND, LPARAM, RECT};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, FindWindowExW, FindWindowW, GetClassNameW, GetWindow, GetWindowLongW,
        GetWindowThreadProcessId, IsWindow, SetWindowPos, SystemParametersInfoW, GWL_EXSTYLE,
        GW_HWNDPREV, SPI_GETWORKAREA, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
    };

    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const MONITOR_DEFAULTTONEAREST: u32 = 2;

    #[repr(C)]
    struct MonitorInfo {
        cb_size: u32,
        rc_monitor: RECT,
        rc_work: RECT,
        dw_flags: u32,
    }

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: HWND,
            dw_attribute: u32,
            pv_attribute: *const core::ffi::c_void,
            cb_attribute: u32,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(
            dw_desired_access: u32,
            b_inherit_handle: i32,
            dw_process_id: u32,
        ) -> HANDLE;

        fn QueryFullProcessImageNameW(
            h_process: HANDLE,
            dw_flags: u32,
            lp_exe_name: *mut u16,
            lpdw_size: *mut u32,
        ) -> i32;
    }

    #[link(name = "user32")]
    extern "system" {
        fn MonitorFromWindow(hwnd: HWND, dw_flags: u32) -> *mut core::ffi::c_void;
        fn GetMonitorInfoW(h_monitor: *mut core::ffi::c_void, lpmi: *mut MonitorInfo) -> i32;
        fn GetDpiForWindow(hwnd: HWND) -> u32;
        fn IsWindowVisible(hwnd: HWND) -> i32;
    }

    fn to_wide_null(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn get_class_name(hwnd: HWND) -> String {
        let mut buf = [0u16; 128];
        let len = unsafe { GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
        if len <= 0 {
            return String::new();
        }
        String::from_utf16_lossy(&buf[..len as usize])
    }

    fn query_process_image(pid: u32) -> Option<String> {
        if pid == 0 || pid == std::process::id() {
            return None;
        }
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if handle.is_null() {
            return None;
        }
        let mut buf = vec![0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = unsafe { QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut len) };
        unsafe { CloseHandle(handle) };
        if ok == 0 || len == 0 {
            return None;
        }
        Some(String::from_utf16_lossy(&buf[..len as usize]))
    }

    fn verify_window_explorer(hwnd: HWND) -> (u32, String, bool) {
        if hwnd.is_null() || unsafe { IsWindow(hwnd) } == 0 {
            return (0, String::new(), false);
        }
        let mut pid: u32 = 0;
        let tid = unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
        if tid == 0 || pid == 0 {
            return (0, String::new(), false);
        }
        let image = query_process_image(pid).unwrap_or_default();
        let windir = std::env::var("WINDIR").ok();
        let verified = is_expected_explorer_image(&image, windir.as_deref());
        (pid, image, verified)
    }

    fn find_desktop_children(parent: HWND) -> Option<(HWND, HWND)> {
        let def_view_cls = to_wide_null("SHELLDLL_DefView");
        let list_view_cls = to_wide_null("SysListView32");
        let def_view = unsafe {
            FindWindowExW(
                parent,
                std::ptr::null_mut(),
                def_view_cls.as_ptr(),
                std::ptr::null(),
            )
        };
        if def_view.is_null() {
            return None;
        }
        let list_view = unsafe {
            FindWindowExW(
                def_view,
                std::ptr::null_mut(),
                list_view_cls.as_ptr(),
                std::ptr::null(),
            )
        };
        if list_view.is_null() {
            return None;
        }
        Some((def_view, list_view))
    }

    struct WorkerSearch {
        host: Option<(HWND, HWND, HWND, String)>,
    }

    unsafe extern "system" fn enum_worker_w(hwnd: HWND, lparam: LPARAM) -> i32 {
        let search = &mut *(lparam as *mut WorkerSearch);
        if get_class_name(hwnd) == "WorkerW" {
            if let Some((def_view, list_view)) = find_desktop_children(hwnd) {
                search.host = Some((hwnd, def_view, list_view, "WorkerW".to_string()));
                return 0;
            }
        }
        1
    }

    pub fn discover_desktop_host() -> DesktopHostInfo {
        let progman_cls = to_wide_null("Progman");
        let progman = unsafe { FindWindowW(progman_cls.as_ptr(), std::ptr::null()) };

        let candidate = if !progman.is_null() {
            if let Some((def_view, list_view)) = find_desktop_children(progman) {
                Some((progman, def_view, list_view, "Progman".to_string()))
            } else {
                let mut search = WorkerSearch { host: None };
                unsafe {
                    EnumWindows(
                        Some(enum_worker_w),
                        (&mut search as *mut WorkerSearch) as LPARAM,
                    )
                };
                search.host
            }
        } else {
            let mut search = WorkerSearch { host: None };
            unsafe {
                EnumWindows(
                    Some(enum_worker_w),
                    (&mut search as *mut WorkerSearch) as LPARAM,
                )
            };
            search.host
        };

        let Some((host_hwnd, def_view, list_view, host_class)) = candidate else {
            return DesktopHostInfo {
                found: false,
                host_class: "NONE".to_string(),
                hwnd_hex: "0x0".to_string(),
                def_view_hex: "0x0".to_string(),
                list_view_hex: "0x0".to_string(),
                process_id: 0,
                process_image: String::new(),
                process_verified: false,
                detail: "No Progman/WorkerW with SHELLDLL_DefView+SysListView32 found".to_string(),
            };
        };

        let (host_pid, host_image, host_ok) = verify_window_explorer(host_hwnd);
        let (list_pid, _, list_ok) = verify_window_explorer(list_view);
        let verified = host_ok && list_ok && host_pid == list_pid;

        let detail = if verified {
            "Read-only desktop icon host verified as Windows Explorer".to_string()
        } else {
            format!(
                "Explorer verification failed (host_ok={}, list_ok={}, host_pid={}, list_pid={})",
                host_ok, list_ok, host_pid, list_pid
            )
        };

        DesktopHostInfo {
            found: true,
            host_class,
            hwnd_hex: format!("0x{:X}", host_hwnd as usize),
            def_view_hex: format!("0x{:X}", def_view as usize),
            list_view_hex: format!("0x{:X}", list_view as usize),
            process_id: host_pid,
            process_image: host_image,
            process_verified: verified,
            detail,
        }
    }

    fn parse_hwnd_hex(hex: &str) -> Option<isize> {
        let stripped = hex.strip_prefix("0x").or_else(|| hex.strip_prefix("0X"))?;
        usize::from_str_radix(stripped, 16).ok().map(|v| v as isize)
    }

    fn is_topmost(hwnd: HWND) -> bool {
        let ex_style = unsafe { GetWindowLongW(hwnd, GWL_EXSTYLE) } as u32;
        (ex_style & WS_EX_TOPMOST_FLAG) != 0
    }

    /// Places own HWNDs immediately above the verified desktop host and below normal app windows.
    pub fn apply_non_topmost_zorder(
        host: &DesktopHostInfo,
        own_hwnds: &[isize],
    ) -> (String, String) {
        if own_hwnds.is_empty() {
            return ("UNKNOWN".to_string(), "NO_OWN_WINDOWS".to_string());
        }

        let host_raw = match parse_hwnd_hex(&host.hwnd_hex) {
            Some(v) if v != 0 => v as HWND,
            _ => {
                return evaluate_desktop_layer_status(
                    false,
                    false,
                    false,
                    false,
                    false,
                    &host.detail,
                )
            }
        };

        if !host.found || !host.process_verified || unsafe { IsWindow(host_raw) } == 0 {
            return evaluate_desktop_layer_status(
                host.found,
                host.process_verified,
                false,
                false,
                false,
                &host.detail,
            );
        }

        let mut insert_after: HWND = unsafe { GetWindow(host_raw, GW_HWNDPREV) };
        let mut hops = 0;
        while !insert_after.is_null() && hops < 64 {
            let candidate = insert_after as isize;
            if !own_hwnds.contains(&candidate) {
                break;
            }
            insert_after = unsafe { GetWindow(insert_after, GW_HWNDPREV) };
            hops += 1;
        }

        let mut all_ok = true;
        let mut prev_anchor = insert_after;
        for &raw in own_hwnds {
            let hwnd = raw as HWND;
            if hwnd.is_null() || unsafe { IsWindow(hwnd) } == 0 {
                all_ok = false;
                continue;
            }
            if prev_anchor.is_null() {
                all_ok = false;
                continue;
            }
            let ok = unsafe {
                SetWindowPos(
                    hwnd,
                    prev_anchor,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE,
                )
            };
            if ok == 0 {
                all_ok = false;
            } else {
                prev_anchor = hwnd;
            }
        }

        let any_topmost = own_hwnds
            .iter()
            .any(|&raw| raw != 0 && is_topmost(raw as HWND));

        let mut remaining: Vec<isize> = own_hwnds.to_vec();
        let mut cursor = unsafe { GetWindow(host_raw, GW_HWNDPREV) };
        let mut steps = 0;
        while !cursor.is_null() && !remaining.is_empty() && steps < 96 {
            let cur = cursor as isize;
            remaining.retain(|&x| x != cur);
            cursor = unsafe { GetWindow(cursor, GW_HWNDPREV) };
            steps += 1;
        }

        let verified_above_host = remaining.is_empty();
        let reason = if all_ok && verified_above_host && !any_topmost {
            format!(
                "Ordered {} own HWNDs above {} ({}) with SWP_NOACTIVATE",
                own_hwnds.len(),
                host.host_class,
                host.hwnd_hex
            )
        } else {
            format!(
                "all_ok={}, verified_above_host={}, any_topmost={}, anchor_null={}",
                all_ok,
                verified_above_host,
                any_topmost,
                insert_after.is_null()
            )
        };

        evaluate_desktop_layer_status(
            host.found,
            host.process_verified,
            all_ok,
            verified_above_host,
            any_topmost,
            &reason,
        )
    }

    pub fn probe_hwnd_hit_boundary(hwnd_raw: isize) -> HitBoundaryResult {
        let hwnd = hwnd_raw as HWND;
        let hwnd_valid = !hwnd.is_null() && unsafe { IsWindow(hwnd) } != 0;
        if !hwnd_valid {
            return evaluate_hit_boundary_from_probe(
                false,
                false,
                0,
                false,
                "Own HWND handle is invalid",
            );
        }
        let visible = unsafe { IsWindowVisible(hwnd) } != 0;
        let ex_style = unsafe { GetWindowLongW(hwnd, GWL_EXSTYLE) } as u32;
        evaluate_hit_boundary_from_probe(
            true,
            visible,
            ex_style,
            false,
            "Win32 GWL_EXSTYLE inspected; interactive desktop hit-through requires coordinated manual verification",
        )
    }

    pub fn apply_dwm_backdrop(hwnd_raw: isize) -> DwmBackdropStatus {
        let hwnd = hwnd_raw as HWND;
        if hwnd.is_null() || unsafe { IsWindow(hwnd) } == 0 {
            return classify_dwm_result(
                false,
                DWMWA_SYSTEMBACKDROP_TYPE,
                DWMSBT_TRANSIENTWINDOW,
                -1,
                "Invalid HWND; using CSS fallback",
            );
        }

        let backdrop = DWMSBT_TRANSIENTWINDOW;
        let hr = unsafe {
            DwmSetWindowAttribute(
                hwnd,
                DWMWA_SYSTEMBACKDROP_TYPE,
                (&backdrop as *const i32).cast(),
                std::mem::size_of::<i32>() as u32,
            )
        };
        let detail = if hr >= 0 {
            "DWMWA_SYSTEMBACKDROP_TYPE (Transient/Acrylic) applied".to_string()
        } else {
            "DwmSetWindowAttribute returned failure HRESULT; using CSS fallback".to_string()
        };

        classify_dwm_result(
            true,
            DWMWA_SYSTEMBACKDROP_TYPE,
            DWMSBT_TRANSIENTWINDOW,
            hr,
            detail,
        )
    }

    pub fn get_work_area_and_dpi(hwnd_raw: isize, fallback_scale: f64) -> (RectI32, f64) {
        let hwnd = hwnd_raw as HWND;
        let mut rect = RECT {
            left: 0,
            top: 0,
            right: 1280,
            bottom: 720,
        };

        let mut got_monitor = false;
        if !hwnd.is_null() {
            let hmon = unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) };
            if !hmon.is_null() {
                let mut info = MonitorInfo {
                    cb_size: std::mem::size_of::<MonitorInfo>() as u32,
                    rc_monitor: RECT {
                        left: 0,
                        top: 0,
                        right: 0,
                        bottom: 0,
                    },
                    rc_work: RECT {
                        left: 0,
                        top: 0,
                        right: 0,
                        bottom: 0,
                    },
                    dw_flags: 0,
                };
                if unsafe { GetMonitorInfoW(hmon, &mut info) } != 0 {
                    rect = info.rc_work;
                    got_monitor = true;
                }
            }
        }

        if !got_monitor {
            unsafe {
                SystemParametersInfoW(
                    SPI_GETWORKAREA,
                    0,
                    (&mut rect as *mut RECT).cast(),
                    0,
                );
            }
        }

        let dpi = if !hwnd.is_null() {
            unsafe { GetDpiForWindow(hwnd) }
        } else {
            0
        };
        let scale = if dpi > 0 {
            (dpi as f64) / 96.0
        } else {
            fallback_scale.max(1.0)
        };

        let work = RectI32 {
            x: rect.left,
            y: rect.top,
            width: (rect.right - rect.left).max(1),
            height: (rect.bottom - rect.top).max(1),
        };
        (work, scale)
    }

    pub fn window_hwnd_raw(window: &WebviewWindow) -> isize {
        window.hwnd().map(|h| h.0 as isize).unwrap_or(0)
    }
}

#[cfg(not(windows))]
mod win32 {
    use super::*;

    pub fn discover_desktop_host() -> DesktopHostInfo {
        DesktopHostInfo {
            found: false,
            host_class: "UNSUPPORTED".to_string(),
            hwnd_hex: "0x0".to_string(),
            def_view_hex: "0x0".to_string(),
            list_view_hex: "0x0".to_string(),
            process_id: 0,
            process_image: String::new(),
            process_verified: false,
            detail: "Non-Windows platform".to_string(),
        }
    }

    pub fn apply_non_topmost_zorder(
        _host: &DesktopHostInfo,
        _own_hwnds: &[isize],
    ) -> (String, String) {
        (
            "UNKNOWN".to_string(),
            "UNSUPPORTED_NON_WINDOWS".to_string(),
        )
    }

    pub fn probe_hwnd_hit_boundary(_hwnd_raw: isize) -> HitBoundaryResult {
        evaluate_hit_boundary_from_probe(false, false, 0, false, "UNSUPPORTED_NON_WINDOWS")
    }

    pub fn apply_dwm_backdrop(_hwnd_raw: isize) -> DwmBackdropStatus {
        classify_dwm_result(
            false,
            DWMWA_SYSTEMBACKDROP_TYPE,
            DWMSBT_TRANSIENTWINDOW,
            -1,
            "Non-Windows platform; CSS fallback active",
        )
    }

    pub fn get_work_area_and_dpi(_hwnd_raw: isize, fallback_scale: f64) -> (RectI32, f64) {
        (
            RectI32 {
                x: 0,
                y: 0,
                width: 1280,
                height: 720,
            },
            fallback_scale.max(1.0),
        )
    }

    pub fn window_hwnd_raw(_window: &WebviewWindow) -> isize {
        0
    }
}

pub use win32::{
    apply_dwm_backdrop, apply_non_topmost_zorder, discover_desktop_host, get_work_area_and_dpi,
    probe_hwnd_hit_boundary, window_hwnd_raw,
};

pub fn probe_native_hit_boundary(window: &WebviewWindow) -> HitBoundaryResult {
    let hwnd_raw = win32::window_hwnd_raw(window);
    win32::probe_hwnd_hit_boundary(hwnd_raw)
}

pub fn safe_hide_if_unproven(window: &WebviewWindow, probe: &HitBoundaryResult) -> HitBoundaryResult {
    if !should_safe_hide(probe) {
        return probe.clone();
    }
    let hidden = window.hide().is_ok();
    let mut updated = probe.clone();
    if hidden {
        updated.safe_hidden = true;
        updated.evidence.visible = false;
        updated.reason = format!("SAFE_HIDDEN_UNPROVEN: {}", updated.reason);
    }
    updated
}

pub fn read_window_bounds(window: &WebviewWindow, default_w: i32, default_h: i32) -> RectI32 {
    let pos = window
        .outer_position()
        .unwrap_or(PhysicalPosition::new(0, 0));
    let size = window
        .outer_size()
        .unwrap_or(PhysicalSize::new(default_w as u32, default_h as u32));
    RectI32 {
        x: pos.x,
        y: pos.y,
        width: size.width as i32,
        height: size.height as i32,
    }
}

pub fn apply_clamped_window_bounds(
    window: &WebviewWindow,
    label: &str,
    req_x: Option<i32>,
    req_y: Option<i32>,
    logical_w: i32,
    logical_h: i32,
) -> Option<RectI32> {
    let policy = window_policy(label)?;
    let hwnd_raw = win32::window_hwnd_raw(window);
    let fallback_scale = window.scale_factor().unwrap_or(1.0);
    let (work_area, dpi_scale) = win32::get_work_area_and_dpi(hwnd_raw, fallback_scale);
    let current = read_window_bounds(window, policy.default_w, policy.default_h);

    let requested = RectI32 {
        x: req_x.unwrap_or(current.x),
        y: req_y.unwrap_or(current.y),
        width: scale_px(logical_w, dpi_scale),
        height: scale_px(logical_h, dpi_scale),
    };

    let clamped = clamp_to_work_area(
        requested,
        work_area,
        scale_px(policy.min_w, dpi_scale),
        scale_px(policy.min_h, dpi_scale),
        scale_px(policy.max_w, dpi_scale),
        scale_px(policy.max_h, dpi_scale),
    );

    let _ = window.set_size(Size::Physical(PhysicalSize::new(
        clamped.width.max(1) as u32,
        clamped.height.max(1) as u32,
    )));
    let _ = window.set_position(Position::Physical(PhysicalPosition::new(
        clamped.x, clamped.y,
    )));
    Some(clamped)
}

pub fn apply_desktop_layer_internal(app: &AppHandle, store: &Mutex<RuntimeStore>) {
    let host = win32::discover_desktop_host();
    let own_hwnds: Vec<isize> = COMPONENT_LABELS
        .iter()
        .filter_map(|label| app.get_webview_window(label))
        .map(|w| win32::window_hwnd_raw(&w))
        .filter(|&h| h != 0)
        .collect();

    let (z_status, z_detail) = win32::apply_non_topmost_zorder(&host, &own_hwnds);
    let mut hit_updates = Vec::new();
    for label in COMPONENT_LABELS {
        if let Some(window) = app.get_webview_window(label) {
            hit_updates.push((label.to_string(), probe_native_hit_boundary(&window)));
        }
    }

    let mut guard = store.lock().expect("native runtime store poisoned");
    guard.desktop_host = host;
    guard.z_order_status = z_status;
    guard.z_order_detail = z_detail;
    for (label, hit) in hit_updates {
        let preserved_hidden = guard
            .hit_by_label
            .get(&label)
            .map(|prev| prev.safe_hidden && !hit.evidence.visible)
            .unwrap_or(false);
        let mut merged = hit;
        if preserved_hidden {
            merged.safe_hidden = true;
        }
        guard.hit_by_label.insert(label, merged);
    }
}

pub fn build_diagnostics_snapshot(app: &AppHandle, store: &Mutex<RuntimeStore>) -> DiagnosticsSnapshot {
    let guard = store.lock().expect("native runtime store poisoned");
    let mut windows = Vec::new();

    for label in COMPONENT_LABELS {
        let Some(window) = app.get_webview_window(label) else {
            continue;
        };
        let Some(policy) = window_policy(label) else {
            continue;
        };
        let hwnd_raw = win32::window_hwnd_raw(&window);
        let fallback_scale = window.scale_factor().unwrap_or(1.0);
        let (work_area, dpi_scale) = win32::get_work_area_and_dpi(hwnd_raw, fallback_scale);
        let bounds = read_window_bounds(&window, policy.default_w, policy.default_h);
        let dwm = guard.dwm_by_label.get(label).cloned().unwrap_or_else(|| {
            classify_dwm_result(
                false,
                DWMWA_SYSTEMBACKDROP_TYPE,
                DWMSBT_TRANSIENTWINDOW,
                -1,
                "DWM not yet probed",
            )
        });
        let hit_boundary = guard
            .hit_by_label
            .get(label)
            .cloned()
            .unwrap_or_else(|| probe_native_hit_boundary(&window));

        windows.push(WindowDiagnostic {
            label: label.to_string(),
            hwnd_hex: format!("0x{:X}", hwnd_raw as usize),
            dpi_scale,
            bounds,
            work_area,
            dwm,
            hit_boundary,
            policy,
        });
    }

    DiagnosticsSnapshot {
        platform: format!("{}/{}", std::env::consts::OS, std::env::consts::ARCH),
        z_order_status: guard.z_order_status.clone(),
        z_order_detail: guard.z_order_detail.clone(),
        desktop_host: guard.desktop_host.clone(),
        windows,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamps_oversized_and_out_of_bounds_rect_to_work_area() {
        let work = RectI32 {
            x: 100,
            y: 40,
            width: 1200,
            height: 700,
        };
        let requested = RectI32 {
            x: 1250,
            y: 710,
            width: 800,
            height: 600,
        };
        let clamped = clamp_to_work_area(requested, work, 240, 180, 640, 520);
        assert_eq!(clamped.width, 640);
        assert_eq!(clamped.height, 520);
        assert_eq!(clamped.x, 100 + 1200 - 640);
        assert_eq!(clamped.y, 40 + 700 - 520);
    }

    #[test]
    fn clamps_below_min_bounds_to_min_size() {
        let work = RectI32 {
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
        };
        let requested = RectI32 {
            x: -50,
            y: -20,
            width: 100,
            height: 80,
        };
        let clamped = clamp_to_work_area(requested, work, 240, 180, 640, 520);
        assert_eq!(
            clamped,
            RectI32 {
                x: 0,
                y: 0,
                width: 240,
                height: 180
            }
        );
    }

    #[test]
    fn dwm_status_reports_active_only_on_non_negative_hresult() {
        let ok = classify_dwm_result(true, 38, 3, 0, "ok");
        assert!(!ok.fallback_active);
        assert_eq!(ok.mode, "DWM_SYSTEM_BACKDROP");
        assert_eq!(ok.hresult_hex, "0x00000000");

        let err = classify_dwm_result(true, 38, 3, -2147024809_i32, "E_INVALIDARG");
        assert!(err.fallback_active);
        assert_eq!(err.mode, "CSS_TRANSLUCENT_FALLBACK");
        assert_eq!(err.hresult_hex, "0x80070057");
    }

    #[test]
    fn explorer_image_check_requires_windows_explorer_exe() {
        assert!(is_expected_explorer_image(
            "C:\\Windows\\explorer.exe",
            Some("C:\\Windows")
        ));
        assert!(is_expected_explorer_image(
            "c:\\WINDOWS\\Explorer.EXE",
            Some("C:\\Windows\\")
        ));
        assert!(!is_expected_explorer_image(
            "C:\\Temp\\explorer.exe",
            Some("C:\\Windows")
        ));
        assert!(!is_expected_explorer_image(
            "C:\\Windows\\notepad.exe",
            Some("C:\\Windows")
        ));
        assert!(!is_expected_explorer_image("", Some("C:\\Windows")));
    }

    #[test]
    fn layer_evaluation_fails_honestly_to_unknown() {
        let (status, _) =
            evaluate_desktop_layer_status(false, false, false, false, false, "missing");
        assert_eq!(status, "UNKNOWN");

        let (status, _) =
            evaluate_desktop_layer_status(true, false, true, true, false, "unverified");
        assert_eq!(status, "UNKNOWN");

        let (status, _) =
            evaluate_desktop_layer_status(true, true, true, true, true, "topmost forbidden");
        assert_eq!(status, "UNKNOWN");

        let (status, _) =
            evaluate_desktop_layer_status(true, true, true, false, false, "z mismatch");
        assert_eq!(status, "UNKNOWN");

        let (status, _) =
            evaluate_desktop_layer_status(true, true, true, true, false, "ordered");
        assert_eq!(status, "ORDERED");
    }

    #[test]
    fn window_policies_forbid_topmost_fullscreen_and_system_writes() {
        for label in COMPONENT_LABELS {
            let p = window_policy(label).expect("policy exists");
            assert!(!p.allow_topmost);
            assert!(!p.allow_fullscreen);
            assert!(!p.allow_system_settings_write);
            assert!(!p.focus_on_show);
            assert!(p.skip_taskbar);
            assert!(p.min_w <= p.default_w && p.default_w <= p.max_w);
            assert!(p.min_h <= p.default_h && p.default_h <= p.max_h);
        }
        assert!(window_policy("unknown").is_none());
    }

    #[test]
    fn hit_boundary_rejects_css_proof_and_triggers_safe_hide_when_unproven() {
        let unverified = evaluate_hit_boundary_from_probe(
            true,
            true,
            WS_EX_LAYERED_FLAG,
            false,
            "headless probe",
        );
        assert_eq!(unverified.state, HitBoundaryState::Unknown);
        assert!(!unverified.css_proof_accepted);
        assert!(should_safe_hide(&unverified));

        let topmost = evaluate_hit_boundary_from_probe(
            true,
            true,
            WS_EX_LAYERED_FLAG | WS_EX_TOPMOST_FLAG,
            true,
            "topmost",
        );
        assert_eq!(topmost.state, HitBoundaryState::Unknown);
        assert!(should_safe_hide(&topmost));

        let invalid = evaluate_hit_boundary_from_probe(false, false, 0, true, "null");
        assert_eq!(invalid.state, HitBoundaryState::Unknown);
        assert!(should_safe_hide(&invalid));

        let proven = evaluate_hit_boundary_from_probe(
            true,
            true,
            WS_EX_LAYERED_FLAG,
            true,
            "verified interactive",
        );
        assert_eq!(proven.state, HitBoundaryState::Proven);
        assert!(!proven.css_proof_accepted);
        assert!(!should_safe_hide(&proven));
    }
}
