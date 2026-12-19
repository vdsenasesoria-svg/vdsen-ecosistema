'use strict';
// T1081: a member who opened the NEW plan and only substituted/skipped an exercise (no set logged) has a mesocycle document that is still "unstarted".
// Synthetic fixtures only; the real case (one member of cohort-01) is described by shape, never by identity.
const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyClosedAlignmentLogState, isUntrainedMesocycleOfPlan } = require('../scripts/pilot/operational-source-migration.cjs');

const OLD = 'plan_prev_1', NEW = 'plan_new_2';
const entries = () => Object.fromEntries(Array.from({ length: 12 }, (_, i) => ['log_' + (1 + (i % 3)) + '_' + (i % 2) + '_' + (i % 4) + '_s' + i, { carga: String(40 + i), reps: '8', unit: 'KG', ts: 1700000000000 + i, done: true, sts: 1700000000000 + i }]));
const history = () => Object.fromEntries(Array.from({ length: 6 }, (_, i) => ['pid_' + i, { lastWeight: 50 + i, lastReps: 8 }]));
const root = () => ({ planId: OLD, currentWeek: 6, entries: entries(), exerciseHistory: history(), exerciseUnits: {} });
const archive = () => ({ planId: OLD, currentWeek: 6, entries: entries(), exerciseHistory: history(), exerciseUnits: {} });
const meso = (over) => Object.assign({ planId: NEW, currentWeek: 1, entries: { exsub_1_1_0: { nombre: 'synthetic substitute', original: 'synthetic original', nota: 'synthetic note' } }, exerciseHistory: history(), exerciseUnits: {} }, over || {});
const classify = (m, extra) => classifyClosedAlignmentLogState(Object.assign({ activePlanId: NEW, root: root(), meso: m, priorArchive: archive() }, extra || {}));
const INVALID = { status: 'INVALID', archivedPredecessorPlanId: null };

test('T1081-1 new plan opened, one substitution, no set: UNSTARTED_MESOCYCLE (the predecessor stays archived and untouched)', () => {
  assert.deepEqual(classify(meso()), { status: 'UNSTARTED_MESOCYCLE', archivedPredecessorPlanId: OLD });
  assert.deepEqual(classify(meso({ entries: { exsub_1_1_0: {}, exskip_2_0_3: {} } })), { status: 'UNSTARTED_MESOCYCLE', archivedPredecessorPlanId: OLD });
  assert.deepEqual(classify(null), { status: 'UNSTARTED_MESOCYCLE', archivedPredecessorPlanId: OLD }, 'the original missing-document case is unchanged');
});
test('T1081-2 any training evidence keeps it INVALID (sets, completion, check-in, post-session, progression)', () => {
  for (const key of ['log_1_0_0_s0', 'done_1_0', 'ci_sem_1', 'postsession_1_0', 'progrec_1_0', 'unknown_key']) {
    assert.deepEqual(classify(meso({ entries: { exsub_1_1_0: {}, [key]: { done: true } } })), INVALID, key);
  }
  assert.deepEqual(classify(meso({ entries: { exsub_1_1_0: { done: true } } })), INVALID, 'a marker that claims completion is not a marker');
  assert.deepEqual(classify(meso({ entries: { 'exsub_1_1_0_extra': {} } })), INVALID, 'malformed marker key');
});
test('T1081-3 the carried-over history and units must be exactly the predecessor\'s', () => {
  const h = history(); h.pid_0 = { lastWeight: 99, lastReps: 8 };
  assert.deepEqual(classify(meso({ exerciseHistory: h })), INVALID);
  assert.deepEqual(classify(meso({ exerciseUnits: { pid_1: 'lb' } })), INVALID);
  assert.deepEqual(classify(meso({ exerciseHistory: {} })), INVALID, 'history dropped');
});
test('T1081-4 other plan id, absent or malformed entries, or no archived predecessor stay INVALID', () => {
  assert.deepEqual(classify(meso({ planId: OLD })), INVALID);
  assert.deepEqual(classify(meso({ planId: undefined })), INVALID);
  assert.deepEqual(classify(meso({ entries: undefined })), INVALID);
  assert.deepEqual(classify(meso({ entries: [] })), INVALID);
  assert.deepEqual(classify(meso(), { priorArchive: null }), INVALID, 'predecessor not archived');
  const lossy = archive(); delete lossy.entries.log_1_0_0_s0;
  assert.deepEqual(classify(meso(), { priorArchive: lossy }), INVALID, 'archive that does not preserve the root');
  assert.deepEqual(classify(meso(), { priorArchive: Object.assign(archive(), { currentWeek: 5 }) }), INVALID);
});
test('T1081-5 a root that already belongs to the active plan is never classified as unstarted', () => {
  assert.deepEqual(classifyClosedAlignmentLogState({ activePlanId: NEW, root: Object.assign(root(), { planId: NEW }), meso: meso(), priorArchive: archive() }), INVALID);
});
test('T1081-6 isUntrainedMesocycleOfPlan is pure and rejects non-objects', () => {
  for (const bad of [null, undefined, 'x', 7, [], true]) assert.equal(isUntrainedMesocycleOfPlan(bad, root(), NEW), false);
  assert.equal(isUntrainedMesocycleOfPlan(meso(), null, NEW), false);
  assert.equal(isUntrainedMesocycleOfPlan(meso(), root(), NEW), true);
  const before = JSON.stringify([meso(), root()]); isUntrainedMesocycleOfPlan(meso(), root(), NEW); assert.equal(JSON.stringify([meso(), root()]), before);
});
