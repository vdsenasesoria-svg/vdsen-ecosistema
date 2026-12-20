'use strict';
// T1223-T1228: the experimental labs are simulators. They must stay deterministic, comparable and disconnected from production.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const rir0 = require(path.join(root, 'scripts/dev/rir0-policy-lab.cjs'));
const dl = require(path.join(root, 'scripts/dev/deload-equipment-lab.cjs'));

test('T1223.1 the RIR 0 lab is deterministic and the current policy always hands over to the Coach', () => {
  const a = rir0.run(1234, rir0.SCENARIOS.clean_low_noise), b = rir0.run(1234, rir0.SCENARIOS.clean_low_noise);
  assert.deepEqual(a, b);
  assert.equal(a.P0_current_review.reviewPct, 100);
  assert.equal(a.P0_current_review.progressPct, 0);
});

test('T1223.2 hidden fatigue cannot be seen by observable-only policies: false progress stays above zero for every candidate', () => {
  const r = rir0.run(1234, rir0.SCENARIOS.hidden_fatigue);
  for (const k of ['P1_top_first_set', 'P2_top_and_dropoff', 'P3_two_consecutive', 'P4_conservative']) {
    assert.ok(r[k].falseProgressPctOfProgress > 5, k + ' should show non-trivial false progress under hidden fatigue');
  }
  // noisy self-rating widens the gap of the least protected policy
  const n = rir0.run(1234, rir0.SCENARIOS.noisy_self_rating), c = rir0.run(1234, rir0.SCENARIOS.clean_low_noise);
  assert.ok(n.P1_top_first_set.falseProgressPctOfProgress > c.P1_top_first_set.falseProgressPctOfProgress);
});

test('T1223.3 policies never read hidden variables', () => {
  const src = fs.readFileSync(path.join(root, 'scripts/dev/rir0-policy-lab.cjs'), 'utf8');
  const policies = src.slice(src.indexOf('const P = {'), src.indexOf('function run('));
  assert.ok(!/\.hidden\b/.test(policies), 'a policy reads the hidden state');
});

test('T1227.1 the production direction never exceeds the requested deload; "nearest" and "lower" can', () => {
  const rows = dl.summarize();
  for (const r of rows.filter(x => x.strategy === 'towardCurrent')) assert.equal(r.exceedsLimit, false, r.equipment);
  assert.ok(rows.some(x => x.strategy === 'lower' && x.exceedsLimit));
});

test('T1227.2 explicit outcome when the deload cannot be represented, and bodyweight has no load component', () => {
  assert.equal(dl.deload(5, 5, 'towardCurrent').outcome, 'NO_REPRESENTABLE_ADJUSTMENT');
  assert.equal(dl.deload(0, null, 'nearest').outcome, 'NO_LOAD_COMPONENT');
  assert.equal(dl.deload(100, 5, 'towardCurrent').outcome, 'ADJUSTED');
});

test('T1223-T1228.4 the labs import no production module and write nothing', () => {
  for (const f of ['rir0-policy-lab.cjs', 'deload-equipment-lab.cjs']) {
    const src = fs.readFileSync(path.join(root, 'scripts/dev', f), 'utf8');
    assert.ok(!/require\(['"]\.\.\/\.\.\/(?:api|assets)/.test(src), f + ' must not import production code');
    assert.ok(!/writeFileSync|firebase|fetch\(/.test(src), f + ' must not write or use the network');
  }
});

test('T1229.1 the scale model is monotonic, explicit about being a model, and event-driven alone is not claimed as recoverable', () => {
  const m = require(path.join(root, 'scripts/dev/scale-architecture-model.cjs'));
  for (const a of m.ARCHS) {
    const reads = m.SIZES.map(n => m.model(n, a).readsPerDay);
    for (let i = 1; i < reads.length; i++) assert.ok(reads[i] >= reads[i - 1], a + ' reads must not decrease with clients');
  }
  assert.match(m.model(100, 'basado_en_eventos').recoveryNote, /barrido de recuperaci/);
  const src = fs.readFileSync(path.join(root, 'scripts/dev/scale-architecture-model.cjs'), 'utf8');
  assert.match(src, /NOT Firestore measurements/);
});
