'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../api/_numericPilotContract.js');
const { computeWindowInventoryDigest } = require('../scripts/pilot/renewal-fence-v2.cjs');
const { inspectClosedV2Fleet, diagnoseClosedV2Recovery } = require('../scripts/pilot/numeric-cohort-ops.cjs');

const coachId = 'coach-diag';
const cohortId = 'cohort-03';
const opId = 't892-op';
const expiresAt = '2027-01-04T00:00:00Z';
const scope = { coachId, cohortId, operationId: opId, fenceGeneration: 3 };
const mkWin = (uid, planId, pids, seed) => {
  const h = C.computePlanContentHash({ seed });
  return { schema: C.COHORT_SCHEMA_V2, mode: 'NUMERIC_APPLY', bindingVersion: 2, enabled: false, coachId, cohortId,
    operationId: opId, fenceGeneration: 3, uid, planId, planContentHash: h, planVersion: 'training-sha256-v1:' + h,
    pids, pidsHash: C.computePidsHash(pids), pidCount: pids.length, runtimeSha: '1'.repeat(40),
    startsAt: '2026-12-05T00:00:00Z', expiresAt };
};
const live = (uid, planId, pids, seed) => ({ uid, coachId, planId, pids, pidsHash: C.computePidsHash(pids), pidCount: pids.length,
  planContentHash: C.computePlanContentHash({ seed }) });
function fixture() {
  const uids = ['u-a', 'u-b', 'u-c'];
  const windows = { 'u-a': mkWin('u-a', 'p-a', ['a1', 'a2'], 'a'), 'u-b': mkWin('u-b', 'p-b', ['b1'], 'b'), 'u-c': mkWin('u-c', 'p-c', ['c1'], 'c') };
  const allPids = ['a1', 'a2', 'b1', 'c1'];
  const cohorts = [{ cohortId, fences: {
    releaseFence: { ...scope, bindingVersion: 2, enabled: false, clientIds: uids, expiresAt },
    numericFence: { ...scope, bindingVersion: 2, enabled: false, expiresAt, windows,
      windowInventory: { ...scope, bindingVersion: 2, schema: 'vdsen-window-inventory-v1', windowIds: uids, digest: computeWindowInventoryDigest(scope, uids) } },
    coachCanaryCohort: { ...scope, bindingVersion: 2, enabled: false, clientIds: uids, expiresAt, prescriptionExerciseIds: allPids },
    coachCanaryEnabled: false } }];
  const eligible = [live('u-a', 'p-a', ['a1', 'a2'], 'a'), live('u-b', 'p-b', ['b1'], 'b'), live('u-c', 'p-c', ['c1'], 'c')];
  return { cohorts, eligible };
}
const raises = (e, c) => { try { inspectClosedV2Fleet(e, c, coachId); return null; } catch (err) { return err.message; } };

test('T892 diagnostic is silent exactly when inspectClosedV2Fleet accepts, including legitimate live plan drift', () => {
  const { cohorts, eligible } = fixture();
  assert.equal(raises(eligible, cohorts), null);
  assert.equal(diagnoseClosedV2Recovery(eligible, cohorts, coachId).wouldRaise, null);
  const drifted = [live('u-a', 'p-new', ['n1'], 'n'), ...eligible.slice(1)];
  assert.equal(raises(drifted, cohorts), null);
  const d = diagnoseClosedV2Recovery(drifted, cohorts, coachId);
  assert.equal(d.wouldRaise, null);
  assert.deepEqual(d.cohorts[0].pendingPlanChanges, [{ uid: 'u-a', reason: 'PLAN_REPLACED' }]);
});

test('T892 diagnostic names the exact finding for every rejection of inspectClosedV2Fleet', () => {
  const cases = [
    ['historical client no longer eligible', (e, c) => ({ e: e.slice(0, 2), c }),
      d => { assert.ok(d.cohorts[0].blockingMismatches.includes('ELIGIBLE_CLIENT_MISSING_u-c')); },
      /RECOVERY_V2_AUTHORIZATION_DRIFT/],
    ['live plan without PIDs', (e, c) => ({ e: [e[0], e[1], { ...e[2], pids: [], pidsHash: C.computePidsHash([]), pidCount: 0 }], c }),
      d => { assert.deepEqual(d.cohorts[0].clientFindings, [{ uid: 'u-c', codes: ['LIVE_PIDS_INVALID'] }]); },
      /RECOVERY_V2_AUTHORIZATION_DRIFT/],
    ['live plan with invalid id', (e, c) => ({ e: [e[0], e[1], { ...e[2], planId: 'bad id!' }], c }),
      d => { assert.deepEqual(d.cohorts[0].clientFindings, [{ uid: 'u-c', codes: ['LIVE_PLAN_ID_INVALID'] }]); },
      /RECOVERY_V2_AUTHORIZATION_DRIFT/],
    ['historical client now owned by another coach', (e, c) => ({ e: [e[0], e[1], { ...e[2], coachId: 'other' }], c }),
      d => { assert.deepEqual(d.cohorts[0].clientFindings, [{ uid: 'u-c', codes: ['LIVE_CLIENT_COACH_MISMATCH'] }]); },
      /RECOVERY_V2_AUTHORIZATION_DRIFT/],
    ['new eligible client outside every window', (e, c) => ({ e: [...e, live('u-new', 'p-n', ['x1'], 'x')], c }),
      d => { assert.deepEqual(d.uncoveredEligibleClients, ['u-new']); assert.equal(d.wouldRaise, 'RECOVERY_V2_COVERAGE_INCOMPLETE'); },
      /RECOVERY_V2_COVERAGE_INCOMPLETE/],
    ['corrupted inventory digest', (e, c) => { c[0].fences.numericFence.windowInventory.digest = '0'.repeat(64); return { e, c }; },
      d => { assert.ok(d.cohorts[0].blockingMismatches.includes('WINDOW_INVENTORY_MISMATCH')); },
      /RECOVERY_V2_AUTHORIZATION_DRIFT/],
    ['revoked window', (e, c) => { c[0].fences.numericFence.windows['u-b'].revoked = true; return { e, c }; },
      d => { assert.ok(d.cohorts[0].blockingMismatches.includes('WINDOW_REVOKED_u-b')); },
      /RECOVERY_V2_AUTHORIZATION_DRIFT/],
    ['tampered coach PIDs', (e, c) => { c[0].fences.coachCanaryCohort.prescriptionExerciseIds.push('zz'); return { e, c }; },
      d => { assert.ok(d.cohorts[0].blockingMismatches.includes('COACH_PIDS_MISMATCH')); },
      /RECOVERY_V2_AUTHORIZATION_DRIFT/],
    ['open fence', (e, c) => { c[0].fences.numericFence.enabled = true; return { e, c }; },
      d => { assert.equal(d.cohorts[0].fencesClosed, false); },
      /RECOVERY_V2_FENCES_NOT_CLOSED/],
  ];
  for (const [label, mutate, check, expected] of cases) {
    const base = fixture();
    const { e, c } = mutate(base.eligible, structuredClone(base.cohorts));
    assert.match(raises(e, c) || '', expected, label);
    const d = diagnoseClosedV2Recovery(e, c, coachId);
    assert.equal(d.readOnly, true, label);
    assert.ok(d.wouldRaise, label);
    check(d);
  }
});

test('T892 diagnostic never mutates its inputs', () => {
  const { cohorts, eligible } = fixture();
  const before = JSON.stringify([cohorts, eligible]);
  diagnoseClosedV2Recovery(eligible.slice(0, 2), cohorts, coachId);
  assert.equal(JSON.stringify([cohorts, eligible]), before);
});
