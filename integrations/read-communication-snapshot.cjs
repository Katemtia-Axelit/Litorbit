'use strict';

/**
 * Fixed read-only bridge script invoked by the Tauri host (or isolated tests)
 * to read a bounded, sanitized communication snapshot via integrations/mal-readonly.cjs.
 *
 * Security boundaries:
 * - Reads runtime configuration ONLY from explicit process environment variables:
 *   LITORBIT_MAL_RUNTIME_ROOT, CONTROLLER_LOOP_ROOT, LITORBIT_MAL_RUNTIME_COMMIT.
 * - Never accepts paths, commands, or options from CLI arguments or stdin.
 * - Never emits raw stderr, filesystem paths, env values, prompts, or message bodies.
 * - Always writes a single bounded JSON snapshot object to stdout.
 */

const {
  SCHEMA_VERSION,
  LIMITS,
  readMalSnapshot,
} = require('./mal-readonly.cjs');

const MAX_ROWS = Math.min(25, LIMITS.maxRows || 25);
const MAX_COMM_EVENTS = Math.min(12, LIMITS.maxCommunicationEvents || 12);
const MAX_WARNINGS = Math.min(8, LIMITS.maxWarnings || 8);
const MAX_TEXT = 96;
const EXECUTION_EVIDENCE_VALUES = ['VERIFIED_ACTIVITY', 'NO_RECENT_EVIDENCE', 'UNKNOWN'];
const EXECUTION_EVIDENCE_NON_VERIFIED = ['NO_RECENT_EVIDENCE', 'UNKNOWN'];
const OBSERVED_ACTIVITY_KINDS = ['CURRENT_EXECUTION', 'TERMINAL_HISTORY'];
const SAFE_CODE_RE = /^[A-Za-z0-9_.:|/-]{1,140}$/;
const SAFE_COMM_ID_RE = /^[A-Za-z0-9_.:-]{1,120}$/;
const SAFE_COMMIT_RE = /^[0-9a-f]{40}$/;
const PATH_LIKE_RE = /(?:^[/\\]|^[A-Za-z]:[/\\]|\\|\.\.)/;
const SENSITIVE_RE = /(?:authorization|bearer|password|secret|token=|api[_-]?key|[\r\n\t])/i;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cleanText(value, max = MAX_TEXT) {
  if (typeof value !== 'string' || !value) return null;
  const trimmed = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!trimmed || trimmed.length > 512 || SENSITIVE_RE.test(trimmed)) return null;
  return trimmed.slice(0, max);
}

function cleanCode(value, max = 64) {
  const text = cleanText(value, max);
  return text && SAFE_CODE_RE.test(text) ? text : null;
}

function cleanCommId(value, max = 120) {
  const text = cleanText(value, max);
  if (!text || PATH_LIKE_RE.test(text) || !SAFE_COMM_ID_RE.test(text)) return null;
  return text;
}

function cleanCommSource(value, max = 48) {
  const text = cleanCode(value, max);
  if (!text || PATH_LIKE_RE.test(text)) return null;
  return text;
}

function cleanTimestamp(value) {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function pickEnum(value, allowed, fallback) {
  return typeof value === 'string' && allowed.includes(value) ? value : fallback;
}

function safeCount(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : 0;
}

function makeOfflineSnapshot(warningCode, now = Date.now()) {
  const safeWarning = cleanCode(warningCode, 64) || 'READONLY_SETUP_FAILED';
  const observedAt = new Date(now).toISOString();
  return {
    schema_version: SCHEMA_VERSION,
    snapshot_id: 'snap-offline-' + Math.trunc(now).toString(36),
    consistency: 'BEST_EFFORT',
    source_version: null,
    observed_at: observedAt,
    runtime: {
      root_label: null,
      commit: null,
      data_root_source: null,
    },
    connectivity: 'OFFLINE',
    pause_state: 'UNKNOWN',
    freshness: 'UNKNOWN',
    execution_evidence: 'UNKNOWN',
    counts: {
      queue: 0,
      events: 0,
      runSummaries: 0,
      taskLogs: 0,
      slots: 0,
      rows: 0,
      truncated: false,
    },
    source_projections: {},
    rows: [],
    limits: {
      maxRows: MAX_ROWS,
      maxSourceRefs: 6,
      maxHistory: 6,
      maxCommunicationEvents: MAX_COMM_EVENTS,
      maxWarnings: MAX_WARNINGS,
      maxText: MAX_TEXT,
      freshnessMs: LIMITS.freshnessMs,
      atomicity: LIMITS.atomicity,
    },
    warnings: [safeWarning],
  };
}

function sanitizeCommunicationEvent(raw) {
  if (!isPlainObject(raw)) return null;
  const taskToken = cleanCode(raw.task_token, 110);
  const taskId = cleanCode(raw.task_id, 64);
  if (!taskToken && !taskId) return null;

  const idStable = raw.id_stable === true && Boolean(cleanCommId(raw.reference, 120));
  const reference = idStable ? cleanCommId(raw.reference, 120) : null;
  const referenceHint = cleanCommId(raw.reference_hint ?? raw.reference, 120);

  const recipientReceivedExplicit = raw.recipient_received === false
    && raw.recipient_received_explicit === true;
  const recipientProcessedExplicit = raw.recipient_processed === false
    && raw.recipient_processed_explicit === true;
  const recipientReceived = raw.recipient_received === true
    ? true
    : recipientReceivedExplicit ? false : null;
  const recipientProcessed = raw.recipient_processed === true
    ? true
    : recipientProcessedExplicit ? false : null;

  return {
    at: cleanTimestamp(raw.at),
    freshness: pickEnum(raw.freshness, ['FRESH', 'STALE', 'UNKNOWN'], 'UNKNOWN'),
    task_id: taskId,
    task_token: taskToken,
    run_id: cleanCode(raw.run_id, 64),
    source: cleanCommSource(raw.source, 48),
    event_type: cleanCode(raw.event_type, 64),
    reference,
    reference_hint: referenceHint,
    id_stable: idStable,
    conversation_id: cleanCommId(raw.conversation_id, 120),
    generation_id: cleanCommId(raw.generation_id, 120),
    receiver_stage: cleanCode(raw.receiver_stage, 48),
    executor: cleanCode(raw.executor, 48),
    target_thread_id: cleanCommId(raw.target_thread_id, 120),
    target_thread_source: cleanCommSource(raw.target_thread_source, 48),
    send_state: cleanCode(raw.send_state, 48),
    delivery_state: cleanCode(raw.delivery_state, 48),
    recipient_received: recipientReceived,
    recipient_received_explicit: recipientReceivedExplicit,
    recipient_processed: recipientProcessed,
    recipient_processed_explicit: recipientProcessedExplicit,
  };
}

function sanitizeObservedActivity(raw) {
  if (!isPlainObject(raw)) return null;
  const source = cleanCommSource(raw.source, 48);
  const at = cleanTimestamp(raw.at);
  const evidence = cleanCode(raw.evidence, 48);
  const activityKind = pickEnum(raw.activity_kind, OBSERVED_ACTIVITY_KINDS, null);
  if (!source || !at || !evidence || !activityKind) return null;
  return {
    source,
    at,
    evidence,
    activity_kind: activityKind,
  };
}

function sanitizeRow(raw) {
  if (!isPlainObject(raw)) return null;
  const key = cleanCode(raw.key, 140);
  if (!key) return null;

  const commEvents = (Array.isArray(raw.communication_events) ? raw.communication_events : [])
    .slice(0, MAX_COMM_EVENTS)
    .map(sanitizeCommunicationEvent)
    .filter(Boolean);

  const observedActivity = sanitizeObservedActivity(raw.observed_activity);
  const executionEvidence = observedActivity && observedActivity.activity_kind === 'CURRENT_EXECUTION'
    ? pickEnum(raw.execution_evidence, EXECUTION_EVIDENCE_VALUES, 'UNKNOWN')
    : pickEnum(raw.execution_evidence, EXECUTION_EVIDENCE_NON_VERIFIED, 'UNKNOWN');

  return {
    key,
    project: cleanText(raw.project, 48),
    task_id: cleanCode(raw.task_id, 64),
    task_token: cleanCode(raw.task_token, 110),
    run_id: cleanCode(raw.run_id, 64),
    phase: cleanCode(raw.phase, 48),
    status: cleanCode(raw.status, 48),
    queue_bucket: cleanCode(raw.queue_bucket, 32),
    source: cleanCommSource(raw.source, 48),
    source_at: cleanTimestamp(raw.source_at),
    freshness: pickEnum(raw.freshness, ['FRESH', 'STALE', 'UNKNOWN'], 'UNKNOWN'),
    evidence_kind: cleanCode(raw.evidence_kind, 32),
    next_run: { state: 'UNKNOWN', at: null, source: null },
    blocker: null,
    execution_evidence: executionEvidence,
    observed_activity: observedActivity,
    worker: {
      worker_id: null,
      registered_target: false,
      lease_state: null,
      invocation_recorded: null,
      role: 'IDENTITY_ONLY_NOT_EXECUTION_PROOF',
    },
    build_refusal: null,
    history: [],
    source_refs: [],
    communication_events: commEvents,
  };
}

function sanitizeSnapshotForBridge(snapshot, now = Date.now()) {
  if (!isPlainObject(snapshot)) {
    return makeOfflineSnapshot('INVALID_SNAPSHOT', now);
  }

  const runtime = isPlainObject(snapshot.runtime) ? snapshot.runtime : {};
  const counts = isPlainObject(snapshot.counts) ? snapshot.counts : {};
  const rawRows = Array.isArray(snapshot.rows) ? snapshot.rows : [];
  const rows = rawRows.slice(0, MAX_ROWS).map(sanitizeRow).filter(Boolean);

  const sourceProjections = {};
  if (isPlainObject(snapshot.source_projections)) {
    for (const [key, value] of Object.entries(snapshot.source_projections)) {
      const safeKey = cleanCode(key, 32);
      const safeValue = cleanCode(value, 32);
      if (safeKey && safeValue) sourceProjections[safeKey] = safeValue;
    }
  }

  const warnings = (Array.isArray(snapshot.warnings) ? snapshot.warnings : [])
    .slice(0, MAX_WARNINGS)
    .map((w) => cleanCode(w, 64))
    .filter(Boolean);

  const connectivity = pickEnum(snapshot.connectivity, ['ONLINE', 'OFFLINE'], 'OFFLINE');
  const freshness = connectivity === 'ONLINE'
    ? pickEnum(snapshot.freshness, ['FRESH', 'STALE', 'UNKNOWN'], 'UNKNOWN')
    : 'UNKNOWN';
  const hasVerifiedRow = rows.some((r) => r.execution_evidence === 'VERIFIED_ACTIVITY');
  const executionEvidence = connectivity === 'ONLINE'
    ? pickEnum(
      snapshot.execution_evidence,
      hasVerifiedRow ? EXECUTION_EVIDENCE_VALUES : EXECUTION_EVIDENCE_NON_VERIFIED,
      'UNKNOWN',
    )
    : 'UNKNOWN';

  return {
    schema_version: cleanCode(snapshot.schema_version, 48) || SCHEMA_VERSION,
    snapshot_id: cleanCode(snapshot.snapshot_id, 64) || ('snap-' + Math.trunc(now).toString(36)),
    consistency: 'BEST_EFFORT',
    source_version: typeof snapshot.source_version === 'string'
      ? cleanCode(snapshot.source_version, 64)
      : null,
    observed_at: cleanTimestamp(snapshot.observed_at) || new Date(now).toISOString(),
    runtime: {
      root_label: cleanCommSource(runtime.root_label, 48),
      commit: typeof runtime.commit === 'string' && SAFE_COMMIT_RE.test(runtime.commit)
        ? runtime.commit
        : null,
      data_root_source: cleanCode(runtime.data_root_source, 32),
    },
    connectivity,
    pause_state: pickEnum(snapshot.pause_state, ['EXPLICIT_PAUSED', 'NOT_PAUSED', 'UNKNOWN'], 'UNKNOWN'),
    freshness,
    execution_evidence: executionEvidence,
    counts: {
      queue: safeCount(counts.queue),
      events: safeCount(counts.events),
      runSummaries: safeCount(counts.runSummaries),
      taskLogs: safeCount(counts.taskLogs),
      slots: safeCount(counts.slots),
      rows: rows.length,
      truncated: counts.truncated === true || rawRows.length > MAX_ROWS,
    },
    source_projections: sourceProjections,
    rows,
    limits: {
      maxRows: MAX_ROWS,
      maxSourceRefs: 6,
      maxHistory: 6,
      maxCommunicationEvents: MAX_COMM_EVENTS,
      maxWarnings: MAX_WARNINGS,
      maxText: MAX_TEXT,
      freshnessMs: LIMITS.freshnessMs,
      atomicity: LIMITS.atomicity,
    },
    warnings,
  };
}

function readCommunicationSnapshot(options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const environment = options.environment || process.env;

  if (options.synthetic === true) {
    try {
      const raw = readMalSnapshot({
        synthetic: true,
        projections: options.projections,
        runtimeRootLabel: options.runtimeRootLabel,
        runtimeCommit: options.runtimeCommit,
        dataRoot: options.dataRoot,
        now,
      });
      return sanitizeSnapshotForBridge(raw, now);
    } catch {
      return makeOfflineSnapshot('SYNTHETIC_READ_FAILED', now);
    }
  }

  const runtimeRoot = typeof environment.LITORBIT_MAL_RUNTIME_ROOT === 'string'
    ? environment.LITORBIT_MAL_RUNTIME_ROOT.trim()
    : '';
  const dataRoot = typeof environment.CONTROLLER_LOOP_ROOT === 'string'
    ? environment.CONTROLLER_LOOP_ROOT.trim()
    : '';
  const runtimeCommit = typeof environment.LITORBIT_MAL_RUNTIME_COMMIT === 'string'
    ? environment.LITORBIT_MAL_RUNTIME_COMMIT.trim()
    : '';

  if (!runtimeRoot) {
    return makeOfflineSnapshot('RUNTIME_ROOT_NOT_CONFIGURED', now);
  }
  if (!dataRoot) {
    return makeOfflineSnapshot('DATA_ROOT_NOT_CONFIGURED', now);
  }

  try {
    const raw = readMalSnapshot({
      runtimeRoot,
      dataRoot,
      runtimeCommit: runtimeCommit || null,
      environment: Object.freeze({
        LITORBIT_MAL_RUNTIME_ROOT: runtimeRoot,
        CONTROLLER_LOOP_ROOT: dataRoot,
        ...(runtimeCommit ? { LITORBIT_MAL_RUNTIME_COMMIT: runtimeCommit } : {}),
      }),
      now,
    });
    return sanitizeSnapshotForBridge(raw, now);
  } catch {
    return makeOfflineSnapshot('READONLY_READ_FAILED', now);
  }
}

if (require.main === module) {
  const snapshot = readCommunicationSnapshot();
  process.stdout.write(JSON.stringify(snapshot) + '\n');
}

module.exports = {
  MAX_ROWS,
  MAX_COMM_EVENTS,
  MAX_WARNINGS,
  makeOfflineSnapshot,
  sanitizeSnapshotForBridge,
  readCommunicationSnapshot,
};
