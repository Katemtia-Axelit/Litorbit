import { describe, expect, it } from 'vitest';
import { MAL_SCHEMA_VERSION, MAL_UNKNOWN } from '../mal-live';
import {
  buildCommunicationEventSet,
  selectCommunicationCausalLanes,
  selectCommunicationEvidenceTable,
  selectCommunicationTimeline,
  selectCompactEdgeRail,
} from '../communication-live';

const TOKEN_A = 'TEST_TASK_ALPHA_20270102_020000';
const TASK_A = 'TEST-TASK-ALPHA-20270102-020000';
const TOKEN_B = 'TEST_TASK_BETA_20270102_020000';
const TASK_B = 'TEST-TASK-BETA-20270102-020000';
const NOW = Date.parse('2027-01-02T02:20:00.000Z');

function ago(seconds: number): string {
  return new Date(NOW - seconds * 1000).toISOString();
}

function commEvent(overrides: Record<string, unknown> = {}) {
  return {
    at: ago(20),
    freshness: 'FRESH',
    task_id: TASK_A,
    task_token: TOKEN_A,
    run_id: 'run-alpha',
    source: 'dispatcher',
    event_type: 'CONTROL_DISPATCH',
    reference: 'evt-comm-00000001',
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
    ...overrides,
  };
}

function snapshot(rows: unknown[], overrides: Record<string, unknown> = {}) {
  return {
    schema_version: MAL_SCHEMA_VERSION,
    snapshot_id: 'snap-comm-test-00000001',
    consistency: 'BEST_EFFORT',
    source_version: null,
    observed_at: new Date(NOW).toISOString(),
    runtime: { root_label: 'SYNTHETIC', commit: null, data_root_source: 'SYNTHETIC_INJECTED' },
    connectivity: 'ONLINE',
    pause_state: 'UNKNOWN',
    freshness: 'FRESH',
    execution_evidence: 'UNKNOWN',
    counts: {
      queue: rows.length,
      events: rows.length,
      runSummaries: 0,
      taskLogs: 0,
      slots: 0,
      rows: rows.length,
      truncated: false,
    },
    source_projections: { events: 'OBSERVED' },
    rows,
    limits: {
      maxRows: 25,
      maxSourceRefs: 6,
      maxHistory: 6,
      maxCommunicationEvents: 12,
      maxWarnings: 8,
      maxText: 96,
      freshnessMs: 120000,
      atomicity: 'BEST_EFFORT_NO_CROSS_FILE_TRANSACTION',
    },
    warnings: ['SOURCE_VERSION_UNAVAILABLE'],
    ...overrides,
  };
}

function rowWithEvents(events: unknown[], overrides: Record<string, unknown> = {}) {
  return {
    key: 'B:' + TOKEN_A + '|' + TASK_A,
    project: 'synthetic-project',
    task_id: TASK_A,
    task_token: TOKEN_A,
    run_id: 'run-alpha',
    phase: 'BUILD_SUBMITTED',
    status: 'RUNNING',
    queue_bucket: 'RUNNING',
    source: 'state/synthetic',
    source_at: ago(20),
    freshness: 'FRESH',
    evidence_kind: 'LIVE_EVIDENCE',
    next_run: { state: 'UNKNOWN', at: null, source: null },
    blocker: null,
    execution_evidence: 'UNKNOWN',
    observed_activity: null,
    worker: {
      worker_id: 'worker-alpha',
      registered_target: true,
      lease_state: null,
      invocation_recorded: null,
      role: 'IDENTITY_ONLY_NOT_EXECUTION_PROOF',
    },
    build_refusal: null,
    history: [],
    source_refs: [],
    communication_events: events,
    ...overrides,
  };
}

describe('communication-live pure read-only view model', () => {
  it('shares the exact same sanitized events across timeline, lanes, evidence table and edge rail', () => {
    const raw = snapshot([rowWithEvents([
      commEvent({
        at: ago(60),
        reference: 'evt-send-00000001',
        send_state: 'SENT',
        delivery_state: 'PENDING',
        recipient_received: null,
        recipient_processed: null,
      }),
      commEvent({
        at: ago(30),
        reference: 'evt-recv-00000002',
        send_state: 'SENT',
        delivery_state: 'DELIVERED',
        recipient_received: true,
        recipient_processed: false,
        recipient_processed_explicit: true,
      }),
      commEvent({
        at: ago(10),
        reference: 'evt-proc-00000003',
        send_state: 'SENT',
        delivery_state: 'DELIVERED',
        recipient_received: true,
        recipient_processed: true,
      }),
    ])]);

    const set = buildCommunicationEventSet(raw, {
      task_token: TOKEN_A,
      task_id: TASK_A,
      run_id: 'run-alpha',
    }, NOW);
    const timeline = selectCommunicationTimeline(set);
    const lanes = selectCommunicationCausalLanes(set);
    const table = selectCommunicationEvidenceTable(set);
    const rail = selectCompactEdgeRail(set);

    expect(set.bindingState).toBe('EXACT');
    expect(set.dedupeState).toBe('STABLE_ID_DEDUPE');
    expect(set.outOfOrderObserved).toBe(false);
    expect(set.events).toHaveLength(3);

    const keys = set.events.map((e) => e.eventKey);
    expect(timeline.map((t) => t.eventKey)).toEqual(keys);
    expect(table.map((r) => r.eventKey)).toEqual(keys);
    expect(lanes.flatMap((l) => l.events.map((e) => e.eventKey))).toEqual(keys);
    expect(rail.counts).toEqual({
      total: 3,
      sendRecorded: 1,
      receivedProcessingUnknown: 0,
      receivedNotProcessed: 1,
      processed: 1,
      failure: 0,
      unknown: 0,
    });
    expect(rail.edges).toEqual([]);
    expect(rail.edgeEvidenceState).toBe('UNKNOWN');
    expect(rail.endpoints).toEqual([]);
    expect(rail.hasUnknownEndpoint).toBe(true);
    expect(lanes[0].laneId).toBe('UNKNOWN_ENDPOINT');
    expect(lanes[0].links).toEqual([]);
    expect(lanes[0].causalLinkState).toBe('UNKNOWN');
    expect(timeline[0].sender.label).toBe('Unknown sender');
    expect(timeline[0].sender.evidenced).toBe(false);
    expect(timeline[0].recipient.label).toBe('Unknown recipient');
    expect(timeline[0].recipient.evidenced).toBe(false);
    expect(timeline[0].target).toEqual({
      id: 'thread-alpha-01',
      source: 'dispatch-target',
      label: 'Target: thread-alpha-01',
      role: 'REQUESTED_TARGET_ONLY',
    });
  });

  it('excludes mismatched task and run identities', () => {
    const raw = snapshot([
      rowWithEvents([
        commEvent({ reference: 'evt-good-00000001' }),
        commEvent({ reference: 'evt-badrun-000002', run_id: 'run-beta' }),
        commEvent({ reference: 'evt-badtok-000003', task_token: TOKEN_B, task_id: TASK_B }),
      ]),
    ]);
    const set = buildCommunicationEventSet(raw, {
      task_token: TOKEN_A,
      task_id: TASK_A,
      run_id: 'run-alpha',
    }, NOW);
    expect(set.events).toHaveLength(1);
    expect(set.events[0].reference).toBe('evt-good-00000001');

    const wrongRun = buildCommunicationEventSet(raw, {
      task_token: TOKEN_A,
      task_id: TASK_A,
      run_id: 'run-other',
    }, NOW);
    expect(wrongRun.bindingState).toBe('MISMATCH');
    expect(wrongRun.events).toHaveLength(0);
    expect(wrongRun.selectedRunId).toBe('run-other');

    const conflictToken = buildCommunicationEventSet(raw, {
      task_token: TOKEN_B,
      task_id: TASK_A,
      run_id: 'run-alpha',
    }, NOW);
    expect(conflictToken.bindingState).toBe('MISMATCH');
    expect(conflictToken.events).toHaveLength(0);
    expect(conflictToken.selectedTaskToken).toBe(TOKEN_B);
    expect(conflictToken.selectedTaskId).toBe(TASK_A);
  });

  it('does not display partial row events or overwrite selected identity when row binding is PARTIAL', () => {
    const partialRowRaw = snapshot([
      rowWithEvents(
        [commEvent({ reference: 'evt-part-00000001', run_id: null })],
        { run_id: null },
      ),
    ]);
    const partialSet = buildCommunicationEventSet(partialRowRaw, {
      task_token: TOKEN_A,
      task_id: TASK_A,
      run_id: 'run-expected',
    }, NOW);
    expect(partialSet.bindingState).toBe('PARTIAL');
    expect(partialSet.events).toHaveLength(0);
    expect(partialSet.selectedTaskToken).toBe(TOKEN_A);
    expect(partialSet.selectedTaskId).toBe(TASK_A);
    expect(partialSet.selectedRunId).toBe('run-expected');

    const missingRowRaw = snapshot([]);
    const missingSet = buildCommunicationEventSet(missingRowRaw, {
      task_token: TOKEN_A,
      task_id: TASK_A,
      run_id: 'run-expected',
    }, NOW);
    expect(missingSet.bindingState).toBe('UNKNOWN');
    expect(missingSet.events).toHaveLength(0);
    expect(missingSet.selectedRunId).toBe('run-expected');

    const restoredRaw = snapshot([
      rowWithEvents(
        [commEvent({ reference: 'evt-rest-00000001', run_id: 'run-expected' })],
        { run_id: 'run-expected' },
      ),
    ]);
    const restoredSet = buildCommunicationEventSet(restoredRaw, {
      task_token: TOKEN_A,
      task_id: TASK_A,
      run_id: 'run-expected',
    }, NOW);
    expect(restoredSet.bindingState).toBe('EXACT');
    expect(restoredSet.events).toHaveLength(1);
    expect(restoredSet.events[0].reference).toBe('evt-rest-00000001');
  });

  it('sorts out-of-order events chronologically and marks outOfOrderObserved', () => {
    const raw = snapshot([rowWithEvents([
      commEvent({ at: ago(10), reference: 'evt-late-00000001' }),
      commEvent({ at: ago(90), reference: 'evt-early-0000002' }),
      commEvent({ at: ago(40), reference: 'evt-mid-000000003' }),
      commEvent({ at: null, reference: 'evt-notime-000004' }),
    ])]);

    const set = buildCommunicationEventSet(raw, { task_token: TOKEN_A, task_id: TASK_A }, NOW);
    expect(set.outOfOrderObserved).toBe(true);
    expect(set.events.map((e) => e.reference)).toEqual([
      'evt-early-0000002',
      'evt-mid-000000003',
      'evt-late-00000001',
      'evt-notime-000004',
    ]);
    expect(set.events[3].timeKnown).toBe(false);
  });

  it('dedupes duplicates with stable IDs and downgrades when any ID is unstable', () => {
    const stable = snapshot([rowWithEvents([
      commEvent({ at: ago(30), reference: 'evt-dup-000000001', recipient_received: true, recipient_processed: false }),
      commEvent({ at: ago(10), reference: 'evt-dup-000000001', recipient_received: true, recipient_processed: true }),
    ])]);
    const stableSet = buildCommunicationEventSet(stable, { task_token: TOKEN_A, task_id: TASK_A }, NOW);
    expect(stableSet.dedupeState).toBe('STABLE_ID_DEDUPE');
    expect(stableSet.duplicatesDropped).toBe(1);
    expect(stableSet.events).toHaveLength(1);
    expect(stableSet.events[0].processed).toBe('PROCESSED');

    const unstable = snapshot([rowWithEvents([
      commEvent({ at: ago(30), reference: 'C:\\secret\\raw.log', id_stable: false }),
      commEvent({ at: ago(30), reference: 'short', id_stable: false }),
    ])]);
    const unstableSet = buildCommunicationEventSet(unstable, { task_token: TOKEN_A, task_id: TASK_A }, NOW);
    expect(unstableSet.dedupeState).toBe('DEDUP_UNAVAILABLE');
    expect(unstableSet.duplicatesDropped).toBe(0);
    expect(unstableSet.events).toHaveLength(2);
    expect(unstableSet.events.every((e) => e.reference === null && e.idStable === false)).toBe(true);
  });

  it('preserves received-processing-unknown, received-not-processed, failure, and unknown states distinctly', () => {
    const raw = snapshot([rowWithEvents([
      commEvent({
        at: ago(60),
        reference: 'evt-rpu-000000001',
        send_state: 'SENT',
        delivery_state: 'DELIVERED',
        recipient_received: true,
        recipient_processed: false,
      }),
      commEvent({
        at: ago(50),
        reference: 'evt-rnp-000000001',
        send_state: 'SENT',
        delivery_state: 'DELIVERED',
        recipient_received: true,
        recipient_processed: false,
        recipient_processed_explicit: true,
      }),
      commEvent({
        at: ago(40),
        reference: 'evt-fail-00000002',
        send_state: 'FAILED',
        delivery_state: 'REFUSED',
        recipient_received: false,
        recipient_received_explicit: true,
        recipient_processed: false,
        recipient_processed_explicit: true,
      }),
      commEvent({
        at: ago(30),
        reference: 'evt-unk-000000003',
        send_state: null,
        delivery_state: null,
        recipient_received: null,
        recipient_processed: null,
        target_thread_id: 'requested-target-01',
        target_thread_source: 'dispatch-target',
      }),
    ])]);

    const set = buildCommunicationEventSet(raw, { task_token: TOKEN_A, task_id: TASK_A }, NOW);
    const table = selectCommunicationEvidenceTable(set);
    const rail = selectCompactEdgeRail(set);

    expect(table[0].state).toBe('RECEIVED_PROCESSING_UNKNOWN');
    expect(table[0].stateLabel).toBe('Received (processing unknown)');
    expect(table[0].recipientReceived).toBe('RECEIVED');
    expect(table[0].recipientProcessed).toBe('UNKNOWN');

    expect(table[1].state).toBe('RECEIVED_NOT_PROCESSED');
    expect(table[1].recipientReceived).toBe('RECEIVED');
    expect(table[1].recipientProcessed).toBe('NOT_PROCESSED');

    expect(table[2].state).toBe('FAILURE');
    expect(table[2].failure).toBe(true);
    expect(table[2].recipientReceived).toBe('NOT_RECEIVED');
    expect(table[2].recipientProcessed).toBe('NOT_PROCESSED');

    expect(table[3].state).toBe('UNKNOWN');
    expect(table[3].sendState).toBe(MAL_UNKNOWN);
    expect(table[3].deliveryState).toBe(MAL_UNKNOWN);
    expect(table[3].recipientReceived).toBe('UNKNOWN');
    expect(table[3].recipientProcessed).toBe('UNKNOWN');
    expect(table[3].recipientLabel).toBe('Unknown recipient');
    expect(table[3].targetLabel).toBe('Target: requested-target-01');
    expect(table[3].targetThreadId).toBe('requested-target-01');
    expect(rail.endpoints).toEqual([]);
    expect(rail.hasUnknownEndpoint).toBe(true);
    expect(rail.counts.receivedProcessingUnknown).toBe(1);
    expect(rail.counts.receivedNotProcessed).toBe(1);
  });

  it('classifies NOT_SUBMITTED send_state and event_type as non-failure without marking FAILURE', () => {
    const raw = snapshot([rowWithEvents([
      commEvent({
        at: ago(50),
        reference: 'evt-notsub-send-01',
        send_state: 'NOT_SUBMITTED',
        delivery_state: null,
        recipient_received: false,
        recipient_received_explicit: true,
        recipient_processed: false,
        recipient_processed_explicit: true,
      }),
      commEvent({
        at: ago(40),
        reference: 'evt-notsub-type-02',
        event_type: 'NOT_SUBMITTED',
        send_state: null,
        delivery_state: null,
        recipient_received: null,
        recipient_processed: null,
      }),
      commEvent({
        at: ago(30),
        reference: 'evt-exp-fail-00003',
        send_state: 'FAILED',
        delivery_state: 'REFUSED',
        recipient_received: false,
        recipient_received_explicit: true,
        recipient_processed: false,
        recipient_processed_explicit: true,
      }),
    ])]);

    const set = buildCommunicationEventSet(raw, { task_token: TOKEN_A, task_id: TASK_A }, NOW);
    const table = selectCommunicationEvidenceTable(set);
    const rail = selectCompactEdgeRail(set);

    expect(set.events[0].sendStatus).toBe('NOT_SENT');
    expect(set.events[0].failure).toBe(false);
    expect(set.events[0].state).toBe('UNKNOWN');
    expect(table[0].sendState).toBe('NOT_SUBMITTED');
    expect(table[0].failure).toBe(false);
    expect(table[0].state).toBe('UNKNOWN');

    expect(set.events[1].eventType).toBe('NOT_SUBMITTED');
    expect(set.events[1].sendStatus).toBe('UNKNOWN');
    expect(set.events[1].failure).toBe(false);
    expect(set.events[1].state).toBe('UNKNOWN');
    expect(table[1].failure).toBe(false);
    expect(table[1].state).toBe('UNKNOWN');

    expect(set.events[2].sendStatus).toBe('FAILED');
    expect(set.events[2].deliveryStatus).toBe('REFUSED');
    expect(set.events[2].failure).toBe(true);
    expect(set.events[2].state).toBe('FAILURE');
    expect(rail.counts.failure).toBe(1);
    expect(rail.counts.unknown).toBe(2);
  });

  it('filters generic task receipts without communication evidence and keeps reference shape untrusted', () => {
    const raw = snapshot([rowWithEvents([
      {
        at: ago(120),
        freshness: 'STALE',
        task_id: TASK_A,
        task_token: TOKEN_A,
        run_id: 'run-alpha',
        source: 'dispatcher',
        event_type: 'task_receipt',
        reference: 'receipt-20270102-01.json',
        recipient_received: false,
        recipient_processed: false,
      },
      {
        at: ago(25),
        freshness: 'FRESH',
        task_id: TASK_A,
        task_token: TOKEN_A,
        run_id: 'run-alpha',
        source: 'dispatcher',
        event_type: 'task_receipt',
        reference: 'evt-filename-fallback-01',
        send_state: 'SENT',
        delivery_state: null,
        recipient_received: false,
        recipient_processed: false,
      },
      {
        at: ago(20),
        freshness: 'FRESH',
        task_id: TASK_A,
        task_token: TOKEN_A,
        run_id: 'run-alpha',
        source: 'dispatcher',
        event_type: 'task_receipt',
        reference: 'evt-filename-fallback-01',
        send_state: 'SENT',
        delivery_state: null,
        recipient_received: false,
        recipient_processed: false,
      },
    ])]);

    const set = buildCommunicationEventSet(raw, { task_token: TOKEN_A, task_id: TASK_A }, NOW);
    expect(set.events).toHaveLength(2);
    expect(set.dedupeState).toBe('DEDUP_UNAVAILABLE');
    expect(set.duplicatesDropped).toBe(0);
    expect(set.events[0].source).toBe('dispatcher');
    expect(set.events[0].at).toBe(ago(25));
    expect(set.events[0].reference).toBeNull();
    expect(set.events[0].referenceHint).toBe('evt-filename-fallback-01');
    expect(set.events[0].idStable).toBe(false);
    expect(set.events[0].received).toBe('UNKNOWN');
    expect(set.events[0].processed).toBe('UNKNOWN');
    expect(set.events[0].recipient.evidenced).toBe(false);
  });

  it('handles offline and stale snapshots safely without marking events live', () => {
    const staleRaw = snapshot([rowWithEvents([
      commEvent({ at: ago(900), freshness: 'STALE', reference: 'evt-stale-0000001' }),
    ])]);
    const staleSet = buildCommunicationEventSet(staleRaw, { task_token: TOKEN_A, task_id: TASK_A }, NOW);
    expect(staleSet.offline).toBe(false);
    expect(staleSet.freshness).toBe('STALE');
    expect(staleSet.events[0].isLive).toBe(false);

    const offlineRaw = snapshot([rowWithEvents([
      commEvent({ at: ago(10), freshness: 'FRESH', reference: 'evt-off-000000001' }),
    ])], { connectivity: 'OFFLINE' });
    const offlineSet = buildCommunicationEventSet(offlineRaw, { task_token: TOKEN_A, task_id: TASK_A }, NOW);
    const rail = selectCompactEdgeRail(offlineSet);
    expect(offlineSet.offline).toBe(true);
    expect(offlineSet.freshness).toBe('STALE');
    expect(offlineSet.events[0].isLive).toBe(false);
    expect(rail.statusLabel).toContain('Offline');
  });

  it('sanitizes raw message contents, credentials, paths and emits no middle-dot labels', () => {
    const raw = snapshot([rowWithEvents([
      commEvent({
        reference: 'evt-san-000000001',
        source: 'C:\\Users\\secret\\dispatcher.log',
        conversation_id: 'Bearer secret-token-value',
        target_thread_id: '../escape/path',
        target_thread_source: 'D:\\private\\state',
        message: 'RAW PROMPT SHOULD NEVER APPEAR',
        prompt: 'TOP SECRET PROMPT',
      }),
    ])]);
    const set = buildCommunicationEventSet(raw, { task_token: TOKEN_A, task_id: TASK_A }, NOW);
    const timeline = selectCommunicationTimeline(set);
    const lanes = selectCommunicationCausalLanes(set);
    const table = selectCommunicationEvidenceTable(set);
    const rail = selectCompactEdgeRail(set);

    expect(set.events[0].source).toBeNull();
    expect(set.events[0].conversationId).toBeNull();
    expect(set.events[0].recipient.evidenced).toBe(false);
    expect(set.events[0].recipient.id).toBeNull();
    expect(set.events[0].recipient.source).toBeNull();
    expect(set.events[0].target).toBeNull();

    const serialized = JSON.stringify({ set, timeline, lanes, table, rail });
    expect(serialized).not.toContain('RAW PROMPT');
    expect(serialized).not.toContain('TOP SECRET');
    expect(serialized).not.toContain('Bearer');
    expect(serialized).not.toContain('Users');
    expect(serialized).not.toContain('\u00b7');
  });
});
