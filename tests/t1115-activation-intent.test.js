'use strict';
// T1115/T1116: the activation intent is bound, expiring, revocable and single-use. In-memory documents and a controlled clock; the positive path through
// the real coordinator runs in the Firestore emulator (T1102 rehearsal). Nothing here touches production.
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../api/_numericPilotContract.js');
const I = require('../scripts/pilot/activation-intent.cjs');

const T0 = Date.parse('2026-12-19T14:00:00.000Z');
const COACH = 'w-coach', CLIENT = 'w-athlete', PLAN = 'w-plan', COHORT = 'cohort-03';
const RUNTIME = { sha: 'b'.repeat(40), deploymentId: 'dpl_Approved1' };
const RC = 'releaseControl/', INT = I.INTENTS;
const plan = (reps = 10) => ({ id: PLAN, clientId: CLIENT, coachId: COACH, status: 'active', weeks: 4,
  days: [{ dayIndex: 0, exercises: [{ prescriptionExerciseId: 'pid-1', exerciseId: 'x', sets: [{ setIndex: 0, repsTarget: reps, rirTarget: 2, restSeconds: 90 }] }] }] });
const release = (over) => ({ enabled: true, stopped: false, stopEpoch: 5, releasedAt: '2026-12-19T14:00:00.000Z', runtimeSha: RUNTIME.sha, deploymentId: RUNTIME.deploymentId,
  releaseScope: { cohortId: COHORT, windowOperationId: 'w-win-1', startsAt: '2026-12-19T14:00:00.000Z', expiresAt: '2026-12-19T16:00:00.000Z', ...(over || {}) } });

function world() {
  const st = { docs: {}, ver: {}, now: T0, n: 0 };
  const put = (path, value) => { st.docs[path] = structuredClone(value); st.ver[path] = { seconds: 1797600000 + (++st.n), nanoseconds: 1 }; };
  const snap = (p) => ({ exists: st.docs[p] !== undefined, data: () => structuredClone(st.docs[p]), updateTime: st.ver[p] });
  const ref = (p) => ({ path: p, get: async () => snap(p) });
  const query = (prefix, filters, n) => ({ where: (f, op, v) => query(prefix, filters.concat([[f, v]]), n), limit: (k) => query(prefix, filters, k),
    run: async () => ({ docs: Object.keys(st.docs).filter((p) => p.startsWith(prefix) && filters.every(([f, v]) => st.docs[p][f] === v)).slice(0, n || 1e9).map((p) => ({ id: p.slice(prefix.length), ref: ref(p), data: () => structuredClone(st.docs[p]) })) }), get() { return this.run(); } });
  const tx = { get: async (r) => (r.run ? r.run() : snap(r.path)), create: (r, v) => { assert.equal(st.docs[r.path], undefined, 'ALREADY_EXISTS'); put(r.path, v); }, update: (r, v) => put(r.path, { ...st.docs[r.path], ...v }), set: (r, v) => put(r.path, v) };
  const db = { doc: ref, collection: (path) => query(path.replace(/\/?$/, '/'), [], null), runTransaction: async (fn) => fn(tx) };
  put('clients/' + CLIENT, { coachId: COACH, status: 'active', activePlanId: PLAN });
  put('plans/' + PLAN, plan());
  put(RC + 'numericPilot/operationalPolicies/' + COACH, { schema: 'vdsen-operational-policy-v1', status: 'APPROVED', revoked: false, coachId: COACH, approvedBy: 'owner-x',
    startsAt: '2026-12-01T00:00:00.000Z', expiresAt: '2027-01-04T00:00:00.000Z', cohorts: { [COHORT]: { enabled: true, clientIds: [CLIENT] } } });
  put(RC + 'numericOperationalRuntime', { schema: 'vdsen-operational-runtime-v1', readerVersion: 1, enabled: true, runtimeSha: RUNTIME.sha, deploymentId: RUNTIME.deploymentId });
  put(RC + 'autoCohortRenewalControl', { enabled: false, stopped: true, stopEpoch: 4 });
  return { st, put, db, clock: () => st.now,
    activation: () => ({ clientId: CLIENT, planId: PLAN, planRevision: C.snapshotVersion(snap('plans/' + PLAN)), planContentHash: C.computeTrainingPrescriptionHash(st.docs['plans/' + PLAN]), pidsHash: C.computePidsHash(['pid-1']) }) };
}
const verify = async (t) => { if (t === 'coach-tok') return { uid: COACH }; throw new Error('INVALID_TOKEN'); };
const rec = (w, over) => I.recordActivationIntent({ db: w.db, verifyIdToken: verify, idToken: 'coach-tok', coachId: COACH, cohortId: COHORT, activation: w.activation(), runtime: RUNTIME, clock: w.clock, ...over });
const consume = (w, over) => I.consumeActivationIntent({ db: w.db, clientId: CLIENT, runtime: RUNTIME, clock: w.clock, ...over });

test('an intent is recorded under the live Coach session without an open STOP, writes nothing else and grants nothing', async () => {
  const w = world();
  const before = Object.keys(w.st.docs).sort();
  const out = await rec(w);
  assert.equal(out.status, 'RECORDED');
  const intent = w.st.docs[I.INTENTS + out.intentId];
  assert.equal(intent.status, 'PENDING'); assert.equal(intent.numericApplyAuthorized, false); assert.equal(intent.coachId, COACH);
  assert.equal(intent.cohortId, COHORT); assert.equal(intent.runtimeSha, RUNTIME.sha); assert.match(intent.planRevision, /^\d+:\d{9}$/);
  assert.ok(Date.parse(intent.expiresAt) <= Date.parse('2027-01-04T00:00:00.000Z'), 'never beyond the owner policy');
  assert.deepEqual(Object.keys(w.st.docs).sort(), [...before, I.INTENTS + out.intentId].sort(), 'exactly one new document');
  assert.equal((await rec(w)).status, 'ALREADY_RECORDED');
});

test('recording is refused without the Coach identity, outside the owner policy, or for an activation that is not the live one', async () => {
  const w = world();
  await assert.rejects(rec(w, { idToken: 'athlete-tok' }), /INVALID_TOKEN/);
  await assert.rejects(rec(w, { coachId: 'other-coach' }), /INTENT_ACTOR_INVALID/);
  await assert.rejects(rec(w, { activation: { ...w.activation(), clientId: 'stranger' } }), /INTENT_POLICY_DENIED/, 'a client outside the policy');
  await assert.rejects(rec(w, { activation: { ...w.activation(), planContentHash: 'f'.repeat(64) } }), /INTENT_ACTIVATION_NOT_CURRENT/);
  await assert.rejects(rec(w, { activation: { ...w.activation(), planRevision: '1:000000001' } }), /INTENT_ACTIVATION_NOT_CURRENT/);
  await assert.rejects(rec(w, { ttlMs: 30 * 24 * 3600 * 1000 }), /INTENT_REQUEST_INVALID/);
  await assert.rejects(rec(w, { cohortId: 'cohort-99' }), /INTENT_REQUEST_INVALID/);
  w.put(RC + 'numericPilot/operationalPolicies/' + COACH, { ...w.st.docs[RC + 'numericPilot/operationalPolicies/' + COACH], revoked: true });
  await assert.rejects(rec(w), /INTENT_POLICY_DENIED/, 'a revoked policy');
  w.put('clients/' + CLIENT, { coachId: COACH, status: 'suspended', activePlanId: PLAN });
  w.put(RC + 'numericPilot/operationalPolicies/' + COACH, { ...w.st.docs[RC + 'numericPilot/operationalPolicies/' + COACH], revoked: false });
  await assert.rejects(rec(w), /INTENT_PLAN_NOT_ACTIVE/, 'a suspended client');
  assert.equal(Object.keys(w.st.docs).filter((k) => k.startsWith(I.INTENTS)).length, 0, 'no intent was written by any refusal');
});

test('consuming does nothing while STOP is active or the release belongs to another cohort or runtime, and the intent stays pending', async () => {
  const w = world();
  const { intentId } = await rec(w);
  assert.deepEqual(await consume(w), { status: 'NOT_NOW', reason: 'STOP_ACTIVE_OR_OUT_OF_RELEASE_SCOPE' });
  w.put(RC + 'autoCohortRenewalControl', release({ cohortId: 'cohort-02' }));
  assert.equal((await consume(w)).status, 'NOT_NOW', 'a window of another cohort');
  w.put(RC + 'autoCohortRenewalControl', { ...release(), deploymentId: 'dpl_Other' });
  assert.equal((await consume(w)).status, 'NOT_NOW', 'a release bound to another deployment');
  assert.equal(w.st.docs[I.INTENTS + intentId].status, 'PENDING');
  assert.equal(w.st.docs[I.INTENTS + intentId].attempts, 0, 'a "not now" is not an attempt');
});

test('an intent dies with the plan revision, the policy, the runtime, its own expiry or a revocation', async () => {
  const w = world();
  assert.deepEqual(await consume(w), { status: 'NO_INTENT', reason: 'NO_INTENT_FOR_CURRENT_PLAN_REVISION' });
  const { intentId } = await rec(w);
  w.put(RC + 'autoCohortRenewalControl', release());

  w.put(RC + 'numericOperationalRuntime', { ...w.st.docs[RC + 'numericOperationalRuntime'], deploymentId: 'dpl_Other' });
  assert.deepEqual(await consume(w), { status: 'REJECTED', reason: 'RUNTIME_NOT_APPROVED' });
  w.put(RC + 'numericOperationalRuntime', { schema: 'vdsen-operational-runtime-v1', readerVersion: 1, enabled: true, runtimeSha: RUNTIME.sha, deploymentId: RUNTIME.deploymentId });
  assert.equal((await consume(w, { runtime: { sha: 'c'.repeat(40), deploymentId: 'dpl_Approved1' } })).reason, 'INTENT_RUNTIME_CHANGED');

  const policyPath = RC + 'numericPilot/operationalPolicies/' + COACH;
  const policy = w.st.docs[policyPath];
  w.put(policyPath, { ...policy, cohorts: { [COHORT]: { enabled: true, clientIds: ['someone-else'] } } });
  assert.equal((await consume(w)).reason, 'POLICY_NO_LONGER_COVERS');
  w.put(policyPath, policy);

  w.st.now = Date.parse(w.st.docs[I.INTENTS + intentId].expiresAt) + 1;
  assert.equal((await consume(w)).reason, 'INTENT_EXPIRED');
  w.st.now = T0;

  assert.equal((await I.revokeActivationIntent({ db: w.db, verifyIdToken: verify, idToken: 'coach-tok', coachId: COACH, intentId, clock: w.clock })).status, 'REVOKED');
  assert.equal((await consume(w)).reason, 'INTENT_REVOKED');
  await assert.rejects(I.revokeActivationIntent({ db: w.db, verifyIdToken: verify, idToken: 'athlete-tok', coachId: COACH, intentId }), /INVALID_TOKEN/);
});

test('editing the plan after the intent supersedes it: the new revision has no intent until the Coach session records one', async () => {
  const w = world();
  const first = await rec(w);
  w.put('plans/' + PLAN, plan(12));
  w.put(RC + 'autoCohortRenewalControl', release());
  assert.deepEqual(await consume(w), { status: 'NO_INTENT', reason: 'NO_INTENT_FOR_CURRENT_PLAN_REVISION' });
  const second = await rec(w);
  assert.notEqual(second.intentId, first.intentId, 'a different revision is a different intent');
  assert.equal(w.st.docs[I.INTENTS + first.intentId].status, 'SUPERSEDED', 'T1137: the stale one is explicitly SUPERSEDED, and it can never match the live revision again');
});

test('attempts are bounded and a consumed intent is never run twice', async () => {
  const w = world();
  const { intentId } = await rec(w);
  w.put(RC + 'autoCohortRenewalControl', release());
  // the cohort document is absent here, so the coordinator step fails after the claim: the intent returns to PENDING with the reason
  for (let i = 1; i <= I.MAX_ATTEMPTS; i++) {
    const out = await consume(w);
    assert.equal(out.status, 'FAILED'); assert.match(out.reason, /INTENT_COHORT_NOT_READY/);
    assert.equal(w.st.docs[I.INTENTS + intentId].attempts, i);
    assert.equal(w.st.docs[I.INTENTS + intentId].status, 'PENDING');
  }
  assert.deepEqual(await consume(w), { status: 'REJECTED', reason: 'INTENT_ATTEMPTS_EXHAUSTED' });
  w.put(I.INTENTS + intentId, { ...w.st.docs[I.INTENTS + intentId], status: 'CONSUMED', operationId: 'v2-activation-x' });
  assert.deepEqual(await consume(w), { status: 'ALREADY_CONSUMED', intentId, operationId: 'v2-activation-x' });
});

test('T1163 the new authority modules are required ONLY by the staging-gated routes: no executor verb, workflow, scheduler, Coach/Client page or production route loads them', () => {
  const fs = require('node:fs'), path = require('node:path');
  const roots = ['api', 'scripts', '.github', 'vdsen-coach.html', 'vdsen-cliente.html', 'vercel.json'];
  const hits = [];
  const walk = (p) => { if (!fs.existsSync(p)) return; const s = fs.statSync(p); if (s.isDirectory()) { if (!/node_modules|\.git$/.test(p)) fs.readdirSync(p).forEach((f) => walk(path.join(p, f))); }
    else if (/\.(js|cjs|html|yml|json)$/.test(p) && !/[\\/]scripts[\\/]pilot[\\/](activation-intent|evidence-catchup)\.cjs$/.test(p) && /require\([^)]*(activation-intent|evidence-catchup)/.test(fs.readFileSync(p, 'utf8'))) hits.push(path.relative('.', p).replace(/\\/g, '/')); };
  roots.forEach(walk);
  assert.deepEqual(hits, ['api/_stagingAuthorityRoutes.js']);
  const trigger = fs.readFileSync('api/autonomous-progression-trigger.js', 'utf8');
  assert.match(trigger, /stagingGate\.enabled && operationalAuthority/, 'constructed only when the gate is open');
  assert.match(trigger, /deps\.stagingAuthority\.enabled !== true\) return send\(404/, 'closed gate answers 404');
});

test('T1137 a new plan revision supersedes the old pending intent; the old one can never activate the new plan', async () => {
  const w = world(); const rec = () => I.recordActivationIntent({ db: w.db, verifyIdToken: verify, idToken: 'coach-tok', coachId: COACH, cohortId: COHORT, activation: w.activation(), runtime: RUNTIME, clock: w.clock });
  const first = await rec();
  w.put('plans/' + PLAN, { ...plan(8) }); // the Coach edited the plan: new revision and hash
  const second = await rec();
  assert.notEqual(first.intentId, second.intentId);
  assert.equal(w.st.docs[INT + first.intentId].status, 'SUPERSEDED');
  assert.equal(w.st.docs[INT + second.intentId].status, 'PENDING');
  assert.equal(I.intentState({ intent: w.st.docs[INT + first.intentId], now: w.st.now }), 'SUPERSEDED');
  assert.equal(I.intentState({ intent: w.st.docs[INT + second.intentId], now: w.st.now }), 'INTENT_VALIDATED');
});
test('T1137 the nine derived states', () => {
  const base = { status: 'PENDING', revoked: false, attempts: 0, validatedAt: 'x', expiresAt: '2026-12-20T00:00:00.000Z', planRevision: 'r1', planContentHash: 'h1' };
  const now = Date.parse('2026-12-19T00:00:00.000Z'), S = (over, ctx) => I.intentState({ intent: { ...base, ...over }, now, ...ctx });
  assert.equal(S({ validatedAt: undefined }), 'INTENT_REGISTERED');
  assert.equal(S({}), 'INTENT_VALIDATED');
  assert.equal(S({}, { stopOpenNow: false }), 'WAITING_FOR_AUTHORITY');
  assert.equal(S({}, { stopOpenNow: true }), 'ELIGIBLE');
  assert.equal(S({ status: 'CONSUMED' }, { integrationActive: true }), 'ACTIVE');
  assert.equal(S({ status: 'REVOKED', revoked: true }), 'REVOKED');
  assert.equal(S({ expiresAt: '2026-12-18T00:00:00.000Z' }), 'EXPIRED');
  assert.equal(S({}, { live: { planRevision: 'r2', planContentHash: 'h1' } }), 'SUPERSEDED');
  assert.equal(S({ attempts: 3 }), 'BLOCKED');
  assert.equal(I.intentState({}), null);
});
test('T1139 pending intents are consumed in bulk only when authority is open; "not now" keeps them', async () => {
  const w = world(); const rec = await I.recordActivationIntent({ db: w.db, verifyIdToken: verify, idToken: 'coach-tok', coachId: COACH, cohortId: COHORT, activation: w.activation(), runtime: RUNTIME, clock: w.clock });
  const closed = await I.consumePendingIntents({ db: w.db, runtime: RUNTIME, clock: w.clock });
  assert.deepEqual(closed.results.map((r) => [r.intentId, r.status]), [[rec.intentId, 'NOT_NOW']]);
  assert.equal(w.st.docs[INT + rec.intentId].status, 'PENDING', 'a "not now" does not burn the intent');
  assert.equal(w.st.docs[INT + rec.intentId].attempts, 0);
});

// ── T1137–T1140: the staging-gated routes ──────────────────────────────────────────────────────────────────────────────────────────────────────────
const R = require('../api/_stagingAuthorityRoutes.js');
const resOf = () => { const r = { code: null, body: null, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; } }; return r; };
const reqOf = (token, body) => ({ method: 'POST', query: { action: 'activation-intent' }, headers: token ? { authorization: 'Bearer ' + token } : {}, body });
test('T1163 the gate opens only for the staging project WITH the flag; production configuration can never open it', () => {
  const g = (env, appProjectId) => R.stagingAuthorityGate({ env, appProjectId }).enabled;
  assert.equal(g({ VDSEN_STAGING_AUTHORITY_ROUTES: 'true' }, 'vdsen-ecosistema-staging'), true);
  assert.equal(g({}, 'vdsen-ecosistema-staging'), false, 'flag off');
  assert.equal(g({ VDSEN_STAGING_AUTHORITY_ROUTES: 'true' }, 'vdsen-ecosistema'), false, 'production project, flag on');
  assert.equal(g({ VDSEN_STAGING_AUTHORITY_ROUTES: 'true' }, undefined), false);
  assert.equal(g({ VDSEN_STAGING_AUTHORITY_ROUTES: 'true' }, 'demo-other'), false);
  assert.equal(g({ VDSEN_STAGING_AUTHORITY_ROUTES: 'true', FIREBASE_PROJECT_ID: 'vdsen-ecosistema' }, 'vdsen-ecosistema-staging'), false, 'env says production');
  assert.equal(g({ VDSEN_STAGING_AUTHORITY_ROUTES: 'yes' }, 'vdsen-ecosistema-staging'), false);
});
test('T1137 closed gate: the route is indistinguishable from absent (404) and does nothing', async () => {
  const w = world(); const routes = R.createStagingAuthorityRoutes({ db: w.db, verifyIdToken: verify, runtime: RUNTIME, clock: w.clock, gate: { enabled: false } });
  const res = resOf(); await routes.handleIntent(reqOf('coach-tok', { op: 'record', cohortId: COHORT, activation: w.activation() }), res);
  assert.equal(res.code, 404); assert.equal(Object.keys(w.st.docs).some((p) => p.startsWith(INT)), false);
  assert.equal(await routes.beforeSweep(), null);
});
test('T1138 open gate: Coach records, the athlete account cannot, the body cannot name another actor, revocation is the owner\'s', async () => {
  const w = world(); const verifyBoth = async (t) => (t === 'athlete-tok' ? { uid: CLIENT } : verify(t));
  const routes = R.createStagingAuthorityRoutes({ db: w.db, verifyIdToken: verifyBoth, runtime: RUNTIME, clock: w.clock, gate: { enabled: true } });
  const call = async (token, body) => { const res = resOf(); await routes.handleIntent(reqOf(token, body), res); return res; };
  assert.equal((await call(null, { op: 'record' })).code, 401);
  assert.equal((await call('bad', { op: 'record' })).code, 401);
  const asAthlete = await call('athlete-tok', { op: 'record', cohortId: COHORT, activation: w.activation(), coachId: COACH });
  assert.equal(asAthlete.code, 409, 'a client account cannot grant authority, even naming the Coach in the body');
  assert.equal(Object.keys(w.st.docs).some((p) => p.startsWith(INT)), false);
  const ok = await call('coach-tok', { op: 'record', cohortId: COHORT, activation: w.activation(), coachId: 'someone-else' });
  assert.equal(ok.code, 200); assert.equal(ok.body.status, 'RECORDED');
  assert.equal(w.st.docs[INT + ok.body.intentId].coachId, COACH, 'actor is the verified uid');
  assert.equal((await call('athlete-tok', { op: 'revoke', intentId: ok.body.intentId })).code, 409);
  assert.equal(w.st.docs[INT + ok.body.intentId].status, 'PENDING');
  assert.equal((await call('coach-tok', { op: 'revoke', intentId: ok.body.intentId })).body.status, 'REVOKED');
  assert.equal((await call('coach-tok', { op: 'nonsense' })).code, 400);
});
test('T1139 beforeSweep consumes pending intents (counts only) and a revoked/stale one is never activated', async () => {
  const w = world(); const routes = R.createStagingAuthorityRoutes({ db: w.db, verifyIdToken: verify, runtime: RUNTIME, clock: w.clock, gate: { enabled: true } });
  const res = resOf(); await routes.handleIntent(reqOf('coach-tok', { op: 'record', cohortId: COHORT, activation: w.activation() }), res);
  assert.deepEqual(await routes.beforeSweep(), { intents: 1, activated: 0, reasons: { STOP_ACTIVE_OR_OUT_OF_RELEASE_SCOPE: 1 } }, 'STOP is active: nothing activates, the intent is kept (with its reason code)');
  assert.equal(w.st.docs[INT + res.body.intentId].status, 'PENDING');
  const rv = resOf(); await routes.handleIntent(reqOf('coach-tok', { op: 'revoke', intentId: res.body.intentId }), rv);
  assert.deepEqual(await routes.beforeSweep(), { intents: 0, activated: 0, reasons: {} }, 'revoked intents are not even candidates');
});

test('T1137 through the real trigger handler: no staging authority → 404 for the intent route; with it → routed; the sweep path stays authenticated by the cron secret', async () => {
  const trigger = require('../api/autonomous-progression-trigger.js');
  const w = world(); const log = () => {};
  const closed = trigger.makeHandler({ db: w.db, verifyIdToken: verify, log, clock: w.clock });
  let res = resOf(); await closed(reqOf('coach-tok', { op: 'record', cohortId: COHORT, activation: w.activation() }), res);
  assert.equal(res.code, 404);
  const routes = R.createStagingAuthorityRoutes({ db: w.db, verifyIdToken: verify, runtime: RUNTIME, clock: w.clock, gate: { enabled: true } });
  const open = trigger.makeHandler({ db: w.db, verifyIdToken: verify, log, clock: w.clock, cronSecret: 'secret-xyz', stagingAuthority: routes });
  res = resOf(); await open(reqOf('coach-tok', { op: 'record', cohortId: COHORT, activation: w.activation() }), res);
  assert.equal(res.code, 200); assert.equal(res.body.status, 'RECORDED');
  const sweepRes = resOf(); await open({ method: 'GET', query: {}, headers: { authorization: 'Bearer wrong' } }, sweepRes);
  assert.equal(sweepRes.code, 401, 'beforeSweep never runs without the cron secret');
  assert.equal(w.st.docs[INT + res.body.intentId].attempts, 0);
});
