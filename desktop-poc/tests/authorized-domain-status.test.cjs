'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const authorizedDomainStatusModule = require('../authorized-domain-status.cjs');
const {
  AUTH_DOMAIN_SCHEMA_VERSION,
  SUPPORTED_CONFIG_SCHEMA_VERSION,
  PINNED_RELEASE_COMMIT,
  PINNED_RELEASE_TREE_SHA256,
  PINNED_RELEASE_FILE_COUNT,
  FRESHNESS_MS,
  MAX_RECEIPT_ITEMS,
  parseCliArgs,
  summarizeReceipt,
  classifyFreshness,
  computeReleaseTreeDigest,
  verifyReleaseTree,
  loadTrustedReleaseModules,
  readAndValidateConfig,
  readAuthorizedDomainStatus,
  serializeBoundedView,
  runCli,
} = authorizedDomainStatusModule;

const SYNTHETIC_DOMAIN_ID = 'synthetic-domain-01';
const SYNTHETIC_PROJECT_ID = 'synthetic-project-alpha';
const SYNTHETIC_CONTROLLER_ID = 'synthetic-controller-0001';

function syntheticIdentityOptions(overrides = {}) {
  return {
    expectedDomainId: SYNTHETIC_DOMAIN_ID,
    expectedProjectId: SYNTHETIC_PROJECT_ID,
    expectedControllerId: SYNTHETIC_CONTROLLER_ID,
    ...overrides,
  };
}

function makeTempDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `litorbit-auth-domain-${tag}-`));
}

function sha256Upper(input) {
  return crypto.createHash('sha256').update(input).digest('hex').toUpperCase();
}

function writeSyntheticConfig(dir, contentObj, fileName = 'authorized-domains.json') {
  const file = path.join(dir, fileName);
  const text = JSON.stringify(contentObj, null, 2);
  fs.writeFileSync(file, text, 'utf8');
  return { file, sha256: sha256Upper(Buffer.from(text, 'utf8')) };
}

function validRealShapeConfig(overrides = {}) {
  return {
    schema_version: 1,
    domains: [
      {
        id: SYNTHETIC_DOMAIN_ID,
        project_id: SYNTHETIC_PROJECT_ID,
        controller_id: SYNTHETIC_CONTROLLER_ID,
        root: '/synthetic/primary-root',
        ...overrides,
      },
    ],
  };
}

function writeFakeReleaseTree(runtimeDir, returnPayload) {
  const guiDir = path.join(runtimeDir, 'src', 'viz', 'gui');
  fs.mkdirSync(guiDir, { recursive: true });
  fs.writeFileSync(path.join(runtimeDir, 'package.json'), JSON.stringify({ name: 'fake' }));
  fs.writeFileSync(
    path.join(guiDir, 'control-status.js'),
    `'use strict';\nmodule.exports = { readDynamicSlots: () => ({ state: 'OBSERVED', slots: [] }) };\n`
  );
  fs.writeFileSync(
    path.join(guiDir, 'control-authorized-domains.js'),
    `'use strict';\nmodule.exports = { readAuthorizedDomainSlots: () => (${JSON.stringify(returnPayload || { state: 'OBSERVED', domains: [], slots: [] })}) };\n`
  );
}

test('CLI arg parser strictly whitelists flags and rejects unknown/positional/control args', () => {
  assert.equal(parseCliArgs(['--cmd=whoami']).error, 'UNKNOWN_CLI_FLAG');
  assert.equal(parseCliArgs(['extra-arg']).error, 'UNEXPECTED_POSITIONAL_ARGUMENT');
  assert.equal(parseCliArgs(['--mode=write']).error, 'UNSUPPORTED_MODE');
  assert.equal(parseCliArgs(['--config-file=a\0b']).error, 'INVALID_CLI_ARGUMENT');
  assert.equal(parseCliArgs(['--expected-identity=legacy']).error, 'UNKNOWN_CLI_FLAG');

  assert.equal('PINNED_DOMAIN_ID' in authorizedDomainStatusModule, false);
  assert.equal('PINNED_PROJECT_ID' in authorizedDomainStatusModule, false);
  assert.equal('PINNED_CONTROLLER_ID' in authorizedDomainStatusModule, false);

  const sha = 'A'.repeat(64);
  const ok = parseCliArgs([
    '--mode=snapshot',
    `--expected-version=${AUTH_DOMAIN_SCHEMA_VERSION}`,
    `--runtime-commit=${PINNED_RELEASE_COMMIT}`,
    '--runtime-root=/tmp/rt',
    '--primary-root=/tmp/primary',
    '--config-file=/tmp/cfg.json',
    `--expected-config-sha256=${sha}`,
    `--expected-domain-id=${SYNTHETIC_DOMAIN_ID}`,
    `--expected-project-id=${SYNTHETIC_PROJECT_ID}`,
    `--expected-controller-id=${SYNTHETIC_CONTROLLER_ID}`,
  ]);
  assert.equal(ok.error, undefined);
  assert.equal(ok.value.expectedVersion, AUTH_DOMAIN_SCHEMA_VERSION);
  assert.equal(ok.value.expectedConfigSha256, sha);
  assert.equal(ok.value.expectedDomainId, SYNTHETIC_DOMAIN_ID);
  assert.equal(ok.value.expectedProjectId, SYNTHETIC_PROJECT_ID);
  assert.equal(ok.value.expectedControllerId, SYNTHETIC_CONTROLLER_ID);
});

test('release tree verifier checks exact POSIX-sorted manifest, rejects extra files, fake modules, and symlinks', (t) => {
  const dir = makeTempDir('release-verify');
  try {
    writeFakeReleaseTree(dir);
    const computed = computeReleaseTreeDigest(dir);
    assert.equal(computed.ok, true);
    assert.equal(computed.fileCount, 3);

    // Independently recompute expected aggregate digest per spec.
    const files = [
      'package.json',
      'src/viz/gui/control-authorized-domains.js',
      'src/viz/gui/control-status.js',
    ].sort();
    const agg = crypto.createHash('sha256');
    for (const rel of files) {
      const h = sha256Upper(fs.readFileSync(path.join(dir, ...rel.split('/'))));
      agg.update(`${rel}\0${h}\n`, 'utf8');
    }
    assert.equal(computed.digest, agg.digest('hex').toUpperCase());

    assert.equal(verifyReleaseTree(dir, computed.digest, 3).ok, true);

    // Extra file must be rejected.
    fs.writeFileSync(path.join(dir, 'src', 'extra.js'), 'module.exports = {};\n');
    const extraRes = verifyReleaseTree(dir, computed.digest, 3);
    assert.equal(extraRes.error, 'RELEASE_DIGEST_MISMATCH');
    fs.unlinkSync(path.join(dir, 'src', 'extra.js'));

    // Fake module tree must NEVER be loaded by loadTrustedReleaseModules (pinned digest & count).
    assert.equal(PINNED_RELEASE_FILE_COUNT, 194);
    assert.equal(PINNED_RELEASE_TREE_SHA256.length, 64);
    const loaded = loadTrustedReleaseModules(dir);
    assert.equal(loaded.ok, undefined);
    assert.equal(loaded.error, 'RELEASE_DIGEST_MISMATCH');

    // Symlink inside src/ must be rejected if OS permits creating symlinks.
    const linkTarget = path.join(dir, 'package.json');
    const linkPath = path.join(dir, 'src', 'linked.json');
    let symlinkCreated = false;
    try {
      fs.symlinkSync(linkTarget, linkPath);
      symlinkCreated = true;
    } catch {
      t.diagnostic('symlink creation unavailable in this environment; skipping symlink assertion');
    }
    if (symlinkCreated) {
      const symRes = computeReleaseTreeDigest(dir);
      assert.equal(symRes.error, 'RELEASE_SYMLINK_FORBIDDEN');
      fs.unlinkSync(linkPath);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fails closed on missing/mismatched config SHA256, real-config identity mismatch, and fake release dir', () => {
  const rtDir = makeTempDir('fake-rt');
  const cfgDir = makeTempDir('cfg');
  const now = Date.parse('2027-01-02T05:30:00.000Z');
  try {
    writeFakeReleaseTree(rtDir, {
      state: 'OBSERVED',
      domains: [],
      slots: [],
    });

    const { file: validCfg, sha256: validSha } = writeSyntheticConfig(
      cfgDir,
      validRealShapeConfig(),
      'valid-authorized-domains.json'
    );

    // Missing ops-provided config SHA256 -> offline.
    const noSha = readAuthorizedDomainStatus({
      now,
      expectedVersion: AUTH_DOMAIN_SCHEMA_VERSION,
      runtimeRoot: rtDir,
      primaryRoot: cfgDir,
      configFile: validCfg,
      runtimeCommit: PINNED_RELEASE_COMMIT,
      ...syntheticIdentityOptions(),
    });
    assert.equal(noSha.connectivity, 'OFFLINE');
    assert.equal(noSha.identityState, 'UNVERIFIED');
    assert.ok(noSha.warnings.includes('CONFIG_SHA256_REQUIRED'));

    // Wrong config SHA256 -> offline.
    const badSha = readAuthorizedDomainStatus({
      now,
      expectedVersion: AUTH_DOMAIN_SCHEMA_VERSION,
      runtimeRoot: rtDir,
      primaryRoot: cfgDir,
      configFile: validCfg,
      runtimeCommit: PINNED_RELEASE_COMMIT,
      expectedConfigSha256: '0'.repeat(64),
      ...syntheticIdentityOptions(),
    });
    assert.equal(badSha.connectivity, 'OFFLINE');
    assert.equal(badSha.configState, 'INVALID');
    assert.ok(badSha.warnings.includes('CONFIG_SHA256_MISMATCH'));

    // Missing / empty / invalid expected identity -> OFFLINE / UNVERIFIED.
    const missingIdentityCases = [
      ['missing-all', {}],
      ['missing-domain', syntheticIdentityOptions({ expectedDomainId: undefined })],
      ['missing-project', syntheticIdentityOptions({ expectedProjectId: null })],
      ['missing-controller', syntheticIdentityOptions({ expectedControllerId: undefined })],
      ['empty-domain', syntheticIdentityOptions({ expectedDomainId: '' })],
      ['whitespace-project', syntheticIdentityOptions({ expectedProjectId: '   ' })],
      ['empty-controller', syntheticIdentityOptions({ expectedControllerId: '' })],
    ];
    for (const [label, identityOpts] of missingIdentityCases) {
      const res = readAuthorizedDomainStatus({
        now,
        expectedVersion: AUTH_DOMAIN_SCHEMA_VERSION,
        runtimeRoot: rtDir,
        primaryRoot: cfgDir,
        configFile: validCfg,
        runtimeCommit: PINNED_RELEASE_COMMIT,
        expectedConfigSha256: validSha,
        ...identityOpts,
      });
      assert.equal(res.connectivity, 'OFFLINE', `expected OFFLINE for ${label}`);
      assert.equal(res.identityState, 'UNVERIFIED', `expected UNVERIFIED for ${label}`);
      assert.equal(res.configState, 'UNVERIFIED', `expected configState UNVERIFIED for ${label}`);
      assert.ok(
        res.warnings.includes('EXPECTED_IDENTITY_REQUIRED'),
        `expected EXPECTED_IDENTITY_REQUIRED for ${label}`
      );
    }

    const invalidIdentityCases = [
      ['non-string-domain', syntheticIdentityOptions({ expectedDomainId: 123 })],
      ['control-char-project', syntheticIdentityOptions({ expectedProjectId: 'bad\0id' })],
      ['spaces-controller', syntheticIdentityOptions({ expectedControllerId: 'bad controller' })],
      ['padding-domain', syntheticIdentityOptions({ expectedDomainId: ` ${SYNTHETIC_DOMAIN_ID} ` })],
      ['too-long-controller', syntheticIdentityOptions({ expectedControllerId: 'x'.repeat(65) })],
    ];
    for (const [label, identityOpts] of invalidIdentityCases) {
      const res = readAuthorizedDomainStatus({
        now,
        expectedVersion: AUTH_DOMAIN_SCHEMA_VERSION,
        runtimeRoot: rtDir,
        primaryRoot: cfgDir,
        configFile: validCfg,
        runtimeCommit: PINNED_RELEASE_COMMIT,
        expectedConfigSha256: validSha,
        ...identityOpts,
      });
      assert.equal(res.connectivity, 'OFFLINE', `expected OFFLINE for ${label}`);
      assert.equal(res.identityState, 'UNVERIFIED', `expected UNVERIFIED for ${label}`);
      assert.equal(res.configState, 'UNVERIFIED', `expected configState UNVERIFIED for ${label}`);
      assert.ok(
        res.warnings.includes('EXPECTED_IDENTITY_INVALID'),
        `expected EXPECTED_IDENTITY_INVALID for ${label}`
      );
    }

    // Reject wrong schema_version types/values (each in its own distinct file path).
    const badSchemaCases = [
      ['schema-string-v1.json', 'litorbit.authorized_domains.v1'],
      ['schema-string-1.json', '1'],
      ['schema-number-2.json', 2],
      ['schema-number-0.json', 0],
      ['schema-float.json', 1.5],
      ['schema-bool.json', true],
      ['schema-null.json', null],
    ];
    for (const [fileName, badVersion] of badSchemaCases) {
      const cfg = writeSyntheticConfig(
        cfgDir,
        { ...validRealShapeConfig(), schema_version: badVersion },
        fileName
      );
      const res = readAndValidateConfig(cfg.file, {
        expectedConfigSha256: cfg.sha256,
        ...syntheticIdentityOptions(),
      });
      assert.equal(res.error, 'CONFIG_INVALID_SHAPE', `expected rejection for ${fileName}`);
      assert.equal(res.configState, 'INVALID');
      assert.equal(res.identityState, 'UNVERIFIED');
    }

    // Wrong controller_id in real schema config -> IDENTITY_MISMATCH (distinct file path).
    const wrongCtrl = writeSyntheticConfig(
      cfgDir,
      validRealShapeConfig({ controller_id: 'other-controller-id' }),
      'wrong-controller.json'
    );
    const badIdentity = readAndValidateConfig(wrongCtrl.file, {
      expectedConfigSha256: wrongCtrl.sha256,
      ...syntheticIdentityOptions(),
    });
    assert.equal(badIdentity.error, 'IDENTITY_MISMATCH');
    assert.equal(badIdentity.identityState, 'MISMATCH');

    // Wrong project_id -> IDENTITY_MISMATCH (distinct file path).
    const wrongProj = writeSyntheticConfig(
      cfgDir,
      validRealShapeConfig({ project_id: 'OtherProject' }),
      'wrong-project.json'
    );
    const badProj = readAndValidateConfig(wrongProj.file, {
      expectedConfigSha256: wrongProj.sha256,
      ...syntheticIdentityOptions(),
    });
    assert.equal(badProj.error, 'IDENTITY_MISMATCH');

    // Wrong domain id -> IDENTITY_MISMATCH (distinct file path).
    const wrongDomain = writeSyntheticConfig(
      cfgDir,
      validRealShapeConfig({ id: 'other-domain' }),
      'wrong-domain.json'
    );
    const badDomain = readAndValidateConfig(wrongDomain.file, {
      expectedConfigSha256: wrongDomain.sha256,
      ...syntheticIdentityOptions(),
    });
    assert.equal(badDomain.error, 'IDENTITY_MISMATCH');

    // Valid config (numeric schema_version: 1, NO registered_identity field) + valid SHA256,
    // untouched by other fixtures, returns verified numeric schemaVersion === 1.
    const validCheck = readAndValidateConfig(validCfg, {
      expectedConfigSha256: validSha,
      ...syntheticIdentityOptions(),
    });
    assert.equal(validCheck.ok, true);
    assert.equal(validCheck.identityState, 'VERIFIED');
    assert.strictEqual(validCheck.schemaVersion, SUPPORTED_CONFIG_SCHEMA_VERSION);
    assert.strictEqual(typeof validCheck.schemaVersion, 'number');
    assert.equal(validCheck.domainId, SYNTHETIC_DOMAIN_ID);
    assert.equal(validCheck.projectId, SYNTHETIC_PROJECT_ID);
    assert.equal(validCheck.controllerId, SYNTHETIC_CONTROLLER_ID);

    // Valid config + valid SHA256, but fake release dir -> refused!
    const fakeModuleBlocked = readAuthorizedDomainStatus({
      now,
      expectedVersion: AUTH_DOMAIN_SCHEMA_VERSION,
      runtimeRoot: rtDir,
      primaryRoot: cfgDir,
      configFile: validCfg,
      runtimeCommit: PINNED_RELEASE_COMMIT,
      expectedConfigSha256: validSha,
      ...syntheticIdentityOptions(),
    });
    assert.equal(fakeModuleBlocked.connectivity, 'OFFLINE');
    assert.equal(fakeModuleBlocked.anomaly, true);
    assert.equal(fakeModuleBlocked.proofOfRunning, false);
    assert.ok(fakeModuleBlocked.warnings.includes('RELEASE_DIGEST_MISMATCH'));
  } finally {
    fs.rmSync(rtDir, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test('handles official receipt.state enum: L0_COMMENT_CREATED, L3_EXACT_READBACK, MULTIPLE_VERIFIED_RECEIPTS', () => {
  const l0 = summarizeReceipt({
    state: 'L0_COMMENT_CREATED',
    at: '2027-01-02T05:29:00.000Z',
    raw: 'SENSITIVE_RAW_RECEIPT_TEXT',
    prompt: 'DO_NOT_COPY_PROMPT',
    body: 'DO_NOT_COPY_BODY',
  });
  assert.equal(l0.present, true);
  assert.equal(l0.state, 'L0_COMMENT_CREATED');
  assert.equal(l0.level, 'L0');
  assert.equal(l0.equivalentToL3, false);
  assert.equal(l0.l0Count, 1);
  assert.equal(l0.l3Count, 0);
  assert.equal(l0.totalCount, 1);
  assert.equal(JSON.stringify(l0).includes('SENSITIVE_RAW_RECEIPT_TEXT'), false);
  assert.equal(JSON.stringify(l0).includes('DO_NOT_COPY_PROMPT'), false);

  const l3 = summarizeReceipt({
    state: 'L3_EXACT_READBACK',
    at: '2027-01-02T05:29:30.000Z',
    message: 'RAW_MESSAGE_OMITTED',
  });
  assert.equal(l3.present, true);
  assert.equal(l3.state, 'L3_EXACT_READBACK');
  assert.equal(l3.level, 'L3');
  assert.equal(l3.equivalentToL3, true);
  assert.equal(l3.l3Count, 1);
  assert.equal(l3.l0Count, 0);
  assert.equal(l3.totalCount, 1);
  assert.equal(JSON.stringify(l3).includes('RAW_MESSAGE_OMITTED'), false);

  // Mixed multi-receipt preserves both L0 and L3 counts and bounded items.
  const mixed = summarizeReceipt({
    state: 'MULTIPLE_VERIFIED_RECEIPTS',
    receipts: [
      { state: 'L0_COMMENT_CREATED', at: '2027-01-02T05:28:00.000Z', body: 'OMIT_ME' },
      { state: 'L3_EXACT_READBACK', at: '2027-01-02T05:29:45.000Z', body: 'OMIT_ME_TOO' },
    ],
  });
  assert.equal(mixed.state, 'MULTIPLE_VERIFIED_RECEIPTS');
  assert.equal(mixed.level, 'MULTIPLE');
  assert.equal(mixed.equivalentToL3, true);
  assert.equal(mixed.totalCount, 2);
  assert.equal(mixed.l0Count, 1);
  assert.equal(mixed.l3Count, 1);
  assert.equal(mixed.otherCount, 0);
  assert.equal(mixed.items.length, 2);
  assert.equal(mixed.truncated, false);
  assert.equal(mixed.at, '2027-01-02T05:29:45.000Z');
  assert.equal(JSON.stringify(mixed).includes('OMIT_ME'), false);

  // L0-only multiple receipts MUST NOT be treated as L3.
  const l0OnlyMulti = summarizeReceipt({
    state: 'MULTIPLE_VERIFIED_RECEIPTS',
    receipts: [
      { state: 'L0_COMMENT_CREATED', at: '2027-01-02T05:28:00.000Z' },
      { state: 'L0_COMMENT_CREATED', at: '2027-01-02T05:29:00.000Z' },
    ],
  });
  assert.equal(l0OnlyMulti.level, 'L0');
  assert.equal(l0OnlyMulti.l0Count, 2);
  assert.equal(l0OnlyMulti.l3Count, 0);
  assert.equal(l0OnlyMulti.equivalentToL3, false);

  // Bounding: >MAX_RECEIPT_ITEMS preserves counts and sets truncated=true.
  const many = summarizeReceipt({
    state: 'MULTIPLE_VERIFIED_RECEIPTS',
    receipts: Array.from({ length: MAX_RECEIPT_ITEMS + 3 }, (_, i) => ({
      state: i % 2 === 0 ? 'L0_COMMENT_CREATED' : 'L3_EXACT_READBACK',
      at: '2027-01-02T05:29:00.000Z',
    })),
  });
  assert.equal(many.totalCount, MAX_RECEIPT_ITEMS + 3);
  assert.equal(many.items.length, MAX_RECEIPT_ITEMS);
  assert.equal(many.truncated, true);

  // Anomaly sub-receipt voids L3 equivalence.
  const badSub = summarizeReceipt({
    state: 'MULTIPLE_VERIFIED_RECEIPTS',
    receipts: [
      { state: 'L3_EXACT_READBACK', at: '2027-01-02T05:29:00.000Z' },
      { state: 'REJECTED', at: '2027-01-02T05:29:10.000Z' },
    ],
  });
  assert.equal(badSub.equivalentToL3, false);
  assert.equal(badSub.otherCount, 1);

  const missing = summarizeReceipt(null);
  assert.equal(missing.present, false);
  assert.equal(missing.level, 'UNKNOWN');
  assert.equal(missing.equivalentToL3, false);
});

test('runCli with injected verified API handles COMPLETED/lease/ONLINE non-proof, multi-receipts, and STALE expiration', () => {
  const cfgDir = makeTempDir('cli-cfg');
  const now = Date.parse('2027-01-02T05:30:00.000Z');
  const freshAt = new Date(now - 10_000).toISOString();
  const staleAt = new Date(now - FRESHNESS_MS - 30_000).toISOString();

  try {
    const { file: cfgFile, sha256: cfgSha } = writeSyntheticConfig(
      cfgDir,
      validRealShapeConfig(),
      'cli-authorized-domains.json'
    );
    const api = {
      readDynamicSlots: () => ({ state: 'OBSERVED', slots: [] }),
      readAuthorizedDomainSlots: (opts) => {
        assert.equal(typeof opts.projectSlots, 'function');
        return {
          state: 'OBSERVED',
          domains: [
            {
              id: SYNTHETIC_DOMAIN_ID,
              mode: 'READ_ONLY',
              state: 'OBSERVED',
              identity_verified: true,
            },
          ],
          slots: [
            {
              task_id: 'TASK-ALPHA-1',
              phase: 'COMPLETED',
              source_at: freshAt,
              native_evidence: {
                execution: 'RECORDED',
                execution_at: freshAt,
                activity_now: 'UNKNOWN',
                review: 'PENDING',
                lease: 'HELD',
                receipt: {
                  state: 'MULTIPLE_VERIFIED_RECEIPTS',
                  receipts: [
                    { state: 'L0_COMMENT_CREATED', at: freshAt, raw: 'RAW_MUST_NOT_LEAK' },
                    { state: 'L3_EXACT_READBACK', at: freshAt },
                  ],
                },
              },
            },
            {
              task_id: 'TASK-L3-SINGLE',
              phase: 'OBSERVED',
              source_at: freshAt,
              native_evidence: {
                execution: 'UNKNOWN',
                execution_at: null,
                activity_now: 'UNKNOWN',
                review: 'UNKNOWN',
                lease: 'UNKNOWN',
                receipt: {
                  state: 'L3_EXACT_READBACK',
                  at: freshAt,
                },
              },
            },
            {
              task_id: 'TASK-UNKNOWN',
              phase: 'UNKNOWN',
              source_at: null,
              native_evidence: {
                execution: 'UNKNOWN',
                execution_at: null,
                activity_now: 'UNKNOWN',
                review: 'UNKNOWN',
                lease: 'UNKNOWN',
                receipt: null,
              },
            },
            {
              slot_id: 'slot-stale',
              domain_id: SYNTHETIC_DOMAIN_ID,
              task_id: 'TASK-BETA-2',
              status: 'OBSERVED',
              native_evidence: {
                execution: 'RECORDED',
                execution_at: staleAt,
                activity_now: 'UNKNOWN',
                review: 'OK',
                lease: 'NONE',
                receipt: {
                  state: 'L0_COMMENT_CREATED',
                  at: staleAt,
                },
              },
            },
          ],
        };
      },
    };

    assert.equal(classifyFreshness(freshAt, now), 'FRESH');
    assert.equal(classifyFreshness(staleAt, now), 'STALE');
    assert.equal(classifyFreshness(null, now), 'UNKNOWN');

    let missingStdout = '';
    const missingIdRes = runCli(
      [
        '--mode=snapshot',
        `--expected-version=${AUTH_DOMAIN_SCHEMA_VERSION}`,
        `--runtime-root=${cfgDir}`,
        `--primary-root=${cfgDir}`,
        `--config-file=${cfgFile}`,
        `--runtime-commit=${PINNED_RELEASE_COMMIT}`,
        `--expected-config-sha256=${cfgSha}`,
      ],
      {
        now,
        environment: {},
        api,
        writeStdout: (line) => {
          missingStdout = line;
        },
      }
    );
    assert.equal(missingIdRes.exitCode, 0);
    const missingIdView = JSON.parse(missingStdout);
    assert.equal(missingIdView.connectivity, 'OFFLINE');
    assert.equal(missingIdView.identityState, 'UNVERIFIED');
    assert.ok(missingIdView.warnings.includes('EXPECTED_IDENTITY_REQUIRED'));

    let stdout = '';
    const res = runCli(
      [
        '--mode=snapshot',
        `--expected-version=${AUTH_DOMAIN_SCHEMA_VERSION}`,
        `--runtime-root=${cfgDir}`,
        `--primary-root=${cfgDir}`,
        `--config-file=${cfgFile}`,
        `--runtime-commit=${PINNED_RELEASE_COMMIT}`,
        `--expected-config-sha256=${cfgSha}`,
        `--expected-domain-id=${SYNTHETIC_DOMAIN_ID}`,
        `--expected-project-id=${SYNTHETIC_PROJECT_ID}`,
        `--expected-controller-id=${SYNTHETIC_CONTROLLER_ID}`,
      ],
      {
        now,
        environment: {},
        api,
        writeStdout: (line) => {
          stdout = line;
        },
      }
    );

    assert.equal(res.exitCode, 0);
    assert.equal(stdout.includes('RAW_MUST_NOT_LEAK'), false);
    const view = JSON.parse(stdout);
    assert.equal(view.readonly, true);
    assert.equal(view.connectivity, 'ONLINE');
    assert.equal(view.identityState, 'VERIFIED');
    assert.equal(view.proofOfRunning, false);
    assert.equal(view.freshness, 'STALE');
    assert.equal(view.anomaly, true);
    assert.ok(view.warnings.includes('EVIDENCE_STALE'));

    // Official phase/source_at fields mapped; COMPLETED + HELD lease + ONLINE do NOT prove running!
    assert.equal(view.slots[0].phase, 'COMPLETED');
    assert.equal(view.slots[0].status, 'COMPLETED');
    assert.equal(view.slots[0].sourceAt, freshAt);
    assert.equal(view.slots[0].activityNow, 'UNKNOWN');
    assert.equal(view.slots[0].proofOfRunning, false);
    assert.equal(view.slots[0].anomaly, false);
    assert.equal(view.slots[0].receipt.state, 'MULTIPLE_VERIFIED_RECEIPTS');
    assert.equal(view.slots[0].receipt.l0Count, 1);
    assert.equal(view.slots[0].receipt.l3Count, 1);
    assert.equal(view.slots[0].receipt.equivalentToL3, true);

    // Single L3_EXACT_READBACK with phase-only + source_at fallback freshness.
    assert.equal(view.slots[1].phase, 'OBSERVED');
    assert.equal(view.slots[1].status, 'OBSERVED');
    assert.equal(view.slots[1].sourceAt, freshAt);
    assert.equal(view.slots[1].freshness, 'FRESH');
    assert.equal(view.slots[1].anomaly, false);
    assert.equal(view.slots[1].proofOfRunning, false);
    assert.equal(view.slots[1].receipt.state, 'L3_EXACT_READBACK');
    assert.equal(view.slots[1].receipt.l3Count, 1);
    assert.equal(view.slots[1].receipt.equivalentToL3, true);

    // UNKNOWN is neither treated as failure nor as running.
    assert.equal(view.slots[2].phase, 'UNKNOWN');
    assert.equal(view.slots[2].status, 'UNKNOWN');
    assert.equal(view.slots[2].freshness, 'UNKNOWN');
    assert.equal(view.slots[2].anomaly, false);
    assert.equal(view.slots[2].proofOfRunning, false);

    assert.equal(view.slots[3].freshness, 'STALE');
    assert.equal(view.slots[3].anomaly, true);
    assert.equal(view.slots[3].receipt.state, 'L0_COMMENT_CREATED');
    assert.equal(view.slots[3].receipt.equivalentToL3, false);

    const tiny = serializeBoundedView(
      { ...view, slots: Array.from({ length: 10 }, () => view.slots[0]) },
      1400
    );
    const parsedTiny = JSON.parse(tiny);
    assert.equal(parsedTiny.truncated, true);
    assert.ok(parsedTiny.warnings.includes('OUTPUT_BOUNDED'));
  } finally {
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});
