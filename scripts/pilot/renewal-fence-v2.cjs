'use strict';

// Experimental, not connected to any workflow. The caller must independently
// attest the immutable runtime windows and the deployment provenance. This
// helper performs only the Firestore part of the proposed V2 protocol.
const assert = require('node:assert/strict');
const C = require('../../api/_numericPilotContract.js');
const eligibility = require('../../api/_clientEligibility.js');
const SAFE = /^[A-Za-z0-9_-]{1,80}$/;
const data = s => s && s.exists === true ? s.data() : null;
const versionOf = C.snapshotVersion;

// Experimental REQUESTED producer: only an already-owned lock is accepted.
// No dispatch, fence, plan, client or log writes occur here. QUEUED needs a
// separately reviewed generation/lease contract and is deliberately rejected.
async function createV2Request(db, input) {
  const { coachId, cohortId, operationId, generation, members, runtimeSha, startsAt, expiresAt } = input || {};
  const clock = typeof input.clock === 'function' ? input.clock : Date.now;
  assert.ok(SAFE.test(coachId || '') && /^cohort-\d{2}$/.test(cohortId || '') && SAFE.test(operationId || '') &&
    Number.isSafeInteger(generation) && generation > 0 && /^[a-f0-9]{40}$/.test(runtimeSha || ''), 'V2_REQUEST_SCOPE_INVALID');
  assert.ok(Array.isArray(members) && members.length >= 1 && members.length <= C.COHORT_MAX_CLIENTS, 'V2_REQUEST_MEMBERS_INVALID');
  const ids = members.map(m => m && m.uid);
  assert.ok(ids.every(id => SAFE.test(id || '')) && new Set(ids).size === ids.length, 'V2_REQUEST_MEMBERS_INVALID');
  const ref = path => db.doc(path);
  return db.runTransaction(async tx => {
    const now = clock(), opRef = ref('releaseControl/numericPilot/operations/' + operationId);
    assert.ok(Number.isFinite(now), 'V2_CLOCK_INVALID');
    const [lockSnap, stopSnap, existingSnap] = await Promise.all([
      tx.get(ref('releaseControl/numericPilotGlobalLock')), tx.get(ref('releaseControl/autoCohortRenewalControl')), tx.get(opRef),
    ]);
    const lock = data(lockSnap), stop = data(stopSnap), existing = data(existingSnap);
    assert.ok(lock && lock.activeOperationId === operationId && lock.version === generation && Date.parse(lock.leaseExpiresAt) > now,
      'V2_REQUEST_LOCK_NOT_OWNED');
    assert.ok(!stop || (stop.stopped !== true && stop.enabled !== false), 'V2_STOP_ACTIVE');
    const windows = {};
    for (const member of members) {
      const clientSnap = await tx.get(ref('clients/' + member.uid)), client = data(clientSnap);
      assert.ok(client && client.coachId === coachId && SAFE.test(client.activePlanId || '') && eligibility.isClientStatusValid(client), 'V2_REQUEST_CLIENT_INVALID');
      const planSnap = await tx.get(ref('plans/' + client.activePlanId)), plan = data(planSnap);
      const [rootSnap, mesoSnap] = await Promise.all([tx.get(ref('logs/' + member.uid)), tx.get(ref('logs/' + member.uid + '/mesos/' + client.activePlanId))]);
      assert.ok(eligibility.isPlanStatusValid(plan, client), 'V2_REQUEST_PLAN_INVALID');
      const window = C.buildV2Window({ planSnapshot: planSnap, coachId, uid: member.uid, planId: client.activePlanId,
        cohortId, pids: member.pids, fenceGeneration: generation, operationId, runtimeSha, startsAt, expiresAt, now });
      assert.ok(window, 'V2_REQUEST_WINDOW_INVALID');
      windows[member.uid] = { window, client, plan, planVersion: versionOf(planSnap), root: data(rootSnap), meso: data(mesoSnap) };
    }
    const compactWindows = Object.fromEntries(ids.map(id => [id, windows[id].window]));
    const op = { schema: 'vdsen-numeric-operations-ledger-v1', bindingVersion: 2, status: 'REQUESTED',
      operationId, coachUid: coachId, cohortId, runtimeSha, fenceGeneration: generation,
      coverageStatus: 'PARTIAL', exactCoverageVerified: false, scope: { enabled: false, clientIds: ids }, windows: compactWindows };
    const prospectiveRelease = { enabled: true, bindingVersion: 2, cohortId, operationId, fenceGeneration: generation, expiresAt, clientIds: ids };
    for (const id of ids) {
      const e = windows[id];
      const result = C.validateFencedBindingV2({ now, window: e.window, fence: { ...e.window, enabled: true },
        release: prospectiveRelease, operation: op, expectedOperationStatus: 'REQUESTED', client: e.client, plan: e.plan,
        planVersion: e.planVersion, root: e.root, meso: e.meso });
      assert.ok(result.ok, 'V2_REQUEST_BINDING_INVALID:' + (result.reason || 'UNKNOWN'));
    }
    const beforeWrite = clock();
    assert.ok(Number.isFinite(beforeWrite) && Date.parse(lock.leaseExpiresAt) > beforeWrite &&
      ids.every(id => C.windowValid(compactWindows[id], beforeWrite)), 'V2_TIME_EXPIRED');
    if (existing) {
      const same = existing.bindingVersion === 2 && existing.operationId === operationId && existing.coachUid === coachId &&
        existing.cohortId === cohortId && existing.runtimeSha === runtimeSha && existing.fenceGeneration === generation &&
        existing.scope && require('node:util').isDeepStrictEqual(existing.scope.clientIds, ids) &&
        require('node:util').isDeepStrictEqual(existing.windows, compactWindows);
      assert.ok(same, 'V2_REQUEST_IDENTITY_CONFLICT');
      return { status: 'ALREADY_EXISTS', operationId };
    }
    tx.create(opRef, op);
    return { status: 'REQUESTED', operationId, coverageStatus: 'PARTIAL' };
  });
}

async function rearmV2Transaction(db, input) {
  const { coachId, cohortId, operationId, generation, windows } = input || {};
  const clock = typeof input.clock === 'function' ? input.clock : Date.now;
  assert.ok(SAFE.test(coachId || '') && /^cohort-\d{2}$/.test(cohortId || '') && SAFE.test(operationId || ''), 'V2_SCOPE_INVALID');
  assert.ok(Number.isSafeInteger(generation) && generation > 0, 'V2_GENERATION_INVALID');
  assert.ok(Array.isArray(windows) && windows.length >= 1 && windows.length <= C.COHORT_MAX_CLIENTS, 'V2_MEMBERS_INVALID');
  const ids = windows.map(w => w && w.uid);
  assert.ok(ids.every(id => SAFE.test(id || '')) && new Set(ids).size === ids.length, 'V2_MEMBERS_INVALID');
  const ref = path => db.doc(path);
  return db.runTransaction(async tx => {
    const now = clock();
    assert.ok(Number.isFinite(now), 'V2_CLOCK_INVALID');
    const relRef = ref('releaseControl/autonomousProgression_cohort_' + cohortId);
    const numRef = ref('releaseControl/numericPilot_cohort_' + cohortId);
    const coachRef = ref('coaches/' + coachId);
    const opRef = ref('releaseControl/numericPilot/operations/' + operationId);
    const [opSnap, lockSnap, stopSnap, relSnap, numSnap, coachSnap] = await Promise.all([
      tx.get(opRef),
      tx.get(ref('releaseControl/numericPilotGlobalLock')),
      tx.get(ref('releaseControl/autoCohortRenewalControl')),
      tx.get(relRef), tx.get(numRef), tx.get(coachRef),
    ]);
    const op = data(opSnap), lock = data(lockSnap), stop = data(stopSnap), oldRel = data(relSnap), oldNum = data(numSnap), coach = data(coachSnap);
    assert.ok(op && op.bindingVersion === 2 && op.status === 'REARMING' && op.operationId === operationId && op.coachUid === coachId &&
      op.cohortId === cohortId && op.fenceGeneration === generation, 'V2_OPERATION_INVALID');
    assert.ok(op.windows && typeof op.windows === 'object' && !Array.isArray(op.windows) &&
      Object.keys(op.windows).length === ids.length && ids.every(id => Object.prototype.hasOwnProperty.call(op.windows, id)),
    'V2_OPERATION_MEMBERS_MISMATCH');
    // The producer must persist this searchable, bounded membership before
    // rearm. It is not proof of fleet completeness or reverse membership.
    assert.ok(op.scope && Array.isArray(op.scope.clientIds) && op.scope.clientIds.length === ids.length &&
      new Set(op.scope.clientIds).size === ids.length && ids.every(id => op.scope.clientIds.includes(id)),
    'V2_OPERATION_DISCOVERY_SCOPE_MISMATCH');
    assert.ok(op.appliedRecordKeys === undefined || (Array.isArray(op.appliedRecordKeys) && op.appliedRecordKeys.length === 0), 'V2_OPERATION_ALREADY_APPLIED');
    assert.ok(lock && lock.activeOperationId === operationId && lock.version === generation && Date.parse(lock.leaseExpiresAt) > now, 'V2_LOCK_INVALID');
    assert.ok(!stop || (stop.stopped !== true && stop.enabled !== false), 'V2_STOP_ACTIVE');
    assert.ok(oldRel && oldRel.enabled === false && oldRel.cohortId === cohortId &&
      oldNum && oldNum.enabled === false && oldNum.cohortId === cohortId && coach, 'V2_FENCES_NOT_CLOSED');
    if (oldNum.windows !== undefined) {
      // An archive/transition contract for older windows does not exist yet.
      // Do not replace them even when the member IDs happen to match.
      assert.ok(oldNum.windows && typeof oldNum.windows === 'object' && !Array.isArray(oldNum.windows) &&
        Object.keys(oldNum.windows).length === 0, 'V2_EXISTING_WINDOWS_REQUIRE_TRANSITION');
    }
    if (oldRel.clientIds !== undefined) {
      assert.ok(Array.isArray(oldRel.clientIds) && oldRel.clientIds.length === ids.length &&
        new Set(oldRel.clientIds).size === ids.length && ids.every(id => oldRel.clientIds.includes(id)),
      'V2_EXISTING_RELEASE_MEMBERS_MISMATCH');
    }
    const proposed = { enabled: true, bindingVersion: 2, cohortId, operationId, fenceGeneration: generation,
      expiresAt: windows[0].expiresAt, startsAt: windows[0].startsAt, clientIds: ids };
    const scope = (coach.autoApplyCanary && coach.autoApplyCanary.cohorts && coach.autoApplyCanary.cohorts[cohortId]) || null;
    assert.ok(!scope || scope.enabled === false, 'V2_COACH_FENCE_NOT_CLOSED');
    const results = [];
    for (const window of windows) {
      assert.ok(window && SAFE.test(window.planId || '') && window.coachId === coachId && window.cohortId === cohortId &&
        window.operationId === operationId && window.fenceGeneration === generation && window.expiresAt === proposed.expiresAt && window.startsAt === proposed.startsAt,
      'V2_WINDOW_SCOPE_INVALID');
      const [c, p, root, meso] = await Promise.all([
        tx.get(ref('clients/' + window.uid)), tx.get(ref('plans/' + window.planId)),
        tx.get(ref('logs/' + window.uid)), tx.get(ref('logs/' + window.uid + '/mesos/' + window.planId)),
      ]);
      assert.ok(eligibility.isClientStatusValid(data(c)) && eligibility.isPlanStatusValid(data(p), data(c)), 'V2_INACTIVE_CLIENT_OR_PLAN');
      const result = C.validateFencedBindingV2({ now, window, fence: { ...window, enabled: true }, release: proposed,
        operation: op, expectedOperationStatus: 'REARMING', client: data(c), plan: data(p), planVersion: versionOf(p), root: data(root), meso: data(meso) });
      assert.ok(result.ok, 'V2_BINDING_REJECTED:' + (result.reason || 'UNKNOWN'));
      results.push(window);
    }
    const windowsMap = Object.fromEntries(results.map(w => [w.uid, { ...w, enabled: true }]));
    const allPids = [...new Set(results.flatMap(w => w.pids || []))];
    assert.ok(results.every(w => Array.isArray(w.pids) && C.computePidsHash(w.pids) === w.pidsHash &&
      w.runtimeSha === op.runtimeSha), 'V2_PID_OR_RUNTIME_INVALID');
    const beforeWriteNow = clock();
    assert.ok(Number.isFinite(beforeWriteNow) && Date.parse(lock.leaseExpiresAt) > beforeWriteNow &&
      results.every(w => C.windowValid(w, beforeWriteNow)), 'V2_TIME_EXPIRED');
    // Preserve unrelated existing fields; historical windows are already
    // blocked above until their transition has an approved custody contract.
    tx.set(relRef, { ...oldRel, ...proposed, schema: 'vdsen-autonomous-release-v1' });
    tx.set(numRef, { ...oldNum, ...proposed, schema: C.COHORT_SCHEMA_V2, mode: 'NUMERIC_APPLY', windows: windowsMap });
    tx.set(opRef, { ...op, status: 'RESERVED', renewalStatus: 'REARMED_UNVERIFIED',
      scope: { ...(op.scope || {}), enabled: true, cohort: true, cohortId, clientIds: ids, prescriptionExerciseIds: allPids },
      appliedRecordKeys: op.appliedRecordKeys || [] });
    const auto = coach.autoApplyCanary || {};
    tx.set(coachRef, { autoApplyCanary: { ...auto, enabled: true, cohorts: { ...(auto.cohorts || {}),
      [cohortId]: { ...proposed, prescriptionExerciseIds: allPids } } } }, { merge: true });
    return { cohortId, generation, memberCount: ids.length };
  });
}
module.exports = { createV2Request, rearmV2Transaction, versionOf };
