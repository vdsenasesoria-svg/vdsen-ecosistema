'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { auditA2, experiment, stabilizer, modes } = require('../scripts/engine-continuity/longitudinal.cjs');
const { compareSeries, volumeByExposure, arbitrate } = require('../scripts/engine-continuity/science-experiments.cjs');
const equipment = require('../assets/progression-equipment-resolver.js');
const { fixture, exposure } = require('../scripts/engine-validation/synthetic.cjs');

test('classifications reconcile every unresolved case, inversion and eligible single exposure in A2', () => {
  const audit = auditA2(true);
  assert.equal(audit.base.scenarios, 1000);
  assert.deepEqual(audit.totals.classified, { NO_NEXT_SLOT: 479, DIRECTION_NOT_REALIZABLE: 1 });
  assert.equal(audit.cases.reversals.length, 4024);
  assert.equal(audit.totals.withoutNewSlot, 0);
  assert.equal(audit.totals.crossDimension, 3170);
  assert.equal(audit.totals.deloadInvolved, 2710);
  assert.deepEqual(audit.totals.noPrior, { 'S-ICS-LT7/DOWN': 10, 'A/UP': 15, 'S-DELOAD/DOWN': 5 });
  for (const key of Object.keys(audit.cases)) {
    const ids = audit.cases[key].map(x => JSON.stringify(x.id));
    assert.equal(ids.length, new Set(ids).size);
  }
});

test('every candidate safety reduction survives all experimental stability mechanisms', () => {
  for (const mode of modes) {
    const a = stabilizer(mode);
    assert.equal(a({ i: 0, safety: true, direction: 'DOWN', strength: -2, setCount: 3 }), true);
    assert.equal(a({ i: 2, safety: true, direction: 'DOWN', strength: -2, setCount: 3 }), true);
  }
  const adjacent = stabilizer('SUCCESSIVE');
  const up = { direction: 'UP', strength: 1, setCount: 3 };
  assert.equal(adjacent({ ...up, i: 1 }), false);
  assert.equal(adjacent({ ...up, i: 3 }), false);
  assert.equal(adjacent({ ...up, i: 4 }), true);
});

test('same seed reproduces a small longitudinal sample with an independent holdout', () => {
  const args = { repetitions: 1, comparisons: 1, seed: 996 };
  const first = experiment(args);
  assert.deepEqual(first, experiment(args));
  assert.notEqual(first.holdoutSeed, first.seed);
  for (const group of Object.values(first.outputs)) {
    assert.equal(group.holdout.scenarios, 180);
    assert.equal(group.holdout.duplicates, 0);
    assert.equal(group.holdout.unexplained, 0);
    assert.equal(group.holdout.authorizations, 0);
  }
});

for (const [reps, last, best, med, all] of [
  [[13, 10, 8], .8, 1.3, 1, false],
  [[8, 8, 12], 1.2, 1.2, .8, false],
  [[10, 10, 10], 1, 1, 1, true],
]) test('last, best, median and whole session remain separately inspectable ' + reps.join('-'), () => {
  const out = compareSeries(exposure({ reps }).sets, fixture().prescription);
  assert.deepEqual([out.last, out.best, out.median, out.allWithin], [last, best, med, all]);
});
test('series comparison sees distinct loads, absent rest, altered RIR and excluded techniques', () => {
  const { prescription } = fixture();
  const sets = exposure({ reps: [10, 8, 17], sets: { 1: { load: 95, rirReal: 0 }, 2: { drop: true } } }).sets;
  const out = compareSeries(sets, prescription);
  assert.equal(out.homogeneousLoad, false);
  assert.equal(out.incompleteRest, true);
  assert.equal(out.allWithin, false);
  assert.equal(out.rows.length, 2);
  sets[1].unit = 'LB';
  assert.equal(compareSeries(sets, prescription).status, 'UNIT_UNPROVEN');
});

test('review arbitration orders authority, pain, missing data and fatigue', () => {
  const all = { authorityInvalid: true, pain: true, invalidEvidence: true, deloadDeclared: true, fatigueConflict: true };
  for (const [field, why] of Object.entries({ authorityInvalid: 'AUTHORITY_CHANGED', pain: 'SAFETY_REVIEW',
    invalidEvidence: 'EVIDENCE_UNPROVEN', deloadDeclared: 'PRESCRIPTION_PHASE', fatigueConflict: 'RECOVERY_CONFLICT' })) {
    assert.equal(arbitrate(all).rationale, why);
    delete all[field];
  }
  assert.equal(arbitrate(all).state, 'OBSERVE');
});

test('the equipment policy does not invent a per-side equivalence, a heavier dumbbell or a pound value', () => {
  const result = equipment.resolveLoad({ currentLoad: 20, desiredLoad: 21, direction: 'UP', unit: 'KG',
    equipment: { equipmentId: 'synthetic-dumbbells', loadIncrement: { kind: 'AVAILABLE_LOADS', loads: [20, 30], unit: 'KG', source: 'COACH_CONFIGURED' } } });
  assert.equal(result.resolutionState, 'DIRECTION_NOT_REALIZABLE');
  const wrong = equipment.resolveLoad({ currentLoad: 20, desiredLoad: 21, direction: 'UP', unit: 'LB',
    equipment: { equipmentId: 'synthetic-bar', loadIncrement: { kind: 'PLATE_LOADED_BAR', barWeight: 20,
      smallestPlate: 0.5, unit: 'KG', source: 'COACH_CONFIGURED' } } });
  assert.equal(wrong.resolutionState, 'UNIT_MISMATCH');
});

test('count physical sets and exposure frequency independently of segments and duplicates', () => {
  const row = { state: 'EXECUTED', kind: 'working', setKey: 'synthetic-unilateral-pair', exposure: 1,
    primary: ['quadriceps'], secondary: ['glute'], stabilizers: ['core'] };
  const out = volumeByExposure([row, row, { ...row, kind: 'drop', setKey: 'synthetic-drop' },
    { ...row, exposure: 2 }, { ...row, state: 'PRESCRIBED' }]);
  assert.equal(out.physicalSets.EXECUTED, 2);
  assert.equal(out.physicalSets.PRESCRIBED, 1);
  assert.equal(out.ignoredSegments, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(out.frequencies.EXECUTED)), { quadriceps: 2, glute: 2 });
  assert.equal(out.attribution.EXECUTED.glute.estimates.fractional, 1);
});
