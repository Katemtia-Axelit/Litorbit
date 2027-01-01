import { describe, expect, it, vi } from 'vitest';
import {
  READ_COMMUNICATION_COMMAND,
  createBrowserOfflineTransport,
  createInitialOfflineResult,
  createTauriCommunicationTransport,
  deriveTaskOptions,
  projectMalWidgetState,
  reconcileSelection,
} from '../communication-source';
import { MAL_SCHEMA_VERSION, projectMalSnapshot } from '../mal-live';

const NOW = Date.parse('2027-01-02T02:30:00.000Z');

function makeOnlineSnapshot() {
  return {
    schema_version: MAL_SCHEMA_VERSION,
    snapshot_id: 'snap-src-test-0001',
    consistency: 'BEST_EFFORT',
    source_version: null,
    observed_at: new Date(NOW).toISOString(),
    runtime: {
      root_label: 'SYNTHETIC',
      commit: null,
      data_root_source: 'CONTROLLER_LOOP_ROOT',
    },
    connectivity: 'ONLINE',
    pause_state: 'UNKNOWN',
    freshness: 'FRESH',
    execution_evidence: 'UNKNOWN',
    counts: {
      queue: 2,
      events: 2,
      runSummaries: 0,
      taskLogs: 0,
      slots: 0,
      rows: 2,
      truncated: false,
    },
    source_projections: { events: 'OBSERVED' },
    rows: [
      {
        key: 'B:TOK_A|TASK_A',
        task_token: 'TOK_A',
        task_id: 'TASK-A',
        run_id: 'run-a',
        freshness: 'FRESH',
        communication_events: [],
      },
      {
        key: 'B:TOK_B|TASK_B',
        task_token: 'TOK_B',
        task_id: 'TASK-B',
        run_id: 'run-b',
        freshness: 'STALE',
        communication_events: [],
      },
    ],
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
    warnings: [],
  };
}

describe('communication-source transport and stable selection', () => {
  it('browser transport is explicitly offline without fixture fallback', async () => {
    const transport = createBrowserOfflineTransport();
    const res = await transport.read();
    expect(transport.mode).toBe('browser-offline');
    expect(res.status).toBe('OFFLINE');
    expect(res.errorCode).toBe('NATIVE_TRANSPORT_UNAVAILABLE');
    expect(res.snapshot.connectivity).toBe('OFFLINE');
    expect(res.snapshot.rows).toEqual([]);
  });

  it('tauri transport invokes fixed command with zero frontend path args', async () => {
    const invoker = vi.fn(async () => makeOnlineSnapshot());
    const transport = createTauriCommunicationTransport(invoker);
    const res = await transport.read();

    expect(invoker).toHaveBeenCalledTimes(1);
    expect(invoker).toHaveBeenCalledWith(READ_COMMUNICATION_COMMAND);
    expect(res.status).toBe('ONLINE');
    expect(res.errorCode).toBeNull();
    expect(res.snapshot.rows).toHaveLength(2);
    expect(res.sourceLabel).toContain('SYNTHETIC');
  });

  it('tauri transport handles async rejection safely without leaking raw stderr/path', async () => {
    const invoker = vi.fn(async () => {
      throw new Error('C:\\private\\runtime\\stderr secret details');
    });
    const transport = createTauriCommunicationTransport(invoker);
    const res = await transport.read();

    expect(res.status).toBe('ERROR');
    expect(res.errorCode).toBe('BRIDGE_INVOKE_FAILED');
    expect(res.snapshot.connectivity).toBe('OFFLINE');
    const serialized = JSON.stringify(res);
    expect(serialized).not.toContain('private');
    expect(serialized).not.toContain('secret');
  });

  it('tauri transport handles malformed responses safely', async () => {
    const invoker = vi.fn(async () => 'not-an-object');
    const transport = createTauriCommunicationTransport(invoker);
    const res = await transport.read();

    expect(res.status).toBe('ERROR');
    expect(res.errorCode).toBe('BRIDGE_INVALID_RESPONSE');
    expect(res.snapshot.rows).toEqual([]);
  });

  it('derives stable task options and preserves matching selection across refreshes', () => {
    const snapshot = projectMalSnapshot(makeOnlineSnapshot(), NOW);
    const options = deriveTaskOptions(snapshot);
    expect(options).toHaveLength(2);
    expect(options[0].selection).toEqual({
      task_token: 'TOK_A',
      task_id: 'TASK-A',
      run_id: 'run-a',
    });

    // Initial no-selection may pick the first real option; empty list yields null.
    expect(reconcileSelection(options, null)).toEqual(options[0].selection);
    expect(reconcileSelection([], null)).toBeNull();

    const kept = reconcileSelection(options, {
      task_token: 'TOK_B',
      task_id: 'TASK-B',
      run_id: 'run-b',
    });
    expect(kept).toEqual({
      task_token: 'TOK_B',
      task_id: 'TASK-B',
      run_id: 'run-b',
    });

    // Missing/offline snapshot must preserve the exact previous identity.
    const removedSelection = {
      task_token: 'TOK_REMOVED',
      task_id: 'TASK-REMOVED',
      run_id: 'run-x',
    };
    expect(reconcileSelection(options, removedSelection)).toEqual(removedSelection);
    expect(reconcileSelection([], removedSelection)).toEqual(removedSelection);

    // Changed run_id must not silently substitute another run for the same task.
    const previousRun = {
      task_token: 'TOK_B',
      task_id: 'TASK-B',
      run_id: 'run-b-old',
    };
    expect(reconcileSelection(options, previousRun)).toEqual(previousRun);

    // Conflicting token/task must not partially match another row.
    const conflictingToken = {
      task_token: 'TOK_B',
      task_id: 'TASK-OTHER',
      run_id: 'run-b',
    };
    expect(reconcileSelection(options, conflictingToken)).toEqual(conflictingToken);

    const conflictingTask = {
      task_token: 'TOK_OTHER',
      task_id: 'TASK-B',
      run_id: 'run-b',
    };
    expect(reconcileSelection(options, conflictingTask)).toEqual(conflictingTask);

    // Restoring the matching row returns to the exact same identity.
    const restored = reconcileSelection(options, kept);
    expect(restored).toEqual(options[1].selection);

    // Explicit switch to another available option is honored and retained.
    expect(reconcileSelection(options, options[0].selection)).toEqual(options[0].selection);
  });

  it('projects offline/error/online snapshots honestly without synthetic items or treating ONLINE as execution proof', async () => {
    const offlineState = projectMalWidgetState(createInitialOfflineResult(NOW));
    expect(offlineState.connection).toBe('DISCONNECTED');
    expect(offlineState.status).toBe('UNKNOWN');
    expect(offlineState.items).toEqual([]);
    expect(offlineState.lastReason).not.toMatch(/synthetic/i);

    const errorTransport = createTauriCommunicationTransport(async () => {
      throw new Error('boom');
    });
    const errorState = projectMalWidgetState(await errorTransport.read());
    expect(errorState.connection).toBe('DISCONNECTED');
    expect(errorState.status).toBe('UNKNOWN');
    expect(errorState.items).toEqual([]);
    expect(errorState.lastReason).toContain('BRIDGE_INVOKE_FAILED');

    const onlineUnknown = projectMalWidgetState({
      snapshot: projectMalSnapshot(makeOnlineSnapshot(), NOW),
      status: 'ONLINE',
      sourceLabel: '本地只读桥接',
      errorCode: null,
      observedAt: new Date(NOW).toISOString(),
    });
    expect(onlineUnknown.connection).toBe('CONNECTED');
    expect(onlineUnknown.status).toBe('UNKNOWN');
    expect(onlineUnknown.items).toHaveLength(2);
    expect(onlineUnknown.items[0].title).toBe('TASK-A');
    expect(onlineUnknown.items[0].progress).toContain('evidence=UNKNOWN');
    expect(onlineUnknown.lastReason).toContain('ONLINE is not execution proof');
    expect(JSON.stringify(onlineUnknown)).not.toMatch(/Reading Queue|ep 3 \/ 12/i);

    const globalFlagOnly = makeOnlineSnapshot();
    globalFlagOnly.execution_evidence = 'VERIFIED_ACTIVITY';
    const globalFlagOnlyState = projectMalWidgetState({
      snapshot: projectMalSnapshot(globalFlagOnly, NOW),
      status: 'ONLINE',
      sourceLabel: '本地只读桥接',
      errorCode: null,
      observedAt: new Date(NOW).toISOString(),
    });
    expect(globalFlagOnlyState.connection).toBe('CONNECTED');
    expect(globalFlagOnlyState.status).toBe('UNKNOWN');
    expect(globalFlagOnlyState.lastReason).toContain('ONLINE is not execution proof');

    const verifiedAt = new Date(NOW - 10_000).toISOString();
    const verifiedSnapshot = {
      ...makeOnlineSnapshot(),
      execution_evidence: 'VERIFIED_ACTIVITY',
      rows: [
        {
          key: 'B:TOK_A|TASK_A',
          task_token: 'TOK_A',
          task_id: 'TASK-A',
          run_id: 'run-a',
          source_at: verifiedAt,
          freshness: 'FRESH',
          execution_evidence: 'VERIFIED_ACTIVITY',
          observed_activity: {
            source: 'minute-trace',
            at: verifiedAt,
            evidence: 'TRACE_ACTIVITY_OBSERVED',
            activity_kind: 'CURRENT_EXECUTION',
          },
          communication_events: [],
        },
      ],
    };
    const onlineVerified = projectMalWidgetState({
      snapshot: projectMalSnapshot(verifiedSnapshot, NOW),
      status: 'ONLINE',
      sourceLabel: '本地只读桥接',
      errorCode: null,
      observedAt: new Date(NOW).toISOString(),
    });
    expect(onlineVerified.connection).toBe('CONNECTED');
    expect(onlineVerified.status).toBe('OK');
    expect(onlineVerified.items[0].progress).toContain('evidence=VERIFIED_ACTIVITY');

    const staleActivityAt = new Date(NOW - 180_000).toISOString();
    const staleSnapshot = {
      ...makeOnlineSnapshot(),
      execution_evidence: 'VERIFIED_ACTIVITY',
      rows: [
        {
          key: 'B:TOK_STALE|TASK_STALE',
          task_token: 'TOK_STALE',
          task_id: 'TASK-STALE',
          run_id: 'run-stale',
          source_at: staleActivityAt,
          freshness: 'FRESH',
          execution_evidence: 'VERIFIED_ACTIVITY',
          observed_activity: {
            source: 'minute-trace',
            at: staleActivityAt,
            evidence: 'TRACE_ACTIVITY_OBSERVED',
            activity_kind: 'CURRENT_EXECUTION',
          },
          communication_events: [],
        },
      ],
    };
    const staleProjected = projectMalSnapshot(staleSnapshot, NOW);
    expect(staleProjected.execution_evidence).toBe('UNKNOWN');
    expect(staleProjected.rows[0].execution_evidence).toBe('UNKNOWN');
    expect(staleProjected.rows[0].observed_activity).toBeNull();

    const terminalSnapshot = {
      ...makeOnlineSnapshot(),
      execution_evidence: 'VERIFIED_ACTIVITY',
      rows: [
        {
          key: 'B:TOK_TERM|TASK_TERM',
          task_token: 'TOK_TERM',
          task_id: 'TASK-TERM',
          run_id: 'run-term',
          source_at: verifiedAt,
          freshness: 'FRESH',
          execution_evidence: 'VERIFIED_ACTIVITY',
          observed_activity: {
            source: 'minute-trace',
            at: verifiedAt,
            evidence: 'TRACE_ACTIVITY_OBSERVED',
            activity_kind: 'TERMINAL_HISTORY',
          },
          communication_events: [],
        },
      ],
    };
    const terminalProjected = projectMalSnapshot(terminalSnapshot, NOW);
    expect(terminalProjected.execution_evidence).toBe('UNKNOWN');
    expect(terminalProjected.rows[0].execution_evidence).toBe('UNKNOWN');
    expect(terminalProjected.rows[0].observed_activity).toBeNull();

    const missingActivitySnapshot = {
      ...makeOnlineSnapshot(),
      execution_evidence: 'VERIFIED_ACTIVITY',
      rows: [
        {
          key: 'B:TOK_MISS|TASK_MISS',
          task_token: 'TOK_MISS',
          task_id: 'TASK-MISS',
          run_id: 'run-miss',
          source_at: verifiedAt,
          freshness: 'FRESH',
          execution_evidence: 'VERIFIED_ACTIVITY',
          observed_activity: null,
          communication_events: [],
        },
      ],
    };
    const missingProjected = projectMalSnapshot(missingActivitySnapshot, NOW);
    expect(missingProjected.execution_evidence).toBe('UNKNOWN');
    expect(missingProjected.rows[0].execution_evidence).toBe('UNKNOWN');
    expect(missingProjected.rows[0].observed_activity).toBeNull();
  });
});
