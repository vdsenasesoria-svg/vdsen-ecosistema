'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const sync = require('../api/_planActivationSync.js');
const cohort = require('../scripts/pilot/numeric-cohort-ops.cjs');
const contract = require('../api/_numericPilotContract.js');
const shadow = require('../assets/progression-auto-apply-shadow.js');
const eligibility = require('../api/_clientEligibility.js');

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

test('cardio without PID is not required for strength eligibility', () => {
  const client = { status: 'active', coachId: 'coach', activePlanId: 'plan' };
  const plan = { clientId: 'client', coachId: 'coach', status: 'active', updatedAt: '2026-01-01T00:00:00.000Z',
    days: [{ exercises: [{ prescriptionExerciseId: 'strength', sets: [{}] }, { tipo: ' CARDIO ', sets: [] }] }] };
  assert.equal(sync.validateNewPlanForEngine(plan).ok, true);
  assert.equal(cohort.extractPlanPids(plan).missingPidExercises, 0);
  assert.equal(eligibility.validateActivePlan(client, plan, 'plan', 'client').valid, true);
});

test('PID shared by cardio and strength is rejected regardless of order', () => {
  for (const reverse of [false, true]) {
    const exercises = [{ prescriptionExerciseId: 'pid', sets: [{}] }, { tipo: ' CARDIO ', prescriptionExerciseId: 'pid', sets: [] }];
    if (reverse) exercises.reverse();
    const client = { status: 'active', coachId: 'coach', activePlanId: 'plan' };
    const plan = { clientId: 'client', coachId: 'coach', status: 'active', updatedAt: '2026-01-01T00:00:00.000Z', days: [{ exercises }] };
    assert.equal(sync.validateNewPlanForEngine(plan).ok, false);
    assert.ok(cohort.extractPlanPids(plan).duplicatePidExercises > 0);
    assert.equal(eligibility.validateActivePlan(client, plan, 'plan', 'client').valid, false);
    const result = shadow.materializeRecords({ clientId: 'client', planId: 'plan', activePlanId: 'plan', plan,
      entries: { progrec_1_0: { calculatedAt: '2026-01-01T00:00:00Z', recommendations: [{ prescriptionExerciseId: 'pid', action: 'increase_load' }] } },
      records: {}, overlays: {}, structural: true, at: '2026-01-02T00:00:00Z' });
    assert.deepEqual(result.created, []);
  }
});

test('malformed PIDs and same-day cardio duplicates fail closed across admission paths', () => {
  const cases = [
    [{ prescriptionExerciseId: ' p ', sets: [{}] }, { tipo: 'cardio', sets: [] }],
    [{ prescriptionExerciseId: 'p', sets: [{}] }, { tipo: 'cardio', prescriptionExerciseId: ' p ', sets: [] }],
    [{ prescriptionExerciseId: 'p', sets: [{}] }, { tipo: 'cardio', prescriptionExerciseId: 'c', sets: [] }, { tipo: 'cardio', prescriptionExerciseId: 'c', sets: [] }],
    [{ prescriptionExerciseId: 'p', sets: [{}] }, { tipo: 'cardio', prescriptionExerciseId: 7, sets: [] }],
  ];
  for (const exercises of cases) {
    const client = { status: 'active', coachId: 'coach', activePlanId: 'plan' };
    const plan = { clientId: 'client', coachId: 'coach', status: 'active', updatedAt: '2026-01-01T00:00:00.000Z', days: [{ exercises }] };
    assert.equal(sync.validateNewPlanForEngine(plan).ok, false);
    const result = cohort.extractPlanPids(plan);
    assert.ok(result.missingPidExercises > 0 || result.duplicatePidExercises > 0);
    assert.equal(eligibility.validateActivePlan(client, plan, 'plan', 'client').valid, false);
    const manifest = cohort.buildCohortsFromRoster([{ ...client, _id: 'client' }], { plan });
    assert.equal(manifest.cohorts.length, 0);
    assert.equal(manifest.classifications[0].numericStatus, 'EXCLUDED');
  }
});

test('same strength PID across different days retains one authorized identity', () => {
  const client = { status: 'active', coachId: 'coach', activePlanId: 'plan' };
  const plan = { clientId: 'client', coachId: 'coach', status: 'active', updatedAt: '2026-01-01T00:00:00.000Z',
    days: [{ exercises: [{ prescriptionExerciseId: 'p', sets: [{}] }] }, { exercises: [{ prescriptionExerciseId: 'p', sets: [{}] }] }] };
  const s = sync.validateNewPlanForEngine(plan), f = cohort.extractPlanPids(plan);
  assert.equal(eligibility.validateActivePlan(client, plan, 'plan', 'client').valid, true);
  assert.equal(s.ok, true); assert.equal(f.duplicatePidExercises, 0);
  assert.deepEqual(s.pids, ['p']); assert.deepEqual(f.pids, s.pids);
  assert.equal(cohort.buildCohortsFromRoster([{ ...client, _id: 'client' }], { plan }).cohorts.length, 1);
});
