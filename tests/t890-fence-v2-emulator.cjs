'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const C = require('../api/_numericPilotContract.js');
const { rearmV2Transaction } = require('../scripts/pilot/renewal-fence-v2.cjs');
const { retryClosedTransactions } = require('../api/_retryClosedTransactions.js');   // same handle the runtime uses

test('V2 synthetic rearm and concurrent plan change serialize in Firestore emulator', { timeout: 30000 }, async () => {
  const projectId = process.env.GCLOUD_PROJECT, host = process.env.FIRESTORE_EMULATOR_HOST;
  assert.match(projectId || '', /^demo-/); assert.match(host || '', /^127\.0\.0\.1:\d+$/);
  const app = initializeApp({ projectId }, 'fictional-v2-fence');
  const db = retryClosedTransactions(getFirestore(app)), planRef = db.doc('plans/v2-plan');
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
  const db = retryClosedTransactions(getFirestore(app));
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

test('reconciles the released V2 lock once and preserves the ledger and fences under concurrency', { timeout: 30000 }, async () => {
  const projectId = process.env.GCLOUD_PROJECT, host = process.env.FIRESTORE_EMULATOR_HOST;
  assert.match(projectId || '', /^demo-/);
  assert.match(host || '', /^127\.0\.0\.1:\d+$/);
  const app = initializeApp({ projectId }, 'v2-lock-reconcile-fixture');
  const db = retryClosedTransactions(getFirestore(app));
  const { createFirestoreRestTxDb } = require('../scripts/pilot/v2-transition-runner.cjs');
  const { fixture } = require('./helpers/t890-v2-fence-fixture.js');
  const { computeServedCohortDigestV2 } = require('../api/_planActivationSync.js');
  const { computeWindowInventoryDigest, reconcileCompletedV2LockTransaction } = require('../scripts/pilot/renewal-fence-v2.cjs');
  const f = fixture(), w = f.input.windows[0], generation = w.fenceGeneration;
  const { coachId, cohortId, operationId } = w;
  const lockPath = 'releaseControl/numericPilotGlobalLock';
  const opPath = 'releaseControl/numericPilot/operations/' + operationId;
  const relPath = 'releaseControl/autonomousProgression_cohort_' + cohortId;
  const numPath = 'releaseControl/numericPilot_cohort_' + cohortId;
  const releasedAt = '2026-01-01T13:00:00.000Z';
  const clock = () => Date.parse('2026-01-01T15:00:00.000Z');
  const members = [w.uid];
  const scope = { bindingVersion: 2, coachId, cohortId, operationId, fenceGeneration: generation };
  const fence = { ...scope, enabled: false, clientIds: members };
  const deploymentId = 'dpl_closedV2Proof';
  const docs = {
    ...f.docs,
    [lockPath]: { schema: 'vdsen-numeric-global-lock-v1', bindingVersion: 2, status: 'RENEWED_VERIFIED',
      coachUid: coachId, cohortId, version: generation, activeOperationId: null, pendingQueue: [],
      releasedAt, leaseExpiresAt: '2026-01-01T14:00:00.000Z', historicalMarker: 'keep' },
    [opPath]: {
      ...f.docs[opPath], status: 'RESERVED', renewalStatus: 'RENEWED_VERIFIED', finalizedAt: releasedAt, deploymentId,
      runtimeAttestation: { schema: 'vdsen-v2-runtime-attestation-v1', deploymentId, productionAliasDeploymentId: deploymentId,
        promoted: true, verifiedPublicPaths: 46, runtimeSha: w.runtimeSha, cohortId, operationId, bindingVersion: 2,
        fenceGeneration: generation, v2ContractConsistent: true, windowCount: 1,
        v2WindowsDigest: computeServedCohortDigestV2([w]), attestedAt: releasedAt },
    },
    [relPath]: fence,
    [numPath]: { ...fence, windows: { [w.uid]: w }, windowInventory: {
      ...scope, schema: 'vdsen-window-inventory-v1', windowIds: members, digest: computeWindowInventoryDigest(scope, members),
    } },
    ['coaches/' + coachId]: { autoApplyCanary: { enabled: false, cohorts: { [cohortId]: fence } } },
    'releaseControl/numericPilot/operations/legacy-arm': { status: 'RESERVED', appliedRecordKeys: ['historical-record'] },
  };

  try {
    const seed = db.batch();
    for (const [key, value] of Object.entries(docs)) seed.set(db.doc(key), value);
    await seed.commit();
    const reconcile = () => reconcileCompletedV2LockTransaction(db, { coachId, cohortId, operationId, clock });

    await db.doc(opPath).update({ 'runtimeAttestation.v2WindowsDigest': 'invalid' });
    await assert.rejects(reconcile(), /V2_ATTESTATION_DIGEST_MISMATCH/);
    assert.deepEqual((await db.doc(lockPath).get()).data(), docs[lockPath]);
    await db.doc(opPath).set(docs[opPath]);

    for (const [change, error] of [
      [{ pendingQueue: [{ operationId: 'pending-op' }] }, /V2_LOCK_RECONCILE_LOCK_MISMATCH/],
      [{ leaseExpiresAt: '2026-01-01T16:00:00.000Z' }, /V2_LOCK_RECONCILE_NOT_RELEASED/],
    ]) {
      const blocked = { ...docs[lockPath], ...change };
      await db.doc(lockPath).set(blocked);
      await assert.rejects(reconcile(), error);
      assert.deepEqual((await db.doc(lockPath).get()).data(), blocked);
    }
    await db.doc(lockPath).set(docs[lockPath]);

    const results = await Promise.all([reconcile(), reconcile()]);
    assert.deepEqual(results.map(result => result.status).sort(), ['ALREADY_RECONCILED', 'RECONCILED']);
    const released = (await db.doc(lockPath).get()).data();
    assert.deepEqual(released, { ...docs[lockPath], status: 'IDLE', version: generation + 1, leaseExpiresAt: null,
      updatedAt: new Date(clock()).toISOString(), lastCompletedOperationId: operationId, lastFinalState: 'RENEWED_VERIFIED' });
    await db.doc(lockPath).set(docs[lockPath]);
    const restDb = createFirestoreRestTxDb({ projectId, emulatorHost: host });
    const reconcileRest = () => reconcileCompletedV2LockTransaction(restDb, { coachId, cohortId, operationId, clock });
    assert.equal((await reconcileRest()).status, 'RECONCILED');
    assert.equal((await reconcileRest()).status, 'ALREADY_RECONCILED');
    assert.deepEqual((await db.doc(lockPath).get()).data(), released);
    for (const [key, value] of Object.entries(docs)) {
      if (key !== lockPath) assert.deepEqual((await db.doc(key).get()).data(), value, key);
    }

    const contender = { ...released, status: 'REQUESTED', version: generation + 2, activeOperationId: 'other-op' };
    await db.doc(lockPath).set(contender);
    await assert.rejects(reconcile(), /V2_LOCK_RECONCILE_LOCK_MISMATCH/);
    assert.deepEqual((await db.doc(lockPath).get()).data(), contender);
  } finally {
    await Promise.all(Object.keys(docs).map(key => db.doc(key).delete()));
    await deleteApp(app);
  }
});

test('dynamic operational shadow reads real Firestore snapshots and all executor write paths veto a marked cohort',
  { timeout: 30000 }, async t => {
    const projectId = process.env.GCLOUD_PROJECT;
    assert.match(projectId || '', /^demo-/);
    assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
    const app = initializeApp({ projectId }, 'fictional-operational-shadow');
    const db = retryClosedTransactions(getFirestore(app));
    const executor = require('../api/_autonomousProgression.js');
    const { fixture, paths, uid, planId, plan } = require('./helpers/operational-shadow.cjs');
    const planRef = db.doc(paths.plan);
    const cleanup = Object.values(paths).map(path => db.doc(path));
    const oldEnv = new Map();
    t.after(async () => {
      for (const [key, original] of oldEnv) {
        if (original === undefined) delete process.env[key];
        else process.env[key] = original;
      }
      await Promise.all(cleanup.map(ref => ref.delete()));
      await deleteApp(app);
    });
    await planRef.set(plan);
    const now = Date.now();
    const s = fixture(now, C.snapshotVersion(await planRef.get()));
    const batch = db.batch();
    for (const [path, data] of Object.entries(s.docs)) if (path !== paths.plan) batch.set(db.doc(path), data);
    await batch.commit();
    const compare = (overrides = {}) => db.runTransaction(tx =>
      C.readOperationalShadow(db, tx, { ...s.input, ...overrides }), { readOnly: true });
    assert.deepEqual(await compare(), { comparison: 'MATCH_ELIGIBLE', dynamic: 'ELIGIBLE', legacy: 'ELIGIBLE' });
    assert.equal((await compare({ coachId: 'wrong-owner' })).dynamic, 'CLIENT_IDENTITY_INVALID');
    assert.equal((await compare({ pid: 'wrong-pid' })).dynamic, 'PID_NOT_AUTHORIZED');
    assert.equal((await compare({ clock: () => Date.parse(s.window.expiresAt) })).dynamic, 'WINDOW_INVALID_OR_EXPIRED');
    for (const [path, patch, expected] of [
      [paths.client, { activePlanId: 'shadow-replaced' }, 'PLAN_REPLACED'],
      [paths.rel, { fenceGeneration: s.window.fenceGeneration - 1 }, 'GENERATION_MISMATCH'],
      [paths.op, { coverageStatus: 'PARTIAL' }, 'COVERAGE_NOT_EXACT'],
      [paths.runtime, { deploymentId: 'dpl_Incompatible' }, 'RUNTIME_INCOMPATIBLE'],
      [paths.stop, { enabled: false, stopped: true }, 'STOP_OR_CONTROL_MISSING'],
      [paths.num, { windows: { [uid]: { ...s.docs[paths.num].windows[uid], enabled: false, revokedAt: 'synthetic' } } },
        'FENCE_CLOSED_OR_REVOKED'],
      [paths.other, { windows: { [uid]: {} } }, 'MEMBERSHIP_AMBIGUOUS'],
    ]) {
      const ref = db.doc(path);
      await ref.set(patch, { merge: true });
      assert.equal((await compare()).dynamic, expected);
      if (s.docs[path]) await ref.set(s.docs[path]);
      else await ref.delete();
    }

    const clock = () => new Date(now).toISOString();
    // A partial numeric source may still be identified by an independent
    // release fence. Reproduce that state before recording preserved versions.
    const num = db.doc(paths.num);
    const coach = db.doc(paths.coach);
    await num.set({ operationalSource: null });
    await coach.set({ autoApplyCanary: { enabled: true, clientIds: [uid],
      prescriptionExerciseIds: s.docs[paths.coach].autoApplyCanary.prescriptionExerciseIds } });
    const beforeFallback = await db.getAll(db.doc(paths.root), db.doc(paths.meso));
    assert.deepEqual(await executor.materialize(db, uid, planId, clock), { status: 'OUT_OF_NUMERIC_PILOT' });
    const afterFallback = await db.getAll(db.doc(paths.root), db.doc(paths.meso));
    assert.deepEqual(afterFallback.map(snapshot => snapshot.updateTime), beforeFallback.map(snapshot => snapshot.updateTime));
    await num.set(s.docs[paths.num]);
    await coach.set(s.docs[paths.coach]);
    const logs = [];
    const before = await db.getAll(...cleanup);
    const shadow = await executor.processProgression({ db, clientId: uid, planId, clock, enabled: false,
      operationalShadow: { legacyEnv: s.input.legacyEnv, runtime: s.input.runtime, log: raw => logs.push(JSON.parse(raw)) } });
    assert.deepEqual(shadow, { status: 'DISARMED', writes: 0 });
    assert.equal(logs[0].comparison, 'MATCH_ELIGIBLE');

    // Give the legacy shard every synthetic runtime prerequisite. Even with
    // observation disabled, the marked cohort must veto all three writers.
    for (const key of [...Object.keys(s.input.legacyEnv), 'CRON_SECRET']) oldEnv.set(key, process.env[key]);
    Object.assign(process.env, s.input.legacyEnv);
    delete process.env.CRON_SECRET;
    assert.deepEqual(await executor.materialize(db, uid, planId, clock), { status: 'OUT_OF_NUMERIC_PILOT' });
    for (const write of [executor.applyPending, executor.consumePending]) {
      const attempts = await write(db, uid, planId, clock);
      assert.equal(attempts.length, 1);
      assert.equal(attempts[0].written, false);
      assert.equal(attempts[0].reason, 'NUMERIC_PILOT_NOT_AUTHORIZED');
    }
    // Even the non-numeric legacy lane is fenced by persisted membership.
    for (const key of Object.keys(s.input.legacyEnv)) delete process.env[key];
    assert.deepEqual(await executor.materialize(db, uid, planId, clock), { status: 'OUT_OF_NUMERIC_PILOT' });
    const after = await db.getAll(...cleanup);
    for (const [i, snapshot] of after.entries()) {
      assert.deepEqual(snapshot.data(), before[i].data(), snapshot.ref.path);
      assert.deepEqual(snapshot.updateTime, before[i].updateTime, snapshot.ref.path);
    }
  });

test('two protected operational renewals commit on one runtime without a provider call', { timeout: 30000 }, async t => {
  const projectId = process.env.GCLOUD_PROJECT;
  assert.match(projectId || '', /^demo-/);
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
  const app = initializeApp({ projectId }, 'fictional-operational-writer');
  const db = retryClosedTransactions(getFirestore(app));
  const { createOperationalRenewalWriter } = require('../scripts/pilot/operational-renewal-v2.cjs');
  const { fixture, paths } = require('./helpers/operational-shadow.cjs');
  const { seed, prepare, read, lockPath, operationPath, grantPath, runtime, coachId } = require('./helpers/operational-writer.cjs');
  const [firstId, secondId] = ['shadow-operational-first', 'shadow-operational-second'];
  const now = Date.now(), clock = () => now;
  const docs = seed(now), originalFetch = globalThis.fetch, calls = [];
  const affected = [...Object.keys(docs), ...[firstId, secondId].flatMap(id => [operationPath(id), grantPath(id)])];
  t.after(async () => {
    globalThis.fetch = originalFetch;
    await Promise.all(affected.map(path => db.doc(path).delete()));
    await deleteApp(app);
  });
  const initial = db.batch();
  for (const [path, value] of Object.entries(docs)) initial.set(db.doc(path), value);
  await initial.commit();
  globalThis.fetch = async url => { calls.push(String(url)); throw new Error('EXTERNAL_CALL_IN_OPERATIONAL_WRITER'); };
  const commit = createOperationalRenewalWriter({ db, enabled: true, clock, runtime,
    verifyIdToken: async token => { assert.equal(token, 'coach-session'); return { uid: coachId }; } });
  const historicalPaths = [paths.op, paths.reserve, paths.authorizations, paths.root, paths.meso, paths.oldMeso, paths.plan];
  const historical = await db.getAll(...historicalPaths.map(path => db.doc(path)));

  const first = await prepare(db, firstId, now);
  const results = await Promise.all([commit(first), commit(first)]);
  assert.deepEqual(results.map(result => result.status).sort(), ['ALREADY_COMMITTED', 'COMMITTED']);
  const firstReceipt = (await read(db, operationPath(firstId))).data().operationalReceipt;
  const second = await prepare(db, secondId, now, 2000);
  const reserved = (await read(db, lockPath)).data();
  assert.equal(reserved.activeOperationId, secondId);
  assert.equal((await commit(first)).status, 'ALREADY_COMMITTED');
  assert.deepEqual((await read(db, lockPath)).data(), reserved);
  assert.equal((await commit(second)).status, 'COMMITTED');
  const secondReceipt = (await read(db, operationPath(secondId))).data().operationalReceipt;
  assert.equal(secondReceipt.previousOperationId, firstId);
  assert.equal(second.generation, first.generation + 1);
  assert.notEqual(secondReceipt.windowsDigest, firstReceipt.windowsDigest);
  for (const receipt of [firstReceipt, secondReceipt]) {
    assert.equal(receipt.identity.runtimeSha, runtime.sha);
    assert.equal(receipt.identity.deploymentId, runtime.deploymentId);
    assert.deepEqual((await read(db, grantPath(receipt.identity.operationId))).data().receipt, receipt);
  }
  assert.deepEqual((await read(db, operationPath(firstId))).data().operationalReceipt, firstReceipt);
  const { input } = fixture(now);
  const observed = await db.runTransaction(tx => C.readOperationalShadow(db, tx, { ...input, legacyEnv: {} }), { readOnly: true });
  assert.equal(observed.dynamic, 'ELIGIBLE');
  assert.deepEqual(calls, []);
  const after = await db.getAll(...historicalPaths.map(path => db.doc(path)));
  for (const [index, snapshot] of after.entries()) {
    assert.deepEqual(snapshot.data(), historical[index].data(), snapshot.ref.path);
    assert.deepEqual(snapshot.updateTime, historical[index].updateTime, snapshot.ref.path);
  }
});

test('a policy change retires one reservation and simultaneous retries commit the same revision once', { timeout: 30000 }, async t => {
  const projectId = process.env.GCLOUD_PROJECT;
  assert.match(projectId || '', /^demo-/);
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
  const app = initializeApp({ projectId: projectId + '-retry' }, 'fictional-operational-retry');
  const db = retryClosedTransactions(getFirestore(app));
  const { POLICY } = require('../scripts/pilot/operational-authorization.cjs');
  const { createOperationalActivationCoordinator } = require('../scripts/pilot/operational-renewal-v2.cjs');
  const { requestOperationalActivation } = require('../scripts/pilot/renewal-fence-v2.cjs');
  const { paths, uid, planId, cohortId } = require('./helpers/operational-shadow.cjs');
  const { seed, operationPath, grantPath, lockPath, runtime, coachId } = require('./helpers/operational-writer.cjs');
  const now = Date.now(), clock = () => now, window = seed(now)[paths.num].windows[uid];
  const docs = seed(now), policy = POLICY + coachId;
  const policyDoc = { schema: 'vdsen-operational-policy-v1', status: 'APPROVED', revoked: false, coachId,
    approvedBy: 'synthetic-policy-approver', startsAt: window.startsAt, expiresAt: window.expiresAt,
    cohorts: { [cohortId]: { enabled: true, clientIds: [uid] } } };
  const affected = [...Object.keys(docs), policy];
  t.after(async () => {
    await Promise.all(affected.map(path => db.doc(path).delete()));
    await deleteApp(app);
  });
  const batch = db.batch();
  for (const [path, value] of Object.entries({ ...docs, [policy]: policyDoc })) batch.set(db.doc(path), value);
  await batch.commit();
  const plan = await db.doc(paths.plan).get();
  const scope = { coachId, cohortId, members: [{ uid }], previousFenceGeneration: docs[paths.num].fenceGeneration,
    startsAt: window.startsAt, expiresAt: window.expiresAt,
    activation: { clientId: uid, planId, planRevision: C.snapshotVersion(plan),
      planContentHash: C.computeTrainingPrescriptionHash(plan.data()), pidsHash: window.pidsHash } };
  const original = await requestOperationalActivation(db, { ...scope, clock, runtimeSha: runtime.sha });
  const originalPath = operationPath(original.operationId);
  affected.push(originalPath, originalPath + '/operationalRetry/current');
  await db.doc(policy).update({ revoked: true });
  const coordinate = createOperationalActivationCoordinator({ db, runtime, clock, enabled: true,
    verifyIdToken: async token => ({ uid: token === 'retry-coach-token' ? coachId : null }) });
  const request = { ...scope, idToken: 'retry-coach-token' };
  await assert.rejects(coordinate(request), /OPERATIONAL_STANDING_POLICY_DENIED/);
  const retired = await db.doc(originalPath).get();
  assert.equal(retired.data().operationalRetirement.reason, 'AUTHORIZATION_CHANGED');
  assert.equal((await db.doc(lockPath).get()).data().status, 'IDLE');

  await db.doc(policy).set(policyDoc);
  const outcomes = await Promise.all([coordinate(request), coordinate(request)]);
  const [{ operationId, generation }] = outcomes;
  affected.push(operationPath(operationId), grantPath(operationId));
  assert.deepEqual(outcomes.map(r => r.status).sort(), ['ALREADY_COMMITTED', 'COMMITTED']);
  assert.ok(outcomes.every(r => r.operationId === operationId && r.generation === generation));
  assert.equal(generation, original.fenceGeneration + 1);
  assert.notEqual(operationId, original.operationId);
  assert.equal((await db.doc(operationPath(operationId)).get()).data().retiredOperationId, original.operationId);
  assert.equal((await db.doc(grantPath(operationId)).get()).data().status, 'CONSUMED');
  assert.deepEqual((await db.doc(originalPath).get()).updateTime, retired.updateTime);
  assert.deepEqual((await db.doc(paths.plan).get()).updateTime, plan.updateTime);
  assert.equal((await db.doc(lockPath).get()).data().version, generation);
});

test('authenticated Coach sync admits a committed revision once and reports pending in shadow mode', { timeout: 30000 }, async t => {
  const projectId = process.env.GCLOUD_PROJECT;
  assert.match(projectId || '', /^demo-/);
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
  const app = initializeApp({ projectId }, 'fictional-operational-admission');
  const db = retryClosedTransactions(getFirestore(app));
  const { makeHandler } = require('../api/autonomous-progression-trigger.js');
  const { POLICY } = require('../scripts/pilot/operational-authorization.cjs');
  const { createOperationalActivationCoordinator } = require('../scripts/pilot/operational-renewal-v2.cjs');
  const { requestOperationalActivation } = require('../scripts/pilot/renewal-fence-v2.cjs');
  const { fixture, paths, uid, planId, cohortId } = require('./helpers/operational-shadow.cjs');
  const { seed, read, lockPath, operationPath, grantPath, runtime, coachId } = require('./helpers/operational-writer.cjs');
  const now = Date.now(), clock = () => now, iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const docs = seed(now), policy = POLICY + coachId;
  docs[policy] = { schema: 'vdsen-operational-policy-v1', status: 'APPROVED', revoked: false, coachId,
    approvedBy: 'synthetic-policy-approver', startsAt: iso(now - 7200000), expiresAt: iso(now + 7200000),
    cohorts: { [cohortId]: { enabled: true, clientIds: [uid] } } };
  const affected = Object.keys(docs), originalFetch = globalThis.fetch, external = [];
  t.after(async () => {
    globalThis.fetch = originalFetch;
    await Promise.all(affected.map(path => db.doc(path).delete()));
    await deleteApp(app);
  });
  const batch = db.batch();
  for (const [path, value] of Object.entries(docs)) batch.set(db.doc(path), value);
  await batch.commit();
  const priorPlan = await db.doc(paths.plan).get(), priorWindow = docs[paths.num].windows[uid];
  const stale = await requestOperationalActivation(db, { coachId, cohortId, runtimeSha: runtime.sha, members: [{ uid }],
    previousFenceGeneration: docs[paths.num].fenceGeneration, startsAt: priorWindow.startsAt, expiresAt: priorWindow.expiresAt, clock,
    activation: { clientId: uid, planId, planRevision: C.snapshotVersion(priorPlan),
      planContentHash: C.computeTrainingPrescriptionHash(priorPlan.data()), pidsHash: priorWindow.pidsHash } });
  const staleRef = db.doc(operationPath(stale.operationId));
  affected.push(staleRef.path);
  const staleBefore = (await staleRef.get()).data();
  await db.doc(paths.plan).update({ updatedAt: iso(now + 1000) });
  const hs = [paths.root, paths.meso, paths.oldMeso, paths.op, paths.reserve, paths.authorizations];
  const historical = await db.getAll(...hs.map(path => db.doc(path)));
  globalThis.fetch = async url => { external.push(String(url)); throw new Error('EXTERNAL_CALL_IN_OPERATIONAL_ADMISSION'); };
  const config = { db, enabled: true, runtime, clock, verifyIdToken: async token => {
    assert.equal(token, 'fixture-coach-token');
    return { uid: coachId };
  } };
  const coordinate = createOperationalActivationCoordinator(config), results = [], errors = [];
  const handler = makeHandler({ db, verifyIdToken: config.verifyIdToken, clock: () => iso(now),
    commercialRoster: { schema: 'vdsen-commercial-roster-v1', activeUids: [uid] }, autoRenewalEnabled: false,
    coordinateOperationalActivation: async input => {
      try {
        const result = await coordinate(input);
        results.push(result);
        affected.push(operationPath(result.operationId), grantPath(result.operationId));
      } catch (error) {
        errors.push(error);
        throw error;
      }
    } });
  const sync = async (token, requestedPlanId = planId) => {
    const res = { code: null, body: null, setHeader() {}, status(code) { this.code = code; return this; },
      json(body) { this.body = body; return this; } };
    await handler({ method: 'POST', query: { action: 'plan-activation-sync' }, headers: { authorization: 'Bearer ' + token },
      body: { clientId: uid, planId: requestedPlanId } }, res);
    return res;
  };
  assert.equal((await sync('foreign-token')).code, 401);
  assert.equal((await sync('fixture-coach-token', 'fictional-foreign-plan')).code, 403);
  const responses = await Promise.all([sync('fixture-coach-token'), sync('fixture-coach-token')]);
  assert.deepEqual(errors, []);
  for (const reply of responses) {
    assert.equal(reply.code, 202);
    assert.equal(reply.body.engineState, 'AUTHORIZATION_PENDING');
    assert.equal(reply.body.numericApplyAuthorized, false);
    assert.equal(reply.body.renewed, false);
    assert.equal(reply.body.errorCode, undefined);
    assert.equal(reply.body.operationId, undefined);
  }
  assert.deepEqual(results.map(r => r.status).sort(), ['ALREADY_COMMITTED', 'COMMITTED']);
  assert.equal(results[0].operationId, results[1].operationId);
  assert.equal(results[0].generation, results[1].generation);
  assert.equal(results[0].generation, stale.fenceGeneration + 1);
  const retired = (await staleRef.get()).data();
  assert.deepEqual(retired, { ...staleBefore, status: 'INVALIDATED_BEFORE_COMMIT', operationalRetirement: retired.operationalRetirement });
  assert.equal(retired.operationalRetirement.reason, 'PLAN_CHANGED');
  const { input: comparison } = fixture(now);
  const dynamic = async () => (await db.runTransaction(tx => C.readOperationalShadow(db, tx, { ...comparison, legacyEnv: {} }),
    { readOnly: true })).dynamic;
  assert.equal(await dynamic(), 'ELIGIBLE');
  const grantRef = db.doc(grantPath(results[0].operationId));
  await grantRef.update({ revoked: true });
  assert.equal(await dynamic(), 'FENCE_CLOSED_OR_REVOKED');
  await grantRef.update({ revoked: false });
  assert.equal(await dynamic(), 'ELIGIBLE');
  await db.doc(policy).update({ revoked: true });
  assert.equal(await dynamic(), 'FENCE_CLOSED_OR_REVOKED');
  assert.equal((await read(db, lockPath)).data().status, 'IDLE');
  assert.deepEqual(external, []);
  const after = await db.getAll(...hs.map(path => db.doc(path)));
  for (const [index, snapshot] of after.entries()) {
    assert.deepEqual(snapshot.data(), historical[index].data());
    assert.deepEqual(snapshot.updateTime, historical[index].updateTime);
  }
});


test('Coach first-plan sync admits a new member only under a unique independent assignment', { timeout: 30000 }, async t => {
  const projectId = process.env.GCLOUD_PROJECT;
  assert.match(projectId || '', /^demo-/);
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
  const databaseId = 'coach-first-plan-fixture';
  const app = initializeApp({ projectId }, databaseId);
  const db = getFirestore(app, databaseId);
  const { makeHandler } = require('../api/autonomous-progression-trigger.js');
  const { POLICY } = require('../scripts/pilot/operational-authorization.cjs');
  const { createOperationalActivationCoordinator } = require('../scripts/pilot/operational-renewal-v2.cjs');
  const { paths, uid, cohortId, fixture } = require('./helpers/operational-shadow.cjs');
  const { seed, lockPath, operationPath, grantPath, runtime, coachId } = require('./helpers/operational-writer.cjs');
  const now = Date.now(), clock = () => now, iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const clientId = 'new-coach-client', planId = 'first-synthetic-plan', pid = 'first-plan-pid';
  const clientPath = 'clients/' + clientId, planPath = 'plans/' + planId, root = 'logs/' + clientId;
  const meso = root + '/mesos/' + planId, policyPath = POLICY + coachId;
  const otherRelease = 'releaseControl/autonomousProgression_cohort_cohort-10';
  const docs = seed(now), firstPlan = { ...structuredClone(docs[paths.plan]), clientId, updatedAt: iso(now) };
  for (const day of firstPlan.days)
    for (const exercise of day.exercises) exercise.prescriptionExerciseId = pid;
  const logs = { planId, currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} };
  const existingPolicy = { schema: 'vdsen-operational-policy-v1', status: 'APPROVED', revoked: false, coachId,
    approvedBy: 'independent-fixture-approver', startsAt: iso(now - 7200000), expiresAt: iso(now + 7200000),
    cohorts: { [cohortId]: { enabled: true, clientIds: [uid, clientId] } } };
  Object.assign(docs, { [clientPath]: { coachId, activePlanId: planId, status: 'active' },
    [planPath]: firstPlan, [root]: logs, [meso]: logs, [policyPath]: existingPolicy });
  docs[paths.global].enabled = false;
  const affected = [...Object.keys(docs), otherRelease], external = [], originalFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = originalFetch;
    await Promise.all([...new Set(affected)].map(path => db.doc(path).delete()));
    await deleteApp(app);
  });
  const batch = db.batch();
  for (const [path, value] of Object.entries(docs)) batch.set(db.doc(path), value);
  await batch.commit();
  globalThis.fetch = async url => { external.push(String(url)); throw new Error('UNEXPECTED_PROVIDER_CALL'); };
  const verifyIdToken = async () => ({ uid: coachId });
  const coordinate = createOperationalActivationCoordinator({ db, enabled: true, runtime, clock, verifyIdToken });
  const successes = [], denies = [];
  const handler = makeHandler({ db, verifyIdToken, clock: () => iso(now), autoRenewalEnabled: false,
    commercialRoster: { schema: 'vdsen-commercial-roster-v1', activeUids: [uid, clientId] },
    coordinateOperationalActivation: async input => {
      try {
        const result = await coordinate(input);
        affected.push(operationPath(result.operationId), grantPath(result.operationId));
        successes.push(result);
      } catch (error) { denies.push(error.message); throw error; }
    } });
  const sync = async () => {
    const res = { code: null, body: null, setHeader() {}, status(code) { this.code = code; return this; },
      json(body) { this.body = body; return this; } };
    await handler({ method: 'POST', query: { action: 'plan-activation-sync' }, headers: { authorization: 'Bearer coach-token' },
      body: { clientId, planId } }, res);
    assert.equal(res.code, 202);
    assert.equal(res.body.engineState, 'AUTHORIZATION_PENDING');
    assert.equal(res.body.numericApplyAuthorized, false);
    return res.body;
  };
  const lock = await db.doc(lockPath).get();
  assert.equal((await sync()).errorCode, 'OPERATIONAL_ADMISSION_PENDING');
  assert.match(denies.pop(), /OPERATIONAL_ENROLLMENT_NOT_AUTHORIZED/);
  assert.deepEqual((await db.doc(lockPath).get()).updateTime, lock.updateTime);
  await db.doc(policyPath).set({ ...existingPolicy,
    cohorts: { [cohortId]: { ...existingPolicy.cohorts[cohortId], enrollmentClientIds: [clientId] } } });
  await db.doc(otherRelease).create({ cohortId: 'cohort-10', enabled: false, clientIds: [clientId] });
  assert.equal((await sync()).errorCode, 'OPERATIONAL_ADMISSION_PENDING');
  assert.match(denies.pop(), /OPERATIONAL_ENROLLMENT_MEMBERSHIP_AMBIGUOUS/);
  assert.deepEqual((await db.doc(lockPath).get()).updateTime, lock.updateTime);
  await db.doc(otherRelease).delete();
  const preservedPaths = [paths.root, paths.meso, paths.oldMeso, paths.reserve, paths.authorizations, root, meso];
  const preserved = await db.getAll(...preservedPaths.map(path => db.doc(path)));
  assert.equal((await sync()).errorCode, undefined);
  assert.equal((await sync()).errorCode, undefined);
  assert.deepEqual(successes.map(result => result.status), ['COMMITTED', 'ALREADY_COMMITTED']);
  const admitted = (await db.doc(operationPath(successes[0].operationId)).get()).data();
  assert.equal(admitted.coverageStatus, 'EXACT');
  assert.equal(admitted.operationalCoverage.enrolledClientId, clientId);
  assert.equal(admitted.windows[clientId].planId, planId);
  assert.deepEqual(admitted.windows[clientId].pids, [pid]);
  assert.equal(admitted.fenceGeneration, docs[lockPath].version + 1);
  const cohort = (await db.doc(paths.num).get()).data();
  assert.deepEqual(cohort.windowInventory.windowIds, [clientId, uid].sort());
  const { input } = fixture(now);
  const observed = await db.runTransaction(tx => C.readOperationalShadow(db, tx, { ...input, clientId, planId, legacyEnv: {} }),
    { readOnly: true });
  assert.equal(observed.dynamic, 'ELIGIBLE');
  assert.equal((await db.doc(paths.global).get()).data().enabled, false);
  const after = await db.getAll(...preservedPaths.map(path => db.doc(path)));
  for (let i = 0; i < preserved.length; i++) {
    assert.deepEqual(after[i].data(), preserved[i].data());
    assert.deepEqual(after[i].updateTime, preserved[i].updateTime);
  }
  assert.deepEqual(external, []);
});


test('operational rehearsal runs the trusted lifecycle from a Coach commit with unchanged runtime', { timeout: 45000 }, async t => {
  const projectId = process.env.GCLOUD_PROJECT;
  assert.match(projectId || '', /^demo-/);
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
  const databaseId = 'operational-lifecycle-fixture';
  const app = initializeApp({ projectId }, databaseId), db = getFirestore(app, databaseId);
  const trigger = require('../api/autonomous-progression-trigger.js');
  const { runSweep } = require('../api/_autonomousProgressionSweep.js');
  const clientConsumer = require('../assets/progression-application-consumer.js');
  const { resolveEffective } = require('../assets/progression-effective-prescription.js');
  const { createOperationalActivationCoordinator } = require('../scripts/pilot/operational-renewal-v2.cjs');
  const { POLICY } = require('../scripts/pilot/operational-authorization.cjs');
  const { paths, uid, planId, cohortId } = require('./helpers/operational-shadow.cjs');
  const { seed, operationPath, grantPath, runtime, coachId } = require('./helpers/operational-writer.cjs');
  const now = Date.now(), iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z'), clock = () => new Date().toISOString();
  const scenario = require('./fixtures/t583-real-client-capture.json').scenarios.A;
  const plan = { ...structuredClone(scenario.plan), clientId: uid, coachId };
  const policyPath = POLICY + coachId;
  const docs = seed(now);
  const log = entries => ({ planId, currentWeek: 2, entries, exerciseHistory: {}, exerciseUnits: {} });
  const start = { planId, week: 1, dayIndex: 0, exerciseIndex: 0, setKey: 'log_1_0_0_s0', at: iso(now - 1000) };
  Object.assign(docs, { [paths.plan]: plan, [paths.root]: log(scenario.entriesThroughW2),
    [paths.meso]: log(scenario.entriesThroughW2), [paths.start0]: start });
  delete docs[paths.start2];
  docs[paths.global].enabled = false;
  docs[policyPath] = { schema: 'vdsen-operational-policy-v1', status: 'APPROVED', revoked: false, coachId,
    approvedBy: 'synthetic-cycle-approver', startsAt: iso(now - 7200000), expiresAt: iso(now + 7200000),
    cohorts: { [cohortId]: { enabled: true, clientIds: [uid] } } };
  const affected = Object.keys(docs), external = [], originalFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = originalFetch;
    await Promise.all(affected.map(path => db.doc(path).delete()));
    await deleteApp(app);
  });
  const batch = db.batch();
  for (const [path, doc] of Object.entries(docs)) batch.set(db.doc(path), doc);
  await batch.commit();
  const historicalPaths = [paths.oldMeso, paths.reserve, paths.authorizations, paths.op];
  const historical = await db.getAll(...historicalPaths.map(path => db.doc(path)));
  globalThis.fetch = async url => { external.push(String(url)); throw new Error('UNEXPECTED_PROVIDER_CALL'); };
  const verifyIdToken = async token => ({ uid: token === 'coach' ? coachId : uid });
  const coordinate = createOperationalActivationCoordinator({ db, enabled: true, runtime, clock: () => now, verifyIdToken });
  const commits = [];
  const deps = { db, enabled: true, clock, verifyIdToken, autoRenewalEnabled: false,
    commercialRoster: { schema: 'vdsen-commercial-roster-v1', activeUids: [uid] },
    coordinateOperationalActivation: async input => {
      const result = await coordinate(input);
      commits.push(result);
      affected.push(operationPath(result.operationId), grantPath(result.operationId));
    } };
  const invoke = async (options, token, body, query = {}) => {
    const res = { code: null, body: null, setHeader() {}, status(code) { this.code = code; return this; },
      json(result) { this.body = result; return this; } };
    await trigger.makeHandler({ ...deps, ...options })({ method: 'POST', query, body,
      headers: { authorization: 'Bearer ' + token } }, res);
    return res;
  };
  const admit = () => invoke({}, 'coach', { clientId: uid, planId }, { action: 'plan-activation-sync' });
  assert.equal((await admit()).body.engineState, 'AUTHORIZATION_PENDING');
  assert.equal(commits[0].status, 'COMMITTED');
  const rehearsal = { runtime };
  const athlete = numeric => invoke({ numericApplyEnabled: numeric, operationalRehearsal: rehearsal }, 'athlete', { planId });
  const pending = await athlete(false);
  assert.equal(pending.code, 200);
  assert.equal(pending.body.status, 'MATERIALIZED', JSON.stringify(pending.body));
  assert.ok(pending.body.created.length > 0);
  const mesoRef = db.doc(paths.meso), rootRef = db.doc(paths.root);
  const recordKey = pending.body.created[0];
  const current = async () => (await mesoRef.get()).data();
  assert.equal((await current()).progressionApplications[recordKey].state, 'PENDING');

  await db.doc(paths.stop).update({ stopped: true });
  const stopped = await mesoRef.get();
  assert.equal((await athlete(true)).body.status, 'OUT_OF_NUMERIC_PILOT');
  assert.equal((await runSweep({ db, enabled: true, numericApplyEnabled: true, operationalRehearsal: rehearsal, clock })).processed, 0);
  assert.deepEqual((await mesoRef.get()).updateTime, stopped.updateTime);
  await db.doc(paths.stop).update({ stopped: false });
  const applications = await Promise.all([athlete(true), athlete(true)]);
  const applicationCount = applications.flatMap(response => response.body.applied).filter(result => result.written).length;
  assert.equal(applicationCount, pending.body.created.length, JSON.stringify(applications.map(r => r.body)));
  const applied = await current();
  const record = applied.progressionApplications[recordKey];
  assert.equal(record.state, 'APPLIED');
  const overlay = applied.nextExposureOverlays[record.lifecycle.overlayKey];
  const ex = plan.days[0].exercises.find(x => x.prescriptionExerciseId === record.prescriptionExerciseId);
  const shown = resolveEffective({ clientId: uid, planId, activePlanId: planId, pid: record.prescriptionExerciseId,
    week: overlay.target.week, dayIndex: overlay.target.dayIndex, records: applied.progressionApplications,
    overlays: applied.nextExposureOverlays, entries: applied.entries, plan, baseSets: ex.sets, canonicalOverlayRead: true });
  assert.equal(shown.provenance, 'CANONICAL_OVERLAY');
  const entries = scenario.entriesThroughW3;
  const exposure = overlay.target;
  const index = plan.days.find(day => day.dayIndex === exposure.dayIndex).exercises.indexOf(ex);
  const setKey = ['log', exposure.week, exposure.dayIndex, index, 's0'].join('_');
  const startRef = db.doc(paths.root + '/starts/' + [planId, exposure.week, exposure.dayIndex, index].join('_'));
  affected.push(startRef.path);
  await startRef.create({ planId, week: exposure.week, dayIndex: exposure.dayIndex,
    exerciseIndex: index, setKey, at: clock() });
  await mesoRef.set({ entries, currentWeek: exposure.week }, { merge: true });
  await rootRef.set({ entries, currentWeek: exposure.week }, { merge: true });
  const receipt = await db.runTransaction(tx => clientConsumer.recordConsumptionReceiptTransaction({
    get: async ref => { const snap = await tx.get(ref); return { exists: () => snap.exists, data: () => snap.data() }; },
    set: (ref, value, opts) => tx.set(ref, value, opts),
  }, { root: rootRef, meso: mesoRef }, { clientId: uid, recordKey, now: clock(),
    shown: { provenance: shown.provenance, overlayKey: overlay.key, dimension: overlay.dimension,
      appliedValue: overlay.appliedValue } }, { canonicalOverlayRead: true }));
  assert.equal(receipt.written, true, receipt.reason);
  const grant = db.doc(grantPath(commits[0].operationId));
  await grant.update({ revoked: true });
  assert.equal((await athlete(true)).body.status, 'OUT_OF_NUMERIC_PILOT');
  assert.equal((await current()).progressionApplications[recordKey].state, 'APPLIED');
  await grant.update({ revoked: false });
  const swept = await runSweep({ db, enabled: true, numericApplyEnabled: true, operationalRehearsal: rehearsal, clock });
  assert.equal(swept.processed, 1);
  assert.equal((await current()).progressionApplications[recordKey].state, 'CONSUMED', JSON.stringify(swept));
  const terminal = await mesoRef.get();
  assert.equal((await athlete(true)).body.consumed.filter(result => result.written).length, 0);
  assert.deepEqual((await mesoRef.get()).data().progressionApplications[recordKey], terminal.data().progressionApplications[recordKey]);

  await db.doc(paths.plan).update({ updatedAt: iso(now + 1000) });
  assert.equal((await admit()).body.engineState, 'AUTHORIZATION_PENDING');
  assert.equal(commits[1].status, 'COMMITTED');
  assert.equal(commits[1].generation, commits[0].generation + 1);
  for (const commit of commits) {
    const op = (await db.doc(operationPath(commit.operationId)).get()).data();
    assert.equal(op.operationalReceipt.identity.runtimeSha, runtime.sha);
    assert.equal(op.operationalReceipt.identity.deploymentId, runtime.deploymentId);
  }
  const after = await db.getAll(...historicalPaths.map(path => db.doc(path)));
  for (const [index, snap] of after.entries()) {
    assert.deepEqual(snap.data(), historical[index].data());
    assert.deepEqual(snap.updateTime, historical[index].updateTime);
  }
  assert.deepEqual((await rootRef.get()).data().entries, entries);
  assert.equal((await db.doc(paths.global).get()).data().enabled, false);
  assert.deepEqual(external, []);
});

test('closed cohort migration and later-generation rollback preserve historical records and STOP', { timeout: 30000 }, async t => {
  const projectId = process.env.GCLOUD_PROJECT;
  assert.match(projectId || '', /^demo-/);
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
  // This rehearsal inspects the entire fleet. Use a separate emulator namespace
  // so intentionally open cohorts from earlier canonical suites are not its fixtures.
  const app = initializeApp({ projectId: projectId + '-migration' }, 'fictional-closed-cohort-migration');
  const db = retryClosedTransactions(getFirestore(app));
  const { createClosedCohortMigrationRehearsal, createClosedCohortRollbackRehearsal,
    verifyClosedBeforeIncompatibleSoftwareRehearsal } = require('../scripts/pilot/operational-source-migration.cjs');
  const { paths, cohortId } = require('./helpers/operational-shadow.cjs');
  const { seed, runtime, coachId, lockPath } = require('./helpers/operational-writer.cjs');
  const now = Date.now(), iso = ms => new Date(ms).toISOString();
  const docs = seed(now);
  const previous = structuredClone(docs[paths.num]);
  delete previous.operationalSource;
  docs[paths.num] = previous;
  docs[paths.global].enabled = false;
  docs[paths.stop] = { enabled: false, stopped: true };
  const migrationId = 'synthetic-cohort-migration';
  const prefix = 'releaseControl/numericPilot/';
  const grantPath = prefix + 'operationalMigrationAuthorizations/' + migrationId;
  const receiptPath = prefix + 'operationalMigrationReceipts/' + migrationId;
  const identity = { migrationId, coachId, cohortId, operationId: previous.operationId,
    generation: previous.fenceGeneration, runtimeSha: runtime.sha, deploymentId: runtime.deploymentId };
  const rollbackId = 'synthetic-cohort-rollback';
  const rollbackGrant = prefix + 'operationalMigrationAuthorizations/' + rollbackId;
  const rollbackLedger = prefix + 'operations/' + rollbackId;
  const siblingFence = 'releaseControl/numericPilot_cohort_cohort-02';
  const cleanup = [...Object.keys(docs), receiptPath, grantPath, rollbackGrant, rollbackLedger, siblingFence];
  t.after(async () => {
    await Promise.all(cleanup.map(path => db.doc(path).delete()));
    await deleteApp(app);
  });
  const batch = db.batch();
  for (const [path, doc] of Object.entries(docs)) batch.set(db.doc(path), doc);
  await batch.commit();
  const migrate = createClosedCohortMigrationRehearsal({ db, clock: () => now,
    verifyIdToken: async token => ({ uid: token === 'synthetic-coach-token' ? coachId : 'another-coach' }) });
  const payload = { ...identity, idToken: 'synthetic-coach-token' };
  await assert.rejects(migrate(payload), /MIGRATION_AUTHORIZATION_INVALID/);
  assert.equal((await db.doc(receiptPath).get()).exists, false);
  await db.doc(grantPath).create({ schema: 'vdsen-operational-migration-approval-v1', identity, status: 'APPROVED',
    approvedBy: 'synthetic-independent-approval', revoked: false, startsAt: iso(now - 1000), expiresAt: iso(now + 60000) });
  await assert.rejects(migrate({ ...payload, idToken: 'foreign-token' }), /MIGRATION_ACTOR_INVALID/);
  const incompatible = [
    [paths.stop, { stopped: false }, /MIGRATION_FLEET_NOT_CLOSED/],
    [paths.rel, { enabled: true }, /MIGRATION_COHORT_NOT_CLOSED/],
    [paths.op, { coverageStatus: 'PARTIAL' }, /MIGRATION_COVERAGE_UNVERIFIED/],
    [paths.runtime, { deploymentId: 'dpl_AnotherDemo' }, /MIGRATION_RUNTIME_INCOMPATIBLE/],
    [paths.client, { activePlanId: 'replaced-plan' }, /MIGRATION_PLAN_IDENTITY_INVALID/],
  ];
  for (const [path, fields, code] of incompatible) {
    await db.doc(path).update(fields);
    await assert.rejects(migrate(payload), code);
    assert.equal((await db.doc(receiptPath).get()).exists, false);
    assert.deepEqual((await db.doc(paths.num).get()).data(), previous);
    await db.doc(path).set(docs[path]);
  }

  const unchanged = [...Object.keys(docs).filter(p => p !== paths.num), grantPath];
  const before = await db.getAll(...unchanged.map(path => db.doc(path)));
  const outcomes = await Promise.all([migrate(payload), migrate(payload)]);
  assert.deepEqual(outcomes.map(x => x.status).sort(), ['ALREADY_MIGRATED', 'MIGRATED_CLOSED']);
  const result = (await db.doc(paths.num).get()).data();
  assert.deepEqual(result, { ...previous, operationalSource: { schema: 'vdsen-operational-source-v1', readerVersion: 1 } });
  assert.deepEqual((await db.doc(receiptPath).get()).data().identity, identity);
  const after = await db.getAll(...unchanged.map(path => db.doc(path)));
  for (let i = 0; i < unchanged.length; i++) {
    assert.deepEqual(after[i].data(), before[i].data());
    assert.deepEqual(after[i].updateTime, before[i].updateTime);
  }
  assert.deepEqual((await db.doc(lockPath).get()).data(), docs[lockPath]);

  const rollback = createClosedCohortRollbackRehearsal({ db, clock: () => now,
    verifyIdToken: async token => ({ uid: token === 'synthetic-coach-token' ? coachId : 'another-coach' }) });
  const rollbackIdentity = { migrationId, rollbackId, coachId, cohortId, generation: previous.fenceGeneration };
  const rollbackPayload = { ...rollbackIdentity, idToken: 'synthetic-coach-token' };
  await assert.rejects(rollback(rollbackPayload), /MIGRATION_ROLLBACK_AUTHORIZATION_INVALID/);
  await db.doc(rollbackGrant).create({ schema: 'vdsen-operational-migration-rollback-v1', identity: rollbackIdentity,
    status: 'APPROVED', revoked: false, approvedBy: 'synthetic-independent-approval',
    startsAt: iso(now - 1000), expiresAt: iso(now + 60000) });
  const history = [paths.root, paths.meso, paths.oldMeso, paths.op, paths.reserve, paths.authorizations, receiptPath,
    grantPath, rollbackGrant, paths.client, paths.plan, paths.stop, paths.global, paths.runtime];
  const immutable = await db.getAll(...history.map(path => db.doc(path)));
  const restorations = await Promise.all([rollback(rollbackPayload), rollback(rollbackPayload)]);
  assert.deepEqual(restorations.map(r => r.status).sort(), ['ALREADY_ROLLED_BACK', 'ROLLED_BACK_CLOSED']);
  const generation = docs[lockPath].version + 1;
  assert.ok(restorations.every(r => r.generation === generation));
  const [nextNumeric, nextRelease, nextCoach, nextLock] =
    (await db.getAll(...[paths.num, paths.rel, paths.coach, lockPath].map(path => db.doc(path)))).map(s => s.data());
  for (const scope of [nextNumeric, nextRelease, nextCoach.autoApplyCanary.cohorts[cohortId]]) {
    assert.equal(scope.enabled, false);
    assert.equal(scope.fenceGeneration, generation);
    assert.equal(scope.operationId, rollbackId);
  }
  assert.deepEqual(nextNumeric.operationalSource, result.operationalSource);
  assert.ok(Object.values(nextNumeric.windows).every(window => window.enabled === false && window.fenceGeneration === generation));
  assert.deepEqual(nextLock, { ...docs[lockPath], version: generation, updatedAt: iso(now) });
  const restoredLedger = (await db.doc(rollbackLedger).get()).data();
  assert.equal(restoredLedger.operationalRollback.restoredFromOperationId, previous.operationId);
  assert.deepEqual(await verifyClosedBeforeIncompatibleSoftwareRehearsal(db, 0), {
    status: 'CLOSED_FOR_INCOMPATIBLE_READER_REHEARSAL', cohortCount: 1, lockVersion: generation,
  });
  await db.doc(paths.rel).update({ enabled: true });
  await assert.rejects(verifyClosedBeforeIncompatibleSoftwareRehearsal(db, 0), /MIGRATION_COHORT_NOT_CLOSED/);
  await db.doc(paths.rel).set(nextRelease);
  await db.doc(siblingFence).create({ cohortId: 'cohort-02', enabled: true });
  await assert.rejects(verifyClosedBeforeIncompatibleSoftwareRehearsal(db, 0), /MIGRATION_COHORT_NOT_CLOSED/);
  const preserved = await db.getAll(...history.map(path => db.doc(path)));
  for (let i = 0; i < history.length; i++) {
    assert.deepEqual(preserved[i].data(), immutable[i].data());
    assert.deepEqual(preserved[i].updateTime, immutable[i].updateTime);
  }
});

test('protected operational control provision, V1-to-V2 custody reconciliation, closed migration and rollback via REST tx adapter', { timeout: 30000 }, async t => {
  const projectId = process.env.GCLOUD_PROJECT;
  assert.match(projectId || '', /^demo-/);
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
  const emuProjectId = projectId + '-protected-ops';
  const app = initializeApp({ projectId: emuProjectId }, 'fictional-protected-ops-rest');
  const db = retryClosedTransactions(getFirestore(app));
  const { createFirestoreRestTxDb } = require('../scripts/pilot/v2-transition-runner.cjs');
  const {
    executeProtectedOperationalControlProvision,
    reconcileClosedCohortCustodyTransaction,
    executeProtectedClosedCohortMigration,
    executeProtectedClosedCohortRollback,
    executeProtectedIncompatibleReaderCheck,
  } = require('../scripts/pilot/operational-source-migration.cjs');
  const { paths, cohortId, uid } = require('./helpers/operational-shadow.cjs');
  const { seed, runtime, coachId, lockPath } = require('./helpers/operational-writer.cjs');
  const now = Date.now(), iso = ms => new Date(ms).toISOString();
  const docs = seed(now);
  const previous = structuredClone(docs[paths.num]);
  delete previous.operationalSource;
  previous.windows[uid].enabled = false;
  docs[paths.num] = previous;
  docs[paths.global].enabled = false;
  delete docs[paths.stop];
  delete docs[paths.runtime];
  const staleDigest = 'a'.repeat(64);
  docs[paths.op] = {
    ...docs[paths.op],
    transitionFromV1: true,
    coverageWindowsDigest: staleDigest,
  };
  const migrationId = 'protected-rest-mig-01';
  const rollbackId = 'protected-rest-rb-01';
  const prefix = 'releaseControl/numericPilot/';
  const policyPath = prefix + 'operationalPolicies/' + coachId;
  const grantPath = prefix + 'operationalMigrationAuthorizations/' + migrationId;
  const receiptPath = prefix + 'operationalMigrationReceipts/' + migrationId;
  const rollbackGrant = prefix + 'operationalMigrationAuthorizations/' + rollbackId;
  const rollbackLedger = prefix + 'operations/' + rollbackId;
  const cleanup = [...Object.keys(docs), paths.stop, paths.runtime, policyPath, receiptPath, grantPath, rollbackGrant, rollbackLedger];
  t.after(async () => {
    await Promise.all(cleanup.map(p => db.doc(p).delete()));
    await deleteApp(app);
  });
  const batch = db.batch();
  for (const [p, d] of Object.entries(docs)) batch.set(db.doc(p), d);
  await batch.commit();

  const restDb = createFirestoreRestTxDb({ projectId: emuProjectId });

  // 1. Provision closed operational runtime, stopped control, standing policy, and migration grant
  const prov = await executeProtectedOperationalControlProvision({
    db: restDb,
    coachId,
    runtimeSha: runtime.sha,
    deploymentId: runtime.deploymentId,
    approvedBy: 'owner-protected-test',
    policyCohorts: { [cohortId]: { enabled: true, clientIds: [uid] } },
    policyStartsAt: iso(now - 60000),
    policyExpiresAt: iso(now + 3600000),
    migrationGrant: {
      migrationId,
      cohortId,
      operationId: previous.operationId,
      generation: previous.fenceGeneration,
      startsAt: iso(now - 1000),
      expiresAt: iso(now + 60000),
    },
    clock: () => now,
    allowEmulator: true,
  });
  assert.equal(prov.status, 'PROVISIONED_CLOSED');
  assert.equal((await db.doc(paths.stop).get()).data().stopped, true);
  assert.equal((await db.doc(paths.stop).get()).data().enabled, false);
  assert.equal((await db.doc(paths.runtime).get()).data().deploymentId, runtime.deploymentId);
  assert.equal((await db.doc(policyPath).get()).data().status, 'APPROVED');

  // 2. Reconcile V1-to-V2 custody digest mismatch + verify idempotent replay
  const rec1 = await reconcileClosedCohortCustodyTransaction({
    db: restDb,
    coachId,
    cohortId,
    operationId: previous.operationId,
    generation: previous.fenceGeneration,
    approvedBy: 'owner-protected-test',
    clock: () => now,
    allowEmulator: true,
  });
  assert.equal(rec1.status, 'RECONCILED_CLOSED');
  assert.equal(rec1.previousCoverageWindowsDigest, staleDigest);
  assert.equal(rec1.inventoryDigest, previous.windowInventory.digest);
  const rec2 = await reconcileClosedCohortCustodyTransaction({
    db: restDb,
    coachId,
    cohortId,
    operationId: previous.operationId,
    generation: previous.fenceGeneration,
    approvedBy: 'owner-protected-test',
    clock: () => now,
    allowEmulator: true,
  });
  assert.equal(rec2.status, 'ALREADY_RECONCILED');

  // 3. Execute protected closed migration + idempotent replay
  const mig1 = await executeProtectedClosedCohortMigration({
    db: restDb,
    migrationId,
    coachId,
    cohortId,
    operationId: previous.operationId,
    generation: previous.fenceGeneration,
    runtimeSha: runtime.sha,
    deploymentId: runtime.deploymentId,
    clock: () => now,
    allowEmulator: true,
  });
  assert.equal(mig1.status, 'MIGRATED_CLOSED');
  assert.deepEqual((await db.doc(paths.num).get()).data().operationalSource, { schema: 'vdsen-operational-source-v1', readerVersion: 1 });
  const mig2 = await executeProtectedClosedCohortMigration({
    db: restDb,
    migrationId,
    coachId,
    cohortId,
    operationId: previous.operationId,
    generation: previous.fenceGeneration,
    runtimeSha: runtime.sha,
    deploymentId: runtime.deploymentId,
    clock: () => now,
    allowEmulator: true,
  });
  assert.equal(mig2.status, 'ALREADY_MIGRATED');

  // 4. Read-only incompatible-reader check over REST tx adapter
  const chk = await executeProtectedIncompatibleReaderCheck({
    db: restDb,
    candidateReaderVersion: 0,
    allowEmulator: true,
  });
  assert.equal(chk.status, 'CLOSED_FOR_INCOMPATIBLE_READER_REHEARSAL');

  // 5. Provision rollback grant + execute protected closed rollback + idempotent replay
  await executeProtectedOperationalControlProvision({
    db: restDb,
    coachId,
    runtimeSha: runtime.sha,
    deploymentId: runtime.deploymentId,
    approvedBy: 'owner-protected-test',
    rollbackGrant: {
      migrationId,
      rollbackId,
      cohortId,
      generation: previous.fenceGeneration,
      startsAt: iso(now - 1000),
      expiresAt: iso(now + 60000),
    },
    clock: () => now,
    allowEmulator: true,
  });
  const rb1 = await executeProtectedClosedCohortRollback({
    db: restDb,
    migrationId,
    rollbackId,
    coachId,
    cohortId,
    generation: previous.fenceGeneration,
    clock: () => now,
    allowEmulator: true,
  });
  assert.equal(rb1.status, 'ROLLED_BACK_CLOSED');
  assert.equal(rb1.generation, docs[lockPath].version + 1);
  const rb2 = await executeProtectedClosedCohortRollback({
    db: restDb,
    migrationId,
    rollbackId,
    coachId,
    cohortId,
    generation: previous.fenceGeneration,
    clock: () => now,
    allowEmulator: true,
  });
  assert.equal(rb2.status, 'ALREADY_ROLLED_BACK');
});

test('protected operationalAuthority executes two successive renewals and progression on unchanged runtime with zero provider calls', { timeout: 30000 }, async t => {
  const projectId = process.env.GCLOUD_PROJECT;
  assert.match(projectId || '', /^demo-/);
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
  const databaseId = 'operational-authority-integral-fixture';
  const app = initializeApp({ projectId }, databaseId), db = getFirestore(app, databaseId);
  const trigger = require('../api/autonomous-progression-trigger.js');
  const { runSweep } = require('../api/_autonomousProgressionSweep.js');
  const clientConsumer = require('../assets/progression-application-consumer.js');
  const { resolveEffective } = require('../assets/progression-effective-prescription.js');
  const { createOperationalActivationCoordinator } = require('../scripts/pilot/operational-renewal-v2.cjs');
  const { POLICY } = require('../scripts/pilot/operational-authorization.cjs');
  const { paths, uid, planId, cohortId } = require('./helpers/operational-shadow.cjs');
  const { seed, operationPath, grantPath, runtime, coachId } = require('./helpers/operational-writer.cjs');
  const now = Date.now(), iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z'), clock = () => new Date().toISOString();
  const scenario = require('./fixtures/t583-real-client-capture.json').scenarios.A;
  const plan = { ...structuredClone(scenario.plan), clientId: uid, coachId };
  const policyPath = POLICY + coachId;
  const docs = seed(now);
  const log = entries => ({ planId, currentWeek: 2, entries, exerciseHistory: {}, exerciseUnits: {} });
  const start = { planId, week: 1, dayIndex: 0, exerciseIndex: 0, setKey: 'log_1_0_0_s0', at: iso(now - 1000) };
  Object.assign(docs, { [paths.plan]: plan, [paths.root]: log(scenario.entriesThroughW2),
    [paths.meso]: log(scenario.entriesThroughW2), [paths.start0]: start });
  delete docs[paths.start2];
  docs[paths.global].enabled = false;
  docs[policyPath] = { schema: 'vdsen-operational-policy-v1', status: 'APPROVED', revoked: false, coachId,
    approvedBy: 'synthetic-cycle-approver', startsAt: iso(now - 7200000), expiresAt: iso(now + 7200000),
    cohorts: { [cohortId]: { enabled: true, clientIds: [uid] } } };
  const affected = Object.keys(docs), external = [], originalFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = originalFetch;
    await Promise.all(affected.map(p => db.doc(p).delete()));
    await deleteApp(app);
  });
  const batch = db.batch();
  for (const [p, d] of Object.entries(docs)) batch.set(db.doc(p), d);
  await batch.commit();
  globalThis.fetch = async url => { external.push(String(url)); throw new Error('UNEXPECTED_PROVIDER_CALL'); };
  const verifyIdToken = async token => ({ uid: token === 'coach' ? coachId : uid });
  const coordinate = createOperationalActivationCoordinator({ db, enabled: true, runtime, clock: () => now, verifyIdToken });
  const commits = [];
  const operationalAuthority = { enabled: true, runtime };
  const deps = { db, enabled: true, clock, verifyIdToken, autoRenewalEnabled: false,
    commercialRoster: { schema: 'vdsen-commercial-roster-v1', activeUids: [uid] },
    coordinateOperationalActivation: async input => {
      const result = await coordinate(input);
      commits.push(result);
      affected.push(operationPath(result.operationId), grantPath(result.operationId));
    } };
  const invoke = async (options, token, body, query = {}) => {
    const res = { code: null, body: null, setHeader() {}, status(code) { this.code = code; return this; },
      json(result) { this.body = result; return this; } };
    await trigger.makeHandler({ ...deps, ...options })({ method: 'POST', query, body,
      headers: { authorization: 'Bearer ' + token } }, res);
    return res;
  };
  const admit = () => invoke({}, 'coach', { clientId: uid, planId }, { action: 'plan-activation-sync' });
  await admit();
  assert.equal(commits[0].status, 'COMMITTED');

  const athlete = numeric => invoke({ numericApplyEnabled: numeric, operationalAuthority }, 'athlete', { planId });
  const pending = await athlete(false);
  assert.equal(pending.code, 200);
  assert.equal(pending.body.status, 'MATERIALIZED', JSON.stringify(pending.body));
  const recordKey = pending.body.created[0];
  const mesoRef = db.doc(paths.meso), rootRef = db.doc(paths.root);

  const appliedRes = await athlete(true);
  assert.equal(appliedRes.body.applied.filter(x => x.written).length, pending.body.created.length);
  const applied = (await mesoRef.get()).data();
  const record = applied.progressionApplications[recordKey];
  assert.equal(record.state, 'APPLIED');
  const overlay = applied.nextExposureOverlays[record.lifecycle.overlayKey];
  const ex = plan.days[0].exercises.find(x => x.prescriptionExerciseId === record.prescriptionExerciseId);
  const shown = resolveEffective({ clientId: uid, planId, activePlanId: planId, pid: record.prescriptionExerciseId,
    week: overlay.target.week, dayIndex: overlay.target.dayIndex, records: applied.progressionApplications,
    overlays: applied.nextExposureOverlays, entries: applied.entries, plan, baseSets: ex.sets, canonicalOverlayRead: true });
  assert.equal(shown.provenance, 'CANONICAL_OVERLAY');

  const exposure = overlay.target;
  const index = plan.days.find(day => day.dayIndex === exposure.dayIndex).exercises.indexOf(ex);
  const setKey = ['log', exposure.week, exposure.dayIndex, index, 's0'].join('_');
  const startRef = db.doc(paths.root + '/starts/' + [planId, exposure.week, exposure.dayIndex, index].join('_'));
  affected.push(startRef.path);
  await startRef.create({ planId, week: exposure.week, dayIndex: exposure.dayIndex, exerciseIndex: index, setKey, at: clock() });
  await mesoRef.set({ entries: scenario.entriesThroughW3, currentWeek: exposure.week }, { merge: true });
  await rootRef.set({ entries: scenario.entriesThroughW3, currentWeek: exposure.week }, { merge: true });
  const receipt = await db.runTransaction(tx => clientConsumer.recordConsumptionReceiptTransaction({
    get: async ref => { const snap = await tx.get(ref); return { exists: () => snap.exists, data: () => snap.data() }; },
    set: (ref, value, opts) => tx.set(ref, value, opts),
  }, { root: rootRef, meso: mesoRef }, { clientId: uid, recordKey, now: clock(),
    shown: { provenance: shown.provenance, overlayKey: overlay.key, dimension: overlay.dimension,
      appliedValue: overlay.appliedValue } }, { canonicalOverlayRead: true }));
  assert.equal(receipt.written, true, receipt.reason);

  const swept = await runSweep({ db, enabled: true, numericApplyEnabled: true, operationalAuthority, clock });
  assert.equal(swept.processed, 1);
  assert.equal((await mesoRef.get()).data().progressionApplications[recordKey].state, 'CONSUMED');

  // Second successive renewal on the exact same runtime R1
  await db.doc(paths.plan).update({ updatedAt: iso(now + 1000) });
  await admit();
  assert.equal(commits[1].status, 'COMMITTED');
  assert.equal(commits[1].generation, commits[0].generation + 1);

  // STOP immediately blocks both trigger and sweep under operationalAuthority
  await db.doc(paths.stop).update({ stopped: true });
  assert.equal((await athlete(true)).body.status, 'OUT_OF_NUMERIC_PILOT');
  assert.equal((await runSweep({ db, enabled: true, numericApplyEnabled: true, operationalAuthority, clock })).processed, 0);
  assert.deepEqual(external, []);
});

test('alignClosedCohortWindowsTransaction aligns drifted closed cohort over REST without redeploy and stays closed', { timeout: 30000 }, async t => {
  const projectId = process.env.GCLOUD_PROJECT;
  assert.match(projectId || '', /^demo-/);
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
  const emuProjectId = projectId + '-align-closed';
  const app = initializeApp({ projectId: emuProjectId }, 'fictional-align-closed-rest');
  const db = retryClosedTransactions(getFirestore(app));
  const { createFirestoreRestTxDb } = require('../scripts/pilot/v2-transition-runner.cjs');
  const {
    executeProtectedOperationalControlProvision,
    alignClosedCohortWindowsTransaction,
    executeProtectedClosedCohortMigration,
  } = require('../scripts/pilot/operational-source-migration.cjs');
  const { paths, cohortId, uid, pid } = require('./helpers/operational-shadow.cjs');
  const { seed, runtime, coachId, lockPath } = require('./helpers/operational-writer.cjs');
  const now = Date.now(), iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const docs = seed(now);
  const previous = structuredClone(docs[paths.num]);
  delete previous.operationalSource;
  previous.windows[uid].enabled = false;
  docs[paths.num] = previous;
  docs[paths.global].enabled = false;
  delete docs[paths.stop];
  delete docs[paths.runtime];

  const newPlanId = 'aligned-active-plan-01';
  const newPid = 'aligned-pid-01';
  docs[paths.client] = { coachId, status: 'active', activePlanId: newPlanId };
  docs['plans/' + newPlanId] = {
    coachId, clientId: uid, status: 'active', updatedAt: iso(now), weeks: 4,
    days: [{ dayIndex: 0, exercises: [{ prescriptionExerciseId: newPid, exerciseId: 'shadow-ex', sets: [{ setIndex: 0, repsTarget: 10, rirTarget: 2, restSeconds: 90 }] }] }],
  };
  const alignedOpId = 'aligned-closed-op-01';
  const migrationId = 'aligned-closed-mig-01';
  const prefix = 'releaseControl/numericPilot/';
  const alignedOpPath = prefix + 'operations/' + alignedOpId;
  const grantPath = prefix + 'operationalMigrationAuthorizations/' + migrationId;
  const receiptPath = prefix + 'operationalMigrationReceipts/' + migrationId;
  const cleanup = [...Object.keys(docs), 'plans/' + newPlanId, paths.stop, paths.runtime, alignedOpPath, grantPath, receiptPath, 'logs/' + uid + '/mesos/' + newPlanId];
  t.after(async () => {
    await Promise.all(cleanup.map(p => db.doc(p).delete()));
    await deleteApp(app);
  });
  const batch = db.batch();
  for (const [p, d] of Object.entries(docs)) batch.set(db.doc(p), d);
  await batch.commit();

  const restDb = createFirestoreRestTxDb({ projectId: emuProjectId });
  await executeProtectedOperationalControlProvision({
    db: restDb,
    coachId,
    runtimeSha: runtime.sha,
    deploymentId: runtime.deploymentId,
    approvedBy: 'owner-align-test',
    clock: () => now,
    allowEmulator: true,
  });

  // Fails closed when active plan lacks a valid logbook mirror
  await assert.rejects(
    alignClosedCohortWindowsTransaction({
      db: restDb,
      coachId,
      cohortId,
      operationId: previous.operationId,
      newOperationId: alignedOpId,
      generation: previous.fenceGeneration,
      runtimeSha: runtime.sha,
      approvedBy: 'owner-align-test',
      clock: () => now,
      allowEmulator: true,
    }),
    /ALIGN_CLOSED_LOG_MIRROR_REQUIRED/,
  );

  // Recover logbook mirror -> align succeeds, fences stay closed, replay is idempotent, and closed migration succeeds
  const cleanMirror = { planId: newPlanId, currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} };
  await db.doc('logs/' + uid).set(cleanMirror);
  await db.doc('logs/' + uid + '/mesos/' + newPlanId).set(cleanMirror);
  const aligned1 = await alignClosedCohortWindowsTransaction({
    db: restDb,
    coachId,
    cohortId,
    operationId: previous.operationId,
    newOperationId: alignedOpId,
    generation: previous.fenceGeneration,
    runtimeSha: runtime.sha,
    approvedBy: 'owner-align-test',
    clock: () => now,
    allowEmulator: true,
  });
  assert.equal(aligned1.status, 'ALIGNED_CLOSED');
  assert.equal(aligned1.generation, docs[lockPath].version + 1);
  const numAfter = (await db.doc(paths.num).get()).data();
  assert.equal(numAfter.enabled, false);
  assert.equal(numAfter.windows[uid].enabled, false);
  assert.equal(numAfter.windows[uid].planId, newPlanId);
  assert.deepEqual(numAfter.windows[uid].pids, [newPid]);
  assert.notEqual(pid, newPid);

  const aligned2 = await alignClosedCohortWindowsTransaction({
    db: restDb,
    coachId,
    cohortId,
    operationId: previous.operationId,
    newOperationId: alignedOpId,
    generation: previous.fenceGeneration,
    runtimeSha: runtime.sha,
    approvedBy: 'owner-align-test',
    clock: () => now,
    allowEmulator: true,
  });
  assert.equal(aligned2.status, 'ALREADY_ALIGNED');

  await executeProtectedOperationalControlProvision({
    db: restDb,
    coachId,
    runtimeSha: runtime.sha,
    deploymentId: runtime.deploymentId,
    approvedBy: 'owner-align-test',
    migrationGrant: {
      migrationId,
      cohortId,
      operationId: alignedOpId,
      generation: aligned1.generation,
      startsAt: iso(now - 1000),
      expiresAt: iso(now + 60000),
    },
    clock: () => now,
    allowEmulator: true,
  });
  const migrated = await executeProtectedClosedCohortMigration({
    db: restDb,
    migrationId,
    coachId,
    cohortId,
    operationId: alignedOpId,
    generation: aligned1.generation,
    runtimeSha: runtime.sha,
    deploymentId: runtime.deploymentId,
    clock: () => now,
    allowEmulator: true,
  });
  assert.equal(migrated.status, 'MIGRATED_CLOSED');
});
