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

const policyPath = 'releaseControl/numericPilot/operationalPolicies/' + coachId;
const profile = { schema: 'vdsen-operational-policy-v1', status: 'APPROVED', revoked: false,
  coachId, approvedBy: 'synthetic-policy-approver', startsAt: iso(now - 60000), expiresAt: iso(now + 1800000),
  cohorts: { [cohortId]: { enabled: true, clientIds: [uid] } } };
const seedPrepared = () => ({ ...seed(now), [policyPath]: profile });

async function request(db) {
  const planSnap = await read(db, paths.plan);
  return { coachId, cohortId, runtimeSha: runtime.sha, previousFenceGeneration: 7, members: [{ uid }],
    startsAt: iso(now - 1000), expiresAt: iso(now + 600000), clock: () => now,
    activation: { clientId: uid, planId, planRevision: C.snapshotVersion(planSnap),
      planContentHash: C.computeTrainingPrescriptionHash(planSnap.data()), pidsHash: C.computePidsHash([pid]) } };
}

test('operational activation reserves one canonical revision across duplicated requests and changed clocks', async () => {
  const db = fakeDb(seedPrepared()), input = await request(db);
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
  const db = fakeDb(seedPrepared(), ({ docs, versions }) => {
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
  const db = fakeDb(seedPrepared()), input = await request(db);
  const before = structuredClone(db.docs);
  await assert.rejects(requestOperationalActivation(db, { ...input, activation: {
    ...input.activation, pidsHash: 'e'.repeat(64),
  } }), /V2_OPERATIONAL_PLAN_REVISION_MISMATCH/);
  assert.deepEqual(db.docs, before);
  await db.runTransaction(async tx => tx.set(db.doc(paths.plan), db.docs[paths.plan]));
  await assert.rejects(requestOperationalActivation(db, input), /V2_OPERATIONAL_PLAN_REVISION_MISMATCH/);
  assert.deepEqual(db.docs, before);
});

async function issueFixture() {
  const { createOperationalGrantIssuer } = require('../scripts/pilot/operational-authorization.cjs');
  const db = fakeDb(seedPrepared()), input = await request(db);
  const reservation = await requestOperationalActivation(db, input);
  const issue = (overrides = {}) => createOperationalGrantIssuer({ db, enabled: true, clock: () => now,
    verifyIdToken: async () => ({ uid: coachId }), ...overrides });
  const issueInput = { idToken: 'fixture-coach-token', operationId: reservation.operationId, coachId };
  return { db, input, reservation, policyPath, profile, issue, issueInput };
}

test('standing authorization issues the exact grant once and does not enable barriers', async () => {
  const { grantPath } = require('./helpers/operational-writer.cjs');
  const { db, input, reservation, policyPath, issue, issueInput } = await issueFixture();
  const stable = structuredClone(db.docs);
  await assert.rejects(issue({ enabled: false })(issueInput), /OPERATIONAL_GRANT_ISSUER_DISABLED/);
  await assert.rejects(issue({ verifyIdToken: async () => ({ uid: 'unrelated-coach' }) })(issueInput), /OPERATIONAL_GRANT_ACTOR_INVALID/);
  assert.deepEqual(db.docs, stable);
  assert.equal((await issue()(issueInput)).status, 'ISSUED');
  const doc = db.docs[grantPath(reservation.operationId)];
  assert.equal(doc.policyRevision, C.snapshotVersion(await read(db, policyPath)));
  assert.equal(doc.members[uid].planRevision, input.activation.planRevision);
  assert.equal(doc.members[uid].pidsHash, input.activation.pidsHash);
  assert.deepEqual(db.docs, { ...stable, [grantPath(reservation.operationId)]: doc });
  assert.equal((await issue()(issueInput)).status, 'ALREADY_ISSUED');
  assert.deepEqual(db.docs, { ...stable, [grantPath(reservation.operationId)]: doc });
});

test('the issuer requires protected standing scope for every member and the full window', async () => {
  const { put } = require('./helpers/operational-writer.cjs');
  const { db, policyPath, profile, issue, issueInput } = await issueFixture();
  delete db.docs[policyPath];
  const before = structuredClone(db.docs);
  await assert.rejects(issue()(issueInput), /OPERATIONAL_STANDING_POLICY_DENIED/);
  assert.deepEqual(db.docs, before);
  for (const invalid of [
    { ...profile, revoked: true },
    { ...profile, approvedBy: coachId },
    { ...profile, expiresAt: iso(now + 60000) },
    { ...profile, cohorts: { [cohortId]: { enabled: true, clientIds: ['different-client'] } } },
  ]) {
    await put(db, policyPath, invalid);
    const current = structuredClone(db.docs);
    await assert.rejects(issue()(issueInput), /OPERATIONAL_STANDING_POLICY_DENIED/);
    assert.deepEqual(db.docs, current);
  }
});

test('policy revocation between issuance and execution invalidates the grant and preserves the lock', async () => {
  const { put } = require('./helpers/operational-writer.cjs');
  const { computeWindowInventoryDigest, verifyAndUpgradeV2CoverageTransaction } = require('../scripts/pilot/renewal-fence-v2.cjs');
  const { createOperationalRenewalWriter } = require('../scripts/pilot/operational-renewal-v2.cjs');
  const { db, reservation, policyPath, profile, issue, issueInput } = await issueFixture();
  const clock = () => now;
  const { operationId, fenceGeneration } = reservation;
  const snapshotVersion = C.snapshotVersion(await read(db, paths.num));
  const windowsDigest = computeWindowInventoryDigest({ coachId, cohortId, operationId, fenceGeneration }, [uid]);
  await verifyAndUpgradeV2CoverageTransaction(db, { coachId, cohortId, operationId, clock,
    expectedDocVersion: snapshotVersion, allowSimulated: true, custodyReceipt: {
      schema: 't890-encrypted-custody-receipt-v1', acquiredUnderTransaction: true, source: 'T890_PROTECTED_DIAGNOSTIC',
      ciphertextSha256: 'e'.repeat(64), recipientFingerprint: 'synthetic-recipient', artifactPath: 'scope.age',
      createdAt: iso(now), simulated: true, coachId, cohortId, operationId, snapshotVersion, windowsDigest,
    },
  });
  assert.equal((await issue()(issueInput)).status, 'ISSUED');
  const snapshot = structuredClone(db.docs);
  const writer = createOperationalRenewalWriter({ db, enabled: true, runtime, clock, verifyIdToken: async () => ({ uid: coachId }) });
  await put(db, policyPath, { ...profile, revoked: true });
  await assert.rejects(writer({ ...issueInput, cohortId, generation: fenceGeneration }), /OPERATIONAL_GRANT_POLICY_CHANGED/);
  snapshot[policyPath].revoked = true;
  assert.deepEqual(db.docs, snapshot);
});

test('approved admission certifies and commits on Firestore without an external custody operation', async () => {
  const { put, grantPath } = require('./helpers/operational-writer.cjs');
  const { createOperationalCoverageVerifier } = require('../scripts/pilot/operational-authorization.cjs');
  const { createOperationalRenewalWriter } = require('../scripts/pilot/operational-renewal-v2.cjs');
  const { db, reservation, issue, issueInput } = await issueFixture();
  const clock = () => now, { operationId, fenceGeneration } = reservation;
  await issue()(issueInput);
  const verify = createOperationalCoverageVerifier({ db, enabled: true, clock, verifyIdToken: async () => ({ uid: coachId }) });
  const write = createOperationalRenewalWriter({ db, enabled: true, clock, runtime, verifyIdToken: async () => ({ uid: coachId }) });
  await assert.rejects(write({ ...issueInput, cohortId, generation: fenceGeneration }), /OPERATIONAL_EXACT_CURRENT_COVERAGE_REQUIRED/);
  const release = structuredClone(db.docs[paths.rel]);
  await put(db, paths.rel, { ...release, clientIds: [] });
  const incomplete = structuredClone(db.docs);
  await assert.rejects(verify(issueInput), /OPERATIONAL_COVERAGE_MEMBERS_MISMATCH/);
  assert.deepEqual(db.docs, incomplete);
  await put(db, paths.rel, release);
  const history = [paths.root, paths.meso, paths.oldMeso, paths.op, paths.reserve, paths.authorizations].map(path => [path, structuredClone(db.docs[path])]);
  assert.equal((await verify(issueInput)).status, 'EXACT_VERIFIED');
  assert.equal((await verify(issueInput)).status, 'ALREADY_CERTIFIED');
  assert.equal(db.docs[operationPath(operationId)].coverageCustodyDigest, undefined);
  assert.equal(db.docs[operationPath(operationId)].operationalCoverage.source, 'FIRESTORE_TRANSACTION_MAP_KEYS');
  assert.equal((await write({ ...issueInput, cohortId, generation: fenceGeneration })).status, 'COMMITTED');
  assert.equal(db.docs[grantPath(operationId)].status, 'CONSUMED');
  assert.equal(db.docs[lockPath].status, 'IDLE');
  assert.equal(db.docs[paths.num].fenceGeneration, fenceGeneration);
  for (const [path, doc] of history) assert.deepEqual(db.docs[path], doc);
  const policy = structuredClone(db.docs[policyPath]);
  const ref = path => ({ path, collection: name => ref(path + '/' + name), doc: id => ref(path + '/' + id) });
  const firestore = { ...db, collection: name => ref(name) };
  const readDecision = () => db.runTransaction(tx => C.readOperationalShadow(firestore, {
    get: target => tx.get(target.path || target),
  }, { clientId: uid, coachId, planId, runtime, clock, legacyEnv: {} })).then(r => r.dynamic);
  assert.equal(await readDecision(), 'ELIGIBLE');
  await put(db, policyPath, { ...policy, revoked: true });
  const revoked = structuredClone(db.docs);
  assert.equal(await readDecision(), 'FENCE_CLOSED_OR_REVOKED');
  assert.deepEqual(db.docs, revoked);
});

test('a Coach cannot reserve the global lock without the independent standing authorization', async () => {
  const db = fakeDb(seed(now)), input = await request(db);
  const before = structuredClone(db.docs);
  await assert.rejects(requestOperationalActivation(db, input), /OPERATIONAL_STANDING_POLICY_DENIED/);
  assert.deepEqual(db.docs, before);
});

test('an expired Firestore-only reservation can resume only its original revision and generation', async () => {
  const db = fakeDb(seedPrepared()), input = await request(db);
  const first = await requestOperationalActivation(db, { ...input, leaseMs: 1000 });
  const before = structuredClone(db.docs);
  const resume = { ...input, clock: () => now + 1500, leaseMs: 15 * 60000 };
  const result = await requestOperationalActivation(db, resume);
  assert.deepEqual(result, { status: 'ALREADY_EXISTS', operationId: first.operationId, fenceGeneration: first.fenceGeneration });
  const refreshed = { ...before[lockPath], updatedAt: new Date(now + 1500).toISOString(),
    leaseExpiresAt: new Date(Date.parse(input.expiresAt)).toISOString() };
  assert.deepEqual(db.docs, { ...before, [lockPath]: refreshed });
  assert.deepEqual(await requestOperationalActivation(db, resume), result);
  assert.deepEqual(db.docs[lockPath], refreshed);
});

test('expired operational reservations with changed policy, successor or STOP receive no lease or writes', async () => {
  for (const reason of ['policy', 'successor', 'STOP']) {
    const db = fakeDb(seedPrepared()), input = await request(db);
    await requestOperationalActivation(db, { ...input, leaseMs: 1000 });
    await db.runTransaction(async tx => {
      if (reason === 'policy') tx.set(db.doc(policyPath), db.docs[policyPath]);
      if (reason === 'successor') tx.set(db.doc(lockPath), { ...db.docs[lockPath], activeOperationId: 'successor', version: 9 });
      if (reason === 'STOP') tx.set(db.doc(paths.stop), { enabled: true, stopped: true });
    });
    const before = structuredClone(db.docs);
    await assert.rejects(requestOperationalActivation(db, { ...input, clock: () => now + 1500 }),
      /OPERATIONAL_GRANT_POLICY_CHANGED|V2_OPERATIONAL_ACTIVATION_CONFLICT|V2_STOP_ACTIVE/);
    assert.deepEqual(db.docs, before, reason);
  }
});
