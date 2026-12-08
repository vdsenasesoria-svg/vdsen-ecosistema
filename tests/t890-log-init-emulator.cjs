'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { initializeApp: initWeb, deleteApp: deleteWeb } = require('firebase/app');
const { getFirestore: getWebFirestore, connectFirestoreEmulator, doc, runTransaction } = require('firebase/firestore');
const { fnSrc } = require('./helpers/coach-assign-harness.js');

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
    // Repeated recovery on populated logs preserves data without writes
    const populated = { planId: newId, currentWeek: 2, entries: { log_1: { reps: 10 } }, exerciseHistory: { ex1: [{ load: 40 }] }, exerciseUnits: { ex1: 'kg' } };
    await rootRef.set(populated); await newRef.set(populated);
    assert.equal(await ctx._recoverAmbiguousLogInitialization(uid, newId), 'READY');
    assert.deepEqual((await rootRef.get()).data(), populated);
    assert.deepEqual((await newRef.get()).data(), populated);
    await db.doc('clients/' + uid).update({ activePlanId: 'fictional-newer' });
    const before = (await rootRef.get()).data();
    assert.equal(await ctx._initNewPlanWeekOne(uid, newId, oldId), 'PENDING');
    assert.equal(await ctx._recoverAmbiguousLogInitialization(uid, newId), 'PENDING');
    assert.deepEqual((await rootRef.get()).data(), before);
  } finally { await Promise.all([deleteWeb(webApp), deleteApp(app)]); }
});
