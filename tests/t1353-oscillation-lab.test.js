'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { classify } = require('../scripts/engine-validation/oscillation-t1353.cjs');
test('T1353.1 classification partitions every direction change (cross + reversal) and reversals partition into deload/safety/noise', () => {
  const ev = (i, dimension, appliedDelta, extra) => Object.assign({ kind: 'ADJUSTED', i, dimension, appliedDelta, rule: 'A', safety: false, fatigueSignal: [] }, extra || {});
  const c = classify([ev(1, 'LOAD', 2.5), ev(2, 'REPS', -1), ev(3, 'REPS', 1), ev(4, 'REPS', -1), ev(9, 'LOAD', 2.5), ev(10, 'LOAD', -2.5, { safety: true }), ev(12, 'DELOAD', -1, { rule: 'DELOAD' }), ev(13, 'LOAD', 2.5)]);
  assert.equal(c.changes, c.cross + c.reversals);
  assert.equal(c.reversals, c.legitDeload + c.legitSafety + c.noise);
  assert.deepEqual({ cross: c.cross, noise: c.noise, legitSafety: c.legitSafety, legitDeload: c.legitDeload, noiseWithin3: c.noiseWithin3 }, { cross: 2, noise: 2, legitSafety: 1, legitDeload: 1, noiseWithin3: 2 });
});
test('T1353.2 the lab reproduces the simulator\'s own oscillation counter exactly (same stream, finer classes)', () => {
  const { simulate } = require('../scripts/engine-validation/simulate.cjs');
  for (const profile of ['intermediate', 'lowRecovery']) for (const seed of [1353, 1354, 1355]) {
    const events = []; const r = simulate(profile, 24, seed, { observe: (e) => { if (e.kind) events.push(e); } });
    assert.equal(classify(events).changes, r.counts.oscillations, profile + seed);
  }
});
