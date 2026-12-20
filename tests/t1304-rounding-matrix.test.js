'use strict';
// T1304–T1306: requested vs mathematical vs physically representable load, across equipment classes and units. Invariants over a sweep, plus the cases that matter:
// a deload never becomes an increment, an unrepresentable move is reported (never silently clamped, never the wrong way), units are never mixed.
const test = require('node:test'), assert = require('node:assert/strict'), path = require('node:path');
const R = require(path.join(__dirname, '..', 'assets/progression-equipment-resolver.js'));
const src = 'COACH_CONFIGURED';
const EQ = {
  'selectorized stack 5 kg':     { loadIncrement: { kind: 'STEP', step: 5, min: 5, max: 100, unit: 'KG', source: src }, grid: (x) => x % 5 === 0 && x >= 5 && x <= 100 },
  'plate machine 2.5 kg':        { loadIncrement: { kind: 'STEP', step: 2.5, min: 0, max: 300, unit: 'KG', source: src }, grid: (x) => Math.abs(x / 2.5 - Math.round(x / 2.5)) < 1e-9 && x <= 300 },
  'cable stack 0.5 micro-step':  { loadIncrement: { kind: 'STEP', step: 0.5, min: 2, max: 60, unit: 'KG', source: src }, grid: (x) => Math.abs(x / 0.5 - Math.round(x / 0.5)) < 1e-9 && x >= 2 && x <= 60 },
  'barbell 20 kg + 1.25 plates': { loadIncrement: { kind: 'PLATE_LOADED_BAR', barWeight: 20, smallestPlate: 1.25, max: 200, unit: 'KG', source: src }, grid: (x) => x >= 20 && Math.abs((x - 20) / 2.5 - Math.round((x - 20) / 2.5)) < 1e-9 },
  'dumbbells (non-uniform set)': { loadIncrement: { kind: 'AVAILABLE_LOADS', loads: [2, 4, 6, 8, 10, 12.5, 15, 17.5, 20, 22.5, 25, 30, 35, 40], unit: 'KG', source: src }, grid: (x) => [2, 4, 6, 8, 10, 12.5, 15, 17.5, 20, 22.5, 25, 30, 35, 40].includes(x) },
  'weighted bodyweight 1.25':    { loadIncrement: { kind: 'STEP', step: 1.25, min: 0, max: 60, unit: 'KG', source: src }, grid: (x) => Math.abs(x / 1.25 - Math.round(x / 1.25)) < 1e-9 && x <= 60 },
  'lb stack 5 lb':               { loadIncrement: { kind: 'STEP', step: 5, min: 5, max: 250, unit: 'LB', source: src }, grid: (x) => x % 5 === 0 && x >= 5 && x <= 250, unit: 'LB' }
};
const loads = (k) => { const out = []; for (let x = 1; x <= 120; x += 0.25) out.push(x); return out; };

test('T1304.1 sweep: every resolved load is on the real grid and moves the right way; unrepresentable moves are reported, never faked', () => {
  const tally = {};
  for (const [name, eq] of Object.entries(EQ)) {
    const unit = eq.unit || 'KG';
    for (const cur of loads()) for (const [dir, f] of [['UP', 1.025], ['UP', 1.05], ['DOWN', 0.9], ['DOWN', 0.95]]) for (const mode of ['NEAREST', 'FLOOR', 'CEIL']) {
      const desired = Math.round(cur * f * 1000) / 1000;
      if ((dir === 'UP' && desired <= cur) || (dir === 'DOWN' && desired >= cur)) continue;
      const r = R.resolveLoad({ currentLoad: cur, desiredLoad: desired, direction: dir, unit, equipment: { equipmentId: 'x', loadIncrement: eq.loadIncrement }, roundingMode: mode });
      tally[name] = tally[name] || {}; tally[name][r.resolutionState] = (tally[name][r.resolutionState] || 0) + 1;
      if (r.resolutionState === 'RESOLVED') {
        assert.ok(eq.grid(r.realizableLoad), name + ' ' + cur + '->' + r.realizableLoad + ' off grid');
        assert.ok(dir === 'UP' ? r.realizableLoad > cur : r.realizableLoad < cur, name + ' ' + dir + ' ' + cur + '->' + r.realizableLoad);
      } else assert.ok(['DIRECTION_NOT_REALIZABLE', 'OUT_OF_RANGE', 'INVALID_INPUT', 'UNRESOLVED_EQUIPMENT_INCREMENT'].includes(r.resolutionState), r.resolutionState);
    }
  }
  assert.ok(Object.keys(tally).length === Object.keys(EQ).length);
  console.log('# T1304 resolution outcomes by equipment:', JSON.stringify(tally));
});

test('T1304.2 a deload (DOWN) never becomes an increment, on any grid', () => {
  for (const eq of Object.values(EQ)) for (const cur of [10, 25, 40, 62.5, 100]) {
    const r = R.resolveLoad({ currentLoad: cur, desiredLoad: cur * 0.9, direction: 'DOWN', unit: eq.unit || 'KG', equipment: { equipmentId: 'x', loadIncrement: eq.loadIncrement }, roundingMode: 'CEIL' });
    if (r.resolutionState === 'RESOLVED') assert.ok(r.realizableLoad < cur);
    else assert.notEqual(r.resolutionState, 'RESOLVED');
  }
});

test('T1304.3 a +2.5% request on a coarse grid does not jump a whole step by rounding: nearest picks the real neighbour or reports no realizable move', () => {
  const stack = EQ['selectorized stack 5 kg'].loadIncrement;
  const r = R.resolveLoad({ currentLoad: 50, desiredLoad: 51.25, direction: 'UP', unit: 'KG', equipment: { equipmentId: 'x', loadIncrement: stack } });
  assert.equal(r.resolutionState, 'DIRECTION_NOT_REALIZABLE', 'nearest of 51.25 on a 5 kg grid is 50: not an increase');
  const ceil = R.resolveLoad({ currentLoad: 50, desiredLoad: 51.25, direction: 'UP', unit: 'KG', equipment: { equipmentId: 'x', loadIncrement: stack }, roundingMode: 'CEIL' });
  assert.equal(ceil.realizableLoad, 55);
});

test('T1304.4 units are never mixed: a KG load with LB metadata (and the reverse) is UNIT_MISMATCH', () => {
  const lb = EQ['lb stack 5 lb'].loadIncrement, kg = EQ['plate machine 2.5 kg'].loadIncrement;
  assert.equal(R.resolveLoad({ currentLoad: 50, desiredLoad: 55, direction: 'UP', unit: 'KG', equipment: { equipmentId: 'x', loadIncrement: lb } }).resolutionState, 'UNIT_MISMATCH');
  assert.equal(R.resolveLoad({ currentLoad: 100, desiredLoad: 105, direction: 'UP', unit: 'LB', equipment: { equipmentId: 'x', loadIncrement: kg } }).resolutionState, 'UNIT_MISMATCH');
});

test('T1304.5 beyond the equipment limits: OUT_OF_RANGE (never clamped silently)', () => {
  const stack = EQ['selectorized stack 5 kg'].loadIncrement;
  assert.equal(R.resolveLoad({ currentLoad: 100, desiredLoad: 105, direction: 'UP', unit: 'KG', equipment: { equipmentId: 'x', loadIncrement: stack } }).resolutionState, 'OUT_OF_RANGE');
  assert.equal(R.resolveLoad({ currentLoad: 10, desiredLoad: 1, direction: 'DOWN', unit: 'KG', equipment: { equipmentId: 'x', loadIncrement: stack } }).resolutionState, 'OUT_OF_RANGE');
  assert.equal(R.resolveLoad({ currentLoad: 5, desiredLoad: 3, direction: 'DOWN', unit: 'KG', equipment: { equipmentId: 'x', loadIncrement: stack } }).resolutionState, 'DIRECTION_NOT_REALIZABLE', 'within half a step of the minimum it rounds onto the current load: no move, reported');
});

test('T1304.6 no equipment data: the advisory target is the policy value on a generic grain, flagged ADVISORY_GENERIC (never an equipment claim); a deload is never advised upward', () => {
  const mag = (dir, prev, raw) => ({ direction: dir, evidence: { unit: 'KG' }, candidates: [{ dimension: 'LOAD', previousValue: prev, rawCandidate: raw }] });
  const up = R.resolveAdvisoryLoad({ magnitude: mag('UP', 80, 82) }), down = R.resolveAdvisoryLoad({ magnitude: mag('DOWN', 80, 72) }), bad = R.resolveAdvisoryLoad({ magnitude: mag('DOWN', 80, 85) });
  assert.equal(up.realizableLoad, 82); assert.equal(up.incrementSource, 'ADVISORY_GENERIC'); assert.equal(down.realizableLoad, 72); assert.equal(bad.resolutionState, 'ADVISORY_UNAVAILABLE');
  const lb = R.resolveAdvisoryLoad({ magnitude: { direction: 'UP', evidence: { unit: 'LB' }, candidates: [{ dimension: 'LOAD', previousValue: 100, rawCandidate: 102.5 }] } });
  assert.equal(lb.unit, 'LB'); assert.equal(lb.realizableLoad, 103);
});
