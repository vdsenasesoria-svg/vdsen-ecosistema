'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');

const { createFirestoreRestTxDb } = require('../scripts/pilot/v2-transition-runner.cjs');
const {
  executeProtectedOperationalControlProvision,
  alignClosedCohortWindowsTransaction,
  executeProtectedClosedCohortMigration,
  executeProtectedClosedCohortRollback,
} = require('../scripts/pilot/operational-source-migration.cjs');
const progression = require('../api/_autonomousProgression.js');
const { paths, cohortId, uid } = require('./helpers/operational-shadow.cjs');
const { seed, runtime, coachId, lockPath } = require('./helpers/operational-writer.cjs');

function makeHistory(entryCount = 178, historyCount = 46) {
  const entries = {};
  for (let i = 1; i <= entryCount; i += 1) {
    entries['hist_' + i] = {
      pid: 'old-pid-' + ((i % historyCount) + 1),
      week: 1 + (i % 4),
      day: 1 + (i % 3),
      done: true,
      sts: 1700000000000 + i,
    };
  }
  const exerciseHistory = {};
  for (let i = 1; i <= historyCount; i += 1) {
    exerciseHistory['old-pid-' + i] = { lastWeight: 40 + i, lastReps: 10 };
  }
  return { entries, exerciseHistory };
}

test('cohort-03 UNSTARTED_MESOCYCLE: aligns closed, migrates closed, preserves 178 entries + 46 exerciseHistory with 0 log writes, blocks premature progression, and supports post-upgrade rollback + grant renewal', { timeout: 45000 }, async t => {
  const projectId = process.env.GCLOUD_PROJECT;
  assert.match(projectId || '', /^demo-/);
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
  const emuProjectId = projectId + '-c03-align';
  const app = initializeApp({ projectId: emuProjectId }, 'c03-unstarted-meso-emu');
  const db = getFirestore(app);

  const now = Date.now();
  const iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const docs = seed(now);
  const previous = structuredClone(docs[paths.num]);
  delete previous.operationalSource;
  previous.windows[uid].enabled = false;
  docs[paths.num] = previous;
  docs[paths.global].enabled = false;
  docs[paths.stop] = { schema: 'vdsen-auto-cohort-renewal-control-v1', enabled: false, stopped: true };
  delete docs[paths.runtime];

  const oldPlanId = docs[paths.client].activePlanId;
  const newPlanId = 'c03-active-unstarted-01';
  const newPid = 'c03-pid-01';
  const { entries, exerciseHistory } = makeHistory(178, 46);

  // Root logbook still points to replaced predecessor plan; predecessor archive preserves 100% of root;
  // active plan mesocycle doc logs/{uid}/mesos/{newPlanId} does NOT exist yet.
  docs[paths.client] = { coachId, status: 'active', activePlanId: newPlanId };
  docs['plans/' + newPlanId] = {
    coachId,
    clientId: uid,
    status: 'active',
    updatedAt: iso(now),
    weeks: 4,
    days: [{
      dayIndex: 0,
      exercises: [{
        prescriptionExerciseId: newPid,
        exerciseId: 'shadow-ex',
        sets: [{ setIndex: 0, repsTarget: 10, rirTarget: 2, restSeconds: 90 }],
      }],
    }],
  };
  docs['logs/' + uid] = {
    planId: oldPlanId,
    currentWeek: 5,
    entries,
    exerciseHistory,
  };
  docs['logs/' + uid + '/mesos/' + oldPlanId] = {
    planId: oldPlanId,
    currentWeek: 5,
    entries: Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, { ...v, sts: v.sts + 1234 }])),
    exerciseHistory: { ...exerciseHistory },
    exerciseUnits: {},
  };

  const prefix = 'releaseControl/numericPilot/';
  const alignedOpId = 'c03-aligned-op-01';
  const migrationId = 'c03-mig-01';
  const rollbackId1 = 'c03-rb-01';
  const rollbackId2 = 'c03-rb-02';
  const cleanup = [
    ...Object.keys(docs),
    'plans/' + newPlanId,
    paths.stop,
    paths.runtime,
    prefix + 'operations/' + alignedOpId,
    prefix + 'operationalMigrationAuthorizations/' + migrationId,
    prefix + 'operationalMigrationReceipts/' + migrationId,
    prefix + 'operationalMigrationAuthorizations/' + rollbackId1,
    prefix + 'operationalMigrationAuthorizations/' + rollbackId2,
    prefix + 'operations/' + rollbackId2,
  ];
  t.after(async () => {
    await Promise.all(cleanup.map(p => db.doc(p).delete().catch(() => {})));
    await deleteApp(app);
  });

  const batch = db.batch();
  for (const [p, d] of Object.entries(docs)) batch.set(db.doc(p), d);
  await batch.commit();

  const restDb = createFirestoreRestTxDb({ projectId: emuProjectId });

  // 1. Provision closed operational controls (STOP active, runtime enabled, grant created)
  await executeProtectedOperationalControlProvision({
    db: restDb,
    coachId,
    runtimeSha: runtime.sha,
    deploymentId: runtime.deploymentId,
    approvedBy: 'owner-c03-test',
    clock: () => now,
    allowEmulator: true,
  });

  // 2. Fail closed when STOP is disabled
  await db.doc(paths.stop).set({ enabled: true, stopped: false }, { merge: true });
  await assert.rejects(
    alignClosedCohortWindowsTransaction({
      db: restDb,
      coachId,
      cohortId,
      operationId: previous.operationId,
      newOperationId: alignedOpId,
      generation: previous.fenceGeneration,
      runtimeSha: runtime.sha,
      approvedBy: 'owner-c03-test',
      clock: () => now,
      allowEmulator: true,
    }),
    /ALIGN_CLOSED_FLEET_NOT_CLOSED/,
  );
  await db.doc(paths.stop).set({ enabled: false, stopped: true }, { merge: true });

  // 3. Fail closed when predecessor archive is incomplete (missing 1 of 46 exerciseHistory)
  const brokenArchive = structuredClone(docs['logs/' + uid + '/mesos/' + oldPlanId]);
  delete brokenArchive.exerciseHistory['old-pid-46'];
  await db.doc('logs/' + uid + '/mesos/' + oldPlanId).set(brokenArchive);
  await assert.rejects(
    alignClosedCohortWindowsTransaction({
      db: restDb,
      coachId,
      cohortId,
      operationId: previous.operationId,
      newOperationId: alignedOpId,
      generation: previous.fenceGeneration,
      runtimeSha: runtime.sha,
      approvedBy: 'owner-c03-test',
      clock: () => now,
      allowEmulator: true,
    }),
    /ALIGN_CLOSED_LOG_MIRROR_REQUIRED/,
  );

  // Restore complete archive
  await db.doc('logs/' + uid + '/mesos/' + oldPlanId).set(docs['logs/' + uid + '/mesos/' + oldPlanId]);

  // 3b. Fail closed when allowUnstartedMesocycle is false (default strict mirror mode)
  await assert.rejects(
    alignClosedCohortWindowsTransaction({
      db: restDb,
      coachId,
      cohortId,
      operationId: previous.operationId,
      newOperationId: alignedOpId,
      generation: previous.fenceGeneration,
      runtimeSha: runtime.sha,
      approvedBy: 'owner-c03-test',
      clock: () => now,
      allowEmulator: true,
    }),
    /ALIGN_CLOSED_LOG_MIRROR_REQUIRED/,
  );

  // 4. Fail closed on incompatible coach / incompatible client
  await assert.rejects(
    alignClosedCohortWindowsTransaction({
      db: restDb,
      coachId: 'other-coach-999',
      cohortId,
      operationId: previous.operationId,
      newOperationId: alignedOpId,
      generation: previous.fenceGeneration,
      runtimeSha: runtime.sha,
      approvedBy: 'owner-c03-test',
      allowUnstartedMesocycle: true,
      clock: () => now,
      allowEmulator: true,
    }),
    /ALIGN_CLOSED_COHORT_NOT_CLOSED/,
  );

  // 4b. Fail closed on incompatible client (plan.clientId !== uid)
  await db.doc('plans/' + newPlanId).set({ clientId: 'different-client-999' }, { merge: true });
  await assert.rejects(
    alignClosedCohortWindowsTransaction({
      db: restDb,
      coachId,
      cohortId,
      operationId: previous.operationId,
      newOperationId: alignedOpId,
      generation: previous.fenceGeneration,
      runtimeSha: runtime.sha,
      approvedBy: 'owner-c03-test',
      allowUnstartedMesocycle: true,
      clock: () => now,
      allowEmulator: true,
    }),
    /ALIGN_CLOSED_PLAN_INVALID/,
  );
  await db.doc('plans/' + newPlanId).set({ clientId: uid }, { merge: true });

  // 5. Concurrent alignment calls (using Admin SDK tx with built-in ABORTED retry):
  //    at least 1 aligns, 0 duplicate writes, and any retry sees ALREADY_ALIGNED
  const [r1, r2] = await Promise.allSettled([
    alignClosedCohortWindowsTransaction({
      db,
      coachId,
      cohortId,
      operationId: previous.operationId,
      newOperationId: alignedOpId,
      generation: previous.fenceGeneration,
      runtimeSha: runtime.sha,
      approvedBy: 'owner-c03-test',
      allowUnstartedMesocycle: true,
      clock: () => now,
      allowEmulator: true,
    }),
    alignClosedCohortWindowsTransaction({
      db,
      coachId,
      cohortId,
      operationId: previous.operationId,
      newOperationId: alignedOpId,
      generation: previous.fenceGeneration,
      runtimeSha: runtime.sha,
      approvedBy: 'owner-c03-test',
      allowUnstartedMesocycle: true,
      clock: () => now,
      allowEmulator: true,
    }),
  ]);
  const fulfilled = [r1, r2].filter(r => r.status === 'fulfilled').map(r => r.value);
  const errors = [r1, r2].filter(r => r.status === 'rejected').map(r => r.reason && r.reason.message);
  assert.ok(fulfilled.length >= 1, 'At least one concurrent alignment must succeed: ' + errors.join(' | '));
  assert.ok(fulfilled.some(v => v.status === 'ALIGNED_CLOSED'));

  // 6. Legitimate retry after lost confirmation returns ALREADY_ALIGNED cleanly
  const retry = await alignClosedCohortWindowsTransaction({
    db: restDb,
    coachId,
    cohortId,
    operationId: previous.operationId,
    newOperationId: alignedOpId,
    generation: previous.fenceGeneration,
    runtimeSha: runtime.sha,
    approvedBy: 'owner-c03-test',
    allowUnstartedMesocycle: true,
    clock: () => now,
    allowEmulator: true,
  });
  assert.equal(retry.status, 'ALREADY_ALIGNED');

  // Verify ZERO writes to client logbook & full preservation of 178 entries + 46 exerciseHistory
  const rootAfter = (await db.doc('logs/' + uid).get()).data();
  const activeMesoAfter = await db.doc('logs/' + uid + '/mesos/' + newPlanId).get();
  const oldArchiveAfter = (await db.doc('logs/' + uid + '/mesos/' + oldPlanId).get()).data();
  assert.equal(activeMesoAfter.exists, false, 'Active unstarted mesocycle doc must NOT be fabricated');
  assert.equal(rootAfter.planId, oldPlanId);
  assert.equal(Object.keys(rootAfter.entries).length, 178);
  assert.equal(Object.keys(rootAfter.exerciseHistory).length, 46);
  assert.equal(Object.keys(oldArchiveAfter.entries).length, 178);
  assert.equal(Object.keys(oldArchiveAfter.exerciseHistory).length, 46);

  // Verify alignment ledger records UNSTARTED_MESOCYCLE explicitly
  const alignedOpDoc = (await db.doc(prefix + 'operations/' + alignedOpId).get()).data();
  assert.equal(alignedOpDoc.operationalAlignment.memberLogStates[uid].status, 'UNSTARTED_MESOCYCLE');
  assert.equal(alignedOpDoc.operationalAlignment.memberLogStates[uid].archivedPredecessorPlanId, oldPlanId);
  assert.deepEqual(alignedOpDoc.operationalAlignment.unstartedMesocycleClients, [uid]);

  // 7. Closed migration succeeds while remaining closed (enabled=false)
  await executeProtectedOperationalControlProvision({
    db: restDb,
    coachId,
    runtimeSha: runtime.sha,
    deploymentId: runtime.deploymentId,
    migrationGrant: {
      migrationId,
      cohortId,
      operationId: alignedOpId,
      generation: alignedOpDoc.fenceGeneration,
      startsAt: iso(now - 60000),
      expiresAt: iso(now + 3600000),
    },
    rollbackGrant: {
      migrationId,
      rollbackId: rollbackId1,
      cohortId,
      generation: alignedOpDoc.fenceGeneration,
      startsAt: iso(now - 60000),
      expiresAt: iso(now + 3600000),
    },
    approvedBy: 'owner-c03-test',
    clock: () => now,
    allowEmulator: true,
  });
  const migrated = await executeProtectedClosedCohortMigration({
    db: restDb,
    coachId,
    cohortId,
    operationId: alignedOpId,
    migrationId,
    generation: alignedOpDoc.fenceGeneration,
    runtimeSha: runtime.sha,
    deploymentId: runtime.deploymentId,
    clock: () => now,
    allowEmulator: true,
  });
  assert.equal(migrated.status, 'MIGRATED_CLOSED');
  const numMigrated = (await db.doc(paths.num).get()).data();
  assert.equal(numMigrated.enabled, false);
  assert.equal(numMigrated.operationalSource.readerVersion, 1);

  // 8. Prove UNSTARTED_MESOCYCLE cannot materialize, applyPending, or consumePending (closed AND open allowlist)
  const matClosed = await progression.materialize(db, uid, newPlanId, () => now, {
    operationalAuthority: { enabled: true, runtime: { sha: runtime.sha, deploymentId: runtime.deploymentId } },
  });
  assert.equal(matClosed.status, 'OUT_OF_NUMERIC_PILOT');
  const prevGlobalDoc = (await db.doc(paths.global).get()).data();
  await db.doc(paths.global).set({
    schema: 'vdsen-autonomous-release-v1',
    enabled: true,
    clientIds: [uid],
    expiresAt: iso(now + 3600000),
  }, { merge: true });
  const matDirect = await progression.materialize(db, uid, newPlanId, () => iso(now));
  await db.doc(paths.global).set(prevGlobalDoc);
  assert.equal(matDirect.status, 'UNSTARTED_MESOCYCLE');
  assert.equal(matDirect.written, false);
  assert.deepEqual(matDirect.created, []);
  const applied = await progression.applyPending(db, uid, newPlanId, () => now, {
    operationalAuthority: { enabled: true, runtime: { sha: runtime.sha, deploymentId: runtime.deploymentId } },
  });
  assert.deepEqual(applied, []);
  const consumed = await progression.consumePending(db, uid, newPlanId, () => now, {
    operationalAuthority: { enabled: true, runtime: { sha: runtime.sha, deploymentId: runtime.deploymentId } },
  });
  assert.deepEqual(consumed, []);
  assert.equal((await db.doc('logs/' + uid + '/mesos/' + newPlanId).get()).exists, false);

  // 9. Post-runtime-upgrade rollback compatibility + RollbackGrant renewal without altering historical receipt
  const nextRuntimeSha = 'f'.repeat(40);
  const nextDeploymentId = 'dpl_NextCompatRuntime99';
  await executeProtectedOperationalControlProvision({
    db: restDb,
    coachId,
    runtimeSha: nextRuntimeSha,
    deploymentId: nextDeploymentId,
    rollbackGrant: {
      migrationId,
      rollbackId: rollbackId2,
      cohortId,
      generation: alignedOpDoc.fenceGeneration,
      startsAt: iso(now - 60000),
      expiresAt: iso(now + 7200000),
    },
    approvedBy: 'owner-c03-test',
    clock: () => now + 60000,
    allowEmulator: true,
  });
  // Historical migration receipt must remain untouched
  const receiptAfterRenewal = (await db.doc(prefix + 'operationalMigrationReceipts/' + migrationId).get()).data();
  assert.equal(receiptAfterRenewal.identity.runtimeSha, runtime.sha);
  assert.equal(receiptAfterRenewal.identity.deploymentId, runtime.deploymentId);

  // Rollback executes cleanly under the newer compatible readerVersion=1 runtime
  const rolledBack = await executeProtectedClosedCohortRollback({
    db: restDb,
    coachId,
    cohortId,
    migrationId,
    rollbackId: rollbackId2,
    generation: alignedOpDoc.fenceGeneration,
    clock: () => now + 120000,
    allowEmulator: true,
  });
  assert.equal(rolledBack.status, 'ROLLED_BACK_CLOSED');
  const rbReceipt = (await db.doc(prefix + 'operations/' + rollbackId2).get()).data();
  assert.equal(rbReceipt.operationalRollback.originalMigrationRuntimeSha, runtime.sha);
  assert.equal(rbReceipt.operationalRollback.rollbackRuntimeSha, nextRuntimeSha);
  assert.equal(rbReceipt.operationalRollback.rollbackDeploymentId, nextDeploymentId);
});

test('alignClosedCohortWindowsTransaction excludes cardio PIDs, fails closed on null buildV2Window, and recovers malformed alignment windows', { timeout: 45000 }, async t => {
  const projectId = process.env.GCLOUD_PROJECT;
  assert.match(projectId || '', /^demo-/);
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
  const emuProjectId = projectId + '-c03-cardio';
  const app = initializeApp({ projectId: emuProjectId }, 'c03-cardio-guard-emu');
  const db = getFirestore(app);
  t.after(() => deleteApp(app));

  const now = Date.now();
  const iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const docs = seed(now);
  const previous = structuredClone(docs[paths.num]);
  delete previous.operationalSource;
  previous.windows[uid].enabled = false;
  docs[paths.num] = previous;
  docs[paths.global].enabled = false;
  docs[paths.stop] = { schema: 'vdsen-auto-cohort-renewal-control-v1', enabled: false, stopped: true };
  delete docs[paths.runtime];

  const planId = docs[paths.client].activePlanId;
  const strengthPid = docs[paths.plan].days[0].exercises[0].prescriptionExerciseId;
  const cardioPid = 'pid-cardio-ignored-1';
  docs[paths.plan] = {
    ...docs[paths.plan],
    days: [
      {
        dayIndex: 1,
        exercises: [
          { name: 'Sentadilla', prescriptionExerciseId: strengthPid, sets: [{ reps: 8, weightKg: 80 }] },
          { name: 'Bici estatica', exerciseType: 'cardio', prescriptionExerciseId: cardioPid, durationMin: 20 },
        ],
      },
    ],
  };

  for (const [docPath, docData] of Object.entries(docs)) {
    await db.doc(docPath).set(docData);
  }
  const prefix = 'releaseControl/numericPilot/';
  await db.doc(lockPath).set({
    schema: 'vdsen-numeric-global-lock-v1',
    status: 'IDLE',
    version: previous.fenceGeneration,
    activeOperationId: null,
    leaseExpiresAt: null,
    pendingQueue: [],
  });
  await db.doc(prefix + 'operations/' + previous.operationId).set({
    schema: 'vdsen-numeric-operations-ledger-v1',
    bindingVersion: 2,
    coachUid: coachId,
    cohortId,
    operationId: previous.operationId,
    fenceGeneration: previous.fenceGeneration,
    status: 'RESERVED',
    coverageStatus: 'EXACT',
    exactCoverageVerified: true,
    coverageCustodyDigest: 'b'.repeat(64),
    scope: { enabled: false, cohort: true, cohortId, clientIds: [uid] },
  });

  const restDb = createFirestoreRestTxDb({ projectId: emuProjectId, emulatorHost: process.env.FIRESTORE_EMULATOR_HOST });

  // 1. Fail closed when buildV2Window returns null (window TTL > 31 days) without mutating Firestore
  await assert.rejects(
    alignClosedCohortWindowsTransaction({
      db: restDb,
      coachId,
      cohortId,
      operationId: previous.operationId,
      newOperationId: 't890-c03-fail-ttl-01',
      generation: previous.fenceGeneration,
      runtimeSha: runtime.sha,
      approvedBy: 'owner-c03-test',
      startsAt: iso(now - 60000),
      expiresAt: iso(now + 40 * 86400000),
      allowUnstartedMesocycle: true,
      clock: () => now,
      allowEmulator: true,
    }),
    /ALIGN_CLOSED_WINDOW_BUILD_FAILED/,
  );
  const postFailNum = (await db.doc(paths.num).get()).data();
  assert.equal(postFailNum.operationId, previous.operationId);
  assert.equal(postFailNum.windows[uid].uid, uid);

  // 2. Simulate prior alignment that wrote `{ enabled: false }` into windows[uid] and prove recovery + cardio exclusion
  await db.doc(prefix + 'operations/' + previous.operationId).set({
    operationalAlignment: { schema: 'vdsen-closed-cohort-alignment-v1' },
  }, { merge: true });
  await db.doc(paths.num).set({ windows: { [uid]: { enabled: false } } }, { merge: true });

  const recoveredOpId = 't890-c03-recovered-cardio-01';
  const recoveredAlign = await alignClosedCohortWindowsTransaction({
    db: restDb,
    coachId,
    cohortId,
    operationId: previous.operationId,
    newOperationId: recoveredOpId,
    generation: previous.fenceGeneration,
    runtimeSha: runtime.sha,
    approvedBy: 'owner-c03-test',
    allowUnstartedMesocycle: true,
    clock: () => now + 60000,
    allowEmulator: true,
  });
  assert.equal(recoveredAlign.status, 'ALIGNED_CLOSED');
  assert.equal(recoveredAlign.pidCount, 1);
  const recoveredNum = (await db.doc(paths.num).get()).data();
  assert.equal(recoveredNum.windows[uid].uid, uid);
  assert.equal(recoveredNum.windows[uid].planId, planId);
  assert.equal(recoveredNum.windows[uid].operationId, recoveredOpId);
  assert.equal(recoveredNum.windows[uid].fenceGeneration, recoveredAlign.generation);
  assert.deepEqual(recoveredNum.windows[uid].pids, [strengthPid]);

  // 3. Recovered alignment migrates cleanly
  const migId2 = 'mig-c03-recovered-01';
  await executeProtectedOperationalControlProvision({
    db: restDb,
    coachId,
    runtimeSha: runtime.sha,
    deploymentId: runtime.deploymentId,
    migrationGrant: {
      migrationId: migId2,
      cohortId,
      operationId: recoveredOpId,
      generation: recoveredAlign.generation,
      startsAt: iso(now),
      expiresAt: iso(now + 7200000),
    },
    approvedBy: 'owner-c03-test',
    clock: () => now + 90000,
    allowEmulator: true,
  });
  const migrated2 = await executeProtectedClosedCohortMigration({
    db: restDb,
    migrationId: migId2,
    coachId,
    cohortId,
    operationId: recoveredOpId,
    generation: recoveredAlign.generation,
    runtimeSha: runtime.sha,
    deploymentId: runtime.deploymentId,
    clock: () => now + 120000,
    allowEmulator: true,
  });
  assert.equal(migrated2.status, 'MIGRATED_CLOSED');
});
