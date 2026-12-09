'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  isValidLogMirrorPair,
  archivePreservesRoot,
  classifyClosedAlignmentLogState,
} = require('../scripts/pilot/operational-source-migration.cjs');
const {
  PROTECTED_RECOVERY_BASELINE,
} = require('../scripts/pilot/closed-v2-recovery-evidence.cjs');

function makeHistoryAndEntries(entryCount = 178, historyCount = 46) {
  const entries = {};
  for (let i = 1; i <= entryCount; i += 1) {
    entries['e_' + i] = {
      pid: 'pid_' + ((i % historyCount) + 1),
      week: 1 + (i % 4),
      day: 1 + (i % 3),
      done: true,
      sts: 1700000000000 + i,
    };
  }
  const exerciseHistory = {};
  for (let i = 1; i <= historyCount; i += 1) {
    exerciseHistory['pid_' + i] = { lastWeight: 50 + i, lastReps: 8 };
  }
  return { entries, exerciseHistory };
}

test('cohort-03 alignment classifies confirmed mirror pair as CONFIRMED_MIRROR', () => {
  const { entries, exerciseHistory } = makeHistoryAndEntries(4, 2);
  const root = { planId: 'plan_active_1', currentWeek: 2, entries, exerciseHistory, exerciseUnits: { pid_1: 'kg' } };
  const meso = {
    planId: 'plan_active_1',
    currentWeek: 2,
    entries: {
      ...Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, { ...v, sts: 9999999999999 }])),
    },
    exerciseHistory: { ...exerciseHistory },
    exerciseUnits: { pid_1: 'kg' },
  };
  assert.equal(isValidLogMirrorPair('plan_active_1', root, meso), true);
  assert.deepEqual(
    classifyClosedAlignmentLogState({ activePlanId: 'plan_active_1', root, meso, priorArchive: null }),
    { status: 'CONFIRMED_MIRROR', archivedPredecessorPlanId: null }
  );
});

test('cohort-03 alignment classifies unstarted active plan with complete 178-entry / 46-history predecessor archive as UNSTARTED_MESOCYCLE', () => {
  const { entries, exerciseHistory } = makeHistoryAndEntries(178, 46);
  const root = {
    planId: 'plan_prev_1',
    currentWeek: 6,
    entries,
    exerciseHistory,
  };
  const archive = {
    planId: 'plan_prev_1',
    currentWeek: 6,
    entries: Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, { ...v, sts: v.sts + 5000 }])),
    exerciseHistory: { ...exerciseHistory },
    exerciseUnits: {},
  };
  assert.equal(isValidLogMirrorPair('plan_new_2', root, null), false);
  assert.equal(archivePreservesRoot(root, archive, 'plan_prev_1'), true);
  assert.deepEqual(
    classifyClosedAlignmentLogState({ activePlanId: 'plan_new_2', root, meso: null, priorArchive: archive }),
    { status: 'UNSTARTED_MESOCYCLE', archivedPredecessorPlanId: 'plan_prev_1' }
  );
});

test('archivePreservesRoot treats omitted optional maps and empty {} identically while rejecting incomplete non-empty history', () => {
  const { entries, exerciseHistory } = makeHistoryAndEntries(178, 46);
  const root = { planId: 'plan_prev_1', currentWeek: 4, entries, exerciseHistory };
  const completeArchive = {
    planId: 'plan_prev_1',
    currentWeek: 4,
    entries,
    exerciseHistory,
    exerciseUnits: {},
  };
  assert.equal(archivePreservesRoot(root, completeArchive, 'plan_prev_1'), true);

  const missingOneEntry = {
    ...completeArchive,
    entries: Object.fromEntries(Object.entries(entries).slice(0, 177)),
  };
  assert.equal(archivePreservesRoot(root, missingOneEntry, 'plan_prev_1'), false);
  assert.deepEqual(
    classifyClosedAlignmentLogState({ activePlanId: 'plan_new_2', root, meso: null, priorArchive: missingOneEntry }),
    { status: 'INVALID', archivedPredecessorPlanId: null }
  );

  const missingOneHistory = {
    ...completeArchive,
    exerciseHistory: Object.fromEntries(Object.entries(exerciseHistory).slice(0, 45)),
  };
  assert.equal(archivePreservesRoot(root, missingOneHistory, 'plan_prev_1'), false);
  assert.deepEqual(
    classifyClosedAlignmentLogState({ activePlanId: 'plan_new_2', root, meso: null, priorArchive: missingOneHistory }),
    { status: 'INVALID', archivedPredecessorPlanId: null }
  );
});

test('classifyClosedAlignmentLogState fails closed when meso is missing for active plan, archive is missing, or week mismatches', () => {
  const { entries, exerciseHistory } = makeHistoryAndEntries(10, 4);
  const rootSameAsActive = { planId: 'plan_new_2', currentWeek: 1, entries, exerciseHistory };
  assert.deepEqual(
    classifyClosedAlignmentLogState({
      activePlanId: 'plan_new_2',
      root: rootSameAsActive,
      meso: null,
      priorArchive: rootSameAsActive,
    }),
    { status: 'INVALID', archivedPredecessorPlanId: null }
  );

  const rootPrev = { planId: 'plan_prev_1', currentWeek: 3, entries, exerciseHistory };
  assert.deepEqual(
    classifyClosedAlignmentLogState({
      activePlanId: 'plan_new_2',
      root: rootPrev,
      meso: null,
      priorArchive: null,
    }),
    { status: 'INVALID', archivedPredecessorPlanId: null }
  );

  const wrongWeekArchive = { planId: 'plan_prev_1', currentWeek: 2, entries, exerciseHistory };
  assert.deepEqual(
    classifyClosedAlignmentLogState({
      activePlanId: 'plan_new_2',
      root: rootPrev,
      meso: null,
      priorArchive: wrongWeekArchive,
    }),
    { status: 'INVALID', archivedPredecessorPlanId: null }
  );
});

test('RECOVERY-STAGE/PROMOTE baseline supports readerVersion 1 for migrated cohort-01 and cohort-02', () => {
  assert.equal(PROTECTED_RECOVERY_BASELINE.readerVersion, 1);
  assert.equal(PROTECTED_RECOVERY_BASELINE.runtimeSha, '8799e975597282495098e5d3a5f451d1a1d1bbe5');
  assert.equal(PROTECTED_RECOVERY_BASELINE.deployment, 'dpl_B7NvGZqZzip5Gnwq1Ven6u5eExFk');
  assert.equal(PROTECTED_RECOVERY_BASELINE.rollbackSafe, true);
});
