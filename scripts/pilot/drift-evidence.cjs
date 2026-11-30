'use strict';

// Compare retained authorization with the current plan; this does not infer
// why a plan changed or confer permission to renew it.
function compareAuthorization(previous, current) {
  if (!previous || !current || !Array.isArray(previous.pids) || !Array.isArray(current.pids)) {
    return { classification: 'UNKNOWN', reason: 'AUTHORIZATION_OR_PID_EVIDENCE_MISSING',
      previousPlanId: previous?.planId || null, currentPlanId: current?.planId || null,
      previousPidsHash: previous?.pidsHash || null, currentPidsHash: current?.pidsHash || null };
  }
  const { computePidsHash } = require('../../api/_numericPilotContract.js');
  const previousHash = computePidsHash(previous.pids), currentHash = computePidsHash(current.pids);
  if (!previousHash || !currentHash || !/^[a-f0-9]{64}$/.test(previous.pidsHash || '') ||
      !/^[a-f0-9]{64}$/.test(current.pidsHash || '') || previousHash !== previous.pidsHash || currentHash !== current.pidsHash) {
    return { classification: 'UNKNOWN', reason: 'PID_HASH_INCONSISTENT', previousPlanId: previous.planId || null,
      currentPlanId: current.planId || null, previousPidsHash: previous.pidsHash || null, currentPidsHash: current.pidsHash || null };
  }
  const before = new Set(previous.pids);
  const after = new Set(current.pids);
  return {
    classification: 'UNKNOWN',
    reason: 'CHANGE_CAUSE_NOT_ATTESTED',
    previousPlanId: previous.planId || null,
    currentPlanId: current.planId || null,
    previousPidsHash: previous.pidsHash || null,
    currentPidsHash: current.pidsHash || null,
    addedPids: [...after].filter(pid => !before.has(pid)).sort(),
    removedPids: [...before].filter(pid => !after.has(pid)).sort(),
  };
}

module.exports = { compareAuthorization };
