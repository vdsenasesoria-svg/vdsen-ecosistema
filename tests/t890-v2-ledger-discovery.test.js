'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../api/_numericPilotContract.js');
const { rearmV2Transaction } = require('../scripts/pilot/renewal-fence-v2.cjs');
const { fixture, fakeDb } = require('./helpers/t890-v2-fence-fixture.js');

test('pre-rearm V2 fixture can be discovered only when its request already carries scoped membership', () => {
  const f = fixture(), op = f.docs['releaseControl/numericPilot/operations/operation-1'];
  const plan = f.docs['plans/plan'];
  const base = { uid: 'client', coachId: 'coach', client: f.docs['clients/client'], now: f.input.clock(),
    planSnapshot: { exists: true, ref: { path: 'plans/plan' }, data: () => plan },
    candidates: [{ id: 'operation-1', data: op }] };
  assert.equal(C.resolveScopedV2Discovery(base).state, 'DISCOVERED_UNVERIFIED');
  const unindexed = structuredClone(op); delete unindexed.scope.clientIds;
  assert.equal(C.resolveScopedV2Discovery({ ...base, candidates: [{ id: 'operation-1', data: unindexed }] }).reason, 'DISCOVERY_NOT_FOUND');
});

test('shared V2 rearm ledger is discoverable for its owner without claiming authorization', async () => {
  const f = fixture(), db = fakeDb(f.docs);
  await rearmV2Transaction(db, f.input);
  const op = db.docs['releaseControl/numericPilot/operations/operation-1'];
  assert.equal(op.bindingVersion, 2);
  assert.deepEqual(op.scope.clientIds, ['client']);
  assert.equal(op.status, 'RESERVED');
  assert.equal(op.renewalStatus, 'REARMED_UNVERIFIED');
  const client = db.docs['clients/client'], plan = db.docs['plans/plan'];
  const base = { uid: 'client', coachId: 'coach', client, planSnapshot: { exists: true, ref: { path: 'plans/plan' }, data: () => plan },
    now: f.input.clock(), candidates: [{ id: 'operation-1', data: op }] };
  const result = C.resolveScopedV2Discovery(base);
  assert.deepEqual(result, { ok: true, state: 'DISCOVERED_UNVERIFIED', operationId: 'operation-1',
    operationStatus: 'RESERVED', renewalStatus: 'REARMED_UNVERIFIED' });
  assert.equal(result.numericApplyAuthorized, undefined);
  const second = structuredClone(op); second.operationId = 'operation-2'; second.windows.client.operationId = 'operation-2';
  assert.equal(C.resolveScopedV2Discovery({ ...base, candidates: base.candidates.concat([{ id: 'operation-2', data: second }]) }).reason, 'DISCOVERY_AMBIGUOUS');
  assert.equal(C.resolveScopedV2Discovery({ ...base, candidates: Array.from({ length: 101 }, () => base.candidates[0]) }).reason, 'DISCOVERY_INCOMPLETE');
  assert.equal(C.resolveScopedV2Discovery({ ...base, coachId: 'other' }).reason, 'DISCOVERY_SCOPE_INVALID');
  assert.equal(C.resolveScopedV2Discovery({ ...base, client: { ...client, suspended: true } }).reason, 'DISCOVERY_INACTIVE');
  assert.equal(C.resolveScopedV2Discovery({ ...base, planSnapshot: { ...base.planSnapshot, ref: { path: 'plans/other' } } }).reason, 'DISCOVERY_SCOPE_INVALID');
  const changedPlan = structuredClone(plan); changedPlan.days[0].exercises[0].prescriptionExerciseId = 'changed';
  assert.equal(C.resolveScopedV2Discovery({ ...base, planSnapshot: { ...base.planSnapshot, data: () => changedPlan } }).reason, 'DISCOVERY_INCOMPATIBLE');
  const forged = structuredClone(op); forged.windows.client.coachId = 'other';
  assert.equal(C.resolveScopedV2Discovery({ ...base, candidates: [{ id: 'operation-1', data: forged }] }).reason, 'DISCOVERY_INCOMPATIBLE');
  const singleOnly = structuredClone(op), win = singleOnly.windows.client;
  delete win.pids; delete win.pidsHash; delete win.pidCount; win.pid = 'pid1';
  assert.equal(C.resolveScopedV2Discovery({ ...base, candidates: [{ id: 'operation-1', data: singleOnly }] }).reason, 'DISCOVERY_INCOMPATIBLE');
  const altered = structuredClone(op); altered.windows.client.pids = ['other'];
  assert.equal(C.resolveScopedV2Discovery({ ...base, candidates: [{ id: 'operation-1', data: altered }] }).reason, 'DISCOVERY_INCOMPATIBLE');
});

test('V2 rearm cannot publish a mismatched discovery scope', async () => {
  const f = fixture(), db = fakeDb(f.docs), path = 'releaseControl/numericPilot/operations/operation-1';
  db.docs[path].scope.clientIds = ['other'];
  await assert.rejects(rearmV2Transaction(db, f.input), /V2_OPERATION_DISCOVERY_SCOPE_MISMATCH/);
  assert.equal(db.docs['releaseControl/numericPilot_cohort_cohort-01'].enabled, false);
});

test('both members resolve from the same real V2 cohort ledger using only their projected window', async () => {
  const f = fixture(), opPath = 'releaseControl/numericPilot/operations/operation-1';
  const secondPlan = structuredClone(f.docs['plans/plan']); secondPlan.clientId = 'client2';
  const secondWindow = { ...f.input.windows[0], uid: 'client2', planId: 'plan2',
    planContentHash: C.computeTrainingPrescriptionHash(secondPlan) };
  secondWindow.planVersion = 'training-sha256-v1:' + secondWindow.planContentHash;
  f.input.windows.push(secondWindow);
  f.docs['clients/client2'] = { coachId: 'coach', activePlanId: 'plan2' };
  f.docs['plans/plan2'] = secondPlan;
  f.docs['logs/client2'] = { ...structuredClone(f.docs['logs/client']), planId: 'plan2' };
  f.docs['logs/client2/mesos/plan2'] = structuredClone(f.docs['logs/client2']);
  f.docs[opPath].scope.clientIds.push('client2'); f.docs[opPath].windows.client2 = secondWindow;
  const db = fakeDb(f.docs); await rearmV2Transaction(db, f.input);
  const actual = db.docs[opPath];
  for (const uid of ['client', 'client2']) {
    const client = db.docs['clients/' + uid], plan = db.docs['plans/' + client.activePlanId];
    const projected = { ...structuredClone(actual), windows: { [uid]: structuredClone(actual.windows[uid]) } };
    const result = C.resolveScopedV2Discovery({ uid, coachId: 'coach', client, now: f.input.clock(),
      planSnapshot: { exists: true, ref: { path: 'plans/' + client.activePlanId }, data: () => plan },
      candidates: [{ id: 'operation-1', data: projected }] });
    assert.equal(result.ok, true); assert.equal(result.operationId, 'operation-1');
    assert.equal(result.state, 'DISCOVERED_UNVERIFIED');
  }
});
