'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { fixture, fakeDb } = require('./helpers/t890-v2-fence-fixture');
const { makeHandler } = require('../api/autonomous-progression-trigger');
const { createV2Request, verifyV2ActivationDispatch } = require('../scripts/pilot/renewal-fence-v2.cjs');

const uid = 'synthetic-athlete', planA = 'plan', planB = 'plan-next';
const lockPath = 'releaseControl/numericPilotGlobalLock';
const ledgerPrefix = 'releaseControl/numericPilot/operations/';
const pilotScope = { schema: 'vdsen-auto-renewal-pilot-scope-v1', uid, planId: planA, cohortId: 'cohort-01',
  operationId: 'synthetic-pilot-01', startsAt: '2026-01-01T00:00:00Z', expiresAt: '2026-01-02T00:00:00Z' };
const pilotAuthPath = 'releaseControl/numericPilot/pilotAuthorizations/' + pilotScope.operationId;

function activateB(docs) {
  docs['clients/' + uid].activePlanId = planB;
  docs['logs/' + uid] = { ...docs['logs/' + uid], planId: planB };
}

function setup({ beforeRequest, beforeCommit, afterCommit, beforeSend, discoverNewClient = false, pilot = false } = {}) {
  const { docs, input } = fixture();
  docs['clients/' + uid] = docs['clients/client'];
  delete docs['clients/client'];
  docs['plans/' + planA].clientId = uid;
  docs['plans/' + planA].updatedAt = '2026-01-01T10:00:00Z';
  docs['plans/' + planB] = structuredClone(docs['plans/' + planA]);
  docs['logs/' + uid] = structuredClone(docs['logs/client']);
  docs['logs/' + uid + '/mesos/' + planA] = structuredClone(docs['logs/client/mesos/plan']);
  docs['logs/' + uid + '/mesos/' + planB] = { ...docs['logs/' + uid], planId: planB };
  docs['logs/' + uid + '/mesos/historical'] = { planId: 'historical', entries: { previous: { done: true } } };
  docs['releaseControl/autonomousProgression_cohort_cohort-01'].expiresAt = '2026-01-02T00:00:00Z';
  delete docs[lockPath];
  const initial = structuredClone(docs);
  if (beforeRequest) beforeRequest(initial);
  let aborts = 0;
  const db = fakeDb(initial, beforeCommit);
  const collection = path => ({ doc: id => {
    const fullPath = path + '/' + id;
    return { collection: child => collection(fullPath + '/' + child), get: async () => ({
      exists: Object.hasOwn(docs, fullPath), data: () => structuredClone(docs[fullPath]),
      updateTime: { seconds: 100, nanoseconds: 0 },
    }) };
  } });
  const dispatched = [], clock = () => new Date(now).toISOString();
  let now = input.clock();
  const handler = makeHandler({
    db: { ...db, collection, async runTransaction(run) {
      for (;;) {
        try { return await db.runTransaction(run); }
        catch (err) {
          if (err.message !== 'ABORTED' || aborts >= 2) throw err;
          aborts++;
        }
      }
    } },
    verifyIdToken: async () => ({ uid: 'coach' }),
    commercialRoster: { schema: 'vdsen-commercial-roster-v1', firebaseProject: 'vdsen-ecosistema',
      activeUids: [discoverNewClient ? 'other-roster-client' : uid], inactiveUids: [] },
    clock, runtimeSha: input.windows[0].runtimeSha, singleCoachDynamicOnboarding: true,
    autoRenewalEnabled: true, autoRenewalMode: pilot ? 'pilot' : 'general', pilotScope: pilot ? pilotScope : null, log() {},
    createV2Request: async (txDb, args) => {
      const result = await createV2Request(txDb, args);
      if (afterCommit && result.status === 'REQUESTED') afterCommit(db.docs);
      return result;
    },
    dispatchRenewalWorkflow: async (receipt, guard) => {
      if (beforeSend) beforeSend(db.docs);
      const reason = await guard();
      if (reason) return { ok: false, errorCode: reason };
      dispatched.push(receipt);
      return { ok: true };
    },
  });
  return { initial, db, dispatched, aborts: () => aborts, advance: () => { now += 2000; }, async request() {
    const response = { setHeader() {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
    await handler({ method: 'POST', query: { action: 'plan-activation-sync' }, headers: { authorization: 'Bearer synthetic' },
      body: { clientId: uid, planId: planA } }, response);
    return response;
  } };
}

function assertCommitted(s, response) {
  assert.equal(response.code, 202);
  assert.equal(response.body.workflowDispatched, true);
  assert.equal(s.dispatched.length, 1);
  const [sent] = s.dispatched;
  const op = s.db.docs[ledgerPrefix + response.body.operationId], window = op.windows[uid];
  assert.deepEqual([sent.clientId, sent.planId, sent.operationId, sent.planRevision, sent.planContentHash, sent.pidsHash,
    sent.coachUid, sent.cohortId, sent.runtimeSha, sent.fenceGeneration],
  [uid, planA, window.operationId, op.activation.planRevision, window.planContentHash, window.pidsHash,
    op.coachUid, op.cohortId, op.runtimeSha, op.fenceGeneration]);
  assert.equal(response.body.planId, window.planId);
  assert.equal(s.db.docs[lockPath].activeOperationId, sent.operationId);
  assert.deepEqual(s.db.docs, { ...s.initial, [ledgerPrefix + sent.operationId]: op, [lockPath]: s.db.docs[lockPath] });
}

test('V2 activation and new-client onboarding dispatch only the transaction receipt', async () => {
  for (const discoverNewClient of [false, true]) {
    const s = setup({ discoverNewClient });
    const reply = await s.request();
    assertCommitted(s, reply);
    assert.equal(reply.body.dynamicOnboarded, discoverNewClient);
  }
});

for (const [name, mutate, error] of [
  ['active plan changed', activateB, 'ACTIVE_PLAN_MISMATCH'],
  ['prescription changed under the same plan ID', docs => { docs['plans/' + planA].weeks = 2; }, 'PLAN_EVIDENCE_MISMATCH'],
]) {
  test('V2 rejects a concurrent ' + name + ' without a ledger, lock or dispatch', async () => {
    const s = setup({ beforeRequest: mutate });
    const reply = await s.request();
    assert.equal(reply.code, 409);
    assert.equal(reply.body.errorCode, error);
    assert.equal(s.dispatched.length, 0);
    assert.deepEqual(s.db.docs, s.initial);
  });
}

test('V2 duplicates across transaction retries and different request clocks dispatch once', async () => {
  const s = setup();
  const replies = await Promise.all([s.request(), s.request()]);
  const first = replies.find(r => r.body.workflowDispatched === true);
  assertCommitted(s, first);
  s.advance();
  replies.push(await s.request());
  assert.ok(replies.every(r => r.code === 202 && r.body.operationId === first.body.operationId));
  assert.equal(replies.filter(r => r.body.alreadyInProgress).length, 2);
  assert.equal(s.dispatched.length, 1);
});

test('V2 retries a conflicted transaction without duplicating its external dispatch', async () => {
  let conflict = true;
  const s = setup({ beforeCommit({ versions }) {
    if (!conflict) return;
    conflict = false;
    versions['clients/' + uid]++;
  } });
  assertCommitted(s, await s.request());
  assert.equal(s.aborts(), 1);
});

test('V2 rejects a plan changed during a Firestore retry with no partial writes', async () => {
  let conflict = true;
  const s = setup({ beforeCommit({ docs, versions }) {
    if (!conflict) return;
    conflict = false;
    activateB(docs);
    versions['clients/' + uid]++;
  } });
  const reply = await s.request(), expected = structuredClone(s.initial);
  activateB(expected);
  assert.equal(s.aborts(), 1);
  assert.equal(reply.code, 409);
  assert.equal(reply.body.errorCode, 'ACTIVE_PLAN_MISMATCH');
  assert.equal(s.dispatched.length, 0);
  assert.deepEqual(s.db.docs, expected);
});

test('V2 rejects a revision-only change during a Firestore retry', async () => {
  let conflict = true;
  const s = setup({ beforeCommit({ versions }) {
    if (!conflict) return;
    conflict = false;
    versions['plans/' + planA]++;
  } });
  const reply = await s.request();
  assert.equal(s.aborts(), 1);
  assert.equal(reply.code, 409);
  assert.equal(reply.body.errorCode, 'PLAN_EVIDENCE_MISMATCH');
  assert.equal(s.dispatched.length, 0);
  assert.deepEqual(s.db.docs, s.initial);
});

test('V2 rejects a pilot authorization consumed before its operation is registered', async () => {
  const s = setup({ pilot: true, beforeRequest(docs) {
    docs[pilotAuthPath] = { uid, planId: planA, cohortId: pilotScope.cohortId, consumed: true };
  } });
  const reply = await s.request();
  assert.equal(reply.code, 409);
  assert.equal(reply.body.errorCode, 'AUTHORIZATION_BINDING_MISMATCH');
  assert.equal(s.dispatched.length, 0);
  assert.deepEqual(s.db.docs, s.initial);
});

for (const hook of ['afterCommit', 'beforeSend']) {
  test('V2 rejects a plan changed at ' + hook + ' and releases only its owned lock', async () => {
    const s = setup({ [hook]: activateB });
    const reply = await s.request(), op = s.db.docs[ledgerPrefix + reply.body.operationId];
    assert.equal(reply.code, 409);
    assert.equal(reply.body.errorCode, 'ACTIVE_PLAN_MISMATCH');
    assert.equal(s.dispatched.length, 0);
    assert.equal(op.windows[uid].planId, planA);
    assert.equal(op.status, 'FAILED');
    assert.equal(op.scope.enabled, false);
    assert.equal(s.db.docs[lockPath].status, 'IDLE');
    assert.equal(s.db.docs[lockPath].activeOperationId, null);
    const expected = structuredClone(s.initial);
    activateB(expected);
    assert.deepEqual(s.db.docs, { ...expected, [ledgerPrefix + reply.body.operationId]: op, [lockPath]: s.db.docs[lockPath] });
  });
}

test('V2 consumer rejects late plan drift even when a dispatch was already accepted', async () => {
  const s = setup();
  assertCommitted(s, await s.request());
  activateB(s.db.docs);
  const before = structuredClone(s.db.docs);
  await assert.rejects(verifyV2ActivationDispatch(s.db, s.dispatched[0], () => fixture().input.clock()), /ACTIVE_PLAN_MISMATCH/);
  assert.deepEqual(s.db.docs, before);
});
