'use strict';

/**
 * Restricted, read-only Node helper for PR379 authorized domain status.
 *
 * Calls verified PR379 release contract:
 *   src/viz/gui/control-authorized-domains.js -> readAuthorizedDomainSlots({
 *     now, primaryRoot, configFile, projectSlots
 *   })
 *   where projectSlots = src/viz/gui/control-status.js -> readDynamicSlots.
 *
 * Security invariants:
 * - Fail-closed on release commit, pinned release tree SHA256 (package.json + src/**),
 *   symlinks, extra/missing files, ops-provided config SHA256, and domain/project/controller identity.
 * - Accepts config paths only from ops-provided environment or whitelisted
 *   native host CLI flags; never accepts arbitrary commands or frontend paths.
 * - Emits only bounded identifiers, states, timestamps, and receipt summaries.
 * - Never copies raw upstream text, logs, prompts, or receipt bodies.
 * - Historical COMPLETED, leases, ONLINE, and READ_ONLY domains never prove current activity.
 * - Official receipt states handled explicitly:
 *     L0_COMMENT_CREATED, L3_EXACT_READBACK, MULTIPLE_VERIFIED_RECEIPTS.
 * - L0 receipts are never treated as equivalent to L3 receipts.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const AUTH_DOMAIN_SCHEMA_VERSION = 'litorbit.authorized_domains.readonly.v1';
const SUPPORTED_CONFIG_SCHEMA_VERSION = 1;
const PINNED_RELEASE_COMMIT = 'c18b10168db2c798b6af2c00120ee46c4e723c13';
const PINNED_RELEASE_TREE_SHA256 =
  '5E201BA46AB1A699B66692B3DE4D6E96A8433411451EA16C2E02882CAEAC1F56';
const PINNED_RELEASE_FILE_COUNT = 194;

const FRESHNESS_MS = 120_000;
const MAX_FUTURE_SKEW_MS = 300_000;
const MAX_CONFIG_BYTES = 131_072; // 128 KiB
const MAX_OUTPUT_BYTES = 262_144; // 256 KiB (strictly under Rust cap)
const MAX_DOMAINS = 16;
const MAX_SLOTS = 25;
const MAX_RECEIPT_ITEMS = 8;
const MAX_WARNINGS = 8;
const MAX_ID_LEN = 64;

const SAFE_ID_RE = /^[A-Za-z0-9._:/-]{1,64}$/;
const SAFE_STATE_RE = /^[A-Z0-9_:-]{1,48}$/;
const SHA256_HEX_RE = /^[0-9A-Fa-f]{64}$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

const ANOMALY_STATES = new Set([
  'OFFLINE',
  'STALE',
  'EXPIRED',
  'FAILED',
  'ERROR',
  'REJECTED',
  'MISMATCH',
  'REVOKED',
  'DENIED',
  'MISSING',
  'INVALID',
  'UNVERIFIED',
  'BLOCKED',
]);

function hasControlChars(val) {
  return typeof val === 'string' && CONTROL_CHAR_RE.test(val);
}

function sanitizeId(val, fallback = null) {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  if (!trimmed || trimmed.length > MAX_ID_LEN || hasControlChars(trimmed)) {
    return fallback;
  }
  return SAFE_ID_RE.test(trimmed) ? trimmed : fallback;
}

function sanitizeStateToken(val, fallback = 'UNKNOWN') {
  if (typeof val !== 'string') return fallback;
  const upper = val.trim().toUpperCase().replace(/[^A-Z0-9_:-]+/g, '_');
  if (!upper || upper.length > 48 || hasControlChars(upper)) {
    return fallback;
  }
  return SAFE_STATE_RE.test(upper) ? upper : fallback;
}

function normalizeSha256Hex(val) {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!SHA256_HEX_RE.test(trimmed)) return null;
  return trimmed.toUpperCase();
}

function sha256Upper(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex').toUpperCase();
}

function normalizeIsoTimestamp(val) {
  if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
    return new Date(val).toISOString();
  }
  if (typeof val !== 'string' || !val.trim() || hasControlChars(val)) {
    return null;
  }
  const ms = Date.parse(val.trim());
  if (!Number.isFinite(ms) || ms < 0) return null;
  return new Date(ms).toISOString();
}

function classifyFreshness(isoTimestamp, nowMs, freshnessMs = FRESHNESS_MS) {
  if (!isoTimestamp || !Number.isFinite(nowMs)) return 'UNKNOWN';
  const ts = Date.parse(isoTimestamp);
  if (!Number.isFinite(ts)) return 'UNKNOWN';
  if (ts - nowMs > MAX_FUTURE_SKEW_MS) return 'UNKNOWN';
  if (nowMs - ts > freshnessMs) return 'STALE';
  return 'FRESH';
}

function extractReceiptLevel(receipt) {
  if (!receipt || typeof receipt !== 'object') return 'UNKNOWN';
  const state = typeof receipt.state === 'string' ? receipt.state.trim().toUpperCase() : '';
  if (state === 'L0_COMMENT_CREATED') return 'L0';
  if (state === 'L3_EXACT_READBACK') return 'L3';
  const candidates = [receipt.level, receipt.tier, receipt.grade, receipt.state];
  for (const cand of candidates) {
    if (typeof cand !== 'string') continue;
    const upper = cand.trim().toUpperCase();
    const match = upper.match(/\b(L[0-3])\b/);
    if (match) return match[1];
    if (/^L[0-3]$/.test(upper)) return upper;
  }
  return 'UNKNOWN';
}

function isReceiptAnomalyState(stateToken) {
  if (!stateToken || stateToken === 'UNKNOWN') return false;
  for (const word of [
    'FAIL',
    'REJECT',
    'EXPIRE',
    'REVOKE',
    'INVALID',
    'ERROR',
    'MISMATCH',
    'DENIED',
  ]) {
    if (stateToken.includes(word)) return true;
  }
  return false;
}

function emptyReceiptSummary() {
  return {
    present: false,
    state: 'UNKNOWN',
    level: 'UNKNOWN',
    at: null,
    summary: 'RECEIPT_UNKNOWN',
    equivalentToL3: false,
    totalCount: 0,
    l0Count: 0,
    l3Count: 0,
    otherCount: 0,
    items: [],
    truncated: false,
  };
}

function summarizeReceipt(receipt) {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
    return emptyReceiptSummary();
  }

  const state = sanitizeStateToken(receipt.state, 'UNKNOWN');
  const at = normalizeIsoTimestamp(receipt.at ?? receipt.receipt_at ?? receipt.observed_at);

  if (state === 'L0_COMMENT_CREATED') {
    return {
      present: true,
      state: 'L0_COMMENT_CREATED',
      level: 'L0',
      at,
      summary: 'L0_COMMENT_CREATED',
      equivalentToL3: false,
      totalCount: 1,
      l0Count: 1,
      l3Count: 0,
      otherCount: 0,
      items: [{ state: 'L0_COMMENT_CREATED', level: 'L0', at }],
      truncated: false,
    };
  }

  if (state === 'L3_EXACT_READBACK') {
    return {
      present: true,
      state: 'L3_EXACT_READBACK',
      level: 'L3',
      at,
      summary: 'L3_EXACT_READBACK',
      equivalentToL3: true,
      totalCount: 1,
      l0Count: 0,
      l3Count: 1,
      otherCount: 0,
      items: [{ state: 'L3_EXACT_READBACK', level: 'L3', at }],
      truncated: false,
    };
  }

  if (state === 'MULTIPLE_VERIFIED_RECEIPTS') {
    const rawItems = Array.isArray(receipt.receipts) ? receipt.receipts : [];
    let l0Count = 0;
    let l3Count = 0;
    let otherCount = 0;
    let anyBadItem = false;
    let latestAt = at;
    const items = [];

    for (const rawItem of rawItems) {
      if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
        otherCount += 1;
        anyBadItem = true;
        if (items.length < MAX_RECEIPT_ITEMS) {
          items.push({ state: 'INVALID', level: 'UNKNOWN', at: null });
        }
        continue;
      }
      const itemState = sanitizeStateToken(rawItem.state, 'UNKNOWN');
      const itemAt = normalizeIsoTimestamp(
        rawItem.at ?? rawItem.receipt_at ?? rawItem.observed_at
      );
      if (itemAt && (!latestAt || Date.parse(itemAt) > Date.parse(latestAt))) {
        latestAt = itemAt;
      }
      let itemLevel = 'UNKNOWN';
      if (itemState === 'L0_COMMENT_CREATED') {
        itemLevel = 'L0';
        l0Count += 1;
      } else if (itemState === 'L3_EXACT_READBACK') {
        itemLevel = 'L3';
        l3Count += 1;
      } else {
        itemLevel = extractReceiptLevel(rawItem);
        otherCount += 1;
        if (isReceiptAnomalyState(itemState)) {
          anyBadItem = true;
        }
      }
      if (items.length < MAX_RECEIPT_ITEMS) {
        items.push({
          state: itemState,
          level: itemLevel,
          at: itemAt,
        });
      }
    }

    const totalCount = l0Count + l3Count + otherCount;
    const level =
      totalCount === 0
        ? 'UNKNOWN'
        : l3Count > 0 && l0Count === 0 && otherCount === 0
          ? 'L3'
          : l0Count > 0 && l3Count === 0 && otherCount === 0
            ? 'L0'
            : 'MULTIPLE';
    const summaryParts = [];
    if (l3Count > 0) summaryParts.push(`L3:${l3Count}`);
    if (l0Count > 0) summaryParts.push(`L0:${l0Count}`);
    if (otherCount > 0) summaryParts.push(`OTHER:${otherCount}`);
    const summary = totalCount === 0 ? 'MULTI_EMPTY' : `MULTI(${summaryParts.join(',')})`;

    return {
      present: true,
      state: 'MULTIPLE_VERIFIED_RECEIPTS',
      level,
      at: latestAt,
      summary,
      equivalentToL3: l3Count > 0 && !anyBadItem,
      totalCount,
      l0Count,
      l3Count,
      otherCount,
      items,
      truncated: rawItems.length > MAX_RECEIPT_ITEMS,
    };
  }

  // Non-official / fallback receipt states: never equate to L3.
  const level = extractReceiptLevel(receipt);
  const badState = isReceiptAnomalyState(state);
  return {
    present: true,
    state,
    level,
    at,
    summary: badState
      ? `${level === 'UNKNOWN' ? 'RECEIPT' : level}_${state}`
      : state === 'UNKNOWN'
        ? 'RECEIPT_UNKNOWN'
        : `${level === 'UNKNOWN' ? 'RECEIPT' : level}_${state}`,
    equivalentToL3: false,
    totalCount: 1,
    l0Count: level === 'L0' ? 1 : 0,
    l3Count: level === 'L3' ? 1 : 0,
    otherCount: level === 'L0' || level === 'L3' ? 0 : 1,
    items: [{ state, level, at }],
    truncated: false,
  };
}

function isAnomalyToken(token) {
  if (typeof token !== 'string') return false;
  const upper = token.toUpperCase();
  if (ANOMALY_STATES.has(upper)) return true;
  for (const word of [
    'FAIL',
    'ERROR',
    'EXPIRE',
    'MISMATCH',
    'REJECT',
    'REVOKE',
    'UNVERIFIED',
    'DENIED',
  ]) {
    if (upper.includes(word)) return true;
  }
  return false;
}

function pushWarning(warnings, code) {
  const clean = sanitizeStateToken(code, 'UNKNOWN_WARNING');
  if (!warnings.includes(clean) && warnings.length < MAX_WARNINGS) {
    warnings.push(clean);
  }
}

function makeOfflineView(expectedVersion, nowMs, warningCode, overrides = {}) {
  const warnings = [];
  if (warningCode) pushWarning(warnings, warningCode);
  return {
    readonly: true,
    schemaVersion: AUTH_DOMAIN_SCHEMA_VERSION,
    expectedVersion: expectedVersion ? String(expectedVersion).slice(0, MAX_ID_LEN) : null,
    releaseCommit: overrides.releaseCommit ?? null,
    observedAt: new Date(Number.isFinite(nowMs) ? nowMs : Date.now()).toISOString(),
    connectivity: 'OFFLINE',
    overallState: overrides.overallState || 'UNKNOWN',
    freshness: 'UNKNOWN',
    identityState: overrides.identityState || 'UNVERIFIED',
    configState: overrides.configState || 'UNKNOWN',
    proofOfRunning: false,
    anomaly: overrides.anomaly !== undefined ? Boolean(overrides.anomaly) : true,
    domains: [],
    slots: [],
    truncated: false,
    warnings,
  };
}

function parseCliArgs(argv) {
  const args = Array.isArray(argv) ? argv : [];
  const parsed = {
    mode: 'snapshot',
    expectedVersion: null,
    runtimeRoot: null,
    primaryRoot: null,
    configFile: null,
    runtimeCommit: null,
    expectedConfigSha256: null,
    expectedDomainId: null,
    expectedProjectId: null,
    expectedControllerId: null,
  };

  for (const arg of args) {
    if (typeof arg !== 'string' || hasControlChars(arg)) {
      return { error: 'INVALID_CLI_ARGUMENT' };
    }
    if (!arg.startsWith('--')) {
      return { error: 'UNEXPECTED_POSITIONAL_ARGUMENT' };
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
      case '--primary-root':
        parsed.primaryRoot = val;
        break;
      case '--config-file':
        parsed.configFile = val;
        break;
      case '--runtime-commit':
        parsed.runtimeCommit = val;
        break;
      case '--expected-config-sha256':
        parsed.expectedConfigSha256 = val;
        break;
      case '--expected-domain-id':
        parsed.expectedDomainId = val;
        break;
      case '--expected-project-id':
        parsed.expectedProjectId = val;
        break;
      case '--expected-controller-id':
        parsed.expectedControllerId = val;
        break;
      default:
        return { error: 'UNKNOWN_CLI_FLAG' };
    }
  }

  return { value: parsed };
}

/**
 * Computes the pinned aggregate SHA256 digest over:
 *   - root `package.json`
 *   - every regular file under `src/`
 *
 * Rejects any symbolic link (root, package.json, src, or any nested entry)
 * and any non-file/non-directory entry.
 *
 * Algorithm:
 *   Sort relative POSIX paths using JS default lexicographical sort,
 *   append UTF8(relative + '\0' + UPPER_FILE_SHA256 + '\n') for each file,
 *   return uppercase aggregate SHA256 hex.
 */
function computeReleaseTreeDigest(runtimeRoot) {
  if (!runtimeRoot || typeof runtimeRoot !== 'string' || !runtimeRoot.trim() || hasControlChars(runtimeRoot)) {
    return { error: 'RUNTIME_ROOT_UNAVAILABLE' };
  }
  const rootPath = runtimeRoot.trim();

  let rootStat;
  try {
    rootStat = fs.lstatSync(rootPath);
  } catch {
    return { error: 'RUNTIME_ROOT_UNAVAILABLE' };
  }
  if (rootStat.isSymbolicLink()) {
    return { error: 'RELEASE_SYMLINK_FORBIDDEN' };
  }
  if (!rootStat.isDirectory()) {
    return { error: 'RUNTIME_ROOT_UNAVAILABLE' };
  }

  const pkgPath = path.join(rootPath, 'package.json');
  let pkgStat;
  try {
    pkgStat = fs.lstatSync(pkgPath);
  } catch {
    return { error: 'RELEASE_PACKAGE_MISSING' };
  }
  if (pkgStat.isSymbolicLink()) {
    return { error: 'RELEASE_SYMLINK_FORBIDDEN' };
  }
  if (!pkgStat.isFile()) {
    return { error: 'RELEASE_PACKAGE_INVALID' };
  }

  const srcDir = path.join(rootPath, 'src');
  let srcStat;
  try {
    srcStat = fs.lstatSync(srcDir);
  } catch {
    return { error: 'RELEASE_SRC_MISSING' };
  }
  if (srcStat.isSymbolicLink()) {
    return { error: 'RELEASE_SYMLINK_FORBIDDEN' };
  }
  if (!srcStat.isDirectory()) {
    return { error: 'RELEASE_SRC_INVALID' };
  }

  const relativeFiles = ['package.json'];
  const stack = [srcDir];

  while (stack.length > 0) {
    const currentDir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(currentDir);
    } catch {
      return { error: 'RELEASE_READ_FAILED' };
    }
    for (const name of entries) {
      const fullPath = path.join(currentDir, name);
      let st;
      try {
        st = fs.lstatSync(fullPath);
      } catch {
        return { error: 'RELEASE_READ_FAILED' };
      }
      if (st.isSymbolicLink()) {
        return { error: 'RELEASE_SYMLINK_FORBIDDEN' };
      }
      if (st.isDirectory()) {
        stack.push(fullPath);
      } else if (st.isFile()) {
        const relPosix = path.relative(rootPath, fullPath).split(path.sep).join('/');
        relativeFiles.push(relPosix);
      } else {
        return { error: 'RELEASE_UNSUPPORTED_ENTRY' };
      }
    }
  }

  // JS default lexicographical sort (no comparator).
  relativeFiles.sort();

  const aggregate = crypto.createHash('sha256');
  for (const relPosix of relativeFiles) {
    const fullPath = path.join(rootPath, ...relPosix.split('/'));
    let fileBuf;
    try {
      fileBuf = fs.readFileSync(fullPath);
    } catch {
      return { error: 'RELEASE_READ_FAILED' };
    }
    const fileDigest = sha256Upper(fileBuf);
    aggregate.update(`${relPosix}\0${fileDigest}\n`, 'utf8');
  }

  return {
    ok: true,
    fileCount: relativeFiles.length,
    digest: aggregate.digest('hex').toUpperCase(),
  };
}

function verifyReleaseTree(
  runtimeRoot,
  expectedDigest = PINNED_RELEASE_TREE_SHA256,
  expectedFileCount = PINNED_RELEASE_FILE_COUNT
) {
  const normExpected = normalizeSha256Hex(expectedDigest);
  if (!normExpected) {
    return { error: 'RELEASE_DIGEST_INVALID' };
  }
  const computed = computeReleaseTreeDigest(runtimeRoot);
  if (!computed.ok) {
    return computed;
  }
  if (
    Number.isInteger(expectedFileCount) &&
    expectedFileCount > 0 &&
    computed.fileCount !== expectedFileCount
  ) {
    return {
      error: 'RELEASE_DIGEST_MISMATCH',
      fileCount: computed.fileCount,
      digest: computed.digest,
    };
  }
  if (computed.digest !== normExpected) {
    return {
      error: 'RELEASE_DIGEST_MISMATCH',
      fileCount: computed.fileCount,
      digest: computed.digest,
    };
  }
  return {
    ok: true,
    fileCount: computed.fileCount,
    digest: computed.digest,
  };
}

function validateExpectedIdentity(options) {
  const fields = [
    ['expectedDomainId', options.expectedDomainId],
    ['expectedProjectId', options.expectedProjectId],
    ['expectedControllerId', options.expectedControllerId],
  ];
  const resolved = {};
  for (const [key, raw] of fields) {
    if (raw === undefined || raw === null) {
      return {
        error: 'EXPECTED_IDENTITY_REQUIRED',
        configState: 'UNVERIFIED',
        identityState: 'UNVERIFIED',
      };
    }
    if (typeof raw !== 'string') {
      return {
        error: 'EXPECTED_IDENTITY_INVALID',
        configState: 'UNVERIFIED',
        identityState: 'UNVERIFIED',
      };
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      return {
        error: 'EXPECTED_IDENTITY_REQUIRED',
        configState: 'UNVERIFIED',
        identityState: 'UNVERIFIED',
      };
    }
    if (
      trimmed !== raw ||
      hasControlChars(raw) ||
      trimmed.length > MAX_ID_LEN ||
      !SAFE_ID_RE.test(trimmed)
    ) {
      return {
        error: 'EXPECTED_IDENTITY_INVALID',
        configState: 'UNVERIFIED',
        identityState: 'UNVERIFIED',
      };
    }
    resolved[key] = trimmed;
  }
  return { ok: true, ...resolved };
}

function readAndValidateConfig(configFile, options = {}) {
  if (!configFile || typeof configFile !== 'string' || hasControlChars(configFile)) {
    return { error: 'CONFIG_NOT_CONFIGURED', configState: 'MISSING', identityState: 'UNVERIFIED' };
  }
  const trimmed = configFile.trim();
  if (!trimmed) {
    return { error: 'CONFIG_NOT_CONFIGURED', configState: 'MISSING', identityState: 'UNVERIFIED' };
  }

  const expectedSha256Raw =
    typeof options === 'object' && options !== null ? options.expectedConfigSha256 : null;
  if (!expectedSha256Raw || typeof expectedSha256Raw !== 'string' || !expectedSha256Raw.trim()) {
    return {
      error: 'CONFIG_SHA256_REQUIRED',
      configState: 'UNVERIFIED',
      identityState: 'UNVERIFIED',
    };
  }
  const expectedSha256 = normalizeSha256Hex(expectedSha256Raw);
  if (!expectedSha256) {
    return {
      error: 'CONFIG_SHA256_INVALID',
      configState: 'INVALID',
      identityState: 'UNVERIFIED',
    };
  }

  let stat;
  try {
    stat = fs.lstatSync(trimmed);
  } catch {
    return { error: 'CONFIG_MISSING', configState: 'MISSING', identityState: 'UNVERIFIED' };
  }
  if (stat.isSymbolicLink()) {
    return {
      error: 'CONFIG_SYMLINK_FORBIDDEN',
      configState: 'INVALID',
      identityState: 'UNVERIFIED',
    };
  }
  if (!stat.isFile()) {
    return { error: 'CONFIG_NOT_FILE', configState: 'INVALID', identityState: 'UNVERIFIED' };
  }
  if (stat.size > MAX_CONFIG_BYTES) {
    return { error: 'CONFIG_TOO_LARGE', configState: 'INVALID', identityState: 'UNVERIFIED' };
  }

  let rawBuf;
  try {
    rawBuf = fs.readFileSync(trimmed);
  } catch {
    return { error: 'CONFIG_UNREADABLE', configState: 'INVALID', identityState: 'UNVERIFIED' };
  }

  const actualSha256 = sha256Upper(rawBuf);
  if (actualSha256 !== expectedSha256) {
    return {
      error: 'CONFIG_SHA256_MISMATCH',
      configState: 'INVALID',
      identityState: 'UNVERIFIED',
    };
  }

  let doc;
  try {
    doc = JSON.parse(rawBuf.toString('utf8'));
  } catch {
    return { error: 'CONFIG_INVALID_JSON', configState: 'INVALID', identityState: 'UNVERIFIED' };
  }

  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return { error: 'CONFIG_INVALID_SHAPE', configState: 'INVALID', identityState: 'UNVERIFIED' };
  }

  if (typeof doc.schema_version !== 'number' || doc.schema_version !== SUPPORTED_CONFIG_SCHEMA_VERSION) {
    return { error: 'CONFIG_INVALID_SHAPE', configState: 'INVALID', identityState: 'UNVERIFIED' };
  }
  if (!Array.isArray(doc.domains) || doc.domains.length === 0) {
    return { error: 'CONFIG_INVALID_SHAPE', configState: 'INVALID', identityState: 'UNVERIFIED' };
  }

  const identityCheck = validateExpectedIdentity(options);
  if (!identityCheck.ok) {
    return identityCheck;
  }
  const { expectedDomainId, expectedProjectId, expectedControllerId } = identityCheck;

  let matched = null;
  for (const item of doc.domains) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { error: 'CONFIG_INVALID_SHAPE', configState: 'INVALID', identityState: 'UNVERIFIED' };
    }
    const id = sanitizeId(item.id, null);
    const projectId = sanitizeId(item.project_id, null);
    const controllerId = sanitizeId(item.controller_id, null);
    const hasRoot =
      typeof item.root === 'string' &&
      item.root.trim().length > 0 &&
      !hasControlChars(item.root);
    if (!id || !projectId || !controllerId || !hasRoot) {
      return { error: 'CONFIG_INVALID_SHAPE', configState: 'INVALID', identityState: 'UNVERIFIED' };
    }
    if (id === expectedDomainId) {
      matched = { id, projectId, controllerId };
    }
  }

  if (
    !matched ||
    matched.projectId !== expectedProjectId ||
    matched.controllerId !== expectedControllerId
  ) {
    return {
      error: 'IDENTITY_MISMATCH',
      configState: 'LOADED',
      identityState: 'MISMATCH',
    };
  }

  return {
    ok: true,
    configState: 'LOADED',
    identityState: 'VERIFIED',
    configSha256: actualSha256,
    schemaVersion: doc.schema_version,
    domainId: matched.id,
    projectId: matched.projectId,
    controllerId: matched.controllerId,
  };
}

function loadTrustedReleaseModules(runtimeRoot) {
  // Verify exact content hash, file count, and absence of symlinks BEFORE require().
  const verified = verifyReleaseTree(
    runtimeRoot,
    PINNED_RELEASE_TREE_SHA256,
    PINNED_RELEASE_FILE_COUNT
  );
  if (!verified.ok) {
    return { error: verified.error };
  }

  let canonRoot;
  try {
    canonRoot = fs.realpathSync(runtimeRoot);
  } catch {
    return { error: 'RUNTIME_ROOT_UNAVAILABLE' };
  }

  const guiDir = path.join(canonRoot, 'src', 'viz', 'gui');
  const authModulePath = path.join(guiDir, 'control-authorized-domains.js');
  const statusModulePath = path.join(guiDir, 'control-status.js');

  for (const modPath of [authModulePath, statusModulePath]) {
    let realMod;
    try {
      const lst = fs.lstatSync(modPath);
      if (lst.isSymbolicLink()) return { error: 'RELEASE_SYMLINK_FORBIDDEN' };
      if (!lst.isFile()) return { error: 'TRUSTED_API_MISSING' };
      realMod = fs.realpathSync(modPath);
    } catch {
      return { error: 'TRUSTED_API_MISSING' };
    }
    const rel = path.relative(canonRoot, realMod);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      return { error: 'TRUSTED_API_ESCAPE' };
    }
  }

  try {
    const authMod = require(authModulePath);
    const statusMod = require(statusModulePath);
    if (
      !authMod ||
      typeof authMod.readAuthorizedDomainSlots !== 'function' ||
      !statusMod ||
      typeof statusMod.readDynamicSlots !== 'function'
    ) {
      return { error: 'TRUSTED_API_INVALID' };
    }
    return {
      ok: true,
      readAuthorizedDomainSlots: authMod.readAuthorizedDomainSlots,
      readDynamicSlots: statusMod.readDynamicSlots,
    };
  } catch {
    return { error: 'TRUSTED_API_LOAD_FAILED' };
  }
}

function readAuthorizedDomainStatus(options = {}) {
  const nowMs = Number.isFinite(options.now) ? options.now : Date.now();
  const expectedVersion = options.expectedVersion;

  if (!expectedVersion || typeof expectedVersion !== 'string' || !expectedVersion.trim()) {
    return makeOfflineView(null, nowMs, 'EXPECTED_VERSION_REQUIRED', {
      identityState: 'UNVERIFIED',
      configState: 'UNKNOWN',
    });
  }
  if (expectedVersion !== AUTH_DOMAIN_SCHEMA_VERSION) {
    return makeOfflineView(expectedVersion, nowMs, 'VERSION_MISMATCH', {
      identityState: 'UNVERIFIED',
      configState: 'UNKNOWN',
    });
  }

  const runtimeRoot = options.runtimeRoot;
  const primaryRoot = options.primaryRoot;
  const configFile = options.configFile;
  const runtimeCommit = options.runtimeCommit;

  if (
    !runtimeRoot ||
    typeof runtimeRoot !== 'string' ||
    !runtimeRoot.trim() ||
    hasControlChars(runtimeRoot)
  ) {
    return makeOfflineView(expectedVersion, nowMs, 'RUNTIME_ROOT_NOT_CONFIGURED', {
      configState: 'UNKNOWN',
    });
  }
  if (
    !primaryRoot ||
    typeof primaryRoot !== 'string' ||
    !primaryRoot.trim() ||
    hasControlChars(primaryRoot)
  ) {
    return makeOfflineView(expectedVersion, nowMs, 'PRIMARY_ROOT_NOT_CONFIGURED', {
      configState: 'UNKNOWN',
    });
  }
  if (
    !runtimeCommit ||
    typeof runtimeCommit !== 'string' ||
    runtimeCommit.trim() !== PINNED_RELEASE_COMMIT
  ) {
    return makeOfflineView(expectedVersion, nowMs, 'RELEASE_VERSION_MISMATCH', {
      releaseCommit: sanitizeId(runtimeCommit, null),
      identityState: 'UNVERIFIED',
      configState: 'UNKNOWN',
    });
  }

  const configCheck = readAndValidateConfig(configFile, {
    expectedConfigSha256: options.expectedConfigSha256,
    expectedDomainId: options.expectedDomainId,
    expectedProjectId: options.expectedProjectId,
    expectedControllerId: options.expectedControllerId,
  });
  if (!configCheck.ok) {
    return makeOfflineView(expectedVersion, nowMs, configCheck.error, {
      releaseCommit: PINNED_RELEASE_COMMIT,
      identityState: configCheck.identityState || 'UNVERIFIED',
      configState: configCheck.configState || 'INVALID',
    });
  }

  let readAuthorizedDomainSlots;
  let readDynamicSlots;
  if (
    options.api &&
    typeof options.api.readAuthorizedDomainSlots === 'function' &&
    typeof options.api.readDynamicSlots === 'function'
  ) {
    readAuthorizedDomainSlots = options.api.readAuthorizedDomainSlots;
    readDynamicSlots = options.api.readDynamicSlots;
  } else {
    const loaded = loadTrustedReleaseModules(runtimeRoot.trim());
    if (!loaded.ok) {
      return makeOfflineView(expectedVersion, nowMs, loaded.error, {
        releaseCommit: PINNED_RELEASE_COMMIT,
        identityState: configCheck.identityState,
        configState: configCheck.configState,
      });
    }
    readAuthorizedDomainSlots = loaded.readAuthorizedDomainSlots;
    readDynamicSlots = loaded.readDynamicSlots;
  }

  let rawResult;
  try {
    rawResult = readAuthorizedDomainSlots({
      now: nowMs,
      primaryRoot: primaryRoot.trim(),
      configFile: configFile.trim(),
      projectSlots: readDynamicSlots,
    });
  } catch {
    return makeOfflineView(expectedVersion, nowMs, 'TRUSTED_API_CALL_FAILED', {
      releaseCommit: PINNED_RELEASE_COMMIT,
      identityState: configCheck.identityState,
      configState: configCheck.configState,
    });
  }

  if (!rawResult || typeof rawResult !== 'object' || Array.isArray(rawResult)) {
    return makeOfflineView(expectedVersion, nowMs, 'TRUSTED_API_INVALID_RESULT', {
      releaseCommit: PINNED_RELEASE_COMMIT,
      identityState: configCheck.identityState,
      configState: configCheck.configState,
    });
  }

  const warnings = [];
  const overallState = sanitizeStateToken(rawResult.state, 'UNKNOWN');
  const rawDomains = Array.isArray(rawResult.domains) ? rawResult.domains : [];
  const rawSlots = Array.isArray(rawResult.slots) ? rawResult.slots : [];
  let truncated = false;

  if (rawDomains.length > MAX_DOMAINS || rawSlots.length > MAX_SLOTS) {
    truncated = true;
    pushWarning(warnings, 'RESULT_TRUNCATED');
  }

  let anyAnomaly = isAnomalyToken(overallState);
  let anyIdentityFailure = false;
  let anyStale = false;
  let anyFresh = false;

  const domains = rawDomains.slice(0, MAX_DOMAINS).map((dom, idx) => {
    const d = dom && typeof dom === 'object' ? dom : {};
    const domainId = sanitizeId(d.id ?? d.domain_id ?? d.name, `domain-${idx + 1}`);
    const mode = sanitizeStateToken(d.mode ?? d.access_mode ?? 'READ_ONLY', 'UNKNOWN');
    const state = sanitizeStateToken(d.state ?? d.status, 'UNKNOWN');
    const regId = sanitizeId(d.registered_identity ?? d.registeredIdentity ?? d.identity, null);
    let identityState = sanitizeStateToken(d.identity_state ?? d.identityState, 'UNKNOWN');
    if (
      d.registered_target === false ||
      d.identity_verified === false ||
      identityState === 'MISMATCH'
    ) {
      identityState = 'MISMATCH';
      anyIdentityFailure = true;
      anyAnomaly = true;
    } else if (d.identity_verified === true && identityState === 'UNKNOWN') {
      identityState = 'VERIFIED';
    }
    if (isAnomalyToken(state)) {
      anyAnomaly = true;
    }
    return {
      domainId,
      mode,
      state,
      registeredIdentity: regId,
      identityState,
      // READ_ONLY domain and OBSERVED state never prove execution/running.
      proofOfRunning: false,
    };
  });

  const slots = rawSlots.slice(0, MAX_SLOTS).map((slot, idx) => {
    const s = slot && typeof slot === 'object' ? slot : {};
    const ev =
      s.native_evidence && typeof s.native_evidence === 'object' ? s.native_evidence : {};

    const slotId = sanitizeId(s.slot_id ?? s.id, `slot-${idx + 1}`);
    const domainId = sanitizeId(s.domain_id ?? s.domain, null);
    const taskId = sanitizeId(s.task_id ?? s.taskId, null);
    const phase = sanitizeStateToken(s.phase, null);
    const status = sanitizeStateToken(s.status ?? s.state ?? s.phase, 'UNKNOWN');
    const sourceAt = normalizeIsoTimestamp(s.source_at);

    const execution = sanitizeStateToken(ev.execution, 'UNKNOWN');
    const executionAt = normalizeIsoTimestamp(ev.execution_at);
    // Keep UNKNOWN honest: historical COMPLETED, lease, or ONLINE never prove current activity.
    const activityNow = sanitizeStateToken(ev.activity_now, 'UNKNOWN');
    const review = sanitizeStateToken(ev.review, 'UNKNOWN');
    const lease = sanitizeStateToken(ev.lease, 'UNKNOWN');
    const receipt = summarizeReceipt(ev.receipt);

    const freshness = classifyFreshness(executionAt ?? sourceAt, nowMs, FRESHNESS_MS);
    if (freshness === 'STALE') {
      anyStale = true;
      anyAnomaly = true;
    } else if (freshness === 'FRESH') {
      anyFresh = true;
    }

    const slotIdentityFailed =
      s.registered_target === false ||
      s.identity_verified === false ||
      sanitizeStateToken(s.identity_state, 'UNKNOWN') === 'MISMATCH';
    if (slotIdentityFailed) {
      anyIdentityFailure = true;
      anyAnomaly = true;
    }

    const badSubReceipt =
      Array.isArray(receipt.items) &&
      receipt.items.some((item) => isReceiptAnomalyState(item.state));

    const slotAnomaly =
      freshness === 'STALE' ||
      slotIdentityFailed ||
      isAnomalyToken(status) ||
      isAnomalyToken(execution) ||
      isAnomalyToken(activityNow) ||
      isAnomalyToken(review) ||
      isAnomalyToken(lease) ||
      isReceiptAnomalyState(receipt.state) ||
      badSubReceipt;
    if (slotAnomaly) {
      anyAnomaly = true;
    }

    return {
      slotId,
      domainId,
      taskId,
      phase,
      status,
      sourceAt,
      freshness,
      execution,
      executionAt,
      activityNow,
      review,
      lease,
      receipt,
      // Historical COMPLETED / READ_ONLY / OBSERVED / lease / L0 receipt never prove running.
      proofOfRunning: false,
      anomaly: slotAnomaly,
    };
  });

  if (anyIdentityFailure) {
    pushWarning(warnings, 'IDENTITY_MISMATCH');
  }
  if (anyStale) {
    pushWarning(warnings, 'EVIDENCE_STALE');
  }

  const finalIdentityState = anyIdentityFailure ? 'MISMATCH' : configCheck.identityState;
  const finalFreshness = anyStale ? 'STALE' : anyFresh ? 'FRESH' : 'UNKNOWN';

  return {
    readonly: true,
    schemaVersion: AUTH_DOMAIN_SCHEMA_VERSION,
    expectedVersion,
    releaseCommit: PINNED_RELEASE_COMMIT,
    observedAt: new Date(nowMs).toISOString(),
    connectivity: anyIdentityFailure ? 'OFFLINE' : 'ONLINE',
    overallState: anyIdentityFailure ? 'IDENTITY_MISMATCH' : overallState,
    freshness: finalFreshness,
    identityState: finalIdentityState,
    configState: configCheck.configState,
    proofOfRunning: false,
    anomaly: anyAnomaly,
    domains,
    slots,
    truncated,
    warnings,
  };
}

function serializeBoundedView(view, maxBytes = MAX_OUTPUT_BYTES) {
  let out = JSON.stringify(view);
  if (Buffer.byteLength(out, 'utf8') <= maxBytes) {
    return out;
  }

  const warnings = Array.isArray(view.warnings) ? [...view.warnings] : [];
  pushWarning(warnings, 'OUTPUT_BOUNDED');
  const trimmed = {
    ...view,
    domains: Array.isArray(view.domains) ? [...view.domains] : [],
    slots: Array.isArray(view.slots) ? [...view.slots] : [],
    truncated: true,
    warnings,
  };

  out = JSON.stringify(trimmed);
  while (trimmed.slots.length > 0 && Buffer.byteLength(out, 'utf8') > maxBytes) {
    trimmed.slots.pop();
    out = JSON.stringify(trimmed);
  }
  while (trimmed.domains.length > 0 && Buffer.byteLength(out, 'utf8') > maxBytes) {
    trimmed.domains.pop();
    out = JSON.stringify(trimmed);
  }

  if (Buffer.byteLength(out, 'utf8') > maxBytes) {
    const err = new Error('OUTPUT_BUDGET_INSUFFICIENT');
    err.code = 'OUTPUT_BUDGET_INSUFFICIENT';
    throw err;
  }
  return out;
}

function runCli(argv, io = {}) {
  const nowMs = Number.isFinite(io.now) ? io.now : Date.now();
  const maxOutputBytes = io.maxOutputBytes !== undefined ? io.maxOutputBytes : MAX_OUTPUT_BYTES;
  const parsed = parseCliArgs(argv);
  if (parsed.error) {
    const errView = makeOfflineView(AUTH_DOMAIN_SCHEMA_VERSION, nowMs, parsed.error);
    const json = serializeBoundedView(errView, maxOutputBytes);
    if (typeof io.writeStdout === 'function') io.writeStdout(json + '\n');
    return { exitCode: 1, view: errView, json };
  }

  const opts = parsed.value;
  const env =
    io.environment && typeof io.environment === 'object'
      ? io.environment
      : {
          LITORBIT_AUTH_RUNTIME_ROOT: process.env.LITORBIT_AUTH_RUNTIME_ROOT,
          LITORBIT_AUTH_PRIMARY_ROOT: process.env.LITORBIT_AUTH_PRIMARY_ROOT,
          LITORBIT_AUTH_CONFIG_FILE: process.env.LITORBIT_AUTH_CONFIG_FILE,
          LITORBIT_AUTH_RUNTIME_COMMIT: process.env.LITORBIT_AUTH_RUNTIME_COMMIT,
          LITORBIT_AUTH_CONFIG_SHA256: process.env.LITORBIT_AUTH_CONFIG_SHA256,
          LITORBIT_AUTH_EXPECTED_DOMAIN_ID: process.env.LITORBIT_AUTH_EXPECTED_DOMAIN_ID,
          LITORBIT_AUTH_EXPECTED_PROJECT_ID: process.env.LITORBIT_AUTH_EXPECTED_PROJECT_ID,
          LITORBIT_AUTH_EXPECTED_CONTROLLER_ID: process.env.LITORBIT_AUTH_EXPECTED_CONTROLLER_ID,
        };

  const view = readAuthorizedDomainStatus({
    now: nowMs,
    expectedVersion: opts.expectedVersion,
    runtimeRoot: opts.runtimeRoot ?? env.LITORBIT_AUTH_RUNTIME_ROOT,
    primaryRoot: opts.primaryRoot ?? env.LITORBIT_AUTH_PRIMARY_ROOT,
    configFile: opts.configFile ?? env.LITORBIT_AUTH_CONFIG_FILE,
    runtimeCommit: opts.runtimeCommit ?? env.LITORBIT_AUTH_RUNTIME_COMMIT,
    expectedConfigSha256: opts.expectedConfigSha256 ?? env.LITORBIT_AUTH_CONFIG_SHA256 ?? null,
    expectedDomainId: opts.expectedDomainId ?? env.LITORBIT_AUTH_EXPECTED_DOMAIN_ID ?? null,
    expectedProjectId: opts.expectedProjectId ?? env.LITORBIT_AUTH_EXPECTED_PROJECT_ID ?? null,
    expectedControllerId:
      opts.expectedControllerId ?? env.LITORBIT_AUTH_EXPECTED_CONTROLLER_ID ?? null,
    api: io.api,
  });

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
  AUTH_DOMAIN_SCHEMA_VERSION,
  SUPPORTED_CONFIG_SCHEMA_VERSION,
  PINNED_RELEASE_COMMIT,
  PINNED_RELEASE_TREE_SHA256,
  PINNED_RELEASE_FILE_COUNT,
  FRESHNESS_MS,
  MAX_CONFIG_BYTES,
  MAX_OUTPUT_BYTES,
  MAX_DOMAINS,
  MAX_SLOTS,
  MAX_RECEIPT_ITEMS,
  MAX_WARNINGS,
  sanitizeId,
  sanitizeStateToken,
  normalizeSha256Hex,
  classifyFreshness,
  summarizeReceipt,
  computeReleaseTreeDigest,
  verifyReleaseTree,
  parseCliArgs,
  readAndValidateConfig,
  loadTrustedReleaseModules,
  readAuthorizedDomainStatus,
  serializeBoundedView,
  runCli,
};
