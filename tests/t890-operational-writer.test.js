'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createOperationalRenewalWriter } = require('../scripts/pilot/operational-renewal-v2.cjs');
const { fakeDb } = require('./helpers/t890-v2-fence-fixture.js');
const { paths, uid, cohortId } = require('./helpers/operational-shadow.cjs');
const { seed, prepare, put, lockPath, operationPath, grantPath, runtime, coachId } = require('./helpers/operational-writer.cjs');

const now = Date.now(), clock = () => now, operationId = 'synthetic-operational-request';
const makeWriter = (db, overrides = {}) => createOperationalRenewalWriter({
  db, enabled: true, runtime, clock, verifyIdToken: async () => ({ uid: coachId }), ...overrides,
});

test('operational writer requires explicit enablement, Firebase identity and independent scoped approval', async () => {
  const db = fakeDb(seed(now)), req = await prepare(db, operationId, now);
  const initial = structuredClone(db.docs);
  await assert.rejects(makeWriter(db, { enabled: false })(req), /OPERATIONAL_WRITER_DISABLED/);
  await assert.rejects(makeWriter(db)({ ...req, idToken: '' }), /OPERATIONAL_REQUEST_UNAUTHENTICATED/);
  await assert.rejects(makeWriter(db, { verifyIdToken: async () => ({ uid: 'foreign-coach' }) })(req),
    /OPERATIONAL_REQUEST_IDENTITY_INVALID/);
  assert.deepEqual(db.docs, initial);
  db.docs[grantPath(operationId)].approvedBy = coachId;
  const selfApproval = structuredClone(db.docs);
  await assert.rejects(makeWriter(db)(req), /OPERATIONAL_GRANT_UNVERIFIED/);
  assert.deepEqual(db.docs, selfApproval);
});

for (const [name, alter, error] of [
  ['STOP', db => { db.docs[paths.stop].stopped = true; }, 'OPERATIONAL_STOP_ACTIVE'],
  ['revoked approval', db => { db.docs[grantPath(operationId)].revoked = true; }, 'OPERATIONAL_GRANT_UNVERIFIED'],
  ['short approval', db => { db.docs[grantPath(operationId)].expiresAt = new Date(now + 60000).toISOString(); }, 'OPERATIONAL_WINDOW_NOT_AUTHORIZED'],
  ['future approval', db => { db.docs[grantPath(operationId)].startsAt = new Date(now + 60000).toISOString(); }, 'OPERATIONAL_GRANT_UNVERIFIED'],
  ['foreign PID digest', db => { db.docs[grantPath(operationId)].members[uid].pidsHash = 'f'.repeat(64); }, 'OPERATIONAL_WINDOW_NOT_AUTHORIZED'],
  ['ambiguous membership', db => { db.docs[paths.other] = { windows: { [uid]: {} } }; }, 'OPERATIONAL_MEMBERSHIP_AMBIGUOUS'],
  ['partial coverage', db => { db.docs[operationPath(operationId)].coverageStatus = 'PARTIAL'; }, 'OPERATIONAL_EXACT_CURRENT_COVERAGE_REQUIRED'],
  ['lock successor', db => { db.docs[lockPath].activeOperationId = 'other-operation'; db.docs[lockPath].version++; }, 'OPERATIONAL_LOCK_NOT_OWNED'],
  ['wrong approved deployment', db => { db.docs[paths.runtime].deploymentId = 'dpl_Other'; }, 'OPERATIONAL_RUNTIME_INCOMPATIBLE'],
  ['replaced plan', db => { db.docs[paths.client].activePlanId = 'new-plan'; }, 'OPERATIONAL_BINDING_REJECTED'],
]) {
  test('operational commit rejects ' + name + ' with zero writes', async () => {
    const db = fakeDb(seed(now)), req = await prepare(db, operationId, now);
    alter(db);
    const before = structuredClone(db.docs);
    await assert.rejects(makeWriter(db)(req), new RegExp(error));
    assert.deepEqual(db.docs, before);
  });
}

test('operational commit revalidates plan revision and rejects expiry after reads', async () => {
  const db = fakeDb(seed(now)), req = await prepare(db, operationId, now);
  await put(db, paths.plan, db.docs[paths.plan]);
  const afterEdit = structuredClone(db.docs);
  await assert.rejects(makeWriter(db)(req), /OPERATIONAL_PLAN_REVISION_MISMATCH/);
  assert.deepEqual(db.docs, afterEdit);

  const expiring = fakeDb(seed(now)), expiringReq = await prepare(expiring, operationId, now);
  let reads = 0;
  const leaseEnd = Date.parse(expiring.docs[lockPath].leaseExpiresAt);
  const before = structuredClone(expiring.docs);
  await assert.rejects(makeWriter(expiring, { clock: () => reads++ ? leaseEnd : now })(expiringReq), /OPERATIONAL_TIME_EXPIRED/);
  assert.deepEqual(expiring.docs, before);
});

test('a STOP committed after reads forces a retry without releasing a reservation', async () => {
  let conflict = false;
  const db = fakeDb(seed(now), ({ docs, versions }) => {
    if (!conflict) return;
    conflict = false;
    docs[paths.stop] = { enabled: false, stopped: true };
    versions[paths.stop]++;
  });
  const req = await prepare(db, operationId, now);
  const original = structuredClone(db.docs);
  conflict = true;
  await assert.rejects(makeWriter(db)(req), /ABORTED/);
  await assert.rejects(makeWriter(db)(req), /OPERATIONAL_STOP_ACTIVE/);
  original[paths.stop] = { enabled: false, stopped: true };
  assert.deepEqual(db.docs, original);
});

test('legacy producers and executors reject a marked cohort before booking or using Vercel', async () => {
  const { createV2Request, executeV2RenewCohortOperation } = require('../scripts/pilot/renewal-fence-v2.cjs');
  const db = fakeDb(seed(now));
  const before = structuredClone(db.docs);
  const startsAt = new Date(now - 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const expiresAt = new Date(now + 3600000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  await assert.rejects(createV2Request(db, { coachId, cohortId, operationId, runtimeSha: runtime.sha,
    startsAt, expiresAt, acquireLock: true, members: [{ uid }], clock }), /V2_LEGACY_WRITER_BLOCKED_ON_OPERATIONAL_SOURCE/);
  assert.deepEqual(db.docs, before);

  const req = await prepare(db, operationId, now);
  const reserved = structuredClone(db.docs);
  await assert.rejects(executeV2RenewCohortOperation({ db, ...req, clock, v2ProtectedWorkflowEnabled: true,
    buildCandidate: () => assert.fail('legacy build must be unreachable') }), /V2_LEGACY_WRITER_BLOCKED_ON_OPERATIONAL_SOURCE/);
  assert.deepEqual(db.docs, reserved);
});

test('operational commit rejects an operation without a lane-bound reservation', async () => {
  const db = fakeDb(seed(now)), req = await prepare(db, operationId, now);
  delete db.docs[operationPath(operationId)].renewalSource;
  const before = structuredClone(db.docs);
  await assert.rejects(makeWriter(db)(req), /OPERATIONAL_LEDGER_IDENTITY_MISMATCH/);
  assert.deepEqual(db.docs, before);
});

test('Coach legacy sync cannot claim integration or dispatch across an operational reservation', async () => {
  const C = require('../api/_numericPilotContract.js');
  const { makeHandler } = require('../api/_planActivationSync.js');
  const { planId } = require('./helpers/operational-shadow.cjs');
  for (const mode of ['marked-cohort', 'expired-lock', 'read-only-firestore']) {
    const docs = seed(now);
    if (mode !== 'marked-cohort') {
      delete docs[paths.num].operationalSource;
      Object.assign(docs[lockPath], { status: 'REQUESTED', renewalSource: C.OPERATIONAL_RENEWAL,
        activeOperationId: 'other-operational-operation', leaseExpiresAt: new Date(now - 1000).toISOString() });
    }
    const ref = path => ({ get: async () => ({ exists: Object.hasOwn(docs, path), data: () => docs[path] }),
      doc: id => ref(path + '/' + id), collection: id => ref(path + '/' + id) });
    const sandbox = { collection: ref, runTransaction: async fn => {
      if (mode === 'read-only-firestore') throw Object.assign(new Error('synthetic'), { code: 7 });
      return fn({ get: doc => doc.get(), set: () => assert.fail('legacy reservation must not be written') });
    } };
    const handler = makeHandler({ db: sandbox, verifyIdToken: async () => ({ uid: coachId }),
      commercialRoster: { schema: 'vdsen-commercial-roster-v1', activeUids: [uid] },
      clock: () => new Date(now).toISOString(), autoRenewalEnabled: true, autoRenewalMode: 'general',
      dispatchRenewalWorkflow: () => assert.fail('legacy dispatch must not run'), log: () => {},
    });
    const response = { status(n) { this.code = n; return this; }, json(body) { this.body = body; } };
    const before = structuredClone(docs);
    await handler({ method: 'POST', headers: { authorization: 'Bearer synthetic' }, body: { clientId: uid, planId } }, response);
    assert.equal(response.code, 202, mode);
    assert.equal(response.body.status, 'AUTHORIZATION_PENDING', mode);
    assert.equal(response.body.numericApplyAuthorized, false, mode);
    assert.deepEqual(docs, before);
  }
});
