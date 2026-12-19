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
  const tx = { get: async (r) => snap(r.path), create: (r, v) => { assert.equal(st.docs[r.path], undefined, 'ALREADY_EXISTS'); put(r.path, v); }, update: (r, v) => put(r.path, { ...st.docs[r.path], ...v }), set: (r, v) => put(r.path, v) };
  const db = { doc: ref, runTransaction: async (fn) => fn(tx) };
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
  assert.equal(w.st.docs[I.INTENTS + first.intentId].status, 'PENDING', 'the stale one stays unusable: it can never match the live revision again');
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

test('the module is not wired: no executor verb, workflow, route or scheduler references it', () => {
  const fs = require('node:fs'), path = require('node:path');
  const roots = ['api', 'scripts', '.github', 'vdsen-coach.html', 'vdsen-cliente.html', 'vercel.json'];
  const hits = [];
  const walk = (p) => { if (!fs.existsSync(p)) return; const s = fs.statSync(p); if (s.isDirectory()) { if (!/node_modules|\.git$/.test(p)) fs.readdirSync(p).forEach((f) => walk(path.join(p, f))); } else if (/\.(js|cjs|html|yml|json)$/.test(p) && !p.endsWith('activation-intent.cjs') && !p.endsWith('evidence-catchup.cjs') && /activation-intent|activationIntent|evidence-catchup|catchUpCohortEvidence/.test(fs.readFileSync(p, 'utf8'))) hits.push(p); };
  roots.forEach(walk);
  assert.deepEqual(hits, [], 'inert until an independent authorization connects it');
});
