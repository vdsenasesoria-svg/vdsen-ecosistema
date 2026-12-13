'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { initializeApp: initWeb, deleteApp: deleteWeb } = require('firebase/app');
const { getFirestore: getWebFirestore, connectFirestoreEmulator, doc, collection, getDoc, runTransaction, deleteField, serverTimestamp } = require('firebase/firestore');
const { fnSrc, planObjFor } = require('./helpers/coach-assign-harness.js');

test('log initialization preserves previous evidence in a real emulator transaction', { timeout: 30000 }, async () => {
  const projectId = process.env.GCLOUD_PROJECT, host = process.env.FIRESTORE_EMULATOR_HOST;
  assert.match(projectId || '', /^demo-/); assert.match(host || '', /^127\.0\.0\.1:\d+$/);
  const app = initializeApp({ projectId }, 'fictional-log-init');
  const db = getFirestore(app), uid = 'fictional-client', oldId = 'fictional-old', newId = 'fictional-new';
  const coachId = 'fictional-coach';
  const webApp = initWeb({ projectId, apiKey: 'demo-key' }, 'fictional-log-init-coach');
  const coachDb = getWebFirestore(webApp);
  connectFirestoreEmulator(coachDb, '127.0.0.1', Number(host.split(':')[1]), { mockUserToken: { sub: coachId } });
  const rootRef = db.doc('logs/' + uid), oldRef = db.doc('logs/' + uid + '/mesos/' + oldId), newRef = db.doc('logs/' + uid + '/mesos/' + newId);
  const old = { planId: oldId, currentWeek: 2, entries: { ci_sem_1: { value: 3, sts: new Timestamp(123, 456000) } },
    exerciseHistory: {}, exerciseUnits: { x: 'kg' } };
  try {
    await db.doc('coaches/' + coachId).set({ role: 'coach' });
    await db.doc('clients/' + uid).set({ coachId, activePlanId: newId });
    await rootRef.set(old);
    const fns = ['_matchingInitializedLogs', '_hasVerifiedLogPredecessor', '_initNewPlanWeekOne', '_recoverAmbiguousLogInitialization'];
    const ctx = new Function('db', 'doc', 'runTransaction', 'currentCoach',
      fns.map(fnSrc).join('\n') + '\nreturn { _initNewPlanWeekOne, _recoverAmbiguousLogInitialization };')(
      coachDb, doc, runTransaction, { uid: coachId });
    assert.equal(await ctx._initNewPlanWeekOne(uid, newId, oldId), 'PENDING');
    assert.equal(await ctx._recoverAmbiguousLogInitialization(uid, newId), 'PENDING');
    assert.deepEqual((await rootRef.get()).data(), old); assert.equal((await newRef.get()).exists, false);
    // A committed replacement carries an exact, tenant-bound predecessor link.
    await db.doc('plans/' + oldId).set({ clientId: uid, coachId: 'fictional-coach', status: 'superseded', supersededBy: newId });
    await db.doc('plans/' + newId).set({ clientId: uid, coachId: 'fictional-coach', status: 'active' });
    await db.doc('plans/' + oldId).update({ clientId: 'other-client' });
    assert.equal(await ctx._recoverAmbiguousLogInitialization(uid, newId), 'PENDING');
    assert.deepEqual((await rootRef.get()).data(), old);
    assert.equal((await oldRef.get()).exists, false);
    assert.equal((await newRef.get()).exists, false);
    await db.doc('plans/' + oldId).update({ clientId: uid });
    for (const recover of [false, true]) {
      await rootRef.set(old);
      await oldRef.delete();
      await newRef.delete();
      const result = recover ? await ctx._recoverAmbiguousLogInitialization(uid, newId) : await ctx._initNewPlanWeekOne(uid, newId, oldId);
      assert.equal(result, 'READY');
      assert.deepEqual((await oldRef.get()).data(), old);
      assert.deepEqual((await newRef.get()).data().entries, {});
      assert.equal((await rootRef.get()).data().planId, newId);
      const archived = await oldRef.get(), initialized = await rootRef.get();
      assert.equal(await ctx._recoverAmbiguousLogInitialization(uid, newId), 'READY');
      assert.deepEqual((await oldRef.get()).updateTime, archived.updateTime);
      assert.deepEqual((await rootRef.get()).updateTime, initialized.updateTime);
    }
    await oldRef.set(old);
    assert.equal(await ctx._recoverAmbiguousLogInitialization(uid, newId), 'READY');
    assert.deepEqual((await oldRef.get()).data(), old);
    assert.equal((await rootRef.get()).data().planId, newId); assert.equal((await newRef.get()).data().planId, newId);
    // Repeated recovery on populated logs with Firestore Timestamp sts preserves data without writes
    const populated = { planId: newId, currentWeek: 2, entries: { log_1: { reps: 10, sts: new Timestamp(500, 100000) } }, exerciseHistory: { ex1: [{ load: 40 }] }, exerciseUnits: { ex1: 'kg' } };
    const populatedMeso = { planId: newId, currentWeek: 2, entries: { log_1: { reps: 10, sts: new Timestamp(500, 900000) } }, exerciseHistory: { ex1: [{ load: 40 }] }, exerciseUnits: { ex1: 'kg' } };
    await rootRef.set(populated); await newRef.set(populatedMeso);
    const rootPopSnap = await rootRef.get(), mesoPopSnap = await newRef.get();
    assert.equal(await ctx._recoverAmbiguousLogInitialization(uid, newId), 'READY');
    assert.deepEqual((await rootRef.get()).updateTime, rootPopSnap.updateTime);
    assert.deepEqual((await newRef.get()).updateTime, mesoPopSnap.updateTime);

    // Multi-hop root-only predecessor chain (planA -> planB -> planC)
    const hopA = 'fictional-hop-a', hopB = 'fictional-hop-b', hopC = 'fictional-hop-c';
    const hopOld = { planId: hopA, currentWeek: 3, entries: { log_3_0_0_s0: { done: true, carga: 90, sts: new Timestamp(700, 1000) } }, exerciseHistory: { Press: [{ load: 90 }] }, exerciseUnits: {} };
    await db.doc('clients/' + uid).set({ coachId, activePlanId: hopC });
    await db.doc('plans/' + hopA).set({ clientId: uid, coachId, status: 'superseded', supersededBy: hopB });
    await db.doc('plans/' + hopB).set({ clientId: uid, coachId, status: 'superseded', supersededBy: hopC });
    await db.doc('plans/' + hopC).set({ clientId: uid, coachId, status: 'active' });
    await rootRef.set(hopOld);
    await db.doc('logs/' + uid + '/mesos/' + hopA).delete();
    await db.doc('logs/' + uid + '/mesos/' + hopC).delete();
    assert.equal(await ctx._recoverAmbiguousLogInitialization(uid, hopC), 'READY');
    assert.deepEqual((await db.doc('logs/' + uid + '/mesos/' + hopA).get()).data(), hopOld);
    assert.equal((await rootRef.get()).data().planId, hopC);
    assert.deepEqual((await rootRef.get()).data().exerciseHistory, hopOld.exerciseHistory);

    // T891 (real Rules): a root that diverged additively from its archive is recovered without losing anything; a material conflict stays PENDING with zero writes
    await db.doc('clients/' + uid).set({ coachId, activePlanId: newId });
    await db.doc('plans/' + oldId).set({ clientId: uid, coachId, status: 'superseded', supersededBy: newId });
    await db.doc('plans/' + newId).set({ clientId: uid, coachId, status: 'active' });
    const divArchive = { planId: oldId, currentWeek: 2, entries: { log_1_0_0_s0: { carga: 50, done: true } }, exerciseHistory: {}, exerciseUnits: {} };
    const divRoot = { ...divArchive, entries: { ...divArchive.entries, log_2_0_0_s0: { carga: 55, done: true } } };
    await newRef.delete(); await rootRef.set(divRoot); await oldRef.set(divArchive);
    assert.equal(await ctx._recoverAmbiguousLogInitialization(uid, newId), 'READY');
    assert.deepEqual((await oldRef.get()).data().entries, divRoot.entries);
    assert.equal((await rootRef.get()).data().planId, newId); assert.equal((await newRef.get()).data().planId, newId);
    await newRef.delete();
    await rootRef.set({ ...divArchive, entries: { log_1_0_0_s0: { carga: 40, done: true } } }); await oldRef.set(divArchive);
    const conflictSnap = await rootRef.get();
    assert.equal(await ctx._recoverAmbiguousLogInitialization(uid, newId), 'PENDING');
    assert.deepEqual((await rootRef.get()).updateTime, conflictSnap.updateTime); assert.equal((await newRef.get()).exists, false);
    assert.deepEqual((await oldRef.get()).data(), divArchive);

    await db.doc('clients/' + uid).update({ activePlanId: 'fictional-newer' });
    const before = (await rootRef.get()).data();
    assert.equal(await ctx._initNewPlanWeekOne(uid, newId, oldId), 'PENDING');
    assert.equal(await ctx._recoverAmbiguousLogInitialization(uid, newId), 'PENDING');
    assert.deepEqual((await rootRef.get()).data(), before);
  } finally { await Promise.all([deleteWeb(webApp), deleteApp(app)]); }
});

test('Coach Web SDK _assignPlanTxn + log init + JSON import isolation in real Firestore Emulator with real rules', { timeout: 30000 }, async () => {
  const projectId = process.env.GCLOUD_PROJECT, host = process.env.FIRESTORE_EMULATOR_HOST;
  assert.match(projectId || '', /^demo-/); assert.match(host || '', /^127\.0\.0\.1:\d+$/);
  const app = initializeApp({ projectId }, 'fictional-coach-json-e2e');
  const db = getFirestore(app);
  const coachId = 'fictional-coach-e2e';
  const c1 = 'fictional-group-c1', c2 = 'fictional-group-c2';
  const webApp = initWeb({ projectId, apiKey: 'demo-key' }, 'fictional-coach-json-web');
  const coachDb = getWebFirestore(webApp);
  connectFirestoreEmulator(coachDb, '127.0.0.1', Number(host.split(':')[1]), { mockUserToken: { sub: coachId } });

  try {
    await db.doc('coaches/' + coachId).set({ role: 'coach' });
    await db.doc('clients/' + c1).set({ coachId, displayName: 'Client 1' });
    await db.doc('clients/' + c2).set({ coachId, displayName: 'Client 2', activePlanId: 'c2-old' });
    await db.doc('plans/c2-old').set({ coachId, clientId: c2, status: 'active', days: [{ label: 'Old C2', exercises: [{ exerciseName: 'Remo', prescriptionExerciseId: 'pid-c2-old' }] }] });
    await db.doc('logs/' + c2).set({ planId: 'c2-old', currentWeek: 2, entries: { log_2_0_0_s0: { done: true, carga: 70 } }, exerciseHistory: { Remo: [{ load: 70 }] }, exerciseUnits: {} });

    const ls = {};
    const storage = { getItem: k => (k in ls ? ls[k] : null), setItem: (k, v) => { ls[k] = String(v); }, removeItem: k => { delete ls[k]; } };
    const fns = [
      'rirSchemeForWeeks', '_fnv', '_journalRead', '_journalWrite', '_journalFresh',
      '_assignOpKey', '_assignPeekPlanId', '_assignPlanId', '_assignJournalClear',
      '_assignJournalMarkPending', '_importSourceKey', '_readActivePlanIdStrict',
      '_planBackupDoc', '_assignFailMessage', '_isAuthoritativeActivationEnabled',
      '_assignErr', '_matchingInitializedLogs', '_hasVerifiedLogPredecessor',
      '_recoverAmbiguousLogInitialization', '_initNewPlanWeekOne', '_assignPlanTxn',
      '_genPrescriptionId', '_stampPrescriptionIds', '_stampImportPrescriptionIds',
    ];
    const ctx = new Function(
      'db', 'doc', 'collection', 'getDoc', 'runTransaction', 'deleteField', 'serverTimestamp',
      'currentCoach', 'localStorage', '_syncPlanEngineAfterActivation',
      "const _ASSIGN_JOURNAL = 'vdsen_assign_journal_v1';\n" +
      fns.map(fnSrc).join('\n') +
      '\nreturn { _assignPlanTxn, _stampPrescriptionIds, _stampImportPrescriptionIds, _importSourceKey };'
    )(
      coachDb, doc, collection, getDoc, runTransaction, deleteField, serverTimestamp,
      { uid: coachId }, storage, async () => ({ status: 'AUTHORIZATION_PENDING', engineState: 'AUTHORIZATION_PENDING', numericApplyAuthorized: false })
    );

    const basePlan = planObjFor();
    const res1 = await ctx._assignPlanTxn({
      kind: 'import',
      sourceKey: ctx._importSourceKey(basePlan),
      clientId: c1,
      expectedPrevPlanId: null,
      buildPlanDoc: (_id, nowIso) => ({
        ...basePlan,
        days: ctx._stampPrescriptionIds(basePlan.days),
        coachId, clientId: c1, status: 'active', generatedBy: 'import', createdAt: nowIso, updatedAt: nowIso,
      }),
    });
    assert.equal(res1.outcome, 'COMMITTED');
    assert.equal(res1.logInitialization, 'READY');
    assert.equal((await db.doc('clients/' + c1).get()).data().activePlanId, res1.planId);
    assert.equal((await db.doc('logs/' + c1 + '/mesos/' + res1.planId).get()).data().planId, res1.planId);

    // Second client with root-only logbook receives pasted plan from Client 1:
    // archives c2-old atomically, mints fresh PIDs, and idempotent retry returns ALREADY_ASSIGNED.
    const c1Days = (await db.doc('plans/' + res1.planId).get()).data().days;
    const c2Plan = { ...basePlan, days: ctx._stampImportPrescriptionIds(c1Days, [], true) };
    const req2 = {
      kind: 'import',
      sourceKey: ctx._importSourceKey(basePlan),
      clientId: c2,
      expectedPrevPlanId: 'c2-old',
      buildPlanDoc: (_id, nowIso) => ({
        ...c2Plan,
        days: ctx._stampPrescriptionIds(c2Plan.days),
        coachId, clientId: c2, status: 'active', generatedBy: 'import', createdAt: nowIso, updatedAt: nowIso,
      }),
    };
    const res2 = await ctx._assignPlanTxn(req2);
    assert.equal(res2.outcome, 'COMMITTED');
    assert.equal(res2.logInitialization, 'READY');
    assert.equal((await db.doc('plans/c2-old').get()).data().status, 'superseded');
    assert.equal((await db.doc('logs/' + c2 + '/mesos/c2-old').get()).data().entries.log_2_0_0_s0.carga, 70);
    assert.equal((await db.doc('logs/' + c2).get()).data().planId, res2.planId);
    const c2NewDays = (await db.doc('plans/' + res2.planId).get()).data().days;
    assert.notEqual(c2NewDays[0].exercises[0].prescriptionExerciseId, c1Days[0].exercises[0].prescriptionExerciseId);

    // Retry same operation -> ALREADY_ASSIGNED, no second plan
    const retry2 = await ctx._assignPlanTxn(req2);
    assert.equal(retry2.outcome, 'ALREADY_ASSIGNED');
    assert.equal(retry2.planId, res2.planId);

    // Client with matching archive except empty exerciseUnits: {} on root log succeeds; non-empty missing map fails closed.
    const cEmpty = 'c-empty-map';
    await db.doc('clients/' + cEmpty).set({ coachId, status: 'active', activePlanId: 'c-empty-old' });
    await db.doc('plans/c-empty-old').set({ coachId, clientId: cEmpty, status: 'active', days: [] });
    await db.doc('logs/' + cEmpty).set({
      planId: 'c-empty-old', currentWeek: 6, entries: { log_6_0_0_s0: { reps: 8, carga: 80 } },
      exerciseHistory: {}, exerciseUnits: {},
    });
    await db.doc('logs/' + cEmpty + '/mesos/c-empty-old').set({
      planId: 'c-empty-old', currentWeek: 6, entries: { log_6_0_0_s0: { reps: 8, carga: 80 } },
      exerciseHistory: {},
    });
    const resEmpty = await ctx._assignPlanTxn({
      kind: 'import',
      sourceKey: ctx._importSourceKey(basePlan) + '-empty-map',
      clientId: cEmpty,
      expectedPrevPlanId: 'c-empty-old',
      buildPlanDoc: (_id, nowIso) => ({
        ...basePlan,
        days: ctx._stampPrescriptionIds(basePlan.days),
        coachId, clientId: cEmpty, status: 'active', generatedBy: 'import', createdAt: nowIso, updatedAt: nowIso,
      }),
    });
    assert.equal(resEmpty.outcome, 'COMMITTED');
    assert.equal((await db.doc('logs/' + cEmpty + '/mesos/c-empty-old').get()).data().entries.log_6_0_0_s0.carga, 80);

    const cNonEmpty = 'c-nonempty-map';
    await db.doc('clients/' + cNonEmpty).set({ coachId, status: 'active', activePlanId: 'c-nonempty-old' });
    await db.doc('plans/c-nonempty-old').set({ coachId, clientId: cNonEmpty, status: 'active', days: [] });
    await db.doc('logs/' + cNonEmpty).set({
      planId: 'c-nonempty-old', currentWeek: 6, entries: { log_6_0_0_s0: { reps: 8, carga: 80 } },
      exerciseUnits: { ex1: 'lb' },
    });
    await db.doc('logs/' + cNonEmpty + '/mesos/c-nonempty-old').set({
      planId: 'c-nonempty-old', currentWeek: 6, entries: { log_6_0_0_s0: { reps: 8, carga: 80 } },
    });
    await assert.rejects(
      ctx._assignPlanTxn({
        kind: 'import',
        sourceKey: ctx._importSourceKey(basePlan) + '-nonempty-map',
        clientId: cNonEmpty,
        expectedPrevPlanId: 'c-nonempty-old',
        buildPlanDoc: (_id, nowIso) => ({
          ...basePlan,
          days: ctx._stampPrescriptionIds(basePlan.days),
          coachId, clientId: cNonEmpty, status: 'active', generatedBy: 'import', createdAt: nowIso, updatedAt: nowIso,
        }),
      }),
      err => err && err.assignCode === 'LOG_INIT_PENDING'
    );

    // Phase 5 exact pending mesocycle shape: new active plan, missing logs/{uid}/mesos/{newPlanId},
    // root log pointing to superseded plan with empty exerciseUnits: {}, and 178-entry historical archive omitting exerciseUnits.
    const cPend = 'c-pending-meso-178';
    const oldEntries178 = Object.fromEntries(
      Array.from({ length: 178 }, (_, idx) => ['log_6_' + Math.floor(idx / 30) + '_' + (idx % 30) + '_s0', { done: true, carga: 60 + (idx % 10), reps: 10 }])
    );
    await db.doc('clients/' + cPend).set({ coachId, status: 'active', activePlanId: 'plan-pend-new' });
    await db.doc('plans/plan-pend-old').set({ coachId, clientId: cPend, status: 'superseded', supersededBy: 'plan-pend-new' });
    await db.doc('plans/plan-pend-new').set({ coachId, clientId: cPend, status: 'active' });
    await db.doc('logs/' + cPend).set({
      planId: 'plan-pend-old', currentWeek: 6, entries: oldEntries178,
      exerciseHistory: { exPrev: [{ load: 60 }] }, exerciseUnits: {},
    });
    await db.doc('logs/' + cPend + '/mesos/plan-pend-old').set({
      planId: 'plan-pend-old', currentWeek: 6, entries: oldEntries178,
      exerciseHistory: { exPrev: [{ load: 60 }] },
    });
    const recoverCtx = new Function('db', 'doc', 'runTransaction', 'currentCoach',
      [' _matchingInitializedLogs', '_hasVerifiedLogPredecessor', '_recoverAmbiguousLogInitialization']
        .map(n => n.trim()).map(fnSrc).join('\n') + '\nreturn { _recoverAmbiguousLogInitialization };'
    )(coachDb, doc, runTransaction, { uid: coachId });
    const recStatus = await recoverCtx._recoverAmbiguousLogInitialization(cPend, 'plan-pend-new');
    assert.equal(recStatus, 'READY');
    assert.equal((await db.doc('clients/' + cPend).get()).data().activePlanId, 'plan-pend-new');
    assert.equal(Object.keys((await db.doc('logs/' + cPend + '/mesos/plan-pend-old').get()).data().entries).length, 178);
    assert.equal((await db.doc('logs/' + cPend + '/mesos/plan-pend-new').get()).data().planId, 'plan-pend-new');
    assert.equal((await db.doc('logs/' + cPend).get()).data().planId, 'plan-pend-new');
    assert.deepEqual((await db.doc('logs/' + cPend).get()).data().exerciseHistory, { exPrev: [{ load: 60 }] });

    // T894: the Client already trained the new plan, so its mesocycle exists while the root is still on the predecessor.
    const cTrained = 'c-trained-meso', own = { log_1_0_0_s0: { done: true, carga: 40, reps: 9, sts: Timestamp.fromMillis(1700000000000) } };
    await db.doc('clients/' + cTrained).set({ coachId, status: 'active', activePlanId: 'plan-trained-new' });
    await db.doc('plans/plan-trained-old').set({ coachId, clientId: cTrained, status: 'superseded', supersededBy: 'plan-trained-new' });
    await db.doc('plans/plan-trained-new').set({ coachId, clientId: cTrained, status: 'active' });
    await db.doc('logs/' + cTrained).set({ planId: 'plan-trained-old', currentWeek: 4, entries: { log_4_0_0_s0: { done: true, carga: 30 } },
      exerciseHistory: { old: [{ load: 30 }] }, exerciseUnits: {} });
    await db.doc('logs/' + cTrained + '/mesos/plan-trained-new').set({ planId: 'plan-trained-new', currentWeek: 1, entries: own, exerciseHistory: { fresh: [{ load: 40 }] } });
    assert.equal(await recoverCtx._recoverAmbiguousLogInitialization(cTrained, 'plan-trained-new'), 'READY');
    const trainedRoot = (await db.doc('logs/' + cTrained).get()).data(), trainedMeso = (await db.doc('logs/' + cTrained + '/mesos/plan-trained-new').get()).data();
    assert.equal(trainedRoot.planId, 'plan-trained-new');
    assert.deepEqual(trainedRoot.entries, own);
    assert.deepEqual(trainedMeso.entries, own);
    assert.deepEqual(trainedRoot.exerciseHistory, trainedMeso.exerciseHistory);
    assert.deepEqual(Object.keys(trainedRoot.exerciseHistory).sort(), ['fresh', 'old']);
    assert.equal((await db.doc('logs/' + cTrained + '/mesos/plan-trained-old').get()).data().entries.log_4_0_0_s0.carga, 30);
  } finally { await Promise.all([deleteWeb(webApp), deleteApp(app)]); }
});
