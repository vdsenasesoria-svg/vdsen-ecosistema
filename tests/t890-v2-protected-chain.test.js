'use strict';
const { aliasProvider } = require('./helpers/renewal-alias-provider.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../api/_numericPilotContract.js');
const executor = require('../api/_autonomousProgression.js');
const { buildServedCohortProbePayload, computeServedCohortDigestV2 } = require('../api/_planActivationSync.js');
const {
  createV2Request,
  promoteQueuedV2Request,
  rearmV2Transaction,
  finalizeV2RenewalTransaction,
  executeV2RenewCohortOperation,
  runProtectedV2RenewWorkflow,
  computeWindowInventoryDigest,
} = require('../scripts/pilot/renewal-fence-v2.cjs');
const { fixture, fakeDb } = require('./helpers/t890-v2-fence-fixture.js');

const opPath = 'releaseControl/numericPilot/operations/operation-1';

function buildAttestation(op, windows, overrides = {}) {
  return {
    schema: 'vdsen-v2-runtime-attestation-v1',
    deploymentId: 'dpl_prod123',
    productionAliasDeploymentId: 'dpl_prod123',
    promoted: true,
    verifiedPublicPaths: 46,
    runtimeSha: op.runtimeSha,
    cohortId: op.cohortId,
    operationId: op.operationId,
    bindingVersion: 2,
    fenceGeneration: op.fenceGeneration,
    v2ContractConsistent: true,
    windowCount: windows.length,
    v2WindowsDigest: computeServedCohortDigestV2(windows),
    attestedAt: '2026-01-01T12:05:00Z',
    ...overrides,
  };
}

test('createV2Request derives PIDs authoritatively, rejects forged PIDs, and supports QUEUED -> REQUESTED promotion', async () => {
  const f = fixture();
  delete f.docs[opPath];
  delete f.docs['releaseControl/numericPilotGlobalLock'];
  const db = fakeDb(f.docs);
  const clock = f.input.clock;
  const w0 = f.input.windows[0];

  // Forged browser PIDs must be rejected
  await assert.rejects(createV2Request(db, {
    coachId: 'coach', cohortId: 'cohort-01', operationId: 'operation-1',
    runtimeSha: w0.runtimeSha, startsAt: w0.startsAt, expiresAt: w0.expiresAt,
    clock, acquireLock: true, members: [{ uid: 'client', pids: ['forged-pid'] }],
  }), /V2_REQUEST_PIDS_MISMATCH/);

  // Omitting member.pids derives them authoritatively from the live plan inside the transaction
  const req1 = await createV2Request(db, {
    coachId: 'coach', cohortId: 'cohort-01', operationId: 'operation-1',
    runtimeSha: w0.runtimeSha, startsAt: w0.startsAt, expiresAt: w0.expiresAt,
    clock, acquireLock: true, members: [{ uid: 'client' }],
  });
  assert.equal(req1.status, 'REQUESTED');
  assert.equal(req1.fenceGeneration, 1);
  assert.equal(db.docs['releaseControl/numericPilotGlobalLock'].activeOperationId, 'operation-1');

  // Second request while lock is held queues cleanly without touching active operation
  const req2 = await createV2Request(db, {
    coachId: 'coach', cohortId: 'cohort-01', operationId: 'operation-2',
    runtimeSha: w0.runtimeSha, startsAt: w0.startsAt, expiresAt: w0.expiresAt,
    clock, allowQueue: true, members: [{ uid: 'client' }],
  });
  assert.equal(req2.status, 'QUEUED');
  assert.equal(db.docs['releaseControl/numericPilot/operations/operation-2'].status, 'QUEUED');
  assert.equal(db.docs['releaseControl/numericPilot/operations/operation-2'].queuedBehindOperationId, 'operation-1');
  assert.equal(db.docs['releaseControl/numericPilotGlobalLock'].pendingQueue.length, 1);

  // Release lock and promote QUEUED -> REQUESTED with fresh monotonic generation
  db.docs['releaseControl/numericPilotGlobalLock'].activeOperationId = null;
  db.docs['releaseControl/numericPilotGlobalLock'].status = 'RENEWED_VERIFIED';
  const promoted = await promoteQueuedV2Request(db, { coachId: 'coach', operationId: 'operation-2', clock });
  assert.equal(promoted.status, 'REQUESTED');
  assert.equal(promoted.fenceGeneration, 2);
  assert.equal(db.docs['releaseControl/numericPilot/operations/operation-2'].status, 'REQUESTED');
  assert.equal(db.docs['releaseControl/numericPilot/operations/operation-2'].fenceGeneration, 2);
  assert.equal(db.docs['releaseControl/numericPilotGlobalLock'].pendingQueue.length, 0);
});

test('buildServedCohortProbePayload emits V2 contract fields and fails closed on mixed V1/V2 shards', () => {
  const f = fixture();
  const w = f.input.windows[0];
  const ok = buildServedCohortProbePayload({
    VERCEL_DEPLOYMENT_ID: 'dpl_prod123',
    VDSEN_NUMERIC_PILOT_RUNTIME_SHA: w.runtimeSha,
    VDSEN_NUMERIC_COHORT_1: JSON.stringify([w]),
  }, 'cohort-01');
  assert.equal(ok.bindingVersion, 2);
  assert.equal(ok.v2ContractConsistent, true);
  assert.equal(ok.fenceGeneration, 1);
  assert.equal(ok.v2WindowsDigest, computeServedCohortDigestV2([w]));

  const mixed = buildServedCohortProbePayload({
    VERCEL_DEPLOYMENT_ID: 'dpl_prod123',
    VDSEN_NUMERIC_PILOT_RUNTIME_SHA: w.runtimeSha,
    VDSEN_NUMERIC_COHORT_1: JSON.stringify([w, { ...w, uid: 'client2', schema: C.COHORT_SCHEMA, bindingVersion: undefined }]),
  }, 'cohort-01');
  assert.equal(mixed.bindingVersion, 2);
  assert.equal(mixed.v2ContractConsistent, false);
  assert.equal(mixed.v2WindowsDigest, null);
});

test('finalizeV2RenewalTransaction enforces runtime attestation, prescription stability, and unlocks on RENEWED_VERIFIED', async () => {
  const f = fixture();
  const db = fakeDb(f.docs);
  await rearmV2Transaction(db, f.input);
  const op = db.docs[opPath];
  const windows = [op.windows.client];
  const validAtt = buildAttestation(op, windows);

  // Preview deployment (not promoted to production alias) must be rejected
  await assert.rejects(finalizeV2RenewalTransaction(db, {
    ...f.input, attestation: { ...validAtt, productionAliasDeploymentId: 'dpl_other' },
  }), /V2_ATTESTATION_NOT_PROMOTED_TO_ALIAS/);
  assert.equal(db.docs[opPath].renewalStatus, 'REARMED_UNVERIFIED');

  // Prescription edit keeping the SAME planId must fail closed before finalization
  const mutatedDb = fakeDb(structuredClone(db.docs));
  mutatedDb.docs['plans/plan'] = {
    coachId: 'coach', clientId: 'client',
    days: [{ exercises: [{ prescriptionExerciseId: 'pid1', sets: [{ repsTarget: 12 }] }] }],
  };
  await assert.rejects(finalizeV2RenewalTransaction(mutatedDb, {
    ...f.input, attestation: validAtt,
  }), /V2_FINALIZE_BINDING_REJECTED:PLAN_BINDING_MISMATCH/);

  // Legitimate finalization succeeds and leaves plans/logs untouched
  const beforePlan = structuredClone(db.docs['plans/plan']);
  const beforeLog = structuredClone(db.docs['logs/client']);
  const lock = db.docs['releaseControl/numericPilotGlobalLock'];
  lock.pendingQueue = [];
  const res = await finalizeV2RenewalTransaction(db, { ...f.input, attestation: validAtt });
  assert.equal(res.status, 'RENEWED_VERIFIED');
  assert.equal(db.docs[opPath].renewalStatus, 'RENEWED_VERIFIED');
  assert.deepEqual(db.docs['releaseControl/numericPilotGlobalLock'], { ...lock, status: 'IDLE', activeOperationId: null,
    leaseExpiresAt: null, lastCompletedOperationId: f.input.operationId, lastFinalState: 'RENEWED_VERIFIED',
    version: f.input.generation, releasedAt: db.docs[opPath].finalizedAt, updatedAt: db.docs[opPath].finalizedAt });
  assert.deepEqual(db.docs['plans/plan'], beforePlan);
  assert.deepEqual(db.docs['logs/client'], beforeLog);

  // Re-finalizing an already verified operation fails closed
  await assert.rejects(finalizeV2RenewalTransaction(db, { ...f.input, attestation: validAtt }), /V2_FINALIZE_OPERATION_NOT_REARMED/);
});

test('executeV2RenewCohortOperation blocks PARTIAL, bare EXACT, disabled workflow, and rolls back on post-promotion failure', async () => {
  const f = fixture();
  await assert.rejects(runProtectedV2RenewWorkflow({
    env: {}, db: fakeDb(f.docs), coachId: 'coach', cohortId: 'cohort-01', operationId: 'operation-1', generation: 1,
  }), /V2_PROTECTED_WORKFLOW_DISABLED/);

  f.docs[opPath].status = 'REQUESTED';
  delete f.docs[opPath].promotion;
  f.docs['releaseControl/numericPilotGlobalLock'].status = 'REQUESTED';
  f.docs[opPath].coverageStatus = 'PARTIAL';
  f.docs[opPath].exactCoverageVerified = false;
  const dbPartial = fakeDb(f.docs);
  await assert.rejects(executeV2RenewCohortOperation({
    db: dbPartial, coachId: 'coach', cohortId: 'cohort-01', operationId: 'operation-1', generation: 1,
    clock: f.input.clock, v2ProtectedWorkflowEnabled: true,
  }), /V2_EXACT_COVERAGE_REQUIRED/);

  f.docs[opPath].coverageStatus = 'EXACT';
  f.docs[opPath].exactCoverageVerified = true;
  await assert.rejects(executeV2RenewCohortOperation({
    db: fakeDb(f.docs), coachId: 'coach', cohortId: 'cohort-01', operationId: 'operation-1', generation: 1,
    clock: f.input.clock, v2ProtectedWorkflowEnabled: true,
  }), /V2_COVERAGE_EVIDENCE_UNVERIFIED/);

  const invDigest = computeWindowInventoryDigest({ coachId: 'coach', cohortId: 'cohort-01', operationId: 'operation-1', fenceGeneration: 1 }, ['client']);
  f.docs['releaseControl/numericPilot_cohort_cohort-01'].windows = { client: f.input.windows[0] };
  f.docs['releaseControl/numericPilot_cohort_cohort-01'].windowInventory = {
    schema: 'vdsen-window-inventory-v1', bindingVersion: 2, coachId: 'coach', cohortId: 'cohort-01',
    operationId: 'operation-1', fenceGeneration: 1, windowIds: ['client'], digest: invDigest,
  };
  f.docs['releaseControl/autonomousProgression_cohort_cohort-01'].clientIds = ['client'];
  f.docs['coaches/coach'].autoApplyCanary.cohorts = { 'cohort-01': { enabled: false, clientIds: ['client'] } };
  const coverageEvidence = {
    schema: 'vdsen-exact-coverage-evidence-v1',
    writerParityVerified: true,
    independentSource: { acquiredUnderTransaction: true, derivedFromKnownMembersOnly: false, snapshotVersion: '100:000000000' },
    custodyReceipt: {
      schema: 't890-encrypted-custody-receipt-v1', acquiredUnderTransaction: true, source: 'T890_PROTECTED_DIAGNOSTIC',
      snapshotVersion: '100:000000000',
      windowsDigest: require('../scripts/pilot/renewal-fence-v2.cjs').computeWindowInventoryDigest({ coachId: 'coach', cohortId: 'cohort-01', operationId: 'operation-1', fenceGeneration: 1 }, ['client']),
      ciphertextSha256: 'c'.repeat(64), recipientFingerprint: 'FINGERPRINT_T890', artifactPath: 'custody/op1.age',
      coachId: 'coach', cohortId: 'cohort-01', operationId: 'operation-1', createdAt: '2026-12-03T00:00:00Z',
    },
  };
  const dbRollback = fakeDb(f.docs);
  let reverted = false, alias = 'dpl_prev0';
  const provider = aliasProvider({ clock: f.input.clock, getAlias: () => alias, setAlias: id => { alias = id; },
    onPromote: async ({ deploymentId }) => {
      alias = deploymentId;
      dbRollback.docs['releaseControl/numericPilot_cohort_cohort-01'].windows = {};
      dbRollback.docs['plans/plan'] = {
        coachId: 'coach', clientId: 'client',
        days: [{ exercises: [{ prescriptionExerciseId: 'pid1', sets: [{ repsTarget: 15 }] }] }],
      };
    },
    onRollback: async ({ previousDeploymentId }) => { reverted = true; alias = previousDeploymentId; },
  });
  await assert.rejects(executeV2RenewCohortOperation({
    db: dbRollback, coachId: 'coach', cohortId: 'cohort-01', operationId: 'operation-1', generation: 1,
    clock: f.input.clock, dispatchClaim: f.input.dispatchClaim, v2ProtectedWorkflowEnabled: true, coverageEvidence, provider, verifyPromotion: provider.verifyPromotion,
    buildCandidate: async () => ({ deploymentId: 'dpl_cand1', previousDeploymentId: 'dpl_prev0', previousRuntimeSha: 'b'.repeat(40) }),
    probeCandidate: async ({ deploymentId, windows }) => ({
      deploymentId, runtimeSha: f.input.windows[0].runtimeSha, bindingVersion: 2,
      v2ContractConsistent: true, fenceGeneration: 1, v2WindowsDigest: computeServedCohortDigestV2(windows),
    }),
  }), /PLAN_BINDING_MISMATCH/);
  assert.equal(reverted, true);
  assert.equal(dbRollback.docs['releaseControl/numericPilot_cohort_cohort-01'].enabled, false);
  assert.equal(dbRollback.docs[opPath].status, 'ROLLED_BACK_VERIFIED');
});

test('real consumer enforces V2 attestation, populated logs, generation, anti-downgrade, and NUMERIC_APPLY_ENABLED=false', async () => {
  const now = Math.floor(Date.now() / 1000) * 1000;
  const iso = n => new Date(n).toISOString().replace('.000Z', 'Z');
  const f = fixture();
  const wLive = { ...f.input.windows[0], startsAt: iso(now - 60000), expiresAt: iso(now + 3600000) };
  f.input.windows = [wLive];
  f.input.clock = () => now;
  f.docs['releaseControl/numericPilotGlobalLock'].leaseExpiresAt = iso(now + 3600000);
  f.docs[opPath].windows.client = wLive;
  const popLog = { planId: 'plan', currentWeek: 2, entries: { log_2_0_0_s0: { reps: 10 } }, exerciseHistory: {}, exerciseUnits: {},
    progressionApplications: { rec1: { state: 'PENDING', prescriptionExerciseId: 'pid1' } } };
  f.docs['logs/client'] = structuredClone(popLog);
  f.docs['logs/client/mesos/plan'] = structuredClone(popLog);
  const db = fakeDb(f.docs);
  await rearmV2Transaction(db, f.input);
  const op = db.docs[opPath];
  await finalizeV2RenewalTransaction(db, { ...f.input, attestation: buildAttestation(op, [op.windows.client]) });

  const envBackup = {
    AUTONOMOUS_PROGRESSION_ENABLED: process.env.AUTONOMOUS_PROGRESSION_ENABLED,
    AUTONOMOUS_PROGRESSION_NUMERIC_APPLY_ENABLED: process.env.AUTONOMOUS_PROGRESSION_NUMERIC_APPLY_ENABLED,
    VDSEN_NUMERIC_PILOT_ENABLED: process.env.VDSEN_NUMERIC_PILOT_ENABLED,
    VDSEN_NUMERIC_PILOT_RUNTIME_SHA: process.env.VDSEN_NUMERIC_PILOT_RUNTIME_SHA,
    VDSEN_NUMERIC_COHORT_1: process.env.VDSEN_NUMERIC_COHORT_1,
    CRON_SECRET: process.env.CRON_SECRET,
  };
  const makeAdminDb = (docsMap) => {
    const ref = path => ({
      path,
      collection: name => col(path + '/' + name),
      get: async () => ({ exists: !!docsMap[path], data: () => structuredClone(docsMap[path]), updateTime: { seconds: 100, nanoseconds: 0 } }),
    });
    const col = path => ({ doc: id => ref(path + '/' + id) });
    return {
      collection: col,
      async runTransaction(fn) {
        return fn({
          get: async r => ({ exists: !!docsMap[r.path], data: () => structuredClone(docsMap[r.path]), updateTime: { seconds: 100, nanoseconds: 0 } }),
          set: (r, val) => { docsMap[r.path] = structuredClone(val); },
        });
      },
    };
  };

  try {
    process.env.AUTONOMOUS_PROGRESSION_ENABLED = 'true';
    process.env.VDSEN_NUMERIC_PILOT_ENABLED = 'true';
    process.env.VDSEN_NUMERIC_PILOT_RUNTIME_SHA = f.input.windows[0].runtimeSha;
    process.env.VDSEN_NUMERIC_COHORT_1 = JSON.stringify([f.input.windows[0]]);
    delete process.env.CRON_SECRET;

    // 1. Numeric Apply GLOBAL OFF blocks application even with valid V2 verification
    process.env.AUTONOMOUS_PROGRESSION_NUMERIC_APPLY_ENABLED = 'false';
    const offRes = await executor.applyPending(makeAdminDb(structuredClone(db.docs)), 'client', 'plan', () => iso(now));
    assert.deepEqual(offRes, []);
    const procOff = await executor.processProgression({
      db: makeAdminDb(structuredClone(db.docs)), clientId: 'client', planId: 'plan',
      enabled: true, numericApplyEnabled: false, enforceActiveEligibility: true, clock: () => iso(now),
    });
    assert.deepEqual(procOff.applied, []);

    // 2. Stale fenceGeneration in runtime window is rejected
    process.env.AUTONOMOUS_PROGRESSION_NUMERIC_APPLY_ENABLED = 'true';
    process.env.VDSEN_NUMERIC_COHORT_1 = JSON.stringify([{ ...f.input.windows[0], fenceGeneration: 99 }]);
    const staleGen = await executor.materialize(makeAdminDb(structuredClone(db.docs)), 'client', 'plan', () => iso(now));
    assert.equal(staleGen.status, 'OUT_OF_NUMERIC_PILOT');

    // 3. Downgrade attempt (V1 runtime window against V2 fence) is rejected
    const v1Win = { ...f.input.windows[0], schema: C.COHORT_SCHEMA };
    delete v1Win.bindingVersion;
    process.env.VDSEN_NUMERIC_COHORT_1 = JSON.stringify([v1Win]);
    const downgrade = await executor.materialize(makeAdminDb(structuredClone(db.docs)), 'client', 'plan', () => iso(now));
    assert.equal(downgrade.status, 'OUT_OF_NUMERIC_PILOT');

    // 4. Valid V2 + runtimeAttestation + populated logs passes consumer validation
    process.env.VDSEN_NUMERIC_COHORT_1 = JSON.stringify([f.input.windows[0]]);
    const okMat = await executor.materialize(makeAdminDb(structuredClone(db.docs)), 'client', 'plan', () => iso(now));
    assert.notEqual(okMat.status, 'OUT_OF_NUMERIC_PILOT');
  } finally {
    for (const [k, v] of Object.entries(envBackup)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('reconciling a completed lock requires the exact protected approval and switches OFF', () => {
  const { invocation } = require('../scripts/pilot/numeric-pilot-ops.cjs');
  const sha = 'a'.repeat(40), operationId = 'operation-1';
  const env = {
    GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'vdsenasesoria-svg/vdsen-ecosistema',
    GITHUB_REF: 'refs/heads/codex/client-app-next', GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: sha,
    INPUT_RUNTIME: sha, INPUT_OPERATION: operationId, INPUT_UID: 'COHORT:cohort-01',
    VDSEN_V2_LOCK_RECONCILIATION_APPROVAL: sha + ':' + operationId,
    VDSEN_NUMERIC_PILOT_RELEASE_ENABLED: 'false', VDSEN_AUTO_COHORT_RENEWAL_WORKFLOW_ENABLED: 'false',
    VDSEN_V2_PROTECTED_RENEWAL_ENABLED: 'false',
  };
  assert.equal(invocation(env, 'reconcile-v2-lock').authorized, true);
  assert.throws(() => invocation({ ...env, INPUT_OPERATION: 'other-op' }, 'reconcile-v2-lock'), /V2_LOCK_RECONCILE_NOT_APPROVED/);
  assert.throws(() => invocation({ ...env, INPUT_RUNTIME: 'b'.repeat(40) }, 'reconcile-v2-lock'), /V2_LOCK_RECONCILE_SHA_MISMATCH/);
  assert.throws(() => invocation({ ...env, VDSEN_AUTO_COHORT_RENEWAL_WORKFLOW_ENABLED: 'true' }, 'reconcile-v2-lock'), /V2_LOCK_RECONCILE_REQUIRES_OFF/);
});
