'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const policy = require('../assets/progression-magnitude-policy.js');
const shadow = require('../assets/progression-auto-apply-shadow.js');
const equipment = require('../assets/progression-equipment-resolver.js');
const { freeze, random, fuzzCase } = require('../scripts/engine-validation/overnight-fixtures.cjs');

const SEED = 0x5d5e1005, CASES = 6144;
test(`T1005 ${CASES} deterministic synthetic scenarios (seed ${SEED})`, () => {
  const next = random(SEED), rules = new Set(), profiles = new Set(), levels = new Set(), lifts = new Set();
  for (let i = 0; i < CASES; i++) {
    const { input, profile, level, lift, unit } = fuzzCase(i, next);
    const id = `seed ${SEED}, case ${i}, ${profile}, ${level}, ${lift}, ${unit}`;
    profiles.add(profile); levels.add(level); lifts.add(lift);
    const before = JSON.stringify(input);
    freeze(input);
    const first = policy.evaluate(input);
    const replay = policy.evaluate(input);
    assert.equal(JSON.stringify(first), JSON.stringify(replay), id);
    assert.equal(JSON.stringify(input), before, id);
    assert.equal(first.mode, 'SHADOW', id);
    assert.equal(first.applied, false, id);
    assert.equal(first.numericApplyAllowed, false, id);
    assert.equal(first.actionable, false, id);
    assert.ok(first.reasonCodes.length > 0 && first.reasonCodes.every(code => typeof code === 'string'), id);
    assert.ok(first.candidates.length <= 1, id);
    if (first.ruleId) rules.add(first.ruleId);
    if (profile === 'consistent') assert.notEqual(first.direction, 'DOWN', id);
    if (profile === 'sustained') assert.equal(first.ruleId, 'S-DELOAD', id);
    for (const candidate of first.candidates) {
      for (const value of [candidate.rawCandidate, candidate.finalCandidate, ...Object.values(candidate.components || {})]) {
        assert.ok(value === null || (Number.isFinite(value) && value >= 0 && !Object.is(value, -0)), id);
      }
      if (candidate.dimension !== 'LOAD' || candidate.rawCandidate === null) continue;
      assert.equal(first.evidence.unit, unit, id);
      const ratio = (candidate.rawCandidate - candidate.previousValue) / candidate.previousValue;
      assert.ok(ratio >= -0.1500001 && ratio <= 0.1000001, id);
      const r = equipment.resolveLoad({ currentLoad: candidate.previousValue, desiredLoad: candidate.rawCandidate,
        direction: first.direction, unit, roundingMode: first.direction === 'UP' ? 'FLOOR' : 'CEIL',
        equipment: { loadIncrement: { source: 'COACH_CONFIGURED', kind: 'STEP', min: 0, max: 250, step: 0.25, unit } } });
      if (r.resolutionState === 'RESOLVED') {
        assert.ok(first.direction === 'UP' ? r.realizableLoad <= candidate.rawCandidate : r.realizableLoad >= candidate.rawCandidate, id);
      }
    }
  }
  assert.equal(profiles.size, 6);
  assert.equal(levels.size, 3);
  assert.equal(lifts.size, 4);
  assert.ok(rules.size >= 8);
  assert.equal(shadow.attemptNumericApply().applied, false);
});
