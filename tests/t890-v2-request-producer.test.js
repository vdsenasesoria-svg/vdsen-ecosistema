'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../api/_numericPilotContract.js');
const { assertV2DispatchClaim, createV2Request } = require('../scripts/pilot/renewal-fence-v2.cjs');
const { fixture, fakeDb } = require('./helpers/t890-v2-fence-fixture.js');
const ledgerPath = 'releaseControl/numericPilot/operations/';
const opPath = ledgerPath + 'operation-1';
const lockPath = 'releaseControl/numericPilotGlobalLock';
function requestFixture(beforeCommit) {
  const f = fixture(), w = f.input.windows[0];
  delete f.docs[opPath];
  // The shared rearm fixture also seeds a separate Firestore subcollection document.
  delete f.docs[opPath + '/dispatchAttempts/' + f.input.dispatchClaim.attemptId];
  f.docs[lockPath] = { activeOperationId: w.operationId, version: w.fenceGeneration,
    leaseExpiresAt: f.docs[lockPath].leaseExpiresAt };
  return { db: fakeDb(f.docs, beforeCommit), input: { coachId: w.coachId, cohortId: w.cohortId,
    operationId: w.operationId, generation: w.fenceGeneration, runtimeSha: w.runtimeSha,
    startsAt: w.startsAt, expiresAt: w.expiresAt, clock: f.input.clock, members: [{ uid: w.uid, pids: w.pids }] } };
}
test('V2 REQUESTED persists discoverable scope before rearm without touching plan, logs or fences', async () => {
  const { db, input } = requestFixture(); const before = structuredClone(db.docs);
  const result = await createV2Request(db, input), op = db.docs[opPath];
  assert.equal(result.status, 'REQUESTED'); assert.equal(op.status, 'REQUESTED');
  assert.equal(op.coverageStatus, 'PARTIAL'); assert.equal(op.exactCoverageVerified, false);
  assert.deepEqual(op.scope.clientIds, ['client']); assert.equal(op.scope.enabled, false);
  assert.deepEqual(db.docs['plans/plan'], before['plans/plan']); assert.deepEqual(db.docs['logs/client'], before['logs/client']);
  assert.deepEqual(db.docs['releaseControl/numericPilot_cohort_cohort-01'], before['releaseControl/numericPilot_cohort_cohort-01']);
  const discovery = C.resolveScopedV2Discovery({ uid: 'client', coachId: 'coach', client: db.docs['clients/client'],
    planSnapshot: { exists: true, ref: { path: 'plans/plan' }, data: () => db.docs['plans/plan'] }, now: input.clock(),
    candidates: [{ id: input.operationId, data: op }] });
  assert.equal(discovery.state, 'DISCOVERED_UNVERIFIED');
  assert.equal((await createV2Request(db, input)).status, 'ALREADY_EXISTS');
});
test('V2 producer fails closed on foreign identity, invalid scope, partial logs or mismatched lock', async () => {
  for (const scenario of ['coach', 'members', 'log', 'lock', 'pids']) {
    const { db, input } = requestFixture();
    if (scenario === 'coach') db.docs['clients/client'].coachId = 'other';
    if (scenario === 'members') input.members.push({ uid: 'client', pids: ['pid1'] });
    if (scenario === 'log') db.docs['logs/client'] = { ...db.docs['logs/client'], entries: { changed: true } };
    if (scenario === 'lock') db.docs['releaseControl/numericPilotGlobalLock'].activeOperationId = 'another-operation';
    if (scenario === 'pids') input.members[0].pids = ['different'];
    await assert.rejects(createV2Request(db, input), undefined, scenario);
    assert.equal(db.docs[opPath], undefined, scenario);
  }
});
test('plan change between request validation and commit aborts without an operation', async () => {
  const { db, input } = requestFixture(async ({ versions }) => { versions['plans/plan']++; });
  await assert.rejects(createV2Request(db, input), /ABORTED/); assert.equal(db.docs[opPath], undefined);
});
test('two simultaneous attempts for the same operation cannot create two ledgers', async t => {
  for (const direct of [false, true]) {
    await t.test(direct ? 'direct runs persist one executor claim and advance the lock once' : 'existing reservation keeps its generation', async () => {
      let arrived = 0, release;
      const barrier = new Promise(resolve => { release = resolve; });
      const { db, input } = requestFixture(async () => { if (++arrived === 2) release(); await barrier; });
      const initialLock = direct ? { status: 'IDLE', version: 8, activeOperationId: null, pendingQueue: [] } : db.docs[lockPath];
      db.docs[lockPath] = initialLock;
      const requests = ['123', '124'].map(runId => direct ? { ...input, acquireLock: true, generation: undefined,
        directExecution: { actor: 'synthetic-coach', runId } } : input);

      const result = await Promise.allSettled(requests.map(request => createV2Request(db, request)));
      const accepted = result.filter(r => r.status === 'fulfilled');
      const rejected = result.filter(r => r.status === 'rejected');
      assert.equal(accepted.length, 1);
      assert.equal(rejected.length, 1);
      assert.match(rejected[0].reason.message, /^ABORTED$/);
      assert.equal(accepted[0].value.status, 'REQUESTED');

      const op = db.docs[opPath], lock = db.docs[lockPath];
      const generation = initialLock.version + Number(direct);
      assert.equal(accepted[0].value.fenceGeneration, generation);
      assert.equal(op.fenceGeneration, generation);
      assert.equal(lock.version, generation);
      assert.equal(lock.activeOperationId, input.operationId);
      const documents = Object.keys(db.docs).filter(key => key.startsWith(ledgerPath));
      if (direct) {
        const winner = result.findIndex(r => r.status === 'fulfilled');
        const claim = accepted[0].value.dispatchClaim;
        assert.deepEqual(claim, { attemptId: op.dispatchAttemptId, ...requests[winner].directExecution });
        const attemptPath = opPath + '/dispatchAttempts/' + claim.attemptId;
        assert.deepEqual(documents.sort(), [opPath, attemptPath]);
        const attempt = db.docs[attemptPath];
        assert.equal(attempt.state, 'CLAIMED');
        assert.equal(attempt.runId, claim.runId);
        assert.equal(op.workflowRunId, claim.runId);
        assert.equal(attempt.generation, generation);
        assert.equal(lock.dispatchAttemptId, claim.attemptId);
        assert.equal(op.dispatchPending, false);
        assert.equal(lock.dispatchPending, false);
        await db.runTransaction(tx => assertV2DispatchClaim(db, tx, op, lock, claim, input.clock()));
        const losingRun = requests[1 - winner];
        await assert.rejects(db.runTransaction(tx => assertV2DispatchClaim(db, tx, op, lock,
          { ...claim, ...losingRun.directExecution }, input.clock())), /DISPATCH_CLAIM_REQUIRED/);
        const committed = structuredClone(db.docs);
        const retry = await createV2Request(db, losingRun);
        assert.deepEqual(retry, { status: 'ALREADY_EXISTS', operationId: input.operationId, fenceGeneration: generation });
        assert.deepEqual(db.docs, committed);
      } else {
        assert.deepEqual(documents, [opPath]);
        assert.deepEqual(lock, initialLock);
      }
    });
  }
});
