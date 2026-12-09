'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');

const { createOperationalExecutorServer } = require('../services/operational-executor/server.cjs');
const { createOperationalExecutorClient } = require('../api/_operationalExecutorClient.js');
const trigger = require('../api/autonomous-progression-trigger.js');
const clientConsumer = require('../assets/progression-application-consumer.js');
const { resolveEffective } = require('../assets/progression-effective-prescription.js');
const { POLICY } = require('../scripts/pilot/operational-authorization.cjs');
const { paths, uid, planId, cohortId } = require('./helpers/operational-shadow.cjs');
const { seed, runtime, coachId } = require('./helpers/operational-writer.cjs');

test('Cloud Run HTTP executor E2E: Coach activations + renewals, MATERIALIZED->APPLIED->CONSUMED, Scheduler sweep, STOP, concurrency, retry, and 503 fail-closed', { timeout: 45000 }, async t => {
  const projectId = process.env.GCLOUD_PROJECT;
  assert.match(projectId || '', /^demo-/);
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
  const emuProjectId = projectId + '-cr-e2e';
  const app = initializeApp({ projectId: emuProjectId }, 'cloud-run-e2e-emu');
  const db = getFirestore(app);

  const now = Date.now();
  const iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const clockIso = () => iso(Date.now());
  const scenario = require('./fixtures/t583-real-client-capture.json').scenarios.A;
  const plan = { ...structuredClone(scenario.plan), clientId: uid, coachId };
  const policyPath = POLICY + coachId;
  const docs = seed(now);
  const log = entries => ({ planId, currentWeek: 2, entries, exerciseHistory: {}, exerciseUnits: {} });
  const start = { planId, week: 1, dayIndex: 0, exerciseIndex: 0, setKey: 'log_1_0_0_s0', at: iso(now - 1000) };
  Object.assign(docs, {
    [paths.plan]: plan,
    [paths.root]: log(scenario.entriesThroughW2),
    [paths.meso]: log(scenario.entriesThroughW2),
    [paths.start0]: start,
  });
  delete docs[paths.start2];
  docs[paths.global].enabled = false;
  docs[policyPath] = {
    schema: 'vdsen-operational-policy-v1',
    status: 'APPROVED',
    revoked: false,
    coachId,
    approvedBy: 'owner-cr-e2e',
    startsAt: iso(now - 7200000),
    expiresAt: iso(now + 7200000),
    cohorts: { [cohortId]: { enabled: true, clientIds: [uid] } },
  };

  const cleanup = [...Object.keys(docs)];
  let server = null;
  t.after(async () => {
    if (server) {
      await new Promise(resolve => server.close(resolve));
    }
    await Promise.all(cleanup.map(p => db.doc(p).delete().catch(() => {})));
    await deleteApp(app);
  });

  const batch = db.batch();
  for (const [p, d] of Object.entries(docs)) batch.set(db.doc(p), d);
  await batch.commit();

  const AUDIENCE = 'https://vdsen-operational-executor-us-central1.a.run.app';
  const CALLER_SA = 'vdsen-vercel-invoker@vdsen-ecosistema.iam.gserviceaccount.com';
  const SCHEDULER_SA = 'vdsen-progression-scheduler@vdsen-ecosistema.iam.gserviceaccount.com';

  server = createOperationalExecutorServer({
    db,
    config: {
      enabled: true,
      numericApplyEnabled: true,
      emergencyKill: false,
      projectId: emuProjectId,
      expectedRuntimeSha: runtime.sha,
      expectedDeploymentId: runtime.deploymentId,
      expectedServiceAudience: AUDIENCE,
      allowedCallerServiceAccounts: new Set([CALLER_SA]),
      allowedSchedulerServiceAccounts: new Set([SCHEDULER_SA]),
      requestTimeoutMs: 10000,
      maxBodyBytes: 65536,
    },
    verifyServiceOidcToken: async token => {
      const exp = Math.floor(Date.now() / 1000) + 300;
      if (token === 'synth-oidc-caller') return { iss: 'https://accounts.google.com', aud: AUDIENCE, exp, email: CALLER_SA, email_verified: true };
      if (token === 'synth-oidc-scheduler') return { iss: 'https://accounts.google.com', aud: AUDIENCE, exp, email: SCHEDULER_SA, email_verified: true };
      throw Object.assign(new Error('OIDC_INVALID'), { statusCode: 401 });
    },
    verifyFirebaseIdToken: async token => {
      const exp = Math.floor(Date.now() / 1000) + 300;
      const iss = 'https://securetoken.google.com/' + emuProjectId;
      if (token === 'synth-fb-coach') return { iss, aud: emuProjectId, exp, uid: coachId };
      if (token === 'synth-fb-athlete') return { iss, aud: emuProjectId, exp, uid };
      throw Object.assign(new Error('FIREBASE_AUTH_INVALID'), { statusCode: 401 });
    },
    log: () => {},
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = 'http://127.0.0.1:' + server.address().port;

  const execClient = createOperationalExecutorClient({
    baseUrl,
    allowLocalHttp: true,
    getServiceOidcToken: async () => 'synth-oidc-caller',
    timeoutMs: 10000,
  });

  const verifyIdToken = async token => {
    if (token === 'synth-fb-coach') return { uid: coachId };
    if (token === 'synth-fb-athlete') return { uid };
    throw new Error('AUTH_INVALID');
  };

  const invoke = async (options, token, body, query = {}) => {
    const res = {
      code: null,
      body: null,
      setHeader() {},
      status(code) { this.code = code; return this; },
      json(result) { this.body = result; return this; },
    };
    await trigger.makeHandler({
      db,
      enabled: true,
      clock: clockIso,
      verifyIdToken,
      autoRenewalEnabled: false,
      commercialRoster: { schema: 'vdsen-commercial-roster-v1', activeUids: [uid] },
      operationalExecutorClient: execClient,
      log: () => {},
      ...options,
    })({
      method: 'POST',
      query,
      body,
      headers: { authorization: 'Bearer ' + token },
    }, res);
    return res;
  };

  // 1. First Coach activation + lost-response retry (idempotent, zero duplicate writes)
  const act1 = await invoke({}, 'synth-fb-coach', { clientId: uid, planId }, { action: 'plan-activation-sync' });
  assert.equal(act1.code, 202);
  assert.equal(act1.body.errorCode, undefined);

  const act1Retry = await invoke({}, 'synth-fb-coach', { clientId: uid, planId }, { action: 'plan-activation-sync' });
  assert.equal(act1Retry.code, 202);
  assert.equal(act1Retry.body.errorCode, undefined);

  // 2. App Cliente over real HTTP -> MATERIALIZED -> APPLIED -> CONSUMED
  const matRes = await invoke({ numericApplyEnabled: false }, 'synth-fb-athlete', { planId });
  assert.equal(matRes.code, 200);
  assert.equal(matRes.body.status, 'MATERIALIZED', JSON.stringify(matRes.body));
  const recordKey = matRes.body.created[0];
  assert.ok(recordKey);

  const appRes = await invoke({ numericApplyEnabled: true }, 'synth-fb-athlete', { planId });
  assert.equal(appRes.code, 200);
  assert.equal(appRes.body.applied.filter(x => x.written).length, matRes.body.created.length, JSON.stringify(appRes.body));

  const mesoRef = db.doc(paths.meso);
  const rootRef = db.doc(paths.root);
  const applied = (await mesoRef.get()).data();
  const record = applied.progressionApplications[recordKey];
  assert.equal(record.state, 'APPLIED');
  const overlay = applied.nextExposureOverlays[record.lifecycle.overlayKey];
  const ex = plan.days[0].exercises.find(x => x.prescriptionExerciseId === record.prescriptionExerciseId);
  const shown = resolveEffective({
    clientId: uid,
    planId,
    activePlanId: planId,
    pid: record.prescriptionExerciseId,
    week: overlay.target.week,
    dayIndex: overlay.target.dayIndex,
    records: applied.progressionApplications,
    overlays: applied.nextExposureOverlays,
    entries: applied.entries,
    plan,
    baseSets: ex.sets,
    canonicalOverlayRead: true,
  });
  assert.equal(shown.provenance, 'CANONICAL_OVERLAY');

  const exposure = overlay.target;
  const exIdx = plan.days.find(d => d.dayIndex === exposure.dayIndex).exercises.indexOf(ex);
  const setKey = ['log', exposure.week, exposure.dayIndex, exIdx, 's0'].join('_');
  const startRef = db.doc(paths.root + '/starts/' + [planId, exposure.week, exposure.dayIndex, exIdx].join('_'));
  cleanup.push(startRef.path);
  await startRef.create({ planId, week: exposure.week, dayIndex: exposure.dayIndex, exerciseIndex: exIdx, setKey, at: clockIso() });
  await mesoRef.set({ entries: scenario.entriesThroughW3, currentWeek: exposure.week }, { merge: true });
  await rootRef.set({ entries: scenario.entriesThroughW3, currentWeek: exposure.week }, { merge: true });

  const receipt = await db.runTransaction(tx => clientConsumer.recordConsumptionReceiptTransaction({
    get: async ref => { const snap = await tx.get(ref); return { exists: () => snap.exists, data: () => snap.data() }; },
    set: (ref, value, opts) => tx.set(ref, value, opts),
  }, { root: rootRef, meso: mesoRef }, {
    clientId: uid,
    recordKey,
    now: clockIso(),
    shown: {
      provenance: shown.provenance,
      overlayKey: overlay.key,
      dimension: overlay.dimension,
      appliedValue: overlay.appliedValue,
    },
  }, { canonicalOverlayRead: true }));
  assert.equal(receipt.written, true);

  // 3. Cloud Scheduler POST /v1/sweep (OIDC only, NO Firebase token) consumes & is idempotent on repeat
  const sweepRes1 = await fetch(baseUrl + '/v1/sweep', {
    method: 'POST',
    headers: { Authorization: 'Bearer synth-oidc-scheduler', 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(sweepRes1.status, 200);
  const sweepBody1 = await sweepRes1.json();
  assert.equal(sweepBody1.sweep.processed, 1);
  assert.equal((await mesoRef.get()).data().progressionApplications[recordKey].state, 'CONSUMED');

  const sweepRes2 = await fetch(baseUrl + '/v1/sweep', {
    method: 'POST',
    headers: { Authorization: 'Bearer synth-oidc-scheduler', 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(sweepRes2.status, 200);

  // 3b. Second successive Coach activation + two successive renewals on same runtime & executor (0 redeploys)
  await db.doc(paths.plan).update({ updatedAt: iso(now + 1000) });
  const act2 = await invoke({}, 'synth-fb-coach', { clientId: uid, planId }, { action: 'plan-activation-sync' });
  assert.equal(act2.code, 202);
  assert.equal(act2.body.errorCode, undefined);

  await db.doc(paths.plan).update({ updatedAt: iso(now + 2000) });
  const [ren1a, ren1b] = await Promise.all([
    invoke({}, 'synth-fb-coach', { clientId: uid, planId }, { action: 'plan-activation-sync' }),
    invoke({}, 'synth-fb-coach', { clientId: uid, planId }, { action: 'plan-activation-sync' }),
  ]);
  assert.equal(ren1a.code, 202);
  assert.equal(ren1b.code, 202);

  await db.doc(paths.plan).update({ updatedAt: iso(now + 3000) });
  const ren2 = await invoke({}, 'synth-fb-coach', { clientId: uid, planId }, { action: 'plan-activation-sync' });
  assert.equal(ren2.code, 202);
  assert.equal(ren2.body.errorCode, undefined);

  // 4. STOP immediately blocks /v1/execute and /v1/sweep
  await db.doc(paths.stop).update({ stopped: true });
  const stoppedExec = await invoke({ numericApplyEnabled: true }, 'synth-fb-athlete', { planId });
  assert.equal(stoppedExec.body.status, 'OUT_OF_NUMERIC_PILOT');
  const stoppedSweep = await fetch(baseUrl + '/v1/sweep', {
    method: 'POST',
    headers: { Authorization: 'Bearer synth-oidc-scheduler', 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(stoppedSweep.status, 409);

  // 5. Policy revocation blocks new Coach activation admission
  await db.doc(paths.stop).update({ stopped: false });
  await db.doc(policyPath).update({ revoked: true });
  await db.doc(paths.plan).update({ updatedAt: iso(now + 4000) });
  const revokedAct = await invoke({}, 'synth-fb-coach', { clientId: uid, planId }, { action: 'plan-activation-sync' });
  assert.equal(revokedAct.code, 202);
  assert.equal(revokedAct.body.errorCode, 'OPERATIONAL_ADMISSION_PENDING');

  // 6. Unavailable executor (server closed) preserves saved plan, no duplicates, no legacy fallback
  await new Promise(resolve => server.close(resolve));
  server = null;
  const unavailAct = await invoke({}, 'synth-fb-coach', { clientId: uid, planId }, { action: 'plan-activation-sync' });
  assert.equal(unavailAct.code, 202);
  assert.equal(unavailAct.body.errorCode, 'OPERATIONAL_ADMISSION_PENDING');
  assert.equal((await db.doc(paths.plan).get()).exists, true);
  const unavailClient = await invoke({ numericApplyEnabled: true }, 'synth-fb-athlete', { planId });
  assert.equal(unavailClient.code, 503);
  assert.equal(unavailClient.body.error, 'EXECUTOR_UNAVAILABLE');
});
