'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  rearmV2Transaction,
  validateAuthoritativeCoverageEvidence,
  computeWindowInventoryDigest,
} = require('../scripts/pilot/renewal-fence-v2.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { executeRenewCohortOperation } = require('../scripts/pilot/numeric-cohort-ops.cjs');
const { fixture, fakeDb, claimedV2Fixture } = require('./helpers/t890-v2-fence-fixture.js');

test('rearmV2Transaction maintains atomic windowInventory parity alongside windows', async () => {
  const f = fixture();
  const db = fakeDb(f.docs);
  await rearmV2Transaction(db, f.input);
  const num = db.docs['releaseControl/numericPilot_cohort_cohort-01'];
  assert.equal(num.windowInventory.schema, 'vdsen-window-inventory-v1');
  assert.equal(num.windowInventory.bindingVersion, 2);
  assert.deepEqual(num.windowInventory.windowIds, ['client']);
  assert.equal(
    num.windowInventory.digest,
    computeWindowInventoryDigest({ coachId: 'coach', cohortId: 'cohort-01', operationId: 'operation-1', fenceGeneration: 1 }, ['client'])
  );
});

test('validateAuthoritativeCoverageEvidence rejects orphan windows, omitted clients, and missing custody', () => {
  const f = fixture();
  const op = f.docs['releaseControl/numericPilot/operations/operation-1'];
  const rel = { clientIds: ['client'] };
  const coach = { autoApplyCanary: { cohorts: { 'cohort-01': { clientIds: ['client'] } } } };
  const invDigest = computeWindowInventoryDigest({ coachId: 'coach', cohortId: 'cohort-01', operationId: 'operation-1', fenceGeneration: 1 }, ['client']);
  const num = {
    windows: { client: f.input.windows[0] },
    windowInventory: {
      schema: 'vdsen-window-inventory-v1', bindingVersion: 2, coachId: 'coach', cohortId: 'cohort-01',
      operationId: 'operation-1', fenceGeneration: 1, windowIds: ['client'], digest: invDigest,
    },
  };
  const evidence = {
    schema: 'vdsen-exact-coverage-evidence-v1',
    writerParityVerified: true,
    independentSource: { acquiredUnderTransaction: true, derivedFromKnownMembersOnly: false, snapshotVersion: '100:000000000' },
    custodyReceipt: {
      schema: 't890-encrypted-custody-receipt-v1', acquiredUnderTransaction: true, source: 'T890_PROTECTED_DIAGNOSTIC',
      snapshotVersion: '100:000000000', windowsDigest: invDigest, ciphertextSha256: 'c'.repeat(64),
      recipientFingerprint: 'FINGERPRINT_T890', artifactPath: 'custody/op1.age',
      coachId: 'coach', cohortId: 'cohort-01', operationId: 'operation-1', createdAt: '2026-12-03T00:00:00Z',
    },
  };

  validateAuthoritativeCoverageEvidence(evidence, op, num, rel, coach);

  const orphanNum = structuredClone(num);
  orphanNum.windows.orphan = { uid: 'orphan' };
  assert.throws(() => validateAuthoritativeCoverageEvidence(evidence, op, orphanNum, rel, coach), /V2_COVERAGE_MEMBERSHIP_MISMATCH/);

  const omittedNum = structuredClone(num);
  delete omittedNum.windows.client;
  assert.throws(() => validateAuthoritativeCoverageEvidence(evidence, op, omittedNum, rel, coach), /V2_COVERAGE_MEMBERSHIP_MISMATCH/);

  const knownOnly = structuredClone(evidence);
  knownOnly.independentSource.derivedFromKnownMembersOnly = true;
  assert.throws(() => validateAuthoritativeCoverageEvidence(knownOnly, op, num, rel, coach), /V2_COVERAGE_INDEPENDENT_SOURCE_REQUIRED/);
});

test('legacy executeRenewCohortOperation blocks V2 operations and legacy writers guard inventoried cohorts', async () => {
  const docs = new Map([
    ['releaseControl/numericPilot/operations/op-v2-0001', { operationId: 'op-v2-0001', bindingVersion: 2, status: 'REQUESTED' }],
  ]);
  await assert.rejects(executeRenewCohortOperation({
    googleToken: 'synthetic',
    vercelToken: 'synthetic',
    operationId: 'op-v2-0001',
    cohortId: 'cohort-01',
    coachId: 'coach',
    runtimeSha: 'a'.repeat(40),
    io: {
      readDoc: async (p) => docs.get(p) || null,
      writeDoc: async () => {},
    },
  }), /VERSIONED_RENEWAL_WORKFLOW_NOT_READY/);

  const opsSrc = fs.readFileSync(path.join(__dirname, '../scripts/pilot/numeric-cohort-ops.cjs'), 'utf8');
  const syncSrc = fs.readFileSync(path.join(__dirname, '../api/_planActivationSync.js'), 'utf8');
  assert.match(opsSrc, /LEGACY_WRITER_BLOCKED_ON_INVENTORIED_COHORT/);
  assert.match(syncSrc, /LEGACY_WRITER_BLOCKED_ON_INVENTORIED_COHORT/);
});

test('dynamic onboarding allocates cohort-04 when cohort-01..03 are full and creates V2 request fail-closed', async () => {
  const planSync = require('../api/_planActivationSync.js');
  const { createV2Request } = require('../scripts/pilot/renewal-fence-v2.cjs');
  const C = require('../api/_numericPilotContract.js');
  const nowIso = '2026-12-03T12:00:00.000Z';
  const futureIso = '2026-12-09T00:00:00Z';
  const sha = 'b'.repeat(40);
  const store = new Map();
  const makeSnap = (refPath, data) => ({
    exists: data !== undefined,
    id: refPath.split('/').pop(),
    ref: { path: refPath },
    data: () => (data === undefined ? undefined : structuredClone(data)),
    updateTime: { seconds: 100, nanoseconds: 0 },
  });
  const db = {
    doc: (p) => ({
      path: p,
      get: async () => makeSnap(p, store.get(p)),
    }),
    collection: (col) => ({
      doc: (id) => {
        const p = col + '/' + id;
        return {
          path: p,
          get: async () => makeSnap(p, store.get(p)),
          collection: (sub) => ({
            doc: (subId) => {
              const sp = p + '/' + sub + '/' + subId;
              return { path: sp, get: async () => makeSnap(sp, store.get(sp)) };
            },
          }),
        };
      },
    }),
    runTransaction: async (fn) => {
      const staged = [];
      const tx = {
        get: async (ref) => makeSnap(ref.path, store.get(ref.path)),
        set: (ref, val) => staged.push(['set', ref.path, structuredClone(val)]),
        create: (ref, val) => {
          if (store.has(ref.path)) throw new Error('ALREADY_EXISTS');
          staged.push(['set', ref.path, structuredClone(val)]);
        },
      };
      const out = await fn(tx);
      for (const [, p, v] of staged) store.set(p, v);
      return out;
    },
  };

  for (const cid of ['cohort-01', 'cohort-02', 'cohort-03']) {
    const fullWindows = {};
    for (let i = 0; i < 10; i++) fullWindows[cid + '-u' + i] = { uid: cid + '-u' + i };
    store.set('releaseControl/numericPilot_cohort_' + cid, { cohortId: cid, enabled: true, runtimeSha: sha, expiresAt: futureIso, windows: fullWindows });
  }
  store.set('coaches/coach-1', { uid: 'coach-1', autoApplyCanary: { enabled: true } });
  store.set('clients/future-client-1', { coachId: 'coach-1', status: 'active', activePlanId: 'plan-future-1' });
  store.set('plans/plan-future-1', {
    coachId: 'coach-1', clientId: 'future-client-1', status: 'active',
    createdAt: nowIso, updatedAt: nowIso,
    days: [{ dayIndex: 0, exercises: [{ exerciseName: 'Press', prescriptionExerciseId: 'pid-f1', sets: [{ repsTarget: 8, rirTarget: 2 }] }] }],
  });
  store.set('logs/future-client-1', { planId: 'plan-future-1', currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} });
  store.set('logs/future-client-1/mesos/plan-future-1', { planId: 'plan-future-1', currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} });

  const handler = planSync.makeHandler({
    db,
    verifyIdToken: async () => ({ uid: 'coach-1' }),
    commercialRoster: () => ({ schema: 'vdsen-commercial-roster-v1', firebaseProject: 'vdsen-ecosistema', activeUids: ['roster-u1'], inactiveUids: [] }),
    autoRenewalEnabled: true,
    autoRenewalMode: 'general',
    singleCoachDynamicOnboarding: true,
    runtimeSha: sha,
    defaultExpiresAt: futureIso,
    clock: () => nowIso,
    createV2Request,
  });

  let statusCode = 0, body = null;
  await handler(
    { method: 'POST', headers: { authorization: 'Bearer tok' }, body: { clientId: 'future-client-1', planId: 'plan-future-1' } },
    { status: (c) => ({ json: (b) => { statusCode = c; body = b; } }) }
  );
  assert.equal(statusCode, 202);
  assert.equal(body.bindingVersion, 2);
  assert.equal(body.cohortId, 'cohort-04');
  assert.equal(body.dynamicOnboarded, true);
  assert.equal(body.numericApplyAuthorized, false);
  const op = store.get('releaseControl/numericPilot/operations/' + body.operationId);
  assert.equal(op.bindingVersion, 2);
  assert.equal(op.cohortId, 'cohort-04');
  assert.deepEqual(op.scope.clientIds, ['future-client-1']);
  assert.ok(C.windowValid(op.windows['future-client-1'], Date.parse(nowIso)));
});

test('rearmV2Transaction allows verified V2->V2 generation transition and rejects legacy V1 windows', async () => {
  const C = require('../api/_numericPilotContract.js');
  const f = fixture();
  const plan2 = {
    coachId: 'coach', clientId: 'client', status: 'active', updatedAt: '2026-12-03T12:00:00Z',
    days: [{ dayIndex: 0, exercises: [{ exerciseName: 'Squat', prescriptionExerciseId: 'pid-2', sets: [{ repsTarget: 6 }] }] }],
  };
  f.docs['plans/plan-2'] = plan2;
  const db = fakeDb(f.docs);
  await rearmV2Transaction(db, f.input);

  // Prepare V2 gen 2 transition for renewed plan-2
  const gen1Num = db.docs['releaseControl/numericPilot_cohort_cohort-01'];
  assert.equal(gen1Num.fenceGeneration, 1);
  gen1Num.enabled = false;
  db.docs['releaseControl/autonomousProgression_cohort_cohort-01'].enabled = false;
  db.docs['coaches/coach'].autoApplyCanary.cohorts['cohort-01'].enabled = false;

  db.docs['clients/client'].activePlanId = 'plan-2';
  db.docs['logs/client'] = { planId: 'plan-2', currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} };
  db.docs['logs/client/mesos/plan-2'] = { planId: 'plan-2', currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} };

  const now2 = Date.parse('2026-12-03T12:00:00Z');
  const win2 = C.buildV2Window({
    planSnapshot: { exists: true, ref: { path: 'plans/plan-2' }, data: () => plan2, updateTime: { seconds: 100, nanoseconds: 0 } },
    coachId: 'coach', uid: 'client', planId: 'plan-2', cohortId: 'cohort-01',
    pids: ['pid-2'], fenceGeneration: 2, operationId: 'operation-2',
    runtimeSha: 'a'.repeat(40), startsAt: '2026-12-03T00:00:00Z', expiresAt: '2026-12-09T00:00:00Z', now: now2,
  });
  const claim = claimedV2Fixture(win2);
  db.docs[claim.path] = claim.attempt;
  db.docs['releaseControl/numericPilot/operations/operation-2'] = {
    ...claim.op,
    schema: 'vdsen-numeric-operations-ledger-v1',
    bindingVersion: 2, status: 'REARMING', operationId: 'operation-2', coachUid: 'coach', cohortId: 'cohort-01',
    runtimeSha: 'a'.repeat(40), fenceGeneration: 2, previousFenceGeneration: 1, scope: { clientIds: ['client'] }, windows: { client: win2 },
  };
  db.docs['releaseControl/numericPilotGlobalLock'] = {
    ...claim.lock, leaseExpiresAt: '2099-01-01T00:00:00Z',
  };

  await rearmV2Transaction(db, {
    coachId: 'coach', cohortId: 'cohort-01', operationId: 'operation-2', generation: 2, windows: [win2], dispatchClaim: claim.dispatchClaim, clock: () => now2,
  });
  const gen2Num = db.docs['releaseControl/numericPilot_cohort_cohort-01'];
  assert.equal(gen2Num.fenceGeneration, 2);
  assert.equal(gen2Num.windows.client.planId, 'plan-2');
  assert.equal(gen2Num.windowInventory.fenceGeneration, 2);

  // Old gen 1 window is now rejected by validateFencedBindingV2
  const staleCheck = C.validateFencedBindingV2({
    now: now2, window: f.input.windows[0], fence: gen2Num.windows.client,
    release: db.docs['releaseControl/autonomousProgression_cohort_cohort-01'],
    operation: db.docs['releaseControl/numericPilot/operations/operation-2'],
    expectedOperationStatus: 'REARMING', client: db.docs['clients/client'], plan: plan2, planVersion: '100:000000000',
    root: db.docs['logs/client'], meso: db.docs['logs/client/mesos/plan-2'],
  });
  assert.equal(staleCheck.ok, false);

  // Legacy V1 non-empty windows must STILL fail closed with V2_EXISTING_WINDOWS_REQUIRE_TRANSITION
  const v1f = fixture();
  v1f.docs['releaseControl/numericPilot_cohort_cohort-01'].windows = { client: { uid: 'client', schema: C.COHORT_SCHEMA } };
  await assert.rejects(rearmV2Transaction(fakeDb(v1f.docs), v1f.input), /V2_EXISTING_WINDOWS_REQUIRE_TRANSITION/);
});

test('dynamic onboarding enforces 100-client cap, rejects duplicate membership, serializes concurrent clients, and protects inactive', async () => {
  const planSync = require('../api/_planActivationSync.js');
  const { createV2Request, promoteQueuedV2Request } = require('../scripts/pilot/renewal-fence-v2.cjs');
  const nowIso = '2026-12-03T12:00:00.000Z';
  const futureIso = '2026-12-09T00:00:00Z';
  const sha = 'b'.repeat(40);
  const makeMockDb = () => {
    const store = new Map();
    const makeSnap = (refPath, data) => ({
      exists: data !== undefined,
      id: refPath.split('/').pop(),
      ref: { path: refPath },
      data: () => (data === undefined ? undefined : structuredClone(data)),
      updateTime: { seconds: 100, nanoseconds: 0 },
    });
    const db = {
      store,
      doc: (p) => ({ path: p, get: async () => makeSnap(p, store.get(p)) }),
      collection: (col) => ({
        doc: (id) => {
          const p = col + '/' + id;
          return {
            path: p,
            get: async () => makeSnap(p, store.get(p)),
            collection: (sub) => ({
              doc: (subId) => {
                const sp = p + '/' + sub + '/' + subId;
                return { path: sp, get: async () => makeSnap(sp, store.get(sp)) };
              },
            }),
          };
        },
      }),
      runTransaction: async (fn) => {
        const staged = [];
        const tx = {
          get: async (ref) => makeSnap(ref.path, store.get(ref.path)),
          set: (ref, val) => staged.push(['set', ref.path, structuredClone(val)]),
          create: (ref, val) => {
            if (store.has(ref.path)) throw new Error('ALREADY_EXISTS');
            staged.push(['set', ref.path, structuredClone(val)]);
          },
        };
        const out = await fn(tx);
        for (const [, p, v] of staged) store.set(p, v);
        return out;
      },
    };
    return db;
  };
  const seedClient = (db, uid, planId, status = 'active') => {
    db.store.set('clients/' + uid, { coachId: 'coach-1', status, activePlanId: planId });
    db.store.set('plans/' + planId, {
      coachId: 'coach-1', clientId: uid, status: 'active', createdAt: nowIso, updatedAt: nowIso,
      days: [{ dayIndex: 0, exercises: [{ exerciseName: 'Press', prescriptionExerciseId: 'pid-' + uid, sets: [{ repsTarget: 8, rirTarget: 2 }] }] }],
    });
    db.store.set('logs/' + uid, { planId, currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} });
    db.store.set('logs/' + uid + '/mesos/' + planId, { planId, currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} });
  };
  const invoke = async (db, clientId, planId) => {
    const h = planSync.makeHandler({
      db,
      verifyIdToken: async () => ({ uid: 'coach-1' }),
      commercialRoster: () => ({ schema: 'vdsen-commercial-roster-v1', firebaseProject: 'vdsen-ecosistema', activeUids: ['roster-u1'], inactiveUids: ['inactive-client'] }),
      autoRenewalEnabled: true,
      autoRenewalMode: 'general',
      singleCoachDynamicOnboarding: true,
      runtimeSha: sha,
      defaultExpiresAt: futureIso,
      clock: () => nowIso,
      createV2Request,
    });
    let code = 0, body = null;
    await h({ method: 'POST', headers: { authorization: 'Bearer tok' }, body: { clientId, planId } }, { status: c => ({ json: b => { code = c; body = b; } }) });
    return { code, body };
  };

  // (a) 100-client capacity limit fails closed with COHORT_CAPACITY_EXHAUSTED
  const dbCap = makeMockDb();
  dbCap.store.set('coaches/coach-1', { uid: 'coach-1', autoApplyCanary: { enabled: true } });
  for (let c = 1; c <= 10; c++) {
    const cid = 'cohort-' + String(c).padStart(2, '0');
    const fullWin = {};
    for (let u = 0; u < 10; u++) fullWin[cid + '-u' + u] = { uid: cid + '-u' + u };
    dbCap.store.set('releaseControl/numericPilot_cohort_' + cid, { cohortId: cid, enabled: true, runtimeSha: sha, expiresAt: futureIso, windows: fullWin });
  }
  seedClient(dbCap, 'client-101', 'plan-101');
  const capRes = await invoke(dbCap, 'client-101', 'plan-101');
  assert.equal(capRes.code, 200);
  assert.equal(capRes.body.status, 'COHORT_CAPACITY_EXHAUSTED');
  assert.equal(capRes.body.capacityLimit, 100);
  assert.equal(capRes.body.numericApplyAuthorized, false);

  // (b) Duplicate membership across two live cohorts fails closed with 409 DUPLICATE_COHORT_MEMBERSHIP
  const dbDup = makeMockDb();
  dbDup.store.set('coaches/coach-1', { uid: 'coach-1', autoApplyCanary: { enabled: true } });
  dbDup.store.set('releaseControl/numericPilot_cohort_cohort-01', { cohortId: 'cohort-01', enabled: true, runtimeSha: sha, expiresAt: futureIso, windows: { 'dup-u1': { uid: 'dup-u1' } } });
  dbDup.store.set('releaseControl/numericPilot_cohort_cohort-02', { cohortId: 'cohort-02', enabled: true, runtimeSha: sha, expiresAt: futureIso, windows: { 'dup-u1': { uid: 'dup-u1' } } });
  seedClient(dbDup, 'dup-u1', 'plan-dup');
  const dupRes = await invoke(dbDup, 'dup-u1', 'plan-dup');
  assert.equal(dupRes.code, 409);
  assert.equal(dupRes.body.errorCode, 'DUPLICATE_COHORT_MEMBERSHIP');
  assert.equal(dupRes.body.numericApplyAuthorized, false);

  // (c) Concurrent new-client onboarding serializes REQUESTED + QUEUED, inactive stays blocked, and promote checks armed membership drift
  const dbConc = makeMockDb();
  dbConc.store.set('coaches/coach-1', { uid: 'coach-1', autoApplyCanary: { enabled: true } });
  seedClient(dbConc, 'conc-u1', 'plan-c1');
  seedClient(dbConc, 'conc-u2', 'plan-c2');
  seedClient(dbConc, 'inactive-client', 'plan-inact');
  const rInact = await invoke(dbConc, 'inactive-client', 'plan-inact');
  assert.equal(rInact.body.status, 'NOT_COMMERCIALLY_AUTHORIZED');
  assert.equal(rInact.body.numericApplyAuthorized, false);

  const r1 = await invoke(dbConc, 'conc-u1', 'plan-c1');
  const r2 = await invoke(dbConc, 'conc-u2', 'plan-c2');
  assert.equal(r1.code, 202);
  assert.equal(r1.body.status, 'REQUESTED');
  assert.equal(r2.code, 202);
  assert.equal(r2.body.status, 'QUEUED');

  // If cohort-01 now has an armed V2 window for conc-u1, promoting r2 (which only had conc-u2 in scope) must reject with V2_PROMOTE_MEMBERSHIP_DRIFT
  dbConc.store.set('releaseControl/numericPilotGlobalLock', { activeOperationId: null, version: 1, leaseExpiresAt: '2026-12-03T11:00:00Z', pendingQueue: [] });
  dbConc.store.set('releaseControl/numericPilot_cohort_cohort-01', { cohortId: 'cohort-01', bindingVersion: 2, enabled: true, windows: { 'conc-u1': { uid: 'conc-u1' } } });
  await assert.rejects(
    promoteQueuedV2Request(dbConc, { coachId: 'coach-1', operationId: r2.body.operationId, clock: () => Date.parse(nowIso) }),
    /V2_PROMOTE_MEMBERSHIP_DRIFT/
  );
});
