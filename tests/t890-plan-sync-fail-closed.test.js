'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { fnSrc } = require('./helpers/coach-assign-harness.js');

test('a failed synchronization response cannot display authorization', async () => {
  let statusHtml = '';
  const sandbox = {
    window: {}, _escH: s => String(s ?? ''),
    document: { getElementById: id => id === 'jsonPlanStatus' ? { set innerHTML(v) { statusHtml = v; } } : null },
    auth: { currentUser: { getIdToken: async () => 'synthetic' } },
    fetch: async () => ({ ok: false, status: 403, json: async () => ({ status: 'RENEWED_VERIFIED',
      engineState: 'MOTOR_INTEGRATED_AUTHORIZED', numericApplyAuthorized: true, errorCode: 'DENIED' }) }),
  };
  vm.runInNewContext(fnSrc('_renderPlanEngineSyncStatus') + '\n' + fnSrc('_syncPlanEngineAfterActivation') +
    '\nthis.sync = _syncPlanEngineAfterActivation;', sandbox);
  const result = await sandbox.sync('synthetic-client', 'synthetic-plan');
  assert.equal(result.status, 'RENEWAL_FAILED');
  assert.equal(result.numericApplyAuthorized, false);
  assert.equal(result.engineState, 'COACH_INTERVENTION_REQUIRED');
  assert.match(statusHtml, /Requiere intervención del Coach/);
  assert.doesNotMatch(statusHtml, /Motor integrado y autorizado/);
});
