'use strict';

/**
 * Litorbit thin read-only MAL projection consumer.
 *
 * Fixed, whitelisted entry points from a locally configured Multiagent_Loop
 * runtime tree. No subprocesses, no network probes, no raw log reads, no writes.
 * Cross-file reads are best-effort: there is no source transaction version, so
 * snapshot_id identifies this local projection only.
 */

const crypto = require('node:crypto');
const path = require('node:path');

const SCHEMA_VERSION = 'litorbit.mal.readonly.v1';
const FRESHNESS_MS = 120000;
const PINNED_RUNTIME = 'c2926806c9ecde99e08723674e4c1733743a1c46';
const VERIFIED_SUCCESSOR_RUNTIME = '14068cce2e4256dce3d8e6e0f0669a799caaf2bb';
const SUPPORTED_RUNTIMES = [PINNED_RUNTIME, VERIFIED_SUCCESSOR_RUNTIME];

const LIMITS = Object.freeze({
  maxRows: 25,
  maxSourceRefs: 6,
  maxHistory: 6,
  maxCommunicationEvents: 12,
  maxWarnings: 8,
  maxText: 96,
  freshnessMs: FRESHNESS_MS,
  atomicity: 'BEST_EFFORT_NO_CROSS_FILE_TRANSACTION',
});

const FIXED_MODULES = Object.freeze({
  paths: 'src/core/paths.js',
  queue: 'src/viz/gui/control-queue.js',
  events: 'src/viz/gui/control-events.js',
  runSummaries: 'src/viz/gui/control-run-summary.js',
  taskLogs: 'src/viz/gui/control-task-log.js',
  status: 'src/viz/gui/control-status.js',
});

const DEFAULTS = Object.freeze({
  runtimeRoot: null,
  dataRoot: null,
  runtimeCommit: null,
});

const EXPORTS = Object.freeze({
  paths: 'DATA_ROOT',
  queue: 'readControlQueue',
  events: 'readRecentControlEvents',
  runSummaries: 'readRunSummaries',
  taskLogs: 'readControlTaskLogs',
  status: 'readDynamicSlots',
});

const BLOCKER_PATTERN =
  /WAITING_FOR_ANSWER|WAITING_FOR_HUMAN|HUMAN_ACTION|MANUAL_REVIEW|MANUAL_WAIT|BLOCKED|RECOVERY|NETWORK_FAILURE_VISIBLE|AGENT_STOPPED_RETRYING|NOT_SUBMITTED|CODEX_RESUME_WARNING/i;
// Only explicit fixed-source execution observations count as VERIFIED_ACTIVITY.
// Delivery receipts, dispatch/submission records, freshness labels, registration
// and terminal results are not proof of a worker actually executing.
const ACTIVITY_EXACT = new Set([
  'GENERATING',
  'TRACE_ACTIVITY_OBSERVED',
  'TRACE_GROWTH_OBSERVED',
  'ACTIVE_ACTIVITY_OBSERVED',
  'AGENT_ACTIVE',
  'WORKER_EXECUTING',
]);
const EXECUTION_SOURCE = /^(?:minute-trace|run-summary|runner-phase-active|activity-sample)$/;
const DELIVERY_OR_REGISTRATION = /RECIPIENT_|ACCEPTED_LOCAL_NOT_SENT|BUILD_SUBMITTED|DISPATCH_RECORD|TASK_DISPATCHED|REGISTERED|worker-pool\/config|leases|dispatcher|event-log/i;
const TERMINAL_PATTERN = /TERMINAL|RECEIPT|ACK|DONE|COMPLETE|CLOSE/i;
const PAUSE_PATTERN = /^EXPLICIT_PAUSED$/;
const GLOBAL_PAUSE_RESUME = /CONTROL_NOT_PAUSED|CONTROL_RESUMED|CONTROL_UNPAUSED|EXPLICIT_RESUMED|PAUSE_RELEASED|PAUSE_CLEARED|RESUMED_BY_OPERATOR|EXPLICIT_NOT_PAUSED|GLOBAL_NOT_PAUSED/i;
const HUMAN_ACTION_PATTERN = /WAITING_FOR_ANSWER|HUMAN_ACTION_REQUIRED|MANUAL_REVIEW_REQUIRED|NEEDS_USER|USER_INTERVENTION/i;
const STABLE_ID = /^[A-Za-z0-9_.:-]{8,120}$/;
const ISSUE_URL = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/(?:issues|pull)\/\d+$/;
const SENSITIVE = /(?:authorization|bearer|password|secret|token=|api[_-]?key|[\r\n\t])/i;

function safeText(value, max = LIMITS.maxText) {
  if (typeof value !== 'string' || !value) return null;
  const trimmed = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!trimmed || trimmed.length > 512 || SENSITIVE.test(trimmed)) return null;
  return trimmed.slice(0, max);
}

function safeCode(value, max = 64) {
  const text = safeText(value, max);
  return text && /^[A-Za-z0-9_.:/-]+$/.test(text) ? text : null;
}

const safeToken = safeCode;

const SAFE_COMM_ID = /^[A-Za-z0-9_.:-]{1,120}$/;

function isPathLike(text) {
  return /(?:^[/\\]|^[A-Za-z]:[/\\]|\\|\.\.)/.test(text);
}

function safeCommId(value, max = 120) {
  const text = safeText(value, max);
  if (!text || isPathLike(text) || !SAFE_COMM_ID.test(text)) return null;
  return text;
}

function safeCommSource(value, max = 48) {
  const text = safeCode(value, max);
  if (!text || isPathLike(text)) return null;
  return text;
}

function safeCommRefHint(value, max = 120) {
  const text = safeText(value, max);
  if (!text || isPathLike(text) || !SAFE_COMM_ID.test(text)) return null;
  return text;
}

function hasCommunicationEvidence(fields) {
  return Boolean(
    fields.send_state
    || fields.delivery_state
    || fields.receiver_stage
    || fields.conversation_id
    || fields.generation_id
    || fields.target_thread_id
    || fields.recipient_received !== null
    || fields.recipient_processed !== null
  );
}

function commBindingMatches(event, taskToken, taskId, runId) {
  if (!event || typeof event !== 'object') return false;
  if (!taskToken && !taskId) return false;
  const evToken = safeToken(event.task_token);
  const evTask = safeCode(event.task_id);
  const evRun = safeCode(event.run_id);
  if (!evToken && !evTask) return false;
  if (taskToken && evToken && taskToken !== evToken) return false;
  if (taskId && evTask && taskId !== evTask) return false;
  if (runId && evRun && runId !== evRun) return false;
  return true;
}

function projectCommunicationEvents(allEvents, taskToken, taskId, runId, now) {
  const matched = [];
  for (const event of allEvents || []) {
    if (!commBindingMatches(event, taskToken, taskId, runId)) continue;
    const at = safeTimestamp(event.at);
    const rawRef = event.reference;
    const referenceHint = safeCommRefHint(rawRef, 120);
    // Regex shape alone never proves stable event identity (upstream reference
    // may be a filename fallback); require an explicit upstream stability marker.
    const idStable = event.id_stable === true
      && typeof rawRef === 'string'
      && !isPathLike(rawRef)
      && STABLE_ID.test(rawRef);
    // Upstream can default recipient_received/processed to false when absent.
    // Treat bare false values as UNKNOWN (null) unless explicit negative evidence is supplied.
    const recipientReceivedExplicit = event.recipient_received === false
      && event.recipient_received_explicit === true;
    const recipientProcessedExplicit = event.recipient_processed === false
      && event.recipient_processed_explicit === true;
    const recipientReceived = event.recipient_received === true
      ? true : recipientReceivedExplicit ? false : null;
    const recipientProcessed = event.recipient_processed === true
      ? true : recipientProcessedExplicit ? false : null;
    const projected = {
      at,
      freshness: freshnessAt(at, now),
      task_id: safeCode(event.task_id),
      task_token: safeToken(event.task_token),
      run_id: safeCode(event.run_id),
      source: safeCommSource(event.source, 48),
      event_type: safeCode(event.event_type, 64),
      reference: idStable ? rawRef : null,
      reference_hint: referenceHint,
      id_stable: idStable,
      conversation_id: safeCommId(event.conversation_id),
      generation_id: safeCommId(event.generation_id),
      receiver_stage: safeCode(event.receiver_stage, 48),
      executor: safeCode(event.executor, 48),
      target_thread_id: safeCommId(event.target_thread_id),
      target_thread_source: safeCommSource(event.target_thread_source, 48),
      send_state: safeCode(event.send_state, 48),
      delivery_state: safeCode(event.delivery_state, 48),
      recipient_received: recipientReceived,
      recipient_received_explicit: recipientReceivedExplicit,
      recipient_processed: recipientProcessed,
      recipient_processed_explicit: recipientProcessedExplicit,
    };
    // Filter generic task receipts (or other non-communication records) that
    // carry no send, delivery, receiver-stage, target, conversation, generation,
    // receipt or processing evidence.
    if (!hasCommunicationEvidence(projected)) continue;
    matched.push(projected);
  }
  const allStable = matched.every((ev) => ev.id_stable);
  const out = [];
  const seen = new Set();
  for (const ev of matched) {
    if (allStable && ev.reference) {
      if (seen.has(ev.reference)) continue;
      seen.add(ev.reference);
    }
    out.push(ev);
    if (out.length >= LIMITS.maxCommunicationEvents) break;
  }
  return out;
}

function safeTimestamp(value) {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

function safeIssueRef(value) {
  if (typeof value === 'string') return ISSUE_URL.test(value.trim()) ? { url: value.trim() } : null;
  if (value && typeof value === 'object' && typeof value.url === 'string' && ISSUE_URL.test(value.url.trim()))
    return { url: value.url.trim() };
  return null;
}

function freshnessAt(at, now) {
  const ms = typeof at === 'string' ? Date.parse(at) : NaN;
  if (!Number.isFinite(ms) || ms > now) return 'UNKNOWN';
  return now - ms <= FRESHNESS_MS ? 'FRESH' : 'STALE';
}

function stringify(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

function snapshotId(parts) {
  const serialized = stringify(parts) || 'unserializable';
  return 'snap-' + crypto.createHash('sha256').update(serialized).digest('hex').slice(0, 24);
}

function bindingKey(row) {
  if (!row || typeof row !== 'object') return null;
  const token = safeToken(row.task_token);
  const taskId = safeCode(row.task_id);
  if (token && taskId) return 'B:' + token + '|' + taskId;
  if (token) return 'T:' + token;
  if (taskId) return 'I:' + taskId;
  return null;
}

function bindingMatches(slot, token, taskId) {
  if (!slot || typeof slot !== 'object') return false;
  const slotToken = safeToken(slot.task_token);
  const slotTask = safeCode(slot.task_id);
  if (!token && !taskId) return false;
  if (token && slotToken && token !== slotToken) return false;
  if (taskId && slotTask && taskId !== slotTask) return false;
  return true;
}

function emptySnapshot(reason, now, extra = {}) {
  const observedAt = new Date(now).toISOString();
  return {
    schema_version: SCHEMA_VERSION,
    snapshot_id: snapshotId({ empty: reason, observedAt }),
    consistency: 'BEST_EFFORT',
    source_version: null,
    observed_at: observedAt,
    runtime: { root_label: null, commit: null, data_root_source: null },
    connectivity: 'OFFLINE',
    pause_state: 'UNKNOWN',
    freshness: 'UNKNOWN',
    execution_evidence: 'UNKNOWN',
    counts: { queue: 0, events: 0, runSummaries: 0, taskLogs: 0, slots: 0, rows: 0, truncated: false },
    source_projections: {},
    rows: [],
    limits: { ...LIMITS },
    warnings: [reason],
    ...extra,
  };
}

function loadFixedModules(runtimeRoot, loadModule) {
  const modules = {};
  for (const [key, relative] of Object.entries(FIXED_MODULES)) {
    const resolved = path.resolve(runtimeRoot, relative);
    if (!resolved.startsWith(path.resolve(runtimeRoot) + path.sep))
      throw new Error('FIXED_MODULE_PATH_OUT_OF_SCOPE');
    const loaded = loadModule(resolved);
    const exported = loaded && loaded[EXPORTS[key]];
    if (key === 'paths' ? typeof exported !== 'string' : typeof exported !== 'function')
      throw new Error('FIXED_MODULE_EXPORT_MISSING');
    modules[key] = exported;
  }
  return modules;
}

function resolveProjections(options, environment) {
  if (options.synthetic === true) {
    const provided = options.projections;
    if (!provided || typeof provided !== 'object') throw new Error('SYNTHETIC_PROJECTIONS_REQUIRED');
    for (const key of ['queue', 'events', 'runSummaries', 'taskLogs', 'status']) {
      if (typeof provided[key] !== 'function') throw new Error('SYNTHETIC_PROJECTION_MISSING');
    }
    return {
      functions: provided,
      runtimeRootLabel: safeCode(options.runtimeRootLabel, 48) || 'SYNTHETIC',
      runtimeCommit: /^[0-9a-f]{40}$/.test(options.runtimeCommit || '') ? options.runtimeCommit : null,
      dataRootSource: 'SYNTHETIC_INJECTED',
      dataRoot: safeText(options.dataRoot, 64) || 'SYNTHETIC_DATA_ROOT',
    };
  }

  const runtimeRoot = options.runtimeRoot || environment.LITORBIT_MAL_RUNTIME_ROOT;
  const configuredDataRoot = options.dataRoot || environment.CONTROLLER_LOOP_ROOT;
  if (!safeText(runtimeRoot, 256)) throw new Error('RUNTIME_ROOT_NOT_CONFIGURED');
  if (!safeText(configuredDataRoot, 256)) throw new Error('DATA_ROOT_NOT_CONFIGURED');

  const loadModule = typeof options.loadModule === 'function' ? options.loadModule : require;
  const modules = loadFixedModules(runtimeRoot, loadModule);
  const existingDataRoot = modules.paths;
  if (existingDataRoot !== configuredDataRoot) throw new Error('DATA_ROOT_MISMATCH');

  const commit = options.runtimeCommit || environment.LITORBIT_MAL_RUNTIME_COMMIT || null;
  if (commit && !SUPPORTED_RUNTIMES.includes(commit) && !options.allowSuccessorRuntime && options.synthetic !== true)
    throw new Error('RUNTIME_COMMIT_UNSUPPORTED');

  return {
    functions: {
      queue: modules.queue,
      events: modules.events,
      runSummaries: modules.runSummaries,
      taskLogs: modules.taskLogs,
      status: modules.status,
    },
    runtimeRootLabel: safeCode(path.basename(runtimeRoot), 48),
    runtimeCommit: SUPPORTED_RUNTIMES.includes(commit) ? commit : null,
    dataRootSource: options.dataRoot ? 'EXPLICIT_OPTION' : 'CONTROLLER_LOOP_ROOT',
    dataRoot: configuredDataRoot,
  };
}

function makeRef(item, fallbackKind, eventLike = false) {
  const at = safeTimestamp(item.at || item.source_at || item.observed_at);
  const source = safeCode(item.source || item.binding_file || fallbackKind, 48) || 'UNKNOWN';
  const rawRef = item.reference || item.event_id || item.latest_event_ref?.reference;
  const stable = typeof rawRef === 'string' && STABLE_ID.test(rawRef);
  return {
    source,
    at,
    kind: safeCode(item.event_type || item.queue_bucket || fallbackKind, 48) || 'UNKNOWN',
    ref: stable ? rawRef : null,
    id_stable: stable,
    dedupe_relevant: eventLike,
  };
}

function dedupeRefs(refs, max) {
  const seen = new Set();
  const out = [];
  for (const ref of refs) {
    if (ref.id_stable) {
      if (seen.has(ref.ref)) continue;
      seen.add(ref.ref);
    }
    out.push(ref);
    if (out.length >= max) break;
  }
  return out;
}

function executionSignal(...values) {
  for (const value of values) {
    const code = safeCode(value, 64);
    if (code && ACTIVITY_EXACT.has(code)) return code;
  }
  return null;
}

function detectActivity(event, summary, task, now) {
  if (event && freshnessAt(event.at, now) === 'FRESH') {
    const source = String(event.source || '');
    const evidence = executionSignal(event.status, event.event_type, event.evidence_source);
    if (evidence && !DELIVERY_OR_REGISTRATION.test(source)) {
      return {
        observed: true,
        source: 'event',
        at: safeTimestamp(event.at),
        evidence,
        kind: 'CURRENT_EXECUTION',
      };
    }
  }
  const summaryStamp = summary?.sample_observed_at || summary?.observed_at;
  if (summary && freshnessAt(summaryStamp, now) === 'FRESH') {
    const evidence = executionSignal(summary.agents?.worker, summary.latest_action);
    if (evidence && EXECUTION_SOURCE.test(String(summary.source || 'run-summary')))
      return {
        observed: true,
        source: 'run-summary',
        at: safeTimestamp(summaryStamp),
        evidence,
        kind: 'CURRENT_EXECUTION',
      };
  }
  const minute = Array.isArray(task?.minute_summaries)
    ? task.minute_summaries.find((m) => freshnessAt(m.last_sample_at, now) === 'FRESH' &&
        executionSignal(m.activity_label)) : null;
  if (minute)
    return {
      observed: true,
      source: 'minute-trace',
      at: safeTimestamp(minute.last_sample_at),
      evidence: executionSignal(minute.activity_label),
      kind: 'CURRENT_EXECUTION',
    };
  return null;
}

function detectBlocker(event, now) {
  if (!event || freshnessAt(event.at, now) !== 'FRESH') return null;
  const signals = [event.status, event.event_type, event.error_code, ...(Array.isArray(event.blockers) ? event.blockers : [])]
    .filter((v) => typeof v === 'string');
  const code = signals.map((s) => safeCode(s, 48)).find((s) => s && BLOCKER_PATTERN.test(s));
  if (!code) return null;
  const at = safeTimestamp(event.at);
  const human = signals.map((s) => safeCode(s, 48))
    .find((s) => s && HUMAN_ACTION_PATTERN.test(s) && s !== code) || null;
  return {
    code,
    since: at,
    wait_duration_ms: at && Date.parse(at) <= now ? now - Date.parse(at) : null,
    explicit_human_action: human,
    needs_user: human ? true : null,
    source: safeCode(event.source, 48),
    at,
  };
}

function detectPause(events, now) {
  // Global control pause state is only evidenced by explicit GLOBAL-scoped
  // control signals. Task-scoped pause/execution cannot be promoted to global,
  // and absence of evidence is UNKNOWN (never NOT_PAUSED by default).
  const signals = [];
  for (const event of events || []) {
    const scope = safeCode(event.scope || event.control_scope, 32);
    const at = safeTimestamp(event.at || event.source_at);
    if (scope !== 'GLOBAL' || !at || freshnessAt(at, now) !== 'FRESH') continue;
    for (const value of [event.status, event.event_type, event.code]) {
      const code = safeCode(value, 48);
      if (code) signals.push({ code, at: Date.parse(at), source: safeCode(event.source, 48) });
    }
  }
  signals.sort((a, b) => b.at - a.at);
  let state = 'UNKNOWN';
  let observedAt = null;
  for (const signal of signals) {
    if (observedAt !== null && signal.at <= observedAt) continue;
    if (PAUSE_PATTERN.test(signal.code)) state = 'EXPLICIT_PAUSED';
    else if (GLOBAL_PAUSE_RESUME.test(signal.code)) state = 'NOT_PAUSED';
    else continue;
    observedAt = signal.at;
  }
  return state;
}

function projectRow(key, row, now) {
  const token = safeToken(row.task_token);
  const taskId = safeCode(row.task_id);
  const runId = safeCode(row.run_id);
  const queue = row.queue || {};
  const slot = row.slot || {};
  const summary = row.summary || {};
  const log = row.log || {};
  const allEvents = [...(row.events || [])].sort((a, b) =>
    (Date.parse(b.at || '') || 0) - (Date.parse(a.at || '') || 0));

  const primary = queue.freshness === 'FRESH' || slot.freshness === 'FRESH' ? queue : (slot.source_at ? slot : queue);
  const sourceAt = safeTimestamp(
    [queue.source_at, slot.source_at, summary.observed_at, allEvents[0]?.at, primary?.source_at]
      .filter((v) => safeTimestamp(v)).sort((a, b) => Date.parse(b) - Date.parse(a))[0] || null);
  const freshness = freshnessAt(sourceAt, now);

  const activity = allEvents.map((e) => detectActivity(e, null, null, now))
    .find(Boolean) || detectActivity(null, summary, log, now);
  const executionEvidence = activity ? 'VERIFIED_ACTIVITY'
    : freshness === 'STALE' ? 'NO_RECENT_EVIDENCE' : 'UNKNOWN';

  const blocker = allEvents.map((e) => detectBlocker(e, now)).find(Boolean) || null;
  const nextRunRaw = queue.next_run && queue.next_run.state === 'EVIDENCED' ? queue.next_run : null;
  const nextRun = nextRunRaw && safeTimestamp(nextRunRaw.at) && Date.parse(nextRunRaw.at) > now
    ? { state: 'EVIDENCED', at: safeTimestamp(nextRunRaw.at), source: safeCode(nextRunRaw.source, 48) }
    : { state: 'UNKNOWN', at: null, source: null };

  const refusal = slot.build_refusal || null;
  const refusalExact = Boolean(refusal && token && taskId && safeToken(row.slot?.task_token) === token &&
    safeCode(row.slot?.task_id) === taskId);
  const history = [];
  if (refusalExact) {
    history.push({
      kind: 'BUILD_REFUSAL',
      observed_at: safeTimestamp(refusal.observed_at),
      reason: safeCode(refusal.reason, 48),
      attempt: safeCode(refusal.attempt, 32),
      no_retry: refusal.no_retry === true,
      build_invocation_recorded: refusal.build_invocation_recorded === true,
      delivery: safeCode(refusal.delivery, 48) || 'UNKNOWN',
      draft_ownership: safeCode(refusal.draft_ownership, 48) || 'UNKNOWN',
    });
  }
  const terminalEvidence = [];
  for (const event of allEvents) {
    const stamp = safeTimestamp(event.at);
    if (!stamp || !TERMINAL_PATTERN.test(String(event.status || '') + ' ' + String(event.event_type || ''))) continue;
    terminalEvidence.push({
      kind: 'TERMINAL_EVIDENCE',
      observed_at: stamp,
      code: safeCode(event.status || event.event_type, 48),
      source: safeCode(event.source, 48),
      fresh: freshnessAt(stamp, now) === 'FRESH',
    });
    if (freshnessAt(stamp, now) !== 'FRESH') {
      history.push({
        kind: 'TERMINAL_EVIDENCE',
        observed_at: stamp,
        code: safeCode(event.status || event.event_type, 48),
        source: safeCode(event.source, 48),
      });
    }
  }

  // A later verified execution or terminal observation wins over an older
  // historical build refusal for the exact same task binding.
  const refusalTime = refusalExact ? Date.parse(safeTimestamp(refusal.observed_at) || '') : NaN;
  const laterExecution = activity && Number.isFinite(refusalTime) &&
    Date.parse(activity.at || '') > refusalTime ? activity : null;
  const laterTerminal = terminalEvidence.filter((h) =>
    Number.isFinite(refusalTime) && Date.parse(h.observed_at) > refusalTime);
  const refusalSuperseded = refusalExact && (Boolean(laterExecution) || laterTerminal.length > 0);

  const phaseCandidate = refusalSuperseded
    ? (laterExecution ? laterExecution.evidence : terminalEvidence[0].code)
    : (slot.phase || queue.phase || summary.phase || null);
  const phase = safeCode(phaseCandidate, 48);
  const refs = dedupeRefs([
    ...allEvents.map((e) => makeRef(e, 'event', true)),
    makeRef(queue, 'queue'),
    makeRef(slot, 'slot'),
    makeRef(summary, 'run-summary'),
  ], LIMITS.maxSourceRefs);

  return {
    key,
    project: safeText(queue.project || slot.project || summary.project || log.project, 48),
    task_id: taskId,
    task_token: token,
    run_id: runId,
    phase,
    status: safeCode(queue.status || slot.latest_action, 48),
    queue_bucket: safeCode(queue.queue_bucket || slot.queue_bucket, 32),
    source: safeCode(primary?.source || summary.source, 48),
    source_at: sourceAt,
    freshness,
    evidence_kind: safeCode(queue.evidence_kind || slot.evidence_kind, 32),
    next_run: nextRun,
    blocker: blocker ? {
      code: blocker.code,
      since: blocker.since,
      wait_duration_ms: blocker.wait_duration_ms,
      explicit_human_action: blocker.explicit_human_action,
      needs_user: blocker.needs_user,
    } : null,
    execution_evidence: executionEvidence,
    observed_activity: activity ? {
      source: activity.source,
      at: activity.at,
      evidence: activity.evidence,
      activity_kind: activity.kind,
    } : null,
    worker: {
      worker_id: safeCode(queue.worker_id || slot.worker_id || summary.worker_id || log.worker_id, 64),
      registered_target: Boolean(queue.registered_target?.codex_thread_id || log.registered_target?.codex_thread_id),
      lease_state: safeCode(summary.lease_state, 32),
      invocation_recorded: refusalExact ? refusal.build_invocation_recorded === true : null,
      role: 'IDENTITY_ONLY_NOT_EXECUTION_PROOF',
    },
    build_refusal: refusalExact ? {
      status: refusalSuperseded ? 'HISTORICAL_SUPERSEDED' : 'HISTORICAL',
      reason: safeCode(refusal.reason, 48),
      observed_at: safeTimestamp(refusal.observed_at),
      no_retry: refusal.no_retry === true,
      delivery: safeCode(refusal.delivery, 48) || 'UNKNOWN',
    } : null,
    history: history.slice(0, LIMITS.maxHistory),
    source_refs: refs,
    communication_events: projectCommunicationEvents(allEvents, token, taskId, runId, now),
  };
}

function readMalSnapshot(options = {}) {
  const environment = options.environment || Object.create(null);
  const defaults = {
    runtimeRoot: options.runtimeRoot ?? environment.LITORBIT_MAL_RUNTIME_ROOT ?? DEFAULTS.runtimeRoot,
    dataRoot: options.dataRoot ?? environment.CONTROLLER_LOOP_ROOT ?? DEFAULTS.dataRoot,
    runtimeCommit: options.runtimeCommit ?? environment.LITORBIT_MAL_RUNTIME_COMMIT ?? null,
  };
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  let resolved;
  try {
    resolved = resolveProjections({ ...options, ...defaults }, environment);
  } catch (err) {
    const code = safeCode(err && err.message, 64) || 'READONLY_SETUP_FAILED';
    return emptySnapshot(code, now);
  }

  const { functions, runtimeRootLabel, runtimeCommit, dataRootSource, dataRoot } = resolved;
  const opts = { dataRoot, now };
  let queue, events, runSummaries, taskLogs, dynamicSlots, pauseControl;
  const warnings = [];
  try {
    queue = functions.queue(opts);
    events = functions.events(opts);
    runSummaries = functions.runSummaries(opts);
    taskLogs = functions.taskLogs({ ...opts, queue, events, runSummaries });
    dynamicSlots = functions.status({
      now, dataRoot, queue, events, runSummaries, taskLog: taskLogs, system: null,
    });
    pauseControl = typeof functions.pauseControl === 'function' ? functions.pauseControl(opts) : null;
  } catch {
    const snap = emptySnapshot('PROJECTION_READ_FAILED', now);
    snap.runtime = { root_label: runtimeRootLabel, commit: runtimeCommit, data_root_source: dataRootSource };
    return snap;
  }

  const byKey = new Map();
  const ensure = (row) => {
    const key = bindingKey(row);
    if (!key) return null;
    if (!byKey.has(key)) byKey.set(key, {
      key,
      task_token: safeToken(row.task_token),
      task_id: safeCode(row.task_id),
      run_id: safeCode(row.run_id),
      events: [],
      queue: null,
      slot: null,
      summary: null,
      log: null,
    });
    return byKey.get(key);
  };

  for (const item of Array.isArray(queue?.items) ? queue.items : []) {
    const entry = ensure(item);
    if (entry) entry.queue = entry.queue || item;
  }
  for (const item of Array.isArray(events?.items) ? events.items : []) {
    const entry = ensure(item);
    if (entry) entry.events.push(item);
  }
  for (const item of Array.isArray(runSummaries?.projects) ? runSummaries.projects : []) {
    const entry = ensure(item);
    if (entry) entry.summary = entry.summary || item;
  }
  for (const item of Array.isArray(taskLogs?.tasks) ? taskLogs.tasks : []) {
    const entry = ensure(item);
    if (entry) entry.log = entry.log || item;
  }
  for (const slot of Array.isArray(dynamicSlots?.slots) ? dynamicSlots.slots : []) {
    const token = safeToken(slot.task_token);
    const taskId = safeCode(slot.task_id);
    if (!token && !taskId) continue;
    let entry = byKey.get('B:' + token + '|' + taskId);
    if (!entry) {
      for (const candidate of byKey.values())
        if (bindingMatches(candidate.slot || candidate.queue || candidate.summary, token, taskId)) {
          entry = candidate;
          break;
        }
    }
    if (!entry) {
      entry = ensure({ task_token: token, task_id: taskId });
    }
    if (entry) entry.slot = entry.slot || slot;
  }

  const rows = [...byKey.values()]
    .map((entry) => projectRow(entry.key, entry, now))
    .sort((a, b) => (Date.parse(b.source_at || '') || 0) - (Date.parse(a.source_at || '') || 0));
  const truncated = rows.length > LIMITS.maxRows;
  const boundedRows = rows.slice(0, LIMITS.maxRows);
  const freshness = boundedRows.some((r) => r.freshness === 'FRESH')
    ? 'FRESH'
    : boundedRows.some((r) => r.freshness === 'STALE') ? 'STALE' : 'UNKNOWN';
  const executionEvidence = boundedRows.some((r) => r.execution_evidence === 'VERIFIED_ACTIVITY')
    ? 'VERIFIED_ACTIVITY'
    : freshness === 'STALE' ? 'NO_RECENT_EVIDENCE' : 'UNKNOWN';

  if (!runtimeCommit && options.synthetic !== true) warnings.push('RUNTIME_COMMIT_UNVERIFIED');
  warnings.push('SOURCE_VERSION_UNAVAILABLE');

  return {
    schema_version: SCHEMA_VERSION,
    snapshot_id: snapshotId({
      observed_at: new Date(now).toISOString(),
      runtimeRootLabel,
      rows: boundedRows.map((r) => [r.key, r.source_at, r.phase, r.execution_evidence]),
      counts: [queue?.count, events?.count, runSummaries?.projects?.length, taskLogs?.tasks?.length, dynamicSlots?.count],
    }),
    consistency: 'BEST_EFFORT',
    source_version: null,
    observed_at: new Date(now).toISOString(),
    runtime: { root_label: runtimeRootLabel, commit: runtimeCommit, data_root_source: dataRootSource },
    connectivity: 'ONLINE',
    pause_state: detectPause(pauseControl?.events || events?.items?.filter((e) => e.scope === 'GLOBAL') || [], now),
    freshness,
    execution_evidence: executionEvidence,
    counts: {
      queue: Number.isFinite(queue?.count) ? queue.count : 0,
      events: Number.isFinite(events?.count) ? events.count : 0,
      runSummaries: Array.isArray(runSummaries?.projects) ? runSummaries.projects.length : 0,
      taskLogs: Array.isArray(taskLogs?.tasks) ? taskLogs.tasks.length : 0,
      slots: Number.isFinite(dynamicSlots?.count) ? dynamicSlots.count : 0,
      rows: boundedRows.length,
      truncated,
    },
    source_projections: {
      queue: safeCode(queue?.state, 32) || 'UNKNOWN',
      events: safeCode(events?.state, 32) || 'UNKNOWN',
      runSummaries: Array.isArray(runSummaries?.projects) ? 'OBSERVED' : 'UNKNOWN',
      taskLogs: safeCode(taskLogs?.state, 32) || 'UNKNOWN',
      dynamicSlots: safeCode(dynamicSlots?.state, 32) || 'UNKNOWN',
    },
    rows: boundedRows,
    limits: { ...LIMITS },
    warnings: warnings.slice(0, LIMITS.maxWarnings),
  };
}

function reconcileMalSnapshots(previous, current, options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  if (!current || current.connectivity !== 'ONLINE') {
    if (previous && Array.isArray(previous.rows) && previous.rows.length > 0) {
      return {
        snapshot: {
          ...previous,
          connectivity: 'OFFLINE',
          freshness: 'STALE',
          execution_evidence: 'UNKNOWN',
          stale_retained: true,
        },
        full_reread: true,
        reconnect: false,
        version_state: 'VERSION_UNAVAILABLE',
        dedupe: 'DEDUP_UNAVAILABLE',
        warnings: ['STALE_SNAPSHOT_RETAINED', 'SOURCE_VERSION_UNAVAILABLE'],
      };
    }
    return {
      snapshot: current || emptySnapshot('NO_SNAPSHOT_AVAILABLE', now),
      full_reread: true,
      reconnect: false,
      version_state: 'VERSION_UNAVAILABLE',
      dedupe: 'DEDUP_UNAVAILABLE',
      warnings: ['NO_FRESH_SNAPSHOT_AVAILABLE', 'SOURCE_VERSION_UNAVAILABLE'],
    };
  }

  const reconnect = Boolean(previous && previous.connectivity !== 'ONLINE');
  const previousVersion = previous?.source_version ?? null;
  const currentVersion = current.source_version ?? null;
  const versionState = !currentVersion || !previousVersion ? 'VERSION_UNAVAILABLE'
    : previousVersion === currentVersion ? 'VERSION_STABLE' : 'VERSION_CHANGED_FULL_REREAD';

  const refs = [];
  for (const row of current.rows || []) {
    for (const ref of row.source_refs || []) refs.push(ref);
    for (const item of row.history || []) {
      if (item.event_id) refs.push({ id_stable: STABLE_ID.test(String(item.event_id)), ref: item.event_id || null });
    }
  }
  const dedupeRefsList = refs.filter((r) => r.dedupe_relevant !== false);
  const hasStableIds = dedupeRefsList.length === 0 || dedupeRefsList.every((r) => r.id_stable);
  const dedupe = hasStableIds ? 'STABLE_ID_DEDUPE' : 'DEDUP_UNAVAILABLE';
  const rows = hasStableIds ? (current.rows || []).map((row) => ({
    ...row,
    source_refs: dedupeRefs(row.source_refs || [], LIMITS.maxSourceRefs),
    history: (() => {
      const seen = new Set();
      return (row.history || []).filter((h) => {
        if (!h.event_id) return true;
        if (seen.has(h.event_id)) return false;
        seen.add(h.event_id);
        return true;
      }).slice(0, LIMITS.maxHistory);
    })(),
    communication_events: (() => {
      const list = Array.isArray(row.communication_events) ? row.communication_events : [];
      if (!list.every((ev) => ev && ev.id_stable === true && ev.reference)) {
        return list.slice(0, LIMITS.maxCommunicationEvents);
      }
      const seen = new Set();
      return list.filter((ev) => {
        if (seen.has(ev.reference)) return false;
        seen.add(ev.reference);
        return true;
      }).slice(0, LIMITS.maxCommunicationEvents);
    })(),
  })) : current.rows || [];

  return {
    snapshot: { ...current, rows, stale_retained: false },
    full_reread: true,
    reconnect,
    version_state: versionState,
    dedupe,
    warnings: (current.warnings || []).concat(versionState === 'VERSION_UNAVAILABLE' ? [] : []),
  };
}

module.exports = {
  SCHEMA_VERSION,
  FRESHNESS_MS,
  LIMITS,
  PINNED_RUNTIME,
  VERIFIED_SUCCESSOR_RUNTIME,
  SUPPORTED_RUNTIMES,
  FIXED_MODULES,
  EXPORTS,
  readMalSnapshot,
  reconcileMalSnapshots,
};
