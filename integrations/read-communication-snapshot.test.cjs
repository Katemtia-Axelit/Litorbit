'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const {
  MAX_ROWS,
  MAX_COMM_EVENTS,
  sanitizeSnapshotForBridge,
  readCommunicationSnapshot,
} = require('./read-communication-snapshot.cjs');

const NOW = Date.parse('2027-01-02T02:30:00.000Z');
const SCRIPT_PATH = path.join(__dirname, 'read-communication-snapshot.cjs');

function makeProjections(events) {
  return {
    queue: () => ({
      state: 'OBSERVED',
      count: 1,
      items: [{
        task_token: 'TOKEN_SYNTH_0001',
        task_id: 'TASK-SYNTH-0001',
        run_id: 'run-synth-01',
        project: 'synthetic-app',
        phase: 'BUILD_SUBMITTED',
        status: 'RUNNING',
        source: 'queue',
        source_at: new Date(NOW - 10000).toISOString(),
        freshness: 'FRESH',
      }],
    }),
    events: () => ({
      state: 'OBSERVED',
      count: events.length,
      items: events,
    }),
    runSummaries: () => ({ projects: [] }),
    taskLogs: () => ({ state: 'UNKNOWN', tasks: [] }),
    status: () => ({ state: 'UNKNOWN', count: 0, slots: [] }),
  };
}

test('returns safe OFFLINE snapshot when explicit env vars are missing', () => {
  const noRuntime = readCommunicationSnapshot({ environment: {}, now: NOW });
  assert.equal(noRuntime.connectivity, 'OFFLINE');
  assert.deepEqual(noRuntime.rows, []);
  assert.deepEqual(noRuntime.warnings, ['RUNTIME_ROOT_NOT_CONFIGURED']);

  const noData = readCommunicationSnapshot({
    environment: { LITORBIT_MAL_RUNTIME_ROOT: 'C:\\secret\\runtime' },
    now: NOW,
  });
  assert.equal(noData.connectivity, 'OFFLINE');
  assert.deepEqual(noData.rows, []);
  assert.deepEqual(noData.warnings, ['DATA_ROOT_NOT_CONFIGURED']);
  assert.equal(JSON.stringify(noData).includes('secret'), false);
});

test('sanitizes synthetic snapshot to bounded communication fields and strips prompt/body', () => {
  const snap = readCommunicationSnapshot({
    synthetic: true,
    now: NOW,
    runtimeRootLabel: 'SYNTHETIC',
    projections: makeProjections([
      {
        at: new Date(NOW - 5000).toISOString(),
        task_token: 'TOKEN_SYNTH_0001',
        task_id: 'TASK-SYNTH-0001',
        run_id: 'run-synth-01',
        source: 'dispatcher',
        event_type: 'CONTROL_DISPATCH',
        reference: 'evt-synth-00000001',
        id_stable: true,
        conversation_id: 'conv-synth-01',
        generation_id: 'gen-synth-01',
        receiver_stage: 'INBOX',
        executor: 'codex-worker',
        target_thread_id: 'thread-target-01',
        target_thread_source: 'dispatch-target',
        send_state: 'SENT',
        delivery_state: 'DELIVERED',
        recipient_received: true,
        recipient_processed: false,
        recipient_processed_explicit: true,
        prompt: 'PRIVATE_PROMPT_MUST_NOT_LEAK',
        message: 'PRIVATE_BODY_MUST_NOT_LEAK',
      },
      {
        at: new Date(NOW - 4000).toISOString(),
        task_token: 'TOKEN_SYNTH_0001',
        task_id: 'TASK-SYNTH-0001',
        run_id: 'run-synth-01',
        source: 'C:\\private\\path\\log.json',
        event_type: 'CONTROL_DISPATCH',
        reference: 'evt-synth-00000002',
        id_stable: false,
        send_state: 'NOT_SUBMITTED',
        delivery_state: null,
        recipient_received: false,
        recipient_processed: false,
      },
    ]),
  });

  assert.equal(snap.connectivity, 'ONLINE');
  assert.equal(snap.rows.length, 1);
  const events = snap.rows[0].communication_events;
  assert.equal(events.length, 2);

  // Upstream projection orders newest first; locate events by stable reference or timestamp.
  const stableEvent = events.find((ev) => ev.reference === 'evt-synth-00000001');
  const unstableEvent = events.find((ev) => ev.at === new Date(NOW - 4000).toISOString());
  assert.ok(stableEvent, 'expected event with stable reference evt-synth-00000001');
  assert.ok(unstableEvent, 'expected event with timestamp NOW - 4000ms');
  assert.notEqual(stableEvent, unstableEvent);

  assert.equal(stableEvent.recipient_received, true);
  assert.equal(stableEvent.recipient_processed, false);
  assert.equal(stableEvent.recipient_processed_explicit, true);
  assert.equal(unstableEvent.source, null);
  assert.equal(unstableEvent.id_stable, false);
  assert.equal(unstableEvent.reference, null);
  assert.equal(unstableEvent.recipient_received, null);
  assert.equal(unstableEvent.recipient_processed, null);
  assert.equal(unstableEvent.recipient_processed_explicit, false);

  const raw = JSON.stringify(snap);
  assert.equal(raw.includes('PRIVATE_PROMPT_MUST_NOT_LEAK'), false);
  assert.equal(raw.includes('PRIVATE_BODY_MUST_NOT_LEAK'), false);
  assert.equal(raw.includes('private\\path'), false);
});

test('bounds rows and communication_events and handles malformed input safely', () => {
  const manyRows = Array.from({ length: MAX_ROWS + 5 }, (_, i) => ({
    key: 'B:TOK' + i + '|TASK' + i,
    task_token: 'TOK' + i,
    task_id: 'TASK' + i,
    communication_events: Array.from({ length: MAX_COMM_EVENTS + 4 }, (__, j) => ({
      at: new Date(NOW - j * 1000).toISOString(),
      task_token: 'TOK' + i,
      task_id: 'TASK' + i,
      send_state: 'SENT',
      prompt: 'SECRET_' + i + '_' + j,
    })),
  }));

  const bounded = sanitizeSnapshotForBridge({
    connectivity: 'ONLINE',
    freshness: 'FRESH',
    rows: manyRows,
    runtime: { root_label: 'C:\\secret\\dir', commit: 'not-a-sha', data_root_source: 'ENV' },
    warnings: ['OK_CODE', 'Bearer super-secret-value'],
  }, NOW);

  assert.equal(bounded.rows.length, MAX_ROWS);
  assert.equal(bounded.counts.truncated, true);
  assert.equal(bounded.rows[0].communication_events.length, MAX_COMM_EVENTS);
  assert.equal(bounded.runtime.root_label, null);
  assert.equal(bounded.runtime.commit, null);
  assert.deepEqual(bounded.warnings, ['OK_CODE']);
  assert.equal(JSON.stringify(bounded).includes('SECRET_'), false);

  const invalid = sanitizeSnapshotForBridge(null, NOW);
  assert.equal(invalid.connectivity, 'OFFLINE');
  assert.deepEqual(invalid.warnings, ['INVALID_SNAPSHOT']);
});

test('returns safe OFFLINE snapshot when synthetic projection throws', () => {
  const snap = readCommunicationSnapshot({
    synthetic: true,
    now: NOW,
    projections: {
      queue: () => { throw new Error('C:\\secret\\boom'); },
      events: () => ({ items: [] }),
      runSummaries: () => ({ projects: [] }),
      taskLogs: () => ({ tasks: [] }),
      status: () => ({ slots: [] }),
    },
  });

  assert.equal(snap.connectivity, 'OFFLINE');
  assert.deepEqual(snap.rows, []);
  assert.equal(JSON.stringify(snap).includes('secret'), false);
  assert.equal(JSON.stringify(snap).includes('boom'), false);
});

test('CLI outputs safe OFFLINE JSON and ignores extra CLI args', () => {
  const res = spawnSync(process.execPath, [SCRIPT_PATH, 'C:\\should\\be\\ignored'], {
    env: {},
    encoding: 'utf8',
    timeout: 5000,
  });

  assert.equal(res.status, 0);
  assert.equal(res.stderr, '');
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.connectivity, 'OFFLINE');
  assert.deepEqual(parsed.warnings, ['RUNTIME_ROOT_NOT_CONFIGURED']);
  assert.equal(res.stdout.includes('should'), false);
});

test('preserves bounded whitelisted current execution evidence without leaking arbitrary fields', () => {
  const evidenceAt = new Date(NOW - 5000).toISOString();
  const snap = readCommunicationSnapshot({
    synthetic: true,
    now: NOW,
    runtimeRootLabel: 'SYNTHETIC',
    projections: {
      queue: () => ({
        state: 'OBSERVED',
        count: 1,
        items: [{
          task_token: 'TOKEN_SYNTH_EV_01',
          task_id: 'TASK-SYNTH-EV-01',
          run_id: 'run-synth-ev-01',
          project: 'synthetic-app',
          phase: 'EXECUTING',
          status: 'RUNNING',
          source: 'queue',
          source_at: evidenceAt,
          freshness: 'FRESH',
        }],
      }),
      events: () => ({ state: 'UNKNOWN', count: 0, items: [] }),
      runSummaries: () => ({ projects: [] }),
      taskLogs: () => ({
        state: 'OBSERVED',
        tasks: [{
          task_token: 'TOKEN_SYNTH_EV_01',
          task_id: 'TASK-SYNTH-EV-01',
          run_id: 'run-synth-ev-01',
          minute_summaries: [{
            last_sample_at: evidenceAt,
            activity_label: 'TRACE_ACTIVITY_OBSERVED',
            prompt: 'PRIVATE_TRACE_PROMPT',
            path: 'C:\\private\\trace.log',
          }],
        }],
      }),
      status: () => ({ state: 'UNKNOWN', count: 0, slots: [] }),
    },
  });

  assert.equal(snap.connectivity, 'ONLINE');
  assert.equal(snap.freshness, 'FRESH');
  assert.equal(snap.execution_evidence, 'VERIFIED_ACTIVITY');
  assert.equal(snap.rows.length, 1);
  assert.equal(snap.rows[0].execution_evidence, 'VERIFIED_ACTIVITY');
  assert.deepEqual(snap.rows[0].observed_activity, {
    source: 'minute-trace',
    at: evidenceAt,
    evidence: 'TRACE_ACTIVITY_OBSERVED',
    activity_kind: 'CURRENT_EXECUTION',
  });

  const serialized = JSON.stringify(snap);
  assert.equal(serialized.includes('PRIVATE_TRACE_PROMPT'), false);
  assert.equal(serialized.includes('private\\trace.log'), false);
});

test('does not promote bare VERIFIED_ACTIVITY or invalid/path-like observed_activity', () => {
  const evidenceAt = new Date(NOW - 5000).toISOString();
  const sanitized = sanitizeSnapshotForBridge({
    connectivity: 'ONLINE',
    freshness: 'FRESH',
    execution_evidence: 'VERIFIED_ACTIVITY',
    rows: [
      {
        key: 'B:TOK_BARE|TASK_BARE',
        task_token: 'TOK_BARE',
        task_id: 'TASK_BARE',
        execution_evidence: 'VERIFIED_ACTIVITY',
        observed_activity: null,
      },
      {
        key: 'B:TOK_PATH|TASK_PATH',
        task_token: 'TOK_PATH',
        task_id: 'TASK_PATH',
        execution_evidence: 'VERIFIED_ACTIVITY',
        observed_activity: {
          source: 'C:\\secret\\minute-trace',
          at: evidenceAt,
          evidence: 'TRACE_ACTIVITY_OBSERVED',
          activity_kind: 'CURRENT_EXECUTION',
          extra: 'SHOULD_DROP',
        },
      },
      {
        key: 'B:TOK_TERM|TASK_TERM',
        task_token: 'TOK_TERM',
        task_id: 'TASK_TERM',
        execution_evidence: 'VERIFIED_ACTIVITY',
        observed_activity: {
          source: 'minute-trace',
          at: evidenceAt,
          evidence: 'TRACE_ACTIVITY_OBSERVED',
          activity_kind: 'TERMINAL_HISTORY',
          prompt: 'SECRET_PROMPT',
        },
      },
    ],
  }, NOW);

  assert.equal(sanitized.execution_evidence, 'UNKNOWN');
  assert.equal(sanitized.rows[0].execution_evidence, 'UNKNOWN');
  assert.equal(sanitized.rows[0].observed_activity, null);
  assert.equal(sanitized.rows[1].execution_evidence, 'UNKNOWN');
  assert.equal(sanitized.rows[1].observed_activity, null);
  assert.equal(sanitized.rows[2].execution_evidence, 'UNKNOWN');
  assert.deepEqual(sanitized.rows[2].observed_activity, {
    source: 'minute-trace',
    at: evidenceAt,
    evidence: 'TRACE_ACTIVITY_OBSERVED',
    activity_kind: 'TERMINAL_HISTORY',
  });
  const serialized = JSON.stringify(sanitized);
  assert.equal(serialized.includes('SHOULD_DROP'), false);
  assert.equal(serialized.includes('SECRET_PROMPT'), false);
});
