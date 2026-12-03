'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const {
  initializeWindowInventoryTransaction,
  rollbackWindowInventoryTransaction,
  snapshotVersion,
} = require('../scripts/pilot/window-inventory-proposal.cjs');

test('protected window inventory init detects orphans/omitted/conflicts, writes with T890 custody, and rolls back cleanly in emulator', { timeout: 30000 }, async () => {
  const projectId = process.env.GCLOUD_PROJECT, host = process.env.FIRESTORE_EMULATOR_HOST;
  assert.match(projectId || '', /^demo-/);
  assert.match(host || '', /^127\.0\.0\.1:\d+$/);
  const app = initializeApp({ projectId }, 'fictional-window-inventory');
  const db = getFirestore(app);
  const numPath = 'releaseControl/numericPilot_cohort_cohort-01';
  const relPath = 'releaseControl/autonomousProgression_cohort_cohort-01';
  const coachPath = 'coaches/inv-coach';
  const opPath = 'releaseControl/numericPilot/operations/inv-op-1';
  const scope = { bindingVersion: 2, coachId: 'inv-coach', cohortId: 'cohort-01', operationId: 'inv-op-1', fenceGeneration: 2 };
  const custodyReceipt = {
    schema: 't890-encrypted-custody-receipt-v1',
    ciphertextSha256: 'c'.repeat(64),
    recipientFingerprint: 'FINGERPRINT_T890_TEST',
    artifactPath: 'custody/inv-op-1.age',
  };

  try {
    await Promise.all([numPath, relPath, coachPath, opPath].map(p => db.doc(p).delete()));
    await Promise.all([
      db.doc(relPath).set({ enabled: false, cohortId: 'cohort-01', clientIds: ['c1', 'c2'] }),
      db.doc(coachPath).set({ autoApplyCanary: { enabled: false, cohorts: { 'cohort-01': { enabled: false, clientIds: ['c1', 'c2'] } } } }),
      db.doc(opPath).set({ operationId: 'inv-op-1', coachUid: 'inv-coach', cohortId: 'cohort-01', bindingVersion: 2, scope: { clientIds: ['c1', 'c2'] } }),
      db.doc(numPath).set({ enabled: false, cohortId: 'cohort-01', windows: { c1: { uid: 'c1' }, c2: { uid: 'c2' }, orphan: { uid: 'orphan' } } }),
    ]);

    // 1. Orphan window blocks initialization with 0 writes
    const vOrphan = snapshotVersion(await db.doc(numPath).get());
    const orphanRes = await initializeWindowInventoryTransaction(db, { scope, expectedDocVersion: vOrphan, custodyReceipt });
    assert.equal(orphanRes.initialized, false);
    assert.equal(orphanRes.status, 'MISMATCH');
    assert.equal(orphanRes.orphanCount, 1);
    assert.equal(orphanRes.armAuthorized, false);
    assert.equal((await db.doc(numPath).get()).data().windowInventory, undefined);

    // 2. Omitted client blocks initialization with 0 writes
    await db.doc(numPath).set({ enabled: false, cohortId: 'cohort-01', windows: { c1: { uid: 'c1' } } });
    const vOmitted = snapshotVersion(await db.doc(numPath).get());
    const omittedRes = await initializeWindowInventoryTransaction(db, { scope, expectedDocVersion: vOmitted, custodyReceipt });
    assert.equal(omittedRes.initialized, false);
    assert.equal(omittedRes.omittedCount, 1);
    assert.equal((await db.doc(numPath).get()).data().windowInventory, undefined);

    // 3. Stale expectedDocVersion aborts with INVENTORY_VERSION_CONFLICT
    const windows = { c1: { uid: 'c1', planId: 'p1' }, c2: { uid: 'c2', planId: 'p2' } };
    await db.doc(numPath).set({ enabled: false, cohortId: 'cohort-01', windows });
    await assert.rejects(
      initializeWindowInventoryTransaction(db, { scope, expectedDocVersion: vOmitted, custodyReceipt }),
      /INVENTORY_VERSION_CONFLICT/
    );

    // 4. Valid custody-gated initialization writes ONLY windowInventory and keeps PARTIAL / armAuthorized=false
    const vExact = snapshotVersion(await db.doc(numPath).get());
    const okRes = await initializeWindowInventoryTransaction(db, { scope, expectedDocVersion: vExact, custodyReceipt });
    assert.equal(okRes.initialized, true);
    assert.equal(okRes.status, 'INVENTORY_INITIALIZED');
    assert.equal(okRes.coverageStatus, 'PARTIAL');
    assert.equal(okRes.exactCoverageVerified, false);
    assert.equal(okRes.armAuthorized, false);
    const afterInit = (await db.doc(numPath).get()).data();
    assert.deepEqual(afterInit.windows, windows);
    assert.deepEqual(afterInit.windowInventory.windowIds, ['c1', 'c2']);
    assert.equal(afterInit.windowInventory.custodyDigest, custodyReceipt.ciphertextSha256);

    // 5. Rollback removes ONLY windowInventory while preserving windows bit-for-bit
    const vInit = snapshotVersion(await db.doc(numPath).get());
    const rbRes = await rollbackWindowInventoryTransaction(db, { cohortId: 'cohort-01', expectedDocVersion: vInit });
    assert.equal(rbRes.rolledBack, true);
    assert.equal(rbRes.armAuthorized, false);
    const afterRb = (await db.doc(numPath).get()).data();
    assert.equal(afterRb.windowInventory, undefined);
    assert.deepEqual(afterRb.windows, windows);
  } finally {
    await Promise.all([numPath, relPath, coachPath, opPath].map(p => db.doc(p).delete()));
    await deleteApp(app);
  }
});
