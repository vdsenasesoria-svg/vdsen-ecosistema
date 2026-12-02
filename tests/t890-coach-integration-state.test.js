'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { fnSrc } = require('./helpers/coach-assign-harness.js');

function harness(fetch) {
  const target = { textContent: '' };
  const ctx = { currentCoach: { uid: 'coach' }, _detailClientId: 'client', _detailClientData: { activePlanId: 'plan' },
    auth: { currentUser: { uid: 'coach', getIdToken: async () => 'synthetic' } }, fetch, encodeURIComponent,
    document: { getElementById: () => target } };
  vm.createContext(ctx); vm.runInContext(fnSrc('_showActivePlanIntegrationState'), ctx);
  return { ctx, target };
}

test('client record displays server pending state without local storage', async () => {
  const h = harness(async () => ({ ok: true, json: async () => ({ clientId: 'client', planId: 'plan', engineState: 'AUTHORIZATION_PREPARING' }) }));
  await h.ctx._showActivePlanIntegrationState('client', 'plan', 'coach');
  assert.equal(h.target.textContent, 'Plan activo · integración pendiente.');
});
test('ambiguous response is blocked and late response cannot leak into another client', async () => {
  const blocked = harness(async () => ({ ok: false, status: 409, json: async () => ({ error: 'OPERATION_AMBIGUOUS' }) }));
  await blocked.ctx._showActivePlanIntegrationState('client', 'plan', 'coach');
  assert.equal(blocked.target.textContent, 'Integración bloqueada o no disponible.');
  let release, started; const ready = new Promise(resolve => { started = resolve; });
  const h = harness(() => new Promise(resolve => { release = resolve; started(); }));
  const pending = h.ctx._showActivePlanIntegrationState('client', 'plan', 'coach');
  await ready; h.ctx._detailClientId = 'another'; h.target.textContent = 'other client';
  release({ ok: true, json: async () => ({ clientId: 'client', planId: 'plan', engineState: 'AUTHORIZATION_PREPARING' }) });
  await pending; assert.equal(h.target.textContent, 'other client');
});
