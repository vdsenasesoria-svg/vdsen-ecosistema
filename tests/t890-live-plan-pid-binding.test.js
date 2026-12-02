'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const contract = require('../api/_numericPilotContract.js');

const pids = ['pid_a', 'pid_b'];
const w = { schema: contract.COHORT_SCHEMA, pidsHash: contract.computePidsHash(pids), pidCount: 2 };
const plan = () => ({ days: [{ exercises: [{ prescriptionExerciseId: 'pid_a' },
  { prescriptionExerciseId: 'pid_b' }, { exerciseType: 'cardio' }] }] });

test('numeric cohort binds the entire live PID set, independent of order', () => {
  assert.equal(contract.livePlanPidsMatch(w, plan()), true);
  const p = plan(); p.days[0].exercises.reverse();
  assert.equal(contract.livePlanPidsMatch(w, p), true);
});
test('changed, added, removed, invalid or duplicate PID fails closed', () => {
  for (const change of [
    p => { p.days[0].exercises[1].prescriptionExerciseId = 'other'; },
    p => { p.days[0].exercises.push({ prescriptionExerciseId: 'other' }); },
    p => { p.days[0].exercises.splice(1, 1); },
    p => { delete p.days[0].exercises[1].prescriptionExerciseId; },
    p => { p.days[0].exercises[1].prescriptionExerciseId = 'pid_a'; },
    p => { delete p.days[0].exercises; },
  ]) { const p = plan(); change(p); assert.equal(contract.livePlanPidsMatch(w, p), false); }
});
test('legacy single-PID contract retains its existing targeted checks', () => {
  assert.equal(contract.livePlanPidsMatch({ schema: contract.PILOT_SCHEMA, pid: 'legacy' }, plan()), true);
});
