'use strict';

const C = require('../../api/_numericPilotContract.js');
const { computeServedCohortDigestV2 } = require('../../api/_planActivationSync.js');
const { proposeInventory } = require('../../scripts/pilot/window-inventory-proposal.cjs');

const uid = 'shadow-athlete', coachId = 'shadow-coach', planId = 'shadow-plan', pid = 'shadow-pid';
const cohortId = 'cohort-09', operationId = 'shadow-operation';
const runtime = { sha: 'b'.repeat(40), deploymentId: 'dpl_ApprovedShadow' };
const paths = {
  client: 'clients/' + uid, plan: 'plans/' + planId, coach: 'coaches/' + coachId,
  root: 'logs/' + uid, meso: 'logs/' + uid + '/mesos/' + planId,
  num: 'releaseControl/numericPilot_cohort_' + cohortId,
  rel: 'releaseControl/autonomousProgression_cohort_' + cohortId,
  op: 'releaseControl/numericPilot/operations/' + operationId,
  other: 'releaseControl/numericPilot_cohort_cohort-10',
  reserve: 'releaseControl/numericPilot/operations/shadow-previous',
  authorizations: 'releaseControl/numericPilot/pilotAuthorizations/shadow-previous',
  oldMeso: 'logs/' + uid + '/mesos/shadow-old-plan',
  runtime: 'releaseControl/numericOperationalRuntime', stop: 'releaseControl/autoCohortRenewalControl',
  global: 'releaseControl/autonomousProgression',
  start0: 'logs/' + uid + '/starts/' + planId + '_1_0_0',
  start2: 'logs/' + uid + '/starts/' + planId + '_1_2_0',
};
const version = '123:000000001';
const plan = { clientId: uid, coachId, status: 'active', updatedAt: '2026-01-01T00:00:00Z', weeks: 4,
  days: [0, 2].map(dayIndex => ({ dayIndex, exercises: [{ prescriptionExerciseId: pid, exerciseId: 'shadow-ex',
    sets: [0, 1, 2].map(setIndex => ({ setIndex, repsTarget: 10, rirTarget: 2, restSeconds: 90 })) }] })) };

function fixture(now = Date.now(), planRevision = version) {
  const clock = () => now, iso = n => new Date(n).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const window = C.buildV2Window({ uid, coachId, cohortId, operationId, planId, pids: [pid], fenceGeneration: 7,
    now, startsAt: iso(now - 3600000), expiresAt: iso(now + 3600000), runtimeSha: 'a'.repeat(40),
    planSnapshot: { exists: true, data: () => plan, ref: { path: paths.plan }, updateTime: { seconds: 123, nanoseconds: 1 } } });
  const generation = { bindingVersion: 2, fenceGeneration: 7, cohortId, operationId };
  const inventory = proposeInventory({ ...generation, coachId }, [uid]);
  const windowsDigest = computeServedCohortDigestV2([window]);
  const entries = {};
  const start = day => now - (4 - day) * 86400000;
  for (const day of [0, 2]) {
    for (const set of [0, 1, 2]) {
      const sts = start(day) + set * 1000;
      entries['log_1_' + day + '_0_s' + set] = { done: true, carga: '100', reps: '10', unit: 'KG',
        rir: 2, rir_real: 3, prescriptionExerciseId: pid, ts: sts, sts };
    }
    entries['done_1_' + day] = { ts: start(day) + 5000 };
  }
  entries.progrec_1_2 = { calculatedAt: iso(now - 60000), recommendations: [
    { prescriptionExerciseId: pid, exerciseId: 'shadow-ex', action: 'increase_reps', newReps: 11 },
  ] };
  const log = { planId, currentWeek: 1, entries, exerciseHistory: {}, exerciseUnits: {} };
  const rel = { ...generation, schema: 'vdsen-autonomous-release-v1', enabled: true, clientIds: [uid],
    startsAt: window.startsAt, expiresAt: window.expiresAt };
  const docs = {
    [paths.client]: { activePlanId: planId, coachId },
    [paths.plan]: plan,
    [paths.coach]: { autoApplyCanary: { enabled: true, clientIds: [uid], prescriptionExerciseIds: [pid],
      cohorts: { [cohortId]: { ...rel, prescriptionExerciseIds: [pid] } } } },
    [paths.root]: log,
    ...Object.fromEntries([0, 2].map(day => [paths['start' + day], { planId, week: 1, dayIndex: day,
      exerciseIndex: 0, setKey: 'log_1_' + day + '_0_s0', at: iso(start(day)) }])),
    [paths.meso]: { ...log, progressionApplications: {
      pending: { state: 'PENDING', prescriptionExerciseId: pid, source: { week: 1, dayIndex: 0 } },
      applied: { state: 'APPLIED', prescriptionExerciseId: pid, planId },
    }, consumptionReceipts: { applied: { planId } }, nextExposureOverlays: { applied: { planId } } },
    [paths.oldMeso]: { ...log, planId: 'shadow-old-plan', entries: { historical: { done: true } } },
    [paths.rel]: rel,
    [paths.global]: { schema: rel.schema, enabled: true, expiresAt: rel.expiresAt, clientIds: [uid] },
    [paths.num]: { ...rel, schema: C.COHORT_SCHEMA_V2, mode: 'NUMERIC_APPLY', runtimeSha: window.runtimeSha,
      operationalSource: { schema: 'vdsen-operational-source-v1', readerVersion: 1 },
      windows: { [uid]: { ...window, enabled: true } },
      windowInventory: { ...inventory, schema: 'vdsen-window-inventory-v1' } },
    [paths.op]: { ...generation, schema: 'vdsen-numeric-operations-ledger-v1', coachUid: coachId,
      runtimeSha: window.runtimeSha, status: 'RESERVED', renewalStatus: 'RENEWED_VERIFIED',
      coverageStatus: 'EXACT', exactCoverageVerified: true,
      coverageWindowsDigest: inventory.digest, coverageVerifiedFromVersion: version, coverageCustodyDigest: 'd'.repeat(64),
      scope: { enabled: true, clientIds: [uid], prescriptionExerciseIds: [pid] },
      windows: { [uid]: window },
      runtimeAttestation: { ...generation, schema: 'vdsen-v2-runtime-attestation-v1', runtimeSha: window.runtimeSha,
        deploymentId: 'dpl_Historical', productionAliasDeploymentId: 'dpl_Historical', promoted: true,
        verifiedPublicPaths: 1, v2ContractConsistent: true, v2WindowsDigest: windowsDigest },
      operationalEvidence: { ...generation, schema: 'vdsen-operational-evidence-v1', coachId,
        planRevisions: { [uid]: planRevision }, inventoryDigest: inventory.digest, windowsDigest },
    },
    [paths.reserve]: { status: 'RESERVED', history: [{ stage: 'legacy' }] },
    [paths.authorizations]: { consumed: true, uid, coachId },
    [paths.runtime]: { schema: 'vdsen-operational-runtime-v1', readerVersion: 1, enabled: true,
      runtimeSha: runtime.sha, deploymentId: runtime.deploymentId },
    [paths.stop]: { enabled: true, stopped: false },
  };
  const legacyEnv = { AUTONOMOUS_PROGRESSION_ENABLED: 'true', AUTONOMOUS_PROGRESSION_NUMERIC_APPLY_ENABLED: 'true',
    VDSEN_NUMERIC_PILOT_ENABLED: 'true', VDSEN_NUMERIC_PILOT_RUNTIME_SHA: window.runtimeSha,
    VDSEN_NUMERIC_COHORT_1: JSON.stringify([window]) };
  return { docs: structuredClone(docs), input: { clientId: uid, coachId, planId, clock, runtime, legacyEnv }, window };
}

function readOnlyDb(docs) {
  const ref = path => ({ path, collection: name => ref(path + '/' + name), doc: id => ref(path + '/' + id),
    orderBy: () => ({ limit: count => ({ collectionPath: path, count }) }) });
  const tx = { async get(r) {
    if (r.collectionPath) {
      const rows = Object.entries(docs).filter(([path]) => path.startsWith(r.collectionPath + '/'));
      return { docs: rows.slice(0, r.count).map(([path, data]) => ({ id: path.split('/').pop(), data: () => data })) };
    }
    return { exists: Object.hasOwn(docs, r.path), data: () => docs[r.path], updateTime: { seconds: 123, nanoseconds: 1 } };
  } };
  return { tx, collection: name => ref(name), runTransaction: async fn => fn(tx) };
}

module.exports = { fixture, readOnlyDb, runtime, paths, uid, pid, cohortId, planId, plan };
