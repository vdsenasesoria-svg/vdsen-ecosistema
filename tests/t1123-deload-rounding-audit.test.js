'use strict';
// T1123: the documented numbers of the deload rounding audit are reproducible. Analysis only; no policy is changed.
const test = require('node:test');
const assert = require('node:assert/strict');
const { row, summary } = require('../scripts/dev/deload-rounding-audit.cjs');

test('the vigente rule ("toward current") never goes deeper than 10 % and falls short by at most 4.7 pp', () => {
  for (const g of [0.5, 1, 2, 2.5, 5]) {
    const s = summary(g);
    assert.equal(s.noStepUpTo, 9 * g, 'loads up to 9g have no step below with at least 10 %');
    assert.ok(s.towardMaxShort > 4.7 && s.towardMaxShort < 4.8);
    assert.ok(s.nearestMaxOver > 6.6 && s.nearestMaxOver < 6.7, '"nearest" can exceed the limit by up to 6.7 pp');
    assert.equal(s.lowerZeroLoad, 1, '"lower" can produce a zero load');
  }
  for (let n = 1; n <= 600; n++) { const r = row(n * 0.5, 0.5); if (r.towardCurrent.applied) assert.ok(r.towardCurrent.relDrop <= 10 + 1e-9); }
});

test('representative scenarios', () => {
  const small = row(20, 2.5); assert.equal(small.towardCurrent.applied, false, 'a 20 kg load on a 2.5 kg step has no representable deload'); assert.equal(small.nearest.relDrop, 12.5);
  const stack = row(60, 2.5); assert.equal(stack.towardCurrent.value, 55); assert.equal(stack.lower.value, 52.5);
});
