'use strict';

const assert = require('node:assert/strict');
const { isDeepStrictEqual } = require('node:util');
const C = require('../../api/_numericPilotContract.js');
const eligibility = require('../../api/_clientEligibility.js');
const { computeServedCohortDigestV2 } = require('../../api/_planActivationSync.js');
const { evaluateIndependentWindowInventory, proposeInventory } = require('./window-inventory-proposal.cjs');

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
function assertEmulator(db) {
  assert.ok(/^demo-[a-z0-9-]+$/.test(db?.projectId || '') &&
    /^127\.0\.0\.1:[0-9]{1,5}$/.test(process.env.FIRESTORE_EMULATOR_HOST || ''), 'MIGRATION_EMULATOR_REQUIRED');
}

function closedFleet(stop, global, lock, generation) {
  return stop?.stopped === true && global?.enabled === false && lock?.schema === 'vdsen-numeric-global-lock-v1' &&
    lock.status === 'IDLE' && lock.activeOperationId === null && lock.leaseExpiresAt === null &&
    Number.isSafeInteger(lock.version) && lock.version >= generation && Array.isArray(lock.pendingQueue) && lock.pendingQueue.length === 0;
}

function createClosedCohortMigrationRehearsal({ db, verifyIdToken, clock = Date.now }) {
  return async ({ idToken, migrationId, coachId, cohortId, operationId, generation, runtimeSha, deploymentId } = {}) => {
    assertEmulator(db);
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
      assert.ok(closedFleet(stop, global, lock, generation), 'MIGRATION_FLEET_NOT_CLOSED');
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

function createClosedCohortRollbackRehearsal({ db, verifyIdToken, clock = Date.now }) {
  return async ({ idToken, migrationId, rollbackId, coachId, cohortId, generation } = {}) => {
    assertEmulator(db);
    assert.ok([migrationId, rollbackId, coachId].every(id => typeof id === 'string' && ID.test(id)) &&
      /^cohort-(0[1-9]|10)$/.test(cohortId || '') && Number.isSafeInteger(generation) && generation > 0,
    'MIGRATION_ROLLBACK_IDENTITY_INVALID');
    assert.ok(typeof idToken === 'string' && (await verifyIdToken(idToken))?.uid === coachId, 'MIGRATION_ACTOR_INVALID');
    const identity = { migrationId, rollbackId, coachId, cohortId, generation };
    return db.runTransaction(async tx => {
      const grantRef = db.doc(PILOT + 'operationalMigrationAuthorizations/' + rollbackId);
      const migrationRef = db.doc(PILOT + 'operationalMigrationReceipts/' + migrationId);
      const rollbackRef = db.doc(PILOT + 'operations/' + rollbackId);
      const numericRef = db.doc(ROOT + 'numericPilot_cohort_' + cohortId);
      const releaseRef = db.doc(ROOT + 'autonomousProgression_cohort_' + cohortId);
      const coachRef = db.doc('coaches/' + coachId);
      const lockRef = db.doc(ROOT + 'numericPilotGlobalLock');
      const [grant, migration, replay, num, rel, coach, lock, stop, global, runtime] = (await Promise.all([
        ...[grantRef, migrationRef, rollbackRef, numericRef, releaseRef, coachRef, lockRef].map(ref => tx.get(ref)),
        tx.get(db.doc(ROOT + 'autoCohortRenewalControl')), tx.get(db.doc(ROOT + 'autonomousProgression')),
        tx.get(db.doc(ROOT + 'numericOperationalRuntime')),
      ])).map(data);
      if (replay) {
        assert.ok(replay.status === 'CLOSED_MIGRATION_ROLLBACK' &&
          isDeepStrictEqual(replay.operationalRollback?.identity, identity), 'MIGRATION_ROLLBACK_CONFLICT');
        return { status: 'ALREADY_ROLLED_BACK', rollbackId, generation: replay.fenceGeneration };
      }
      const approved = now => grant?.schema === 'vdsen-operational-migration-rollback-v1' && grant.status === 'APPROVED' &&
        grant.revoked === false && isDeepStrictEqual(grant.identity, identity) && ID.test(grant.approvedBy || '') &&
        grant.approvedBy !== coachId && Date.parse(grant.startsAt) <= now && now < Date.parse(grant.expiresAt);
      assert.ok(approved(clock()), 'MIGRATION_ROLLBACK_AUTHORIZATION_INVALID');
      assert.ok(closedFleet(stop, global, lock, generation), 'MIGRATION_FLEET_NOT_CLOSED');
      const original = migration?.identity;
      assert.ok(migration?.schema === 'vdsen-operational-migration-receipt-v1' && original?.migrationId === migrationId &&
        original.coachId === coachId && original.cohortId === cohortId && original.generation <= generation &&
        ID.test(original.operationId || '') &&
        runtime?.schema === 'vdsen-operational-runtime-v1' && runtime.enabled === true &&
        runtime.readerVersion === SOURCE.readerVersion && runtime.runtimeSha === original.runtimeSha &&
        runtime.deploymentId === original.deploymentId, 'MIGRATION_ROLLBACK_SOURCE_INVALID');
      const scope = coach?.autoApplyCanary?.cohorts?.[cohortId];
      assert.ok(num?.schema === C.COHORT_SCHEMA_V2 && num.mode === 'NUMERIC_APPLY' &&
        num.fenceGeneration === generation && num.cohortId === cohortId &&
        isDeepStrictEqual(num.operationalSource, SOURCE) && closedBinding(num, num) &&
        rel?.schema === 'vdsen-autonomous-release-v1' && closedBinding(rel, num) && closedBinding(scope, num),
      'MIGRATION_COHORT_NOT_CLOSED');
      const prior = data(await tx.get(db.doc(PILOT + 'operations/' + original.operationId)));
      const ids = Object.keys(num.windows || {}).sort();
      assert.ok(prior?.operationId === original.operationId && prior.coachUid === coachId && prior.cohortId === cohortId &&
        prior.fenceGeneration === original.generation && prior.status === 'RESERVED' && prior.coverageStatus === 'EXACT' &&
        prior.exactCoverageVerified === true && prior.coverageWindowsDigest === migration.inventoryDigest &&
        ids.length >= 1 && ids.length <= C.COHORT_MAX_CLIENTS &&
        [Object.keys(prior.windows || {}).sort(), [...rel.clientIds].sort(), [...scope.clientIds].sort()]
          .every(candidate => isDeepStrictEqual(candidate, ids)) &&
        migration.windowsDigest === computeServedCohortDigestV2(Object.values(prior.windows)), 'MIGRATION_ROLLBACK_COVERAGE_MISMATCH');
      const sourceWindow = prior.windows[ids[0]];
      const valid = await Promise.all(ids.map(async uid => {
        const w = prior.windows[uid], current = num.windows[uid];
        assert.ok(ID.test(uid) && ID.test(w?.planId || '') && w.uid === uid &&
          w.startsAt === sourceWindow.startsAt && w.expiresAt === sourceWindow.expiresAt &&
          SHA.test(prior.runtimeSha || '') && w.runtimeSha === prior.runtimeSha &&
          w.revoked === current.revoked && w.revokedAt === current.revokedAt, 'MIGRATION_ROLLBACK_PLAN_MISMATCH');
        const [client, plan] = (await Promise.all([
          tx.get(db.doc('clients/' + uid)), tx.get(db.doc('plans/' + w.planId)),
        ])).map(data);
        return eligibility.isClientStatusValid(client) && eligibility.isPlanStatusValid(plan, client) &&
          client.coachId === coachId && client.activePlanId === w.planId && plan.coachId === coachId &&
          plan.clientId === uid && C.computeTrainingPrescriptionHash(plan) === w.planContentHash && C.livePlanPidsMatch(w, plan);
      }));
      assert.ok(valid.every(Boolean), 'MIGRATION_ROLLBACK_PLAN_MISMATCH');
      const next = lock.version + 1;
      const beforeWrite = clock();
      assert.ok(approved(beforeWrite) && Number.isSafeInteger(next), 'MIGRATION_ROLLBACK_AUTHORIZATION_EXPIRED');
      const fence = { bindingVersion: 2, cohortId, operationId: rollbackId, fenceGeneration: next, enabled: false,
        startsAt: sourceWindow.startsAt, expiresAt: sourceWindow.expiresAt };
      const windows = Object.fromEntries(ids.map(uid => [uid, { ...prior.windows[uid], ...fence }]));
      const inventory = proposeInventory({ ...fence, coachId }, ids);
      const committedAt = new Date(beforeWrite).toISOString();
      tx.set(numericRef, { ...num, ...fence, runtimeSha: prior.runtimeSha, windows, windowInventory: { ...inventory, schema: 'vdsen-window-inventory-v1' } });
      tx.set(releaseRef, { ...rel, ...fence });
      tx.set(coachRef, { autoApplyCanary: { ...coach.autoApplyCanary, cohorts: { ...coach.autoApplyCanary.cohorts,
        [cohortId]: { ...scope, ...fence } } } }, { merge: true });
      tx.set(lockRef, { ...lock, version: next, updatedAt: committedAt });
      tx.create(rollbackRef, { schema: 'vdsen-numeric-operations-ledger-v1', ...fence, coachUid: coachId,
        status: 'CLOSED_MIGRATION_ROLLBACK', runtimeSha: prior.runtimeSha, scope: { enabled: false, clientIds: ids }, windows,
        operationalRollback: { identity, previousOperationId: num.operationId, restoredFromOperationId: prior.operationId,
          inventoryDigest: inventory.digest, approvedBy: grant.approvedBy, committedAt } });
      return { status: 'ROLLED_BACK_CLOSED', rollbackId, generation: next };
    });
  };
}

// Read-only proof for the rehearsal. This does not select or restore software.
async function verifyClosedBeforeIncompatibleSoftwareRehearsal(db, candidateReaderVersion) {
  assertEmulator(db);
  assert.ok(Number.isSafeInteger(candidateReaderVersion) && candidateReaderVersion >= 0 &&
    candidateReaderVersion !== SOURCE.readerVersion, 'MIGRATION_INCOMPATIBLE_READER_EXPECTED');
  return db.runTransaction(async tx => {
    const [lock, stop, global] = (await Promise.all([
      tx.get(db.doc(ROOT + 'numericPilotGlobalLock')), tx.get(db.doc(ROOT + 'autoCohortRenewalControl')),
      tx.get(db.doc(ROOT + 'autonomousProgression')),
    ])).map(data);
    assert.ok(closedFleet(stop, global, lock, 0), 'MIGRATION_FLEET_NOT_CLOSED');
    const numeric = (await Promise.all(
      COHORTS.map(id => tx.get(db.doc(ROOT + 'numericPilot_cohort_' + id))),
    )).map(data);
    assert.ok(numeric.every(doc => !doc || doc.enabled === false), 'MIGRATION_COHORT_NOT_CLOSED');
    const marked = numeric.filter(doc => doc && Object.hasOwn(doc, 'operationalSource'));
    assert.ok(marked.length > 0, 'MIGRATION_CLOSURE_SCOPE_MISSING');
    for (const cohort of marked) {
      const { cohortId, windowInventory, windows } = cohort;
      assert.ok(COHORTS.includes(cohortId) && cohort === numeric[COHORTS.indexOf(cohortId)] &&
        typeof windowInventory?.coachId === 'string' && ID.test(windowInventory.coachId) &&
        Number.isSafeInteger(cohort.fenceGeneration) && cohort.fenceGeneration > 0 && cohort.fenceGeneration <= lock.version &&
        isDeepStrictEqual(cohort.operationalSource, SOURCE) && closedBinding(cohort, cohort) &&
        Object.keys(windows || {}).length > 0 && Object.values(windows).every(w => w?.enabled === false),
      'MIGRATION_COHORT_NOT_CLOSED');
      const [release, coach] = (await Promise.all([
        tx.get(db.doc(ROOT + 'autonomousProgression_cohort_' + cohortId)),
        tx.get(db.doc('coaches/' + windowInventory.coachId)),
      ])).map(data);
      assert.ok(release?.schema === 'vdsen-autonomous-release-v1' && closedBinding(release, cohort) &&
        closedBinding(coach?.autoApplyCanary?.cohorts?.[cohortId], cohort), 'MIGRATION_COHORT_NOT_CLOSED');
    }
    return { status: 'CLOSED_FOR_INCOMPATIBLE_READER_REHEARSAL', cohortCount: marked.length, lockVersion: lock.version };
  }, { readOnly: true });
}

module.exports = { createClosedCohortMigrationRehearsal, createClosedCohortRollbackRehearsal,
  verifyClosedBeforeIncompatibleSoftwareRehearsal };
