'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const magnitude = require('../assets/progression-magnitude-policy.js');
const shadow = require('../assets/progression-auto-apply-shadow.js');
const consumer = require('../assets/progression-application-consumer.js');
const variants = require('../assets/progression-variant-identity.js');
const { fixture, exposure } = require('../scripts/engine-validation/synthetic.cjs');
const { freeze } = require('../scripts/engine-validation/overnight-fixtures.cjs');

const post = fields => ({ structural: { entries: { postsession_1_0: fields } } });
const working = values => ({ sets: { 0: values, 1: values, 2: values } });
const cases = freeze([
  { name: 'double progression at the ceiling', at: [{}], rule: 'DP', dim: 'LOAD', eligible: true, raw: 102.5 },
  { name: 'same effort below the ceiling', at: [{ reps: 10 }], rule: 'MAINTAIN', code: 'NO_ADJUSTMENT_NEEDED' },
  { name: 'linear load from earned RIR', at: [{ rir: 3, ...working({ rirPrescribed: 2 }) }], rule: 'A', dim: 'LOAD', eligible: true, raw: 102.5 },
  { name: 'legacy range label leaves per-set numeric targets authoritative', rangeLabel: '8-12',
    at: [{ reps: 10, rir: 3, ...working({ rirPrescribed: 2 }) }], rule: 'A', dim: 'LOAD', eligible: true, raw: 102.5 },
  { name: 'RIR increases reps with room', at: [{ reps: 10, rir: 2 }], rule: 'A', dim: 'REPS', eligible: true, raw: 11 },
  { name: 'RIR goes to load at ceiling', at: [{ rir: 2 }], rule: 'A', dim: 'LOAD', eligible: true, raw: 102.5 },
  { name: 'reps outside rep range', at: [{ reps: 10, rir: 5 }], rule: 'A', dim: 'REPS', raw: 14, code: 'REP_RANGE_UPPER_BOUND' },
  { name: 'first short effort adds rest', at: [{ reps: 8 }], rule: 'C', dim: 'REST', eligible: true, raw: 120 },
  { name: 'second short effort requests review', at: [{ week: 1, reps: 8 }, { week: 2, reps: 8 }], rule: 'C+E', code: 'COACH_REVIEW_REQUIRED' },
  { name: 'short effort with preserved reserve requests review', at: [{ reps: 8, rir: 2 }], rule: 'A+E', code: 'COACH_REVIEW_REQUIRED' },
  { name: 'short effort and harder work requests review', at: [{ reps: 8, rir: 0 }], rule: 'D+E', code: 'COACH_REVIEW_REQUIRED' },
  { name: 'short effort without RIR requests review', at: [{ reps: 8, rir: null }], rule: 'E', code: 'COACH_REVIEW_REQUIRED' },
  { name: 'harder effort at ceiling still requests review', at: [{ rir: 0 }], rule: 'D', code: 'COACH_REVIEW_REQUIRED' },
  { name: 'target RIR zero with reps left over follows rule A', at: [{ reps: 10, rir: 1, ...working({ rirPrescribed: 0 }) }], rule: 'A', dim: 'REPS', eligible: true, raw: 11 },
  { name: 'missing actual RIR', at: [{ rir: null }], code: 'RIR_EVIDENCE_MISSING' },
  { name: 'no valid history', at: [], code: 'INSUFFICIENT_COMPARABLE_EXPOSURES' },
  { name: 'plan edit invalidates old history', at: [{ ...working({ ts: 1 }) }], code: 'INSUFFICIENT_COMPARABLE_EXPOSURES' },
  { name: 'return after twelve weeks respects latest evidence', at: [{ week: 13, reps: 8 }, {}], rule: 'C', dim: 'REST', eligible: true, raw: 120 },
  { name: 'new addition after a hold lacks confirmation', at: [{ reps: 10 }, { week: 2 }], rule: 'DP', dim: 'LOAD', raw: 102.5, code: 'DIRECTION_NOT_CONFIRMED_BY_PRIOR_EXPOSURE' },
  { name: 'clear reversal requires review', at: [{ rir: 0 }, { week: 2 }], rule: 'DP', dim: 'LOAD', raw: 102.5, code: 'CONFLICTING_DIRECTION_ACROSS_EXPOSURES' },
  { name: 'heterogeneous unit blocks latest evidence', at: [{ sets: { 0: { unit: 'LB' } } }], code: 'UNIT_MISMATCH' },
  { name: 'equipment unresolved never becomes executable', at: [{}], rule: 'DP', dim: 'LOAD', eligible: true, raw: 102.5, code: 'EQUIPMENT_INCREMENT_POLICY_MISSING' },
  { name: 'hold coach override', at: [{}], context: { coachOverride: true }, code: 'COACH_OVERRIDE' },
  { name: 'hold stale inputs', at: [{}], context: { stale: true }, code: 'STALE' },
  { name: 'veto pain', at: [{}], context: { safetyConflict: true }, rule: 'DP', dim: 'LOAD', raw: 102.5, code: 'SAFETY_CONFLICT' },
  { name: 'veto readiness', at: [{}], context: { readinessVeto: true }, rule: 'DP', dim: 'LOAD', raw: 102.5, code: 'READINESS_VETO' },
  { name: 'deload outranks good performance', at: [{}], context: post({ sleepHours: 5, rpeAverage: 10 }), rule: 'S-DELOAD', dim: 'DELOAD', eligible: true, raw: 2 },
  { name: 'low technique suggests shallow reduction', at: [working({ ics: 6 })], context: post({}), rule: 'S-ICS-LT7', dim: 'LOAD', eligible: true, raw: 90 },
  { name: 'very low technique suggests larger reduction', at: [working({ ics: 5 })], context: post({}), rule: 'S-ICS-LT6', dim: 'LOAD', eligible: true, raw: 85 },
  { name: 'soreness reduces one set', at: [{}], context: post({ eimd: 3 }), rule: 'S-EIMD3', dim: 'SETS', eligible: true, raw: 2 },
  { name: 'effort above plan holds load', at: [{ rir: 1, ...working({ rirPrescribed: 3 }) }], context: post({}), rule: 'S-FREEZE-HARD', dim: 'FREEZE', eligible: true, raw: 100 },
  { name: 'zero outside target holds load', at: [{ rir: 0, ...working({ rirPrescribed: 3 }) }], context: post({}), rule: 'S-FREEZE-ZERO', dim: 'FREEZE', eligible: true, raw: 100 },
  { name: 'repeated higher effort permits shallow reduction', at: [{ rir: 1, ...working({ rirPrescribed: 3 }) }, { week: 2, rir: 1, ...working({ rirPrescribed: 3 }) }], context: post({}), rule: 'S-HARD-TWICE', dim: 'LOAD', eligible: true, raw: 95 },
  { name: 'sustained technique and capacity can add one set', at: [working({ ics: 8 }), { week: 2, ...working({ ics: 8 }) }], context: post({}), rule: 'S-ADD', dim: 'SETS', eligible: true, raw: 4 },
  { name: 'deload from partial submission cannot override plan', at: [{}], context: post({ partial: true, sleepHours: 5, rpeAverage: 10 }), rule: 'DP', dim: 'LOAD', eligible: true, raw: 102.5 },
]);

for (const c of cases) {
  test(`T1016 golden · ${c.name}`, () => {
    const { plan, pid, prescription } = fixture();
    if (c.rangeLabel) prescription.repsRange = c.rangeLabel;
    const input = freeze({ plan, prescription, prescriptionExerciseId: pid, exposures: c.at.map(x => exposure(x)), context: c.context });
    const decision = magnitude.evaluate(input);
    assert.deepEqual([decision.ruleId, decision.dimension, decision.eligible, decision.candidates[0]?.rawCandidate],
      [c.rule ?? null, c.dim ?? null, c.eligible === true, c.raw]);
    if (c.code) assert.ok(decision.reasonCodes.includes(c.code));
    assert.equal(decision.mode, 'SHADOW');
    assert.equal(decision.numericApplyAllowed, false);
    assert.equal(decision.actionable, false);
    assert.equal(decision.applied, false);
  });
}

test('T1016 OFF blocks pure lifecycle apply and write entry point before touching a dependency', async () => {
  const off = { ...freeze({ state: 'PENDING', revision: 1, events: [] }), key: 'synthetic-rec' };
  const forbidden = new Proxy({}, { get() { throw new Error('UNEXPECTED_TRANSACTION_DEPENDENCY'); } });
  assert.equal(shadow.lifecycleTransition(off, 'APPLIED', { expectedRevision: 1, operationKey: 'synthetic-op' }).reasonCode, 'NUMERIC_APPLY_DISABLED');
  assert.deepEqual(await consumer.applyOverlayTransaction(forbidden, forbidden, forbidden, {}),
    { written: false, reason: 'NUMERIC_APPLY_DISABLED' });
});

test('T1016 browser policy parity with network and application dependencies forbidden', () => {
  const sandbox = {};
  for (const name of ['fetch', 'document', 'firebase', 'indexedDB', 'XMLHttpRequest']) {
    Object.defineProperty(sandbox, name, { get() { throw new Error(`UNEXPECTED_DEPENDENCY_${name}`); } });
  }
  vm.createContext(sandbox);
  for (const part of ['variant-identity', 'structural-policy', 'magnitude-policy']) {
    vm.runInContext(readFileSync(require.resolve(`../assets/progression-${part}.js`), 'utf8'), sandbox);
  }
  for (const c of cases) {
    const { pid, plan, prescription } = fixture();
    if (c.rangeLabel) prescription.repsRange = c.rangeLabel;
    const input = freeze({ plan, prescription, prescriptionExerciseId: pid, exposures: c.at.map(x => exposure(x)), context: c.context });
    assert.equal(JSON.stringify(sandbox.VDSEN_MAGNITUDE_POLICY.evaluate(input)), JSON.stringify(magnitude.evaluate(input)), c.name);
  }
});

test('T1016 contradictory PID and malformed variant suffix cannot join comparable history', () => {
  const { pid, plan, prescription } = fixture();
  prescription.alternatives = ['synthetic variant'];
  const target = variants.deriveExecutionId(pid, 'synthetic variant', prescription.alternatives);
  assert.equal(variants.validateExecutionAuthorization(plan, pid, target).ok, true);
  assert.equal(variants.validateExecutionAuthorization(plan, pid, target + ':var:other').ok, false);
  const entries = { log_1_0_0_s0: { prescriptionExerciseId: 'synthetic-different-pid', executionExerciseId: target,
    done: true, ics: 7, carga: 45, reps: 12, unit: 'KG' } };
  assert.deepEqual(magnitude.extractExposures(entries, target), []);
  assert.equal(variants.entryMatchesTarget({ prescriptionExerciseId: pid, executionExerciseId: 'synthetic-other',
    exerciseNameSnapshot: 'synthetic variant' }, target), false);
  assert.equal(variants.entryMatchesTarget({ substitutedFrom: { pid }, exerciseNameSnapshot: 'synthetic variant' }, target), true);
});
