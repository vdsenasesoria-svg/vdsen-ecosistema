'use strict';

const assert = require('node:assert/strict');
const { isDeepStrictEqual } = require('node:util');
const C = require('../../api/_numericPilotContract.js');
const eligibility = require('../../api/_clientEligibility.js');
const { exerciseTypeOf } = require('../../api/_vdsen-plan-normalizer.js');
const { computeServedCohortDigestV2 } = require('../../api/_planActivationSync.js');
const { evaluateIndependentWindowInventory, proposeInventory } = require('./window-inventory-proposal.cjs');
const { assertApprovalMetadata, assertAndConsumeApprovalReceipt } = require('./operational-governance.cjs');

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
  if (!(grant?.schema === 'vdsen-operational-migration-approval-v1' && grant.status === 'APPROVED' &&
    grant.revoked === false && isDeepStrictEqual(grant.identity, identity) &&
    ID.test(grant.approvedBy || '') && grant.approvedBy !== identity.coachId &&
    Date.parse(grant.startsAt) <= now && now < Date.parse(grant.expiresAt))) {
    return false;
  }
  try {
    assertApprovalMetadata(grant, { coachId: identity.coachId, allowLegacy: true });
    return true;
  } catch (_) {
    return false;
  }
}

function governanceFields(approvalContext, consumed) {
  if (!approvalContext) return {};
  return {
    approvalModel: approvalContext.approvalModel,
    approvalEvidence: approvalContext.approvalEvidence,
    actorIdentity: approvalContext.actorIdentity,
    operationScope: approvalContext.operationScope,
    authorizationRevision: approvalContext.authorizationRevision || 1,
    authorizationNonce: approvalContext.authorizationNonce,
    ...(consumed ? {
      consumptionReceipt: {
        schema: 'vdsen-operational-approval-consumption-v1',
        authorizationNonce: approvalContext.authorizationNonce,
        consumedAt: consumed.receipt.consumedAt,
        state: consumed.state,
      },
    } : {}),
  };
}

// Rehearsal only. Both the host and the actual SDK project must be synthetic.
function assertEmulator(db) {
  assert.ok(/^demo-[a-z0-9-]+$/.test(db?.projectId || '') &&
    /^127\.0\.0\.1:[0-9]{1,5}$/.test(process.env.FIRESTORE_EMULATOR_HOST || ''), 'MIGRATION_EMULATOR_REQUIRED');
}

function assertProtectedProductionDb(db, opts = {}) {
  if (opts && opts.allowEmulator === true) {
    assertEmulator(db);
    return;
  }
  assert.ok(db?.projectId === 'vdsen-ecosistema' && !process.env.FIRESTORE_EMULATOR_HOST,
    'MIGRATION_PROTECTED_PROJECT_REQUIRED');
}

function closedFleet(stop, global, lock, generation) {
  return stop?.stopped === true && global?.enabled === false && lock?.schema === 'vdsen-numeric-global-lock-v1' &&
    lock.status === 'IDLE' && lock.activeOperationId === null && lock.leaseExpiresAt === null &&
    Number.isSafeInteger(lock.version) && lock.version >= generation && Array.isArray(lock.pendingQueue) && lock.pendingQueue.length === 0;
}

async function migrateClosedCohortCore(db, { migrationId, coachId, cohortId, operationId, generation, runtimeSha, deploymentId, approvalContext, clock = Date.now } = {}) {
  assert.ok(ID.test(migrationId || '') && ID.test(coachId || '') && ID.test(operationId || '') &&
    /^cohort-(0[1-9]|10)$/.test(cohortId || '') && Number.isSafeInteger(generation) && generation > 0 &&
    SHA.test(runtimeSha || '') && /^dpl_[A-Za-z0-9]+$/.test(deploymentId || ''), 'MIGRATION_IDENTITY_INVALID');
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
    const consumed = approvalContext ? await assertAndConsumeApprovalReceipt(tx, db, approvalContext, { now: beforeWrite }) : null;
    tx.update(numericRef, { operationalSource: SOURCE });
    tx.create(receiptRef, { schema: 'vdsen-operational-migration-receipt-v1', identity,
      inventoryDigest: inv.digest, windowsDigest: computeServedCohortDigestV2(Object.values(num.windows)),
      approvedBy: grant.approvedBy, ...(grant.approvalModel ? { grantApprovalModel: grant.approvalModel } : {}),
      ...governanceFields(approvalContext, consumed),
      approvalRevision: C.snapshotVersion(grantSnap), committedAt: new Date(beforeWrite).toISOString() });
    return { status: 'MIGRATED_CLOSED', migrationId };
  });
}

function createClosedCohortMigrationRehearsal({ db, verifyIdToken, clock = Date.now }) {
  return async (args = {}) => {
    assertEmulator(db);
    assert.ok(typeof args.idToken === 'string' && ID.test(args.coachId || '') &&
      (await verifyIdToken(args.idToken))?.uid === args.coachId, 'MIGRATION_ACTOR_INVALID');
    return migrateClosedCohortCore(db, { ...args, clock });
  };
}

async function rollbackClosedCohortCore(db, { migrationId, rollbackId, coachId, cohortId, generation, approvalContext, clock = Date.now } = {}) {
  assert.ok([migrationId, rollbackId, coachId].every(id => typeof id === 'string' && ID.test(id)) &&
    /^cohort-(0[1-9]|10)$/.test(cohortId || '') && Number.isSafeInteger(generation) && generation > 0,
  'MIGRATION_ROLLBACK_IDENTITY_INVALID');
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
    const approved = now => {
      if (!(grant?.schema === 'vdsen-operational-migration-rollback-v1' && grant.status === 'APPROVED' &&
        grant.revoked === false && isDeepStrictEqual(grant.identity, identity) && ID.test(grant.approvedBy || '') &&
        grant.approvedBy !== coachId && Date.parse(grant.startsAt) <= now && now < Date.parse(grant.expiresAt))) {
        return false;
      }
      try {
        assertApprovalMetadata(grant, { coachId, allowLegacy: true });
        return true;
      } catch (_) {
        return false;
      }
    };
    const nowInit = clock();
    assert.ok(approved(nowInit), 'MIGRATION_ROLLBACK_AUTHORIZATION_INVALID');
    assert.ok(closedFleet(stop, global, lock, generation), 'MIGRATION_FLEET_NOT_CLOSED');
    const original = migration?.identity;
    assert.ok(migration?.schema === 'vdsen-operational-migration-receipt-v1' && original?.migrationId === migrationId &&
      original.coachId === coachId && original.cohortId === cohortId && original.generation <= generation &&
      ID.test(original.operationId || '') &&
      runtime?.schema === 'vdsen-operational-runtime-v1' && runtime.enabled === true &&
      runtime.readerVersion === SOURCE.readerVersion && SHA.test(runtime.runtimeSha || '') &&
      /^dpl_[A-Za-z0-9]+$/.test(runtime.deploymentId || '') &&
      SHA.test(original.runtimeSha || '') && /^dpl_[A-Za-z0-9]+$/.test(original.deploymentId || ''),
    'MIGRATION_ROLLBACK_SOURCE_INVALID');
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
    const consumed = approvalContext ? await assertAndConsumeApprovalReceipt(tx, db, approvalContext, { now: beforeWrite }) : null;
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
        inventoryDigest: inventory.digest, approvedBy: grant.approvedBy,
        originalMigrationRuntimeSha: original.runtimeSha,
        originalMigrationDeploymentId: original.deploymentId,
        rollbackRuntimeSha: runtime.runtimeSha,
        rollbackDeploymentId: runtime.deploymentId,
        ...(grant.approvalModel ? { grantApprovalModel: grant.approvalModel } : {}),
        ...governanceFields(approvalContext, consumed),
        committedAt } });
    return { status: 'ROLLED_BACK_CLOSED', rollbackId, generation: next };
  });
}

function createClosedCohortRollbackRehearsal({ db, verifyIdToken, clock = Date.now }) {
  return async (args = {}) => {
    assertEmulator(db);
    assert.ok(typeof args.idToken === 'string' && ID.test(args.coachId || '') &&
      (await verifyIdToken(args.idToken))?.uid === args.coachId, 'MIGRATION_ACTOR_INVALID');
    return rollbackClosedCohortCore(db, { ...args, clock });
  };
}

// Read-only proof for the rehearsal. This does not select or restore software.
async function verifyClosedBeforeIncompatibleSoftwareCore(db, candidateReaderVersion) {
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

async function verifyClosedBeforeIncompatibleSoftwareRehearsal(db, candidateReaderVersion) {
  assertEmulator(db);
  return verifyClosedBeforeIncompatibleSoftwareCore(db, candidateReaderVersion);
}

async function executeProtectedOperationalControlProvision({
  db, coachId, runtimeSha, deploymentId, approvedBy, approvalContext,
  policyCohorts, policyStartsAt, policyExpiresAt,
  migrationGrant, rollbackGrant, clock = Date.now, allowEmulator = false,
} = {}) {
  assertProtectedProductionDb(db, { allowEmulator });
  assert.ok(ID.test(coachId || '') && ID.test(approvedBy || '') && approvedBy !== coachId &&
    SHA.test(runtimeSha || '') && /^dpl_[A-Za-z0-9]+$/.test(deploymentId || ''), 'CONTROL_PROVISION_IDENTITY_INVALID');
  return db.runTransaction(async tx => {
    const now = clock();
    assert.ok(Number.isFinite(now), 'CONTROL_PROVISION_CLOCK_INVALID');
    const nowIso = new Date(now).toISOString();
    const globalRef = db.doc(ROOT + 'autonomousProgression');
    const lockRef = db.doc(ROOT + 'numericPilotGlobalLock');
    const stopRef = db.doc(ROOT + 'autoCohortRenewalControl');
    const runtimeRef = db.doc(ROOT + 'numericOperationalRuntime');
    const policyRef = db.doc(PILOT + 'operationalPolicies/' + coachId);
    const migGrantRef = migrationGrant ? db.doc(PILOT + 'operationalMigrationAuthorizations/' + migrationGrant.migrationId) : null;
    const rbGrantRef = rollbackGrant ? db.doc(PILOT + 'operationalMigrationAuthorizations/' + rollbackGrant.rollbackId) : null;
    const [globalSnap, lockSnap, stopSnap, _rtSnap, _polSnap, migSnap, rbSnap] = await Promise.all([
      tx.get(globalRef), tx.get(lockRef), tx.get(stopRef), tx.get(runtimeRef), tx.get(policyRef),
      migGrantRef ? tx.get(migGrantRef) : Promise.resolve(null),
      rbGrantRef ? tx.get(rbGrantRef) : Promise.resolve(null),
    ]);
    const [global, lock, stop, existingMig, existingRb] = [globalSnap, lockSnap, stopSnap, migSnap, rbSnap].map(data);
    assert.ok(global?.enabled === false && lock?.schema === 'vdsen-numeric-global-lock-v1' &&
      lock.status === 'IDLE' && lock.activeOperationId === null && lock.leaseExpiresAt === null &&
      Array.isArray(lock.pendingQueue) && lock.pendingQueue.length === 0, 'CONTROL_PROVISION_FLEET_NOT_IDLE');
    assert.ok(!stop || (stop.stopped === true && stop.enabled === false), 'CONTROL_PROVISION_RENEWAL_NOT_STOPPED');
    const consumed = approvalContext ? await assertAndConsumeApprovalReceipt(tx, db, approvalContext, { now }) : null;
    const gov = governanceFields(approvalContext, consumed);

    const provisioned = ['numericOperationalRuntime', 'autoCohortRenewalControl'];
    tx.set(runtimeRef, {
      schema: 'vdsen-operational-runtime-v1', enabled: true, readerVersion: SOURCE.readerVersion,
      runtimeSha, deploymentId, approvedBy, ...gov, updatedAt: nowIso,
    });
    tx.set(stopRef, {
      schema: 'vdsen-auto-cohort-renewal-control-v1', enabled: false, stopped: true, stopEpoch: nextStopEpoch(stop), updatedAt: nowIso,
    });

    if (policyCohorts !== undefined) {
      assert.ok(policyCohorts && typeof policyCohorts === 'object' && !Array.isArray(policyCohorts) &&
        Number.isFinite(Date.parse(policyStartsAt)) && Number.isFinite(Date.parse(policyExpiresAt)) &&
        Date.parse(policyStartsAt) < Date.parse(policyExpiresAt), 'CONTROL_PROVISION_POLICY_INVALID');
      for (const [cId, scope] of Object.entries(policyCohorts)) {
        assert.ok(/^cohort-(0[1-9]|10)$/.test(cId) && typeof scope?.enabled === 'boolean' &&
          Array.isArray(scope.clientIds) && scope.clientIds.length > 0 && scope.clientIds.length <= C.COHORT_MAX_CLIENTS &&
          scope.clientIds.every(uid => typeof uid === 'string' && ID.test(uid)) &&
          new Set(scope.clientIds).size === scope.clientIds.length &&
          (scope.enrollmentClientIds === undefined || (Array.isArray(scope.enrollmentClientIds) &&
            scope.enrollmentClientIds.every(uid => typeof uid === 'string' && ID.test(uid)) &&
            new Set(scope.enrollmentClientIds).size === scope.enrollmentClientIds.length)),
        'CONTROL_PROVISION_POLICY_INVALID');
      }
      tx.set(policyRef, {
        schema: 'vdsen-operational-policy-v1', status: 'APPROVED', revoked: false,
        coachId, approvedBy, ...gov, startsAt: policyStartsAt, expiresAt: policyExpiresAt,
        cohorts: policyCohorts, updatedAt: nowIso,
      });
      provisioned.push('operationalPolicies/' + coachId);
    }

    if (migrationGrant) {
      const { migrationId, cohortId, operationId, generation, startsAt, expiresAt } = migrationGrant;
      assert.ok(ID.test(migrationId || '') && /^cohort-(0[1-9]|10)$/.test(cohortId || '') &&
        ID.test(operationId || '') && Number.isSafeInteger(generation) && generation > 0 &&
        Number.isFinite(Date.parse(startsAt)) && Number.isFinite(Date.parse(expiresAt)) &&
        Date.parse(startsAt) < Date.parse(expiresAt), 'CONTROL_PROVISION_MIGRATION_GRANT_INVALID');
      const identity = { migrationId, coachId, cohortId, operationId, generation, runtimeSha, deploymentId };
      const grantDoc = {
        schema: 'vdsen-operational-migration-approval-v1', status: 'APPROVED', revoked: false,
        identity, approvedBy, ...gov, startsAt, expiresAt, createdAt: nowIso,
      };
      if (existingMig) {
        assert.ok(existingMig.schema === grantDoc.schema && existingMig.status === 'APPROVED' &&
          existingMig.revoked === false && isDeepStrictEqual(existingMig.identity, identity),
        'CONTROL_PROVISION_MIGRATION_GRANT_CONFLICT');
      } else {
        tx.create(migGrantRef, grantDoc);
      }
      provisioned.push('operationalMigrationAuthorizations/' + migrationId);
    }

    if (rollbackGrant) {
      const { migrationId, rollbackId, cohortId, generation, startsAt, expiresAt } = rollbackGrant;
      assert.ok(ID.test(migrationId || '') && ID.test(rollbackId || '') &&
        /^cohort-(0[1-9]|10)$/.test(cohortId || '') && Number.isSafeInteger(generation) && generation > 0 &&
        Number.isFinite(Date.parse(startsAt)) && Number.isFinite(Date.parse(expiresAt)) &&
        Date.parse(startsAt) < Date.parse(expiresAt), 'CONTROL_PROVISION_ROLLBACK_GRANT_INVALID');
      const identity = { migrationId, rollbackId, coachId, cohortId, generation };
      const rbDoc = {
        schema: 'vdsen-operational-migration-rollback-v1', status: 'APPROVED', revoked: false,
        identity, approvedBy, ...gov, startsAt, expiresAt, createdAt: nowIso,
      };
      if (existingRb) {
        assert.ok(existingRb.schema === rbDoc.schema && existingRb.status === 'APPROVED' &&
          existingRb.revoked === false && isDeepStrictEqual(existingRb.identity, identity),
        'CONTROL_PROVISION_ROLLBACK_GRANT_CONFLICT');
      } else {
        tx.create(rbGrantRef, rbDoc);
      }
      provisioned.push('operationalMigrationAuthorizations/' + rollbackId);
    }

    return { status: 'PROVISIONED_CLOSED', runtimeSha, deploymentId, provisioned };
  });
}

// T892 (B1): the only governed path that reopens the logical STOP. It never arms a cohort, never enables
// Numeric Apply and never touches windows, plans or logbooks: it flips releaseControl/autoCohortRenewalControl
// from {enabled:false, stopped:true} to {enabled:true, stopped:false} only while the whole fleet is provably
// closed, idle and bound to the verified runtime. Re-engaging STOP (engageOperationalStop) needs no approval.
const STOP_SCHEMA = 'vdsen-auto-cohort-renewal-control-v1';
const STOP_REASON = /^[A-Z0-9_]{8,80}$/;
// Cohorts that exist in production. Their controls are mandatory: a missing one is never read as closed.
const STOP_RELEASE_REQUIRED_COHORTS = Object.freeze(['cohort-01', 'cohort-02', 'cohort-03']);

// STOP epoch: every STOP order bumps it and a release approval names the epoch it was issued for, so any
// later STOP supersedes every pending release approval. Absent = 0 (pre-T892 control); malformed = null.
function stopEpochOf(stop) {
  if (stop?.stopEpoch === undefined) return 0;
  return Number.isSafeInteger(stop.stopEpoch) && stop.stopEpoch >= 0 ? stop.stopEpoch : null;
}

function nextStopEpoch(stop) {
  return (stopEpochOf(stop) ?? 0) + 1;
}

// cohortDocs is [numeric, release] per entry of COHORTS. A cohort exists when it is a required one or any
// of its three controls is present; an existing cohort needs all three present and explicitly disabled.
function stopReleaseCohortsClosed(cohortDocs, coach) {
  const canary = coach?.autoApplyCanary;
  if (!(canary && typeof canary === 'object' && canary.enabled === false)) return false;
  const scopes = canary.cohorts && typeof canary.cohorts === 'object' && !Array.isArray(canary.cohorts) ? canary.cohorts : {};
  if (!Object.values(scopes).every(scope => scope?.enabled === false)) return false;
  return COHORTS.every((id, i) => {
    const numeric = cohortDocs[2 * i];
    const release = cohortDocs[2 * i + 1];
    const exists = STOP_RELEASE_REQUIRED_COHORTS.includes(id) || numeric !== null || release !== null || Object.hasOwn(scopes, id);
    return !exists || (numeric?.enabled === false && release?.enabled === false && scopes[id]?.enabled === false);
  });
}

async function executeProtectedOperationalStopRelease({
  db, coachId, runtimeSha, deploymentId, approvedBy, approvalContext, releaseReason, expectedStopEpoch, windowOperationId,
  clock = Date.now, allowEmulator = false,
} = {}) {
  assertProtectedProductionDb(db, { allowEmulator });
  assert.ok(ID.test(coachId || '') && ID.test(approvedBy || '') && approvedBy !== coachId &&
    SHA.test(runtimeSha || '') && /^dpl_[A-Za-z0-9]+$/.test(deploymentId || '') &&
    STOP_REASON.test(releaseReason || '') && Number.isSafeInteger(expectedStopEpoch) && expectedStopEpoch >= 0 &&
    (windowOperationId === undefined || ID.test(windowOperationId)),
  'STOP_RELEASE_IDENTITY_INVALID');
  assert.ok(allowEmulator === true || approvalContext, 'STOP_RELEASE_GOVERNANCE_REQUIRED');
  return db.runTransaction(async tx => {
    const now = clock();
    assert.ok(Number.isFinite(now), 'STOP_RELEASE_CLOCK_INVALID');
    const nowIso = new Date(now).toISOString();
    const stopRef = db.doc(ROOT + 'autoCohortRenewalControl');
    const cohortRefs = COHORTS.flatMap(id => [
      db.doc(ROOT + 'numericPilot_cohort_' + id), db.doc(ROOT + 'autonomousProgression_cohort_' + id),
    ]);
    const [stop, global, lock, runtime, coach, ...cohortDocs] = (await Promise.all([
      tx.get(stopRef), tx.get(db.doc(ROOT + 'autonomousProgression')), tx.get(db.doc(ROOT + 'numericPilotGlobalLock')),
      tx.get(db.doc(ROOT + 'numericOperationalRuntime')), tx.get(db.doc('coaches/' + coachId)),
      ...cohortRefs.map(ref => tx.get(ref)),
    ])).map(data);
    assert.ok(stop?.schema === STOP_SCHEMA && stop.stopped === true && stop.enabled === false, 'STOP_RELEASE_NOT_STOPPED');
    assert.ok(stopEpochOf(stop) === expectedStopEpoch, 'STOP_RELEASE_SUPERSEDED_BY_LATER_STOP');
    assert.ok(closedFleet(stop, global, lock, 0), 'STOP_RELEASE_FLEET_NOT_IDLE');
    assert.ok(runtime?.schema === 'vdsen-operational-runtime-v1' && runtime.enabled === true &&
      runtime.readerVersion === SOURCE.readerVersion && runtime.runtimeSha === runtimeSha &&
      runtime.deploymentId === deploymentId, 'STOP_RELEASE_RUNTIME_MISMATCH');
    assert.ok(coach !== null && stopReleaseCohortsClosed(cohortDocs, coach), 'STOP_RELEASE_COHORT_OPEN');
    // T894: a temporary window authorized under the current STOP epoch is pending a release. That release must name it,
    // happen inside it, and is scoped to it. Windows authorized under earlier epochs are history and block nothing.
    const pending = (await Promise.all(COHORTS.map(id => tx.get(db.doc(PILOT + 'cohortWindows/' + id))))).map(data)
      .filter(w => w?.mode === 'TEMPORARY' && w.stopEpoch === expectedStopEpoch);
    let releaseScope;
    if (windowOperationId === undefined) {
      assert.ok(pending.every(w => now >= Date.parse(w.startsAt)), 'STOP_RELEASE_BEFORE_AUTHORIZED_START');
      assert.ok(pending.length === 0, 'STOP_RELEASE_WINDOW_BINDING_REQUIRED');
    } else {
      const bound = pending.find(w => w.windowOperationId === windowOperationId);
      assert.ok(bound, 'STOP_RELEASE_WINDOW_UNKNOWN');
      assert.ok(now >= Date.parse(bound.startsAt), 'STOP_RELEASE_BEFORE_AUTHORIZED_START');
      assert.ok(now < Date.parse(bound.expiresAt), 'STOP_RELEASE_AUTHORIZED_WINDOW_EXPIRED');
      releaseScope = { cohortId: bound.cohortId, windowOperationId, startsAt: bound.startsAt, expiresAt: bound.expiresAt };
    }
    const consumed = approvalContext ? await assertAndConsumeApprovalReceipt(tx, db, approvalContext, { now }) : null;
    tx.set(stopRef, {
      schema: STOP_SCHEMA, enabled: true, stopped: false, stopEpoch: expectedStopEpoch, releaseReason, releasedAt: nowIso, releasedBy: approvedBy,
      runtimeSha, deploymentId, ...(releaseScope ? { releaseScope } : {}), ...governanceFields(approvalContext, consumed), updatedAt: nowIso,
    });
    return { status: 'STOP_RELEASED_FLEET_CLOSED', runtimeSha, deploymentId, stopEpoch: expectedStopEpoch, releasedAt: nowIso };
  });
}

// Fail-closed and idempotent: always leaves {enabled:false, stopped:true}. Keeps a trace of the release it ends.
async function engageOperationalStop({ db, reason, clock = Date.now, allowEmulator = false } = {}) {
  assertProtectedProductionDb(db, { allowEmulator });
  assert.ok(STOP_REASON.test(reason || ''), 'STOP_ENGAGE_REASON_INVALID');
  return db.runTransaction(async tx => {
    const now = clock();
    assert.ok(Number.isFinite(now), 'STOP_ENGAGE_CLOCK_INVALID');
    const nowIso = new Date(now).toISOString();
    const stopRef = db.doc(ROOT + 'autoCohortRenewalControl');
    const prev = data(await tx.get(stopRef));
    // The engine only treats an explicit {enabled:true, stopped:false} as open; anything else was already closed.
    const wasReleased = prev?.enabled === true || prev?.stopped === false;
    const stopEpoch = nextStopEpoch(prev);
    tx.set(stopRef, {
      schema: STOP_SCHEMA, enabled: false, stopped: true, stopEpoch, stopReason: reason, stoppedAt: nowIso, updatedAt: nowIso,
      ...(wasReleased && prev ? { endedRelease: {
        releasedAt: prev.releasedAt || null, releasedBy: prev.releasedBy || null, releaseReason: prev.releaseReason || null,
      } } : {}),
    });
    return { status: 'STOP_ENGAGED', wasReleased, stopEpoch };
  });
}

// A scoped STOP order (one cohort or one pilot) keeps the logical state as is but bumps the STOP epoch,
// so it also supersedes every pending release approval. No control document means nothing to release.
async function supersedePendingStopRelease({ db, reason, clock = Date.now, allowEmulator = false } = {}) {
  assertProtectedProductionDb(db, { allowEmulator });
  assert.ok(STOP_REASON.test(reason || ''), 'STOP_SUPERSEDE_REASON_INVALID');
  return db.runTransaction(async tx => {
    const now = clock();
    assert.ok(Number.isFinite(now), 'STOP_SUPERSEDE_CLOCK_INVALID');
    const stopRef = db.doc(ROOT + 'autoCohortRenewalControl');
    const prev = data(await tx.get(stopRef));
    if (!prev) return { status: 'NO_STOP_CONTROL' };
    const stopEpoch = nextStopEpoch(prev);
    const nowIso = new Date(now).toISOString();
    tx.set(stopRef, { ...prev, stopEpoch, lastStopOrder: { reason, at: nowIso }, updatedAt: nowIso });
    return { status: 'STOP_RELEASE_SUPERSEDED', stopEpoch };
  });
}

async function reconcileClosedCohortCustodyTransaction({
  db, coachId, cohortId, operationId, generation, approvedBy, approvalContext, clock = Date.now, allowEmulator = false,
} = {}) {
  assertProtectedProductionDb(db, { allowEmulator });
  assert.ok(ID.test(coachId || '') && ID.test(approvedBy || '') && approvedBy !== coachId &&
    ID.test(operationId || '') && /^cohort-(0[1-9]|10)$/.test(cohortId || '') &&
    Number.isSafeInteger(generation) && generation > 0, 'CUSTODY_RECONCILE_IDENTITY_INVALID');
  return db.runTransaction(async tx => {
    const opRef = db.doc(PILOT + 'operations/' + operationId);
    const numRef = db.doc(ROOT + 'numericPilot_cohort_' + cohortId);
    const [numSnap, relSnap, coachSnap, opSnap, lockSnap, stopSnap, globalSnap] = await Promise.all([
      tx.get(numRef), tx.get(db.doc(ROOT + 'autonomousProgression_cohort_' + cohortId)),
      tx.get(db.doc('coaches/' + coachId)), tx.get(opRef),
      tx.get(db.doc(ROOT + 'numericPilotGlobalLock')), tx.get(db.doc(ROOT + 'autoCohortRenewalControl')),
      tx.get(db.doc(ROOT + 'autonomousProgression')),
    ]);
    const [num, rel, coach, op, lock, stop, global] =
      [numSnap, relSnap, coachSnap, opSnap, lockSnap, stopSnap, globalSnap].map(data);
    assert.ok(closedFleet(stop, global, lock, generation), 'CUSTODY_RECONCILE_FLEET_NOT_CLOSED');
    const coachFence = coach?.autoApplyCanary?.cohorts?.[cohortId];
    assert.ok(num?.schema === C.COHORT_SCHEMA_V2 && num.mode === 'NUMERIC_APPLY' &&
      !Object.hasOwn(num, 'operationalSource') && num.fenceGeneration === generation &&
      num.operationId === operationId && num.cohortId === cohortId && closedBinding(num, num) &&
      rel?.schema === 'vdsen-autonomous-release-v1' && closedBinding(rel, num) && closedBinding(coachFence, num),
    'CUSTODY_RECONCILE_COHORT_NOT_CLOSED');
    const inv = num.windowInventory;
    const ids = Object.keys(num.windows || {}).sort();
    assert.ok(ids.length > 0 && ids.length <= C.COHORT_MAX_CLIENTS &&
      ids.every(uid => ID.test(uid) && num.windows[uid]?.uid === uid &&
        num.windows[uid].operationId === operationId && num.windows[uid].fenceGeneration === generation),
    'CUSTODY_RECONCILE_INVENTORY_INVALID');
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
      op.coverageStatus === 'EXACT' && op.exactCoverageVerified === true && DIGEST.test(op.coverageCustodyDigest || ''),
    'CUSTODY_RECONCILE_INVENTORY_INVALID');
    if (op.coverageWindowsDigest === inv.digest && op.custodyReconciliation?.schema === 'vdsen-custody-reconciliation-v1') {
      return { status: 'ALREADY_RECONCILED', operationId, cohortId, inventoryDigest: inv.digest };
    }
    assert.ok(op.transitionFromV1 === true && op.coverageWindowsDigest !== inv.digest, 'CUSTODY_RECONCILE_NOT_REQUIRED');
    assert.ok(computeServedCohortDigestV2(Object.values(num.windows)) === computeServedCohortDigestV2(Object.values(op.windows || {})),
      'CUSTODY_RECONCILE_WITNESS_INVALID');
    const witnesses = await Promise.all(ids.map(async uid => {
      const window = num.windows[uid];
      assert.ok(typeof window.planId === 'string' && ID.test(window.planId), 'CUSTODY_RECONCILE_WITNESS_INVALID');
      const [client, plan] = (await Promise.all([
        tx.get(db.doc('clients/' + uid)), tx.get(db.doc('plans/' + window.planId)),
      ])).map(data);
      return eligibility.isClientStatusValid(client) && eligibility.isPlanStatusValid(plan, client) &&
        client.coachId === coachId && client.activePlanId === window.planId && plan.coachId === coachId &&
        plan.clientId === uid && C.computeTrainingPrescriptionHash(plan) === window.planContentHash &&
        C.livePlanPidsMatch(window, plan);
    }));
    assert.ok(witnesses.every(Boolean), 'CUSTODY_RECONCILE_WITNESS_INVALID');
    const nowReconcile = clock();
    const consumed = approvalContext ? await assertAndConsumeApprovalReceipt(tx, db, approvalContext, { now: nowReconcile }) : null;
    const reconciledAt = new Date(nowReconcile).toISOString();
    tx.update(opRef, {
      coverageWindowsDigest: inv.digest,
      preTransitionCoverageWindowsDigest: op.coverageWindowsDigest,
      custodyReconciliation: {
        schema: 'vdsen-custody-reconciliation-v1',
        previousCoverageWindowsDigest: op.coverageWindowsDigest,
        reconciledCoverageWindowsDigest: inv.digest,
        sourceRevision: C.snapshotVersion(numSnap),
        approvedBy,
        ...governanceFields(approvalContext, consumed),
        reconciledAt,
      },
    });
    return {
      status: 'RECONCILED_CLOSED',
      operationId,
      cohortId,
      previousCoverageWindowsDigest: op.coverageWindowsDigest,
      inventoryDigest: inv.digest,
    };
  });
}

function isValidLogMirrorPair(activePlanId, root, meso, planPids) {
  const validDoc = (d) => {
    if (!d || d.planId !== activePlanId || !Number.isSafeInteger(d.currentWeek) || d.currentWeek < 1) return false;
    return ['entries', 'exerciseHistory', 'exerciseUnits'].every(k => C.normalizeLogMap(d[k]) !== null);
  };
  if (!validDoc(root) || !validDoc(meso) || root.currentWeek !== meso.currentWeek) return false;
  return Boolean(
    isDeepStrictEqual(C.stripEntryServerStamps(C.normalizeLogMap(root.entries)), C.stripEntryServerStamps(C.normalizeLogMap(meso.entries))) &&
    ['exerciseHistory', 'exerciseUnits'].every(k => isDeepStrictEqual(C.normalizeLogMap(root[k]), C.normalizeLogMap(meso[k]))) &&
    // T891: when the plan is known, the mirror must also hold only this plan's execution records.
    (planPids === undefined || C.foreignExecutionEntries(C.normalizeLogMap(root.entries), planPids).length === 0)
  );
}

function stableCanonical(val) {
  if (val === null || typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map(stableCanonical);
  const out = {};
  for (const k of Object.keys(val).sort()) {
    if (val[k] !== undefined) out[k] = stableCanonical(val[k]);
  }
  return out;
}

function normalizeOptionalLogMap(v) {
  if (v === undefined || v === null) return {};
  return C.normalizeLogMap(v);
}

function archivePreservesRoot(root, archive, oldPlanId) {
  if (!root || typeof root !== 'object' || Array.isArray(root)) return false;
  if (!archive || typeof archive !== 'object' || Array.isArray(archive)) return false;
  if (!ID.test(oldPlanId || '') || root.planId !== oldPlanId || archive.planId !== oldPlanId) return false;
  if (!Number.isSafeInteger(root.currentWeek) || root.currentWeek < 1 || archive.currentWeek !== root.currentWeek) return false;
  const rootEntries = normalizeOptionalLogMap(root.entries);
  const archiveEntries = normalizeOptionalLogMap(archive.entries);
  const rootHistory = normalizeOptionalLogMap(root.exerciseHistory);
  const archiveHistory = normalizeOptionalLogMap(archive.exerciseHistory);
  const rootUnits = normalizeOptionalLogMap(root.exerciseUnits);
  const archiveUnits = normalizeOptionalLogMap(archive.exerciseUnits);
  if (!rootEntries || !archiveEntries || !rootHistory || !archiveHistory || !rootUnits || !archiveUnits) return false;
  if (!isDeepStrictEqual(
    stableCanonical(C.stripEntryServerStamps(rootEntries)),
    stableCanonical(C.stripEntryServerStamps(archiveEntries))
  )) return false;
  if (!isDeepStrictEqual(stableCanonical(rootHistory), stableCanonical(archiveHistory))) return false;
  if (!isDeepStrictEqual(stableCanonical(rootUnits), stableCanonical(archiveUnits))) return false;
  return true;
}

// T1081: a mesocycle document can exist for a plan the athlete has NOT trained yet: opening the new plan and substituting or skipping an exercise
// creates it (plus the carried-over exercise history) before any set is logged. That is the same "unstarted" fact as a missing document, so it is
// recognized, but only when it holds NOTHING that is training evidence: every entry is a substitution/skip marker (exsub_/exskip_ week_day_exercise),
// and the carried-over history and units are exactly the predecessor's. Any set, completion, check-in, post-session or progression entry, any other
// key, a different history or another plan id keeps it INVALID.
const NON_EVIDENCE_ENTRY = /^(?:exsub|exskip)_\d+_\d+_\d+$/;
function isUntrainedMesocycleOfPlan(meso, root, activePlanId) {
  if (!meso || typeof meso !== 'object' || Array.isArray(meso)) return false;
  if (!root || typeof root !== 'object' || Array.isArray(root)) return false;
  if (meso.planId !== activePlanId) return false;
  const entries = meso.entries;
  if (entries === undefined || entries === null) return false;
  if (typeof entries !== 'object' || Array.isArray(entries)) return false;
  if (!Object.keys(entries).every((k) => NON_EVIDENCE_ENTRY.test(k) && entries[k] && typeof entries[k] === 'object' && !Array.isArray(entries[k]) && entries[k].done !== true)) return false;
  const rootHistory = normalizeOptionalLogMap(root.exerciseHistory), mesoHistory = normalizeOptionalLogMap(meso.exerciseHistory);
  const rootUnits = normalizeOptionalLogMap(root.exerciseUnits), mesoUnits = normalizeOptionalLogMap(meso.exerciseUnits);
  if (!rootHistory || !mesoHistory || !rootUnits || !mesoUnits) return false;
  return isDeepStrictEqual(stableCanonical(rootHistory), stableCanonical(mesoHistory)) && isDeepStrictEqual(stableCanonical(rootUnits), stableCanonical(mesoUnits));
}

function classifyClosedAlignmentLogState({ activePlanId, root, meso, priorArchive = null, planPids } = {}) {
  if (isValidLogMirrorPair(activePlanId, root, meso, planPids)) {
    return { status: 'CONFIRMED_MIRROR', archivedPredecessorPlanId: null };
  }
  if (
    (meso === null || isUntrainedMesocycleOfPlan(meso, root, activePlanId)) &&
    root !== null &&
    typeof root === 'object' &&
    !Array.isArray(root) &&
    ID.test(root.planId || '') &&
    root.planId !== activePlanId &&
    priorArchive !== null &&
    archivePreservesRoot(root, priorArchive, root.planId)
  ) {
    return { status: 'UNSTARTED_MESOCYCLE', archivedPredecessorPlanId: root.planId };
  }
  return { status: 'INVALID', archivedPredecessorPlanId: null };
}

function extractUniquePlanPids(planDoc) {
  const pids = new Set();
  for (const day of (Array.isArray(planDoc?.days) ? planDoc.days : [])) {
    for (const ex of (Array.isArray(day?.exercises) ? day.exercises : [])) {
      if (exerciseTypeOf(ex) === 'cardio') continue;
      if (typeof ex?.prescriptionExerciseId === 'string' && ex.prescriptionExerciseId.trim()) {
        pids.add(ex.prescriptionExerciseId.trim());
      }
    }
  }
  return Array.from(pids);
}

// Execution PIDs: every prescription id the plan can legitimately log against, INCLUDING cardio. Used ONLY to validate
// the root/mesocycle log mirror. Numeric-progression authority keeps using extractUniquePlanPids (cardio excluded).
function extractPlanExecutionPids(planDoc) {
  const pids = new Set();
  for (const day of (Array.isArray(planDoc?.days) ? planDoc.days : [])) {
    for (const ex of (Array.isArray(day?.exercises) ? day.exercises : [])) {
      if (typeof ex?.prescriptionExerciseId === 'string' && ex.prescriptionExerciseId.trim()) {
        pids.add(ex.prescriptionExerciseId.trim());
      }
    }
  }
  return Array.from(pids);
}

async function alignClosedCohortWindowsTransaction({
  db, coachId, cohortId, operationId, newOperationId, generation, runtimeSha, approvedBy, approvalContext,
  startsAt, expiresAt, allowUnstartedMesocycle = false, clock = Date.now, allowEmulator = false,
  operationalRealignment = false, deploymentId,
} = {}) {
  assertProtectedProductionDb(db, { allowEmulator });
  assert.ok(ID.test(coachId || '') && ID.test(approvedBy || '') && approvedBy !== coachId &&
    ID.test(operationId || '') && ID.test(newOperationId || '') && newOperationId !== operationId &&
    /^cohort-(0[1-9]|10)$/.test(cohortId || '') && Number.isSafeInteger(generation) && generation > 0 &&
    SHA.test(runtimeSha || ''), 'ALIGN_CLOSED_IDENTITY_INVALID');
  // T894: realigning a marked (operational) closed cohort only rebinds it to the verified runtime and the current active plans.
  // It accepts no dates and no relaxed mirror, because neither is bound by the owner's approval.
  // T954: a member who received a new plan and has not trained it is a state of its own, not a relaxed mirror: no mesocycle
  // for the new plan, the root log still belongs to the previous plan and that plan's archive preserves it exactly. It is
  // recognized without any input, so one member cannot keep a whole cohort from being realigned. The window stays closed
  // and the executor writes nothing for such a member. Lost, incomplete or foreign logs are still refused.
  if (operationalRealignment) {
    assert.ok(startsAt === undefined && expiresAt === undefined && allowUnstartedMesocycle === false && ID.test(deploymentId || ''),
      'ALIGN_OPERATIONAL_INPUT_FORBIDDEN');
  }
  return db.runTransaction(async tx => {
    const numRef = db.doc(ROOT + 'numericPilot_cohort_' + cohortId);
    const relRef = db.doc(ROOT + 'autonomousProgression_cohort_' + cohortId);
    const coachRef = db.doc('coaches/' + coachId);
    const oldOpRef = db.doc(PILOT + 'operations/' + operationId);
    const newOpRef = db.doc(PILOT + 'operations/' + newOperationId);
    const lockRef = db.doc(ROOT + 'numericPilotGlobalLock');
    const [numSnap, relSnap, coachSnap, oldOpSnap, newOpSnap, lockSnap, stopSnap, globalSnap] = await Promise.all([
      tx.get(numRef), tx.get(relRef), tx.get(coachRef), tx.get(oldOpRef), tx.get(newOpRef),
      tx.get(lockRef), tx.get(db.doc(ROOT + 'autoCohortRenewalControl')), tx.get(db.doc(ROOT + 'autonomousProgression')),
    ]);
    const [num, rel, coach, op, newOp, lock, stop, global] =
      [numSnap, relSnap, coachSnap, oldOpSnap, newOpSnap, lockSnap, stopSnap, globalSnap].map(data);
    if (newOp) {
      assert.ok(newOp.status === 'RESERVED' && newOp.operationalAlignment?.previousOperationId === operationId &&
        Boolean(newOp.operationalAlignment.operationalRealignment) === operationalRealignment &&
        newOp.cohortId === cohortId && newOp.coachUid === coachId &&
        newOp.runtimeSha === runtimeSha, 'ALIGN_CLOSED_OPERATION_CONFLICT');
      return {
        status: 'ALREADY_ALIGNED',
        operationId: newOperationId,
        previousOperationId: operationId,
        cohortId,
        generation: newOp.fenceGeneration,
      };
    }
    assert.ok(closedFleet(stop, global, lock, generation), 'ALIGN_CLOSED_FLEET_NOT_CLOSED');
    const coachFence = coach?.autoApplyCanary?.cohorts?.[cohortId];
    assert.ok(num?.schema === C.COHORT_SCHEMA_V2 && num.mode === 'NUMERIC_APPLY' &&
      (operationalRealignment
        ? num.operationalSource?.schema === SOURCE.schema && num.operationalSource.readerVersion === SOURCE.readerVersion
        : !Object.hasOwn(num, 'operationalSource')) && num.fenceGeneration === generation &&
      num.operationId === operationId && num.cohortId === cohortId && closedBinding(num, num) &&
      rel?.schema === 'vdsen-autonomous-release-v1' && closedBinding(rel, num) && closedBinding(coachFence, num),
    'ALIGN_CLOSED_COHORT_NOT_CLOSED');
    if (operationalRealignment) {
      const runtime = data(await tx.get(db.doc(ROOT + 'numericOperationalRuntime')));
      assert.ok(runtime?.schema === 'vdsen-operational-runtime-v1' && runtime.enabled === true &&
        runtime.readerVersion === SOURCE.readerVersion && runtime.runtimeSha === runtimeSha && runtime.deploymentId === deploymentId,
      'ALIGN_OPERATIONAL_RUNTIME_MISMATCH');
    }
    const inv = num.windowInventory;
    const ids = Object.keys(num.windows || {}).sort();
    const priorAlignmentMalformedRecovery =
      op?.operationalAlignment?.schema === 'vdsen-closed-cohort-alignment-v1' &&
      !Object.hasOwn(num, 'operationalSource');
    assert.ok(ids.length > 0 && ids.length <= C.COHORT_MAX_CLIENTS &&
      ids.every(uid => ID.test(uid) && (
        num.windows[uid]?.uid === uid ||
        (priorAlignmentMalformedRecovery && num.windows[uid] && typeof num.windows[uid] === 'object' &&
          !Array.isArray(num.windows[uid]) && num.windows[uid].enabled === false)
      )),
    'ALIGN_CLOSED_INVENTORY_INVALID');
    const inventoryCheck = evaluateIndependentWindowInventory({
      scope: { bindingVersion: 2, coachId, cohortId, operationId, fenceGeneration: generation },
      independentSource: { kind: 'FIRESTORE_TRANSACTION_MAP_KEYS', snapshotVersion: C.snapshotVersion(numSnap),
        acquiredUnderTransaction: true, derivedFromKnownMembersOnly: false },
      observedWindowIds: ids, releaseMembers: rel.clientIds, coachMembers: coachFence.clientIds, v2ScopeMembers: op?.scope?.clientIds,
    });
    assert.ok(inventoryCheck.status === 'EXACT_MATCH_UNATTESTED' && inv?.schema === 'vdsen-window-inventory-v1' &&
      inv.digest === inventoryCheck.proposal.digest && isDeepStrictEqual(inv.windowIds, ids) &&
      op?.bindingVersion === 2 && op.coachUid === coachId && op.cohortId === cohortId &&
      op.operationId === operationId && op.fenceGeneration === generation && op.status === 'RESERVED' &&
      op.coverageStatus === 'EXACT' && op.exactCoverageVerified === true &&
      (operationalRealignment || DIGEST.test(op.coverageCustodyDigest || '')),
    'ALIGN_CLOSED_INVENTORY_INVALID');

    const now = clock();
    assert.ok(Number.isFinite(now), 'ALIGN_CLOSED_CLOCK_INVALID');
    const firstPrior = num.windows[ids[0]];
    const effStartsAt = startsAt || num.startsAt || firstPrior?.startsAt;
    const effExpiresAt = expiresAt || num.expiresAt || firstPrior?.expiresAt;
    assert.ok(Number.isFinite(Date.parse(effStartsAt)) && Number.isFinite(Date.parse(effExpiresAt)) &&
      Date.parse(effStartsAt) < Date.parse(effExpiresAt), 'ALIGN_CLOSED_WINDOW_INVALID');

    const next = lock.version + 1;
    assert.ok(Number.isSafeInteger(next) && next > generation, 'ALIGN_CLOSED_GENERATION_INVALID');

    const memberSnaps = await Promise.all(ids.map(async uid => {
      const clientSnap = await tx.get(db.doc('clients/' + uid));
      const client = data(clientSnap);
      assert.ok(eligibility.isClientStatusValid(client) && client.coachId === coachId &&
        typeof client.activePlanId === 'string' && ID.test(client.activePlanId), 'ALIGN_CLOSED_PLAN_INVALID');
      const [planSnap, rootSnap, mesoSnap] = await Promise.all([
        tx.get(db.doc('plans/' + client.activePlanId)),
        tx.get(db.doc('logs/' + uid)),
        tx.get(db.doc('logs/' + uid + '/mesos/' + client.activePlanId)),
      ]);
      const plan = data(planSnap);
      assert.ok(eligibility.isPlanStatusValid(plan, client) && plan.coachId === coachId && plan.clientId === uid,
        'ALIGN_CLOSED_PLAN_INVALID');
      const root = data(rootSnap);
      const meso = data(mesoSnap);
      let priorArchive = null;
      const recognizeUnstarted = allowUnstartedMesocycle || operationalRealignment;
      if (recognizeUnstarted && (meso === null || isUntrainedMesocycleOfPlan(meso, root, client.activePlanId)) && root && typeof root === 'object' && !Array.isArray(root) &&
          ID.test(root.planId || '') && root.planId !== client.activePlanId) {
        priorArchive = data(await tx.get(db.doc('logs/' + uid + '/mesos/' + root.planId)));
      }
      const planPidsForMirror = extractPlanExecutionPids(plan);
      const logState = recognizeUnstarted
        ? classifyClosedAlignmentLogState({ activePlanId: client.activePlanId, root, meso, priorArchive, planPids: planPidsForMirror })
        : (isValidLogMirrorPair(client.activePlanId, root, meso, planPidsForMirror)
          ? { status: 'CONFIRMED_MIRROR', archivedPredecessorPlanId: null }
          : { status: 'INVALID', archivedPredecessorPlanId: null });
      assert.ok(logState.status !== 'INVALID', 'ALIGN_CLOSED_LOG_MIRROR_REQUIRED');
      const pids = extractUniquePlanPids(plan);
      assert.ok(pids.length > 0, 'ALIGN_CLOSED_PLAN_INVALID');
      const built = C.buildV2Window({
        uid, coachId, cohortId, operationId: newOperationId, planId: client.activePlanId, pids,
        // A closed realignment grants nothing and keeps the dates, so an expired or not yet started window is rebound as is:
        // validity in time is enforced where authority is exercised (activation and materialization).
        fenceGeneration: next, now: operationalRealignment ? Date.parse(effStartsAt) : now,
        startsAt: effStartsAt, expiresAt: effExpiresAt, runtimeSha, planSnapshot: planSnap,
      });
      assert.ok(built && built.uid === uid && built.operationId === newOperationId && built.fenceGeneration === next,
        'ALIGN_CLOSED_WINDOW_BUILD_FAILED');
      return {
        uid,
        planId: client.activePlanId,
        pids,
        logState: {
          status: logState.status,
          activePlanId: client.activePlanId,
          archivedPredecessorPlanId: logState.archivedPredecessorPlanId,
          confirmedMirror: logState.status === 'CONFIRMED_MIRROR',
        },
        window: { ...built, enabled: false },
      };
    }));

    const windows = Object.fromEntries(memberSnaps.map(m => [m.uid, m.window]));
    const allPids = [...new Set(memberSnaps.flatMap(m => m.pids))].sort();
    const memberLogStates = Object.fromEntries(memberSnaps.map(m => [m.uid, m.logState]));
    const unstartedMesocycleClients = memberSnaps
      .filter(m => m.logState.status === 'UNSTARTED_MESOCYCLE')
      .map(m => m.uid);
    const closedFence = {
      bindingVersion: 2, cohortId, operationId: newOperationId, fenceGeneration: next,
      enabled: false, startsAt: effStartsAt, expiresAt: effExpiresAt,
    };
    const nextInventory = proposeInventory({ ...closedFence, coachId }, ids);
    const custodyDigest = require('node:crypto').createHash('sha256').update(JSON.stringify({
      previousOperationId: operationId, newOperationId, cohortId, fenceGeneration: next,
      inventoryDigest: nextInventory.digest, planIds: Object.fromEntries(memberSnaps.map(m => [m.uid, m.planId])),
    })).digest('hex');
    const nowAlign = clock();
    const consumed = approvalContext ? await assertAndConsumeApprovalReceipt(tx, db, approvalContext, { now: nowAlign }) : null;
    const committedAt = new Date(nowAlign).toISOString();

    tx.set(numRef, {
      ...num, ...closedFence, runtimeSha, windows,
      windowInventory: { ...nextInventory, schema: 'vdsen-window-inventory-v1' },
    });
    tx.set(relRef, { ...rel, ...closedFence, clientIds: ids });
    tx.set(coachRef, {
      autoApplyCanary: {
        ...coach.autoApplyCanary,
        cohorts: {
          ...coach.autoApplyCanary.cohorts,
          [cohortId]: { ...coachFence, ...closedFence, clientIds: ids, prescriptionExerciseIds: allPids },
        },
      },
    }, { merge: true });
    tx.set(lockRef, { ...lock, version: next, updatedAt: committedAt });
    tx.create(newOpRef, {
      schema: 'vdsen-numeric-operations-ledger-v1',
      ...closedFence,
      coachUid: coachId,
      status: 'RESERVED',
      runtimeSha,
      scope: { enabled: false, cohort: true, cohortId, clientIds: ids, prescriptionExerciseIds: allPids },
      windows,
      coverageStatus: 'EXACT',
      exactCoverageVerified: true,
      coverageWindowsDigest: nextInventory.digest,
      coverageCustodyDigest: custodyDigest,
      operationalAlignment: {
        schema: 'vdsen-closed-cohort-alignment-v1',
        ...(operationalRealignment ? {
          operationalRealignment: true, deploymentId,
          previousRuntimeSha: firstPrior?.runtimeSha || null,
          previousPlanIds: Object.fromEntries(ids.map(uid => [uid, num.windows[uid].planId || null])),
        } : {}),
        previousOperationId: operationId,
        previousFenceGeneration: generation,
        approvedBy,
        memberLogStates,
        unstartedMesocycleClients,
        ...governanceFields(approvalContext, consumed),
        alignedAt: committedAt,
      },
    });
    return {
      status: 'ALIGNED_CLOSED',
      operationId: newOperationId,
      previousOperationId: operationId,
      cohortId,
      generation: next,
      inventoryDigest: nextInventory.digest,
      clientCount: ids.length,
      pidCount: allPids.length,
      unstartedMesocycleClients,
    };
  });
}

// T894: protected, reusable reduction of the authority window of an already migrated (marked) and closed operational
// cohort. It can only NARROW [startsAt, expiresAt]; it never extends, never enables a fence, never creates a grant and
// never touches plans, logbooks, membership or PIDs. Like alignment it writes a NEW RESERVED ledger operation under a
// NEW generation (lock.version + 1): the predecessor operation, its CONSUMED grants and receipts stay untouched as
// history and become inert because no fence binds to them any more. A later activation must still obtain its own
// single-use grant, which inherits these dates (it can never be wider than the windows it is built from).
const SHORTEN_SCHEMA = 'vdsen-shortened-window-v1';
const ENVELOPE_SCHEMA = 'vdsen-window-envelope-v1';
const WINDOW_STATE_SCHEMA = 'vdsen-cohort-window-state-v1';
// A TEMPORARY window is short and pins every activation/renewal to it; RESTORE gives the cohort back the remaining original envelope.
const WINDOW_KINDS = ['TEMPORARY', 'RESTORE'];
const WINDOW_MAX_SPAN_MS = 31 * 86400000;
const SHORTEN_MAX_SPAN_MS = 24 * 60 * 60 * 1000;
const SHORTEN_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

async function shortenClosedCohortWindowsTransaction({
  db, coachId, cohortId, operationId, newOperationId, generation, stopEpoch, runtimeSha, deploymentId,
  startsAt, expiresAt, windowKind, envelopeStartsAt, envelopeExpiresAt, inventoryDigest, windowsDigest, approvedBy, approvalContext,
  clock = Date.now, allowEmulator = false,
} = {}) {
  assertProtectedProductionDb(db, { allowEmulator });
  assert.ok(ID.test(coachId || '') && ID.test(approvedBy || '') && approvedBy !== coachId &&
    ID.test(operationId || '') && ID.test(newOperationId || '') && newOperationId !== operationId &&
    /^cohort-(0[1-9]|10)$/.test(cohortId || '') && Number.isSafeInteger(generation) && generation > 0 &&
    Number.isSafeInteger(stopEpoch) && stopEpoch >= 0 && SHA.test(runtimeSha || '') &&
    /^dpl_[A-Za-z0-9]+$/.test(deploymentId || '') && DIGEST.test(inventoryDigest || '') && DIGEST.test(windowsDigest || '') &&
    SHORTEN_ISO.test(startsAt || '') && SHORTEN_ISO.test(expiresAt || '') &&
    WINDOW_KINDS.includes(windowKind) && SHORTEN_ISO.test(envelopeStartsAt || '') && SHORTEN_ISO.test(envelopeExpiresAt || '') &&
    Date.parse(startsAt) < Date.parse(expiresAt) &&
    Date.parse(expiresAt) - Date.parse(startsAt) <= (windowKind === 'TEMPORARY' ? SHORTEN_MAX_SPAN_MS : WINDOW_MAX_SPAN_MS),
  'SHORTEN_IDENTITY_INVALID');
  assert.ok(allowEmulator === true || approvalContext, 'SHORTEN_GOVERNANCE_REQUIRED');
  const newStart = Date.parse(startsAt), newEnd = Date.parse(expiresAt);
  return db.runTransaction(async tx => {
    const numRef = db.doc(ROOT + 'numericPilot_cohort_' + cohortId);
    const relRef = db.doc(ROOT + 'autonomousProgression_cohort_' + cohortId);
    const coachRef = db.doc('coaches/' + coachId);
    const lockRef = db.doc(ROOT + 'numericPilotGlobalLock');
    const newOpRef = db.doc(PILOT + 'operations/' + newOperationId);
    const stateRef = db.doc(PILOT + 'cohortWindows/' + cohortId);
    const cohortRefs = COHORTS.flatMap(id => [
      db.doc(ROOT + 'numericPilot_cohort_' + id), db.doc(ROOT + 'autonomousProgression_cohort_' + id),
    ]);
    const snaps = await Promise.all([
      tx.get(numRef), tx.get(relRef), tx.get(coachRef), tx.get(db.doc(PILOT + 'operations/' + operationId)), tx.get(newOpRef),
      tx.get(lockRef), tx.get(db.doc(ROOT + 'autoCohortRenewalControl')), tx.get(db.doc(ROOT + 'autonomousProgression')),
      tx.get(db.doc(ROOT + 'numericOperationalRuntime')), tx.get(stateRef), ...cohortRefs.map(ref => tx.get(ref)),
    ]);
    const [num, rel, coach, op, newOp, lock, stop, global, runtime, state, ...cohortDocs] = snaps.map(data);
    const numSnapVersion = C.snapshotVersion(snaps[0]);
    if (newOp) {
      const prov = newOp.operationalWindowShortening;
      assert.ok(newOp.status === 'RESERVED' && newOp.cohortId === cohortId && newOp.coachUid === coachId &&
        prov?.schema === SHORTEN_SCHEMA && prov.previousOperationId === operationId && prov.previousFenceGeneration === generation &&
        prov.startsAt === startsAt && prov.expiresAt === expiresAt && prov.windowKind === windowKind && prov.stopEpoch === stopEpoch &&
        prov.runtimeSha === runtimeSha && prov.deploymentId === deploymentId && prov.inventoryDigest === inventoryDigest &&
        prov.windowsDigest === windowsDigest &&
        (!approvalContext || prov.authorizationNonce === approvalContext.authorizationNonce), 'SHORTEN_OPERATION_CONFLICT');
      return { status: 'ALREADY_SHORTENED', operationId: newOperationId, previousOperationId: operationId, cohortId,
        generation: newOp.fenceGeneration };
    }
    const now = clock();
    assert.ok(Number.isFinite(now) && newEnd > now, 'SHORTEN_EXPIRY_NOT_IN_FUTURE');
    assert.ok(stop?.schema === STOP_SCHEMA && stop.stopped === true && stop.enabled === false, 'SHORTEN_STOP_NOT_ACTIVE');
    assert.ok(stopEpochOf(stop) === stopEpoch, 'SHORTEN_STOP_EPOCH_MISMATCH');
    assert.ok(closedFleet(stop, global, lock, generation), 'SHORTEN_FLEET_NOT_CLOSED');
    assert.ok(runtime?.schema === 'vdsen-operational-runtime-v1' && runtime.enabled === true &&
      runtime.readerVersion === SOURCE.readerVersion && runtime.runtimeSha === runtimeSha && runtime.deploymentId === deploymentId,
    'SHORTEN_RUNTIME_MISMATCH');
    const coachFence = coach?.autoApplyCanary?.cohorts?.[cohortId];
    assert.ok(num?.schema === C.COHORT_SCHEMA_V2 && num.mode === 'NUMERIC_APPLY' &&
      num.operationalSource?.schema === SOURCE.schema && num.operationalSource.readerVersion === SOURCE.readerVersion &&
      num.fenceGeneration === generation && num.operationId === operationId && num.cohortId === cohortId &&
      closedBinding(num, num) && rel?.schema === 'vdsen-autonomous-release-v1' && closedBinding(rel, num) &&
      closedBinding(coachFence, num), 'SHORTEN_COHORT_NOT_CLOSED_OR_UNMARKED');
    // Every other control of the fleet must be closed: this action never coexists with an open cohort.
    assert.ok(coach?.autoApplyCanary?.enabled === false &&
      Object.values(coach.autoApplyCanary.cohorts || {}).every(scope => scope?.enabled === false) &&
      cohortDocs.every(doc => doc === null || doc.enabled === false), 'SHORTEN_ANOTHER_COHORT_OPEN');
    const ids = Object.keys(num.windows || {}).sort();
    assert.ok(ids.length > 0 && ids.length <= C.COHORT_MAX_CLIENTS &&
      ids.every(uid => ID.test(uid) && num.windows[uid]?.uid === uid &&
        num.windows[uid].operationId === operationId && num.windows[uid].fenceGeneration === generation &&
        num.windows[uid].runtimeSha === runtimeSha),
    'SHORTEN_WINDOW_IDENTITY_INVALID');
    assert.ok(num.runtimeSha === undefined || num.runtimeSha === runtimeSha, 'SHORTEN_RUNTIME_MISMATCH');
    const inv = num.windowInventory;
    const inventoryCheck = evaluateIndependentWindowInventory({
      scope: { bindingVersion: 2, coachId, cohortId, operationId, fenceGeneration: generation },
      independentSource: { kind: 'FIRESTORE_TRANSACTION_MAP_KEYS', snapshotVersion: numSnapVersion,
        acquiredUnderTransaction: true, derivedFromKnownMembersOnly: false },
      observedWindowIds: ids, releaseMembers: rel.clientIds, coachMembers: coachFence.clientIds, v2ScopeMembers: op?.scope?.clientIds,
    });
    assert.ok(inventoryCheck.status === 'EXACT_MATCH_UNATTESTED' && inv?.schema === 'vdsen-window-inventory-v1' &&
      inv.coachId === coachId && inv.cohortId === cohortId && inv.operationId === operationId &&
      inv.fenceGeneration === generation && inv.digest === inventoryCheck.proposal.digest && isDeepStrictEqual(inv.windowIds, ids) &&
      op?.bindingVersion === 2 && op.coachUid === coachId && op.cohortId === cohortId && op.operationId === operationId &&
      op.fenceGeneration === generation && op.status === 'RESERVED' && op.coverageStatus === 'EXACT' &&
      op.exactCoverageVerified === true, 'SHORTEN_INVENTORY_INVALID');
    assert.ok(inv.digest === inventoryDigest && computeServedCohortDigestV2(Object.values(num.windows)) === windowsDigest,
      'SHORTEN_STATE_DIGEST_MISMATCH');
    // Original authorization envelope. It is captured only from a legitimate, non-temporary authority (never from an already
    // reduced window), frozen in a create-once document, and bound by the owner's approval (declared envelope must match).
    const holders = [num, rel, coachFence, ...Object.values(num.windows)];
    assert.ok(holders.every(h => SHORTEN_ISO.test(h?.startsAt || '') && SHORTEN_ISO.test(h?.expiresAt || '')), 'SHORTEN_WINDOW_IDENTITY_INVALID');
    const curStart = holders.map(h => h.startsAt).sort()[holders.length - 1], curEnd = holders.map(h => h.expiresAt).sort()[0];
    const inside = bounds => holders.every(h => Date.parse(bounds.startsAt) <= Date.parse(h.startsAt) && Date.parse(h.expiresAt) <= Date.parse(bounds.expiresAt));
    assert.ok(state === null || (state.schema === WINDOW_STATE_SCHEMA && state.cohortId === cohortId && state.coachId === coachId &&
      ['TEMPORARY', 'RESTORED'].includes(state.mode) && ID.test(state.envelopeId || '')), 'SHORTEN_ENVELOPE_INVALID');
    const stored = state === null ? null : data(await tx.get(db.doc(PILOT + 'windowEnvelopes/' + state.envelopeId)));
    assert.ok(state === null || (stored?.schema === ENVELOPE_SCHEMA && stored.cohortId === cohortId && stored.coachId === coachId &&
      stored.sourceOperationId === state.envelopeId), 'SHORTEN_ENVELOPE_INVALID');
    if (state?.mode === 'TEMPORARY') assert.ok(inside(state) && inside(stored), 'SHORTEN_ENVELOPE_INVALID');
    // After a RESTORE, a legitimate later renewal may have moved the authority: a new envelope is captured, the old one stays.
    const capture = stored === null || !inside(stored);
    if (capture) assert.ok(op.operationalWindowShortening === undefined, 'SHORTEN_ENVELOPE_SOURCE_UNVERIFIED');
    const envelope = capture ? { startsAt: curStart, expiresAt: curEnd } : { startsAt: stored.startsAt, expiresAt: stored.expiresAt };
    const envelopeId = capture ? operationId : state.envelopeId;
    assert.ok(envelope.startsAt === envelopeStartsAt && envelope.expiresAt === envelopeExpiresAt, 'SHORTEN_ENVELOPE_MISMATCH');
    assert.ok(Date.parse(envelope.expiresAt) > now, 'SHORTEN_ENVELOPE_EXPIRED');
    assert.ok(Date.parse(envelope.startsAt) <= newStart && newEnd <= Date.parse(envelope.expiresAt), 'SHORTEN_EXTENSION_FORBIDDEN');
    assert.ok(windowKind !== 'RESTORE' || expiresAt === envelope.expiresAt, 'SHORTEN_RESTORE_INVALID');
    assert.ok(newStart !== Date.parse(curStart) || newEnd !== Date.parse(curEnd), 'SHORTEN_NOT_REDUCING');

    const next = lock.version + 1;
    assert.ok(Number.isSafeInteger(next) && next > generation, 'SHORTEN_GENERATION_INVALID');
    const membership = await Promise.all(ids.map(async uid => {
      const window = num.windows[uid];
      assert.ok(typeof window.planId === 'string' && ID.test(window.planId), 'SHORTEN_PLAN_CHANGED');
      const [client, plan] = (await Promise.all([tx.get(db.doc('clients/' + uid)), tx.get(db.doc('plans/' + window.planId))])).map(data);
      assert.ok(eligibility.isClientStatusValid(client) && eligibility.isPlanStatusValid(plan, client) &&
        client.coachId === coachId && client.activePlanId === window.planId && plan.coachId === coachId && plan.clientId === uid &&
        C.computeTrainingPrescriptionHash(plan) === window.planContentHash && C.livePlanPidsMatch(window, plan), 'SHORTEN_PLAN_CHANGED');
      return [uid, window.planId];
    }));
    const windows = Object.fromEntries(ids.map(uid => [uid, {
      ...num.windows[uid], operationId: newOperationId, fenceGeneration: next, startsAt, expiresAt, enabled: false,
    }]));
    assert.ok(ids.every(uid => C.windowValid(windows[uid], newStart)), 'SHORTEN_WINDOW_INVALID');
    const closedFence = { bindingVersion: 2, cohortId, operationId: newOperationId, fenceGeneration: next, enabled: false, startsAt, expiresAt };
    const nextInventory = proposeInventory({ ...closedFence, coachId }, ids);
    const custodyDigest = require('node:crypto').createHash('sha256').update(JSON.stringify({
      previousOperationId: operationId, newOperationId, cohortId, fenceGeneration: next,
      inventoryDigest: nextInventory.digest, planIds: Object.fromEntries(membership),
    })).digest('hex');
    const beforeWrite = clock();
    assert.ok(Number.isFinite(beforeWrite) && newEnd > beforeWrite, 'SHORTEN_EXPIRY_NOT_IN_FUTURE');
    const consumed = approvalContext ? await assertAndConsumeApprovalReceipt(tx, db, approvalContext, { now: beforeWrite }) : null;
    const committedAt = new Date(beforeWrite).toISOString();

    tx.set(numRef, { ...num, ...closedFence, windows, windowInventory: { ...nextInventory, schema: 'vdsen-window-inventory-v1' } });
    tx.set(relRef, { ...rel, ...closedFence });
    tx.set(coachRef, {
      autoApplyCanary: {
        ...coach.autoApplyCanary,
        cohorts: { ...coach.autoApplyCanary.cohorts, [cohortId]: { ...coachFence, ...closedFence } },
      },
    }, { merge: true });
    tx.set(lockRef, { ...lock, version: next, updatedAt: committedAt });
    if (capture) {
      tx.create(db.doc(PILOT + 'windowEnvelopes/' + envelopeId), { schema: ENVELOPE_SCHEMA, cohortId, coachId, startsAt: envelope.startsAt,
        expiresAt: envelope.expiresAt, sourceOperationId: envelopeId, createdByOperationId: newOperationId, createdAt: committedAt });
    }
    tx.set(stateRef, { schema: WINDOW_STATE_SCHEMA, cohortId, coachId, mode: windowKind === 'RESTORE' ? 'RESTORED' : 'TEMPORARY', envelopeId,
      windowOperationId: newOperationId, stopEpoch, startsAt, expiresAt, updatedAt: committedAt });
    tx.create(newOpRef, {
      schema: 'vdsen-numeric-operations-ledger-v1',
      ...closedFence,
      coachUid: coachId,
      status: 'RESERVED',
      runtimeSha,
      previousFenceGeneration: generation,
      scope: { ...op.scope, enabled: false },
      windows,
      coverageStatus: 'EXACT',
      exactCoverageVerified: true,
      coverageWindowsDigest: nextInventory.digest,
      coverageCustodyDigest: custodyDigest,
      operationalWindowShortening: {
        schema: SHORTEN_SCHEMA,
        previousOperationId: operationId,
        previousFenceGeneration: generation,
        authorizationId: newOperationId,
        previousStartsAt: curStart,
        previousExpiresAt: curEnd,
        envelope, envelopeId, windowKind,
        startsAt, expiresAt, stopEpoch, runtimeSha, deploymentId, inventoryDigest, windowsDigest, approvedBy,
        ...governanceFields(approvalContext, consumed),
        shortenedAt: committedAt,
      },
    });
    return { status: 'SHORTENED_CLOSED', operationId: newOperationId, previousOperationId: operationId, cohortId,
      generation: next, inventoryDigest: nextInventory.digest, clientCount: ids.length, startsAt, expiresAt };
  });
}

async function executeProtectedClosedCohortMigration({ allowEmulator = false, ...args } = {}) {
  assertProtectedProductionDb(args.db, { allowEmulator });
  return migrateClosedCohortCore(args.db, args);
}

async function executeProtectedClosedCohortRollback({ allowEmulator = false, ...args } = {}) {
  assertProtectedProductionDb(args.db, { allowEmulator });
  return rollbackClosedCohortCore(args.db, args);
}

async function executeProtectedIncompatibleReaderCheck({ db, candidateReaderVersion, allowEmulator = false } = {}) {
  assertProtectedProductionDb(db, { allowEmulator });
  return verifyClosedBeforeIncompatibleSoftwareCore(db, candidateReaderVersion);
}

module.exports = {
  isValidLogMirrorPair,
  extractPlanExecutionPids,
  archivePreservesRoot,
  classifyClosedAlignmentLogState,
  isUntrainedMesocycleOfPlan,
  createClosedCohortMigrationRehearsal,
  createClosedCohortRollbackRehearsal,
  verifyClosedBeforeIncompatibleSoftwareRehearsal,
  executeProtectedOperationalControlProvision,
  executeProtectedOperationalStopRelease,
  engageOperationalStop,
  supersedePendingStopRelease,
  reconcileClosedCohortCustodyTransaction,
  alignClosedCohortWindowsTransaction,
  shortenClosedCohortWindowsTransaction,
  executeProtectedClosedCohortMigration,
  executeProtectedClosedCohortRollback,
  executeProtectedIncompatibleReaderCheck,
};
