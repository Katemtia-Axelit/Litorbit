use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

pub const MAL_SCHEMA_VERSION: &str = "litorbit.mal.readonly.v1";
pub const BRIDGE_VERSION: &str = "litorbit.poc.mal_bridge.v2";
pub const MAL_FRESHNESS_MS: i64 = 120_000;
pub const MAL_ATOMICITY: &str = "BEST_EFFORT";
pub const MAL_ATOMICITY_DETAIL: &str = "BEST_EFFORT_NO_CROSS_FILE_TRANSACTION";
pub const MAX_ROWS: usize = 25;
pub const MAX_SOURCE_REFS: usize = 6;
pub const MAX_HISTORY: usize = 6;
pub const MAX_WARNINGS: usize = 8;
pub const DEFAULT_HELPER_TIMEOUT_MS: u64 = 15_000;
pub const MAX_HELPER_STDIN_BYTES: usize = 262_144;
pub const MAX_HELPER_OUTPUT_BYTES: usize = 524_288;

pub const PINNED_RUNTIME_COMMIT: &str = "c2926806c9ecde99e08723674e4c1733743a1c46";
pub const VERIFIED_SUCCESSOR_RUNTIME_COMMIT: &str = "14068cce2e4256dce3d8e6e0f0669a799caaf2bb";
pub const SUPPORTED_RUNTIME_COMMITS: [&str; 2] = [
    PINNED_RUNTIME_COMMIT,
    VERIFIED_SUCCESSOR_RUNTIME_COMMIT,
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum MalFreshness {
    Fresh,
    Stale,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MalGap {
    pub id: String,
    pub summary: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MalRuntimeInfo {
    pub root_label: Option<String>,
    pub commit: Option<String>,
    pub data_root_source: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MalReconciliationInfo {
    pub full_reread: bool,
    pub reconnect: bool,
    pub version_state: String,
    pub dedupe: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MalCounts {
    pub queue: u64,
    pub events: u64,
    pub run_summaries: u64,
    pub task_logs: u64,
    pub slots: u64,
    pub rows: u64,
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MalNextRun {
    pub state: String,
    pub at: Option<String>,
    pub source: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MalBlocker {
    pub code: String,
    pub since: Option<String>,
    pub wait_duration_ms: Option<u64>,
    pub explicit_human_action: Option<String>,
    pub needs_user: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MalObservedActivity {
    pub source: String,
    pub at: Option<String>,
    pub evidence: Option<String>,
    pub activity_kind: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MalWorkerIdentity {
    pub worker_id: Option<String>,
    pub registered_target: bool,
    pub lease_state: Option<String>,
    pub invocation_recorded: Option<bool>,
    pub role: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MalBuildRefusal {
    pub status: String,
    pub reason: Option<String>,
    pub observed_at: Option<String>,
    pub no_retry: bool,
    pub delivery: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MalHistoryItem {
    pub kind: String,
    pub observed_at: Option<String>,
    pub code: Option<String>,
    pub source: Option<String>,
    pub event_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MalSourceRef {
    pub source: String,
    pub at: Option<String>,
    pub kind: String,
    #[serde(rename = "ref")]
    pub ref_id: Option<String>,
    pub id_stable: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MalRowView {
    pub key: String,
    pub project: Option<String>,
    pub task_id: Option<String>,
    pub task_token: Option<String>,
    pub run_id: Option<String>,
    pub phase: Option<String>,
    pub status: Option<String>,
    pub queue_bucket: Option<String>,
    pub source: Option<String>,
    pub source_at: Option<String>,
    pub freshness: MalFreshness,
    pub next_run: MalNextRun,
    pub blocker: Option<MalBlocker>,
    pub execution_evidence: String,
    pub observed_activity: Option<MalObservedActivity>,
    pub worker: MalWorkerIdentity,
    pub build_refusal: Option<MalBuildRefusal>,
    pub history: Vec<MalHistoryItem>,
    pub source_refs: Vec<MalSourceRef>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LeaseView {
    pub state: String,
    pub holder: Option<String>,
    pub source_timestamp: Option<String>,
    pub freshness: MalFreshness,
    pub proof_of_execution: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxView {
    pub state: String,
    pub count: Option<u64>,
    pub queue_bucket: Option<String>,
    pub source_timestamp: Option<String>,
    pub freshness: MalFreshness,
    pub proof_of_execution: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DecisionView {
    pub state: String,
    pub phase: Option<String>,
    pub blocker_code: Option<String>,
    pub needs_user: Option<bool>,
    pub source_timestamp: Option<String>,
    pub freshness: MalFreshness,
    pub proof_of_execution: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutionView {
    pub state: String,
    pub evidence: Option<String>,
    pub source: Option<String>,
    pub source_timestamp: Option<String>,
    pub freshness: MalFreshness,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MalLiveView {
    pub readonly: bool,
    pub bridge_version: String,
    pub schema_version: String,
    pub expected_version: Option<String>,
    pub snapshot_id: String,
    pub consistency: String,
    pub atomicity: String,
    pub atomicity_detail: String,
    pub source_version: Option<String>,
    pub observed_at: String,
    pub source_timestamp: Option<String>,
    pub runtime: MalRuntimeInfo,
    pub source_mode: String,
    pub connectivity: String,
    pub pause_state: String,
    pub freshness: MalFreshness,
    pub execution_evidence: String,
    pub stale_retained: bool,
    pub reconciliation: MalReconciliationInfo,
    pub counts: MalCounts,
    pub source_projections: HashMap<String, String>,
    pub rows: Vec<MalRowView>,
    pub lease: LeaseView,
    pub inbox: InboxView,
    pub decision: DecisionView,
    pub execution: ExecutionView,
    pub gaps: Vec<MalGap>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MalLiveConfig {
    pub runtime_root: Option<PathBuf>,
    pub data_root: Option<PathBuf>,
    pub runtime_commit: Option<String>,
}

impl MalLiveConfig {
    pub fn from_env() -> Self {
        let env_opt = |name: &str| -> Option<String> {
            std::env::var(name)
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        };
        Self {
            runtime_root: env_opt("LITORBIT_MAL_RUNTIME_ROOT").map(PathBuf::from),
            data_root: env_opt("CONTROLLER_LOOP_ROOT").map(PathBuf::from),
            runtime_commit: env_opt("LITORBIT_MAL_RUNTIME_COMMIT"),
        }
    }

    pub fn merge_explicit(
        &self,
        runtime_root: Option<String>,
        data_root: Option<String>,
        runtime_commit: Option<String>,
    ) -> Self {
        let clean_opt = |val: Option<String>| -> Option<String> {
            val.map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        };
        Self {
            runtime_root: clean_opt(runtime_root)
                .map(PathBuf::from)
                .or_else(|| self.runtime_root.clone()),
            data_root: clean_opt(data_root)
                .map(PathBuf::from)
                .or_else(|| self.data_root.clone()),
            runtime_commit: clean_opt(runtime_commit).or_else(|| self.runtime_commit.clone()),
        }
    }
}

pub fn known_source_gaps() -> Vec<MalGap> {
    vec![
        MalGap {
            id: "#38".to_string(),
            summary: "Running/activity source gap retained as non-proven without live execution trace"
                .to_string(),
        },
        MalGap {
            id: "#365".to_string(),
            summary: "Blocker/wait source gap retained honestly when upstream signal is incomplete"
                .to_string(),
        },
    ]
}

fn epoch_ms_to_iso(now_ms: i64) -> String {
    let clamped = now_ms.max(0);
    let total_secs = clamped / 1000;
    let millis = clamped % 1000;
    let days = total_secs.div_euclid(86_400);
    let secs_of_day = total_secs.rem_euclid(86_400);

    let hour = secs_of_day / 3600;
    let minute = (secs_of_day % 3600) / 60;
    let second = secs_of_day % 60;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    let year = y + if m <= 2 { 1 } else { 0 };

    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        year, m, d, hour, minute, second, millis
    )
}

fn has_control_or_null(s: &str) -> bool {
    s.bytes().any(|b| b < 0x20 || b == 0x7f)
}

fn is_supported_runtime_commit(commit: &str) -> bool {
    SUPPORTED_RUNTIME_COMMITS.contains(&commit)
}

pub fn unknown_live_view(
    expected_version: &str,
    now_ms: i64,
    warning: impl Into<String>,
) -> MalLiveView {
    let observed_at = epoch_ms_to_iso(now_ms);
    MalLiveView {
        readonly: true,
        bridge_version: BRIDGE_VERSION.to_string(),
        schema_version: MAL_SCHEMA_VERSION.to_string(),
        expected_version: if expected_version.trim().is_empty() {
            None
        } else {
            Some(expected_version.to_string())
        },
        snapshot_id: format!("snap-empty-{}", now_ms.max(0)),
        consistency: MAL_ATOMICITY.to_string(),
        atomicity: MAL_ATOMICITY.to_string(),
        atomicity_detail: MAL_ATOMICITY_DETAIL.to_string(),
        source_version: None,
        observed_at,
        source_timestamp: None,
        runtime: MalRuntimeInfo {
            root_label: None,
            commit: None,
            data_root_source: None,
        },
        source_mode: "OFFLINE".to_string(),
        connectivity: "OFFLINE".to_string(),
        pause_state: "UNKNOWN".to_string(),
        freshness: MalFreshness::Unknown,
        execution_evidence: "UNKNOWN".to_string(),
        stale_retained: false,
        reconciliation: MalReconciliationInfo {
            full_reread: true,
            reconnect: false,
            version_state: "VERSION_UNAVAILABLE".to_string(),
            dedupe: "DEDUP_UNAVAILABLE".to_string(),
        },
        counts: MalCounts {
            queue: 0,
            events: 0,
            run_summaries: 0,
            task_logs: 0,
            slots: 0,
            rows: 0,
            truncated: false,
        },
        source_projections: HashMap::new(),
        rows: Vec::new(),
        lease: LeaseView {
            state: "UNKNOWN".to_string(),
            holder: None,
            source_timestamp: None,
            freshness: MalFreshness::Unknown,
            proof_of_execution: false,
        },
        inbox: InboxView {
            state: "UNKNOWN".to_string(),
            count: None,
            queue_bucket: None,
            source_timestamp: None,
            freshness: MalFreshness::Unknown,
            proof_of_execution: false,
        },
        decision: DecisionView {
            state: "UNKNOWN".to_string(),
            phase: None,
            blocker_code: None,
            needs_user: None,
            source_timestamp: None,
            freshness: MalFreshness::Unknown,
            proof_of_execution: false,
        },
        execution: ExecutionView {
            state: "UNKNOWN".to_string(),
            evidence: None,
            source: None,
            source_timestamp: None,
            freshness: MalFreshness::Unknown,
        },
        gaps: known_source_gaps(),
        warnings: vec![warning.into()],
    }
}

pub fn apply_offline_or_retain(
    previous: Option<&MalLiveView>,
    expected_version: &str,
    now_ms: i64,
    reason: &str,
) -> MalLiveView {
    if expected_version != MAL_SCHEMA_VERSION {
        return unknown_live_view(expected_version, now_ms, reason);
    }
    if let Some(prev) = previous {
        if !prev.rows.is_empty() {
            let mut retained = prev.clone();
            retained.readonly = true;
            retained.consistency = MAL_ATOMICITY.to_string();
            retained.atomicity = MAL_ATOMICITY.to_string();
            retained.atomicity_detail = MAL_ATOMICITY_DETAIL.to_string();
            retained.source_mode = "OFFLINE".to_string();
            retained.connectivity = "OFFLINE".to_string();
            retained.pause_state = "UNKNOWN".to_string();
            retained.freshness = MalFreshness::Stale;
            retained.execution_evidence = "UNKNOWN".to_string();
            retained.stale_retained = true;
            retained.reconciliation = MalReconciliationInfo {
                full_reread: true,
                reconnect: false,
                version_state: "VERSION_UNAVAILABLE".to_string(),
                dedupe: "DEDUP_UNAVAILABLE".to_string(),
            };
            retained.lease.proof_of_execution = false;
            retained.lease.freshness = MalFreshness::Stale;
            retained.inbox.proof_of_execution = false;
            retained.inbox.freshness = MalFreshness::Stale;
            retained.decision.proof_of_execution = false;
            retained.decision.freshness = MalFreshness::Stale;
            retained.execution.state = "UNKNOWN".to_string();
            retained.execution.evidence = None;
            retained.execution.source = None;
            retained.execution.freshness = MalFreshness::Stale;

            for row in &mut retained.rows {
                row.freshness = MalFreshness::Stale;
                row.execution_evidence = "UNKNOWN".to_string();
                row.observed_activity = None;
                row.worker.role = "IDENTITY_ONLY_NOT_EXECUTION_PROOF".to_string();
            }

            let mut warnings = vec![reason.to_string()];
            if reason != "STALE_SNAPSHOT_RETAINED" {
                warnings.push("STALE_SNAPSHOT_RETAINED".to_string());
            }
            for w in &prev.warnings {
                if !warnings.contains(w) && warnings.len() < MAX_WARNINGS {
                    warnings.push(w.clone());
                }
            }
            retained.warnings = warnings;
            if retained.gaps.is_empty() {
                retained.gaps = known_source_gaps();
            }
            return retained;
        }
    }
    unknown_live_view(expected_version, now_ms, reason)
}

pub fn sanitize_and_normalize_view(mut view: MalLiveView) -> MalLiveView {
    view.readonly = true;
    view.consistency = MAL_ATOMICITY.to_string();
    view.atomicity = MAL_ATOMICITY.to_string();
    view.atomicity_detail = MAL_ATOMICITY_DETAIL.to_string();
    view.lease.proof_of_execution = false;
    view.inbox.proof_of_execution = false;
    view.decision.proof_of_execution = false;

    if view.rows.len() > MAX_ROWS {
        view.rows.truncate(MAX_ROWS);
        view.counts.rows = view.rows.len() as u64;
        view.counts.truncated = true;
    }

    for row in &mut view.rows {
        row.worker.role = "IDENTITY_ONLY_NOT_EXECUTION_PROOF".to_string();
        if row.source_refs.len() > MAX_SOURCE_REFS {
            row.source_refs.truncate(MAX_SOURCE_REFS);
        }
        if row.history.len() > MAX_HISTORY {
            row.history.truncate(MAX_HISTORY);
        }
        if view.stale_retained || view.connectivity != "ONLINE" {
            row.freshness = MalFreshness::Stale;
            row.execution_evidence = "UNKNOWN".to_string();
            row.observed_activity = None;
        }
    }

    if view.stale_retained || view.connectivity != "ONLINE" {
        let offline_freshness = if view.rows.is_empty() {
            MalFreshness::Unknown
        } else {
            MalFreshness::Stale
        };
        view.lease.freshness = offline_freshness;
        view.inbox.freshness = offline_freshness;
        view.decision.freshness = offline_freshness;
        view.execution.freshness = offline_freshness;
    }

    if view.connectivity != "ONLINE" {
        view.pause_state = "UNKNOWN".to_string();
        view.execution_evidence = "UNKNOWN".to_string();
        view.execution.state = "UNKNOWN".to_string();
        view.execution.evidence = None;
        view.execution.source = None;
    }

    if view.gaps.is_empty() {
        view.gaps = known_source_gaps();
    }
    if view.warnings.len() > MAX_WARNINGS {
        view.warnings.truncate(MAX_WARNINGS);
    }

    view
}

pub fn parse_helper_output(
    raw_bytes: &[u8],
    expected_version: &str,
    previous: Option<&MalLiveView>,
    now_ms: i64,
) -> MalLiveView {
    if raw_bytes.len() > MAX_HELPER_OUTPUT_BYTES {
        return apply_offline_or_retain(
            previous,
            expected_version,
            now_ms,
            "HELPER_OUTPUT_LIMIT_EXCEEDED",
        );
    }
    let Ok(parsed) = serde_json::from_slice::<MalLiveView>(raw_bytes) else {
        return apply_offline_or_retain(previous, expected_version, now_ms, "HELPER_INVALID_JSON");
    };
    if parsed.schema_version != MAL_SCHEMA_VERSION {
        return unknown_live_view(expected_version, now_ms, "SCHEMA_VERSION_MISMATCH");
    }
    let normalized = sanitize_and_normalize_view(parsed);
    if normalized.connectivity != "ONLINE" && !normalized.stale_retained {
        if let Some(prev) = previous {
            if !prev.rows.is_empty() {
                let reason = normalized
                    .warnings
                    .first()
                    .map(|s| s.as_str())
                    .unwrap_or("OFFLINE");
                return apply_offline_or_retain(Some(prev), expected_version, now_ms, reason);
            }
        }
    }
    normalized
}

#[cfg(any(windows, test))]
fn is_ascii_alpha_u16(c: u16) -> bool {
    (b'A' as u16..=b'Z' as u16).contains(&c) || (b'a' as u16..=b'z' as u16).contains(&c)
}

#[cfg(any(windows, test))]
fn has_dot_or_dotdot_segment(units: &[u16]) -> bool {
    let backslash = b'\\' as u16;
    let dot = b'.' as u16;
    units
        .split(|&c| c == backslash)
        .any(|seg| seg == [dot] || seg == [dot, dot])
}

#[cfg(any(windows, test))]
fn starts_with_ascii_ci(units: &[u16], ascii: &[u8]) -> bool {
    if units.len() < ascii.len() {
        return false;
    }
    units[..ascii.len()]
        .iter()
        .zip(ascii.iter())
        .all(|(&u, &b)| u <= 0x7f && (u as u8).eq_ignore_ascii_case(&b))
}

#[cfg(any(windows, test))]
fn normalize_windows_verbatim_wide(units: &[u16]) -> Option<Vec<u16>> {
    if units.is_empty() || units.contains(&0) {
        return None;
    }
    const VERBATIM_PREFIX: &[u16] = &[b'\\' as u16, b'\\' as u16, b'?' as u16, b'\\' as u16];
    const DEVICE_PREFIX: &[u16] = &[b'\\' as u16, b'\\' as u16, b'.' as u16, b'\\' as u16];
    const UNC_PREFIX: &[u8] = b"UNC\\";
    let backslash = b'\\' as u16;
    let colon = b':' as u16;

    if units.starts_with(DEVICE_PREFIX) {
        return None;
    }
    if !units.starts_with(VERBATIM_PREFIX) {
        return Some(units.to_vec());
    }

    let rest = &units[VERBATIM_PREFIX.len()..];
    if starts_with_ascii_ci(rest, UNC_PREFIX) {
        let unc_rest = &rest[UNC_PREFIX.len()..];
        let mut parts = unc_rest.split(|&c| c == backslash);
        let server = parts.next()?;
        let share = parts.next()?;
        if server.is_empty() || share.is_empty() {
            return None;
        }
        if has_dot_or_dotdot_segment(unc_rest) {
            return None;
        }
        let mut out = Vec::with_capacity(2 + unc_rest.len());
        out.push(backslash);
        out.push(backslash);
        out.extend_from_slice(unc_rest);
        return Some(out);
    }

    if rest.len() >= 3 && is_ascii_alpha_u16(rest[0]) && rest[1] == colon && rest[2] == backslash {
        if has_dot_or_dotdot_segment(&rest[3..]) {
            return None;
        }
        return Some(rest.to_vec());
    }

    None
}

fn normalize_helper_launch_path(path: &Path) -> Option<PathBuf> {
    #[cfg(windows)]
    {
        use std::ffi::OsString;
        use std::os::windows::ffi::{OsStrExt, OsStringExt};
        let wide: Vec<u16> = path.as_os_str().encode_wide().collect();
        let normalized = normalize_windows_verbatim_wide(&wide)?;
        Some(PathBuf::from(OsString::from_wide(&normalized)))
    }
    #[cfg(not(windows))]
    {
        Some(path.to_path_buf())
    }
}

fn check_trusted_poc_dir(poc_dir: &Path) -> Option<PathBuf> {
    let helper = poc_dir.join("mal-live.cjs");
    if !helper.is_file() {
        return None;
    }
    let canon_poc = std::fs::canonicalize(poc_dir).ok()?;
    let canon_helper = std::fs::canonicalize(&helper).ok()?;
    if !canon_helper.starts_with(&canon_poc) {
        return None;
    }
    let readonly_source = canon_poc
        .parent()?
        .join("integrations")
        .join("mal-readonly.cjs");
    if !readonly_source.is_file() {
        return None;
    }
    normalize_helper_launch_path(&canon_helper)
}

pub fn resolve_trusted_helper_path(explicit_poc_dir: Option<&Path>) -> Result<PathBuf, &'static str> {
    if let Some(dir) = explicit_poc_dir {
        return check_trusted_poc_dir(dir).ok_or("TRUSTED_HELPER_MISSING");
    }

    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(manifest_parent) = Path::new(env!("CARGO_MANIFEST_DIR")).parent() {
        candidates.push(manifest_parent.to_path_buf());
    }
    if let Ok(exe) = std::env::current_exe() {
        for anc in exe.ancestors().take(5) {
            candidates.push(anc.to_path_buf());
            candidates.push(anc.join("desktop-poc"));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.clone());
        candidates.push(cwd.join("desktop-poc"));
    }

    for candidate in candidates {
        if let Some(resolved) = check_trusted_poc_dir(&candidate) {
            return Ok(resolved);
        }
    }
    Err("TRUSTED_HELPER_MISSING")
}

pub fn read_bounded_stream<R: Read>(mut reader: R, max_bytes: usize) -> Result<Vec<u8>, &'static str> {
    let mut out = Vec::new();
    let mut buf = [0u8; 8192];
    loop {
        let n = reader.read(&mut buf).map_err(|_| "HELPER_IO_ERROR")?;
        if n == 0 {
            break;
        }
        if out.len() + n > max_bytes {
            return Err("HELPER_OUTPUT_LIMIT_EXCEEDED");
        }
        out.extend_from_slice(&buf[..n]);
    }
    Ok(out)
}

pub fn read_mal_live(
    config: &MalLiveConfig,
    expected_version: &str,
    previous: Option<&MalLiveView>,
    explicit_poc_dir: Option<&Path>,
    now_ms: i64,
) -> MalLiveView {
    read_mal_live_with_program(
        "node",
        config,
        expected_version,
        previous,
        explicit_poc_dir,
        DEFAULT_HELPER_TIMEOUT_MS,
        now_ms,
    )
}

pub fn read_mal_live_with_program(
    node_program: &str,
    config: &MalLiveConfig,
    expected_version: &str,
    previous: Option<&MalLiveView>,
    explicit_poc_dir: Option<&Path>,
    timeout_ms: u64,
    now_ms: i64,
) -> MalLiveView {
    if expected_version.trim().is_empty() {
        return unknown_live_view(expected_version, now_ms, "EXPECTED_VERSION_REQUIRED");
    }
    if expected_version != MAL_SCHEMA_VERSION {
        return unknown_live_view(expected_version, now_ms, "VERSION_MISMATCH");
    }

    let Some(runtime_root) = config.runtime_root.as_ref() else {
        return apply_offline_or_retain(
            previous,
            expected_version,
            now_ms,
            "RUNTIME_ROOT_NOT_CONFIGURED",
        );
    };
    let Some(data_root) = config.data_root.as_ref() else {
        return apply_offline_or_retain(
            previous,
            expected_version,
            now_ms,
            "DATA_ROOT_NOT_CONFIGURED",
        );
    };

    let runtime_root_str = runtime_root.to_string_lossy().trim().to_string();
    let data_root_str = data_root.to_string_lossy().trim().to_string();
    if runtime_root_str.is_empty() || has_control_or_null(&runtime_root_str) {
        return apply_offline_or_retain(previous, expected_version, now_ms, "RUNTIME_ROOT_INVALID");
    }
    if data_root_str.is_empty() || has_control_or_null(&data_root_str) {
        return apply_offline_or_retain(previous, expected_version, now_ms, "DATA_ROOT_INVALID");
    }
    if !runtime_root.is_dir() {
        return apply_offline_or_retain(
            previous,
            expected_version,
            now_ms,
            "RUNTIME_ROOT_UNAVAILABLE",
        );
    }

    if let Some(commit) = config.runtime_commit.as_deref() {
        if has_control_or_null(commit) || !is_supported_runtime_commit(commit) {
            return apply_offline_or_retain(
                previous,
                expected_version,
                now_ms,
                "RUNTIME_COMMIT_UNSUPPORTED",
            );
        }
    }

    let helper_path = match resolve_trusted_helper_path(explicit_poc_dir) {
        Ok(p) => p,
        Err(code) => return apply_offline_or_retain(previous, expected_version, now_ms, code),
    };

    let prev_json_bytes = previous
        .and_then(|p| serde_json::to_vec(p).ok())
        .filter(|b| b.len() <= MAX_HELPER_STDIN_BYTES);

    let mut cmd = Command::new(node_program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    if let Some(parent) = helper_path.parent() {
        cmd.current_dir(parent);
    }
    cmd.arg(&helper_path)
        .arg("--mode=snapshot")
        .arg(format!("--expected-version={}", expected_version))
        .arg(format!("--runtime-root={}", runtime_root_str))
        .arg(format!("--data-root={}", data_root_str));
    if let Some(commit) = config.runtime_commit.as_deref() {
        cmd.arg(format!("--runtime-commit={}", commit));
    }
    if prev_json_bytes.is_some() {
        cmd.arg("--previous-snapshot-stdin");
        cmd.stdin(Stdio::piped());
    } else {
        cmd.stdin(Stdio::null());
    }
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());

    let Ok(mut child) = cmd.spawn() else {
        return apply_offline_or_retain(
            previous,
            expected_version,
            now_ms,
            "HELPER_UNAVAILABLE",
        );
    };

    if let Some(bytes) = prev_json_bytes {
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(&bytes);
        }
    }

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let stdout_handle = thread::spawn(move || match stdout_pipe {
        Some(r) => read_bounded_stream(r, MAX_HELPER_OUTPUT_BYTES),
        None => Ok(Vec::new()),
    });
    let stderr_handle = thread::spawn(move || match stderr_pipe {
        Some(r) => read_bounded_stream(r, 16_384),
        None => Ok(Vec::new()),
    });

    let deadline = Instant::now() + Duration::from_millis(timeout_ms.max(50));
    let mut timed_out = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break Some(st),
            Ok(None) => {
                if Instant::now() >= deadline {
                    timed_out = true;
                    let _ = child.kill();
                    let _ = child.wait();
                    break None;
                }
                thread::sleep(Duration::from_millis(15));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };

    let stdout_res = stdout_handle.join().unwrap_or(Err("HELPER_IO_ERROR"));
    let _stderr_res = stderr_handle.join();

    if timed_out {
        return apply_offline_or_retain(previous, expected_version, now_ms, "HELPER_TIMEOUT");
    }

    let Some(exit_status) = status else {
        return apply_offline_or_retain(previous, expected_version, now_ms, "HELPER_WAIT_FAILED");
    };

    let stdout_bytes = match stdout_res {
        Ok(b) => b,
        Err(code) => return apply_offline_or_retain(previous, expected_version, now_ms, code),
    };

    if !exit_status.success() && stdout_bytes.is_empty() {
        return apply_offline_or_retain(previous, expected_version, now_ms, "HELPER_EXIT_NONZERO");
    }

    parse_helper_output(&stdout_bytes, expected_version, previous, now_ms)
}

pub const AUTH_DOMAIN_SCHEMA_VERSION: &str = "litorbit.authorized_domains.readonly.v1";
pub const AUTH_DOMAIN_PINNED_COMMIT: &str = "c18b10168db2c798b6af2c00120ee46c4e723c13";
pub const AUTH_DOMAIN_MAX_DOMAINS: usize = 16;
pub const AUTH_DOMAIN_MAX_SLOTS: usize = 25;
pub const AUTH_DOMAIN_MAX_RECEIPT_ITEMS: usize = 8;
pub const AUTH_DOMAIN_MAX_WARNINGS: usize = 8;
pub const AUTH_DOMAIN_MAX_OUTPUT_BYTES: usize = 262_144;

fn is_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorizedReceiptItem {
    pub state: String,
    pub level: String,
    pub at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorizedReceiptSummary {
    pub present: bool,
    pub state: String,
    pub level: String,
    pub at: Option<String>,
    pub summary: String,
    pub equivalent_to_l3: bool,
    #[serde(default)]
    pub total_count: u64,
    #[serde(default)]
    pub l0_count: u64,
    #[serde(default)]
    pub l3_count: u64,
    #[serde(default)]
    pub other_count: u64,
    #[serde(default)]
    pub items: Vec<AuthorizedReceiptItem>,
    #[serde(default)]
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorizedDomainSummary {
    pub domain_id: String,
    pub mode: String,
    pub state: String,
    pub registered_identity: Option<String>,
    pub identity_state: String,
    pub proof_of_running: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorizedSlotView {
    pub slot_id: String,
    pub domain_id: Option<String>,
    pub task_id: Option<String>,
    pub status: String,
    pub freshness: MalFreshness,
    pub execution: String,
    pub execution_at: Option<String>,
    pub activity_now: String,
    pub review: String,
    pub lease: String,
    pub receipt: AuthorizedReceiptSummary,
    pub proof_of_running: bool,
    pub anomaly: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorizedDomainStatusView {
    pub readonly: bool,
    pub schema_version: String,
    pub expected_version: Option<String>,
    pub release_commit: Option<String>,
    pub observed_at: String,
    pub connectivity: String,
    pub overall_state: String,
    pub freshness: MalFreshness,
    pub identity_state: String,
    pub config_state: String,
    pub proof_of_running: bool,
    pub anomaly: bool,
    pub domains: Vec<AuthorizedDomainSummary>,
    pub slots: Vec<AuthorizedSlotView>,
    pub truncated: bool,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AuthorizedDomainConfig {
    pub runtime_root: Option<PathBuf>,
    pub primary_root: Option<PathBuf>,
    pub config_file: Option<PathBuf>,
    pub runtime_commit: Option<String>,
    pub expected_config_sha256: Option<String>,
    pub expected_domain_id: Option<String>,
    pub expected_project_id: Option<String>,
    pub expected_controller_id: Option<String>,
}

impl AuthorizedDomainConfig {
    pub fn from_env() -> Self {
        let env_opt = |name: &str| -> Option<String> {
            std::env::var(name)
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        };
        Self {
            runtime_root: env_opt("LITORBIT_AUTH_RUNTIME_ROOT").map(PathBuf::from),
            primary_root: env_opt("LITORBIT_AUTH_PRIMARY_ROOT").map(PathBuf::from),
            config_file: env_opt("LITORBIT_AUTH_CONFIG_FILE").map(PathBuf::from),
            runtime_commit: env_opt("LITORBIT_AUTH_RUNTIME_COMMIT"),
            expected_config_sha256: env_opt("LITORBIT_AUTH_CONFIG_SHA256"),
            expected_domain_id: env_opt("LITORBIT_AUTH_EXPECTED_DOMAIN_ID"),
            expected_project_id: env_opt("LITORBIT_AUTH_EXPECTED_PROJECT_ID"),
            expected_controller_id: env_opt("LITORBIT_AUTH_EXPECTED_CONTROLLER_ID"),
        }
    }
}

pub fn unknown_authorized_domain_view(
    expected_version: &str,
    now_ms: i64,
    warning: impl Into<String>,
) -> AuthorizedDomainStatusView {
    AuthorizedDomainStatusView {
        readonly: true,
        schema_version: AUTH_DOMAIN_SCHEMA_VERSION.to_string(),
        expected_version: if expected_version.trim().is_empty() {
            None
        } else {
            Some(expected_version.to_string())
        },
        release_commit: None,
        observed_at: epoch_ms_to_iso(now_ms),
        connectivity: "OFFLINE".to_string(),
        overall_state: "UNKNOWN".to_string(),
        freshness: MalFreshness::Unknown,
        identity_state: "UNVERIFIED".to_string(),
        config_state: "UNKNOWN".to_string(),
        proof_of_running: false,
        anomaly: true,
        domains: Vec::new(),
        slots: Vec::new(),
        truncated: false,
        warnings: vec![warning.into()],
    }
}

pub fn sanitize_authorized_domain_view(
    mut view: AuthorizedDomainStatusView,
) -> AuthorizedDomainStatusView {
    view.readonly = true;
    view.proof_of_running = false;

    if view.domains.len() > AUTH_DOMAIN_MAX_DOMAINS {
        view.domains.truncate(AUTH_DOMAIN_MAX_DOMAINS);
        view.truncated = true;
    }
    if view.slots.len() > AUTH_DOMAIN_MAX_SLOTS {
        view.slots.truncate(AUTH_DOMAIN_MAX_SLOTS);
        view.truncated = true;
    }
    if view.warnings.len() > AUTH_DOMAIN_MAX_WARNINGS {
        view.warnings.truncate(AUTH_DOMAIN_MAX_WARNINGS);
    }

    for dom in &mut view.domains {
        dom.proof_of_running = false;
    }

    for slot in &mut view.slots {
        slot.proof_of_running = false;
        if slot.receipt.items.len() > AUTH_DOMAIN_MAX_RECEIPT_ITEMS {
            slot.receipt.items.truncate(AUTH_DOMAIN_MAX_RECEIPT_ITEMS);
            slot.receipt.truncated = true;
        }
        let is_bad_token = |raw: &str| -> bool {
            let st = raw.to_uppercase();
            st.contains("FAIL")
                || st.contains("REJECT")
                || st.contains("EXPIRE")
                || st.contains("REVOKE")
                || st.contains("INVALID")
                || st.contains("ERROR")
                || st.contains("MISMATCH")
                || st.contains("DENIED")
        };
        let is_bad_receipt = is_bad_token(&slot.receipt.state)
            || slot.receipt.items.iter().any(|item| is_bad_token(&item.state));
        slot.receipt.equivalent_to_l3 = if !slot.receipt.present || is_bad_receipt {
            false
        } else if slot.receipt.state == "L3_EXACT_READBACK" {
            true
        } else if slot.receipt.state == "MULTIPLE_VERIFIED_RECEIPTS" {
            slot.receipt.l3_count > 0
        } else {
            false
        };
        if slot.freshness == MalFreshness::Stale || is_bad_receipt {
            slot.anomaly = true;
            view.anomaly = true;
        }
    }

    if view.connectivity != "ONLINE"
        || view.identity_state == "MISMATCH"
        || view.identity_state == "UNVERIFIED"
        || view.config_state != "LOADED"
    {
        view.anomaly = true;
    }

    view
}

pub fn parse_authorized_domain_output(
    raw_bytes: &[u8],
    expected_version: &str,
    now_ms: i64,
) -> AuthorizedDomainStatusView {
    if raw_bytes.len() > AUTH_DOMAIN_MAX_OUTPUT_BYTES {
        return unknown_authorized_domain_view(
            expected_version,
            now_ms,
            "HELPER_OUTPUT_LIMIT_EXCEEDED",
        );
    }
    let Ok(parsed) = serde_json::from_slice::<AuthorizedDomainStatusView>(raw_bytes) else {
        return unknown_authorized_domain_view(expected_version, now_ms, "HELPER_INVALID_JSON");
    };
    if parsed.schema_version != AUTH_DOMAIN_SCHEMA_VERSION {
        return unknown_authorized_domain_view(expected_version, now_ms, "SCHEMA_VERSION_MISMATCH");
    }
    sanitize_authorized_domain_view(parsed)
}

fn check_trusted_auth_helper_dir(poc_dir: &Path) -> Option<PathBuf> {
    let helper = poc_dir.join("authorized-domain-status.cjs");
    if !helper.is_file() {
        return None;
    }
    let canon_poc = std::fs::canonicalize(poc_dir).ok()?;
    let canon_helper = std::fs::canonicalize(&helper).ok()?;
    if !canon_helper.starts_with(&canon_poc) {
        return None;
    }
    normalize_helper_launch_path(&canon_helper)
}

pub fn resolve_trusted_auth_helper_path(
    explicit_poc_dir: Option<&Path>,
) -> Result<PathBuf, &'static str> {
    if let Some(dir) = explicit_poc_dir {
        return check_trusted_auth_helper_dir(dir).ok_or("TRUSTED_HELPER_MISSING");
    }

    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(manifest_parent) = Path::new(env!("CARGO_MANIFEST_DIR")).parent() {
        candidates.push(manifest_parent.to_path_buf());
    }
    if let Ok(exe) = std::env::current_exe() {
        for anc in exe.ancestors().take(5) {
            candidates.push(anc.to_path_buf());
            candidates.push(anc.join("desktop-poc"));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.clone());
        candidates.push(cwd.join("desktop-poc"));
    }

    for candidate in candidates {
        if let Some(resolved) = check_trusted_auth_helper_dir(&candidate) {
            return Ok(resolved);
        }
    }
    Err("TRUSTED_HELPER_MISSING")
}

pub fn read_authorized_domain_status(
    config: &AuthorizedDomainConfig,
    expected_version: &str,
    explicit_poc_dir: Option<&Path>,
    now_ms: i64,
) -> AuthorizedDomainStatusView {
    read_authorized_domain_status_with_program(
        "node",
        config,
        expected_version,
        explicit_poc_dir,
        DEFAULT_HELPER_TIMEOUT_MS,
        now_ms,
    )
}

pub fn read_authorized_domain_status_with_program(
    node_program: &str,
    config: &AuthorizedDomainConfig,
    expected_version: &str,
    explicit_poc_dir: Option<&Path>,
    timeout_ms: u64,
    now_ms: i64,
) -> AuthorizedDomainStatusView {
    if expected_version.trim().is_empty() {
        return unknown_authorized_domain_view(
            expected_version,
            now_ms,
            "EXPECTED_VERSION_REQUIRED",
        );
    }
    if expected_version != AUTH_DOMAIN_SCHEMA_VERSION {
        return unknown_authorized_domain_view(expected_version, now_ms, "VERSION_MISMATCH");
    }

    let Some(runtime_root) = config.runtime_root.as_ref() else {
        return unknown_authorized_domain_view(
            expected_version,
            now_ms,
            "RUNTIME_ROOT_NOT_CONFIGURED",
        );
    };
    let Some(primary_root) = config.primary_root.as_ref() else {
        return unknown_authorized_domain_view(
            expected_version,
            now_ms,
            "PRIMARY_ROOT_NOT_CONFIGURED",
        );
    };
    let Some(config_file) = config.config_file.as_ref() else {
        return unknown_authorized_domain_view(
            expected_version,
            now_ms,
            "CONFIG_NOT_CONFIGURED",
        );
    };
    let Some(commit) = config.runtime_commit.as_deref() else {
        return unknown_authorized_domain_view(
            expected_version,
            now_ms,
            "RELEASE_VERSION_MISMATCH",
        );
    };
    if has_control_or_null(commit) || commit != AUTH_DOMAIN_PINNED_COMMIT {
        return unknown_authorized_domain_view(
            expected_version,
            now_ms,
            "RELEASE_VERSION_MISMATCH",
        );
    }
    let Some(expected_config_sha256) = config.expected_config_sha256.as_deref() else {
        return unknown_authorized_domain_view(
            expected_version,
            now_ms,
            "CONFIG_SHA256_REQUIRED",
        );
    };
    let expected_config_sha256 = expected_config_sha256.trim();
    if has_control_or_null(expected_config_sha256) || !is_sha256_hex(expected_config_sha256) {
        return unknown_authorized_domain_view(
            expected_version,
            now_ms,
            "CONFIG_SHA256_INVALID",
        );
    }

    let runtime_root_str = runtime_root.to_string_lossy().trim().to_string();
    let primary_root_str = primary_root.to_string_lossy().trim().to_string();
    let config_file_str = config_file.to_string_lossy().trim().to_string();
    if runtime_root_str.is_empty() || has_control_or_null(&runtime_root_str) || !runtime_root.is_dir() {
        return unknown_authorized_domain_view(
            expected_version,
            now_ms,
            "RUNTIME_ROOT_UNAVAILABLE",
        );
    }
    if primary_root_str.is_empty() || has_control_or_null(&primary_root_str) {
        return unknown_authorized_domain_view(expected_version, now_ms, "PRIMARY_ROOT_INVALID");
    }
    if config_file_str.is_empty() || has_control_or_null(&config_file_str) || !config_file.is_file() {
        return unknown_authorized_domain_view(expected_version, now_ms, "CONFIG_MISSING");
    }

    let helper_path = match resolve_trusted_auth_helper_path(explicit_poc_dir) {
        Ok(p) => p,
        Err(code) => return unknown_authorized_domain_view(expected_version, now_ms, code),
    };

    let mut cmd = Command::new(node_program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    if let Some(parent) = helper_path.parent() {
        cmd.current_dir(parent);
    }
    cmd.arg(&helper_path)
        .arg("--mode=snapshot")
        .arg(format!("--expected-version={}", expected_version))
        .arg(format!("--runtime-root={}", runtime_root_str))
        .arg(format!("--primary-root={}", primary_root_str))
        .arg(format!("--config-file={}", config_file_str))
        .arg(format!("--runtime-commit={}", commit))
        .arg(format!(
            "--expected-config-sha256={}",
            expected_config_sha256.to_ascii_uppercase()
        ));
    if let Some(domain_id) = config.expected_domain_id.as_deref() {
        if !domain_id.trim().is_empty() && !has_control_or_null(domain_id) {
            cmd.arg(format!("--expected-domain-id={}", domain_id.trim()));
        }
    }
    if let Some(project_id) = config.expected_project_id.as_deref() {
        if !project_id.trim().is_empty() && !has_control_or_null(project_id) {
            cmd.arg(format!("--expected-project-id={}", project_id.trim()));
        }
    }
    if let Some(controller_id) = config.expected_controller_id.as_deref() {
        if !controller_id.trim().is_empty() && !has_control_or_null(controller_id) {
            cmd.arg(format!("--expected-controller-id={}", controller_id.trim()));
        }
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let Ok(mut child) = cmd.spawn() else {
        return unknown_authorized_domain_view(expected_version, now_ms, "HELPER_UNAVAILABLE");
    };

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let stdout_handle = thread::spawn(move || match stdout_pipe {
        Some(r) => read_bounded_stream(r, AUTH_DOMAIN_MAX_OUTPUT_BYTES),
        None => Ok(Vec::new()),
    });
    let stderr_handle = thread::spawn(move || match stderr_pipe {
        Some(r) => read_bounded_stream(r, 16_384),
        None => Ok(Vec::new()),
    });

    let deadline = Instant::now() + Duration::from_millis(timeout_ms.max(50));
    let mut timed_out = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break Some(st),
            Ok(None) => {
                if Instant::now() >= deadline {
                    timed_out = true;
                    let _ = child.kill();
                    let _ = child.wait();
                    break None;
                }
                thread::sleep(Duration::from_millis(15));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };

    let stdout_res = stdout_handle.join().unwrap_or(Err("HELPER_IO_ERROR"));
    let _stderr_res = stderr_handle.join();

    if timed_out {
        return unknown_authorized_domain_view(expected_version, now_ms, "HELPER_TIMEOUT");
    }

    let Some(exit_status) = status else {
        return unknown_authorized_domain_view(expected_version, now_ms, "HELPER_WAIT_FAILED");
    };

    let stdout_bytes = match stdout_res {
        Ok(b) => b,
        Err(code) => return unknown_authorized_domain_view(expected_version, now_ms, code),
    };

    if !exit_status.success() && stdout_bytes.is_empty() {
        return unknown_authorized_domain_view(expected_version, now_ms, "HELPER_EXIT_NONZERO");
    }

    parse_authorized_domain_output(&stdout_bytes, expected_version, now_ms)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Cursor;
    use std::sync::atomic::{AtomicU64, Ordering};

    static SEQ: AtomicU64 = AtomicU64::new(1);

    struct TempDir {
        path: PathBuf,
    }

    impl TempDir {
        fn new(tag: &str) -> Self {
            let n = SEQ.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "litorbit-mal-bridge-test-{}-{}-{}",
                tag,
                std::process::id(),
                n
            ));
            std::fs::create_dir_all(&dir).expect("create temp dir");
            Self { path: dir }
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }

    #[test]
    fn rejects_missing_config_version_mismatch_and_unsupported_commit() {
        let now = 1_700_000_000_000_i64;
        let empty_cfg = MalLiveConfig::default();

        let p1 = read_mal_live(&empty_cfg, MAL_SCHEMA_VERSION, None, None, now);
        assert_eq!(p1.connectivity, "OFFLINE");
        assert_eq!(p1.freshness, MalFreshness::Unknown);
        assert_eq!(p1.execution_evidence, "UNKNOWN");
        assert_eq!(p1.atomicity, "BEST_EFFORT");
        assert!(p1.warnings.contains(&"RUNTIME_ROOT_NOT_CONFIGURED".to_string()));
        assert!(p1.gaps.iter().any(|g| g.id == "#38"));
        assert!(p1.gaps.iter().any(|g| g.id == "#365"));

        let p2 = read_mal_live(&empty_cfg, "wrong.version", None, None, now);
        assert_eq!(p2.connectivity, "OFFLINE");
        assert!(p2.warnings.contains(&"VERSION_MISMATCH".to_string()));

        let runtime_dir = TempDir::new("rt");
        let data_dir = TempDir::new("data");
        let bad_commit_cfg = MalLiveConfig {
            runtime_root: Some(runtime_dir.path.clone()),
            data_root: Some(data_dir.path.clone()),
            runtime_commit: Some("0000000000000000000000000000000000000000".to_string()),
        };
        let p3 = read_mal_live(&bad_commit_cfg, MAL_SCHEMA_VERSION, None, None, now);
        assert_eq!(p3.connectivity, "OFFLINE");
        assert!(p3.warnings.contains(&"RUNTIME_COMMIT_UNSUPPORTED".to_string()));
    }

    #[test]
    fn rejects_missing_trusted_helper_outside_scope() {
        let missing = TempDir::new("no-helper");
        let err = resolve_trusted_helper_path(Some(&missing.path)).unwrap_err();
        assert_eq!(err, "TRUSTED_HELPER_MISSING");
    }

    #[test]
    fn enforces_anti_conflation_and_bounds_on_helper_json() {
        let now = 1_700_000_000_000_i64;
        let payload = json!({
            "readonly": false,
            "bridgeVersion": BRIDGE_VERSION,
            "schemaVersion": MAL_SCHEMA_VERSION,
            "expectedVersion": MAL_SCHEMA_VERSION,
            "snapshotId": "snap-test-1",
            "consistency": "FORGED",
            "atomicity": "FORGED",
            "atomicityDetail": MAL_ATOMICITY_DETAIL,
            "sourceVersion": null,
            "observedAt": "2023-11-14T22:13:20.000Z",
            "sourceTimestamp": "2023-11-14T22:13:10.000Z",
            "runtime": { "rootLabel": "mal", "commit": PINNED_RUNTIME_COMMIT, "dataRootSource": "EXPLICIT_OPTION" },
            "sourceMode": "REAL_READONLY",
            "connectivity": "ONLINE",
            "pauseState": "UNKNOWN",
            "freshness": "FRESH",
            "executionEvidence": "VERIFIED_ACTIVITY",
            "staleRetained": false,
            "reconciliation": { "fullReread": true, "reconnect": false, "versionState": "VERSION_UNAVAILABLE", "dedupe": "STABLE_ID_DEDUPE" },
            "counts": { "queue": 1, "events": 1, "runSummaries": 0, "taskLogs": 0, "slots": 1, "rows": 1, "truncated": false },
            "sourceProjections": { "queue": "OBSERVED" },
            "rows": [{
                "key": "T:TEST_TOKEN",
                "project": "Litorbit",
                "taskId": "TASK-1",
                "taskToken": "TEST_TOKEN",
                "runId": "run-1",
                "phase": "GENERATING",
                "status": "RUNNING",
                "queueBucket": "RUNNING",
                "source": "minute-trace",
                "sourceAt": "2023-11-14T22:13:10.000Z",
                "freshness": "FRESH",
                "nextRun": { "state": "UNKNOWN", "at": null, "source": null },
                "blocker": null,
                "executionEvidence": "VERIFIED_ACTIVITY",
                "observedActivity": { "source": "minute-trace", "at": "2023-11-14T22:13:10.000Z", "evidence": "GENERATING", "activityKind": "CURRENT_EXECUTION" },
                "worker": { "workerId": "worker-1", "registeredTarget": true, "leaseState": "ACTIVE", "invocationRecorded": true, "role": "FAKE" },
                "buildRefusal": { "status": "HISTORICAL_SUPERSEDED", "reason": "PRE_CLICK", "observedAt": "2023-11-14T22:00:00.000Z", "noRetry": true, "delivery": "UNKNOWN" },
                "history": [],
                "sourceRefs": []
            }],
            "lease": { "state": "ACTIVE", "holder": "worker-1", "sourceTimestamp": null, "freshness": "FRESH", "proofOfExecution": true },
            "inbox": { "state": "PENDING", "count": 1, "queueBucket": "RUNNING", "sourceTimestamp": null, "freshness": "FRESH", "proofOfExecution": true },
            "decision": { "state": "UNKNOWN", "phase": "GENERATING", "blockerCode": null, "needsUser": null, "sourceTimestamp": null, "freshness": "FRESH", "proofOfExecution": true },
            "execution": { "state": "VERIFIED_ACTIVITY", "evidence": "GENERATING", "source": "minute-trace", "sourceTimestamp": "2023-11-14T22:13:10.000Z", "freshness": "FRESH" },
            "gaps": [],
            "warnings": ["SOURCE_VERSION_UNAVAILABLE"]
        });

        let view = parse_helper_output(payload.to_string().as_bytes(), MAL_SCHEMA_VERSION, None, now);
        assert!(view.readonly);
        assert_eq!(view.consistency, "BEST_EFFORT");
        assert_eq!(view.atomicity, "BEST_EFFORT");
        assert!(!view.lease.proof_of_execution);
        assert!(!view.inbox.proof_of_execution);
        assert!(!view.decision.proof_of_execution);
        assert_eq!(view.rows[0].worker.role, "IDENTITY_ONLY_NOT_EXECUTION_PROOF");
        assert_eq!(
            view.rows[0].build_refusal.as_ref().unwrap().status,
            "HISTORICAL_SUPERSEDED"
        );
        assert!(view.gaps.iter().any(|g| g.id == "#38"));

        // On disconnect/timeout, retains prior rows as STALE with UNKNOWN execution evidence
        let retained = apply_offline_or_retain(Some(&view), MAL_SCHEMA_VERSION, now + 5000, "HELPER_TIMEOUT");
        assert_eq!(retained.connectivity, "OFFLINE");
        assert_eq!(retained.freshness, MalFreshness::Stale);
        assert_eq!(retained.execution_evidence, "UNKNOWN");
        assert!(retained.stale_retained);
        assert_eq!(retained.rows.len(), 1);
        assert_eq!(retained.rows[0].freshness, MalFreshness::Stale);
        assert_eq!(retained.rows[0].execution_evidence, "UNKNOWN");
        assert!(retained.rows[0].observed_activity.is_none());
        assert!(retained.warnings.contains(&"HELPER_TIMEOUT".to_string()));
        assert!(retained.warnings.contains(&"STALE_SNAPSHOT_RETAINED".to_string()));
        assert!(!retained.reconciliation.reconnect);
        assert_eq!(retained.reconciliation.version_state, "VERSION_UNAVAILABLE");
        assert!(DEFAULT_HELPER_TIMEOUT_MS >= 10_000 && DEFAULT_HELPER_TIMEOUT_MS <= 30_000);
    }

    #[test]
    fn enforces_bounded_stream_and_handles_unavailable_helper_gracefully() {
        let oversized = vec![b'x'; 256];
        assert_eq!(
            read_bounded_stream(Cursor::new(oversized), 128).unwrap_err(),
            "HELPER_OUTPUT_LIMIT_EXCEEDED"
        );

        let runtime_dir = TempDir::new("rt-unavail");
        let data_dir = TempDir::new("data-unavail");
        let cfg = MalLiveConfig {
            runtime_root: Some(runtime_dir.path.clone()),
            data_root: Some(data_dir.path.clone()),
            runtime_commit: Some(PINNED_RUNTIME_COMMIT.to_string()),
        };
        let now = 1_700_000_000_000_i64;
        let view = read_mal_live_with_program(
            "nonexistent-node-binary-xyz",
            &cfg,
            MAL_SCHEMA_VERSION,
            None,
            None,
            200,
            now,
        );
        assert_eq!(view.connectivity, "OFFLINE");
        assert_eq!(view.freshness, MalFreshness::Unknown);
        assert!(view.warnings.contains(&"HELPER_UNAVAILABLE".to_string())
            || view.warnings.contains(&"TRUSTED_HELPER_MISSING".to_string()));
    }

    #[test]
    fn authorized_domain_bridge_fails_closed_and_guards_l0_vs_l3() {
        let now = 1_798_838_400_000_i64;
        let empty = AuthorizedDomainConfig::default();
        let v1 = read_authorized_domain_status(&empty, AUTH_DOMAIN_SCHEMA_VERSION, None, now);
        assert_eq!(v1.connectivity, "OFFLINE");
        assert_eq!(v1.identity_state, "UNVERIFIED");
        assert!(!v1.proof_of_running);
        assert!(v1.anomaly);
        assert!(v1.warnings.contains(&"RUNTIME_ROOT_NOT_CONFIGURED".to_string()));

        let rt = TempDir::new("auth-rt");
        let cfg_dir = TempDir::new("auth-cfg");
        let cfg_file = cfg_dir.path.join("auth.json");
        std::fs::write(&cfg_file, "{}").expect("write cfg");
        let bad_commit = AuthorizedDomainConfig {
            runtime_root: Some(rt.path.clone()),
            primary_root: Some(cfg_dir.path.clone()),
            config_file: Some(cfg_file.clone()),
            runtime_commit: Some("1111111111111111111111111111111111111111".to_string()),
            expected_config_sha256: Some("A".repeat(64)),
            expected_domain_id: None,
            expected_project_id: None,
            expected_controller_id: None,
        };
        let v2 = read_authorized_domain_status(&bad_commit, AUTH_DOMAIN_SCHEMA_VERSION, None, now);
        assert_eq!(v2.connectivity, "OFFLINE");
        assert!(v2.warnings.contains(&"RELEASE_VERSION_MISMATCH".to_string()));

        let missing_sha = AuthorizedDomainConfig {
            runtime_root: Some(rt.path.clone()),
            primary_root: Some(cfg_dir.path.clone()),
            config_file: Some(cfg_file),
            runtime_commit: Some(AUTH_DOMAIN_PINNED_COMMIT.to_string()),
            expected_config_sha256: None,
            expected_domain_id: None,
            expected_project_id: None,
            expected_controller_id: None,
        };
        let v3 = read_authorized_domain_status(&missing_sha, AUTH_DOMAIN_SCHEMA_VERSION, None, now);
        assert_eq!(v3.connectivity, "OFFLINE");
        assert!(v3.warnings.contains(&"CONFIG_SHA256_REQUIRED".to_string()));

        let forged = json!({
            "readonly": false,
            "schemaVersion": AUTH_DOMAIN_SCHEMA_VERSION,
            "expectedVersion": AUTH_DOMAIN_SCHEMA_VERSION,
            "releaseCommit": AUTH_DOMAIN_PINNED_COMMIT,
            "observedAt": "2027-01-02T00:00:00.000Z",
            "connectivity": "ONLINE",
            "overallState": "OBSERVED",
            "freshness": "FRESH",
            "identityState": "VERIFIED",
            "configState": "LOADED",
            "proofOfRunning": true,
            "anomaly": false,
            "domains": [{
                "domainId": "d1",
                "mode": "READ_ONLY",
                "state": "OBSERVED",
                "registeredIdentity": "ops-1",
                "identityState": "VERIFIED",
                "proofOfRunning": true
            }],
            "slots": [{
                "slotId": "s1",
                "domainId": "d1",
                "taskId": "TASK-1",
                "status": "OBSERVED",
                "freshness": "FRESH",
                "execution": "RECORDED",
                "executionAt": "2027-01-02T00:00:00.000Z",
                "activityNow": "UNKNOWN",
                "review": "OK",
                "lease": "HELD",
                "receipt": {
                    "present": true,
                    "state": "L0_COMMENT_CREATED",
                    "level": "L0",
                    "at": "2027-01-02T00:00:00.000Z",
                    "summary": "L0_COMMENT_CREATED",
                    "equivalentToL3": true,
                    "totalCount": 1,
                    "l0Count": 1,
                    "l3Count": 0,
                    "otherCount": 0,
                    "items": [{ "state": "L0_COMMENT_CREATED", "level": "L0", "at": "2027-01-02T00:00:00.000Z" }],
                    "truncated": false
                },
                "proofOfRunning": true,
                "anomaly": false
            }],
            "truncated": false,
            "warnings": []
        });
        let sanitized = parse_authorized_domain_output(
            forged.to_string().as_bytes(),
            AUTH_DOMAIN_SCHEMA_VERSION,
            now,
        );
        assert!(sanitized.readonly);
        assert!(!sanitized.proof_of_running);
        assert!(!sanitized.domains[0].proof_of_running);
        assert!(!sanitized.slots[0].proof_of_running);
        assert!(!sanitized.slots[0].receipt.equivalent_to_l3);
        assert_eq!(sanitized.slots[0].activity_now, "UNKNOWN");

        let multi = json!({
            "readonly": true,
            "schemaVersion": AUTH_DOMAIN_SCHEMA_VERSION,
            "expectedVersion": AUTH_DOMAIN_SCHEMA_VERSION,
            "releaseCommit": AUTH_DOMAIN_PINNED_COMMIT,
            "observedAt": "2027-01-02T00:00:00.000Z",
            "connectivity": "ONLINE",
            "overallState": "OBSERVED",
            "freshness": "FRESH",
            "identityState": "VERIFIED",
            "configState": "LOADED",
            "proofOfRunning": false,
            "anomaly": false,
            "domains": [],
            "slots": [{
                "slotId": "s-multi",
                "domainId": "litorbit-visual",
                "taskId": "TASK-M",
                "status": "COMPLETED",
                "freshness": "FRESH",
                "execution": "RECORDED",
                "executionAt": "2027-01-02T00:00:00.000Z",
                "activityNow": "UNKNOWN",
                "review": "OK",
                "lease": "HELD",
                "receipt": {
                    "present": true,
                    "state": "MULTIPLE_VERIFIED_RECEIPTS",
                    "level": "MULTIPLE",
                    "at": "2027-01-02T00:00:00.000Z",
                    "summary": "MULTI(L3:1,L0:1)",
                    "equivalentToL3": true,
                    "totalCount": 2,
                    "l0Count": 1,
                    "l3Count": 1,
                    "otherCount": 0,
                    "items": [
                        { "state": "L0_COMMENT_CREATED", "level": "L0", "at": "2027-01-02T00:00:00.000Z" },
                        { "state": "L3_EXACT_READBACK", "level": "L3", "at": "2027-01-02T00:00:00.000Z" }
                    ],
                    "truncated": false
                },
                "proofOfRunning": true,
                "anomaly": false
            }],
            "truncated": false,
            "warnings": []
        });
        let multi_sanitized = parse_authorized_domain_output(
            multi.to_string().as_bytes(),
            AUTH_DOMAIN_SCHEMA_VERSION,
            now,
        );
        assert!(!multi_sanitized.slots[0].proof_of_running);
        assert_eq!(multi_sanitized.slots[0].activity_now, "UNKNOWN");
        assert!(multi_sanitized.slots[0].receipt.equivalent_to_l3);
        assert_eq!(multi_sanitized.slots[0].receipt.l0_count, 1);
        assert_eq!(multi_sanitized.slots[0].receipt.l3_count, 1);
        assert_eq!(multi_sanitized.slots[0].receipt.total_count, 2);
    }

    fn utf16(s: &str) -> Vec<u16> {
        s.encode_utf16().collect()
    }

    #[test]
    fn normalizes_windows_verbatim_disk_and_unc_paths_losslessly() {
        assert_eq!(
            normalize_windows_verbatim_wide(&utf16(r"\\?\D:\repo\desktop-poc\mal-live.cjs")),
            Some(utf16(r"D:\repo\desktop-poc\mal-live.cjs"))
        );
        assert_eq!(
            normalize_windows_verbatim_wide(&utf16(
                r"\\?\d:\repo\中文路径\.hidden\authorized-domain-status.cjs"
            )),
            Some(utf16(
                r"d:\repo\中文路径\.hidden\authorized-domain-status.cjs"
            ))
        );
        assert_eq!(
            normalize_windows_verbatim_wide(&utf16(
                r"\\?\UNC\fileserver\share\desktop-poc\mal-live.cjs"
            )),
            Some(utf16(r"\\fileserver\share\desktop-poc\mal-live.cjs"))
        );
        assert_eq!(
            normalize_windows_verbatim_wide(&utf16(
                r"\\?\unc\fileserver\share\desktop-poc\authorized-domain-status.cjs"
            )),
            Some(utf16(
                r"\\fileserver\share\desktop-poc\authorized-domain-status.cjs"
            ))
        );

        // Preserves unpaired UTF-16 surrogates without lossy replacement
        let mut with_surrogate = utf16(r"\\?\D:\repo\");
        with_surrogate.push(0xD800);
        with_surrogate.extend(utf16(r"\mal-live.cjs"));
        let mut expected_surrogate = utf16(r"D:\repo\");
        expected_surrogate.push(0xD800);
        expected_surrogate.extend(utf16(r"\mal-live.cjs"));
        assert_eq!(
            normalize_windows_verbatim_wide(&with_surrogate),
            Some(expected_surrogate)
        );
    }

    #[test]
    fn keeps_normal_paths_and_rejects_unsupported_or_escaping_verbatim_paths() {
        // Normal paths remain unchanged
        assert_eq!(
            normalize_windows_verbatim_wide(&utf16(r"D:\repo\desktop-poc\mal-live.cjs")),
            Some(utf16(r"D:\repo\desktop-poc\mal-live.cjs"))
        );
        assert_eq!(
            normalize_windows_verbatim_wide(&utf16(r"\\server\share\desktop-poc\mal-live.cjs")),
            Some(utf16(r"\\server\share\desktop-poc\mal-live.cjs"))
        );

        // Empty and NUL-containing paths are rejected
        assert_eq!(normalize_windows_verbatim_wide(&[]), None);
        let mut with_nul = utf16(r"\\?\D:\repo\mal-live.cjs");
        with_nul.push(0);
        assert_eq!(normalize_windows_verbatim_wide(&with_nul), None);

        // Unsupported verbatim / device namespace forms are rejected
        for bad in [
            r"\\?\Volume{12345678-1234-1234-1234-1234567890ab}\mal-live.cjs",
            r"\\?\GLOBALROOT\Device\HarddiskVolume1\mal-live.cjs",
            r"\\?\pipe\mal-live",
            r"\\.\C:\repo\mal-live.cjs",
            r"\\.\PhysicalDrive0",
            r"\\?\D:",
            r"\\?\D:relative\mal-live.cjs",
            r"\\?\UNC\",
            r"\\?\UNC\server",
            r"\\?\UNC\server\",
            r"\\?\UNC\\share\mal-live.cjs",
            r"\\?\D:\repo\..\escape\mal-live.cjs",
            r"\\?\D:\repo\.\mal-live.cjs",
            r"\\?\UNC\server\share\..\escape\mal-live.cjs",
            r"\\?\UNC\server\.\mal-live.cjs",
        ] {
            assert_eq!(
                normalize_windows_verbatim_wide(&utf16(bad)),
                None,
                "expected rejection for {}",
                bad
            );
        }
    }

    #[test]
    fn resolved_trusted_helpers_do_not_return_windows_verbatim_prefix() {
        let root = TempDir::new("helper-norm");
        let poc_dir = root.path.join("desktop-poc");
        let integrations_dir = root.path.join("integrations");
        std::fs::create_dir_all(&poc_dir).expect("create poc dir");
        std::fs::create_dir_all(&integrations_dir).expect("create integrations dir");
        std::fs::write(poc_dir.join("mal-live.cjs"), "// stub\n").expect("write mal-live");
        std::fs::write(
            poc_dir.join("authorized-domain-status.cjs"),
            "// stub\n",
        )
        .expect("write auth helper");
        std::fs::write(integrations_dir.join("mal-readonly.cjs"), "// stub\n")
            .expect("write readonly source");

        let mal_path = resolve_trusted_helper_path(Some(&poc_dir)).expect("resolve mal helper");
        let auth_path =
            resolve_trusted_auth_helper_path(Some(&poc_dir)).expect("resolve auth helper");
        assert!(mal_path.is_file());
        assert!(auth_path.is_file());
        #[cfg(windows)]
        {
            use std::os::windows::ffi::OsStrExt;
            let prefix = utf16(r"\\?\");
            let mal_w: Vec<u16> = mal_path.as_os_str().encode_wide().collect();
            let auth_w: Vec<u16> = auth_path.as_os_str().encode_wide().collect();
            assert!(!mal_w.starts_with(&prefix));
            assert!(!auth_w.starts_with(&prefix));
        }
    }
}
