'use strict';

// Protected V2 renewal protocol helpers. Authoritative caller must supply
// independent runtime attestation and deployment provenance.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const C = require('../../api/_numericPilotContract.js');
const eligibility = require('../../api/_clientEligibility.js');
const { exerciseTypeOf } = require('../../api/vdsen-plan-normalizer.js');
const { computeServedCohortDigestV2, parseAndEvaluatePilotScope } = require('../../api/_planActivationSync.js');
const { proposeInventory, evaluateIndependentWindowInventory, validateCustodyReceipt } = require('./window-inventory-proposal.cjs');
const { isRenewalLockHeld, isUnresolvedHistoricalDispatch, expiredDispatchNeedsReconciliation,
  claimedRenewalAttemptPath, assertClaimedRenewalDispatch, DIRECT_V2, writeClaimedDirectV2Dispatch,
  protectedV2Run, verifyCompletedDirectV2Run } = require('./renewal-dispatch.cjs');
const SAFE = /^[A-Za-z0-9_-]{1,80}$/;
const DEPLOYMENT = /^dpl_[A-Za-z0-9]+$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const data = s => s && s.exists === true ? s.data() : null;
const versionOf = C.snapshotVersion;

function computeWindowInventoryDigest(scope, windowIds) {
  return proposeInventory({
    bindingVersion: 2,
    coachId: scope.coachId,
    cohortId: scope.cohortId,
    operationId: scope.operationId,
    fenceGeneration: scope.fenceGeneration,
  }, Array.isArray(windowIds) ? windowIds : []).digest;
}

function retainedV2CoverageMembers(op, numDoc, observedIds) {
  const ids = Array.isArray(op.scope?.clientIds) ? op.scope.clientIds : [];
  // An activation may add its own client to the already authorized inventory.
  const retained = op.activation && numDoc?.bindingVersion === 2
    ? ids.filter(uid => uid !== op.activation.clientId || observedIds.includes(uid)) : ids;
  return [...retained, ...(Array.isArray(op.prunedMissingClientIds) ? op.prunedMissingClientIds : [])];
}

function validateAuthoritativeCoverageEvidence(coverageEvidence, op, numDoc, relDoc, coachDoc, opts = {}) {
  const isProdContext = process.env.GCP_PROJECT_ID === 'vdsen-ecosistema' || Boolean(process.env.GOOGLE_ACCESS_TOKEN);
  const allowSimulated = Boolean(opts && opts.allowSimulated === true && !isProdContext);
  assert.ok(coverageEvidence && typeof coverageEvidence === 'object' && !Array.isArray(coverageEvidence), 'V2_COVERAGE_EVIDENCE_UNVERIFIED');
  assert.equal(coverageEvidence.schema, 'vdsen-exact-coverage-evidence-v1', 'V2_COVERAGE_EVIDENCE_UNVERIFIED');
  assert.equal(coverageEvidence.writerParityVerified, true, 'V2_COVERAGE_WRITER_PARITY_UNVERIFIED');
  const src = coverageEvidence.independentSource;
  assert.ok(src && src.acquiredUnderTransaction === true && src.derivedFromKnownMembersOnly === false &&
    typeof src.snapshotVersion === 'string' && src.snapshotVersion.length > 0, 'V2_COVERAGE_INDEPENDENT_SOURCE_REQUIRED');

  const mapIds = Object.keys((numDoc && numDoc.windows && typeof numDoc.windows === 'object') ? numDoc.windows : {}).sort();
  const relIds = (relDoc && Array.isArray(relDoc.clientIds)) ? relDoc.clientIds.slice().sort() : [];
  const cc = coachDoc && coachDoc.autoApplyCanary && coachDoc.autoApplyCanary.cohorts && coachDoc.autoApplyCanary.cohorts[op.cohortId];
  const coachIds = (cc && Array.isArray(cc.clientIds)) ? cc.clientIds.slice().sort() : [];
  const opIds = (op.scope && Array.isArray(op.scope.clientIds)) ? op.scope.clientIds.slice().sort() : [];

  const isAtomicV1ToV2 = Boolean(
    op.transitionFromV1 === true &&
    coverageEvidence.transitionMode === 'V1_TO_V2_ATOMIC' &&
    numDoc && (!numDoc.bindingVersion || numDoc.bindingVersion !== 2) && !numDoc.windowInventory
  );

  if (isAtomicV1ToV2) {
    const prunedIds = Array.isArray(op.prunedMissingClientIds) ? op.prunedMissingClientIds.slice().sort() : [];
    const expectedV1Ids = [...opIds, ...prunedIds].sort();
    assert.equal(new Set(expectedV1Ids).size, opIds.length + prunedIds.length, 'V2_COVERAGE_PRUNED_OVERLAP');
    assert.ok(
      mapIds.length > 0 && isDeepStrictEqual(mapIds, relIds) &&
      isDeepStrictEqual(mapIds, coachIds) && isDeepStrictEqual(mapIds, expectedV1Ids),
      'V2_COVERAGE_MEMBERSHIP_MISMATCH'
    );
    const expectedDigest = computeWindowInventoryDigest({
      coachId: op.coachUid,
      cohortId: op.cohortId,
      operationId: op.operationId,
      fenceGeneration: op.fenceGeneration,
    }, mapIds);
    assert.equal(op.coverageWindowsDigest, expectedDigest, 'V2_WINDOW_INVENTORY_DIGEST_INVALID');
    assert.equal(op.coverageVerifiedFromVersion, src.snapshotVersion, 'V2_COVERAGE_VERSION_MISMATCH');
    validateCustodyReceipt(coverageEvidence.custodyReceipt, {
      coachId: op.coachUid,
      cohortId: op.cohortId,
      operationId: op.operationId,
      expectedDocVersion: src.snapshotVersion,
      windowsDigest: expectedDigest,
      allowSimulated,
    });
    return;
  }

  assert.ok(numDoc && numDoc.windowInventory && numDoc.windowInventory.schema === 'vdsen-window-inventory-v1' &&
    numDoc.windowInventory.bindingVersion === 2 && numDoc.windowInventory.coachId === op.coachUid &&
    numDoc.windowInventory.cohortId === op.cohortId && Array.isArray(numDoc.windowInventory.windowIds),
  'V2_WINDOW_INVENTORY_MISSING');

  const invIds = numDoc.windowInventory.windowIds.slice().sort();

  const retainedIds = retainedV2CoverageMembers(op, numDoc, mapIds).sort();
  assert.ok(isDeepStrictEqual(invIds, mapIds) && isDeepStrictEqual(invIds, relIds) &&
    isDeepStrictEqual(invIds, coachIds) && isDeepStrictEqual(invIds, retainedIds),
  'V2_COVERAGE_MEMBERSHIP_MISMATCH');
  const expectedDigest = computeWindowInventoryDigest({
    coachId: numDoc.windowInventory.coachId,
    cohortId: numDoc.windowInventory.cohortId,
    operationId: numDoc.windowInventory.operationId,
    fenceGeneration: numDoc.windowInventory.fenceGeneration,
  }, invIds);
  assert.equal(numDoc.windowInventory.digest, expectedDigest, 'V2_WINDOW_INVENTORY_DIGEST_INVALID');
  const opDigest = computeWindowInventoryDigest({
    coachId: op.coachUid,
    cohortId: op.cohortId,
    operationId: op.operationId,
    fenceGeneration: Number.isSafeInteger(op.fenceGeneration) ? op.fenceGeneration : numDoc.windowInventory.fenceGeneration,
  }, invIds);
  if (op.activation) {
    assert.equal(op.coverageWindowsDigest, opDigest, 'V2_WINDOW_INVENTORY_DIGEST_INVALID');
    assert.equal(op.coverageVerifiedFromVersion, src.snapshotVersion, 'V2_COVERAGE_VERSION_MISMATCH');
    assert.equal(op.coverageCustodyDigest, coverageEvidence.custodyReceipt?.ciphertextSha256, 'V2_COVERAGE_CUSTODY_MISMATCH');
  }
  validateCustodyReceipt(coverageEvidence.custodyReceipt, {
    coachId: op.coachUid,
    cohortId: op.cohortId,
    operationId: op.operationId,
    expectedDocVersion: src.snapshotVersion,
    windowsDigest: opDigest,
    allowSimulated,
  });
}

function extractAuthoritativeStrengthPids(plan) {
  if (!plan || !Array.isArray(plan.days) || plan.days.length === 0) return null;
  const pids = new Set();
  for (const day of plan.days) {
    if (!day || !Array.isArray(day.exercises)) return null;
    for (const ex of day.exercises) {
      if (!ex || typeof ex !== 'object') return null;
      if (exerciseTypeOf(ex) === 'cardio') continue;
      if (typeof ex.prescriptionExerciseId !== 'string' || !ex.prescriptionExerciseId) return null;
      pids.add(ex.prescriptionExerciseId);
    }
  }
  return [...pids].sort();
}

async function assertV2PilotAuthorization(db, tx, op, now) {
  const activation = op.activation;
  if (activation?.renewalMode !== 'PILOT_RESTRICTED') return;
  const uid = activation.clientId;
  const requestId = activation.requestOperationId || op.operationId;
  const window = op.windows[uid];
  const consumedAuth = data(await tx.get(db.doc('releaseControl/numericPilot/pilotAuthorizations/' + requestId)));
  const check = parseAndEvaluatePilotScope(activation.pilotScope, { requireScope: true, nowMs: now,
    clientId: uid, planId: window.planId, cohortId: op.cohortId, requestedOperationId: requestId, consumedAuth });
  assert.ok(check.allowed && Date.parse(check.scope.startsAt) <= Date.parse(window.startsAt) &&
    Date.parse(window.expiresAt) <= Date.parse(check.scope.expiresAt), 'AUTHORIZATION_BINDING_MISMATCH');
}

const V2_RETRYABLE_DISPATCH_FAILURES = new Set([
  'ACTIVE_PLAN_MISMATCH', 'PLAN_EVIDENCE_MISMATCH',
  'GITHUB_APP_TOKEN_FAILED', 'GITHUB_APP_TOKEN_MISSING', 'GITHUB_DISPATCH_FAILED',
]);

function v2ActivationRetryId(previousId) {
  return 'v2-activation-retry-' + createHash('sha256').update(previousId).digest('hex').slice(0, 40);
}

function canRetryV2Activation(op) {
  return op?.bindingVersion === 2 && op.status === 'FAILED' && Boolean(op.activation) &&
    op.dispatchRetryable === true && V2_RETRYABLE_DISPATCH_FAILURES.has(op.errorCode);
}

function v2ActivationDispatch(op) {
  if (!op?.activation) return null;
  const { clientId, planRevision, renewalMode, pilotScope } = op.activation;
  const w = op.windows?.[clientId];
  assert.ok(op.bindingVersion === 2 && op.scope?.clientIds?.includes(clientId) && w?.uid === clientId &&
    w.coachId === op.coachUid && w.cohortId === op.cohortId && w.operationId === op.operationId &&
    w.runtimeSha === op.runtimeSha && w.fenceGeneration === op.fenceGeneration, 'V2_REQUEST_IDENTITY_CONFLICT');
  return { operationId: op.operationId, cohortId: op.cohortId, coachUid: op.coachUid, clientId, planId: w.planId,
    planRevision, planContentHash: w.planContentHash, pidsHash: w.pidsHash, pidCount: w.pidCount,
    runtimeSha: op.runtimeSha, startsAt: w.startsAt, expiresAt: w.expiresAt, renewalMode, pilotScope,
    fenceGeneration: op.fenceGeneration };
}

async function assertV2DispatchClaim(db, tx, op, lock, claim, now, allowExpired = false) {
  const attempt = data(await tx.get(db.doc(claimedRenewalAttemptPath(op?.operationId, claim?.attemptId))));
  assertClaimedRenewalDispatch(op, lock, attempt, claim, now, { allowExpired });
}

// GitHub dispatch is external to Firestore. Recheck the committed identity at the sender and the protected consumer.
async function verifyV2ActivationDispatch(db, receipt, clock = Date.now, expectedCoverageVersion, dispatchClaim) {
  return db.runTransaction(async tx => {
    const [op, lock, stop] = (await Promise.all([
      tx.get(db.doc('releaseControl/numericPilot/operations/' + receipt.operationId)),
      tx.get(db.doc('releaseControl/numericPilotGlobalLock')),
      tx.get(db.doc('releaseControl/autoCohortRenewalControl')),
    ])).map(data);
    if (dispatchClaim) await assertV2DispatchClaim(db, tx, op, lock, dispatchClaim, clock());
    assert.ok(!stop || (stop.stopped !== true && stop.enabled !== false), 'V2_STOP_ACTIVE');
    await validateActivationDispatch(db, tx, op, lock, receipt, clock, expectedCoverageVersion);
  });
}

async function validateActivationDispatch(db, tx, op, lock, receipt, clock, expectedCoverageVersion) {
  const now = clock();
  const [clientSnap, planSnap] = await Promise.all([
    tx.get(db.doc('clients/' + receipt.clientId)), tx.get(db.doc('plans/' + receipt.planId)),
  ]);
  assert.ok(isDeepStrictEqual(v2ActivationDispatch(op), receipt) && ['REQUESTED', 'VALIDATING'].includes(op.status) &&
    lock?.status === 'REQUESTED' && lock.activeOperationId === receipt.operationId && lock.version === receipt.fenceGeneration &&
    lock.coachUid === receipt.coachUid && lock.cohortId === receipt.cohortId && Date.parse(lock.leaseExpiresAt) > now,
  'V2_REQUEST_IDENTITY_CONFLICT');
  const client = data(clientSnap), plan = data(planSnap);
  assert.ok(client?.activePlanId === receipt.planId, 'ACTIVE_PLAN_MISMATCH');
  assert.ok(client.coachId === receipt.coachUid && eligibility.isClientStatusValid(client) &&
    plan?.coachId === receipt.coachUid && plan.clientId === receipt.clientId && eligibility.isPlanStatusValid(plan, client),
  'AUTHORIZATION_BINDING_MISMATCH');
  assert.ok(versionOf(planSnap) === receipt.planRevision && C.computeTrainingPrescriptionHash(plan) === receipt.planContentHash,
    'PLAN_EVIDENCE_MISMATCH');
  assert.ok(Object.values(op.windows).every(w => C.windowValid(w, now)), 'V2_TIME_EXPIRED');
  await assertV2PilotAuthorization(db, tx, op, now);
  if (expectedCoverageVersion) {
    const numSnap = await tx.get(db.doc('releaseControl/numericPilot_cohort_' + receipt.cohortId));
    assert.ok(op.coverageStatus === 'EXACT' && op.exactCoverageVerified === true &&
      op.coverageVerifiedFromVersion === expectedCoverageVersion && versionOf(numSnap) === expectedCoverageVersion,
    'V2_COVERAGE_VERSION_MISMATCH');
  }
}

async function failV2ActivationDispatch(db, receipt, errorCode, failedAt, dispatchClaim, enteredWorker = false) {
  if (!receipt || !dispatchClaim) return false;
  const opRef = db.doc('releaseControl/numericPilot/operations/' + receipt.operationId);
  const lockRef = db.doc('releaseControl/numericPilotGlobalLock');
  return db.runTransaction(async tx => {
    const [op, lock] = (await Promise.all([tx.get(opRef), tx.get(lockRef)])).map(data);
    if (!['REQUESTED', 'VALIDATING'].includes(op?.status) || Boolean(op.executionStartedAt) !== enteredWorker ||
        op.dispatchPending || !isDeepStrictEqual(v2ActivationDispatch(op), receipt) ||
        lock?.status !== 'REQUESTED' || lock.activeOperationId !== receipt.operationId || lock.version !== receipt.fenceGeneration ||
        lock.coachUid !== receipt.coachUid || lock.cohortId !== receipt.cohortId) return false;
    await assertV2DispatchClaim(db, tx, op, lock, dispatchClaim, Date.parse(failedAt), true);
    const dispatchRetryable = V2_RETRYABLE_DISPATCH_FAILURES.has(errorCode) &&
      Object.values(op.windows).every(w => C.windowValid(w, Date.parse(failedAt)));
    const history = Array.isArray(op.history) ? op.history.slice(-20) : [];
    tx.set(opRef, { ...op, status: 'FAILED', errorCode, dispatchRetryable, failedAt, updatedAt: failedAt,
      history: history.concat([{ state: 'FAILED', at: failedAt, errorCode }]) });
    tx.set(lockRef, { ...lock, activeOperationId: null, status: 'IDLE', updatedAt: failedAt, leaseExpiresAt: null,
      version: lock.version + 1 });
    return dispatchRetryable;
  });
}

function emptyV2Logbook(planId, updatedAt) {
  return { planId, currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {}, updatedAt };
}

async function createV2Request(db, input) {
  const {
    coachId, cohortId, operationId: requestOperationId, generation, members, runtimeSha, startsAt, expiresAt,
    acquireLock = false, allowQueue = false, leaseMs = 15 * 60000, previousFenceGeneration,
    prunedMissingClientIds = [], expectedActivation = null, prepareDispatch = false, directExecution, virginLogbooks = {},
  } = input || {};
  const clock = typeof input.clock === 'function' ? input.clock : Date.now;
  assert.ok(SAFE.test(coachId || '') && /^cohort-\d{2}$/.test(cohortId || '') && SAFE.test(requestOperationId || '') &&
    /^[a-f0-9]{40}$/.test(runtimeSha || ''), 'V2_REQUEST_SCOPE_INVALID');
  if (!acquireLock && !allowQueue) {
    assert.ok(Number.isSafeInteger(generation) && generation > 0, 'V2_REQUEST_SCOPE_INVALID');
  } else if (generation !== undefined) {
    assert.ok(Number.isSafeInteger(generation) && generation > 0, 'V2_REQUEST_SCOPE_INVALID');
  }
  if (previousFenceGeneration !== undefined) {
    assert.ok(Number.isSafeInteger(previousFenceGeneration) && previousFenceGeneration >= 1, 'V2_PREVIOUS_GENERATION_INVALID');
  }
  assert.ok(Array.isArray(members) && members.length >= 1 && members.length <= C.COHORT_MAX_CLIENTS, 'V2_REQUEST_MEMBERS_INVALID');
  const ids = members.map(m => m && m.uid);
  assert.ok(ids.every(id => SAFE.test(id || '')) && new Set(ids).size === ids.length, 'V2_REQUEST_MEMBERS_INVALID');
  assert.ok(Array.isArray(prunedMissingClientIds) && prunedMissingClientIds.every(id => SAFE.test(id || '') && !ids.includes(id)) &&
    new Set(prunedMissingClientIds).size === prunedMissingClientIds.length, 'V2_REQUEST_PRUNED_INVALID');
  if (expectedActivation) {
    assert.ok(ids.includes(expectedActivation.clientId) && SAFE.test(expectedActivation.planId || '') &&
      ['GENERAL_AUTHORIZED', 'PILOT_RESTRICTED'].includes(expectedActivation.renewalMode), 'V2_REQUEST_SCOPE_INVALID');
  }
  const sortedPrunedIds = prunedMissingClientIds.slice().sort();
  const ref = path => db.doc(path);
  return db.runTransaction(async tx => {
    const now = clock();
    let operationId = requestOperationId, opRef = ref('releaseControl/numericPilot/operations/' + operationId);
    const lockRef = ref('releaseControl/numericPilotGlobalLock');
    const numRef = ref('releaseControl/numericPilot_cohort_' + cohortId);
    assert.ok(Number.isFinite(now), 'V2_CLOCK_INVALID');
    const [lockSnap, stopSnap, existingSnap, numSnap] = await Promise.all([
      tx.get(lockRef), tx.get(ref('releaseControl/autoCohortRenewalControl')), tx.get(opRef), tx.get(numRef),
    ]);
    const lock = data(lockSnap), stop = data(stopSnap), curNum = data(numSnap);
    assert.ok(!stop || (stop.stopped !== true && stop.enabled !== false), 'V2_STOP_ACTIVE');

    let existing = data(existingSnap), previousAttemptId = null;
    // Each failed record is immutable. A deterministic successor lets concurrent retries converge.
    while (expectedActivation && canRetryV2Activation(existing)) {
      const prior = v2ActivationDispatch(existing);
      assert.ok(prior.operationId === operationId && prior.coachUid === coachId && prior.cohortId === cohortId &&
        prior.runtimeSha === runtimeSha && prior.clientId === expectedActivation.clientId &&
        prior.planId === expectedActivation.planId && prior.pidsHash === expectedActivation.pidsHash &&
        prior.renewalMode === expectedActivation.renewalMode &&
        (existing.activation.requestOperationId || existing.operationId) === requestOperationId &&
        existing.activation.previousAttemptId === (previousAttemptId || undefined), 'V2_REQUEST_IDENTITY_CONFLICT');
      previousAttemptId = operationId;
      operationId = v2ActivationRetryId(operationId);
      opRef = ref('releaseControl/numericPilot/operations/' + operationId);
      existing = data(await tx.get(opRef));
    }

    if (expectedActivation && existing?.dispatchPending) {
      const prior = v2ActivationDispatch(existing);
      assert.ok(prior?.operationId === operationId && prior.coachUid === coachId && prior.cohortId === cohortId &&
        prior.clientId === expectedActivation.clientId && prior.planId === expectedActivation.planId &&
        prior.pidsHash === expectedActivation.pidsHash, 'V2_REQUEST_IDENTITY_CONFLICT');
      return { status: 'ALREADY_EXISTS', operationId, fenceGeneration: existing.fenceGeneration,
        activationDispatch: prior };
    }
    assert.ok(!(await expiredDispatchNeedsReconciliation(db, tx, lock, now)) &&
      !(isUnresolvedHistoricalDispatch(lock) && lock.activeOperationId === operationId && !existing),
    'DISPATCH_RECONCILIATION_REQUIRED');
    assert.ok(!lock?.dispatchPending || lock.activeOperationId !== operationId, 'DISPATCH_RECONCILIATION_REQUIRED');
    const lockActive = isRenewalLockHeld(lock, now);
    const lockOwnedBySelf = Boolean(lock && lock.activeOperationId === operationId && Date.parse(lock.leaseExpiresAt) > now &&
      (generation === undefined || lock.version === generation));
    const lockTerminalHold = Boolean(lock && ['PROMOTING', 'ROLLBACK_REQUIRED'].includes(lock.status));
    if (previousAttemptId && !existing) {
      // Do not strand the retry in the queue or change the successor's lock.
      assert.ok(!lock?.pendingQueue?.length, 'V2_REQUEST_LOCK_NOT_OWNED');
      assert.ok(!lockActive && !lockTerminalHold, 'CONCURRENT_RENEWAL_IN_PROGRESS');
    }

    let mode = 'REQUESTED';
    let effectiveGeneration = generation;
    let shouldWriteLock = false;
    let lockUpdate = null;

    if (lockOwnedBySelf) {
      effectiveGeneration = lock.version;
    } else if (allowQueue && (lockActive || lockTerminalHold) && lock.activeOperationId !== operationId) {
      mode = 'QUEUED';
      effectiveGeneration = Number.isSafeInteger(generation) && generation > 0
        ? generation
        : ((Number(lock && lock.version) || 0) + 1);
      const queue = Array.isArray(lock.pendingQueue) ? lock.pendingQueue.slice() : [];
      if (!queue.some(q => q && q.operationId === operationId)) {
        queue.push({ operationId, cohortId, coachUid: coachId, bindingVersion: 2, requestedAt: new Date(now).toISOString() });
      }
      shouldWriteLock = true;
      lockUpdate = { ...lock, pendingQueue: queue, updatedAt: new Date(now).toISOString() };
    } else if (acquireLock && !lockActive && !lockTerminalHold) {
      effectiveGeneration = (Number(lock && lock.version) || 0) + 1;
      const nextQueue = (Array.isArray(lock && lock.pendingQueue) ? lock.pendingQueue : [])
        .filter(q => q && q.operationId !== operationId);
      shouldWriteLock = true;
      lockUpdate = {
        schema: 'vdsen-numeric-global-lock-v1',
        activeOperationId: operationId,
        cohortId,
        coachUid: coachId,
        bindingVersion: 2,
        status: 'REQUESTED',
        acquiredAt: new Date(now).toISOString(),
        updatedAt: new Date(now).toISOString(),
        leaseExpiresAt: new Date(now + leaseMs).toISOString(),
        pendingQueue: nextQueue,
        version: effectiveGeneration,
      };
    } else {
      assert.ok(false, 'V2_REQUEST_LOCK_NOT_OWNED');
    }

    if (previousFenceGeneration !== undefined) {
      assert.ok(effectiveGeneration > previousFenceGeneration, 'V2_PREVIOUS_GENERATION_INVALID');
      if (curNum && curNum.bindingVersion === 2 && Number.isSafeInteger(curNum.fenceGeneration)) {
        assert.equal(previousFenceGeneration, curNum.fenceGeneration, 'V2_PREVIOUS_GENERATION_MISMATCH');
      }
    }

    const windows = {};
    const emptyLogbooks = [];
    // An identical retry reuses the committed start, including the route's default clock-derived start.
    const committedStart = expectedActivation?.startsAtFromClock && existing?.activation
      ? existing.windows?.[expectedActivation.clientId]?.startsAt : null;
    const requestStartsAt = committedStart || startsAt;
    for (const member of members) {
      const clientSnap = await tx.get(ref('clients/' + member.uid)), client = data(clientSnap);
      assert.ok(client && client.coachId === coachId && SAFE.test(client.activePlanId || '') && eligibility.isClientStatusValid(client), 'V2_REQUEST_CLIENT_INVALID');
      const isActivation = expectedActivation?.clientId === member.uid;
      if (isActivation) assert.ok(client.activePlanId === expectedActivation.planId, 'ACTIVE_PLAN_MISMATCH');
      const planSnap = await tx.get(ref('plans/' + client.activePlanId)), plan = data(planSnap);
      const rootRef = ref('logs/' + member.uid), mesoRef = ref('logs/' + member.uid + '/mesos/' + client.activePlanId);
      const [rootSnap, mesoSnap] = await Promise.all([tx.get(rootRef), tx.get(mesoRef)]);
      let root = data(rootSnap), meso = data(mesoSnap);
      if (directExecution && Object.hasOwn(virginLogbooks, member.uid)) {
        assert.equal(client.activePlanId, virginLogbooks[member.uid], 'LOGBOOK_INIT_CONCURRENT_PLAN_CHANGE');
        if (!root && !meso) {
          root = meso = emptyV2Logbook(client.activePlanId, now);
          emptyLogbooks.push({ rootRef, mesoRef, log: root, uid: member.uid });
        }
      }
      assert.ok(eligibility.isPlanStatusValid(plan, client), 'V2_REQUEST_PLAN_INVALID');
      // Derive PIDs from the authoritative live plan; if caller supplied PIDs, require exact match.
      const authoritativePids = extractAuthoritativeStrengthPids(plan);
      assert.ok(authoritativePids && authoritativePids.length > 0, 'V2_REQUEST_PIDS_INVALID');
      if (member.pids !== undefined) {
        assert.ok(Array.isArray(member.pids) && C.computePidsHash(member.pids) === C.computePidsHash(authoritativePids) &&
          member.pids.length === authoritativePids.length, 'V2_REQUEST_PIDS_MISMATCH');
      }
      const window = C.buildV2Window({ planSnapshot: planSnap, coachId, uid: member.uid, planId: client.activePlanId,
        cohortId, pids: authoritativePids, fenceGeneration: effectiveGeneration, operationId, runtimeSha, startsAt: requestStartsAt, expiresAt, now });
      assert.ok(window, 'V2_REQUEST_WINDOW_INVALID');
      const planVersion = versionOf(planSnap);
      if (isActivation) {
        assert.ok(window.planContentHash === expectedActivation.planContentHash && window.pidsHash === expectedActivation.pidsHash &&
          (!expectedActivation.planRevision || planVersion === expectedActivation.planRevision), 'PLAN_EVIDENCE_MISMATCH');
      }
      windows[member.uid] = { window, client, plan, planVersion, root, meso };
    }
    for (const missingUid of sortedPrunedIds) {
      const mSnap = await tx.get(ref('clients/' + missingUid));
      assert.equal(Boolean(mSnap && mSnap.exists), false, 'V2_PRUNED_CLIENT_STILL_EXISTS');
    }
    const compactWindows = Object.fromEntries(ids.map(id => [id, windows[id].window]));
    const op = {
      schema: 'vdsen-numeric-operations-ledger-v1',
      bindingVersion: 2,
      status: mode,
      operationId,
      coachUid: coachId,
      cohortId,
      runtimeSha,
      fenceGeneration: effectiveGeneration,
      ...(previousFenceGeneration !== undefined ? { previousFenceGeneration } : {}),
      coverageStatus: 'PARTIAL',
      exactCoverageVerified: false,
      scope: { enabled: false, clientIds: ids },
      ...(sortedPrunedIds.length > 0 ? { prunedMissingClientIds: sortedPrunedIds } : {}),
      windows: compactWindows,
      ...(mode === 'QUEUED' ? { queuedBehindOperationId: lock.activeOperationId } : {}),
    };
    if (expectedActivation) {
      const { clientId, renewalMode, pilotScope } = expectedActivation;
      op.activation = { clientId, planRevision: windows[clientId].planVersion, renewalMode, pilotScope };
      if (previousAttemptId) Object.assign(op.activation, { requestOperationId, previousAttemptId });
      await assertV2PilotAuthorization(db, tx, op, now);
    }
    const prospectiveRelease = { enabled: true, bindingVersion: 2, cohortId, operationId, fenceGeneration: effectiveGeneration, expiresAt, clientIds: ids };
    for (const id of ids) {
      const e = windows[id];
      const result = C.validateFencedBindingV2({ now, window: e.window, fence: { ...e.window, enabled: true },
        release: prospectiveRelease, operation: op, expectedOperationStatus: mode, client: e.client, plan: e.plan,
        planVersion: e.planVersion, root: e.root, meso: e.meso });
      assert.ok(result.ok, 'V2_REQUEST_BINDING_INVALID:' + (result.reason || 'UNKNOWN'));
    }
    const beforeWrite = clock();
    assert.ok(Number.isFinite(beforeWrite) &&
      (mode === 'QUEUED' || Date.parse((lockUpdate || lock).leaseExpiresAt) > beforeWrite) &&
      ids.every(id => C.windowValid(compactWindows[id], beforeWrite)), 'V2_TIME_EXPIRED');
    if (existing) {
      const same = existing.bindingVersion === 2 && existing.operationId === operationId && existing.coachUid === coachId &&
        existing.cohortId === cohortId && existing.runtimeSha === runtimeSha && existing.fenceGeneration === effectiveGeneration &&
        existing.scope && isDeepStrictEqual(existing.scope.clientIds, ids) &&
        isDeepStrictEqual((existing.prunedMissingClientIds || []).slice().sort(), sortedPrunedIds) &&
        isDeepStrictEqual(existing.windows, compactWindows);
      assert.ok(same && (!expectedActivation || (!existing.activation && !previousAttemptId) ||
        isDeepStrictEqual(existing.activation, op.activation)), 'V2_REQUEST_IDENTITY_CONFLICT');
      return { status: 'ALREADY_EXISTS', operationId, fenceGeneration: existing.fenceGeneration };
    }
    let dispatchAttemptId;
    if (prepareDispatch && expectedActivation && mode === 'REQUESTED') {
      assert.ok(shouldWriteLock && lockUpdate, 'DISPATCH_RESERVATION_UNAVAILABLE');
      const { writePreparedRenewalDispatch } = require('./renewal-dispatch.cjs');
      const attempt = writePreparedRenewalDispatch(db, tx, op, lockUpdate, beforeWrite);
      dispatchAttemptId = attempt.id;
      Object.assign(op, attempt.fields);
      Object.assign(lockUpdate, attempt.fields);
    }
    let dispatchClaim;
    if (directExecution) {
      assert.ok(!prepareDispatch && !expectedActivation && shouldWriteLock && lockUpdate && mode === 'REQUESTED',
        'DISPATCH_RESERVATION_UNAVAILABLE');
      if (emptyLogbooks.length) {
        const rel = data(await tx.get(ref('releaseControl/autonomousProgression_cohort_' + cohortId)));
        assert.ok(curNum?.enabled === false && rel?.enabled === false && (!curNum.bindingVersion || curNum.bindingVersion === 1),
          'V2_TRANSITION_REQUIRES_CLOSED_FENCES');
      }
      dispatchClaim = writeClaimedDirectV2Dispatch(db, tx, op, lockUpdate, directExecution, beforeWrite);
      for (const { rootRef, mesoRef, log } of emptyLogbooks) {
        tx.create(rootRef, log);
        tx.create(mesoRef, log);
      }
    }
    if (shouldWriteLock && lockUpdate) tx.set(lockRef, lockUpdate);
    tx.create(opRef, op);
    return { status: mode, operationId, fenceGeneration: effectiveGeneration, coverageStatus: 'PARTIAL',
      ...(dispatchAttemptId ? { dispatchAttemptId } : {}),
      ...(dispatchClaim ? { dispatchClaim, initializedLogbookUids: emptyLogbooks.map(e => e.uid) } : {}),
      ...(expectedActivation ? { activationDispatch: v2ActivationDispatch(op) } : {}) };
  });
}

async function promoteQueuedV2Request(db, input) {
  const { coachId, operationId, leaseMs = 15 * 60000 } = input || {};
  const clock = typeof input.clock === 'function' ? input.clock : Date.now;
  assert.ok(SAFE.test(coachId || '') && SAFE.test(operationId || ''), 'V2_PROMOTE_SCOPE_INVALID');
  const ref = path => db.doc(path);
  return db.runTransaction(async tx => {
    const now = clock();
    assert.ok(Number.isFinite(now), 'V2_CLOCK_INVALID');
    const opRef = ref('releaseControl/numericPilot/operations/' + operationId);
    const lockRef = ref('releaseControl/numericPilotGlobalLock');
    const [opSnap, lockSnap, stopSnap] = await Promise.all([
      tx.get(opRef), tx.get(lockRef), tx.get(ref('releaseControl/autoCohortRenewalControl')),
    ]);
    const op = data(opSnap), lock = data(lockSnap), stop = data(stopSnap);
    assert.ok(op && op.bindingVersion === 2 && op.status === 'QUEUED' && op.coachUid === coachId &&
      op.scope && Array.isArray(op.scope.clientIds) && op.scope.clientIds.length > 0, 'V2_PROMOTE_OP_INVALID');
    assert.ok(!stop || (stop.stopped !== true && stop.enabled !== false), 'V2_STOP_ACTIVE');
    const lockBusy = isRenewalLockHeld(lock, now) || await expiredDispatchNeedsReconciliation(db, tx, lock, now);
    assert.ok(!lockBusy, 'V2_PROMOTE_LOCK_BUSY');

    const curNum = data(await tx.get(ref('releaseControl/numericPilot_cohort_' + op.cohortId)));
    if (curNum && curNum.bindingVersion === 2 && curNum.windows && typeof curNum.windows === 'object') {
      const armedIds = Object.keys(curNum.windows);
      assert.ok(armedIds.every(uid => op.scope.clientIds.includes(uid)), 'V2_PROMOTE_MEMBERSHIP_DRIFT');
    }

    await assertV2PilotAuthorization(db, tx, op, now);
    const nextGeneration = (Number(lock && lock.version) || 0) + 1;
    const ids = op.scope.clientIds.slice();
    const windows = {};
    for (const uid of ids) {
      const prevWin = op.windows && op.windows[uid];
      assert.ok(prevWin && SAFE.test(prevWin.planId || ''), 'V2_PROMOTE_WINDOW_INVALID');
      const clientSnap = await tx.get(ref('clients/' + uid)), client = data(clientSnap);
      assert.ok(client && client.coachId === coachId && client.activePlanId === prevWin.planId && eligibility.isClientStatusValid(client), 'V2_PROMOTE_CLIENT_DRIFT');
      const planSnap = await tx.get(ref('plans/' + client.activePlanId)), plan = data(planSnap);
      const [rootSnap, mesoSnap] = await Promise.all([tx.get(ref('logs/' + uid)), tx.get(ref('logs/' + uid + '/mesos/' + client.activePlanId))]);
      assert.ok(eligibility.isPlanStatusValid(plan, client), 'V2_PROMOTE_PLAN_INVALID');
      const pids = extractAuthoritativeStrengthPids(plan);
      assert.ok(pids && pids.length > 0, 'V2_PROMOTE_PIDS_INVALID');
      const rebuilt = C.buildV2Window({
        planSnapshot: planSnap, coachId, uid, planId: client.activePlanId, cohortId: op.cohortId,
        pids, fenceGeneration: nextGeneration, operationId, runtimeSha: op.runtimeSha,
        startsAt: prevWin.startsAt, expiresAt: prevWin.expiresAt, now,
      });
      assert.ok(rebuilt && rebuilt.planContentHash === prevWin.planContentHash && rebuilt.pidsHash === prevWin.pidsHash &&
        (op.activation?.clientId !== uid || versionOf(planSnap) === op.activation.planRevision), 'V2_PROMOTE_PRESCRIPTION_DRIFT');
      windows[uid] = { window: rebuilt, client, plan, planVersion: versionOf(planSnap), root: data(rootSnap), meso: data(mesoSnap) };
    }
    const compactWindows = Object.fromEntries(ids.map(id => [id, windows[id].window]));
    const updatedOp = {
      ...op,
      status: 'REQUESTED',
      fenceGeneration: nextGeneration,
      queuedBehindOperationId: null,
      windows: compactWindows,
      updatedAt: new Date(now).toISOString(),
    };
    const prospectiveRelease = { enabled: true, bindingVersion: 2, cohortId: op.cohortId, operationId, fenceGeneration: nextGeneration, expiresAt: windows[ids[0]].window.expiresAt, clientIds: ids };
    for (const id of ids) {
      const e = windows[id];
      const res = C.validateFencedBindingV2({
        now, window: e.window, fence: { ...e.window, enabled: true }, release: prospectiveRelease,
        operation: updatedOp, expectedOperationStatus: 'REQUESTED', client: e.client, plan: e.plan,
        planVersion: e.planVersion, root: e.root, meso: e.meso,
      });
      assert.ok(res.ok, 'V2_PROMOTE_BINDING_INVALID:' + (res.reason || 'UNKNOWN'));
    }
    const beforeWrite = clock();
    assert.ok(Number.isFinite(beforeWrite) && ids.every(id => C.windowValid(compactWindows[id], beforeWrite)), 'V2_TIME_EXPIRED');
    const nextQueue = (Array.isArray(lock && lock.pendingQueue) ? lock.pendingQueue : []).filter(q => q && q.operationId !== operationId);
    tx.set(lockRef, {
      schema: 'vdsen-numeric-global-lock-v1',
      activeOperationId: operationId,
      cohortId: op.cohortId,
      coachUid: coachId,
      bindingVersion: 2,
      status: 'REQUESTED',
      acquiredAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
      leaseExpiresAt: new Date(now + leaseMs).toISOString(),
      pendingQueue: nextQueue,
      version: nextGeneration,
    });
    tx.set(opRef, updatedOp);
    return { status: 'REQUESTED', operationId, fenceGeneration: nextGeneration,
      ...(updatedOp.activation ? { activationDispatch: v2ActivationDispatch(updatedOp) } : {}) };
  });
}

async function verifyAndUpgradeV2CoverageTransaction(db, input) {
  const { coachId, cohortId, operationId, expectedDocVersion, custodyReceipt, activation, generation, dispatchClaim,
    clock = Date.now, allowSimulated = false } = input || {};
  const isProdContext = process.env.GCP_PROJECT_ID === 'vdsen-ecosistema' || Boolean(process.env.GOOGLE_ACCESS_TOKEN);
  const allowSim = Boolean(allowSimulated === true && !isProdContext);
  assert.ok(SAFE.test(coachId || '') && /^cohort-\d{2}$/.test(cohortId || '') && SAFE.test(operationId || ''), 'V2_COVERAGE_SCOPE_INVALID');
  assert.ok(typeof expectedDocVersion === 'string' && /^\d+:\d{9}$/.test(expectedDocVersion), 'INVENTORY_VERSION_REQUIRED');
  validateCustodyReceipt(custodyReceipt, { coachId, cohortId, operationId, expectedDocVersion, allowSimulated: allowSim });
  const ref = path => db.doc(path);
  return db.runTransaction(async tx => {
    const now = clock();
    assert.ok(Number.isFinite(now), 'V2_CLOCK_INVALID');
    const opRef = ref('releaseControl/numericPilot/operations/' + operationId);
    const numRef = ref('releaseControl/numericPilot_cohort_' + cohortId);
    const relRef = ref('releaseControl/autonomousProgression_cohort_' + cohortId);
    const coachRef = ref('coaches/' + coachId);
    const lockRef = ref('releaseControl/numericPilotGlobalLock');
    const stopRef = ref('releaseControl/autoCohortRenewalControl');
    const [opSnap, numSnap, relSnap, coachSnap, lockSnap, stopSnap] = await Promise.all([
      tx.get(opRef), tx.get(numRef), tx.get(relRef), tx.get(coachRef), tx.get(lockRef), tx.get(stopRef),
    ]);
    const op = data(opSnap), numDoc = data(numSnap), relDoc = data(relSnap), coachDoc = data(coachSnap), lock = data(lockSnap), stop = data(stopSnap);
    assert.ok(op && op.bindingVersion === 2 && op.status === 'REQUESTED' && op.operationId === operationId &&
      op.coachUid === coachId && op.cohortId === cohortId && (generation === undefined || op.fenceGeneration === generation),
    'V2_COVERAGE_OP_INVALID');
    assert.ok(!stop || (stop.stopped !== true && stop.enabled !== false), 'V2_STOP_ACTIVE');
    assert.ok(lock && lock.activeOperationId === operationId && lock.version === op.fenceGeneration && Date.parse(lock.leaseExpiresAt) > now, 'V2_COVERAGE_LOCK_INVALID');
    if (op.dispatchSource === DIRECT_V2) await assertV2DispatchClaim(db, tx, op, lock, dispatchClaim, now);
    assert.ok(numDoc && relDoc && coachDoc, 'INVENTORY_CONTROL_DOCS_MISSING');
    assert.equal(versionOf(numSnap), expectedDocVersion, 'INVENTORY_VERSION_CONFLICT');

    const observedWindowIds = Object.keys((numDoc.windows && typeof numDoc.windows === 'object' && !Array.isArray(numDoc.windows)) ? numDoc.windows : {});
    const releaseMembers = Array.isArray(relDoc.clientIds) ? relDoc.clientIds : [];
    const coachCohort = coachDoc.autoApplyCanary && coachDoc.autoApplyCanary.cohorts && coachDoc.autoApplyCanary.cohorts[cohortId];
    const coachMembers = (coachCohort && Array.isArray(coachCohort.clientIds)) ? coachCohort.clientIds : [];
    const v2ScopeMembers = (op.scope && Array.isArray(op.scope.clientIds)) ? op.scope.clientIds : [];
    const prunedIds = Array.isArray(op.prunedMissingClientIds) ? op.prunedMissingClientIds.slice().sort() : [];
    for (const missingUid of prunedIds) {
      assert.equal(v2ScopeMembers.includes(missingUid), false, 'V2_COVERAGE_PRUNED_OVERLAP');
      const mSnap = await tx.get(ref('clients/' + missingUid));
      assert.equal(Boolean(mSnap && mSnap.exists), false, 'V2_PRUNED_CLIENT_STILL_EXISTS');
    }

    const evaluation = evaluateIndependentWindowInventory({
      scope: { bindingVersion: 2, coachId, cohortId, operationId, fenceGeneration: op.fenceGeneration },
      independentSource: {
        kind: 'FIRESTORE_TRANSACTION_MAP_KEYS',
        snapshotVersion: expectedDocVersion,
        acquiredUnderTransaction: true,
        derivedFromKnownMembersOnly: false,
      },
      observedWindowIds,
      releaseMembers,
      coachMembers,
      v2ScopeMembers: retainedV2CoverageMembers(op, numDoc, observedWindowIds),
    });
    assert.equal(evaluation.status, 'EXACT_MATCH_UNATTESTED', 'V2_COVERAGE_MEMBERSHIP_MISMATCH');

    validateCustodyReceipt(custodyReceipt, {
      coachId,
      cohortId,
      operationId,
      expectedDocVersion,
      windowsDigest: evaluation.proposal.digest,
      allowSimulated: allowSim,
    });

    const isV1Source = !(numDoc.bindingVersion === 2 && Number.isSafeInteger(numDoc.fenceGeneration) && numDoc.fenceGeneration >= 1);
    if (!isV1Source) {
      assert.ok(numDoc.windowInventory && numDoc.windowInventory.schema === 'vdsen-window-inventory-v1', 'V2_WINDOW_INVENTORY_MISSING');
      const existingDigest = computeWindowInventoryDigest({
        coachId: numDoc.windowInventory.coachId,
        cohortId: numDoc.windowInventory.cohortId,
        operationId: numDoc.windowInventory.operationId,
        fenceGeneration: numDoc.windowInventory.fenceGeneration,
      }, numDoc.windowInventory.windowIds);
      assert.equal(numDoc.windowInventory.digest, existingDigest, 'V2_WINDOW_INVENTORY_DIGEST_INVALID');
    }

    if (op.activation || activation) {
      assert.ok(activation && isDeepStrictEqual(v2ActivationDispatch(op), activation) && !op.dispatchPending && lock.status === 'REQUESTED' &&
        lock.coachUid === coachId && lock.cohortId === cohortId, 'V2_REQUEST_IDENTITY_CONFLICT');
      await assertV2DispatchClaim(db, tx, op, lock, dispatchClaim, now);
      assert.ok(relDoc.enabled === false && numDoc.enabled === false && coachCohort?.enabled === false &&
        relDoc.cohortId === cohortId && numDoc.cohortId === cohortId && observedWindowIds.length > 0, 'V2_FENCES_NOT_CLOSED');
      await assertV2PilotAuthorization(db, tx, op, now);
      if (!isV1Source) {
        const inv = numDoc.windowInventory;
        const previousId = numDoc.operationId;
        assert.ok(SAFE.test(previousId || '') && previousId !== operationId && inv.coachId === coachId &&
          inv.bindingVersion === 2 && inv.cohortId === cohortId && inv.operationId === previousId &&
          inv.fenceGeneration === numDoc.fenceGeneration && op.previousFenceGeneration === numDoc.fenceGeneration &&
          isDeepStrictEqual(inv.windowIds.slice().sort(), observedWindowIds.slice().sort()) &&
          [relDoc, coachCohort].every(f => f.bindingVersion === 2 && f.cohortId === cohortId &&
            f.operationId === previousId && f.fenceGeneration === numDoc.fenceGeneration && f.expiresAt === numDoc.expiresAt),
        'V2_COVERAGE_RETAINED_IDENTITY_MISMATCH');
        const previousOp = data(await tx.get(ref('releaseControl/numericPilot/operations/' + previousId)));
        assert.ok(previousOp?.bindingVersion === 2 && previousOp.operationId === previousId && previousOp.coachUid === coachId &&
          previousOp.cohortId === cohortId && previousOp.fenceGeneration === numDoc.fenceGeneration &&
          isDeepStrictEqual(Object.keys(previousOp.windows || {}).sort(), observedWindowIds.slice().sort()) &&
          observedWindowIds.every(uid => {
            const retained = numDoc.windows[uid], historical = previousOp.windows[uid];
            return retained?.uid === uid && retained.coachId === coachId && retained.cohortId === cohortId &&
              retained.operationId === previousId && retained.fenceGeneration === numDoc.fenceGeneration &&
              retained.expiresAt === numDoc.expiresAt && C.windowFieldsMatch(retained, historical) &&
              Array.isArray(retained.pids) && retained.pids.length === retained.pidCount &&
              C.computePidsHash(retained.pids) === retained.pidsHash;
          }), 'V2_COVERAGE_RETAINED_IDENTITY_MISMATCH');
        const pids = [...new Set(observedWindowIds.flatMap(uid => numDoc.windows[uid].pids))].sort();
        assert.ok(Array.isArray(coachCohort.prescriptionExerciseIds) &&
          isDeepStrictEqual(coachCohort.prescriptionExerciseIds.slice().sort(), pids), 'V2_COVERAGE_RETAINED_IDENTITY_MISMATCH');
      }
      const ids = op.scope.clientIds;
      assert.ok(isDeepStrictEqual(Object.keys(op.windows).sort(), ids.slice().sort()), 'V2_COVERAGE_MEMBERSHIP_MISMATCH');
      const release = { enabled: true, bindingVersion: 2, cohortId, operationId, fenceGeneration: op.fenceGeneration,
        clientIds: ids, expiresAt: activation.expiresAt };
      for (const uid of ids) {
        const window = op.windows[uid];
        assert.ok(window?.uid === uid && window.runtimeSha === activation.runtimeSha &&
          window.startsAt === activation.startsAt && window.expiresAt === activation.expiresAt, 'V2_REQUEST_IDENTITY_CONFLICT');
        const [client, plan, root, meso] = await Promise.all([
          tx.get(ref('clients/' + uid)), tx.get(ref('plans/' + window.planId)),
          tx.get(ref('logs/' + uid)), tx.get(ref('logs/' + uid + '/mesos/' + window.planId)),
        ]);
        assert.ok(eligibility.isClientStatusValid(data(client)) && eligibility.isPlanStatusValid(data(plan), data(client)) &&
          (uid !== activation.clientId || versionOf(plan) === activation.planRevision), 'PLAN_EVIDENCE_MISMATCH');
        const result = C.validateFencedBindingV2({ now, window, fence: { ...window, enabled: true }, release,
          operation: op, expectedOperationStatus: 'REQUESTED', client: data(client), plan: data(plan),
          planVersion: versionOf(plan), root: data(root), meso: data(meso) });
        assert.ok(result.ok, 'V2_REQUEST_BINDING_INVALID:' + (result.reason || 'UNKNOWN'));
      }
      const beforeWrite = clock();
      assert.ok(Date.parse(lock.leaseExpiresAt) > beforeWrite && Object.values(op.windows).every(w => C.windowValid(w, beforeWrite)),
        'V2_TIME_EXPIRED');
    }

    // Never write windowInventory onto a V1 cohort before atomic V2 rearm; doing so would trigger
    // LEGACY_WRITER_BLOCKED_ON_INVENTORIED_COHORT if V2 is aborted before promotion.
    tx.set(opRef, {
      ...op,
      coverageStatus: 'EXACT',
      exactCoverageVerified: true,
      coverageVerifiedFromVersion: expectedDocVersion,
      coverageWindowsDigest: evaluation.proposal.digest,
      coverageCustodyDigest: custodyReceipt.ciphertextSha256,
      transitionFromV1: isV1Source,
      updatedAt: new Date(now).toISOString(),
    });
    return {
      status: 'EXACT_VERIFIED',
      operationId,
      cohortId,
      fenceGeneration: op.fenceGeneration,
      transitionFromV1: isV1Source,
      windowsDigest: evaluation.proposal.digest,
      expectedDocVersion,
    };
  });
}

async function rearmV2Transaction(db, input) {
  const { coachId, cohortId, operationId, generation, windows, dispatchClaim } = input || {};
  const clock = typeof input.clock === 'function' ? input.clock : Date.now;
  assert.ok(SAFE.test(coachId || '') && /^cohort-\d{2}$/.test(cohortId || '') && SAFE.test(operationId || ''), 'V2_SCOPE_INVALID');
  assert.ok(Number.isSafeInteger(generation) && generation > 0, 'V2_GENERATION_INVALID');
  assert.ok(Array.isArray(windows) && windows.length >= 1 && windows.length <= C.COHORT_MAX_CLIENTS, 'V2_MEMBERS_INVALID');
  const ids = windows.map(w => w && w.uid);
  assert.ok(ids.every(id => SAFE.test(id || '')) && new Set(ids).size === ids.length, 'V2_MEMBERS_INVALID');
  const ref = path => db.doc(path);
  return db.runTransaction(async tx => {
    const now = clock();
    assert.ok(Number.isFinite(now), 'V2_CLOCK_INVALID');
    const relRef = ref('releaseControl/autonomousProgression_cohort_' + cohortId);
    const numRef = ref('releaseControl/numericPilot_cohort_' + cohortId);
    const coachRef = ref('coaches/' + coachId);
    const opRef = ref('releaseControl/numericPilot/operations/' + operationId);
    const [opSnap, lockSnap, stopSnap, relSnap, numSnap, coachSnap] = await Promise.all([
      tx.get(opRef),
      tx.get(ref('releaseControl/numericPilotGlobalLock')),
      tx.get(ref('releaseControl/autoCohortRenewalControl')),
      tx.get(relRef), tx.get(numRef), tx.get(coachRef),
    ]);
    const op = data(opSnap), lock = data(lockSnap), stop = data(stopSnap), oldRel = data(relSnap), oldNum = data(numSnap), coach = data(coachSnap);
    assert.ok(op && op.bindingVersion === 2 && op.status === 'REARMING' && op.operationId === operationId && op.coachUid === coachId &&
      op.cohortId === cohortId && op.fenceGeneration === generation, 'V2_OPERATION_INVALID');
    assert.ok(op.windows && typeof op.windows === 'object' && !Array.isArray(op.windows) &&
      Object.keys(op.windows).length === ids.length && ids.every(id => Object.prototype.hasOwnProperty.call(op.windows, id)),
    'V2_OPERATION_MEMBERS_MISMATCH');
    // The producer must persist this searchable, bounded membership before
    // rearm. It is not proof of fleet completeness or reverse membership.
    assert.ok(op.scope && Array.isArray(op.scope.clientIds) && op.scope.clientIds.length === ids.length &&
      new Set(op.scope.clientIds).size === ids.length && ids.every(id => op.scope.clientIds.includes(id)),
    'V2_OPERATION_DISCOVERY_SCOPE_MISMATCH');
    assert.ok(op.appliedRecordKeys === undefined || (Array.isArray(op.appliedRecordKeys) && op.appliedRecordKeys.length === 0), 'V2_OPERATION_ALREADY_APPLIED');
    assert.ok(lock && lock.activeOperationId === operationId && lock.version === generation && Date.parse(lock.leaseExpiresAt) > now, 'V2_LOCK_INVALID');
    await assertV2DispatchClaim(db, tx, op, lock, dispatchClaim, now);
    assertOwnedV2Promotion(op, lock, op.promotion);
    assert.ok(lock.status === 'PROMOTING' && op.promotion.state === 'PROMOTED' &&
      op.promotion.attemptId === dispatchClaim.attemptId, 'V2_PROMOTION_NOT_ATTESTED');
    assert.ok(!stop || (stop.stopped !== true && stop.enabled !== false), 'V2_STOP_ACTIVE');
    assert.ok(oldRel && oldRel.enabled === false && oldRel.cohortId === cohortId &&
      oldNum && oldNum.enabled === false && oldNum.cohortId === cohortId && coach, 'V2_FENCES_NOT_CLOSED');
    await assertV2PilotAuthorization(db, tx, op, now);
    if (op.activation) {
      assert.ok(op.exactCoverageVerified === true && op.coverageStatus === 'EXACT' &&
        versionOf(numSnap) === op.coverageVerifiedFromVersion, 'V2_COVERAGE_VERSION_MISMATCH');
    }
    let verifiedV2Transition = false;
    let verifiedV1ToV2Transition = false;
    const prunedIds = Array.isArray(op.prunedMissingClientIds) ? op.prunedMissingClientIds.slice().sort() : [];
    const prunedSet = new Set(prunedIds);
    for (const missingUid of prunedIds) {
      assert.equal(ids.includes(missingUid), false, 'V2_REARM_PRUNED_OVERLAP');
      const mSnap = await tx.get(ref('clients/' + missingUid));
      assert.equal(Boolean(mSnap && mSnap.exists), false, 'V2_PRUNED_CLIENT_STILL_EXISTS');
    }
    if (oldNum.windows !== undefined) {
      assert.ok(oldNum.windows && typeof oldNum.windows === 'object' && !Array.isArray(oldNum.windows), 'V2_EXISTING_WINDOWS_REQUIRE_TRANSITION');
      const oldWindowKeys = Object.keys(oldNum.windows);
      if (oldWindowKeys.length > 0) {
        const hasV2TransitionProof = Boolean(
          oldNum.bindingVersion === 2 &&
          Number.isSafeInteger(oldNum.fenceGeneration) && oldNum.fenceGeneration >= 1 &&
          generation > oldNum.fenceGeneration &&
          op.previousFenceGeneration === oldNum.fenceGeneration &&
          oldNum.windowInventory && oldNum.windowInventory.schema === 'vdsen-window-inventory-v1' &&
          computeWindowInventoryDigest(oldNum.windowInventory, oldWindowKeys) === oldNum.windowInventory.digest &&
          oldWindowKeys.every(uid => ids.includes(uid))
        );
        const hasAtomicV1ToV2Proof = Boolean(
          op.transitionFromV1 === true &&
          op.coverageStatus === 'EXACT' &&
          op.exactCoverageVerified === true &&
          (!oldNum.bindingVersion || oldNum.bindingVersion !== 2) &&
          !oldNum.windowInventory &&
          oldNum.enabled === false &&
          oldRel.enabled === false &&
          versionOf(numSnap) === op.coverageVerifiedFromVersion &&
          computeWindowInventoryDigest({ coachId, cohortId, operationId, fenceGeneration: generation }, oldWindowKeys) === op.coverageWindowsDigest &&
          oldWindowKeys.every(uid => ids.includes(uid) || prunedSet.has(uid))
        );
        assert.ok(hasV2TransitionProof || hasAtomicV1ToV2Proof, 'V2_EXISTING_WINDOWS_REQUIRE_TRANSITION');
        verifiedV2Transition = hasV2TransitionProof;
        verifiedV1ToV2Transition = hasAtomicV1ToV2Proof;
      }
    }
    if (oldRel.clientIds !== undefined) {
      if (verifiedV2Transition || verifiedV1ToV2Transition) {
        assert.ok(Array.isArray(oldRel.clientIds) && new Set(oldRel.clientIds).size === oldRel.clientIds.length &&
          oldRel.clientIds.every(id => ids.includes(id) || prunedSet.has(id)) && ids.length <= C.COHORT_MAX_CLIENTS,
        'V2_EXISTING_RELEASE_MEMBERS_MISMATCH');
      } else {
        assert.ok(Array.isArray(oldRel.clientIds) && oldRel.clientIds.length === ids.length &&
          new Set(oldRel.clientIds).size === ids.length && ids.every(id => oldRel.clientIds.includes(id)),
        'V2_EXISTING_RELEASE_MEMBERS_MISMATCH');
      }
    }
    const proposed = { enabled: true, bindingVersion: 2, cohortId, operationId, fenceGeneration: generation,
      expiresAt: windows[0].expiresAt, startsAt: windows[0].startsAt, clientIds: ids };
    const scope = (coach.autoApplyCanary && coach.autoApplyCanary.cohorts && coach.autoApplyCanary.cohorts[cohortId]) || null;
    assert.ok(!scope || scope.enabled === false, 'V2_COACH_FENCE_NOT_CLOSED');
    const results = [];
    for (const window of windows) {
      assert.ok(window && SAFE.test(window.planId || '') && window.coachId === coachId && window.cohortId === cohortId &&
        window.operationId === operationId && window.fenceGeneration === generation && window.expiresAt === proposed.expiresAt && window.startsAt === proposed.startsAt,
      'V2_WINDOW_SCOPE_INVALID');
      const [c, p, root, meso] = await Promise.all([
        tx.get(ref('clients/' + window.uid)), tx.get(ref('plans/' + window.planId)),
        tx.get(ref('logs/' + window.uid)), tx.get(ref('logs/' + window.uid + '/mesos/' + window.planId)),
      ]);
      assert.ok(eligibility.isClientStatusValid(data(c)) && eligibility.isPlanStatusValid(data(p), data(c)), 'V2_INACTIVE_CLIENT_OR_PLAN');
      assert.ok(op.activation?.clientId !== window.uid || versionOf(p) === op.activation.planRevision, 'PLAN_EVIDENCE_MISMATCH');
      const result = C.validateFencedBindingV2({ now, window, fence: { ...window, enabled: true }, release: proposed,
        operation: op, expectedOperationStatus: 'REARMING', client: data(c), plan: data(p), planVersion: versionOf(p), root: data(root), meso: data(meso) });
      assert.ok(result.ok, 'V2_BINDING_REJECTED:' + (result.reason || 'UNKNOWN'));
      results.push(window);
    }
    const windowsMap = Object.fromEntries(results.map(w => [w.uid, { ...w, enabled: true }]));
    const allPids = [...new Set(results.flatMap(w => w.pids || []))];
    assert.ok(results.every(w => Array.isArray(w.pids) && C.computePidsHash(w.pids) === w.pidsHash &&
      w.runtimeSha === op.runtimeSha), 'V2_PID_OR_RUNTIME_INVALID');
    const beforeWriteNow = clock();
    assert.ok(Number.isFinite(beforeWriteNow) && Date.parse(lock.leaseExpiresAt) > beforeWriteNow &&
      results.every(w => C.windowValid(w, beforeWriteNow)), 'V2_TIME_EXPIRED');
    // Preserve unrelated existing fields; historical windows are already
    // blocked above until their transition has an approved custody contract.
    const sortedIds = ids.slice().sort();
    const windowInventory = {
      schema: 'vdsen-window-inventory-v1',
      bindingVersion: 2,
      coachId,
      cohortId,
      operationId,
      fenceGeneration: generation,
      windowIds: sortedIds,
      digest: computeWindowInventoryDigest({ coachId, cohortId, operationId, fenceGeneration: generation }, sortedIds),
      ...(verifiedV1ToV2Transition ? {
        initializedFromVersion: op.coverageVerifiedFromVersion,
        custodyDigest: op.coverageCustodyDigest,
        ...(prunedIds.length > 0 ? { prunedMissingClientCount: prunedIds.length } : {}),
      } : {}),
    };
    tx.set(relRef, { ...oldRel, ...proposed, schema: 'vdsen-autonomous-release-v1' });
    tx.set(numRef, { ...oldNum, ...proposed, runtimeSha: op.runtimeSha, schema: C.COHORT_SCHEMA_V2, mode: 'NUMERIC_APPLY', windows: windowsMap, windowInventory });
    tx.set(opRef, { ...op, status: 'RESERVED', renewalStatus: 'REARMED_UNVERIFIED',
      scope: { ...(op.scope || {}), enabled: true, cohort: true, cohortId, clientIds: ids, prescriptionExerciseIds: allPids },
      appliedRecordKeys: op.appliedRecordKeys || [] });
    const auto = coach.autoApplyCanary || {};
    tx.set(coachRef, { autoApplyCanary: { ...auto, enabled: true, cohorts: { ...(auto.cohorts || {}),
      [cohortId]: { ...proposed, prescriptionExerciseIds: allPids } } } }, { merge: true });
    return { cohortId, generation, memberCount: ids.length };
  });
}
function validateV2RuntimeAttestation(attestation, expected) {
  assert.ok(attestation && typeof attestation === 'object' && !Array.isArray(attestation), 'V2_ATTESTATION_MISSING');
  assert.equal(attestation.schema, 'vdsen-v2-runtime-attestation-v1', 'V2_ATTESTATION_SCHEMA_INVALID');
  assert.match(attestation.deploymentId || '', /^dpl_[A-Za-z0-9]+$/, 'V2_ATTESTATION_DEPLOYMENT_INVALID');
  assert.equal(attestation.productionAliasDeploymentId, attestation.deploymentId, 'V2_ATTESTATION_NOT_PROMOTED_TO_ALIAS');
  assert.equal(attestation.promoted, true, 'V2_ATTESTATION_NOT_PROMOTED');
  assert.ok(Number.isInteger(attestation.verifiedPublicPaths) && attestation.verifiedPublicPaths > 0, 'V2_ATTESTATION_PUBLIC_PATHS_INVALID');
  assert.equal(attestation.runtimeSha, expected.runtimeSha, 'V2_ATTESTATION_RUNTIME_SHA_MISMATCH');
  assert.equal(attestation.cohortId, expected.cohortId, 'V2_ATTESTATION_COHORT_MISMATCH');
  assert.equal(attestation.operationId, expected.operationId, 'V2_ATTESTATION_OPERATION_MISMATCH');
  assert.equal(attestation.bindingVersion, 2, 'V2_ATTESTATION_VERSION_INVALID');
  assert.equal(attestation.fenceGeneration, expected.fenceGeneration, 'V2_ATTESTATION_GENERATION_MISMATCH');
  assert.equal(attestation.v2ContractConsistent, true, 'V2_ATTESTATION_CONTRACT_INCONSISTENT');
  assert.equal(attestation.windowCount, expected.windows.length, 'V2_ATTESTATION_WINDOW_COUNT_MISMATCH');
  assert.equal(attestation.v2WindowsDigest, computeServedCohortDigestV2(expected.windows), 'V2_ATTESTATION_DIGEST_MISMATCH');
  assert.ok(Number.isFinite(Date.parse(attestation.attestedAt || '')), 'V2_ATTESTATION_TIMESTAMP_INVALID');
  return attestation;
}

function completedV2LockFields(operationId, releasedAt, updatedAt = releasedAt) {
  return { activeOperationId: null, status: 'IDLE', lastCompletedOperationId: operationId,
    lastFinalState: 'RENEWED_VERIFIED', leaseExpiresAt: null, releasedAt, updatedAt };
}

// Repair only a completed V2 handoff. The original receipt and window authority stay in their documents.
async function reconcileCompletedV2LockTransaction(db, input) {
  const { coachId, cohortId, operationId, clock = Date.now } = input;
  assert.ok(SAFE.test(coachId || '') && /^cohort-\d{2}$/.test(cohortId || '') && SAFE.test(operationId || ''),
    'V2_LOCK_RECONCILE_SCOPE_INVALID');
  const lockRef = db.doc('releaseControl/numericPilotGlobalLock');
  return db.runTransaction(async tx => {
    const [lock, op, rel, num, coach, legacyRel, legacyNum] = (await Promise.all([
      tx.get(lockRef), tx.get(db.doc('releaseControl/numericPilot/operations/' + operationId)),
      tx.get(db.doc('releaseControl/autonomousProgression_cohort_' + cohortId)),
      tx.get(db.doc('releaseControl/numericPilot_cohort_' + cohortId)), tx.get(db.doc('coaches/' + coachId)),
      tx.get(db.doc('releaseControl/autonomousProgression')), tx.get(db.doc('releaseControl/numericPilot')),
    ])).map(data);
    const generation = op?.fenceGeneration;
    assert.ok(op && op.schema === 'vdsen-numeric-operations-ledger-v1' && op.bindingVersion === 2 &&
      op.status === 'RESERVED' && op.renewalStatus === 'RENEWED_VERIFIED' && op.operationId === operationId &&
      op.coachUid === coachId && op.cohortId === cohortId && Number.isSafeInteger(generation) &&
      generation >= 1 && generation < Number.MAX_SAFE_INTEGER && /^[a-f0-9]{40}$/.test(op.runtimeSha || ''),
    'V2_LOCK_RECONCILE_COMPLETION_REQUIRED');
    assert.ok(lock && lock.schema === 'vdsen-numeric-global-lock-v1' && lock.bindingVersion === 2 &&
      lock.coachUid === coachId && lock.cohortId === cohortId && lock.activeOperationId === null && Array.isArray(lock.pendingQueue) &&
      lock.pendingQueue.length === 0 && lock.releasedAt === op.finalizedAt && Number.isFinite(Date.parse(op.finalizedAt)),
    'V2_LOCK_RECONCILE_LOCK_MISMATCH');
    if (lock.status === 'IDLE') {
      assert.ok(lock.version === generation + 1 && lock.lastCompletedOperationId === operationId &&
        lock.lastFinalState === 'RENEWED_VERIFIED' && lock.leaseExpiresAt === null, 'V2_LOCK_RECONCILE_IDLE_MISMATCH');
      return { status: 'ALREADY_RECONCILED', previousVersion: generation, version: lock.version };
    }
    const now = clock();
    assert.ok(Number.isFinite(now) && now >= Date.parse(op.finalizedAt) && lock.status === 'RENEWED_VERIFIED' &&
      lock.version === generation && (lock.leaseExpiresAt === null || Date.parse(lock.leaseExpiresAt) <= now),
    'V2_LOCK_RECONCILE_NOT_RELEASED');
    const canary = coach?.autoApplyCanary;
    const coachCohort = canary?.cohorts?.[cohortId];
    assert.ok((!legacyRel || legacyRel.enabled === false) && (!legacyNum || legacyNum.enabled === false) &&
      canary?.enabled === false && Object.values(canary.cohorts || {}).every(f => f?.enabled === false) &&
      [rel, num, coachCohort].every(f => f?.enabled === false && f.bindingVersion === 2 &&
        f.cohortId === cohortId && f.operationId === operationId && f.fenceGeneration === generation),
    'V2_LOCK_RECONCILE_FENCE_MISMATCH');
    const ids = op.scope?.clientIds;
    const inventory = num.windowInventory;
    assert.ok(Array.isArray(ids) && ids.length > 0 && ids.length <= C.COHORT_MAX_CLIENTS &&
      new Set(ids).size === ids.length && ids.every(id => SAFE.test(id || '') && op.windows?.[id] && num.windows?.[id]) &&
      inventory?.schema === 'vdsen-window-inventory-v1' && inventory.bindingVersion === 2 &&
      inventory.coachId === coachId && inventory.cohortId === cohortId && inventory.operationId === operationId &&
      inventory.fenceGeneration === generation && Array.isArray(inventory.windowIds) &&
      [inventory.windowIds, Object.keys(num.windows), rel.clientIds, coachCohort.clientIds].every(list =>
        Array.isArray(list) && isDeepStrictEqual(list.slice().sort(), ids.slice().sort())) &&
      inventory.digest === computeWindowInventoryDigest(inventory, ids), 'V2_LOCK_RECONCILE_INVENTORY_MISMATCH');
    const windows = ids.map(id => op.windows[id]);
    const evidence = validateV2RuntimeAttestation(op.runtimeAttestation, { runtimeSha: op.runtimeSha,
      cohortId, operationId, fenceGeneration: generation, windows });
    assert.ok(op.deploymentId === evidence.deploymentId && Date.parse(evidence.attestedAt) <= Date.parse(op.finalizedAt) &&
      computeServedCohortDigestV2(ids.map(id => num.windows[id])) === evidence.v2WindowsDigest,
    'V2_LOCK_RECONCILE_ATTESTATION_MISMATCH');
    const next = { ...completedV2LockFields(operationId, op.finalizedAt, new Date(now).toISOString()), version: generation + 1 };
    tx.set(lockRef, next, { mergeFields: Object.keys(next) });
    return { status: 'RECONCILED', previousVersion: generation, version: next.version };
  });
}

async function finalizeV2RenewalTransaction(db, input) {
  const { coachId, cohortId, operationId, generation, attestation, dispatchClaim } = input || {};
  const clock = typeof input.clock === 'function' ? input.clock : Date.now;
  assert.ok(SAFE.test(coachId || '') && /^cohort-\d{2}$/.test(cohortId || '') && SAFE.test(operationId || ''), 'V2_FINALIZE_SCOPE_INVALID');
  assert.ok(Number.isSafeInteger(generation) && generation > 0, 'V2_FINALIZE_GENERATION_INVALID');
  const ref = path => db.doc(path);
  return db.runTransaction(async tx => {
    const now = clock();
    assert.ok(Number.isFinite(now), 'V2_CLOCK_INVALID');
    const opRef = ref('releaseControl/numericPilot/operations/' + operationId);
    const lockRef = ref('releaseControl/numericPilotGlobalLock');
    const relRef = ref('releaseControl/autonomousProgression_cohort_' + cohortId);
    const numRef = ref('releaseControl/numericPilot_cohort_' + cohortId);
    const coachRef = ref('coaches/' + coachId);
    const [opSnap, lockSnap, stopSnap, relSnap, numSnap, coachSnap] = await Promise.all([
      tx.get(opRef), tx.get(lockRef), tx.get(ref('releaseControl/autoCohortRenewalControl')),
      tx.get(relRef), tx.get(numRef), tx.get(coachRef),
    ]);
    const op = data(opSnap), lock = data(lockSnap), stop = data(stopSnap), rel = data(relSnap), num = data(numSnap), coach = data(coachSnap);
    assert.ok(op && op.bindingVersion === 2 && op.status === 'RESERVED' && op.renewalStatus === 'REARMED_UNVERIFIED' &&
      op.operationId === operationId && op.coachUid === coachId && op.cohortId === cohortId && op.fenceGeneration === generation,
    'V2_FINALIZE_OPERATION_NOT_REARMED');
    assert.ok(lock && lock.activeOperationId === operationId && lock.version === generation && Date.parse(lock.leaseExpiresAt) > now,
      'V2_FINALIZE_LOCK_INVALID');
    await assertV2DispatchClaim(db, tx, op, lock, dispatchClaim, now);
    assertOwnedV2Promotion(op, lock, op.promotion);
    assert.ok(lock.status === 'PROMOTING' && op.promotion.state === 'PROMOTED' &&
      op.promotion.attemptId === dispatchClaim.attemptId, 'V2_PROMOTION_NOT_ATTESTED');
    assert.ok(!stop || (stop.stopped !== true && stop.enabled !== false), 'V2_STOP_ACTIVE');
    assert.ok(rel && rel.enabled === true && num && num.enabled === true && coach, 'V2_FINALIZE_FENCES_INVALID');
    await assertV2PilotAuthorization(db, tx, op, now);
    const ids = (op.scope && Array.isArray(op.scope.clientIds)) ? op.scope.clientIds : [];
    assert.ok(ids.length >= 1 && op.windows, 'V2_FINALIZE_MEMBERS_MISSING');
    const windows = ids.map(id => op.windows[id]);
    assert.equal(attestation?.deploymentId, op.promotion.candidateDeploymentId, 'V2_PROMOTION_CANDIDATE_MISMATCH');
    validateV2RuntimeAttestation(attestation, { runtimeSha: op.runtimeSha, cohortId, operationId, fenceGeneration: generation, windows });
    for (const w of windows) {
      assert.ok(w && SAFE.test(w.planId || ''), 'V2_FINALIZE_WINDOW_INVALID');
      const [c, p, root, meso] = await Promise.all([
        tx.get(ref('clients/' + w.uid)), tx.get(ref('plans/' + w.planId)),
        tx.get(ref('logs/' + w.uid)), tx.get(ref('logs/' + w.uid + '/mesos/' + w.planId)),
      ]);
      assert.ok(eligibility.isClientStatusValid(data(c)) && eligibility.isPlanStatusValid(data(p), data(c)), 'V2_FINALIZE_INACTIVE_CLIENT_OR_PLAN');
      assert.ok(op.activation?.clientId !== w.uid || versionOf(p) === op.activation.planRevision, 'PLAN_EVIDENCE_MISMATCH');
      const res = C.validateFencedBindingV2({
        now, window: w, fence: num.windows && num.windows[w.uid], release: rel,
        operation: op, expectedOperationStatus: 'RESERVED', client: data(c), plan: data(p),
        planVersion: versionOf(p), root: data(root), meso: data(meso),
      });
      assert.ok(res.ok, 'V2_FINALIZE_BINDING_REJECTED:' + (res.reason || 'UNKNOWN'));
    }
    const beforeWrite = clock();
    assert.ok(Number.isFinite(beforeWrite) && Date.parse(lock.leaseExpiresAt) > beforeWrite &&
      windows.every(w => C.windowValid(w, beforeWrite)), 'V2_TIME_EXPIRED');
    const finalizedAt = new Date(beforeWrite).toISOString();
    tx.set(opRef, {
      ...op,
      renewalStatus: 'RENEWED_VERIFIED',
      promotion: { ...op.promotion, state: 'VERIFIED' },
      deploymentId: attestation.deploymentId,
      runtimeAttestation: { ...attestation },
      finalizedAt,
      updatedAt: finalizedAt,
    });
    // The next acquisition advances the V2 fence generation. Ordinary release keeps it intact.
    const releasedLock = Array.isArray(lock.pendingQueue) && lock.pendingQueue.length === 0
      ? completedV2LockFields(operationId, finalizedAt)
      : { activeOperationId: null, status: 'RENEWED_VERIFIED', releasedAt: finalizedAt, updatedAt: finalizedAt };
    tx.set(lockRef, { ...lock, ...releasedLock });
    return { status: 'RENEWED_VERIFIED', operationId, cohortId, fenceGeneration: generation, deploymentId: attestation.deploymentId };
  });
}

const pendingPromotion = state => ['PROMOTING', 'PROMOTED', 'ROLLBACK_REQUIRED'].includes(state);

function assertOwnedV2Promotion(op, lock, promotion) {
  assert.ok(promotion?.schema === 'vdsen-v2-renewal-promotion-v1' && isDeepStrictEqual(op?.promotion, promotion) &&
    op.operationId === promotion.operationId && op.coachUid === promotion.coachUid && op.cohortId === promotion.cohortId &&
    op.fenceGeneration === promotion.generation && op.dispatchAttemptId === promotion.attemptId &&
    lock?.bindingVersion === 2 && lock.activeOperationId === promotion.operationId && lock.coachUid === promotion.coachUid &&
    lock.cohortId === promotion.cohortId && lock.version === promotion.generation && lock.dispatchAttemptId === promotion.attemptId &&
    ['PROMOTING', 'ROLLBACK_REQUIRED'].includes(lock.status) && pendingPromotion(promotion.state), 'V2_PROMOTION_NOT_OWNED');
}

function releaseV2WorkerLock(lock, updatedAt) {
  return { ...lock, status: 'IDLE', activeOperationId: null, leaseExpiresAt: null,
    dispatchAttemptId: null, dispatchPending: false, version: lock.version + 1, updatedAt };
}

// Alias restoration is not atomic with Firestore. Keep the lock held until
// verified and record the fence restore and lock release in one transaction.
async function restoreV2Promotion({ db, promotion, revertAlias, clock, dispatchClaim, recoveryRun, errorCode }) {
  const { operationId, coachUid, cohortId } = promotion;
  const opRef = db.doc('releaseControl/numericPilot/operations/' + operationId);
  const lockRef = db.doc('releaseControl/numericPilotGlobalLock');
  async function checkOwner(tx) {
    const [op, lock] = (await Promise.all([tx.get(opRef), tx.get(lockRef)])).map(data);
    assertOwnedV2Promotion(op, lock, promotion);
    if (recoveryRun) {
      assert.deepEqual(promotion.rollbackWorker, recoveryRun, 'V2_ROLLBACK_WORKER_NOT_OWNED');
    } else {
      assert.ok(!promotion.rollbackWorker, 'V2_ROLLBACK_WORKER_NOT_OWNED');
      await assertV2DispatchClaim(db, tx, op, lock, dispatchClaim, clock(), true);
    }
    return [op, lock];
  }
  const verifyRollbackWorker = () => db.runTransaction(checkOwner);
  try {
    await verifyRollbackWorker();
    const result = await revertAlias({
      previousDeploymentId: promotion.previousDeploymentId, candidateDeploymentId: promotion.candidateDeploymentId,
      previousRuntimeSha: promotion.previousRuntimeSha, verifyRollbackWorker,
    });
    assert.ok(result?.restored === true && result.deploymentId === promotion.previousDeploymentId,
      'V2_ROLLBACK_ALIAS_UNVERIFIED');

    return await db.runTransaction(async tx => {
      const [op, lock] = await checkOwner(tx);
      if (op.renewalStatus === 'REARMED_UNVERIFIED') {
        const [numRef, relRef, coachRef] = [db.doc('releaseControl/numericPilot_cohort_' + cohortId),
          db.doc('releaseControl/autonomousProgression_cohort_' + cohortId), db.doc('coaches/' + coachUid)];
        const [num, rel, coach] = (await Promise.all([tx.get(numRef), tx.get(relRef), tx.get(coachRef)])).map(data);
        const auto = coach?.autoApplyCanary;
        const scope = auto?.cohorts?.[cohortId];
        assert.ok([num, rel, scope].every(fence => fence?.bindingVersion === 2 && fence.operationId === operationId &&
          fence.cohortId === cohortId && fence.fenceGeneration === promotion.generation), 'V2_ROLLBACK_FENCES_NOT_OWNED');
        const snapshot = promotion.previousFences;
        // Preserve STOP metadata even when restoring the pre-transition V1 documents.
        const close = (fence, previous = fence) => ({ ...previous, enabled: false,
          ...(fence.stoppedAt ? { stoppedAt: fence.stoppedAt } : {}),
          ...(fence.stopReason ? { stopReason: fence.stopReason } : {}) });
        tx.set(numRef, close(num, snapshot?.num));
        tx.set(relRef, close(rel, snapshot?.rel));
        const cohorts = { ...auto.cohorts, [cohortId]: close(scope, snapshot?.scope) };
        const enabled = auto.enabled === true && (snapshot ? snapshot.coachEnabled || Object.values(cohorts)
          .some(cohort => cohort?.enabled === true) : true);
        tx.set(coachRef, { autoApplyCanary: { ...auto, enabled, cohorts } }, { merge: true });
      }
      const updatedAt = new Date(clock()).toISOString();
      tx.set(opRef, { ...op, status: 'ROLLED_BACK_VERIFIED', renewalStatus: 'ROLLED_BACK_VERIFIED',
        scope: { ...op.scope, enabled: false }, promotion: { ...promotion, state: 'ROLLED_BACK_VERIFIED' },
        errorCode, updatedAt });
      tx.set(lockRef, releaseV2WorkerLock(lock, updatedAt));
      return { status: 'ROLLED_BACK_VERIFIED', operationId, cohortId };
    });
  } catch (err) {
    // A failed commit may have succeeded. Never overwrite the terminal record
    // or touch a successor in that case. If storage is unavailable, PROMOTING
    // itself remains a non-expiring hold for the protected recovery route.
    return db.runTransaction(async tx => {
      const current = data(await tx.get(opRef));
      if (current?.status === 'ROLLED_BACK_VERIFIED' && current.promotion?.attemptId === promotion.attemptId) {
        return { status: current.status, operationId, cohortId };
      }
      const [op, lock] = await checkOwner(tx);
      const updatedAt = new Date(clock()).toISOString();
      tx.set(opRef, { ...op, status: 'ROLLBACK_REQUIRED', promotion: { ...promotion, state: 'ROLLBACK_REQUIRED' },
        errorCode, updatedAt });
      tx.set(lockRef, { ...lock, status: 'ROLLBACK_REQUIRED', updatedAt });
      return { status: 'ROLLBACK_REQUIRED', operationId, cohortId, reason: err.message === 'V2_ROLLBACK_ALIAS_UNVERIFIED' ?
        'V2_ROLLBACK_ALIAS_UNVERIFIED' : 'V2_ROLLBACK_VERIFICATION_FAILED' };
    });
  }
}

async function reconcileDirectV2Promotion(opts) {
  const { db, env, coachId, cohortId, operationId, runtimeSha, revertAlias, readGitHub, clock = Date.now } = opts;
  const recoveryRun = protectedV2Run(env);
  const opRef = db.doc('releaseControl/numericPilot/operations/' + operationId);
  const lockRef = db.doc('releaseControl/numericPilotGlobalLock');
  const op = data(await opRef.get());
  assert.ok(op?.dispatchSource === DIRECT_V2 && op.operationId === operationId && op.coachUid === coachId &&
    op.cohortId === cohortId && op.runtimeSha === runtimeSha, 'V2_PROMOTION_NOT_OWNED');
  if (op.status === 'ROLLED_BACK_VERIFIED') return { status: op.status, operationId, cohortId };
  const original = op.promotion?.worker;
  assert.ok(original && recoveryRun.runId !== original.runId && recoveryRun.runId !== op.promotion.rollbackWorker?.runId,
    'V2_ROLLBACK_FRESH_RUN_REQUIRED');
  const previousWorker = op.promotion.rollbackWorker || original;
  await verifyCompletedDirectV2Run(previousWorker, readGitHub);
  const promotion = await db.runTransaction(async tx => {
    const [current, lock] = (await Promise.all([tx.get(opRef), tx.get(lockRef)])).map(data);
    if (current?.status === 'ROLLED_BACK_VERIFIED' && current.promotion?.attemptId === op.promotion.attemptId) return null;
    assertOwnedV2Promotion(current, lock, op.promotion);
    await assertV2DispatchClaim(db, tx, current, lock, { attemptId: op.promotion.attemptId, ...original }, clock(), true);
    const claimed = { ...op.promotion, state: 'ROLLBACK_REQUIRED', rollbackWorker: recoveryRun };
    const updatedAt = new Date(clock()).toISOString();
    tx.set(opRef, { ...current, status: 'ROLLBACK_REQUIRED', promotion: claimed, updatedAt });
    tx.set(lockRef, { ...lock, status: 'ROLLBACK_REQUIRED', updatedAt });
    return claimed;
  });
  if (!promotion) return { status: 'ROLLED_BACK_VERIFIED', operationId, cohortId };
  return restoreV2Promotion({ db, promotion, revertAlias, clock, recoveryRun, errorCode: 'V2_PROMOTION_INTERRUPTED' });
}

function assertWorkerTime(lock, windows, now) {
  assert.ok(Date.parse(lock.leaseExpiresAt) > now, 'DISPATCH_CLAIM_LEASE_EXPIRED');
  assert.ok(windows.every(w => C.windowValid(w, now)), 'V2_TIME_EXPIRED');
}

async function executeV2RenewCohortOperation(opts) {
  const {
    db, coachId, cohortId, operationId, generation, clock = Date.now,
    v2ProtectedWorkflowEnabled = process.env.VDSEN_V2_PROTECTED_RENEWAL_ENABLED === 'true',
    coverageEvidence = null, dispatchClaim,
    buildCandidate, probeCandidate, promoteDeployment, revertAlias, verifyBeforeFinalize,
  } = opts || {};
  assert.equal(v2ProtectedWorkflowEnabled, true, 'V2_PROTECTED_WORKFLOW_DISABLED');
  assert.ok(db && SAFE.test(coachId || '') && /^cohort-\d{2}$/.test(cohortId || '') && SAFE.test(operationId || ''), 'V2_EXEC_SCOPE_INVALID');
  const opRef = db.doc('releaseControl/numericPilot/operations/' + operationId);
  const lockRef = db.doc('releaseControl/numericPilotGlobalLock');
  const numRef = db.doc('releaseControl/numericPilot_cohort_' + cohortId);
  const relRef = db.doc('releaseControl/autonomousProgression_cohort_' + cohortId);
  const coachRef = db.doc('coaches/' + coachId);
  const [op, numDoc, relDoc, coachDoc] = await db.runTransaction(async tx => {
    const snaps = await Promise.all([tx.get(opRef), tx.get(numRef), tx.get(relRef), tx.get(coachRef)]);
    return snaps.map(data);
  });
  assert.ok(op && op.bindingVersion === 2 && op.operationId === operationId && op.coachUid === coachId && op.cohortId === cohortId &&
    op.fenceGeneration === generation, 'V2_EXEC_OP_INVALID');
  assert.equal(op.exactCoverageVerified, true, 'V2_EXACT_COVERAGE_REQUIRED');
  assert.equal(op.coverageStatus, 'EXACT', 'V2_EXACT_COVERAGE_REQUIRED');
  const allowSimulated = opts?.allowSimulated === true && process.env.GCP_PROJECT_ID !== 'vdsen-ecosistema' && !process.env.GOOGLE_ACCESS_TOKEN;
  validateAuthoritativeCoverageEvidence(coverageEvidence, op, numDoc, relDoc, coachDoc, { allowSimulated });
  assert.ok(['REQUESTED', 'VALIDATING'].includes(op.status), 'V2_EXEC_STATE_NOT_ELIGIBLE:' + op.status);

  const ids = op.scope.clientIds;
  const windows = ids.map(id => op.windows[id]);

  const activationDispatch = v2ActivationDispatch(op);
  assert.ok(dispatchClaim && (activationDispatch || op.dispatchSource === DIRECT_V2), 'DISPATCH_CLAIM_REQUIRED');
  const verifyWorker = (stage, candidate) => db.runTransaction(async tx => {
    const [current, lock, stop] = (await Promise.all([
      tx.get(opRef), tx.get(lockRef), tx.get(db.doc('releaseControl/autoCohortRenewalControl')),
    ])).map(data);
    await assertV2DispatchClaim(db, tx, current, lock, dispatchClaim, clock());
    assert.ok(!stop || (stop.stopped !== true && stop.enabled !== false), 'V2_STOP_ACTIVE');
    const ready = stage !== 'promote';
    assert.ok(current.runtimeSha === op.runtimeSha && current.exactCoverageVerified === true &&
      current.coverageStatus === 'EXACT' && isDeepStrictEqual(current.windows, op.windows) &&
      current.status === (ready ? op.status : 'PROMOTING') &&
      lock.status === (ready ? 'REQUESTED' : 'PROMOTING') &&
      (stage === 'start' ? !current.executionStartedAt : current.executionStartedAt),
    'V2_EXEC_OP_CHANGED');
    const numSnap = await tx.get(numRef);
    const coverageVersion = current.coverageVerifiedFromVersion || coverageEvidence.independentSource.snapshotVersion;
    assert.equal(versionOf(numSnap), coverageVersion, 'V2_COVERAGE_VERSION_MISMATCH');
    if (activationDispatch) {
      await validateActivationDispatch(db, tx, { ...current, status: op.status }, { ...lock, status: 'REQUESTED' },
        activationDispatch, clock, op.coverageVerifiedFromVersion);
    }
    if (stage === 'reserve') {
      const [rel, coach] = (await Promise.all([tx.get(relRef), tx.get(coachRef)])).map(data);
      const num = data(numSnap), scope = coach?.autoApplyCanary?.cohorts?.[cohortId];
      assert.ok(num?.enabled === false && rel?.enabled === false && (!scope || scope.enabled === false), 'V2_FENCES_NOT_CLOSED');
      validateAuthoritativeCoverageEvidence(coverageEvidence, current, num, rel, coach, { allowSimulated });
      assert.ok(DEPLOYMENT.test(candidate.previousDeploymentId || '') && candidate.previousDeploymentId !== candidate.deploymentId &&
        /^[a-f0-9]{40}$/.test(candidate.previousRuntimeSha || ''), 'V2_ROLLBACK_PROVENANCE_REQUIRED');
      const promotion = { schema: 'vdsen-v2-renewal-promotion-v1', state: 'PROMOTING', operationId, coachUid: coachId,
        cohortId, generation, attemptId: dispatchClaim.attemptId, worker: { runId: dispatchClaim.runId, actor: dispatchClaim.actor },
        candidateDeploymentId: candidate.deploymentId, previousDeploymentId: candidate.previousDeploymentId,
        previousRuntimeSha: candidate.previousRuntimeSha, startedAt: new Date(clock()).toISOString(),
        previousFences: { num, rel, scope: scope || {}, coachEnabled: coach?.autoApplyCanary?.enabled === true } };
      assertWorkerTime(lock, windows, clock());
      tx.set(opRef, { ...current, status: 'PROMOTING', promotion, updatedAt: promotion.startedAt });
      tx.set(lockRef, { ...lock, status: 'PROMOTING', updatedAt: promotion.startedAt });
    } else if (stage === 'start') {
      assertWorkerTime(lock, windows, clock());
      tx.set(opRef, { ...current, executionStartedAt: new Date(clock()).toISOString() });
    } else {
      if (stage === 'promote') {
        assertOwnedV2Promotion(current, lock, current.promotion);
        assert.ok(current.promotion.state === 'PROMOTING' && !current.promotion.rollbackWorker &&
          current.promotion.candidateDeploymentId === candidate.deploymentId &&
          current.promotion.previousDeploymentId === candidate.previousDeploymentId, 'V2_PROMOTION_NOT_OWNED');
      }
      assertWorkerTime(lock, windows, clock());
    }
  });

  try {
    await verifyWorker('start');
  } catch (err) {
    // Activation binding failures remain recoverable, but a duplicate executor
    // cannot fail or release a live worker's reservation.
    if (activationDispatch && err.message !== 'V2_EXEC_OP_CHANGED') {
      const { ERROR_CATEGORIES } = require('../../api/_progressionDiagnostics');
      const code = ERROR_CATEGORIES.has(err.message) ? err.message : 'V2_DISPATCH_CHECK_FAILED';
      await failV2ActivationDispatch(db, activationDispatch, code, new Date(clock()).toISOString(), dispatchClaim).catch(() => {});
    }
    throw err;
  }
  try {
    const candidate = await buildCandidate({ operation: op, windows, verifyWorker: () => verifyWorker('build') });
    assert.ok(candidate && DEPLOYMENT.test(candidate.deploymentId || ''), 'V2_CANDIDATE_INVALID');

    await verifyWorker('probe');
    const probe = await probeCandidate({ deploymentId: candidate.deploymentId, cohortId, windows });
    assert.ok(probe && probe.deploymentId === candidate.deploymentId && probe.runtimeSha === op.runtimeSha &&
      probe.bindingVersion === 2 && probe.v2ContractConsistent === true && probe.fenceGeneration === generation &&
      probe.v2WindowsDigest === computeServedCohortDigestV2(windows), 'V2_PROBE_ATTESTATION_MISMATCH');

    await verifyWorker('reserve', candidate);
    const verifyPromotionWorker = () => verifyWorker('promote', candidate);
    await verifyPromotionWorker();
    const promo = await promoteDeployment({ deploymentId: candidate.deploymentId, previousDeploymentId: candidate.previousDeploymentId,
      operationId, cohortId, runtimeSha: op.runtimeSha, verifyWorker: verifyPromotionWorker });
    assert.ok(promo && promo.promoted === true && promo.productionAliasDeploymentId === candidate.deploymentId &&
      Number.isInteger(promo.verifiedPublicPaths) && promo.verifiedPublicPaths > 0, 'V2_PROMOTION_UNVERIFIED');

    await db.runTransaction(async tx => {
      const [cur, lock] = (await Promise.all([tx.get(opRef), tx.get(lockRef)])).map(data);
      await assertV2DispatchClaim(db, tx, cur, lock, dispatchClaim, clock());
      assertOwnedV2Promotion(cur, lock, cur.promotion);
      assert.ok(cur.status === 'PROMOTING' && cur.promotion.state === 'PROMOTING' && !cur.promotion.rollbackWorker &&
        cur.promotion.candidateDeploymentId === candidate.deploymentId, 'V2_PROMOTION_NOT_OWNED');
      tx.set(opRef, { ...cur, status: 'REARMING', deploymentId: candidate.deploymentId,
        promotion: { ...cur.promotion, state: 'PROMOTED' }, updatedAt: new Date(clock()).toISOString() });
    });

    await rearmV2Transaction(db, { coachId, cohortId, operationId, generation, windows, dispatchClaim, clock });

    const attestation = {
      schema: 'vdsen-v2-runtime-attestation-v1',
      deploymentId: candidate.deploymentId,
      productionAliasDeploymentId: promo.productionAliasDeploymentId,
      promoted: true,
      verifiedPublicPaths: promo.verifiedPublicPaths,
      runtimeSha: op.runtimeSha,
      cohortId,
      operationId,
      bindingVersion: 2,
      fenceGeneration: generation,
      v2ContractConsistent: true,
      windowCount: windows.length,
      v2WindowsDigest: probe.v2WindowsDigest,
      attestedAt: new Date(clock()).toISOString(),
    };
    if (verifyBeforeFinalize) await verifyBeforeFinalize();
    return await finalizeV2RenewalTransaction(db, { coachId, cohortId, operationId, generation, attestation, dispatchClaim, clock });
  } catch (err) {
    const current = await db.runTransaction(tx => tx.get(opRef).then(data));
    const { ERROR_CATEGORIES } = require('../../api/_progressionDiagnostics');
    const code = ERROR_CATEGORIES.has(err.message) ? err.message : 'V2_DISPATCH_CHECK_FAILED';
    if (pendingPromotion(current?.promotion?.state)) {
      await restoreV2Promotion({ db, promotion: current.promotion, revertAlias, clock, dispatchClaim, errorCode: code });
    } else if (activationDispatch) {
      await failV2ActivationDispatch(db, activationDispatch, code, new Date(clock()).toISOString(), dispatchClaim, true);
    } else {
      await db.runTransaction(async tx => {
        const [cur, lock] = (await Promise.all([tx.get(opRef), tx.get(lockRef)])).map(data);
        if (cur?.status !== op.status || cur?.promotion || lock?.status !== 'REQUESTED' ||
            lock.activeOperationId !== operationId || lock.version !== generation) return;
        await assertV2DispatchClaim(db, tx, cur, lock, dispatchClaim, clock(), true);
        const updatedAt = new Date(clock()).toISOString();
        tx.set(opRef, { ...cur, status: 'FAILED', errorCode: code, updatedAt });
        tx.set(lockRef, releaseV2WorkerLock(lock, updatedAt));
      });
    }
    throw err;
  }
}

async function runProtectedV2RenewWorkflow(opts) {
  const env = (opts && opts.env) || process.env;
  assert.equal(env.VDSEN_V2_PROTECTED_RENEWAL_ENABLED === 'true', true, 'V2_PROTECTED_WORKFLOW_DISABLED');
  return executeV2RenewCohortOperation({
    ...(opts || {}),
    v2ProtectedWorkflowEnabled: true,
  });
}

async function rollbackV1ToV2TransitionTransaction(db, input) {
  const { coachId, cohortId, expectedDocVersion, previousV1NumDoc, previousV1RelDoc, previousV1CoachCohort } = input || {};
  assert.ok(SAFE.test(coachId || '') && /^cohort-\d{2}$/.test(cohortId || ''), 'V2_ROLLBACK_SCOPE_INVALID');
  assert.ok(typeof expectedDocVersion === 'string' && /^\d+:\d{9}$/.test(expectedDocVersion), 'INVENTORY_VERSION_REQUIRED');
  assert.ok(previousV1NumDoc && typeof previousV1NumDoc === 'object' && previousV1RelDoc && typeof previousV1RelDoc === 'object' &&
    previousV1CoachCohort && typeof previousV1CoachCohort === 'object', 'V2_ROLLBACK_SNAPSHOT_REQUIRED');
  const ref = path => db.doc(path);
  return db.runTransaction(async tx => {
    const numRef = ref('releaseControl/numericPilot_cohort_' + cohortId);
    const relRef = ref('releaseControl/autonomousProgression_cohort_' + cohortId);
    const coachRef = ref('coaches/' + coachId);
    const [numSnap, relSnap, coachSnap] = await Promise.all([tx.get(numRef), tx.get(relRef), tx.get(coachRef)]);
    assert.ok(numSnap && numSnap.exists === true && relSnap && relSnap.exists === true && coachSnap && coachSnap.exists === true, 'V2_ROLLBACK_DOCS_MISSING');
    assert.equal(versionOf(numSnap), expectedDocVersion, 'V2_ROLLBACK_VERSION_CONFLICT');
    const restoredNum = { ...previousV1NumDoc, enabled: false };
    delete restoredNum.windowInventory;
    delete restoredNum.bindingVersion;
    delete restoredNum.fenceGeneration;
    const restoredRel = { ...previousV1RelDoc, enabled: false };
    delete restoredRel.bindingVersion;
    delete restoredRel.fenceGeneration;
    const coachDoc = data(coachSnap) || {};
    const auto = coachDoc.autoApplyCanary || {};
    const restoredCoachCohort = { ...previousV1CoachCohort, enabled: false };
    delete restoredCoachCohort.bindingVersion;
    delete restoredCoachCohort.fenceGeneration;
    tx.set(numRef, restoredNum);
    tx.set(relRef, restoredRel);
    tx.set(coachRef, { autoApplyCanary: { ...auto, cohorts: { ...(auto.cohorts || {}), [cohortId]: restoredCoachCohort } } }, { merge: true });
    return { rolledBack: true, cohortId, restoredSchema: restoredNum.schema || C.COHORT_SCHEMA, bindingVersion: 1 };
  });
}

module.exports = {
  createV2Request,
  emptyV2Logbook,
  assertV2DispatchClaim,
  reconcileDirectV2Promotion,
  v2ActivationDispatch,
  v2ActivationRetryId,
  canRetryV2Activation,
  retainedV2CoverageMembers,
  verifyV2ActivationDispatch,
  failV2ActivationDispatch,
  promoteQueuedV2Request,
  verifyAndUpgradeV2CoverageTransaction,
  rearmV2Transaction,
  rollbackV1ToV2TransitionTransaction,
  validateV2RuntimeAttestation,
  validateAuthoritativeCoverageEvidence,
  computeWindowInventoryDigest,
  finalizeV2RenewalTransaction,
  reconcileCompletedV2LockTransaction,
  executeV2RenewCohortOperation,
  runProtectedV2RenewWorkflow,
  versionOf,
};
