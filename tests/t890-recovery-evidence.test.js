'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const sync = require('../api/_planActivationSync.js');

function fixture() {
  const plan = { coachId: 'coach', clientId: 'client', updatedAt: '2026-01-01T00:00:00.000Z',
    days: [{ exercises: [{ prescriptionExerciseId: 'pid-1' }] }] };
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
    x => { x.mesoLog.entries.a.reps = 6; }, x => { x.rootLog = null; },
  ]) { const candidate = fixture(); mutate(candidate); assert.equal(sync.validateRecoveryEvidence(candidate).ok, false); }
});
