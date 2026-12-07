'use strict';

// Offline V1 -> EXACT -> V2 -> V2 -> Rollback dry-run runner.
// Performs zero network calls and zero writes to production Firestore.
// Outputs only redacted aggregate verification metrics (no raw UIDs or PII).

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const C = require('../../api/_numericPilotContract.js');
const {
  proposeInventory,
  evaluateIndependentWindowInventory,
} = require('./window-inventory-proposal.cjs');
const {
  createV2Request,
  verifyAndUpgradeV2CoverageTransaction,
  rearmV2Transaction,
  rollbackV1ToV2TransitionTransaction,
  executeV2RenewCohortOperation,
  computeWindowInventoryDigest,
} = require('./renewal-fence-v2.cjs');

function stableSha256(val) {
  return createHash('sha256').update(JSON.stringify(val), 'utf8').digest('hex');
}

function createOfflineFirestoreMirror(initialDocs) {
  const store = new Map();
  let tick = 1796000000;
  const nextTime = () => {
    tick += 1;
    return { seconds: tick, nanoseconds: 0 };
  };
  for (const [k, v] of Object.entries(initialDocs || {})) {
    store.set(k, { data: structuredClone(v), updateTime: nextTime() });
  }
  const doc = (path) => ({
    path,
    async get() {
      const rec = store.get(path);
      return rec
        ? { exists: true, ref: { path }, updateTime: rec.updateTime, data: () => structuredClone(rec.data) }
        : { exists: false, ref: { path }, updateTime: null, data: () => undefined };
    },
  });
  return {
    store,
    doc,
    async runTransaction(fn) {
      const staged = [];
      const tx = {
        async get(ref) {
          return ref.get();
        },
        set(ref, val, opts) {
          staged.push({ type: 'set', path: ref.path, val: structuredClone(val), opts });
        },
        create(ref, val) {
          assert.equal(store.has(ref.path), false, 'ALREADY_EXISTS:' + ref.path);
          staged.push({ type: 'set', path: ref.path, val: structuredClone(val) });
        },
      };
      const result = await fn(tx);
      for (const op of staged) {
        let nextData = op.val;
        if (op.opts && op.opts.merge && store.has(op.path)) {
          nextData = { ...structuredClone(store.get(op.path).data), ...op.val };
        }
        store.set(op.path, { data: nextData, updateTime: nextTime() });
      }
      return result;
    },
  };
}

function buildCohortMirrorFromEvidence(evidence, opts = {}) {
  assert.ok(evidence && typeof evidence === 'object', 'DRY_RUN_EVIDENCE_REQUIRED');
  const cohortId = evidence.cohortId || opts.cohortId || 'cohort-01';
  const coachId = evidence.coachId || opts.coachId || 'z82EDPvsCaabfMN3eGAP3rpxeMt1';
  const runtimeSha = opts.runtimeSha || 'a8a341f1939aed97d227214c0711f17c19a42458';
  const nowMs = opts.nowMs || Date.parse('2026-12-03T18:30:00Z');
  const startsAt = new Date(nowMs - 60000).toISOString().replace('.000Z', 'Z');
  const expiresAt = new Date(nowMs + 23 * 3600000).toISOString().replace('.000Z', 'Z');

  const expectedCount = Number(evidence.coverage && evidence.coverage.expected) ||
    (Array.isArray(evidence.members) ? evidence.members.length : 0);
  assert.ok(expectedCount >= 1 && expectedCount <= 10, 'DRY_RUN_INVALID_MEMBER_COUNT');

  const changedMap = new Map();
  for (const e of (evidence.entries || [])) {
    if (e && e.uid) changedMap.set(e.uid, e);
  }

  const docs = {};
  const memberIds = [];
  const oldWindows = {};
  const logBaselinesBefore = {};

  for (let i = 0; i < expectedCount; i++) {
    const srcMember = Array.isArray(evidence.members) ? evidence.members[i] : null;
    const entry = srcMember || (evidence.entries && evidence.entries[i]) || null;
    const uid = (srcMember && srcMember.uid) || (entry && entry.uid) || `dryrun-synthetic-client-${String(i + 1).padStart(2, '0')}`;
    const drift = changedMap.get(uid) || entry;
    const currentPlanId = (drift && drift.currentPlanId) || `dryrun-plan-cur-${cohortId}-${i + 1}`;
    const previousPlanId = (drift && drift.previousPlanId) || currentPlanId;
    const pid = `pid-${cohortId}-${i + 1}-01`;
    const pids = [pid];
    const pidsHash = C.computePidsHash(pids);

    memberIds.push(uid);
    docs['clients/' + uid] = {
      coachId,
      status: 'active',
      activePlanId: currentPlanId,
    };
    docs['plans/' + currentPlanId] = {
      clientId: uid,
      coachId,
      status: 'active',
      updatedAt: new Date(nowMs - 3600000).toISOString(),
      days: [{ dayName: 'D1', exercises: [{ name: 'Ex 1', prescriptionExerciseId: pid, sets: 3, reps: '8-10', weightKg: 60 }] }],
    };
    const rootLog = {
      planId: currentPlanId,
      currentWeek: 1,
      entries: { [`w1_d1_${pid}`]: { kg: 60, reps: 10, rir: 2, ics: 8, ts: nowMs - 7200000 } },
      exerciseHistory: { [pid]: [{ kg: 60, reps: 10, ts: nowMs - 7200000 }] },
      exerciseUnits: { [pid]: 'kg' },
      cardioLogs: [{ minutes: 20, modality: 'walk', ts: nowMs - 7200000 }],
    };
    const mesoLog = {
      planId: currentPlanId,
      currentWeek: 1,
      entries: { [`w1_d1_${pid}`]: { kg: 60, reps: 10, rir: 2, ics: 8, ts: nowMs - 7200000 } },
      exerciseHistory: { [pid]: [{ kg: 60, reps: 10, ts: nowMs - 7200000 }] },
      exerciseUnits: { [pid]: 'kg' },
      cardioLogs: [{ minutes: 20, modality: 'walk', ts: nowMs - 7200000 }],
    };
    docs['logs/' + uid] = rootLog;
    docs['logs/' + uid + '/mesos/' + currentPlanId] = mesoLog;
    logBaselinesBefore[uid] = {
      rootSha: stableSha256(rootLog),
      mesoPath: 'logs/' + uid + '/mesos/' + currentPlanId,
      mesoSha: stableSha256(mesoLog),
    };

    oldWindows[uid] = {
      uid,
      cohortId,
      schema: C.COHORT_SCHEMA,
      mode: 'NUMERIC_APPLY',
      operationId: evidence.operationId || `COACH3B-RECOVER-20261129-02-${cohortId}`,
      enabled: false,
      planId: previousPlanId,
      pids: ['old-' + pid],
      pidCount: 1,
      pidsHash: C.computePidsHash(['old-' + pid]),
      runtimeSha: '220b63f0fd04e492a0fee6e672816fc8108ba488',
      expiresAt: '2026-12-24T05:15:00Z',
    };
  }

  const prevV1Rel = {
    schema: 'vdsen-autonomous-release-v1',
    cohortId,
    operationId: evidence.operationId || `COACH3B-RECOVER-20261129-02-${cohortId}`,
    enabled: false,
    clientIds: memberIds,
  };
  const prevV1Num = {
    schema: C.COHORT_SCHEMA,
    mode: 'NUMERIC_APPLY',
    cohortId,
    operationId: evidence.operationId || `COACH3B-RECOVER-20261129-02-${cohortId}`,
    enabled: false,
    windows: oldWindows,
  };
  const prevV1CoachCohort = {
    enabled: false,
    cohortId,
    operationId: evidence.operationId || `COACH3B-RECOVER-20261129-02-${cohortId}`,
    clientIds: memberIds,
  };

  docs['releaseControl/autonomousProgression_cohort_' + cohortId] = prevV1Rel;
  docs['releaseControl/numericPilot_cohort_' + cohortId] = prevV1Num;
  docs['coaches/' + coachId] = {
    autoApplyCanary: { enabled: false, cohorts: { [cohortId]: prevV1CoachCohort } },
  };
  docs['releaseControl/autoCohortRenewalControl'] = { enabled: true, stopped: false };

  return {
    db: createOfflineFirestoreMirror(docs),
    cohortId,
    coachId,
    runtimeSha,
    nowMs,
    startsAt,
    expiresAt,
    memberIds,
    prevV1Rel,
    prevV1Num,
    prevV1CoachCohort,
    logBaselinesBefore,
  };
}

async function runV1ToV2DryRun(evidence, opts = {}) {
  const ctx = buildCohortMirrorFromEvidence(evidence, opts);
  const { db, cohortId, coachId, runtimeSha, nowMs, startsAt, expiresAt, memberIds, prevV1Rel, prevV1Num, prevV1CoachCohort, logBaselinesBefore } = ctx;
  const op1 = `DRYRUN-V1V2-${cohortId}-01`;
  const op2 = `DRYRUN-V2V2-${cohortId}-02`;

  // 1. Offline inventory proposal & independent evaluation
  const initialNumSnap = await db.doc('releaseControl/numericPilot_cohort_' + cohortId).get();
  const v1DocVersion = `${initialNumSnap.updateTime.seconds}:${String(initialNumSnap.updateTime.nanoseconds).padStart(9, '0')}`;
  const observedWindowIds = Object.keys(initialNumSnap.data().windows || {});
  const eval1 = evaluateIndependentWindowInventory({
    scope: { bindingVersion: 2, coachId, cohortId, operationId: op1, fenceGeneration: 1 },
    independentSource: { kind: 'FIRESTORE_TRANSACTION_MAP_KEYS', snapshotVersion: v1DocVersion, acquiredUnderTransaction: true, derivedFromKnownMembersOnly: false },
    observedWindowIds,
    releaseMembers: prevV1Rel.clientIds,
    coachMembers: prevV1CoachCohort.clientIds,
    v2ScopeMembers: memberIds,
  });
  assert.equal(eval1.status, 'EXACT_MATCH_UNATTESTED');
  assert.equal(eval1.orphanWindows.length, 0);
  assert.equal(eval1.omittedClients.length, 0);
  assert.equal(eval1.membershipDrift.length, 0);

  // 2. Create V2 request (starts PARTIAL)
  const worker = { runId: '123', actor: 'synthetic-coach' };
  const lockPath = 'releaseControl/numericPilotGlobalLock';
  const req1 = await createV2Request(db, {
    coachId, cohortId, operationId: op1, runtimeSha, startsAt, expiresAt,
    acquireLock: true, directExecution: worker, members: memberIds.map(uid => ({ uid })), clock: () => nowMs,
  });
  assert.equal(req1.status, 'REQUESTED');
  assert.equal(req1.coverageStatus, 'PARTIAL');
  assert.equal(req1.fenceGeneration, 1);

  // 3. Fail-closed verification: PARTIAL cannot execute V2 & unverified V1 cannot rearm
  await assert.rejects(
    executeV2RenewCohortOperation({
      db, coachId, cohortId, operationId: op1, generation: 1, v2ProtectedWorkflowEnabled: true,
    }),
    /V2_EXACT_COVERAGE_REQUIRED/
  );
  const savedOp1 = structuredClone(db.store.get('releaseControl/numericPilot/operations/' + op1).data);
  const unverified = db.store.get('releaseControl/numericPilot/operations/' + op1).data;
  unverified.status = 'REARMING';
  unverified.promotion = { schema: 'vdsen-renewal-promotion-v2', state: 'PROMOTED', forward: null, rollback: null, operationId: op1,
    cohortId, coachUid: coachId, generation: 1, attemptId: req1.dispatchClaim.attemptId };
  db.store.get(lockPath).data.status = 'PROMOTING';
  await assert.rejects(
    rearmV2Transaction(db, {
      coachId, cohortId, operationId: op1, generation: 1, dispatchClaim: req1.dispatchClaim,
      windows: Object.values(savedOp1.windows),
      clock: () => nowMs,
    }),
    /V2_EXISTING_WINDOWS_REQUIRE_TRANSITION/
  );
  db.store.get('releaseControl/numericPilot/operations/' + op1).data = savedOp1;
  db.store.get(lockPath).data.status = 'REQUESTED';

  // 4. Upgrade coverage PARTIAL -> EXACT without writing premature windowInventory on V1 doc
  const custody1 = {
    schema: 't890-encrypted-custody-receipt-v1',
    acquiredUnderTransaction: true,
    source: 'T890_PROTECTED_DIAGNOSTIC',
    simulated: true,
    admissibleAsProductionEvidence: false,
    ciphertextSha256: opts.ciphertextSha256 || 'a'.repeat(64),
    recipientFingerprint: '6d655276889086d5',
    artifactPath: 'scoped-plan-drift.json.age',
    createdAt: new Date(nowMs).toISOString(),
    coachId,
    cohortId,
    operationId: op1,
    snapshotVersion: v1DocVersion,
    windowsDigest: eval1.proposal.digest,
  };
  await assert.rejects(
    verifyAndUpgradeV2CoverageTransaction(db, {
      coachId, cohortId, operationId: op1, dispatchClaim: req1.dispatchClaim, expectedDocVersion: v1DocVersion, custodyReceipt: custody1, clock: () => nowMs,
    }),
    /T890_SIMULATED_RECEIPT_REJECTED/
  );
  const upgraded = await verifyAndUpgradeV2CoverageTransaction(db, {
    coachId, cohortId, operationId: op1, dispatchClaim: req1.dispatchClaim, expectedDocVersion: v1DocVersion, custodyReceipt: custody1, clock: () => nowMs, allowSimulated: true,
  });
  assert.equal(upgraded.status, 'EXACT_VERIFIED');
  assert.equal(upgraded.transitionFromV1, true);
  assert.equal(Boolean(db.store.get('releaseControl/numericPilot_cohort_' + cohortId).data.windowInventory), false);

  // Complete simulated alias jobs, keyed to the durable request.
  const simulatedProvider = previous => {
    let alias = previous, job = null;
    return { currentAlias: async () => alias, readJob: async () => job,
      readJobById: async id => job?.jobId === id ? job : null,
      async post(type, toDeploymentId) {
        const jobId = 'simulated-dry-run-' + type;
        job = { jobId, type, fromDeploymentId: alias, toDeploymentId, requestedAt: nowMs + 1001, jobStatus: 'succeeded' };
        alias = toDeploymentId;
        return { httpStatus: 201, jobId };
      } };
  };

  // 5. Execute atomic V1 -> V2 renewal
  const exec1 = await executeV2RenewCohortOperation({
    db, coachId, cohortId, operationId: op1, generation: 1, dispatchClaim: req1.dispatchClaim, clock: () => nowMs,
    v2ProtectedWorkflowEnabled: true,
    allowSimulated: true,
    coverageEvidence: {
      schema: 'vdsen-exact-coverage-evidence-v1',
      transitionMode: 'V1_TO_V2_ATOMIC',
      writerParityVerified: true,
      independentSource: {
        kind: 'FIRESTORE_TRANSACTION_MAP_KEYS',
        snapshotVersion: v1DocVersion,
        acquiredUnderTransaction: true,
        derivedFromKnownMembersOnly: false,
      },
      custodyReceipt: custody1,
    },
    buildCandidate: async () => ({ deploymentId: 'dpl_DryRunV20001', previousDeploymentId: 'dpl_DryRunOff001', previousRuntimeSha: 'b'.repeat(40) }),
    probeCandidate: async ({ deploymentId, windows }) => ({
      deploymentId,
      runtimeSha,
      bindingVersion: 2,
      v2ContractConsistent: true,
      fenceGeneration: 1,
      v2WindowsDigest: require('../../api/_planActivationSync.js').computeServedCohortDigestV2(windows),
    }),
    provider: simulatedProvider('dpl_DryRunOff001'),
    verifyPromotion: async ({ deploymentId }) => ({
      promoted: true,
      productionAliasDeploymentId: deploymentId,
      verifiedPublicPaths: 2,
    }),
  });
  assert.equal(exec1.status, 'RENEWED_VERIFIED');
  const armedV2 = db.store.get('releaseControl/numericPilot_cohort_' + cohortId).data;
  assert.equal(armedV2.bindingVersion, 2);
  assert.equal(armedV2.fenceGeneration, 1);
  assert.equal(armedV2.windowInventory.digest, computeWindowInventoryDigest({ coachId, cohortId, operationId: op1, fenceGeneration: 1 }, memberIds));

  // 6. Verify subsequent V2 -> V2 renewal (generation 1 -> 2) works cleanly
  // Close fences first (simulating STOP before next renewal)
  db.store.get('releaseControl/autonomousProgression_cohort_' + cohortId).data.enabled = false;
  db.store.get('releaseControl/numericPilot_cohort_' + cohortId).data.enabled = false;
  db.store.get('coaches/' + coachId).data.autoApplyCanary.cohorts[cohortId].enabled = false;

  const v2NumSnap = await db.doc('releaseControl/numericPilot_cohort_' + cohortId).get();
  const v2DocVersion = `${v2NumSnap.updateTime.seconds}:${String(v2NumSnap.updateTime.nanoseconds).padStart(9, '0')}`;
  const req2 = await createV2Request(db, {
    coachId, cohortId, operationId: op2, runtimeSha, startsAt, expiresAt,
    acquireLock: true, directExecution: worker, previousFenceGeneration: 1, members: memberIds.map(uid => ({ uid })), clock: () => nowMs + 1000,
  });
  assert.equal(req2.fenceGeneration, 2);

  const custody2 = {
    ...custody1,
    operationId: op2,
    snapshotVersion: v2DocVersion,
    windowsDigest: computeWindowInventoryDigest({ coachId, cohortId, operationId: op2, fenceGeneration: 2 }, memberIds),
  };
  await verifyAndUpgradeV2CoverageTransaction(db, {
    coachId, cohortId, operationId: op2, dispatchClaim: req2.dispatchClaim, expectedDocVersion: v2DocVersion, custodyReceipt: custody2, clock: () => nowMs + 1000, allowSimulated: true,
  });
  const exec2 = await executeV2RenewCohortOperation({
    db, coachId, cohortId, operationId: op2, generation: 2, dispatchClaim: req2.dispatchClaim, clock: () => nowMs + 1000,
    v2ProtectedWorkflowEnabled: true,
    allowSimulated: true,
    coverageEvidence: {
      schema: 'vdsen-exact-coverage-evidence-v1',
      writerParityVerified: true,
      independentSource: { kind: 'FIRESTORE_TRANSACTION_MAP_KEYS', snapshotVersion: v2DocVersion, acquiredUnderTransaction: true, derivedFromKnownMembersOnly: false },
      custodyReceipt: custody2,
    },
    buildCandidate: async () => ({ deploymentId: 'dpl_DryRunV20002', previousDeploymentId: 'dpl_DryRunV20001', previousRuntimeSha: runtimeSha }),
    probeCandidate: async ({ deploymentId, windows }) => ({
      deploymentId, runtimeSha, bindingVersion: 2, v2ContractConsistent: true, fenceGeneration: 2,
      v2WindowsDigest: require('../../api/_planActivationSync.js').computeServedCohortDigestV2(windows),
    }),
    provider: simulatedProvider('dpl_DryRunV20001'),
    verifyPromotion: async ({ deploymentId }) => ({ promoted: true, productionAliasDeploymentId: deploymentId, verifiedPublicPaths: 2 }),
  });
  assert.equal(exec2.status, 'RENEWED_VERIFIED');
  assert.equal(db.store.get('releaseControl/numericPilot_cohort_' + cohortId).data.fenceGeneration, 2);

  // 7. Rollback V2 -> closed V1 and verify 100% logbook preservation
  const postV2Snap = await db.doc('releaseControl/numericPilot_cohort_' + cohortId).get();
  const postV2Version = `${postV2Snap.updateTime.seconds}:${String(postV2Snap.updateTime.nanoseconds).padStart(9, '0')}`;
  const rb = await rollbackV1ToV2TransitionTransaction(db, {
    coachId, cohortId, expectedDocVersion: postV2Version,
    previousV1NumDoc: prevV1Num, previousV1RelDoc: prevV1Rel, previousV1CoachCohort: prevV1CoachCohort,
  });
  assert.equal(rb.rolledBack, true);
  assert.equal(rb.bindingVersion, 1);

  for (const uid of memberIds) {
    const before = logBaselinesBefore[uid];
    const rootAfter = db.store.get('logs/' + uid).data;
    const mesoAfter = db.store.get(before.mesoPath).data;
    assert.equal(stableSha256(rootAfter), before.rootSha);
    assert.equal(stableSha256(mesoAfter), before.mesoSha);
  }

  return {
    schema: 'vdsen-v1-to-v2-dry-run-v1',
    status: 'SIMULATED_MIRROR_DRY_RUN_PASS',
    classification: 'SIMULATED_MECHANISM_TEST_ONLY',
    admissibleAsProductionEvidence: false,
    attestationsSimulated: true,
    attestationsReal: false,
    productionLogbookIntegrityVerified: false,
    cohortId,
    memberCount: memberIds.length,
    numericApplyEnabled: false,
    circularDependencyEliminated: true,
    prematureInventoryWriteBlocked: false,
    failClosedChecks: ['V2_EXACT_COVERAGE_REQUIRED', 'V2_EXISTING_WINDOWS_REQUIRE_TRANSITION', 'T890_SIMULATED_RECEIPT_REJECTED'],
    v1ToV2AtomicStatus: exec1.status,
    v2ToV2Gen2Status: exec2.status,
    rollbackStatus: rb.rolledBack ? 'RESTORED_V1_CLOSED' : 'FAILED',
    simulatedMirrorLogbookBitForBitPreserved: memberIds.length,
    evidenceClassification: {
      acquiredProductionEvidence: ['cohortId', 'memberCount', 'reverseMembershipStatus', 'changedPlanIds'],
      syntheticMirrorData: ['prescriptions', 'pids', 'logbooks', 'docVersions', 'windows', 'custodyReceipt', 'vercelResponses'],
    },
  };
}

module.exports = {
  createOfflineFirestoreMirror,
  buildCohortMirrorFromEvidence,
  runV1ToV2DryRun,
};
