'use strict';
// T891: two devices of the same athlete against the real Firestore Emulator (web SDK + project Rules). Device A still holds the previous plan,
// the Coach activates a new plan, device B trains it; A's pending, concurrent and offline-replayed saves must never relabel or overwrite the root
// log the new plan owns, and A's legitimate records must land in the previous plan's own mesocycle.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { initializeApp: initAdmin, deleteApp: deleteAdmin } = require('firebase-admin/app');
const { getFirestore: getAdminDb } = require('firebase-admin/firestore');
const { initializeApp, deleteApp } = require('firebase/app');
const { getFirestore, connectFirestoreEmulator, doc, setDoc, runTransaction, disableNetwork, enableNetwork, waitForPendingWrites, terminate } = require('firebase/firestore');

const CLIENT_HTML = fs.readFileSync(path.join(__dirname, '..', 'vdsen-cliente.html'), 'utf8');
function clientFn(name) {
  const idx = CLIENT_HTML.indexOf('function ' + name + '(');
  assert.ok(idx >= 0, 'missing ' + name);
  let depth = 0;
  for (let i = CLIENT_HTML.indexOf('{', idx); i < CLIENT_HTML.length; i++) {
    if (CLIENT_HTML[i] === '{') depth++;
    else if (CLIENT_HTML[i] === '}' && --depth === 0) return CLIENT_HTML.slice(idx, i + 1);
  }
  throw new Error('unterminated ' + name);
}

const projectId = process.env.GCLOUD_PROJECT, host = process.env.FIRESTORE_EMULATOR_HOST;
const UID = 'fictional-athlete', COACH = 'fictional-coach', OLD = 'fictional-old-plan', NEW = 'fictional-new-plan';

function device(name) {
  const app = initializeApp({ projectId, apiKey: 'demo-key' }, name);
  const db = getFirestore(app);
  connectFirestoreEmulator(db, '127.0.0.1', Number(host.split(':')[1]), { mockUserToken: { sub: UID } });
  const FB = { db, doc, runTransaction, setDoc };
  const guarded = new Function('FB', 'USER', 'console', clientFn('_guardedRootWrite') + '\nreturn _guardedRootWrite;')(FB, { uid: UID }, { warn() {} });
  const rootRef = doc(db, 'logs', UID);
  const mesoRef = (plan) => doc(db, 'logs', UID, 'mesos', plan);
  // Same field-level merge shape the client save uses (T593-R): scalars + entries.<key>.
  const payload = (plan, key, rec) => ({ data: { planId: plan, updatedAt: Date.now(), entries: { [key]: rec } }, opts: { mergeFields: ['planId', 'updatedAt', 'entries.' + key] } });
  return {
    app, db,
    async saveRoot(plan, key, rec, outcome = {}) { const p = payload(plan, key, rec); return guarded(rootRef, p.data, p.opts, plan, outcome); },
    saveMeso(plan, key, rec) { const p = payload(plan, key, rec); return setDoc(mesoRef(plan), p.data, p.opts); },
  };
}

test('T891-EMU devices: a stale device never relabels the new plan\'s root, online, concurrently or after an offline replay', { timeout: 120000 }, async () => {
  assert.match(projectId || '', /^demo-/);
  assert.match(host || '', /^127\.0\.0\.1:\d+$/);
  const admin = initAdmin({ projectId }, 't891-device-admin');
  const adb = getAdminDb(admin);
  const A = device('t891-device-a'), B = device('t891-device-b');
  try {
    const oldRec = { done: true, prescriptionExerciseId: 'old-pid-1', reps: 10 };
    await adb.doc('coaches/' + COACH).set({ role: 'coach' });
    await adb.doc('clients/' + UID).set({ coachId: COACH, activePlanId: OLD });
    await adb.doc('logs/' + UID).set({ planId: OLD, currentWeek: 1, entries: { log_1_0_0_s1: oldRec }, exerciseHistory: {}, exerciseUnits: {} });
    await adb.doc('logs/' + UID + '/mesos/' + OLD).set({ planId: OLD, currentWeek: 1, entries: { log_1_0_0_s1: oldRec }, exerciseHistory: {}, exerciseUnits: {} });

    // Device A (previous plan) saves normally while the root is still its plan's.
    assert.equal(await A.saveRoot(OLD, 'log_1_0_0_s2', oldRec), 'WRITTEN');

    // The Coach activates the new plan. INTERVAL: clients/{uid}.activePlanId is NEW but the root has not been rotated yet.
    await adb.doc('clients/' + UID).update({ activePlanId: NEW });
    await adb.doc('logs/' + UID + '/mesos/' + NEW).set({ planId: NEW, currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} });
    const newRec = { done: true, prescriptionExerciseId: 'new-pid-1', reps: 8 };
    const intervalA = {}, intervalB = {};
    assert.equal(await A.saveRoot(OLD, 'log_1_0_0_s5', oldRec, intervalA), 'FENCED', 'A: not the credited active plan');
    assert.equal(await B.saveRoot(NEW, 'log_1_0_0_s1', newRec, intervalB), 'FENCED', 'B: the root is still bound to the previous plan');
    assert.deepEqual([intervalA, intervalB], [{ deferred: true, fenced: true }, { deferred: true, fenced: true }]);
    await A.saveMeso(OLD, 'log_1_0_0_s5', oldRec);
    await B.saveMeso(NEW, 'log_1_0_0_s1', newRec);
    const mid = (await adb.doc('logs/' + UID).get()).data();
    assert.equal(mid.planId, OLD, 'root never relabelled during the interval');
    assert.deepEqual(Object.keys(mid.entries).sort(), ['log_1_0_0_s1', 'log_1_0_0_s2'], 'root untouched during the interval');
    // Rotation of the root to the new plan (the previous one stays archived in its mesocycle).
    await adb.doc('logs/' + UID).set({ planId: NEW, currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} });

    // Device B trains the new plan.
    assert.equal(await B.saveRoot(NEW, 'log_1_0_0_s1', newRec), 'WRITTEN');
    await B.saveMeso(NEW, 'log_1_0_0_s1', newRec);

    // Device A saves its pending record of the previous plan: fenced on the root, preserved in the previous plan's mesocycle.
    const pending = { done: true, prescriptionExerciseId: 'old-pid-1', reps: 11 };
    const outcome = {};
    assert.equal(await A.saveRoot(OLD, 'log_1_0_0_s1', pending, outcome), 'FENCED');
    assert.deepEqual(outcome, { deferred: true, fenced: true });
    await A.saveMeso(OLD, 'log_1_0_0_s3', pending);

    // Real concurrency: A (stale) and B (current) race on the same positional key many times.
    for (let i = 0; i < 8; i++) {
      const r = await Promise.all([A.saveRoot(OLD, 'log_1_0_0_s1', { ...pending, reps: 20 + i }), B.saveRoot(NEW, 'log_1_0_1_s' + i, { ...newRec, reps: 30 + i })]);
      assert.deepEqual(r, ['FENCED', 'WRITTEN']);
    }

    // Offline: A queues a save while disconnected; the meso write is held by the SDK, the root write cannot be replayed blindly.
    await disableNetwork(A.db);
    const offlineMeso = A.saveMeso(OLD, 'log_1_0_0_s4', pending);
    const offlineOutcome = {};
    const offlineRoot = await Promise.race([A.saveRoot(OLD, 'log_1_0_0_s1', { ...pending, reps: 99 }, offlineOutcome),
      new Promise(r => setTimeout(() => r('STILL_WAITING'), 15000))]);
    // Every outcome is safe: deferred (no server), fenced (server seen, root owned by the new plan), or still waiting; never WRITTEN.
    assert.ok(['DEFERRED', 'FENCED', 'STILL_WAITING'].includes(offlineRoot), String(offlineRoot));
    await enableNetwork(A.db);
    await offlineMeso;
    await waitForPendingWrites(A.db);
    await new Promise(r => setTimeout(r, 500));

    const root = (await adb.doc('logs/' + UID).get()).data();
    assert.equal(root.planId, NEW, 'root still bound to the new plan');
    assert.deepEqual(root.entries.log_1_0_0_s1, newRec, 'the new plan\'s record was never overwritten');
    for (const [k, v] of Object.entries(root.entries)) assert.equal(v.prescriptionExerciseId, 'new-pid-1', 'no previous-plan record in the new root: ' + k);
    const oldMeso = (await adb.doc('logs/' + UID + '/mesos/' + OLD).get()).data();
    assert.equal(oldMeso.planId, OLD);
    assert.deepEqual(oldMeso.entries.log_1_0_0_s5, oldRec, 'interval record preserved in its own mesocycle');
    assert.deepEqual(oldMeso.entries.log_1_0_0_s3, pending, 'pending record preserved in its own mesocycle');
    assert.deepEqual(oldMeso.entries.log_1_0_0_s4, pending, 'offline record replayed into its own mesocycle');
    const newMeso = (await adb.doc('logs/' + UID + '/mesos/' + NEW).get()).data();
    assert.equal(newMeso.planId, NEW);
    assert.deepEqual(Object.keys(newMeso.entries), ['log_1_0_0_s1']);
  } finally {
    await Promise.allSettled([terminate(A.db), terminate(B.db)]);
    await Promise.allSettled([deleteApp(A.app), deleteApp(B.app), deleteAdmin(admin)]);
  }
});
