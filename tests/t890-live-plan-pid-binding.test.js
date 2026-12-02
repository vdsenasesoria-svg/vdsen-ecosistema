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

test('proposed plan content digest is stable across key ordering and sensitive to prescription changes', () => {
  const a = { updatedAt: '2026-01-01T00:00:00Z', days: [{ exercises: [{ prescriptionExerciseId: 'p1', sets: [{ reps: 8 }] }] }] };
  const b = { days: [{ exercises: [{ sets: [{ reps: 8 }], prescriptionExerciseId: 'p1' }] }], updatedAt: a.updatedAt };
  const digest = contract.computePlanContentHash(a);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal(contract.computePlanContentHash(b), digest);
  b.days[0].exercises[0].sets[0].reps = 9;
  assert.notEqual(contract.computePlanContentHash(b), digest);
});

test('proposed plan content digest rejects non-JSON values rather than coercing them', () => {
  const sparse = []; sparse.length = 1;
  for (const value of [undefined, NaN, Infinity, -0, 9007199254740992, sparse, new Date()]) {
    assert.equal(contract.computePlanContentHash({ value }), null);
  }
});
