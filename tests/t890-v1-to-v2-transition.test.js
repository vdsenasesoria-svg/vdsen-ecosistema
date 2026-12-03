'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../api/_numericPilotContract.js');
const { runV1ToV2DryRun, createOfflineFirestoreMirror, buildCohortMirrorFromEvidence } = require('../scripts/pilot/v1-to-v2-dry-run.cjs');
const {
  createV2Request,
  verifyAndUpgradeV2CoverageTransaction,
  rearmV2Transaction,
  rollbackV1ToV2TransitionTransaction,
  executeV2RenewCohortOperation,
} = require('../scripts/pilot/renewal-fence-v2.cjs');
const ops = require('../scripts/pilot/numeric-cohort-ops.cjs');

test('T890 V1->V2 dry-run resolves circular dependency, preserves logbooks, and rolls back cleanly', async () => {
  const res = await runV1ToV2DryRun({
    cohortId: 'cohort-01',
    coachId: 'coach-test',
    operationId: 'OP-TEST-01',
    coverage: { expected: 3 },
    entries: [
      { uid: 'u1', previousPlanId: 'p1-old', currentPlanId: 'p1-new' },
      { uid: 'u2', previousPlanId: 'p2-old', currentPlanId: 'p2-new' },
    ],
  });
  assert.equal(res.status, 'SIMULATED_MIRROR_DRY_RUN_PASS');
  assert.equal(res.classification, 'SIMULATED_MECHANISM_TEST_ONLY');
  assert.equal(res.admissibleAsProductionEvidence, false);
  assert.equal(res.attestationsSimulated, true);
  assert.equal(res.attestationsReal, false);
  assert.equal(res.productionLogbookIntegrityVerified, false);
  assert.equal(res.numericApplyEnabled, false);
  assert.equal(res.circularDependencyEliminated, true);
  assert.equal(res.prematureInventoryWriteBlocked, false);
  assert.equal(res.v1ToV2AtomicStatus, 'RENEWED_VERIFIED');
  assert.equal(res.v2ToV2Gen2Status, 'RENEWED_VERIFIED');
  assert.equal(res.rollbackStatus, 'RESTORED_V1_CLOSED');
  assert.equal(res.simulatedMirrorLogbookBitForBitPreserved, 3);
});

test('T890 verifyAndUpgradeV2CoverageTransaction rejects concurrent version change and membership mismatch', async () => {
  const ctx = buildCohortMirrorFromEvidence({
    cohortId: 'cohort-02',
    coachId: 'coach-test',
    operationId: 'OP-TEST-02',
    coverage: { expected: 2 },
  });
  const { db, coachId, cohortId, runtimeSha, nowMs, startsAt, expiresAt, memberIds } = ctx;
  const opId = 'OP-UPGRADE-ERR-01';
  await createV2Request(db, {
    coachId, cohortId, operationId: opId, runtimeSha, startsAt, expiresAt,
    acquireLock: true, members: memberIds.map(uid => ({ uid })), clock: () => nowMs,
  });

  const snap = await db.doc('releaseControl/numericPilot_cohort_' + cohortId).get();
  const ver = `${snap.updateTime.seconds}:${String(snap.updateTime.nanoseconds).padStart(9, '0')}`;
  const badCustody = {
    schema: 't890-encrypted-custody-receipt-v1',
    acquiredUnderTransaction: true,
    source: 'T890_PROTECTED_DIAGNOSTIC',
    ciphertextSha256: 'b'.repeat(64),
    recipientFingerprint: '6d655276889086d5',
    artifactPath: 'scoped-plan-drift.json.age',
    createdAt: new Date(nowMs).toISOString(),
    coachId, cohortId, operationId: opId, snapshotVersion: ver,
  };

  // Concurrent version conflict
  await assert.rejects(
    verifyAndUpgradeV2CoverageTransaction(db, {
      coachId, cohortId, operationId: opId, expectedDocVersion: '100:000000000',
      custodyReceipt: { ...badCustody, snapshotVersion: '100:000000000' }, clock: () => nowMs,
    }),
    /INVENTORY_VERSION_CONFLICT/
  );

  // Membership mismatch (orphan window)
  db.store.get('releaseControl/numericPilot_cohort_' + cohortId).data.windows.orphan = { uid: 'orphan' };
  const snap2 = await db.doc('releaseControl/numericPilot_cohort_' + cohortId).get();
  const ver2 = `${snap2.updateTime.seconds}:${String(snap2.updateTime.nanoseconds).padStart(9, '0')}`;
  await assert.rejects(
    verifyAndUpgradeV2CoverageTransaction(db, {
      coachId, cohortId, operationId: opId, expectedDocVersion: ver2,
      custodyReceipt: { ...badCustody, snapshotVersion: ver2 }, clock: () => nowMs,
    }),
    /V2_COVERAGE_MEMBERSHIP_MISMATCH/
  );

  // Rollback version conflict
  await assert.rejects(
    rollbackV1ToV2TransitionTransaction(db, {
      coachId, cohortId, expectedDocVersion: '100:000000000',
      previousV1NumDoc: ctx.prevV1Num, previousV1RelDoc: ctx.prevV1Rel, previousV1CoachCohort: ctx.prevV1CoachCohort,
    }),
    /V2_ROLLBACK_VERSION_CONFLICT/
  );
});

test('T890 detectScopedPlanDrift includeExtendedBaseline captures windowInventoryEvidence and memberBaselines', async () => {
  const op = 'COACH3B-RECOVER-20261129-02-cohort-02', coach = 'z82EDPvsCaabfMN3eGAP3rpxeMt1', cohort = 'cohort-02', uid = 'client-02-a';
  const window = {
    uid, cohortId: cohort, schema: C.COHORT_SCHEMA, mode: 'NUMERIC_APPLY', enabled: false, operationId: op,
    planId: 'plan-old', pids: ['pid-1'], pidCount: 1, pidsHash: C.computePidsHash(['pid-1']), expiresAt: '2026-12-24T05:15:00Z',
  };
  const docs = {
    ['releaseControl/autonomousProgression_cohort_' + cohort]: { cohortId: cohort, operationId: op, enabled: false, clientIds: [uid] },
    ['releaseControl/numericPilot_cohort_' + cohort]: { cohortId: cohort, operationId: op, enabled: false, windows: { [uid]: window } },
    ['coaches/' + coach]: { autoApplyCanary: { cohorts: { [cohort]: { operationId: op, enabled: false, clientIds: [uid] } } } },
    ['clients/' + uid]: { coachId: coach, activePlanId: 'plan-new', displayName: 'Client Fictional', status: 'active' },
    'plans/plan-new': { clientId: uid, coachId: coach, updatedAt: '2026-12-01T00:00:00Z', days: [{ exercises: [{ prescriptionExerciseId: 'pid-2' }] }] },
    ['logs/' + uid]: {
      planId: 'plan-new', currentWeek: 2,
      entries: { e1: { kg: 50 } }, weeks: { w1: {} }, cardioLogs: [{ min: 15 }],
      exerciseHistory: { 'pid-2': [{ kg: 50 }] },
      progressionApplications: { 'app-1': { delta: 2.5 } },
      nextExposureOverlays: { 'ov-1': { targetKg: 52.5 } },
      consumptionReceipts: { 'rc-1': { applied: true } },
      progressionApplicationSummary: { total: 1 },
    },
    ['logs/' + uid + '/mesos/plan-new']: { planId: 'plan-new', entries: { e1: { kg: 50 } } },
    ['logs/' + uid + '/mesos/plan-hist-01']: { planId: 'plan-hist-01', entries: { h1: { kg: 40 } }, exerciseHistory: { 'pid-1': [{ kg: 40 }] } },
  };
  const snapTime = '2026-12-03T18:00:00.123456Z';
  const fetcher = async (url, init = {}) => {
    const request = String(url);
    if (request.endsWith(':beginTransaction')) return { status: 200, json: async () => ({ transaction: 'dGVzdA==' }) };
    if (request.endsWith(':rollback')) return { status: 200 };
    if (request.endsWith(':runQuery')) {
      const body = JSON.parse(init.body);
      if (body.structuredQuery.from[0].collectionId === 'mesos') {
        return {
          status: 200,
          json: async () => [
            { document: { name: 'projects/vdsen-ecosistema/databases/(default)/documents/logs/' + uid + '/mesos/plan-new', updateTime: snapTime, fields: ops.toFsFields(docs['logs/' + uid + '/mesos/plan-new']) } },
            { document: { name: 'projects/vdsen-ecosistema/databases/(default)/documents/logs/' + uid + '/mesos/plan-hist-01', updateTime: snapTime, fields: ops.toFsFields(docs['logs/' + uid + '/mesos/plan-hist-01']) } },
          ],
        };
      }
      if (body.structuredQuery.from[0].collectionId === 'clients') {
        const clientName = body.structuredQuery.where.compositeFilter.filters[0].fieldFilter.value.referenceValue;
        return { status: 200, json: async () => [{ document: { name: clientName, updateTime: snapTime } }] };
      }
      return { status: 200, json: async () => [{ document: { name: 'projects/vdsen-ecosistema/databases/(default)/documents/releaseControl/autonomousProgression_cohort_' + cohort, updateTime: snapTime } }] };
    }
    const body = JSON.parse(init.body);
    const key = body.documents[0].split('/documents/')[1];
    if (!docs[key]) return { status: 200, json: async () => [{ missing: body.documents[0] }] };
    let d = structuredClone(docs[key]);
    if (key.startsWith('releaseControl/numericPilot_') && body.mask.fieldPaths.some(p => p.startsWith('windows.`'))) {
      d = { ...d, windows: { [uid]: d.windows[uid] } };
    }
    return { status: 200, json: async () => [{ found: { name: body.documents[0], updateTime: snapTime, fields: ops.toFsFields(d) } }] };
  };
  const rep = await ops.detectPlanChangeDrift({
    projectId: 'vdsen-ecosistema', googleToken: 'tok', coachId: coach,
    diagnosticScope: { cohortId: cohort, operationId: op, includeExtendedBaseline: true },
    fetcher,
  });
  assert.equal(rep.cohortId, cohort);
  assert.ok(rep.snapshotVersions && rep.snapshotVersions.numeric);
  assert.ok(rep.windowInventoryEvidence);
  assert.equal(rep.windowInventoryEvidence.bindingVersion, 1);
  assert.equal(rep.windowInventoryEvidence.hasWindowInventory, false);
  assert.equal(rep.windowInventoryEvidence.matchesReleaseList, true);
  assert.equal(rep.memberBaselines.length, 1);
  const mb = rep.memberBaselines[0];
  assert.equal(mb.displayName, 'Client Fictional');
  assert.equal(mb.rootLog.entryCount, 1);
  assert.equal(mb.rootLog.cardioCount, 1);
  assert.equal(mb.rootLog.exerciseHistoryRecordCount, 1);
  assert.equal(mb.rootLog.progressionApplicationsCount, 1);
  assert.equal(mb.rootLog.nextExposureOverlaysCount, 1);
  assert.equal(mb.rootLog.consumptionReceiptsCount, 1);
  assert.equal(mb.rootLog.hasProgressionApplicationSummary, true);
  assert.match(mb.rootLog.canonicalSha256, /^[a-f0-9]{64}$/);
  assert.equal(mb.activeMeso.exists, true);
  assert.equal(mb.historicalMesoCount, 1);
  assert.equal(mb.historicalMesos[0].mesoId, 'plan-hist-01');

  // Append-safe baseline comparison
  const afterAppend = structuredClone(mb);
  afterAppend.rootLog.entryDigests.e2 = 'f'.repeat(64);
  afterAppend.rootLog.canonicalSha256 = 'e'.repeat(64);
  assert.equal(ops.compareLogbookBaseline(mb, afterAppend).status, 'LEGITIMATE_APPEND');
  assert.equal(ops.compareLogbookBaseline(mb, afterAppend).addedEntryCount, 1);

  const afterLoss = structuredClone(mb);
  delete afterLoss.rootLog.entryDigests.e1;
  assert.equal(ops.compareLogbookBaseline(mb, afterLoss).status, 'LOSS_OR_MUTATION_DETECTED');

  const afterHistMut = structuredClone(mb);
  afterHistMut.historicalMesos[0].canonicalSha256 = '0'.repeat(64);
  assert.equal(ops.compareLogbookBaseline(mb, afterHistMut).status, 'LOSS_OR_MUTATION_DETECTED');
});
