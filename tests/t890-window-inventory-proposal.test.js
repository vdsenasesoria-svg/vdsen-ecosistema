'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  proposeInventory,
  compareInventoryProposal,
  evaluateIndependentWindowInventory,
  validateCustodyReceipt,
} = require('../scripts/pilot/window-inventory-proposal.cjs');
const scope = { bindingVersion: 2, coachId: 'coach-test', cohortId: 'cohort-01', operationId: 'operation-test', fenceGeneration: 3 };

test('inventory proposal is canonical and cannot authorize a cohort', () => {
  const ids = ['client-b', 'client-a']; const before = structuredClone(ids);
  const proposal = proposeInventory(scope, ids);
  assert.deepEqual(ids, before);
  assert.deepEqual(proposal.windowIds, ['client-a', 'client-b']);
  assert.equal(proposal.digest, proposeInventory(scope, [...ids].reverse()).digest);
  assert.deepEqual(compareInventoryProposal(proposal, scope, ids), { status: 'INPUTS_MATCH', coverageStatus: 'PARTIAL', exactCoverageVerified: false, armAuthorized: false });
});

test('an independently supplied extra key or changed generation never matches', () => {
  const proposal = proposeInventory(scope, ['client-a']);
  assert.equal(compareInventoryProposal(proposal, scope, ['client-a', 'orphan-test']).status, 'MISMATCH');
  for (const change of [{ coachId: 'other' }, { cohortId: 'cohort-02' }, { operationId: 'another-op' }, { fenceGeneration: 4 }]) {
    assert.equal(compareInventoryProposal(proposal, { ...scope, ...change }, ['client-a']).status, 'MISMATCH');
  }
});

test('invalid identifiers, duplicates, missing generations and altered proposals fail closed', () => {
  assert.throws(() => proposeInventory(scope, ['client-a', 'client-a']), /INVENTORY_IDS_INVALID/);
  assert.throws(() => proposeInventory(scope, ['bad/id']), /INVENTORY_IDS_INVALID/);
  assert.throws(() => proposeInventory({ ...scope, fenceGeneration: 0 }, []), /INVENTORY_SCOPE_INVALID/);
  const proposal = proposeInventory(scope, ['client-a']); proposal.windowIds.push('client-b');
  assert.throws(() => compareInventoryProposal(proposal, scope, ['client-a']), /INVENTORY_DIGEST_INVALID/);
});

test('sparse arrays are rejected for proposed and observed inventory', () => {
  const hole = Array(1);
  assert.throws(() => proposeInventory(scope, hole), /INVENTORY_IDS_INVALID/);
  const proposal = proposeInventory(scope, ['client-a']);
  assert.throws(() => compareInventoryProposal(proposal, scope, hole), /INVENTORY_IDS_INVALID/);
  const tampered = { ...proposal, windowIds: hole };
  assert.throws(() => compareInventoryProposal(tampered, scope, ['client-a']), /INVENTORY_IDS_INVALID/);
});

test('evaluateIndependentWindowInventory rejects known-members-only sources and detects orphans, omitted clients, and drift', () => {
  assert.throws(() => evaluateIndependentWindowInventory({
    scope,
    independentSource: { kind: 'KNOWN_ONLY', snapshotVersion: '100:000000000', acquiredUnderTransaction: true, derivedFromKnownMembersOnly: true },
    observedWindowIds: ['client-a'], releaseMembers: ['client-a'], coachMembers: ['client-a'],
  }), /INDEPENDENT_SOURCE_REQUIRED/);

  const src = { kind: 'FIRESTORE_TRANSACTION_MAP_KEYS', snapshotVersion: '100:000000000', acquiredUnderTransaction: true, derivedFromKnownMembersOnly: false };
  const exact = evaluateIndependentWindowInventory({
    scope, independentSource: src,
    observedWindowIds: ['client-b', 'client-a'],
    releaseMembers: ['client-a', 'client-b'],
    coachMembers: ['client-a', 'client-b'],
    v2ScopeMembers: ['client-b', 'client-a'],
  });
  assert.equal(exact.status, 'EXACT_MATCH_UNATTESTED');
  assert.equal(exact.coverageStatus, 'PARTIAL');
  assert.equal(exact.exactCoverageVerified, false);
  assert.equal(exact.armAuthorized, false);

  const mismatch = evaluateIndependentWindowInventory({
    scope, independentSource: src,
    observedWindowIds: ['client-a', 'orphan-1'],
    releaseMembers: ['client-a', 'omitted-1'],
    coachMembers: ['client-a'],
    v2ScopeMembers: ['client-a', 'omitted-1'],
  });
  assert.equal(mismatch.status, 'MISMATCH');
  assert.deepEqual(mismatch.orphanWindows, ['orphan-1']);
  assert.deepEqual(mismatch.omittedClients, ['omitted-1']);
  assert.deepEqual(mismatch.membershipDrift, ['omitted-1']);
  assert.equal(mismatch.armAuthorized, false);
});

test('validateCustodyReceipt binds transaction source, scope, snapshotVersion, and windowsDigest', () => {
  const proposal = proposeInventory(scope, ['client-a']);
  const validReceipt = {
    schema: 't890-encrypted-custody-receipt-v1',
    acquiredUnderTransaction: true,
    source: 'T890_PROTECTED_DIAGNOSTIC',
    coachId: scope.coachId,
    cohortId: scope.cohortId,
    operationId: scope.operationId,
    snapshotVersion: '100:000000000',
    windowsDigest: proposal.digest,
    ciphertextSha256: 'c'.repeat(64),
    recipientFingerprint: 'FINGERPRINT_T890_TEST',
    artifactPath: 'custody/op.age',
    createdAt: '2026-01-01T00:00:00Z',
  };
  const expected = { coachId: scope.coachId, cohortId: scope.cohortId, operationId: scope.operationId, expectedDocVersion: '100:000000000', windowsDigest: proposal.digest };
  validateCustodyReceipt(validReceipt, expected);

  for (const mutate of [
    r => { r.acquiredUnderTransaction = false; },
    r => { r.source = 'UNVERIFIED_LIST'; },
    r => { r.snapshotVersion = '999:000000000'; },
    r => { r.windowsDigest = 'd'.repeat(64); },
    r => { r.cohortId = 'cohort-02'; },
    r => { r.coachId = 'other-coach'; },
    r => { r.operationId = 'other-op'; },
  ]) {
    const bad = structuredClone(validReceipt);
    mutate(bad);
    assert.throws(() => validateCustodyReceipt(bad, expected));
  }
});

test('cross-contract parity: PR #267 proposeInventory and PR #272 computeWindowInventoryDigest share one canonical digest and custody gate', () => {
  const { computeWindowInventoryDigest, validateAuthoritativeCoverageEvidence } = require('../scripts/pilot/renewal-fence-v2.cjs');
  const scope = { bindingVersion: 2, coachId: 'coach', cohortId: 'cohort-01', operationId: 'op-parity-1', fenceGeneration: 2 };
  const proposal = proposeInventory(scope, ['u2', 'u1']);
  assert.equal(computeWindowInventoryDigest(scope, ['u1', 'u2']), proposal.digest);

  const op = { coachUid: 'coach', cohortId: 'cohort-01', operationId: 'op-parity-1', scope: { clientIds: ['u1', 'u2'] } };
  const numDoc = {
    windows: { u1: {}, u2: {} },
    windowInventory: { schema: 'vdsen-window-inventory-v1', bindingVersion: 2, coachId: 'coach', cohortId: 'cohort-01', operationId: 'op-parity-1', fenceGeneration: 2, windowIds: ['u1', 'u2'], digest: proposal.digest },
  };
  const relDoc = { clientIds: ['u1', 'u2'] };
  const coachDoc = { autoApplyCanary: { cohorts: { 'cohort-01': { clientIds: ['u1', 'u2'] } } } };
  const validReceipt = {
    schema: 't890-encrypted-custody-receipt-v1', acquiredUnderTransaction: true, source: 'T890_PROTECTED_DIAGNOSTIC',
    snapshotVersion: '100:000000000', windowsDigest: proposal.digest, ciphertextSha256: 'c'.repeat(64),
    recipientFingerprint: 'FINGERPRINT_T890', artifactPath: 'custody/op.age',
    coachId: 'coach', cohortId: 'cohort-01', operationId: 'op-parity-1', createdAt: '2026-12-03T00:00:00Z',
  };
  const evidence = {
    schema: 'vdsen-exact-coverage-evidence-v1', writerParityVerified: true,
    independentSource: { acquiredUnderTransaction: true, derivedFromKnownMembersOnly: false, snapshotVersion: '100:000000000' },
    custodyReceipt: validReceipt,
  };
  validateAuthoritativeCoverageEvidence(evidence, op, numDoc, relDoc, coachDoc);

  const noTx = structuredClone(evidence);
  noTx.custodyReceipt.acquiredUnderTransaction = false;
  assert.throws(() => validateAuthoritativeCoverageEvidence(noTx, op, numDoc, relDoc, coachDoc), /T890_CUSTODY_TRANSACTION_REQUIRED/);
});
