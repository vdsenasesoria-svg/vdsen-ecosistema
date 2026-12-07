'use strict';
const { aliasProvider } = require('./helpers/renewal-alias-provider.cjs');
// T890 — Real Firestore Emulator End-to-End Test for Protected V1->V2 Transition.
// Exercises BOTH `createFirestoreRestTxDb` (HTTP REST transactions against the Emulator)
// and `firebase-admin` seeding, verifying:
//   1. Empty Week-1 logbook mirror initialization for virgin cohort members (Da72/kel1 pattern)
//   2. Full atomic V1 -> EXACT -> V2 transition (`bindingVersion: 2`, `windowInventory`, `RENEWED_VERIFIED`)
//   3. Zero mutation of rich historical logbooks (`compareLogbookBaseline === INTACT_UNCHANGED`)
//   4. Concurrent plan change rejection
//   5. Partial failure recovery (`revertAlias` + `closeFences` + V1 restoration + logbook intact)

const assert = require('node:assert/strict');
function directWorkflowEnv(runId) {
  const repo = 'vdsenasesoria-svg/vdsen-ecosistema';
  const ref = 'refs/heads/codex/client-app-next';
  return { VDSEN_V2_PROTECTED_RENEWAL_ENABLED: 'true', GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: repo,
    GITHUB_REF: ref, GITHUB_WORKFLOW_REF: repo + '/.github/workflows/vdsen-numeric-pilot.yml@' + ref,
    INPUT_ACTION: 'v1-to-v2-transition', GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_RUN_ATTEMPT: '1',
    GITHUB_ACTOR: 'synthetic-coach', GITHUB_RUN_ID: runId };
}
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const admin = require('firebase-admin');

const C = require('../api/_numericPilotContract.js');
const { computeServedCohortDigestV2 } = require('../api/_planActivationSync.js');
const { FINGERPRINT } = require('../scripts/pilot/drift-custody.cjs');
const {
  createFirestoreRestTxDb,
  initializeEmptyLogbooksTransaction,
  executeProtectedV1ToV2Transition,
} = require('../scripts/pilot/v2-transition-runner.cjs');

const PROJECT_ID = process.env.GCLOUD_PROJECT || 'demo-vdsen-t890-v2';
const COACH_ID = 'z82EDPvsCaabfMN3eGAP3rpxeMt1';
const UID_RICH = 'clientRichEmu00001';
const UID_VIRGIN = 'clientVirginEmuDa72';
const PLAN_RICH = 'planRichEmu0000001';
const PLAN_VIRGIN = 'planVirginEmu00001';
const PID_RICH = 'pid-emu-rich-01';
const PID_VIRGIN = 'pid-emu-virgin-01';
const RUNTIME_SHA = '94429f0946fa13ab4d5f56362a182ef5068156ca';

function makePlan(uid, pid) {
  return {
    clientId: uid,
    coachId: COACH_ID,
    status: 'active',
    updatedAt: '2026-12-01T12:00:00.000Z',
    days: [{
      dayIndex: 0,
      exercises: [{
        name: 'Press Banca',
        prescriptionExerciseId: pid,
        sets: [{ reps: '6', rir: '2', load: '85' }],
      }],
    }],
  };
}

function makeFakeEncryptFn() {
  return (report, opts) => {
    fs.mkdirSync(opts.directory, { recursive: true });
    const ciphertext = path.join(opts.directory, 'scoped-plan-drift.json.age');
    const bytes = Buffer.from('AGE-EMU-CIPHERTEXT:' + report.windowsDigest, 'utf8');
    fs.writeFileSync(ciphertext, bytes);
    const ev = {
      schema: 'vdsen-drift-custody-v1',
      status: 'ENCRYPTED',
      coverage: report.coverageStatus,
      recipientSha256: FINGERPRINT,
      ciphertextSha256: createHash('sha256').update(bytes).digest('hex'),
      runId: opts.runId,
      codeSha: opts.codeSha,
    };
    fs.writeFileSync(path.join(opts.directory, 'custody-evidence.json'), JSON.stringify(ev, null, 2));
    return ev;
  };
}

async function seedCohort(adminDb, cohortId) {
  const richRoot = {
    planId: PLAN_RICH,
    currentWeek: 3,
    entries: {
      log_1_0_0_s0: { carga: 85, reps: 6, unit: 'kg', done: true, ts: '2026-11-20T10:00:00Z' },
    },
    exerciseHistory: { [PID_RICH]: { lastLoad: 85 } },
    exerciseUnits: { '0_0': 'kg' },
  };
  await Promise.all([
    adminDb.doc(`coaches/${COACH_ID}`).set({
      autoApplyCanary: {
        enabled: false,
        cohorts: { [cohortId]: { enabled: false, cohortId, operationId: 'op-v1-emu', clientIds: [UID_RICH, UID_VIRGIN] } },
      },
    }),
    adminDb.doc(`releaseControl/autonomousProgression_cohort_${cohortId}`).set({
      schema: 'vdsen-autonomous-release-v1', enabled: false, cohortId, operationId: 'op-v1-emu', clientIds: [UID_RICH, UID_VIRGIN],
    }),
    adminDb.doc(`releaseControl/numericPilot_cohort_${cohortId}`).set({
      schema: C.COHORT_SCHEMA,
      mode: 'NUMERIC_APPLY',
      enabled: false,
      cohortId,
      operationId: 'op-v1-emu',
      runtimeSha: 'ba751d1c55cd983a8a94ec1f0750418b38e59959',
      windows: {
        [UID_RICH]: { uid: UID_RICH, planId: PLAN_RICH, pids: [PID_RICH] },
        [UID_VIRGIN]: { uid: UID_VIRGIN, planId: PLAN_VIRGIN, pids: [PID_VIRGIN] },
      },
    }),
    adminDb.doc('releaseControl/numericPilotGlobalLock').set({
      schema: 'vdsen-numeric-global-lock-v1', status: 'IDLE', activeOperationId: null, version: 1, pendingQueue: [],
    }),
    adminDb.doc(`clients/${UID_RICH}`).set({ coachId: COACH_ID, status: 'active', activePlanId: PLAN_RICH }),
    adminDb.doc(`plans/${PLAN_RICH}`).set(makePlan(UID_RICH, PID_RICH)),
    adminDb.doc(`logs/${UID_RICH}`).set(richRoot),
    adminDb.doc(`logs/${UID_RICH}/mesos/${PLAN_RICH}`).set(richRoot),
    adminDb.doc(`logs/${UID_RICH}/mesos/planHistEmu1`).set({ planId: 'planHistEmu1', currentWeek: 4, entries: { log_1_0_0_s0: { carga: 70 } } }),
    adminDb.doc(`clients/${UID_VIRGIN}`).set({ coachId: COACH_ID, status: 'active', activePlanId: PLAN_VIRGIN }),
    adminDb.doc(`plans/${PLAN_VIRGIN}`).set(makePlan(UID_VIRGIN, PID_VIRGIN)),
  ]);
}

async function run() {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'FIRESTORE_EMULATOR_HOST is required');
  admin.initializeApp({ projectId: PROJECT_ID });
  const adminDb = admin.firestore();
  const txDb = createFirestoreRestTxDb({ projectId: PROJECT_ID, emulatorHost: process.env.FIRESTORE_EMULATOR_HOST });
  const roster = { activeSet: new Set([UID_RICH, UID_VIRGIN]), inactiveSet: new Set() };
  const custodyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdsen-t890-emu-'));
  const nowMs = Date.now();
  const startsAt = new Date(nowMs - 60000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const expiresAt = new Date(nowMs + 12 * 3600000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const env = directWorkflowEnv('888');

  try {
    // 1. Full atomic V1 -> V2 transition on cohort-02 including virgin logbook init via REST Tx DB
    await seedCohort(adminDb, 'cohort-02');
    let alias = 'dpl_PrevOffEmu';
    const rep = await executeProtectedV1ToV2Transition({
      env,
      db: txDb,
      coachId: COACH_ID,
      cohortId: 'cohort-02',
      provider: aliasProvider({ clock: () => nowMs, getAlias: () => alias, setAlias: id => { alias = id; },
        onPromote: async ({ deploymentId }) => {
          alias = deploymentId;
          return { promoted: true, productionAliasDeploymentId: deploymentId, verifiedPublicPaths: 47 };
        },
        onRollback: async ({ previousDeploymentId }) => { alias = previousDeploymentId; },
      }),
      operationId: 't890-emu-v2-pass',
      runtimeSha: RUNTIME_SHA,
      startsAt,
      expiresAt,
      allowEmptyLogbookInit: true,
      commercialRegistry: roster,
      custodyDir,
      encryptFn: makeFakeEncryptFn(),
      skipRollbackCheckForUnitTest: true,
      clock: () => nowMs,
      io: {
        checkNumericGuardDisarmed: async () => ({ status: 'DISARMED' }),
        buildCandidate: async () => ({ deploymentId: 'dpl_EmuV2Pass001', previousDeploymentId: alias, previousRuntimeSha: 'b'.repeat(40) }),
        probeCandidate: async ({ deploymentId, windows }) => ({
          deploymentId,
          runtimeSha: RUNTIME_SHA,
          bindingVersion: 2,
          v2ContractConsistent: true,
          fenceGeneration: windows[0].fenceGeneration,
          v2WindowsDigest: computeServedCohortDigestV2(windows),
        }),
        verifyPromotion: async ({ deploymentId }) => ({ promoted: true, productionAliasDeploymentId: deploymentId, verifiedPublicPaths: 47 }),
      },
    });

    assert.equal(rep.status, 'V1_TO_V2_TRANSITION_PASS');
    assert.equal(rep.bindingVersion, 2);
    assert.equal(rep.memberCount, 2);
    assert.equal(rep.emptyLogbookInit.initializedCount, 1);
    assert.equal(rep.logbookPreservation.status, 'LOGBOOKS_PRESERVED');
    assert.equal(rep.logbookPreservation.results[0].status, 'INTACT_UNCHANGED');
    assert.equal(rep.numericGuardBefore, 'DISARMED');
    assert.equal(rep.numericGuardAfter, 'DISARMED');
    assert.equal(alias, 'dpl_EmuV2Pass001');

    const virginRoot = (await adminDb.doc(`logs/${UID_VIRGIN}`).get()).data();
    assert.equal(virginRoot.planId, PLAN_VIRGIN);
    assert.equal(virginRoot.currentWeek, 1);
    assert.deepEqual(virginRoot.entries, {});

    const numSnap = (await adminDb.doc('releaseControl/numericPilot_cohort_cohort-02').get()).data();
    assert.equal(numSnap.bindingVersion, 2);
    assert.equal(numSnap.enabled, true);
    assert.equal(numSnap.windowInventory.schema, 'vdsen-window-inventory-v1');

    // 2. Concurrent plan change during empty init fails closed
    await assert.rejects(
      initializeEmptyLogbooksTransaction(txDb, {
        coachId: COACH_ID,
        cohortId: 'cohort-02',
        clientIds: [UID_VIRGIN],
        expectedPlanIdsByUid: { [UID_VIRGIN]: 'stalePlanId001' },
        commercialRegistry: roster,
      }),
      /LOGBOOK_INIT_CONCURRENT_PLAN_CHANGE/
    );

    // 3. Partial failure on cohort-01 triggers revertAlias + closeFences + V1 restoration + preserves logbooks
    await seedCohort(adminDb, 'cohort-01');
    let aliasC1 = 'dpl_PrevOffC1';
    await assert.rejects(
      executeProtectedV1ToV2Transition({
        env,
        db: txDb,
        coachId: COACH_ID,
        cohortId: 'cohort-01',
        provider: aliasProvider({ clock: () => nowMs, getAlias: () => aliasC1, setAlias: id => { aliasC1 = id; },
        onPromote: async ({ deploymentId }) => {
            aliasC1 = deploymentId;
            await adminDb.doc(`clients/${UID_RICH}`).set({ coachId: COACH_ID, status: 'inactive', activePlanId: PLAN_RICH });
            return { promoted: true, productionAliasDeploymentId: deploymentId, verifiedPublicPaths: 47 };
          },
          onRollback: async ({ previousDeploymentId }) => { aliasC1 = previousDeploymentId; return { restored: true, deploymentId: aliasC1 }; },
      }),
      operationId: 't890-emu-v2-fail',
        runtimeSha: RUNTIME_SHA,
        startsAt,
        expiresAt,
        allowEmptyLogbookInit: false,
        commercialRegistry: roster,
        custodyDir,
        encryptFn: makeFakeEncryptFn(),
        skipRollbackCheckForUnitTest: true,
        clock: () => nowMs,
        io: {
          checkNumericGuardDisarmed: async () => ({ status: 'DISARMED' }),
          buildCandidate: async () => ({ deploymentId: 'dpl_EmuV2Fail001', previousDeploymentId: 'dpl_PrevOffC1', previousRuntimeSha: 'b'.repeat(40) }),
          probeCandidate: async ({ deploymentId, windows }) => ({
            deploymentId, runtimeSha: RUNTIME_SHA, bindingVersion: 2, v2ContractConsistent: true,
            fenceGeneration: windows[0].fenceGeneration, v2WindowsDigest: computeServedCohortDigestV2(windows),
          }),
          verifyPromotion: async ({ deploymentId }) => ({ promoted: true, productionAliasDeploymentId: deploymentId, verifiedPublicPaths: 47 }),
        },
      }),
      /V2_INACTIVE_CLIENT_OR_PLAN/
    );
    assert.equal(aliasC1, 'dpl_PrevOffC1');
    const c1Num = (await adminDb.doc('releaseControl/numericPilot_cohort_cohort-01').get()).data();
    assert.equal(c1Num.enabled, false);
    assert.equal(c1Num.windowInventory, undefined);

    // 4. Full CLI entrypoint reproduction (`node -r mock-adapters numeric-cohort-ops.cjs v1-to-v2-transition`)
    const { spawnSync } = require('node:child_process');
    const rosterJson = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '.release', 'commercial-roster-t876.json'), 'utf8'));
    const cliUids = rosterJson.activeUids.slice(0, 10);
    assert.equal(cliUids.length, 10);

    await adminDb.doc('releaseControl/numericPilotGlobalLock').set({
      schema: 'vdsen-numeric-global-lock-v1', status: 'IDLE', activeOperationId: null, version: 10, pendingQueue: [],
    });
    await adminDb.doc('releaseControl/autoCohortRenewalControl').set({ enabled: true, stopped: false });
    await adminDb.doc('releaseControl/autonomousProgression_cohort_cohort-03').set({
      schema: 'vdsen-autonomous-release-v1', enabled: false, cohortId: 'cohort-03', operationId: 'op-v1-emu-c3', clientIds: cliUids,
    });
    const cliV1Windows = {};
    for (let i = 0; i < cliUids.length; i++) {
      const uid = cliUids[i];
      const planId = `cliPlanC3_${String(i).padStart(4, '0')}`;
      const pids = Array.from({ length: 34 }, (_, k) => `506fb437-f151-499a-c3${String(i).padStart(2, '0')}-${String(k).padStart(12, '0')}`);
      cliV1Windows[uid] = { uid, planId, pids };
      await adminDb.doc(`clients/${uid}`).set({ coachId: COACH_ID, status: 'active', activePlanId: planId });
      await adminDb.doc(`plans/${planId}`).set({
        clientId: uid,
        coachId: COACH_ID,
        status: 'active',
        updatedAt: '2026-12-01T12:00:00.000Z',
        days: [{ dayIndex: 0, exercises: pids.map((pid, k) => ({ name: `Ex ${k}`, prescriptionExerciseId: pid, sets: [{ reps: '8', rir: '2', load: '80' }] })) }],
      });
      const rootLog = {
        planId,
        currentWeek: 2,
        entries: { log_1_0_0_s0: { carga: 80, reps: 8, unit: 'kg', done: true } },
        exerciseHistory: { [pids[0]]: { lastLoad: 80 } },
        exerciseUnits: { '0_0': 'kg' },
      };
      await adminDb.doc(`logs/${uid}`).set(rootLog);
      await adminDb.doc(`logs/${uid}/mesos/${planId}`).set(rootLog);
      await adminDb.doc(`logs/${uid}/mesos/cliHist_${i}`).set({ planId: `cliHist_${i}`, currentWeek: 4, entries: { log_1_0_0_s0: { carga: 70 } } });
    }
    await adminDb.doc('releaseControl/numericPilot_cohort_cohort-03').set({
      schema: C.COHORT_SCHEMA,
      mode: 'NUMERIC_APPLY',
      enabled: false,
      cohortId: 'cohort-03',
      operationId: 'op-v1-emu-c3',
      runtimeSha: 'ba751d1c55cd983a8a94ec1f0750418b38e59959',
      windows: cliV1Windows,
    });
    const coachSnapC3 = await adminDb.doc(`coaches/${COACH_ID}`).get();
    const coachDataC3 = coachSnapC3.data() || {};
    const cohortsC3 = Object.assign({}, (coachDataC3.autoApplyCanary && coachDataC3.autoApplyCanary.cohorts) || {});
    cohortsC3['cohort-03'] = { enabled: false, cohortId: 'cohort-03', operationId: 'op-v1-emu-c3', clientIds: cliUids };
    await adminDb.doc(`coaches/${COACH_ID}`).set({ autoApplyCanary: Object.assign({}, coachDataC3.autoApplyCanary || {}, { cohorts: cohortsC3 }) });

    const cliReportDir = fs.mkdtempSync(path.join(os.tmpdir(), 't890-emu-cli-'));
    try {
      const shardMetaPath = path.join(cliReportDir, 'shard-meta.json');
      const preloadPath = path.join(__dirname, 'helpers', 'v2-cli-external-adapters-mock.cjs');
      const cliPath = path.join(__dirname, '..', 'scripts', 'pilot', 'numeric-cohort-ops.cjs');
      const cliEnv = {
          ...process.env,
          ...directWorkflowEnv('99999999'),
          NODE_OPTIONS: '',
          GCP_PROJECT_ID: PROJECT_ID,
          GOOGLE_ACCESS_TOKEN: 'owner',
          VERCEL_TOKEN: 'mock-vercel-tok',
          INPUT_OPERATION: 't890-emu-cli-cohort-03',
          INPUT_RUNTIME: RUNTIME_SHA,
          INPUT_UID: 'COHORT:cohort-03',
          INPUT_COACH: COACH_ID,
          INPUT_STARTS: startsAt,
          INPUT_EXPIRES: expiresAt,
          INPUT_ALLOW_EMPTY_LOGBOOK_INIT: 'false',
          VDSEN_V2_PROTECTED_RENEWAL_ENABLED: 'true',
          REPORT_DIR: cliReportDir,
          REPRO_META_OUT: shardMetaPath,
      };
      const runCli = extra => spawnSync(process.execPath, ['-r', preloadPath, cliPath, 'v1-to-v2-transition'], {
        cwd: path.join(__dirname, '..'), env: { ...cliEnv, ...extra }, encoding: 'utf8',
      });
      // Stop the actual CLI after movement and receipt persistence, before
      // reading the synthetic provider's terminal evidence.
      const aliasFile = path.join(cliReportDir, 'alias-after-runner-exit.txt');
      const interrupted = 't890-emu-cli-interrupted';
      const lost = runCli({ INPUT_OPERATION: interrupted, REPRO_INTERRUPT_AFTER_ALIAS: aliasFile });
      assert.equal(lost.status, 93, lost.stderr);
      let { alias: strandedAlias, job: providerJob } = JSON.parse(fs.readFileSync(aliasFile, 'utf8'));
      assert.equal(strandedAlias, 'dpl_StagedRepro001');
      const interruptedRef = adminDb.doc('releaseControl/numericPilot/operations/' + interrupted);
      const pending = (await interruptedRef.get()).data();
      assert.equal(pending.status, 'PROMOTING');
      assert.equal(pending.promotion.candidateDeploymentId, strandedAlias);
      assert.equal(pending.promotion.worker.runId, '99999999');
      assert.equal(pending.promotion.forward.jobId, providerJob.jobId);
      assert.equal(pending.promotion.forward.evidence, null);
      assert.equal((await adminDb.doc('releaseControl/numericPilotGlobalLock').get()).data().status, 'PROMOTING');

      const { createV2Request } = require('../scripts/pilot/renewal-fence-v2.cjs');
      await assert.rejects(createV2Request(txDb, {
        coachId: COACH_ID, cohortId: 'cohort-03', operationId: 't890-emu-successor',
        runtimeSha: RUNTIME_SHA, startsAt, expiresAt, clock: () => nowMs + 20 * 60000,
        acquireLock: true, members: [{ uid: cliUids[0] }],
      }), /V2_REQUEST_LOCK_NOT_OWNED/);

      let rollbacks = 0, enteredRollback, allowRollback;
      const observedRollback = new Promise(resolve => { enteredRollback = resolve; });
      const resumeRollback = new Promise(resolve => { allowRollback = resolve; });
      const { recoveryEnv } = require('./helpers/renewal-promotion-matrix.cjs');
      const { reconcileRenewalPromotion } = require('../scripts/pilot/renewal-promotion.cjs');
      const recover = (runId = '100000000') => reconcileRenewalPromotion({
        env: recoveryEnv(runId, interrupted, pending.dispatchAttemptId, COACH_ID, 'cohort-03'),
        db: txDb, coachId: COACH_ID, cohortId: 'cohort-03', operationId: interrupted, clock: () => nowMs,
        attemptId: pending.dispatchAttemptId,
        readGitHub: async route => {
          const competing = runId !== '100000000';
          assert.equal(route, competing ? 'runs/100000000/attempts/1' : 'runs/99999999/attempts/1');
          return { id: competing ? 100000000 : 99999999, path: '.github/workflows/vdsen-numeric-pilot.yml',
            head_branch: 'codex/client-app-next', event: 'workflow_dispatch', run_attempt: 1,
            repository: { full_name: cliEnv.GITHUB_REPOSITORY }, actor: { login: cliEnv.GITHUB_ACTOR },
            status: competing ? 'in_progress' : 'completed' };
        },
        provider: {
          currentAlias: async () => strandedAlias, readJob: async () => providerJob,
          readJobById: async id => providerJob.jobId === id ? providerJob : null,
          rollbackIdentity: async () => pending.promotion.previousRuntimeSha,
          async post(type, target) {
            assert.equal(type, 'rollback');
            assert.equal(strandedAlias, pending.promotion.candidateDeploymentId);
            assert.equal(target, pending.promotion.previousDeploymentId);
            enteredRollback();
            await resumeRollback;
            providerJob = { jobId: 'synthetic-cli-rollback', type, fromDeploymentId: strandedAlias, toDeploymentId: target,
              requestedAt: providerJob.requestedAt + 1, jobStatus: 'succeeded' };
            strandedAlias = target;
            rollbacks++;
            return { httpStatus: 201, jobId: providerJob.jobId };
          },
        },
      });
      const firstRecovery = recover();
      await Promise.race([observedRollback, firstRecovery]);
      try {
        await assert.rejects(recover('100000001'), /V2_ROLLBACK_RUN_UNVERIFIED/);
      } finally {
        allowRollback();
      }
      assert.equal((await firstRecovery).status, 'ROLLED_BACK_VERIFIED');
      assert.equal((await recover()).status, 'ROLLED_BACK_VERIFIED');
      assert.equal(rollbacks, 1);
      assert.equal(strandedAlias, pending.promotion.previousDeploymentId);
      assert.equal((await interruptedRef.get()).data().status, 'ROLLED_BACK_VERIFIED');

      const cliRes = runCli({ GITHUB_RUN_ID: '100000002' });
      assert.equal(cliRes.status, 0, `CLI exited ${cliRes.status}: ${cliRes.stderr}`);
      assert.equal(/circular dependency/i.test(String(cliRes.stderr || '')), false, cliRes.stderr);

      const cliReport = JSON.parse(fs.readFileSync(path.join(cliReportDir, 'v1-to-v2-transition-cohort-03.json'), 'utf8'));
      assert.equal(cliReport.status, 'V1_TO_V2_TRANSITION_PASS');
      assert.equal(cliReport.bindingVersion, 2);
      assert.equal(cliReport.memberCount, 10);
      assert.equal(cliReport.totalPids, 340);
      assert.equal(cliReport.logbookPreservation.status, 'LOGBOOKS_PRESERVED');
      assert.equal(cliReport.numericGuardBefore, 'DISARMED');
      assert.equal(cliReport.numericGuardAfter, 'DISARMED');

      const shardMeta = JSON.parse(fs.readFileSync(shardMetaPath, 'utf8'));
      assert.ok(shardMeta.shardBytes.length >= 2 && shardMeta.shardBytes.length <= 20);
      assert.ok(shardMeta.shardBytes.every(s => s.bytes < 3900));
      const { buildServedCohortProbePayload } = require('../api/_planActivationSync.js');
      const openC2Probe = buildServedCohortProbePayload(shardMeta.capturedShardsEnv, 'cohort-02');
      assert.equal(openC2Probe.v2ContractConsistent, true);
      assert.equal(openC2Probe.windowCount, 2);

      const c3Num = (await adminDb.doc('releaseControl/numericPilot_cohort_cohort-03').get()).data();
      const c3Op = (await adminDb.doc('releaseControl/numericPilot/operations/t890-emu-cli-cohort-03').get()).data();
      const postLock = (await adminDb.doc('releaseControl/numericPilotGlobalLock').get()).data();
      assert.equal(c3Num.bindingVersion, 2);
      assert.equal(c3Num.enabled, true);
      assert.equal(c3Num.windowInventory.windowIds.length, 10);
      assert.equal(c3Op.status, 'RESERVED');
      assert.equal(c3Op.renewalStatus, 'RENEWED_VERIFIED');
      assert.equal(postLock.activeOperationId, null);
      assert.equal(postLock.status, 'IDLE');
      assert.equal(postLock.lastFinalState, 'RENEWED_VERIFIED');
      assert.equal(postLock.lastCompletedOperationId, 't890-emu-cli-cohort-03');
      assert.equal(postLock.version, c3Op.fenceGeneration);
      assert.equal(postLock.releasedAt, c3Op.finalizedAt);
      assert.equal(postLock.leaseExpiresAt, null);
      assert.deepEqual(postLock.pendingQueue, []);
    } finally {
      fs.rmSync(cliReportDir, { recursive: true, force: true });
    }

    console.log('T890 EMULATOR V1->V2 TRANSITION: ALL PASS');
  } finally {
    fs.rmSync(custodyDir, { recursive: true, force: true });
    await admin.app().delete().catch(() => {});
  }
}

run().catch((err) => {
  console.error('T890 EMULATOR FAILED:', err);
  process.exit(1);
});
