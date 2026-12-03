'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const sync = require('../api/_planActivationSync.js');

function fixture() {
  const plan = { coachId: 'coach', clientId: 'client', updatedAt: '2026-01-01T00:00:00.000Z',
    days: [{ exercises: [{ prescriptionExerciseId: 'pid-1', sets: [{}] }] }] };
  const check = sync.validateNewPlanForEngine(plan);
  const log = { planId: 'plan', currentWeek: 2, entries: { a: { reps: 5 } }, exerciseHistory: { a: [1] }, exerciseUnits: { a: 'kg' } };
  return { coachUid: 'coach', clientId: 'client', client: { coachId: 'coach', activePlanId: 'plan' }, plan,
    operationId: 'operation1', operation: { operationId: 'operation1', coachUid: 'coach', clientId: 'client', planId: 'plan',
      planUpdatedAt: plan.updatedAt, pids: check.pids, pidsHash: check.pidsHash, pidCount: check.pidCount },
    rootLog: log, mesoLog: structuredClone(log) };
}
test('recovery evidence binds current owner, plan, version, PIDs and existing logs', () => {
  const f = fixture(), before = structuredClone(f);
  assert.equal(sync.validateRecoveryEvidence(f).ok, true);
  assert.deepEqual(f, before);
  for (const mutate of [
    x => { x.client.coachId = 'other'; }, x => { x.client.activePlanId = 'other'; },
    x => { x.operation.operationId = 'other'; }, x => { x.plan.updatedAt = '2026-02-01T00:00:00.000Z'; },
    x => { x.plan.days[0].exercises[0].prescriptionExerciseId = 'pid-2'; },
    x => { x.operation.pidsHash = 'invalid'; }, x => { delete x.operation.planUpdatedAt; },
    x => { x.plan.days[0].exercises.push(null); }, x => { x.plan.days.push({ exercises: [] }); },
    x => { delete x.plan.days[0].exercises[0].sets; }, x => { x.plan.days[0].exercises[0].sets = []; },
    x => { x.plan.days[0].exercises[0].sets = [null]; }, x => { x.plan.days[0].exercises[0].sets = [9]; },
    x => { x.mesoLog.entries.a.reps = 6; }, x => { x.rootLog = null; },
  ]) { const candidate = fixture(); mutate(candidate); assert.equal(sync.validateRecoveryEvidence(candidate).ok, false); }
});

test('invalid raw PIDs and null hashes cannot prove recovery evidence', () => {
  for (const pid of ['bad pid', ' pid-1 ', '', '*']) {
    const f = fixture(); f.plan.days[0].exercises[0].prescriptionExerciseId = pid;
    f.operation.pids = [pid]; f.operation.pidsHash = null;
    assert.equal(sync.validateRecoveryEvidence(f).ok, false, pid);
  }
  const duplicate = fixture(); duplicate.plan.days[0].exercises.push({ prescriptionExerciseId: 'pid-1' });
  duplicate.operation.pidsHash = null;
  assert.equal(sync.validateRecoveryEvidence(duplicate).ok, false);
});

test('matching invalid log values are not accepted as recovery evidence', () => {
  for (const value of [NaN, Infinity, -0, undefined]) {
    const f = fixture(); f.rootLog.entries.a.reps = value; f.mesoLog.entries.a.reps = value;
    assert.equal(sync.validateRecoveryEvidence(f).ok, false);
  }
});

test('unrelated root metadata and distinct update times do not invalidate matching log evidence', () => {
  const f = fixture(); f.rootLog.seguimientoSummary = { pendingReviewCount: 1 }; f.rootLog.updatedAt = 1; f.mesoLog.updatedAt = 2;
  const before = structuredClone(f);
  assert.equal(sync.validateRecoveryEvidence(f).ok, true);
  assert.deepEqual(f, before);
});

test('legacy cardio uses canonical type normalization without relaxing strength PIDs', () => {
  for (const cardio of [{ exerciseType: 'CARDIO' }, { tipo: ' cardio ' }]) {
    const f = fixture(); f.plan.days[0].exercises.push({ ...cardio, sets: [] });
    assert.equal(sync.validateRecoveryEvidence(f).ok, true);
  }
  const f = fixture(); f.plan.days[0].exercises.push({ exerciseType: 'strength', tipo: 'cardio', sets: [{}] });
  assert.equal(sync.validateRecoveryEvidence(f).ok, false);
});
