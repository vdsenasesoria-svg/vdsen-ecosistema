'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const handler = require('../api/_planActivationSync.js');
const C = require('../api/_numericPilotContract.js');

function setup() {
  const uid = 'client001', coach = 'coach001', plan = 'plan001', cohort = 'cohort-01';
  const expiry = '2026-01-30T00:00:00Z', sha = 'a'.repeat(40), pids = ['pid001'];
  const win = { schema: C.COHORT_SCHEMA, mode: 'NUMERIC_APPLY', uid, cohortId: cohort, planId: plan, enabled: true, operationId: 'op-00001',
    startsAt: '2025-12-31T00:00:00Z', expiresAt: expiry, runtimeSha: sha, pids, pidsHash: C.computePidsHash(pids), pidCount: 1 };
  const data = {
    ['coaches/' + coach]: { autoApplyCanary: { enabled: true, cohorts: { [cohort]: { enabled: true, cohortId: cohort, operationId: 'op-00001', expiresAt: expiry, clientIds: [uid], prescriptionExerciseIds: pids } } } },
    ['clients/' + uid]: { coachId: coach, activePlanId: plan },
    ['plans/' + plan]: { coachId: coach, clientId: uid, status: 'active', updatedAt: '2026-01-01T00:00:00Z', days: [{ exercises: [{ prescriptionExerciseId: 'pid001' }] }] },
    ['releaseControl/autonomousProgression_cohort_' + cohort]: { enabled: true, cohortId: cohort, operationId: 'op-00001', expiresAt: expiry, clientIds: [uid] },
    ['releaseControl/numericPilot_cohort_' + cohort]: { enabled: true, cohortId: cohort, operationId: 'op-00001', expiresAt: expiry, runtimeSha: sha, windows: { [uid]: win } },
  };
  const reads = [], writes = [], subcollections = [];
  const collection = path => ({ doc: id => {
    const key = path + '/' + id;
    return {
      get: async () => { reads.push(key); return { exists: !!data[key], data: () => data[key] }; },
      set: async () => { writes.push(key); },
      collection: name => {
        const child = key + '/' + name;
        subcollections.push(child);
        return collection(child);
      },
    };
  } });
  const db = { collection };
  const h = handler.makeHandler({ db, verifyIdToken: async () => ({ uid: coach }),
    commercialRoster: { schema: 'vdsen-commercial-roster-v1', activeUids: [uid], inactiveUids: [], confirmedBy: 'owner' },
    clock: () => '2026-01-01T00:00:00Z', autoRenewalEnabled: true });
  async function invoke() {
    let code, body;
    await h({ method: 'POST', headers: { authorization: 'Bearer synthetic' }, body: { clientId: uid, planId: plan } },
      { setHeader() {}, status(v) { code = v; return this; }, json(v) { body = v; return this; } });
    return { code, body };
  }
  return { data, reads, writes, subcollections, invoke, uid, coach, cohort };
}

test('fully bound individual window may report verified; guard state remains separate', async () => {
  const f = setup(), r = await f.invoke();
  assert.equal(r.body.status, 'AUTHORIZED_VERIFIED');
  assert.equal(f.writes.length, 0);
});

test('enabled but inconsistent operation, membership or parent cannot authorize or dispatch', async () => {
  for (const mutate of [
    f => { f.data['releaseControl/autonomousProgression_cohort_' + f.cohort].clientIds = ['other001']; },
    f => { f.data['releaseControl/numericPilot_cohort_' + f.cohort].windows[f.uid].operationId = 'other-op'; },
    f => { f.data['coaches/' + f.coach].autoApplyCanary.enabled = false; },
    f => { f.data['releaseControl/numericPilot_cohort_' + f.cohort].windows[f.uid].startsAt = '2026-01-02T00:00:00Z'; },
    f => { f.data['releaseControl/numericPilot_cohort_' + f.cohort].windows[f.uid].startsAt = '2025-11-01T00:00:00Z'; },
    f => { f.data['releaseControl/numericPilot_cohort_' + f.cohort].windows[f.uid].schema = 'invalid'; },
    f => { f.data['releaseControl/numericPilot_cohort_' + f.cohort].windows[f.uid].mode = 'invalid'; },
    f => { f.data['coaches/' + f.coach].autoApplyCanary.cohorts[f.cohort].prescriptionExerciseIds = ['otherpid']; },
  ]) {
    const f = setup(); mutate(f); const r = await f.invoke();
    assert.equal(r.code, 409); assert.equal(r.body.numericApplyAuthorized, false);
    assert.equal(r.body.errorCode, 'AUTHORIZATION_BINDING_MISMATCH');
    assert.equal(f.writes.length, 0); assert.ok(!f.reads.includes('releaseControl/autoCohortRenewalControl'));
  }
});

test('non-boolean enabled flags fail closed without writes or dispatch', async () => {
  for (const name of ['release', 'numeric', 'canary', 'cohort', 'window']) {
    for (const bad of ['true', 'false', 1, null]) {
      const f = setup();
      const canary = f.data['coaches/' + f.coach].autoApplyCanary;
      const rel = f.data['releaseControl/autonomousProgression_cohort_' + f.cohort];
      const num = f.data['releaseControl/numericPilot_cohort_' + f.cohort];
      const target = { release: rel, numeric: num, canary, cohort: canary.cohorts[f.cohort], window: num.windows[f.uid] }[name];
      target.enabled = bad;
      const r = await f.invoke();
      assert.equal(r.code, 409, name); assert.equal(r.body.numericApplyAuthorized, false);
      assert.equal(r.body.errorCode, 'AUTHORIZATION_FLAG_INVALID'); assert.equal(f.writes.length, 0);
      assert.ok(!f.reads.includes('releaseControl/autoCohortRenewalControl'));
    }
  }
});

test('a boolean false remains a valid disabled fence', async () => {
  const f = setup();
  f.data['releaseControl/numericPilot_cohort_' + f.cohort].windows[f.uid].enabled = false;
  const r = await f.invoke();
  assert.equal(r.code, 503);
  assert.equal(r.body.status, 'RENEWAL_BLOCKED_NO_SHARD_SYNC');
  assert.equal(r.body.errorCode, 'RUNTIME_SHARD_SYNC_UNAVAILABLE');
  assert.equal(r.body.commercialAuthorized, true);
  assert.equal(r.body.numericApplyAuthorized, false);
  assert.equal(r.body.renewed, false);
  assert.deepEqual(f.subcollections, ['releaseControl/numericPilot/operations']);
  assert.equal(f.writes.length, 0);
});
