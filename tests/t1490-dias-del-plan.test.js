'use strict';
// T1490: a session is addressed by the position of its day in the plan. Plans that number dayIndex from 1 missed every lookup by one day (IDENTITY_CONFLICT).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const E = require('../assets/progression-effective-prescription.js');
const S = require('../assets/progression-auto-apply-shadow.js');

const plan = (numbers) => ({ clientId: 'c', weeks: 4, updatedAt: '2026-01-01T00:00:00.000Z',
  days: numbers.map((dayIndex, i) => ({ dayIndex, exercises: [{ prescriptionExerciseId: 'pid-' + i, sets: [{ repsTarget: 10 }] }] })) });

test('only the 1..n shape of three days or more is re-read by position; every other plan is returned untouched and the input is never written', () => {
  const one = plan([1, 2, 3]), copy = JSON.parse(JSON.stringify(one));
  assert.deepEqual(E.sessionDays(one).map((d) => d.dayIndex), [0, 1, 2]);
  assert.deepEqual(one, copy, 'the plan object keeps its own numbering');
  assert.deepEqual(E.sessionDays({ days: E.sessionDays(one) }).map((d) => d.dayIndex), [0, 1, 2], 're-reading is stable');
  for (const numbers of [[0, 1, 2], [0, 2, 4], [3, 2, 1], [1, 3, 5], [2, 3, 4], [1], [1, 2]]) {
    const p = plan(numbers);
    assert.equal(E.sessionDays(p), p.days, JSON.stringify(numbers));
  }
  assert.deepEqual(E.sessionDays(null), []);
});

test('the source session and the next exposure of a plan numbered from 1 are the same as when numbered from 0', () => {
  const input = (numbers) => ({ clientId: 'c', planId: 'p', activePlanId: 'p', plan: plan(numbers), week: 1, dayIndex: 0,
    calculatedAt: '2026-01-02T00:00:00.000Z', interventions: [], recommendation: { prescriptionExerciseId: 'pid-0', action: 'increase_reps', newReps: 11 } });
  const a = S.assess(input([1, 2, 3])), b = S.assess(input([0, 1, 2]));
  assert.deepEqual(a, b);
  assert.equal(a.state, S.STATES.PENDING);
  assert.deepEqual(a.nextExposure, { week: 2, dayIndex: 0 });
  assert.deepEqual(S.resolveNextExposure(plan([1, 2, 3]), 'pid-1', 1, 0), { week: 1, dayIndex: 1 });
});
