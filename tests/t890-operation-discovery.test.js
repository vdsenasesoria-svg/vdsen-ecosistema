'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeStatusHandler } = require('../api/_planActivationSync.js');

function setup(rows, owner = 'coach') {
  let queries = 0;
  const snap = (id, value) => ({ id, exists: !!value, data: () => value });
  const operations = { where(field, op, value) {
    assert.equal(field, 'clientId'); assert.equal(op, '=='); queries++;
    return { limit(n) { assert.equal(n, 101); return { async get() {
      const docs = rows.filter(row => row.data.clientId === value).slice(0, n).map(row => snap(row.id, row.data));
      return { size: docs.length, docs };
    } }; } };
  }, doc(id) { return { get: async () => snap(id, rows.find(r => r.id === id)?.data) }; } };
  const plan = { clientId: 'client', coachId: 'coach', updatedAt: '2026-01-01T00:00:00.000Z', days: [{ exercises: [{ prescriptionExerciseId: 'pid-1', sets: [{}] }] }] };
  const log = { planId: 'plan', currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} };
  const db = { collection(name) {
    if (name === 'clients') return { doc: id => ({ get: async () => snap(id, { coachId: owner, activePlanId: 'plan' }) }) };
    if (name === 'plans') return { doc: id => ({ get: async () => snap(id, plan) }) };
    if (name === 'logs') return { doc: id => ({ get: async () => snap(id, log), collection: () => ({ doc: pid => ({ get: async () => snap(pid, log) }) }) }) };
    return { doc: () => ({ collection: () => operations }) };
  } };
  const handler = makeStatusHandler({ db, verifyIdToken: async () => ({ uid: 'coach' }) });
  const call = async () => { const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
    await handler({ method: 'GET', headers: { authorization: 'Bearer synthetic' }, query: { clientId: 'client' } }, res); return res; };
  return { call, queries: () => queries };
}
const planCheck = require('../api/_planActivationSync.js').validateNewPlanForEngine({ updatedAt: '2026-01-01T00:00:00.000Z', days: [{ exercises: [{ prescriptionExerciseId: 'pid-1' }] }] });
const op = (id, overrides = {}) => ({ id, data: { operationId: id, clientId: 'client', coachUid: 'coach', planId: 'plan', status: 'QUEUED',
  planUpdatedAt: '2026-01-01T00:00:00.000Z', pids: planCheck.pids, pidsHash: planCheck.pidsHash, pidCount: planCheck.pidCount, ...overrides } });

test('discovers a unique scoped pending operation without browser storage', async () => {
  const s = setup([op('operation1'), op('operation2', { planId: 'old' }), op('operation3', { clientId: 'other' })]);
  const r = await s.call(); assert.equal(r.code, 200); assert.equal(r.body.operationId, 'operation1');
  assert.equal(r.body.numericApplyAuthorized, false);
});
test('ambiguous or truncated operation searches fail closed', async () => {
  assert.equal((await setup([op('operation1'), op('operation2')]).call()).body.error, 'OPERATION_AMBIGUOUS');
  assert.equal((await setup(Array.from({ length: 101 }, (_, i) => op('operation' + i))).call()).body.error, 'OPERATION_SEARCH_INCOMPLETE');
});
test('does not search operations for another coach', async () => {
  const s = setup([op('operation1')], 'other'); const r = await s.call();
  assert.equal(r.code, 403); assert.equal(s.queries(), 0);
});
test('missing historical version or mismatched hash blocks discovery', async () => {
  for (const overrides of [{ planUpdatedAt: undefined }, { pidsHash: 'incorrect' }]) {
    const r = await setup([op('operation1', overrides)]).call();
    assert.equal(r.code, 409); assert.equal(r.body.error, 'PLAN_EVIDENCE_MISMATCH');
  }
});

test('V2 reserved but unverified renewal is pending, never authorized', async () => {
  const r = await setup([op('operation1', { bindingVersion: 2, status: 'RESERVED', renewalStatus: 'REARMED_UNVERIFIED' })]).call();
  assert.equal(r.code, 200); assert.equal(r.body.engineState, 'AUTHORIZATION_PREPARING');
  assert.equal(r.body.numericApplyAuthorized, false);
});
