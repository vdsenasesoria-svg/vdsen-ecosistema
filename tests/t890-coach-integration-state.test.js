'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { fnSrc } = require('./helpers/coach-assign-harness.js');

function harness(fetch, opts = {}) {
  const target = { textContent: '' };
  const btn = { hidden: true, disabled: true, classList: { toggle: (cls, force) => { if (cls === 'hidden') btn._hiddenClass = !!force; } }, _hiddenClass: true };
  const ctx = { currentCoach: { uid: 'coach' }, _detailClientId: 'client', _detailClientData: { activePlanId: 'plan' },
    auth: { currentUser: { uid: 'coach', getIdToken: async () => 'synthetic' } }, fetch, encodeURIComponent,
    document: { getElementById: (id) => (id === 'clientIntegrationRecoverBtn' ? (opts.withButton ? btn : null) : target) } };
  vm.createContext(ctx); vm.runInContext(fnSrc('_showActivePlanIntegrationState'), ctx);
  return { ctx, target, btn };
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

test('recovery button visibility matches recoverable vs blocked/in-flight states', async () => {
  const cases = [
    [{ ok: false, status: 404, json: async () => ({ error: 'OPERATION_NOT_FOUND' }) }, 'Integración sin estado verificable.', true],
    [{ ok: false, status: 409, json: async () => ({ error: 'LOG_EVIDENCE_MISMATCH' }) }, 'Bitácora pendiente de inicialización o revisión.', true],
    [{ ok: false, status: 409, json: async () => ({ error: 'OPERATION_AMBIGUOUS' }) }, 'Integración bloqueada o no disponible.', false],
    [{ ok: true, status: 200, json: async () => ({ clientId: 'client', planId: 'plan', engineState: 'COACH_INTERVENTION_REQUIRED', retryable: true }) }, 'Plan activo · integración requiere revisión.', true],
    [{ ok: true, status: 200, json: async () => ({ clientId: 'client', planId: 'plan', engineState: 'COACH_INTERVENTION_REQUIRED', retryable: false }) }, 'Plan activo · integración requiere revisión.', false],
    [{ ok: true, status: 200, json: async () => ({ clientId: 'client', planId: 'plan', status: 'SUPERSEDED' }) }, 'Operación sustituida; revisa el plan activo.', false],
    [{ ok: true, status: 200, json: async () => ({ clientId: 'client', planId: 'plan', bindingVersion: 2, discoveryState: 'DISCOVERED_UNVERIFIED', engineState: 'DISCOVERED_UNVERIFIED', numericApplyAuthorized: false }) }, 'Plan activo · integración pendiente.', false],
  ];
  for (const [resp, expectedText, expectedVisible] of cases) {
    const h = harness(async () => resp, { withButton: true });
    await h.ctx._showActivePlanIntegrationState('client', 'plan', 'coach');
    assert.equal(h.target.textContent, expectedText);
    assert.equal(h.btn.hidden, !expectedVisible);
    assert.equal(h.btn.disabled, !expectedVisible);
    assert.equal(h.btn._hiddenClass, !expectedVisible);
  }
});
