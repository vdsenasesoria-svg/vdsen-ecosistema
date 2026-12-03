'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const C = require('../api/_numericPilotContract.js');
const { rearmV2Transaction } = require('../scripts/pilot/renewal-fence-v2.cjs');

test('V2 synthetic rearm and concurrent plan change serialize in Firestore emulator', { timeout: 30000 }, async () => {
  const projectId = process.env.GCLOUD_PROJECT, host = process.env.FIRESTORE_EMULATOR_HOST;
  assert.match(projectId || '', /^demo-/); assert.match(host || '', /^127\.0\.0\.1:\d+$/);
  const app = initializeApp({ projectId }, 'fictional-v2-fence');
  const db = getFirestore(app), planRef = db.doc('plans/v2-plan');
  const paths = ['clients/v2-client', 'plans/v2-plan', 'logs/v2-client', 'logs/v2-client/mesos/v2-plan', 'coaches/v2-coach',
    'releaseControl/autonomousProgression_cohort_cohort-01', 'releaseControl/numericPilot_cohort_cohort-01',
    'releaseControl/numericPilotGlobalLock', 'releaseControl/numericPilot/operations/v2-operation'];
  const plan = { coachId: 'v2-coach', clientId: 'v2-client', days: [{ exercises: [{ prescriptionExerciseId: 'pid1' }] }] };
  const log = { planId: 'v2-plan', currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} };
  try {
    await Promise.all(paths.map(path => db.doc(path).delete()));
    await planRef.set(plan);
    const version = C.snapshotVersion(await planRef.get());
    const w = { schema: C.COHORT_SCHEMA_V2, mode: 'NUMERIC_APPLY', uid: 'v2-client', coachId: 'v2-coach', cohortId: 'cohort-01',
      planId: 'v2-plan', planVersion: 'training-sha256-v1:' + C.computeTrainingPrescriptionHash(plan), planContentHash: C.computeTrainingPrescriptionHash(plan), pids: ['pid1'],
      pidsHash: C.computePidsHash(['pid1']), pidCount: 1, bindingVersion: 2, fenceGeneration: 1,
      operationId: 'v2-operation', runtimeSha: 'a'.repeat(40), startsAt: '2026-01-01T00:00:00Z', expiresAt: '2026-01-02T00:00:00Z' };
    await Promise.all([
      db.doc('clients/v2-client').set({ coachId: 'v2-coach', activePlanId: 'v2-plan' }),
      db.doc('logs/v2-client').set(log), db.doc('logs/v2-client/mesos/v2-plan').set(log),
      db.doc('coaches/v2-coach').set({ autoApplyCanary: { enabled: false } }),
      db.doc('releaseControl/autonomousProgression_cohort_cohort-01').set({ enabled: false, cohortId: 'cohort-01' }),
      db.doc('releaseControl/numericPilot_cohort_cohort-01').set({ enabled: false, cohortId: 'cohort-01' }),
      db.doc('releaseControl/numericPilotGlobalLock').set({ activeOperationId: w.operationId, version: 1, leaseExpiresAt: '2026-01-01T18:00:00Z' }),
      db.doc('releaseControl/numericPilot/operations/v2-operation').set({ schema: 'vdsen-numeric-operations-ledger-v1', status: 'REARMING', bindingVersion: 2,
        operationId: w.operationId, coachUid: w.coachId, cohortId: w.cohortId, runtimeSha: w.runtimeSha, fenceGeneration: 1,
        scope: { clientIds: [w.uid] }, windows: { [w.uid]: w } }),
    ]);
    let observed, release, attempts = 0;
    const sawRead = new Promise(resolve => { observed = resolve; });
    const resume = new Promise(resolve => { release = resolve; });
    const wrapped = { doc: path => db.doc(path), runTransaction: fn => db.runTransaction(async tx => {
      attempts++;
      return fn({ get: async ref => { const snap = await tx.get(ref);
        if (ref.path === 'plans/v2-plan' && attempts === 1) { observed(); await resume; }
        return snap; }, set: (ref, value, opts) => tx.set(ref, value, opts) });
    }) };
    const input = { coachId: w.coachId, cohortId: w.cohortId, operationId: w.operationId,
      generation: 1, windows: [w], clock: () => Date.parse('2026-01-01T12:00:00Z') };
    const operation = rearmV2Transaction(wrapped, input);
    await sawRead;
    const update = planRef.update({ days: [{ exercises: [{ prescriptionExerciseId: 'pid2' }] }] });
    release();
    const settled = await Promise.allSettled([operation, update]);
    assert.equal(settled[1].status, 'fulfilled');
    const currentPlan = await planRef.get();
    assert.notEqual(C.snapshotVersion(currentPlan), version);
    const fence = (await db.doc('releaseControl/numericPilot_cohort_cohort-01').get()).data();
    if (settled[0].status === 'fulfilled') {
      // When the update serializes after the rearm, a V2 consumer must still
      // reject its now-stale plan version before it writes.
      const rel = (await db.doc('releaseControl/autonomousProgression_cohort_cohort-01').get()).data();
      const op = (await db.doc('releaseControl/numericPilot/operations/v2-operation').get()).data();
      const checked = C.validateFencedBindingV2({ now: input.clock(), window: w, fence: fence.windows[w.uid], release: rel,
        operation: op, client: { coachId: w.coachId, activePlanId: w.planId },
        plan: currentPlan.data(), planVersion: C.snapshotVersion(currentPlan), root: log, meso: log });
      assert.equal(checked.ok, false);
    } else assert.equal(fence.enabled, false);
    assert.deepEqual((await db.doc('logs/v2-client').get()).data(), log);
  } finally { await Promise.all(paths.map(path => db.doc(path).delete())); await deleteApp(app); }
});
