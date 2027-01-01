'use strict';

/**
 * Fixed, restricted Node helper entry point for Litorbit Desktop POC.
 *
 * Invoked by `desktop-poc/src-tauri/src/mal_bridge.rs` using whitelisted CLI
 * flags only. Delegates strictly to `desktop-poc/ui/mal-readonly-bridge.cjs`
 * -> `integrations/mal-readonly.cjs` (`readMalSnapshot` & `reconcileMalSnapshots`).
 *
 * - No arbitrary commands, no network, no writes, no credential/prompt reads.
 * - Enforces bounded stdin (for previous snapshot reconciliation) and bounded
 *   JSON stdout output.
 */

const fs = require('node:fs');
const {
  SCHEMA_VERSION,
  readLiveMalSnapshot,
  projectLiveSnapshotToView,
} = require('./ui/mal-readonly-bridge.cjs');

const MAX_STDIN_BYTES = 262144; // 256 KiB
const MAX_OUTPUT_BYTES = 491520; // 480 KiB (strictly under Rust 512 KiB cap)

function parseCliArgs(argv) {
  const args = Array.isArray(argv) ? argv : [];
  const parsed = {
    mode: 'snapshot',
    expectedVersion: null,
    runtimeRoot: null,
    dataRoot: null,
    runtimeCommit: null,
    previousSnapshotStdin: false,
  };

  for (const arg of args) {
    if (typeof arg !== 'string' || /[\u0000-\u001f\u007f]/.test(arg)) {
      return { error: 'INVALID_CLI_ARGUMENT' };
    }
    if (!arg.startsWith('--')) {
      return { error: 'UNEXPECTED_POSITIONAL_ARGUMENT' };
    }
    if (arg === '--previous-snapshot-stdin') {
      parsed.previousSnapshotStdin = true;
      continue;
    }
    const eqIdx = arg.indexOf('=');
    if (eqIdx === -1) {
      return { error: 'UNKNOWN_CLI_FLAG' };
    }
    const flag = arg.slice(0, eqIdx);
    const val = arg.slice(eqIdx + 1);
    switch (flag) {
      case '--mode':
        if (val !== 'snapshot') return { error: 'UNSUPPORTED_MODE' };
        parsed.mode = val;
        break;
      case '--expected-version':
        parsed.expectedVersion = val;
        break;
      case '--runtime-root':
        parsed.runtimeRoot = val;
        break;
      case '--data-root':
        parsed.dataRoot = val;
        break;
      case '--runtime-commit':
        parsed.runtimeCommit = val;
        break;
      default:
        return { error: 'UNKNOWN_CLI_FLAG' };
    }
  }

  return { value: parsed };
}

function readBoundedStdin(fd = 0, maxBytes = MAX_STDIN_BYTES) {
  try {
    const chunks = [];
    let total = 0;
    const buf = Buffer.allocUnsafe(8192);
    while (true) {
      let bytesRead = 0;
      try {
        bytesRead = fs.readSync(fd, buf, 0, buf.length, null);
      } catch (err) {
        if (err && err.code === 'EAGAIN') continue;
        throw err;
      }
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > maxBytes) {
        return { error: 'PREVIOUS_SNAPSHOT_TOO_LARGE' };
      }
      chunks.push(Buffer.from(buf.subarray(0, bytesRead)));
    }
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    if (!raw) return { value: null };
    return { value: JSON.parse(raw) };
  } catch {
    return { error: 'PREVIOUS_SNAPSHOT_INVALID' };
  }
}

function serializeBoundedView(view, maxBytes = MAX_OUTPUT_BYTES) {
  if (!view || typeof view !== 'object') {
    const err = new Error('INVALID_VIEW: view must be a non-null object');
    err.code = 'INVALID_VIEW';
    throw err;
  }
  if (typeof maxBytes !== 'number' || !Number.isFinite(maxBytes) || maxBytes <= 0) {
    const err = new Error(
      `OUTPUT_BUDGET_INVALID: maxBytes must be a positive finite number, got ${maxBytes}`
    );
    err.code = 'OUTPUT_BUDGET_INVALID';
    throw err;
  }

  let out = JSON.stringify(view);
  if (Buffer.byteLength(out, 'utf8') <= maxBytes) {
    return out;
  }

  const baseWarnings = Array.isArray(view.warnings) ? [...view.warnings] : [];
  const firstEight = baseWarnings.slice(0, 8);
  const warnings = firstEight.includes('OUTPUT_BOUNDED')
    ? firstEight
    : [...baseWarnings.slice(0, 7), 'OUTPUT_BOUNDED'];

  const trimmed = {
    ...view,
    counts: { ...(view.counts || {}), truncated: true },
    rows: Array.isArray(view.rows) ? [...view.rows] : [],
    warnings,
  };
  trimmed.counts.rows = trimmed.rows.length;

  out = JSON.stringify(trimmed);
  while (trimmed.rows.length > 0 && Buffer.byteLength(out, 'utf8') > maxBytes) {
    trimmed.rows.pop();
    trimmed.counts.rows = trimmed.rows.length;
    out = JSON.stringify(trimmed);
  }

  const finalBytes = Buffer.byteLength(out, 'utf8');
  if (finalBytes > maxBytes) {
    const err = new Error(
      `OUTPUT_BUDGET_INSUFFICIENT: minimal bounded view (${finalBytes} bytes) exceeds budget (${maxBytes} bytes)`
    );
    err.code = 'OUTPUT_BUDGET_INSUFFICIENT';
    err.actualBytes = finalBytes;
    err.maxBytes = maxBytes;
    throw err;
  }
  return out;
}

function fetchLiveMalView(options = {}) {
  return readLiveMalSnapshot(options);
}

function runCli(argv, io = {}) {
  const nowMs = Number.isFinite(io.now) ? io.now : Date.now();
  const maxOutputBytes =
    io.maxOutputBytes !== undefined ? io.maxOutputBytes : MAX_OUTPUT_BYTES;
  const parsed = parseCliArgs(argv);
  if (parsed.error) {
    const errView = projectLiveSnapshotToView(
      {
        schema_version: SCHEMA_VERSION,
        connectivity: 'OFFLINE',
        warnings: [parsed.error],
      },
      null,
      { now: nowMs, expectedVersion: SCHEMA_VERSION }
    );
    const json = serializeBoundedView(errView, maxOutputBytes);
    if (typeof io.writeStdout === 'function') io.writeStdout(json + '\n');
    return { exitCode: 1, view: errView, json };
  }

  const opts = parsed.value;
  const env =
    io.environment && typeof io.environment === 'object'
      ? io.environment
      : {
          LITORBIT_MAL_RUNTIME_ROOT: process.env.LITORBIT_MAL_RUNTIME_ROOT,
          CONTROLLER_LOOP_ROOT: process.env.CONTROLLER_LOOP_ROOT,
          LITORBIT_MAL_RUNTIME_COMMIT: process.env.LITORBIT_MAL_RUNTIME_COMMIT,
        };

  let previousSnapshot = io.previousSnapshot ?? null;
  let extraWarning = null;
  if (opts.previousSnapshotStdin && previousSnapshot === null) {
    const stdinResult =
      typeof io.readStdin === 'function'
        ? io.readStdin(MAX_STDIN_BYTES)
        : readBoundedStdin(0, MAX_STDIN_BYTES);
    if (stdinResult.error) {
      extraWarning = stdinResult.error;
    } else {
      previousSnapshot = stdinResult.value;
    }
  }

  const view = fetchLiveMalView({
    runtimeRoot: opts.runtimeRoot ?? env.LITORBIT_MAL_RUNTIME_ROOT,
    dataRoot: opts.dataRoot ?? env.CONTROLLER_LOOP_ROOT,
    runtimeCommit: opts.runtimeCommit ?? env.LITORBIT_MAL_RUNTIME_COMMIT,
    expectedVersion: opts.expectedVersion,
    previousSnapshot,
    environment: env,
    now: nowMs,
    synthetic: io.synthetic,
    projections: io.projections,
    loadModule: io.loadModule,
  });

  if (extraWarning && Array.isArray(view.warnings) && !view.warnings.includes(extraWarning)) {
    view.warnings = [extraWarning, ...view.warnings].slice(0, 8);
  }

  const json = serializeBoundedView(view, maxOutputBytes);
  if (typeof io.writeStdout === 'function') io.writeStdout(json + '\n');
  return { exitCode: 0, view, json };
}

if (require.main === module) {
  const result = runCli(process.argv.slice(2), {
    writeStdout: (line) => process.stdout.write(line),
  });
  process.exitCode = result.exitCode;
}

module.exports = {
  MAX_STDIN_BYTES,
  MAX_OUTPUT_BYTES,
  parseCliArgs,
  serializeBoundedView,
  fetchLiveMalView,
  runCli,
};
