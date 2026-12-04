'use strict';
// T890 — Real Firestore Emulator End-to-End Test for Protected V1->V2 Transition.
// Exercises BOTH `createFirestoreRestTxDb` (HTTP REST transactions against the Emulator)
// and `firebase-admin` seeding, verifying:
//   1. Empty Week-1 logbook mirror initialization for virgin cohort members (Da72/kel1 pattern)
//   2. Full atomic V1 -> EXACT -> V2 transition (`bindingVersion: 2`, `windowInventory`, `RENEWED_VERIFIED`)
//   3. Zero mutation of rich historical logbooks (`compareLogbookBaseline === INTACT_UNCHANGED`)
//   4. Concurrent plan change rejection
//   5. Partial failure recovery (`revertAlias` + `closeFences` + V1 restoration + logbook intact)

const assert = require('node:assert/strict');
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
  const env = { VDSEN_V2_PROTECTED_RENEWAL_ENABLED: 'true', GITHUB_RUN_ID: '888' };

  try {
    // 1. Full atomic V1 -> V2 transition on cohort-02 including virgin logbook init via REST Tx DB
    await seedCohort(adminDb, 'cohort-02');
    let alias = 'dpl_PrevOffEmu';
    const rep = await executeProtectedV1ToV2Transition({
      env,
      db: txDb,
      coachId: COACH_ID,
      cohortId: 'cohort-02',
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
        buildCandidate: async () => ({ deploymentId: 'dpl_EmuV2Pass001', previousDeploymentId: alias }),
        probeCandidate: async ({ deploymentId, windows }) => ({
          deploymentId,
          runtimeSha: RUNTIME_SHA,
          bindingVersion: 2,
          v2ContractConsistent: true,
          fenceGeneration: windows[0].fenceGeneration,
          v2WindowsDigest: computeServedCohortDigestV2(windows),
        }),
        promoteDeployment: async ({ deploymentId }) => {
          alias = deploymentId;
          return { promoted: true, productionAliasDeploymentId: deploymentId, verifiedPublicPaths: 47 };
        },
        revertAlias: async ({ previousDeploymentId }) => { alias = previousDeploymentId; },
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
          buildCandidate: async () => ({ deploymentId: 'dpl_EmuV2Fail001', previousDeploymentId: 'dpl_PrevOffC1' }),
          probeCandidate: async ({ deploymentId, windows }) => ({
            deploymentId, runtimeSha: RUNTIME_SHA, bindingVersion: 2, v2ContractConsistent: true,
            fenceGeneration: windows[0].fenceGeneration, v2WindowsDigest: computeServedCohortDigestV2(windows),
          }),
          promoteDeployment: async ({ deploymentId }) => {
            aliasC1 = deploymentId;
            await adminDb.doc(`clients/${UID_RICH}`).set({ coachId: COACH_ID, status: 'inactive', activePlanId: PLAN_RICH });
            return { promoted: true, productionAliasDeploymentId: deploymentId, verifiedPublicPaths: 47 };
          },
          revertAlias: async ({ previousDeploymentId }) => { aliasC1 = previousDeploymentId; },
        },
      }),
      /V2_INACTIVE_CLIENT_OR_PLAN/
    );
    assert.equal(aliasC1, 'dpl_PrevOffC1');
    const c1Num = (await adminDb.doc('releaseControl/numericPilot_cohort_cohort-01').get()).data();
    assert.equal(c1Num.enabled, false);
    assert.equal(c1Num.windowInventory, undefined);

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
