'use strict';

const assert = require('node:assert/strict');
const { stopOpen, releaseDeadline, canCommit } = require('../../api/_stopControl.js');
const { isDeepStrictEqual } = require('node:util');
const C = require('../../api/_numericPilotContract.js');
const eligibility = require('../../api/_clientEligibility.js');
const { evaluateIndependentWindowInventory, proposeInventory } = require('./window-inventory-proposal.cjs');
const { assertApprovalMetadata } = require('./operational-governance.cjs');

const CONTROL = 'releaseControl/';
const PREFIX = CONTROL + 'numericPilot/';
const POLICY = PREFIX + 'operationalPolicies/';
const GRANTS = PREFIX + 'operationalAuthorizations/';
const ID = /^[A-Za-z0-9_-]{1,80}$/;
const data = snap => snap?.exists === true ? snap.data() : null;

function enrollmentCohort(policy, uid) {
  const matches = Object.entries(policy?.cohorts || {}).filter(([, scope]) =>
    Array.isArray(scope?.enrollmentClientIds) && scope.enrollmentClientIds.includes(uid));
  assert.ok(matches.length === 1 && /^cohort-(0[1-9]|10)$/.test(matches[0][0]) &&
    matches[0][1].enabled === true && matches[0][1].enrollmentClientIds.filter(id => id === uid).length === 1,
  'OPERATIONAL_ENROLLMENT_NOT_AUTHORIZED');
  return matches[0][0];
}

function evaluateOperationalCoverage({ scope, snapshotVersion, members, releaseMembers, coachMembers, request }) {
  const newcomer = request.operationalEnrollment;
  const candidate = request.scope?.clientIds;
  assert.ok(Array.isArray(candidate) && new Set(candidate).size === candidate.length && candidate.length <= C.COHORT_MAX_CLIENTS,
    'OPERATIONAL_COVERAGE_MEMBERS_MISMATCH');
  if (newcomer !== undefined) assert.ok(newcomer === request.operationalActivation?.clientId &&
    !members.includes(newcomer) && candidate.includes(newcomer), 'OPERATIONAL_ENROLLMENT_COVERAGE_MISMATCH');
  const preceding = newcomer === undefined ? candidate : candidate.filter(uid => uid !== newcomer);
  const proof = evaluateIndependentWindowInventory({ scope, independentSource: { kind: 'FIRESTORE_TRANSACTION_MAP_KEYS',
    snapshotVersion, acquiredUnderTransaction: true, derivedFromKnownMembersOnly: false },
    observedWindowIds: members, releaseMembers, coachMembers, v2ScopeMembers: preceding });
  if (proof.status === 'EXACT_MATCH_UNATTESTED' && newcomer !== undefined)
    return { ...proof, proposal: proposeInventory(scope, [...proof.proposal.windowIds, newcomer]) };
  return proof;
}

function assertOperationalPolicy(snapshot, { coachId, cohortId, approvedBy, windows, now, newcomer }) {
  const policy = data(snapshot);
  const scope = policy?.cohorts && Object.hasOwn(policy.cohorts, cohortId) ? policy.cohorts[cohortId] : null;
  let approvalMeta = null;
  try {
    approvalMeta = assertApprovalMetadata(policy, { coachId, allowLegacy: true });
  } catch (_) {
    approvalMeta = null;
  }
  assert.ok(C.snapshotVersion(snapshot) && policy?.schema === 'vdsen-operational-policy-v1' &&
    policy.status === 'APPROVED' && policy.revoked === false && policy.coachId === coachId &&
    approvalMeta !== null &&
    (approvedBy === undefined || policy.approvedBy === approvedBy) &&
    Date.parse(policy.startsAt) <= now && now < Date.parse(policy.expiresAt) &&
    scope?.enabled === true && Array.isArray(scope.clientIds) && scope.clientIds.length <= C.COHORT_MAX_CLIENTS &&
    scope.clientIds.every(id => typeof id === 'string' && ID.test(id)) &&
    new Set(scope.clientIds).size === scope.clientIds.length && windows.length > 0 &&
    windows.every(window => scope.clientIds.includes(window.uid) && C.windowValid(window, now) &&
      Date.parse(policy.startsAt) <= Date.parse(window.startsAt) && Date.parse(window.expiresAt) <= Date.parse(policy.expiresAt)),
  'OPERATIONAL_STANDING_POLICY_DENIED');
  if (newcomer !== undefined) assert.equal(enrollmentCohort(policy, newcomer), cohortId, 'OPERATIONAL_ENROLLMENT_NOT_AUTHORIZED');
  return {
    approvedBy: policy.approvedBy,
    approvalModel: approvalMeta.approvalModel,
    approvalEvidence: policy.approvalEvidence || null,
    revision: C.snapshotVersion(snapshot),
  };
}

// An existing server-owned policy can issue a narrowly bound, single-use
// grant. This operation cannot enable a fence or write a policy.
function createOperationalGrantIssuer({ db, verifyIdToken, enabled = false, clock = Date.now }) {
  return async ({ idToken, operationId, coachId } = {}) => {
    assert.equal(enabled, true, 'OPERATIONAL_GRANT_ISSUER_DISABLED');
    assert.ok(typeof idToken === 'string' && idToken && typeof operationId === 'string' && ID.test(operationId) &&
      typeof coachId === 'string' && ID.test(coachId), 'OPERATIONAL_GRANT_REQUEST_INVALID');
    assert.equal((await verifyIdToken(idToken))?.uid, coachId, 'OPERATIONAL_GRANT_ACTOR_INVALID');
    return db.runTransaction(async tx => {
      const opRef = db.doc(PREFIX + 'operations/' + operationId);
      const grantRef = db.doc(GRANTS + operationId);
      const [op, lock, stop, runtime, existing, policy] = await Promise.all([
        tx.get(opRef), tx.get(db.doc(CONTROL + 'numericPilotGlobalLock')),
        tx.get(db.doc(CONTROL + 'autoCohortRenewalControl')), tx.get(db.doc(CONTROL + 'numericOperationalRuntime')),
        tx.get(grantRef), tx.get(db.doc(POLICY + coachId)),
      ]);
      const [request, reservation, control, identity, currentGrant] = [op, lock, stop, runtime, existing].map(data);
      const now = clock();
      if (request?.operationalReceipt && currentGrant?.status === 'CONSUMED' && currentGrant.coachId === coachId &&
          isDeepStrictEqual(currentGrant.receipt, request.operationalReceipt)) {
        return { status: 'ALREADY_CONSUMED', operationId };
      }
      assert.ok(Number.isFinite(now) && request?.status === 'REQUESTED' && request.operationalActivation &&
        request.renewalSource === C.OPERATIONAL_RENEWAL && request.coachUid === coachId && request.operationId === operationId &&
        Number.isSafeInteger(request.fenceGeneration) && request.fenceGeneration > 0 &&
        /^cohort-(0[1-9]|10)$/.test(request.cohortId || '') &&
        stopOpen(control, now, request.cohortId) && C.operationalReservationHeld(reservation) &&
        reservation.status === 'REQUESTED' && reservation.activeOperationId === operationId &&
        reservation.version === request.fenceGeneration && reservation.cohortId === request.cohortId &&
        reservation.coachUid === coachId && Date.parse(reservation.leaseExpiresAt) > now,
      'OPERATIONAL_GRANT_RESERVATION_INVALID');
      assert.ok(identity?.schema === 'vdsen-operational-runtime-v1' && identity.enabled === true &&
        identity.readerVersion === 1 && /^[a-f0-9]{40}$/.test(identity.runtimeSha || '') &&
        identity.runtimeSha === request.runtimeSha && /^dpl_[A-Za-z0-9]+$/.test(identity.deploymentId || ''),
      'OPERATIONAL_RUNTIME_INCOMPATIBLE');
      const windows = Object.values(request.windows || {});
      assert.ok(windows.length <= C.COHORT_MAX_CLIENTS && new Set(windows.map(w => w?.uid)).size === windows.length &&
        windows.every(w => w?.operationId === operationId && w.coachId === coachId && w.cohortId === request.cohortId &&
          w.fenceGeneration === request.fenceGeneration && w.runtimeSha === identity.runtimeSha &&
          typeof w.uid === 'string' && ID.test(w.uid) && typeof w.planId === 'string' && ID.test(w.planId)) &&
        windows.some(w => w.uid === request.operationalActivation.clientId), 'OPERATIONAL_GRANT_WINDOWS_INVALID');
      const { approvedBy, approvalModel, approvalEvidence, revision } = assertOperationalPolicy(policy, { coachId, cohortId: request.cohortId, windows, now, newcomer: request.operationalEnrollment });
      assert.equal(request.operationalPolicyRevision, revision, 'OPERATIONAL_GRANT_POLICY_CHANGED');
      const members = await Promise.all(windows.map(async window => {
        const [client, plan] = await Promise.all([
          tx.get(db.doc('clients/' + window.uid)), tx.get(db.doc('plans/' + window.planId)),
        ]);
        const currentClient = data(client), currentPlan = data(plan), planRevision = C.snapshotVersion(plan);
        assert.ok(eligibility.isClientStatusValid(currentClient) && eligibility.isPlanStatusValid(currentPlan, currentClient) &&
          currentClient.activePlanId === window.planId && currentClient.coachId === coachId &&
          currentPlan.clientId === window.uid && currentPlan.coachId === coachId && planRevision &&
          C.computeTrainingPrescriptionHash(currentPlan) === window.planContentHash && C.livePlanPidsMatch(window, currentPlan) &&
          (request.operationalActivation.clientId !== window.uid ||
            (request.operationalActivation.planId === window.planId && request.operationalActivation.planRevision === planRevision &&
              request.operationalActivation.planContentHash === window.planContentHash && request.operationalActivation.pidsHash === window.pidsHash)),
        'OPERATIONAL_GRANT_PLAN_CHANGED');
        return [window.uid, { planId: window.planId, planRevision, planContentHash: window.planContentHash, pidsHash: window.pidsHash }];
      }));
      const commitTime = clock();
      assert.ok(Number.isFinite(commitTime) && Date.parse(reservation.leaseExpiresAt) > commitTime, 'OPERATIONAL_GRANT_RESERVATION_EXPIRED');
      assert.ok(stopOpen(control, commitTime, request.cohortId) && canCommit([releaseDeadline(control)], commitTime),
        'OPERATIONAL_GRANT_RESERVATION_INVALID');
      assertOperationalPolicy(policy, { coachId, cohortId: request.cohortId, windows, now: commitTime, approvedBy, newcomer: request.operationalEnrollment });
      const startsAt = windows.reduce((min, w) => Date.parse(w.startsAt) < Date.parse(min) ? w.startsAt : min, windows[0].startsAt);
      const expiresAt = windows.reduce((max, w) => Date.parse(w.expiresAt) > Date.parse(max) ? w.expiresAt : max, windows[0].expiresAt);
      const grant = { schema: 'vdsen-operational-authorization-v1', bindingVersion: 2, status: 'APPROVED', revoked: false,
        operationId, cohortId: request.cohortId, fenceGeneration: request.fenceGeneration, coachId, requesterUid: coachId,
        approvedBy, ...(approvalModel ? { approvalModel, approvalEvidence } : {}),
        policyRevision: revision, startsAt, expiresAt, members: Object.fromEntries(members),
        runtimeSha: identity.runtimeSha, deploymentId: identity.deploymentId };
      if (currentGrant) {
        assert.deepEqual(currentGrant, grant, 'OPERATIONAL_GRANT_IDENTITY_CONFLICT');
        return { status: 'ALREADY_ISSUED', operationId };
      }
      tx.create(grantRef, grant);
      return { status: 'ISSUED', operationId };
    });
  };
}

// Certifies the existing marked cohort from its independent, transactional
// inventory. Historical migration receipts keep their separate custody path.
function createOperationalCoverageVerifier({ db, verifyIdToken, enabled = false, clock = Date.now }) {
  return async ({ idToken, operationId, coachId } = {}) => {
    assert.equal(enabled, true, 'OPERATIONAL_COVERAGE_VERIFIER_DISABLED');
    assert.ok(typeof idToken === 'string' && idToken && typeof operationId === 'string' && ID.test(operationId) &&
      typeof coachId === 'string' && ID.test(coachId), 'OPERATIONAL_COVERAGE_REQUEST_INVALID');
    assert.equal((await verifyIdToken(idToken))?.uid, coachId, 'OPERATIONAL_COVERAGE_ACTOR_INVALID');
    return db.runTransaction(async tx => {
      const ref = db.doc(PREFIX + 'operations/' + operationId);
      const [op, grant, lock, stop, policy] = await Promise.all([
        tx.get(ref), tx.get(db.doc(GRANTS + operationId)), tx.get(db.doc(CONTROL + 'numericPilotGlobalLock')),
        tx.get(db.doc(CONTROL + 'autoCohortRenewalControl')), tx.get(db.doc(POLICY + coachId)),
      ]);
      const [request, authorization, reservation, control] = [op, grant, lock, stop].map(data);
      const now = clock();
      const cohortId = request?.cohortId;
      if (request?.operationalReceipt && request.operationalCoverage && request.operationId === operationId &&
          request.coachUid === coachId && authorization?.status === 'CONSUMED' &&
          authorization.coachId === coachId && isDeepStrictEqual(authorization.receipt, request.operationalReceipt)) {
        return { status: 'ALREADY_CERTIFIED', operationId };
      }
      assert.ok(Number.isFinite(now) && request?.operationId === operationId && request.coachUid === coachId &&
        request.status === 'REQUESTED' && request.renewalSource === C.OPERATIONAL_RENEWAL && request.operationalActivation &&
        /^cohort-(0[1-9]|10)$/.test(cohortId || '') && C.operationalReservationHeld(reservation) &&
        reservation.activeOperationId === operationId && reservation.version === request.fenceGeneration &&
        reservation.coachUid === coachId && reservation.cohortId === cohortId && reservation.status === 'REQUESTED' &&
        Date.parse(reservation.leaseExpiresAt) > now && stopOpen(control, now, cohortId),
      'OPERATIONAL_COVERAGE_RESERVATION_INVALID');
      assert.ok(authorization?.status === 'APPROVED' && authorization.revoked === false &&
        authorization.operationId === operationId && authorization.coachId === coachId && authorization.cohortId === cohortId &&
        authorization.fenceGeneration === request.fenceGeneration && authorization.policyRevision === C.snapshotVersion(policy),
      'OPERATIONAL_COVERAGE_GRANT_INVALID');

      const [num, rel, coach] = await Promise.all([
        tx.get(db.doc(CONTROL + 'numericPilot_cohort_' + cohortId)),
        tx.get(db.doc(CONTROL + 'autonomousProgression_cohort_' + cohortId)),
        tx.get(db.doc('coaches/' + coachId)),
      ]);
      const [numeric, release, coachDoc] = [num, rel, coach].map(data);
      const coachScope = coachDoc?.autoApplyCanary?.cohorts?.[cohortId];
      const sourceInventory = numeric?.windowInventory, sourceRevision = C.snapshotVersion(num);
      const members = numeric?.windows && typeof numeric.windows === 'object' && !Array.isArray(numeric.windows)
        ? Object.keys(numeric.windows) : [];
      assert.ok(sourceRevision && numeric?.operationalSource?.schema === 'vdsen-operational-source-v1' &&
        numeric.operationalSource.readerVersion === 1 && numeric.bindingVersion === 2 && numeric.cohortId === cohortId &&
        numeric.fenceGeneration === request.previousFenceGeneration && request.fenceGeneration > numeric.fenceGeneration &&
        sourceInventory?.schema === 'vdsen-window-inventory-v1' && sourceInventory.coachId === coachId &&
        sourceInventory.cohortId === cohortId && sourceInventory.operationId === numeric.operationId &&
        sourceInventory.fenceGeneration === numeric.fenceGeneration && members.length > 0 && members.length <= C.COHORT_MAX_CLIENTS &&
        sourceInventory.digest === proposeInventory(sourceInventory, members).digest &&
        isDeepStrictEqual(members.slice().sort(), sourceInventory.windowIds?.slice().sort()) &&
        release?.operationId === numeric.operationId && coachScope?.operationId === numeric.operationId &&
        release?.fenceGeneration === numeric.fenceGeneration && coachScope?.fenceGeneration === numeric.fenceGeneration,
      'OPERATIONAL_COVERAGE_SOURCE_UNVERIFIED');
      const actual = evaluateOperationalCoverage({
        scope: { bindingVersion: 2, coachId, cohortId, operationId, fenceGeneration: request.fenceGeneration },
        snapshotVersion: sourceRevision, members, releaseMembers: release.clientIds, coachMembers: coachScope.clientIds, request,
      });
      const candidateIds = Object.keys(request.windows || {}).sort();
      const approvedIds = Object.keys(authorization.members || {}).sort();
      assert.ok(actual.status === 'EXACT_MATCH_UNATTESTED' && isDeepStrictEqual(actual.proposal.windowIds, candidateIds) &&
        isDeepStrictEqual(candidateIds, approvedIds), 'OPERATIONAL_COVERAGE_MEMBERS_MISMATCH');
      const beforeWrite = clock();
      assert.ok(Number.isFinite(beforeWrite) && Date.parse(reservation.leaseExpiresAt) > beforeWrite,
        'OPERATIONAL_COVERAGE_RESERVATION_EXPIRED');
      assert.ok(stopOpen(control, beforeWrite, cohortId) && canCommit([releaseDeadline(control)], beforeWrite),
        'OPERATIONAL_COVERAGE_RESERVATION_INVALID');
      assertOperationalPolicy(policy, { coachId, cohortId, approvedBy: authorization.approvedBy,
        windows: Object.values(request.windows), now: beforeWrite, newcomer: request.operationalEnrollment });
      const proof = { schema: 'vdsen-operational-coverage-v1', source: 'FIRESTORE_TRANSACTION_MAP_KEYS',
        sourceRevision, sourceInventoryDigest: sourceInventory.digest, predecessorOperationId: numeric.operationId,
        policyRevision: authorization.policyRevision, inventoryDigest: actual.proposal.digest,
        ...(request.operationalEnrollment === undefined ? {} : { enrolledClientId: request.operationalEnrollment }) };
      if (request.operationalCoverage) {
        assert.deepEqual(request.operationalCoverage, proof, 'OPERATIONAL_COVERAGE_IDENTITY_CONFLICT');
        return { status: 'ALREADY_CERTIFIED', operationId };
      }
      tx.set(ref, { ...request, coverageStatus: 'EXACT', exactCoverageVerified: true,
        coverageVerifiedFromVersion: sourceRevision, coverageWindowsDigest: actual.proposal.digest, operationalCoverage: proof });
      return { status: 'EXACT_VERIFIED', operationId };
    });
  };
}

module.exports = { assertOperationalPolicy, createOperationalGrantIssuer, createOperationalCoverageVerifier,
  enrollmentCohort, evaluateOperationalCoverage, POLICY };
