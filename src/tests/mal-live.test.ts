import { describe, expect, it } from 'vitest';
import {
  MAL_SCHEMA_VERSION,
  MAL_UNKNOWN,
  applyMalReconciliation,
  emptyMalSnapshot,
  projectMalSnapshot,
  summarizeMalStatus,
  type MalSnapshot,
} from '../mal-live';

const TOKEN_A = 'TEST_TASK_ALPHA_20261230_120000';
const TASK_A = 'TEST-TASK-ALPHA-20261230-120000';
const TOKEN_B = 'TEST_TASK_BETA_20261230_120000';
const TASK_B = 'TEST-TASK-BETA-20261230-120000';
const NOW = Date.parse('2026-12-30T12:00:00.000Z');

function ago(seconds: number): string {
  return new Date(NOW - seconds * 1000).toISOString();
}

function ahead(seconds: number): string {
  return new Date(NOW + seconds * 1000).toISOString();
}

function row(overrides: Record<string, unknown> = {}) {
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
    source_at: ago(15),
    freshness: 'FRESH',
    evidence_kind: 'LIVE_EVIDENCE',
    next_run: { state: 'UNKNOWN', at: null, source: null },
    blocker: null,
    execution_evidence: 'VERIFIED_ACTIVITY',
      observed_activity: { source: 'minute-trace', at: ago(15), evidence: 'TRACE_ACTIVITY_OBSERVED', activity_kind: 'CURRENT_EXECUTION' },
    worker: {
      worker_id: 'worker-alpha',
      registered_target: true,
      lease_state: 'ACTIVE',
      invocation_recorded: false,
      role: 'IDENTITY_ONLY_NOT_EXECUTION_PROOF',
    },
    build_refusal: null,
    history: [],
    source_refs: [
      { source: 'minute-trace', at: ago(15), kind: 'TRACE_ACTIVITY_OBSERVED', ref: 'evt-stable-0000001', id_stable: true },
    ],
    ...overrides,
  };
}

function snapshot(rows: unknown[], overrides: Record<string, unknown> = {}) {
  return {
    schema_version: MAL_SCHEMA_VERSION,
    snapshot_id: 'snap-test-0000000000000001',
    consistency: 'BEST_EFFORT',
    source_version: null,
    observed_at: new Date(NOW).toISOString(),
    runtime: { root_label: 'SYNTHETIC', commit: null, data_root_source: 'SYNTHETIC_INJECTED' },
    connectivity: 'ONLINE',
    pause_state: 'NOT_PAUSED',
    freshness: 'FRESH',
    execution_evidence: 'VERIFIED_ACTIVITY',
    counts: { queue: rows.length, events: rows.length, runSummaries: rows.length, taskLogs: rows.length, slots: rows.length, rows: rows.length, truncated: false },
    source_projections: { queue: 'OBSERVED' },
    rows,
    limits: { maxRows: 25, maxSourceRefs: 6, maxHistory: 6, maxWarnings: 8, maxText: 96, freshnessMs: 120000, atomicity: 'BEST_EFFORT_NO_CROSS_FILE_TRANSACTION' },
    warnings: ['SOURCE_VERSION_UNAVAILABLE'],
    ...overrides,
  };
}

describe('mal-live pure read-only projection', () => {
  it('projects normal fresh activity and evidenced next_run', () => {
    const projected = projectMalSnapshot(snapshot([row({
      next_run: { state: 'EVIDENCED', at: ahead(90), source: 'dispatcher.next_run' },
    })]), NOW);
    expect(projected.connectivity).toBe('ONLINE');
    expect(projected.consistency).toBe('BEST_EFFORT');
    expect(projected.rows[0].execution_evidence).toBe('VERIFIED_ACTIVITY');
    expect(projected.rows[0].next_run.state).toBe('EVIDENCED');
    expect(projected.rows[0].next_run.at).toBe(ahead(90));
    expect(projected.rows[0].worker.role).toBe('IDENTITY_ONLY_NOT_EXECUTION_PROOF');
  });

  it('keeps explicit human blocker wait duration separate from freshness', () => {
    const projected = projectMalSnapshot(snapshot([row({
      execution_evidence: 'UNKNOWN',
      observed_activity: null,
      blocker: {
        code: 'WAITING_FOR_ANSWER',
        since: ago(90),
        wait_duration_ms: 90000,
        explicit_human_action: 'HUMAN_ACTION_REQUIRED',
        needs_user: true,
      },
    })]), NOW);
    expect(projected.rows[0].blocker?.code).toBe('WAITING_FOR_ANSWER');
    expect(projected.rows[0].blocker?.wait_duration_ms).toBe(90000);
    expect(projected.rows[0].blocker?.needs_user).toBe(true);
    expect(projected.rows[0].execution_evidence).toBe('UNKNOWN');
  });

  it('preserves historical refusal superseded by later verified execution', () => {
    const projected = projectMalSnapshot(snapshot([row({
      execution_evidence: 'VERIFIED_ACTIVITY',
      observed_activity: {
        source: 'minute-trace',
        at: ago(15),
        evidence: 'TRACE_ACTIVITY_OBSERVED',
        activity_kind: 'CURRENT_EXECUTION',
      },
      build_refusal: {
        status: 'HISTORICAL_SUPERSEDED',
        reason: 'PRIMARY_CDP_VERIFY_FAILED',
        observed_at: ago(600),
        no_retry: true,
        delivery: 'UNKNOWN',
      },
      history: [{ kind: 'BUILD_REFUSAL', observed_at: ago(600), reason: 'PRIMARY_CDP_VERIFY_FAILED' }],
    })]), NOW);
    expect(projected.rows[0].build_refusal?.status).toBe('HISTORICAL_SUPERSEDED');
    expect(projected.rows[0].build_refusal?.delivery).toBe(MAL_UNKNOWN);
    expect(projected.rows[0].execution_evidence).toBe('VERIFIED_ACTIVITY');
    expect(projected.rows[0].history).toHaveLength(1);
  });

  it('does not bind a mismatched-task refusal to the current task', () => {
    const projected = projectMalSnapshot(snapshot([
      row({ key: 'B:' + TOKEN_B + '|' + TASK_B, task_id: TASK_B, task_token: TOKEN_B }),
      row({
        build_refusal: {
          status: 'HISTORICAL',
          reason: 'PRIMARY_CDP_VERIFY_FAILED',
          observed_at: ago(480),
          no_retry: true,
          delivery: 'PRE_CLICK_REFUSAL_RECORDED',
        },
      }),
    ]), NOW);
    expect(projected.rows[0].build_refusal).toBeNull();
    expect(projected.rows[1].build_refusal?.status).toBe('HISTORICAL');
  });

  it('distinguishes stale, offline and explicit pause without fabricating activity', () => {
    const stale = projectMalSnapshot(snapshot([row({
      freshness: 'STALE',
      evidence_kind: 'SAVED_HISTORY',
      execution_evidence: 'NO_RECENT_EVIDENCE',
      observed_activity: null,
      queue_bucket: 'WAITING',
      source_at: ago(900),
    })]), NOW);
    expect(stale.freshness).toBe('STALE');
    expect(stale.execution_evidence).toBe('NO_RECENT_EVIDENCE');
    expect(stale.pause_state).toBe('UNKNOWN');

    const paused = projectMalSnapshot(snapshot([row()], {
      pause_state: 'EXPLICIT_PAUSED',
      pause_evidence: { signals: [{ code: 'EXPLICIT_PAUSED', scope: 'GLOBAL', at: ago(15) }] },
    }), NOW);
    expect(paused.pause_state).toBe('EXPLICIT_PAUSED');
    expect(paused.connectivity).toBe('ONLINE');

    const resumed = projectMalSnapshot(snapshot([row()], {
      pause_state: 'NOT_PAUSED',
      pause_evidence: { signals: [{ code: 'CONTROL_NOT_PAUSED', scope: 'GLOBAL', at: ago(15) }] },
    }), NOW);
    expect(resumed.pause_state).toBe('NOT_PAUSED');

    const taskPauseNotGlobal = projectMalSnapshot(snapshot([row()], {
      pause_state: 'EXPLICIT_PAUSED',
      pause_evidence: { signals: [{ code: 'EXPLICIT_PAUSED', scope: 'TASK', at: ago(15) }] },
    }), NOW);
    expect(taskPauseNotGlobal.pause_state).toBe('UNKNOWN');

    const offline = projectMalSnapshot(snapshot([row()], { connectivity: 'OFFLINE' }), NOW);
    expect(offline.connectivity).toBe('OFFLINE');
    expect(offline.freshness).toBe('STALE');
    expect(offline.execution_evidence).toBe('UNKNOWN');
    expect(offline.pause_state).toBe('UNKNOWN');
  });

  it('reconciles missing version, reconnect full reread and stable ID dedupe', () => {
    const first = projectMalSnapshot(snapshot([row({
      source_refs: [
        { source: 'minute-trace', at: ago(15), kind: 'TRACE_ACTIVITY_OBSERVED', ref: 'evt-stable-0000001', id_stable: true },
        { source: 'minute-trace', at: ago(15), kind: 'TRACE_ACTIVITY_OBSERVED', ref: 'evt-stable-0000001', id_stable: true },
      ],
    })]), NOW);
    const offline = applyMalReconciliation(null, { ...first, connectivity: 'OFFLINE' });
    expect(offline.version_state).toBe('VERSION_UNAVAILABLE');
    expect(offline.full_reread).toBe(true);

    const connected = applyMalReconciliation(offline.snapshot, first);
    expect(connected.reconnect).toBe(true);
    expect(connected.full_reread).toBe(true);
    expect(connected.version_state).toBe('VERSION_UNAVAILABLE');
    expect(connected.dedupe).toBe('STABLE_ID_DEDUPE');
    expect(connected.snapshot.rows[0].source_refs).toHaveLength(1);

    const versioned = applyMalReconciliation(
      { ...first, source_version: 'v1' },
      { ...first, source_version: 'v2' },
    );
    expect(versioned.version_state).toBe('VERSION_CHANGED_FULL_REREAD');
    expect(versioned.full_reread).toBe(true);
  });

  it('downgrades dedupe when event IDs are unstable and sanitizes fields', () => {
    const raw = snapshot([row({
      project: 'Bearer secret-value',
      task_id: 'TASK\nWITH\tCONTROL',
      source_refs: [
        { source: 'minute-trace', at: ago(15), kind: 'UNKNOWN', ref: 'C:\\Users\\secret\\raw.log', id_stable: false },
      ],
    })]);
    const projected = projectMalSnapshot(raw, NOW);
    expect(projected.rows[0].project).toBeNull();
    expect(projected.rows[0].task_id).toBeNull();
    expect(projected.rows[0].source_refs[0].ref).toBeNull();
    expect(applyMalReconciliation(null, projected).dedupe).toBe('DEDUP_UNAVAILABLE');
  });

  it('rejects broad delivery, submission, receipt and freshness claims as verified execution', () => {
    const counterexamples = [
      { status: 'RECIPIENT_RECEIVED', event_type: 'task_receipt', source: 'dispatcher', evidence: 'RECIPIENT_RECEIVED' },
      { status: 'SUBMITTED', event_type: 'DISPATCH_RECORD', source: 'dispatch-record', evidence: 'BUILD_SUBMITTED' },
      { status: 'UNCHANGED', event_type: 'QUESTION_ANSWERED', source: 'minute-trace', evidence: 'LIVE_EVIDENCE' },
      { status: 'EXECUTION_COMPLETE', event_type: 'RUNNER_PHASE_TERMINAL', source: 'runner-phase-terminal', evidence: 'RUNNER_PHASE_TERMINAL' },
    ];
    for (const counterexample of counterexamples) {
      const raw = snapshot([row({
        execution_evidence: 'VERIFIED_ACTIVITY',
        observed_activity: { source: counterexample.source, at: ago(15), evidence: counterexample.evidence },
        blocker: counterexample.status === 'RECIPIENT_RECEIVED'
          ? { code: 'EXPLICIT_PAUSED', since: ago(15), wait_duration_ms: 15000, explicit_human_action: null, needs_user: null }
          : null,
      })]);
      const projected = projectMalSnapshot(raw, NOW);
      expect(projected.rows[0].execution_evidence, counterexample.evidence).toBe('UNKNOWN');
      expect(projected.rows[0].observed_activity, counterexample.evidence).toBeNull();
    }
  });

  it('does not infer global pause from task execution and requires explicit global resume', () => {
    const unknownPause = projectMalSnapshot(snapshot([row()], { pause_state: 'UNKNOWN' }), NOW);
    expect(unknownPause.pause_state).toBe('UNKNOWN');

    const projectNow = Date.now();
    const recovered = projectMalSnapshot(snapshot([row({
      execution_evidence: 'VERIFIED_ACTIVITY',
      observed_activity: {
        source: 'minute-trace',
        at: new Date(projectNow - 15000).toISOString(),
        evidence: 'TRACE_ACTIVITY_OBSERVED',
        activity_kind: 'CURRENT_EXECUTION',
      },
    })]), projectNow);
    expect(recovered.pause_state).toBe('UNKNOWN');
    expect(recovered.rows[0].execution_evidence).toBe('VERIFIED_ACTIVITY');

    const globalResume = projectMalSnapshot(snapshot([row()], {
      pause_state: 'NOT_PAUSED',
      pause_evidence: { signals: [{ code: 'CONTROL_NOT_PAUSED', scope: 'GLOBAL', at: ago(15) }] },
    }), NOW);
    expect(globalResume.pause_state).toBe('NOT_PAUSED');
  });

  it('summarizes unavailable fields as UNKNOWN and reports status consistently', () => {
    const empty = emptyMalSnapshot('RUNTIME_ROOT_NOT_CONFIGURED', NOW);
    const summary = summarizeMalStatus(empty, NOW);
    expect(summary.phase).toBe(MAL_UNKNOWN);
    expect(summary.wait_duration_ms).toBe(MAL_UNKNOWN);
    expect(summary.connectivity).toBe('OFFLINE');
    expect(summary.task_id).toBeNull();
    expect(summary.needs_user).toBeNull();
    expect(summary.consistency).toBe('BEST_EFFORT');
  });

  it('bounds rows, source refs and history in strict mode', () => {
    const manyRows = Array.from({ length: 40 }, (_, i) => row({
      key: 'B:' + TOKEN_A + '|' + TASK_A + '|' + i,
      source_refs: Array.from({ length: 12 }, () => ({
        source: 'minute-trace', at: ago(15), kind: 'UNKNOWN', ref: null, id_stable: false,
      })),
      history: Array.from({ length: 12 }, () => ({ kind: 'BUILD_REFUSAL' })),
    })) as unknown as MalSnapshot['rows'];
    const projected = projectMalSnapshot(snapshot(manyRows), NOW);
    expect(projected.rows).toHaveLength(25);
    expect(projected.counts.truncated).toBe(true);
    expect(projected.rows[0].source_refs).toHaveLength(6);
    expect(projected.rows[0].history).toHaveLength(6);
  });
});
