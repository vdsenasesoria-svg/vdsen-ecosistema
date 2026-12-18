'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const shadow = require('../../assets/progression-auto-apply-shadow.js');
const policy = require('../../assets/progression-magnitude-policy.js');
const { fixture, appendExposure, exposure } = require('../../scripts/engine-validation/synthetic.cjs');

test('a delayed recommendation uses only its source or earlier exposures', () => {
  const { pid, clientId, planId, plan } = fixture([0, 2, 4]);
  const entries = {};
  appendExposure(entries, { week: 1, dayIndex: 0, pid, reps: 10, rir: 1 });
  const recommendation = { prescriptionExerciseId: pid, action: 'increase_load', newLoad: 102.5 };
  const input = { clientId, planId, activePlanId: planId, plan, recommendation, week: 1, dayIndex: 0,
    calculatedAt: '2026-09-28T00:00:00.000Z' };
  const original = shadow.buildRecord({ ...input, entries }, input.calculatedAt);
  // Day 4 was executed ahead of day 2. The earlier source still targets day 2.
  appendExposure(entries, { week: 1, dayIndex: 4, pid, reps: 12, rir: 3 });
  const delayed = shadow.buildRecord({ ...input, entries }, '2026-09-30T00:00:00.000Z');
  assert.deepEqual(delayed.nextExposure, { week: 1, dayIndex: 2 });
  assert.deepEqual(delayed.magnitude, original.magnitude);
});

test('a mixed-unit working exposure cannot enter a numeric decision', () => {
  const { pid, plan, prescription } = fixture();
  const mixed = exposure({ pid, sets: { 1: { unit: 'LB', load: 220 } } });
  const decision = policy.evaluate({ prescriptionExerciseId: pid, prescription, plan, exposures: [mixed] });
  assert.equal(decision.comparableExposureCount, 0);
  assert.equal(decision.eligible, false);
  assert.equal(decision.excludedExposures[0].reason, 'UNIT_MISMATCH');
});

test('an ambiguous newest unit cannot be replaced with the previous load or RIR', () => {
  const { pid, plan, prescription } = fixture();
  const input = { prescriptionExerciseId: pid, prescription, plan };
  const earlier = exposure({ pid, dayIndex: 0 });
  const mixed = exposure({ pid, dayIndex: 2, sets: { 1: { unit: 'LB', load: 220 } } });
  assert.equal(policy.evaluate({ ...input, exposures: [earlier] }).eligible, true);
  const decision = policy.evaluate({ ...input, exposures: [earlier, mixed] });
  assert.equal(decision.eligible, false);
  assert.deepEqual(decision.candidates, []);
  assert.ok(decision.reasonCodes.includes('UNIT_MISMATCH'));

  const coherent = exposure({ pid, dayIndex: 4 });
  const recovered = policy.evaluate({ ...input, exposures: [earlier, mixed, coherent] });
  assert.equal(recovered.eligible, true);
  assert.equal(recovered.evidence.dayIndex, 4);
  assert.equal(recovered.comparableExposureCount, 2);
});
