'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const sync = require('../api/_planActivationSync.js');
const cohort = require('../scripts/pilot/numeric-cohort-ops.cjs');
const contract = require('../api/_numericPilotContract.js');
const shadow = require('../assets/progression-auto-apply-shadow.js');

test('sync and cohort extraction share canonical legacy cardio classification', () => {
  for (const cardio of [{ exerciseType: 'CARDIO' }, { tipo: ' cardio ' }, { exerciseType: 'cardio' }]) {
    const plan = { updatedAt: '2026-01-01T00:00:00.000Z', days: [{ exercises: [
      { prescriptionExerciseId: 'pid-strength', sets: [{}] }, { ...cardio, prescriptionExerciseId: 'pid-cardio', sets: [] },
    ] }] };
    const parsed = sync.validateNewPlanForEngine(plan), fleet = cohort.extractPlanPids(plan);
    assert.equal(parsed.ok, true); assert.deepEqual(parsed.pids, ['pid-strength']);
    assert.deepEqual(fleet.pids, parsed.pids); assert.equal(contract.computePidsHash(fleet.pids), parsed.pidsHash);
  }
});

test('legacy cardio never materializes a strength progression record', () => {
  for (const cardio of [{ exerciseType: 'CARDIO' }, { tipo: ' cardio ' }]) {
    const plan = { days: [{ exercises: [{ ...cardio, prescriptionExerciseId: 'pid-cardio' }] }] };
    const result = shadow.materializeRecords({ clientId: 'client', planId: 'plan', activePlanId: 'plan', plan,
      entries: { progrec_1_0: { calculatedAt: '2026-01-01T00:00:00Z', recommendations: [{ prescriptionExerciseId: 'pid-cardio', action: 'increase_load' }] } },
      records: {}, overlays: {}, structural: true, at: '2026-01-02T00:00:00Z' });
    assert.deepEqual(result.created, []);
  }
});

test('conflicting strength type cannot bypass PID validation through cardio alias', () => {
  const plan = { updatedAt: '2026-01-01T00:00:00.000Z', days: [{ exercises: [{ exerciseType: 'strength', tipo: 'cardio', sets: [{}] }] }] };
  assert.equal(sync.validateNewPlanForEngine(plan).ok, false);
  assert.equal(cohort.extractPlanPids(plan).missingPidExercises, 1);
});
