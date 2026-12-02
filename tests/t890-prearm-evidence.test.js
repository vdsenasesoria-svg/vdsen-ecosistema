'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { computePidsHash } = require('../api/_numericPilotContract.js');
const { comparePrearmEvidence, classifyTransition } = require('../scripts/pilot/prearm-evidence.cjs');

function fixture() {
  const pids = ['pid-a'];
  return { coachId: 'coach', eligible: ['client'], sources: { universeComplete: true, cohortsComplete: true,
    windowsComplete: true, plansComplete: true, consistency: 'READ_ONLY_TRANSACTION', snapshotId: 'snapshot' },
  cohorts: [{ id: 'cohort-01', members: ['client'], windows: [{ uid: 'client', coachId: 'coach', cohortId: 'cohort-01',
    planId: 'plan', pids, pidsHash: computePidsHash(pids), pidCount: 1, enabled: false }],
  plans: [{ uid: 'client', clientId: 'client', coachId: 'coach', planId: 'plan', pids, pidsHash: computePidsHash(pids) }] }] };
}

test('compares suspended input without authorizing ARM or leaking identifiers', () => {
  const input = fixture(), before = structuredClone(input), result = comparePrearmEvidence(input);
  assert.deepEqual(result, { status: 'INPUTS_MATCH', coverageStatus: 'PARTIAL', exactCoverageVerified: false, evidenceStatus: 'PROVIDED_SETS_VALID', membershipStatus: 'INPUTS_MATCH', authorizationStatus: 'INPUTS_MATCH', reasons: [], eligibleCount: 1, assignedCount: 1, currentPidCount: 1, armAuthorized: false });
  assert.deepEqual(input, before);
  assert.doesNotMatch(JSON.stringify(result), /client|coach|pid-a|snapshot/);
});

test('even self-declared complete matching inputs cannot prove absence of unknown windows', () => {
  const supplied = fixture();
  const result = comparePrearmEvidence(supplied);
  assert.equal(result.membershipStatus, 'INPUTS_MATCH');
  assert.equal(result.coverageStatus, 'PARTIAL');
  assert.equal(result.exactCoverageVerified, false);
  assert.equal(result.armAuthorized, false);
  supplied.sources = null;
  const incomplete = comparePrearmEvidence(supplied);
  assert.equal(incomplete.coverageStatus, 'PARTIAL');
  assert.equal(incomplete.exactCoverageVerified, false);
});

test('incomplete or inconsistent snapshot fails closed', () => {
  for (const mutate of [x => { x.sources.universeComplete = false; }, x => { x.sources.consistency = 'CHANGED'; },
    x => { delete x.sources.snapshotId; }, x => { x.sources.windowsComplete = false; }]) {
    const x = fixture(); mutate(x); assert.equal(comparePrearmEvidence(x).status, 'PARTIAL');
  }
});

test('detects missing, extra, duplicated and mismatched evidence', () => {
  const cases = [
    [x => x.eligible.push('missing'), 'ELIGIBLE_UNASSIGNED'],
    [x => x.eligible = ['another'], 'INELIGIBLE_ASSIGNED'],
    [x => x.cohorts[0].windows = [], 'INCOMPLETE_OR_ORPHAN_RECORD'],
    [x => x.cohorts.push({ ...structuredClone(x.cohorts[0]), id: 'cohort-02' }), 'DUPLICATE_ASSIGNMENT'],
    [x => x.cohorts[0].plans[0].coachId = 'other', 'IDENTITY_MISMATCH'],
    [x => x.cohorts[0].windows[0].pidsHash = null, 'INVALID_PID_EVIDENCE'],
    [x => x.cohorts[0].plans[0].planId = 'new-plan', 'AUTHORIZATION_DRIFT'],
    [x => { x.cohorts[0].plans[0].pids = ['bad pid']; }, 'INVALID_PID_EVIDENCE'],
    [x => { x.cohorts[0].plans[0].pids = ['pid-a', 'pid-a']; }, 'INVALID_PID_EVIDENCE'],
  ];
  for (const [mutate, expected] of cases) { const x = fixture(); mutate(x); const r = comparePrearmEvidence(x);
    assert.equal(r.status, 'PARTIAL'); assert.ok(r.reasons.includes(expected), expected); assert.equal(r.armAuthorized, false); }
});

test('activation is not proof of authorization', () => {
  const s = { coachId: 'coach', clientId: 'client', previousPlanId: 'old', currentPlanId: 'new',
    activation: { coachId: 'coach', clientId: 'client', previousPlanId: 'old', newPlanId: 'new', at: '2026-01-01T00:00:00Z' } };
  assert.deepEqual(classifyTransition(s), { classification: 'UNKNOWN', reason: 'TRANSITION_RECORDED_AUTHORIZATION_UNPROVEN' });
  s.activation.coachId = 'other'; assert.equal(classifyTransition(s).reason, 'TRANSITION_UNPROVEN');
});

test('valid but stale authorization differs from incomplete evidence', () => {
  const x = fixture(); x.cohorts[0].plans[0].planId = 'new-plan';
  const stale = comparePrearmEvidence(x);
  assert.equal(stale.evidenceStatus, 'PROVIDED_SETS_VALID');
  assert.equal(stale.membershipStatus, 'INPUTS_MATCH');
  assert.equal(stale.authorizationStatus, 'DRIFT');
  assert.equal(stale.armAuthorized, false);
  x.cohorts[0].windows = [];
  const missing = comparePrearmEvidence(x);
  assert.equal(missing.evidenceStatus, 'INCOMPLETE');
  assert.equal(missing.authorizationStatus, 'UNKNOWN');
});
