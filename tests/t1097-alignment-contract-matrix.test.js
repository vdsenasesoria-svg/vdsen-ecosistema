'use strict';
// T1097: ONE contract for "what is a valid log state of a closed-cohort member". The read-only fleet audit and the protected realignment both call
// classifyClosedAlignmentLogState; this matrix pins the accepted shapes and the rejected ones side by side. Synthetic data only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { classifyClosedAlignmentLogState } = require('../scripts/pilot/operational-source-migration.cjs');

const OLD = 'plan_prev_1', NEW = 'plan_new_2', THIRD = 'plan_other_3';
const PIDS = ['pid_0', 'pid_1', 'pid_2', 'pid_3', 'pid_4', 'pid_5'];
const sets = (planPids) => Object.fromEntries(planPids.slice(0, 4).map((p, i) => ['log_1_' + (i % 2) + '_' + i + '_s0', { carga: String(40 + i), reps: '8', unit: 'KG', ts: 1700000000000 + i, done: true, source: { week: 1, dayIndex: i % 2 }, prescriptionExerciseId: p }]));
const history = () => Object.fromEntries(PIDS.map((p, i) => [p, { lastWeight: 50 + i, lastReps: 8 }]));
const doc = (planId, over) => Object.assign({ planId, currentWeek: 3, entries: sets(PIDS), exerciseHistory: history(), exerciseUnits: {} }, over || {});
const MARK = { exsub_1_1_0: { nombre: 's', original: 'o', nota: 'n' }, exskip_2_0_3: {} };
const run = (o) => classifyClosedAlignmentLogState(Object.assign({ activePlanId: NEW, planPids: PIDS }, o));
const ok = (r) => r.status;

test('T1097-1 ACCEPTED: legitimate mirror of the active plan with real sets and history', () => {
  assert.equal(ok(run({ root: doc(NEW), meso: doc(NEW), priorArchive: null })), 'CONFIRMED_MIRROR');
});
test('T1097-2 ACCEPTED: new plan, mesocycle never opened or holding only substitution/skip markers, root still the archived predecessor', () => {
  const root = doc(OLD), archive = doc(OLD);
  assert.equal(ok(run({ root, meso: null, priorArchive: archive })), 'UNSTARTED_MESOCYCLE');
  assert.equal(ok(run({ root, meso: doc(NEW, { currentWeek: 1, entries: MARK }), priorArchive: archive })), 'UNSTARTED_MESOCYCLE');
});
test('T1097-3 REJECTED: the same mesocycle with ONE real executed set is not unstarted', () => {
  const root = doc(OLD), archive = doc(OLD);
  const withSet = doc(NEW, { currentWeek: 1, entries: Object.assign({}, MARK, { log_1_0_0_s0: { carga: '40', reps: '8', unit: 'KG', ts: 1, done: true } }) });
  assert.equal(ok(run({ root, meso: withSet, priorArchive: archive })), 'INVALID');
});
test('T1097-4 REJECTED: root of an earlier plan WITHOUT an archive that preserves it (history would be lost)', () => {
  assert.equal(ok(run({ root: doc(OLD), meso: null, priorArchive: null })), 'INVALID');
  const lossy = doc(OLD); delete lossy.entries.log_1_0_0_s0;
  assert.equal(ok(run({ root: doc(OLD), meso: null, priorArchive: lossy })), 'INVALID');
});
test('T1097-5 REJECTED: real divergence between root and mesocycle of the SAME plan (entries, week, history)', () => {
  const m = doc(NEW); m.entries.log_1_0_0_s0 = Object.assign({}, m.entries.log_1_0_0_s0, { carga: '99' });
  assert.equal(ok(run({ root: doc(NEW), meso: m, priorArchive: null })), 'INVALID', 'entries');
  assert.equal(ok(run({ root: doc(NEW), meso: doc(NEW, { currentWeek: 4 }), priorArchive: null })), 'INVALID', 'week');
  const h = history(); h.pid_0 = { lastWeight: 1, lastReps: 1 };
  assert.equal(ok(run({ root: doc(NEW), meso: doc(NEW, { exerciseHistory: h }), priorArchive: null })), 'INVALID', 'history');
});
test('T1097-6 REJECTED: replaced plan (the mesocycle belongs to a third plan) and wrong identity (root of the active plan next to a foreign mesocycle)', () => {
  assert.equal(ok(run({ root: doc(OLD), meso: doc(THIRD, { currentWeek: 1, entries: MARK }), priorArchive: doc(OLD) })), 'INVALID');
  assert.equal(ok(run({ root: doc(NEW), meso: doc(THIRD), priorArchive: null })), 'INVALID');
  assert.equal(ok(run({ root: doc(NEW), meso: doc(NEW, { currentWeek: 1, entries: MARK }), priorArchive: doc(OLD) })), 'INVALID', 'a root already on the active plan is never "unstarted"');
  assert.equal(ok(run({ root: doc(NEW), meso: doc(NEW), priorArchive: null, planPids: ['pid_other'] })), 'INVALID', 'executed pids that are not the plan\'s');
});
test('T1097-7 the audit and the realignment are the same function: only the migration module classifies, no second copy exists in the repo', () => {
  const root = path.join(__dirname, '..');
  const hits = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (['node_modules', '.git', 'release-output'].includes(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(cjs|js)$/.test(e.name) && !/\.test\.|\/tests\//.test(p.replace(/\\/g, '/')) && /function classifyClosedAlignmentLogState\b/.test(fs.readFileSync(p, 'utf8'))) hits.push(path.relative(root, p).replace(/\\/g, '/'));
    }
  })(root);
  assert.deepEqual(hits, ['scripts/pilot/operational-source-migration.cjs']);
});
