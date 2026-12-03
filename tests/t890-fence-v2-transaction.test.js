'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../api/_numericPilotContract.js');
const { rearmV2Transaction } = require('../scripts/pilot/renewal-fence-v2.cjs');
const { executeRenewCohortOperation } = require('../scripts/pilot/numeric-cohort-ops.cjs');

// Deterministic optimistic test double: all reads record versions, and the
// commit is atomic only if every read version still matches. This is not a
// substitute for a Firestore emulator or production permissions test.
function fakeDb(initial, beforeCommit) {
  const docs = structuredClone(initial), versions = Object.fromEntries(Object.keys(docs).map(k => [k, 100]));
  return { docs, doc: path => path, async runTransaction(fn) {
    const reads = {}, writes = [];
    const tx = { async get(path) { const v = versions[path]; reads[path] = v;
      const d = docs[path]; return { exists: d !== undefined, updateTime: d && { seconds: v, nanoseconds: 0 }, data: () => structuredClone(d) }; },
      set(path, value, opts) { writes.push([path, structuredClone(value), opts]); } };
    const result = await fn(tx);
    if (beforeCommit) await beforeCommit({ docs, versions });
    if (Object.keys(reads).some(path => versions[path] !== reads[path])) throw new Error('ABORTED');
    for (const [path, value, opts] of writes) docs[path] = opts && opts.merge ? { ...docs[path], ...value } : value;
    return result;
  } };
}
function fixture() {
  const plan = { coachId: 'coach', clientId: 'client', days: [{ exercises: [{ prescriptionExerciseId: 'pid1' }] }] };
  const w = { schema: C.COHORT_SCHEMA_V2, mode: 'NUMERIC_APPLY', uid: 'client', coachId: 'coach', cohortId: 'cohort-01',
    planId: 'plan', planVersion: 'training-sha256-v1:' + C.computeTrainingPrescriptionHash(plan), planContentHash: C.computeTrainingPrescriptionHash(plan), pids: ['pid1'],
    pidsHash: C.computePidsHash(['pid1']), pidCount: 1, bindingVersion: 2, fenceGeneration: 1,
    operationId: 'operation-1', runtimeSha: 'a'.repeat(40), startsAt: '2026-01-01T00:00:00Z', expiresAt: '2026-01-02T00:00:00Z' };
  const log = { planId: 'plan', currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} };
  const docs = { 'clients/client': { coachId: 'coach', activePlanId: 'plan' }, 'plans/plan': plan,
    'logs/client': log, 'logs/client/mesos/plan': log, 'coaches/coach': { autoApplyCanary: { enabled: false } },
    'releaseControl/autonomousProgression_cohort_cohort-01': { enabled: false, cohortId: w.cohortId },
    'releaseControl/numericPilot_cohort_cohort-01': { enabled: false, cohortId: w.cohortId },
    'releaseControl/numericPilotGlobalLock': { activeOperationId: w.operationId, version: 1, leaseExpiresAt: '2026-01-01T18:00:00Z' },
    'releaseControl/numericPilot/operations/operation-1': { schema: 'vdsen-numeric-operations-ledger-v1', status: 'REARMING',
      operationId: w.operationId, coachUid: 'coach', cohortId: w.cohortId, runtimeSha: w.runtimeSha, fenceGeneration: 1, windows: { client: w } } };
  return { docs, input: { coachId: 'coach', cohortId: w.cohortId, operationId: w.operationId,
    generation: 1, windows: [w], clock: () => Date.parse('2026-01-01T12:00:00Z') } };
}
test('V2 prototype commits only fence documents from consistent synthetic evidence', async () => {
  const f = fixture(), db = fakeDb(f.docs), beforeLogs = structuredClone(db.docs['logs/client']);
  db.docs['releaseControl/autonomousProgression_cohort_cohort-01'].auditMarker = { existing: true };
  db.docs['releaseControl/numericPilot_cohort_cohort-01'].auditMarker = { existing: true };
  const result = await rearmV2Transaction(db, f.input);
  assert.equal(result.memberCount, 1);
  assert.equal(db.docs['releaseControl/numericPilot_cohort_cohort-01'].enabled, true);
  assert.equal(db.docs['releaseControl/numericPilot/operations/operation-1'].status, 'RESERVED');
  assert.equal(db.docs['releaseControl/numericPilot/operations/operation-1'].renewalStatus, 'REARMED_UNVERIFIED');
  const currentFence = db.docs['releaseControl/numericPilot_cohort_cohort-01'];
  const checked = C.validateFencedBindingV2({ now: f.input.clock(), window: f.input.windows[0],
    fence: currentFence.windows.client, release: db.docs['releaseControl/autonomousProgression_cohort_cohort-01'],
    operation: db.docs['releaseControl/numericPilot/operations/operation-1'], client: db.docs['clients/client'],
    plan: db.docs['plans/plan'], planVersion: '100:000000000', root: db.docs['logs/client'], meso: db.docs['logs/client/mesos/plan'] });
  assert.equal(checked.ok, false);
  assert.equal(checked.reason, 'RENEWAL_NOT_VERIFIED');
  assert.deepEqual(db.docs['releaseControl/numericPilot_cohort_cohort-01'].auditMarker, { existing: true });
  assert.deepEqual(db.docs['releaseControl/autonomousProgression_cohort_cohort-01'].auditMarker, { existing: true });
  assert.deepEqual(db.docs['logs/client'], beforeLogs);
  assert.deepEqual(db.docs['plans/plan'], f.docs['plans/plan']);
});
test('V2 prototype aborts if plan, client, log or lock changes between validation and commit', async () => {
  for (const changed of ['clients/client', 'plans/plan', 'logs/client', 'logs/client/mesos/plan',
    'releaseControl/numericPilotGlobalLock', 'releaseControl/numericPilot/operations/operation-1']) {
    const f = fixture(), db = fakeDb(f.docs, async ({ versions }) => { versions[changed]++; });
    await assert.rejects(rearmV2Transaction(db, f.input), /ABORTED/, changed);
    assert.equal(db.docs['releaseControl/numericPilot_cohort_cohort-01'].enabled, false, changed);
    assert.equal(db.docs['releaseControl/autonomousProgression_cohort_cohort-01'].enabled, false, changed);
    assert.equal(db.docs['releaseControl/numericPilot/operations/operation-1'].status, 'REARMING', changed);
  }
});

test('V2 never clears prior application records or changes ledger on rejection', async () => {
  for (const invalid of [['prior-record'], null, false]) {
    const f = fixture(), opPath = 'releaseControl/numericPilot/operations/operation-1';
    f.docs[opPath].appliedRecordKeys = invalid;
    const db = fakeDb(f.docs), before = structuredClone(db.docs[opPath]);
    await assert.rejects(rearmV2Transaction(db, f.input), /V2_OPERATION_ALREADY_APPLIED/);
    assert.deepEqual(db.docs[opPath], before);
    assert.equal(db.docs['releaseControl/numericPilot_cohort_cohort-01'].enabled, false);
  }
});

test('versioned renewal cannot fall through to the legacy workflow', async () => {
  let writes = 0;
  await assert.rejects(executeRenewCohortOperation({ operationId: 'operation-1', io: {
    readDoc: async path => path.endsWith('/operation-1') ? { bindingVersion: 2, status: 'REQUESTED' } : null,
    writeDoc: async () => { writes++; },
  } }), /VERSIONED_RENEWAL_WORKFLOW_NOT_READY/);
  assert.equal(writes, 0);
});

test('V2 rearm rejects suspended clients or plans without opening fences', async () => {
  for (const path of ['clients/client', 'plans/plan']) {
    const f = fixture(); f.docs[path].suspended = true;
    const db = fakeDb(f.docs);
    await assert.rejects(rearmV2Transaction(db, f.input), /V2_INACTIVE_CLIENT_OR_PLAN/);
    assert.equal(db.docs['releaseControl/numericPilot_cohort_cohort-01'].enabled, false);
  }
});

test('V2 preserves existing windows until a reviewed transition exists', async () => {
  for (const key of ['client', 'unexpected']) {
    const f = fixture(); const path = 'releaseControl/numericPilot_cohort_cohort-01';
    f.docs[path].windows = { [key]: { enabled: false, historical: true } };
    const db = fakeDb(f.docs), before = structuredClone(db.docs);
    await assert.rejects(rearmV2Transaction(db, f.input), /V2_EXISTING_WINDOWS_REQUIRE_TRANSITION/);
    assert.deepEqual(db.docs, before);
  }
});

test('V2 rechecks expiry after reads and before its writes', async () => {
  const f = fixture(), db = fakeDb(f.docs), before = structuredClone(db.docs);
  const moments = [Date.parse('2026-01-01T12:00:00Z'), Date.parse('2026-01-01T19:00:00Z')];
  f.input.clock = () => moments.shift();
  await assert.rejects(rearmV2Transaction(db, f.input), /V2_TIME_EXPIRED/);
  assert.deepEqual(db.docs, before);
});

test('V2 does not reuse a stale timestamp when Firestore retries', async () => {
  const f = fixture(), original = structuredClone(f.docs); let attempts = 0;
  const db = { doc: path => path, async runTransaction(fn) {
    const tx = { async get(path) { const d = f.docs[path]; return { exists: d !== undefined,
      updateTime: d && { seconds: 100, nanoseconds: 0 }, data: () => structuredClone(d) }; }, set() {} };
    await fn(tx); attempts++; return fn(tx);
  } };
  const times = [Date.parse('2026-01-01T12:00:00Z'), Date.parse('2026-01-01T12:00:00Z'), Date.parse('2026-01-01T19:00:00Z')];
  f.input.clock = () => times.shift();
  await assert.rejects(rearmV2Transaction(db, f.input), /V2_LOCK_INVALID/);
  assert.equal(attempts, 1); assert.deepEqual(f.docs, original);
});
