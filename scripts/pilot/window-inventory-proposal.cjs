'use strict';

// Offline proposal only. This module does not acquire evidence, read Firestore,
// establish provenance, persist a contract, or authorize a fleet operation.
const { createHash } = require('node:crypto');
const safeId = x => typeof x === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(x);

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

module.exports = { proposeInventory, compareInventoryProposal };
