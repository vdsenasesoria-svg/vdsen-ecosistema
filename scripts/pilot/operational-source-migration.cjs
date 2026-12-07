'use strict';

const assert = require('node:assert/strict');
const { isDeepStrictEqual } = require('node:util');
const C = require('../../api/_numericPilotContract.js');
const eligibility = require('../../api/_clientEligibility.js');
const { computeServedCohortDigestV2 } = require('../../api/_planActivationSync.js');
const { evaluateIndependentWindowInventory } = require('./window-inventory-proposal.cjs');

const ROOT = 'releaseControl/';
const PILOT = ROOT + 'numericPilot/';
const ID = /^[A-Za-z0-9_-]{1,80}$/;
const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const SOURCE = Object.freeze({ schema: 'vdsen-operational-source-v1', readerVersion: 1 });
const COHORTS = Array.from({ length: 10 }, (_, i) => 'cohort-' + String(i + 1).padStart(2, '0'));
const data = snap => snap?.exists === true ? snap.data() : null;

function closedBinding(doc, base) {
  return doc?.enabled === false && doc.bindingVersion === 2 && doc.cohortId === base.cohortId &&
    doc.operationId === base.operationId && doc.fenceGeneration === base.fenceGeneration;
}

function grantCovers(grant, identity, now) {
  return grant?.schema === 'vdsen-operational-migration-approval-v1' && grant.status === 'APPROVED' &&
    grant.revoked === false && isDeepStrictEqual(grant.identity, identity) &&
    ID.test(grant.approvedBy || '') && grant.approvedBy !== identity.coachId &&
    Date.parse(grant.startsAt) <= now && now < Date.parse(grant.expiresAt);
}

// Rehearsal only. Both the host and the actual SDK project must be synthetic.
function createClosedCohortMigrationRehearsal({ db, verifyIdToken, clock = Date.now }) {
  return async ({ idToken, migrationId, coachId, cohortId, operationId, generation, runtimeSha, deploymentId } = {}) => {
    assert.ok(/^demo-[a-z0-9-]+$/.test(db?.projectId || '') &&
      /^127\.0\.0\.1:[0-9]{1,5}$/.test(process.env.FIRESTORE_EMULATOR_HOST || ''), 'MIGRATION_EMULATOR_REQUIRED');
    assert.ok(ID.test(migrationId || '') && ID.test(coachId || '') && ID.test(operationId || '') &&
      /^cohort-(0[1-9]|10)$/.test(cohortId || '') && Number.isSafeInteger(generation) && generation > 0 &&
      SHA.test(runtimeSha || '') && /^dpl_[A-Za-z0-9]+$/.test(deploymentId || ''), 'MIGRATION_IDENTITY_INVALID');
    assert.ok(typeof idToken === 'string' && (await verifyIdToken(idToken))?.uid === coachId, 'MIGRATION_ACTOR_INVALID');
    const identity = { migrationId, coachId, cohortId, operationId, generation, runtimeSha, deploymentId };
    return db.runTransaction(async tx => {
      const numericRef = db.doc(ROOT + 'numericPilot_cohort_' + cohortId);
      const receiptRef = db.doc(PILOT + 'operationalMigrationReceipts/' + migrationId);
      const [numSnap, relSnap, coachSnap, opSnap, lockSnap, stopSnap, globalSnap, runtimeSnap, grantSnap, receiptSnap] =
        await Promise.all([
          tx.get(numericRef), tx.get(db.doc(ROOT + 'autonomousProgression_cohort_' + cohortId)), tx.get(db.doc('coaches/' + coachId)),
          tx.get(db.doc(PILOT + 'operations/' + operationId)), tx.get(db.doc(ROOT + 'numericPilotGlobalLock')),
          tx.get(db.doc(ROOT + 'autoCohortRenewalControl')), tx.get(db.doc(ROOT + 'autonomousProgression')),
          tx.get(db.doc(ROOT + 'numericOperationalRuntime')), tx.get(db.doc(PILOT + 'operationalMigrationAuthorizations/' + migrationId)),
          tx.get(receiptRef),
        ]);
      const [num, rel, coach, op, lock, stop, global, runtime, grant, receipt] =
        [numSnap, relSnap, coachSnap, opSnap, lockSnap, stopSnap, globalSnap, runtimeSnap, grantSnap, receiptSnap].map(data);
      if (receipt) {
        assert.ok(receipt.schema === 'vdsen-operational-migration-receipt-v1' && isDeepStrictEqual(receipt.identity, identity),
          'MIGRATION_RECEIPT_CONFLICT');
        return { status: 'ALREADY_MIGRATED', migrationId };
      }
      const now = clock();
      assert.ok(Number.isFinite(now) && grantCovers(grant, identity, now), 'MIGRATION_AUTHORIZATION_INVALID');
      assert.ok(stop?.stopped === true && global?.enabled === false && lock?.schema === 'vdsen-numeric-global-lock-v1' &&
        lock.status === 'IDLE' && lock.activeOperationId === null && lock.leaseExpiresAt === null &&
        Number.isSafeInteger(lock.version) && lock.version >= generation &&
        Array.isArray(lock.pendingQueue) && lock.pendingQueue.length === 0, 'MIGRATION_FLEET_NOT_CLOSED');
      assert.ok(runtime?.schema === 'vdsen-operational-runtime-v1' && runtime.enabled === true &&
        runtime.readerVersion === SOURCE.readerVersion && runtime.runtimeSha === runtimeSha && runtime.deploymentId === deploymentId,
      'MIGRATION_RUNTIME_INCOMPATIBLE');
      const coachFence = coach?.autoApplyCanary?.cohorts?.[cohortId];
      assert.ok(num?.schema === C.COHORT_SCHEMA_V2 && num.mode === 'NUMERIC_APPLY' &&
        !Object.hasOwn(num, 'operationalSource') && num.fenceGeneration === generation &&
        num.operationId === operationId && num.cohortId === cohortId && closedBinding(num, num) &&
        rel?.schema === 'vdsen-autonomous-release-v1' && closedBinding(rel, num) && closedBinding(coachFence, num),
      'MIGRATION_COHORT_NOT_CLOSED');
      const inv = num.windowInventory;
      const ids = Object.keys(num.windows || {}).sort();
      assert.ok(ids.length > 0 && ids.length <= C.COHORT_MAX_CLIENTS &&
        ids.every(uid => ID.test(uid) && num.windows[uid]?.uid === uid &&
          num.windows[uid].operationId === operationId && num.windows[uid].fenceGeneration === generation),
      'MIGRATION_WINDOW_IDENTITY_INVALID');
      const inventory = evaluateIndependentWindowInventory({
        scope: { bindingVersion: 2, coachId, cohortId, operationId, fenceGeneration: generation },
        independentSource: { kind: 'FIRESTORE_TRANSACTION_MAP_KEYS', snapshotVersion: C.snapshotVersion(numSnap),
          acquiredUnderTransaction: true, derivedFromKnownMembersOnly: false },
        observedWindowIds: ids, releaseMembers: rel.clientIds, coachMembers: coachFence.clientIds, v2ScopeMembers: op?.scope?.clientIds,
      });
      assert.ok(inventory.status === 'EXACT_MATCH_UNATTESTED' && inv?.schema === 'vdsen-window-inventory-v1' &&
        inv.coachId === coachId && inv.cohortId === cohortId && inv.operationId === operationId &&
        inv.fenceGeneration === generation && inv.digest === inventory.proposal.digest && isDeepStrictEqual(inv.windowIds, ids) &&
        op?.bindingVersion === 2 && op.coachUid === coachId && op.cohortId === cohortId &&
        op.operationId === operationId && op.fenceGeneration === generation && op.status === 'RESERVED' &&
        op.coverageStatus === 'EXACT' && op.exactCoverageVerified === true && op.coverageWindowsDigest === inv.digest &&
        DIGEST.test(op.coverageCustodyDigest || ''), 'MIGRATION_COVERAGE_UNVERIFIED');
      const witnesses = await Promise.all(ids.map(async uid => {
        const window = num.windows[uid];
        assert.ok(typeof window.planId === 'string' && ID.test(window.planId), 'MIGRATION_PLAN_IDENTITY_INVALID');
        const [client, plan] = (await Promise.all([
          tx.get(db.doc('clients/' + uid)), tx.get(db.doc('plans/' + window.planId)),
        ])).map(data);
        return eligibility.isClientStatusValid(client) && eligibility.isPlanStatusValid(plan, client) &&
          client.coachId === coachId && client.activePlanId === window.planId && plan.coachId === coachId &&
          plan.clientId === uid && C.computeTrainingPrescriptionHash(plan) === window.planContentHash &&
          C.livePlanPidsMatch(window, plan);
      }));
      assert.ok(witnesses.every(Boolean), 'MIGRATION_PLAN_IDENTITY_INVALID');
      const others = await Promise.all(COHORTS.filter(id => id !== cohortId).map(async id => {
        const [numeric, release] = (await Promise.all([
          tx.get(db.doc(ROOT + 'numericPilot_cohort_' + id)), tx.get(db.doc(ROOT + 'autonomousProgression_cohort_' + id)),
        ])).map(data);
        return [numeric, release, coach?.autoApplyCanary?.cohorts?.[id]];
      }));
      assert.ok(!others.flat().some(fence => ids.some(uid => Object.hasOwn(fence?.windows || {}, uid) ||
        [fence?.clientIds, fence?.windowInventory?.windowIds].some(members => Array.isArray(members) && members.includes(uid)))),
      'MIGRATION_MEMBERSHIP_AMBIGUOUS');
      const beforeWrite = clock();
      assert.ok(grantCovers(grant, identity, beforeWrite), 'MIGRATION_AUTHORIZATION_EXPIRED');
      tx.update(numericRef, { operationalSource: SOURCE });
      tx.create(receiptRef, { schema: 'vdsen-operational-migration-receipt-v1', identity,
        inventoryDigest: inv.digest, windowsDigest: computeServedCohortDigestV2(Object.values(num.windows)),
        approvedBy: grant.approvedBy, approvalRevision: C.snapshotVersion(grantSnap), committedAt: new Date(beforeWrite).toISOString() });
      return { status: 'MIGRATED_CLOSED', migrationId };
    });
  };
}

module.exports = { createClosedCohortMigrationRehearsal };
