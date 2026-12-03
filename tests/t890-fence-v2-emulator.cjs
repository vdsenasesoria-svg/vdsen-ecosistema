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

test('makeStatusHandler discovers V2 REQUESTED and REARMED operations in real Firestore emulator without composite indexes', { timeout: 30000 }, async () => {
  const projectId = process.env.GCLOUD_PROJECT, host = process.env.FIRESTORE_EMULATOR_HOST;
  assert.match(projectId || '', /^demo-/); assert.match(host || '', /^127\.0\.0\.1:\d+$/);
  const { createV2Request } = require('../scripts/pilot/renewal-fence-v2.cjs');
  const { makeStatusHandler } = require('../api/_planActivationSync.js');
  const app = initializeApp({ projectId }, 'fictional-v2-discovery-emu');
  const db = getFirestore(app);
  const paths = ['clients/v2-emu-client', 'plans/v2-emu-plan', 'logs/v2-emu-client', 'logs/v2-emu-client/mesos/v2-emu-plan',
    'coaches/v2-emu-coach', 'releaseControl/autonomousProgression_cohort_cohort-01', 'releaseControl/numericPilot_cohort_cohort-01',
    'releaseControl/numericPilotGlobalLock', 'releaseControl/numericPilot/operations/v2-emu-op'];
  const plan = { coachId: 'v2-emu-coach', clientId: 'v2-emu-client', days: [{ exercises: [{ prescriptionExerciseId: 'pid1' }] }] };
  const log = { planId: 'v2-emu-plan', currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} };
  const clock = () => Date.parse('2026-01-01T12:00:00Z');
  try {
    await Promise.all(paths.map(p => db.doc(p).delete()));
    await Promise.all([
      db.doc('clients/v2-emu-client').set({ coachId: 'v2-emu-coach', activePlanId: 'v2-emu-plan' }),
      db.doc('plans/v2-emu-plan').set(plan),
      db.doc('logs/v2-emu-client').set(log),
      db.doc('logs/v2-emu-client/mesos/v2-emu-plan').set(log),
      db.doc('coaches/v2-emu-coach').set({ autoApplyCanary: { enabled: false } }),
      db.doc('releaseControl/autonomousProgression_cohort_cohort-01').set({ enabled: false, cohortId: 'cohort-01' }),
      db.doc('releaseControl/numericPilot_cohort_cohort-01').set({ enabled: false, cohortId: 'cohort-01' }),
      db.doc('releaseControl/numericPilotGlobalLock').set({ activeOperationId: 'v2-emu-op', version: 1, leaseExpiresAt: '2026-01-01T18:00:00Z' }),
    ]);
    await createV2Request(db, {
      coachId: 'v2-emu-coach', cohortId: 'cohort-01', operationId: 'v2-emu-op', generation: 1,
      runtimeSha: 'a'.repeat(40), startsAt: '2026-01-01T00:00:00Z', expiresAt: '2026-01-02T00:00:00Z',
      clock, members: [{ uid: 'v2-emu-client', pids: ['pid1'] }],
    });
    const handler = makeStatusHandler({ db, verifyIdToken: async () => ({ uid: 'v2-emu-coach' }), clock });
    const call = async (query) => {
      const res = { code: 200, body: null, setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
      await handler({ method: 'GET', headers: { authorization: 'Bearer synthetic' }, query }, res);
      return res;
    };
    const r1 = await call({ clientId: 'v2-emu-client' });
    assert.equal(r1.code, 200);
    assert.equal(r1.body.bindingVersion, 2);
    assert.equal(r1.body.status, 'REQUESTED');
    assert.equal(r1.body.discoveryState, 'DISCOVERED_UNVERIFIED');
    assert.equal(r1.body.numericApplyAuthorized, false);

    const opSnap = await db.doc('releaseControl/numericPilot/operations/v2-emu-op').get();
    await db.doc('releaseControl/numericPilot/operations/v2-emu-op').update({ status: 'REARMING' });
    await rearmV2Transaction(db, {
      coachId: 'v2-emu-coach', cohortId: 'cohort-01', operationId: 'v2-emu-op', generation: 1,
      windows: [opSnap.data().windows['v2-emu-client']], clock,
    });
    const r2 = await call({ clientId: 'v2-emu-client' });
    assert.equal(r2.code, 200);
    assert.equal(r2.body.status, 'RESERVED');
    assert.equal(r2.body.renewalStatus, 'REARMED_UNVERIFIED');
    assert.equal(r2.body.discoveryState, 'DISCOVERED_UNVERIFIED');
    assert.equal(r2.body.numericApplyAuthorized, false);

    const { finalizeV2RenewalTransaction } = require('../scripts/pilot/renewal-fence-v2.cjs');
    const { computeServedCohortDigestV2 } = require('../api/_planActivationSync.js');
    const wRearmed = opSnap.data().windows['v2-emu-client'];
    const att = {
      schema: 'vdsen-v2-runtime-attestation-v1',
      deploymentId: 'dpl_emu123',
      productionAliasDeploymentId: 'dpl_emu123',
      promoted: true,
      verifiedPublicPaths: 46,
      runtimeSha: wRearmed.runtimeSha,
      cohortId: 'cohort-01',
      operationId: 'v2-emu-op',
      bindingVersion: 2,
      fenceGeneration: 1,
      v2ContractConsistent: true,
      windowCount: 1,
      v2WindowsDigest: computeServedCohortDigestV2([wRearmed]),
      attestedAt: '2026-01-01T12:05:00Z',
    };
    const fin = await finalizeV2RenewalTransaction(db, {
      coachId: 'v2-emu-coach', cohortId: 'cohort-01', operationId: 'v2-emu-op', generation: 1, attestation: att, clock,
    });
    assert.equal(fin.status, 'RENEWED_VERIFIED');
    assert.equal((await db.doc('releaseControl/numericPilotGlobalLock').get()).data().activeOperationId, null);
    assert.deepEqual((await db.doc('logs/v2-emu-client').get()).data(), log);
    const r3 = await call({ clientId: 'v2-emu-client' });
    assert.equal(r3.code, 200);
    assert.equal(r3.body.renewalStatus, 'RENEWED_VERIFIED');
    assert.equal(r3.body.discoveryState, 'DISCOVERED_UNVERIFIED');
    assert.equal(r3.body.numericApplyAuthorized, false);
  } finally {
    await Promise.all(paths.map(p => db.doc(p).delete()));
    await deleteApp(app);
  }
});
