'use strict';
// T1451: the INDIVIDUAL LANE end to end against the Firestore EMULATOR, through the real trusted executor (the one that runs in Cloud Run):
//   issue (protected-lane code) -> materialize -> apply -> overlay 30 -> 32 kg PER HAND, one application only;
//   isolation: a cohort-03-like cohort with four other members, all untouched; STOP stays engaged; global Numeric Apply never needed;
//   revocation through the executor (Coach only) closes the lane; every binding that changes closes it.
// Part of the canonical emulator runner (scripts/test-auto-apply-emulator.cjs). Needs FIRESTORE_EMULATOR_HOST=127.0.0.1:<port> and GCLOUD_PROJECT=demo-*. Synthetic identities only.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const host = process.env.FIRESTORE_EMULATOR_HOST, project = process.env.GCLOUD_PROJECT;
assert.match(host || '', /^127\.0\.0\.1:[1-9]\d{0,4}$/, 'a local Firestore emulator is required');
assert.match(project || '', /^demo-[a-z0-9-]+$/, 'a demo-* project is required');
const opts = {};

const SHA = 'c'.repeat(40), DPL = 'dpl_T1451Lane';
const RUNTIME = { sha: SHA, deploymentId: DPL };
const FX = require('./fixtures/t583-real-client-capture.json');

function setup() {
  const { initializeApp } = require('firebase-admin/app'), { getFirestore } = require('firebase-admin/firestore');
  const app = initializeApp({ projectId: project }, 't1451-' + crypto.randomBytes(4).toString('hex'));
  return { app, db: getFirestore(app) };
}

const ecx = require('../assets/equipment-context.js'), eqr = require('../assets/progression-equipment-resolver.js');
const C = require('../api/_numericPilotContract.js');
const Lane = require('../api/_individualLane.js'), Permit = require('../api/_individualPermit.js');
const { createIsolatedOperationalExecutor } = require('../scripts/pilot/isolated-operational-executor.cjs');
const ops = require('../scripts/pilot/individual-permit-ops.cjs');

// The emulator stamps commits with the machine's real clock, and a decision must be confirmed INSIDE its window: the test clock starts at the real now.
const NOW0 = Math.floor(Date.now() / 1000) * 1000;
const REFUSED = new Set(['OUT_OF_NUMERIC_PILOT', 'OUT_OF_ALLOWLIST', 'OUT_OF_CANARY']);   // every way the engine says "no authority for this athlete"
let tickMs = NOW0;
const clock = () => tickMs;
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, '.000Z');

async function seed(db, { owner, others, loads = true, contract = null, load = 30, firstDay = 0 }) {
  const tag = crypto.randomBytes(3).toString('hex');
  const ids = { coach: owner, athlete: owner, planId: 'plan-' + tag };   // the owner is both Coach and athlete, exactly as in the real account
  const sc = FX.scenarios.A, plan = JSON.parse(JSON.stringify(sc.plan));
  Object.assign(plan, { clientId: owner, coachId: owner, status: 'active', schema: 'vdsen-plan-v2' });
  plan.days[0].exercises[0].exerciseId = 'sf-sd-dumbbells';
  if (firstDay) {   // T1490: some stored plans number their days from 1; the log still addresses them by position. Real ones have four to six days.
    for (const tail of ['b', 'c']) plan.days.push({ ...JSON.parse(JSON.stringify(plan.days[0])), exercises: plan.days[0].exercises.map((e) => ({ ...e, prescriptionExerciseId: e.prescriptionExerciseId + '-' + tail })) });
    plan.days.forEach((d, i) => { d.dayIndex = firstDay + i; });
  }
  const pid = plan.days[0].exercises[0].prescriptionExerciseId;
  const meta = ecx.stampProvenance(eqr.normalizeLoadIncrementInput({ kind: 'AVAILABLE_LOADS', unit: 'KG', loads: Array.from({ length: 20 }, (_, i) => 2 * (i + 1)).join(' ') }), { scope: 'SHARED', now: iso(NOW0) });
  await db.doc('coaches/' + owner).set({ role: 'coach', displayName: 'Synthetic Owner', equipmentIncrements: { shared: loads ? { 'functional-dumbbells': meta } : {}, gyms: {} }, ...(contract ? { loadContracts: contract } : {}) });
  await db.doc('plans/' + ids.planId).set(plan);
  await db.doc('clients/' + owner).set({ coachId: owner, role: 'client', status: 'active', activePlanId: ids.planId, displayName: 'Synthetic Owner' });
  const e = Object.fromEntries(Object.entries(JSON.parse(JSON.stringify(sc.entriesThroughW2))).filter(([k]) => /^(log|done|ci_sem)_1(_|$)/.test(k)));
  Object.keys(e).filter((k) => /^log_1_0_0_s\d$/.test(k)).forEach((k) => { e[k].carga = String(load); e[k].reps = '10'; e[k].unit = 'KG'; });
  e.done_1_0 = { ts: NOW0 - 1000 }; e.postsession_1_0 = Object.assign({}, sc.entriesThroughW2.postsession_2_0, { ts: NOW0 - 2000 });
  const pr = JSON.parse(JSON.stringify(sc.entriesThroughW2.progrec_2_0));
  pr.recommendations = pr.recommendations.filter((r) => r.prescriptionExerciseId === pid).map((r) => Object.assign(r, { action: 'increase_load', newLoad: Math.round(load * 105) / 100 }));
  e.progrec_1_0 = pr;
  Object.keys(e).filter((k) => /^log_/.test(k)).forEach((k, i) => { e[k].ts = NOW0 - 20000 + i * 50; });
  const log = { planId: ids.planId, currentWeek: 1, entries: e, exerciseHistory: {}, exerciseUnits: {} };
  await db.doc('logs/' + owner).set(log); await db.doc('logs/' + owner + '/mesos/' + ids.planId).set(log);
  await db.doc('logs/' + owner + '/starts/' + ids.planId + '_1_0_0').set({ planId: ids.planId, week: 1, dayIndex: 0, exerciseIndex: 0, setKey: 'log_1_0_0_s0', at: new Date(NOW0 - 30000) });
  // control plane exactly as production: STOP ENGAGED, runtime approved, epoch 24
  await db.doc('releaseControl/autoCohortRenewalControl').set({ schema: 'vdsen-auto-cohort-renewal-control-v1', enabled: false, stopped: true, stopEpoch: 24, updatedAt: iso(NOW0) });
  await db.doc('releaseControl/numericOperationalRuntime').set({ schema: 'vdsen-operational-runtime-v1', readerVersion: 1, enabled: true, runtimeSha: SHA, deploymentId: DPL });
  // a cohort-03-like cohort: the owner listed (closed) + four other members, none with an open window
  const cohort = { enabled: false, fenceGeneration: 69, windows: { [owner]: { enabled: false, expiresAt: iso(NOW0 - 86400000) } } };
  for (const o of others) cohort.windows[o] = { enabled: false, expiresAt: iso(NOW0 - 86400000) };
  await db.doc('releaseControl/numericPilot_cohort_cohort-03').set(cohort);
  for (const o of others) {
    const op = 'plan-' + o;
    await db.doc('clients/' + o).set({ coachId: owner, role: 'client', status: 'active', activePlanId: op });
    await db.doc('plans/' + op).set(Object.assign(JSON.parse(JSON.stringify(plan)), { clientId: o, coachId: owner }));
    await db.doc('logs/' + o).set(Object.assign({}, log, { planId: op })); await db.doc('logs/' + o + '/mesos/' + op).set(Object.assign({}, log, { planId: op }));
  }
  return { ...ids, pid, others };
}

const REQUEST = (s, over) => Object.assign({ clientId: s.athlete, pids: [s.pid], adjustmentTypes: ['LOAD'], limits: { maxLoadPct: 10, maxLoadAbs: 4 }, requiredLoadContract: 'PER_HAND', requireRepresentable: true,
  maxApplications: 1, targetExposure: { week: 2, dayIndex: 0 }, startsAt: iso(NOW0 - 60000), expiresAt: iso(NOW0 + 3 * 3600000) }, over || {});
const ENV = (s, over) => Object.assign({ VDSEN_PERMIT_CHANNEL: 'protected-lane', GITHUB_ACTIONS: 'true', PERMIT_REQUEST_JSON: JSON.stringify(REQUEST(s)), PERMIT_COACH_ID: s.coach, VDSEN_NUMERIC_PILOT_RUNTIME_SHA: SHA, VERCEL_DEPLOYMENT_ID: DPL }, over || {});
const executor = (db, actor) => createIsolatedOperationalExecutor({ db, verifyIdToken: async () => ({ uid: actor }), runtime: RUNTIME, clock, enabled: true });
const run = (db, actor, request) => executor(db, actor)(Object.assign({ idToken: 'synthetic' }, request));

test('T1451.1 the owner lane: issue -> materialize -> apply: 30 -> 32 kg PER HAND, once; STOP stays engaged, the cohort and four members are untouched', opts, async () => {
  const { app, db } = setup(); tickMs = NOW0;
  try {
    const s = await seed(db, { owner: 'owner-' + crypto.randomBytes(3).toString('hex'), others: ['b1', 'c1', 'd1', 'e1'].map((x) => x + crypto.randomBytes(2).toString('hex')) });
    const cohortBefore = (await db.doc('releaseControl/numericPilot_cohort_cohort-03').get()).data();
    const receipt = await ops.issue({ db, env: ENV(s), clock });
    assert.equal(receipt.status, 'ISSUED'); assert.equal(receipt.lane, 'INDIVIDUAL'); assert.equal(receipt.stopEpoch, 24);
    assert.ok(!JSON.stringify(receipt).includes(s.athlete), 'the receipt carries no uid');
    const base = { clientId: s.athlete, planId: s.planId };
    const mat = await run(db, s.athlete, Object.assign({ verb: 'materialize-progression', enforceActiveEligibility: false }, base));
    assert.equal(mat.result.status, 'MATERIALIZED', JSON.stringify(mat.result));
    assert.equal(mat.result.created.length >= 1, true);
    tickMs += 5000;
    const app1 = await run(db, s.athlete, Object.assign({ verb: 'apply-pending' }, base));
    assert.equal(app1.result.filter((r) => r.written === true).length, 1, JSON.stringify(app1.result));
    const meso = (await db.doc('logs/' + s.athlete + '/mesos/' + s.planId).get()).data();
    const ov = Object.values(meso.nextExposureOverlays || {}).find((o) => o.status === 'APPLIED');
    assert.ok(ov, 'overlay written'); assert.equal(ov.previousValue, 30); assert.equal(ov.appliedValue, 32, 'per hand, from the Coach loads');
    const permit = (await db.doc('releaseControl/numericPilot/individualPermits/' + Permit.permitId(s.athlete)).get()).data();
    assert.equal(permit.appliedCount, 1); assert.equal(permit.lastLoadContract.contract, 'PER_HAND');
    // a second application is impossible
    tickMs += 5000;
    const app2 = await run(db, s.athlete, Object.assign({ verb: 'apply-pending' }, base));
    assert.equal(app2.result.filter((r) => r.written === true).length, 0);
    // isolation + control plane
    const control = (await db.doc('releaseControl/autoCohortRenewalControl').get()).data();
    assert.equal(control.stopped, true); assert.equal(control.stopEpoch, 24); assert.equal(control.enabled, false);
    assert.deepEqual((await db.doc('releaseControl/numericPilot_cohort_cohort-03').get()).data(), cohortBefore, 'the cohort document is byte-identical');
    for (const o of s.others) {
      const m = (await db.doc('logs/' + o + '/mesos/plan-' + o).get()).data();
      assert.equal(Object.keys(m.nextExposureOverlays || {}).length, 0, 'no overlay for ' + o); assert.equal(Object.keys(m.progressionApplications || {}).length, 0, 'no record for ' + o);
      const r = await run(db, o, { verb: 'materialize-progression', clientId: o, planId: 'plan-' + o });
      assert.ok(REFUSED.has(r.result.status), 'another athlete is refused as before: ' + r.result.status);
    }
  } finally { await app.delete(); }
});

test('T1451.2 the global switch is not what authorizes it: without the lane the same athlete is refused; with it revoked, nothing more is applied', opts, async () => {
  const { app, db } = setup(); tickMs = NOW0;
  try {
    const s = await seed(db, { owner: 'owner2-' + crypto.randomBytes(3).toString('hex'), others: [] });
    const base = { clientId: s.athlete, planId: s.planId };
    const none = await run(db, s.athlete, Object.assign({ verb: 'materialize-progression' }, base));
    assert.ok(REFUSED.has(none.result.status), 'no permit/lane: refused ' + none.result.status);
    await ops.issue({ db, env: ENV(s), clock });
    // the Coach (the owner) revokes through the executor verb
    const rv = await run(db, s.coach, { verb: 'individual-permit-revoke', clientId: s.athlete });
    assert.equal(rv.result.status, 'REVOKED');
    const lane = (await db.doc('releaseControl/numericPilot/individualLane/' + Permit.permitId(s.athlete)).get()).data();
    assert.equal(lane.enabled, false); assert.equal(lane.revokedBy, s.coach);
    const again = await run(db, s.athlete, Object.assign({ verb: 'materialize-progression' }, base));
    assert.ok(REFUSED.has(again.result.status), 'a revoked lane authorizes nothing ' + again.result.status);
    const meso = (await db.doc('logs/' + s.athlete + '/mesos/' + s.planId).get()).data();
    assert.equal(Object.keys(meso.nextExposureOverlays || {}).length, 0);
  } finally { await app.delete(); }
});

test('T1451.3 supervision verbs: status for the Coach only; the athlete session and another Coach are refused', opts, async () => {
  const { app, db } = setup(); tickMs = NOW0;
  try {
    const s = await seed(db, { owner: 'owner3-' + crypto.randomBytes(3).toString('hex'), others: ['x' + crypto.randomBytes(3).toString('hex')] });
    await ops.issue({ db, env: ENV(s), clock });
    const st = await run(db, s.coach, { verb: 'individual-permit-status', clientId: s.athlete });
    assert.equal(st.result.permit.state, 'ACTIVE'); assert.equal(st.result.engine.stopped, true); assert.equal(st.result.engine.stopEpoch, 24);
    await assert.rejects(() => run(db, 'someone-else', { verb: 'individual-permit-revoke', clientId: s.athlete }), /EXECUTOR_TENANT_ISOLATION_DENIED/);
    await assert.rejects(() => run(db, s.others[0], { verb: 'individual-permit-status', clientId: s.athlete }), /EXECUTOR_TENANT_ISOLATION_DENIED/);
    assert.equal((await db.doc('releaseControl/numericPilot/individualPermits/' + Permit.permitId(s.athlete)).get()).data().revoked, false);
  } finally { await app.delete(); }
});

test('T1451.4 every binding that changes closes the lane: STOP epoch, runtime approval, expiry, a disabled lane state, and a client inside an open cohort window', opts, async () => {
  const { app, db } = setup();
  try {
    const mk = async () => { tickMs = NOW0; const s = await seed(db, { owner: 'owner4-' + crypto.randomBytes(3).toString('hex'), others: [] }); await ops.issue({ db, env: ENV(s), clock }); return s; };
    const status = async (s) => { const st = (await run(db, s.athlete, { verb: 'materialize-progression', clientId: s.athlete, planId: s.planId })).result.status; return REFUSED.has(st) ? 'REFUSED' : st; };
    let s = await mk(); await db.doc('releaseControl/autoCohortRenewalControl').set({ stopEpoch: 25 }, { merge: true }); assert.equal(await status(s), 'REFUSED', 'epoch changed');
    s = await mk(); await db.doc('releaseControl/numericOperationalRuntime').set({ runtimeSha: 'd'.repeat(40) }, { merge: true }); assert.equal(await status(s), 'REFUSED', 'runtime approval changed');
    s = await mk(); tickMs = NOW0 + 4 * 3600000; assert.equal(await status(s), 'REFUSED', 'expired');
    s = await mk(); await db.doc('releaseControl/numericPilot/individualLane/' + Permit.permitId(s.athlete)).set({ enabled: false }, { merge: true }); assert.equal(await status(s), 'REFUSED', 'lane state disabled');
    s = await mk();
    await db.doc('releaseControl/numericPilot_cohort_cohort-04').set({ enabled: true, windows: { [s.athlete]: { enabled: true, expiresAt: iso(NOW0 + 3600000) } } });
    await assert.rejects(() => ops.issue({ db, env: ENV(s), clock }), /COHORT_WINDOW_OPEN|PERMIT_ALREADY_ACTIVE/);
  } finally { await app.delete(); }
});

test('T1451.5 issue-time pre-checks refuse a permit that could never apply, with the reason: no dumbbell loads, no exercise link, wrong contract', opts, async () => {
  const { app, db } = setup(); tickMs = NOW0;
  try {
    let s = await seed(db, { owner: 'owner5a-' + crypto.randomBytes(3).toString('hex'), others: [], loads: false });
    await assert.rejects(() => ops.issue({ db, env: ENV(s), clock }), /PRECHECK_NO_LOAD_INCREMENTS/);
    s = await seed(db, { owner: 'owner5b-' + crypto.randomBytes(3).toString('hex'), others: [] });
    const plan = (await db.doc('plans/' + s.planId).get()).data(); delete plan.days[0].exercises[0].exerciseId; await db.doc('plans/' + s.planId).set(plan);
    await assert.rejects(() => ops.issue({ db, env: ENV(s), clock }), /PRECHECK_EXERCISE_NOT_LINKED/);
    s = await seed(db, { owner: 'owner5c-' + crypto.randomBytes(3).toString('hex'), others: [] });
    await assert.rejects(() => ops.issue({ db, env: ENV(s, { PERMIT_REQUEST_JSON: JSON.stringify(REQUEST(s, { requiredLoadContract: 'TOTAL' })) }), clock }), /PRECHECK_CONTRACT_MISMATCH/);
  } finally { await app.delete(); }
});

test('T1451.6 the protected driver issues the permit through REST exactly as the production workflow will (access token, no key file)', opts, async () => {
  const { app, db } = setup(); tickMs = NOW0;
  try {
    const s = await seed(db, { owner: 'owner6-' + crypto.randomBytes(3).toString('hex'), others: [] });
    const restDb = require('../scripts/pilot/firestore-rest-protected-db.cjs').create(process.env);
    const receipt = await ops.issue({ db: restDb, env: ENV(s), clock });
    assert.equal(receipt.status, 'ISSUED'); assert.equal(receipt.lane, 'INDIVIDUAL');
    const permit = (await db.doc('releaseControl/numericPilot/individualPermits/' + Permit.permitId(s.athlete)).get()).data();
    assert.equal(permit.revoked, false); assert.equal(permit.lane, 'INDIVIDUAL'); assert.equal(permit.maxApplications, 1); assert.deepEqual(permit.adjustmentTypes, ['LOAD']);
    const lane = (await db.doc('releaseControl/numericPilot/individualLane/' + Permit.permitId(s.athlete)).get()).data();
    assert.equal(lane.enabled, true); assert.equal(lane.stopEpoch, 24);
    // and the engine accepts what the REST driver wrote
    const mat = await run(db, s.athlete, { verb: 'materialize-progression', clientId: s.athlete, planId: s.planId });
    assert.equal(mat.result.status, 'MATERIALIZED', JSON.stringify(mat.result));
    // the production form of the driver refuses to run without the protected token / project
    assert.throws(() => require('../scripts/pilot/firestore-rest-protected-db.cjs').create({}), /REST_DB_PROTECTED_LANE_ONLY/);
    assert.throws(() => require('../scripts/pilot/firestore-rest-protected-db.cjs').create({ FIRESTORE_EMULATOR_HOST: 'example.com:8080', GCLOUD_PROJECT: 'demo-x' }), /REST_DB_EMULATOR_REFUSED/);
  } finally { await app.delete(); }
});

// T1451 (owner decision 2026-12-21): dumbbells in the individual lane round UP to the next available step, bounded by the permit's own limits.
test('T1451.7 rounding UP on dumbbells: 20 kg per hand with a 5 % candidate (21) used to stay at 20 (nearest, tie toward current); it now moves to the next step, 22 (+10 %, inside the cap), once', opts, async () => {
  const { app, db } = setup(); tickMs = NOW0;
  try {
    const s = await seed(db, { owner: 'owner7-' + crypto.randomBytes(3).toString('hex'), others: [], load: 20 });
    const receipt = await ops.issue({ db, env: ENV(s), clock });
    assert.equal(receipt.status, 'ISSUED');
    const base = { clientId: s.athlete, planId: s.planId };
    const mat = await run(db, s.athlete, Object.assign({ verb: 'materialize-progression', enforceActiveEligibility: false }, base));
    assert.equal(mat.result.status, 'MATERIALIZED', JSON.stringify(mat.result));
    tickMs += 5000;
    const app1 = await run(db, s.athlete, Object.assign({ verb: 'apply-pending' }, base));
    assert.equal(app1.result.filter((r) => r.written === true).length, 1, JSON.stringify(app1.result));
    const meso = (await db.doc('logs/' + s.athlete + '/mesos/' + s.planId).get()).data();
    const ov = Object.values(meso.nextExposureOverlays || {}).find((o) => o.status === 'APPLIED');
    assert.ok(ov, 'overlay written'); assert.equal(ov.previousValue, 20); assert.equal(ov.appliedValue, 22, 'next available step above, per hand');
    const permit = (await db.doc('releaseControl/numericPilot/individualPermits/' + Permit.permitId(s.athlete)).get()).data();
    assert.equal(permit.appliedCount, 1);
    tickMs += 5000;
    const app2 = await run(db, s.athlete, Object.assign({ verb: 'apply-pending' }, base));
    assert.equal(app2.result.filter((r) => r.written === true).length, 0, 'a second application is impossible');
    const control = (await db.doc('releaseControl/autoCohortRenewalControl').get()).data();
    assert.equal(control.stopped, true); assert.equal(control.stopEpoch, 24);
  } finally { await app.delete(); }
});

test('T1451.8 rounding UP never breaks the cap: 12 kg with a 5 % candidate would need 14 (+16.7 % > 10 %): denied, nothing applied, never replaced by a lower step', opts, async () => {
  const { app, db } = setup(); tickMs = NOW0;
  try {
    const s = await seed(db, { owner: 'owner8-' + crypto.randomBytes(3).toString('hex'), others: [], load: 12 });
    await ops.issue({ db, env: ENV(s), clock });
    const base = { clientId: s.athlete, planId: s.planId };
    const mat = await run(db, s.athlete, Object.assign({ verb: 'materialize-progression', enforceActiveEligibility: false }, base));
    assert.equal(mat.result.status, 'MATERIALIZED', JSON.stringify(mat.result));
    tickMs += 5000;
    const app1 = await run(db, s.athlete, Object.assign({ verb: 'apply-pending' }, base));
    assert.equal(app1.result.filter((r) => r.written === true).length, 0, JSON.stringify(app1.result));
    assert.match(JSON.stringify(app1.result), /LOAD_PCT_LIMIT/);
    const meso = (await db.doc('logs/' + s.athlete + '/mesos/' + s.planId).get()).data();
    assert.equal(Object.keys(meso.nextExposureOverlays || {}).length, 0, 'no overlay');
    const permit = (await db.doc('releaseControl/numericPilot/individualPermits/' + Permit.permitId(s.athlete)).get()).data();
    assert.equal(permit.appliedCount, 0);
  } finally { await app.delete(); }
});

test('T1457.1 a permit left stale by a new release (STOP epoch + runtime moved) is replaced in the next issue, with a trace; a permit that still matches keeps blocking', opts, async () => {
  const { app, db } = setup(); tickMs = NOW0;
  try {
    const s = await seed(db, { owner: 'owner57-' + crypto.randomBytes(3).toString('hex'), others: [] });
    await ops.issue({ db, env: ENV(s), clock });
    const pPath = 'releaseControl/numericPilot/individualPermits/' + Permit.permitId(s.athlete), lPath = 'releaseControl/numericPilot/individualLane/' + Permit.permitId(s.athlete);
    // same epoch + same runtime: still blocks (nothing changes for a live permit)
    await assert.rejects(() => ops.issue({ db, env: ENV(s), clock }), /PERMIT_ALREADY_ACTIVE/);
    // a release moves the runtime and the provision bumps the epoch: the old permit is now unusable
    const SHA2 = 'e'.repeat(40), DPL2 = 'dpl_T1457New';
    await db.doc('releaseControl/autoCohortRenewalControl').set({ stopEpoch: 25 }, { merge: true });
    await db.doc('releaseControl/numericOperationalRuntime').set({ runtimeSha: SHA2, deploymentId: DPL2 }, { merge: true });
    const old = (await db.doc(pPath).get()).data(); assert.equal(old.revoked, false); assert.equal(old.stopEpoch, 24);
    const env2 = ENV(s, { VDSEN_NUMERIC_PILOT_RUNTIME_SHA: SHA2, VERCEL_DEPLOYMENT_ID: DPL2 });
    const receipt = await ops.issue({ db, env: env2, clock });
    assert.equal(receipt.status, 'ISSUED'); assert.equal(receipt.stopEpoch, 25);
    const p = (await db.doc(pPath).get()).data(), l = (await db.doc(lPath).get()).data();
    assert.equal(p.revoked, false); assert.equal(p.stopEpoch, 25); assert.equal(p.runtime.sha, SHA2); assert.equal(p.appliedCount, 0);
    assert.equal(p.supersedes.stopEpoch, 24); assert.equal(p.supersedes.runtimeSha, SHA); assert.equal(p.supersedes.deploymentId, DPL); assert.equal(p.supersedes.appliedCount, 0);
    assert.equal(l.enabled, true); assert.equal(l.stopEpoch, 25); assert.equal(l.runtimeSha, SHA2);
    // the replacement is itself a live permit now: a third issue is refused again
    await assert.rejects(() => ops.issue({ db, env: env2, clock }), /PERMIT_ALREADY_ACTIVE/);
    // the control plane is untouched by issuing
    const c = (await db.doc('releaseControl/autoCohortRenewalControl').get()).data(); assert.equal(c.stopped, true); assert.equal(c.enabled, false); assert.equal(c.stopEpoch, 25);
  } finally { await app.delete(); }
});

test('T1457.2 a stale permit that belongs to ANOTHER owner is never replaced', opts, async () => {
  const { app, db } = setup(); tickMs = NOW0;
  try {
    const s = await seed(db, { owner: 'owner57b-' + crypto.randomBytes(3).toString('hex'), others: [] });
    await ops.issue({ db, env: ENV(s), clock });
    const pPath = 'releaseControl/numericPilot/individualPermits/' + Permit.permitId(s.athlete);
    await db.doc(pPath).set({ ownerId: 'someone-else' }, { merge: true });
    const SHA2 = 'f'.repeat(40), DPL2 = 'dpl_T1457Other';
    await db.doc('releaseControl/autoCohortRenewalControl').set({ stopEpoch: 26 }, { merge: true });
    await db.doc('releaseControl/numericOperationalRuntime').set({ runtimeSha: SHA2, deploymentId: DPL2 }, { merge: true });
    await assert.rejects(() => ops.issue({ db, env: ENV(s, { VDSEN_NUMERIC_PILOT_RUNTIME_SHA: SHA2, VERCEL_DEPLOYMENT_ID: DPL2 }), clock }), /PERMIT_ALREADY_ACTIVE/);
    assert.equal((await db.doc(pPath).get()).data().ownerId, 'someone-else', 'untouched');
  } finally { await app.delete(); }
});

// ---- T1466: standing mandate (the owner authorizes once; the trusted executor derives the permits) ----
const Mandate = require('../api/_standingMandate.js');
const MANDATE_ENV = (s, kind, over) => Object.assign(ENV(s), { PERMIT_REQUEST_JSON: JSON.stringify({ kind, clientId: s.athlete }) }, over || {});
const permitDocOf = async (db, s) => (await db.doc('releaseControl/numericPilot/individualPermits/' + Permit.permitId(s.athlete)).get()).data();
const mandateDocOf = async (db, s) => (await db.doc('releaseControl/numericPilot/standingMandates/' + Permit.permitId(s.athlete)).get()).data();
const ledgerDocOf = async (db, s) => (await db.doc('releaseControl/numericPilot/mandateLedger/' + Permit.permitId(s.athlete)).get()).data();
// Dumbbells are PER_HAND by the recorded owner decision; a Coach confirmation above it wins.
const mseed = (db, tag, over) => seed(db, Object.assign({ owner: tag + '-' + crypto.randomBytes(3).toString('hex'), others: [] }, over || {}));
const materializeAs = async (db, s) => run(db, s.athlete, { verb: 'materialize-progression', clientId: s.athlete, planId: s.planId, enforceActiveEligibility: false });
const applyAs = async (db, s) => run(db, s.athlete, { verb: 'apply-pending', clientId: s.athlete, planId: s.planId });
const written = (r) => r.result.filter((x) => x.written === true).length;

test('T1466.1 with only the mandate, finishing a session derives the permit and applies 30 -> 32 kg per hand; STOP, cohort and members untouched; the change is logged', opts, async () => {
  const { app, db } = setup(); tickMs = NOW0;
  try {
    const s = await mseed(db, 'm1', { others: ['b' + crypto.randomBytes(2).toString('hex')] });
    const cohortBefore = (await db.doc('releaseControl/numericPilot_cohort_cohort-03').get()).data();
    const receipt = await ops.issue({ db, env: MANDATE_ENV(s, 'STANDING_MANDATE'), clock });
    assert.equal(receipt.status, 'MANDATE_ISSUED'); assert.ok(!JSON.stringify(receipt).includes(s.athlete), 'no uid in the receipt');
    assert.equal(await permitDocOf(db, s), undefined, 'the mandate alone issues no permit');
    assert.equal((await materializeAs(db, s)).result.status, 'MATERIALIZED');
    const p = await permitDocOf(db, s);
    assert.deepEqual(p.limits, { maxLoadPct: 10, maxLoadAbs: 20, maxRepsDelta: 3, maxRestDeltaSeconds: 30 });
    assert.deepEqual(p.adjustmentTypes, ['LOAD', 'REPS', 'REST', 'SETS']);
    assert.deepEqual(p.targetRange, { fromWeek: 2, toWeek: 4 }, 'next week up to 5, bounded by the length of this 4-week plan');
    assert.ok(p.pids.includes(s.pid) && p.pids.length === 2, "every non-cardio exercise of the plan is covered, linked or not"); assert.equal(p.derivedFrom.mandateIssuedAt, (await mandateDocOf(db, s)).issuedAt);
    tickMs += 5000;
    assert.equal(written(await applyAs(db, s)), 1);
    const meso = (await db.doc('logs/' + s.athlete + '/mesos/' + s.planId).get()).data();
    const ov = Object.values(meso.nextExposureOverlays || {}).find((o) => o.status === 'APPLIED');
    assert.equal(ov.appliedValue, 32);
    const changes = Object.values((await ledgerDocOf(db, s)).changes);
    assert.equal(changes.length, 1); assert.equal(changes[0].from, 30); assert.equal(changes[0].to, 32); assert.equal(changes[0].week, 2); assert.equal(changes[0].derived, true);
    const control = (await db.doc('releaseControl/autoCohortRenewalControl').get()).data();
    assert.equal(control.stopped, true); assert.equal(control.stopEpoch, 24);
    assert.deepEqual((await db.doc('releaseControl/numericPilot_cohort_cohort-03').get()).data(), cohortBefore);
    const o = s.others[0];
    assert.ok(REFUSED.has((await run(db, o, { verb: 'materialize-progression', clientId: o, planId: 'plan-' + o })).result.status), 'another athlete gets nothing');
    const st = await run(db, s.coach, { verb: 'individual-permit-status', clientId: s.athlete });
    assert.equal(st.result.mandate.state, 'ACTIVE'); assert.equal(st.result.mandate.changes.length, 1);
    // a second materialize keeps the same permit
    tickMs += 5000; const issuedAt = (await permitDocOf(db, s)).issuedAt;
    await materializeAs(db, s);
    assert.equal((await permitDocOf(db, s)).issuedAt, issuedAt);
  } finally { await app.delete(); }
});

test('T1466.2 one change per exercise and target week: a week already in the ledger is refused even with a fresh permit', opts, async () => {
  const { app, db } = setup(); tickMs = NOW0;
  try {
    const s = await mseed(db, 'm2');
    await ops.issue({ db, env: MANDATE_ENV(s, 'STANDING_MANDATE'), clock });
    await db.doc('releaseControl/numericPilot/mandateLedger/' + Permit.permitId(s.athlete)).set({ changes: { [Mandate.changeKey(s.planId, 'sf-sd-dumbbells', 2)]: { week: 2, from: 28, to: 30, at: iso(NOW0) } } });
    await materializeAs(db, s); tickMs += 5000;
    const r = await applyAs(db, s);
    assert.equal(written(r), 0); assert.match(JSON.stringify(r.result), /ALREADY_CHANGED_THIS_WEEK/);
  } finally { await app.delete(); }
});

test('T1466.3 the single switch: revoking turns off the mandate too and nothing is derived again', opts, async () => {
  const { app, db } = setup(); tickMs = NOW0;
  try {
    const s = await mseed(db, 'm3');
    await ops.issue({ db, env: MANDATE_ENV(s, 'STANDING_MANDATE'), clock });
    // no permit exists yet: the switch still works
    const rv = await run(db, s.coach, { verb: 'individual-permit-revoke', clientId: s.athlete });
    assert.equal(rv.result.status, 'REVOKED');
    assert.equal((await mandateDocOf(db, s)).enabled, false);
    assert.ok(REFUSED.has((await materializeAs(db, s)).result.status));
    assert.equal(await permitDocOf(db, s), undefined);
    await assert.rejects(() => ops.issue({ db, env: MANDATE_ENV(s, 'MANDATE_RESTAMP'), clock }), /MANDATE_REVOKED/);
    // and after a permit was derived
    tickMs += 5000;
    await ops.issue({ db, env: MANDATE_ENV(s, 'STANDING_MANDATE'), clock });
    tickMs += 5000; await materializeAs(db, s);
    assert.equal((await permitDocOf(db, s)).revoked, false);
    tickMs += 5000; await ops.issue({ db, env: MANDATE_ENV(s, 'MANDATE_REVOKE'), clock });
    assert.equal((await mandateDocOf(db, s)).enabled, false); assert.equal((await permitDocOf(db, s)).revoked, true);
    tickMs += 5000; assert.equal(written(await applyAs(db, s)), 0);
  } finally { await app.delete(); }
});

test('T1466.4 a release stops it (epoch or runtime moved) until the protected lane restamps; then it derives again over the stale permit', opts, async () => {
  const { app, db } = setup(); tickMs = NOW0;
  try {
    const s = await mseed(db, 'm4');
    await ops.issue({ db, env: MANDATE_ENV(s, 'STANDING_MANDATE'), clock });
    await materializeAs(db, s);
    const SHA2 = 'e'.repeat(40), DPL2 = 'dpl_T1466New', rt2 = { sha: SHA2, deploymentId: DPL2 };
    await db.doc('releaseControl/autoCohortRenewalControl').set({ stopEpoch: 25 }, { merge: true });
    await db.doc('releaseControl/numericOperationalRuntime').set({ runtimeSha: SHA2, deploymentId: DPL2 }, { merge: true });
    const derive = () => Mandate.deriveFromMandate({ db, clientId: s.athlete, planId: s.planId, runtime: rt2, clock });
    assert.equal((await derive()).status, 'STOP_EPOCH_CHANGED');
    await ops.issue({ db, env: MANDATE_ENV(s, 'MANDATE_RESTAMP', { VDSEN_NUMERIC_PILOT_RUNTIME_SHA: SHA2, VERCEL_DEPLOYMENT_ID: DPL2 }), clock });
    assert.equal((await derive()).status, 'DERIVED');
    const p = await permitDocOf(db, s); assert.equal(p.stopEpoch, 25); assert.equal(p.runtime.sha, SHA2);
    assert.equal((await derive()).status, 'CURRENT');
    await db.doc('releaseControl/numericPilot/standingMandates/' + Permit.permitId(s.athlete)).set({ policyHash: '0'.repeat(64) }, { merge: true });
    assert.equal((await derive()).status, 'POLICY_CHANGED');
  } finally { await app.delete(); }
});

test('T1466.5 never another Coach\'s athlete; a manual permit still usable is never replaced; 12 -> 14 kg (+16.7 %) is never written and progresses otherwise', opts, async () => {
  const { app, db } = setup(); tickMs = NOW0;
  try {
    let s = await mseed(db, 'm5', { others: ['c' + crypto.randomBytes(2).toString('hex')] });
    await assert.rejects(() => Mandate.issueMandate({ db, coachId: 'another-coach', clientId: s.others[0], runtime: RUNTIME, clock }), /NOT_YOUR_CLIENT|NOT_A_COACH/);
    await ops.issue({ db, env: ENV(s), clock });   // hand-issued permit first
    await ops.issue({ db, env: MANDATE_ENV(s, 'STANDING_MANDATE'), clock });
    assert.equal((await Mandate.deriveFromMandate({ db, clientId: s.athlete, planId: s.planId, runtime: RUNTIME, clock })).status, 'MANUAL_PERMIT_ACTIVE');
    assert.equal((await permitDocOf(db, s)).derivedFrom, undefined);
    s = await mseed(db, 'm6', { load: 12 });
    await ops.issue({ db, env: MANDATE_ENV(s, 'STANDING_MANDATE'), clock });
    await materializeAs(db, s); tickMs += 5000;
    const r = await applyAs(db, s);
    assert.equal(written(r), 1, JSON.stringify(r.result));
    const ov = Object.values((await db.doc('logs/' + s.athlete + '/mesos/' + s.planId).get()).data().nextExposureOverlays).find((o) => o.status === 'APPLIED');
    assert.ok(ov.dimension === 'REPS' || ov.dimension === 'SETS', ov.dimension);
    assert.equal(ov.appliedValue, ov.previousValue + 1);
    const change = Object.values((await ledgerDocOf(db, s)).changes)[0];
    assert.equal(change.dimension, ov.dimension);
  } finally { await app.delete(); }
});

test('T1466.6 the protected REST driver issues, restamps and revokes the mandate exactly as the workflow would', opts, async () => {
  const { app, db } = setup(); tickMs = NOW0;
  try {
    const s = await mseed(db, 'm8');
    const restDb = require('../scripts/pilot/firestore-rest-protected-db.cjs').create(process.env);
    assert.equal((await ops.issue({ db: restDb, env: MANDATE_ENV(s, 'STANDING_MANDATE'), clock })).status, 'MANDATE_ISSUED');
    assert.equal((await ops.issue({ db: restDb, env: MANDATE_ENV(s, 'MANDATE_RESTAMP'), clock })).status, 'MANDATE_RESTAMPED');
    assert.equal((await materializeAs(db, s)).result.status, 'MATERIALIZED');
    assert.equal((await ops.issue({ db: restDb, env: MANDATE_ENV(s, 'MANDATE_REVOKE'), clock })).status, 'REVOKED');
    assert.equal((await mandateDocOf(db, s)).enabled, false);
  } finally { await app.delete(); }
});

// ---- T1489: the Coach's whole roster (owner decision 2026-12-30) ----
const rnd = () => crypto.randomBytes(2).toString('hex');
const athlete = (s, o) => ({ ...s, athlete: o, planId: 'plan-' + o });
const ROSTER_ENV = (s, kind, over) => Object.assign(ENV(s), { PERMIT_REQUEST_JSON: JSON.stringify({ kind }) }, over || {});

test('T1489.1 one roster issue covers every athlete of the Coach: a client derives and applies 30 -> 32 kg; suspended, marked inactive and other Coaches are left out', opts, async () => {
  const { app, db } = setup(); tickMs = NOW0;
  try {
    const active = 'a' + rnd(), inactive = 'i' + rnd(), suspended = 's' + rnd(), stranger = 'z' + rnd();
    const s = await mseed(db, 'r1', { others: [active, inactive, suspended] });
    await db.doc('advisory/' + inactive).set({ coachId: s.coach, status: 'INACTIVO' });
    await db.doc('clients/' + suspended).set({ status: 'suspended' }, { merge: true });
    await db.doc('clients/' + stranger).set({ coachId: 'another-coach', status: 'active', activePlanId: 'plan-' + stranger });
    const cohortBefore = (await db.doc('releaseControl/numericPilot_cohort_cohort-03').get()).data();
    const restDb = require('../scripts/pilot/firestore-rest-protected-db.cjs').create(process.env);
    const receipt = await ops.issue({ db: restDb, env: ROSTER_ENV(s, 'MANDATE_ROSTER'), clock });
    assert.deepEqual(Object.keys(receipt).sort(), ['runtime', 'status'], 'no counts and no identity in a public log');
    assert.equal(receipt.status, 'MANDATE_ROSTER_ISSUED');
    for (const o of [s.athlete, active]) assert.equal((await mandateDocOf(db, athlete(s, o))).enabled, true);
    for (const o of [inactive, suspended, stranger]) assert.equal(await mandateDocOf(db, athlete(s, o)), undefined);
    const c = athlete(s, active);
    assert.equal((await materializeAs(db, c)).result.status, 'MATERIALIZED'); tickMs += 5000;
    assert.equal(written(await applyAs(db, c)), 1);
    const ov = Object.values((await db.doc('logs/' + active + '/mesos/' + c.planId).get()).data().nextExposureOverlays).find((o) => o.status === 'APPLIED');
    assert.equal(ov.appliedValue, 32);
    const control = (await db.doc('releaseControl/autoCohortRenewalControl').get()).data();
    assert.equal(control.stopped, true); assert.equal(control.stopEpoch, 24);
    assert.deepEqual((await db.doc('releaseControl/numericPilot_cohort_cohort-03').get()).data(), cohortBefore);
    assert.equal((await run(db, s.coach, { verb: 'individual-permit-status', clientId: active })).result.mandate.state, 'ACTIVE');
  } finally { await app.delete(); }
});

test('T1489.2 the roster never turns a switched-off mandate back on; the release step restamps without enrolling anybody new', opts, async () => {
  const { app, db } = setup(); tickMs = NOW0;
  try {
    const off = 'o' + rnd(), late = 'l' + rnd();
    const s = await mseed(db, 'r2', { others: [off] });
    await ops.issue({ db, env: ROSTER_ENV(s, 'MANDATE_ROSTER'), clock });
    tickMs += 5000; await run(db, s.coach, { verb: 'individual-permit-revoke', clientId: off });
    tickMs += 5000; await ops.issue({ db, env: ROSTER_ENV(s, 'MANDATE_ROSTER'), clock });
    assert.equal((await mandateDocOf(db, athlete(s, off))).enabled, false);
    await db.doc('clients/' + late).set({ coachId: s.coach, status: 'active' });
    const SHA2 = 'd'.repeat(40), DPL2 = 'dpl_T1489New';
    await db.doc('releaseControl/autoCohortRenewalControl').set({ stopEpoch: 25 }, { merge: true });
    await db.doc('releaseControl/numericOperationalRuntime').set({ runtimeSha: SHA2, deploymentId: DPL2 }, { merge: true });
    const env2 = ROSTER_ENV(s, 'MANDATE_ROSTER_RESTAMP', { VDSEN_NUMERIC_PILOT_RUNTIME_SHA: SHA2, VERCEL_DEPLOYMENT_ID: DPL2 });
    assert.equal((await ops.issue({ db, env: env2, clock })).status, 'MANDATE_ROSTER_RESTAMPED');
    assert.equal((await mandateDocOf(db, s)).approvedStopEpoch, 25);
    assert.equal((await mandateDocOf(db, athlete(s, off))).enabled, false);
    assert.equal(await mandateDocOf(db, athlete(s, late)), undefined, 'a release enrolls nobody');
    await db.doc('releaseControl/numericPilot/standingMandates/' + Permit.permitId(s.athlete)).set({ policyHash: '0'.repeat(64) }, { merge: true });
    await assert.rejects(() => ops.issue({ db, env: env2, clock }), /MANDATE_POLICY_CHANGED/);
  } finally { await app.delete(); }
});

// ---- T1490: plans whose dayIndex starts at 1 (found on 8 athlete plans, 2026-12-30) ----
test('T1490.1 a plan numbered from 1 applies exactly like one numbered from 0: 30 -> 32 kg on the next session of that day, and the athlete app resolves it', opts, async () => {
  const { app, db } = setup(); tickMs = NOW0;
  try {
    const s = await mseed(db, 'd1', { firstDay: 1 });
    const planBefore = (await db.doc('plans/' + s.planId).get()).data();
    assert.equal(planBefore.days[0].dayIndex, 1);
    await ops.issue({ db, env: MANDATE_ENV(s, 'STANDING_MANDATE'), clock });
    const mat = await materializeAs(db, s);
    assert.equal(mat.result.status, 'MATERIALIZED', JSON.stringify(mat.result));
    tickMs += 5000;
    const r = await applyAs(db, s);
    assert.equal(written(r), 1, JSON.stringify(r.result));
    const meso = (await db.doc('logs/' + s.athlete + '/mesos/' + s.planId).get()).data();
    const ov = Object.values(meso.nextExposureOverlays || {}).find((o) => o.status === 'APPLIED');
    assert.equal(ov.previousValue, 30); assert.equal(ov.appliedValue, 32);
    assert.deepEqual(ov.target, { week: 2, dayIndex: 0 }, 'the coordinate the athlete app uses for that day');
    const E = require('../assets/progression-effective-prescription.js');
    const shown = E.resolveEffective({ clientId: s.athlete, planId: s.planId, activePlanId: s.planId, pid: s.pid, executionExerciseId: ov.executionExerciseId, week: 2, dayIndex: 0,
      records: meso.progressionApplications, overlays: meso.nextExposureOverlays, interventions: [], plan: planBefore, entries: meso.entries,
      baseSets: planBefore.days[0].exercises[0].sets, unit: 'KG', canonicalOverlayRead: true });
    assert.equal(shown.provenance, 'CANONICAL_OVERLAY', JSON.stringify(shown));
    assert.deepEqual((await db.doc('plans/' + s.planId).get()).data(), planBefore, 'the stored plan is never rewritten');
  } finally { await app.delete(); }
});

// ---- T1492: athletes registered after the Coach's rule get the mandate by themselves (owner decision 2026-12-30) ----
const ruleDocOf = async (db, s) => (await db.doc('releaseControl/numericPilot/newClientRules/' + Permit.permitId(s.coach)).get()).data();
const restLane = () => require('../scripts/pilot/firestore-rest-protected-db.cjs').create(process.env);
// The rule instant comes from the injected clock and the registration instant from the database (same machine here): a short pause orders them both ways.
const pause = () => new Promise((r) => setTimeout(r, 60));
const turnOn = async (db, s) => { await pause(); const out = await ops.issue({ db: restLane(), env: ROSTER_ENV(s, 'NEW_CLIENT_RULE_ON'), clock: () => Date.now() }); await pause(); return out; };
// A second athlete of the same Coach, with their own plan and one finished session, registered NOW (the document did not exist before).
async function register(db, s, o) {
  const plan = (await db.doc('plans/' + s.planId).get()).data(), log = (await db.doc('logs/' + s.athlete).get()).data(), planId = 'plan-' + o;
  await db.doc('clients/' + o).set({ coachId: s.coach, role: 'client', status: 'active', activePlanId: planId });
  await db.doc('plans/' + planId).set(Object.assign({}, plan, { clientId: o }));
  await db.doc('logs/' + o).set(Object.assign({}, log, { planId })); await db.doc('logs/' + o + '/mesos/' + planId).set(Object.assign({}, log, { planId }));
  await db.doc('logs/' + o + '/starts/' + planId + '_1_0_0').set({ planId, week: 1, dayIndex: 0, exerciseIndex: 0, setKey: 'log_1_0_0_s0', at: new Date(NOW0 - 30000) });
  return athlete(s, o);
}

test('T1492.1 an athlete registered after the rule gets the mandate on their first session and applies 30 -> 32 kg; one registered before gets nothing', opts, async () => {
  const { app, db } = setup(); tickMs = NOW0;
  try {
    const early = 'e' + rnd(), s = await mseed(db, 'n1', { others: [early] });
    const receipt = await turnOn(db, s);
    assert.deepEqual(Object.keys(receipt).sort(), ['runtime', 'status']); assert.equal(receipt.status, 'NEW_CLIENT_RULE_ON');
    assert.equal((await mandateDocOf(db, athlete(s, early))), undefined, 'turning it on enrolls nobody');
    const c = await register(db, s, 'n' + rnd());
    assert.equal((await run(db, s.coach, { verb: 'individual-permit-status', clientId: c.athlete })).result.mandate.state, 'ACTIVE', 'covered before the first session');
    assert.equal(await mandateDocOf(db, c), undefined, 'reading writes nothing');
    assert.equal((await materializeAs(db, c)).result.status, 'MATERIALIZED');
    const m = await mandateDocOf(db, c);
    assert.deepEqual(m.limits, { maxLoadPct: 10, maxLoadAbs: 20, maxRepsDelta: 3, maxRestDeltaSeconds: 30 });
    assert.deepEqual(m.adjustmentTypes, ['LOAD', 'REPS', 'REST', 'SETS']); assert.equal(m.enrolledByRule, (await ruleDocOf(db, s)).issuedAt);
    tickMs += 5000; assert.equal(written(await applyAs(db, c)), 1);
    const ov = Object.values((await db.doc('logs/' + c.athlete + '/mesos/' + c.planId).get()).data().nextExposureOverlays).find((o) => o.status === 'APPLIED');
    assert.equal(ov.appliedValue, 32);
    assert.ok(REFUSED.has((await materializeAs(db, athlete(s, early))).result.status));
    assert.equal(await mandateDocOf(db, athlete(s, early)), undefined);
    assert.equal((await db.doc('releaseControl/autoCohortRenewalControl').get()).data().stopEpoch, 24);
  } finally { await app.delete(); }
});

test('T1492.2 the Coach switch works before the first session, and a switched-off new athlete stays off', opts, async () => {
  const { app, db } = setup(); tickMs = NOW0;
  try {
    const s = await mseed(db, 'n2');
    await turnOn(db, s);
    const c = await register(db, s, 'o' + rnd());
    assert.equal((await run(db, s.coach, { verb: 'individual-permit-revoke', clientId: c.athlete })).result.status, 'REVOKED');
    assert.equal((await mandateDocOf(db, c)).enabled, false);
    assert.ok(REFUSED.has((await materializeAs(db, c)).result.status));
    assert.equal(await permitDocOf(db, c), undefined);
    assert.equal((await run(db, s.coach, { verb: 'individual-permit-status', clientId: c.athlete })).result.mandate.state, 'REVOKED');
    await assert.rejects(() => run(db, s.coach, { verb: 'individual-permit-revoke', clientId: s.athlete }), /PERMIT_ABSENT/, 'nothing to switch off for an athlete outside the rule');
  } finally { await app.delete(); }
});

test('T1492.3 a release pauses the rule until restamped without moving its instant; off stops new enrolments and a later on does not reach back', opts, async () => {
  const { app, db } = setup(); tickMs = NOW0;
  try {
    const s = await mseed(db, 'n3');
    await turnOn(db, s);
    const since = (await ruleDocOf(db, s)).issuedAt;
    const c = await register(db, s, 'r' + rnd());
    const SHA2 = 'b'.repeat(40), DPL2 = 'dpl_T1492New', rt2 = { sha: SHA2, deploymentId: DPL2 };
    await db.doc('releaseControl/autoCohortRenewalControl').set({ stopEpoch: 25 }, { merge: true });
    await db.doc('releaseControl/numericOperationalRuntime').set({ runtimeSha: SHA2, deploymentId: DPL2 }, { merge: true });
    const derive = (x) => Mandate.deriveFromMandate({ db, clientId: x.athlete, planId: x.planId, runtime: rt2, clock });
    assert.equal((await derive(c)).status, 'NO_MANDATE');
    assert.equal(await mandateDocOf(db, c), undefined);
    const env2 = ROSTER_ENV(s, 'MANDATE_ROSTER_RESTAMP', { VDSEN_NUMERIC_PILOT_RUNTIME_SHA: SHA2, VERCEL_DEPLOYMENT_ID: DPL2 });
    await ops.issue({ db: restLane(), env: env2, clock });
    const rule = await ruleDocOf(db, s); assert.equal(rule.issuedAt, since); assert.equal(rule.approvedStopEpoch, 25);
    assert.equal((await derive(c)).status, 'DERIVED');
    await ops.issue({ db: restLane(), env: ROSTER_ENV(s, 'NEW_CLIENT_RULE_OFF'), clock });
    assert.equal((await ruleDocOf(db, s)).enabled, false);
    const d = await register(db, s, 'f' + rnd());
    assert.equal((await derive(d)).status, 'NO_MANDATE');
    assert.equal((await derive(c)).status, 'CURRENT', 'an athlete already enrolled keeps the mandate');
    await ops.issue({ db, env: Object.assign({}, env2, { PERMIT_REQUEST_JSON: JSON.stringify({ kind: 'NEW_CLIENT_RULE_ON' }) }), clock: () => Date.now() + 60 });
    assert.equal((await derive(d)).status, 'NO_MANDATE', 'registered while the rule was off');
  } finally { await app.delete(); }
});
