'use strict';
// T1091/T1092: the Coach can see, without opening Firestore, what the engine still needs and how each record ended.
const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../assets/engine-diagnostics.js');

const plan = { updatedAt: '2026-12-01T00:00:00.000Z', days: [{ dayIndex: 0, exercises: [{ prescriptionExerciseId: 'p1', sets: [{}, {}, {}] }, { prescriptionExerciseId: 'p2', sets: [{}, {}] }, { prescriptionExerciseId: 'c1', exerciseType: 'cardio' }] }] };
const set = (w, d, e, s) => ['log_' + w + '_' + d + '_' + e + '_s' + s, { done: true, carga: '50', reps: '8', ts: 1 }];
const entries = (...pairs) => Object.fromEntries(pairs);
const sets = (n, w = 1, d = 0) => Array.from({ length: n }, (_, i) => set(w, d, i < 3 ? 0 : 1, i % 3));

test('T1091-1 every stage of the gap is named from the persisted logbook alone', () => {
  assert.equal(D.evaluationGap({ entries: {} }, plan).stage, 'NO_SETS');
  assert.equal(D.evaluationGap(null, plan).stage, 'NO_SETS');
  const partial = D.evaluationGap({ entries: entries(...sets(3)) }, plan);
  assert.equal(partial.stage, 'SETS_PARTIAL'); assert.match(partial.detail, /3 de 5 series/);
  const full = D.evaluationGap({ entries: entries(...sets(5)) }, plan);
  assert.equal(full.stage, 'SESSION_OPEN'); assert.match(full.detail, /5 de 5 series/);
  const closed = D.evaluationGap({ entries: entries(...sets(5), ['done_1_0', { ts: 2 }]) }, plan);
  assert.equal(closed.stage, 'AWAITING_POSTSESSION'); assert.equal(closed.recoverable, false);
  const post = D.evaluationGap({ entries: entries(...sets(5), ['done_1_0', { ts: 2 }], ['postsession_1_0', { ts: 2 }]) }, plan);
  assert.equal(post.stage, 'AWAITING_RECOMMENDATION'); assert.equal(post.recoverable, true); assert.equal(post.state, 'pending');
  const evaluated = D.evaluationGap({ entries: entries(...sets(5), ['done_1_0', {}], ['postsession_1_0', {}], ['progrec_1_0', { recommendations: [] }]) }, plan);
  assert.equal(evaluated.stage, 'EVALUATED'); assert.equal(evaluated.state, 'ok');
});
test('T1091-2 it follows the NEWEST trained session and ignores older ones and sets that are not done', () => {
  const e = entries(...sets(5, 1, 0), ['done_1_0', {}], ['postsession_1_0', {}], ['progrec_1_0', {}], ...sets(2, 2, 0));
  const g = D.evaluationGap({ entries: e }, plan);
  assert.equal(g.stage, 'SETS_PARTIAL'); assert.equal(g.week, 2);
  const undone = D.evaluationGap({ entries: { 'log_1_0_0_s0': { done: false } } }, plan);
  assert.match(undone.detail, /0 de 5 series/);
});
test('T1091-3 without a plan it still names the stage and never invents a total', () => {
  const g = D.evaluationGap({ entries: entries(...sets(2)) }, null);
  assert.equal(g.stage, 'SESSION_OPEN'); assert.doesNotMatch(g.detail, / de \d+ series/);
});
test('T1091-4 the gap reveals no identity: coordinates and counts only', () => {
  const g = D.evaluationGap({ entries: entries(...sets(5), ['done_1_0', {}], ['postsession_1_0', {}]), clientId: 'client-private', email: 'a@b.c' }, plan);
  assert.doesNotMatch(JSON.stringify(g), /client-private|a@b\.c|@/);
});
test('T1091-5 every outcome of the taxonomy is reachable from a persisted record, and a pending record has none', () => {
  const o = (r, c) => (D.classifyOutcome(r, c) || {}).code || null;
  assert.equal(o({ state: 'APPLIED' }), 'MATERIALIZED');
  assert.equal(o({ state: 'REJECTED' }), 'REJECTED');
  assert.equal(o({ state: 'STALE' }), 'STALE');
  assert.equal(o({ state: 'STALE' }, { standing: 'LATE' }), 'WINDOW_EXPIRED');
  assert.equal(o({ state: 'PENDING' }, { standing: 'LATE' }), 'WINDOW_EXPIRED');
  assert.equal(o({ state: 'PENDING' }, { stopped: true }), 'BLOCKED_BY_STOP');
  assert.equal(o({ state: 'PENDING', reasonCodes: ['NO_ADJUSTMENT_NEEDED'] }), 'NO_CHANGE');
  assert.equal(o({ reasonCode: 'ORIGINAL_PRESENT' }), 'DUPLICATE');
  assert.equal(o({ state: 'PENDING', errorCode: 'unavailable' }), 'ERROR_RECOVERABLE');
  assert.equal(o({ state: 'PENDING', errorCode: 'permission-denied' }), 'ERROR_UNEXPECTED');
  assert.equal(o({ state: 'PENDING' }), null); assert.equal(o(null), null);
  assert.deepEqual(Object.keys(D.OUTCOMES).sort(), ['BLOCKED_BY_STOP', 'DUPLICATE', 'ERROR_RECOVERABLE', 'ERROR_UNEXPECTED', 'MATERIALIZED', 'NO_CHANGE', 'REJECTED', 'STALE', 'WINDOW_EXPIRED']);
});
test('T1091-6 the Coach panel gets the new row and the last decision uses the outcome label; authority text is unchanged', () => {
  const base = { clientId: 'x', activePlanId: 'plan-1', plan: { ...plan, clientId: 'x', days: plan.days.map(d => ({ ...d, exercises: d.exercises.map(e => ({ ...e })) })) }, status: null };
  const meso = { planId: 'plan-1', updatedAt: 1, entries: entries(...sets(5), ['done_1_0', {}], ['postsession_1_0', {}]),
    progressionApplications: { a: { planId: 'plan-1', state: 'APPLIED', updatedAt: 5, exerciseNameSnapshot: 'Press' } } };
  const rows = D.diagnose({ ...base, meso });
  const row = k => rows.find(r => r.key === k);
  assert.equal(row('evaluation').state, 'pending'); assert.match(row('evaluation').detail, /recuperarla/);
  assert.match(row('decision').detail, /^Aplicada al plan/);
  assert.equal(row('authority').state, 'pending'); assert.match(row('authority').detail, /no cambia cargas/);
  assert.equal(D.diagnose({ ...base, meso: null }).some(r => r.key === 'evaluation'), false, 'no logbook, no evaluation row');
});
