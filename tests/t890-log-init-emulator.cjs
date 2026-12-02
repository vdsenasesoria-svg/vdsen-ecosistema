'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { fnSrc } = require('./helpers/coach-assign-harness.js');

test('log initialization preserves previous evidence in a real emulator transaction', { timeout: 30000 }, async () => {
  const projectId = process.env.GCLOUD_PROJECT, host = process.env.FIRESTORE_EMULATOR_HOST;
  assert.match(projectId || '', /^demo-/); assert.match(host || '', /^127\.0\.0\.1:\d+$/);
  const app = initializeApp({ projectId }, 'fictional-log-init');
  const db = getFirestore(app), uid = 'fictional-client', oldId = 'fictional-old', newId = 'fictional-new';
  const rootRef = db.doc('logs/' + uid), oldRef = db.doc('logs/' + uid + '/mesos/' + oldId), newRef = db.doc('logs/' + uid + '/mesos/' + newId);
  const old = { planId: oldId, currentWeek: 2, entries: { ci_sem_1: { value: 3 } }, exerciseHistory: {}, exerciseUnits: { x: 'kg' } };
  try {
    await db.doc('clients/' + uid).set({ coachId: 'fictional-coach', activePlanId: newId });
    await rootRef.set(old);
    const ctx = { db, Date, Object, Number, Promise, console, currentCoach: { uid: 'fictional-coach' },
      doc: (_db, ...segments) => db.doc(segments.join('/')),
      runTransaction: (_db, fn) => db.runTransaction(async tx => await fn({
        get: async ref => { const snap = await tx.get(ref); return { exists: () => snap.exists, data: () => snap.data() }; },
        set: (ref, value, options) => tx.set(ref, structuredClone(value), options),
      })) };
    vm.createContext(ctx); vm.runInContext(fnSrc('_matchingInitializedLogs') + '\n' + fnSrc('_initNewPlanWeekOne'), ctx);
    assert.equal(await ctx._initNewPlanWeekOne(uid, newId, oldId), 'PENDING');
    assert.deepEqual((await rootRef.get()).data(), old); assert.equal((await newRef.get()).exists, false);
    await oldRef.set(old);
    assert.equal(await ctx._initNewPlanWeekOne(uid, newId, oldId), 'READY');
    assert.deepEqual((await oldRef.get()).data(), old);
    assert.equal((await rootRef.get()).data().planId, newId); assert.equal((await newRef.get()).data().planId, newId);
    await db.doc('clients/' + uid).update({ activePlanId: 'fictional-newer' });
    const before = (await rootRef.get()).data();
    assert.equal(await ctx._initNewPlanWeekOne(uid, newId, oldId), 'PENDING');
    assert.deepEqual((await rootRef.get()).data(), before);
  } finally { await deleteApp(app); }
});
