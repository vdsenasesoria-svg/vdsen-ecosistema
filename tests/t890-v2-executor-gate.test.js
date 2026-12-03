'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../api/_numericPilotContract.js');
const executor = require('../api/_autonomousProgression.js');

test('real materializer rejects REARMED_UNVERIFIED even when numeric flags are on', async () => {
  const now = Math.floor(Date.now() / 1000) * 1000;
  const iso = n => new Date(n).toISOString().replace('.000Z', 'Z');
  const p = { coachId: 'coach', clientId: 'client', status: 'active', days: [{ exercises: [{ prescriptionExerciseId: 'pid1' }] }] };
  const hash = C.computeTrainingPrescriptionHash(p);
  const w = { schema: C.COHORT_SCHEMA_V2, mode: 'NUMERIC_APPLY', bindingVersion: 2, uid: 'client', coachId: 'coach',
    planId: 'plan', cohortId: 'cohort-01', planVersion: 'training-sha256-v1:' + hash, planContentHash: hash,
    pids: ['pid1'], pidsHash: C.computePidsHash(['pid1']), pidCount: 1, fenceGeneration: 1,
    operationId: 'operation-1', runtimeSha: 'a'.repeat(40), startsAt: iso(now - 60000), expiresAt: iso(now + 3600000) };
  const log = { planId: 'plan', currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} };
  const release = { schema: 'vdsen-autonomous-release-v1', enabled: true, bindingVersion: 2, cohortId: w.cohortId,
    operationId: w.operationId, fenceGeneration: 1, clientIds: ['client'], expiresAt: w.expiresAt };
  const scope = { enabled: true, cohorts: { 'cohort-01': { enabled: true, clientIds: ['client'], prescriptionExerciseIds: ['pid1'] } } };
  const ledger = { schema: 'vdsen-numeric-operations-ledger-v1', status: 'RESERVED', renewalStatus: 'REARMED_UNVERIFIED',
    operationId: w.operationId, runtimeSha: w.runtimeSha, coachUid: 'coach', fenceGeneration: 1, windows: { client: w },
    scope: { enabled: true, clientIds: ['client'], prescriptionExerciseIds: ['pid1'] } };
  const store = { 'clients/client': { coachId: 'coach', activePlanId: 'plan' }, 'plans/plan': p,
    'logs/client': log, 'logs/client/mesos/plan': log, 'coaches/coach': { autoApplyCanary: scope },
    'releaseControl/autonomousProgression_cohort_cohort-01': release,
    'releaseControl/numericPilot_cohort_cohort-01': { enabled: true, bindingVersion: 2, fenceGeneration: 1, windows: { client: { ...w, enabled: true } } },
    'releaseControl/numericPilot/operations/operation-1': ledger };
  let writes = 0; const reads = [];
  const ref = path => ({ path, collection: name => col(path + '/' + name),
    get: async () => ({ exists: !!store[path], data: () => store[path] }) });
  const col = path => ({ doc: id => ref(path + '/' + id) });
  const db = { collection: col, async runTransaction(fn) { return fn({ async get(r) { reads.push(r.path);
    return { exists: !!store[r.path], data: () => store[r.path], updateTime: { seconds: 100, nanoseconds: 1 } }; },
    set() { writes++; } }); } };
  const env = { AUTONOMOUS_PROGRESSION_ENABLED: 'true', AUTONOMOUS_PROGRESSION_NUMERIC_APPLY_ENABLED: 'true',
    VDSEN_NUMERIC_PILOT_ENABLED: 'true', VDSEN_NUMERIC_PILOT_RUNTIME_SHA: w.runtimeSha,
    VDSEN_NUMERIC_COHORT_1: JSON.stringify([w]) };
  const keys = [...Object.keys(env), 'CRON_SECRET']; const old = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  try {
    Object.assign(process.env, env); delete process.env.CRON_SECRET;
    const result = await executor.materialize(db, 'client', 'plan', () => iso(now));
    assert.equal(result.status, 'OUT_OF_NUMERIC_PILOT');
    assert.ok(reads.includes('releaseControl/numericPilot/operations/operation-1'));
    assert.equal(writes, 0);
    assert.equal(C.ledgerValid(ledger, w, 'record1', 'pid1'), false);
    assert.equal(C.transactionAllowed(w, w, { ...w, enabled: true }, release, scope, 'client',
      { state: 'PENDING', prescriptionExerciseId: 'pid1' }, p), false);
    store['logs/client/mesos/plan'] = { ...log, progressionApplications: { record1: { state: 'PENDING', prescriptionExerciseId: 'pid1' } } };
    const applied = await executor.applyPending(db, 'client', 'plan', () => iso(now));
    assert.equal(applied.length, 1);
    assert.equal(applied[0].written, false);
    assert.equal(applied[0].reason, 'NUMERIC_LEDGER_INVALID');
    assert.equal(writes, 0);
  } finally { for (const key of keys) old[key] === undefined ? delete process.env[key] : process.env[key] = old[key]; }
});
