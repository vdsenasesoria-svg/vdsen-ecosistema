'use strict';
// T1468: load step and caps per kind of equipment, and the reps -> sets hand-over when no load is reachable. Pure parts; the chain runs in the emulator (T1466.*).
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../api/_loadProgression.js');

const plan = (kind, current, raw, over) => L.planLoad(Object.assign({ ref: null, kind, unit: 'KG', current, raw, direction: raw > current ? 'UP' : 'DOWN' }, over || {}));
const load = (r) => (r.ok ? r.resolution.realizableLoad : r.reason);

test('T1468 default step per kind, rounded towards what is prescribed, never above 10 % or the absolute cap', () => {
  assert.equal(load(plan('MACHINE', 60, 61.5)), 65);
  assert.equal(load(plan('MACHINE', 40, 41)), 'NEXT_LOAD_ABOVE_CAP');   // +5 would be +12.5 %
  assert.equal(load(plan('MACHINE', 200, 220)), 210);                   // absolute cap 10 kg
  assert.equal(load(plan('BARBELL', 60, 61.5)), 62.5);
  assert.equal(load(plan('CABLE', 30, 31)), 32.5);
  assert.equal(load(plan('DUMBBELL', 30, 30.75)), 32);
  assert.equal(load(plan('DUMBBELL', 40, 41)), 'LOAD_AT_LIMIT');        // 40 kg per hand
  assert.equal(load(plan('DUMBBELL', 12, 12.3)), 'NEXT_LOAD_ABOVE_CAP');
  assert.equal(load(plan('MACHINE', 100, 110, { unit: 'LB' })), 110);
  assert.equal(load(plan('ASSISTED', 30, 31)), 'ASSISTED_EQUIPMENT');
  assert.equal(load(plan('MACHINE', 60, 51)), 55);                      // a safety reduction stays inside 10 %
});

test('T1468 the configured increments of an equipment win over the default step', () => {
  const ref = { equipmentId: 'stack-a', loadIncrement: { kind: 'STEP', step: 7, unit: 'KG', source: 'COACH_CONFIGURED' } };
  assert.equal(load(plan('MACHINE', 70, 71, { ref })), 77);
  assert.equal(load(plan('MACHINE', 35, 36, { ref })), 'NEXT_LOAD_ABOVE_CAP');
});

test('T1468 the kind comes from the equipment identity and, only as a fallback, from the name; assistance is never raised', () => {
  assert.equal(L.kindOf({ ref: { equipmentId: 'functional-dumbbells', equipmentType: 'free_weight' }, name: 'Press' }), 'DUMBBELL');
  assert.equal(L.kindOf({ ref: { equipmentType: 'machine' }, name: 'Remo' }), 'MACHINE');
  assert.equal(L.kindOf({ name: 'Jalón en polea' }), 'CABLE');
  assert.equal(L.kindOf({ name: 'Sentadilla con barra' }), 'BARBELL');
  assert.equal(L.kindOf({ name: 'Dominadas asistidas' }), 'ASSISTED');
  assert.equal(L.kindOf({ ref: { equipmentType: 'machine' }, contract: 'ASSISTANCE' }), 'ASSISTED');
  assert.equal(L.kindOf({ name: 'Algo raro' }), 'OTHER');
});

const record = (repsTarget, direction) => ({ dimension: 'LOAD', source: { week: 1, dayIndex: 0 }, magnitude: { direction: direction || 'UP', dimension: 'LOAD', eligible: true,
  evidence: { repsTarget, repRange: { min: 8, max: 12 }, unit: 'KG' }, candidates: [{ dimension: 'LOAD', ruleId: 'A', previousValue: 12, rawCandidate: 12.3, finalCandidate: null, blockers: [] }] } });
const rx = (sets, extra) => Object.assign({ sets: Array.from({ length: sets }, () => ({ repsTarget: 10 })), fatigueCost: 3 }, extra || {});

test('T1468 an unreachable upward load becomes one rep, then one set; a reduction is never turned into more work', () => {
  const rep = L.fallbackRecord({ record: record(10), reason: 'NEXT_LOAD_ABOVE_CAP', prescription: rx(3), plan: {}, entries: {} });
  assert.equal(rep.dimension, 'REPS'); assert.equal(rep.magnitude.candidates[0].finalCandidate, 11);
  assert.deepEqual(rep.magnitude.fallback, { from: 'LOAD', to: 'REPS', reason: 'NEXT_LOAD_ABOVE_CAP', requestedLoad: 12.3 });
  const set = L.fallbackRecord({ record: record(12), reason: 'x', prescription: rx(3), plan: {}, entries: {} });
  assert.equal(set.dimension, 'SETS'); assert.equal(set.magnitude.candidates[0].finalCandidate, 4);
  assert.equal(L.fallbackRecord({ record: record(12), reason: 'x', prescription: rx(5), plan: {}, entries: {} }), null, 'set ceiling');
  assert.equal(L.fallbackRecord({ record: record(10, 'DOWN'), reason: 'x', prescription: rx(3), plan: {}, entries: {} }), null);
});
