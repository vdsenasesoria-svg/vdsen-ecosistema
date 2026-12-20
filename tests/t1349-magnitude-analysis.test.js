'use strict';
// T1345-T1352: inventory contract and magnitude analysis. SYNTHETIC equipment only: no real gym, brand or client data.
const test = require('node:test'), assert = require('node:assert/strict');
const M = require('../assets/progression-magnitude-analysis.js');
const at = '2026-12-20T10:00:00.000Z';
const entry = (id, basis, inc, unit) => ({ entryId: id, label: id, equipmentType: 'SYNTHETIC', loadBasis: basis, unit: unit || 'KG', loadIncrement: inc, updatedAt: at });
const POLICY = { maxLoadPct: 5 };           // 80 kg -> at most 4 kg of movement
const PERMIT = { progressReps: true, keepLoad: true, review: true, waitEvidence: true };
const run = (e, extra) => M.analyze(Object.assign({ currentLoad: 80, requestedLoad: 84, direction: 'UP', unit: 'KG', loggedBasis: e && e.loadBasis, entry: e, policy: POLICY, permitted: PERMIT }, extra || {}));

test('T1349.1 the hosted 80->84 example on synthetic equipment: what is physically representable, and what the policy lets through', () => {
  const rows = {
    'bar 20 + 2.5 plates (5 kg per pair)': entry('bar25', 'TOTAL', { kind: 'PLATE_LOADED_BAR', barWeight: 20, smallestPlate: 2.5 }),
    'bar 20 + 1.25 plates (2.5 kg per pair)': entry('bar125', 'TOTAL', { kind: 'PLATE_LOADED_BAR', barWeight: 20, smallestPlate: 1.25 }),
    'pin stack 5 kg': entry('pin5', 'TOTAL', { kind: 'STEP', step: 5, min: 0 }),
    'pin stack 2.5 kg': entry('pin25', 'TOTAL', { kind: 'STEP', step: 2.5, min: 0 }),
    'discrete 60/70/80/90': entry('disc', 'TOTAL', { kind: 'AVAILABLE_LOADS', loads: [60, 70, 80, 90] }),
    'step 1 kg': entry('step1', 'TOTAL', { kind: 'STEP', step: 1, min: 0 }),
  };
  const got = Object.fromEntries(Object.entries(rows).map(([k, e]) => { const r = run(e); return [k, { v: r.verdict, rep: r.representable, applied: r.applied, alt: r.alternative, minInc: r.minimumIncrement }]; }));
  // nearest representable load overshoots the 4 kg policy limit with a 5 kg grid: nothing is applied and the alternative is offered
  assert.deepEqual(got['bar 20 + 2.5 plates (5 kg per pair)'], { v: 'EXCEEDS_POLICY', rep: 85, applied: null, alt: 'PROGRESS_REPS', minInc: 5 });
  assert.deepEqual(got['pin stack 5 kg'], { v: 'EXCEEDS_POLICY', rep: 85, applied: null, alt: 'PROGRESS_REPS', minInc: 5 });
  // 84 is nearer to 80 than to 90: the nearest load does not move, and the next physically possible move (10 kg = 12.5 %) is far beyond the policy
  assert.deepEqual(got['discrete 60/70/80/90'], { v: 'NO_MOVE', rep: null, applied: null, alt: 'PROGRESS_REPS', minInc: 10 });
  assert.ok(run(rows['discrete 60/70/80/90']).reasons.includes('REQUESTED_CHANGE_BELOW_HALF_GRID_STEP'));
  // a finer grid shows a load that fits the limit: the closest one BELOW the limit is applied, and it is labelled as limited by policy
  assert.equal(got['bar 20 + 1.25 plates (2.5 kg per pair)'].v, 'APPLY'); assert.equal(got['bar 20 + 1.25 plates (2.5 kg per pair)'].applied, 82.5);
  assert.equal(got['pin stack 2.5 kg'].applied, 82.5);
  assert.equal(got['step 1 kg'].applied, 84); assert.equal(run(rows['step 1 kg']).roundingReason, 'EXACT');
});

test('T1349.2 the four magnitudes stay apart and the errors are reported', () => {
  const r = run(entry('pin25', 'TOTAL', { kind: 'STEP', step: 2.5, min: 0 }));
  assert.equal(r.requested, 84); assert.equal(r.mathematical, 84); assert.equal(r.representable, 85); assert.equal(r.applied, 82.5);
  assert.equal(r.appliedDelta, 2.5); assert.equal(r.absoluteError, 1.5); assert.equal(r.relativeError, clean6(1.5 / 84)); assert.equal(r.policyLimit, 4);
  assert.match(r.roundingReason, /^LIMITED_BY_POLICY_/);
  function clean6(n) { return Math.round(n * 1e6) / 1e6; }
});

test('T1349.3 no inventory, invalid inventory, wrong unit and wrong basis never apply; alternatives only when permitted', () => {
  assert.equal(M.analyze({ currentLoad: 80, requestedLoad: 84, direction: 'UP', unit: 'KG', entry: null, permitted: PERMIT }).verdict, 'NO_INVENTORY');
  assert.equal(M.analyze({ currentLoad: 80, requestedLoad: 84, direction: 'UP', unit: 'KG', entry: null, permitted: PERMIT }).alternative, 'WAIT_EVIDENCE');
  assert.equal(M.analyze({ currentLoad: 80, requestedLoad: 84, direction: 'UP', unit: 'KG', entry: null, permitted: {} }).alternative, null);
  assert.equal(M.analyze({ currentLoad: 80, requestedLoad: 84, direction: 'UP', unit: 'KG', entry: null, permitted: { review: true } }).alternative, 'REQUEST_REVIEW');
  const broken = entry('x', 'TOTAL', { kind: 'STEP', step: 0 });
  assert.equal(run(broken).verdict, 'INVENTORY_INVALID'); assert.equal(run(broken).applied, null);
  const lb = entry('lb', 'TOTAL', { kind: 'STEP', step: 5, min: 0 }, 'LB');
  assert.equal(run(lb, { unit: 'KG' }).verdict, 'UNIT_MISMATCH');
  const side = entry('side', 'PER_SIDE', { kind: 'STEP', step: 1.25, min: 0 });
  assert.equal(run(side, { loggedBasis: 'TOTAL' }).verdict, 'BASIS_MISMATCH');
  for (const r of [run(broken), run(lb, { unit: 'KG' }), run(side, { loggedBasis: 'TOTAL' })]) assert.equal(r.applied, null);
});

test('T1349.4 above the equipment maximum and below its minimum: not representable, never clamped silently', () => {
  const capped = entry('cap', 'TOTAL', { kind: 'STEP', step: 2.5, min: 0, max: 80 });
  const r = run(capped); assert.equal(r.applied, null); assert.ok(['NOT_REPRESENTABLE', 'NO_MOVE'].includes(r.verdict)); assert.equal(r.alternative, 'PROGRESS_REPS');
  const down = M.analyze({ currentLoad: 80, requestedLoad: 76, direction: 'DOWN', unit: 'KG', entry: entry('d', 'TOTAL', { kind: 'STEP', step: 2.5, min: 0 }), policy: POLICY, permitted: PERMIT });
  assert.equal(down.verdict, 'APPLY'); assert.equal(down.applied, 77.5); assert.equal(down.appliedDelta, -2.5);
});

test('T1349.5 dumbbells (per dumbbell, irregular list), bodyweight added load, assistance (progress = less assistance)', () => {
  const db = entry('db', 'PER_DUMBBELL', { kind: 'AVAILABLE_LOADS', loads: [10, 12, 14, 16, 20, 24, 28] });
  const r = M.analyze({ currentLoad: 16, requestedLoad: 17, direction: 'UP', unit: 'KG', loggedBasis: 'PER_DUMBBELL', entry: db, policy: { maxLoadPct: 15 }, permitted: PERMIT });
  assert.equal(r.verdict, 'NO_MOVE'); assert.equal(r.applied, null); assert.equal(r.minimumIncrement, 4);   // 17 is nearer to 16 than to 20; the next dumbbell is 20: 4 kg = 25 %, beyond any policy of 15 %
  const bw = entry('dip', 'ADDED_TO_BODYWEIGHT', { kind: 'STEP', step: 1.25, min: 0 });
  const a = M.analyze({ currentLoad: 10, requestedLoad: 11.2, direction: 'UP', unit: 'KG', loggedBasis: 'ADDED_TO_BODYWEIGHT', entry: bw, policy: { maxLoadPct: 15 }, permitted: PERMIT });
  assert.equal(a.verdict, 'APPLY'); assert.equal(a.applied, 11.25);
  const as = entry('assist', 'ASSISTANCE', { kind: 'STEP', step: 5, min: 0 });
  const s = M.analyze({ currentLoad: 40, requestedLoad: 36, direction: 'DOWN', unit: 'KG', loggedBasis: 'ASSISTANCE', entry: as, policy: { maxLoadPct: 15 }, permitted: PERMIT });
  assert.equal(s.verdict, 'APPLY'); assert.equal(s.applied, 35); assert.equal(s.appliedDelta, -5);
});

test('T1349.6 contract validation: profile with a mismatched key, missing date, invalid basis', () => {
  const ok = { profileId: 'syn-profile-1', name: 'Perfil sintético', entries: { a: entry('a', 'TOTAL', { kind: 'STEP', step: 2.5, min: 0 }) } };
  assert.deepEqual(M.validateProfile(ok), []);
  const bad = { profileId: 'p', entries: { a: Object.assign(entry('b', 'TOTAL', { kind: 'STEP', step: 2.5 }), { updatedAt: undefined }), c: entry('c', 'WEIRD', { kind: 'STEP', step: 1 }) } };
  const p = M.validateProfile(bad);
  assert.ok(p.includes('ENTRY_KEY_MISMATCH:a')); assert.ok(p.includes('a:UPDATED_AT_MISSING')); assert.ok(p.includes('c:LOAD_BASIS_INVALID'));
  assert.deepEqual(M.validateProfile(null), ['PROFILE_NOT_OBJECT']);
});

test('T1349.7 basis conversion is explicit and refuses what it cannot compute', () => {
  assert.equal(M.convertLoad(100, 'TOTAL', 'PER_SIDE', { barWeight: 20 }), 40);
  assert.equal(M.convertLoad(40, 'PER_SIDE', 'TOTAL', { barWeight: 20 }), 100);
  assert.equal(M.convertLoad(100, 'TOTAL', 'PER_SIDE', {}), null);
  assert.equal(M.convertLoad(10, 'TOTAL', 'PER_SIDE', { barWeight: 20 }), null);
  assert.equal(M.convertLoad(40, 'TOTAL', 'PER_DUMBBELL'), 20);
  assert.equal(M.convertLoad(20, 'PER_DUMBBELL', 'TOTAL'), 40);
  assert.equal(M.convertLoad(5, 'ASSISTANCE', 'TOTAL'), null);
});

test('T1349.8 property: applied never exceeds the policy limit, never moves the wrong way, and is always on the declared grid', () => {
  let seed = 7; const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const grids = [{ kind: 'STEP', step: 2.5, min: 0 }, { kind: 'STEP', step: 5, min: 0 }, { kind: 'PLATE_LOADED_BAR', barWeight: 20, smallestPlate: 1.25 }, { kind: 'AVAILABLE_LOADS', loads: [20, 30, 40, 50, 60, 70, 80, 90, 100] }];
  for (let i = 0; i < 4000; i++) {
    const cur = Math.round((20 + rnd() * 100) * 4) / 4, dir = rnd() < 0.5 ? 'UP' : 'DOWN', pct = 1 + Math.floor(rnd() * 10), req = Math.round(cur * (1 + (dir === 'UP' ? 1 : -1) * rnd() * 0.12) * 100) / 100;
    const e = entry('g', 'TOTAL', grids[i % grids.length]);
    const r = M.analyze({ currentLoad: cur, requestedLoad: req, direction: dir, unit: 'KG', loggedBasis: 'TOTAL', entry: e, policy: { maxLoadPct: pct }, permitted: PERMIT });
    if (r.applied === null) { assert.notEqual(r.verdict, 'APPLY'); continue; }
    assert.ok(Math.abs(r.applied - cur) <= cur * pct / 100 + 1e-9, 'limit'); assert.ok(dir === 'UP' ? r.applied > cur : r.applied < cur, 'direction');
    const g = grids[i % grids.length];
    if (g.kind === 'AVAILABLE_LOADS') assert.ok(g.loads.includes(r.applied));
    if (g.kind === 'STEP') assert.ok(Math.abs(r.applied / g.step - Math.round(r.applied / g.step)) < 1e-9);
    if (g.kind === 'PLATE_LOADED_BAR') assert.ok(Math.abs((r.applied - 20) / 2.5 - Math.round((r.applied - 20) / 2.5)) < 1e-9);
  }
});
