'use strict';

const assert = require('node:assert/strict');
const { isDeepStrictEqual } = require('node:util');
const C = require('../../api/_numericPilotContract.js');
const eligibility = require('../../api/_clientEligibility.js');
const { computeServedCohortDigestV2 } = require('../../api/_planActivationSync.js');
const { evaluateIndependentWindowInventory, proposeInventory } = require('./window-inventory-proposal.cjs');

const { OPERATIONAL_RENEWAL } = C;
const { assertOperationalPolicy, createOperationalGrantIssuer, createOperationalCoverageVerifier, POLICY } =
  require('./operational-authorization.cjs');
const { requestOperationalActivation } = require('./renewal-fence-v2.cjs');

const ROOT = 'releaseControl/';
const LEDGER = ROOT + 'numericPilot/operations/';
const GRANTS = ROOT + 'numericPilot/operationalAuthorizations/';
const COHORTS = Array.from({ length: 10 }, (_, i) => 'cohort-' + String(i + 1).padStart(2, '0'));
const ID = /^[A-Za-z0-9_-]{1,80}$/;
const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const data = snap => snap?.exists === true ? snap.data() : null;
const owns = (map, key) => map != null && Object.hasOwn(map, key);
const keys = map => map && typeof map === 'object' && !Array.isArray(map) ? Object.keys(map) : [];
const sorted = ids => ids.slice().sort();

function sameScope(doc, expected) {
  return doc?.bindingVersion === 2 && doc.cohortId === expected.cohortId &&
    doc.operationId === expected.operationId && doc.fenceGeneration === expected.fenceGeneration;
}

function assertApproval(grant, context, now) {
  const { coachId, requesterUid, runtimeSha, deploymentId } = context;
  assert.ok(sameScope(grant, context) && grant.schema === 'vdsen-operational-authorization-v1' &&
    grant.coachId === coachId && grant.requesterUid === requesterUid && grant.status === 'APPROVED' && !grant.receipt && !grant.consumedAt &&
    grant.revoked === false && ID.test(grant.approvedBy || '') && grant.approvedBy !== requesterUid &&
    grant.runtimeSha === runtimeSha && grant.deploymentId === deploymentId &&
    Date.parse(grant.startsAt) <= now && now < Date.parse(grant.expiresAt),
  'OPERATIONAL_GRANT_UNVERIFIED');
}

function hasMembership(fence, uid) {
  return owns(fence?.windows, uid) || [fence?.clientIds, fence?.windowInventory?.windowIds]
    .some(list => Array.isArray(list) && list.includes(uid));
}

function assertCurrentCohort(num, rel, coachScope, prior, context) {
  assert.ok(num?.schema === C.COHORT_SCHEMA_V2 && num.mode === 'NUMERIC_APPLY' &&
    num.operationalSource?.schema === 'vdsen-operational-source-v1' &&
    num.operationalSource.readerVersion === 1 && num.bindingVersion === 2 && num.cohortId === context.cohortId &&
    Number.isSafeInteger(num.fenceGeneration) && num.fenceGeneration > 0 &&
    context.fenceGeneration > num.fenceGeneration && sameScope(rel, num) && sameScope(coachScope, num) &&
    rel.schema === 'vdsen-autonomous-release-v1' && typeof num.enabled === 'boolean' &&
    num.enabled === rel.enabled && num.enabled === coachScope.enabled,
  'OPERATIONAL_SOURCE_NOT_READY');
  const inv = num.windowInventory;
  assert.ok(sameScope(inv, num) && inv.schema === 'vdsen-window-inventory-v1' && inv.coachId === context.coachId &&
    Array.isArray(inv.windowIds) && isDeepStrictEqual(sorted(inv.windowIds), sorted(keys(num.windows))) &&
    proposeInventory(inv, inv.windowIds).digest === inv.digest,
  'OPERATIONAL_PREDECESSOR_INVENTORY_INVALID');
  if (num.enabled) {
    const evidence = prior?.operationalEvidence;
    assert.ok(sameScope(prior, num) && prior.status === 'RESERVED' && prior.renewalStatus === 'RENEWED_VERIFIED' &&
      prior.coachUid === context.coachId && sameScope(evidence, num) &&
      evidence.schema === 'vdsen-operational-evidence-v1' && evidence.inventoryDigest === inv.digest &&
      evidence.windowsDigest === computeServedCohortDigestV2(Object.values(num.windows)),
    'OPERATIONAL_PREDECESSOR_UNVERIFIED');
  }
}

// Server boundary. requesterUid and runtime come from the authenticated caller
// and host respectively. This transaction cannot issue grants or select a
// deployment, and its caller never receives any power to arm Numeric Apply.
async function commitOperationalRenewal(db, input) {
  const { operationId, cohortId, coachId, requesterUid, generation, runtime, clock = Date.now } = input || {};
  assert.ok(ID.test(operationId || '') && operationId.length >= 8 && COHORTS.includes(cohortId) &&
    ID.test(coachId || '') && requesterUid === coachId && Number.isSafeInteger(generation) && generation > 0 &&
    SHA.test(runtime?.sha || '') && /^dpl_[A-Za-z0-9]+$/.test(runtime?.deploymentId || ''),
  'OPERATIONAL_REQUEST_IDENTITY_INVALID');
  const identity = { bindingVersion: 2, operationId, cohortId, fenceGeneration: generation };
  const context = { ...identity, coachId, requesterUid, runtimeSha: runtime.sha, deploymentId: runtime.deploymentId };
  const opRef = db.doc(LEDGER + operationId);
  const numRef = db.doc(ROOT + 'numericPilot_cohort_' + cohortId);
  const relRef = db.doc(ROOT + 'autonomousProgression_cohort_' + cohortId);
  const coachRef = db.doc('coaches/' + coachId);
  const lockRef = db.doc(ROOT + 'numericPilotGlobalLock');
  const grantRef = db.doc(GRANTS + operationId);
  return db.runTransaction(async tx => {
    const now = clock();
    assert.ok(Number.isFinite(now), 'OPERATIONAL_CLOCK_INVALID');
    const [opSnap, numSnap, relSnap, coachSnap, lockSnap, stopSnap, approvalSnap, grantSnap] = await Promise.all([
      tx.get(opRef), tx.get(numRef), tx.get(relRef), tx.get(coachRef), tx.get(lockRef),
      tx.get(db.doc(ROOT + 'autoCohortRenewalControl')), tx.get(db.doc(ROOT + 'numericOperationalRuntime')), tx.get(grantRef),
    ]);
    const [op, num, rel, coach, lock, stop, approval, grant] =
      [opSnap, numSnap, relSnap, coachSnap, lockSnap, stopSnap, approvalSnap, grantSnap].map(data);
    assert.ok(sameScope(op, identity) && op.schema === 'vdsen-numeric-operations-ledger-v1' &&
      op.coachUid === coachId && op.runtimeSha === runtime.sha && op.renewalSource === OPERATIONAL_RENEWAL,
    'OPERATIONAL_LEDGER_IDENTITY_MISMATCH');
    if (op.operationalReceipt) {
      const receipt = op.operationalReceipt;
      assert.ok(isDeepStrictEqual(receipt.identity, context) && isDeepStrictEqual(grant?.receipt, receipt) &&
        grant.status === 'CONSUMED', 'OPERATIONAL_RECEIPT_MISMATCH');
      return { status: 'ALREADY_COMMITTED', operationId, generation };
    }
    const coverage = op.operationalCoverage;
    const verifiedCoverage = coverage ? coverage.schema === 'vdsen-operational-coverage-v1' &&
      coverage.source === 'FIRESTORE_TRANSACTION_MAP_KEYS' && coverage.sourceRevision === op.coverageVerifiedFromVersion &&
      coverage.sourceInventoryDigest === num?.windowInventory?.digest && coverage.predecessorOperationId === num?.operationId &&
      coverage.policyRevision === grant?.policyRevision && /^\d+:\d{9}$/.test(coverage.policyRevision || '') &&
      coverage.inventoryDigest === op.coverageWindowsDigest : DIGEST.test(op.coverageCustodyDigest || '');
    assert.ok(op.status === 'REQUESTED' && op.coverageStatus === 'EXACT' && op.exactCoverageVerified === true &&
      verifiedCoverage && op.coverageVerifiedFromVersion === C.snapshotVersion(numSnap),
    'OPERATIONAL_EXACT_CURRENT_COVERAGE_REQUIRED');
    assert.ok(stop?.enabled === true && stop.stopped === false, 'OPERATIONAL_STOP_ACTIVE');
    assert.ok(approval?.schema === 'vdsen-operational-runtime-v1' && approval.enabled === true &&
      approval.readerVersion === 1 && approval.runtimeSha === runtime.sha && approval.deploymentId === runtime.deploymentId,
    'OPERATIONAL_RUNTIME_INCOMPATIBLE');
    assertApproval(grant, context, now);
    assert.ok(lock?.schema === 'vdsen-numeric-global-lock-v1' && lock.status === 'REQUESTED' && lock.bindingVersion === 2 &&
      lock.activeOperationId === operationId && lock.version === generation && lock.cohortId === cohortId &&
      lock.coachUid === coachId && lock.renewalSource === OPERATIONAL_RENEWAL &&
      Array.isArray(lock.pendingQueue) && Date.parse(lock.leaseExpiresAt) > now,
    'OPERATIONAL_LOCK_NOT_OWNED');

    const auto = coach?.autoApplyCanary;
    const scope = owns(auto?.cohorts, cohortId) ? auto.cohorts[cohortId] : null;
    const previousId = num?.operationId;
    assert.ok(ID.test(previousId || '') && previousId !== operationId &&
      op.previousFenceGeneration === num?.fenceGeneration, 'OPERATIONAL_PREDECESSOR_CHANGED');
    const prior = num?.enabled ? data(await tx.get(db.doc(LEDGER + previousId))) : null;
    assertCurrentCohort(num, rel, scope, prior, context);
    const ids = sorted(keys(op.windows));
    assert.ok(ids.length > 0 && ids.length <= C.COHORT_MAX_CLIENTS && ids.every(uid => ID.test(uid)) &&
      isDeepStrictEqual(ids, sorted(keys(grant.members))), 'OPERATIONAL_GRANT_MEMBERS_MISMATCH');
    const inventory = evaluateIndependentWindowInventory({
      scope: { ...identity, coachId },
      independentSource: { kind: 'FIRESTORE_TRANSACTION_MAP_KEYS', snapshotVersion: C.snapshotVersion(numSnap),
        acquiredUnderTransaction: true, derivedFromKnownMembersOnly: false },
      observedWindowIds: keys(num.windows), releaseMembers: rel.clientIds, coachMembers: scope.clientIds,
      v2ScopeMembers: op.scope?.clientIds,
    });
    assert.ok(inventory.status === 'EXACT_MATCH_UNATTESTED' && inventory.proposal.digest === op.coverageWindowsDigest &&
      isDeepStrictEqual(ids, inventory.proposal.windowIds), 'OPERATIONAL_COVERAGE_MISMATCH');
    const others = await Promise.all(COHORTS.filter(id => id !== cohortId).map(async id => {
      const [numeric, release] = await Promise.all([
        tx.get(db.doc(ROOT + 'numericPilot_cohort_' + id)), tx.get(db.doc(ROOT + 'autonomousProgression_cohort_' + id)),
      ]);
      return [data(numeric), data(release), owns(auto?.cohorts, id) ? auto.cohorts[id] : null];
    }));
    assert.ok(!others.flat().some(fence => ids.some(uid => hasMembership(fence, uid))), 'OPERATIONAL_MEMBERSHIP_AMBIGUOUS');

    const policy = Object.hasOwn(grant, 'policyRevision') ? await tx.get(db.doc(POLICY + coachId)) : null;
    if (policy) assert.equal(C.snapshotVersion(policy), grant.policyRevision, 'OPERATIONAL_GRANT_POLICY_CHANGED');

    const firstWindow = op.windows[ids[0]];
    const nextFence = { ...identity, enabled: true, clientIds: ids, startsAt: firstWindow?.startsAt, expiresAt: firstWindow?.expiresAt };
    const releases = { ...rel, ...nextFence };
    const validated = [];
    for (const uid of ids) {
      const w = op.windows[uid], permitted = grant.members[uid];
      const before = num.windows[uid];
      assert.ok(w?.uid === uid && ID.test(w.planId || '') && w.runtimeSha === runtime.sha &&
        w.startsAt === nextFence.startsAt && w.expiresAt === nextFence.expiresAt &&
        Date.parse(grant.startsAt) <= Date.parse(w.startsAt) && Date.parse(w.expiresAt) <= Date.parse(grant.expiresAt) &&
        before?.revoked !== true && !before?.revokedAt && (!num.enabled || before?.enabled === true) &&
        w.revoked !== true && !w.revokedAt &&
        permitted?.planId === w.planId && permitted.planContentHash === w.planContentHash && permitted.pidsHash === w.pidsHash &&
        Array.isArray(w.pids) && w.pids.length === w.pidCount && C.computePidsHash(w.pids) === w.pidsHash,
      'OPERATIONAL_WINDOW_NOT_AUTHORIZED');
      const [client, plan, root, meso] = await Promise.all([
        tx.get(db.doc('clients/' + uid)), tx.get(db.doc('plans/' + w.planId)),
        tx.get(db.doc('logs/' + uid)), tx.get(db.doc('logs/' + uid + '/mesos/' + w.planId)),
      ]);
      const revision = C.snapshotVersion(plan);
      const activation = op.operationalActivation;
      assert.ok(revision && revision === permitted.planRevision &&
        (activation?.clientId !== uid || (activation.planId === w.planId && activation.planRevision === revision &&
          activation.planContentHash === w.planContentHash && activation.pidsHash === w.pidsHash)) &&
        eligibility.isPlanStatusValid(data(plan), data(client)) && eligibility.isClientStatusValid(data(client)),
      'OPERATIONAL_PLAN_REVISION_MISMATCH');
      const member = { ...w, enabled: true };
      const check = C.validateFencedBindingV2({ now, window: w, fence: member, release: releases,
        operation: op, expectedOperationStatus: 'REQUESTED', client: data(client), plan: data(plan),
        root: data(root), meso: data(meso), planVersion: revision });
      assert.ok(check.ok, 'OPERATIONAL_BINDING_REJECTED:' + check.reason);
      validated.push({ uid, revision, member });
    }

    const windows = Object.fromEntries(validated.map(({ uid, member }) => [uid, member]));
    const planRevisions = Object.fromEntries(validated.map(({ uid, revision }) => [uid, revision]));
    const beforeWrite = clock();
    assert.ok(Number.isFinite(beforeWrite) && Date.parse(lock.leaseExpiresAt) > beforeWrite &&
      Object.values(windows).every(window => C.windowValid(window, beforeWrite)), 'OPERATIONAL_TIME_EXPIRED');
    assertApproval(grant, context, beforeWrite);
    if (policy) assertOperationalPolicy(policy, { coachId, cohortId, approvedBy: grant.approvedBy,
      windows: Object.values(windows), now: beforeWrite });
    const committedAt = new Date(beforeWrite).toISOString();
    const pids = [...new Set(Object.values(windows).flatMap(window => window.pids))].sort();
    const evidence = { ...identity, coachId, schema: 'vdsen-operational-evidence-v1', planRevisions,
      inventoryDigest: inventory.proposal.digest, windowsDigest: computeServedCohortDigestV2(Object.values(windows)) };
    const receipt = { identity: context, previousOperationId: previousId, committedAt,
      windowsDigest: evidence.windowsDigest, inventoryDigest: evidence.inventoryDigest, approvedBy: grant.approvedBy };
    tx.set(relRef, releases);
    tx.set(numRef, { ...num, ...nextFence, runtimeSha: runtime.sha, windows,
      windowInventory: { ...inventory.proposal, schema: 'vdsen-window-inventory-v1' } });
    tx.set(coachRef, { autoApplyCanary: { ...auto, enabled: true, cohorts: { ...auto.cohorts,
      [cohortId]: { ...scope, ...nextFence, prescriptionExerciseIds: pids } } } }, { merge: true });
    tx.set(opRef, { ...op, status: 'RESERVED', renewalStatus: 'RENEWED_VERIFIED',
      scope: { ...op.scope, enabled: true, cohort: true, cohortId, prescriptionExerciseIds: pids },
      operationalEvidence: evidence, operationalReceipt: receipt, finalizedAt: committedAt, updatedAt: committedAt });
    tx.set(grantRef, { ...grant, status: 'CONSUMED', consumedAt: committedAt, receipt });
    tx.set(lockRef, { ...lock, activeOperationId: null, leaseExpiresAt: null,
      status: lock.pendingQueue.length ? 'RENEWED_VERIFIED' : 'IDLE', lastCompletedOperationId: operationId,
      lastFinalState: 'RENEWED_VERIFIED', releasedAt: committedAt, updatedAt: committedAt });
    return { status: 'COMMITTED', operationId, generation };
  });
}

function createOperationalRenewalWriter({ db, verifyIdToken, runtime, clock = Date.now, enabled = false }) {
  return async ({ idToken, coachId, cohortId, operationId, generation } = {}) => {
    assert.equal(enabled, true, 'OPERATIONAL_WRITER_DISABLED');
    assert.ok(typeof idToken === 'string' && idToken.length > 0, 'OPERATIONAL_REQUEST_UNAUTHENTICATED');
    const identity = await verifyIdToken(idToken);
    assert.ok(typeof identity?.uid === 'string', 'OPERATIONAL_REQUEST_UNAUTHENTICATED');
    return commitOperationalRenewal(db, { coachId, cohortId, operationId, generation,
      requesterUid: identity.uid, runtime, clock });
  };
}

// Server dependency for the authenticated Coach sync handler. Production does
// not install this dependency while the reader is restricted to shadow mode.
function createOperationalActivationCoordinator(config) {
  const { db, runtime, clock = Date.now, enabled = false } = config;
  const issue = createOperationalGrantIssuer(config);
  const certify = createOperationalCoverageVerifier(config);
  const commit = createOperationalRenewalWriter(config);
  return async ({ idToken, coachId, cohortId, activation, members, previousFenceGeneration, startsAt, expiresAt }) => {
    assert.equal(enabled, true, 'OPERATIONAL_ACTIVATION_DISABLED');
    assert.ok(typeof idToken === 'string' && idToken &&
      (await config.verifyIdToken(idToken))?.uid === coachId, 'OPERATIONAL_REQUEST_UNAUTHENTICATED');
    assert.ok(SHA.test(runtime?.sha || '') && /^dpl_[A-Za-z0-9]+$/.test(runtime?.deploymentId || ''),
      'OPERATIONAL_RUNTIME_INCOMPATIBLE');
    const request = await requestOperationalActivation(db, { coachId, cohortId, activation, members, previousFenceGeneration,
      startsAt, expiresAt, runtimeSha: runtime.sha, runtimeDeploymentId: runtime.deploymentId, clock });
    const input = { idToken, coachId, cohortId, operationId: request.operationId, generation: request.fenceGeneration };
    const grant = await issue(input);
    if (grant.status !== 'ALREADY_CONSUMED') await certify(input);
    return commit(input);
  };
}

module.exports = { createOperationalRenewalWriter, createOperationalActivationCoordinator };
