'use strict';
// T915: STOP engaged while a legacy renewal is running must stop it before it reserves or arms anything.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeHandler } = require('../api/_planActivationSync.js');

const NOW = Date.parse('2026-11-26T12:00:00Z');
const SHA = 'b57e8291bc1b258beec9cbd55824b7c87b80e4d1';

function makeValidScope(overrides = {}) {
  return Object.assign({
    schema: 'vdsen-auto-renewal-pilot-scope-v1',
    uid: 'client-pilot-01',
    planId: 'plan-new-json',
    cohortId: 'cohort-01',
    operationId: 'T881-PILOT-20261126',
    startsAt: '2026-11-26T10:00:00Z',
    expiresAt: '2026-11-27T10:00:00Z',
  }, overrides);
}

function makeFakeDb(docs) {
  const store = new Map(Object.entries(docs));
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const mkRef = (p) => ({
    path: p,
    id: p.split('/').pop(),
    get: async () => ({ exists: store.has(p), id: p.split('/').pop(), data: () => (store.has(p) ? clone(store.get(p)) : undefined) }),
    set: async (data, opts) => {
      if (opts && opts.merge && store.has(p)) store.set(p, Object.assign({}, store.get(p), clone(data)));
      else store.set(p, clone(data));
    },
    update: async (data) => { store.set(p, Object.assign({}, store.get(p) || {}, clone(data))); },
    collection: (sub) => mkCol(p + '/' + sub),
  });
  const mkCol = (base) => ({
    doc: (id) => mkRef(base + '/' + id),
  });
  return {
    store,
    doc: (p) => mkRef(p),
    collection: (name) => mkCol(name),
    runTransaction: async (fn) => {
      const tx = {
        get: (ref) => ref.get(),
        set: (ref, data, opts) => {
          if (opts && opts.merge && store.has(ref.path)) store.set(ref.path, Object.assign({}, store.get(ref.path), clone(data)));
          else store.set(ref.path, clone(data));
        },
        update: (ref, data) => { store.set(ref.path, Object.assign({}, store.get(ref.path) || {}, clone(data))); },
      };
      return fn(tx);
    },
  };
}

function makeRes() {
  const res = { statusCode: null, body: null };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}

function makeBaseDocs() {
  return {
    'clients/client-pilot-01': { uid: 'client-pilot-01', status: 'active', coachId: 'coach-1', activePlanId: 'plan-new-json' },
    'clients/client-other-02': { uid: 'client-other-02', status: 'active', coachId: 'coach-1', activePlanId: 'plan-other-new' },
    'plans/plan-new-json': {
      clientId: 'client-pilot-01',
      coachId: 'coach-1',
      status: 'active',
      updatedAt: '2026-11-26T11:55:00Z',
      days: [{ exercises: [{ name: 'Press', prescriptionExerciseId: '11111111-1111-4111-8111-111111111111' }] }],
    },
    'plans/plan-other-new': {
      clientId: 'client-other-02',
      coachId: 'coach-1',
      status: 'active',
      updatedAt: '2026-11-26T11:55:00Z',
      days: [{ exercises: [{ name: 'Squat', prescriptionExerciseId: '22222222-2222-4222-8222-222222222222' }] }],
    },
    'releaseControl/autonomousProgression_cohort_cohort-01': {
      schema: 'vdsen-autonomous-release-v1',
      enabled: true,
      cohortId: 'cohort-01',
      operationId: 'op-c1-old',
      startsAt: '2026-11-26T05:15:00Z',
      expiresAt: '2026-12-24T05:15:00Z',
      clientIds: ['client-pilot-01', 'client-other-02'],
    },
    'releaseControl/numericPilot_cohort_cohort-01': {
      schema: 'vdsen-numeric-cohort-v1',
      mode: 'NUMERIC_APPLY',
      enabled: true,
      cohortId: 'cohort-01',
      operationId: 'op-c1-old',
      runtimeSha: SHA,
      startsAt: '2026-11-26T05:15:00Z',
      expiresAt: '2026-12-24T05:15:00Z',
      windows: {
        'client-pilot-01': { schema: 'vdsen-numeric-cohort-v1', mode: 'NUMERIC_APPLY', cohortId: 'cohort-01', enabled: true, uid: 'client-pilot-01', planId: 'plan-old-01', pids: ['old-pid'], pidCount: 1, pidsHash: 'a'.repeat(64), runtimeSha: SHA, operationId: 'op-c1-old', startsAt: '2026-11-26T05:15:00Z', expiresAt: '2026-12-24T05:15:00Z' },
        'client-other-02': { schema: 'vdsen-numeric-cohort-v1', mode: 'NUMERIC_APPLY', cohortId: 'cohort-01', enabled: true, uid: 'client-other-02', planId: 'plan-old-02', pids: ['old-pid-2'], pidCount: 1, pidsHash: 'b'.repeat(64), runtimeSha: SHA, operationId: 'op-c1-old', startsAt: '2026-11-26T05:15:00Z', expiresAt: '2026-12-24T05:15:00Z' },
      },
    },
    'coaches/coach-1': {
      uid: 'coach-1',
      autoApplyCanary: {
        enabled: true,
        cohorts: {
          'cohort-01': {
            enabled: true,
            cohortId: 'cohort-01',
            operationId: 'op-c1-old',
            startsAt: '2026-11-26T05:15:00Z',
            expiresAt: '2026-12-24T05:15:00Z',
            clientIds: ['client-pilot-01', 'client-other-02'],
            prescriptionExerciseIds: ['old-pid', 'old-pid-2'],
          },
        },
      },
    },
  };
}

const STOP = 'releaseControl/autoCohortRenewalControl';
const FENCE = 'releaseControl/numericPilot_cohort_cohort-01';

async function renew(db, syncCohortRuntimeEnv) {
  const handler = makeHandler({
    db,
    verifyIdToken: async () => ({ uid: 'coach-1' }),
    commercialRoster: () => ({ schema: 'vdsen-commercial-roster-v1', firebaseProject: 'vdsen-ecosistema', activeUids: ['client-pilot-01', 'client-other-02'], inactiveUids: [] }),
    autoRenewalEnabled: true,
    pilotScope: JSON.stringify(makeValidScope()),
    runtimeSha: SHA,
    clock: () => '2026-11-26T12:00:00Z',
    syncCohortRuntimeEnv,
  });
  const res = makeRes();
  await handler({ method: 'POST', headers: { authorization: 'Bearer valid-token' }, body: { clientId: 'client-pilot-01', planId: 'plan-new-json' } }, res);
  return res;
}
const ok = { ok: true, verified: true, servedDeploymentVerified: true };

test('STOP engaged during the runtime sync leaves the cohort stopped and arms nothing', async () => {
  const db = makeFakeDb(makeBaseDocs());
  const res = await renew(db, async () => { db.store.set(STOP, { stopped: true, enabled: false }); return ok; });
  assert.equal(res.body.status, 'RENEWAL_FAILED');
  assert.equal(res.body.errorCode, 'RENEWAL_STOPPED');
  assert.equal(res.body.numericApplyAuthorized, false);
  assert.equal(db.store.get(FENCE).enabled, false);
  assert.equal(db.store.get('releaseControl/autonomousProgression_cohort_cohort-01').enabled, false);
  assert.equal(db.store.get('coaches/coach-1').autoApplyCanary.cohorts['cohort-01'].enabled, false);
});

test('STOP engaged after the first reading prevents the reservation itself', async () => {
  const db = makeFakeDb(makeBaseDocs());
  const run = db.runTransaction;
  db.runTransaction = (fn) => { db.store.set(STOP, { stopped: true, enabled: false, reason: 'EMERGENCY_STOP' }); return run(fn); };
  let synced = 0;
  const res = await renew(db, async () => { synced++; return ok; });
  assert.equal(res.body.status, 'RENEWAL_STOPPED');
  assert.equal(res.body.stopReason, 'EMERGENCY_STOP');
  assert.equal(synced, 0);
  assert.equal(db.store.get(FENCE).enabled, true);
  assert.equal([...db.store.keys()].some((key) => key.includes('/operations/')), false);
});

test('without a STOP the renewal completes as before', async () => {
  const db = makeFakeDb(makeBaseDocs());
  const res = await renew(db, async () => ok);
  assert.equal(res.body.status, 'RENEWED_VERIFIED');
  assert.equal(db.store.get(FENCE).enabled, true);
});
