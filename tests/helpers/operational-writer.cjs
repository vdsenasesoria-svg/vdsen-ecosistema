'use strict';

const C = require('../../api/_numericPilotContract.js');
const { createV2Request, verifyAndUpgradeV2CoverageTransaction, computeWindowInventoryDigest } =
  require('../../scripts/pilot/renewal-fence-v2.cjs');
const { fixture, uid, cohortId, paths, runtime } = require('./operational-shadow.cjs');

const coachId = 'shadow-coach';
const lockPath = 'releaseControl/numericPilotGlobalLock';
const operationPath = id => 'releaseControl/numericPilot/operations/' + id;
const grantPath = id => 'releaseControl/numericPilot/operationalAuthorizations/' + id;
const iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

function seed(now) {
  const s = fixture(now);
  s.docs[paths.num].enabled = false;
  s.docs[paths.rel].enabled = false;
  s.docs[paths.coach].autoApplyCanary.cohorts[cohortId].enabled = false;
  s.docs[lockPath] = { schema: 'vdsen-numeric-global-lock-v1', status: 'IDLE', version: s.window.fenceGeneration,
    activeOperationId: null, leaseExpiresAt: null, pendingQueue: [] };
  return s.docs;
}

const read = (db, path) => db.runTransaction(tx => tx.get(db.doc(path)));
const put = (db, path, value) => db.runTransaction(async tx => { tx.set(db.doc(path), value); });

async function prepare(db, operationId, now, offset = 0) {
  const num = await read(db, paths.num);
  const snapshotVersion = C.snapshotVersion(num);
  const clock = () => now;
  const startsAt = iso(now - 1000 - offset), expiresAt = iso(now + 3600000 + offset);
  const request = await createV2Request(db, { operationId, coachId, cohortId, startsAt, expiresAt,
    runtimeSha: runtime.sha, acquireLock: true, operationalRenewal: true, previousFenceGeneration: num.data().fenceGeneration, members: [{ uid }], clock });
  const identity = { bindingVersion: 2, operationId, coachId, cohortId, fenceGeneration: request.fenceGeneration };
  await verifyAndUpgradeV2CoverageTransaction(db, { coachId, cohortId, operationId, clock,
    expectedDocVersion: snapshotVersion, allowSimulated: true, custodyReceipt: {
      schema: 't890-encrypted-custody-receipt-v1', source: 'T890_PROTECTED_DIAGNOSTIC', acquiredUnderTransaction: true,
      ciphertextSha256: 'c'.repeat(64), recipientFingerprint: 'test-recipient', artifactPath: 'fixture.age',
      createdAt: iso(now), simulated: true, coachId, cohortId, operationId, snapshotVersion,
      windowsDigest: computeWindowInventoryDigest(identity, [uid]),
    },
  });
  const op = (await read(db, operationPath(operationId))).data();
  const window = op.windows[uid];
  await put(db, grantPath(operationId), { ...identity, schema: 'vdsen-operational-authorization-v1',
    requesterUid: coachId, approvedBy: 'trusted-test-approver', status: 'APPROVED', revoked: false,
    startsAt, expiresAt, runtimeSha: runtime.sha, deploymentId: runtime.deploymentId, members: { [uid]: {
      planId: window.planId, planContentHash: window.planContentHash, pidsHash: window.pidsHash,
      planRevision: C.snapshotVersion(await read(db, paths.plan)),
    } },
  });
  return { idToken: 'coach-session', coachId, cohortId, operationId, generation: request.fenceGeneration };
}

module.exports = { seed, prepare, read, put, lockPath, operationPath, grantPath, runtime, coachId };
