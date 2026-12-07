'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../api/_numericPilotContract.js');
const trigger = require('../api/autonomous-progression-trigger.js');
const { fixture, readOnlyDb, paths, uid, planId, cohortId } = require('./helpers/operational-shadow.cjs');

async function compare(s, overrides) {
  const db = readOnlyDb(s.docs);
  return C.readOperationalShadow(db, db.tx, { ...s.input, ...overrides });
}

test('operational shadow compares V2 eligibility and keeps historical SHA apart from approved reader', async () => {
  const s = fixture();
  assert.notEqual(s.window.runtimeSha, s.input.runtime.sha);
  assert.deepEqual(await compare(s), { comparison: 'MATCH_ELIGIBLE', legacy: 'ELIGIBLE', dynamic: 'ELIGIBLE' });
  delete s.docs[paths.op].runtimeAttestation;
  assert.deepEqual(await compare(s), { comparison: 'DIFFERENT_DECISION', legacy: 'LEGACY_ATTESTATION_INVALID', dynamic: 'ELIGIBLE' });
});

test('comparison surfaces a stale coach generation that the legacy reader still accepts', async () => {
  const s = fixture();
  s.docs[paths.coach].autoApplyCanary.cohorts[cohortId].fenceGeneration--;
  assert.deepEqual(await compare(s), { comparison: 'DIFFERENT_DECISION', legacy: 'ELIGIBLE', dynamic: 'GENERATION_MISMATCH' });
});

for (const [label, change, reason] of [
  ['foreign coach', s => { s.input.coachId = 'other'; }, 'CLIENT_IDENTITY_INVALID'],
  ['foreign client', s => { s.input.clientId = 'other'; }, 'CLIENT_IDENTITY_INVALID'],
  ['replaced plan', s => { s.docs[paths.client].activePlanId = 'new-plan'; }, 'PLAN_REPLACED'],
  ['changed revision', s => { s.docs[paths.op].operationalEvidence.planRevisions[uid] = '124:000000001'; }, 'OPERATIONAL_EVIDENCE_OR_REVISION_INVALID'],
  ['changed prescription with same PID', s => { s.docs[paths.plan].weeks++; }, 'PLAN_BINDING_MISMATCH'],
  ['unauthorized PID', s => { s.input.pid = 'other'; }, 'PID_NOT_AUTHORIZED'],
  ['stale generation', s => { s.docs[paths.rel].fenceGeneration++; }, 'GENERATION_MISMATCH'],
  ['expired window', s => { s.input.clock = () => Date.parse(s.window.expiresAt); }, 'WINDOW_INVALID_OR_EXPIRED'],
  ['coverage PARTIAL', s => { s.docs[paths.op].coverageStatus = 'PARTIAL'; }, 'COVERAGE_NOT_EXACT'],
  ['incomplete windows', s => { s.docs[paths.op].operationalEvidence.windowsDigest = 'e'.repeat(64); }, 'COVERAGE_NOT_EXACT'],
  ['duplicate membership', s => { s.docs[paths.other] = { windows: { [uid]: {} } }; }, 'MEMBERSHIP_AMBIGUOUS'],
  ['STOP', s => { s.docs[paths.stop].stopped = true; }, 'STOP_OR_CONTROL_MISSING'],
  ['missing STOP control', s => { delete s.docs[paths.stop]; }, 'STOP_OR_CONTROL_MISSING'],
  ['revoked member', s => { s.docs[paths.num].windows[uid].revokedAt = 'synthetic'; }, 'FENCE_CLOSED_OR_REVOKED'],
  ['runtime deployment mismatch', s => { s.docs[paths.runtime].deploymentId = 'dpl_Other'; }, 'RUNTIME_INCOMPATIBLE'],
  ['reader version mismatch', s => { s.docs[paths.runtime].readerVersion = 2; }, 'RUNTIME_INCOMPATIBLE'],
  ['missing source marker', s => { delete s.docs[paths.num].operationalSource; }, 'DYNAMIC_SOURCE_ABSENT'],
]) {
  test('operational shadow rejects ' + label + ' without altering records', async () => {
    const s = fixture();
    change(s);
    const before = structuredClone(s.docs);
    assert.equal((await compare(s)).dynamic, reason);
    assert.deepEqual(s.docs, before);
  });
}

test('dynamic source veto is independent of telemetry and fences the hinted legacy cohort even if its record was removed', async () => {
  const s = fixture(), db = readOnlyDb(s.docs);
  s.docs[paths.num] = { operationalSource: null };
  assert.equal(await C.legacySourceBlocked(db, db.tx, uid, cohortId), true);
  delete s.docs[paths.num].operationalSource;
  assert.equal(await C.legacySourceBlocked(db, db.tx, uid, cohortId), false);
});

test('authenticated trigger compares in a read-only transaction with numeric switches OFF and publishes only enum diagnostics', async () => {
  const s = fixture(), db = readOnlyDb(s.docs), logs = [];
  db.runTransaction = async (fn, options) => {
    assert.deepEqual(options, { readOnly: true });
    return fn(db.tx);
  };
  const before = structuredClone(s.docs);
  const handler = trigger.makeHandler({ db, enabled: false, numericApplyEnabled: false,
    clock: () => new Date(s.input.clock()).toISOString(), verifyIdToken: async () => ({ uid }),
    operationalShadow: { runtime: s.input.runtime, legacyEnv: {}, log: raw => logs.push(JSON.parse(raw)) },
  });
  const res = { statusCode: 0, status(n) { this.statusCode = n; return this; }, json(body) { this.body = body; } };
  await handler({ method: 'POST', headers: { authorization: 'Bearer synthetic-secret' },
    body: { planId, clientId: 'ignored', operationalShadow: false } }, res);
  assert.equal(res.statusCode, 202);
  assert.equal(res.body.status, 'DISARMED');
  assert.deepEqual(logs, [{ event: 'VDSEN_OPERATIONAL_SHADOW', comparison: 'DIFFERENT_DECISION',
    legacy: 'NO_LEGACY_WINDOW', dynamic: 'ELIGIBLE' }]);
  assert.deepEqual(s.docs, before);
});

test('shadow read failure preserves the effective result and sanitizes dependency details', async () => {
  const s = fixture(), db = readOnlyDb(s.docs), logs = [];
  db.runTransaction = async () => { throw new Error('synthetic-private-path'); };
  const out = await require('../api/_autonomousProgression').processProgression({ ...s.input, db, enabled: false,
    operationalShadow: { runtime: s.input.runtime, legacyEnv: {}, log: raw => logs.push(JSON.parse(raw)) } });
  assert.deepEqual(out, { status: 'DISARMED', writes: 0 });
  assert.deepEqual(logs, [{ event: 'VDSEN_OPERATIONAL_SHADOW', comparison: 'UNAVAILABLE',
    legacy: 'UNEVALUATED', dynamic: 'UNEVALUATED' }]);
});

test('T599 synthetic trigger preserves legacy routing and the real source veto with shadow OFF and ON', async () => {
  const { createSyntheticExecutor, createSyntheticTrigger } = require('./helpers/t699-synthetic-executor.js');
  const sandboxTrigger = createSyntheticTrigger(createSyntheticExecutor(null), require('../api/_autonomousProgressionSweep.js'));
  for (const observe of [false, true]) {
    for (const marked of [false, true]) {
      const s = fixture(), db = readOnlyDb(s.docs), logs = [];
      if (marked) s.docs[paths.num].operationalSource = { schema: 'incompatible', readerVersion: 2 };
      else delete s.docs[paths.num].operationalSource;
      const writes = [];
      db.runTransaction = async (fn, options) => {
        if (options) {
          assert.deepEqual(options, { readOnly: true });
          return fn(db.tx);
        }
        return fn({ ...db.tx, set: (ref, value) => writes.push({ path: ref.path, value }) });
      };
      const before = structuredClone(s.docs);
      const handler = sandboxTrigger.makeHandler({ db, enabled: true, numericApplyEnabled: false,
        clock: () => new Date(s.input.clock()).toISOString(), verifyIdToken: async () => ({ uid }), log: () => {},
        operationalShadow: observe ? { runtime: s.input.runtime, legacyEnv: {}, log: raw => logs.push(JSON.parse(raw)) } : null,
      });
      const res = { statusCode: 0, status(n) { this.statusCode = n; return this; }, json(body) { this.body = body; } };
      await handler({ method: 'POST', headers: { authorization: 'Bearer synthetic' }, body: { planId } }, res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.status, marked ? 'OUT_OF_NUMERIC_PILOT' : 'MATERIALIZED');
      assert.deepEqual(writes.map(write => write.path), marked ? [] : [paths.meso, paths.root]);
      if (!marked) {
        assert.equal(res.body.created.length, 1);
        assert.equal(writes[0].value.progressionApplications[res.body.created[0]].state, 'PENDING');
      }
      assert.deepEqual(logs.map(event => event.dynamic), observe
        ? [marked ? 'DYNAMIC_SOURCE_INCOMPATIBLE' : 'DYNAMIC_SOURCE_ABSENT'] : []);
      assert.deepEqual(s.docs, before);
    }
  }
});

test('a slow shadow read cannot make a valid legacy operation cross its expiry before materialization', async () => {
  const s = fixture(), db = readOnlyDb(s.docs), writes = [];
  delete s.docs[paths.num].operationalSource;
  let now = s.input.clock();
  db.runTransaction = async (fn, options) => {
    if (options?.readOnly) {
      now = Date.parse(s.docs[paths.global].expiresAt);
      return fn(db.tx);
    }
    return fn({ ...db.tx, set: ref => writes.push(ref.path) });
  };
  const out = await require('../api/_autonomousProgression').processProgression({
    db, clientId: uid, planId, enabled: true, clock: () => new Date(now).toISOString(),
    operationalShadow: { runtime: s.input.runtime, legacyEnv: {}, log: () => {} },
  });
  assert.equal(out.status, 'MATERIALIZED');
  assert.deepEqual(writes, [paths.meso, paths.root]);
});

for (const identifiedBy of ['release fence', 'Coach fence']) {
  test('a marked cohort with missing numeric membership blocks the legacy fallback through its ' + identifiedBy, async () => {
    const s = fixture(), db = readOnlyDb(s.docs), writes = [];
    s.docs[paths.num] = { operationalSource: { schema: 'incompatible', readerVersion: 2 } };
    if (identifiedBy === 'release fence') delete s.docs[paths.coach].autoApplyCanary.cohorts;
    else delete s.docs[paths.rel];
    db.runTransaction = fn => fn({ ...db.tx, set: ref => writes.push(ref.path) });
    const out = await require('../api/_autonomousProgression').materialize(db, uid, planId,
      () => new Date(s.input.clock()).toISOString());
    assert.equal(out.status, 'OUT_OF_NUMERIC_PILOT');
    assert.deepEqual(writes, []);
  });
}

test('a marker with no remaining membership evidence blocks legacy, while an unrelated bounded cohort does not', async () => {
  const s = fixture(), db = readOnlyDb(s.docs);
  s.docs[paths.num] = { operationalSource: null };
  delete s.docs[paths.rel];
  delete s.docs[paths.coach].autoApplyCanary.cohorts;
  assert.equal(await C.legacySourceBlocked(db, db.tx, uid, null), true);
  assert.equal((await compare(s, { legacyEnv: {} })).dynamic, 'DYNAMIC_MEMBERSHIP_UNVERIFIABLE');
  s.docs[paths.num].clientIds = ['other-athlete'];
  assert.equal(await C.legacySourceBlocked(db, db.tx, uid, null), false);
});

test('an unfinished shadow read is bounded after the effective operation', { timeout: 3000 }, async () => {
  const s = fixture(), db = readOnlyDb(s.docs), logs = [];
  db.runTransaction = () => new Promise(() => {});
  const out = await require('../api/_autonomousProgression').processProgression({
    ...s.input, db, enabled: false,
    operationalShadow: { runtime: s.input.runtime, legacyEnv: {}, log: raw => logs.push(JSON.parse(raw)) },
  });
  assert.deepEqual(out, { status: 'DISARMED', writes: 0 });
  assert.deepEqual(logs, [{ event: 'VDSEN_OPERATIONAL_SHADOW', comparison: 'TIME_BUDGET_EXCEEDED',
    legacy: 'UNEVALUATED', dynamic: 'UNEVALUATED' }]);
});
