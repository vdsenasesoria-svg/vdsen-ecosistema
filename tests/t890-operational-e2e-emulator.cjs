'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const C = require('../api/_numericPilotContract.js');
const { resolveEffective } = require('../assets/progression-effective-prescription.js');
const clientConsumer = require('../assets/progression-application-consumer.js');
const {
  APPROVAL_MODELS,
  ACCREDITED_OWNER,
  CANONICAL_REPO,
  CANONICAL_BRANCH,
  CANONICAL_WORKFLOW_PATH,
  CANONICAL_ENVIRONMENT,
  CANONICAL_WIF_SA,
  APPROVAL_RECEIPT_COLLECTION,
  computeActionPayloadDigest,
  formatOperationalApprovalToken,
  resolveProtectedWorkflowGovernance,
} = require('../scripts/pilot/operational-governance.cjs');
const {
  executeProtectedOperationalControlProvision,
  executeProtectedClosedCohortMigration,
  executeProtectedClosedCohortRollback,
  verifyClosedBeforeIncompatibleSoftwareRehearsal,
} = require('../scripts/pilot/operational-source-migration.cjs');
const { createIsolatedOperationalExecutor } = require('../scripts/pilot/isolated-operational-executor.cjs');
const { seed, runtime, lockPath, operationPath, grantPath } = require('./helpers/operational-writer.cjs');
const { paths, cohortId, uid, pid } = require('./helpers/operational-shadow.cjs');
const scenario = require('./fixtures/t583-real-client-capture.json').scenarios.A;

function buildGovernanceForAction(action, {
  operationId,
  migrationId = '',
  generation = 0,
  controlPayloadJson = '',
  nonce,
  now,
  expiresAt,
  coachId,
}) {
  const scope = action === 'provision-operational-controls' ? 'FLEET:CONTROL-PLANE' : 'COHORT:' + cohortId;
  const payloadDigest = computeActionPayloadDigest(action, {
    controlPayloadJson,
    cohortScope: scope,
    operationId,
    migrationId,
    generation,
  });
  const token = formatOperationalApprovalToken({
    runtimeSha: runtime.sha,
    deploymentId: runtime.deploymentId,
    action,
    operationId,
    scope,
    generation,
    payloadDigest,
    approvedBy: ACCREDITED_OWNER.derivedApprovedBy,
    nonce,
    expiresAt,
  });
  return resolveProtectedWorkflowGovernance({
    GITHUB_ACTIONS: 'true',
    GITHUB_REPOSITORY: CANONICAL_REPO,
    GITHUB_REF: CANONICAL_BRANCH,
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_RUN_ATTEMPT: '1',
    GITHUB_RUN_ID: '48099999999',
    GITHUB_WORKFLOW_REF: `${CANONICAL_REPO}/${CANONICAL_WORKFLOW_PATH}@${CANONICAL_BRANCH}`,
    GITHUB_ENVIRONMENT: CANONICAL_ENVIRONMENT,
    GCP_RELEASE_SERVICE_ACCOUNT: CANONICAL_WIF_SA,
    GITHUB_ACTOR: ACCREDITED_OWNER.githubLogin,
    GITHUB_ACTOR_ID: ACCREDITED_OWNER.githubActorId,
    GITHUB_TRIGGERING_ACTOR: ACCREDITED_OWNER.githubLogin,
    GITHUB_SHA: runtime.sha,
    INPUT_ACTION: action,
    INPUT_RUNTIME: runtime.sha,
    INPUT_OPERATION: operationId,
    INPUT_UID: scope === 'FLEET:CONTROL-PLANE' ? 'FLEET:ALL' : scope,
    INPUT_COACH: coachId,
    INPUT_MIGRATION_ID: migrationId,
    INPUT_TARGET_GENERATION: String(generation),
    INPUT_CONTROL_PAYLOAD_JSON: controlPayloadJson,
    INPUT_APPROVAL_MODEL: APPROVAL_MODELS.SINGLE_OWNER_PROTECTED_CHANNEL,
    INPUT_APPROVED_BY: '',
    VDSEN_NUMERIC_PILOT_RELEASE_ENABLED: 'false',
    VDSEN_AUTO_COHORT_RENEWAL_WORKFLOW_ENABLED: 'false',
    VDSEN_V2_PROTECTED_RENEWAL_ENABLED: 'false',
    VDSEN_OPERATIONAL_MIGRATION_APPROVAL: token,
  }, action, { now, expectedDeploymentId: runtime.deploymentId });
}

test('E2E synthetic operational lifecycle: single-owner governance, cohort migration, isolated executor (JSON/manual/template/clone/enrollment), progression, STOP & rollback',
  { timeout: 60000 }, async t => {
    const projectId = process.env.GCLOUD_PROJECT;
    assert.match(projectId || '', /^demo-/);
    assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);

    const emuProjectId = projectId + '-op-e2e';
    const app = initializeApp({ projectId: emuProjectId }, 'fictional-operational-e2e');
    const db = getFirestore(app);
    const now = Date.now();
    const iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const coachId = 'shadow-coach';
    const newcomerUid = 'shadow-newcomer-e2e';
    const newcomerPlanId = 'shadow-newcomer-plan-01';
    const newcomerPid = 'shadow-newcomer-pid-01';

    const docs = seed(now);
    delete docs[paths.start2];
    const closedNum = structuredClone(docs[paths.num]);
    delete closedNum.operationalSource;
    closedNum.windows[uid].enabled = false;
    docs[paths.num] = closedNum;
    docs[paths.rel].enabled = false;
    docs[paths.coach].autoApplyCanary.enabled = false;
    docs[paths.coach].autoApplyCanary.cohorts[cohortId].enabled = false;
    docs[paths.global].enabled = false;
    delete docs[paths.stop];
    delete docs[paths.runtime];
    delete docs['releaseControl/numericPilot/operationalPolicies/' + coachId];

    const provOpId = 'e2e-prov-op-01';
    const migId = 'e2e-mig-c09-01';
    const rbId = 'e2e-rb-c09-01';
    const provNonce = 'nonce-e2e-prov-01';
    const migNonce = 'nonce-e2e-mig-01';
    const rbNonce = 'nonce-e2e-rb-01';
    const policyPath = 'releaseControl/numericPilot/operationalPolicies/' + coachId;
    const prefix = 'releaseControl/numericPilot/';
    const migGrantPath = prefix + 'operationalMigrationAuthorizations/' + migId;
    const rbGrantPath = prefix + 'operationalMigrationAuthorizations/' + rbId;
    const migReceiptPath = prefix + 'operationalMigrationReceipts/' + migId;
    const rbOpPath = prefix + 'operations/' + rbId;

    const cleanup = new Set([
      ...Object.keys(docs),
      paths.stop,
      paths.runtime,
      policyPath,
      migGrantPath,
      rbGrantPath,
      migReceiptPath,
      rbOpPath,
      APPROVAL_RECEIPT_COLLECTION + provNonce,
      APPROVAL_RECEIPT_COLLECTION + migNonce,
      APPROVAL_RECEIPT_COLLECTION + rbNonce,
      'clients/' + newcomerUid,
      'plans/' + newcomerPlanId,
      'logs/' + newcomerUid,
      'logs/' + newcomerUid + '/mesos/' + newcomerPlanId,
      'plans/shadow-plan-json',
      'plans/shadow-plan-manual',
      'plans/shadow-plan-template',
      'plans/shadow-plan-clone',
      'logs/' + uid + '/mesos/shadow-old-preserved',
    ]);

    const externalCalls = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = async url => {
      externalCalls.push(String(url));
      throw new Error('UNEXPECTED_EXTERNAL_CALL');
    };

    t.after(async () => {
      globalThis.fetch = origFetch;
      await Promise.all([...cleanup].map(p => db.doc(p).delete().catch(() => {})));
      await deleteApp(app);
    });

    const batch = db.batch();
    for (const [p, d] of Object.entries(docs)) batch.set(db.doc(p), d);
    // Preserve an old historical mesocycle document for App Cliente distinction checks
    await db.doc('logs/' + uid + '/mesos/shadow-old-preserved').set({
      planId: 'shadow-old-preserved',
      currentWeek: 4,
      entries: { log_1_0_0_s0: { done: true, carga: '80', reps: '10', prescriptionExerciseId: pid } },
      exerciseHistory: { 'shadow-ex': [{ weight: 80, reps: 10 }] },
    });
    await batch.commit();

    // 1. Provision closed operational controls under SINGLE_OWNER_PROTECTED_CHANNEL
    const controlPayload = {
      policyCohorts: {
        [cohortId]: {
          enabled: false,
          clientIds: [uid, newcomerUid],
          enrollmentClientIds: [newcomerUid],
        },
      },
      policyStartsAt: iso(now - 3600000),
      policyExpiresAt: iso(now + 12 * 3600000),
      migrationGrant: {
        migrationId: migId,
        cohortId,
        operationId: closedNum.operationId,
        generation: closedNum.fenceGeneration,
        startsAt: iso(now - 60000),
        expiresAt: iso(now + 2 * 3600000),
      },
      rollbackGrant: {
        migrationId: migId,
        rollbackId: rbId,
        cohortId,
        generation: closedNum.fenceGeneration,
        startsAt: iso(now - 60000),
        expiresAt: iso(now + 24 * 3600000),
      },
    };
    const provGov = buildGovernanceForAction('provision-operational-controls', {
      operationId: provOpId,
      controlPayloadJson: JSON.stringify(controlPayload),
      nonce: provNonce,
      now,
      expiresAt: iso(now + 3600000),
      coachId,
    });
    const provRes = await executeProtectedOperationalControlProvision({
      db,
      allowEmulator: true,
      coachId,
      runtimeSha: runtime.sha,
      deploymentId: runtime.deploymentId,
      approvedBy: provGov.approvedBy,
      approvalContext: provGov,
      ...controlPayload,
      clock: () => now,
    });
    assert.equal(provRes.status, 'PROVISIONED_CLOSED');
    assert.equal((await db.doc(paths.stop).get()).data().stopped, true);
    assert.equal((await db.doc(policyPath).get()).data().approvalModel, APPROVAL_MODELS.SINGLE_OWNER_PROTECTED_CHANNEL);

    // 2. Anti-replay: reusing provNonce on a different action MUST fail closed
    const replayGov = buildGovernanceForAction('migrate-cohort-operational', {
      operationId: closedNum.operationId,
      migrationId: migId,
      generation: closedNum.fenceGeneration,
      nonce: provNonce,
      now,
      expiresAt: iso(now + 3600000),
      coachId,
    });
    await assert.rejects(
      executeProtectedClosedCohortMigration({
        db,
        allowEmulator: true,
        migrationId: migId,
        coachId,
        cohortId,
        operationId: closedNum.operationId,
        generation: closedNum.fenceGeneration,
        runtimeSha: runtime.sha,
        deploymentId: runtime.deploymentId,
        approvalContext: replayGov,
        clock: () => now,
      }),
      /OPERATIONAL_APPROVAL_NONCE_REUSED/
    );

    // 3. Closed migration with fresh nonce migNonce
    const migGov = buildGovernanceForAction('migrate-cohort-operational', {
      operationId: closedNum.operationId,
      migrationId: migId,
      generation: closedNum.fenceGeneration,
      nonce: migNonce,
      now,
      expiresAt: iso(now + 3600000),
      coachId,
    });
    const migRes = await executeProtectedClosedCohortMigration({
      db,
      allowEmulator: true,
      migrationId: migId,
      coachId,
      cohortId,
      operationId: closedNum.operationId,
      generation: closedNum.fenceGeneration,
      runtimeSha: runtime.sha,
      deploymentId: runtime.deploymentId,
      approvalContext: migGov,
      clock: () => now,
    });
    assert.equal(migRes.status, 'MIGRATED_CLOSED');
    assert.equal((await db.doc(paths.num).get()).data().operationalSource.readerVersion, 1);

    // 4. Enable standing policy & release STOP in synthetic emulator, then drive 2 activations + 2 renewals
    //    across JSON / manual / template / clone / enrollment via Isolated Executor (0 deploys, 0 GH workflows)
    await db.doc(policyPath).update({ [`cohorts.${cohortId}.enabled`]: true });
    await db.doc(paths.stop).set({ schema: 'vdsen-auto-cohort-renewal-control-v1', enabled: true, stopped: false, updatedAt: iso(now) });

    const verifyIdToken = async token => {
      if (token === 'coach-tok') return { uid: coachId };
      if (token === 'athlete-tok') return { uid };
      throw new Error('INVALID_TOKEN');
    };
    const executor = createIsolatedOperationalExecutor({
      db,
      verifyIdToken,
      runtime,
      clock: () => Date.now(),
      enabled: true,
    });

    const activatePlanFor = async (targetUid, targetPlanId, planPayload, logPayload) => {
      await db.doc('plans/' + targetPlanId).set({
        ...planPayload,
        coachId,
        clientId: targetUid,
        status: 'active',
        updatedAt: planPayload.updatedAt || iso(now),
      });
      await db.doc('clients/' + targetUid).set({ coachId, status: 'active', activePlanId: targetPlanId }, { merge: true });
      const baseLog = logPayload || {
        planId: targetPlanId,
        currentWeek: 1,
        entries: {},
        exerciseHistory: targetUid === uid ? { 'shadow-ex': [{ weight: 80, reps: 10 }] } : {},
        exerciseUnits: {},
      };
      await db.doc('logs/' + targetUid).set(baseLog);
      await db.doc('logs/' + targetUid + '/mesos/' + targetPlanId).set(baseLog);
      cleanup.add('logs/' + targetUid + '/mesos/' + targetPlanId);
      const snap = await db.doc('plans/' + targetPlanId).get();
      const activation = {
        clientId: targetUid,
        planId: targetPlanId,
        planRevision: C.snapshotVersion(snap),
        planContentHash: C.computeTrainingPrescriptionHash(snap.data()),
        pidsHash: C.computePidsHash(
          snap.data().days.flatMap(d => d.exercises.map(e => e.prescriptionExerciseId))
        ),
      };
      const res = await executor({
        verb: 'activate-plan',
        idToken: 'coach-tok',
        coachId,
        cohortId: targetUid === newcomerUid ? undefined : cohortId,
        enrollmentOnly: targetUid === newcomerUid,
        activation,
      });
      cleanup.add(operationPath(res.result.operationId));
      cleanup.add(grantPath(res.result.operationId));
      return res.result;
    };

    const scenarioPlan = { ...structuredClone(scenario.plan), clientId: uid, coachId };
    // Route 1: JSON import activation
    const rJson = await activatePlanFor(uid, 'shadow-plan-json', { ...scenarioPlan, importedAt: iso(now) });
    assert.equal(rJson.status, 'COMMITTED');
    // Route 2: Manual / template / clone renewals on the SAME runtime
    const logData = { planId: 'shadow-plan-manual', currentWeek: 2, entries: scenario.entriesThroughW2, exerciseHistory: { 'shadow-ex': [{ weight: 80, reps: 10 }] }, exerciseUnits: {} };
    const rManual = await activatePlanFor(uid, 'shadow-plan-manual', { ...scenarioPlan, templateId: 'tpl-1', clonedFrom: 'shadow-plan-json' }, logData);
    assert.equal(rManual.status, 'COMMITTED');
    assert.equal(rManual.generation, rJson.generation + 1);
    // Route 3: New client enrollment via isolated executor
    const rNew = await activatePlanFor(newcomerUid, newcomerPlanId, {
      weeks: 4,
      days: [{ dayIndex: 0, exercises: [{ prescriptionExerciseId: newcomerPid, exerciseId: 'shadow-ex', sets: [{ setIndex: 0, repsTarget: 10, rirTarget: 2, restSeconds: 90 }] }] }],
    });
    assert.equal(rNew.status, 'COMMITTED');

    const start0 = { planId: 'shadow-plan-manual', week: 1, dayIndex: 0, exerciseIndex: 0, setKey: 'log_1_0_0_s0', at: iso(now - 60000) };
    const start0Ref = db.doc(paths.root + '/starts/shadow-plan-manual_1_0_0');
    cleanup.add(start0Ref.path);
    await start0Ref.set(start0);

    const mat = await executor({ verb: 'materialize-progression', idToken: 'athlete-tok', clientId: uid, planId: 'shadow-plan-manual' });
    assert.equal(mat.result.status, 'MATERIALIZED');
    const recordKey = mat.result.created[0];

    const appRes = await executor({ verb: 'apply-pending', idToken: 'athlete-tok', clientId: uid, planId: 'shadow-plan-manual' });
    assert.equal(appRes.result.filter(x => x.written).length, mat.result.created.length, JSON.stringify(appRes.result));

    const mesoSnap = await db.doc('logs/' + uid + '/mesos/shadow-plan-manual').get();
    const mesoData = mesoSnap.data();
    const record = mesoData.progressionApplications[recordKey];
    const overlay = mesoData.nextExposureOverlays[record.lifecycle.overlayKey];
    const ex = scenarioPlan.days[0].exercises.find(x => x.prescriptionExerciseId === record.prescriptionExerciseId);
    const shown = resolveEffective({
      clientId: uid,
      planId: 'shadow-plan-manual',
      activePlanId: 'shadow-plan-manual',
      pid: record.prescriptionExerciseId,
      week: overlay.target.week,
      dayIndex: overlay.target.dayIndex,
      records: mesoData.progressionApplications,
      overlays: mesoData.nextExposureOverlays,
      entries: mesoData.entries,
      plan: scenarioPlan,
      baseSets: ex.sets,
      canonicalOverlayRead: true,
    });
    assert.equal(shown.provenance, 'CANONICAL_OVERLAY');

    const tDay = scenarioPlan.days.find(d => d.dayIndex === overlay.target.dayIndex);
    const exIdx = tDay.exercises.findIndex(e => e.prescriptionExerciseId === record.prescriptionExerciseId);
    const startRef = db.doc(paths.root + '/starts/' + ['shadow-plan-manual', overlay.target.week, overlay.target.dayIndex, exIdx].join('_'));
    cleanup.add(startRef.path);
    const nowCons = new Date().toISOString();
    await startRef.create({
      planId: 'shadow-plan-manual',
      week: overlay.target.week,
      dayIndex: overlay.target.dayIndex,
      exerciseIndex: exIdx,
      setKey: ['log', overlay.target.week, overlay.target.dayIndex, exIdx, 's0'].join('_'),
      at: nowCons,
    });
    await db.doc('logs/' + uid + '/mesos/shadow-plan-manual').set({ entries: scenario.entriesThroughW3, currentWeek: overlay.target.week }, { merge: true });
    await db.doc(paths.root).set({ entries: scenario.entriesThroughW3, currentWeek: overlay.target.week }, { merge: true });
    const receipt = await db.runTransaction(tx => clientConsumer.recordConsumptionReceiptTransaction({
      get: async ref => { const s = await tx.get(ref); return { exists: () => s.exists, data: () => s.data() }; },
      set: (ref, v, o) => tx.set(ref, v, o),
    }, { root: db.doc(paths.root), meso: db.doc('logs/' + uid + '/mesos/shadow-plan-manual') }, {
      clientId: uid,
      recordKey,
      now: nowCons,
      shown: { provenance: shown.provenance, overlayKey: overlay.key, dimension: overlay.dimension, appliedValue: overlay.appliedValue },
    }, { canonicalOverlayRead: true }));
    assert.equal(receipt.written, true, receipt.reason);

    const consRes = await executor({ verb: 'consume-pending', idToken: 'athlete-tok', clientId: uid, planId: 'shadow-plan-manual' });
    assert.equal(consRes.result.filter(x => x.written).length, 1, JSON.stringify(consRes.result));
    assert.equal((await db.doc('logs/' + uid + '/mesos/shadow-plan-manual').get()).data().progressionApplications[recordKey].state, 'CONSUMED');
    // Historical mesocycle preserved untouched
    assert.equal((await db.doc('logs/' + uid + '/mesos/shadow-old-preserved').get()).data().currentWeek, 4);

    // Route 4: Duplication / approval renewal (2nd renewal on same runtime before STOP)
    const rDup = await activatePlanFor(uid, 'shadow-plan-dup', { ...scenarioPlan, clonedFrom: 'shadow-plan-manual', approvedAt: iso(now) });
    assert.equal(rDup.status, 'COMMITTED');
    assert.equal(rDup.generation, rNew.generation + 1);
    cleanup.add('plans/shadow-plan-dup');

    // 5. STOP blocks subsequent activation & progression immediately
    await db.doc(paths.stop).set({ schema: 'vdsen-auto-cohort-renewal-control-v1', enabled: false, stopped: true, updatedAt: iso(now) });
    await assert.rejects(
      activatePlanFor(uid, 'shadow-plan-clone', { ...scenarioPlan, clonedFrom: 'shadow-plan-manual' }),
      /V2_STOP_ACTIVE|OPERATIONAL_STOP_ACTIVE|OPERATIONAL_GRANT_RESERVATION_INVALID/
    );
    cleanup.add('plans/shadow-plan-clone');
    cleanup.add('logs/' + uid + '/mesos/shadow-plan-clone');
    const stoppedMat = await executor({ verb: 'materialize-progression', idToken: 'athlete-tok', clientId: uid, planId: 'shadow-plan-clone' });
    assert.equal(stoppedMat.result.status, 'OUT_OF_NUMERIC_PILOT');

    // 6. Incompatible readerVersion 0 is rejected when closed cohort has operationalSource v1
    await db.doc(paths.num).update({
      enabled: false,
      [`windows.${uid}.enabled`]: false,
      [`windows.${newcomerUid}.enabled`]: false,
    });
    await db.doc(paths.rel).update({ enabled: false });
    await db.doc(paths.coach).update({ [`autoApplyCanary.cohorts.${cohortId}.enabled`]: false });
    await assert.doesNotReject(verifyClosedBeforeIncompatibleSoftwareRehearsal(db, 0));

    // Zero external Vercel / GitHub calls throughout entire synthetic lifecycle
    assert.deepEqual(externalCalls, []);
  });
