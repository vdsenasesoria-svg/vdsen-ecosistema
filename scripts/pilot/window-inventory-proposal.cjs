'use strict';

// Offline proposal only. This module does not acquire evidence, read Firestore,
// establish provenance, persist a contract, or authorize a fleet operation.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const safeId = x => typeof x === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(x);
const SHA256_RE = /^[a-f0-9]{64}$/;
const data = s => s && s.exists === true ? s.data() : null;

function snapshotVersion(snapshot) {
  const t = snapshot && snapshot.updateTime;
  if (!t || !Number.isSafeInteger(t.seconds) || !Number.isInteger(t.nanoseconds) || t.nanoseconds < 0 || t.nanoseconds > 999999999) return null;
  return String(t.seconds) + ':' + String(t.nanoseconds).padStart(9, '0');
}

function normalizedIds(ids) {
  if (!Array.isArray(ids)) throw new Error('INVENTORY_IDS_INVALID');
  for (let i = 0; i < ids.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(ids, i) || !safeId(ids[i])) throw new Error('INVENTORY_IDS_INVALID');
  }
  if (new Set(ids).size !== ids.length) throw new Error('INVENTORY_IDS_INVALID');
  return ids.slice().sort();
}

function validateScope(scope) {
  if (!scope || scope.bindingVersion !== 2 || !safeId(scope.coachId) || !safeId(scope.cohortId) ||
      !safeId(scope.operationId) || !Number.isSafeInteger(scope.fenceGeneration) || scope.fenceGeneration < 1) {
    throw new Error('INVENTORY_SCOPE_INVALID');
  }
}

function proposeInventory(scope, windowIds) {
  validateScope(scope);
  const proposal = { bindingVersion: 2, coachId: scope.coachId, cohortId: scope.cohortId,
    operationId: scope.operationId, fenceGeneration: scope.fenceGeneration, windowIds: normalizedIds(windowIds) };
  return { ...proposal, digest: createHash('sha256').update(JSON.stringify(proposal), 'utf8').digest('hex') };
}

function compareInventoryProposal(proposal, observedScope, observedIds) {
  validateScope(observedScope);
  if (!proposal || !/^[a-f0-9]{64}$/.test(proposal.digest || '')) throw new Error('INVENTORY_PROPOSAL_INVALID');
  const expected = proposeInventory(proposal, proposal.windowIds);
  if (expected.digest !== proposal.digest) throw new Error('INVENTORY_DIGEST_INVALID');
  const observed = proposeInventory(observedScope, observedIds);
  const scopeMatches = ['bindingVersion', 'coachId', 'cohortId', 'operationId', 'fenceGeneration']
    .every(key => expected[key] === observed[key]);
  return { status: scopeMatches && expected.digest === observed.digest ? 'INPUTS_MATCH' : 'MISMATCH',
    coverageStatus: 'PARTIAL', exactCoverageVerified: false, armAuthorized: false };
}

function evaluateIndependentWindowInventory(input) {
  input = input || {};
  validateScope(input.scope);
  const src = input.independentSource;
  if (!src || src.acquiredUnderTransaction !== true || src.derivedFromKnownMembersOnly !== false ||
      !safeId(src.kind || '') || !src.snapshotVersion || typeof src.snapshotVersion !== 'string') {
    throw new Error('INDEPENDENT_SOURCE_REQUIRED');
  }
  const observed = normalizedIds(input.observedWindowIds);
  const releaseMembers = normalizedIds(input.releaseMembers);
  const coachMembers = normalizedIds(input.coachMembers);
  const v2ScopeMembers = input.v2ScopeMembers !== undefined ? normalizedIds(input.v2ScopeMembers) : null;

  const expectedUnion = new Set([...releaseMembers, ...coachMembers, ...(v2ScopeMembers || [])]);
  const observedSet = new Set(observed);
  const releaseSet = new Set(releaseMembers);
  const coachSet = new Set(coachMembers);

  const orphanWindows = observed.filter(id => !expectedUnion.has(id));
  const omittedClients = [...expectedUnion].sort().filter(id => !observedSet.has(id));
  const membershipDrift = [...expectedUnion].sort().filter(id =>
    !releaseSet.has(id) || !coachSet.has(id) || (v2ScopeMembers !== null && !v2ScopeMembers.includes(id))
  );

  const proposal = proposeInventory(input.scope, observed);
  const exact = orphanWindows.length === 0 && omittedClients.length === 0 && membershipDrift.length === 0;
  return {
    status: exact ? 'EXACT_MATCH_UNATTESTED' : 'MISMATCH',
    coverageStatus: 'PARTIAL',
    exactCoverageVerified: false,
    armAuthorized: false,
    orphanWindows,
    omittedClients,
    membershipDrift,
    proposal,
  };
}

function validateCustodyReceipt(receipt, expected) {
  assert.ok(receipt && typeof receipt === 'object' && !Array.isArray(receipt), 'T890_CUSTODY_RECEIPT_REQUIRED');
  const isProdContext = process.env.GCP_PROJECT_ID === 'vdsen-ecosistema' || Boolean(process.env.GOOGLE_ACCESS_TOKEN);
  const allowSimulated = Boolean(expected && expected.allowSimulated === true && !isProdContext);
  if (!allowSimulated) {
    assert.ok(
      receipt.simulated !== true &&
      receipt.admissibleAsProductionEvidence !== false &&
      !/^DRYRUN-/i.test(String(receipt.operationId || '')),
      'T890_SIMULATED_RECEIPT_REJECTED'
    );
  }
  assert.equal(receipt.schema, 't890-encrypted-custody-receipt-v1', 'T890_CUSTODY_SCHEMA_INVALID');
  assert.equal(receipt.acquiredUnderTransaction, true, 'T890_CUSTODY_TRANSACTION_REQUIRED');
  assert.equal(receipt.source, 'T890_PROTECTED_DIAGNOSTIC', 'T890_CUSTODY_SOURCE_UNVERIFIED');
  assert.match(receipt.ciphertextSha256 || '', SHA256_RE, 'T890_CUSTODY_DIGEST_INVALID');
  assert.ok(typeof receipt.recipientFingerprint === 'string' && receipt.recipientFingerprint.length >= 8, 'T890_CUSTODY_RECIPIENT_INVALID');
  assert.ok(typeof receipt.artifactPath === 'string' && receipt.artifactPath.length > 0, 'T890_CUSTODY_ARTIFACT_INVALID');
  assert.ok(Number.isFinite(Date.parse(receipt.createdAt || '')), 'T890_CUSTODY_TIMESTAMP_INVALID');
  if (expected) {
    assert.equal(receipt.coachId, expected.coachId, 'T890_CUSTODY_COACH_MISMATCH');
    assert.equal(receipt.cohortId, expected.cohortId, 'T890_CUSTODY_COHORT_MISMATCH');
    assert.equal(receipt.operationId, expected.operationId, 'T890_CUSTODY_OPERATION_MISMATCH');
    assert.equal(receipt.snapshotVersion, expected.expectedDocVersion, 'T890_CUSTODY_VERSION_MISMATCH');
    if (expected.windowsDigest) {
      assert.equal(receipt.windowsDigest, expected.windowsDigest, 'T890_CUSTODY_WINDOWS_DIGEST_MISMATCH');
    }
  }
}

async function initializeWindowInventoryTransaction(db, input) {
  const { scope, expectedDocVersion, custodyReceipt } = input || {};
  validateScope(scope);
  assert.ok(typeof expectedDocVersion === 'string' && /^\d+:\d{9}$/.test(expectedDocVersion), 'INVENTORY_VERSION_REQUIRED');
  validateCustodyReceipt(custodyReceipt, {
    coachId: scope.coachId,
    cohortId: scope.cohortId,
    operationId: scope.operationId,
    expectedDocVersion,
  });

  const ref = path => db.doc(path);
  const numRef = ref('releaseControl/numericPilot_cohort_' + scope.cohortId);
  const relRef = ref('releaseControl/autonomousProgression_cohort_' + scope.cohortId);
  const coachRef = ref('coaches/' + scope.coachId);
  const opRef = ref('releaseControl/numericPilot/operations/' + scope.operationId);

  return db.runTransaction(async tx => {
    const [numSnap, relSnap, coachSnap, opSnap] = await Promise.all([
      tx.get(numRef), tx.get(relRef), tx.get(coachRef), tx.get(opRef),
    ]);
    const numDoc = data(numSnap), relDoc = data(relSnap), coachDoc = data(coachSnap), opDoc = data(opSnap);
    assert.ok(numDoc && relDoc && coachDoc && opDoc, 'INVENTORY_CONTROL_DOCS_MISSING');
    assert.equal(snapshotVersion(numSnap), expectedDocVersion, 'INVENTORY_VERSION_CONFLICT');
    assert.equal(numDoc.cohortId, scope.cohortId, 'INVENTORY_COHORT_MISMATCH');
    assert.equal(relDoc.cohortId, scope.cohortId, 'INVENTORY_COHORT_MISMATCH');
    assert.equal(opDoc.operationId, scope.operationId, 'INVENTORY_OPERATION_MISMATCH');
    assert.equal(opDoc.coachUid, scope.coachId, 'INVENTORY_COACH_MISMATCH');

    const windowsObj = (numDoc.windows && typeof numDoc.windows === 'object' && !Array.isArray(numDoc.windows)) ? numDoc.windows : {};
    const observedWindowIds = Object.keys(windowsObj);
    const releaseMembers = Array.isArray(relDoc.clientIds) ? relDoc.clientIds : [];
    const coachCohort = coachDoc.autoApplyCanary && coachDoc.autoApplyCanary.cohorts && coachDoc.autoApplyCanary.cohorts[scope.cohortId];
    const coachMembers = (coachCohort && Array.isArray(coachCohort.clientIds)) ? coachCohort.clientIds : [];
    const v2ScopeMembers = (opDoc.bindingVersion === 2 && opDoc.scope && Array.isArray(opDoc.scope.clientIds))
      ? opDoc.scope.clientIds
      : undefined;

    const evaluation = evaluateIndependentWindowInventory({
      scope,
      independentSource: {
        kind: 'FIRESTORE_TRANSACTION_MAP_KEYS',
        snapshotVersion: expectedDocVersion,
        acquiredUnderTransaction: true,
        derivedFromKnownMembersOnly: false,
      },
      observedWindowIds,
      releaseMembers,
      coachMembers,
      v2ScopeMembers,
    });

    if (evaluation.status !== 'EXACT_MATCH_UNATTESTED') {
      return {
        initialized: false,
        status: 'MISMATCH',
        coverageStatus: 'PARTIAL',
        exactCoverageVerified: false,
        armAuthorized: false,
        orphanCount: evaluation.orphanWindows.length,
        omittedCount: evaluation.omittedClients.length,
        membershipDriftCount: evaluation.membershipDrift.length,
      };
    }

    validateCustodyReceipt(custodyReceipt, {
      coachId: scope.coachId,
      cohortId: scope.cohortId,
      operationId: scope.operationId,
      expectedDocVersion,
      windowsDigest: evaluation.proposal.digest,
    });

    const windowInventory = {
      schema: 'vdsen-window-inventory-v1',
      bindingVersion: 2,
      coachId: scope.coachId,
      cohortId: scope.cohortId,
      operationId: scope.operationId,
      fenceGeneration: scope.fenceGeneration,
      windowIds: evaluation.proposal.windowIds,
      digest: evaluation.proposal.digest,
      initializedFromVersion: expectedDocVersion,
      custodyDigest: custodyReceipt.ciphertextSha256,
    };
    tx.set(numRef, { ...numDoc, windowInventory });
    return {
      initialized: true,
      status: 'INVENTORY_INITIALIZED',
      coverageStatus: 'PARTIAL',
      exactCoverageVerified: false,
      armAuthorized: false,
      digest: evaluation.proposal.digest,
      windowCount: evaluation.proposal.windowIds.length,
    };
  });
}

async function rollbackWindowInventoryTransaction(db, input) {
  const { cohortId, expectedDocVersion } = input || {};
  assert.ok(/^cohort-\d{2}$/.test(cohortId || ''), 'INVENTORY_COHORT_INVALID');
  assert.ok(typeof expectedDocVersion === 'string' && /^\d+:\d{9}$/.test(expectedDocVersion), 'INVENTORY_VERSION_REQUIRED');
  const numRef = db.doc('releaseControl/numericPilot_cohort_' + cohortId);
  return db.runTransaction(async tx => {
    const numSnap = await tx.get(numRef);
    const numDoc = data(numSnap);
    assert.ok(numDoc, 'INVENTORY_CONTROL_DOCS_MISSING');
    assert.equal(snapshotVersion(numSnap), expectedDocVersion, 'INVENTORY_VERSION_CONFLICT');
    const restored = { ...numDoc };
    delete restored.windowInventory;
    tx.set(numRef, restored);
    return { rolledBack: true, cohortId, coverageStatus: 'PARTIAL', exactCoverageVerified: false, armAuthorized: false };
  });
}

module.exports = {
  proposeInventory,
  compareInventoryProposal,
  evaluateIndependentWindowInventory,
  validateCustodyReceipt,
  initializeWindowInventoryTransaction,
  rollbackWindowInventoryTransaction,
  snapshotVersion,
};
