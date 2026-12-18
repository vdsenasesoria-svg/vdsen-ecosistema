'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const policy = require('../assets/progression-magnitude-policy.js');
const equipment = require('../assets/progression-equipment-resolver.js');
const structural = require('../assets/progression-structural-policy.js');
const { fixture, exposure } = require('../scripts/engine-validation/synthetic.cjs');

const { pid, plan, prescription } = fixture([0, 2], 24);
const evaluate = (exposures, rx = prescription, context) =>
  policy.evaluate({ prescriptionExerciseId: pid, plan, prescription: rx, exposures, context });
const invalid = [
  ['NaN', NaN], ['Infinity', Infinity], ['negative Infinity', -Infinity], ['undefined', undefined],
  ['null', null], ['boolean', true], ['empty', ''], ['whitespace', '   '],
  ['object', {}], ['array', [12]], ['symbol', Symbol('synthetic')], ['negative', -1],
];
for (const [label, value] of [...invalid, ['zero', 0], ['negative zero', -0], ['decimal', 12.5], ['unsafe integer', 1e20]]) {
  test(`T1000 reps reject ${label} without replaying older evidence`, () => {
    const decision = evaluate([exposure(), exposure({ week: 2, reps: null, sets: {
      0: { reps: value }, 1: { reps: value }, 2: { reps: value },
    } })]);
    assert.deepEqual(decision.reasonCodes, ['INVALID_EVIDENCE']);
    assert.deepEqual(decision.candidates, []);
  });
}
for (const [label, value] of [...invalid, ['over upper bound', 6], ['decimal', 3.5]]) {
  test(`T1000 observed RIR rejects ${label}`, () => {
    const decision = evaluate([exposure({ sets: { 2: { rirReal: value } } })]);
    assert.equal(decision.eligible, false);
    assert.ok(decision.reasonCodes.includes('RIR_EVIDENCE_MISSING'));
  });
}
for (const [label, value] of [...invalid, ['negative zero', -0], ['zero load', 0], ['overflow', Number.MAX_VALUE]]) {
  test(`T1000 invalid load never produces a LOAD candidate value for ${label}`, () => {
    const decision = evaluate([exposure({ sets: { 2: { load: value } } })]);
    assert.equal(decision.eligible, false);
    assert.equal(decision.candidates[0].rawCandidate, null);
    assert.ok(decision.reasonCodes.includes('NO_LOAD_BASE'));
    assert.equal(Object.is(decision.candidates[0].previousValue, -0), false);
  });
}
const validGrid = { source: 'COACH_CONFIGURED', unit: 'KG', kind: 'STEP', min: 0, step: 2.5, max: 30 };
for (const [label, changes, reason] of [
  ['negative minimum', { min: -2 }, 'INVALID_INCREMENT_METADATA'],
  ['invalid maximum', { max: NaN }, 'INVALID_INCREMENT_METADATA'],
  ['infinite maximum', { max: Infinity }, 'INVALID_INCREMENT_METADATA'],
  ['maximum below minimum', { max: -1 }, 'INVALID_INCREMENT_METADATA'],
  ['sub-resolution step', { step: 0.0000001 }, 'INVALID_INCREMENT_METADATA'],
  ['zero step', { step: 0 }, 'INVALID_INCREMENT_METADATA'],
  ['inherited source key', { source: 'constructor' }, 'INCREMENT_SOURCE_MISSING'],
  ['incompatible unit', { unit: 'LB' }, 'UNIT_MISMATCH'],
  ['missing bar weight', { kind: 'PLATE_LOADED_BAR', smallestPlate: 0.25 }, 'INVALID_INCREMENT_METADATA'],
  ['overflow plate pair', { kind: 'PLATE_LOADED_BAR', barWeight: 20, smallestPlate: Number.MAX_VALUE }, 'INVALID_INCREMENT_METADATA'],
  ['negative available load', { kind: 'AVAILABLE_LOADS', loads: [-2, 5] }, 'INVALID_INCREMENT_METADATA'],
]) {
  test(`T1000 grid fails closed on ${label}`, () => {
    assert.deepEqual(equipment.describeGrid({ ...validGrid, ...changes }, 'KG'), { ok: false, reason });
  });
}

for (const [label, exposures, reason] of [
  ['empty history', [], 'INSUFFICIENT_COMPARABLE_EXPOSURES'],
  ['corrupt set list', [{ ...exposure(), sets: {} }], 'INVALID_EVIDENCE'],
  ['duplicate same slot', [exposure(), exposure()], 'INVALID_EVIDENCE'],
  ['mixed then duplicate slot', [exposure({ sets: { 1: { unit: 'LB' } } }), exposure()], 'INVALID_EVIDENCE'],
  ['unknown unit at latest slot', [exposure(), exposure({ week: 2, unit: 'stone' })], 'UNIT_MISMATCH'],
  ['plan edited after latest set', [exposure({ sets: { 2: { ts: 0 } } })], 'INSUFFICIENT_COMPARABLE_EXPOSURES'],
  ['unfinished session without sets', [exposure({ setCount: 0 })], 'INSUFFICIENT_COMPARABLE_EXPOSURES'],
]) {
  test(`T1000 ${label}`, () => {
    const decision = evaluate(exposures);
    assert.equal(decision.eligible, false);
    assert.ok(decision.reasonCodes.includes(reason));
  });
}

for (const pause of [2, 4, 8, 12]) {
  test(`T1000 order-independent slots after ${pause} weeks`, () => {
    const older = exposure();
    const newer = exposure({ week: pause + 1, reps: 8 });
    assert.deepEqual(evaluate([newer, older]), evaluate([older, newer]));
    assert.equal(evaluate([newer, older]).ruleId, 'C');
  });
}
for (const [unit, step] of [['KG', 0.25], ['LB', 0.125]]) {
  test(`T1000 ${unit} plate pair has no drift across 24 grid resolutions`, () => {
    let current = 20;
    const profile = { loadIncrement: { ...validGrid, kind: 'PLATE_LOADED_BAR', barWeight: 20, smallestPlate: step / 2, unit } };
    for (let i = 1; i <= 24; i++) {
      const r = equipment.resolveLoad({ currentLoad: current, desiredLoad: 20 + i * step, direction: 'UP', unit, equipment: profile });
      assert.equal(r.resolutionState, 'RESOLVED');
      assert.equal(r.realizableLoad, 20 + i * step);
      current = r.realizableLoad;
    }
  });
}
test('T1000 FLOOR never returns a realizable load above the requested value', () => {
  const r = equipment.resolveLoad({ currentLoad: 10, desiredLoad: 12.499999, direction: 'UP',
    roundingMode: 'FLOOR', unit: 'KG', equipment: { loadIncrement: validGrid } });
  assert.equal(r.realizableLoad, 10);
  assert.equal(r.resolutionState, 'DIRECTION_NOT_REALIZABLE');
});
test('T1000 invalid fatigue evidence cannot fabricate two deload triggers', () => {
  assert.deepEqual(structural.fatigueSignals({ rpeAverage: 999 }, { hrv: -10 }, { hrv: 100 }),
    { triggers: [], isDeload: false });
});
test('T1000 malformed rep range cannot imply progression at its ceiling', () => {
  const r = evaluate([exposure()], { ...prescription, repsRange: { min: 12, max: 8 } });
  assert.ok(r.reasonCodes.includes('TARGET_NOT_NUMERIC'));
  assert.equal(r.eligible, false);
});
test('T1000 negative rest cannot yield a rest candidate', () => {
  const rx = { ...prescription, sets: prescription.sets.map(s => ({ ...s, restSeconds: -60 })) };
  const r = evaluate([exposure({ reps: 8 })], rx);
  assert.equal(r.eligible, false);
  assert.ok(r.reasonCodes.includes('NO_REST_BASE'));
});
test('T1000 technique reduction cannot convert missing load into a measured baseline', () => {
  const ex = exposure({ sets: { 0: { load: null, ics: 5 }, 1: { ics: 5 }, 2: { ics: 5 } } });
  assert.equal(structural.metrics(ex).avgLoad, null);
  assert.notEqual(evaluate([ex], prescription, { structural: {} }).ruleId, 'S-ICS-LT6');
});
