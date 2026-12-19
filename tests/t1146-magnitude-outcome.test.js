'use strict';
// T1146–T1150: what a stored decision really says about magnitude, and the five permissions of a substitution. Fixtures reproduce the SHAPES the real
// policy emitted for the W3 owner session (no names, no ids).
const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../assets/engine-diagnostics.js');
const V = require('../assets/progression-variant-identity.js');
const BLOCK = ['NUMERIC_ACTIVATION_DISABLED'];
const pending = (action, magnitude) => ({ state: 'PENDING', reasonCode: 'MAGNITUDE_POLICY_MISSING', action, magnitude });

test('T1146 the constant PENDING label is not an absent magnitude: the attached policy result decides', () => {
  const ruleA = D.magnitudeOutcome(pending('increase_load', { eligible: false, ruleId: 'A', dimension: null, reasonCodes: ['NUMERIC_ACTIVATION_DISABLED', 'RULE_A_TARGET_RIR_UNDEFINED', 'POLICY_BRANCH_REQUIRES_RESOLUTION'], unresolved: { code: 'POLICY_BRANCH_REQUIRES_RESOLUTION', rules: ['A'] }, activationBlockers: BLOCK }));
  assert.equal(ruleA.code, 'RULE_UNRESOLVED'); assert.equal(ruleA.needsOwnerDecision, true); assert.equal(ruleA.hasNumericCandidate, false); assert.equal(ruleA.applied, false);
  const maintain = D.magnitudeOutcome(pending('add_sets', { eligible: false, ruleId: 'MAINTAIN', dimension: null, reasonCodes: ['NUMERIC_ACTIVATION_DISABLED', 'NO_ADJUSTMENT_NEEDED'], activationBlockers: BLOCK }));
  assert.equal(maintain.code, 'NO_ADJUSTMENT'); assert.equal(maintain.needsOwnerDecision, false);
  const review = D.magnitudeOutcome(pending('freeze_load', { eligible: false, ruleId: 'D+E', reasonCodes: ['COACH_REVIEW_REQUIRED'], coachReviewRequired: { branch: 'D+E' }, activationBlockers: BLOCK }));
  assert.equal(review.code, 'COACH_REVIEW'); assert.equal(review.needsOwnerDecision, true);
});
test('T1146 candidates, holds, insufficient evidence and missing magnitude are told apart', () => {
  const cand = D.magnitudeOutcome(pending('add_sets', { eligible: true, ruleId: 'DP', dimension: 'LOAD', reasonCodes: [], activationBlockers: BLOCK }));
  assert.equal(cand.code, 'NUMERIC_CANDIDATE'); assert.equal(cand.hasNumericCandidate, true); assert.equal(cand.dimension, 'LOAD'); assert.equal(cand.applied, false); assert.equal(cand.numericApplicationBlocked, true);
  assert.equal(D.magnitudeOutcome(pending('add_sets', { eligible: true, ruleId: 'S-FREEZE-ZERO', dimension: 'FREEZE', reasonCodes: [] })).code, 'HOLD');
  assert.equal(D.magnitudeOutcome(pending('increase_load', { eligible: false, ruleId: null, reasonCodes: ['INSUFFICIENT_COMPARABLE_EXPOSURES'] })).code, 'INSUFFICIENT_EVIDENCE');
  assert.equal(D.magnitudeOutcome(pending('increase_load', null)).code, 'NO_MAGNITUDE');
  assert.equal(D.magnitudeOutcome({}).code, 'NO_MAGNITUDE');
});
test('T1146 a Client advisory that points at a numeric change the policy did not produce is flagged, never silently followed', () => {
  assert.equal(D.magnitudeOutcome(pending('increase_load', { eligible: false, ruleId: 'MAINTAIN', reasonCodes: ['NO_ADJUSTMENT_NEEDED'] })).clientAdvisoryDisagrees, true);
  assert.equal(D.magnitudeOutcome(pending('add_sets', { eligible: false, ruleId: 'MAINTAIN', reasonCodes: ['NO_ADJUSTMENT_NEEDED'] })).clientAdvisoryDisagrees, false, 'volume advisories are a different dimension');
  assert.equal(D.magnitudeOutcome(pending('increase_load', { eligible: true, ruleId: 'A', dimension: 'LOAD' })).clientAdvisoryDisagrees, false);
});
test('T1150 rejected unauthorized alternative is explained, not hidden', () => {
  const r = D.magnitudeOutcome({ state: 'REJECTED', reasonCode: 'UNAUTHORIZED_ALTERNATIVE', action: 'add_sets', magnitude: { eligible: false, reasonCodes: ['UNAUTHORIZED_ALTERNATIVE'] } });
  assert.equal(r.code, 'REJECTED'); assert.match(r.detail, /no lo autoriza/); assert.equal(r.hasNumericCandidate, false);
});
test('T1150 substitution permissions: execute/record always, evaluate/progress only if listed, never prescription or history transfer', () => {
  const pid = '102f99d1-ac8d-4764-8742-e9c18944f520';
  const plan = { days: [{ dayIndex: 5, exercises: [{ prescriptionExerciseId: pid, exerciseName: 'Rueda abdominal', alternatives: [] }] }] };
  const unauth = V.substitutionPermissions(plan, pid, pid + ':unauth:crunch-en-maquina');
  assert.deepEqual([unauth.execute, unauth.record, unauth.evaluate, unauth.progress, unauth.modifyPrescription, unauth.transferHistory], [true, true, false, false, false, false]);
  assert.equal(unauth.history, 'OWN_SEPARATE_HISTORY'); assert.equal(unauth.isSubstitution, true); assert.ok(unauth.coachAction);
  const planWithAlt = { days: [{ dayIndex: 5, exercises: [{ prescriptionExerciseId: pid, exerciseName: 'Rueda abdominal', alternatives: [{ exerciseName: 'Crunch en máquina' }] }] }] };
  const execId = V.deriveExecutionId(pid, 'Crunch en máquina', planWithAlt.days[0].exercises[0].alternatives, 'Rueda abdominal');
  const auth = V.substitutionPermissions(planWithAlt, pid, execId);
  assert.deepEqual([auth.authorized, auth.evaluate, auth.progress, auth.modifyPrescription, auth.transferHistory], [true, true, true, false, false]);
  const same = V.substitutionPermissions(plan, pid, pid);
  assert.equal(same.history, 'PRESCRIBED'); assert.equal(same.isSubstitution, false); assert.equal(same.progress, true);
});
