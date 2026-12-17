// T926: a recommendation stands on the commit instant the DATABASE assigns, not on a clock read before the commit.
// Real Firestore transactions and server timestamps. The application clock is deliberately behind the database clock to
// reproduce a write that was admitted "in time" and committed after its authority ended. Synthetic data only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { initializeApp: initAdmin, deleteApp: deleteAdmin } = require('firebase-admin/app');
const { getFirestore: getAdminFirestore } = require('firebase-admin/firestore');
const shadow = require('../assets/progression-auto-apply-shadow.js');
const { createHistoricalFixture } = require('./helpers/t699-synthetic-executor');

assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'Firestore emulator is required');
const projectId = process.env.GCLOUD_PROJECT || 'demo-vdsen-shadow';
assert.match(projectId, /^demo-/);
const adminApp = initAdmin({ projectId }, 't926-admin');
const db = getAdminFirestore(adminApp);
const PID = 'pid-1';
// Later suites share this emulator: the release fence opened here must not outlive the suite.
test.after(async () => { await db.doc('releaseControl/autonomousProgression').delete(); await deleteAdmin(adminApp); });

const newId = p => p + randomUUID().replace(/-/g, '').slice(0, 28);
function evidence(now) {
  const logs = {}, t0 = now - 7200e3;
  [[1, 0], [1, 2]].forEach(([w, d]) => [0, 1, 2].forEach(s => { logs['log_' + w + '_' + d + '_0_s' + s] = { done: true, carga: '100', reps: '10', unit: 'KG', rir: 1, rir_real: 3, prescriptionExerciseId: PID, ts: t0 + d * 1000 + s }; }));
  logs.progrec_1_2 = { calculatedAt: new Date(t0 + 60000).toISOString(), recommendations: [{ prescriptionExerciseId: PID, exerciseId: 'ex-1', exerciseName: 'Press', action: 'increase_reps', newReps: 11 }] };
  return logs;
}
// `endsAt` is the real end of the release fence; `clockMs` is what the application believes the time is.
async function world(now, endsAt) {
  const coachId = newId('coach'), uid = newId('A'), planId = 'plan-' + uid, logs = evidence(now);
  const before = new Date(now - 86400e3).toISOString();
  await db.doc('clients/' + uid).set({ coachId, activePlanId: planId, coachInterventions: [] });
  await db.doc('plans/' + planId).set({ clientId: uid, coachId, status: 'active', weeks: 3, createdAt: before, updatedAt: before,
    days: [0, 2].map(dayIndex => ({ dayIndex, exercises: [{ prescriptionExerciseId: PID, exerciseId: 'ex-1', exerciseName: 'Press', repsRange: { min: 8, max: 12 }, sets: [0, 1, 2].map(setIndex => ({ setIndex, repsTarget: 10, rirTarget: 1, restSeconds: 90 })) }] })) });
  await db.doc('logs/' + uid).set({ planId, entries: logs });
  await db.doc('logs/' + uid + '/mesos/' + planId).set({ planId, entries: logs });
  const c = { uid, planId, coachId, ...await createHistoricalFixture(db, uid, planId, PID) };
  delete c.db.serverTimestamp;   // the helper's simulated stamp: here the database's own commit instant is what is under test
  await db.doc('coaches/' + coachId).set({ role: 'coach', autoApplyCanary: { enabled: true, clientIds: [uid], prescriptionExerciseIds: [PID] } });
  await db.doc('releaseControl/autonomousProgression').set({ schema: 'vdsen-autonomous-release-v1', enabled: true, clientIds: [uid], expiresAt: new Date(endsAt).toISOString() });
  return c;
}
const run = (c, clockMs, numericApplyEnabled) => c.executor.processProgression({ db: c.db, clientId: c.uid, planId: c.planId, enabled: true,
  numericApplyEnabled: numericApplyEnabled === true, clock: () => new Date(clockMs).toISOString() });
const meso = async c => (await db.doc('logs/' + c.uid + '/mesos/' + c.planId).get()).data();
const only = async c => Object.values((await meso(c)).progressionApplications || {});

test('T926.1 a commit inside the window carries the database instant and is confirmed', async () => {
  const now = Date.now(), c = await world(now, now + 3600e3);
  const out = await run(c, now);
  assert.equal(out.status, 'MATERIALIZED', JSON.stringify(out));
  const [record] = await only(c);
  assert.equal(typeof record.confirmation.committedAt.toMillis, 'function', 'assigned by the database');
  assert.equal(record.confirmation.windowEndsAt, new Date(now + 3600e3).toISOString());
  assert.equal(shadow.decisionStanding(record), 'CONFIRMED');
});

test('T926.2 admitted by the application clock but committed after the end: written, never pending, never applicable', async () => {
  const now = Date.now(), end = now - 3600e3, c = await world(now, end);
  const out = await run(c, end - 60000);
  assert.equal(out.status, 'MATERIALIZED', JSON.stringify(out));
  const [record] = await only(c);
  assert.equal(shadow.decisionStanding(record), 'LATE');
  assert.equal(shadow.summarize((await meso(c)).progressionApplications, c.planId).counts.PENDING, 0);
  const applied = await run(c, end - 30000, true);
  assert.deepEqual(applied.applied.filter(x => x.written), [], JSON.stringify(applied));
  assert.equal(Object.keys((await meso(c)).nextExposureOverlays || {}).length, 0, 'no overlay');
  // The next evaluation retires it and keeps the evidence; a repeat changes nothing.
  const [retired] = await only(c);
  assert.equal(retired.state, 'STALE');
  assert.equal(retired.reasonCode, 'LATE_CONFIRMATION');
  assert.equal(retired.confirmation.committedAt.toMillis(), record.confirmation.committedAt.toMillis(), 'the commit instant survives later writes');
  const settled = JSON.stringify(await meso(c));
  await run(c, end - 20000, true);
  assert.equal(JSON.stringify(await meso(c)), settled);
});

test('T926.3 a lost answer and a new process reach the same judgement', async () => {
  const now = Date.now(), c = await world(now, now + 3600e3);
  await run(c, now);
  const first = (await only(c))[0];
  const again = initAdmin({ projectId }, 't926-restart-' + randomUUID());
  try {
    const stored = (await getAdminFirestore(again).doc('logs/' + c.uid + '/mesos/' + c.planId).get()).data();
    const record = Object.values(stored.progressionApplications)[0];
    assert.equal(shadow.decisionStanding(record), 'CONFIRMED');
    assert.equal(record.confirmation.committedAt.toMillis(), first.confirmation.committedAt.toMillis());
  } finally { await deleteAdmin(again); }
  const retry = await run(c, now + 1000);
  assert.equal(retry.status, 'NO_CHANGE');
  assert.equal((await only(c)).length, 1);
});
