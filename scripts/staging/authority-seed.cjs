'use strict';
// T1249/T1250: the SYNTHETIC authority of the hosted staging cycle, written with the owner's short-lived staging identity (admin-rest.cjs).
// It reproduces, for ONE synthetic athlete, the documents the protected operational channel leaves in production before a window
// (closed cohort fence, temporary window state, policy, runtime approval, STOP). It is staging-only by construction (admin-rest pins the project)
// and every document it writes is listed in `touched` so the cycle can audit and remove it.
const C = require('../../api/_numericPilotContract.js');
const { proposeInventory } = require('../pilot/window-inventory-proposal.cjs');
const { timestampOf } = require('./admin-rest.cjs');

const RC = 'releaseControl/', PILOT = RC + 'numericPilot/';
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const STOP_SCHEMA = 'vdsen-auto-cohort-renewal-control-v1';

async function planSnapshot(admin, planId) {
  const r = await admin.get('plans/' + planId);
  if (!r.exists) throw new Error('SEED_PLAN_ABSENT');
  const t = timestampOf(r.updateTime);
  return { exists: true, ref: { path: 'plans/' + planId }, data: () => r.data, updateTime: t, createTime: t };
}

// The closed cohort (as after renewal) already bound to the TEMPORARY window, STOP still engaged. Returns what later steps need.
async function seedClosedCohort({ admin, coachId, clientId, planId, cohortId = 'cohort-01', runtime, now = Date.now(), windowMinutes = 100, pids, stopEpoch = 2, generation = 11, tag, memberIds = [], windowMembers = [] }) {   // windowMembers: [{ clientId, planId }] more cohort members that ALSO hold a (cohort) window
  const touched = [];
  const put = async (path, data) => { await admin.set(path, data); touched.push(path); };
  const snap = await planSnapshot(admin, planId);
  const envelope = { startsAt: iso(now - 5 * 86400000), expiresAt: iso(now + 25 * 86400000) };
  const win = { startsAt: iso(Math.floor(now / 1000) * 1000 - 60000), expiresAt: iso(Math.floor(now / 1000) * 1000 + windowMinutes * 60000) };
  const operationId = 'syn-op-' + tag, windowOperationId = 'syn-win-' + tag;
  const windows = {}, all = [{ clientId, planId }, ...windowMembers];
  for (const m of all) {
    const msnap = m.planId === planId ? snap : await planSnapshot(admin, m.planId);
    windows[m.clientId] = { ...C.buildV2Window({ uid: m.clientId, coachId, cohortId, operationId: windowOperationId, planId: m.planId, pids, fenceGeneration: generation + 1,
      now, startsAt: win.startsAt, expiresAt: win.expiresAt, runtimeSha: runtime.sha, planSnapshot: msnap }), enabled: false };
    if (!windows[m.clientId].planId) throw new Error('SEED_WINDOW_INVALID');
  }
  const windowIds = all.map((m) => m.clientId);
  const identity = { bindingVersion: 2, cohortId, operationId: windowOperationId, fenceGeneration: generation + 1 };
  const inventory = proposeInventory({ ...identity, coachId }, windowIds);
  const fence = { ...identity, enabled: false, startsAt: win.startsAt, expiresAt: win.expiresAt };
  const rel = { ...fence, schema: 'vdsen-autonomous-release-v1', clientIds: [...windowIds, ...memberIds] };
  await put(RC + 'numericPilot_cohort_' + cohortId, { ...rel, schema: C.COHORT_SCHEMA_V2, mode: 'NUMERIC_APPLY', runtimeSha: runtime.sha,
    operationalSource: { schema: 'vdsen-operational-source-v1', readerVersion: 1 }, windows, windowInventory: { ...inventory, schema: 'vdsen-window-inventory-v1' } });
  await put(RC + 'autonomousProgression_cohort_' + cohortId, rel);
  for (let i = 1; i <= 10; i++) { const id = 'cohort-' + String(i).padStart(2, '0'); if (id === cohortId) continue; await put(RC + 'numericPilot_cohort_' + id, { enabled: false }); await put(RC + 'autonomousProgression_cohort_' + id, { enabled: false }); }
  await admin.set('coaches/' + coachId, { role: 'coach', autoApplyCanary: { enabled: false, clientIds: [...windowIds, ...memberIds], prescriptionExerciseIds: pids,
    cohorts: { [cohortId]: { ...rel, prescriptionExerciseIds: pids } } } }).then(() => touched.push('coaches/' + coachId));
  await put(PILOT + 'operations/' + windowOperationId, { ...identity, schema: 'vdsen-numeric-operations-ledger-v1', coachUid: coachId, runtimeSha: runtime.sha, status: 'RESERVED',
    renewalStatus: 'RENEWED_VERIFIED', coverageStatus: 'EXACT', exactCoverageVerified: true, coverageWindowsDigest: inventory.digest,
    scope: { enabled: false, clientIds: windowIds, prescriptionExerciseIds: pids }, windows, previousFenceGeneration: generation, startsAt: win.startsAt, expiresAt: win.expiresAt });
  await put(RC + 'numericPilotGlobalLock', { schema: 'vdsen-numeric-global-lock-v1', status: 'IDLE', version: generation + 1, activeOperationId: null, leaseExpiresAt: null, pendingQueue: [] });
  await put(RC + 'autonomousProgression', { schema: 'vdsen-autonomous-release-v1', enabled: false });
  await put(RC + 'numericOperationalRuntime', { schema: 'vdsen-operational-runtime-v1', readerVersion: 1, enabled: true, runtimeSha: runtime.sha, deploymentId: runtime.deploymentId });
  await put(PILOT + 'operationalPolicies/' + coachId, { schema: 'vdsen-operational-policy-v1', status: 'APPROVED', revoked: false, coachId, approvedBy: 'synthetic-policy-approver',
    startsAt: envelope.startsAt, expiresAt: envelope.expiresAt, cohorts: { [cohortId]: { enabled: true, clientIds: windowIds } } });
  await put(PILOT + 'windowEnvelopes/' + operationId, { schema: 'vdsen-window-envelope-v1', cohortId, coachId, startsAt: envelope.startsAt, expiresAt: envelope.expiresAt,
    sourceOperationId: operationId, createdByOperationId: windowOperationId, createdAt: iso(now) });
  await put(PILOT + 'cohortWindows/' + cohortId, { schema: 'vdsen-cohort-window-state-v1', cohortId, coachId, mode: 'TEMPORARY', envelopeId: operationId,
    windowOperationId, stopEpoch, startsAt: win.startsAt, expiresAt: win.expiresAt, updatedAt: iso(now) });
  await put(RC + 'autoCohortRenewalControl', { schema: STOP_SCHEMA, enabled: false, stopped: true, stopEpoch, updatedAt: iso(now) });
  return { operationId, windowOperationId, cohortId, win, envelope, stopEpoch, generation: generation + 1, touched };
}

const releaseStop = (admin, { cohortId, windowOperationId, win, stopEpoch, runtime, now = Date.now() }) => admin.set(RC + 'autoCohortRenewalControl', {
  schema: STOP_SCHEMA, enabled: true, stopped: false, stopEpoch, releaseReason: 'SYNTHETIC_STAGING_WINDOW', releasedAt: iso(now), releasedBy: 'synthetic-staging-owner',
  runtimeSha: runtime.sha, deploymentId: runtime.deploymentId, releaseScope: { cohortId, windowOperationId, startsAt: win.startsAt, expiresAt: win.expiresAt }, updatedAt: iso(now) });

const engageStop = async (admin, { stopEpoch, reason = 'SYNTHETIC_STAGING_STOP', now = Date.now() }) => admin.set(RC + 'autoCohortRenewalControl', {
  schema: STOP_SCHEMA, enabled: false, stopped: true, stopEpoch: stopEpoch + 1, lastStopReason: reason, updatedAt: iso(now) });

module.exports = { seedClosedCohort, releaseStop, engageStop, planSnapshot, iso, RC, PILOT };
