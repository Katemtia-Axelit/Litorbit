'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  SCHEMA_VERSION,
  FRESHNESS_MS,
  PINNED_RUNTIME,
  KNOWN_SOURCE_GAPS,
  readLiveMalSnapshot,
  reconcileMalSnapshots,
} = require('../ui/mal-readonly-bridge.cjs');

const NOW = Date.parse('2026-12-30T12:00:00.000Z');
const TOKEN_A = 'TEST_TASK_ALPHA_20261230_120000';
const TASK_A = 'TEST-TASK-ALPHA-20261230-120000';
const TOKEN_B = 'TEST_TASK_BETA_20261230_120000';
const TASK_B = 'TEST-TASK-BETA-20261230-120000';

function ago(seconds) {
  return new Date(NOW - seconds * 1000).toISOString();
}

function ahead(seconds) {
  return new Date(NOW + seconds * 1000).toISOString();
}

function makeTempDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `litorbit-mal-ro-${tag}-`));
}

function createTempRuntimeTree(runtimeDir, dataDir, fixtureMode = 'normal') {
  fs.mkdirSync(path.join(runtimeDir, 'src', 'core'), { recursive: true });
  fs.mkdirSync(path.join(runtimeDir, 'src', 'viz', 'gui'), { recursive: true });

  fs.writeFileSync(
    path.join(runtimeDir, 'src', 'core', 'paths.js'),
    `'use strict';\nmodule.exports = { DATA_ROOT: ${JSON.stringify(dataDir)} };\n`
  );

  const queueBody =
    fixtureMode === 'blocked'
      ? `module.exports = { readControlQueue: (opts) => ({ state: 'OBSERVED', count: 1, items: [{ project: 'TempBlockedProj', task_id: '${TASK_B}', task_token: '${TOKEN_B}', run_id: 'run-blocked', worker_id: 'worker-b', queue_bucket: 'WAITING', phase: 'HUMAN_REVIEW', status: 'WAITING_FOR_ANSWER', source: 'state/synthetic', source_at: new Date(opts.now - 45000).toISOString(), freshness: 'FRESH', next_run: { state: 'UNKNOWN', at: null, source: null } }] }) };\n`
      : `module.exports = { readControlQueue: (opts) => ({ state: 'OBSERVED', count: 1, items: [{ project: 'TempNormProj', task_id: '${TASK_A}', task_token: '${TOKEN_A}', run_id: 'run-norm', worker_id: 'worker-a', queue_bucket: 'RUNNING', phase: 'BUILD_SUBMITTED', status: 'RUNNING', source: 'state/synthetic', source_at: new Date(opts.now - 10000).toISOString(), freshness: 'FRESH', next_run: { state: 'EVIDENCED', at: new Date(opts.now + 60000).toISOString(), source: 'dispatch.next_run' } }] }) };\n`;

  const eventsBody =
    fixtureMode === 'blocked'
      ? `module.exports = { readRecentControlEvents: (opts) => ({ state: 'OBSERVED', count: 1, items: [{ at: new Date(opts.now - 45000).toISOString(), task_id: '${TASK_B}', task_token: '${TOKEN_B}', status: 'WAITING_FOR_ANSWER', event_type: 'HUMAN_ACTION_REQUIRED', source: 'dispatcher', reference: 'evt-temp-blk-0001', freshness: 'FRESH' }] }) };\n`
      : `module.exports = { readRecentControlEvents: (opts) => ({ state: 'OBSERVED', count: 1, items: [{ at: new Date(opts.now - 10000).toISOString(), task_id: '${TASK_A}', task_token: '${TOKEN_A}', status: 'GENERATING', event_type: 'TRACE_ACTIVITY_OBSERVED', source: 'minute-trace', reference: 'evt-temp-norm-001', freshness: 'FRESH' }] }) };\n`;

  fs.writeFileSync(path.join(runtimeDir, 'src', 'viz', 'gui', 'control-queue.js'), queueBody);
  fs.writeFileSync(path.join(runtimeDir, 'src', 'viz', 'gui', 'control-events.js'), eventsBody);
  fs.writeFileSync(
    path.join(runtimeDir, 'src', 'viz', 'gui', 'control-run-summary.js'),
    `module.exports = { readRunSummaries: () => ({ projects: [] }) };\n`
  );
  fs.writeFileSync(
    path.join(runtimeDir, 'src', 'viz', 'gui', 'control-task-log.js'),
    `module.exports = { readControlTaskLogs: () => ({ state: 'UNKNOWN', tasks: [] }) };\n`
  );
  fs.writeFileSync(
    path.join(runtimeDir, 'src', 'viz', 'gui', 'control-status.js'),
    `module.exports = { readDynamicSlots: () => ({ state: 'OBSERVED', count: 0, slots: [] }) };\n`
  );
}

function syntheticProjections(data = {}) {
  return {
    queue: () => data.queue || { state: 'OBSERVED', count: 0, items: [] },
    events: () => data.events || { state: 'OBSERVED', count: 0, items: [] },
    runSummaries: () => data.runSummaries || { projects: [] },
    taskLogs: () => data.taskLogs || { state: 'UNKNOWN', tasks: [] },
    status: () => data.status || { state: 'OBSERVED', count: 0, slots: [] },
  };
}

test('requires explicit config, schema version, and supported runtimeCommit without inventing data', () => {
  const noVer = readLiveMalSnapshot({ now: NOW });
  assert.equal(noVer.connectivity, 'OFFLINE');
  assert.equal(noVer.freshness, 'UNKNOWN');
  assert.equal(noVer.consistency, 'BEST_EFFORT');
  assert.ok(noVer.warnings.includes('EXPECTED_VERSION_REQUIRED'));
  assert.equal(KNOWN_SOURCE_GAPS.length, 2);

  const badVer = readLiveMalSnapshot({ expectedVersion: 'v999', now: NOW });
  assert.equal(badVer.connectivity, 'OFFLINE');
  assert.ok(badVer.warnings.includes('VERSION_MISMATCH'));

  const noRuntime = readLiveMalSnapshot({ expectedVersion: SCHEMA_VERSION, now: NOW });
  assert.equal(noRuntime.connectivity, 'OFFLINE');
  assert.equal(noRuntime.freshness, 'UNKNOWN');
  assert.ok(noRuntime.warnings.includes('RUNTIME_ROOT_NOT_CONFIGURED'));

  const runtimeDir = makeTempDir('rt-missing-data');
  const dataDir = makeTempDir('data-unsupported');
  try {
    const noData = readLiveMalSnapshot({
      expectedVersion: SCHEMA_VERSION,
      runtimeRoot: runtimeDir,
      now: NOW,
    });
    assert.equal(noData.connectivity, 'OFFLINE');
    assert.ok(noData.warnings.includes('DATA_ROOT_NOT_CONFIGURED'));

    const badCommit = readLiveMalSnapshot({
      expectedVersion: SCHEMA_VERSION,
      runtimeRoot: runtimeDir,
      dataRoot: dataDir,
      runtimeCommit: '0000000000000000000000000000000000000000',
      now: NOW,
    });
    assert.equal(badCommit.connectivity, 'OFFLINE');
    assert.ok(badCommit.warnings.includes('RUNTIME_COMMIT_UNSUPPORTED'));
  } finally {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('projects normal fresh activity and blocked human action via integrations/mal-readonly.cjs', () => {
  const normal = readLiveMalSnapshot({
    expectedVersion: SCHEMA_VERSION,
    synthetic: true,
    now: NOW,
    projections: syntheticProjections({
      queue: {
        state: 'OBSERVED',
        count: 1,
        items: [
          {
            project: 'Litorbit',
            task_id: TASK_A,
            task_token: TOKEN_A,
            run_id: 'run-alpha',
            worker_id: 'worker-alpha',
            queue_bucket: 'RUNNING',
            phase: 'BUILD_SUBMITTED',
            status: 'RUNNING',
            source: 'state/synthetic',
            source_at: ago(15),
            freshness: 'FRESH',
            next_run: { state: 'EVIDENCED', at: ahead(120), source: 'dispatch.next_run' },
          },
        ],
      },
      events: {
        state: 'OBSERVED',
        count: 1,
        items: [
          {
            at: ago(10),
            task_id: TASK_A,
            task_token: TOKEN_A,
            status: 'GENERATING',
            event_type: 'TRACE_ACTIVITY_OBSERVED',
            source: 'minute-trace',
            reference: 'evt-alpha-00000001',
            freshness: 'FRESH',
          },
        ],
      },
    }),
  });

  assert.equal(normal.readonly, true);
  assert.equal(normal.sourceMode, 'SYNTHETIC');
  assert.equal(normal.connectivity, 'ONLINE');
  assert.equal(normal.freshness, 'FRESH');
  assert.equal(normal.executionEvidence, 'VERIFIED_ACTIVITY');
  assert.equal(normal.lease.proofOfExecution, false);
  assert.equal(normal.inbox.proofOfExecution, false);
  assert.equal(normal.decision.proofOfExecution, false);
  assert.equal(normal.rows.length, 1);
  assert.equal(normal.rows[0].project, 'Litorbit');
  assert.equal(normal.rows[0].nextRun.state, 'EVIDENCED');
  assert.equal(normal.rows[0].worker.role, 'IDENTITY_ONLY_NOT_EXECUTION_PROOF');

  const blocked = readLiveMalSnapshot({
    expectedVersion: SCHEMA_VERSION,
    synthetic: true,
    now: NOW,
    projections: syntheticProjections({
      queue: {
        state: 'OBSERVED',
        count: 1,
        items: [
          {
            project: 'BlockedProj',
            task_id: TASK_B,
            task_token: TOKEN_B,
            queue_bucket: 'WAITING',
            phase: 'HUMAN_REVIEW',
            status: 'WAITING_FOR_ANSWER',
            source: 'state/synthetic',
            source_at: ago(90),
            freshness: 'FRESH',
            next_run: { state: 'UNKNOWN', at: null, source: null },
          },
        ],
      },
      events: {
        state: 'OBSERVED',
        count: 1,
        items: [
          {
            at: ago(90),
            task_id: TASK_B,
            task_token: TOKEN_B,
            status: 'WAITING_FOR_ANSWER',
            event_type: 'HUMAN_ACTION_REQUIRED',
            source: 'dispatcher',
            reference: 'evt-blocked-000001',
            freshness: 'FRESH',
          },
        ],
      },
    }),
  });

  assert.equal(blocked.connectivity, 'ONLINE');
  assert.equal(blocked.executionEvidence, 'UNKNOWN');
  assert.equal(blocked.rows[0].blocker.code, 'WAITING_FOR_ANSWER');
  assert.equal(blocked.rows[0].blocker.waitDurationMs, 90000);
  assert.equal(blocked.rows[0].blocker.needsUser, true);
  assert.equal(blocked.rows[0].blocker.explicitHumanAction, 'HUMAN_ACTION_REQUIRED');
  assert.equal(blocked.rows[0].nextRun.state, 'UNKNOWN');
});

test('historical build refusal does not override later verified execution and non-execution signals stay separate', () => {
  const view = readLiveMalSnapshot({
    expectedVersion: SCHEMA_VERSION,
    synthetic: true,
    now: NOW,
    projections: syntheticProjections({
      queue: {
        state: 'OBSERVED',
        count: 1,
        items: [
          {
            project: 'RecoveredProj',
            task_id: TASK_A,
            task_token: TOKEN_A,
            queue_bucket: 'RUNNING',
            phase: 'BUILD_SUBMITTED',
            status: 'RUNNING',
            source: 'state/synthetic',
            source_at: ago(10),
            freshness: 'FRESH',
          },
        ],
      },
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
            reference: 'evt-exec-00000001',
            freshness: 'FRESH',
          },
          {
            at: ago(600),
            task_id: TASK_A,
            task_token: TOKEN_A,
            status: 'PRE_CLICK_REFUSAL',
            event_type: 'CURSOR_BUILD_REFUSAL',
            source: 'event-log',
            reference: 'evt-refusal-000001',
            freshness: 'STALE',
          },
        ],
      },
      status: {
        state: 'OBSERVED',
        count: 1,
        slots: [
          {
            task_id: TASK_A,
            task_token: TOKEN_A,
            phase: 'PLAN_SUBMITTED',
            source_at: ago(600),
            freshness: 'STALE',
            build_refusal: {
              observed_at: ago(600),
              reason: 'PRIMARY_CDP_VERIFY_FAILED',
              attempt: 'PRE_CLICK',
              no_retry: true,
              build_invocation_recorded: true,
              delivery: 'PRE_CLICK_REFUSAL_RECORDED',
            },
          },
        ],
      },
    }),
  });

  const row = view.rows[0];
  assert.equal(row.executionEvidence, 'VERIFIED_ACTIVITY');
  assert.equal(row.phase, 'GENERATING');
  assert.equal(row.buildRefusal.status, 'HISTORICAL_SUPERSEDED');
  assert.equal(row.history[0].kind, 'BUILD_REFUSAL');

  // Delivery / dispatch / lease without execution trace must remain UNKNOWN.
  const deliveryOnly = readLiveMalSnapshot({
    expectedVersion: SCHEMA_VERSION,
    synthetic: true,
    now: NOW,
    projections: syntheticProjections({
      queue: {
        state: 'OBSERVED',
        count: 1,
        items: [
          {
            project: 'DeliveryOnlyProj',
            task_id: TASK_B,
            task_token: TOKEN_B,
            worker_id: 'worker-b',
            queue_bucket: 'READY',
            phase: 'BUILD_SUBMITTED',
            status: 'RECIPIENT_RECEIVED',
            source: 'dispatcher',
            source_at: ago(5),
            freshness: 'FRESH',
          },
        ],
      },
      events: {
        state: 'OBSERVED',
        count: 1,
        items: [
          {
            at: ago(5),
            task_id: TASK_B,
            task_token: TOKEN_B,
            status: 'RECIPIENT_RECEIVED',
            event_type: 'BUILD_SUBMITTED',
            source: 'dispatcher',
            reference: 'evt-deliv-000001',
            freshness: 'FRESH',
          },
        ],
      },
    }),
  });
  assert.equal(deliveryOnly.executionEvidence, 'UNKNOWN');
  assert.equal(deliveryOnly.rows[0].executionEvidence, 'UNKNOWN');
  assert.equal(deliveryOnly.lease.proofOfExecution, false);
  assert.equal(deliveryOnly.inbox.proofOfExecution, false);
});

test('missing or untrusted observed_activity source or terminal activity_kind cannot prove execution', () => {
  const mkSnapshot = (observedActivity) => ({
    schema_version: SCHEMA_VERSION,
    snapshot_id: 'snap-untrusted-source',
    consistency: 'BEST_EFFORT',
    source_version: null,
    observed_at: new Date(NOW).toISOString(),
    runtime: { root_label: 'SYNTHETIC', commit: null, data_root_source: 'SYNTHETIC_INJECTED' },
    connectivity: 'ONLINE',
    pause_state: 'UNKNOWN',
    freshness: 'FRESH',
    execution_evidence: 'VERIFIED_ACTIVITY',
    counts: { queue: 1, events: 1, runSummaries: 0, taskLogs: 0, slots: 0, rows: 1, truncated: false },
    source_projections: { queue: 'OBSERVED' },
    rows: [
      {
        key: `B:${TOKEN_A}|${TASK_A}`,
        project: 'UntrustedSourceProj',
        task_id: TASK_A,
        task_token: TOKEN_A,
        run_id: 'run-untrusted',
        phase: 'GENERATING',
        status: 'RUNNING',
        queue_bucket: 'RUNNING',
        source: 'state/synthetic',
        source_at: ago(10),
        freshness: 'FRESH',
        next_run: { state: 'UNKNOWN', at: null, source: null },
        blocker: null,
        execution_evidence: 'VERIFIED_ACTIVITY',
        observed_activity: observedActivity,
        worker: { worker_id: 'worker-a', registered_target: true, lease_state: 'ACTIVE', role: 'IDENTITY_ONLY_NOT_EXECUTION_PROOF' },
        build_refusal: null,
        history: [],
        source_refs: [],
      },
    ],
    warnings: [],
  });

  for (const badActivity of [
    { source: '', at: ago(10), evidence: 'GENERATING', activity_kind: 'CURRENT_EXECUTION' },
    { at: ago(10), evidence: 'GENERATING', activity_kind: 'CURRENT_EXECUTION' },
    { source: 'dispatcher', at: ago(10), evidence: 'GENERATING', activity_kind: 'CURRENT_EXECUTION' },
    { source: 'unknown-source', at: ago(10), evidence: 'GENERATING', activity_kind: 'CURRENT_EXECUTION' },
    { source: 'minute-trace', at: ago(10), evidence: 'GENERATING', activity_kind: 'TERMINAL_HISTORY' },
    { source: 'minute-trace', at: ago(240), evidence: 'GENERATING', activity_kind: 'CURRENT_EXECUTION' },
  ]) {
    const view = readLiveMalSnapshot({
      expectedVersion: SCHEMA_VERSION,
      synthetic: true,
      now: NOW,
      snapshot: mkSnapshot(badActivity),
    });
    assert.equal(view.executionEvidence, 'UNKNOWN');
    assert.equal(view.rows[0].executionEvidence, 'UNKNOWN');
    assert.equal(view.rows[0].observedActivity, null);
  }
});

test('retains STALE rows on disconnect and reconciles reconnect cleanly', () => {
  const online = readLiveMalSnapshot({
    expectedVersion: SCHEMA_VERSION,
    synthetic: true,
    now: NOW,
    projections: syntheticProjections({
      queue: {
        state: 'OBSERVED',
        count: 1,
        items: [
          {
            project: 'StaleTestProj',
            task_id: TASK_A,
            task_token: TOKEN_A,
            phase: 'GENERATING',
            source: 'minute-trace',
            source_at: ago(15),
            freshness: 'FRESH',
          },
        ],
      },
      events: {
        state: 'OBSERVED',
        count: 1,
        items: [
          {
            at: ago(15),
            task_id: TASK_A,
            task_token: TOKEN_A,
            status: 'GENERATING',
            event_type: 'TRACE_ACTIVITY_OBSERVED',
            source: 'minute-trace',
            reference: 'evt-stale-000001',
            freshness: 'FRESH',
          },
        ],
      },
    }),
  });
  assert.equal(online.connectivity, 'ONLINE');
  assert.equal(online.freshness, 'FRESH');

  const disconnected = readLiveMalSnapshot({
    expectedVersion: SCHEMA_VERSION,
    runtimeRoot: null,
    dataRoot: null,
    previousSnapshot: online,
    now: NOW + FRESHNESS_MS + 1000,
  });
  assert.equal(disconnected.connectivity, 'OFFLINE');
  assert.equal(disconnected.freshness, 'STALE');
  assert.equal(disconnected.staleRetained, true);
  assert.equal(disconnected.executionEvidence, 'UNKNOWN');
  assert.equal(disconnected.rows.length, 1);
  assert.equal(disconnected.rows[0].freshness, 'STALE');
  assert.equal(disconnected.rows[0].executionEvidence, 'UNKNOWN');
  assert.ok(disconnected.warnings.includes('STALE_SNAPSHOT_RETAINED'));

  // Reconnect via reconcileMalSnapshots restores ONLINE and marks reconnect=true.
  const reconnected = readLiveMalSnapshot({
    expectedVersion: SCHEMA_VERSION,
    synthetic: true,
    previousSnapshot: disconnected,
    now: NOW + FRESHNESS_MS + 5000,
    projections: syntheticProjections({
      queue: {
        state: 'OBSERVED',
        count: 1,
        items: [
          {
            project: 'StaleTestProj',
            task_id: TASK_A,
            task_token: TOKEN_A,
            phase: 'GENERATING',
            source: 'minute-trace',
            source_at: new Date(NOW + FRESHNESS_MS + 3000).toISOString(),
            freshness: 'FRESH',
          },
        ],
      },
    }),
  });
  assert.equal(reconnected.connectivity, 'ONLINE');
  assert.equal(reconnected.staleRetained, false);
  assert.equal(reconnected.reconciliation.reconnect, true);
  assert.equal(reconcileMalSnapshots.name, 'reconcileMalSnapshots');
});

test('reads tempfile fixed-module runtime tree without writing to runtime or data roots', () => {
  const runtimeDir = makeTempDir('rt-live');
  const dataDir = makeTempDir('data-live');
  try {
    createTempRuntimeTree(runtimeDir, dataDir, 'normal');
    const view = readLiveMalSnapshot({
      expectedVersion: SCHEMA_VERSION,
      runtimeRoot: runtimeDir,
      dataRoot: dataDir,
      runtimeCommit: PINNED_RUNTIME,
      now: NOW,
    });
    assert.equal(view.connectivity, 'ONLINE');
    assert.equal(view.sourceMode, 'REAL_READONLY');
    assert.equal(view.runtime.commit, PINNED_RUNTIME);
    assert.equal(view.rows.length, 1);
    assert.equal(view.rows[0].project, 'TempNormProj');
    assert.equal(view.rows[0].executionEvidence, 'VERIFIED_ACTIVITY');
    assert.deepEqual(fs.readdirSync(dataDir), []);
  } finally {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('real read-only aggregation check when runtimeRoot and dataRoot are explicitly configured', (t) => {
  const runtimeRoot = process.env.LITORBIT_MAL_RUNTIME_ROOT;
  const dataRoot = process.env.CONTROLLER_LOOP_ROOT;
  if (!runtimeRoot || !dataRoot) {
    t.skip('SKIP: LITORBIT_MAL_RUNTIME_ROOT / CONTROLLER_LOOP_ROOT not set; real aggregation UNKNOWN');
    return;
  }
  const view = readLiveMalSnapshot({
    expectedVersion: SCHEMA_VERSION,
    runtimeRoot,
    dataRoot,
    runtimeCommit: process.env.LITORBIT_MAL_RUNTIME_COMMIT || undefined,
    environment: process.env,
  });
  if (view.connectivity !== 'ONLINE') {
    t.skip(`SKIP: real read-only source OFFLINE (${view.warnings.join(',')}); real aggregation UNKNOWN`);
    return;
  }
  assert.equal(view.sourceMode, 'REAL_READONLY');
  assert.equal(view.consistency, 'BEST_EFFORT');
  assert.ok(view.rows.length <= 25);
});
