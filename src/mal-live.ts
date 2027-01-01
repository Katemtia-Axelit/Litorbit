/**
 * Pure TypeScript view model for the read-only MAL projection produced by
 * integrations/mal-readonly.cjs. No writes, commands, scheduling, approvals,
 * network activity or visual changes belong here.
 */

export const MAL_UNKNOWN = 'UNKNOWN' as const;
export const MAL_SCHEMA_VERSION = 'litorbit.mal.readonly.v1' as const;
export const MAL_FRESHNESS_MS = 120000;

export type MalFreshness = 'FRESH' | 'STALE' | 'UNKNOWN';
export type MalConnectivity = 'ONLINE' | 'OFFLINE';
export type MalExecutionEvidence = 'VERIFIED_ACTIVITY' | 'NO_RECENT_EVIDENCE' | 'UNKNOWN';
export type MalPauseState = 'EXPLICIT_PAUSED' | 'NOT_PAUSED' | 'UNKNOWN';
export type MalConsistency = 'BEST_EFFORT';
export type MalVersionState = 'VERSION_STABLE' | 'VERSION_CHANGED_FULL_REREAD' | 'VERSION_UNAVAILABLE';
export type MalDedupeState = 'STABLE_ID_DEDUPE' | 'DEDUP_UNAVAILABLE';

export interface MalSourceRef {
  source: string;
  at: string | null;
  kind: string;
  ref: string | null;
  id_stable: boolean;
  dedupe_relevant?: boolean;
}

export interface MalNextRun {
  state: 'EVIDENCED' | 'UNKNOWN';
  at: string | null;
  source: string | null;
}

export interface MalBlocker {
  code: string;
  since: string | null;
  wait_duration_ms: number | null;
  explicit_human_action: string | null;
  needs_user: boolean | null;
}

export interface MalObservedActivity {
  source: string;
  at: string | null;
  evidence: string | null;
  activity_kind?: 'CURRENT_EXECUTION' | 'TERMINAL_HISTORY';
}

export interface MalWorkerIdentity {
  worker_id: string | null;
  registered_target: boolean;
  lease_state: string | null;
  invocation_recorded: boolean | null;
  role: 'IDENTITY_ONLY_NOT_EXECUTION_PROOF';
}

export interface MalBuildRefusal {
  status: 'HISTORICAL' | 'HISTORICAL_SUPERSEDED';
  reason: string | null;
  observed_at: string | null;
  no_retry: boolean;
  delivery: string;
}

export interface MalHistoryItem {
  kind: string;
  observed_at?: string | null;
  code?: string | null;
  reason?: string | null;
  source?: string | null;
  event_id?: string | null;
}

export interface MalCommunicationEvent {
  at: string | null;
  freshness: MalFreshness;
  task_id: string | null;
  task_token: string | null;
  run_id: string | null;
  source: string | null;
  event_type: string | null;
  reference: string | null;
  reference_hint?: string | null;
  id_stable: boolean;
  conversation_id: string | null;
  generation_id: string | null;
  receiver_stage: string | null;
  executor: string | null;
  target_thread_id: string | null;
  target_thread_source: string | null;
  send_state: string | null;
  delivery_state: string | null;
  recipient_received: boolean | null;
  recipient_received_explicit?: boolean;
  recipient_processed: boolean | null;
  recipient_processed_explicit?: boolean;
}

export interface MalRow {
  key: string;
  project: string | null;
  task_id: string | null;
  task_token: string | null;
  run_id: string | null;
  phase: string | null;
  status: string | null;
  queue_bucket: string | null;
  source: string | null;
  source_at: string | null;
  freshness: MalFreshness;
  evidence_kind: string | null;
  next_run: MalNextRun;
  blocker: MalBlocker | null;
  execution_evidence: MalExecutionEvidence;
  observed_activity: MalObservedActivity | null;
  worker: MalWorkerIdentity;
  build_refusal: MalBuildRefusal | null;
  history: MalHistoryItem[];
  source_refs: MalSourceRef[];
  communication_events?: MalCommunicationEvent[];
}

export interface MalSnapshotLimits {
  maxRows: number;
  maxSourceRefs: number;
  maxHistory: number;
  maxCommunicationEvents?: number;
  maxWarnings: number;
  maxText: number;
  freshnessMs: number;
  atomicity: string;
}

export interface MalSnapshot {
  schema_version: string;
  snapshot_id: string;
  consistency: MalConsistency;
  source_version: string | null;
  observed_at: string;
  runtime: {
    root_label: string | null;
    commit: string | null;
    data_root_source: string | null;
  };
  connectivity: MalConnectivity;
  pause_state: MalPauseState;
  freshness: MalFreshness;
  execution_evidence: MalExecutionEvidence;
  stale_retained?: boolean;
  counts: {
    queue: number;
    events: number;
    runSummaries: number;
    taskLogs: number;
    slots: number;
    rows: number;
    truncated: boolean;
  };
  source_projections: Record<string, string>;
  rows: MalRow[];
  limits: MalSnapshotLimits;
  warnings: string[];
}

export interface MalReconciliation {
  snapshot: MalSnapshot;
  full_reread: true;
  reconnect: boolean;
  version_state: MalVersionState;
  dedupe: MalDedupeState;
  warnings: string[];
}

export interface MalStatusSummary {
  task_id: string | null;
  task_token: string | null;
  run_id: string | null;
  project: string | null;
  phase: string;
  source: string | null;
  evidence_at: string | null;
  freshness: MalFreshness;
  connectivity: MalConnectivity;
  pause_state: MalPauseState;
  execution_evidence: MalExecutionEvidence;
  next_run: MalNextRun;
  blocker_code: string | null;
  blocker_since: string | null;
  wait_duration_ms: string;
  needs_user: boolean | null;
  explicit_human_action: string | null;
  build_refusal_status: string | null;
  consistency: MalConsistency;
  snapshot_id: string;
}

const SAFE_CODE = /^[A-Za-z0-9_.:|/-]{1,140}$/;
const SAFE_COMM_ID = /^[A-Za-z0-9_.:-]{1,120}$/;
const STABLE_COMM_REF = /^[A-Za-z0-9_.:-]{8,120}$/;
const PATH_LIKE = /(?:^[/\\]|^[A-Za-z]:[/\\]|\\|\.\.)/;
const SENSITIVE = /(?:authorization|bearer|password|secret|token=|api[_-]?key|[\r\n\t])/i;

function clean(value: unknown, max = 96): string | null {
  if (typeof value !== 'string' || !value) return null;
  const trimmed = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!trimmed || trimmed.length > 512 || SENSITIVE.test(trimmed)) return null;
  return trimmed.slice(0, max);
}

function cleanCode(value: unknown, max = 64): string | null {
  const text = clean(value, max);
  return text && SAFE_CODE.test(text) ? text : null;
}

function cleanCommId(value: unknown, max = 120): string | null {
  const text = clean(value, max);
  if (!text || PATH_LIKE.test(text) || !SAFE_COMM_ID.test(text)) return null;
  return text;
}

function cleanCommSource(value: unknown, max = 48): string | null {
  const text = cleanCode(value, max);
  if (!text || PATH_LIKE.test(text)) return null;
  return text;
}

function cleanCommRefHint(value: unknown, max = 120): string | null {
  const text = clean(value, max);
  if (!text || PATH_LIKE.test(text) || !SAFE_COMM_ID.test(text)) return null;
  return text;
}

function freshnessAtMs(at: string | null, now: number): MalFreshness {
  const ms = at ? Date.parse(at) : NaN;
  if (!Number.isFinite(ms) || ms > now) return 'UNKNOWN';
  return now - ms <= MAL_FRESHNESS_MS ? 'FRESH' : 'STALE';
}

function cleanTimestamp(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function enumerated<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? value as T : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sanitizeRef(value: unknown): MalSourceRef | null {
  if (!isRecord(value)) return null;
  const source = cleanCode(value.source, 48) || MAL_UNKNOWN;
  const kind = cleanCode(value.kind, 48) || MAL_UNKNOWN;
  const rawRef = value.ref ?? (typeof value.reference === 'string' ? value.reference : null);
  const idStable = value.id_stable === true && typeof rawRef === 'string' && /^[A-Za-z0-9_.:-]{8,120}$/.test(rawRef);
  return {
    source,
    at: cleanTimestamp(value.at),
    kind,
    ref: idStable ? rawRef : null,
    id_stable: idStable,
    ...(value.dedupe_relevant === false ? { dedupe_relevant: false as const } : {}),
  };
}

function sanitizeHistory(value: unknown): MalHistoryItem[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 6).flatMap((item): MalHistoryItem[] => {
    if (!isRecord(item)) return [];
    const kind = cleanCode(item.kind, 48);
    if (!kind) return [];
    const out: MalHistoryItem = { kind };
    const at = cleanTimestamp(item.observed_at);
    if (at) out.observed_at = at;
    const code = cleanCode(item.code ?? item.reason, 48);
    if (code) out.code = code;
    const source = cleanCode(item.source, 48);
    if (source) out.source = source;
    const id = cleanCode(item.event_id, 120);
    if (id) out.event_id = id;
    return [out];
  });
}

const CURRENT_EXECUTION_EVIDENCE = new Set([
  'GENERATING',
  'TRACE_ACTIVITY_OBSERVED',
  'TRACE_GROWTH_OBSERVED',
  'ACTIVE_ACTIVITY_OBSERVED',
  'AGENT_ACTIVE',
  'WORKER_EXECUTING',
]);
const CURRENT_EXECUTION_SOURCES = /^(?:minute-trace|run-summary|runner-phase-active|activity-sample)$/;
const NON_EXECUTION_EVIDENCE = /RECIPIENT_|ACCEPTED_LOCAL_NOT_SENT|BUILD_SUBMITTED|DISPATCH_RECORD|TASK_DISPATCHED|LIVE_EVIDENCE|REGISTERED|worker-pool\/config|leases|dispatcher|event-log|RUNNER_PHASE_TERMINAL|PLAN_READY|PLAN_RESPONSE_OBSERVED|BUILD_COMPLETE|BUILD_RESPONSE_OBSERVED/i;
const PAUSE_CODE_RE = /^EXPLICIT_PAUSED$/;
const GLOBAL_PAUSE_RESUME_RE = /CONTROL_NOT_PAUSED|CONTROL_RESUMED|CONTROL_UNPAUSED|EXPLICIT_RESUMED|PAUSE_RELEASED|PAUSE_CLEARED|RESUMED_BY_OPERATOR|EXPLICIT_NOT_PAUSED|GLOBAL_NOT_PAUSED/i;

function isCurrentExecutionActivity(activity: unknown, now: number): boolean {
  if (!isRecord(activity)) return false;
  const evidence = cleanCode(activity.evidence, 64);
  const source = cleanCode(activity.source, 48);
  const at = cleanTimestamp(activity.at);
  if (!evidence || !CURRENT_EXECUTION_EVIDENCE.has(evidence)) return false;
  if (NON_EXECUTION_EVIDENCE.test(source || '') || NON_EXECUTION_EVIDENCE.test(evidence)) return false;
  if (activity.activity_kind !== undefined && activity.activity_kind !== 'CURRENT_EXECUTION') return false;
  if (source && !CURRENT_EXECUTION_SOURCES.test(source)) return false;
  const observed = at ? Date.parse(at) : NaN;
  return Number.isFinite(observed) && observed <= now && now - observed <= MAL_FRESHNESS_MS;
}

function sanitizeCommunicationEvent(
  value: unknown,
  rowTaskToken: string | null,
  rowTaskId: string | null,
  rowRunId: string | null,
  now: number,
): MalCommunicationEvent | null {
  if (!isRecord(value)) return null;
  const taskToken = cleanCode(value.task_token, 110);
  const taskId = cleanCode(value.task_id);
  const runId = cleanCode(value.run_id);
  if (!taskToken && !taskId) return null;
  if (rowTaskToken && taskToken && rowTaskToken !== taskToken) return null;
  if (rowTaskId && taskId && rowTaskId !== taskId) return null;
  if (rowRunId && runId && rowRunId !== runId) return null;

  const at = cleanTimestamp(value.at);
  const rawRef = typeof value.reference === 'string' ? value.reference : null;
  const referenceHint = cleanCommRefHint(value.reference_hint ?? rawRef, 120);
  // Regex shape alone never proves stable event identity; require an explicit
  // upstream id_stable === true marker.
  const idStable = value.id_stable === true
    && typeof rawRef === 'string'
    && !PATH_LIKE.test(rawRef)
    && STABLE_COMM_REF.test(rawRef);
  // Upstream can default recipient_received/processed to false when absent.
  // Treat bare false as UNKNOWN (null) unless explicit negative evidence is present.
  const recipientReceivedExplicit = value.recipient_received === false
    && value.recipient_received_explicit === true;
  const recipientProcessedExplicit = value.recipient_processed === false
    && value.recipient_processed_explicit === true;
  const recipientReceived = value.recipient_received === true
    ? true : recipientReceivedExplicit ? false : null;
  const recipientProcessed = value.recipient_processed === true
    ? true : recipientProcessedExplicit ? false : null;

  return {
    at,
    freshness: freshnessAtMs(at, now),
    task_id: taskId,
    task_token: taskToken,
    run_id: runId,
    source: cleanCommSource(value.source, 48),
    event_type: cleanCode(value.event_type, 64),
    reference: idStable ? rawRef : null,
    reference_hint: referenceHint,
    id_stable: idStable,
    conversation_id: cleanCommId(value.conversation_id),
    generation_id: cleanCommId(value.generation_id),
    receiver_stage: cleanCode(value.receiver_stage, 48),
    executor: cleanCode(value.executor, 48),
    target_thread_id: cleanCommId(value.target_thread_id),
    target_thread_source: cleanCommSource(value.target_thread_source, 48),
    send_state: cleanCode(value.send_state, 48),
    delivery_state: cleanCode(value.delivery_state, 48),
    recipient_received: recipientReceived,
    recipient_received_explicit: recipientReceivedExplicit,
    recipient_processed: recipientProcessed,
    recipient_processed_explicit: recipientProcessedExplicit,
  };
}

function sanitizeRow(value: unknown, maxRefs: number, now: number, maxCommEvents = 12): MalRow | null {
  if (!isRecord(value)) return null;
  const key = cleanCode(value.key, 140);
  if (!key) return null;
  const nextRun = isRecord(value.next_run) ? value.next_run : {};
  const nextAt = cleanTimestamp(nextRun.at);
  const nextRunEvidenced = nextRun.state === 'EVIDENCED' && Boolean(nextAt);
  const blocker = isRecord(value.blocker) ? value.blocker : null;
  const activity = isRecord(value.observed_activity) ? value.observed_activity : null;
  const verifiedExecution = isCurrentExecutionActivity(activity, now);
  const worker = isRecord(value.worker) ? value.worker : {};
  const refusal = isRecord(value.build_refusal) ? value.build_refusal : null;
  const rowTaskId = cleanCode(value.task_id);
  const rowTaskToken = cleanCode(value.task_token, 110);
  const rowRunId = cleanCode(value.run_id);

  const sanitizedBlocker: MalBlocker | null = blocker ? {
    code: cleanCode(blocker.code, 48) || MAL_UNKNOWN,
    since: cleanTimestamp(blocker.since),
    wait_duration_ms: typeof blocker.wait_duration_ms === 'number' && Number.isFinite(blocker.wait_duration_ms)
      && blocker.wait_duration_ms >= 0 ? blocker.wait_duration_ms : null,
    explicit_human_action: cleanCode(blocker.explicit_human_action, 48),
    needs_user: blocker.needs_user === true ? true : null,
  } : null;

  const communicationEvents = (Array.isArray(value.communication_events) ? value.communication_events : [])
    .slice(0, maxCommEvents)
    .map((ev) => sanitizeCommunicationEvent(ev, rowTaskToken, rowTaskId, rowRunId, now))
    .filter((ev): ev is MalCommunicationEvent => ev !== null);

  return {
    key,
    project: clean(value.project, 48),
    task_id: rowTaskId,
    task_token: rowTaskToken,
    run_id: rowRunId,
    phase: cleanCode(value.phase, 48),
    status: cleanCode(value.status, 48),
    queue_bucket: cleanCode(value.queue_bucket, 32),
    source: cleanCode(value.source, 48),
    source_at: cleanTimestamp(value.source_at),
    freshness: enumerated(value.freshness, ['FRESH', 'STALE', 'UNKNOWN'] as const, 'UNKNOWN'),
    evidence_kind: cleanCode(value.evidence_kind, 32),
    next_run: nextRunEvidenced
      ? { state: 'EVIDENCED', at: nextAt, source: cleanCode(nextRun.source, 48) }
      : { state: 'UNKNOWN', at: null, source: null },
    blocker: sanitizedBlocker,
    execution_evidence: verifiedExecution
      ? 'VERIFIED_ACTIVITY'
      : enumerated(value.execution_evidence, ['NO_RECENT_EVIDENCE', 'UNKNOWN'] as const, 'UNKNOWN'),
    observed_activity: activity && verifiedExecution ? {
      source: cleanCode(activity.source, 48) || MAL_UNKNOWN,
      at: cleanTimestamp(activity.at),
      evidence: cleanCode(activity.evidence, 48),
      activity_kind: 'CURRENT_EXECUTION',
    } : null,
    worker: {
      worker_id: cleanCode(worker.worker_id, 64),
      registered_target: worker.registered_target === true,
      lease_state: cleanCode(worker.lease_state, 32),
      invocation_recorded: worker.invocation_recorded === true ? true : null,
      role: 'IDENTITY_ONLY_NOT_EXECUTION_PROOF',
    },
    build_refusal: refusal ? {
      status: refusal.status === 'HISTORICAL_SUPERSEDED' ? 'HISTORICAL_SUPERSEDED' : 'HISTORICAL',
      reason: cleanCode(refusal.reason, 48),
      observed_at: cleanTimestamp(refusal.observed_at),
      no_retry: refusal.no_retry === true,
      delivery: cleanCode(refusal.delivery, 48) || MAL_UNKNOWN,
    } : null,
    history: sanitizeHistory(value.history),
    source_refs: (Array.isArray(value.source_refs) ? value.source_refs : [])
      .slice(0, maxRefs)
      .map(sanitizeRef)
      .filter((ref): ref is MalSourceRef => ref !== null),
    communication_events: communicationEvents,
  };
}

export function projectMalSnapshot(input: unknown, now: number = Date.now()): MalSnapshot {
  if (!isRecord(input)) {
    return emptyMalSnapshot('UNKNOWN_SNAPSHOT', now);
  }
  const limits = isRecord(input.limits) ? input.limits : {};
  const maxRows = typeof limits.maxRows === 'number' && limits.maxRows > 0
    ? Math.min(25, Math.floor(limits.maxRows)) : 25;
  const maxRefs = typeof limits.maxSourceRefs === 'number' && limits.maxSourceRefs > 0
    ? Math.min(6, Math.floor(limits.maxSourceRefs)) : 6;
  const maxCommEvents = typeof limits.maxCommunicationEvents === 'number' && limits.maxCommunicationEvents > 0
    ? Math.min(12, Math.floor(limits.maxCommunicationEvents)) : 12;
  const counts = isRecord(input.counts) ? input.counts : {};
  const runtime = isRecord(input.runtime) ? input.runtime : {};
  const warnings = Array.isArray(input.warnings)
    ? input.warnings.slice(0, 8).map((w) => cleanCode(w, 64)).filter((w): w is string => Boolean(w))
    : [];

  const rows = (Array.isArray(input.rows) ? input.rows : [])
    .slice(0, maxRows)
    .map((row) => sanitizeRow(row, maxRefs, now, maxCommEvents))
    .filter((row): row is MalRow => row !== null);
  const connectivity = enumerated(input.connectivity, ['ONLINE', 'OFFLINE'] as const, 'OFFLINE');
  const freshness = rows.some((r) => r.freshness === 'FRESH')
    ? 'FRESH'
    : rows.some((r) => r.freshness === 'STALE') ? 'STALE' : 'UNKNOWN';
  const executionEvidence = rows.some((r) => r.execution_evidence === 'VERIFIED_ACTIVITY')
    ? 'VERIFIED_ACTIVITY'
    : freshness === 'STALE' ? 'NO_RECENT_EVIDENCE' : 'UNKNOWN';

  const sourceProjections: Record<string, string> = {};
  if (isRecord(input.source_projections)) {
    for (const [key, value] of Object.entries(input.source_projections)) {
      const safeKey = cleanCode(key, 32);
      const safeValue = cleanCode(value, 32);
      if (safeKey && safeValue) sourceProjections[safeKey] = safeValue;
    }
  }

  // Global pause state requires explicit GLOBAL-scoped fresh evidence;
  // task-scoped signals and absence of evidence must never yield NOT_PAUSED.
  const pauseSignals: Array<{ code: string; at: number; order: number }> = [];
  const pushPauseSignal = (value: unknown, timestamp: unknown, scope: unknown) => {
    if (cleanCode(scope, 32) !== 'GLOBAL') return;
    const code = cleanCode(value, 48);
    const at = typeof timestamp === 'string' ? Date.parse(timestamp) : NaN;
    if (code && Number.isFinite(at) && at <= now && now - at <= MAL_FRESHNESS_MS)
      pauseSignals.push({ code, at, order: pauseSignals.length });
  };
  if (isRecord(input.pause_evidence) && Array.isArray(input.pause_evidence.signals)) {
    for (const signal of input.pause_evidence.signals) {
      if (isRecord(signal)) pushPauseSignal(signal.code, signal.at, signal.scope);
    }
  }
  pauseSignals.sort((a, b) => b.at - a.at || a.order - b.order);
  let derivedPause: MalPauseState = 'UNKNOWN';
  let observedPauseTime: number | null = null;
  for (const signal of pauseSignals) {
    if (observedPauseTime !== null && signal.at <= observedPauseTime) continue;
    if (PAUSE_CODE_RE.test(signal.code)) derivedPause = 'EXPLICIT_PAUSED';
    else if (GLOBAL_PAUSE_RESUME_RE.test(signal.code)) derivedPause = 'NOT_PAUSED';
    else continue;
    observedPauseTime = signal.at;
  }
  const declaredPause = enumerated(input.pause_state, ['EXPLICIT_PAUSED', 'NOT_PAUSED', 'UNKNOWN'] as const, 'UNKNOWN');
  const pauseStateOut: MalPauseState = connectivity !== 'ONLINE' || declaredPause === 'UNKNOWN'
    ? 'UNKNOWN'
    : derivedPause === 'UNKNOWN' ? 'UNKNOWN' : derivedPause;

  return {
    schema_version: cleanCode(input.schema_version, 48) || MAL_SCHEMA_VERSION,
    snapshot_id: cleanCode(input.snapshot_id, 64) || 'snap-' + Math.trunc(now).toString(36),
    consistency: 'BEST_EFFORT',
    source_version: typeof input.source_version === 'string' ? cleanCode(input.source_version, 64) : null,
    observed_at: cleanTimestamp(input.observed_at) || new Date(now).toISOString(),
    runtime: {
      root_label: cleanCode(runtime.root_label, 48),
      commit: typeof runtime.commit === 'string' && /^[0-9a-f]{40}$/.test(runtime.commit)
        ? runtime.commit : null,
      data_root_source: cleanCode(runtime.data_root_source, 32),
    },
    connectivity,
    pause_state: pauseStateOut,
    freshness: connectivity === 'ONLINE' ? freshness : 'STALE',
    execution_evidence: connectivity === 'ONLINE' ? executionEvidence : 'UNKNOWN',
    ...(input.stale_retained === true ? { stale_retained: true } : {}),
    counts: {
      queue: countOf(counts.queue),
      events: countOf(counts.events),
      runSummaries: countOf(counts.runSummaries),
      taskLogs: countOf(counts.taskLogs),
      slots: countOf(counts.slots),
      rows: rows.length,
      truncated: counts.truncated === true || rows.length >= maxRows,
    },
    source_projections: sourceProjections,
    rows,
    limits: {
      maxRows,
      maxSourceRefs: maxRefs,
      maxHistory: 6,
      maxCommunicationEvents: maxCommEvents,
      maxWarnings: 8,
      maxText: 96,
      freshnessMs: MAL_FRESHNESS_MS,
      atomicity: 'BEST_EFFORT_NO_CROSS_FILE_TRANSACTION',
    },
    warnings,
  };
}

function countOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

export function emptyMalSnapshot(reason: string, now: number = Date.now()): MalSnapshot {
  return {
    schema_version: MAL_SCHEMA_VERSION,
    snapshot_id: 'snap-empty-' + Math.trunc(now).toString(36),
    consistency: 'BEST_EFFORT',
    source_version: null,
    observed_at: new Date(now).toISOString(),
    runtime: { root_label: null, commit: null, data_root_source: null },
    connectivity: 'OFFLINE',
    pause_state: 'UNKNOWN',
    freshness: 'UNKNOWN',
    execution_evidence: 'UNKNOWN',
    counts: { queue: 0, events: 0, runSummaries: 0, taskLogs: 0, slots: 0, rows: 0, truncated: false },
    source_projections: {},
    rows: [],
    limits: {
      maxRows: 25,
      maxSourceRefs: 6,
      maxHistory: 6,
      maxCommunicationEvents: 12,
      maxWarnings: 8,
      maxText: 96,
      freshnessMs: MAL_FRESHNESS_MS,
      atomicity: 'BEST_EFFORT_NO_CROSS_FILE_TRANSACTION',
    },
    warnings: [cleanCode(reason, 64) || MAL_UNKNOWN],
  };
}

export function applyMalReconciliation(previous: unknown, current: unknown): MalReconciliation {
  const now = Date.now();
  const before = previous ? projectMalSnapshot(previous, now) : null;
  const incoming = current ? projectMalSnapshot(current, now) : emptyMalSnapshot('NO_SNAPSHOT_AVAILABLE', now);

  if (incoming.connectivity !== 'ONLINE') {
    const retained = before && before.rows.length > 0
      ? {
          ...before,
          connectivity: 'OFFLINE' as const,
          freshness: 'STALE' as const,
          execution_evidence: 'UNKNOWN' as const,
          stale_retained: true,
          warnings: [...before.warnings, 'STALE_SNAPSHOT_RETAINED'].slice(0, 8),
        }
      : { ...incoming, stale_retained: false };
    return {
      snapshot: retained,
      full_reread: true,
      reconnect: false,
      version_state: 'VERSION_UNAVAILABLE',
      dedupe: 'DEDUP_UNAVAILABLE',
      warnings: retained.warnings,
    };
  }

  const reconnect = Boolean(before && before.connectivity !== 'ONLINE');
  const previousVersion = before?.source_version ?? null;
  const currentVersion = incoming.source_version ?? null;
  const versionState: MalVersionState = !previousVersion || !currentVersion
    ? 'VERSION_UNAVAILABLE'
    : previousVersion === currentVersion ? 'VERSION_STABLE' : 'VERSION_CHANGED_FULL_REREAD';

  const dedupeRelevant = incoming.rows.flatMap((row) =>
    row.source_refs.filter((ref) => ref.dedupe_relevant !== false));
  const refsStable = dedupeRelevant.every((ref) => ref.id_stable);
  const dedupe: MalDedupeState = refsStable ? 'STABLE_ID_DEDUPE' : 'DEDUP_UNAVAILABLE';
  const rows = dedupe === 'STABLE_ID_DEDUPE' ? incoming.rows.map((row) => {
    const seen = new Set<string>();
    return {
      ...row,
      source_refs: row.source_refs.filter((ref) => {
        if (!ref.ref) return true;
        if (seen.has(ref.ref)) return false;
        seen.add(ref.ref);
        return true;
      }),
      history: row.history.filter((item) => {
        if (!item.event_id) return true;
        if (seen.has(item.event_id)) return false;
        seen.add(item.event_id);
        return true;
      }).slice(0, 6),
      communication_events: (() => {
        const list = Array.isArray(row.communication_events) ? row.communication_events : [];
        if (!list.every((ev) => ev.id_stable && ev.reference)) return list;
        const commSeen = new Set<string>();
        return list.filter((ev) => {
          if (!ev.reference) return true;
          if (commSeen.has(ev.reference)) return false;
          commSeen.add(ev.reference);
          return true;
        });
      })(),
    };
  }) : incoming.rows;

  return {
    snapshot: { ...incoming, rows, stale_retained: false },
    full_reread: true,
    reconnect,
    version_state: versionState,
    dedupe,
    warnings: incoming.warnings,
  };
}

export function summarizeMalStatus(snapshot: unknown, now: number = Date.now()): MalStatusSummary {
  const safe = projectMalSnapshot(snapshot, now);
  const row = safe.rows.find((r) => r.execution_evidence === 'VERIFIED_ACTIVITY')
    || safe.rows.find((r) => r.freshness === 'FRESH')
    || safe.rows[0]
    || null;
  return {
    task_id: row?.task_id ?? null,
    task_token: row?.task_token ?? null,
    run_id: row?.run_id ?? null,
    project: row?.project ?? null,
    phase: row?.phase ?? MAL_UNKNOWN,
    source: row?.source ?? null,
    evidence_at: row?.observed_activity?.at ?? row?.source_at ?? null,
    freshness: row?.freshness ?? safe.freshness,
    connectivity: safe.connectivity,
    pause_state: safe.pause_state,
    execution_evidence: row?.execution_evidence ?? safe.execution_evidence,
    next_run: row?.next_run ?? { state: 'UNKNOWN', at: null, source: null },
    blocker_code: row?.blocker?.code ?? null,
    blocker_since: row?.blocker?.since ?? null,
    wait_duration_ms: row?.blocker?.wait_duration_ms !== null && row?.blocker?.wait_duration_ms !== undefined
      ? String(row.blocker.wait_duration_ms) : MAL_UNKNOWN,
    needs_user: row?.blocker?.needs_user ?? null,
    explicit_human_action: row?.blocker?.explicit_human_action ?? null,
    build_refusal_status: row?.build_refusal?.status ?? null,
    consistency: safe.consistency,
    snapshot_id: safe.snapshot_id,
  };
}
