'use strict';
const { aliasProvider } = require('./helpers/renewal-alias-provider.cjs');
const assert = require('node:assert/strict');
const test = require('node:test');
const { fixture, fakeDb } = require('./helpers/t890-v2-fence-fixture');
const { makeHandler } = require('../api/autonomous-progression-trigger');
const { computeServedCohortDigestV2, makeStatusHandler } = require('../api/_planActivationSync');
const { createV2Request, verifyV2ActivationDispatch, runProtectedV2RenewWorkflow,
  computeWindowInventoryDigest, v2ActivationRetryId } = require('../scripts/pilot/renewal-fence-v2.cjs');
const { certifyProtectedV2RenewalCoverage } = require('../scripts/pilot/v2-transition-runner.cjs');
const { transitionRenewalDispatch } = require('../scripts/pilot/renewal-dispatch.cjs');

const uid = 'synthetic-athlete', planA = 'plan', planB = 'plan-next';
const coach = 'synthetic-coach';
const lockPath = 'releaseControl/numericPilotGlobalLock';
const ledgerPrefix = 'releaseControl/numericPilot/operations/';
const pilotScope = { schema: 'vdsen-auto-renewal-pilot-scope-v1', uid, planId: planA, cohortId: 'cohort-01',
  operationId: 'synthetic-pilot-01', startsAt: '2026-01-01T00:00:00Z', expiresAt: '2026-01-02T00:00:00Z' };
const pilotAuthPath = 'releaseControl/numericPilot/pilotAuthorizations/' + pilotScope.operationId;

function activateB(docs) {
  docs['clients/' + uid].activePlanId = planB;
  docs['logs/' + uid] = { ...docs['logs/' + uid], planId: planB };
}

function setup({ beforeRequest, beforeCommit, afterCommit, beforeSend, afterSend, configure, dispatchError, servedRuntimeSha,
  discoverNewClient = false, pilot = false } = {}) {
  const { docs, input } = fixture();
  docs['clients/' + uid] = docs['clients/client'];
  delete docs['clients/client'];
  docs['clients/' + uid].coachId = coach;
  docs['coaches/' + coach] = docs['coaches/coach'];
  delete docs['coaches/coach'];
  docs['plans/' + planA].coachId = coach;
  docs['plans/' + planA].clientId = uid;
  docs['plans/' + planA].updatedAt = '2026-01-01T10:00:00Z';
  docs['plans/' + planB] = structuredClone(docs['plans/' + planA]);
  docs['logs/' + uid] = structuredClone(docs['logs/client']);
  docs['logs/' + uid + '/mesos/' + planA] = structuredClone(docs['logs/client/mesos/plan']);
  docs['logs/' + uid + '/mesos/' + planB] = { ...docs['logs/' + uid], planId: planB };
  docs['logs/' + uid + '/mesos/historical'] = { planId: 'historical', entries: { previous: { done: true } } };
  docs['releaseControl/autonomousProgression_cohort_cohort-01'].expiresAt = '2026-01-02T00:00:00Z';
  delete docs[lockPath];
  if (configure) configure(docs, input);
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
  let sendAttempts = 0;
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
    verifyIdToken: async () => ({ uid: coach }),
    commercialRoster: { schema: 'vdsen-commercial-roster-v1', firebaseProject: 'vdsen-ecosistema',
      activeUids: [discoverNewClient ? 'other-roster-client' : uid], inactiveUids: [] },
    clock, runtimeSha: servedRuntimeSha || input.windows[0].runtimeSha, singleCoachDynamicOnboarding: true,
    autoRenewalEnabled: true, autoRenewalMode: pilot ? 'pilot' : 'general',
    pilotScope: pilot === true ? pilotScope : (pilot || null), log() {},
    createV2Request: async (txDb, args) => {
      const result = await createV2Request(txDb, args);
      if (afterCommit && result.status === 'REQUESTED') afterCommit(db.docs);
      return result;
    },
    dispatchRenewalWorkflow: async ({ dispatchAttemptId, ...receipt }, guard) => {
      if (beforeSend) beforeSend(db.docs);
      const reason = await guard({ actor: 'synthetic-renewal[bot]' });
      if (reason) return { ok: false, errorCode: reason };
      sendAttempts++;
      if (dispatchError) return { ok: false, errorCode: dispatchError };
      dispatched.push(receipt);
      if (afterSend) afterSend();
      return { ok: true };
    },
  });
  return { initial, db, dispatched, aborts: () => aborts, sendAttempts: () => sendAttempts, now: () => now,
    advance: (ms = 2000) => { now += ms; }, async request() {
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
  const attemptPath = ledgerPrefix + sent.operationId + '/dispatchAttempts/' + op.dispatchAttemptId;
  const attempt = s.db.docs[attemptPath];
  assert.equal(attempt.state, 'ACCEPTED');
  assert.equal(attempt.generation, sent.fenceGeneration);
  assert.equal(s.db.docs[lockPath].dispatchAttemptId, attempt.id);
  assert.deepEqual(s.db.docs, { ...s.initial, [ledgerPrefix + sent.operationId]: op, [lockPath]: s.db.docs[lockPath],
    [attemptPath]: attempt });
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
    const path = ledgerPrefix + reply.body.operationId + '/dispatchAttempts/' + op.dispatchAttemptId;
    assert.equal(s.db.docs[path].state, 'REJECTED');
    expected[path] = s.db.docs[path];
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

for (const [name, scope, status] of [
  ['window starts earlier', { startsAt: '2026-01-01T01:00:00Z' }, 409],
  ['window ends later', { expiresAt: '2026-01-01T23:59:59Z' }, 409],
  ['authorization not yet effective', { startsAt: '2026-01-01T12:00:01Z' }, 200],
  ['authorization elapsed at the exact boundary', { expiresAt: '2026-01-01T12:00:00Z' }, 200],
]) {
  test('V2 pilot rejects ' + name + ' without writes or dispatch', async () => {
    const s = setup({ pilot: { ...pilotScope, ...scope }, configure(docs) {
      docs['releaseControl/autonomousProgression_cohort_cohort-01'].startsAt = pilotScope.startsAt;
    } });
    const r = await s.request();
    assert.equal(r.code, status);
    if (status === 409) assert.equal(r.body.errorCode, 'AUTHORIZATION_BINDING_MISMATCH');
    assert.equal(r.body.retryable, status === 409 ? false : undefined);
    assert.equal(s.dispatched.length, 0);
    assert.deepEqual(s.db.docs, s.initial);
  });
}

test('V2 pilot accepts equal window boundaries, and a retry remains within the original authorization', async () => {
  let drift = true;
  const s = setup({ pilot: true, afterCommit(docs) {
    if (drift) { drift = false; activateB(docs); }
  }, configure(docs) {
    docs['releaseControl/autonomousProgression_cohort_cohort-01'].startsAt = pilotScope.startsAt;
  } });
  const first = await s.request(), firstPath = ledgerPrefix + first.body.operationId;
  assert.equal(first.code, 409);
  assert.equal(first.body.retryable, true);
  const failed = structuredClone(s.db.docs[firstPath]);
  s.db.docs['clients/' + uid].activePlanId = planA;
  s.db.docs['logs/' + uid].planId = planA;
  const replies = await Promise.all([s.request(), s.request()]);
  const sent = replies.find(r => r.body.workflowDispatched);
  const nextId = v2ActivationRetryId(first.body.operationId);
  assert.equal(sent?.body.operationId, nextId);
  assert.ok(replies.every(r => r.code === 202 && r.body.operationId === nextId));
  assert.equal(s.dispatched.length, 1);
  assert.equal(s.dispatched[0].startsAt, pilotScope.startsAt);
  assert.equal(s.dispatched[0].expiresAt, pilotScope.expiresAt);
  assert.equal(s.db.docs[ledgerPrefix + nextId].activation.requestOperationId, pilotScope.operationId);
  assert.deepEqual(s.db.docs[firstPath], failed);

  const snap = (id, path) => ({ id, ref: { path }, exists: Object.hasOwn(s.db.docs, path), data: () => s.db.docs[path] });
  const collection = path => ({
    doc: id => ({ get: async () => snap(id, path + '/' + id), collection: name => collection(path + '/' + id + '/' + name) }),
    where: field => ({ limit: () => ({ async get() {
      const rows = Object.entries(s.db.docs).filter(([key, op]) => key.startsWith(ledgerPrefix) &&
        field === 'scope.clientIds' && op.scope?.clientIds?.includes(uid));
      return { size: rows.length, docs: rows.map(([key]) => snap(key.slice(ledgerPrefix.length), key)) };
    } }) }),
  });
  const readStatus = makeStatusHandler({ db: { collection }, verifyIdToken: async () => ({ uid: coach }), clock: s.now });
  const response = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  await readStatus({ method: 'GET', headers: { authorization: 'Bearer synthetic' }, query: { clientId: uid } }, response);
  assert.equal(response.code, 200);
  assert.equal(response.body.operationId, nextId);
  assert.equal(response.body.numericApplyAuthorized, false);
  assert.deepEqual(s.db.docs[firstPath], failed);
});

test('V2 retry waits for a successor lock and never writes its record or queue', async () => {
  let drift = true;
  const s = setup({ afterCommit(docs) {
    if (drift) { drift = false; activateB(docs); }
  } });
  const first = await s.request();
  s.db.docs['clients/' + uid].activePlanId = planA;
  s.db.docs['logs/' + uid].planId = planA;
  const successorId = 'synthetic-successor', attemptId = '00000000-0000-4000-8000-000000000001';
  const previous = s.db.docs[ledgerPrefix + first.body.operationId];
  const window = previous.windows[uid], runId = '87', actor = 'synthetic-renewal[bot]';
  s.db.docs[ledgerPrefix + successorId] = { ...previous, operationId: successorId, status: 'REQUESTED',
    fenceGeneration: 3, dispatchAttemptId: attemptId, dispatchPending: false, workflowRunId: runId };
  s.db.docs[ledgerPrefix + successorId + '/dispatchAttempts/' + attemptId] = {
    schema: 'vdsen-renewal-dispatch-v1', id: attemptId, state: 'CLAIMED', actor, runId, version: 2, generation: 3,
    operationId: successorId, coachUid: coach, cohortId: window.cohortId, clientId: uid, planId: window.planId,
    runtimeSha: previous.runtimeSha, mode: 'GENERAL_AUTHORIZED', startsAt: window.startsAt, expiresAt: window.expiresAt,
  };
  s.db.docs[lockPath] = { ...s.db.docs[lockPath], status: 'REQUESTED', activeOperationId: successorId,
    dispatchAttemptId: attemptId, dispatchPending: false, leaseExpiresAt: '2026-01-01T12:10:00Z', version: 3 };
  const locked = structuredClone(s.db.docs);
  const blocked = await s.request();
  assert.equal(blocked.code, 409);
  assert.equal(blocked.body.errorCode, 'CONCURRENT_RENEWAL_IN_PROGRESS');
  assert.equal(blocked.body.retryable, true);
  assert.deepEqual(s.db.docs, locked);
  assert.equal(s.dispatched.length, 0);
  s.advance(11 * 60000);
  const next = await s.request();
  assert.equal(next.code, 202);
  assert.equal(next.body.operationId, v2ActivationRetryId(first.body.operationId));
  assert.deepEqual(s.db.docs[ledgerPrefix + first.body.operationId], locked[ledgerPrefix + first.body.operationId]);
  assert.equal(s.dispatched.length, 1);
});

test('V2 does not offer retry after an ambiguous dispatch exception', async () => {
  const s = setup({ dispatchError: 'GITHUB_DISPATCH_EXCEPTION' });
  const first = await s.request();
  assert.equal(first.code, 502);
  assert.equal(first.body.retryable, false);
  const pending = structuredClone(s.db.docs);
  assert.equal(pending[lockPath].activeOperationId, first.body.operationId);
  const second = await s.request();
  assert.equal(second.code, 202);
  assert.equal(second.body.alreadyInProgress, true);
  assert.equal(second.body.operationId, first.body.operationId);
  s.advance(15 * 60000 + 1000);
  const afterExpiry = await s.request();
  assert.equal(afterExpiry.code, 202);
  assert.equal(afterExpiry.body.alreadyInProgress, true);
  assert.equal(afterExpiry.body.operationId, first.body.operationId);
  assert.deepEqual(s.db.docs, pending);
  assert.equal(s.sendAttempts(), 1);
});

test('V2 keeps the sending attempt when the POST was accepted but ack persistence fails', async () => {
  let failAck = false;
  const s = setup({ afterSend() { failAck = true; }, beforeCommit() {
    if (!failAck) return;
    failAck = false;
    throw new Error('ACK_COMMIT_UNAVAILABLE');
  } });
  const first = await s.request();
  assert.equal(first.code, 502);
  assert.equal(first.body.retryable, false);
  const opPath = ledgerPrefix + first.body.operationId;
  const attemptPath = opPath + '/dispatchAttempts/' + s.db.docs[opPath].dispatchAttemptId;
  assert.equal(s.db.docs[attemptPath].state, 'SENDING');
  s.advance(16 * 60000);
  const pending = structuredClone(s.db.docs);
  const replay = await s.request();
  assert.equal(replay.code, 202);
  assert.equal(replay.body.alreadyInProgress, true);
  assert.equal(s.sendAttempts(), 1);
  assert.deepEqual(s.db.docs, pending);
});

test('V2 protects an expired historical lock against another activation', async () => {
  const priorId = 'historical-v2-operation';
  const s = setup({ configure(docs) {
    docs[ledgerPrefix + priorId] = { bindingVersion: 2, operationId: priorId, status: 'REQUESTED', fenceGeneration: 7 };
    docs[lockPath] = { bindingVersion: 2, activeOperationId: priorId, status: 'REQUESTED', version: 7,
      leaseExpiresAt: '2026-01-01T11:59:59Z', pendingQueue: [] };
  } });
  const reply = await s.request();
  assert.equal(reply.code, 409);
  assert.equal(reply.body.errorCode, 'DISPATCH_RECONCILIATION_REQUIRED');
  assert.equal(reply.body.retryable, false);
  assert.equal(s.sendAttempts(), 0);
  assert.deepEqual(s.db.docs, s.initial);
});

const cohortId = 'cohort-01';
const numericPath = 'releaseControl/numericPilot_cohort_' + cohortId;
const releasePath = 'releaseControl/autonomousProgression_cohort_' + cohortId;
const historicalId = 'operation-1';

function configureClosedInventory(docs, input, retainDifferentClient = false) {
  const retainedUid = retainDifferentClient ? 'synthetic-incumbent' : uid;
  const retainedPlan = retainDifferentClient ? 'plan-incumbent' : planA;
  if (retainDifferentClient) {
    docs['clients/' + retainedUid] = { coachId: coach, activePlanId: retainedPlan };
    docs['plans/' + retainedPlan] = { ...docs['plans/' + planA], clientId: retainedUid };
    const log = { ...docs['logs/' + uid], planId: retainedPlan };
    docs['logs/' + retainedUid] = log;
    docs['logs/' + retainedUid + '/mesos/' + retainedPlan] = structuredClone(log);
  }
  const w = { ...input.windows[0], uid: retainedUid, planId: retainedPlan, coachId: coach };
  const fence = { enabled: false, bindingVersion: 2, cohortId, operationId: historicalId, fenceGeneration: 1,
    startsAt: w.startsAt, expiresAt: w.expiresAt, clientIds: [retainedUid] };
  const inventory = { schema: 'vdsen-window-inventory-v1', ...fence, coachId: coach, windowIds: [retainedUid] };
  inventory.digest = computeWindowInventoryDigest(inventory, inventory.windowIds);
  docs[numericPath] = { ...fence, windows: { [retainedUid]: { ...w, enabled: true } }, windowInventory: inventory };
  docs[releasePath] = fence;
  docs['coaches/' + coach].autoApplyCanary.cohorts = { [cohortId]: { ...fence, prescriptionExerciseIds: w.pids } };
  docs[ledgerPrefix + historicalId] = { ...docs[ledgerPrefix + historicalId], coachUid: coach, status: 'RESERVED',
    renewalStatus: 'RENEWED_VERIFIED', scope: { clientIds: [retainedUid] }, windows: { [retainedUid]: w } };
  docs[lockPath] = { status: 'IDLE', version: 1, activeOperationId: null, leaseExpiresAt: null, pendingQueue: [] };
}

async function renewalFixture(onboard = false) {
  const servedRuntimeSha = 'b'.repeat(40);
  const s = setup({ configure: (docs, input) => configureClosedInventory(docs, input, onboard),
    discoverNewClient: onboard, servedRuntimeSha });
  const r = await s.request();
  assert.equal(r.code, 202);
  assert.equal(r.body.workflowDispatched, true);
  const [activation] = s.dispatched, opPath = ledgerPrefix + activation.operationId;
  assert.equal(activation.runtimeSha, servedRuntimeSha);
  assert.notEqual(s.db.docs[numericPath].windows[onboard ? 'synthetic-incumbent' : uid].runtimeSha, servedRuntimeSha);
  assert.equal(s.db.docs[opPath].coverageStatus, 'PARTIAL');
  const input = { activation, coachId: coach, cohortId, operationId: activation.operationId,
    generation: activation.fenceGeneration, clock: s.now, env: { VDSEN_V2_PROTECTED_RENEWAL_ENABLED: 'true' },
    encryptFn: () => ({ ciphertextSha256: 'c'.repeat(64) }) };
  input.dispatchClaim = await claim(s, activation);
  return { ...s, input, opPath };
}

async function claim(s, activation) {
  const attemptId = s.db.docs[ledgerPrefix + activation.operationId].dispatchAttemptId;
  const execution = { attemptId, actor: 'synthetic-renewal[bot]', runId: '42' };
  const result = await transitionRenewalDispatch(s.db, { ...activation, attemptId },
    { type: 'CLAIM', actor: execution.actor, runId: execution.runId }, s.now);
  assert.equal(result.state, 'CLAIMED');
  assert.equal(result.changed, true);
  return execution;
}

for (const onboard of [false, true]) {
  test('protected V2 verifies PARTIAL to EXACT before renewal' + (onboard ? ' with an eligible new client' : ''), async () => {
    const s = await renewalFixture(onboard);
    const before = structuredClone(s.db.docs);
    const coverageEvidence = await certifyProtectedV2RenewalCoverage(s.db, s.input);
    const verified = s.db.docs[s.opPath];
    assert.equal(verified.coverageStatus, 'EXACT');
    assert.equal(verified.exactCoverageVerified, true);
    assert.deepEqual(s.db.docs, { ...before, [s.opPath]: verified });
    let builds = 0, promotions = 0;
    const provider = aliasProvider({ previous: 'dpl_previous', clock: s.now,
      onPromote: async ({ deploymentId }) => {
        promotions++;
        return { promoted: true, productionAliasDeploymentId: deploymentId, verifiedPublicPaths: 1 };
      } });
    const rep = await runProtectedV2RenewWorkflow({
      ...s.input, db: s.db, coverageEvidence,
      async buildCandidate({ operation, windows }) {
        assert.equal(operation.coverageStatus, 'EXACT');
        assert.equal(windows.length, onboard ? 2 : 1);
        builds++;
        return { deploymentId: 'dpl_synthetic', previousDeploymentId: 'dpl_previous', previousRuntimeSha: 'b'.repeat(40) };
      },
      async probeCandidate({ deploymentId, windows }) {
        return { deploymentId, runtimeSha: s.input.activation.runtimeSha, bindingVersion: 2,
          v2ContractConsistent: true, fenceGeneration: s.input.generation, v2WindowsDigest: computeServedCohortDigestV2(windows) };
      },
      provider, verifyPromotion: provider.verifyPromotion,
    });
    assert.equal(rep.status, 'RENEWED_VERIFIED');
    assert.equal(builds, 1);
    assert.equal(promotions, 1);
    assert.deepEqual(s.db.docs[ledgerPrefix + historicalId], before[ledgerPrefix + historicalId]);
    for (const path of Object.keys(before).filter(k => /^(logs|clients|plans)\//.test(k))) {
      assert.deepEqual(s.db.docs[path], before[path]);
    }
  });
}

test('a foreign V2 run cannot build or release already certified coverage', async () => {
  const s = await renewalFixture();
  const coverageEvidence = await certifyProtectedV2RenewalCoverage(s.db, s.input);
  const before = structuredClone(s.db.docs);
  await assert.rejects(runProtectedV2RenewWorkflow({
    ...s.input, dispatchClaim: { ...s.input.dispatchClaim, runId: '123' }, db: s.db, coverageEvidence,
    buildCandidate: () => assert.fail('A foreign run cannot build'),
  }), /DISPATCH_CLAIM_REQUIRED/);
  assert.deepEqual(s.db.docs, before);
});

test('V2 reserves promotion against takeover and releases only after affirmative rollback evidence', async () => {
  for (const verified of [false, true]) {
    const s = await renewalFixture();
    const coverageEvidence = await certifyProtectedV2RenewalCoverage(s.db, s.input);
    let alias = 'dpl_previous';
    const provider = aliasProvider({ getAlias: () => alias, setAlias: id => { alias = id; }, clock: s.now,
      onPromote: async ({ deploymentId }) => {
        assert.equal(s.db.docs[lockPath].status, 'PROMOTING');
        alias = deploymentId;
        s.advance(16 * 60000);
      },
      onRollback: async ({ previousDeploymentId }) => { if (verified) alias = previousDeploymentId; } });
    await assert.rejects(runProtectedV2RenewWorkflow({
      ...s.input, db: s.db, coverageEvidence, provider,
      async verifyPromotion() { throw new Error('SYNTHETIC_PROMOTION_TIMEOUT'); },
      async buildCandidate() { return { deploymentId: 'dpl_synthetic', previousDeploymentId: 'dpl_previous', previousRuntimeSha: 'b'.repeat(40) }; },
      async probeCandidate({ deploymentId, windows }) {
        return { deploymentId, runtimeSha: s.input.activation.runtimeSha, bindingVersion: 2,
          v2ContractConsistent: true, fenceGeneration: s.input.generation, v2WindowsDigest: computeServedCohortDigestV2(windows) };
      },
    }), /SYNTHETIC_PROMOTION_TIMEOUT/);
    const lock = s.db.docs[lockPath];
    assert.equal(lock.status, verified ? 'IDLE' : 'ROLLBACK_REQUIRED');
    assert.equal(lock.activeOperationId, verified ? null : s.input.operationId);
    assert.equal(lock.version, s.input.generation + (verified ? 1 : 0));
    assert.equal(s.db.docs[s.opPath].status, verified ? 'ROLLED_BACK_VERIFIED' : 'ROLLBACK_REQUIRED');
  }
});

for (const [name, damage, error] of [
  ['an orphan retained window', docs => { docs[numericPath].windows.orphan = docs[numericPath].windows[uid]; }, /V2_COVERAGE_MEMBERSHIP_MISMATCH/],
  ['a divergent retained authorization', docs => { docs[ledgerPrefix + historicalId].windows[uid].expiresAt = '2026-01-01T22:00:00Z'; }, /V2_COVERAGE_RETAINED_IDENTITY_MISMATCH/],
  ['an incomplete mesocycle mirror', docs => { delete docs['logs/' + uid + '/mesos/' + planA]; }, /V2_REQUEST_BINDING_INVALID/],
]) {
  test('protected V2 leaves coverage PARTIAL for ' + name, async () => {
    const s = await renewalFixture();
    damage(s.db.docs);
    const before = structuredClone(s.db.docs);
    await assert.rejects(certifyProtectedV2RenewalCoverage(s.db, s.input), error);
    assert.deepEqual(s.db.docs, before);
    await assert.rejects(runProtectedV2RenewWorkflow({ ...s.input, db: s.db }), /V2_EXACT_COVERAGE_REQUIRED/);
  });
}

test('protected V2 rejects inventory version drift between custody and certification', async () => {
  let armed = false, conflicted = false;
  const s = setup({ configure: configureClosedInventory, beforeCommit({ versions }) {
    if (armed && !conflicted) { conflicted = true; versions[numericPath]++; }
  } });
  assert.equal((await s.request()).code, 202);
  const [activation] = s.dispatched;
  const dispatchClaim = await claim(s, activation);
  const before = structuredClone(s.db.docs);
  await assert.rejects(certifyProtectedV2RenewalCoverage(s.db, {
    activation, dispatchClaim, coachId: coach, cohortId, operationId: activation.operationId, generation: activation.fenceGeneration,
    clock: s.now, env: { VDSEN_V2_PROTECTED_RENEWAL_ENABLED: 'true' },
    encryptFn() { armed = true; return { ciphertextSha256: 'c'.repeat(64) }; },
  }), /ABORTED/);
  assert.equal(conflicted, true);
  assert.deepEqual(s.db.docs, before);
});

const promotionCases = require('./helpers/renewal-promotion-matrix.cjs').promotionMatrix('async V2', async (_t, { candidate, previous }) => {
  const s = await renewalFixture();
  const coverageEvidence = await certifyProtectedV2RenewalCoverage(s.db, s.input);
  return { operationId: s.input.operationId, db: s.db, get: key => s.db.docs[key], clock: s.now, advance: s.advance,
    run: ({ provider, onBuild, onProbe, verify }) => runProtectedV2RenewWorkflow({
      ...s.input, db: s.db, coverageEvidence, provider, verifyPromotion: verify,
      async buildCandidate() {
        onBuild();
        return { deploymentId: candidate, previousDeploymentId: previous, previousRuntimeSha: 'b'.repeat(40) };
      },
      async probeCandidate({ deploymentId, windows }) {
        onProbe();
        return { deploymentId, runtimeSha: s.input.activation.runtimeSha, bindingVersion: 2, v2ContractConsistent: true,
          fenceGeneration: s.input.generation, v2WindowsDigest: computeServedCohortDigestV2(windows) };
      },
    }),
  };
});
for (const { name, run } of promotionCases) test(name, run);
