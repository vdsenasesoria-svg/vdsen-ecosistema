'use strict';
// T1083: audit of the deload load rounding (nearest vs toward-the-current-load). The production rule is pinned; the alternative is computed here only to document the trade-off
// (docs/engine-validation/T1083-DELOAD-ROUNDING.md). Changing the direction is a methodology decision for the Coach, not a mathematical correction.
const test = require('node:test');
const assert = require('node:assert/strict');
const structural = require('../assets/progression-structural-policy.js');
const { exposure } = require('../scripts/engine-validation/synthetic.cjs');

const clean = (n) => Math.round(n * 1e6) / 1e6;
const GRAIN = { KG: 0.5, LB: 1 };
const nearest = (v, g) => clean(Math.round(v / g) * g);
const towardCurrent = (v, g) => clean(Math.ceil(v / g) * g);
const loadComponent = (load, unit) => {
  const latest = exposure({ load, unit }); latest.unit = unit;
  const r = structural.evaluate({ latest, context: { post: { sleepHours: 5, rpeAverage: 10 } } });
  assert.equal(r.ruleId, 'S-DELOAD'); assert.equal(r.candidate.components.SETS, Math.max(1, Math.round(3 / 2)));
  return r.candidate.components.LOAD;
};
const loads = (unit) => { const out = []; const step = unit === 'KG' ? 0.5 : 1, max = unit === 'KG' ? 300 : 660; for (let l = step; l <= max; l += step) out.push(l); return out; };

for (const unit of ['KG', 'LB']) {
  test(`T1083-1 production deload load (${unit}): never deeper than the configured x0.90, always below the current load, or absent when it cannot be represented`, () => {
    let absent = 0;
    for (const load of loads(unit)) {
      const got = loadComponent(load, unit), expected = towardCurrent(load * 0.9, GRAIN[unit]);
      if (got === undefined) { absent++; assert.ok(expected >= load, `${load} ${unit}: only absent when the grain cannot move below the current load`); continue; }
      assert.equal(got, expected, `${load} ${unit}`);
      assert.ok(got >= load * 0.9 - 1e-9 && got < load, `${load} ${unit}`);
    }
    assert.ok(absent > 0 && absent < 15, 'only the very light loads are not representable (documented)');
  });
  test(`T1083-2 comparison (${unit}): "nearest" would deepen the deload beyond x0.90 on a large share of loads; "toward current" never does but can fall short by up to one grain`, () => {
    const g = GRAIN[unit]; let deeper = 0, shallowerWorst = 0, n = 0;
    for (const load of loads(unit)) {
      n++; const v = load * 0.9, a = nearest(v, g), c = towardCurrent(v, g);
      if (a < v - 1e-9) deeper++;
      assert.ok(c >= v - 1e-9, 'toward current is never deeper');
      if (c < load) shallowerWorst = Math.max(shallowerWorst, (c - v) / load);
    }
    assert.ok(deeper / n > 0.3, 'the share of loads that "nearest" would deepen is large: ' + deeper + '/' + n);
    assert.ok(shallowerWorst <= g / (loads(unit)[0] * 0.9) + 1e-9);
  });
}
test('T1083-3 representative examples (the table of the document)', () => {
  const rows = [[5, 'KG', 4.5, 4.5], [6, 'KG', 5.5, 5.5], [9, 'KG', 8, 8.5], [20, 'KG', 18, 18], [100, 'KG', 90, 90], [25, 'LB', 23, 23], [135, 'LB', 122, 122]];
  for (const [load, unit, near, ceil] of rows) {
    const v = load * 0.9, g = GRAIN[unit];
    assert.equal(nearest(v, g), near, `${load} ${unit} nearest`); assert.equal(towardCurrent(v, g), ceil, `${load} ${unit} toward current`);
    assert.equal(loadComponent(load, unit), ceil, `${load} ${unit} production`);
  }
});
test('T1083-4 cumulative effect over three successive deloads from 60 KG (ideal 54 / 48.6 / 43.74): each direction drifts to a different side, never by more than one grain per step', () => {
  const run = (f) => { let l = 60; const t = []; for (let i = 0; i < 3; i++) { l = f(l * 0.9, 0.5); t.push(l); } return t; };
  assert.deepEqual(run(nearest), [54, 48.5, 43.5]); assert.deepEqual(run(towardCurrent), [54, 49, 44.5]);
});
test('T1083-5 the rounding never touches the sets component, the unit or the fatigue triggers', () => {
  const latest = exposure({ load: 9, unit: 'KG' }); latest.unit = 'KG';
  const r = structural.evaluate({ latest, context: { post: { sleepHours: 5, rpeAverage: 10 } } });
  assert.equal(r.candidate.components.SETS, 2); assert.equal(r.candidate.factors.load, 0.9); assert.equal(r.candidate.factors.sets, 0.5);
});
