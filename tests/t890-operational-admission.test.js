'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../api/_numericPilotContract.js');
const { requestOperationalActivation } = require('../scripts/pilot/renewal-fence-v2.cjs');
const { fakeDb } = require('./helpers/t890-v2-fence-fixture.js');
const { paths, uid, cohortId, pid, planId } = require('./helpers/operational-shadow.cjs');
const { seed, read, lockPath, operationPath, runtime, coachId } = require('./helpers/operational-writer.cjs');

const now = Date.now();
const iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

async function request(db) {
  const planSnap = await read(db, paths.plan);
  return { coachId, cohortId, runtimeSha: runtime.sha, previousFenceGeneration: 7, members: [{ uid }],
    startsAt: iso(now - 1000), expiresAt: iso(now + 600000), clock: () => now,
    activation: { clientId: uid, planId, planRevision: C.snapshotVersion(planSnap),
      planContentHash: C.computeTrainingPrescriptionHash(planSnap.data()), pidsHash: C.computePidsHash([pid]) } };
}

test('operational activation reserves one canonical revision across duplicated requests and changed clocks', async () => {
  const db = fakeDb(seed(now)), input = await request(db);
  const first = await requestOperationalActivation(db, input);
  assert.equal(first.status, 'REQUESTED');
  const op = db.docs[operationPath(first.operationId)];
  assert.deepEqual(op.operationalActivation, input.activation);
  assert.equal(op.windows[uid].planId, input.activation.planId);
  assert.equal(db.docs[lockPath].activeOperationId, first.operationId);
  const before = structuredClone(db.docs);
  const retry = await requestOperationalActivation(db, { ...input, clock: () => now + 1000,
    startsAt: iso(now + 1000), expiresAt: iso(now + 700000) });
  assert.deepEqual(retry, { status: 'ALREADY_EXISTS', operationId: first.operationId, fenceGeneration: first.fenceGeneration });
  assert.deepEqual(db.docs, before);
  await assert.rejects(requestOperationalActivation(db, { ...input, runtimeSha: 'f'.repeat(40) }), /V2_OPERATIONAL_ACTIVATION_CONFLICT/);
});

test('a plan replaced midway through reservation cannot register a ledger on retry', async () => {
  let change = false;
  const db = fakeDb(seed(now), ({ docs, versions }) => {
    if (!change) return;
    change = false;
    docs[paths.client].activePlanId = 'new-plan';
    versions[paths.client]++;
  });
  const input = await request(db), before = structuredClone(db.docs);
  change = true;
  await assert.rejects(requestOperationalActivation(db, input), /ABORTED/);
  await assert.rejects(requestOperationalActivation(db, input), /V2_OPERATIONAL_ACTIVE_PLAN_MISMATCH/);
  before[paths.client].activePlanId = 'new-plan';
  assert.deepEqual(db.docs, before);
});

test('a plan revision or PID mismatch creates no reservation and cannot reuse the old activation', async () => {
  const db = fakeDb(seed(now)), input = await request(db);
  const before = structuredClone(db.docs);
  await assert.rejects(requestOperationalActivation(db, { ...input, activation: {
    ...input.activation, pidsHash: 'e'.repeat(64),
  } }), /V2_OPERATIONAL_PLAN_REVISION_MISMATCH/);
  assert.deepEqual(db.docs, before);
  await db.runTransaction(async tx => tx.set(db.doc(paths.plan), db.docs[paths.plan]));
  await assert.rejects(requestOperationalActivation(db, input), /V2_OPERATIONAL_PLAN_REVISION_MISMATCH/);
  assert.deepEqual(db.docs, before);
});
