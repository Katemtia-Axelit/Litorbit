use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, RunEvent, State, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

mod communication;
mod desktop_host;

const STATE_FILE_NAME: &str = "litorbit-m0-state.json";
const DEFAULT_SHORTCUT: &str = "Ctrl+Alt+Space";
const FOCUS_RETURN_TIMEOUT: Duration = Duration::from_millis(120);
const FOCUS_RETURN_POLL_INTERVAL: Duration = Duration::from_millis(10);
const FOCUS_RETURN_MAX_POLLS: u32 = 12;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NamedCommandReceipt {
    pub command: String,
    pub accepted: bool,
    pub timestamp_ms: u64,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HotkeyDiagnostics {
    pub shortcut: String,
    pub total_invocations: u32,
    pub focus_return_attempts: u32,
    pub focus_return_failures: u32,
    pub failure_rate: f64,
    pub p50_latency_ms: f64,
    pub p95_latency_ms: f64,
    pub last_focus_result: String,
    pub last_source: String,
    pub dpi_info: String,
    pub platform: String,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ExternalTarget {
    hwnd: isize,
    pid: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ForegroundClassification {
    External { hwnd: isize, pid: u32 },
    NoForegroundWindow,
    InvalidWindow { hwnd: isize },
    UnverifiedOwner { hwnd: isize },
    SelfOwned { hwnd: isize, pid: u32 },
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum FocusReturnOutcome {
    Restored { detail: String },
    SkippedNoTarget { detail: String },
    Failed { detail: String },
}

struct RuntimeMetrics {
    shortcut: String,
    total_invocations: u32,
    focus_return_attempts: u32,
    focus_return_failures: u32,
    latencies_ms: Vec<f64>,
    last_focus_result: String,
    last_source: String,
    last_error: Option<String>,
    prev_external_target: Option<ExternalTarget>,
    last_capture_skip_reason: Option<String>,
    focus_generation: u64,
}

impl Default for RuntimeMetrics {
    fn default() -> Self {
        Self {
            shortcut: DEFAULT_SHORTCUT.to_string(),
            total_invocations: 0,
            focus_return_attempts: 0,
            focus_return_failures: 0,
            latencies_ms: Vec::new(),
            last_focus_result: "NONE".to_string(),
            last_source: "NONE".to_string(),
            last_error: None,
            prev_external_target: None,
            last_capture_skip_reason: None,
            focus_generation: 0,
        }
    }
}

pub struct AppRuntimeState {
    metrics: Mutex<RuntimeMetrics>,
}

impl Default for AppRuntimeState {
    fn default() -> Self {
        Self {
            metrics: Mutex::new(RuntimeMetrics::default()),
        }
    }
}

fn current_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn compute_percentile(samples: &[f64], percentile: f64) -> f64 {
    if samples.is_empty() {
        return 0.0;
    }
    let mut sorted = samples.to_vec();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let idx = ((percentile / 100.0) * (sorted.len() - 1) as f64).round() as usize;
    sorted[idx.min(sorted.len() - 1)]
}

pub fn read_state_file(path: &Path) -> Result<Option<String>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let content = fs::read_to_string(path).map_err(|e| format!("IO_ERROR: {}", e))?;
    Ok(Some(content))
}

pub fn write_state_file_atomic(
    path: &Path,
    payload: &str,
    inject_fail: bool,
) -> Result<(), String> {
    if inject_fail {
        return Err("INJECTED_FAULT: simulated save fault (disk untouched)".to_string());
    }

    serde_json::from_str::<serde_json::Value>(payload)
        .map_err(|e| format!("CORRUPT: invalid JSON payload: {}", e))?;

    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("IO_ERROR: create_dir_all: {}", e))?;
    }

    let tmp_path = path.with_extension("json.tmp");
    {
        let mut tmp_file =
            fs::File::create(&tmp_path).map_err(|e| format!("IO_ERROR: create tmp: {}", e))?;
        tmp_file
            .write_all(payload.as_bytes())
            .map_err(|e| format!("IO_ERROR: write tmp: {}", e))?;
        tmp_file
            .sync_all()
            .map_err(|e| format!("IO_ERROR: sync tmp: {}", e))?;
    }

    fs::rename(&tmp_path, path).map_err(|e| {
        let _ = fs::remove_file(&tmp_path);
        format!("IO_ERROR: atomic rename: {}", e)
    })?;

    Ok(())
}

pub fn validate_and_build_receipt(name: &str, timestamp_ms: u64) -> Result<NamedCommandReceipt, String> {
    let detail = match name {
        "OPEN_POMODORO_ENTRY" => "Named Pomodoro entry command accepted (stub only)",
        "OPEN_GACHA_ENTRY" => "Named Card Draw entry command accepted (stub only)",
        "MAL_REFRESH" => "Named MAL read-only refresh command accepted (synthetic)",
        "MAL_PING" => "Named MAL read-only ping command accepted (synthetic)",
        "TOGGLE_FAULT_INJECTION" => "Named fault-injection toggle command accepted",
        _ => return Err(format!("REJECTED_UNLISTED_COMMAND: {}", name)),
    };

    Ok(NamedCommandReceipt {
        command: name.to_string(),
        accepted: true,
        timestamp_ms,
        detail: detail.to_string(),
    })
}

fn state_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("IO_ERROR: app_local_data_dir: {}", e))?;
    Ok(dir.join(STATE_FILE_NAME))
}

/// Classifies a candidate window handle by validity and process ownership.
fn classify_foreground_window(
    hwnd: isize,
    is_valid_window: bool,
    thread_id: u32,
    owner_pid: u32,
    current_pid: u32,
) -> ForegroundClassification {
    if hwnd == 0 {
        return ForegroundClassification::NoForegroundWindow;
    }
    if !is_valid_window {
        return ForegroundClassification::InvalidWindow { hwnd };
    }
    if thread_id == 0 || owner_pid == 0 {
        return ForegroundClassification::UnverifiedOwner { hwnd };
    }
    if owner_pid == current_pid {
        return ForegroundClassification::SelfOwned {
            hwnd,
            pid: owner_pid,
        };
    }
    ForegroundClassification::External {
        hwnd,
        pid: owner_pid,
    }
}

fn format_capture_classification(classification: ForegroundClassification) -> String {
    match classification {
        ForegroundClassification::External { hwnd, pid } => {
            format!("CAPTURED_EXTERNAL_TARGET(hwnd=0x{:x}, pid={})", hwnd, pid)
        }
        ForegroundClassification::NoForegroundWindow => {
            "NO_EXTERNAL_TARGET(reason=NULL_FOREGROUND)".to_string()
        }
        ForegroundClassification::InvalidWindow { hwnd } => {
            format!("NO_EXTERNAL_TARGET(reason=INVALID_WINDOW, hwnd=0x{:x})", hwnd)
        }
        ForegroundClassification::UnverifiedOwner { hwnd } => format!(
            "NO_EXTERNAL_TARGET(reason=UNVERIFIED_OWNER, hwnd=0x{:x})",
            hwnd
        ),
        ForegroundClassification::SelfOwned { hwnd, pid } => format!(
            "NO_EXTERNAL_TARGET(reason=SELF_OWNED, hwnd=0x{:x}, pid={})",
            hwnd, pid
        ),
    }
}

fn validate_target_for_restore<FInspect>(
    target: ExternalTarget,
    current_pid: u32,
    inspect_window: &mut FInspect,
) -> Result<(), FocusReturnOutcome>
where
    FInspect: FnMut(isize) -> (bool, u32, u32),
{
    let (is_valid, thread_id, owner_pid) = inspect_window(target.hwnd);
    match classify_foreground_window(target.hwnd, is_valid, thread_id, owner_pid, current_pid) {
        ForegroundClassification::External { pid, .. } if pid == target.pid => Ok(()),
        ForegroundClassification::External { hwnd, pid } => Err(FocusReturnOutcome::SkippedNoTarget {
            detail: format!(
                "TARGET_OWNER_CHANGED(hwnd=0x{:x}, expected_pid={}, actual_pid={})",
                hwnd, target.pid, pid
            ),
        }),
        other => Err(FocusReturnOutcome::SkippedNoTarget {
            detail: format!(
                "TARGET_UNAVAILABLE_BEFORE_RESTORE({})",
                format_capture_classification(other)
            ),
        }),
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum ImmediateFocusAttempt {
    Immediate(FocusReturnOutcome),
    Pending {
        set_ok: i32,
        #[allow(dead_code)]
        first_poll_actual: isize,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum PassiveObservationResult {
    Completed(FocusReturnOutcome),
    Cancelled,
}

fn evaluate_focus_poll_outcome<FInspect>(
    target: ExternalTarget,
    current_pid: u32,
    set_ok: i32,
    actual: isize,
    poll: u32,
    bounded_polls: u32,
    elapsed_dur: Duration,
    timeout: Duration,
    inspect_window: &mut FInspect,
) -> Option<FocusReturnOutcome>
where
    FInspect: FnMut(isize) -> (bool, u32, u32),
{
    if actual == target.hwnd {
        return Some(FocusReturnOutcome::Restored {
            detail: format!(
                "FOCUS_RESTORED(hwnd=0x{:x}, pid={}, polls={}, elapsed_ms={}, set_ok={})",
                target.hwnd,
                target.pid,
                poll,
                elapsed_dur.as_millis(),
                set_ok
            ),
        });
    }

    if let Err(FocusReturnOutcome::SkippedNoTarget { detail }) =
        validate_target_for_restore(target, current_pid, inspect_window)
    {
        return Some(FocusReturnOutcome::SkippedNoTarget {
            detail: format!(
                "TARGET_CLOSED_OR_CHANGED_DURING_RESTORE(polls={}, elapsed_ms={}, reason={})",
                poll,
                elapsed_dur.as_millis(),
                detail
            ),
        });
    }

    if poll >= bounded_polls || elapsed_dur >= timeout {
        let actual_class = if actual == 0 {
            ForegroundClassification::NoForegroundWindow
        } else {
            let (is_valid, tid, pid) = inspect_window(actual);
            classify_foreground_window(actual, is_valid, tid, pid, current_pid)
        };
        return Some(FocusReturnOutcome::Failed {
            detail: format!(
                "FOCUS_RETURN_MISMATCH(set_ok={}, expected=0x{:x}, expected_pid={}, actual=0x{:x}, actual_class={}, polls={}, elapsed_ms={})",
                set_ok,
                target.hwnd,
                target.pid,
                actual,
                format_capture_classification(actual_class),
                poll,
                elapsed_dur.as_millis()
            ),
        });
    }

    None
}

/// Validates target ownership, performs at most one synchronous foreground activation,
/// and evaluates the initial poll without sleeping.
fn begin_focus_return_attempt<FInspect, FSet, FGet, FElapsed>(
    target: ExternalTarget,
    current_pid: u32,
    timeout: Duration,
    max_polls: u32,
    inspect_window: &mut FInspect,
    set_foreground: &mut FSet,
    get_foreground: &mut FGet,
    elapsed: &mut FElapsed,
) -> ImmediateFocusAttempt
where
    FInspect: FnMut(isize) -> (bool, u32, u32),
    FSet: FnMut(isize) -> i32,
    FGet: FnMut() -> isize,
    FElapsed: FnMut() -> Duration,
{
    if let Err(skipped) = validate_target_for_restore(target, current_pid, inspect_window) {
        return ImmediateFocusAttempt::Immediate(skipped);
    }

    let set_ok = set_foreground(target.hwnd);
    let bounded_polls = max_polls.max(1);
    let actual = get_foreground();
    let elapsed_dur = elapsed();

    if let Some(outcome) = evaluate_focus_poll_outcome(
        target,
        current_pid,
        set_ok,
        actual,
        1,
        bounded_polls,
        elapsed_dur,
        timeout,
        inspect_window,
    ) {
        return ImmediateFocusAttempt::Immediate(outcome);
    }

    ImmediateFocusAttempt::Pending {
        set_ok,
        first_poll_actual: actual,
    }
}

/// Passively observes `GetForegroundWindow` across polls 2..=`max_polls` without
/// ever calling `SetForegroundWindow`, exiting early if `should_cancel` returns true.
fn poll_focus_return_passively<FInspect, FGet, FElapsed, FSleep, FCancel>(
    target: ExternalTarget,
    current_pid: u32,
    set_ok: i32,
    timeout: Duration,
    poll_interval: Duration,
    max_polls: u32,
    mut inspect_window: FInspect,
    mut get_foreground: FGet,
    mut elapsed: FElapsed,
    mut sleep: FSleep,
    mut should_cancel: FCancel,
) -> PassiveObservationResult
where
    FInspect: FnMut(isize) -> (bool, u32, u32),
    FGet: FnMut() -> isize,
    FElapsed: FnMut() -> Duration,
    FSleep: FnMut(Duration),
    FCancel: FnMut() -> bool,
{
    let bounded_polls = max_polls.max(2);

    for poll in 2..=bounded_polls {
        if should_cancel() {
            return PassiveObservationResult::Cancelled;
        }
        sleep(poll_interval);
        if should_cancel() {
            return PassiveObservationResult::Cancelled;
        }

        let actual = get_foreground();
        let elapsed_dur = elapsed();
        if let Some(outcome) = evaluate_focus_poll_outcome(
            target,
            current_pid,
            set_ok,
            actual,
            poll,
            bounded_polls,
            elapsed_dur,
            timeout,
            &mut inspect_window,
        ) {
            return PassiveObservationResult::Completed(outcome);
        }
    }

    unreachable!("bounded_polls is at least 2 and always returns within loop")
}

/// Attempts focus return once against a verified external window and passively observes
/// `GetForegroundWindow` up to `timeout` / `max_polls` without privilege or retry tricks.
fn observe_focus_return<FInspect, FSet, FGet, FElapsed, FSleep>(
    target: ExternalTarget,
    current_pid: u32,
    timeout: Duration,
    poll_interval: Duration,
    max_polls: u32,
    mut inspect_window: FInspect,
    mut set_foreground: FSet,
    mut get_foreground: FGet,
    mut elapsed: FElapsed,
    sleep: FSleep,
) -> FocusReturnOutcome
where
    FInspect: FnMut(isize) -> (bool, u32, u32),
    FSet: FnMut(isize) -> i32,
    FGet: FnMut() -> isize,
    FElapsed: FnMut() -> Duration,
    FSleep: FnMut(Duration),
{
    match begin_focus_return_attempt(
        target,
        current_pid,
        timeout,
        max_polls,
        &mut inspect_window,
        &mut set_foreground,
        &mut get_foreground,
        &mut elapsed,
    ) {
        ImmediateFocusAttempt::Immediate(outcome) => outcome,
        ImmediateFocusAttempt::Pending { set_ok, .. } => match poll_focus_return_passively(
            target,
            current_pid,
            set_ok,
            timeout,
            poll_interval,
            max_polls,
            inspect_window,
            get_foreground,
            elapsed,
            sleep,
            || false,
        ) {
            PassiveObservationResult::Completed(outcome) => outcome,
            PassiveObservationResult::Cancelled => {
                unreachable!("non-cancellable observe_focus_return cannot cancel")
            }
        },
    }
}

#[cfg(windows)]
fn query_window_identity_win32(hwnd: isize) -> (bool, u32, u32) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetWindowThreadProcessId, IsWindow};

    if hwnd == 0 {
        return (false, 0, 0);
    }
    let is_valid = unsafe { IsWindow(hwnd as _) } != 0;
    if !is_valid {
        return (false, 0, 0);
    }
    let mut owner_pid: u32 = 0;
    let thread_id = unsafe { GetWindowThreadProcessId(hwnd as _, &mut owner_pid) };
    (true, thread_id, owner_pid)
}

#[cfg(windows)]
fn capture_foreground_target() -> ForegroundClassification {
    use windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

    let hwnd = unsafe { GetForegroundWindow() } as isize;
    let (is_valid, thread_id, owner_pid) = query_window_identity_win32(hwnd);
    classify_foreground_window(hwnd, is_valid, thread_id, owner_pid, std::process::id())
}

#[cfg(not(windows))]
fn capture_foreground_target() -> ForegroundClassification {
    ForegroundClassification::NoForegroundWindow
}

#[cfg(windows)]
fn begin_external_target_restore(
    target: ExternalTarget,
    started: Instant,
) -> ImmediateFocusAttempt {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, SetForegroundWindow};

    let current_pid = std::process::id();
    let mut inspect = query_window_identity_win32;
    let mut set_fg = |hwnd| unsafe { SetForegroundWindow(hwnd as _) };
    let mut get_fg = || unsafe { GetForegroundWindow() } as isize;
    let mut elapsed = || started.elapsed();

    begin_focus_return_attempt(
        target,
        current_pid,
        FOCUS_RETURN_TIMEOUT,
        FOCUS_RETURN_MAX_POLLS,
        &mut inspect,
        &mut set_fg,
        &mut get_fg,
        &mut elapsed,
    )
}

#[cfg(not(windows))]
fn begin_external_target_restore(
    _target: ExternalTarget,
    _started: Instant,
) -> ImmediateFocusAttempt {
    ImmediateFocusAttempt::Immediate(FocusReturnOutcome::Failed {
        detail: "UNSUPPORTED_NON_WINDOWS".to_string(),
    })
}

#[cfg(windows)]
fn observe_external_target_passively<FCancel>(
    target: ExternalTarget,
    set_ok: i32,
    started: Instant,
    should_cancel: FCancel,
) -> PassiveObservationResult
where
    FCancel: FnMut() -> bool,
{
    use windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

    let current_pid = std::process::id();
    poll_focus_return_passively(
        target,
        current_pid,
        set_ok,
        FOCUS_RETURN_TIMEOUT,
        FOCUS_RETURN_POLL_INTERVAL,
        FOCUS_RETURN_MAX_POLLS,
        query_window_identity_win32,
        || unsafe { GetForegroundWindow() } as isize,
        || started.elapsed(),
        std::thread::sleep,
        should_cancel,
    )
}

#[cfg(not(windows))]
fn observe_external_target_passively<FCancel>(
    _target: ExternalTarget,
    _set_ok: i32,
    _started: Instant,
    _should_cancel: FCancel,
) -> PassiveObservationResult
where
    FCancel: FnMut() -> bool,
{
    PassiveObservationResult::Completed(FocusReturnOutcome::Failed {
        detail: "UNSUPPORTED_NON_WINDOWS".to_string(),
    })
}

#[cfg(windows)]
fn restore_external_target(target: ExternalTarget) -> FocusReturnOutcome {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, SetForegroundWindow};

    let current_pid = std::process::id();
    let started = Instant::now();

    observe_focus_return(
        target,
        current_pid,
        FOCUS_RETURN_TIMEOUT,
        FOCUS_RETURN_POLL_INTERVAL,
        FOCUS_RETURN_MAX_POLLS,
        query_window_identity_win32,
        |hwnd| unsafe { SetForegroundWindow(hwnd as _) },
        || unsafe { GetForegroundWindow() } as isize,
        || started.elapsed(),
        std::thread::sleep,
    )
}

#[cfg(not(windows))]
fn restore_external_target(_target: ExternalTarget) -> FocusReturnOutcome {
    FocusReturnOutcome::Failed {
        detail: "UNSUPPORTED_NON_WINDOWS".to_string(),
    }
}

fn compute_failure_rate(attempts: u32, failures: u32) -> f64 {
    if attempts == 0 {
        0.0
    } else {
        failures as f64 / attempts as f64
    }
}

fn apply_outcome_counters_and_status(
    metrics: &mut RuntimeMetrics,
    outcome: &FocusReturnOutcome,
) {
    match outcome {
        FocusReturnOutcome::Restored { detail } => {
            metrics.focus_return_attempts += 1;
            metrics.last_focus_result = detail.clone();
            metrics.last_error = None;
        }
        FocusReturnOutcome::Failed { detail } => {
            metrics.focus_return_attempts += 1;
            metrics.focus_return_failures += 1;
            metrics.last_focus_result = detail.clone();
            metrics.last_error = Some(detail.clone());
        }
        FocusReturnOutcome::SkippedNoTarget { detail } => {
            metrics.last_focus_result = detail.clone();
        }
    }
}

fn apply_focus_return_outcome(
    metrics: &mut RuntimeMetrics,
    source: &str,
    elapsed_ms: f64,
    outcome: &FocusReturnOutcome,
) {
    metrics.focus_generation = metrics.focus_generation.wrapping_add(1);
    metrics.total_invocations += 1;
    metrics.last_source = source.to_string();
    metrics.latencies_ms.push(elapsed_ms);
    apply_outcome_counters_and_status(metrics, outcome);
}

fn advance_focus_generation(metrics: &mut RuntimeMetrics) -> u64 {
    metrics.focus_generation = metrics.focus_generation.wrapping_add(1);
    metrics.focus_generation
}

fn begin_hide_transition(
    metrics: &mut RuntimeMetrics,
    source: &str,
) -> (u64, Option<ExternalTarget>, Option<String>) {
    let generation = advance_focus_generation(metrics);
    metrics.total_invocations += 1;
    metrics.last_source = source.to_string();
    (
        generation,
        metrics.prev_external_target.take(),
        metrics.last_capture_skip_reason.take(),
    )
}

fn mark_hide_pending(
    metrics: &mut RuntimeMetrics,
    expected_generation: u64,
    target: ExternalTarget,
    set_ok: i32,
) -> bool {
    if metrics.focus_generation != expected_generation {
        return false;
    }
    metrics.last_focus_result = format!(
        "FOCUS_RETURN_PENDING(hwnd=0x{:x}, pid={}, set_ok={})",
        target.hwnd, target.pid, set_ok
    );
    true
}

fn finish_hide_observation(
    metrics: &mut RuntimeMetrics,
    expected_generation: u64,
    elapsed_ms: f64,
    outcome: &FocusReturnOutcome,
) -> bool {
    if metrics.focus_generation != expected_generation {
        return false;
    }
    metrics.latencies_ms.push(elapsed_ms);
    apply_outcome_counters_and_status(metrics, outcome);
    true
}

fn record_show_capture(
    metrics: &mut RuntimeMetrics,
    source: &str,
    elapsed_ms: f64,
    capture: ForegroundClassification,
) -> u64 {
    let generation = advance_focus_generation(metrics);
    match capture {
        ForegroundClassification::External { hwnd, pid } => {
            metrics.prev_external_target = Some(ExternalTarget { hwnd, pid });
            metrics.last_capture_skip_reason = None;
        }
        _ => {
            metrics.prev_external_target = None;
            metrics.last_capture_skip_reason = Some(format_capture_classification(capture));
        }
    }
    metrics.total_invocations += 1;
    metrics.last_source = source.to_string();
    metrics.latencies_ms.push(elapsed_ms);
    metrics.last_focus_result = format_capture_classification(capture);
    generation
}

fn collect_dpi_info(app: &AppHandle) -> String {
    let Some(window) = app.get_webview_window("main") else {
        return "UNKNOWN (main window unavailable)".to_string();
    };
    let current_scale = window
        .scale_factor()
        .map(|s| format!("{:.2}x", s))
        .unwrap_or_else(|_| "UNKNOWN".to_string());
    let monitors = window
        .available_monitors()
        .map(|list| {
            list.into_iter()
                .map(|m| {
                    let sz = m.size();
                    format!("{}x{}@{:.2}x", sz.width, sz.height, m.scale_factor())
                })
                .collect::<Vec<_>>()
                .join(", ")
        })
        .unwrap_or_else(|_| "UNKNOWN".to_string());

    format!("window={} | monitors=[{}]", current_scale, monitors)
}

fn build_diagnostics(app: &AppHandle, state: &AppRuntimeState) -> HotkeyDiagnostics {
    let guard = state.metrics.lock().expect("metrics mutex poisoned");
    let failure_rate = compute_failure_rate(guard.focus_return_attempts, guard.focus_return_failures);

    HotkeyDiagnostics {
        shortcut: guard.shortcut.clone(),
        total_invocations: guard.total_invocations,
        focus_return_attempts: guard.focus_return_attempts,
        focus_return_failures: guard.focus_return_failures,
        failure_rate,
        p50_latency_ms: compute_percentile(&guard.latencies_ms, 50.0),
        p95_latency_ms: compute_percentile(&guard.latencies_ms, 95.0),
        last_focus_result: guard.last_focus_result.clone(),
        last_source: guard.last_source.clone(),
        dpi_info: collect_dpi_info(app),
        platform: format!("{}/{}", std::env::consts::OS, std::env::consts::ARCH),
        last_error: guard.last_error.clone(),
    }
}

fn toggle_main_window(app: &AppHandle, source: &str) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let state = app.state::<AppRuntimeState>();
    let started = Instant::now();
    let visible = window.is_visible().unwrap_or(true);

    if visible {
        let _ = window.hide();
        let (generation, prev, skip_reason) = {
            let mut guard = state.metrics.lock().expect("metrics mutex poisoned");
            begin_hide_transition(&mut guard, source)
        };

        let Some(target) = prev else {
            let focus_outcome = FocusReturnOutcome::SkippedNoTarget {
                detail: match skip_reason {
                    Some(reason) => format!("NO_PRIOR_EXTERNAL_TARGET({})", reason),
                    None => "NO_PRIOR_EXTERNAL_TARGET(reason=NONE_CAPTURED)".to_string(),
                },
            };
            let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
            let mut guard = state.metrics.lock().expect("metrics mutex poisoned");
            finish_hide_observation(&mut guard, generation, elapsed_ms, &focus_outcome);
            return;
        };

        match begin_external_target_restore(target, started) {
            ImmediateFocusAttempt::Immediate(focus_outcome) => {
                let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
                let mut guard = state.metrics.lock().expect("metrics mutex poisoned");
                finish_hide_observation(&mut guard, generation, elapsed_ms, &focus_outcome);
            }
            ImmediateFocusAttempt::Pending { set_ok, .. } => {
                let should_spawn = {
                    let mut guard = state.metrics.lock().expect("metrics mutex poisoned");
                    mark_hide_pending(&mut guard, generation, target, set_ok)
                };
                if should_spawn {
                    let app_clone = app.clone();
                    let _ = tauri::async_runtime::spawn_blocking(move || {
                        let bg_state = app_clone.state::<AppRuntimeState>();
                        let observation = observe_external_target_passively(
                            target,
                            set_ok,
                            started,
                            || {
                                bg_state
                                    .metrics
                                    .lock()
                                    .expect("metrics mutex poisoned")
                                    .focus_generation
                                    != generation
                            },
                        );
                        if let PassiveObservationResult::Completed(focus_outcome) = observation {
                            let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
                            let mut guard =
                                bg_state.metrics.lock().expect("metrics mutex poisoned");
                            finish_hide_observation(
                                &mut guard,
                                generation,
                                elapsed_ms,
                                &focus_outcome,
                            );
                        }
                    });
                }
            }
        }
    } else {
        {
            let mut guard = state.metrics.lock().expect("metrics mutex poisoned");
            advance_focus_generation(&mut guard);
        }
        let capture = capture_foreground_target();
        let _ = window.show();
        let _ = window.set_focus();
        let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;

        let mut guard = state.metrics.lock().expect("metrics mutex poisoned");
        record_show_capture(&mut guard, source, elapsed_ms, capture);
    }
}

#[tauri::command]
fn load_workspace_state(app: AppHandle) -> Result<Option<String>, String> {
    let path = state_file_path(&app)?;
    read_state_file(&path)
}

#[tauri::command]
fn save_workspace_state(app: AppHandle, payload: String, inject_fail: bool) -> Result<(), String> {
    let path = state_file_path(&app)?;
    write_state_file_atomic(&path, &payload, inject_fail)
}

#[tauri::command]
fn invoke_named_command(name: String) -> Result<NamedCommandReceipt, String> {
    validate_and_build_receipt(&name, current_unix_ms())
}

#[tauri::command]
fn get_hotkey_diagnostics(app: AppHandle, state: State<AppRuntimeState>) -> HotkeyDiagnostics {
    build_diagnostics(&app, &state)
}

#[tauri::command]
fn set_global_hotkey(
    app: AppHandle,
    state: State<AppRuntimeState>,
    shortcut: String,
) -> Result<String, String> {
    let trimmed = shortcut.trim().to_string();
    if trimmed.is_empty() {
        return Err("Shortcut cannot be empty".to_string());
    }

    app.global_shortcut()
        .unregister_all()
        .map_err(|e| format!("Failed to unregister prior shortcuts: {}", e))?;

    if let Err(err) = app.global_shortcut().register(trimmed.as_str()) {
        let mut guard = state.metrics.lock().expect("metrics mutex poisoned");
        let msg = format!("Failed to register shortcut '{}': {}", trimmed, err);
        guard.last_error = Some(msg.clone());
        return Err(msg);
    }

    let mut guard = state.metrics.lock().expect("metrics mutex poisoned");
    guard.shortcut = trimmed.clone();
    guard.last_error = None;
    Ok(trimmed)
}

#[tauri::command]
async fn run_hotkey_self_probe(
    app: AppHandle,
    iterations: Option<u32>,
) -> Result<HotkeyDiagnostics, String> {
    let count = iterations.unwrap_or(50).clamp(1, 200);
    let app_clone = app.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let Some(window) = app_clone.get_webview_window("main") else {
            return Err("Main window unavailable".to_string());
        };
        let state = app_clone.state::<AppRuntimeState>();

        for _ in 0..count {
            let _ = window.hide();
            std::thread::sleep(Duration::from_millis(20));

            let capture = capture_foreground_target();
            let started = Instant::now();
            let _ = window.show();
            let _ = window.set_focus();
            std::thread::sleep(Duration::from_millis(15));
            let _ = window.hide();

            let focus_outcome = match capture {
                ForegroundClassification::External { hwnd, pid } => {
                    restore_external_target(ExternalTarget { hwnd, pid })
                }
                other => FocusReturnOutcome::SkippedNoTarget {
                    detail: format_capture_classification(other),
                },
            };
            let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;

            let mut guard = state.metrics.lock().expect("metrics mutex poisoned");
            apply_focus_return_outcome(&mut guard, "INTERNAL_SELF_PROBE", elapsed_ms, &focus_outcome);
        }

        let _ = window.show();
        let _ = window.set_focus();
        Ok(build_diagnostics(&app_clone, &state))
    })
    .await
    .map_err(|e| format!("Self-probe join error: {}", e))?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .manage(AppRuntimeState::default())
        .manage(desktop_host::DesktopHostState::default())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        toggle_main_window(app, "EXTERNAL_HOTKEY");
                    }
                })
                .build(),
        )
        .setup(|app| {
            if let Err(err) = app.global_shortcut().register(DEFAULT_SHORTCUT) {
                let state = app.state::<AppRuntimeState>();
                let mut guard = state.metrics.lock().expect("metrics mutex poisoned");
                guard.last_error = Some(format!(
                    "Initial shortcut '{}' registration failed: {}",
                    DEFAULT_SHORTCUT, err
                ));
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            let label = window.label();
            let app = window.app_handle();
            let host_state = app.state::<desktop_host::DesktopHostState>();
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    if label == "main" {
                        host_state.exiting.store(true, Ordering::Release);
                        desktop_host::close_all_components(app);
                        let _ = app.global_shortcut().unregister_all();
                    } else if desktop_host::COMPONENT_LABELS.contains(&label) {
                        if !host_state.exiting.load(Ordering::Acquire) {
                            api.prevent_close();
                            let _ = window.hide();
                            let mut guard =
                                host_state.store.lock().expect("desktop_host store poisoned");
                            guard.visible_by_label.insert(label.to_string(), false);
                        }
                    }
                }
                WindowEvent::Focused(false) => {
                    if desktop_host::COMPONENT_LABELS.contains(&label)
                        && !host_state.exiting.load(Ordering::Acquire)
                    {
                        let enabled = host_state
                            .store
                            .lock()
                            .expect("desktop_host store poisoned")
                            .desktop_mode_enabled;
                        if enabled {
                            desktop_host::apply_desktop_layer_internal(app, &host_state.store);
                        }
                    }
                }
                WindowEvent::Moved(_) => {
                    if desktop_host::COMPONENT_LABELS.contains(&label)
                        && !host_state.exiting.load(Ordering::Acquire)
                    {
                        if let Some(win) = app.get_webview_window(label) {
                            desktop_host::apply_clamped_component_bounds(
                                &win,
                                label,
                                None,
                                None,
                                None,
                                None,
                            );
                        }
                    }
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            load_workspace_state,
            save_workspace_state,
            invoke_named_command,
            get_hotkey_diagnostics,
            set_global_hotkey,
            run_hotkey_self_probe,
            communication::read_communication_snapshot,
            desktop_host::get_desktop_host_diagnostics,
            desktop_host::set_desktop_mode,
            desktop_host::set_component_visibility,
            desktop_host::reapply_desktop_layer,
            desktop_host::start_component_drag,
            desktop_host::clamp_component_window,
            desktop_host::show_config_window,
            desktop_host::get_shared_desktop_state,
            desktop_host::broadcast_shared_state,
            desktop_host::exit_application
        ])
        .build(tauri::generate_context!())
        .expect("error while building Litorbit M0 tauri application");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            let host_state = app_handle.state::<desktop_host::DesktopHostState>();
            host_state.exiting.store(true, Ordering::Release);
            desktop_host::close_all_components(app_handle);
            let _ = app_handle.global_shortcut().unregister_all();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn named_command_allowlist_accepts_known_and_rejects_unlisted() {
        let ok = validate_and_build_receipt("OPEN_POMODORO_ENTRY", 1234).unwrap();
        assert!(ok.accepted);
        assert_eq!(ok.command, "OPEN_POMODORO_ENTRY");

        assert!(validate_and_build_receipt("OPEN_GACHA_ENTRY", 1234).is_ok());
        assert!(validate_and_build_receipt("MAL_PING", 1234).is_ok());

        let err = validate_and_build_receipt("RUN_ARBITRARY_SHELL", 1234).unwrap_err();
        assert!(err.contains("REJECTED_UNLISTED_COMMAND"));
    }

    #[test]
    fn atomic_write_writes_valid_json_and_preserves_old_file_on_fault() {
        let dir = TempDir::new().unwrap();
        let target = dir.path().join("litorbit-m0-state.json");

        let v1 = r#"{"schemaVersion":1,"revision":1}"#;
        write_state_file_atomic(&target, v1, false).unwrap();
        assert_eq!(read_state_file(&target).unwrap().as_deref(), Some(v1));

        let v2 = r#"{"schemaVersion":1,"revision":2}"#;
        let err = write_state_file_atomic(&target, v2, true).unwrap_err();
        assert!(err.contains("INJECTED_FAULT"));
        assert_eq!(read_state_file(&target).unwrap().as_deref(), Some(v1));

        let bad = write_state_file_atomic(&target, "{not-json", false).unwrap_err();
        assert!(bad.contains("CORRUPT"));
        assert_eq!(read_state_file(&target).unwrap().as_deref(), Some(v1));
    }

    #[test]
    fn computes_p50_and_p95_latencies_accurately() {
        let samples: Vec<f64> = (1..=100).map(|n| n as f64).collect();
        let p50 = compute_percentile(&samples, 50.0);
        let p95 = compute_percentile(&samples, 95.0);
        assert!((p50 - 50.0).abs() <= 1.0);
        assert!((p95 - 95.0).abs() <= 1.0);
        assert_eq!(compute_percentile(&[], 95.0), 0.0);
    }

    #[test]
    fn classify_foreground_window_distinguishes_external_self_null_invalid_and_unknown_owner() {
        assert_eq!(
            classify_foreground_window(0, true, 10, 200, 100),
            ForegroundClassification::NoForegroundWindow
        );
        assert_eq!(
            classify_foreground_window(0x1234, false, 10, 200, 100),
            ForegroundClassification::InvalidWindow { hwnd: 0x1234 }
        );
        assert_eq!(
            classify_foreground_window(0x1234, true, 0, 200, 100),
            ForegroundClassification::UnverifiedOwner { hwnd: 0x1234 }
        );
        assert_eq!(
            classify_foreground_window(0x1234, true, 10, 0, 100),
            ForegroundClassification::UnverifiedOwner { hwnd: 0x1234 }
        );
        assert_eq!(
            classify_foreground_window(0x1234, true, 10, 100, 100),
            ForegroundClassification::SelfOwned {
                hwnd: 0x1234,
                pid: 100
            }
        );
        assert_eq!(
            classify_foreground_window(0x5678, true, 11, 200, 100),
            ForegroundClassification::External {
                hwnd: 0x5678,
                pid: 200
            }
        );
    }

    #[test]
    fn observe_focus_return_restores_after_delayed_poll_within_bound() {
        use std::cell::Cell;

        let target = ExternalTarget {
            hwnd: 0x2000,
            pid: 200,
        };
        let polls = [0x1000, 0, 0x2000];
        let poll_idx = Cell::new(0usize);
        let set_calls = Cell::new(0u32);
        let now_ms = Cell::new(0u64);

        let outcome = observe_focus_return(
            target,
            100,
            Duration::from_millis(120),
            Duration::from_millis(10),
            12,
            |hwnd| match hwnd {
                0x2000 => (true, 10, 200),
                0x1000 => (true, 11, 100),
                _ => (false, 0, 0),
            },
            |_| {
                set_calls.set(set_calls.get() + 1);
                1
            },
            || {
                let idx = poll_idx.get();
                poll_idx.set(idx + 1);
                polls[idx.min(polls.len() - 1)]
            },
            || Duration::from_millis(now_ms.get()),
            |d| now_ms.set(now_ms.get() + d.as_millis() as u64),
        );

        assert_eq!(set_calls.get(), 1);
        match outcome {
            FocusReturnOutcome::Restored { detail } => {
                assert!(detail.contains("FOCUS_RESTORED(hwnd=0x2000, pid=200, polls=3"));
                assert!(detail.contains("set_ok=1"));
            }
            other => panic!("expected Restored, got {:?}", other),
        }
    }

    #[test]
    fn observe_focus_return_handles_set_ok_zero_faithfully() {
        use std::cell::Cell;

        let target = ExternalTarget {
            hwnd: 0x2000,
            pid: 200,
        };
        let set_calls = Cell::new(0u32);
        let now_ms = Cell::new(0u64);

        let restored = observe_focus_return(
            target,
            100,
            Duration::from_millis(120),
            Duration::from_millis(10),
            12,
            |_| (true, 10, 200),
            |_| {
                set_calls.set(set_calls.get() + 1);
                0
            },
            || 0x2000,
            || Duration::from_millis(now_ms.get()),
            |d| now_ms.set(now_ms.get() + d.as_millis() as u64),
        );
        assert_eq!(set_calls.get(), 1);
        match restored {
            FocusReturnOutcome::Restored { detail } => {
                assert!(detail.contains("set_ok=0"));
            }
            other => panic!("expected Restored with set_ok=0, got {:?}", other),
        }

        let set_calls_fail = Cell::new(0u32);
        let now_ms_fail = Cell::new(0u64);
        let failed = observe_focus_return(
            target,
            100,
            Duration::from_millis(30),
            Duration::from_millis(10),
            12,
            |hwnd| match hwnd {
                0x2000 => (true, 10, 200),
                0x3000 => (true, 12, 300),
                _ => (false, 0, 0),
            },
            |_| {
                set_calls_fail.set(set_calls_fail.get() + 1);
                0
            },
            || 0x3000,
            || Duration::from_millis(now_ms_fail.get()),
            |d| now_ms_fail.set(now_ms_fail.get() + d.as_millis() as u64),
        );
        assert_eq!(set_calls_fail.get(), 1);
        match failed {
            FocusReturnOutcome::Failed { detail } => {
                assert!(detail.contains("set_ok=0"));
                assert!(detail.contains("actual=0x3000"));
            }
            other => panic!("expected Failed with set_ok=0, got {:?}", other),
        }
    }

    #[test]
    fn observe_focus_return_skips_invalid_self_and_reused_target_without_calling_set_foreground() {
        use std::cell::Cell;

        let target = ExternalTarget {
            hwnd: 0x2000,
            pid: 200,
        };
        let cases = [
            (false, 0, 0),      // invalid window
            (true, 10, 100),    // self-owned
            (true, 10, 999),    // recycled HWND now owned by another pid
            (true, 0, 200),     // unverified owner thread
        ];

        for identity in cases {
            let set_calls = Cell::new(0u32);
            let outcome = observe_focus_return(
                target,
                100,
                Duration::from_millis(120),
                Duration::from_millis(10),
                12,
                |_| identity,
                |_| {
                    set_calls.set(set_calls.get() + 1);
                    1
                },
                || 0x2000,
                || Duration::from_millis(0),
                |_| {},
            );
            assert_eq!(set_calls.get(), 0);
            assert!(
                matches!(outcome, FocusReturnOutcome::SkippedNoTarget { .. }),
                "expected SkippedNoTarget for {:?}, got {:?}",
                identity,
                outcome
            );
        }
    }

    #[test]
    fn observe_focus_return_skips_if_target_closes_during_polling() {
        use std::cell::Cell;

        let target = ExternalTarget {
            hwnd: 0x2000,
            pid: 200,
        };
        let inspect_calls = Cell::new(0u32);
        let set_calls = Cell::new(0u32);
        let now_ms = Cell::new(0u64);

        let outcome = observe_focus_return(
            target,
            100,
            Duration::from_millis(120),
            Duration::from_millis(10),
            12,
            |_| {
                let c = inspect_calls.get();
                inspect_calls.set(c + 1);
                if c == 0 {
                    (true, 10, 200)
                } else {
                    (false, 0, 0)
                }
            },
            |_| {
                set_calls.set(set_calls.get() + 1);
                1
            },
            || 0,
            || Duration::from_millis(now_ms.get()),
            |d| now_ms.set(now_ms.get() + d.as_millis() as u64),
        );

        assert_eq!(set_calls.get(), 1);
        match outcome {
            FocusReturnOutcome::SkippedNoTarget { detail } => {
                assert!(detail.contains("TARGET_CLOSED_OR_CHANGED_DURING_RESTORE"));
            }
            other => panic!("expected SkippedNoTarget, got {:?}", other),
        }
    }

    #[test]
    fn observe_focus_return_fails_at_bound_on_persistent_mismatch() {
        use std::cell::Cell;

        let target = ExternalTarget {
            hwnd: 0x2000,
            pid: 200,
        };
        let set_calls = Cell::new(0u32);
        let poll_count = Cell::new(0u32);
        let now_ms = Cell::new(0u64);

        let outcome = observe_focus_return(
            target,
            100,
            Duration::from_millis(120),
            Duration::from_millis(10),
            5,
            |hwnd| match hwnd {
                0x2000 => (true, 10, 200),
                0x3000 => (true, 12, 300),
                _ => (false, 0, 0),
            },
            |_| {
                set_calls.set(set_calls.get() + 1);
                1
            },
            || {
                poll_count.set(poll_count.get() + 1);
                0x3000
            },
            || Duration::from_millis(now_ms.get()),
            |d| now_ms.set(now_ms.get() + d.as_millis() as u64),
        );

        assert_eq!(set_calls.get(), 1);
        assert_eq!(poll_count.get(), 5);
        match outcome {
            FocusReturnOutcome::Failed { detail } => {
                assert!(detail.contains("FOCUS_RETURN_MISMATCH"));
                assert!(detail.contains("expected=0x2000"));
                assert!(detail.contains("actual=0x3000"));
                assert!(detail.contains("polls=5"));
            }
            other => panic!("expected Failed, got {:?}", other),
        }
    }

    #[test]
    fn apply_focus_return_outcome_separates_no_target_from_attempts_and_failures() {
        let mut metrics = RuntimeMetrics::default();

        // SkippedNoTarget does not count as an attempt or failure.
        apply_focus_return_outcome(
            &mut metrics,
            "INTERNAL_SELF_PROBE",
            2.0,
            &FocusReturnOutcome::SkippedNoTarget {
                detail: "NO_EXTERNAL_TARGET(reason=SELF_OWNED, hwnd=0x1, pid=100)".to_string(),
            },
        );
        assert_eq!(metrics.total_invocations, 1);
        assert_eq!(metrics.focus_return_attempts, 0);
        assert_eq!(metrics.focus_return_failures, 0);
        assert_eq!(
            compute_failure_rate(metrics.focus_return_attempts, metrics.focus_return_failures),
            0.0
        );
        assert_eq!(metrics.last_error, None);

        // Failed increments both attempts and failures and records last_error.
        apply_focus_return_outcome(
            &mut metrics,
            "EXTERNAL_HOTKEY",
            120.0,
            &FocusReturnOutcome::Failed {
                detail: "FOCUS_RETURN_MISMATCH(test)".to_string(),
            },
        );
        assert_eq!(metrics.total_invocations, 2);
        assert_eq!(metrics.focus_return_attempts, 1);
        assert_eq!(metrics.focus_return_failures, 1);
        assert_eq!(
            compute_failure_rate(metrics.focus_return_attempts, metrics.focus_return_failures),
            1.0
        );
        assert_eq!(
            metrics.last_error.as_deref(),
            Some("FOCUS_RETURN_MISMATCH(test)")
        );

        // Subsequent SkippedNoTarget preserves prior last_error and does not inflate attempts/failures.
        apply_focus_return_outcome(
            &mut metrics,
            "EXTERNAL_HOTKEY",
            1.5,
            &FocusReturnOutcome::SkippedNoTarget {
                detail: "NO_PRIOR_EXTERNAL_TARGET(reason=NONE_CAPTURED)".to_string(),
            },
        );
        assert_eq!(metrics.total_invocations, 3);
        assert_eq!(metrics.focus_return_attempts, 1);
        assert_eq!(metrics.focus_return_failures, 1);
        assert_eq!(
            metrics.last_error.as_deref(),
            Some("FOCUS_RETURN_MISMATCH(test)")
        );

        // Restored increments attempts only and clears last_error for both probe and shortcut.
        apply_focus_return_outcome(
            &mut metrics,
            "INTERNAL_SELF_PROBE",
            15.0,
            &FocusReturnOutcome::Restored {
                detail: "FOCUS_RESTORED(test)".to_string(),
            },
        );
        assert_eq!(metrics.total_invocations, 4);
        assert_eq!(metrics.focus_return_attempts, 2);
        assert_eq!(metrics.focus_return_failures, 1);
        assert_eq!(
            compute_failure_rate(metrics.focus_return_attempts, metrics.focus_return_failures),
            0.5
        );
        assert_eq!(metrics.last_error, None);
    }

    #[test]
    fn begin_focus_return_attempt_does_single_activation_and_defers_wait_without_sleeping() {
        use std::cell::Cell;

        let target = ExternalTarget {
            hwnd: 0x2000,
            pid: 200,
        };
        let set_calls = Cell::new(0u32);
        let get_calls = Cell::new(0u32);

        let mut inspect = |hwnd| match hwnd {
            0x2000 => (true, 10, 200),
            0x1000 => (true, 11, 100),
            _ => (false, 0, 0),
        };
        let mut set_fg = |_| {
            set_calls.set(set_calls.get() + 1);
            1
        };
        let mut get_fg = || {
            get_calls.set(get_calls.get() + 1);
            0x1000
        };
        let mut elapsed = || Duration::from_millis(0);

        let attempt = begin_focus_return_attempt(
            target,
            100,
            Duration::from_millis(120),
            12,
            &mut inspect,
            &mut set_fg,
            &mut get_fg,
            &mut elapsed,
        );

        assert_eq!(set_calls.get(), 1);
        assert_eq!(get_calls.get(), 1);
        assert_eq!(
            attempt,
            ImmediateFocusAttempt::Pending {
                set_ok: 1,
                first_poll_actual: 0x1000,
            }
        );
    }

    #[test]
    fn begin_focus_return_attempt_returns_immediate_skip_or_restore_without_pending() {
        use std::cell::Cell;

        let target = ExternalTarget {
            hwnd: 0x2000,
            pid: 200,
        };

        // Case 1: Unverified/invalid target skips without calling set_foreground.
        let set_calls_skip = Cell::new(0u32);
        let skipped = begin_focus_return_attempt(
            target,
            100,
            Duration::from_millis(120),
            12,
            &mut |_| (true, 10, 999),
            &mut |_| {
                set_calls_skip.set(set_calls_skip.get() + 1);
                1
            },
            &mut || 0x2000,
            &mut || Duration::from_millis(0),
        );
        assert_eq!(set_calls_skip.get(), 0);
        assert!(matches!(
            skipped,
            ImmediateFocusAttempt::Immediate(FocusReturnOutcome::SkippedNoTarget { .. })
        ));

        // Case 2: Immediate foreground match on poll 1 completes synchronously.
        let set_calls_ok = Cell::new(0u32);
        let restored = begin_focus_return_attempt(
            target,
            100,
            Duration::from_millis(120),
            12,
            &mut |_| (true, 10, 200),
            &mut |_| {
                set_calls_ok.set(set_calls_ok.get() + 1);
                1
            },
            &mut || 0x2000,
            &mut || Duration::from_millis(1),
        );
        assert_eq!(set_calls_ok.get(), 1);
        match restored {
            ImmediateFocusAttempt::Immediate(FocusReturnOutcome::Restored { detail }) => {
                assert!(detail.contains("polls=1"));
            }
            other => panic!("expected Immediate(Restored), got {:?}", other),
        }

        // Case 3: max_polls=1 fails immediately without entering Pending.
        let set_calls_one = Cell::new(0u32);
        let failed = begin_focus_return_attempt(
            target,
            100,
            Duration::from_millis(120),
            1,
            &mut |hwnd| match hwnd {
                0x2000 => (true, 10, 200),
                0x3000 => (true, 12, 300),
                _ => (false, 0, 0),
            },
            &mut |_| {
                set_calls_one.set(set_calls_one.get() + 1);
                1
            },
            &mut || 0x3000,
            &mut || Duration::from_millis(2),
        );
        assert_eq!(set_calls_one.get(), 1);
        match failed {
            ImmediateFocusAttempt::Immediate(FocusReturnOutcome::Failed { detail }) => {
                assert!(detail.contains("polls=1"));
                assert!(detail.contains("actual=0x3000"));
            }
            other => panic!("expected Immediate(Failed), got {:?}", other),
        }
    }

    #[test]
    fn poll_focus_return_passively_restores_without_calling_set_foreground_and_respects_cancellation()
    {
        use std::cell::Cell;

        let target = ExternalTarget {
            hwnd: 0x2000,
            pid: 200,
        };

        // Delayed restore succeeds on poll 3 (2 sleeps: poll 2 and poll 3).
        let polls = [0x1000, 0x2000];
        let poll_idx = Cell::new(0usize);
        let sleep_calls = Cell::new(0u32);
        let now_ms = Cell::new(0u64);
        let res = poll_focus_return_passively(
            target,
            100,
            1,
            Duration::from_millis(120),
            Duration::from_millis(10),
            12,
            |_| (true, 10, 200),
            || {
                let idx = poll_idx.get();
                poll_idx.set(idx + 1);
                polls[idx.min(polls.len() - 1)]
            },
            || Duration::from_millis(now_ms.get()),
            |d| {
                sleep_calls.set(sleep_calls.get() + 1);
                now_ms.set(now_ms.get() + d.as_millis() as u64);
            },
            || false,
        );
        assert_eq!(sleep_calls.get(), 2);
        match res {
            PassiveObservationResult::Completed(FocusReturnOutcome::Restored { detail }) => {
                assert!(detail.contains("polls=3"));
            }
            other => panic!("expected Completed(Restored), got {:?}", other),
        }

        // Pre-sleep cancellation: 0 sleeps, 0 get_foreground calls.
        let pre_sleeps = Cell::new(0u32);
        let pre_gets = Cell::new(0u32);
        let pre_cancel = poll_focus_return_passively(
            target,
            100,
            1,
            Duration::from_millis(120),
            Duration::from_millis(10),
            12,
            |_| (true, 10, 200),
            || {
                pre_gets.set(pre_gets.get() + 1);
                0x2000
            },
            || Duration::from_millis(0),
            |_| pre_sleeps.set(pre_sleeps.get() + 1),
            || true,
        );
        assert_eq!(pre_cancel, PassiveObservationResult::Cancelled);
        assert_eq!(pre_sleeps.get(), 0);
        assert_eq!(pre_gets.get(), 0);

        // Post-sleep cancellation: 1 sleep, 0 get_foreground calls.
        let cancel_checks = Cell::new(0u32);
        let post_sleeps = Cell::new(0u32);
        let post_gets = Cell::new(0u32);
        let post_cancel = poll_focus_return_passively(
            target,
            100,
            1,
            Duration::from_millis(120),
            Duration::from_millis(10),
            12,
            |_| (true, 10, 200),
            || {
                post_gets.set(post_gets.get() + 1);
                0x2000
            },
            || Duration::from_millis(10),
            |_| post_sleeps.set(post_sleeps.get() + 1),
            || {
                let c = cancel_checks.get();
                cancel_checks.set(c + 1);
                c >= 1
            },
        );
        assert_eq!(post_cancel, PassiveObservationResult::Cancelled);
        assert_eq!(post_sleeps.get(), 1);
        assert_eq!(post_gets.get(), 0);
    }

    #[test]
    fn rapid_toggle_hide_then_show_rejects_stale_background_completion() {
        let mut metrics = RuntimeMetrics::default();
        let t1 = ExternalTarget {
            hwnd: 0x2001,
            pid: 201,
        };
        let t2 = ExternalTarget {
            hwnd: 0x2002,
            pid: 202,
        };
        metrics.prev_external_target = Some(t1);

        // H1: hide and enter pending observation.
        let (gen_h1, prev_h1, _) = begin_hide_transition(&mut metrics, "EXTERNAL_HOTKEY");
        assert_eq!(prev_h1, Some(t1));
        assert!(mark_hide_pending(&mut metrics, gen_h1, t1, 1));
        assert!(metrics.last_focus_result.starts_with("FOCUS_RETURN_PENDING("));

        // S1: rapid show before H1 finishes passive observation.
        advance_focus_generation(&mut metrics);
        let gen_s1 = record_show_capture(
            &mut metrics,
            "EXTERNAL_HOTKEY",
            1.2,
            ForegroundClassification::External {
                hwnd: t2.hwnd,
                pid: t2.pid,
            },
        );
        assert!(gen_s1 > gen_h1);

        // Stale H1 finishes later with a mismatch failure: must be completely ignored.
        let committed = finish_hide_observation(
            &mut metrics,
            gen_h1,
            120.5,
            &FocusReturnOutcome::Failed {
                detail: "FOCUS_RETURN_MISMATCH(stale)".to_string(),
            },
        );
        assert!(!committed);
        assert_eq!(metrics.focus_generation, gen_s1);
        assert_eq!(metrics.total_invocations, 2);
        assert_eq!(metrics.focus_return_attempts, 0);
        assert_eq!(metrics.focus_return_failures, 0);
        assert_eq!(metrics.latencies_ms.len(), 1);
        assert_eq!(metrics.prev_external_target, Some(t2));
        assert_eq!(
            metrics.last_focus_result,
            "CAPTURED_EXTERNAL_TARGET(hwnd=0x2002, pid=202)"
        );
        assert_eq!(metrics.last_error, None);
    }

    #[test]
    fn rapid_toggle_hide_show_hide_commits_only_latest_generation_regardless_of_completion_order()
    {
        let t1 = ExternalTarget {
            hwnd: 0x3001,
            pid: 301,
        };
        let t2 = ExternalTarget {
            hwnd: 0x3002,
            pid: 302,
        };

        // Case A: stale H1 finishes before latest H2.
        let mut metrics_a = RuntimeMetrics::default();
        metrics_a.prev_external_target = Some(t1);
        let (gen_h1_a, _, _) = begin_hide_transition(&mut metrics_a, "EXTERNAL_HOTKEY");
        assert!(mark_hide_pending(&mut metrics_a, gen_h1_a, t1, 1));
        advance_focus_generation(&mut metrics_a);
        record_show_capture(
            &mut metrics_a,
            "EXTERNAL_HOTKEY",
            1.0,
            ForegroundClassification::External {
                hwnd: t2.hwnd,
                pid: t2.pid,
            },
        );
        let (gen_h2_a, prev_h2_a, _) = begin_hide_transition(&mut metrics_a, "EXTERNAL_HOTKEY");
        assert_eq!(prev_h2_a, Some(t2));
        assert!(mark_hide_pending(&mut metrics_a, gen_h2_a, t2, 1));

        assert!(!finish_hide_observation(
            &mut metrics_a,
            gen_h1_a,
            120.0,
            &FocusReturnOutcome::Failed {
                detail: "FOCUS_RETURN_MISMATCH(h1)".to_string(),
            },
        ));
        assert!(finish_hide_observation(
            &mut metrics_a,
            gen_h2_a,
            12.0,
            &FocusReturnOutcome::Restored {
                detail: "FOCUS_RESTORED(h2)".to_string(),
            },
        ));
        assert_eq!(metrics_a.total_invocations, 3);
        assert_eq!(metrics_a.focus_return_attempts, 1);
        assert_eq!(metrics_a.focus_return_failures, 0);
        assert_eq!(metrics_a.last_focus_result, "FOCUS_RESTORED(h2)");
        assert_eq!(metrics_a.last_error, None);

        // Case B: latest H2 finishes first, then stale H1 finishes after.
        let mut metrics_b = RuntimeMetrics::default();
        metrics_b.prev_external_target = Some(t1);
        let (gen_h1_b, _, _) = begin_hide_transition(&mut metrics_b, "EXTERNAL_HOTKEY");
        assert!(mark_hide_pending(&mut metrics_b, gen_h1_b, t1, 1));
        advance_focus_generation(&mut metrics_b);
        record_show_capture(
            &mut metrics_b,
            "EXTERNAL_HOTKEY",
            1.0,
            ForegroundClassification::External {
                hwnd: t2.hwnd,
                pid: t2.pid,
            },
        );
        let (gen_h2_b, _, _) = begin_hide_transition(&mut metrics_b, "EXTERNAL_HOTKEY");
        assert!(mark_hide_pending(&mut metrics_b, gen_h2_b, t2, 1));

        assert!(finish_hide_observation(
            &mut metrics_b,
            gen_h2_b,
            10.0,
            &FocusReturnOutcome::Restored {
                detail: "FOCUS_RESTORED(h2)".to_string(),
            },
        ));
        assert!(!finish_hide_observation(
            &mut metrics_b,
            gen_h1_b,
            120.0,
            &FocusReturnOutcome::Failed {
                detail: "FOCUS_RETURN_MISMATCH(h1)".to_string(),
            },
        ));
        assert_eq!(metrics_b.total_invocations, 3);
        assert_eq!(metrics_b.focus_return_attempts, 1);
        assert_eq!(metrics_b.focus_return_failures, 0);
        assert_eq!(metrics_b.last_focus_result, "FOCUS_RESTORED(h2)");
        assert_eq!(metrics_b.last_error, None);
    }

    #[test]
    fn mark_hide_pending_and_self_probe_reject_stale_generation() {
        let mut metrics = RuntimeMetrics::default();
        let t1 = ExternalTarget {
            hwnd: 0x4001,
            pid: 401,
        };
        metrics.prev_external_target = Some(t1);

        let (gen_h1, _, _) = begin_hide_transition(&mut metrics, "EXTERNAL_HOTKEY");
        advance_focus_generation(&mut metrics);
        assert!(!mark_hide_pending(&mut metrics, gen_h1, t1, 1));
        assert_eq!(metrics.last_focus_result, "NONE");

        // Now start a valid pending hide, then supersede it with apply_focus_return_outcome (self-probe).
        let (gen_h2, _, _) = begin_hide_transition(&mut metrics, "EXTERNAL_HOTKEY");
        assert!(mark_hide_pending(&mut metrics, gen_h2, t1, 1));

        apply_focus_return_outcome(
            &mut metrics,
            "INTERNAL_SELF_PROBE",
            15.0,
            &FocusReturnOutcome::Restored {
                detail: "FOCUS_RESTORED(probe)".to_string(),
            },
        );
        assert!(!finish_hide_observation(
            &mut metrics,
            gen_h2,
            120.0,
            &FocusReturnOutcome::Failed {
                detail: "FOCUS_RETURN_MISMATCH(stale)".to_string(),
            },
        ));
        assert_eq!(metrics.last_source, "INTERNAL_SELF_PROBE");
        assert_eq!(metrics.last_focus_result, "FOCUS_RESTORED(probe)");
        assert_eq!(metrics.last_error, None);
        assert_eq!(metrics.focus_return_attempts, 1);
        assert_eq!(metrics.focus_return_failures, 0);
    }
}
