'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./helpers/coach-assign-harness.js');

test('reconciles an already assigned plan after an ambiguous activation without rewriting it', async () => {
  const planId = 't883-abcdefgh';
  const h = harness({ 'clients/cl1': { coachId: 'c1', activePlanId: planId },
    ['plans/' + planId]: { coachId: 'c1', clientId: 'cl1', status: 'active', marker: 'preserved' } });
  const before = structuredClone(h.st.data), calls = [];
  h.ctx._syncPlanEngineAfterActivation = async (uid, pid) => { calls.push([uid, pid]); return { engineState: 'AUTHORIZATION_PENDING' }; };
  h.ctx._initNewPlanWeekOne = async () => { throw new Error('must not initialize on retry'); };
  const result = await h.ctx._assignPlanTxn({ kind: 'import', sourceKey: 'same', clientId: 'cl1', explicitPlanId: planId,
    buildPlanDoc() { throw new Error('must not rewrite plan'); } });
  assert.equal(result.outcome, 'ALREADY_ASSIGNED');
  assert.deepEqual(calls, [['cl1', planId]]);
  assert.deepEqual(h.st.data, before);
});

test('lost activation acknowledgement can leave log initialization pending; retry preserves existing records', async () => {
  const oldLog = { planId: 'old-plan', entries: { log_1: { reps: 8 } } };
  const h = harness({ 'clients/cl1': { coachId: 'c1', activePlanId: 'old-plan' },
    'plans/old-plan': { coachId: 'c1', clientId: 'cl1', status: 'active' }, 'logs/cl1': oldLog });
  const sync = [], init = [];
  h.ctx._initNewPlanWeekOne = async (...args) => { init.push(args); };
  h.ctx._recoverAmbiguousLogInitialization = async () => 'PENDING';
  h.ctx._syncPlanEngineAfterActivation = async (...args) => { sync.push(args); };
  const req = { kind: 'import', sourceKey: 'same', clientId: 'cl1', expectedPrevPlanId: 'old-plan',
    explicitPlanId: 't883-abcdefgh', buildPlanDoc: () => ({ clientId: 'cl1', coachId: 'c1', status: 'active' }) };
  h.st.hooks.failCommit = new Error('ack lost'); h.st.hooks.applyThenFail = true;
  await assert.rejects(h.ctx._assignPlanTxn(req), /ack lost/);
  assert.equal(init.length, 0, 'post-commit initializer did not run after lost acknowledgement');
  h.st.hooks.failCommit = null;
  const result = await h.ctx._assignPlanTxn(req);
  assert.equal(result.outcome, 'ALREADY_ASSIGNED');
  assert.equal(init.length, 0, 'existing behavior leaves initialization unresolved');
  assert.equal(result.logInitialization, 'PENDING');
  assert.ok(h.toasts.some(t => /bitácora pendiente/.test(t.m)));
  assert.deepEqual(sync, [['cl1', 't883-abcdefgh']]);
  assert.deepEqual(h.st.data['logs/cl1'], oldLog, 'retry must not alter historical evidence');
});
