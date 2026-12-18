'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const policy = require('../../assets/progression-magnitude-policy.js');
const structural = require('../../assets/progression-structural-policy.js');
const equipment = require('../../assets/progression-equipment-resolver.js');
const shadow = require('../../assets/progression-auto-apply-shadow.js');
const topology = require('../../api/_vdsen-topology.js');
const { fixture, exposure, appendExposure } = require('../../scripts/engine-validation/synthetic.cjs');
const { compareVolume } = require('../../scripts/engine-validation/volume.cjs');
const { batch } = require('../../scripts/engine-validation/simulate.cjs');

function decision(samples, context, fixed = false) {
  const { pid, plan, prescription } = fixture();
  if (fixed) delete prescription.repsRange;
  return policy.evaluate({ prescriptionExerciseId: pid, plan, prescription, context,
    exposures: samples.map((sample, index) => exposure({ dayIndex: index * 2, ...sample })) });
}

const cases = [
  ['at ceiling', [{}, {}], 'DP', 'LOAD', true],
  ['matched performance below ceiling', [{ reps: 10 }, { reps: 10 }], 'MAINTAIN', null, false],
  ['harder RIR after more reps', [{}, { reps: 13, rir: 0 }], 'D', null, false],
  ['easier RIR with room left', [{ reps: 10, rir: 2 }, { reps: 10, rir: 2 }], 'A', 'REPS', true],
  ['partial completion at target effort', [{ reps: 9 }], 'C', 'REST', true],
  ['repeated loss at target effort', [{ reps: 9 }, { reps: 8 }], 'C+E', null, false],
  ['unit change excludes the incomparable history', [{ unit: 'LB' }, {}], 'DP', 'LOAD', true],
  ['incomplete with harder effort', [{ reps: 8, rir: 0 }], 'D+E', null, false],
  ['interrupted with no working sets finished', [{ sets: { 0: { done: false }, 1: { done: false }, 2: { done: false } } }], null, null, false],
  ['assistance represented as negative load', [{ load: -20 }], 'DP', 'LOAD', false],
  ['bodyweight with zero external load', [{ load: 0 }], 'DP', 'LOAD', false],
  ['positive external load', [{ load: 25 }], 'DP', 'LOAD', true],
  ['warm-up and intensification excluded', [{ reps: [8, 13, 14], sets: { 1: { warmup: true }, 2: { intensification: true } } }], 'C', 'REST', true],
  ['last set can drive an increase despite earlier low reps under current T873 policy', [{ reps: [8, 8, 12] }], 'DP', 'LOAD', true],
  ['a single high exposure after a neutral prior', [{ reps: 10 }, {}], 'DP', 'LOAD', false],
];
for (const [name, data, rule, dimension, eligible] of cases) test(name, () => {
  const result = decision(data);
  assert.equal(result.ruleId, rule);
  assert.equal(result.dimension, dimension);
  assert.equal(result.eligible, eligible);
  assert.equal(result.numericApplyAllowed, false);
});

test('fatigue precedence, injury signal and missing data have distinct outcomes', () => {
  assert.equal(decision([]).eligible, false);
  assert.equal(decision([{}], { readinessVeto: true }).eligible, false);
  assert.equal(policy.evaluate({ ...fixture(), prescriptionExerciseId: 'synthetic-pid',
    exposures: [{ ...exposure(), painFlag: true }] }).eligible, false);
  const tired = decision([{}], { structural: { entries: { postsession_1_0: { sleepHours: 5, rpeAverage: 10 } } } });
  assert.equal(tired.ruleId, 'S-DELOAD');
  assert.equal(tired.candidates.length, 1);
  assert.equal(structural.fatigueSignals({ autoClosed: true, sleepHours: 4, rpeAverage: 10 }).isDeload, false);
  assert.equal(structural.fatigueSignals({ partial: true, sleepHours: 4, rpeAverage: 10 }).isDeload, false);
  assert.equal(structural.fatigueSignals(null, { energia: 2, hrv: 70 }, { hrv: 100 }).isDeload, true);
  assert.equal(structural.fatigueSignals({ sleepHours: 5 }).isDeload, false);
});

test('equipment resolution verifies the grid without inferring interchangeable implements', () => {
  const sample = { currentLoad: 20, desiredLoad: 21, direction: 'UP', unit: 'KG' };
  const resolve = meta => equipment.resolveLoad({ ...sample, equipment: { equipmentId: 'synthetic-equipment',
    ...(meta && { loadIncrement: { unit: 'KG', source: 'COACH_CONFIGURED', ...meta } }) } });
  assert.equal(resolve().resolutionState, 'UNRESOLVED_EQUIPMENT_INCREMENT');
  assert.equal(resolve({ kind: 'AVAILABLE_LOADS', loads: [20, 30] }).resolutionState, 'DIRECTION_NOT_REALIZABLE');
  assert.equal(resolve({ kind: 'STEP', min: 21, step: 2.5 }).realizableLoad, 21);
  assert.equal(resolve({ kind: 'PLATE_LOADED_BAR', barWeight: 20, smallestPlate: 0.5 }).realizableLoad, 21);
  assert.equal(resolve({ kind: 'STEP', step: 1, unit: 'LB' }).resolutionState, 'UNIT_MISMATCH');
});

test('topology patterns repeat over day offsets and the engine targets the next PID slot', () => {
  for (const [id, sequence] of Object.entries({
    ONE_ON_ONE_OFF: 'TR', TWO_ON_ONE_OFF: 'TTR', THREE_ON_ONE_OFF: 'TTTR', FOUR_ON_ONE_OFF: 'TTTTR',
    FIVE_ON_TWO_OFF: 'TTTTTRR', SIX_ON_ONE_OFF: 'TTTTTTR', CUSTOM: 'TRRT',
  })) {
    const custom = id === 'CUSTOM' ? [...sequence].map(c => c === 'T' ? 'TRAIN' : 'REST') : undefined;
    assert.equal(topology.generateTopologyCalendar(id, 2 * sequence.length, custom).map(c => c[0]).join(''), sequence.repeat(2), id);
  }
  for (let days = 3; days <= 7; days++) {
    const indices = Array.from({ length: days }, (_, i) => i);
    const { plan, pid } = fixture(indices, 4);
    assert.deepEqual(shadow.resolveNextExposure(plan, pid, 3, days - 1), { week: 4, dayIndex: 0 });
    assert.equal(shadow.resolveNextExposure(plan, pid, 4, days - 1), null);
  }
});

test('month and year boundaries and different timestamp offsets preserve the prescribed slot', () => {
  const { plan, pid, clientId, planId } = fixture([0, 2, 4], 6);
  plan.updatedAt = '2026-01-01T00:00:00Z';
  for (const at of ['2026-02-28T23:55:00-06:00', '2026-03-01T06:55:00+01:00',
    '2026-12-31T23:55:00-06:00', '2027-01-01T01:55:00-04:00']) {
    const entries = {};
    const sets = Object.fromEntries([0, 1, 2].map(i => [i, { ts: Date.parse(at) - 60_000 + i }]));
    appendExposure(entries, { week: 5, dayIndex: 4, pid, sets });
    entries.progrec_5_4 = { calculatedAt: at,
      recommendations: [{ prescriptionExerciseId: pid, action: 'increase_load', newLoad: 102.5 }] };
    const result = shadow.materializeRecords({ plan, clientId, planId, activePlanId: planId, entries, at });
    assert.equal(result.created.length, 1);
    const record = result.records[result.created[0]];
    assert.deepEqual(record.nextExposure, { week: 6, dayIndex: 0 });
    assert.equal(record.magnitude.evidence.dayIndex, 4);
  }
});

test('materialization retries are idempotent and logs without progrec cannot seed a record', () => {
  const { plan, pid, clientId, planId } = fixture();
  const at = '2026-09-28T00:00:00.000Z';
  const entries = {};
  appendExposure(entries, { pid });
  const input = { plan, clientId, planId, activePlanId: planId, entries, at };
  assert.equal(shadow.materializeRecords(input).created.length, 0);
  entries.progrec_1_0 = { calculatedAt: at, recommendations: [{ prescriptionExerciseId: pid, action: 'increase_load', newLoad: 102.5 }] };
  const first = shadow.materializeRecords(input);
  const second = shadow.materializeRecords({ ...input, records: first.records });
  assert.equal(first.created.length, 1);
  assert.equal(second.created.length, 0);
  assert.deepEqual(second.records, first.records);
  assert.equal(shadow.materializeRecords({ ...input, activePlanId: 'synthetic-replacement' }).created.length, 0);
});

test('fractional volume identifies duplicates, stabilizers and excluded segments independently', () => {
  const base = { state: 'EXECUTED', kind: 'working', setKey: 'synthetic-1',
    primary: ['pectoral', 'pectoral'], secondary: ['triceps', 'delt_anterior'], stabilizers: ['delt_anterior'] };
  const volume = compareVolume([base, base, { ...base, kind: 'drop', setKey: 'synthetic-2' },
    { ...base, state: 'PRESCRIBED' }]);
  assert.deepEqual(volume.physicalSets, { EXECUTED: 1, PRESCRIBED: 1 });
  assert.deepEqual(volume.attribution.EXECUTED.triceps.estimates, { fractional: 0.5, directOnly: 0, total: 1 });
  assert.equal(volume.attribution.EXECUTED.delt_anterior.estimates.fractional, 0);
  assert.equal(volume.ignoredSegments, 1);
  assert.equal(compareVolume([base, { ...base, primary: ['dorsal_ancho'] }]).conflicts, 1);
});

test('longitudinal simulator deterministically produces synthetic-only bounded scenarios', () => {
  const result = batch(2, 956);
  assert.deepEqual(result, batch(2, 956));
  assert.equal(result.scenarios, 100);
  assert.ok(result.totals.loadUp > 0 && result.totals.deload > 0);
  assert.equal(result.totals.contradictory, 0);
  assert.equal(result.totals.duplicateReplays, result.scenarios);
  assert.equal(result.totals.duplicateRecords, 0);
  assert.ok(result.highestLoad <= 160);
});
