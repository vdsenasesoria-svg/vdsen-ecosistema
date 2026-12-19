'use strict';
// T1124: one plain stage for the Coach. A released STOP is never presented as an active engine.
const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../assets/engine-diagnostics.js');
const base = { planActive: true, logbookReady: true, integration: 'VALID', stopActive: true, windowOpen: false, windowScheduled: false, activationEffective: false, recommendations: 0, evaluation: 'NONE' };
const st = (o) => D.engineStage({ ...base, ...o });

test('W3 as it happened: window open, STOP released, integration not active → never "active", with a deadline warning', () => {
  const s = st({ stopActive: false, windowOpen: true, integration: 'PENDING' });
  assert.equal(s.code, 'WINDOW_WITHOUT_INTEGRATION'); assert.equal(s.running, false); assert.equal(s.severity, 'high');
  assert.match(s.action, /NO está activo/);
  const valid = st({ stopActive: false, windowOpen: true, integration: 'VALID', activationEffective: false });
  assert.equal(valid.code, 'WINDOW_WITHOUT_INTEGRATION', 'a valid integration that is not effectively active is still not observing');
});

test('each of the stages the Coach must tell apart', () => {
  assert.equal(st({ planActive: false }).code, 'NO_PLAN');
  assert.equal(st({ logbookReady: false }).code, 'LOGBOOK_PENDING');
  assert.equal(st({ integration: 'BLOCKED' }).code, 'REVIEW_NEEDED');
  assert.equal(st({ integration: 'RETRYABLE_ERROR' }).code, 'RECOVERABLE_ERROR');
  assert.equal(st({ integration: 'PENDING' }).code, 'INTEGRATION_PENDING');
  assert.equal(st({}).code, 'ENGINE_STOPPED');
  assert.equal(st({ windowScheduled: true }).code, 'OBSERVATION_AVAILABLE');
  const open = { stopActive: false, windowOpen: true, activationEffective: true };
  assert.equal(st(open).code, 'WAITING_TRAINING');
  assert.equal(st({ ...open, sessionObserved: true }).code, 'OBSERVING');
  assert.equal(st({ ...open, recommendations: 3 }).code, 'RECOMMENDATIONS_AVAILABLE');
  assert.equal(st({ ...open, evaluation: 'PENDING' }).code, 'EVALUATION_PENDING');
  assert.equal(st({ ...open, evaluation: 'DONE' }).code, 'EVALUATION_DONE');
});

test('"running" is true only with the integration effectively active and authority open; numeric apply is always stated', () => {
  assert.equal(st({}).running, false);
  assert.equal(st({ stopActive: false, windowOpen: true, activationEffective: true }).running, true);
  assert.equal(st({}).numericApply.startsWith('Aplicación numérica desactivada'), true);
  assert.equal(st({ numericApplyEnabled: true }).numericApply, 'Aplicación numérica activada');
  for (const code of ['NO_PLAN', 'ENGINE_STOPPED', 'INTEGRATION_PENDING']) assert.ok(st({ planActive: code !== 'NO_PLAN', integration: code === 'INTEGRATION_PENDING' ? 'PENDING' : 'VALID' }).action.length > 20);
});
