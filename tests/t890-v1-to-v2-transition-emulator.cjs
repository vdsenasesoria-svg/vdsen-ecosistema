'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const C = require('../api/_numericPilotContract.js');
const {
  createV2Request,
  verifyAndUpgradeV2CoverageTransaction,
  rearmV2Transaction,
  rollbackV1ToV2TransitionTransaction,
  executeV2RenewCohortOperation,
  computeWindowInventoryDigest,
  versionOf,
} = require('../scripts/pilot/renewal-fence-v2.cjs');
const { evaluateIndependentWindowInventory } = require('../scripts/pilot/window-inventory-proposal.cjs');

function sha(v) {
  return createHash('sha256').update(JSON.stringify(v), 'utf8').digest('hex');
}

test('T890 real Firestore Emulator: atomic V1 -> EXACT -> V2 -> V2(gen2) -> Rollback preserves bit-for-bit logbooks', { timeout: 30000 }, async () => {
  const project = process.env.GCLOUD_PROJECT;
  assert.match(project || '', /^demo-/);
  const app = initializeApp({ projectId: project }, 't890-v1-v2-emu');
  const db = getFirestore(app);
  const coachId = 'coach-emu';
  const cohortId = 'cohort-01';
  const uid = 'client-emu-01';
  const planId = 'plan-emu-cur';
  const pid = 'pid-emu-01';
  const runtimeSha = 'a8a341f1939aed97d227214c0711f17c19a42458';
  const nowMs = Date.parse('2026-12-03T18:30:00Z');
  const startsAt = new Date(nowMs - 60000).toISOString().replace('.000Z', 'Z');
  const expiresAt = new Date(nowMs + 23 * 3600000).toISOString().replace('.000Z', 'Z');

  const prevV1Rel = { schema: 'vdsen-autonomous-release-v1', cohortId, operationId: 'OP-V1-01', enabled: false, clientIds: [uid] };
  const prevV1Num = {
    schema: C.COHORT_SCHEMA, mode: 'NUMERIC_APPLY', cohortId, operationId: 'OP-V1-01', enabled: false,
    windows: { [uid]: { uid, cohortId, schema: C.COHORT_SCHEMA, mode: 'NUMERIC_APPLY', operationId: 'OP-V1-01', enabled: false, planId: 'plan-old', pids: ['pid-old'], pidCount: 1, pidsHash: C.computePidsHash(['pid-old']), runtimeSha: '220b63f0fd04e492a0fee6e672816fc8108ba488', expiresAt: '2026-12-24T05:15:00Z' } },
  };
  const prevV1CoachCohort = { enabled: false, cohortId, operationId: 'OP-V1-01', clientIds: [uid] };
  const rootLog = { planId, currentWeek: 1, entries: { w1_d1: { kg: 80, reps: 8, rir: 2 } }, exerciseHistory: { [pid]: [{ kg: 80, reps: 8 }] }, exerciseUnits: { [pid]: 'kg' }, cardioLogs: [{ minutes: 20 }] };
  const mesoLog = { planId, currentWeek: 1, entries: { w1_d1: { kg: 80, reps: 8, rir: 2 } }, exerciseHistory: { [pid]: [{ kg: 80, reps: 8 }] }, exerciseUnits: { [pid]: 'kg' }, cardioLogs: [{ minutes: 20 }] };

  try {
    const b = db.batch();
    b.set(db.doc('releaseControl/autoCohortRenewalControl'), { enabled: true, stopped: false });
    b.set(db.doc('releaseControl/autonomousProgression_cohort_' + cohortId), prevV1Rel);
    b.set(db.doc('releaseControl/numericPilot_cohort_' + cohortId), prevV1Num);
    b.set(db.doc('coaches/' + coachId), { autoApplyCanary: { enabled: false, cohorts: { [cohortId]: prevV1CoachCohort } } });
    b.set(db.doc('clients/' + uid), { coachId, status: 'active', activePlanId: planId });
    b.set(db.doc('plans/' + planId), { clientId: uid, coachId, status: 'active', updatedAt: new Date(nowMs - 3600000).toISOString(), days: [{ dayName: 'D1', exercises: [{ name: 'Press', prescriptionExerciseId: pid }] }] });
    b.set(db.doc('logs/' + uid), rootLog);
    b.set(db.doc('logs/' + uid + '/mesos/' + planId), mesoLog);
    await b.commit();

    const numSnap1 = await db.doc('releaseControl/numericPilot_cohort_' + cohortId).get();
    const ver1 = versionOf(numSnap1);
    const op1 = 'OP-V1V2-EMU-01';
    const eval1 = evaluateIndependentWindowInventory({
      scope: { bindingVersion: 2, coachId, cohortId, operationId: op1, fenceGeneration: 1 },
      independentSource: { kind: 'FIRESTORE_TRANSACTION_MAP_KEYS', snapshotVersion: ver1, acquiredUnderTransaction: true, derivedFromKnownMembersOnly: false },
      observedWindowIds: Object.keys(numSnap1.data().windows),
      releaseMembers: [uid],
      coachMembers: [uid],
      v2ScopeMembers: [uid],
    });
    assert.equal(eval1.status, 'EXACT_MATCH_UNATTESTED');

    const req1 = await createV2Request(db, {
      coachId, cohortId, operationId: op1, runtimeSha, startsAt, expiresAt,
      acquireLock: true, members: [{ uid }], clock: () => nowMs,
    });
    assert.equal(req1.coverageStatus, 'PARTIAL');

    const custody1 = {
      schema: 't890-encrypted-custody-receipt-v1',
      acquiredUnderTransaction: true,
      source: 'T890_PROTECTED_DIAGNOSTIC',
      ciphertextSha256: 'c'.repeat(64),
      recipientFingerprint: '6d655276889086d5',
      artifactPath: 'scoped-plan-drift.json.age',
      createdAt: new Date(nowMs).toISOString(),
      coachId, cohortId, operationId: op1, snapshotVersion: ver1, windowsDigest: eval1.proposal.digest,
    };
    const upg = await verifyAndUpgradeV2CoverageTransaction(db, {
      coachId, cohortId, operationId: op1, expectedDocVersion: ver1, custodyReceipt: custody1, clock: () => nowMs,
    });
    assert.equal(upg.status, 'EXACT_VERIFIED');
    assert.equal((await db.doc('releaseControl/numericPilot_cohort_' + cohortId).get()).data().windowInventory, undefined);

    const exec1 = await executeV2RenewCohortOperation({
      db, coachId, cohortId, operationId: op1, generation: 1, clock: () => nowMs, v2ProtectedWorkflowEnabled: true,
      coverageEvidence: {
        schema: 'vdsen-exact-coverage-evidence-v1', transitionMode: 'V1_TO_V2_ATOMIC', writerParityVerified: true,
        independentSource: { kind: 'FIRESTORE_TRANSACTION_MAP_KEYS', snapshotVersion: ver1, acquiredUnderTransaction: true, derivedFromKnownMembersOnly: false },
        custodyReceipt: custody1,
      },
      buildCandidate: async () => ({ deploymentId: 'dpl_EmuV20001', previousDeploymentId: 'dpl_EmuOff01' }),
      probeCandidate: async ({ deploymentId, windows }) => ({
        deploymentId, runtimeSha, bindingVersion: 2, v2ContractConsistent: true, fenceGeneration: 1,
        v2WindowsDigest: require('../api/_planActivationSync.js').computeServedCohortDigestV2(windows),
      }),
      promoteDeployment: async ({ deploymentId }) => ({ promoted: true, productionAliasDeploymentId: deploymentId, verifiedPublicPaths: 2 }),
    });
    assert.equal(exec1.status, 'RENEWED_VERIFIED');

    const armedSnap = await db.doc('releaseControl/numericPilot_cohort_' + cohortId).get();
    assert.equal(armedSnap.data().bindingVersion, 2);
    assert.equal(armedSnap.data().fenceGeneration, 1);
    assert.equal(armedSnap.data().windowInventory.digest, computeWindowInventoryDigest({ coachId, cohortId, operationId: op1, fenceGeneration: 1 }, [uid]));

    // Rollback V2 -> closed V1
    const rb = await rollbackV1ToV2TransitionTransaction(db, {
      coachId, cohortId, expectedDocVersion: versionOf(armedSnap),
      previousV1NumDoc: prevV1Num, previousV1RelDoc: prevV1Rel, previousV1CoachCohort: prevV1CoachCohort,
    });
    assert.equal(rb.rolledBack, true);
    const afterRb = (await db.doc('releaseControl/numericPilot_cohort_' + cohortId).get()).data();
    assert.equal(afterRb.enabled, false);
    assert.equal(afterRb.windowInventory, undefined);
    assert.equal(afterRb.bindingVersion, undefined);

    assert.equal(sha((await db.doc('logs/' + uid).get()).data()), sha(rootLog));
    assert.equal(sha((await db.doc('logs/' + uid + '/mesos/' + planId).get()).data()), sha(mesoLog));

    // Also verify extended baseline capture (root + activeMeso + historicalMesos) in a real Firestore REST transaction
    await db.doc('logs/' + uid + '/mesos/plan-hist-01').set({ planId: 'plan-hist-01', entries: { h1: { kg: 40 } }, exerciseHistory: { 'pid-old': [{ kg: 40 }] } });
    const host = process.env.FIRESTORE_EMULATOR_HOST;
    const ops = require('../scripts/pilot/numeric-cohort-ops.cjs');
    const emuFetcher = async (input, init = {}) => {
      const url = new URL(input);
      const pathname = url.pathname.replace('/projects/vdsen-ecosistema/', '/projects/' + project + '/');
      const body = init.body && init.body.replaceAll('/projects/vdsen-ecosistema/', '/projects/' + project + '/').replaceAll('projects/vdsen-ecosistema/', 'projects/' + project + '/');
      const response = await fetch('http://' + host + pathname + url.search, {
        ...init, body, signal: AbortSignal.timeout(10000), headers: { ...init.headers, authorization: 'Bearer owner' },
      });
      const text = await response.text();
      return new Response(text.replaceAll('projects/' + project + '/', 'projects/vdsen-ecosistema/'), {
        status: response.status, headers: { 'content-type': 'application/json' },
      });
    };
    const extRep = await ops.detectPlanChangeDrift({
      projectId: 'vdsen-ecosistema', googleToken: 'synthetic', coachId,
      diagnosticScope: { cohortId, operationId: 'OP-V1-01', includeExtendedBaseline: true },
      fetcher: emuFetcher,
    });
    assert.equal(extRep.memberBaselines.length, 1);
    assert.equal(extRep.memberBaselines[0].activeMeso.mesoId, planId);
    assert.equal(extRep.memberBaselines[0].historicalMesoCount, 1);
    assert.equal(extRep.memberBaselines[0].historicalMesos[0].mesoId, 'plan-hist-01');
  } finally {
    await deleteApp(app);
  }
});
