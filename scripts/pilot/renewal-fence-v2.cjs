'use strict';

// Protected V2 renewal protocol helpers. Authoritative caller must supply
// independent runtime attestation and deployment provenance.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const C = require('../../api/_numericPilotContract.js');
const eligibility = require('../../api/_clientEligibility.js');
const { stopOpen, scopeAllows, releaseDeadline, temporaryWindowBound, guardTransaction, canCommit } = require('../../api/_stopControl.js');
const { exerciseTypeOf } = require('../../api/_vdsen-plan-normalizer.js');
const { computeServedCohortDigestV2 } = require('../../api/_planActivationSync.js');
const { proposeInventory, evaluateIndependentWindowInventory, validateCustodyReceipt } = require('./window-inventory-proposal.cjs');
const SAFE = /^[A-Za-z0-9_-]{1,80}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const data = s => s && s.exists === true ? s.data() : null;
const versionOf = C.snapshotVersion;
const sortedUnique = ids => Array.isArray(ids) && new Set(ids).size === ids.length ? ids.slice().sort() : null;
const { OPERATIONAL_RENEWAL, operationalReservationHeld } = C;
const markedOperational = fence => fence != null && Object.hasOwn(fence, 'operationalSource');
const OPERATION_PATH = 'releaseControl/numericPilot/operations/';
const WINDOW_STATE_PATH = 'releaseControl/numericPilot/cohortWindows/';

function computeWindowInventoryDigest(scope, windowIds) {
  return proposeInventory({
    bindingVersion: 2,
    coachId: scope.coachId,
    cohortId: scope.cohortId,
    operationId: scope.operationId,
    fenceGeneration: scope.fenceGeneration,
  }, Array.isArray(windowIds) ? windowIds : []).digest;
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

  assert.ok(isDeepStrictEqual(invIds, mapIds) && isDeepStrictEqual(invIds, relIds) &&
    isDeepStrictEqual(invIds, coachIds) && isDeepStrictEqual(invIds, opIds),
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

function operationalActivationIdentity(input) {
  const { clientId, planId, planRevision, planContentHash, pidsHash, windowOperationId } = input || {};
  assert.ok(typeof clientId === 'string' && SAFE.test(clientId) && typeof planId === 'string' && SAFE.test(planId) &&
    /^\d+:\d{9}$/.test(planRevision || '') && SHA256_RE.test(planContentHash || '') &&
    SHA256_RE.test(pidsHash || '') && (windowOperationId === undefined || (typeof windowOperationId === 'string' && SAFE.test(windowOperationId))),
  'V2_OPERATIONAL_ACTIVATION_IDENTITY_INVALID');
  // T894: when the cohort sits on a protected shortened window, the identity of that window is part of the activation:
  // same plan + same window = idempotent retry; same plan + a NEW authorized window = a new operation. Absent for historical activations.
  return windowOperationId === undefined ? { clientId, planId, planRevision, planContentHash, pidsHash }
    : { clientId, planId, planRevision, planContentHash, pidsHash, windowOperationId };
}

// This ID represents one committed plan revision. The device clock and the
// HTTP attempt are deliberately outside the identity.
function operationForActivation(coachId, cohortId, activation, retiredOperationId) {
  const identity = [OPERATIONAL_RENEWAL, coachId, cohortId, activation];
  if (retiredOperationId !== undefined) identity.push(retiredOperationId);
  const digest = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
  return 'v2-activation-' + digest;
}

async function readOperationalActivation(db, tx, coachId, activation) {
  const ref = path => db.doc(path);
  const [clientSnap, planSnap] = await Promise.all([
    tx.get(ref('clients/' + activation.clientId)), tx.get(ref('plans/' + activation.planId)),
  ]);
  const client = data(clientSnap), plan = data(planSnap);
  assert.ok(client?.coachId === coachId && client.activePlanId === activation.planId && eligibility.isClientStatusValid(client),
    'V2_OPERATIONAL_ACTIVE_PLAN_MISMATCH');
  assert.ok(plan?.coachId === coachId && plan.clientId === activation.clientId && eligibility.isPlanStatusValid(plan, client) &&
    versionOf(planSnap) === activation.planRevision && C.computeTrainingPrescriptionHash(plan) === activation.planContentHash &&
    C.computePidsHash(extractAuthoritativeStrengthPids(plan)) === activation.pidsHash, 'V2_OPERATIONAL_PLAN_REVISION_MISMATCH');
  return { client, planSnap };
}

// T894: a STOP release bound to a temporary window authorizes that cohort, inside that window, and nothing else.
// Re-engaging STOP rewrites the control document and clears the scope.
function assertStopAllows(stop, cohortId, now) {
  assert.ok(!stop || (stop.stopped !== true && stop.enabled !== false), 'V2_STOP_ACTIVE');
  assert.ok(scopeAllows(stop, now, cohortId) && canCommit([releaseDeadline(stop)], now), 'V2_STOP_RELEASE_SCOPE_VIOLATION');
}

// T909: what a bound release lets this transaction write ends with the release, however long the transaction takes.
const untilReleaseEnds = (tx, stop, clock) => guardTransaction(tx, [releaseDeadline(stop)], clock);

async function readActivationPolicy(db, tx, scope, windows, now) {
  const { assertOperationalPolicy, POLICY } = require('./operational-authorization.cjs');
  const [policy, runtime] = await Promise.all([
    tx.get(db.doc(POLICY + scope.coachId)), tx.get(db.doc('releaseControl/numericOperationalRuntime')),
  ]);
  const approvedRuntime = data(runtime);
  assert.ok(approvedRuntime?.schema === 'vdsen-operational-runtime-v1' && approvedRuntime.enabled === true &&
    approvedRuntime.readerVersion === 1 && approvedRuntime.runtimeSha === scope.runtimeSha &&
    /^dpl_[A-Za-z0-9]+$/.test(approvedRuntime.deploymentId || '') &&
    (scope.runtimeDeploymentId === undefined || approvedRuntime.deploymentId === scope.runtimeDeploymentId),
  'OPERATIONAL_RUNTIME_INCOMPATIBLE');
  return assertOperationalPolicy(policy, { ...scope, windows, now }).revision;
}

async function requestOperationalActivation(db, input) {
  let activation = operationalActivationIdentity(input?.activation);
  if (activation.windowOperationId === undefined && /^cohort-\d{2}$/.test(input?.cohortId || '')) {
    // Advisory, non-transactional read (no extra transaction in the commit path); the transaction below re-asserts the binding,
    // so a stale read can only fail closed (V2_OPERATIONAL_ACTIVATION_WINDOW_CHANGED), never mis-bind.
    const peek = async path => { const ref = db.doc(path); const snap = typeof ref.get === 'function' ? await ref.get() : null; return snap && snap.exists === true ? snap.data() : null; };
    // Bound to the authorized WINDOW (not to whichever operation currently holds the fence), so retries after the
    // activation committed stay idempotent.
    const state = await peek(WINDOW_STATE_PATH + input.cohortId);
    if (state?.windowOperationId) activation = operationalActivationIdentity({ ...activation, windowOperationId: state.windowOperationId });
  }
  return requestWithActivation(db, input, activation);
}

async function requestWithActivation(db, input, activation) {
  return createV2Request(db, { ...input, operationId: operationForActivation(input.coachId, input.cohortId, activation),
    acquireLock: true, allowQueue: false, operationalRenewal: true, expectedOperationalActivation: activation });
}

async function createV2Request(db, input) {
  const {
    coachId, cohortId, operationId, generation, members, runtimeSha, startsAt, expiresAt,
    acquireLock = false, allowQueue = false, leaseMs = 15 * 60000, previousFenceGeneration,
    prunedMissingClientIds = [], operationalRenewal = false, expectedOperationalActivation, runtimeDeploymentId, enrollmentOnly = false,
  } = input || {};
  const clock = typeof input.clock === 'function' ? input.clock : Date.now;
  assert.ok(SAFE.test(coachId || '') && /^cohort-\d{2}$/.test(cohortId || '') && SAFE.test(operationId || '') &&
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
  const activation = expectedOperationalActivation === undefined ? null : operationalActivationIdentity(expectedOperationalActivation);
  assert.ok(!activation || (operationalRenewal && ids.includes(activation.clientId) &&
    operationId === operationForActivation(coachId, cohortId, activation) &&
    Number.isSafeInteger(leaseMs) && leaseMs > 0 && leaseMs <= 15 * 60000), 'V2_OPERATIONAL_ACTIVATION_IDENTITY_INVALID');
  assert.ok(!enrollmentOnly || activation, 'OPERATIONAL_ENROLLMENT_IDENTITY_INVALID');
  const newcomer = enrollmentOnly ? activation.clientId : undefined;
  const activationScope = { coachId, cohortId, runtimeSha, runtimeDeploymentId, newcomer };
  assert.ok(Array.isArray(prunedMissingClientIds) && prunedMissingClientIds.every(id => SAFE.test(id || '') && !ids.includes(id)) &&
    new Set(prunedMissingClientIds).size === prunedMissingClientIds.length, 'V2_REQUEST_PRUNED_INVALID');
  const sortedPrunedIds = prunedMissingClientIds.slice().sort();
  const ref = path => db.doc(path);
  const activationId = operationId;
  return db.runTransaction(async tx => {
    const now = clock();
    const lockRef = ref('releaseControl/numericPilotGlobalLock');
    const numRef = ref('releaseControl/numericPilot_cohort_' + cohortId);
    const retryRef = activation ? ref(OPERATION_PATH + activationId + '/operationalRetry/current') : null;
    assert.ok(Number.isFinite(now), 'V2_CLOCK_INVALID');
    const [lockSnap, stopSnap, numSnap, retrySnap] = await Promise.all([
      tx.get(lockRef), tx.get(ref('releaseControl/autoCohortRenewalControl')), tx.get(numRef),
      retryRef ? tx.get(retryRef) : null,
    ]);
    const lock = data(lockSnap), stop = data(stopSnap), curNum = data(numSnap), retry = data(retrySnap);
    assertStopAllows(stop, cohortId, now);
    tx = untilReleaseEnds(tx, stop, clock);

    let currentOperationId = activationId;
    if (retry) {
      assert.ok(retry.schema === 'vdsen-operational-activation-retry-v1' && retry.activationId === activationId &&
        /^v2-activation-[a-f0-9]{64}$/.test(retry.retiredOperationId || '') &&
        retry.operationId === operationForActivation(coachId, cohortId, activation, retry.retiredOperationId),
      'V2_OPERATIONAL_ACTIVATION_CONFLICT');
      currentOperationId = retry.operationId;
    }
    let opRef = ref(OPERATION_PATH + currentOperationId);
    let existing = data(await tx.get(opRef));
    assert.ok(!retry || (existing?.retiredOperationId === retry.retiredOperationId &&
      existing.fenceGeneration === retry.fenceGeneration), 'V2_OPERATIONAL_ACTIVATION_CONFLICT');
    let retiredOperationId;
    if (activation && existing?.status === 'INVALIDATED_BEFORE_COMMIT') {
      const retirement = existing.operationalRetirement;
      assert.ok(existing.schema === 'vdsen-numeric-operations-ledger-v1' && existing.renewalSource === OPERATIONAL_RENEWAL &&
        existing.coachUid === coachId && existing.cohortId === cohortId && existing.operationId === currentOperationId &&
        Number.isSafeInteger(existing.fenceGeneration) && existing.fenceGeneration > 0 &&
        Number.isSafeInteger(lock?.version) && lock.version >= existing.fenceGeneration &&
        existing.bindingVersion === 2 && existing.scope?.enabled === false &&
        !['operationalReceipt', 'runtimeAttestation', 'dispatchAttempt', 'dispatchAttemptId', 'dispatchState', 'promotionIntent']
          .some(field => Object.hasOwn(existing, field)) &&
        isDeepStrictEqual(existing.operationalActivation, activation) &&
        isDeepStrictEqual(retirement?.identity, { bindingVersion: 2, coachId, cohortId, operationId: currentOperationId,
          fenceGeneration: existing.fenceGeneration }) && Number.isFinite(Date.parse(retirement.retiredAt)) &&
        ['GENERATION_ADVANCED', 'MEMBERSHIP_CHANGED', 'PLAN_CHANGED', 'AUTHORIZATION_CHANGED'].includes(retirement.reason),
      'V2_OPERATIONAL_ACTIVATION_CONFLICT');
      retiredOperationId = currentOperationId;
      currentOperationId = operationForActivation(coachId, cohortId, activation, retiredOperationId);
      opRef = ref(OPERATION_PATH + currentOperationId);
      assert.equal((await tx.get(opRef)).exists, false, 'V2_OPERATIONAL_ACTIVATION_CONFLICT');
      existing = null;
    }
    const operationId = currentOperationId;
    const lockActive = Boolean(lock && lock.activeOperationId && Date.parse(lock.leaseExpiresAt) > now);
    const lockOwnedBySelf = Boolean(lock && lock.activeOperationId === operationId && Date.parse(lock.leaseExpiresAt) > now &&
      (generation === undefined || lock.version === generation));
    const operationalHold = operationalReservationHeld(lock);
    const activationWitness = activation ? await readOperationalActivation(db, tx, coachId, activation) : null;
    if (activation && existing) {
      assert.ok(existing.operationId === operationId && existing.coachUid === coachId && existing.cohortId === cohortId &&
        existing.renewalSource === OPERATIONAL_RENEWAL && existing.runtimeSha === runtimeSha &&
        isDeepStrictEqual(existing.operationalActivation, activation) &&
        isDeepStrictEqual(sortedUnique(existing.scope?.clientIds), sortedUnique(ids)), 'V2_OPERATIONAL_ACTIVATION_CONFLICT');
      if (!existing.operationalReceipt) {
        assert.ok(operationalHold && lock.activeOperationId === operationId && lock.version === existing.fenceGeneration &&
          lock.coachUid === coachId && lock.cohortId === cohortId && lock.bindingVersion === 2 &&
          lock.status === 'REQUESTED' && existing.status === 'REQUESTED' && !existing.dispatchAttempt &&
          existing.runtimeAttestation === undefined && Number.isFinite(Date.parse(lock.leaseExpiresAt)),
        'V2_OPERATIONAL_ACTIVATION_CONFLICT');
        const windows = Object.values(existing.windows || {});
        const currentPolicy = await readActivationPolicy(db, tx, activationScope, windows, now);
        assert.equal(existing.operationalPolicyRevision, currentPolicy, 'OPERATIONAL_GRANT_POLICY_CHANGED');
        if (!lockOwnedBySelf) {
          assert.ok(stopOpen(stop, now, cohortId) && Array.isArray(lock.pendingQueue) &&
            lock.pendingQueue.length === 0 && lock.version > curNum?.fenceGeneration &&
            existing.previousFenceGeneration === curNum?.fenceGeneration &&
            curNum?.operationalSource?.schema === 'vdsen-operational-source-v1' && curNum.operationalSource.readerVersion === 1 &&
            Date.parse(lock.leaseExpiresAt) <= now && windows.length === ids.length &&
            windows.every(w => ids.includes(w?.uid) && w.operationId === operationId && w.fenceGeneration === lock.version),
          'V2_OPERATIONAL_ACTIVATION_NOT_RESUMABLE');
          const refreshedAt = clock();
          const until = Math.min(refreshedAt + leaseMs, ...windows.map(w => Date.parse(w.expiresAt)));
          assert.ok(Number.isFinite(refreshedAt) && until > refreshedAt &&
            windows.every(w => C.windowValid(w, refreshedAt)), 'V2_TIME_EXPIRED');
          // Only the original Firestore operation may resume. No ledger,
          // authorization, generation or successor is replaced.
          tx.set(lockRef, { ...lock, leaseExpiresAt: new Date(until).toISOString(),
            updatedAt: new Date(refreshedAt).toISOString() });
        }
      }
      return { status: 'ALREADY_EXISTS', operationId, fenceGeneration: existing.fenceGeneration };
    }
    const lockTerminalHold = Boolean(lock && (['PROMOTING', 'ROLLBACK_REQUIRED'].includes(lock.status) || operationalHold));
    if (operationalRenewal) {
      assert.ok(acquireLock && !allowQueue && curNum?.operationalSource?.schema === 'vdsen-operational-source-v1' &&
        curNum.operationalSource.readerVersion === 1 && previousFenceGeneration === curNum.fenceGeneration &&
        Number.isSafeInteger(previousFenceGeneration) && previousFenceGeneration > 0 &&
        stopOpen(stop, now, cohortId) && lock?.schema === 'vdsen-numeric-global-lock-v1' &&
        Array.isArray(lock.pendingQueue) && lock.pendingQueue.length === 0 &&
        (lockOwnedBySelf ? lock.renewalSource === OPERATIONAL_RENEWAL && lock.status === 'REQUESTED' :
          lock.status === 'IDLE' && lock.activeOperationId === null && lock.leaseExpiresAt === null),
      'V2_OPERATIONAL_RESERVATION_NOT_ALLOWED');
    } else {
      assert.ok(!markedOperational(curNum) && !(lockOwnedBySelf && operationalHold),
        'V2_LEGACY_WRITER_BLOCKED_ON_OPERATIONAL_SOURCE');
    }
    // T894: an operational activation inherits the authority window of the predecessor fence. It can never widen it,
    // whoever supplies the dates (a shortened window must not be silently extended or restored).
    // Ordinary operational renewals keep their historical semantics (bounded by the standing policy and the grant).
    if (operationalRenewal) {
      const windowState = data(await tx.get(ref(WINDOW_STATE_PATH + cohortId)));
      assert.ok(temporaryWindowBound(stop, windowState, cohortId), 'V2_STOP_RELEASE_SCOPE_VIOLATION');
      assert.ok(!activation || (windowState?.windowOperationId ?? undefined) === activation.windowOperationId,
        'V2_OPERATIONAL_ACTIVATION_WINDOW_CHANGED');
      if (windowState?.mode === 'TEMPORARY') {
        assert.ok(Date.parse(startsAt) >= Date.parse(windowState.startsAt) && Date.parse(expiresAt) <= Date.parse(windowState.expiresAt),
          'V2_OPERATIONAL_WINDOW_EXTENSION_FORBIDDEN');
      }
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
        ...(operationalRenewal ? { renewalSource: OPERATIONAL_RENEWAL } : {}),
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
    for (const member of members) {
      const bound = member.uid === activation?.clientId ? activationWitness : null;
      const client = bound?.client || data(await tx.get(ref('clients/' + member.uid)));
      assert.ok(client && client.coachId === coachId && SAFE.test(client.activePlanId || '') && eligibility.isClientStatusValid(client), 'V2_REQUEST_CLIENT_INVALID');
      const planSnap = bound?.planSnap || await tx.get(ref('plans/' + client.activePlanId)), plan = data(planSnap);
      const [rootSnap, mesoSnap] = await Promise.all([tx.get(ref('logs/' + member.uid)), tx.get(ref('logs/' + member.uid + '/mesos/' + client.activePlanId))]);
      assert.ok(eligibility.isPlanStatusValid(plan, client), 'V2_REQUEST_PLAN_INVALID');
      // Derive PIDs from the authoritative live plan; if caller supplied PIDs, require exact match.
      const authoritativePids = extractAuthoritativeStrengthPids(plan);
      assert.ok(authoritativePids && authoritativePids.length > 0, 'V2_REQUEST_PIDS_INVALID');
      if (member.pids !== undefined) {
        assert.ok(Array.isArray(member.pids) && C.computePidsHash(member.pids) === C.computePidsHash(authoritativePids) &&
          member.pids.length === authoritativePids.length, 'V2_REQUEST_PIDS_MISMATCH');
      }
      const window = C.buildV2Window({ planSnapshot: planSnap, coachId, uid: member.uid, planId: client.activePlanId,
        cohortId, pids: authoritativePids, fenceGeneration: effectiveGeneration, operationId, runtimeSha, startsAt, expiresAt, now });
      assert.ok(window, 'V2_REQUEST_WINDOW_INVALID');
      windows[member.uid] = { window, client, plan, planVersion: versionOf(planSnap), root: data(rootSnap), meso: data(mesoSnap) };
    }
    for (const missingUid of sortedPrunedIds) {
      const mSnap = await tx.get(ref('clients/' + missingUid));
      assert.equal(Boolean(mSnap && mSnap.exists), false, 'V2_PRUNED_CLIENT_STILL_EXISTS');
    }
    if (newcomer !== undefined) {
      const preceding = Object.keys(curNum.windows || {});
      assert.ok(preceding.length > 0 && !preceding.includes(newcomer) &&
        isDeepStrictEqual(sortedUnique([...preceding, newcomer]), sortedUnique(ids)), 'OPERATIONAL_ENROLLMENT_INVENTORY_MISMATCH');
      const { evaluateOperationalCoverage } = require('./operational-authorization.cjs');
      const [coach, release] = (await Promise.all([
        tx.get(ref('coaches/' + coachId)), tx.get(ref('releaseControl/autonomousProgression_cohort_' + cohortId)),
      ])).map(data);
      const coachScope = coach?.autoApplyCanary?.cohorts?.[cohortId], source = curNum.windowInventory;
      assert.ok(source?.schema === 'vdsen-window-inventory-v1' && source.coachId === coachId &&
        [source, release, coachScope].every(fence => fence?.bindingVersion === 2 && fence.cohortId === cohortId &&
          fence.fenceGeneration === curNum.fenceGeneration && fence.operationId === curNum.operationId) &&
        isDeepStrictEqual(sortedUnique(source.windowIds), sortedUnique(preceding)) &&
        source.digest === computeWindowInventoryDigest(source, preceding), 'OPERATIONAL_ENROLLMENT_INVENTORY_MISMATCH');
      const exact = evaluateOperationalCoverage({ scope: { bindingVersion: 2, coachId, cohortId, operationId, fenceGeneration: effectiveGeneration },
        snapshotVersion: versionOf(numSnap), members: preceding, releaseMembers: release.clientIds, coachMembers: coachScope.clientIds,
        request: { operationalEnrollment: newcomer, operationalActivation: activation, scope: { clientIds: ids } } });
      assert.equal(exact.status, 'EXACT_MATCH_UNATTESTED', 'OPERATIONAL_ENROLLMENT_INVENTORY_MISMATCH');
      const cohorts = Array.from({ length: 10 }, (_, i) => 'cohort-' + String(i + 1).padStart(2, '0'));
      const fences = await Promise.all(cohorts.filter(id => id !== cohortId).map(async id => {
        const [num, rel] = (await Promise.all([
          tx.get(ref('releaseControl/numericPilot_cohort_' + id)), tx.get(ref('releaseControl/autonomousProgression_cohort_' + id)),
        ])).map(data);
        return [num, rel, coach?.autoApplyCanary?.cohorts?.[id]];
      }));
      assert.ok(!fences.flat().some(fence => (fence?.windows && Object.hasOwn(fence.windows, newcomer)) ||
        [fence?.clientIds, fence?.windowInventory?.windowIds].some(list => Array.isArray(list) && list.includes(newcomer))),
      'OPERATIONAL_ENROLLMENT_MEMBERSHIP_AMBIGUOUS');
    }
    const compactWindows = Object.fromEntries(ids.map(id => [id, windows[id].window]));
    const policyRevision = activation
      ? await readActivationPolicy(db, tx, activationScope, Object.values(compactWindows), now)
      : null;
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
      ...(operationalRenewal ? { renewalSource: OPERATIONAL_RENEWAL } : {}),
      ...(newcomer === undefined ? {} : { operationalEnrollment: newcomer }),
      ...(retiredOperationId === undefined ? {} : { retiredOperationId }),
      ...(activation ? { operationalActivation: activation, operationalPolicyRevision: policyRevision,
        operationalReservationBasis: { schema: 'vdsen-firestore-reservation-basis-v1',
          planRevisions: Object.fromEntries(ids.map(id => [id, windows[id].planVersion])),
          predecessorMembers: Object.keys(curNum.windows || {}).sort(),
        } } : {}),
      ...(mode === 'QUEUED' ? { queuedBehindOperationId: lock.activeOperationId } : {}),
    };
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
      const same = existing.bindingVersion === 2 && existing.renewalSource === op.renewalSource &&
        existing.operationId === operationId && existing.coachUid === coachId &&
        existing.cohortId === cohortId && existing.runtimeSha === runtimeSha && existing.fenceGeneration === effectiveGeneration &&
        existing.scope && isDeepStrictEqual(existing.scope.clientIds, ids) &&
        isDeepStrictEqual((existing.prunedMissingClientIds || []).slice().sort(), sortedPrunedIds) &&
        isDeepStrictEqual(existing.windows, compactWindows);
      assert.ok(same, 'V2_REQUEST_IDENTITY_CONFLICT');
      return { status: 'ALREADY_EXISTS', operationId, fenceGeneration: existing.fenceGeneration };
    }
    if (shouldWriteLock && lockUpdate) tx.set(lockRef, lockUpdate);
    tx.create(opRef, op);
    if (retiredOperationId !== undefined) tx.set(retryRef, { schema: 'vdsen-operational-activation-retry-v1',
      activationId, operationId, retiredOperationId, fenceGeneration: effectiveGeneration });
    return { status: mode, operationId, fenceGeneration: effectiveGeneration, coverageStatus: 'PARTIAL' };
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
    assertStopAllows(stop, op.cohortId, now);
    tx = untilReleaseEnds(tx, stop, clock);
    const lockBusy = Boolean(lock && (['PROMOTING', 'ROLLBACK_REQUIRED'].includes(lock.status) ||
      (lock.activeOperationId && lock.activeOperationId !== operationId && Date.parse(lock.leaseExpiresAt) > now)));
    assert.ok(!lockBusy, 'V2_PROMOTE_LOCK_BUSY');

    const curNum = data(await tx.get(ref('releaseControl/numericPilot_cohort_' + op.cohortId)));
    assert.ok(!markedOperational(curNum) && op.renewalSource !== OPERATIONAL_RENEWAL &&
      !operationalReservationHeld(lock),
    'V2_LEGACY_WRITER_BLOCKED_ON_OPERATIONAL_SOURCE');
    if (curNum && curNum.bindingVersion === 2 && curNum.windows && typeof curNum.windows === 'object') {
      const armedIds = Object.keys(curNum.windows);
      assert.ok(armedIds.every(uid => op.scope.clientIds.includes(uid)), 'V2_PROMOTE_MEMBERSHIP_DRIFT');
    }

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
      assert.ok(rebuilt && rebuilt.planContentHash === prevWin.planContentHash && rebuilt.pidsHash === prevWin.pidsHash, 'V2_PROMOTE_PRESCRIPTION_DRIFT');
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
    return { status: 'REQUESTED', operationId, fenceGeneration: nextGeneration };
  });
}

async function verifyAndUpgradeV2CoverageTransaction(db, input) {
  const { coachId, cohortId, operationId, expectedDocVersion, custodyReceipt, clock = Date.now, allowSimulated = false } = input || {};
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
    assert.ok(op && op.bindingVersion === 2 && op.status === 'REQUESTED' && op.coachUid === coachId && op.cohortId === cohortId, 'V2_COVERAGE_OP_INVALID');
    assertStopAllows(stop, cohortId, now);
    tx = untilReleaseEnds(tx, stop, clock);
    assert.ok(lock && lock.activeOperationId === operationId && lock.version === op.fenceGeneration && Date.parse(lock.leaseExpiresAt) > now, 'V2_COVERAGE_LOCK_INVALID');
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
      v2ScopeMembers: [...v2ScopeMembers, ...prunedIds],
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
  const { coachId, cohortId, operationId, generation, windows } = input || {};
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
    assert.ok(!markedOperational(oldNum) && op?.renewalSource !== OPERATIONAL_RENEWAL,
      'V2_LEGACY_WRITER_BLOCKED_ON_OPERATIONAL_SOURCE');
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
    assertStopAllows(stop, cohortId, now);
    tx = untilReleaseEnds(tx, stop, clock);
    assert.ok(oldRel && oldRel.enabled === false && oldRel.cohortId === cohortId &&
      oldNum && oldNum.enabled === false && oldNum.cohortId === cohortId && coach, 'V2_FENCES_NOT_CLOSED');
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
  const { coachId, cohortId, operationId, generation, attestation } = input || {};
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
    assertStopAllows(stop, cohortId, now);
    tx = untilReleaseEnds(tx, stop, clock);
    assert.ok(rel && rel.enabled === true && num && num.enabled === true && coach, 'V2_FINALIZE_FENCES_INVALID');
    const ids = (op.scope && Array.isArray(op.scope.clientIds)) ? op.scope.clientIds : [];
    assert.ok(ids.length >= 1 && op.windows, 'V2_FINALIZE_MEMBERS_MISSING');
    const windows = ids.map(id => op.windows[id]);
    validateV2RuntimeAttestation(attestation, { runtimeSha: op.runtimeSha, cohortId, operationId, fenceGeneration: generation, windows });
    for (const w of windows) {
      assert.ok(w && SAFE.test(w.planId || ''), 'V2_FINALIZE_WINDOW_INVALID');
      const [c, p, root, meso] = await Promise.all([
        tx.get(ref('clients/' + w.uid)), tx.get(ref('plans/' + w.planId)),
        tx.get(ref('logs/' + w.uid)), tx.get(ref('logs/' + w.uid + '/mesos/' + w.planId)),
      ]);
      assert.ok(eligibility.isClientStatusValid(data(c)) && eligibility.isPlanStatusValid(data(p), data(c)), 'V2_FINALIZE_INACTIVE_CLIENT_OR_PLAN');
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

async function executeV2RenewCohortOperation(opts) {
  const {
    db, coachId, cohortId, operationId, generation, clock = Date.now,
    v2ProtectedWorkflowEnabled = process.env.VDSEN_V2_PROTECTED_RENEWAL_ENABLED === 'true',
    coverageEvidence = null,
    buildCandidate, probeCandidate, promoteDeployment, revertAlias, closeFences,
  } = opts || {};
  assert.equal(v2ProtectedWorkflowEnabled, true, 'V2_PROTECTED_WORKFLOW_DISABLED');
  assert.ok(db && SAFE.test(coachId || '') && /^cohort-\d{2}$/.test(cohortId || '') && SAFE.test(operationId || ''), 'V2_EXEC_SCOPE_INVALID');
  const opRef = db.doc('releaseControl/numericPilot/operations/' + operationId);
  const numRef = db.doc('releaseControl/numericPilot_cohort_' + cohortId);
  const relRef = db.doc('releaseControl/autonomousProgression_cohort_' + cohortId);
  const coachRef = db.doc('coaches/' + coachId);
  const [op, numDoc, relDoc, coachDoc] = await db.runTransaction(async tx => {
    const snaps = await Promise.all([tx.get(opRef), tx.get(numRef), tx.get(relRef), tx.get(coachRef)]);
    return snaps.map(data);
  });
  assert.ok(op && op.bindingVersion === 2 && op.operationId === operationId && op.coachUid === coachId && op.cohortId === cohortId, 'V2_EXEC_OP_INVALID');
  assert.ok(!markedOperational(numDoc) && op.renewalSource !== OPERATIONAL_RENEWAL,
    'V2_LEGACY_WRITER_BLOCKED_ON_OPERATIONAL_SOURCE');
  assert.equal(op.exactCoverageVerified, true, 'V2_EXACT_COVERAGE_REQUIRED');
  assert.equal(op.coverageStatus, 'EXACT', 'V2_EXACT_COVERAGE_REQUIRED');
  validateAuthoritativeCoverageEvidence(coverageEvidence, op, numDoc, relDoc, coachDoc, {
    allowSimulated: Boolean(opts && opts.allowSimulated === true && process.env.GCP_PROJECT_ID !== 'vdsen-ecosistema' && !process.env.GOOGLE_ACCESS_TOKEN),
  });
  assert.ok(['REQUESTED', 'VALIDATING'].includes(op.status), 'V2_EXEC_STATE_NOT_ELIGIBLE:' + op.status);

  const ids = op.scope.clientIds;
  const windows = ids.map(id => op.windows[id]);
  let promoted = false;
  let fencesMutated = false;
  let candidate = null;
  let previousDeploymentId = null;

  try {
    candidate = await buildCandidate({ operation: op, windows });
    assert.ok(candidate && /^dpl_[A-Za-z0-9]+$/.test(candidate.deploymentId || ''), 'V2_CANDIDATE_INVALID');
    previousDeploymentId = candidate.previousDeploymentId || null;

    const probe = await probeCandidate({ deploymentId: candidate.deploymentId, cohortId, windows });
    assert.ok(probe && probe.deploymentId === candidate.deploymentId && probe.runtimeSha === op.runtimeSha &&
      probe.bindingVersion === 2 && probe.v2ContractConsistent === true && probe.fenceGeneration === generation &&
      probe.v2WindowsDigest === computeServedCohortDigestV2(windows), 'V2_PROBE_ATTESTATION_MISMATCH');

    const promo = await promoteDeployment({ deploymentId: candidate.deploymentId, operationId, cohortId });
    assert.ok(promo && promo.promoted === true && promo.productionAliasDeploymentId === candidate.deploymentId &&
      Number.isInteger(promo.verifiedPublicPaths) && promo.verifiedPublicPaths > 0, 'V2_PROMOTION_UNVERIFIED');
    promoted = true;

    await db.runTransaction(async tx => {
      const cur = data(await tx.get(opRef));
      assert.ok(cur && cur.status === op.status, 'V2_EXEC_OP_CHANGED');
      tx.set(opRef, { ...cur, status: 'REARMING', deploymentId: candidate.deploymentId, updatedAt: new Date(clock()).toISOString() });
    });

    fencesMutated = true;
    await rearmV2Transaction(db, { coachId, cohortId, operationId, generation, windows, clock });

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
    return await finalizeV2RenewalTransaction(db, { coachId, cohortId, operationId, generation, attestation, clock });
  } catch (err) {
    if (!promoted && !fencesMutated) {
      await db.runTransaction(async tx => {
        const cur = data(await tx.get(opRef));
        if (cur) tx.set(opRef, { ...cur, status: 'FAILED', errorCode: String(err.message || 'V2_EXEC_FAILED').slice(0, 64), updatedAt: new Date(clock()).toISOString() });
      }).catch(() => {});
      throw err;
    }
    let rolledBack = false;
    try {
      if (promoted && typeof revertAlias === 'function' && previousDeploymentId) await revertAlias({ previousDeploymentId, candidateDeploymentId: candidate.deploymentId });
      if (fencesMutated && typeof closeFences === 'function') await closeFences({ cohortId, operationId });
      rolledBack = true;
    } catch (_) { rolledBack = false; }
    await db.runTransaction(async tx => {
      const cur = data(await tx.get(opRef));
      if (cur) tx.set(opRef, { ...cur, status: rolledBack ? 'ROLLED_BACK_VERIFIED' : 'ROLLBACK_REQUIRED', errorCode: String(err.message || 'V2_ROLLBACK').slice(0, 64), updatedAt: new Date(clock()).toISOString() });
    }).catch(() => {});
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
  requestOperationalActivation,
  operationForActivation,
  operationalActivationIdentity,
  createV2Request,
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
