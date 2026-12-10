'use strict';

// T892 (B1): governed release of the logical STOP. Synthetic emulator data only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');

const { createFirestoreRestTxDb } = require('../scripts/pilot/v2-transition-runner.cjs');
const {
  executeProtectedOperationalStopRelease,
  engageOperationalStop,
  supersedePendingStopRelease,
} = require('../scripts/pilot/operational-source-migration.cjs');

const SHA = 'a'.repeat(40);
const DPL = 'dpl_t892SyntheticDeployment';
const coachId = 't892-coach';
const P = {
  stop: 'releaseControl/autoCohortRenewalControl',
  global: 'releaseControl/autonomousProgression',
  lock: 'releaseControl/numericPilotGlobalLock',
  runtime: 'releaseControl/numericOperationalRuntime',
  coach: 'coaches/' + coachId,
};
const COHORTS = ['cohort-01', 'cohort-02', 'cohort-03'];
for (const id of [...COHORTS, 'cohort-04']) {
  P['num_' + id] = 'releaseControl/numericPilot_cohort_' + id;
  P['rel_' + id] = 'releaseControl/autonomousProgression_cohort_' + id;
}

function closedFleetDocs() {
  const docs = {
    [P.stop]: { schema: 'vdsen-auto-cohort-renewal-control-v1', enabled: false, stopped: true, updatedAt: '2026-12-10T00:00:00Z' },
    [P.global]: { enabled: false },
    [P.lock]: { schema: 'vdsen-numeric-global-lock-v1', status: 'IDLE', activeOperationId: null, leaseExpiresAt: null,
      version: 10, pendingQueue: [] },
    [P.runtime]: { schema: 'vdsen-operational-runtime-v1', enabled: true, readerVersion: 1, runtimeSha: SHA, deploymentId: DPL },
    [P.coach]: { autoApplyCanary: { enabled: false, cohorts: Object.fromEntries(COHORTS.map(id => [id, { enabled: false, clientIds: ['u-' + id] }])) } },
  };
  for (const id of COHORTS) {
    docs[P['num_' + id]] = { enabled: false, cohortId: id, bindingVersion: 2, fenceGeneration: 5, windows: { ['u-' + id]: { enabled: false } } };
    docs[P['rel_' + id]] = { enabled: false, cohortId: id, bindingVersion: 2, fenceGeneration: 5 };
  }
  return docs;
}

const args = (restDb, extra = {}) => ({
  db: restDb, coachId, runtimeSha: SHA, deploymentId: DPL, approvedBy: 't892-owner',
  releaseReason: 'COHORT02_OBSERVATION_PREP', expectedStopEpoch: 0, allowEmulator: true, ...extra,
});

test('T892 B1: STOP release is governed, fleet-closed only, never arms cohorts, and is reversible', async t => {
  const projectId = process.env.GCLOUD_PROJECT;
  assert.match(projectId || '', /^demo-/);
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
  const emuProjectId = projectId + '-t892';
  const app = initializeApp({ projectId: emuProjectId }, 't892-stop-release');
  const db = getFirestore(app);
  const restDb = createFirestoreRestTxDb({ projectId: emuProjectId });
  t.after(async () => {
    await Promise.all(Object.values(P).map(p => db.doc(p).delete().catch(() => {})));
    await deleteApp(app);
  });
  const reset = async (mutate = () => {}) => {
    const docs = closedFleetDocs();
    mutate(docs);
    await Promise.all(Object.values(P).map(p => db.doc(p).delete()));
    const batch = db.batch();
    for (const [p, d] of Object.entries(docs)) if (d !== undefined) batch.set(db.doc(p), d);
    await batch.commit();
  };
  const read = async p => (await db.doc(p).get()).data() || null;
  const snapshotOthers = async () => Object.fromEntries(await Promise.all(
    Object.entries(P).filter(([k]) => k !== 'stop').map(async ([k, p]) => [k, await read(p)])));

  await t.test('T892.1 production guard: refuses a non-emulator db and an ungoverned call', async () => {
    await assert.rejects(executeProtectedOperationalStopRelease(args(restDb, { allowEmulator: false })),
      /MIGRATION_PROTECTED_PROJECT_REQUIRED/);
    await assert.rejects(executeProtectedOperationalStopRelease(args(restDb, { releaseReason: 'bad reason' })),
      /STOP_RELEASE_IDENTITY_INVALID/);
    await assert.rejects(executeProtectedOperationalStopRelease(args(restDb, { approvedBy: coachId })),
      /STOP_RELEASE_IDENTITY_INVALID/);
    await assert.rejects(executeProtectedOperationalStopRelease(args(restDb, { expectedStopEpoch: undefined })),
      /STOP_RELEASE_IDENTITY_INVALID/);
    await assert.rejects(executeProtectedOperationalStopRelease(args(restDb, { expectedStopEpoch: -1 })),
      /STOP_RELEASE_IDENTITY_INVALID/);
  });

  const failClosed = [
    ['global Numeric Apply ON', d => { d[P.global].enabled = true; }, /STOP_RELEASE_FLEET_NOT_IDLE/],
    ['lock not idle', d => { d[P.lock].status = 'RESERVED'; d[P.lock].activeOperationId = 'op-x'; }, /STOP_RELEASE_FLEET_NOT_IDLE/],
    ['lock queue pending', d => { d[P.lock].pendingQueue = ['op-y']; }, /STOP_RELEASE_FLEET_NOT_IDLE/],
    ['cohort-02 numeric fence open', d => { d[P['num_cohort-02']].enabled = true; }, /STOP_RELEASE_COHORT_OPEN/],
    ['cohort-03 release fence open', d => { d[P['rel_cohort-03']].enabled = true; }, /STOP_RELEASE_COHORT_OPEN/],
    ['coach canary cohort open', d => { d[P.coach].autoApplyCanary.cohorts['cohort-01'].enabled = true; }, /STOP_RELEASE_COHORT_OPEN/],
    ['coach canary global open', d => { d[P.coach].autoApplyCanary.enabled = true; }, /STOP_RELEASE_COHORT_OPEN/],
    ['coach missing', d => { d[P.coach] = undefined; }, /STOP_RELEASE_COHORT_OPEN/],
    // Mandatory controls that are absent are never read as closed.
    ['cohort-02 numeric fence missing', d => { d[P['num_cohort-02']] = undefined; }, /STOP_RELEASE_COHORT_OPEN/],
    ['cohort-03 release fence missing', d => { d[P['rel_cohort-03']] = undefined; }, /STOP_RELEASE_COHORT_OPEN/],
    ['cohort-01 fences both missing', d => { d[P['num_cohort-01']] = undefined; d[P['rel_cohort-01']] = undefined; }, /STOP_RELEASE_COHORT_OPEN/],
    ['cohort-02 numeric fence without explicit enabled', d => { delete d[P['num_cohort-02']].enabled; }, /STOP_RELEASE_COHORT_OPEN/],
    ['coach canary cohort-01 scope missing', d => { delete d[P.coach].autoApplyCanary.cohorts['cohort-01']; }, /STOP_RELEASE_COHORT_OPEN/],
    ['coach canary cohort-03 scope without explicit enabled', d => { delete d[P.coach].autoApplyCanary.cohorts['cohort-03'].enabled; }, /STOP_RELEASE_COHORT_OPEN/],
    ['coach canary global without explicit enabled', d => { delete d[P.coach].autoApplyCanary.enabled; }, /STOP_RELEASE_COHORT_OPEN/],
    ['coach without canary', d => { d[P.coach] = { displayName: 'x' }; }, /STOP_RELEASE_COHORT_OPEN/],
    ['extra cohort-04 traced by a release fence but incomplete', d => {
      d[P['rel_cohort-04']] = { enabled: false, cohortId: 'cohort-04' }; }, /STOP_RELEASE_COHORT_OPEN/],
    ['extra canary scope open', d => { d[P.coach].autoApplyCanary.cohorts['cohort-09'] = { enabled: true }; }, /STOP_RELEASE_COHORT_OPEN/],
    ['STOP epoch moved by a later STOP', d => { d[P.stop].stopEpoch = 1; }, /STOP_RELEASE_SUPERSEDED_BY_LATER_STOP/],
    ['STOP epoch malformed', d => { d[P.stop].stopEpoch = 'x'; }, /STOP_RELEASE_SUPERSEDED_BY_LATER_STOP/],
    ['runtime on another SHA', d => { d[P.runtime].runtimeSha = 'b'.repeat(40); }, /STOP_RELEASE_RUNTIME_MISMATCH/],
    ['runtime on another deployment', d => { d[P.runtime].deploymentId = 'dpl_other'; }, /STOP_RELEASE_RUNTIME_MISMATCH/],
    ['runtime disabled', d => { d[P.runtime].enabled = false; }, /STOP_RELEASE_RUNTIME_MISMATCH/],
    ['STOP control missing', d => { d[P.stop] = undefined; }, /STOP_RELEASE_NOT_STOPPED/],
    ['STOP already released', d => { d[P.stop].enabled = true; d[P.stop].stopped = false; }, /STOP_RELEASE_NOT_STOPPED/],
  ];
  for (const [name, mutate, expected] of failClosed) {
    await t.test('T892.2 fail-closed: ' + name, async () => {
      await reset(mutate);
      const before = await read(P.stop);
      await assert.rejects(executeProtectedOperationalStopRelease(args(restDb)), expected);
      assert.deepEqual(await read(P.stop), before, 'STOP control must be unchanged after a refused release');
    });
  }

  await t.test('T892.3 release reopens only the STOP control; everything else is byte-identical', async () => {
    await reset();
    const others = await snapshotOthers();
    const res = await executeProtectedOperationalStopRelease(args(restDb, { clock: () => Date.parse('2026-12-10T14:00:00Z') }));
    assert.equal(res.status, 'STOP_RELEASED_FLEET_CLOSED');
    const stop = await read(P.stop);
    assert.equal(stop.enabled, true);
    assert.equal(stop.stopped, false);
    assert.equal(stop.releaseReason, 'COHORT02_OBSERVATION_PREP');
    assert.equal(stop.releasedBy, 't892-owner');
    assert.equal(stop.runtimeSha, SHA);
    assert.equal(stop.deploymentId, DPL);
    assert.equal(stop.releasedAt, '2026-12-10T14:00:00.000Z');
    assert.equal(stop.stopEpoch, 0, 'release keeps the epoch it was approved for');
    assert.deepEqual(await snapshotOthers(), others, 'cohorts, global, lock, runtime and coach must not change');
    await assert.rejects(executeProtectedOperationalStopRelease(args(restDb)), /STOP_RELEASE_NOT_STOPPED/,
      'a second release must be refused');
  });

  await t.test('T892.4 engage re-closes STOP, keeps a trace, and is idempotent', async () => {
    await assert.rejects(engageOperationalStop({ db: restDb, reason: 'x', allowEmulator: true }), /STOP_ENGAGE_REASON_INVALID/);
    const others = await snapshotOthers();
    const first = await engageOperationalStop({ db: restDb, reason: 'FLEET_STOP_T892_TEST', allowEmulator: true });
    assert.deepEqual(first, { status: 'STOP_ENGAGED', wasReleased: true, stopEpoch: 1 });
    const stop = await read(P.stop);
    assert.equal(stop.enabled, false);
    assert.equal(stop.stopped, true);
    assert.equal(stop.stopReason, 'FLEET_STOP_T892_TEST');
    assert.equal(stop.endedRelease.releaseReason, 'COHORT02_OBSERVATION_PREP');
    const second = await engageOperationalStop({ db: restDb, reason: 'FLEET_STOP_T892_AGAIN', allowEmulator: true });
    assert.deepEqual(second, { status: 'STOP_ENGAGED', wasReleased: false, stopEpoch: 2 });
    assert.equal((await read(P.stop)).stopped, true);
    assert.deepEqual(await snapshotOthers(), others, 'engaging STOP must not touch anything else');
  });

  await t.test('T892.5 engage closes a missing STOP control (fail-closed default)', async () => {
    await reset(d => { d[P.stop] = undefined; });
    const res = await engageOperationalStop({ db: restDb, reason: 'FLEET_STOP_MISSING_CONTROL', allowEmulator: true });
    assert.equal(res.status, 'STOP_ENGAGED');
    const stop = await read(P.stop);
    assert.equal(stop.stopped, true);
    assert.equal(stop.enabled, false);
    assert.equal(stop.stopEpoch, 1);
  });

  await t.test('T892.6 a later fleet STOP supersedes a pending release approval', async () => {
    await reset();
    // Approval issued against epoch 0; a fleet STOP arrives before it is used.
    await engageOperationalStop({ db: restDb, reason: 'FLEET_STOP_AFTER_APPROVAL', allowEmulator: true });
    const before = await read(P.stop);
    await assert.rejects(executeProtectedOperationalStopRelease(args(restDb)), /STOP_RELEASE_SUPERSEDED_BY_LATER_STOP/);
    assert.deepEqual(await read(P.stop), before);
    // A fresh approval for the current epoch works, and a STOP after that release supersedes it again.
    assert.equal((await executeProtectedOperationalStopRelease(args(restDb, { expectedStopEpoch: 1 }))).status, 'STOP_RELEASED_FLEET_CLOSED');
    await engageOperationalStop({ db: restDb, reason: 'FLEET_STOP_AFTER_RELEASE', allowEmulator: true });
    await assert.rejects(executeProtectedOperationalStopRelease(args(restDb, { expectedStopEpoch: 1 })), /STOP_RELEASE_SUPERSEDED_BY_LATER_STOP/);
    assert.equal((await read(P.stop)).stopEpoch, 2);
  });

  await t.test('T892.7 a cohort or pilot STOP order also supersedes pending approvals without changing the STOP state', async () => {
    await reset();
    const others = await snapshotOthers();
    await assert.rejects(supersedePendingStopRelease({ db: restDb, reason: 'x', allowEmulator: true }), /STOP_SUPERSEDE_REASON_INVALID/);
    const res = await supersedePendingStopRelease({ db: restDb, reason: 'COHORT_STOP_T892_TEST', allowEmulator: true });
    assert.deepEqual(res, { status: 'STOP_RELEASE_SUPERSEDED', stopEpoch: 1 });
    const stop = await read(P.stop);
    assert.equal(stop.stopped, true);
    assert.equal(stop.enabled, false);
    assert.equal(stop.lastStopOrder.reason, 'COHORT_STOP_T892_TEST');
    assert.deepEqual(await snapshotOthers(), others, 'a scoped STOP order must not touch anything else here');
    await assert.rejects(executeProtectedOperationalStopRelease(args(restDb)), /STOP_RELEASE_SUPERSEDED_BY_LATER_STOP/);
    assert.equal((await executeProtectedOperationalStopRelease(args(restDb, { expectedStopEpoch: 1 }))).status, 'STOP_RELEASED_FLEET_CLOSED');
    await reset(d => { d[P.stop] = undefined; });
    assert.deepEqual(await supersedePendingStopRelease({ db: restDb, reason: 'COHORT_STOP_NO_CONTROL', allowEmulator: true }),
      { status: 'NO_STOP_CONTROL' });
    assert.equal(await read(P.stop), null, 'superseding never creates an open control');
  });
});
