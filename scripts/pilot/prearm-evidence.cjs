'use strict';

// Offline comparison only. Input provenance and transactional acquisition are
// deliberately outside this helper; its output never authorizes an operation.
const { computePidsHash } = require('../../api/_numericPilotContract.js');
const safeId = v => typeof v === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v);
const validIds = ids => Array.isArray(ids) && ids.every(safeId) && new Set(ids).size === ids.length;
const same = (a, b) => a.length === b.length && a.every(x => b.includes(x));

function comparePrearmEvidence(input) {
  const failures = new Set();
  const fail = code => failures.add(code);
  if (!input || !safeId(input.coachId) || !validIds(input.eligible) || input.eligible.length === 0 || !Array.isArray(input.cohorts) || input.cohorts.length === 0 ||
      !input.sources || input.sources.universeComplete !== true || input.sources.cohortsComplete !== true ||
      input.sources.windowsComplete !== true || input.sources.plansComplete !== true ||
      input.sources.consistency !== 'READ_ONLY_TRANSACTION' || !safeId(input.sources.snapshotId)) {
    return { status: 'PARTIAL', coverageStatus: 'PARTIAL', exactCoverageVerified: false, evidenceStatus: 'INCOMPLETE', membershipStatus: 'UNKNOWN', authorizationStatus: 'UNKNOWN', reasons: ['INCOMPLETE_INPUT'], eligibleCount: 0, assignedCount: 0, currentPidCount: 0, armAuthorized: false };
  }
  const eligible = new Set(input.eligible), assigned = new Set(), cohortIds = new Set(), allPids = new Set();
  let currentPidCount = 0;
  for (const co of input.cohorts) {
    if (!co || !safeId(co.id) || cohortIds.has(co.id) || !validIds(co.members) || !Array.isArray(co.windows) || !Array.isArray(co.plans)) {
      fail('INVALID_COHORT'); continue;
    }
    cohortIds.add(co.id);
    for (const uid of co.members) {
      if (assigned.has(uid)) fail('DUPLICATE_ASSIGNMENT');
      assigned.add(uid);
      if (!eligible.has(uid)) fail('INELIGIBLE_ASSIGNED');
    }
    const windowIds = co.windows.map(w => w && w.uid), planIds = co.plans.map(p => p && p.uid);
    if (!validIds(windowIds) || !validIds(planIds) || !same(co.members, windowIds) || !same(co.members, planIds)) {
      fail('INCOMPLETE_OR_ORPHAN_RECORD'); continue;
    }
    for (const uid of co.members) {
      const w = co.windows.find(x => x.uid === uid), p = co.plans.find(x => x.uid === uid);
      if (w.coachId !== input.coachId || p.coachId !== input.coachId || w.cohortId !== co.id ||
          !safeId(w.planId) || !safeId(p.planId) || p.clientId !== uid) { fail('IDENTITY_MISMATCH'); continue; }
      const wh = computePidsHash(w.pids), ph = computePidsHash(p.pids);
      if (!wh || !ph || wh !== w.pidsHash || ph !== p.pidsHash || w.pidCount !== w.pids.length) {
        fail('INVALID_PID_EVIDENCE'); continue;
      }
      currentPidCount += p.pids.length;
      for (const pid of p.pids) { if (allPids.has(pid)) fail('DUPLICATE_PID'); allPids.add(pid); }
      if (w.planId !== p.planId || wh !== ph || !same(w.pids, p.pids)) fail('AUTHORIZATION_DRIFT');
    }
  }
  for (const uid of eligible) if (!assigned.has(uid)) fail('ELIGIBLE_UNASSIGNED');
  const incomplete = ['INVALID_COHORT', 'INCOMPLETE_OR_ORPHAN_RECORD', 'IDENTITY_MISMATCH', 'INVALID_PID_EVIDENCE'];
  const membershipErrors = ['DUPLICATE_ASSIGNMENT', 'INELIGIBLE_ASSIGNED', 'ELIGIBLE_UNASSIGNED', 'DUPLICATE_PID'];
  const evidenceStatus = incomplete.some(x => failures.has(x)) ? 'INCOMPLETE' : 'PROVIDED_SETS_VALID';
  const membershipStatus = evidenceStatus === 'INCOMPLETE' ? 'UNKNOWN' : membershipErrors.some(x => failures.has(x)) ? 'MISMATCH' : 'INPUTS_MATCH';
  const authorizationStatus = evidenceStatus === 'INCOMPLETE' ? 'UNKNOWN' : failures.has('AUTHORIZATION_DRIFT') ? 'DRIFT' : 'INPUTS_MATCH';
  return { status: failures.size ? 'PARTIAL' : 'INPUTS_MATCH', coverageStatus: 'PARTIAL', exactCoverageVerified: false, evidenceStatus, membershipStatus, authorizationStatus, reasons: [...failures].sort(),
    eligibleCount: eligible.size, assignedCount: assigned.size, currentPidCount, armAuthorized: false };
}

// A recorded event is evidence of a transition, not of its authorization.
function classifyTransition(evidence) {
  if (!evidence || !safeId(evidence.coachId) || !safeId(evidence.clientId) ||
      !safeId(evidence.previousPlanId) || !safeId(evidence.currentPlanId)) {
    return { classification: 'UNKNOWN', reason: 'INCOMPLETE_SCOPE' };
  }
  const e = evidence.activation;
  const linked = !!(e && e.coachId === evidence.coachId && e.clientId === evidence.clientId &&
    e.previousPlanId === evidence.previousPlanId && e.newPlanId === evidence.currentPlanId &&
    typeof e.at === 'string' && Number.isFinite(Date.parse(e.at)));
  return { classification: 'UNKNOWN', reason: linked ? 'TRANSITION_RECORDED_AUTHORIZATION_UNPROVEN' : 'TRANSITION_UNPROVEN' };
}

module.exports = { comparePrearmEvidence, classifyTransition };
