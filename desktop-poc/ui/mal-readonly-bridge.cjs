'use strict';

/**
 * Strictly read-only MAL live bridge for Litorbit Desktop POC.
 *
 * Wraps the repository's fixed read-only entry points in
 * `integrations/mal-readonly.cjs` (`readMalSnapshot` and
 * `reconcileMalSnapshots`) and projects rows into a bounded view matching
 * `src/mal-live.ts` semantics.
 *
 * - Zero subprocesses, zero network calls, zero filesystem writes.
 * - Does NOT read or depend on `mal-projection.json`.
 * - Requires explicit expectedVersion and explicit runtimeRoot/dataRoot (or
 *   explicitly supplied synthetic projections).
 * - Never conflates lease, inbox, delivery, registration, or historical build
 *   refusals with verified worker execution.
 */

const fs = require('node:fs');
const path = require('node:path');
const {
  SCHEMA_VERSION,
  FRESHNESS_MS,
  LIMITS,
  PINNED_RUNTIME,
  VERIFIED_SUCCESSOR_RUNTIME,
  SUPPORTED_RUNTIMES,
  readMalSnapshot,
  reconcileMalSnapshots,
} = require('../../integrations/mal-readonly.cjs');

const BRIDGE_VERSION = 'litorbit.poc.mal_bridge.v2';
const UNKNOWN = 'UNKNOWN';

const KNOWN_SOURCE_GAPS = Object.freeze([
  Object.freeze({
    id: '#38',
    summary: 'Running/activity source gap retained as non-proven without live execution trace',
  }),
  Object.freeze({
    id: '#365',
    summary: 'Blocker/wait source gap retained honestly when upstream signal is incomplete',
  }),
]);

const EXECUTION_EVIDENCE = new Set([
  'GENERATING',
  'TRACE_ACTIVITY_OBSERVED',
  'TRACE_GROWTH_OBSERVED',
  'ACTIVE_ACTIVITY_OBSERVED',
  'AGENT_ACTIVE',
  'WORKER_EXECUTING',
]);
const EXECUTION_SOURCES = /^(?:event|minute-trace|run-summary|runner-phase-active|activity-sample)$/;
const NON_EXECUTION_EVIDENCE =
  /RECIPIENT_|ACCEPTED_LOCAL_NOT_SENT|BUILD_SUBMITTED|DISPATCH_RECORD|TASK_DISPATCHED|LIVE_EVIDENCE|REGISTERED|worker-pool\/config|leases|dispatcher|event-log|RUNNER_PHASE_TERMINAL|PLAN_READY|PLAN_RESPONSE_OBSERVED|BUILD_COMPLETE|BUILD_RESPONSE_OBSERVED/i;
const SENSITIVE_PATTERN = /(?:authorization|bearer|password|secret|token=|api[_-]?key|[\r\n\t\0])/i;
const SAFE_CODE_PATTERN = /^[A-Za-z0-9_.:|/-]{1,140}$/;

function cleanText(value, max = LIMITS.maxText) {
  if (typeof value !== 'string' || !value) return null;
  if (SENSITIVE_PATTERN.test(value)) return null;
  const trimmed = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!trimmed || trimmed.length > 512 || SENSITIVE_PATTERN.test(trimmed)) return null;
  return trimmed.slice(0, max);
}

function cleanCode(value, max = 64) {
  const text = cleanText(value, max);
  return text && SAFE_CODE_PATTERN.test(text) ? text : null;
}

function cleanTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return new Date(Math.trunc(value)).toISOString();
  }
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function enumerated(value, allowed, fallback) {
  return typeof value === 'string' && allowed.includes(value) ? value : fallback;
}

function countOf(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

function isCurrentExecutionActivity(activity, nowMs) {
  if (!activity || typeof activity !== 'object') return false;
  const evidence = cleanCode(activity.evidence, 64);
  const source = cleanCode(activity.source, 48);
  const at = cleanTimestamp(activity.at);
  if (!evidence || !EXECUTION_EVIDENCE.has(evidence)) return false;
  if (!source || !EXECUTION_SOURCES.test(source)) return false;
  if (NON_EXECUTION_EVIDENCE.test(source) || NON_EXECUTION_EVIDENCE.test(evidence)) return false;
  const activityKind = activity.activity_kind ?? activity.activityKind;
  if (activityKind !== undefined && activityKind !== 'CURRENT_EXECUTION') return false;
  const ms = at ? Date.parse(at) : NaN;
  return Number.isFinite(ms) && ms <= nowMs && nowMs - ms <= FRESHNESS_MS;
}

function sanitizeRef(ref) {
  if (!ref || typeof ref !== 'object') return null;
  const source = cleanCode(ref.source, 48) || UNKNOWN;
  const kind = cleanCode(ref.kind, 48) || UNKNOWN;
  const rawRef = ref.ref ?? null;
  const idStable =
    (ref.id_stable === true || ref.idStable === true) &&
    typeof rawRef === 'string' &&
    /^[A-Za-z0-9_.:-]{8,120}$/.test(rawRef);
  return {
    source,
    at: cleanTimestamp(ref.at),
    kind,
    ref: idStable ? rawRef : null,
    idStable,
  };
}

function sanitizeHistory(items) {
  if (!Array.isArray(items)) return [];
  const out = [];
  for (const item of items.slice(0, LIMITS.maxHistory)) {
    if (!item || typeof item !== 'object') continue;
    const kind = cleanCode(item.kind, 48);
    if (!kind) continue;
    out.push({
      kind,
      observedAt: cleanTimestamp(item.observed_at ?? item.observedAt),
      code: cleanCode(item.code ?? item.reason, 48),
      source: cleanCode(item.source, 48),
      eventId: cleanCode(item.event_id ?? item.eventId, 120),
    });
  }
  return out;
}

function projectRow(rawRow, nowMs) {
  if (!rawRow || typeof rawRow !== 'object') return null;
  const key = cleanCode(rawRow.key, 140);
  if (!key) return null;

  const activityRaw = rawRow.observed_activity ?? rawRow.observedActivity ?? null;
  const verifiedExecution = isCurrentExecutionActivity(activityRaw, nowMs);
  const freshness = enumerated(rawRow.freshness, ['FRESH', 'STALE', UNKNOWN], UNKNOWN);
  const executionEvidence = verifiedExecution
    ? 'VERIFIED_ACTIVITY'
    : freshness === 'STALE'
      ? 'NO_RECENT_EVIDENCE'
      : UNKNOWN;

  const blockerRaw = rawRow.blocker && typeof rawRow.blocker === 'object' ? rawRow.blocker : null;
  const blocker = blockerRaw
    ? {
        code: cleanCode(blockerRaw.code, 48) || UNKNOWN,
        since: cleanTimestamp(blockerRaw.since),
        waitDurationMs:
          typeof blockerRaw.wait_duration_ms === 'number' &&
          Number.isFinite(blockerRaw.wait_duration_ms) &&
          blockerRaw.wait_duration_ms >= 0
            ? Math.floor(blockerRaw.wait_duration_ms)
            : typeof blockerRaw.waitDurationMs === 'number' &&
                Number.isFinite(blockerRaw.waitDurationMs) &&
                blockerRaw.waitDurationMs >= 0
              ? Math.floor(blockerRaw.waitDurationMs)
              : null,
        explicitHumanAction: cleanCode(
          blockerRaw.explicit_human_action ?? blockerRaw.explicitHumanAction,
          48
        ),
        needsUser: (blockerRaw.needs_user ?? blockerRaw.needsUser) === true ? true : null,
      }
    : null;

  const nextRunRaw = rawRow.next_run ?? rawRow.nextRun ?? {};
  const nextAt = cleanTimestamp(nextRunRaw.at);
  const nextRun =
    nextRunRaw.state === 'EVIDENCED' && nextAt
      ? { state: 'EVIDENCED', at: nextAt, source: cleanCode(nextRunRaw.source, 48) }
      : { state: UNKNOWN, at: null, source: null };

  const workerRaw = rawRow.worker && typeof rawRow.worker === 'object' ? rawRow.worker : {};
  const worker = {
    workerId: cleanCode(workerRaw.worker_id ?? workerRaw.workerId, 64),
    registeredTarget: (workerRaw.registered_target ?? workerRaw.registeredTarget) === true,
    leaseState: cleanCode(workerRaw.lease_state ?? workerRaw.leaseState, 32),
    invocationRecorded:
      (workerRaw.invocation_recorded ?? workerRaw.invocationRecorded) === true ? true : null,
    role: 'IDENTITY_ONLY_NOT_EXECUTION_PROOF',
  };

  const history = sanitizeHistory(rawRow.history);
  const refusalRaw = rawRow.build_refusal ?? rawRow.buildRefusal ?? null;
  let buildRefusal = null;
  if (refusalRaw && typeof refusalRaw === 'object') {
    const observedAt = cleanTimestamp(refusalRaw.observed_at ?? refusalRaw.observedAt);
    const refusalMs = observedAt ? Date.parse(observedAt) : NaN;
    const actAt = verifiedExecution ? cleanTimestamp(activityRaw.at) : null;
    const actMs = actAt ? Date.parse(actAt) : NaN;
    const laterTerminal = history.some(
      (h) =>
        h.kind === 'TERMINAL_EVIDENCE' &&
        h.observedAt &&
        Number.isFinite(refusalMs) &&
        Date.parse(h.observedAt) > refusalMs
    );
    const superseded =
      refusalRaw.status === 'HISTORICAL_SUPERSEDED' ||
      (verifiedExecution && Number.isFinite(actMs) && Number.isFinite(refusalMs) && actMs > refusalMs) ||
      laterTerminal;

    buildRefusal = {
      status: superseded ? 'HISTORICAL_SUPERSEDED' : 'HISTORICAL',
      reason: cleanCode(refusalRaw.reason, 48),
      observedAt,
      noRetry: (refusalRaw.no_retry ?? refusalRaw.noRetry) === true,
      delivery: cleanCode(refusalRaw.delivery, 48) || UNKNOWN,
    };
  }

  const rawRefs = Array.isArray(rawRow.source_refs ?? rawRow.sourceRefs)
    ? (rawRow.source_refs ?? rawRow.sourceRefs)
    : [];
  const sourceRefs = rawRefs
    .slice(0, LIMITS.maxSourceRefs)
    .map(sanitizeRef)
    .filter(Boolean);

  return {
    key,
    project: cleanText(rawRow.project, 48),
    taskId: cleanCode(rawRow.task_id ?? rawRow.taskId, 64),
    taskToken: cleanCode(rawRow.task_token ?? rawRow.taskToken, 110),
    runId: cleanCode(rawRow.run_id ?? rawRow.runId, 64),
    phase: cleanCode(rawRow.phase, 48),
    status: cleanCode(rawRow.status, 48),
    queueBucket: cleanCode(rawRow.queue_bucket ?? rawRow.queueBucket, 32),
    source: cleanCode(rawRow.source, 48),
    sourceAt: cleanTimestamp(rawRow.source_at ?? rawRow.sourceAt),
    freshness,
    nextRun,
    blocker,
    executionEvidence,
    observedActivity: verifiedExecution
      ? {
          source: cleanCode(activityRaw.source, 48) || UNKNOWN,
          at: cleanTimestamp(activityRaw.at),
          evidence: cleanCode(activityRaw.evidence, 64),
          activityKind: 'CURRENT_EXECUTION',
        }
      : null,
    worker,
    buildRefusal,
    history,
    sourceRefs,
  };
}

function emptyLiveView(expectedVersion, reason, nowMs, extra = {}) {
  const observedAt = new Date(nowMs).toISOString();
  const safeReason = cleanCode(reason, 64) || UNKNOWN;
  return {
    readonly: true,
    bridgeVersion: BRIDGE_VERSION,
    schemaVersion: SCHEMA_VERSION,
    expectedVersion: typeof expectedVersion === 'string' ? expectedVersion : null,
    snapshotId: 'snap-empty-' + Math.trunc(nowMs).toString(36),
    consistency: 'BEST_EFFORT',
    atomicity: 'BEST_EFFORT',
    atomicityDetail: LIMITS.atomicity,
    sourceVersion: null,
    observedAt,
    sourceTimestamp: null,
    runtime: {
      rootLabel: null,
      commit: null,
      dataRootSource: null,
    },
    sourceMode: 'OFFLINE',
    connectivity: 'OFFLINE',
    pauseState: UNKNOWN,
    freshness: UNKNOWN,
    executionEvidence: UNKNOWN,
    staleRetained: false,
    reconciliation: {
      fullReread: true,
      reconnect: false,
      versionState: 'VERSION_UNAVAILABLE',
      dedupe: 'DEDUP_UNAVAILABLE',
    },
    counts: {
      queue: 0,
      events: 0,
      runSummaries: 0,
      taskLogs: 0,
      slots: 0,
      rows: 0,
      truncated: false,
    },
    sourceProjections: {},
    rows: [],
    lease: {
      state: UNKNOWN,
      holder: null,
      sourceTimestamp: null,
      freshness: UNKNOWN,
      proofOfExecution: false,
    },
    inbox: {
      state: UNKNOWN,
      count: null,
      queueBucket: null,
      sourceTimestamp: null,
      freshness: UNKNOWN,
      proofOfExecution: false,
    },
    decision: {
      state: UNKNOWN,
      phase: null,
      blockerCode: null,
      needsUser: null,
      sourceTimestamp: null,
      freshness: UNKNOWN,
      proofOfExecution: false,
    },
    execution: {
      state: UNKNOWN,
      evidence: null,
      source: null,
      sourceTimestamp: null,
      freshness: UNKNOWN,
    },
    gaps: KNOWN_SOURCE_GAPS.map((g) => ({ ...g })),
    warnings: [safeReason],
    ...extra,
  };
}

function toRawSnapshotShape(previous) {
  if (!previous || typeof previous !== 'object') return null;
  if (typeof previous.schema_version === 'string' && Array.isArray(previous.rows)) {
    return previous;
  }
  if (!Array.isArray(previous.rows)) return null;

  return {
    schema_version: previous.schemaVersion || SCHEMA_VERSION,
    snapshot_id: previous.snapshotId || 'snap-prev',
    consistency: 'BEST_EFFORT',
    source_version: previous.sourceVersion ?? null,
    observed_at: previous.observedAt || new Date().toISOString(),
    runtime: {
      root_label: previous.runtime?.rootLabel ?? null,
      commit: previous.runtime?.commit ?? null,
      data_root_source: previous.runtime?.dataRootSource ?? null,
    },
    connectivity: previous.connectivity || 'OFFLINE',
    pause_state: previous.pauseState || UNKNOWN,
    freshness: previous.freshness || UNKNOWN,
    execution_evidence: previous.executionEvidence || UNKNOWN,
    counts: previous.counts || {
      queue: 0,
      events: 0,
      runSummaries: 0,
      taskLogs: 0,
      slots: 0,
      rows: previous.rows.length,
      truncated: false,
    },
    source_projections: previous.sourceProjections || {},
    rows: previous.rows.map((r) => ({
      key: r.key,
      project: r.project,
      task_id: r.taskId,
      task_token: r.taskToken,
      run_id: r.runId,
      phase: r.phase,
      status: r.status,
      queue_bucket: r.queueBucket,
      source: r.source,
      source_at: r.sourceAt,
      freshness: r.freshness,
      next_run: r.nextRun || { state: UNKNOWN, at: null, source: null },
      blocker: r.blocker
        ? {
            code: r.blocker.code,
            since: r.blocker.since,
            wait_duration_ms: r.blocker.waitDurationMs,
            explicit_human_action: r.blocker.explicitHumanAction,
            needs_user: r.blocker.needsUser,
          }
        : null,
      execution_evidence: r.executionEvidence,
      observed_activity: r.observedActivity
        ? {
            source: r.observedActivity.source,
            at: r.observedActivity.at,
            evidence: r.observedActivity.evidence,
            activity_kind: r.observedActivity.activityKind || 'CURRENT_EXECUTION',
          }
        : null,
      worker: r.worker
        ? {
            worker_id: r.worker.workerId,
            registered_target: r.worker.registeredTarget,
            lease_state: r.worker.leaseState,
            invocation_recorded: r.worker.invocationRecorded,
            role: 'IDENTITY_ONLY_NOT_EXECUTION_PROOF',
          }
        : {
            worker_id: null,
            registered_target: false,
            lease_state: null,
            invocation_recorded: null,
            role: 'IDENTITY_ONLY_NOT_EXECUTION_PROOF',
          },
      build_refusal: r.buildRefusal
        ? {
            status: r.buildRefusal.status,
            reason: r.buildRefusal.reason,
            observed_at: r.buildRefusal.observedAt,
            no_retry: r.buildRefusal.noRetry,
            delivery: r.buildRefusal.delivery,
          }
        : null,
      history: Array.isArray(r.history)
        ? r.history.map((h) => ({
            kind: h.kind,
            observed_at: h.observedAt,
            code: h.code,
            source: h.source,
            event_id: h.eventId,
          }))
        : [],
      source_refs: Array.isArray(r.sourceRefs)
        ? r.sourceRefs.map((ref) => ({
            source: ref.source,
            at: ref.at,
            kind: ref.kind,
            ref: ref.ref,
            id_stable: ref.idStable,
          }))
        : [],
    })),
    limits: { ...LIMITS },
    warnings: Array.isArray(previous.warnings) ? previous.warnings : [],
  };
}

function projectLiveSnapshotToView(snapshot, reconciliation, options = {}) {
  const nowMs = Number.isFinite(options.now) ? options.now : Date.now();
  const expectedVersion = options.expectedVersion || SCHEMA_VERSION;
  if (!snapshot || typeof snapshot !== 'object') {
    return emptyLiveView(expectedVersion, 'NO_SNAPSHOT_AVAILABLE', nowMs);
  }

  const staleRetained = snapshot.stale_retained === true;
  const connectivity = enumerated(snapshot.connectivity, ['ONLINE', 'OFFLINE'], 'OFFLINE');
  const rows = (Array.isArray(snapshot.rows) ? snapshot.rows : [])
    .slice(0, LIMITS.maxRows)
    .map((row) => projectRow(row, nowMs))
    .filter(Boolean);

  // When retained stale or offline after disconnect, rows remain viewable as STALE
  // and executionEvidence is never promoted to VERIFIED_ACTIVITY.
  const normalizedRows =
    staleRetained || connectivity !== 'ONLINE'
      ? rows.map((row) => ({
          ...row,
          freshness: 'STALE',
          executionEvidence: UNKNOWN,
          observedActivity: null,
        }))
      : rows;

  const freshness =
    connectivity !== 'ONLINE'
      ? normalizedRows.length > 0
        ? 'STALE'
        : UNKNOWN
      : normalizedRows.some((r) => r.freshness === 'FRESH')
        ? 'FRESH'
        : normalizedRows.some((r) => r.freshness === 'STALE')
          ? 'STALE'
          : UNKNOWN;

  const executionEvidence =
    connectivity !== 'ONLINE'
      ? UNKNOWN
      : normalizedRows.some((r) => r.executionEvidence === 'VERIFIED_ACTIVITY')
        ? 'VERIFIED_ACTIVITY'
        : freshness === 'STALE'
          ? 'NO_RECENT_EVIDENCE'
          : UNKNOWN;

  const primary =
    normalizedRows.find((r) => r.executionEvidence === 'VERIFIED_ACTIVITY') ||
    normalizedRows.find((r) => r.freshness === 'FRESH') ||
    normalizedRows[0] ||
    null;

  const pauseState =
    connectivity === 'ONLINE'
      ? enumerated(snapshot.pause_state, ['EXPLICIT_PAUSED', 'NOT_PAUSED', UNKNOWN], UNKNOWN)
      : UNKNOWN;

  const countsRaw = snapshot.counts && typeof snapshot.counts === 'object' ? snapshot.counts : {};
  const queueCount = countOf(countsRaw.queue);
  const sourceProjections = {};
  if (snapshot.source_projections && typeof snapshot.source_projections === 'object') {
    for (const [k, v] of Object.entries(snapshot.source_projections)) {
      const sk = cleanCode(k, 32);
      const sv = cleanCode(v, 32);
      if (sk && sv) sourceProjections[sk] = sv;
    }
  }

  const runtimeRaw = snapshot.runtime && typeof snapshot.runtime === 'object' ? snapshot.runtime : {};
  const runtime = {
    rootLabel: cleanCode(runtimeRaw.root_label, 48),
    commit:
      typeof runtimeRaw.commit === 'string' && /^[0-9a-f]{40}$/.test(runtimeRaw.commit)
        ? runtimeRaw.commit
        : null,
    dataRootSource: cleanCode(runtimeRaw.data_root_source, 32),
  };

  const sourceMode =
    connectivity !== 'ONLINE'
      ? 'OFFLINE'
      : options.synthetic === true || runtime.dataRootSource === 'SYNTHETIC_INJECTED'
        ? 'SYNTHETIC'
        : 'REAL_READONLY';

  const warningList = [];
  const pushWarning = (w) => {
    const code = cleanCode(w, 64);
    if (code && !warningList.includes(code) && warningList.length < LIMITS.maxWarnings) {
      warningList.push(code);
    }
  };
  for (const w of Array.isArray(options.extraWarnings) ? options.extraWarnings : []) pushWarning(w);
  for (const w of Array.isArray(reconciliation?.warnings) ? reconciliation.warnings : []) pushWarning(w);
  for (const w of Array.isArray(snapshot.warnings) ? snapshot.warnings : []) pushWarning(w);

  const sourceTimestamp =
    primary?.sourceAt || cleanTimestamp(snapshot.observed_at) || new Date(nowMs).toISOString();

  return {
    readonly: true,
    bridgeVersion: BRIDGE_VERSION,
    schemaVersion: cleanCode(snapshot.schema_version, 48) || SCHEMA_VERSION,
    expectedVersion,
    snapshotId: cleanCode(snapshot.snapshot_id, 64) || 'snap-' + Math.trunc(nowMs).toString(36),
    consistency: 'BEST_EFFORT',
    atomicity: 'BEST_EFFORT',
    atomicityDetail: LIMITS.atomicity,
    sourceVersion: cleanCode(snapshot.source_version, 64),
    observedAt: cleanTimestamp(snapshot.observed_at) || new Date(nowMs).toISOString(),
    sourceTimestamp,
    runtime,
    sourceMode,
    connectivity,
    pauseState,
    freshness,
    executionEvidence,
    staleRetained,
    reconciliation: {
      fullReread: true,
      reconnect: reconciliation?.reconnect === true,
      versionState: cleanCode(reconciliation?.version_state, 48) || 'VERSION_UNAVAILABLE',
      dedupe: cleanCode(reconciliation?.dedupe, 32) || 'DEDUP_UNAVAILABLE',
    },
    counts: {
      queue: queueCount,
      events: countOf(countsRaw.events),
      runSummaries: countOf(countsRaw.runSummaries),
      taskLogs: countOf(countsRaw.taskLogs),
      slots: countOf(countsRaw.slots),
      rows: normalizedRows.length,
      truncated: countsRaw.truncated === true || normalizedRows.length >= LIMITS.maxRows,
    },
    sourceProjections,
    rows: normalizedRows,
    lease: {
      state: primary?.worker?.leaseState || UNKNOWN,
      holder: primary?.worker?.workerId || null,
      sourceTimestamp: primary?.sourceAt || null,
      freshness: primary?.freshness || freshness,
      proofOfExecution: false,
    },
    inbox: {
      state: queueCount === 0 ? 'EMPTY' : queueCount > 0 ? 'PENDING' : UNKNOWN,
      count: Number.isFinite(countsRaw.queue) ? queueCount : null,
      queueBucket: primary?.queueBucket || null,
      sourceTimestamp: primary?.sourceAt || null,
      freshness: primary?.freshness || freshness,
      proofOfExecution: false,
    },
    decision: {
      state: primary?.blocker?.code || pauseState,
      phase: primary?.phase || null,
      blockerCode: primary?.blocker?.code || null,
      needsUser: primary?.blocker?.needsUser ?? null,
      sourceTimestamp: primary?.sourceAt || null,
      freshness: primary?.freshness || freshness,
      proofOfExecution: false,
    },
    execution: {
      state: primary?.executionEvidence || executionEvidence,
      evidence: primary?.observedActivity?.evidence || null,
      source: primary?.observedActivity?.source || null,
      sourceTimestamp: primary?.observedActivity?.at || primary?.sourceAt || null,
      freshness: primary?.freshness || freshness,
    },
    gaps: KNOWN_SOURCE_GAPS.map((g) => ({ ...g })),
    warnings: warningList,
  };
}

function validateConfigPath(value, missingCode, invalidCode) {
  if (typeof value !== 'string' || !value.trim()) {
    return { error: missingCode };
  }
  if (/[\u0000-\u001f\u007f]/.test(value) || SENSITIVE_PATTERN.test(value)) {
    return { error: invalidCode };
  }
  return { value: value.trim() };
}

function readLiveMalSnapshot(options = {}) {
  const nowMs = Number.isFinite(options.now) ? options.now : Date.now();
  const expectedVersion = options.expectedVersion;
  if (typeof expectedVersion !== 'string' || !expectedVersion.trim()) {
    return emptyLiveView(null, 'EXPECTED_VERSION_REQUIRED', nowMs);
  }
  if (expectedVersion !== SCHEMA_VERSION) {
    return emptyLiveView(expectedVersion, 'VERSION_MISMATCH', nowMs);
  }

  const prevRaw = toRawSnapshotShape(options.previousSnapshot);

  if (options.synthetic === true) {
    let rawSnapshot;
    if (options.snapshot && typeof options.snapshot === 'object') {
      rawSnapshot = options.snapshot;
    } else if (options.projections && typeof options.projections === 'object') {
      rawSnapshot = readMalSnapshot({
        synthetic: true,
        now: nowMs,
        environment: Object.create(null),
        projections: options.projections,
        runtimeRootLabel: options.runtimeRootLabel,
        runtimeCommit: options.runtimeCommit,
        dataRoot: options.dataRoot,
      });
    } else {
      rawSnapshot = readMalSnapshot({
        synthetic: true,
        now: nowMs,
        environment: Object.create(null),
        projections: null,
      });
    }
    const reconciled = reconcileMalSnapshots(prevRaw, rawSnapshot, { now: nowMs });
    return projectLiveSnapshotToView(reconciled.snapshot, reconciled, {
      now: nowMs,
      expectedVersion,
      synthetic: true,
      extraWarnings: rawSnapshot?.connectivity !== 'ONLINE' ? rawSnapshot?.warnings : [],
    });
  }

  const environment =
    options.environment && typeof options.environment === 'object'
      ? options.environment
      : Object.create(null);

  const runtimeRootInput = options.runtimeRoot ?? environment.LITORBIT_MAL_RUNTIME_ROOT ?? null;
  const dataRootInput = options.dataRoot ?? environment.CONTROLLER_LOOP_ROOT ?? null;
  const runtimeCommitInput =
    options.runtimeCommit ?? environment.LITORBIT_MAL_RUNTIME_COMMIT ?? null;

  const runtimeCheck = validateConfigPath(
    runtimeRootInput,
    'RUNTIME_ROOT_NOT_CONFIGURED',
    'RUNTIME_ROOT_INVALID'
  );
  if (runtimeCheck.error) {
    const offline = { connectivity: 'OFFLINE', warnings: [runtimeCheck.error] };
    const reconciled = reconcileMalSnapshots(prevRaw, offline, { now: nowMs });
    return projectLiveSnapshotToView(reconciled.snapshot, reconciled, {
      now: nowMs,
      expectedVersion,
      extraWarnings: [runtimeCheck.error],
    });
  }

  const dataCheck = validateConfigPath(
    dataRootInput,
    'DATA_ROOT_NOT_CONFIGURED',
    'DATA_ROOT_INVALID'
  );
  if (dataCheck.error) {
    const offline = { connectivity: 'OFFLINE', warnings: [dataCheck.error] };
    const reconciled = reconcileMalSnapshots(prevRaw, offline, { now: nowMs });
    return projectLiveSnapshotToView(reconciled.snapshot, reconciled, {
      now: nowMs,
      expectedVersion,
      extraWarnings: [dataCheck.error],
    });
  }

  const commit =
    typeof runtimeCommitInput === 'string' && runtimeCommitInput.trim()
      ? runtimeCommitInput.trim()
      : null;

  if (
    commit &&
    !SUPPORTED_RUNTIMES.includes(commit) &&
    options.allowSuccessorRuntime !== true
  ) {
    const offline = { connectivity: 'OFFLINE', warnings: ['RUNTIME_COMMIT_UNSUPPORTED'] };
    const reconciled = reconcileMalSnapshots(prevRaw, offline, { now: nowMs });
    return projectLiveSnapshotToView(reconciled.snapshot, reconciled, {
      now: nowMs,
      expectedVersion,
      extraWarnings: ['RUNTIME_COMMIT_UNSUPPORTED'],
    });
  }

  if (typeof options.loadModule !== 'function') {
    try {
      const resolvedRuntime = path.resolve(runtimeCheck.value);
      if (!fs.existsSync(resolvedRuntime) || !fs.statSync(resolvedRuntime).isDirectory()) {
        const offline = { connectivity: 'OFFLINE', warnings: ['RUNTIME_ROOT_UNAVAILABLE'] };
        const reconciled = reconcileMalSnapshots(prevRaw, offline, { now: nowMs });
        return projectLiveSnapshotToView(reconciled.snapshot, reconciled, {
          now: nowMs,
          expectedVersion,
          extraWarnings: ['RUNTIME_ROOT_UNAVAILABLE'],
        });
      }
    } catch {
      const offline = { connectivity: 'OFFLINE', warnings: ['RUNTIME_ROOT_UNAVAILABLE'] };
      const reconciled = reconcileMalSnapshots(prevRaw, offline, { now: nowMs });
      return projectLiveSnapshotToView(reconciled.snapshot, reconciled, {
        now: nowMs,
        expectedVersion,
        extraWarnings: ['RUNTIME_ROOT_UNAVAILABLE'],
      });
    }
  }

  const rawSnapshot = readMalSnapshot({
    runtimeRoot: runtimeCheck.value,
    dataRoot: dataCheck.value,
    runtimeCommit: commit,
    now: nowMs,
    environment: Object.create(null),
    loadModule: options.loadModule,
    allowSuccessorRuntime: options.allowSuccessorRuntime,
  });

  const reconciled = reconcileMalSnapshots(prevRaw, rawSnapshot, { now: nowMs });
  return projectLiveSnapshotToView(reconciled.snapshot, reconciled, {
    now: nowMs,
    expectedVersion,
    extraWarnings: rawSnapshot?.connectivity !== 'ONLINE' ? rawSnapshot?.warnings : [],
  });
}

module.exports = {
  SCHEMA_VERSION,
  BRIDGE_VERSION,
  FRESHNESS_MS,
  LIMITS,
  PINNED_RUNTIME,
  VERIFIED_SUCCESSOR_RUNTIME,
  SUPPORTED_RUNTIMES,
  KNOWN_SOURCE_GAPS,
  readLiveMalSnapshot,
  reconcileMalSnapshots,
  projectLiveSnapshotToView,
  toRawSnapshotShape,
};
