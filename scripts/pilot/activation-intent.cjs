'use strict';
// T1115/T1116/T1137–T1140 — wired ONLY behind the staging gate (api/_stagingAuthorityRoutes.js); NOT reachable from any production route, workflow, executor verb or scheduler.
//
// Problem: activating a plan needs the Coach's identity and an open STOP at the same instant. A plan activated while STOP is active ends as
// "pending"; when authority opens later (a temporary window) somebody has to press "Recuperar integración" with a live Coach session.
//
// Contract implemented here (alternative E = C + D):
//   1. recordActivationIntent: while the Coach is signed in (the same moment the Coach activates or edits the plan), the server verifies the Coach's
//      token and persists a narrowly bound, expiring, revocable INTENT. It needs no open STOP, writes no fence, changes no plan, grants nothing.
//   2. consumeActivationIntent: when authority is open for the cohort, a server process activates exactly the intents that are still current, through
//      the SAME coordinator (grant from the owner's standing policy, coverage proof, STOP/lock/runtime checks, ledger, single-use receipt). The identity
//      is the Coach's, recorded by their verified session; nothing impersonates a Coach session or mints a Firebase token (the coordinator receives a
//      one-call opaque nonce that only this module can validate, valid only for the intent being consumed).
// An intent is bound to: owner, client, plan, plan revision, prescription hash, PID hash, cohort, runtime and deployment. Any change to the plan, the
// client, the membership policy, the runtime or the STOP makes it unusable. It can only be consumed once.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const C = require('../../api/_numericPilotContract.js');
const eligibility = require('../../api/_clientEligibility.js');
const { stopOpen } = require('../../api/_stopControl.js');
const { createOperationalActivationCoordinator } = require('./operational-renewal-v2.cjs');

const ROOT = 'releaseControl/';
const INTENTS = ROOT + 'numericPilot/activationIntents/';
const POLICY = ROOT + 'numericPilot/operationalPolicies/';
const ID = /^[A-Za-z0-9_-]{1,80}$/;
const COHORT = /^cohort-(0[1-9]|10)$/;
const SHA = /^[a-f0-9]{40}$/;
const MAX_TTL_MS = 7 * 24 * 3600 * 1000;
const MAX_ATTEMPTS = 3;
const data = (snap) => (snap && snap.exists === true ? snap.data() : null);

const intentIdOf = ({ coachId, clientId, planId, planRevision }) =>
  'ai_' + crypto.createHash('sha256').update([coachId, clientId, planId, planRevision].join('|')).digest('hex').slice(0, 40);

function assertPolicyCovers(policy, { coachId, cohortId, clientId, now }) {
  const scope = policy && policy.cohorts && Object.hasOwn(policy.cohorts, cohortId) ? policy.cohorts[cohortId] : null;
  assert.ok(policy && policy.schema === 'vdsen-operational-policy-v1' && policy.status === 'APPROVED' && policy.revoked === false &&
    policy.coachId === coachId && Date.parse(policy.startsAt) <= now && now < Date.parse(policy.expiresAt) &&
    scope && scope.enabled === true && Array.isArray(scope.clientIds) && scope.clientIds.includes(clientId), 'INTENT_POLICY_DENIED');
}

async function livePlan(tx, db, { coachId, clientId, planId }) {
  const [clientSnap, planSnap] = await Promise.all([tx.get(db.doc('clients/' + clientId)), tx.get(db.doc('plans/' + planId))]);
  const client = data(clientSnap), plan = data(planSnap), planRevision = C.snapshotVersion(planSnap);
  assert.ok(client && plan && planRevision && client.coachId === coachId && client.activePlanId === planId &&
    plan.clientId === clientId && plan.coachId === coachId &&
    eligibility.isClientStatusValid(client) && eligibility.isPlanStatusValid(plan, client), 'INTENT_PLAN_NOT_ACTIVE');
  return { plan, planRevision, planContentHash: C.computeTrainingPrescriptionHash(plan) };
}

// 1. Recorded under a live Coach session. It never requires an open STOP.
async function recordActivationIntent({ db, verifyIdToken, idToken, coachId, cohortId, activation, runtime, clock = Date.now, ttlMs = 24 * 3600 * 1000 }) {
  assert.ok(typeof idToken === 'string' && idToken && ID.test(coachId || ''), 'INTENT_REQUEST_INVALID');
  assert.equal((await verifyIdToken(idToken))?.uid, coachId, 'INTENT_ACTOR_INVALID');
  assert.ok(COHORT.test(cohortId || '') && activation && ID.test(activation.clientId || '') && ID.test(activation.planId || '') &&
    SHA.test(runtime?.sha || '') && /^dpl_[A-Za-z0-9]+$/.test(runtime?.deploymentId || '') &&
    Number.isSafeInteger(ttlMs) && ttlMs > 0 && ttlMs <= MAX_TTL_MS, 'INTENT_REQUEST_INVALID');
  return db.runTransaction(async (tx) => {
    const now = clock();
    const policy = data(await tx.get(db.doc(POLICY + coachId)));
    assertPolicyCovers(policy, { coachId, cohortId, clientId: activation.clientId, now });
    const live = await livePlan(tx, db, { coachId, clientId: activation.clientId, planId: activation.planId });
    assert.ok(live.planRevision === activation.planRevision && live.planContentHash === activation.planContentHash &&
      typeof activation.pidsHash === 'string' && /^[a-f0-9]{64}$/.test(activation.pidsHash), 'INTENT_ACTIVATION_NOT_CURRENT');
    const intentId = intentIdOf({ coachId, clientId: activation.clientId, planId: activation.planId, planRevision: live.planRevision });
    const ref = db.doc(INTENTS + intentId);
    const existing = data(await tx.get(ref));
    const control = data(await tx.get(db.doc(ROOT + 'autoCohortRenewalControl')));
    const cohortDoc = data(await tx.get(db.doc(ROOT + 'numericPilot_cohort_' + cohortId)));
    // Anything still PENDING for this client with another plan/revision is replaced: an old intent is never reused for a new plan (T1137).
    const stale = typeof db.collection === 'function' ? await tx.get(db.collection(INTENTS).where('clientId', '==', activation.clientId).where('status', '==', 'PENDING')) : null;
    if (existing) {
      assert.ok(existing.coachId === coachId && existing.planContentHash === live.planContentHash && existing.pidsHash === activation.pidsHash &&
        existing.cohortId === cohortId, 'INTENT_IDENTITY_CONFLICT');
      return { status: existing.status === 'CONSUMED' ? 'ALREADY_CONSUMED' : 'ALREADY_RECORDED', intentId };
    }
    if (stale) stale.docs.forEach((d) => { if (d.id !== intentId) tx.update(d.ref, { status: 'SUPERSEDED', supersededBy: intentId, supersededAt: new Date(now).toISOString() }); });
    tx.create(ref, {
      schema: 'vdsen-activation-intent-v1', intentId, status: 'PENDING', revoked: false, attempts: 0,
      validatedAt: new Date(now).toISOString(),
      stopEpochAtRecord: Number.isSafeInteger(control && control.stopEpoch) ? control.stopEpoch : null,
      cohortGenerationAtRecord: Number.isSafeInteger(cohortDoc && cohortDoc.fenceGeneration) ? cohortDoc.fenceGeneration : null,
      coachId, requesterUid: coachId, clientId: activation.clientId, planId: activation.planId, planRevision: live.planRevision,
      planContentHash: live.planContentHash, pidsHash: activation.pidsHash, cohortId, runtimeSha: runtime.sha, deploymentId: runtime.deploymentId,
      recordedAt: new Date(now).toISOString(), expiresAt: new Date(Math.min(now + ttlMs, Date.parse(policy.expiresAt))).toISOString(),
      numericApplyAuthorized: false,
    });
    return { status: 'RECORDED', intentId };
  });
}

// Revocation by the Coach (verified) or by the owner's tooling; a consumed intent cannot be revoked (its operation has its own revocation).
async function revokeActivationIntent({ db, verifyIdToken, idToken, coachId, intentId, clock = Date.now }) {
  assert.equal((await verifyIdToken(idToken))?.uid, coachId, 'INTENT_ACTOR_INVALID');
  return db.runTransaction(async (tx) => {
    const ref = db.doc(INTENTS + intentId);
    const intent = data(await tx.get(ref));
    assert.ok(intent && intent.coachId === coachId, 'INTENT_NOT_FOUND');
    if (intent.status === 'CONSUMED') return { status: 'ALREADY_CONSUMED', intentId };
    tx.update(ref, { revoked: true, status: 'REVOKED', revokedAt: new Date(clock()).toISOString() });
    return { status: 'REVOKED', intentId };
  });
}

// 2. Consumed only when authority is open for the intent's cohort. Returns a reason, never throws for "not now" conditions.
async function consumeActivationIntent({ db, clientId, runtime, clock = Date.now }) {
  assert.ok(ID.test(clientId || '') && SHA.test(runtime?.sha || '') && /^dpl_[A-Za-z0-9]+$/.test(runtime?.deploymentId || ''), 'INTENT_REQUEST_INVALID');
  const client = data(await db.doc('clients/' + clientId).get());
  if (!client || !ID.test(client.activePlanId || '') || !ID.test(client.coachId || '')) return { status: 'NO_INTENT', reason: 'CLIENT_NOT_ACTIVE' };
  const coachId = client.coachId, planId = client.activePlanId;
  const planSnap = await db.doc('plans/' + planId).get();
  const planRevision = C.snapshotVersion(planSnap);
  if (!planRevision) return { status: 'NO_INTENT', reason: 'PLAN_UNAVAILABLE' };
  const intentId = intentIdOf({ coachId, clientId, planId, planRevision });
  const ref = db.doc(INTENTS + intentId);

  // Phase 1 (transaction): validate everything and claim the intent for this attempt.
  const claim = await db.runTransaction(async (tx) => {
    const now = clock();
    const [intentSnap, stopSnap, runtimeSnap, policySnap] = await Promise.all([
      tx.get(ref), tx.get(db.doc(ROOT + 'autoCohortRenewalControl')), tx.get(db.doc(ROOT + 'numericOperationalRuntime')), tx.get(db.doc(POLICY + coachId)),
    ]);
    const cohortLive = intentSnap.exists ? data(await tx.get(db.doc(ROOT + 'numericPilot_cohort_' + intentSnap.data().cohortId))) : null;
    const intent = data(intentSnap);
    if (!intent) return { status: 'NO_INTENT', reason: 'NO_INTENT_FOR_CURRENT_PLAN_REVISION' };
    if (intent.status === 'CONSUMED') return { status: 'ALREADY_CONSUMED', intentId, operationId: intent.operationId || null };
    if (intent.status === 'SUPERSEDED') return { status: 'REJECTED', reason: 'INTENT_SUPERSEDED' };
    if (intent.revoked === true || intent.status === 'REVOKED') return { status: 'REJECTED', reason: 'INTENT_REVOKED' };
    if (!(now < Date.parse(intent.expiresAt))) return { status: 'REJECTED', reason: 'INTENT_EXPIRED' };
    if (intent.attempts >= MAX_ATTEMPTS) return { status: 'REJECTED', reason: 'INTENT_ATTEMPTS_EXHAUSTED' };
    if (intent.runtimeSha !== runtime.sha || intent.deploymentId !== runtime.deploymentId) return { status: 'REJECTED', reason: 'INTENT_RUNTIME_CHANGED' };
    if (Number.isSafeInteger(intent.cohortGenerationAtRecord) && Number.isSafeInteger(cohortLive && cohortLive.fenceGeneration) && cohortLive.fenceGeneration < intent.cohortGenerationAtRecord) return { status: 'REJECTED', reason: 'COHORT_GENERATION_REGRESSED' };
    if (Number.isSafeInteger(intent.stopEpochAtRecord) && Number.isSafeInteger(data(stopSnap) && data(stopSnap).stopEpoch) && data(stopSnap).stopEpoch < intent.stopEpochAtRecord) return { status: 'REJECTED', reason: 'STOP_EPOCH_REGRESSED' };
    const rt = data(runtimeSnap);
    if (!rt || rt.enabled !== true || rt.runtimeSha !== runtime.sha || rt.deploymentId !== runtime.deploymentId) return { status: 'REJECTED', reason: 'RUNTIME_NOT_APPROVED' };
    if (!stopOpen(data(stopSnap), now, intent.cohortId, runtime)) return { status: 'NOT_NOW', reason: 'STOP_ACTIVE_OR_OUT_OF_RELEASE_SCOPE' };
    try { assertPolicyCovers(data(policySnap), { coachId, cohortId: intent.cohortId, clientId, now }); } catch (_) { return { status: 'REJECTED', reason: 'POLICY_NO_LONGER_COVERS' }; }
    let live;
    try { live = await livePlan(tx, db, { coachId, clientId, planId }); } catch (_) { return { status: 'REJECTED', reason: 'PLAN_NOT_ACTIVE' }; }
    if (live.planRevision !== intent.planRevision || live.planContentHash !== intent.planContentHash) return { status: 'REJECTED', reason: 'PLAN_CHANGED' };
    tx.update(ref, { status: 'CONSUMING', attempts: intent.attempts + 1, lastAttemptAt: new Date(now).toISOString() });
    return { status: 'CLAIMED', intent };
  });
  if (claim.status !== 'CLAIMED') return claim;

  // Phase 2: the real coordinator. The identity it verifies is the one recorded by the Coach's own session; the nonce is valid for this call only.
  const nonce = 'intent-' + crypto.randomBytes(24).toString('hex');
  const intent = claim.intent;
  const coordinator = createOperationalActivationCoordinator({
    db, runtime, clock, enabled: true,
    verifyIdToken: async (token) => { assert.equal(token, nonce, 'INTENT_NONCE_INVALID'); return { uid: intent.coachId }; },
  });
  try {
    // Same derivation the isolated executor uses for a plain activation: the cohort's own, current, server-held window.
    const numeric = data(await db.doc(ROOT + 'numericPilot_cohort_' + intent.cohortId).get());
    const ids = numeric && numeric.windows && typeof numeric.windows === 'object' ? Object.keys(numeric.windows) : [];
    assert.ok(numeric && ids.length > 0 && ids.includes(clientId), 'INTENT_COHORT_NOT_READY');
    const result = await coordinator({ idToken: nonce, coachId: intent.coachId, cohortId: intent.cohortId, enrollmentOnly: false,
      members: ids.map((uid) => ({ uid })), previousFenceGeneration: numeric.fenceGeneration, startsAt: numeric.startsAt, expiresAt: numeric.expiresAt,
      activation: { clientId, planId, planRevision: intent.planRevision, planContentHash: intent.planContentHash, pidsHash: intent.pidsHash } });
    await db.runTransaction(async (tx) => {
      const cur = data(await tx.get(ref));
      if (cur && cur.status === 'CONSUMING') tx.update(ref, { status: 'CONSUMED', consumedAt: new Date(clock()).toISOString(), operationId: result.operationId || null, activationStatus: result.status || null });
    });
    return { status: 'ACTIVATED', intentId, result };
  } catch (error) {
    await db.runTransaction(async (tx) => {
      const cur = data(await tx.get(ref));
      if (cur && cur.status === 'CONSUMING') tx.update(ref, { status: 'PENDING', lastError: String(error && error.message || error).split('\n')[0].slice(0, 120) });
    });
    return { status: 'FAILED', intentId, reason: String(error && error.message || error).split('\n')[0].slice(0, 120) };
  }
}

// T1137: the nine states an intent can be in, derived (never stored as a second source of truth).
function intentState({ intent, now, live, stopOpenNow, integrationActive } = {}) {
  if (!intent) return null;
  if (intent.revoked === true || intent.status === 'REVOKED') return 'REVOKED';
  if (intent.status === 'SUPERSEDED') return 'SUPERSEDED';
  if (intent.status === 'CONSUMED') return integrationActive === false ? 'EXPIRED' : 'ACTIVE';
  if (Number.isFinite(now) && !(now < Date.parse(intent.expiresAt))) return 'EXPIRED';
  if (live && (live.planRevision !== intent.planRevision || live.planContentHash !== intent.planContentHash)) return 'SUPERSEDED';
  if (intent.attempts >= MAX_ATTEMPTS) return 'BLOCKED';
  if (!intent.validatedAt) return 'INTENT_REGISTERED';
  if (stopOpenNow === true) return 'ELIGIBLE';
  if (stopOpenNow === false) return 'WAITING_FOR_AUTHORITY';
  return 'INTENT_VALIDATED';
}

// T1139: what the server does when authority opens — consume every still-valid pending intent, one at a time, bounded. "Not now" outcomes keep the intent.
async function consumePendingIntents({ db, runtime, clock = Date.now, limit = 25 }) {
  assert.ok(Number.isSafeInteger(limit) && limit > 0 && limit <= 100, 'INTENT_REQUEST_INVALID');
  const snap = await db.collection(INTENTS).where('status', '==', 'PENDING').limit(limit).get();
  const out = [];
  for (const d of snap.docs) {
    const clientId = d.data().clientId;
    try { const r = await consumeActivationIntent({ db, clientId, runtime, clock }); out.push({ intentId: d.id, status: r.status, reason: r.reason || null }); }
    catch (e) { out.push({ intentId: d.id, status: 'FAILED', reason: String(e && e.message || e).split('\n')[0].slice(0, 80) }); }
  }
  return { status: 'DONE', results: out };
}

module.exports = { recordActivationIntent, revokeActivationIntent, consumeActivationIntent, consumePendingIntents, intentState, intentIdOf, INTENTS, MAX_ATTEMPTS };
