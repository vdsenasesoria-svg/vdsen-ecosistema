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
