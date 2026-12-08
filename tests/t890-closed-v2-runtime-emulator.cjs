'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const C = require('../api/_numericPilotContract.js');
const { buildServedCohortProbePayload } = require('../api/_planActivationSync.js');
const { computeWindowInventoryDigest } = require('../scripts/pilot/renewal-fence-v2.cjs');
const { prepareFleetRuntime } = require('../scripts/pilot/numeric-cohort-ops.cjs');
const { PROTECTED_RECOVERY_BASELINE: known } = require('../scripts/pilot/closed-v2-recovery-evidence.cjs');

test('closed V2 stage, authorized promote and rollback preserve Firestore state', { timeout: 30000 }, async () => {
  const projectId = process.env.GCLOUD_PROJECT;
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  assert.match(projectId || '', /^demo-/);
  assert.match(host || '', /^127\.0\.0\.1:\d+$/);
  // Recovery scans the full fleet. Legacy suites share the emulator's default database.
  const databaseId = 'closed-v2-runtime-fixture';
  const firestoreApp = initializeApp({ projectId }, databaseId);
  const db = getFirestore(firestoreApp, databaseId);
  const state = { production_deployment: 'dpl_baseline', runtime_sha: 'a'.repeat(40) };
  const runtimeSha = 'b'.repeat(40);
  const operationId = 'package-run-01';
  const projectIdVercel = 'prj_ZHTPi2U4f8cgpL9YpAi86bVX3FRN';
  const teamId = 'team_VZc5H7Q1DBIJ3g0mwrSBz1o8';
  const coachId = 'emu-closed-v2-coach', uid = 'emu-closed-v2-client', cohortId = 'cohort-19';
  const planId = 'emu-closed-v2-plan', pid = 'emu-closed-v2-pid';
  const plan = {
    coachId, clientId: uid, status: 'active', updatedAt: '2026-01-01T00:00:00Z',
    days: [{ dayIndex: 0, exercises: [{ prescriptionExerciseId: pid, sets: [{ repsTarget: 8 }] }] }],
  };
  const planContentHash = C.computeTrainingPrescriptionHash(plan);
  const inventoryScope = { coachId, cohortId, operationId: 'historical-closed-v2-op', fenceGeneration: 3 };
  const window = {
    ...inventoryScope, schema: C.COHORT_SCHEMA_V2, mode: 'NUMERIC_APPLY', bindingVersion: 2, enabled: true,
    uid, planId, planContentHash, planVersion: 'training-sha256-v1:' + planContentHash,
    pids: [pid], pidsHash: C.computePidsHash([pid]), pidCount: 1, runtimeSha: state.runtime_sha,
    startsAt: '2026-01-01T00:00:00Z', expiresAt: '2026-01-02T00:00:00Z',
  };
  const fence = {
    ...inventoryScope, clientIds: [uid], bindingVersion: 2, enabled: false, expiresAt: window.expiresAt,
  };
  const log = { planId, currentWeek: 1, entries: { log_1_0_0_s0: { reps: 8, carga: 40 } } };
  const documents = {
    ['clients/' + uid]: { coachId, status: 'active', activePlanId: planId },
    ['plans/' + planId]: plan,
    ['logs/' + uid]: log,
    ['logs/' + uid + '/mesos/' + planId]: log,
    ['releaseControl/autonomousProgression_cohort_' + cohortId]: fence,
    ['releaseControl/numericPilot_cohort_' + cohortId]: {
      ...fence, windows: { [uid]: window }, windowInventory: {
        ...inventoryScope, bindingVersion: 2, schema: 'vdsen-window-inventory-v1',
        windowIds: [uid], digest: computeWindowInventoryDigest(inventoryScope, [uid]),
      },
    },
    ['coaches/' + coachId]: { autoApplyCanary: { enabled: false, cohorts: {
      [cohortId]: { ...fence, prescriptionExerciseIds: [pid] },
    } } },
    'releaseControl/numericPilotGlobalLock': { status: 'IDLE', activeOperationId: null, pendingQueue: [] },
  };
  const deploymentId = 'dpl_verified';
  let alias = state.production_deployment;
  let staged, saved, badDigest = false, extraWindow = false, guardOn = false, failSmoke = false, promotions = 0, rollbacks = 0;
  const consumed = new Set();
  const env = {};
  const recoveryDeployment = { id: known.deployment, projectId: projectIdVercel, teamId, readyState: 'READY',
    target: 'production', url: 'private-test-closed-baseline.vercel.app', meta: { githubCommitSha: known.runtimeSha,
      vdsenRecoveryMode: 'CLOSED_V2', vdsenBaselineDeployment: known.previousDeployment,
      vdsenPilotOperation: known.operationId, vdsenRecoverySeal: known.seal } };
  let recoveryEnv, proof;
  const mockApp = {
    currentApp: async () => alias,
    deployment: async (_, query) => query === known.deployment ? recoveryDeployment : staged,
    verifyProductIdentity: (sha) => assert.equal(sha, runtimeSha),
    servedSurface: () => ['vdsen-cliente.html'],
    verifyExportedTree: () => {},
    verifyCompleteExport: () => 1147,
    completeExportIdentity: () => ({ packageTree: 'c'.repeat(40), verifiedExportFiles: 1147 }),
    exportCandidateTree: () => {},
    runVercelCli: async args => {
      const meta = {};
      assert.ok(args.includes('--skip-domain'));
      for (let i = 0; i < args.length; i++) {
        if (args[i] !== '-e' && args[i] !== '-m') continue;
        const flag = args[i++];
        const at = args[i].indexOf('=');
        (flag === '-e' ? env : meta)[args[i].slice(0, at)] = args[i].slice(at + 1);
      }
      env.VERCEL_DEPLOYMENT_ID = deploymentId;
      staged = { id: deploymentId, projectId: projectIdVercel, teamId, readyState: 'READY', target: 'production',
        url: 'private-test-staged.vercel.app', meta, env: Object.keys(env) };
      return { code: 0, out: 'https://' + staged.url };
    },
    promote: async (_, id) => { promotions++; alias = id; },
    revertApp: async (_, id) => { rollbacks++; alias = id; },
    verifyPublicBytes: async (_, sha) => {
      if (failSmoke && sha === runtimeSha) throw new Error('mock public byte mismatch');
      return ['vdsen-cliente.html'];
    },
  };
  const fetcher = async (url, options = {}) => {
    const u = new URL(url);
    if (u.hostname === 'firestore.googleapis.com') {
      assert.ok(!options.method || options.method === 'GET', 'recovery must not write Firestore');
      const defaultPath = '/v1/projects/' + projectId + '/databases/(default)/';
      assert.ok(u.pathname.startsWith(defaultPath), 'unexpected Firestore project or database');
      const fixturePath = u.pathname.replace('/databases/(default)/', '/databases/' + databaseId + '/');
      return fetch('http://' + host + fixturePath + u.search, { headers: { authorization: 'Bearer owner' } });
    }
    if (u.pathname.endsWith('/env')) return Response.json({ envs: guardOn ?
      [{ key: 'AUTONOMOUS_PROGRESSION_NUMERIC_APPLY_ENABLED', value: 'true', type: 'plain', target: ['production'] }] : [] });
    if (u.pathname === '/v9/projects/' + projectIdVercel) return Response.json({});
    if (u.pathname.startsWith('/v6/deployments')) return Response.json({ deployments: [] });
    if (u.pathname.startsWith('/v13/deployments')) return Response.json(staged);
    if (u.pathname.startsWith('/v2/aliases')) return Response.json({ deploymentId: alias });
    if (u.hostname === recoveryDeployment.url) {
      return Response.json(buildServedCohortProbePayload(recoveryEnv, u.searchParams.get('cohortId'), true));
    }
    if (u.hostname === 'private-test-staged.vercel.app') {
      const probeEnv = { ...env };
      if (extraWindow) probeEnv.VDSEN_NUMERIC_COHORT_1 = JSON.stringify([
        ...JSON.parse(env.VDSEN_NUMERIC_COHORT_1), { cohortId: 'cohort-20' },
      ]);
      const observed = buildServedCohortProbePayload(probeEnv, u.searchParams.get('cohortId'), true);
      return Response.json(badDigest ? { ...observed, v2WindowsDigest: 'bad' } : observed);
    }
    throw new Error('unexpected mock endpoint');
  };
  const opts = {
    projectId, coachId, runtimeSha, operationId, app: mockApp, fetcher, releaseState: state,
    commercialRegistry: { activeSet: new Set([uid]), inactiveSet: new Set() },
    recoverClosedV2: true, approvedRecoverySha: runtimeSha, verifyClosedCI: () => {},
    verifyClosedBaseline: async () => {}, acquireProbeIdentity: async () => 'mock-token',
  };

  try {
    await Promise.all(Object.entries(documents).map(([key, data]) => db.doc(key).set(data)));
    const foreign = { ...opts, approvedRecoverySha: state.runtime_sha, stageOnly: true, expectedDeploymentId: alias };
    await assert.rejects(prepareFleetRuntime(foreign), /RECOVERY_CANONICAL_SHA_MISMATCH/);
    saved = await prepareFleetRuntime({ ...opts, stageOnly: true, expectedDeploymentId: alias });
    assert.equal(saved.status, 'STAGED_NOT_PROMOTED');
    assert.equal(alias, state.production_deployment);
    assert.equal(saved.attestedCohorts[0].cohortId, cohortId);
    assert.equal(env.AUTONOMOUS_PROGRESSION_NUMERIC_APPLY_ENABLED, 'false');
    assert.equal(JSON.parse(env.VDSEN_NUMERIC_COHORT_1)[0].runtimeSha, state.runtime_sha);

    const outFile = require('node:path').join(require('node:os').tmpdir(), 'vdsen-closed-' + process.pid + '.json');
    const promotion = (op, stageRunId) => ({ ...op, stagedRecoveryId: deploymentId, recoveryStageRunId: stageRunId,
      readClosedStageEvidence: () => saved, outFile, verifyClosedPromotionClaim: () => {
        assert.ok(!consumed.has(stageRunId), 'RECOVERY_STAGE_ALREADY_CONSUMED');
        consumed.add(stageRunId);
      } });
    const promote = promotion(opts, '1');
    await assert.rejects(prepareFleetRuntime({ ...promote, readClosedStageEvidence: () => ({ ...saved, stagedId: 'dpl_foreign' }) }),
      /RECOVERY_STAGE_EVIDENCE_MISMATCH/);
    await assert.rejects(prepareFleetRuntime({ ...promote, readClosedStageEvidence: () => ({ ...saved, packageTree: 'd'.repeat(40) }) }),
      /RECOVERY_STAGE_EVIDENCE_MISMATCH/);
    badDigest = true;
    await assert.rejects(prepareFleetRuntime(promote), /RECOVERY_PROBE_V2_DIGEST_MISMATCH/);
    badDigest = false;
    extraWindow = true;
    await assert.rejects(prepareFleetRuntime(promote), /RECOVERY_PROBE_SHARD_SET_DIGEST_MISMATCH/);
    extraWindow = false;
    await assert.rejects(prepareFleetRuntime({ ...promote, verifyClosedPromotionClaim: undefined }), /RECOVERY_PROMOTION_CLAIM_REQUIRED/);
    await assert.rejects(prepareFleetRuntime({ ...promote, verifyClosedPromotionClaim: () => { guardOn = true; } }), /NUMERIC_APPLY_ACTIVE/);
    guardOn = false;
    assert.equal(promotions, 0);
    failSmoke = true;
    await assert.rejects(prepareFleetRuntime(promote), /mock public byte mismatch/);
    assert.equal(rollbacks, 1);
    const rollback = JSON.parse(require('node:fs').readFileSync(outFile, 'utf8'));
    assert.equal(rollback.status, 'ROLLBACK_VERIFIED');
    assert.equal(rollback.baselineDeployment, state.production_deployment);
    assert.equal(rollback.recoveryStageRunId, '1');
    assert.equal(alias, state.production_deployment);
    failSmoke = false;
    await assert.rejects(prepareFleetRuntime(promote), /RECOVERY_STAGE_ALREADY_CONSUMED/);
    assert.equal(promotions, 1);
    const fresh = { ...opts, operationId: 'package-run-02' };
    saved = await prepareFleetRuntime({ ...fresh, stageOnly: true, expectedDeploymentId: alias });
    const complete = await prepareFleetRuntime(promotion(fresh, '2'));
    assert.equal(complete.status, 'FLEET_RUNTIME_READY_FENCES_CLOSED');
    assert.equal(alias, deploymentId);

    alias = known.deployment;
    recoveryEnv = { ...env, VERCEL_DEPLOYMENT_ID: known.deployment, VDSEN_NUMERIC_PILOT_RUNTIME_SHA: known.runtimeSha };
    const recoveryProbe = buildServedCohortProbePayload(recoveryEnv, cohortId, true);
    proof = { ...known, status: 'VERIFIED_CLOSED_V2_PROVENANCE',
      attestedCohorts: [{ cohortId, windowCount: recoveryProbe.windowCount, windowsDigest: recoveryProbe.windowsDigest,
        shardSetDigest: recoveryProbe.shardSetDigest }] };
    const recognized = { ...opts, operationId: 'package-run-03', readProtectedRecoveryBaseline: () => proof,
      releaseState: { ...state, production_deployment: known.previousDeployment, numeric_apply_enabled: false,
        production_project: projectIdVercel, vercel_team: teamId } };
    const recognizedStage = { ...recognized, stageOnly: true, expectedDeploymentId: known.deployment };
    await assert.rejects(prepareFleetRuntime({ ...recognizedStage, readProtectedRecoveryBaseline: () => ({ ...proof, seal: 'wrong' }) }),
      /RECOVERY_BASELINE_PROVENANCE_UNVERIFIED/);
    await assert.rejects(prepareFleetRuntime({ ...recognizedStage, expectedDeploymentId: state.production_deployment }),
      /LIVE_ALIAS_NOT_ON_BASELINE/);
    const cohortRef = db.doc('releaseControl/numericPilot_cohort_' + cohortId);
    await cohortRef.update({ operationalSource: { schema: 'vdsen-operational-source-v1', readerVersion: 2 } });
    await assert.rejects(prepareFleetRuntime(recognizedStage), /RECOVERY_BASELINE_READER_INCOMPATIBLE/);
    await cohortRef.update({ operationalSource: { schema: 'vdsen-operational-source-v1', readerVersion: 1 } });
    saved = await prepareFleetRuntime(recognizedStage);
    assert.equal(saved.baselineDeployment, known.deployment);
    await cohortRef.set(documents[cohortRef.path]);
    saved = await prepareFleetRuntime(recognizedStage);
    assert.equal(saved.baselineDeployment, known.deployment);
    assert.equal(alias, known.deployment);
    failSmoke = true;
    await assert.rejects(prepareFleetRuntime(promotion(recognized, '3')), /mock public byte mismatch/);
    assert.equal(rollbacks, 2);
    assert.equal(alias, known.deployment);
    const recognizedRollback = JSON.parse(require('node:fs').readFileSync(outFile, 'utf8'));
    assert.equal(recognizedRollback.status, 'ROLLBACK_VERIFIED');
    assert.equal(recognizedRollback.baselineSha, known.runtimeSha);

    for (const [key, value] of Object.entries(documents)) assert.deepEqual((await db.doc(key).get()).data(), value, key);
    require('node:fs').unlinkSync(outFile);
  } finally {
    await Promise.all(Object.keys(documents).map(key => db.doc(key).delete()));
    await deleteApp(firestoreApp);
  }
});

test('closed V2 recovery isolates legitimate plan drift/PID retirement without granting authority', { timeout: 30000 }, async () => {
  const projectId = process.env.GCLOUD_PROJECT;
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  assert.match(projectId || '', /^demo-/);
  assert.match(host || '', /^127\.0\.0\.1:\d+$/);
  const databaseId = 'closed-v2-plan-drift-fixture';
  const firestoreApp = initializeApp({ projectId }, databaseId);
  const db = getFirestore(firestoreApp, databaseId);
  const { auditFleet } = require('../scripts/pilot/numeric-cohort-ops.cjs');
  const { buildServedCohortProbePayload } = require('../api/_planActivationSync.js');
  const state = { production_deployment: 'dpl_baseline', runtime_sha: 'a'.repeat(40) };
  const runtimeSha = 'd'.repeat(40);
  const operationId = 'v2-closed-drift-01';
  const projectIdVercel = 'prj_ZHTPi2U4f8cgpL9YpAi86bVX3FRN';
  const teamId = 'team_VZc5H7Q1DBIJ3g0mwrSBz1o8';
  const coachId = 'emu-drift-coach';
  const uidDrifted = 'emu-drift-client-1', uidExpired = 'emu-drift-client-2';
  const c1 = 'cohort-01', c3 = 'cohort-03';
  const oldPid1 = 'emu-drift-pid-old-1', oldPid2 = 'emu-drift-pid-old-2', newPid1 = 'emu-drift-pid-new-1';
  const expPid = 'emu-drift-pid-exp-1';
  const oldPlanDrifted = {
    coachId, clientId: uidDrifted, status: 'superseded', updatedAt: '2026-12-01T00:00:00Z',
    days: [{ dayIndex: 0, exercises: [{ prescriptionExerciseId: oldPid1, sets: [{ repsTarget: 8 }] }, { prescriptionExerciseId: oldPid2, sets: [{ repsTarget: 10 }] }] }],
  };
  const newPlanDrifted = {
    coachId, clientId: uidDrifted, status: 'active', updatedAt: '2026-12-07T12:00:00Z',
    days: [{ dayIndex: 0, exercises: [{ prescriptionExerciseId: newPid1, sets: [{ repsTarget: 10 }] }] }],
  };
  const activePlanExpired = {
    coachId, clientId: uidExpired, status: 'active', updatedAt: '2026-12-01T00:00:00Z',
    days: [{ dayIndex: 0, exercises: [{ prescriptionExerciseId: expPid, sets: [{ repsTarget: 8 }] }] }],
  };
  const hOldDrifted = C.computeTrainingPrescriptionHash(oldPlanDrifted);
  const hExp = C.computeTrainingPrescriptionHash(activePlanExpired);
  const scope1 = { coachId, cohortId: c1, operationId: 'hist-op-c1', fenceGeneration: 5 };
  const scope3 = { coachId, cohortId: c3, operationId: 'hist-op-c3', fenceGeneration: 7 };
  const winExpired = {
    ...scope1, schema: C.COHORT_SCHEMA_V2, mode: 'NUMERIC_APPLY', bindingVersion: 2, enabled: true,
    uid: uidExpired, planId: 'plan-exp', planContentHash: hExp, planVersion: 'training-sha256-v1:' + hExp,
    pids: [expPid], pidsHash: C.computePidsHash([expPid]), pidCount: 1, runtimeSha: state.runtime_sha,
    startsAt: '2026-11-01T00:00:00Z', expiresAt: '2026-11-30T00:00:00Z',
  };
  const winDrifted = {
    ...scope3, schema: C.COHORT_SCHEMA_V2, mode: 'NUMERIC_APPLY', bindingVersion: 2, enabled: true,
    uid: uidDrifted, planId: 'plan-old-drifted', planContentHash: hOldDrifted, planVersion: 'training-sha256-v1:' + hOldDrifted,
    pids: [oldPid1, oldPid2], pidsHash: C.computePidsHash([oldPid1, oldPid2]), pidCount: 2, runtimeSha: state.runtime_sha,
    startsAt: '2026-12-05T00:00:00Z', expiresAt: '2027-01-04T00:00:00Z',
  };
  const fence1 = { ...scope1, clientIds: [uidExpired], bindingVersion: 2, enabled: false, expiresAt: winExpired.expiresAt };
  const fence3 = { ...scope3, clientIds: [uidDrifted], bindingVersion: 2, enabled: false, expiresAt: winDrifted.expiresAt };
  const logDrifted = { planId: 'plan-new-drifted', currentWeek: 1, entries: { log_1_0_0_s0: { reps: 10, carga: 50 } } };
  const logExpired = { planId: 'plan-exp', currentWeek: 1, entries: { log_1_0_0_s0: { reps: 8, carga: 40 } } };
  const documents = {
    ['clients/' + uidDrifted]: { coachId, status: 'active', activePlanId: 'plan-new-drifted', updatedAt: '2026-12-07T12:00:00Z' },
    ['clients/' + uidExpired]: { coachId, status: 'active', activePlanId: 'plan-exp', updatedAt: '2026-12-01T00:00:00Z' },
    'plans/plan-old-drifted': oldPlanDrifted,
    'plans/plan-new-drifted': newPlanDrifted,
    'plans/plan-exp': activePlanExpired,
    ['logs/' + uidDrifted]: logDrifted,
    ['logs/' + uidDrifted + '/mesos/plan-new-drifted']: logDrifted,
    ['logs/' + uidExpired]: logExpired,
    ['logs/' + uidExpired + '/mesos/plan-exp']: logExpired,
    ['releaseControl/autonomousProgression_cohort_' + c1]: fence1,
    ['releaseControl/numericPilot_cohort_' + c1]: {
      ...fence1, windows: { [uidExpired]: winExpired }, windowInventory: {
        ...scope1, bindingVersion: 2, schema: 'vdsen-window-inventory-v1',
        windowIds: [uidExpired], digest: computeWindowInventoryDigest(scope1, [uidExpired]),
      },
    },
    ['releaseControl/autonomousProgression_cohort_' + c3]: fence3,
    ['releaseControl/numericPilot_cohort_' + c3]: {
      ...fence3, windows: { [uidDrifted]: winDrifted }, windowInventory: {
        ...scope3, bindingVersion: 2, schema: 'vdsen-window-inventory-v1',
        windowIds: [uidDrifted], digest: computeWindowInventoryDigest(scope3, [uidDrifted]),
      },
    },
    ['releaseControl/numericPilot/operations/' + scope1.operationId]: {
      schema: 'vdsen-numeric-operations-ledger-v1', ...scope1, bindingVersion: 2, coachUid: coachId,
      status: 'RESERVED', renewalStatus: 'RENEWED_VERIFIED', runtimeSha: state.runtime_sha,
      scope: { enabled: true, clientIds: [uidExpired], prescriptionExerciseIds: [expPid] },
      windows: { [uidExpired]: winExpired }, exactCoverageVerified: true, coverageStatus: 'EXACT',
    },
    ['releaseControl/numericPilot/operations/' + scope3.operationId]: {
      schema: 'vdsen-numeric-operations-ledger-v1', ...scope3, bindingVersion: 2, coachUid: coachId,
      status: 'RESERVED', renewalStatus: 'RENEWED_VERIFIED', runtimeSha: state.runtime_sha,
      scope: { enabled: true, clientIds: [uidDrifted], prescriptionExerciseIds: [oldPid1, oldPid2] },
      windows: { [uidDrifted]: winDrifted }, exactCoverageVerified: true, coverageStatus: 'EXACT',
    },
    ['coaches/' + coachId]: {
      autoApplyCanary: {
        enabled: false,
        cohorts: {
          [c1]: { ...fence1, prescriptionExerciseIds: [expPid] },
          [c3]: { ...fence3, prescriptionExerciseIds: [oldPid1, oldPid2] },
        },
      },
    },
    'releaseControl/numericPilotGlobalLock': { status: 'IDLE', activeOperationId: null, pendingQueue: [], version: 8 },
  };

  let alias = state.production_deployment;
  let staged;
  const env = {};
  const deploymentId = 'dpl_driftStaged01';
  const mockApp = {
    currentApp: async () => alias,
    deployment: async () => staged,
    verifyProductIdentity: sha => assert.equal(sha, runtimeSha),
    servedSurface: () => ['vdsen-cliente.html'],
    verifyExportedTree: () => {},
    verifyCompleteExport: () => 1147,
    completeExportIdentity: () => ({ packageTree: 'e'.repeat(40), verifiedExportFiles: 1147 }),
    exportCandidateTree: () => {},
    runVercelCli: async args => {
      const meta = {};
      for (let i = 0; i < args.length; i++) {
        if (args[i] !== '-e' && args[i] !== '-m') continue;
        const flag = args[i++], at = args[i].indexOf('=');
        (flag === '-e' ? env : meta)[args[i].slice(0, at)] = args[i].slice(at + 1);
      }
      env.VERCEL_DEPLOYMENT_ID = deploymentId;
      staged = { id: deploymentId, projectId: projectIdVercel, teamId, readyState: 'READY', target: 'production',
        url: 'private-test-drift-staged.vercel.app', meta, env: Object.keys(env) };
      return { code: 0, out: 'https://' + staged.url };
    },
    promote: async (_, id) => { alias = id; },
    revertApp: async (_, id) => { alias = id; },
    verifyPublicBytes: async () => ['vdsen-cliente.html'],
  };
  const fetcher = async (url, options = {}) => {
    const u = new URL(url);
    if (u.hostname === 'firestore.googleapis.com') {
      assert.ok(!options.method || options.method === 'GET', 'recovery/audit must not write Firestore');
      const fixturePath = u.pathname.replace('/databases/(default)/', '/databases/' + databaseId + '/');
      return fetch('http://' + host + fixturePath + u.search, { headers: { authorization: 'Bearer owner' } });
    }
    if (u.pathname.endsWith('/env')) return Response.json({ envs: [] });
    if (u.pathname === '/v9/projects/' + projectIdVercel) return Response.json({});
    if (u.pathname.startsWith('/v6/deployments')) return Response.json({ deployments: [] });
    if (u.pathname.startsWith('/v13/deployments')) return Response.json(staged);
    if (u.pathname.startsWith('/v2/aliases')) return Response.json({ deploymentId: alias });
    if (u.hostname === 'private-test-drift-staged.vercel.app') {
      return Response.json(buildServedCohortProbePayload(env, u.searchParams.get('cohortId'), true));
    }
    throw new Error('unexpected mock endpoint');
  };
  const outFile = require('node:path').join(require('node:os').tmpdir(), 'vdsen-closed-drift-' + process.pid + '.json');
  const opts = {
    projectId, coachId, runtimeSha, operationId, app: mockApp, fetcher, releaseState: state,
    commercialRegistry: { activeSet: new Set([uidDrifted, uidExpired]), inactiveSet: new Set() },
    recoverClosedV2: true, approvedRecoverySha: runtimeSha, verifyClosedCI: () => {},
    verifyClosedBaseline: async () => {}, acquireProbeIdentity: async () => 'mock-token', outFile,
  };

  try {
    await Promise.all(Object.entries(documents).map(([key, data]) => db.doc(key).set(data)));
    const stageReport = await prepareFleetRuntime({ ...opts, stageOnly: true, expectedDeploymentId: alias });
    assert.equal(stageReport.status, 'STAGED_NOT_PROMOTED');
    assert.equal(stageReport.historicalAuthorizedPidCount, 3);
    assert.equal(stageReport.pidCount, 2);
    assert.equal(stageReport.pendingPlanAuthorizationCount, 1);
    assert.equal(stageReport.pendingPlanAuthorizations[0].uid, uidDrifted);
    assert.equal(stageReport.pendingPlanAuthorizations[0].reason, 'PLAN_REPLACED');
    assert.equal(stageReport.pendingPlanAuthorizations[0].operationalAuthority, 'PENDING_AUTHORIZATION');
    assert.equal(env.AUTONOMOUS_PROGRESSION_NUMERIC_APPLY_ENABLED, 'false');
    assert.equal(env.VDSEN_AUTO_COHORT_RENEWAL_ENABLED, 'false');
    assert.equal(env.VDSEN_AUTO_COHORT_RENEWAL_MODE, 'disabled');

    const promoteReport = await prepareFleetRuntime({
      ...opts, stagedRecoveryId: deploymentId, recoveryStageRunId: '9001',
      readClosedStageEvidence: () => stageReport, verifyClosedPromotionClaim: () => {},
    });
    assert.equal(promoteReport.status, 'FLEET_RUNTIME_READY_FENCES_CLOSED');
    assert.equal(promoteReport.pendingPlanAuthorizationCount, 1);
    assert.equal(alias, deploymentId);

    // Zero unauthorized PIDs gain authority: closed env yields null, and even hypothetical open checks fail closed.
    assert.equal(C.runtimeAuthorization(env, Date.parse('2026-12-08T00:00:00Z'), uidDrifted), null);
    assert.equal(C.runtimeAuthorization(env, Date.parse('2026-12-08T00:00:00Z'), uidExpired), null);
    const hypotheticalOpenEnv = {
      ...env,
      AUTONOMOUS_PROGRESSION_ENABLED: 'true',
      AUTONOMOUS_PROGRESSION_NUMERIC_APPLY_ENABLED: 'true',
      VDSEN_NUMERIC_PILOT_ENABLED: 'true',
      VDSEN_NUMERIC_PILOT_RUNTIME_SHA: state.runtime_sha,
    };
    assert.equal(C.runtimeAuthorization(hypotheticalOpenEnv, Date.parse('2026-12-08T00:00:00Z'), uidExpired), null);
    const servedWinDrifted = C.runtimeAuthorization(hypotheticalOpenEnv, Date.parse('2026-12-08T00:00:00Z'), uidDrifted);
    assert.equal(servedWinDrifted.planId, 'plan-old-drifted');
    const bindingNewPlan = C.validateFencedBindingV2({
      now: Date.parse('2026-12-08T00:00:00Z'),
      window: servedWinDrifted,
      fence: servedWinDrifted,
      release: { ...fence3, enabled: true },
      operation: documents['releaseControl/numericPilot/operations/' + scope3.operationId],
      client: documents['clients/' + uidDrifted],
      plan: newPlanDrifted,
      root: logDrifted,
      meso: logDrifted,
      planVersion: '1700000000:000000001',
    });
    assert.deepEqual(bindingNewPlan, { ok: false, reason: 'PLAN_BINDING_MISMATCH' });

    // Audit still truthfully reports drift while cohorts remain closed.
    const rosterPath = require('node:path').join(require('node:os').tmpdir(), 'vdsen-drift-roster-' + process.pid + '.json');
    require('node:fs').writeFileSync(rosterPath, JSON.stringify({
      schema: 'vdsen-commercial-roster-v1',
      firebaseProject: 'vdsen-ecosistema',
      confirmedBy: 'owner',
      confirmedAt: '2026-12-07T00:00:00Z',
      activeUids: [uidDrifted, uidExpired],
      inactiveUids: [],
    }));
    const audit = await auditFleet({
      projectId, coachId, fetcher,
      commercialRosterPath: rosterPath,
    });
    require('node:fs').unlinkSync(rosterPath);
    assert.equal(audit.status, 'FLEET_AUDIT_SUCCESS');
    assert.equal(audit.exactCoverageVerified, false);
    const c3Audit = audit.cohorts.find(x => x.cohortId === c3);
    assert.ok(c3Audit.mismatches.includes('PLAN_ID_MISMATCH_' + uidDrifted));
    assert.ok(c3Audit.mismatches.includes('PIDS_HASH_MISMATCH_' + uidDrifted));

    // Real discrepancies still fail closed during recovery stage.
    alias = state.production_deployment;
    await db.doc('releaseControl/numericPilotGlobalLock').update({ status: 'REQUESTED', activeOperationId: 'other-op' });
    await assert.rejects(prepareFleetRuntime({ ...opts, stageOnly: true, expectedDeploymentId: alias }), /RECOVERY_LOCK_NOT_IDLE/);
    await db.doc('releaseControl/numericPilotGlobalLock').set(documents['releaseControl/numericPilotGlobalLock']);

    await db.doc('releaseControl/numericPilot_cohort_' + c3).update({ enabled: true });
    await assert.rejects(prepareFleetRuntime({ ...opts, stageOnly: true, expectedDeploymentId: alias }), /RECOVERY_V2_FENCES_NOT_CLOSED/);
    await db.doc('releaseControl/numericPilot_cohort_' + c3).set(documents['releaseControl/numericPilot_cohort_' + c3]);

    await db.doc('coaches/' + coachId).update({
      ['autoApplyCanary.cohorts.' + c3 + '.prescriptionExerciseIds']: [newPid1],
    });
    await assert.rejects(prepareFleetRuntime({ ...opts, stageOnly: true, expectedDeploymentId: alias }), /RECOVERY_V2_AUTHORIZATION_DRIFT/);
    await db.doc('coaches/' + coachId).set(documents['coaches/' + coachId]);

    for (const [key, value] of Object.entries(documents)) assert.deepEqual((await db.doc(key).get()).data(), value, key);
    require('node:fs').unlinkSync(outFile);
  } finally {
    await Promise.all(Object.keys(documents).map(key => db.doc(key).delete()));
    await deleteApp(firestoreApp);
  }
});
