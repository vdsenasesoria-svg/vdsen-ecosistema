'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  rearmV2Transaction,
  validateAuthoritativeCoverageEvidence,
  computeWindowInventoryDigest,
} = require('../scripts/pilot/renewal-fence-v2.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { executeRenewCohortOperation } = require('../scripts/pilot/numeric-cohort-ops.cjs');
const { fixture, fakeDb } = require('./helpers/t890-v2-fence-fixture.js');

test('rearmV2Transaction maintains atomic windowInventory parity alongside windows', async () => {
  const f = fixture();
  const db = fakeDb(f.docs);
  await rearmV2Transaction(db, f.input);
  const num = db.docs['releaseControl/numericPilot_cohort_cohort-01'];
  assert.equal(num.windowInventory.schema, 'vdsen-window-inventory-v1');
  assert.equal(num.windowInventory.bindingVersion, 2);
  assert.deepEqual(num.windowInventory.windowIds, ['client']);
  assert.equal(
    num.windowInventory.digest,
    computeWindowInventoryDigest({ coachId: 'coach', cohortId: 'cohort-01', operationId: 'operation-1', fenceGeneration: 1 }, ['client'])
  );
});

test('validateAuthoritativeCoverageEvidence rejects orphan windows, omitted clients, and missing custody', () => {
  const f = fixture();
  const op = f.docs['releaseControl/numericPilot/operations/operation-1'];
  const rel = { clientIds: ['client'] };
  const coach = { autoApplyCanary: { cohorts: { 'cohort-01': { clientIds: ['client'] } } } };
  const invDigest = computeWindowInventoryDigest({ coachId: 'coach', cohortId: 'cohort-01', operationId: 'operation-1', fenceGeneration: 1 }, ['client']);
  const num = {
    windows: { client: f.input.windows[0] },
    windowInventory: {
      schema: 'vdsen-window-inventory-v1', bindingVersion: 2, coachId: 'coach', cohortId: 'cohort-01',
      operationId: 'operation-1', fenceGeneration: 1, windowIds: ['client'], digest: invDigest,
    },
  };
  const evidence = {
    schema: 'vdsen-exact-coverage-evidence-v1',
    writerParityVerified: true,
    independentSource: { acquiredUnderTransaction: true, derivedFromKnownMembersOnly: false, snapshotVersion: '100:000000000' },
    custodyReceipt: {
      schema: 't890-encrypted-custody-receipt-v1', ciphertextSha256: 'c'.repeat(64),
      recipientFingerprint: 'FINGERPRINT_T890', artifactPath: 'custody/op1.age',
      coachId: 'coach', cohortId: 'cohort-01', operationId: 'operation-1',
    },
  };

  validateAuthoritativeCoverageEvidence(evidence, op, num, rel, coach);

  const orphanNum = structuredClone(num);
  orphanNum.windows.orphan = { uid: 'orphan' };
  assert.throws(() => validateAuthoritativeCoverageEvidence(evidence, op, orphanNum, rel, coach), /V2_COVERAGE_MEMBERSHIP_MISMATCH/);

  const omittedNum = structuredClone(num);
  delete omittedNum.windows.client;
  assert.throws(() => validateAuthoritativeCoverageEvidence(evidence, op, omittedNum, rel, coach), /V2_COVERAGE_MEMBERSHIP_MISMATCH/);

  const knownOnly = structuredClone(evidence);
  knownOnly.independentSource.derivedFromKnownMembersOnly = true;
  assert.throws(() => validateAuthoritativeCoverageEvidence(knownOnly, op, num, rel, coach), /V2_COVERAGE_INDEPENDENT_SOURCE_REQUIRED/);
});

test('legacy executeRenewCohortOperation blocks V2 operations and legacy writers guard inventoried cohorts', async () => {
  const docs = new Map([
    ['releaseControl/numericPilot/operations/op-v2-0001', { operationId: 'op-v2-0001', bindingVersion: 2, status: 'REQUESTED' }],
  ]);
  await assert.rejects(executeRenewCohortOperation({
    googleToken: 'synthetic',
    vercelToken: 'synthetic',
    operationId: 'op-v2-0001',
    cohortId: 'cohort-01',
    coachId: 'coach',
    runtimeSha: 'a'.repeat(40),
    io: {
      readDoc: async (p) => docs.get(p) || null,
      writeDoc: async () => {},
    },
  }), /VERSIONED_RENEWAL_WORKFLOW_NOT_READY/);

  const opsSrc = fs.readFileSync(path.join(__dirname, '../scripts/pilot/numeric-cohort-ops.cjs'), 'utf8');
  const syncSrc = fs.readFileSync(path.join(__dirname, '../api/_planActivationSync.js'), 'utf8');
  assert.match(opsSrc, /LEGACY_WRITER_BLOCKED_ON_INVENTORIED_COHORT/);
  assert.match(syncSrc, /LEGACY_WRITER_BLOCKED_ON_INVENTORIED_COHORT/);
});
