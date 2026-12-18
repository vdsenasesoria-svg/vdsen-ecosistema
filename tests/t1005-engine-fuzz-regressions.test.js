'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const shadow = require('../assets/progression-auto-apply-shadow.js');
const equipment = require('../assets/progression-equipment-resolver.js');
const { fixture } = require('../scripts/engine-validation/synthetic.cjs');

for (const [label, value] of [['boolean', true], ['array', [42]], ['symbol', Symbol('synthetic')]]) {
  test(`T1005 shadow rejects a ${label} load recommendation`, () => {
    const { pid, clientId, planId, plan } = fixture();
    const result = shadow.assess({ clientId, planId, activePlanId: planId, plan, week: 1, dayIndex: 0,
      calculatedAt: '2026-09-27T12:00:00Z', recommendation: { prescriptionExerciseId: pid, action: 'increase_load', newLoad: value } });
    assert.equal(result.state, 'REJECTED');
    assert.equal(result.reasonCode, 'NON_COMPARABLE_VALUE');
  });
}
test('T1005 slot zero and malformed plans cannot yield an exposure', () => {
  const { plan, pid } = fixture();
  assert.equal(shadow.resolveNextExposure(plan, pid, 0, 0), null);
  assert.equal(shadow.resolveNextExposure({ weeks: Number.MAX_SAFE_INTEGER, days: [null] }, pid, 1, 0), null);
  assert.deepEqual(shadow.resolveNextExposure(plan, pid, 1, 2), { week: 2, dayIndex: 0 });
});
test('T1005 inherited lifecycle states cannot acknowledge operations or create counters', () => {
  const p = { expectedRevision: 1, operationKey: 'synthetic-operation' };
  const record = { planId: 'synthetic-plan', state: 'PENDING', revision: 1, events: [{ operationKey: p.operationKey }] };
  assert.equal(shadow.lifecycleTransition(record, 'constructor', p).reasonCode, 'INVALID_TRANSITION');
  const foreign = { ...record, state: 'constructor', events: [] };
  assert.equal(shadow.lifecycleTransition(foreign, 'REJECTED', p).reasonCode, 'INVALID_TRANSITION');
  assert.equal(Object.hasOwn(shadow.summarize({ foreign }, foreign.planId).counts, 'constructor'), false);
});
test('T1005 advisory rounding cannot turn a decrease into an increase', () => {
  const decision = Object.freeze({ direction: 'UP', evidence: { unit: 'KG' },
    candidates: [{ dimension: 'LOAD', previousValue: 12.3, rawCandidate: 12.27 }] });
  assert.equal(equipment.resolveAdvisoryLoad({ magnitude: decision }).resolutionState, 'ADVISORY_UNAVAILABLE');
});
