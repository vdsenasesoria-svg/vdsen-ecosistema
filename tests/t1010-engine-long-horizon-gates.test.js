'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const structural = require('../assets/progression-structural-policy.js');
const { exposure } = require('../scripts/engine-validation/synthetic.cjs');

for (const [unit, load] of [['LB', 6], ['LB', 0.5], ['KG', 3], ['KG', 0.25], ['KG', 5.5555556]]) {
  test(`T1010 deload grain never deepens the configured reduction (${load} ${unit})`, () => {
    const latest = exposure({ load, unit });
    latest.unit = unit;
    const result = structural.evaluate({ latest, context: { post: { sleepHours: 5, rpeAverage: 10 } } });
    assert.equal(result.ruleId, 'S-DELOAD');
    assert.equal(result.candidate.components.SETS, 2);
    const target = result.candidate.components.LOAD;
    assert.ok(target === undefined || target >= load * structural.FACTOR.DELOAD_LOAD && target < load);
  });
}
test('T1010 averages cannot overflow from three finite loads', () => {
  const latest = exposure({ load: Number.MAX_VALUE });
  assert.equal(structural.metrics(latest).avgLoad, Number.MAX_VALUE);
});

test('T1010 independent synthetic seed passes all engineering gates over three mesocycles', async () => {
  const { simulate } = await import('../scripts/engine-validation/overnight-long-horizon-sim.mjs');
  const settings = { athletes: 24, seed: 0x18ab2026 };
  const result = simulate(settings);
  assert.equal(result.baseline.scheduled, 2880);
  assert.equal(result.baseline.blockTransitions, 48);
  assert.equal(result.baseline.invalid, 0);
  assert.equal(result.status, 'PASS', JSON.stringify(result.gates));
  assert.deepEqual(result, simulate(settings));
});
