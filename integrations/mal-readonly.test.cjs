'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {
  readMalSnapshot,
  reconcileMalSnapshots,
  SCHEMA_VERSION,
  LIMITS,
  PINNED_RUNTIME,
} = require('./mal-readonly.cjs');

const TOKEN_A = 'TEST_TASK_ALPHA_20261230_120000';
const TASK_A = 'TEST-TASK-ALPHA-20261230-120000';
const TOKEN_B = 'TEST_TASK_BETA_20261230_120000';
const TASK_B = 'TEST-TASK-BETA-20261230-120000';
const NOW = Date.parse('2026-12-30T12:00:00.000Z');

function ago(seconds) {
  return new Date(NOW - seconds * 1000).toISOString();
}

function ahead(seconds) {
  return new Date(NOW + seconds * 1000).toISOString();
}

function queueItem(overrides = {}) {
  return {
    project: 'synthetic-project',
    task_id: TASK_A,
    task_token: TOKEN_A,
    run_id: 'run-alpha',
    worker_id: 'worker-alpha',
    queue_bucket: 'RUNNING',
    phase: 'PLAN_SUBMITTED',
    status: 'RUNNING',
    source: 'state/synthetic',
    source_at: ago(20),
    freshness: 'FRESH',
    evidence_kind: 'LIVE_EVIDENCE',
    next_run: { state: 'UNKNOWN', at: null, source: null },
    registered_target: { codex_thread_id: '11111111-1111-4111-8111-111111111111' },
    ...overrides,
  };
}

function projectionSet(data = {}) {
  const queue = data.queue || { state: 'OBSERVED', count: 0, items: [] };
  const events = data.events || { state: 'UNKNOWN', count: 0, items: [] };
  const runSummaries = data.runSummaries || { projects: [] };
  const calls = [];
  return {
    calls,
    projections: {
      queue: (opts) => {
        calls.push(['queue', opts]);
        return queue;
      },
      events: (opts) => {
        calls.push(['events', opts]);
        return events;
      },
      runSummaries: (opts) => {
        calls.push(['runSummaries', opts]);
        return runSummaries;
      },
      taskLogs: (opts) => {
        calls.push(['taskLogs', opts]);
        assert.equal(opts.queue, queue, 'queue passed to taskLogs');
        assert.equal(opts.events, events, 'events passed to taskLogs');
        assert.equal(opts.runSummaries, runSummaries, 'runSummaries passed to taskLogs');
        return data.taskLogs || { state: 'UNKNOWN', tasks: [] };
      },
      status: (opts) => {
        calls.push(['status', opts]);
        assert.equal(opts.queue, queue, 'queue passed to status');
        assert.equal(opts.events, events, 'events passed to status');
        assert.equal(opts.runSummaries, runSummaries, 'runSummaries passed to status');
        assert.equal(opts.system, null, 'no network system probe');
        return data.status || { state: 'UNKNOWN', count: 0, slots: [] };
      },
      pauseControl: () => data.pause_control || { state: 'UNKNOWN', count: 0, events: [] },
    },
  };
}

function syntheticSnapshot(data, overrides = {}) {
  const set = projectionSet(data);
  return {
    snapshot: readMalSnapshot({
      synthetic: true,
      now: NOW,
      environment: {},
      projections: set.projections,
      ...overrides,
    }),
    calls: set.calls,
  };
}

test('normal fresh activity, same now, next_run and bounded best-effort identity', () => {
  const { snapshot, calls } = syntheticSnapshot({
    queue: {
      state: 'OBSERVED',
      count: 1,
      items: [queueItem({ next_run: { state: 'EVIDENCED', at: ahead(120), source: 'dispatch.next_run' } })],
    },
    events: {
      state: 'OBSERVED',
      count: 1,
      items: [{
        at: ago(15),
        task_id: TASK_A,
        task_token: TOKEN_A,
        status: 'GENERATING',
        event_type: 'TRACE_ACTIVITY_OBSERVED',
        source: 'minute-trace',
        reference: 'evt-alpha-00000001',
        freshness: 'FRESH',
      }],
    },
    status: {
      state: 'OBSERVED',
      count: 1,
      slots: [{
        task_id: TASK_A,
        task_token: TOKEN_A,
        run_id: 'run-alpha',
        phase: 'BUILD_SUBMITTED',
        source: 'state/synthetic',
        source_at: ago(20),
        freshness: 'FRESH',
      }],
    },
  });

  assert.equal(snapshot.connectivity, 'ONLINE');
  assert.equal(snapshot.consistency, 'BEST_EFFORT');
  assert.equal(snapshot.source_version, null);
  assert.ok(snapshot.snapshot_id.startsWith('snap-'));
  assert.ok(snapshot.warnings.includes('SOURCE_VERSION_UNAVAILABLE'));
  assert.equal(calls.length, 5);
  assert.equal(new Set(calls.map(([, opts]) => opts.now)).size, 1);
  assert.equal(calls[0][1].now, NOW);
  assert.equal(calls[4][1].system, null);

  const row = snapshot.rows.find((r) => r.task_token === TOKEN_A);
  assert.ok(row);
  assert.equal(row.task_id, TASK_A);
  assert.equal(row.run_id, 'run-alpha');
  assert.equal(row.freshness, 'FRESH');
  assert.equal(row.execution_evidence, 'VERIFIED_ACTIVITY');
  assert.equal(row.observed_activity.source, 'event');
  assert.equal(row.next_run.state, 'EVIDENCED');
  assert.equal(row.next_run.at, ahead(120));
  assert.equal(row.worker.role, 'IDENTITY_ONLY_NOT_EXECUTION_PROOF');
  assert.equal(row.blocker, null);
  assert.ok(row.source_refs.length <= LIMITS.maxSourceRefs);
});

test('explicit human blocker has code, since, wait duration and needs_user', () => {
  const { snapshot } = syntheticSnapshot({
    queue: { state: 'OBSERVED', count: 1, items: [queueItem({
      queue_bucket: 'WAITING',
      status: 'WAITING_FOR_ANSWER',
      phase: 'HUMAN_REVIEW',
      source_at: ago(90),
      freshness: 'FRESH',
      next_run: { state: 'UNKNOWN', at: null, source: null },
    })] },
    events: {
      state: 'OBSERVED',
      count: 1,
      items: [{
        at: ago(90),
        task_id: TASK_A,
        task_token: TOKEN_A,
        status: 'WAITING_FOR_ANSWER',
        event_type: 'HUMAN_ACTION_REQUIRED',
        source: 'dispatcher',
        reference: 'evt-blocked-0001',
        freshness: 'FRESH',
      }],
    },
  });

  const row = snapshot.rows[0];
  assert.ok(row.blocker);
  assert.equal(row.blocker.code, 'WAITING_FOR_ANSWER');
  assert.equal(row.blocker.since, ago(90));
  assert.equal(row.blocker.wait_duration_ms, 90000);
  assert.equal(row.blocker.needs_user, true);
  assert.equal(row.blocker.explicit_human_action, 'HUMAN_ACTION_REQUIRED');
  assert.equal(row.execution_evidence, 'UNKNOWN');
  assert.equal(row.next_run.state, 'UNKNOWN');
});

test('historical build refusal then later verified execution wins, refusal stays in history', () => {
  const { snapshot } = syntheticSnapshot({
    queue: { state: 'OBSERVED', count: 1, items: [queueItem({
      phase: 'BUILD_SUBMITTED',
      status: 'RUNNING',
      source_at: ago(10),
      freshness: 'FRESH',
    })] },
    events: {
      state: 'OBSERVED',
      count: 2,
      items: [
        {
          at: ago(10),
          task_id: TASK_A,
          task_token: TOKEN_A,
          status: 'GENERATING',
          event_type: 'TRACE_ACTIVITY_OBSERVED',
          source: 'minute-trace',
          reference: 'evt-later-00000001',
          freshness: 'FRESH',
        },
        {
          at: ago(600),
          task_id: TASK_A,
          task_token: TOKEN_A,
          status: 'PRE_CLICK_REFUSAL',
          event_type: 'CURSOR_BUILD_REFUSAL',
          source: 'event-log',
          reference: 'evt-refusal-00001',
          freshness: 'STALE',
        },
      ],
    },
    status: {
      state: 'OBSERVED',
      count: 1,
      slots: [{
        task_id: TASK_A,
        task_token: TOKEN_A,
        phase: 'PLAN_SUBMITTED',
        source_at: ago(600),
        freshness: 'STALE',
        build_refusal: {
          source: 'CURSOR_BUILD_REFUSAL',
          observed_at: ago(600),
          reason: 'PRIMARY_CDP_VERIFY_FAILED:POOL_TARGET',
          attempt: 'PRE_CLICK',
          no_retry: true,
          build_invocation_recorded: true,
          draft_ownership: 'UNKNOWN',
          delivery: 'UNKNOWN',
        },
      }],
    },
  });

  const row = snapshot.rows.find((r) => r.task_token === TOKEN_A);
  assert.ok(row);
  assert.equal(row.build_refusal.status, 'HISTORICAL_SUPERSEDED');
  assert.equal(row.build_refusal.delivery, 'UNKNOWN');
  assert.equal(row.worker.invocation_recorded, true);
  assert.equal(row.execution_evidence, 'VERIFIED_ACTIVITY');
  assert.equal(row.observed_activity.at, ago(10));
  assert.equal(row.history.length, 1);
  assert.equal(row.history[0].kind, 'BUILD_REFUSAL');
});

test('mismatched task refusal is never bound to another task', () => {
  const { snapshot } = syntheticSnapshot({
    queue: { state: 'OBSERVED', count: 1, items: [queueItem({
      task_id: TASK_A,
      task_token: TOKEN_A,
      phase: 'PLAN_SUBMITTED',
      source_at: ago(500),
      freshness: 'STALE',
    })] },
    status: {
      state: 'OBSERVED',
      count: 2,
      slots: [
        {
          task_id: TASK_A,
          task_token: TOKEN_A,
          source_at: ago(500),
          freshness: 'STALE',
        },
        {
          task_id: TASK_B,
          task_token: TOKEN_B,
          source_at: ago(480),
          freshness: 'STALE',
          build_refusal: {
            source: 'CURSOR_BUILD_REFUSAL',
            observed_at: ago(480),
            reason: 'PRIMARY_CDP_VERIFY_FAILED',
            attempt: 'PRE_CLICK',
            no_retry: true,
            build_invocation_recorded: false,
            delivery: 'PRE_CLICK_REFUSAL_RECORDED',
          },
        },
      ],
    },
  });

  const rowA = snapshot.rows.find((r) => r.task_token === TOKEN_A);
  const rowB = snapshot.rows.find((r) => r.task_token === TOKEN_B);
  assert.equal(rowA.build_refusal, null);
  assert.ok(rowB.build_refusal);
  assert.equal(rowB.build_refusal.status, 'HISTORICAL');
});

test('stale rows never fabricate live activity from registration or invocation', () => {
  const { snapshot } = syntheticSnapshot({
    queue: { state: 'OBSERVED', count: 1, items: [queueItem({
      queue_bucket: 'WAITING',
      status: 'WAITING',
      phase: 'BuildComplete',
      source_at: ago(3600),
      freshness: 'STALE',
      evidence_kind: 'SAVED_HISTORY',
    })] },
    events: {
      state: 'OBSERVED',
      count: 1,
      items: [{
        at: ago(3600),
        task_id: TASK_A,
        task_token: TOKEN_A,
        status: 'REGISTERED',
        event_type: 'RESOURCE_REGISTRATION',
        source: 'worker-pool/config',
        reference: 'evt-stale-0000001',
        freshness: 'STALE',
      }],
    },
  });

  const row = snapshot.rows[0];
  assert.equal(row.freshness, 'STALE');
  assert.equal(row.execution_evidence, 'NO_RECENT_EVIDENCE');
  assert.equal(row.observed_activity, null);
  assert.equal(snapshot.execution_evidence, 'NO_RECENT_EVIDENCE');
  assert.equal(row.worker.registered_target, true);
});

test('pause, offline and stale are preserved as separate states', () => {
  const paused = syntheticSnapshot({
    pause_control: {
      state: 'OBSERVED', count: 1,
      events: [{ at: ago(30), status: 'EXPLICIT_PAUSED', scope: 'GLOBAL', freshness: 'FRESH' }],
    },
  }).snapshot;
  assert.equal(paused.pause_state, 'EXPLICIT_PAUSED');
  assert.equal(paused.connectivity, 'ONLINE');
  assert.equal(paused.freshness, 'UNKNOWN');

  const offline = readMalSnapshot({ synthetic: true, now: NOW, environment: {}, projections: projectionSet().projections });
  assert.equal(offline.connectivity, 'ONLINE');
  const missingProjection = readMalSnapshot({ synthetic: true, now: NOW, environment: {}, projections: {} });
  assert.equal(missingProjection.connectivity, 'OFFLINE');
  assert.equal(missingProjection.pause_state, 'UNKNOWN');

  const stale = syntheticSnapshot({
    queue: { state: 'OBSERVED', count: 1, items: [queueItem({ source_at: ago(900), freshness: 'STALE' })] },
  }).snapshot;
  assert.equal(stale.pause_state, 'UNKNOWN');
  assert.equal(stale.freshness, 'STALE');
  assert.equal(stale.connectivity, 'ONLINE');
});

test('discriminating counterexamples: delivery, submission, receipt and freshness are not verified worker execution', () => {
  const deep = [
    {
      name: 'RECIPIENT_RECEIVED',
      event: {
        at: ago(10), task_id: TASK_A, task_token: TOKEN_A,
        status: 'RECIPIENT_RECEIVED', event_type: 'RECIPIENT_RECEIVED',
        source: 'dispatcher', reference: 'evt-recv-0000001', freshness: 'FRESH',
        recipient_received: true, recipient_processed: true,
      },
      statusSlots: [{ task_id: TASK_A, task_token: TOKEN_A, source_at: ago(10), freshness: 'FRESH',
        continuation: { recipient_received: true, recipient_processed: true, delivery_state: 'RECIPIENT_RECEIVED' } }],
    },
    {
      name: 'BUILD_SUBMITTED',
      event: {
        at: ago(10), task_id: TASK_A, task_token: TOKEN_A,
        status: 'BUILD_SUBMITTED', event_type: 'DISPATCH_RECORD',
        source: 'dispatch-record', reference: 'evt-submit-00001', freshness: 'FRESH',
      },
    },
    {
      name: 'LIVE_EVIDENCE_FRESHNESS_ONLY',
      event: {
        at: ago(10), task_id: TASK_A, task_token: TOKEN_A,
        status: 'UNCHANGED', event_type: 'QUESTION_ANSWERED',
        source: 'minute-trace', reference: 'evt-fresh-000001', freshness: 'FRESH',
      },
      summary: {
        task_id: TASK_A, task_token: TOKEN_A, phase: 'PLAN_SUBMITTED',
        latest_action: 'PLAN_SUBMITTED', observed_at: ago(10), sample_observed_at: ago(10),
        freshness: 'FRESH', agents: { worker: 'UNKNOWN' },
      },
    },
    {
      name: 'EXPLICIT_PAUSED_ROW',
      event: {
        at: ago(10), task_id: TASK_A, task_token: TOKEN_A,
        status: 'EXPLICIT_PAUSED', event_type: 'UNKNOWN',
        source: 'minute-trace', reference: 'evt-pause-000001', freshness: 'FRESH',
      },
    },
  ];

  for (const item of deep) {
    const { snapshot } = syntheticSnapshot({
      queue: { state: 'OBSERVED', count: 1, items: [queueItem({ source_at: ago(10), freshness: 'FRESH' })] },
      events: { state: 'OBSERVED', count: 1, items: [item.event] },
      runSummaries: { projects: item.summary ? [item.summary] : [] },
      status: item.statusSlots
        ? { state: 'OBSERVED', count: 1, slots: item.statusSlots }
        : { state: 'UNKNOWN', count: 0, slots: [] },
    });
    const row = snapshot.rows.find((r) => r.task_token === TOKEN_A);
    assert.equal(row.execution_evidence, 'UNKNOWN', item.name + ' must not be VERIFIED_ACTIVITY');
    assert.equal(row.observed_activity, null, item.name + ' must not report observed activity');
  }

  const terminalOnly = syntheticSnapshot({
    queue: { state: 'OBSERVED', count: 1, items: [queueItem({ source_at: ago(10), freshness: 'FRESH' })] },
    events: {
      state: 'OBSERVED', count: 1,
      items: [{
        at: ago(10), task_id: TASK_A, task_token: TOKEN_A,
        status: 'RUNNER_PHASE_TERMINAL', event_type: 'RUNNER_PHASE_TERMINAL',
        source: 'runner-phase-terminal', reference: 'evt-term-000001', freshness: 'FRESH',
      }],
    },
  }).snapshot;
  const terminalRow = terminalOnly.rows.find((r) => r.task_token === TOKEN_A);
  assert.equal(terminalRow.execution_evidence, 'UNKNOWN', 'terminal result is history, not current worker execution');
  assert.equal(terminalRow.observed_activity, null);
});

test('pause_state requires scoped fresh evidence: unknown by default, never cross-task or global-from-task', () => {
  // No pause/resume evidence at all -> UNKNOWN.
  const noEvidence = syntheticSnapshot({
    queue: { state: 'OBSERVED', count: 1, items: [queueItem({
      status: 'RUNNING', source_at: ago(10), freshness: 'FRESH',
    })] },
  }).snapshot;
  assert.equal(noEvidence.pause_state, 'UNKNOWN');

  // Only an expired pause -> UNKNOWN (historical pause is not a current NOT_PAUSED claim).
  const stalePause = syntheticSnapshot({
    events: {
      state: 'OBSERVED', count: 1,
      items: [{
        at: ago(900), task_id: TASK_A, task_token: TOKEN_A,
        status: 'EXPLICIT_PAUSED', event_type: 'UNKNOWN',
        source: 'event-log', reference: 'evt-stalepause-01', freshness: 'STALE',
      }],
    },
  }).snapshot;
  assert.equal(stalePause.pause_state, 'UNKNOWN');

  // A task's execution must not clear another task's explicit pause.
  const crossTask = syntheticSnapshot({
    events: {
      state: 'OBSERVED', count: 2,
      items: [
        {
          at: ago(10), task_id: TASK_A, task_token: TOKEN_A,
          status: 'GENERATING', event_type: 'TRACE_ACTIVITY_OBSERVED',
          source: 'minute-trace', reference: 'evt-othertask-01', freshness: 'FRESH',
        },
        {
          at: ago(60), task_id: TASK_B, task_token: TOKEN_B,
          status: 'EXPLICIT_PAUSED', event_type: 'UNKNOWN',
          source: 'event-log', reference: 'evt-paused-b-01', freshness: 'FRESH',
        },
      ],
    },
  }).snapshot;
  assert.equal(crossTask.pause_state, 'UNKNOWN', 'other task execution cannot clear or negate a scoped pause');

  // A task-level pause is never a global control pause.
  const taskPause = syntheticSnapshot({
    events: {
      state: 'OBSERVED', count: 1,
      items: [{
        at: ago(10), task_id: TASK_A, task_token: TOKEN_A,
        status: 'EXPLICIT_PAUSED', event_type: 'UNKNOWN',
        source: 'event-log', reference: 'evt-taskpause-01', freshness: 'FRESH',
      }],
    },
  }).snapshot;
  assert.equal(taskPause.pause_state, 'UNKNOWN', 'task pause must not be promoted to global control pause');

  // Only an explicit fresh global resume/not-paused signal yields NOT_PAUSED.
  const globalResume = syntheticSnapshot({
    pause_control: {
      state: 'OBSERVED', count: 1,
      events: [{ at: ago(10), status: 'CONTROL_NOT_PAUSED', scope: 'GLOBAL', freshness: 'FRESH' }],
    },
  }).snapshot;
  assert.equal(globalResume.pause_state, 'NOT_PAUSED');

  const globalPause = syntheticSnapshot({
    pause_control: {
      state: 'OBSERVED', count: 1,
      events: [{ at: ago(10), status: 'EXPLICIT_PAUSED', scope: 'GLOBAL', freshness: 'FRESH' }],
    },
  }).snapshot;
  assert.equal(globalPause.pause_state, 'EXPLICIT_PAUSED');
});

test('historical build refusal is superseded by later verified execution', () => {
  const historicalPause = syntheticSnapshot({
    queue: { state: 'OBSERVED', count: 1, items: [queueItem({
      status: 'RUNNING', source_at: ago(10), freshness: 'FRESH',
    })] },
    events: {
      state: 'OBSERVED', count: 2,
      items: [
        {
          at: ago(10), task_id: TASK_A, task_token: TOKEN_A,
          status: 'GENERATING', event_type: 'TRACE_ACTIVITY_OBSERVED',
          source: 'minute-trace', reference: 'evt-active-00001', freshness: 'FRESH',
        },
        {
          at: ago(900), task_id: TASK_A, task_token: TOKEN_A,
          status: 'EXPLICIT_PAUSED', event_type: 'UNKNOWN',
          source: 'event-log', reference: 'evt-oldpause-001', freshness: 'STALE',
        },
      ],
    },
  }).snapshot;
  assert.equal(historicalPause.pause_state, 'UNKNOWN', 'no global control evidence');
  assert.equal(historicalPause.rows[0].execution_evidence, 'VERIFIED_ACTIVITY');

  const currentPause = syntheticSnapshot({
    pause_control: {
      state: 'OBSERVED', count: 1,
      events: [{ at: ago(10), status: 'EXPLICIT_PAUSED', scope: 'GLOBAL', freshness: 'FRESH' }],
    },
  }).snapshot;
  assert.equal(currentPause.pause_state, 'EXPLICIT_PAUSED');

  const recovered = syntheticSnapshot({
    queue: { state: 'OBSERVED', count: 1, items: [queueItem({
      status: 'RUNNING', source_at: ago(10), freshness: 'FRESH',
    })] },
    events: {
      state: 'OBSERVED', count: 3,
      items: [
        {
          at: ago(10), task_id: TASK_A, task_token: TOKEN_A,
          status: 'GENERATING', event_type: 'TRACE_ACTIVITY_OBSERVED',
          source: 'minute-trace', reference: 'evt-recovered-01', freshness: 'FRESH',
        },
        {
          at: ago(60), task_id: TASK_A, task_token: TOKEN_A,
          status: 'EXPLICIT_PAUSED', event_type: 'UNKNOWN',
          source: 'event-log', reference: 'evt-pause-rec-01', freshness: 'FRESH',
        },
        {
          at: ago(900), task_id: TASK_A, task_token: TOKEN_A,
          status: 'PRE_CLICK_REFUSAL', event_type: 'CURSOR_BUILD_REFUSAL',
          source: 'event-log', reference: 'evt-refusal-001', freshness: 'STALE',
        },
      ],
    },
    status: {
      state: 'OBSERVED', count: 1,
      slots: [{
        task_id: TASK_A, task_token: TOKEN_A, source_at: ago(900), freshness: 'STALE',
        build_refusal: {
          source: 'CURSOR_BUILD_REFUSAL', observed_at: ago(900),
          reason: 'PRIMARY_CDP_VERIFY_FAILED', attempt: 'PRE_CLICK', no_retry: true,
          build_invocation_recorded: false, delivery: 'PRE_CLICK_REFUSAL_RECORDED',
        },
      }],
    },
  }).snapshot;
  assert.equal(recovered.pause_state, 'UNKNOWN', 'task-scoped signals cannot determine global pause');
  const recoveredRow = recovered.rows.find((r) => r.task_token === TOKEN_A);
  assert.equal(recoveredRow.build_refusal?.status, 'HISTORICAL_SUPERSEDED');
  assert.equal(recoveredRow.execution_evidence, 'VERIFIED_ACTIVITY');
});

test('missing version, full reread on reconnect and stable ID dedupe', () => {
  const baseEvent = {
    at: ago(20),
    task_id: TASK_A,
    task_token: TOKEN_A,
    status: 'GENERATING',
    event_type: 'TRACE_ACTIVITY_OBSERVED',
    source: 'minute-trace',
    freshness: 'FRESH',
  };
  const first = syntheticSnapshot({
    queue: { state: 'OBSERVED', count: 1, items: [queueItem()] },
    events: {
      state: 'OBSERVED',
      count: 2,
      items: [
        { ...baseEvent, reference: 'evt-stable-0000001' },
        { ...baseEvent, reference: 'evt-stable-0000001' },
      ],
    },
  }).snapshot;

  const offline = reconcileMalSnapshots(null, { ...first, connectivity: 'OFFLINE' }, { now: NOW });
  assert.equal(offline.version_state, 'VERSION_UNAVAILABLE');
  assert.equal(offline.full_reread, true);

  const reconciled = reconcileMalSnapshots(offline.snapshot, first, { now: NOW });
  assert.equal(reconciled.full_reread, true);
  assert.equal(reconciled.reconnect, true);
  assert.equal(reconciled.version_state, 'VERSION_UNAVAILABLE');
  assert.equal(reconciled.dedupe, 'STABLE_ID_DEDUPE');
  const stableRefs = reconciled.snapshot.rows.flatMap((r) => r.source_refs.filter((ref) => ref.id_stable));
  const ids = stableRefs.map((ref) => ref.ref);
  assert.equal(new Set(ids).size, ids.length);
});

test('unstable event IDs downgrade dedupe and sanitize sensitive output', () => {
  const { snapshot } = syntheticSnapshot({
    queue: { state: 'OBSERVED', count: 1, items: [queueItem({ project: 'Bearer secret-token value' })] },
    events: {
      state: 'OBSERVED',
      count: 1,
      items: [{
        at: ago(10),
        task_id: TASK_A,
        task_token: TOKEN_A,
        status: 'GENERATING',
        event_type: 'TRACE_ACTIVITY_OBSERVED',
        source: 'minute-trace',
        reference: 'C:\\Users\\secret\\raw.log',
        freshness: 'FRESH',
      }],
    },
  });
  const row = snapshot.rows[0];
  assert.equal(row.project, null);
  assert.ok(row.source_refs.every((ref) => ref.ref === null && ref.id_stable === false));
  const reconciled = reconcileMalSnapshots(null, snapshot, { now: NOW });
  assert.equal(reconciled.dedupe, 'DEDUP_UNAVAILABLE');
  assert.equal(reconciled.full_reread, true);
});

test('explicit runtime root verifies fixed modules and refuses arbitrary commands', () => {
  const offline = readMalSnapshot({ synthetic: false, now: NOW, environment: Object.create(null) });
  assert.equal(offline.connectivity, 'OFFLINE');
  assert.equal(offline.rows.length, 0);
  assert.ok(offline.warnings.length > 0);

  const injected = readMalSnapshot({
    now: NOW,
    environment: {},
    runtimeRoot: 'C:/synthetic/multiagent-loop',
    dataRoot: 'C:/synthetic/controller-loop',
    loadModule: (resolved) => {
      assert.ok(resolved.startsWith(path.resolve('C:/synthetic/multiagent-loop') + path.sep));
      if (resolved.endsWith('paths.js')) return { DATA_ROOT: 'C:/synthetic/controller-loop' };
      if (resolved.endsWith('control-queue.js'))
        return { readControlQueue: () => ({ state: 'UNKNOWN', count: 0, items: [] }) };
      if (resolved.endsWith('control-events.js'))
        return { readRecentControlEvents: () => ({ state: 'UNKNOWN', count: 0, items: [] }) };
      if (resolved.endsWith('control-run-summary.js'))
        return { readRunSummaries: () => ({ projects: [] }) };
      if (resolved.endsWith('control-task-log.js'))
        return { readControlTaskLogs: () => ({ state: 'UNKNOWN', tasks: [] }) };
      if (resolved.endsWith('control-status.js'))
        return { readDynamicSlots: () => ({ state: 'UNKNOWN', count: 0, slots: [] }) };
      throw new Error('UNEXPECTED_MODULE');
    },
  });
  assert.equal(injected.connectivity, 'ONLINE');
  assert.equal(injected.runtime.root_label, 'multiagent-loop');
  assert.equal(injected.runtime.commit, null);
  assert.ok(injected.warnings.includes('RUNTIME_COMMIT_UNVERIFIED'));
  assert.equal(SCHEMA_VERSION, 'litorbit.mal.readonly.v1');
  assert.equal(PINNED_RUNTIME, 'c2926806c9ecde99e08723674e4c1733743a1c46');
});

test('projects bounded sanitized communication evidence with strict task/run binding and dedupe', () => {
  const { snapshot } = syntheticSnapshot({
    queue: { state: 'OBSERVED', count: 1, items: [queueItem({ run_id: 'run-alpha' })] },
    events: {
      state: 'OBSERVED',
      count: 6,
      items: [
        {
          at: ago(15),
          task_id: TASK_A,
          task_token: TOKEN_A,
          run_id: 'run-alpha',
          source: 'dispatcher',
          event_type: 'CONTROL_DISPATCH',
          reference: 'evt-comm-alpha-0001',
          id_stable: true,
          conversation_id: 'conv-alpha-01',
          generation_id: 'gen-alpha-01',
          receiver_stage: 'INBOX',
          executor: 'codex-worker',
          target_thread_id: 'thread-alpha-01',
          target_thread_source: 'dispatch-target',
          send_state: 'SENT',
          delivery_state: 'DELIVERED',
          recipient_received: true,
          recipient_processed: false,
          recipient_processed_explicit: true,
          prompt: 'MUST_NOT_LEAK',
          message: 'RAW_BODY_MUST_NOT_LEAK',
        },
        {
          at: ago(10),
          task_id: TASK_A,
          task_token: TOKEN_A,
          run_id: 'run-alpha',
          source: 'dispatcher',
          event_type: 'CONTROL_DISPATCH',
          reference: 'evt-comm-alpha-0001',
          id_stable: true,
          send_state: 'SENT',
          delivery_state: 'DELIVERED',
          recipient_received: true,
          recipient_processed: true,
        },
        {
          at: ago(20),
          task_id: TASK_A,
          task_token: TOKEN_A,
          run_id: 'run-beta',
          source: 'dispatcher',
          event_type: 'CONTROL_DISPATCH',
          reference: 'evt-comm-wrongrun-1',
          id_stable: true,
          send_state: 'SENT',
        },
        {
          at: ago(30),
          task_id: TASK_A,
          task_token: TOKEN_A,
          run_id: 'run-alpha',
          source: 'C:\\secret\\dispatcher.log',
          event_type: 'CONTROL_DISPATCH',
          reference: 'C:\\secret\\raw.log',
          conversation_id: 'Bearer secret-token',
          target_thread_id: '../escape/path',
          target_thread_source: 'D:\\private\\state',
          send_state: 'SENT',
          delivery_state: null,
        },
      ],
    },
  });

  const row = snapshot.rows.find((r) => r.task_token === TOKEN_A);
  assert.ok(row);
  assert.equal(row.execution_evidence, 'UNKNOWN');
  assert.ok(Array.isArray(row.communication_events));
  assert.equal(row.communication_events.length, 3);
  assert.ok(row.communication_events.length <= LIMITS.maxCommunicationEvents);
  assert.ok(row.communication_events.every((ev) => ev.run_id === 'run-alpha'));

  const first = row.communication_events[0];
  assert.equal(first.reference, 'evt-comm-alpha-0001');
  assert.equal(first.reference_hint, 'evt-comm-alpha-0001');
  assert.equal(first.id_stable, true);
  assert.equal(first.recipient_received, true);
  assert.equal(first.recipient_processed, true);
  assert.equal('prompt' in first, false);
  assert.equal('message' in first, false);

  const sanitized = row.communication_events.find((ev) => ev.id_stable === false);
  assert.ok(sanitized);
  assert.equal(sanitized.reference, null);
  assert.equal(sanitized.reference_hint, null);
  assert.equal(sanitized.source, null);
  assert.equal(sanitized.conversation_id, null);
  assert.equal(sanitized.target_thread_id, null);
  assert.equal(sanitized.target_thread_source, null);
  assert.equal(sanitized.recipient_received, null);
  assert.equal(sanitized.recipient_processed, null);
});

test('filters generic task_receipt records without communication evidence and retains source/timestamp when valid', () => {
  const genericReceipts = Array.from({ length: 26 }, (_, i) => ({
    at: ago(600 + i),
    task_id: TASK_A,
    task_token: TOKEN_A,
    run_id: 'run-alpha',
    source: 'dispatcher',
    event_type: 'task_receipt',
    reference: 'receipt-filename-' + String(i).padStart(2, '0') + '.json',
    recipient_received: false,
    recipient_processed: false,
  }));
  const validEvent = {
    at: ago(25),
    task_id: TASK_A,
    task_token: TOKEN_A,
    run_id: 'run-alpha',
    source: 'dispatcher',
    event_type: 'task_receipt',
    reference: 'evt-valid-filename-01.json',
    send_state: 'SENT',
    recipient_received: true,
    recipient_processed: false,
  };
  const { snapshot } = syntheticSnapshot({
    queue: { state: 'OBSERVED', count: 1, items: [queueItem({ run_id: 'run-alpha' })] },
    events: {
      state: 'OBSERVED',
      count: genericReceipts.length + 1,
      items: [...genericReceipts, validEvent],
    },
  });
  const row = snapshot.rows.find((r) => r.task_token === TOKEN_A);
  assert.ok(row);
  assert.equal(row.communication_events.length, 1);
  const kept = row.communication_events[0];
  assert.equal(kept.source, 'dispatcher');
  assert.equal(kept.at, ago(25));
  assert.equal(kept.reference, null);
  assert.equal(kept.reference_hint, 'evt-valid-filename-01.json');
  assert.equal(kept.id_stable, false);
  assert.equal(kept.recipient_received, true);
  assert.equal(kept.recipient_processed, null);
  assert.equal(kept.recipient_processed_explicit, false);
});

test('reference shape alone never proves stability and bare false never coerces unknown to false', () => {
  const { snapshot } = syntheticSnapshot({
    queue: { state: 'OBSERVED', count: 1, items: [queueItem({ run_id: 'run-alpha' })] },
    events: {
      state: 'OBSERVED',
      count: 3,
      items: [
        {
          at: ago(30),
          task_id: TASK_A,
          task_token: TOKEN_A,
          run_id: 'run-alpha',
          source: 'dispatcher',
          event_type: 'CONTROL_DISPATCH',
          reference: 'evt-looks-stable-0001',
          send_state: 'SENT',
          recipient_received: false,
          recipient_processed: false,
        },
        {
          at: ago(20),
          task_id: TASK_A,
          task_token: TOKEN_A,
          run_id: 'run-alpha',
          source: 'dispatcher',
          event_type: 'CONTROL_DISPATCH',
          reference: 'evt-looks-stable-0001',
          send_state: 'SENT',
          recipient_received: false,
          recipient_received_explicit: true,
          recipient_processed: false,
          recipient_processed_explicit: true,
        },
      ],
    },
  });
  const row = snapshot.rows.find((r) => r.task_token === TOKEN_A);
  assert.ok(row);
  assert.equal(row.communication_events.length, 2, 'duplicates must not be deduped without explicit stability marker');
  assert.ok(row.communication_events.every((ev) => ev.id_stable === false && ev.reference === null));
  assert.ok(row.communication_events.every((ev) => ev.reference_hint === 'evt-looks-stable-0001'));

  const bareFalse = row.communication_events.find((ev) => ev.at === ago(30));
  assert.equal(bareFalse.recipient_received, null);
  assert.equal(bareFalse.recipient_received_explicit, false);
  assert.equal(bareFalse.recipient_processed, null);
  assert.equal(bareFalse.recipient_processed_explicit, false);

  const explicitNegative = row.communication_events.find((ev) => ev.at === ago(20));
  assert.equal(explicitNegative.recipient_received, false);
  assert.equal(explicitNegative.recipient_received_explicit, true);
  assert.equal(explicitNegative.recipient_processed, false);
  assert.equal(explicitNegative.recipient_processed_explicit, true);
});

test('bounds communication_events per task to LIMITS.maxCommunicationEvents', () => {
  const manyEvents = Array.from({ length: 20 }, (_, i) => ({
    at: ago(i + 1),
    task_id: TASK_A,
    task_token: TOKEN_A,
    run_id: 'run-alpha',
    source: 'dispatcher',
    event_type: 'CONTROL_DISPATCH',
    reference: 'evt-comm-bound-' + String(i).padStart(4, '0'),
    id_stable: true,
    send_state: 'SENT',
  }));
  const { snapshot } = syntheticSnapshot({
    queue: { state: 'OBSERVED', count: 1, items: [queueItem({ run_id: 'run-alpha' })] },
    events: { state: 'OBSERVED', count: manyEvents.length, items: manyEvents },
  });
  const row = snapshot.rows.find((r) => r.task_token === TOKEN_A);
  assert.ok(row);
  assert.equal(row.communication_events.length, LIMITS.maxCommunicationEvents);
});

test('real read-only entry verification when runtime is explicitly configured', { timeout: 30000 }, (t) => {
  const runtimeRoot = process.env.LITORBIT_MAL_RUNTIME_ROOT;
  const dataRoot = process.env.CONTROLLER_LOOP_ROOT;
  if (!runtimeRoot || !dataRoot) {
    t.skip('SKIP: LITORBIT_MAL_RUNTIME_ROOT / CONTROLLER_LOOP_ROOT not explicitly set; real normal/blocked evidence UNKNOWN');
    return;
  }
  const snapshot = readMalSnapshot({ runtimeRoot, dataRoot, runtimeCommit: process.env.LITORBIT_MAL_RUNTIME_COMMIT || undefined });
  if (snapshot.connectivity !== 'ONLINE') {
    t.skip(`SKIP: real read-only entry unavailable (${snapshot.warnings.join(',')}); real normal/blocked evidence UNKNOWN`);
    return;
  }
  assert.equal(snapshot.consistency, 'BEST_EFFORT');
  assert.equal(snapshot.source_version, null);
  assert.ok(snapshot.rows.length <= LIMITS.maxRows);
  assert.ok(snapshot.observed_at && snapshot.snapshot_id);
  for (const row of snapshot.rows) {
    assert.ok((row.source_refs || []).length <= LIMITS.maxSourceRefs);
    assert.ok((row.history || []).length <= LIMITS.maxHistory);
  }
  const freshRunning = snapshot.rows.filter((r) => r.freshness === 'FRESH' && r.queue_bucket === 'RUNNING');
  const freshBlocked = snapshot.rows.filter((r) => r.blocker && r.freshness === 'FRESH');
  console.log('REAL_READONLY_EVIDENCE=' + JSON.stringify({
    connectivity: snapshot.connectivity,
    runtime_commit: snapshot.runtime.commit,
    counts: snapshot.counts,
    freshness: snapshot.freshness,
    execution_evidence: snapshot.execution_evidence,
    pause_state: snapshot.pause_state,
    fresh_running_rows: freshRunning.length,
    fresh_blocked_rows: freshBlocked.length,
    normal_example: freshRunning.length ? 'FRESH_VERIFIED' : 'UNKNOWN',
    blocked_example: freshBlocked.length ? 'FRESH_VERIFIED' : 'UNKNOWN',
  }));
});
