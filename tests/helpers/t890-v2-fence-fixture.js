'use strict';
const C = require('../../api/_numericPilotContract.js');
// Optimistic test double only; no claim about emulator transaction behavior.
function fakeDb(initial, beforeCommit) {
  const docs = structuredClone(initial), versions = Object.fromEntries(Object.keys(docs).map(k => [k, 100]));
  return { docs, doc: path => path, async runTransaction(fn) {
    const reads = {}, writes = [];
    const tx = { async get(path) { const v = versions[path]; reads[path] = v;
      const d = docs[path]; return { exists: d !== undefined, ref: { path }, updateTime: d && { seconds: v, nanoseconds: 0 }, data: () => structuredClone(d) }; },
      set(path, value, opts) { writes.push([path, structuredClone(value), opts]); },
      create(path, value) { writes.push([path, structuredClone(value), { create: true }]); } };
    const result = await fn(tx);
    if (beforeCommit) await beforeCommit({ docs, versions });
    if (Object.keys(reads).some(path => versions[path] !== reads[path])) throw new Error('ABORTED');
    for (const [path, , opts] of writes) if (opts && opts.create && docs[path] !== undefined) throw new Error('ALREADY_EXISTS');
    for (const [path, value, opts] of writes) { docs[path] = opts && opts.merge ? { ...docs[path], ...value } : value; versions[path] = (versions[path] || 100) + 1; }
    return result;
  } };
}
function claimedV2Fixture(window, candidateDeploymentId = 'dpl_prod123') {
  const { operationId, cohortId, coachId: coachUid, fenceGeneration: generation, runtimeSha } = window;
  const dispatchClaim = { attemptId: '00000000-0000-4000-8000-000000000001', runId: '123', actor: 'synthetic-coach' };
  const path = 'releaseControl/numericPilot/operations/' + operationId + '/dispatchAttempts/' + dispatchClaim.attemptId;
  const attempt = { schema: 'vdsen-renewal-dispatch-v1', id: dispatchClaim.attemptId,
    operationId, cohortId, coachUid, runtimeSha, generation, version: 2, state: 'CLAIMED',
    mode: 'PROTECTED_V1_TO_V2', runId: dispatchClaim.runId, actor: dispatchClaim.actor };
  const dispatch = { dispatchAttemptId: dispatchClaim.attemptId, dispatchPending: false };
  const lock = { ...dispatch, bindingVersion: 2, activeOperationId: operationId, version: generation,
    coachUid, cohortId, status: 'PROMOTING', leaseExpiresAt: '2026-01-01T18:00:00Z' };
  const op = { ...dispatch, dispatchSource: attempt.mode, workflowRunId: attempt.runId,
    promotion: { schema: 'vdsen-renewal-promotion-v2', state: 'PROMOTED', forward: null, rollback: null, operationId, cohortId, coachUid, generation,
      attemptId: dispatchClaim.attemptId, candidateDeploymentId } };
  return { dispatchClaim, path, attempt, lock, op };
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
    'releaseControl/numericPilot/operations/operation-1': { schema: 'vdsen-numeric-operations-ledger-v1', status: 'REARMING', bindingVersion: 2,
      operationId: w.operationId, coachUid: 'coach', cohortId: w.cohortId, runtimeSha: w.runtimeSha, fenceGeneration: 1,
      scope: { clientIds: ['client'] }, windows: { client: w } } };
  const claim = claimedV2Fixture(w);
  Object.assign(docs['releaseControl/numericPilot/operations/operation-1'], claim.op);
  docs['releaseControl/numericPilotGlobalLock'] = claim.lock;
  docs[claim.path] = claim.attempt;
  return { docs, input: { coachId: 'coach', cohortId: w.cohortId, operationId: w.operationId,
    generation: 1, windows: [w], dispatchClaim: claim.dispatchClaim, clock: () => Date.parse('2026-01-01T12:00:00Z') } };
}
module.exports = { fixture, fakeDb, claimedV2Fixture };
