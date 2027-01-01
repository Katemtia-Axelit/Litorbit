'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const {
  SCHEMA_VERSION,
  PINNED_RUNTIME,
} = require('../ui/mal-readonly-bridge.cjs');
const {
  MAX_OUTPUT_BYTES,
  parseCliArgs,
  serializeBoundedView,
  runCli,
} = require('../mal-live.cjs');

function loadAppHelpersFromBrowserScript() {
  const appPath = path.resolve(__dirname, '../ui/app.js');
  const code = fs.readFileSync(appPath, 'utf8');
  const mod = { exports: {} };
  const sandbox = {
    module: mod,
    exports: mod.exports,
    URLSearchParams,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    Boolean,
    Error,
    Promise,
    setInterval,
    clearInterval,
  };
  vm.runInNewContext(code, sandbox, { filename: appPath });
  return mod.exports;
}

const {
  MAL_EXPECTED_VERSION,
  AUTH_DOMAIN_EXPECTED_VERSION,
  retainStaleViewOnError,
  createMalRefreshController,
  renderMalHtml,
  renderAuthorizedDomainsHtml,
} = loadAppHelpersFromBrowserScript();

function makeTempDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `litorbit-mal-live-${tag}-`));
}

function writeTempFixedRuntime(runtimeDir, dataDir, mode = 'normal') {
  fs.mkdirSync(path.join(runtimeDir, 'src', 'core'), { recursive: true });
  fs.mkdirSync(path.join(runtimeDir, 'src', 'viz', 'gui'), { recursive: true });

  fs.writeFileSync(
    path.join(runtimeDir, 'src', 'core', 'paths.js'),
    `'use strict';\nmodule.exports = { DATA_ROOT: ${JSON.stringify(dataDir)} };\n`
  );
  const queueCode =
    mode === 'blocked'
      ? `module.exports = { readControlQueue: (opts) => ({ state: 'OBSERVED', count: 1, items: [{ project: 'CliBlocked', task_id: 'TASK-BLK-1', task_token: 'TOKEN_BLK_1', queue_bucket: 'WAITING', phase: 'HUMAN_REVIEW', status: 'WAITING_FOR_ANSWER', source: 'state/synthetic', source_at: new Date(opts.now - 30000).toISOString(), freshness: 'FRESH', next_run: { state: 'UNKNOWN', at: null, source: null } }] }) };\n`
      : `module.exports = { readControlQueue: (opts) => ({ state: 'OBSERVED', count: 1, items: [{ project: 'CliNormal', task_id: 'TASK-NRM-1', task_token: 'TOKEN_NRM_1', worker_id: 'worker-1', queue_bucket: 'RUNNING', phase: 'BUILD_SUBMITTED', status: 'RUNNING', source: 'state/synthetic', source_at: new Date(opts.now - 5000).toISOString(), freshness: 'FRESH', next_run: { state: 'EVIDENCED', at: new Date(opts.now + 60000).toISOString(), source: 'dispatch.next_run' } }] }) };\n`;
  const eventsCode =
    mode === 'blocked'
      ? `module.exports = { readRecentControlEvents: (opts) => ({ state: 'OBSERVED', count: 1, items: [{ at: new Date(opts.now - 30000).toISOString(), task_id: 'TASK-BLK-1', task_token: 'TOKEN_BLK_1', status: 'WAITING_FOR_ANSWER', event_type: 'HUMAN_ACTION_REQUIRED', source: 'dispatcher', reference: 'evt-cli-blk-0001', freshness: 'FRESH' }] }) };\n`
      : `module.exports = { readRecentControlEvents: (opts) => ({ state: 'OBSERVED', count: 1, items: [{ at: new Date(opts.now - 5000).toISOString(), task_id: 'TASK-NRM-1', task_token: 'TOKEN_NRM_1', status: 'GENERATING', event_type: 'TRACE_ACTIVITY_OBSERVED', source: 'minute-trace', reference: 'evt-cli-nrm-0001', freshness: 'FRESH' }] }) };\n`;

  fs.writeFileSync(path.join(runtimeDir, 'src', 'viz', 'gui', 'control-queue.js'), queueCode);
  fs.writeFileSync(path.join(runtimeDir, 'src', 'viz', 'gui', 'control-events.js'), eventsCode);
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

test('mal-live.cjs whitelists CLI arguments and rejects arbitrary flags or positional args', () => {
  assert.equal(parseCliArgs(['--unknown=1']).error, 'UNKNOWN_CLI_FLAG');
  assert.equal(parseCliArgs(['positional']).error, 'UNEXPECTED_POSITIONAL_ARGUMENT');
  assert.equal(parseCliArgs(['--mode=exec']).error, 'UNSUPPORTED_MODE');
  assert.equal(parseCliArgs(['--runtime-root=a\0b']).error, 'INVALID_CLI_ARGUMENT');

  const ok = parseCliArgs([
    '--mode=snapshot',
    `--expected-version=${SCHEMA_VERSION}`,
    '--runtime-root=C:/rt',
    '--data-root=C:/data',
    `--runtime-commit=${PINNED_RUNTIME}`,
    '--previous-snapshot-stdin',
  ]);
  assert.equal(ok.error, undefined);
  assert.equal(ok.value.mode, 'snapshot');
  assert.equal(ok.value.expectedVersion, SCHEMA_VERSION);
  assert.equal(ok.value.previousSnapshotStdin, true);

  const missingVerCli = runCli(['--mode=snapshot'], {
    now: Date.parse('2026-12-30T14:00:00.000Z'),
    environment: {},
    writeStdout: () => {},
  });
  assert.equal(missingVerCli.exitCode, 0);
  assert.equal(missingVerCli.view.connectivity, 'OFFLINE');
  assert.ok(missingVerCli.view.warnings.includes('EXPECTED_VERSION_REQUIRED'));
});

test('mal-live.cjs runCli reads tempfile tree, handles disconnect STALE retention, and bounds output', () => {
  const runtimeDir = makeTempDir('cli-rt');
  const dataDir = makeTempDir('cli-data');
  const now = Date.parse('2026-12-30T14:00:00.000Z');
  try {
    writeTempFixedRuntime(runtimeDir, dataDir, 'normal');
    let stdoutText = '';
    const res1 = runCli(
      [
        '--mode=snapshot',
        `--expected-version=${SCHEMA_VERSION}`,
        `--runtime-root=${runtimeDir}`,
        `--data-root=${dataDir}`,
        `--runtime-commit=${PINNED_RUNTIME}`,
      ],
      {
        now,
        environment: {},
        writeStdout: (line) => {
          stdoutText = line;
        },
      }
    );
    assert.equal(res1.exitCode, 0);
    const parsed1 = JSON.parse(stdoutText);
    assert.equal(parsed1.connectivity, 'ONLINE');
    assert.equal(parsed1.sourceMode, 'REAL_READONLY');
    assert.equal(parsed1.rows[0].project, 'CliNormal');
    assert.equal(parsed1.rows[0].executionEvidence, 'VERIFIED_ACTIVITY');

    // Simulate subsequent disconnect with --previous-snapshot-stdin -> STALE retained.
    const res2 = runCli(
      ['--mode=snapshot', `--expected-version=${SCHEMA_VERSION}`, '--previous-snapshot-stdin'],
      {
        now: now + 150000,
        environment: {},
        readStdin: () => ({ value: parsed1 }),
        writeStdout: () => {},
      }
    );
    assert.equal(res2.exitCode, 0);
    assert.equal(res2.view.connectivity, 'OFFLINE');
    assert.equal(res2.view.freshness, 'STALE');
    assert.equal(res2.view.staleRetained, true);
    assert.equal(res2.view.rows.length, 1);
    assert.equal(res2.view.rows[0].project, 'CliNormal');

    // Output bounding check
    assert.equal(MAX_OUTPUT_BYTES, 491520);
    const huge = {
      ...parsed1,
      rows: Array.from({ length: 20 }, (_, i) => ({
        ...parsed1.rows[0],
        key: `K:${i}`,
        project: 'P'.repeat(48),
      })),
    };
    const minBoundedView = {
      ...parsed1,
      counts: { ...parsed1.counts, rows: 0, truncated: true },
      rows: [],
      warnings: parsed1.warnings.includes('OUTPUT_BOUNDED')
        ? parsed1.warnings.slice(0, 8)
        : [...parsed1.warnings.slice(0, 7), 'OUTPUT_BOUNDED'],
    };
    const minMetadataBytes = Buffer.byteLength(JSON.stringify(minBoundedView), 'utf8');
    assert.ok(minMetadataBytes > 1500);

    // Budget that fits required metadata plus a partial subset of rows must trim rows.
    const singleRowBytes = Buffer.byteLength(JSON.stringify(huge.rows[0]), 'utf8');
    const partialBudget = minMetadataBytes + singleRowBytes + 64;
    assert.ok(partialBudget < Buffer.byteLength(JSON.stringify(huge), 'utf8'));
    const boundedJson = serializeBoundedView(huge, partialBudget);
    assert.ok(Buffer.byteLength(boundedJson, 'utf8') <= partialBudget);
    const bounded = JSON.parse(boundedJson);
    assert.equal(bounded.counts.truncated, true);
    assert.ok(bounded.rows.length >= 1 && bounded.rows.length < huge.rows.length);
    assert.equal(bounded.counts.rows, bounded.rows.length);
    assert.ok(bounded.warnings.includes('OUTPUT_BOUNDED'));
    assert.equal(bounded.schemaVersion, SCHEMA_VERSION);
    assert.equal(bounded.readonly, true);

    // Exact minimal-metadata budget trims all rows while keeping real metadata fields.
    const zeroRowBoundedJson = serializeBoundedView(huge, minMetadataBytes);
    assert.ok(Buffer.byteLength(zeroRowBoundedJson, 'utf8') <= minMetadataBytes);
    const zeroRowBounded = JSON.parse(zeroRowBoundedJson);
    assert.equal(zeroRowBounded.counts.truncated, true);
    assert.equal(zeroRowBounded.counts.rows, 0);
    assert.equal(zeroRowBounded.rows.length, 0);
    assert.ok(zeroRowBounded.warnings.includes('OUTPUT_BOUNDED'));

    // Tiny / insufficient budgets must fail explicitly rather than exceeding maxBytes.
    assert.throws(
      () => serializeBoundedView(huge, 1500),
      (err) => err instanceof Error && err.code === 'OUTPUT_BUDGET_INSUFFICIENT'
    );
    assert.throws(
      () => serializeBoundedView(huge, minMetadataBytes - 1),
      (err) => err instanceof Error && err.code === 'OUTPUT_BUDGET_INSUFFICIENT'
    );
    assert.throws(
      () => serializeBoundedView(huge, 256),
      (err) => err instanceof Error && err.code === 'OUTPUT_BUDGET_INSUFFICIENT'
    );
    assert.throws(
      () => serializeBoundedView(huge, 0),
      (err) => err instanceof Error && err.code === 'OUTPUT_BUDGET_INVALID'
    );
    assert.throws(
      () =>
        runCli(['--mode=snapshot', `--expected-version=${SCHEMA_VERSION}`], {
          now,
          environment: {},
          maxOutputBytes: 256,
          writeStdout: () => {
            throw new Error('must not emit oversized stdout');
          },
        }),
      (err) => err instanceof Error && err.code === 'OUTPUT_BUDGET_INSUFFICIENT'
    );
  } finally {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('app.js refresh controller prevents overlapping refreshes and retains STALE on IPC disconnect', async () => {
  let activeCalls = 0;
  let maxConcurrent = 0;
  let releaseFirst;
  let callCount = 0;

  const updates = [];
  const controller = createMalRefreshController(
    () => {
      callCount += 1;
      activeCalls += 1;
      maxConcurrent = Math.max(maxConcurrent, activeCalls);
      if (callCount === 1) {
        return new Promise((resolve) => {
          releaseFirst = () => {
            activeCalls -= 1;
            resolve({
              readonly: true,
              schemaVersion: MAL_EXPECTED_VERSION,
              consistency: 'BEST_EFFORT',
              atomicity: 'BEST_EFFORT',
              sourceMode: 'REAL_READONLY',
              connectivity: 'ONLINE',
              pauseState: 'UNKNOWN',
              freshness: 'FRESH',
              executionEvidence: 'VERIFIED_ACTIVITY',
              staleRetained: false,
              counts: { rows: 1, truncated: false },
              rows: [
                {
                  key: 'T:A',
                  project: 'LiveProj',
                  phase: 'GENERATING',
                  source: 'minute-trace',
                  sourceAt: '2026-12-30T12:00:00.000Z',
                  freshness: 'FRESH',
                  nextRun: { state: 'UNKNOWN', at: null, source: null },
                  blocker: null,
                  executionEvidence: 'VERIFIED_ACTIVITY',
                  observedActivity: { source: 'minute-trace', at: '2026-12-30T12:00:00.000Z', evidence: 'GENERATING' },
                  worker: { leaseState: 'ACTIVE', role: 'IDENTITY_ONLY_NOT_EXECUTION_PROOF' },
                  buildRefusal: null,
                },
              ],
              gaps: [{ id: '#38' }, { id: '#365' }],
              warnings: [],
            });
          };
        });
      }
      activeCalls -= 1;
      return Promise.reject(new Error('IPC lost'));
    },
    (view) => updates.push(view)
  );

  const firstPromise = controller.refresh('timer');
  const overlapResult = await controller.refresh('timer');
  assert.equal(overlapResult.skipped, true);
  assert.equal(controller.isInFlight(), true);

  releaseFirst();
  const doneFirst = await firstPromise;
  assert.equal(doneFirst.skipped, false);
  assert.equal(maxConcurrent, 1);
  assert.equal(callCount, 1);
  assert.equal(controller.getView().connectivity, 'ONLINE');

  // Next tick encounters IPC disconnect -> retains row as STALE.
  await controller.refresh('timer');
  const retained = controller.getView();
  assert.equal(retained.connectivity, 'OFFLINE');
  assert.equal(retained.freshness, 'STALE');
  assert.equal(retained.staleRetained, true);
  assert.equal(retained.executionEvidence, 'UNKNOWN');
  assert.equal(retained.rows.length, 1);
  assert.equal(retained.rows[0].project, 'LiveProj');
  assert.equal(retained.rows[0].freshness, 'STALE');
  assert.ok(retained.warnings.includes('STALE_SNAPSHOT_RETAINED'));

  const staleDirect = retainStaleViewOnError(null, 'OFFLINE');
  assert.equal(staleDirect.freshness, 'UNKNOWN');
  assert.equal(staleDirect.rows.length, 0);
});

test('app.js renderMalHtml displays bounded per-project phase, source/time, blockers, superseded refusals, and UNKNOWN fallbacks', () => {
  const htmlNormalAndBlocked = renderMalHtml(null, {
    readonly: true,
    consistency: 'BEST_EFFORT',
    atomicity: 'BEST_EFFORT',
    sourceMode: 'SYNTHETIC',
    connectivity: 'ONLINE',
    pauseState: 'NOT_PAUSED',
    freshness: 'FRESH',
    executionEvidence: 'VERIFIED_ACTIVITY',
    staleRetained: false,
    counts: { rows: 2, truncated: false },
    rows: [
      {
        key: 'T:1',
        project: 'AlphaProj',
        phase: 'GENERATING',
        source: 'minute-trace',
        sourceAt: '2026-12-30T12:00:00.000Z',
        freshness: 'FRESH',
        nextRun: { state: 'EVIDENCED', at: '2026-12-30T12:05:00.000Z', source: 'dispatch' },
        blocker: null,
        executionEvidence: 'VERIFIED_ACTIVITY',
        observedActivity: { source: 'minute-trace', at: '2026-12-30T12:00:00.000Z', evidence: 'GENERATING' },
        worker: { leaseState: 'ACTIVE', role: 'IDENTITY_ONLY_NOT_EXECUTION_PROOF' },
        buildRefusal: { status: 'HISTORICAL_SUPERSEDED', reason: 'OLD_REFUSAL' },
      },
      {
        key: 'T:2',
        project: 'BetaProj',
        phase: 'HUMAN_REVIEW',
        source: 'dispatcher',
        sourceAt: '2026-12-30T11:58:00.000Z',
        freshness: 'FRESH',
        nextRun: { state: 'UNKNOWN', at: null, source: null },
        blocker: {
          code: 'WAITING_FOR_ANSWER',
          waitDurationMs: 90000,
          needsUser: true,
          explicitHumanAction: 'HUMAN_ACTION_REQUIRED',
        },
        executionEvidence: 'UNKNOWN',
        observedActivity: null,
        worker: { leaseState: 'NONE', role: 'IDENTITY_ONLY_NOT_EXECUTION_PROOF' },
        buildRefusal: null,
      },
    ],
    gaps: [{ id: '#38' }, { id: '#365' }],
    warnings: ['SOURCE_VERSION_UNAVAILABLE'],
  });

  assert.match(htmlNormalAndBlocked, /AlphaProj \/\/ GENERATING/);
  assert.match(htmlNormalAndBlocked, /minute-trace @ 12:00:00Z/);
  assert.match(htmlNormalAndBlocked, /VERIFIED_ACTIVITY \(GENERATING\)/);
  assert.match(htmlNormalAndBlocked, /HISTORICAL_SUPERSEDED/);
  assert.match(htmlNormalAndBlocked, /BetaProj \/\/ HUMAN_REVIEW/);
  assert.match(htmlNormalAndBlocked, /WAITING_FOR_ANSWER \(1m\) \[USER\] HUMAN_ACTION_REQUIRED/);
  assert.match(htmlNormalAndBlocked, /Lease\(!=Exec\)/);
  assert.match(htmlNormalAndBlocked, /BEST_EFFORT \| Gaps: #38, #365/);

  const htmlUnknown = renderMalHtml(null, null);
  assert.match(htmlUnknown, /OFFLINE/);
  assert.match(htmlUnknown, /UNKNOWN/);
  assert.match(htmlUnknown, /BEST_EFFORT \| Gaps: #38, #365/);
});

test('app.js browser script runs via vm for component=mal with explicit expectedVersion and non-overlapping timer', async () => {
  const appPath = path.resolve(__dirname, '../ui/app.js');
  const code = fs.readFileSync(appPath, 'utf8');
  const ipcCalls = [];
  const intervals = [];
  const rootEl = {
    innerHTML: '',
    querySelectorAll: () => [],
  };

  let resolvePendingMal;
  const invoke = (cmd, args) => {
    ipcCalls.push({ cmd, args });
    if (cmd === 'get_poc_state') {
      return Promise.resolve({ windows: [{ label: 'mal', dwm: { fallbackActive: true } }] });
    }
    if (cmd === 'read_mal_live_cmd') {
      if (ipcCalls.filter((c) => c.cmd === 'read_mal_live_cmd').length === 1) {
        return new Promise((resolve) => {
          resolvePendingMal = resolve;
        });
      }
      return Promise.reject(new Error('IPC lost'));
    }
    return Promise.resolve(null);
  };

  const sandbox = {
    URLSearchParams,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    Boolean,
    Error,
    Promise,
    window: {
      location: { search: '?component=mal' },
      __TAURI__: { core: { invoke } },
    },
    document: {
      getElementById: (id) => (id === 'app' ? rootEl : null),
    },
    setInterval: (fn, ms) => {
      intervals.push({ fn, ms });
      return intervals.length;
    },
    clearInterval: () => {},
  };

  vm.runInNewContext(code, sandbox, { filename: appPath });
  await new Promise((r) => setImmediate(r));

  const malCalls = () => ipcCalls.filter((c) => c.cmd === 'read_mal_live_cmd');
  assert.equal(malCalls().length, 1);
  assert.equal(malCalls()[0].args.expectedVersion, MAL_EXPECTED_VERSION);
  assert.equal(intervals.length, 1);
  assert.equal(intervals[0].ms, 10000);

  // Timer fires while initial read_mal_live_cmd is still in flight -> must not overlap.
  await intervals[0].fn();
  assert.equal(malCalls().length, 1);
  const domainCalls = () =>
    ipcCalls.filter((c) => c.cmd === 'read_authorized_domain_status_cmd');
  assert.equal(domainCalls().length, 1);
  assert.deepEqual(Object.keys(domainCalls()[0].args), ['expectedVersion']);
  assert.equal(domainCalls()[0].args.expectedVersion, AUTH_DOMAIN_EXPECTED_VERSION);

  resolvePendingMal({
    readonly: true,
    schemaVersion: MAL_EXPECTED_VERSION,
    consistency: 'BEST_EFFORT',
    atomicity: 'BEST_EFFORT',
    sourceMode: 'REAL_READONLY',
    connectivity: 'ONLINE',
    pauseState: 'UNKNOWN',
    freshness: 'FRESH',
    executionEvidence: 'VERIFIED_ACTIVITY',
    staleRetained: false,
    counts: { rows: 1, truncated: false },
    rows: [
      {
        key: 'T:VM',
        project: 'VmLiveProj',
        phase: 'GENERATING',
        source: 'event',
        sourceAt: '2026-12-30T12:00:00.000Z',
        freshness: 'FRESH',
        nextRun: { state: 'UNKNOWN', at: null, source: null },
        blocker: null,
        executionEvidence: 'VERIFIED_ACTIVITY',
        observedActivity: { source: 'event', at: '2026-12-30T12:00:00.000Z', evidence: 'GENERATING' },
        worker: { leaseState: 'ACTIVE', role: 'IDENTITY_ONLY_NOT_EXECUTION_PROOF' },
        buildRefusal: null,
      },
    ],
    gaps: [{ id: '#38' }, { id: '#365' }],
    warnings: [],
  });
  await new Promise((r) => setImmediate(r));
  assert.match(rootEl.innerHTML, /VmLiveProj \/\/ GENERATING/);
  assert.match(rootEl.innerHTML, /ONLINE/);

  // Subsequent timer tick fails IPC -> retains STALE row in rendered HTML.
  await intervals[0].fn();
  await new Promise((r) => setImmediate(r));
  assert.equal(malCalls().length, 2);
  assert.match(rootEl.innerHTML, /OFFLINE/);
  assert.match(rootEl.innerHTML, /STALE \(RETAINED\)/);
  assert.match(rootEl.innerHTML, /VmLiveProj \/\/ GENERATING/);
});

test('app.js component=domains sends no paths/commands, prevents overlap, and grades L0 vs L3 quietly', async () => {
  const appPath = path.resolve(__dirname, '../ui/app.js');
  const code = fs.readFileSync(appPath, 'utf8');
  const ipcCalls = [];
  const intervals = [];
  const rootEl = {
    innerHTML: '',
    querySelectorAll: () => [],
  };

  let resolvePending;
  const invoke = (cmd, args) => {
    ipcCalls.push({ cmd, args });
    if (cmd === 'get_poc_state') {
      return Promise.resolve({ windows: [{ label: 'domains', dwm: { fallbackActive: true } }] });
    }
    if (cmd === 'read_authorized_domain_status_cmd') {
      return new Promise((resolve) => {
        resolvePending = resolve;
      });
    }
    return Promise.resolve(null);
  };

  const sandbox = {
    URLSearchParams,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    Boolean,
    Error,
    Promise,
    window: {
      location: { search: '?component=domains' },
      __TAURI__: { core: { invoke } },
    },
    document: {
      getElementById: (id) => (id === 'app' ? rootEl : null),
    },
    setInterval: (fn, ms) => {
      intervals.push({ fn, ms });
      return intervals.length;
    },
    clearInterval: () => {},
  };

  vm.runInNewContext(code, sandbox, { filename: appPath });
  await new Promise((r) => setImmediate(r));

  const domainCalls = () => ipcCalls.filter((c) => c.cmd === 'read_authorized_domain_status_cmd');
  assert.equal(domainCalls().length, 1);
  assert.deepEqual(Object.keys(domainCalls()[0].args), ['expectedVersion']);
  assert.equal(domainCalls()[0].args.expectedVersion, AUTH_DOMAIN_EXPECTED_VERSION);

  // Overlapping timer tick must be skipped.
  await intervals[0].fn();
  assert.equal(domainCalls().length, 1);

  resolvePending({
    readonly: true,
    schemaVersion: AUTH_DOMAIN_EXPECTED_VERSION,
    connectivity: 'ONLINE',
    overallState: 'OBSERVED',
    freshness: 'FRESH',
    identityState: 'VERIFIED',
    configState: 'LOADED',
    proofOfRunning: false,
    anomaly: false,
    domains: [{ domainId: 'd1', mode: 'READ_ONLY', state: 'OBSERVED', proofOfRunning: false }],
    slots: [
      {
        slotId: 's1',
        taskId: 'TASK-D1',
        status: 'OBSERVED',
        freshness: 'FRESH',
        execution: 'RECORDED',
        executionAt: '2027-01-02T05:30:00.000Z',
        activityNow: 'UNKNOWN',
        review: 'OK',
        lease: 'HELD',
        receipt: { present: true, state: 'ACCEPTED', level: 'L0', equivalentToL3: false },
        proofOfRunning: false,
        anomaly: false,
      },
    ],
    truncated: false,
    warnings: [],
  });
  await new Promise((r) => setImmediate(r));

  assert.match(rootEl.innerHTML, /TASK-D1 \/\/ OBSERVED/);
  assert.match(rootEl.innerHTML, /L0 ACCEPTED \(!=L3\)/);
  assert.match(rootEl.innerHTML, /RO!=Running/);
  assert.equal(rootEl.innerHTML.includes('badge-warn'), false);
  assert.equal(rootEl.innerHTML.includes('·'), false);

  const multiHtml = renderAuthorizedDomainsHtml(null, {
    connectivity: 'ONLINE',
    overallState: 'OBSERVED',
    freshness: 'FRESH',
    identityState: 'VERIFIED',
    configState: 'LOADED',
    anomaly: false,
    domains: [],
    slots: [
      {
        slotId: 's-multi',
        taskId: 'TASK-M1',
        status: 'COMPLETED',
        freshness: 'FRESH',
        execution: 'RECORDED',
        executionAt: '2027-01-02T05:30:00.000Z',
        activityNow: 'UNKNOWN',
        review: 'OK',
        lease: 'HELD',
        receipt: {
          present: true,
          state: 'MULTIPLE_VERIFIED_RECEIPTS',
          level: 'MULTIPLE',
          equivalentToL3: true,
          totalCount: 3,
          l0Count: 1,
          l3Count: 2,
          otherCount: 0,
          truncated: false,
        },
        proofOfRunning: false,
        anomaly: false,
      },
    ],
    warnings: [],
  });
  assert.match(multiHtml, /MULTI\(3: L3:2,L0:1\)/);
  assert.equal(multiHtml.includes('badge-warn'), false);
  assert.equal(multiHtml.includes('·'), false);

  const anomalyHtml = renderAuthorizedDomainsHtml(null, {
    connectivity: 'OFFLINE',
    overallState: 'IDENTITY_MISMATCH',
    freshness: 'STALE',
    identityState: 'MISMATCH',
    configState: 'LOADED',
    anomaly: true,
    domains: [],
    slots: [],
    warnings: ['IDENTITY_MISMATCH'],
  });
  assert.match(anomalyHtml, /badge-warn/);
  assert.match(anomalyHtml, /IDENTITY_MISMATCH/);

  // Existing MAL window embeds read-only authorized domains quietly without creating new windows.
  const malWithDomainsHtml = renderMalHtml(
    null,
    {
      readonly: true,
      consistency: 'BEST_EFFORT',
      atomicity: 'BEST_EFFORT',
      sourceMode: 'REAL_READONLY',
      connectivity: 'ONLINE',
      pauseState: 'UNKNOWN',
      freshness: 'FRESH',
      executionEvidence: 'UNKNOWN',
      staleRetained: false,
      counts: { rows: 0, truncated: false },
      rows: [],
      gaps: [{ id: '#38' }, { id: '#365' }],
      warnings: [],
    },
    'mal',
    {
      connectivity: 'ONLINE',
      overallState: 'OBSERVED',
      freshness: 'FRESH',
      identityState: 'VERIFIED',
      configState: 'LOADED',
      anomaly: false,
      domains: [{ domainId: 'litorbit-visual', mode: 'READ_ONLY', state: 'OBSERVED' }],
      slots: [
        {
          slotId: 'slot-1',
          taskId: 'TASK-PHASE-L3',
          phase: 'OBSERVED',
          status: 'UNKNOWN',
          freshness: 'FRESH',
          activityNow: 'UNKNOWN',
          lease: 'UNKNOWN',
          receipt: {
            present: true,
            state: 'L3_EXACT_READBACK',
            level: 'L3',
            equivalentToL3: true,
            totalCount: 1,
            l0Count: 0,
            l3Count: 1,
            otherCount: 0,
          },
          proofOfRunning: false,
          anomaly: false,
        },
        {
          slotId: 'slot-2',
          taskId: 'TASK-MULTI-MIX',
          phase: 'COMPLETED',
          status: 'COMPLETED',
          freshness: 'FRESH',
          activityNow: 'UNKNOWN',
          lease: 'HELD',
          receipt: {
            present: true,
            state: 'MULTIPLE_VERIFIED_RECEIPTS',
            level: 'MULTIPLE',
            equivalentToL3: true,
            totalCount: 2,
            l0Count: 1,
            l3Count: 1,
            otherCount: 0,
            truncated: false,
          },
          proofOfRunning: false,
          anomaly: false,
        },
      ],
      warnings: [],
    }
  );
  assert.match(malWithDomainsHtml, /Authorized Domains \(RO\)/);
  assert.match(malWithDomainsHtml, /TASK-PHASE-L3 \/\/ OBSERVED/);
  assert.match(malWithDomainsHtml, /L3_EXACT_READBACK/);
  assert.match(malWithDomainsHtml, /TASK-MULTI-MIX \/\/ COMPLETED/);
  assert.match(malWithDomainsHtml, /MULTI\(2: L3:1,L0:1\)/);
  assert.equal(malWithDomainsHtml.includes('badge-warn'), false);
  assert.equal(malWithDomainsHtml.includes('·'), false);
});
