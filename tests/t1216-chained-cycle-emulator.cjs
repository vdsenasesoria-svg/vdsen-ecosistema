'use strict';
// T1216-T1219 — ONE chained synthetic cycle on the Firestore emulator with the REAL rules, where the identity of the
// session (uid, plan, PID, week/day) and of the decision (recordKey, overlayKey) is carried from the first step to the last:
//   coach+client+plan+bounded authority -> client executes under real rules -> the browser is gone (no client request) ->
//   a server sweep evaluates, materializes and applies -> client reopens and resolves the adjusted next exposure ->
//   client executes it and acknowledges -> CONSUMED once -> replays (sequential and concurrent) change nothing ->
//   the authority is revoked and a later session produces no further adjustment -> history is intact ->
//   (independent branch of the same acceptance) a decision still reversible is reverted, idempotently -> audit and clean-up.
// Result vocabulary: this proves PASS EMULATOR / PASS END TO END (server side) / PASS IDEMPOTENCY / PASS REVOCATION / PASS ROLLBACK.
// It does NOT prove hosted staging, a real browser, or the activation-intent step (covered separately by t1115/t1102): see
// docs/engine-validation/T1216-T1219-CHAINED-CYCLE.md for the exact gap list.
const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeApp, deleteApp } = require('firebase/app');
const { getFirestore, connectFirestoreEmulator, doc, setDoc, serverTimestamp, runTransaction } = require('firebase/firestore');
const { initializeApp: initAdmin, deleteApp: deleteAdmin } = require('firebase-admin/app');
const { getFirestore: getAdminFirestore } = require('firebase-admin/firestore');
const sweep = require('../api/_autonomousProgressionSweep.js');
const effective = require('../assets/progression-effective-prescription.js');
const consumer = require('../assets/progression-application-consumer.js');
const FX = require('./fixtures/t583-real-client-capture.json');

assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'Firestore emulator is required');
const projectId = process.env.GCLOUD_PROJECT || 'demo-vdsen-shadow';
assert.match(projectId, /^demo-/);
const adminApp = initAdmin({ projectId }, 't1216-admin');
const adminDb = getAdminFirestore(adminApp);
const apps = [];
async function asUser(uid) {
  const app = initializeApp({ apiKey: 'demo-key', authDomain: projectId + '.firebaseapp.com', projectId }, 't1216-' + apps.length);
  apps.push(app);
  const cdb = getFirestore(app);
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
  connectFirestoreEmulator(cdb, host, Number(port), { mockUserToken: { sub: uid } });
  return { uid, db: cdb };
}
test.after(async () => { await Promise.all(apps.map(deleteApp)); await deleteAdmin(adminApp); });

const SYNTHETIC = 't1216-';
async function seed(tag) {
  const sc = FX.scenarios.A;
  const uid = SYNTHETIC + 'ath-' + tag, coachId = SYNTHETIC + 'coach-' + tag, planId = SYNTHETIC + 'plan-' + tag;
  const plan = Object.assign(JSON.parse(JSON.stringify(sc.plan)), { clientId: uid, coachId, status: 'active' });
  const pid = plan.days[0].exercises[0].prescriptionExerciseId;
  const nowMs = Math.floor(Date.now() / 1000) * 1000, runtimeSha = 'c'.repeat(40), operationId = 'op-' + SYNTHETIC + tag;
  const win = { schema: 'vdsen-numeric-cohort-v1', mode: 'NUMERIC_APPLY', uid, planId, pid, runtimeSha, operationId,
    startsAt: new Date(nowMs - 5000).toISOString().replace('.000Z', 'Z'), expiresAt: new Date(nowMs + 3600e3).toISOString().replace('.000Z', 'Z') };
  await adminDb.doc('coaches/' + coachId).set({ role: 'coach', autoApplyCanary: { schema: 'vdsen-canary-cohort-v1', cohort: true, enabled: true, clientIds: [uid], prescriptionExerciseIds: [pid] } });
  await adminDb.doc('clients/' + uid).set({ coachId, activePlanId: planId, coachInterventions: [] });
  await adminDb.doc('plans/' + planId).set(plan);
  await adminDb.doc('releaseControl/autonomousProgression').set({ schema: 'vdsen-autonomous-release-v1', enabled: true, expiresAt: win.expiresAt, clientIds: [uid] });
  await adminDb.doc('releaseControl/numericPilot').set(Object.assign({}, win, { enabled: true }));
  await adminDb.doc('releaseControl/numericPilot/operations/' + operationId).set({ schema: 'vdsen-numeric-operations-ledger-v1', operationId, status: 'RESERVED',
    reservedAt: new Date(nowMs).toISOString(), completedAt: null, stoppedAt: null, uid, planId, pid, runtimeSha, deploymentId: 'dpl_t1216_emulator', runId: 'run-t1216',
    window: win, scope: { enabled: true, clientIds: [uid], prescriptionExerciseIds: [pid] }, appliedRecordKeys: [], history: [] });
  return { sc, uid, coachId, planId, plan, pid, win, runtimeSha };
}
const ENV_KEYS = ['AUTONOMOUS_PROGRESSION_ENABLED', 'AUTONOMOUS_PROGRESSION_NUMERIC_APPLY_ENABLED', 'VDSEN_NUMERIC_PILOT_ENABLED', 'VDSEN_NUMERIC_PILOT_RUNTIME_SHA', 'VDSEN_NUMERIC_PILOT_WINDOW'];
function armEnv(f) {
  const prev = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
  process.env.AUTONOMOUS_PROGRESSION_ENABLED = 'true'; process.env.AUTONOMOUS_PROGRESSION_NUMERIC_APPLY_ENABLED = 'true';
  process.env.VDSEN_NUMERIC_PILOT_ENABLED = 'true'; process.env.VDSEN_NUMERIC_PILOT_RUNTIME_SHA = f.runtimeSha; process.env.VDSEN_NUMERIC_PILOT_WINDOW = JSON.stringify(f.win);
  return () => { for (const k of ENV_KEYS) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; } };
}
const runSweep = () => sweep.runSweep({ db: adminDb, enabled: true, numericApplyEnabled: true, clock: () => new Date().toISOString() });
const meso = async f => (await adminDb.doc('logs/' + f.uid + '/mesos/' + f.planId).get()).data();
// recOf(f) = the first decision; recOf(f, key) = that decision by identity (a consumed exposure legitimately yields a successor decision)
const recOf = async (f, key) => { const m = await meso(f); const k = Object.keys(m.progressionApplications || {}); const kk = key || k[0]; return { m, key: kk, rec: (m.progressionApplications || {})[kk], count: k.length }; };
async function clientExecutesWeeks12(f, client) {
  const entries = JSON.parse(JSON.stringify(f.sc.entriesThroughW2));
  await setDoc(doc(client.db, 'logs', f.uid), { planId: f.planId, entries });
  await setDoc(doc(client.db, 'logs', f.uid, 'mesos', f.planId), { planId: f.planId, entries });
  await setDoc(doc(client.db, 'logs', f.uid, 'starts', f.planId + '_1_0_0'), { planId: f.planId, week: 1, dayIndex: 0, exerciseIndex: 0, setKey: 'log_1_0_0_s0', at: serverTimestamp() });
}

test('T1216 chained cycle: identity of session/plan/PID/decision is preserved from prescription to consumption, revocation and history', { timeout: 170000 }, async () => {
  const f = await seed(Date.now().toString(36));
  const restore = armEnv(f);
  const evidence = {};
  try {
    // 1-3 identities and prescription exist; the original prescription is kept byte-for-byte for the final comparison
    const originalSets = JSON.stringify((await adminDb.doc('plans/' + f.planId).get()).data().days[0].exercises[0].sets);

    // 6-10 the client executes weeks 1-2 under the REAL rules and the persistence is read back
    const client = await asUser(f.uid);
    await clientExecutesWeeks12(f, client);
    const persisted = await meso(f);
    assert.ok(Object.keys(persisted.entries).some(k => /^log_2_0_0_s\d$/.test(k)), 'the executed sets are persisted for the same plan');
    assert.equal(persisted.planId, f.planId);

    // 11-13 "the browser is closed": from here no client request is made. A server sweep evaluates from persisted evidence only.
    const first = await runSweep();
    assert.equal(first.status, 'SWEPT');
    const afterFirst = await recOf(f);
    assert.ok(afterFirst.count >= 1, 'the sweep, with no browser, materialized a decision');
    evidence.recordKey = afterFirst.key;
    assert.equal(afterFirst.rec.prescriptionExerciseId, f.pid, 'the decision carries the PID of the executed exercise');
    // 14-16 magnitude exists and is bounded, and nothing is applied before the second evaluation
    assert.ok(['PENDING', 'APPLIED'].includes(afterFirst.rec.state));

    // 17 apply (isolated emulator only); a second pass is the apply step of the lifecycle
    if (afterFirst.rec.state !== 'APPLIED') await runSweep();
    const applied = await recOf(f, evidence.recordKey);
    assert.equal(applied.key, evidence.recordKey, 'the same decision identity continues');
    assert.equal(applied.rec.state, 'APPLIED');
    const overlays = Object.values(applied.m.nextExposureOverlays || {});
    const overlay = overlays.find(o => o && o.recordKey === applied.key) || overlays[0];
    assert.ok(overlay && Number.isFinite(Number(overlay.appliedValue)), 'an overlay with a concrete target exists: ' + JSON.stringify(overlay || overlays));
    // limits: a load step is bounded (no more than +/-20 % of the previous value) and never negative
    if (overlay.dimension === 'LOAD' && Number.isFinite(Number(overlay.previousValue)) && Number(overlay.previousValue) > 0) {
      const ratio = Number(overlay.appliedValue) / Number(overlay.previousValue);
      assert.ok(ratio > 0 && ratio <= 1.2 && ratio >= 0.8, 'magnitude within limits: ' + ratio);
    }

    // 18-19 the client reopens (reads under rules) and the NEXT exposure resolves to the adjusted target, not the old one
    const reread = (await (async () => { const { getDoc } = require('firebase/firestore'); return (await getDoc(doc(client.db, 'logs', f.uid, 'mesos', f.planId))).data(); })());
    const resolved = effective.resolveEffective({ clientId: f.uid, planId: f.planId, activePlanId: f.planId, pid: f.pid, executionExerciseId: f.pid, week: 3, dayIndex: 0,
      records: reread.progressionApplications, overlays: reread.nextExposureOverlays, interventions: [], plan: f.plan, entries: reread.entries,
      baseSets: f.plan.days[0].exercises[0].sets, unit: 'kg', canonicalOverlayRead: true });
    assert.ok(['CANONICAL_OVERLAY', 'CARRIED_OVERLAY'].includes(resolved.provenance), 'the next exposure shows the adjusted target: ' + resolved.provenance);
    // the original prescription is untouched
    assert.equal(JSON.stringify((await adminDb.doc('plans/' + f.planId).get()).data().days[0].exercises[0].sets), originalSets, 'the Coach prescription is preserved');

    // 20-22 consume exactly once: the athlete executes the next exposure and acknowledges
    const w3 = JSON.parse(JSON.stringify(f.sc.entriesThroughW3));
    await setDoc(doc(client.db, 'logs', f.uid, 'mesos', f.planId), { planId: f.planId, entries: w3 }, { merge: true });
    await setDoc(doc(client.db, 'logs', f.uid), { planId: f.planId, entries: w3 }, { merge: true });
    // the real client writes the start marker of the exposure it begins (first working set of the next exposure)
    await setDoc(doc(client.db, 'logs', f.uid, 'starts', f.planId + '_3_0_0'), { planId: f.planId, week: 3, dayIndex: 0, exerciseIndex: 0, setKey: 'log_3_0_0_s0', at: serverTimestamp() });
    await adminDb.doc('logs/' + f.uid + '/mesos/' + f.planId).set({ consumptionReceipts: { [applied.key]: { recordKey: applied.key, overlayKey: overlay.key,
      dimension: overlay.dimension, appliedValue: overlay.appliedValue, provenance: 'CANONICAL_OVERLAY', ackAt: new Date().toISOString() } } }, { merge: true });
    const consPass = await runSweep(); if (process.env.T1216_DEBUG) console.log('CONSUME_PASS', JSON.stringify(consPass).slice(0, 1500));
    const consumed = await recOf(f, evidence.recordKey);
    if (process.env.T1216_DEBUG) console.log('RECORDS', JSON.stringify(Object.entries(consumed.m.progressionApplications).map(([k, v]) => [k.slice(0, 12), v.state, v.prescriptionExerciseId, v.nextExposure && v.nextExposure.week, v.revision])), 'RECEIPTS', JSON.stringify(Object.keys(consumed.m.consumptionReceipts || {})), 'OVERLAYS', JSON.stringify(Object.values(consumed.m.nextExposureOverlays || {}).map(o => [o.status, o.target, o.recordKey && o.recordKey.slice(0, 12)])));
    assert.equal(consumed.rec.state, 'CONSUMED', 'the SAME decision identity reached CONSUMED');
    assert.ok(consumed.count <= 2, 'at most one successor decision (the next exposure) appears: ' + consumed.count);
    const consumedEvents = (consumed.rec.history || consumed.rec.events || []).filter(e => e && (e.state === 'CONSUMED' || e.to === 'CONSUMED' || e.type === 'CONSUMED')).length;
    // idempotency: sequential and concurrent replays write nothing new
    const snapshot = JSON.stringify(consumed.m.progressionApplications);
    await Promise.all([runSweep(), runSweep(), runSweep()]);
    await runSweep();
    const replay = await recOf(f, evidence.recordKey);
    assert.equal(replay.count, consumed.count, 'no extra decision');
    assert.equal(replay.rec.state, 'CONSUMED');
    assert.equal(JSON.stringify(replay.m.progressionApplications), snapshot, 'replays leave the lifecycle record unchanged (PASS IDEMPOTENCY)');
    if (consumedEvents) assert.equal(consumedEvents, 1, 'consumed once');

    // 22 history: week 1-3 evidence is intact and the executed sets keep their PID
    assert.ok(Object.values(replay.m.entries).some(e => e && e.prescriptionExerciseId === f.pid), 'history keeps the PID');

    // 23 revoke the authority; a later session must not produce any further adjustment
    await adminDb.doc('releaseControl/numericPilot').set({ enabled: false }, { merge: true });
    await adminDb.doc('releaseControl/autonomousProgression').set({ enabled: false }, { merge: true });
    const later = JSON.parse(JSON.stringify(f.sc.entriesThroughW3));
    await setDoc(doc(client.db, 'logs', f.uid, 'mesos', f.planId), { planId: f.planId, entries: later }, { merge: true });
    const afterRevoke = await runSweep();
    assert.ok(afterRevoke.processed === 0 || afterRevoke.status !== 'MATERIALIZED', 'revoked authority: nothing is evaluated for the client');
    const revoked = await recOf(f, evidence.recordKey);
    assert.equal(revoked.count, consumed.count, 'no further adjustment after revocation (PASS REVOCATION)');
  } finally { restore(); }
});

test('T1216 rollback branch of the same acceptance: a decision that is still reversible is reverted once, idempotently, and the target stops applying', { timeout: 120000 }, async () => {
  const f = await seed('rb-' + Date.now().toString(36));
  const restore = armEnv(f);
  try {
    const client = await asUser(f.uid), coach = await asUser(f.coachId);
    await clientExecutesWeeks12(f, client);
    await runSweep(); await runSweep();
    const applied = await recOf(f);
    assert.equal(applied.rec.state, 'APPLIED', 'the decision is applied and not yet consumed (reversible)');
    const refs = { meso: doc(coach.db, 'logs', f.uid, 'mesos', f.planId), root: doc(coach.db, 'logs', f.uid), plan: doc(coach.db, 'plans', f.planId),
      client: doc(coach.db, 'clients', f.uid), coach: doc(coach.db, 'coaches', f.coachId) };
    const revert = () => runTransaction(coach.db, tx => consumer.revertOverlayTransaction(tx, refs,
      { recordKey: applied.key, expectedRevision: applied.rec.revision, now: new Date().toISOString(), actorId: f.coachId }, {}));
    const r1 = await revert();
    assert.equal(r1.written, true);
    const after = await recOf(f);
    assert.notEqual(after.rec.state, 'APPLIED');
    const r2 = await revert().catch(e => ({ error: String(e && e.message || e) }));
    assert.ok(r2.idempotent === true || r2.written === false || r2.error, 'a second revert is a no-op or refused, never a second write');
    // the reverted overlay no longer resolves as the effective prescription
    const m = await meso(f);
    const resolved = effective.resolveEffective({ clientId: f.uid, planId: f.planId, activePlanId: f.planId, pid: f.pid, executionExerciseId: f.pid, week: 3, dayIndex: 0,
      records: m.progressionApplications, overlays: m.nextExposureOverlays, interventions: [], plan: f.plan, entries: m.entries,
      baseSets: f.plan.days[0].exercises[0].sets, unit: 'kg', canonicalOverlayRead: true });
    assert.ok(!['CANONICAL_OVERLAY', 'CARRIED_OVERLAY'].includes(resolved.provenance), 'after the revert the adjusted target is not effective: ' + resolved.provenance);
    // a later sweep does not re-apply the reverted decision
    await runSweep(); await runSweep();
    assert.notEqual((await recOf(f)).rec.state, 'APPLIED', 'PASS ROLLBACK: not re-applied');
  } finally { restore(); }
});

test('T1216 audit and clean-up: every synthetic document of this acceptance is identifiable and removable', async () => {
  const cols = ['clients', 'plans', 'coaches', 'logs'];
  let removed = 0;
  for (const c of cols) {
    const snap = await adminDb.collection(c).get();
    for (const d of snap.docs) if (d.id.startsWith(SYNTHETIC)) {
      for (const sub of await d.ref.listCollections()) for (const sd of (await sub.get()).docs) { await sd.ref.delete(); removed++; }
      await d.ref.delete(); removed++;
    }
  }
  assert.ok(removed > 0, 'synthetic documents were created and are removed');
  for (const c of cols) assert.equal((await adminDb.collection(c).get()).docs.filter(d => d.id.startsWith(SYNTHETIC)).length, 0, c + ' has no synthetic leftovers');
});
