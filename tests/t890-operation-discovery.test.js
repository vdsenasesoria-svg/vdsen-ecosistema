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
  const db = { collection(name) { return name === 'clients'
    ? { doc: id => ({ get: async () => snap(id, { coachId: owner, activePlanId: 'plan' }) }) }
    : { doc: () => ({ collection: () => operations }) }; } };
  const handler = makeStatusHandler({ db, verifyIdToken: async () => ({ uid: 'coach' }) });
  const call = async () => { const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
    await handler({ method: 'GET', headers: { authorization: 'Bearer synthetic' }, query: { clientId: 'client' } }, res); return res; };
  return { call, queries: () => queries };
}
const op = (id, overrides = {}) => ({ id, data: { operationId: id, clientId: 'client', coachUid: 'coach', planId: 'plan', status: 'QUEUED', ...overrides } });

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
