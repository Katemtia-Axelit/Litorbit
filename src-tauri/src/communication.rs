use serde_json::{json, Map, Value};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

const SCHEMA_VERSION: &str = "litorbit.mal.readonly.v1";
const BRIDGE_SCRIPT_REL: &str = "integrations/read-communication-snapshot.cjs";
const MAX_BRIDGE_STDOUT_BYTES: usize = 256 * 1024;
const MAX_ROWS: usize = 25;
const MAX_COMM_EVENTS: usize = 12;
const MAX_WARNINGS: usize = 8;

const ENV_RUNTIME_ROOT: &str = "LITORBIT_MAL_RUNTIME_ROOT";
const ENV_DATA_ROOT: &str = "CONTROLLER_LOOP_ROOT";
const ENV_RUNTIME_COMMIT: &str = "LITORBIT_MAL_RUNTIME_COMMIT";

const EXECUTION_EVIDENCE_ALLOWED: &[&str] = &["VERIFIED_ACTIVITY", "NO_RECENT_EVIDENCE", "UNKNOWN"];
const EXECUTION_EVIDENCE_NON_VERIFIED: &[&str] = &["NO_RECENT_EVIDENCE", "UNKNOWN"];
const OBSERVED_ACTIVITY_KINDS: &[&str] = &["CURRENT_EXECUTION", "TERMINAL_HISTORY"];

#[derive(Debug, Clone)]
struct BridgeEnvConfig {
    runtime_root: String,
    data_root: String,
    runtime_commit: Option<String>,
}

fn current_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn offline_snapshot(warning_code: &str) -> Value {
    let now_ms = current_unix_ms();
    let safe_warning = sanitize_code(warning_code, 64).unwrap_or_else(|| "BRIDGE_OFFLINE".to_string());
    json!({
        "schema_version": SCHEMA_VERSION,
        "snapshot_id": format!("snap-offline-{}", now_ms),
        "consistency": "BEST_EFFORT",
        "source_version": Value::Null,
        "observed_at": format_iso_epoch_fallback(now_ms),
        "runtime": {
            "root_label": Value::Null,
            "commit": Value::Null,
            "data_root_source": Value::Null
        },
        "connectivity": "OFFLINE",
        "pause_state": "UNKNOWN",
        "freshness": "UNKNOWN",
        "execution_evidence": "UNKNOWN",
        "counts": {
            "queue": 0,
            "events": 0,
            "runSummaries": 0,
            "taskLogs": 0,
            "slots": 0,
            "rows": 0,
            "truncated": false
        },
        "source_projections": {},
        "rows": [],
        "limits": {
            "maxRows": MAX_ROWS,
            "maxSourceRefs": 6,
            "maxHistory": 6,
            "maxCommunicationEvents": MAX_COMM_EVENTS,
            "maxWarnings": MAX_WARNINGS,
            "maxText": 96,
            "freshnessMs": 120000,
            "atomicity": "BEST_EFFORT_NO_CROSS_FILE_TRANSACTION"
        },
        "warnings": [safe_warning]
    })
}

fn format_iso_epoch_fallback(now_ms: u64) -> String {
    let secs = (now_ms / 1000) as i64;
    let millis = now_ms % 1000;
    let days = secs.div_euclid(86_400);
    let secs_of_day = secs.rem_euclid(86_400);
    let hour = secs_of_day / 3600;
    let minute = (secs_of_day % 3600) / 60;
    let second = secs_of_day % 60;
    let (year, month, day) = civil_from_days(days);
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        year, month, day, hour, minute, second, millis
    )
}

fn civil_from_days(days_since_epoch: i64) -> (i64, u32, u32) {
    let z = days_since_epoch + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let year = if m <= 2 { y + 1 } else { y };
    (year, m, d)
}

fn is_path_like(text: &str) -> bool {
    text.starts_with('/')
        || text.starts_with('\\')
        || text.contains('\\')
        || text.contains("..")
        || (text.len() >= 3
            && text.as_bytes()[0].is_ascii_alphabetic()
            && text.as_bytes()[1] == b':'
            && (text.as_bytes()[2] == b'/' || text.as_bytes()[2] == b'\\'))
}

fn is_sensitive(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.contains("authorization")
        || lower.contains("bearer")
        || lower.contains("password")
        || lower.contains("secret")
        || lower.contains("token=")
        || lower.contains("api_key")
        || lower.contains("api-key")
        || text.contains('\n')
        || text.contains('\r')
        || text.contains('\t')
}

fn sanitize_code(input: &str, max_len: usize) -> Option<String> {
    let trimmed = input.trim();
    if trimmed.is_empty() || trimmed.len() > 512 || is_sensitive(trimmed) {
        return None;
    }
    let slice: String = trimmed.chars().take(max_len).collect();
    if slice
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | ':' | '|' | '/' | '-'))
    {
        Some(slice)
    } else {
        None
    }
}

fn sanitize_comm_id(input: &Value, max_len: usize) -> Value {
    let Some(s) = input.as_str() else {
        return Value::Null;
    };
    let trimmed = s.trim();
    if trimmed.is_empty() || trimmed.len() > 512 || is_path_like(trimmed) || is_sensitive(trimmed) {
        return Value::Null;
    }
    let slice: String = trimmed.chars().take(max_len).collect();
    if slice
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | ':' | '-'))
    {
        Value::String(slice)
    } else {
        Value::Null
    }
}

fn sanitize_comm_source(input: &Value, max_len: usize) -> Value {
    let Some(s) = input.as_str() else {
        return Value::Null;
    };
    if is_path_like(s) {
        return Value::Null;
    }
    sanitize_code(s, max_len)
        .map(Value::String)
        .unwrap_or(Value::Null)
}

fn sanitize_optional_code(input: &Value, max_len: usize) -> Value {
    let Some(s) = input.as_str() else {
        return Value::Null;
    };
    sanitize_code(s, max_len)
        .map(Value::String)
        .unwrap_or(Value::Null)
}

fn sanitize_optional_text(input: &Value, max_len: usize) -> Value {
    let Some(s) = input.as_str() else {
        return Value::Null;
    };
    let trimmed = s.trim();
    if trimmed.is_empty() || trimmed.len() > 512 || is_sensitive(trimmed) {
        return Value::Null;
    }
    Value::String(trimmed.chars().take(max_len).collect())
}

fn sanitize_enum(input: &Value, allowed: &[&str], fallback: &str) -> Value {
    if let Some(s) = input.as_str() {
        if allowed.contains(&s) {
            return Value::String(s.to_string());
        }
    }
    Value::String(fallback.to_string())
}

fn sanitize_count(input: &Value) -> u64 {
    input.as_u64().unwrap_or(0)
}

fn sanitize_comm_event(raw: &Value) -> Option<Value> {
    let obj = raw.as_object()?;
    let task_token = sanitize_optional_code(obj.get("task_token").unwrap_or(&Value::Null), 110);
    let task_id = sanitize_optional_code(obj.get("task_id").unwrap_or(&Value::Null), 64);
    if task_token.is_null() && task_id.is_null() {
        return None;
    }

    let raw_ref = sanitize_comm_id(obj.get("reference").unwrap_or(&Value::Null), 120);
    let id_stable = obj.get("id_stable").and_then(Value::as_bool).unwrap_or(false) && !raw_ref.is_null();
    let reference = if id_stable { raw_ref } else { Value::Null };
    let reference_hint = sanitize_comm_id(obj.get("reference_hint").unwrap_or(&Value::Null), 120);

    let recv_val = obj.get("recipient_received").and_then(Value::as_bool);
    let recv_exp = obj
        .get("recipient_received_explicit")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let recipient_received = match recv_val {
        Some(true) => Value::Bool(true),
        Some(false) if recv_exp => Value::Bool(false),
        _ => Value::Null,
    };

    let proc_val = obj.get("recipient_processed").and_then(Value::as_bool);
    let proc_exp = obj
        .get("recipient_processed_explicit")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let recipient_processed = match proc_val {
        Some(true) => Value::Bool(true),
        Some(false) if proc_exp => Value::Bool(false),
        _ => Value::Null,
    };

    Some(json!({
        "at": sanitize_optional_text(obj.get("at").unwrap_or(&Value::Null), 64),
        "freshness": sanitize_enum(obj.get("freshness").unwrap_or(&Value::Null), &["FRESH", "STALE", "UNKNOWN"], "UNKNOWN"),
        "task_id": task_id,
        "task_token": task_token,
        "run_id": sanitize_optional_code(obj.get("run_id").unwrap_or(&Value::Null), 64),
        "source": sanitize_comm_source(obj.get("source").unwrap_or(&Value::Null), 48),
        "event_type": sanitize_optional_code(obj.get("event_type").unwrap_or(&Value::Null), 64),
        "reference": reference,
        "reference_hint": reference_hint,
        "id_stable": id_stable,
        "conversation_id": sanitize_comm_id(obj.get("conversation_id").unwrap_or(&Value::Null), 120),
        "generation_id": sanitize_comm_id(obj.get("generation_id").unwrap_or(&Value::Null), 120),
        "receiver_stage": sanitize_optional_code(obj.get("receiver_stage").unwrap_or(&Value::Null), 48),
        "executor": sanitize_optional_code(obj.get("executor").unwrap_or(&Value::Null), 48),
        "target_thread_id": sanitize_comm_id(obj.get("target_thread_id").unwrap_or(&Value::Null), 120),
        "target_thread_source": sanitize_comm_source(obj.get("target_thread_source").unwrap_or(&Value::Null), 48),
        "send_state": sanitize_optional_code(obj.get("send_state").unwrap_or(&Value::Null), 48),
        "delivery_state": sanitize_optional_code(obj.get("delivery_state").unwrap_or(&Value::Null), 48),
        "recipient_received": recipient_received,
        "recipient_received_explicit": recv_val == Some(false) && recv_exp,
        "recipient_processed": recipient_processed,
        "recipient_processed_explicit": proc_val == Some(false) && proc_exp,
    }))
}

fn sanitize_observed_activity(raw: &Value) -> Value {
    let Some(obj) = raw.as_object() else {
        return Value::Null;
    };
    let source = sanitize_comm_source(obj.get("source").unwrap_or(&Value::Null), 48);
    let at = sanitize_optional_text(obj.get("at").unwrap_or(&Value::Null), 64);
    let evidence = sanitize_optional_code(obj.get("evidence").unwrap_or(&Value::Null), 48);
    let activity_kind = obj
        .get("activity_kind")
        .and_then(Value::as_str)
        .filter(|s| OBSERVED_ACTIVITY_KINDS.contains(s))
        .map(|s| Value::String(s.to_string()))
        .unwrap_or(Value::Null);

    if source.is_null() || at.is_null() || evidence.is_null() || activity_kind.is_null() {
        return Value::Null;
    }

    json!({
        "source": source,
        "at": at,
        "evidence": evidence,
        "activity_kind": activity_kind,
    })
}

fn sanitize_row(raw: &Value) -> Option<Value> {
    let obj = raw.as_object()?;
    let key = sanitize_optional_code(obj.get("key").unwrap_or(&Value::Null), 140);
    if key.is_null() {
        return None;
    }

    let comm_events: Vec<Value> = obj
        .get("communication_events")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .take(MAX_COMM_EVENTS)
                .filter_map(sanitize_comm_event)
                .collect()
        })
        .unwrap_or_default();

    let observed_activity =
        sanitize_observed_activity(obj.get("observed_activity").unwrap_or(&Value::Null));
    let has_current_activity = observed_activity
        .get("activity_kind")
        .and_then(Value::as_str)
        == Some("CURRENT_EXECUTION");
    let execution_evidence = if has_current_activity {
        sanitize_enum(
            obj.get("execution_evidence").unwrap_or(&Value::Null),
            EXECUTION_EVIDENCE_ALLOWED,
            "UNKNOWN",
        )
    } else {
        sanitize_enum(
            obj.get("execution_evidence").unwrap_or(&Value::Null),
            EXECUTION_EVIDENCE_NON_VERIFIED,
            "UNKNOWN",
        )
    };

    Some(json!({
        "key": key,
        "project": sanitize_optional_text(obj.get("project").unwrap_or(&Value::Null), 48),
        "task_id": sanitize_optional_code(obj.get("task_id").unwrap_or(&Value::Null), 64),
        "task_token": sanitize_optional_code(obj.get("task_token").unwrap_or(&Value::Null), 110),
        "run_id": sanitize_optional_code(obj.get("run_id").unwrap_or(&Value::Null), 64),
        "phase": sanitize_optional_code(obj.get("phase").unwrap_or(&Value::Null), 48),
        "status": sanitize_optional_code(obj.get("status").unwrap_or(&Value::Null), 48),
        "queue_bucket": sanitize_optional_code(obj.get("queue_bucket").unwrap_or(&Value::Null), 32),
        "source": sanitize_comm_source(obj.get("source").unwrap_or(&Value::Null), 48),
        "source_at": sanitize_optional_text(obj.get("source_at").unwrap_or(&Value::Null), 64),
        "freshness": sanitize_enum(obj.get("freshness").unwrap_or(&Value::Null), &["FRESH", "STALE", "UNKNOWN"], "UNKNOWN"),
        "evidence_kind": sanitize_optional_code(obj.get("evidence_kind").unwrap_or(&Value::Null), 32),
        "next_run": { "state": "UNKNOWN", "at": Value::Null, "source": Value::Null },
        "blocker": Value::Null,
        "execution_evidence": execution_evidence,
        "observed_activity": observed_activity,
        "worker": {
            "worker_id": Value::Null,
            "registered_target": false,
            "lease_state": Value::Null,
            "invocation_recorded": Value::Null,
            "role": "IDENTITY_ONLY_NOT_EXECUTION_PROOF"
        },
        "build_refusal": Value::Null,
        "history": [],
        "source_refs": [],
        "communication_events": comm_events,
    }))
}

pub fn sanitize_bridge_json(raw: &Value) -> Value {
    let Some(obj) = raw.as_object() else {
        return offline_snapshot("BRIDGE_INVALID_JSON");
    };

    let runtime = obj.get("runtime").and_then(Value::as_object);
    let root_label = runtime
        .and_then(|r| r.get("root_label"))
        .map(|v| sanitize_comm_source(v, 48))
        .unwrap_or(Value::Null);
    let commit = runtime
        .and_then(|r| r.get("commit"))
        .and_then(Value::as_str)
        .filter(|s| s.len() == 40 && s.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()))
        .map(|s| Value::String(s.to_string()))
        .unwrap_or(Value::Null);
    let data_root_source = runtime
        .and_then(|r| r.get("data_root_source"))
        .map(|v| sanitize_optional_code(v, 32))
        .unwrap_or(Value::Null);

    let counts = obj.get("counts").and_then(Value::as_object);
    let raw_rows = obj.get("rows").and_then(Value::as_array);
    let raw_row_len = raw_rows.map(|r| r.len()).unwrap_or(0);
    let rows: Vec<Value> = raw_rows
        .map(|arr| arr.iter().take(MAX_ROWS).filter_map(sanitize_row).collect())
        .unwrap_or_default();

    let mut source_projections = Map::new();
    if let Some(sp) = obj.get("source_projections").and_then(Value::as_object) {
        for (k, v) in sp.iter().take(16) {
            if let (Some(sk), Some(sv)) = (sanitize_code(k, 32), v.as_str().and_then(|s| sanitize_code(s, 32))) {
                source_projections.insert(sk, Value::String(sv));
            }
        }
    }

    let warnings: Vec<Value> = obj
        .get("warnings")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .take(MAX_WARNINGS)
                .filter_map(|v| v.as_str().and_then(|s| sanitize_code(s, 64)))
                .map(Value::String)
                .collect()
        })
        .unwrap_or_default();

    let connectivity = sanitize_enum(
        obj.get("connectivity").unwrap_or(&Value::Null),
        &["ONLINE", "OFFLINE"],
        "OFFLINE",
    );
    let freshness = if connectivity == "ONLINE" {
        sanitize_enum(
            obj.get("freshness").unwrap_or(&Value::Null),
            &["FRESH", "STALE", "UNKNOWN"],
            "UNKNOWN",
        )
    } else {
        Value::String("UNKNOWN".to_string())
    };
    let has_verified_row = rows.iter().any(|r| {
        r.get("execution_evidence").and_then(Value::as_str) == Some("VERIFIED_ACTIVITY")
    });
    let execution_evidence = if connectivity == "ONLINE" {
        sanitize_enum(
            obj.get("execution_evidence").unwrap_or(&Value::Null),
            if has_verified_row {
                EXECUTION_EVIDENCE_ALLOWED
            } else {
                EXECUTION_EVIDENCE_NON_VERIFIED
            },
            "UNKNOWN",
        )
    } else {
        Value::String("UNKNOWN".to_string())
    };

    let truncated = counts
        .and_then(|c| c.get("truncated"))
        .and_then(Value::as_bool)
        .unwrap_or(false)
        || raw_row_len > MAX_ROWS;

    json!({
        "schema_version": obj
            .get("schema_version")
            .and_then(Value::as_str)
            .and_then(|s| sanitize_code(s, 48))
            .unwrap_or_else(|| SCHEMA_VERSION.to_string()),
        "snapshot_id": obj
            .get("snapshot_id")
            .and_then(Value::as_str)
            .and_then(|s| sanitize_code(s, 64))
            .unwrap_or_else(|| format!("snap-{}", current_unix_ms())),
        "consistency": "BEST_EFFORT",
        "source_version": sanitize_optional_code(obj.get("source_version").unwrap_or(&Value::Null), 64),
        "observed_at": obj
            .get("observed_at")
            .and_then(Value::as_str)
            .and_then(|s| sanitize_optional_text(&Value::String(s.to_string()), 64).as_str().map(|v| v.to_string()))
            .unwrap_or_else(|| format_iso_epoch_fallback(current_unix_ms())),
        "runtime": {
            "root_label": root_label,
            "commit": commit,
            "data_root_source": data_root_source,
        },
        "connectivity": connectivity,
        "pause_state": sanitize_enum(
            obj.get("pause_state").unwrap_or(&Value::Null),
            &["EXPLICIT_PAUSED", "NOT_PAUSED", "UNKNOWN"],
            "UNKNOWN",
        ),
        "freshness": freshness,
        "execution_evidence": execution_evidence,
        "counts": {
            "queue": counts.and_then(|c| c.get("queue")).map(sanitize_count).unwrap_or(0),
            "events": counts.and_then(|c| c.get("events")).map(sanitize_count).unwrap_or(0),
            "runSummaries": counts.and_then(|c| c.get("runSummaries")).map(sanitize_count).unwrap_or(0),
            "taskLogs": counts.and_then(|c| c.get("taskLogs")).map(sanitize_count).unwrap_or(0),
            "slots": counts.and_then(|c| c.get("slots")).map(sanitize_count).unwrap_or(0),
            "rows": rows.len(),
            "truncated": truncated,
        },
        "source_projections": Value::Object(source_projections),
        "rows": rows,
        "limits": {
            "maxRows": MAX_ROWS,
            "maxSourceRefs": 6,
            "maxHistory": 6,
            "maxCommunicationEvents": MAX_COMM_EVENTS,
            "maxWarnings": MAX_WARNINGS,
            "maxText": 96,
            "freshnessMs": 120000,
            "atomicity": "BEST_EFFORT_NO_CROSS_FILE_TRANSACTION",
        },
        "warnings": warnings,
    })
}

fn read_env_config() -> Result<BridgeEnvConfig, &'static str> {
    let runtime_root = std::env::var(ENV_RUNTIME_ROOT)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or("RUNTIME_ROOT_NOT_CONFIGURED")?;
    let data_root = std::env::var(ENV_DATA_ROOT)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or("DATA_ROOT_NOT_CONFIGURED")?;
    let runtime_commit = std::env::var(ENV_RUNTIME_COMMIT)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    Ok(BridgeEnvConfig {
        runtime_root,
        data_root,
        runtime_commit,
    })
}

fn resolve_bridge_script(app: &AppHandle) -> Option<PathBuf> {
    if let Ok(resource_dir) = app.path().resource_dir() {
        let bundled = resource_dir.join(BRIDGE_SCRIPT_REL);
        if bundled.is_file() {
            return Some(bundled);
        }
        let up_bundled = resource_dir.join("_up_").join(BRIDGE_SCRIPT_REL);
        if up_bundled.is_file() {
            return Some(up_bundled);
        }
    }

    #[cfg(debug_assertions)]
    {
        let dev_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join(BRIDGE_SCRIPT_REL);
        if dev_path.is_file() {
            return Some(dev_path);
        }
    }

    None
}

fn run_bridge_script(script_path: &Path, config: &BridgeEnvConfig) -> Value {
    if !script_path.is_file() {
        return offline_snapshot("BRIDGE_SCRIPT_MISSING");
    }

    let mut cmd = Command::new("node");
    cmd.arg(script_path)
        .env(ENV_RUNTIME_ROOT, &config.runtime_root)
        .env(ENV_DATA_ROOT, &config.data_root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    if let Some(ref commit) = config.runtime_commit {
        cmd.env(ENV_RUNTIME_COMMIT, commit);
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return offline_snapshot("NODE_UNAVAILABLE");
        }
        Err(_) => {
            return offline_snapshot("BRIDGE_SPAWN_FAILED");
        }
    };

    let mut stdout_buf = Vec::new();
    let too_large = if let Some(stdout) = child.stdout.take() {
        let mut limited = stdout.take((MAX_BRIDGE_STDOUT_BYTES + 1) as u64);
        if limited.read_to_end(&mut stdout_buf).is_err() {
            let _ = child.kill();
            let _ = child.wait();
            return offline_snapshot("BRIDGE_READ_FAILED");
        }
        stdout_buf.len() > MAX_BRIDGE_STDOUT_BYTES
    } else {
        false
    };

    if too_large {
        let _ = child.kill();
        let _ = child.wait();
        return offline_snapshot("BRIDGE_OUTPUT_TOO_LARGE");
    }

    let status = match child.wait() {
        Ok(s) => s,
        Err(_) => return offline_snapshot("BRIDGE_WAIT_FAILED"),
    };

    if !status.success() {
        return offline_snapshot("BRIDGE_EXIT_ERROR");
    }

    let Ok(parsed) = serde_json::from_slice::<Value>(&stdout_buf) else {
        return offline_snapshot("BRIDGE_INVALID_JSON");
    };

    sanitize_bridge_json(&parsed)
}

#[tauri::command]
pub async fn read_communication_snapshot(app: AppHandle) -> Result<Value, String> {
    let config = match read_env_config() {
        Ok(cfg) => cfg,
        Err(code) => return Ok(offline_snapshot(code)),
    };

    let Some(script_path) = resolve_bridge_script(&app) else {
        return Ok(offline_snapshot("BRIDGE_SCRIPT_MISSING"));
    };

    let result = tauri::async_runtime::spawn_blocking(move || run_bridge_script(&script_path, &config))
        .await
        .unwrap_or_else(|_| offline_snapshot("BRIDGE_JOIN_ERROR"));

    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_bridge_json_strips_prompt_body_paths_and_bounds_rows() {
        let mut rows = Vec::new();
        for i in 0..(MAX_ROWS + 3) {
            let mut events = Vec::new();
            for j in 0..(MAX_COMM_EVENTS + 2) {
                events.push(json!({
                    "at": "2027-01-02T02:20:00.000Z",
                    "freshness": "FRESH",
                    "task_token": format!("TOK_{}", i),
                    "task_id": format!("TASK-{}", i),
                    "source": if j == 0 { "C:\\secret\\log" } else { "dispatcher" },
                    "reference": format!("evt-{}-{}", i, j),
                    "id_stable": true,
                    "send_state": "SENT",
                    "recipient_received": false,
                    "recipient_processed": false,
                    "prompt": "TOP_SECRET_PROMPT",
                    "message": "TOP_SECRET_BODY"
                }));
            }
            rows.push(json!({
                "key": format!("B:TOK_{}|TASK-{}", i, i),
                "task_token": format!("TOK_{}", i),
                "task_id": format!("TASK-{}", i),
                "communication_events": events
            }));
        }

        let input = json!({
            "schema_version": SCHEMA_VERSION,
            "connectivity": "ONLINE",
            "freshness": "FRESH",
            "runtime": {
                "root_label": "C:\\Users\\secret",
                "commit": "NOT_A_COMMIT",
                "data_root_source": "CONTROLLER_LOOP_ROOT"
            },
            "rows": rows,
            "warnings": ["SAFE_WARN", "Bearer secret-token"]
        });

        let out = sanitize_bridge_json(&input);
        assert_eq!(out["connectivity"], "ONLINE");
        assert_eq!(out["rows"].as_array().unwrap().len(), MAX_ROWS);
        assert_eq!(out["counts"]["truncated"], true);
        assert_eq!(
            out["rows"][0]["communication_events"].as_array().unwrap().len(),
            MAX_COMM_EVENTS
        );
        assert!(out["runtime"]["root_label"].is_null());
        assert!(out["runtime"]["commit"].is_null());
        assert!(out["rows"][0]["communication_events"][0]["source"].is_null());
        assert!(out["rows"][0]["communication_events"][0]["recipient_received"].is_null());
        assert_eq!(out["warnings"], json!(["SAFE_WARN"]));

        let serialized = serde_json::to_string(&out).unwrap();
        assert!(!serialized.contains("TOP_SECRET_PROMPT"));
        assert!(!serialized.contains("TOP_SECRET_BODY"));
        assert!(!serialized.contains("secret-token"));
    }

    #[test]
    fn offline_snapshot_and_missing_script_return_safe_offline_state() {
        let missing = run_bridge_script(
            Path::new("nonexistent-read-communication-snapshot.cjs"),
            &BridgeEnvConfig {
                runtime_root: "C:\\secret\\runtime".to_string(),
                data_root: "C:\\secret\\data".to_string(),
                runtime_commit: None,
            },
        );
        assert_eq!(missing["connectivity"], "OFFLINE");
        assert_eq!(missing["warnings"], json!(["BRIDGE_SCRIPT_MISSING"]));
        assert!(!serde_json::to_string(&missing).unwrap().contains("secret"));

        let invalid = sanitize_bridge_json(&json!("not-an-object"));
        assert_eq!(invalid["connectivity"], "OFFLINE");
        assert_eq!(invalid["warnings"], json!(["BRIDGE_INVALID_JSON"]));
    }

    #[test]
    fn sanitize_bridge_json_preserves_bounded_current_execution_evidence() {
        let input = json!({
            "schema_version": SCHEMA_VERSION,
            "connectivity": "ONLINE",
            "freshness": "FRESH",
            "execution_evidence": "VERIFIED_ACTIVITY",
            "rows": [
                {
                    "key": "B:TOK_OK|TASK_OK",
                    "task_token": "TOK_OK",
                    "task_id": "TASK_OK",
                    "freshness": "FRESH",
                    "execution_evidence": "VERIFIED_ACTIVITY",
                    "observed_activity": {
                        "source": "minute-trace",
                        "at": "2027-01-02T02:29:55.000Z",
                        "evidence": "TRACE_ACTIVITY_OBSERVED",
                        "activity_kind": "CURRENT_EXECUTION",
                        "prompt": "MUST_NOT_LEAK",
                        "extra_field": "DROP_ME"
                    },
                    "communication_events": []
                },
                {
                    "key": "B:TOK_PATH|TASK_PATH",
                    "task_token": "TOK_PATH",
                    "task_id": "TASK_PATH",
                    "freshness": "FRESH",
                    "execution_evidence": "VERIFIED_ACTIVITY",
                    "observed_activity": {
                        "source": "C:\\secret\\trace",
                        "at": "2027-01-02T02:29:55.000Z",
                        "evidence": "TRACE_ACTIVITY_OBSERVED",
                        "activity_kind": "CURRENT_EXECUTION"
                    },
                    "communication_events": []
                },
                {
                    "key": "B:TOK_TERM|TASK_TERM",
                    "task_token": "TOK_TERM",
                    "task_id": "TASK_TERM",
                    "freshness": "FRESH",
                    "execution_evidence": "VERIFIED_ACTIVITY",
                    "observed_activity": {
                        "source": "minute-trace",
                        "at": "2027-01-02T02:29:55.000Z",
                        "evidence": "TRACE_ACTIVITY_OBSERVED",
                        "activity_kind": "TERMINAL_HISTORY",
                        "message": "SECRET_BODY"
                    },
                    "communication_events": []
                }
            ]
        });

        let out = sanitize_bridge_json(&input);
        assert_eq!(out["execution_evidence"], "VERIFIED_ACTIVITY");
        assert_eq!(out["rows"][0]["execution_evidence"], "VERIFIED_ACTIVITY");
        assert_eq!(
            out["rows"][0]["observed_activity"],
            json!({
                "source": "minute-trace",
                "at": "2027-01-02T02:29:55.000Z",
                "evidence": "TRACE_ACTIVITY_OBSERVED",
                "activity_kind": "CURRENT_EXECUTION"
            })
        );
        assert_eq!(out["rows"][1]["execution_evidence"], "UNKNOWN");
        assert!(out["rows"][1]["observed_activity"].is_null());
        assert_eq!(out["rows"][2]["execution_evidence"], "UNKNOWN");
        assert_eq!(
            out["rows"][2]["observed_activity"],
            json!({
                "source": "minute-trace",
                "at": "2027-01-02T02:29:55.000Z",
                "evidence": "TRACE_ACTIVITY_OBSERVED",
                "activity_kind": "TERMINAL_HISTORY"
            })
        );

        let serialized = serde_json::to_string(&out).unwrap();
        assert!(!serialized.contains("MUST_NOT_LEAK"));
        assert!(!serialized.contains("DROP_ME"));
        assert!(!serialized.contains("SECRET_BODY"));
        assert!(!serialized.contains("secret\\trace"));

        let bare_global = sanitize_bridge_json(&json!({
            "schema_version": SCHEMA_VERSION,
            "connectivity": "ONLINE",
            "freshness": "FRESH",
            "execution_evidence": "VERIFIED_ACTIVITY",
            "rows": []
        }));
        assert_eq!(bare_global["execution_evidence"], "UNKNOWN");
    }
}
