'use strict';
// Synthetic carry-over incident: the active plan's logbook still holds the predecessor's records and session marks.
const clientId = 'ath-carryover-0001', coachId = 'coach-carryover-0001', planId = 'plan-new', archivePlanId = 'plan-old';
const exercise = (pid) => ({ prescriptionExerciseId: pid, exerciseName: 'X', sets: [{ setIndex: 0 }] });
const rec = (pid, ts) => ({ done: true, carga: '100', reps: '10', prescriptionExerciseId: pid, ts, sts: new Date(ts) });

function docs() {
  const oldEntries = {
    log_1_0_0_s0: rec('pid-old', 1000), log_1_0_0_s1: rec('pid-old', 1001), done_1_0: true,
    postsession_1_0: { eimd: 2, ts: 1002 }, progrec_1_0: { recommendations: [{ prescriptionExerciseId: 'pid-old' }] },
    done_2_0: true, // trained again under the new plan: same value, but that session has its own record
  };
  const active = { ...oldEntries, log_2_0_0_s0: rec('pid-new', 2000), log_1_1_0_s0: rec('pid-new', 2001), done_1_1: true };
  const book = (id, entries) => ({ planId: id, currentWeek: 2, entries, exerciseHistory: { x: 1 }, exerciseUnits: {}, updatedAt: 5 });
  const closed = { enabled: false };
  const out = {
    ['clients/' + clientId]: { coachId, activePlanId: planId },
    ['coaches/' + coachId]: { autoApplyCanary: { enabled: false, cohorts: { 'cohort-01': closed, 'cohort-02': closed, 'cohort-03': closed } } },
    ['plans/' + planId]: { clientId, days: [{ exercises: [exercise('pid-new')] }] },
    ['logs/' + clientId]: book(planId, active),
    ['logs/' + clientId + '/mesos/' + planId]: book(planId, active),
    ['logs/' + clientId + '/mesos/' + archivePlanId]: book(archivePlanId, oldEntries),
    'releaseControl/autoCohortRenewalControl': { stopped: true, enabled: false, stopEpoch: 2 },
    'releaseControl/autonomousProgression': { enabled: false },
    'releaseControl/numericPilotGlobalLock': { status: 'IDLE', activeOperationId: null, pendingQueue: [], leaseExpiresAt: null },
  };
  for (const id of ['cohort-01', 'cohort-02', 'cohort-03']) {
    out['releaseControl/numericPilot_cohort_' + id] = { ...closed };
    out['releaseControl/autonomousProgression_cohort_' + id] = { ...closed };
  }
  return out;
}
const CARRIED = ['done_1_0', 'log_1_0_0_s0', 'log_1_0_0_s1', 'postsession_1_0', 'progrec_1_0'];
const request = (extra) => ({ schema: 'vdsen-plan-carryover-request-v1', mode: 'dry-run', clientId, coachId, planId, archivePlanId, recoveryId: 'carryover-0001', ...extra });
const probe = async () => ({ numericGuard: 'DISARMED', releaseContractNumericApply: false });
module.exports = { docs, request, probe, clientId, coachId, planId, archivePlanId, CARRIED };
