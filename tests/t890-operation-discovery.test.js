'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeStatusHandler } = require('../api/_planActivationSync.js');

function setup(rows, owner = 'coach', opts = {}) {
  let queries = 0;
  const snap = (id, value, refPath) => ({ id, exists: !!value, ...(refPath ? { ref: { path: refPath } } : {}), data: () => value });
  const operations = { where(field, op, value) {
    assert.ok(field === 'clientId' || field === 'scope.clientIds', field);
    queries++;
    return { limit(n) { assert.equal(n, 101); return { async get() {
      const docs = rows.filter(row => {
        if (field === 'clientId') { assert.equal(op, '=='); return row.data.clientId === value; }
        assert.equal(op, 'array-contains');
        return row.data.scope && Array.isArray(row.data.scope.clientIds) && row.data.scope.clientIds.includes(value);
      }).slice(0, n).map(row => snap(row.id, row.data));
      return { size: docs.length, docs };
    } }; } };
  }, doc(id) { return { get: async () => snap(id, rows.find(r => r.id === id)?.data) }; } };
  const plan = { clientId: 'client', coachId: 'coach', updatedAt: '2026-01-01T00:00:00.000Z', days: [{ exercises: [{ prescriptionExerciseId: 'pid-1', sets: [{}] }] }] };
  const log = opts.log || { planId: 'plan', currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} };
  const db = { collection(name) {
    if (name === 'clients') return { doc: id => ({ get: async () => snap(id, { coachId: owner, activePlanId: 'plan' }) }) };
    if (name === 'plans') return { doc: id => ({ get: async () => snap(id, plan, 'plans/' + id) }) };
    if (name === 'logs') return { doc: id => ({ get: async () => snap(id, log), collection: () => ({ doc: pid => ({ get: async () => snap(pid, log) }) }) }) };
    return { doc: () => ({ collection: () => operations }) };
  } };
  const handler = makeStatusHandler({ db, verifyIdToken: async () => ({ uid: 'coach' }), ...opts.handlerDeps });
  const call = async (queryOverrides = {}) => { const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
    await handler({ method: 'GET', headers: { authorization: 'Bearer synthetic' }, query: { clientId: 'client', ...queryOverrides } }, res); return res; };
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

test('V2 discovery projects only the requested client window and never grants authority', async () => {
  const v2Op = (status, renewalStatus) => ({
    id: 'v2-op-0001',
    data: {
      operationId: 'v2-op-0001',
      bindingVersion: 2,
      coachUid: 'coach',
      cohortId: 'cohort-01',
      status,
      ...(renewalStatus ? { renewalStatus } : {}),
      scope: { enabled: true, clientIds: ['client', 'other-member'] },
      windows: {
        client: { planId: 'plan', pidCount: 1 },
        'other-member': { planId: 'secret-plan', pidCount: 5 },
      },
    },
  });
  for (const [status, renewalStatus, expectedEngine] of [
    ['RESERVED', 'REARMED_UNVERIFIED', 'AUTHORIZATION_PREPARING'],
    ['RESERVED', 'RENEWED_VERIFIED', 'DISCOVERED_UNVERIFIED'],
  ]) {
    let passedCandidates = null;
    const s = setup([v2Op(status, renewalStatus)], 'coach', {
      handlerDeps: {
        resolveScopedV2Discovery: (input) => {
          passedCandidates = input.candidates;
          assert.equal(input.planSnapshot.ref.path, 'plans/plan');
          return { ok: true, state: 'DISCOVERED_UNVERIFIED', operationId: 'v2-op-0001', operationStatus: status, renewalStatus };
        },
      },
    });
    const r = await s.call();
    assert.equal(r.code, 200);
    assert.equal(r.body.bindingVersion, 2);
    assert.equal(r.body.discoveryState, 'DISCOVERED_UNVERIFIED');
    assert.equal(r.body.engineState, expectedEngine);
    assert.equal(r.body.numericApplyAuthorized, false);
    assert.deepEqual(Object.keys(passedCandidates[0].data.windows), ['client']);
  }
});

test('V2 operation without V2 resolver fails closed and V1+V2 overlap is ambiguous', async () => {
  const v2 = {
    id: 'v2-op-0001',
    data: {
      operationId: 'v2-op-0001', bindingVersion: 2, coachUid: 'coach', cohortId: 'cohort-01',
      status: 'RESERVED', renewalStatus: 'REARMED_UNVERIFIED',
      scope: { clientIds: ['client'] }, windows: { client: { planId: 'plan', pidCount: 1 } },
    },
  };
  const withoutResolver = await setup([v2], 'coach', {
    handlerDeps: { resolveScopedV2Discovery: null },
  }).call();
  assert.equal(withoutResolver.code, 409);
  assert.equal(withoutResolver.body.error, 'V2_DISCOVERY_CONTRACT_UNAVAILABLE');

  const both = await setup([op('operation1'), v2], 'coach', {
    handlerDeps: {
      resolveScopedV2Discovery: () => ({ ok: true, state: 'DISCOVERED_UNVERIFIED', operationId: 'v2-op-0001', operationStatus: 'RESERVED', renewalStatus: 'REARMED_UNVERIFIED' }),
    },
  }).call();
  assert.equal(both.code, 409);
  assert.equal(both.body.error, 'OPERATION_AMBIGUOUS');
});

test('V2 direct operationId lookup enforces membership, superseded plan, and unverified discovery', async () => {
  const v2 = {
    id: 'v2-op-0001',
    data: {
      operationId: 'v2-op-0001', bindingVersion: 2, coachUid: 'coach', cohortId: 'cohort-01',
      status: 'RESERVED', renewalStatus: 'RENEWED_VERIFIED',
      scope: { clientIds: ['client'] }, windows: { client: { planId: 'plan', pidCount: 1 } },
    },
  };
  const ok = await setup([v2], 'coach', {
    handlerDeps: {
      resolveScopedV2Discovery: () => ({ ok: true, state: 'DISCOVERED_UNVERIFIED', operationId: 'v2-op-0001', operationStatus: 'RESERVED', renewalStatus: 'RENEWED_VERIFIED' }),
    },
  }).call({ operationId: 'v2-op-0001' });
  assert.equal(ok.code, 200);
  assert.equal(ok.body.discoveryState, 'DISCOVERED_UNVERIFIED');
  assert.equal(ok.body.numericApplyAuthorized, false);

  const oldV2 = structuredClone(v2); oldV2.data.windows.client.planId = 'old-plan';
  const sup = await setup([oldV2], 'coach', {
    handlerDeps: { resolveScopedV2Discovery: () => ({ ok: true, state: 'DISCOVERED_UNVERIFIED', operationId: 'v2-op-0001' }) },
  }).call({ operationId: 'v2-op-0001' });
  assert.equal(sup.code, 200);
  assert.equal(sup.body.status, 'SUPERSEDED');
  assert.equal(sup.body.numericApplyAuthorized, false);

  const nonMember = structuredClone(v2); nonMember.data.scope.clientIds = ['other'];
  const denied = await setup([nonMember]).call({ operationId: 'v2-op-0001' });
  assert.equal(denied.code, 403);
});
