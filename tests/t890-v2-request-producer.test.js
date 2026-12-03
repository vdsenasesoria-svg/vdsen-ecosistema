'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../api/_numericPilotContract.js');
const { createV2Request } = require('../scripts/pilot/renewal-fence-v2.cjs');
const { fixture, fakeDb } = require('./helpers/t890-v2-fence-fixture.js');
const opPath = 'releaseControl/numericPilot/operations/operation-1';
function requestFixture(beforeCommit) {
  const f = fixture(), w = f.input.windows[0]; delete f.docs[opPath];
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
test('two simultaneous attempts for the same operation cannot create two ledgers', async () => {
  let arrived = 0, release; const barrier = new Promise(resolve => { release = resolve; });
  const { db, input } = requestFixture(async () => { if (++arrived === 2) release(); await barrier; });
  const result = await Promise.allSettled([createV2Request(db, input), createV2Request(db, input)]);
  assert.equal(result.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(result.filter(r => r.status === 'rejected').length, 1);
  assert.equal(Object.keys(db.docs).filter(k => k.startsWith('releaseControl/numericPilot/operations/')).length, 1);
});
